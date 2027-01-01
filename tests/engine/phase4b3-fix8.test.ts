/**
 * tests/engine/phase4b3-fix8.test.ts — Tahap 4B3-FIX8.
 *
 * Skenario reproduksi pengguna (urutan persis):
 *   Depo → rel tunggal lurus → segmen rel belok dari ujung → Stasiun 1 & 2 di atas rel
 *   → upgrade jalur single → double → jalankan kereta / verifikasi sinyal.
 */

import { describe, expect, it } from 'vitest';
import { estimateLaa, garduBuildCost } from '../../src/engine/electrification/cost';
import type { Command } from '../../src/engine/commands';
import { applyCommand, createNewGame, tick } from '../../src/engine/engine';
import {
  depotBuildCost,
  findCorridorFromSegment,
  estimateUpgradeCorridor,
  previewTrackChain,
  stationBuildCost,
} from '../../src/engine/network';

import { findRailRouteByNodes } from '../../src/engine/services/pathfinding';
import { buildSignalingSnapshot } from '../../src/engine/snapshot';
import { deserializeState } from '../../src/engine/save/deserialize';
import { serializeState } from '../../src/engine/save/serialize';
import { validateState } from '../../src/engine/save/validate';
import {
  M_PER_DEG_LAT,
  buildDetailScene,
  distanceMeters,
  metersPerDegLon,
  polylineLengthM,
} from '../../src/render/map/stationDetailGeometry';
import type { Coord, GameState, Segment, TrackNode } from '../../src/engine/types';

let cmdSeq = 0;
function cmd(payload: Record<string, unknown>): Command {
  cmdSeq += 1;
  return { ...payload, cmdId: `f8-${cmdSeq}` } as Command;
}
function run(state: GameState, payload: Record<string, unknown>): GameState {
  const result = applyCommand(state, cmd(payload));
  if (!result.result.ok) {
    throw new Error(`Command gagal (${String(payload.type)}): ${result.result.error}`);
  }
  return result.state;
}
function tickN(state: GameState, count = 3): GameState {
  let current = state;
  for (let i = 0; i < count; i += 1) current = tick(current).state;
  return current;
}
function dest(a: Coord, bearingDeg: number, m: number): Coord {
  const rad = (bearingDeg * Math.PI) / 180;
  return {
    lng: a.lng + (Math.sin(rad) * m) / metersPerDegLon(a.lat),
    lat: a.lat + (Math.cos(rad) * m) / M_PER_DEG_LAT,
  };
}
function geometryOf(seg: Segment): ReadonlyArray<Coord> {
  return seg.geometry && seg.geometry.length >= 2 ? seg.geometry : [seg.from, seg.to];
}
function maxBendDeg(points: ReadonlyArray<Coord>): number {
  const bearings: number[] = [];
  for (let i = 1; i < points.length; i += 1) {
    const a = points[i - 1] as Coord;
    const b = points[i] as Coord;
    if (distanceMeters(a, b) < 0.05) continue;
    const dx = (b.lng - a.lng) * metersPerDegLon((a.lat + b.lat) / 2);
    const dy = (b.lat - a.lat) * M_PER_DEG_LAT;
    bearings.push((Math.atan2(dx, dy) * 180) / Math.PI);
  }
  let max = 0;
  for (let i = 1; i < bearings.length; i += 1) {
    let d = Math.abs((bearings[i] as number) - (bearings[i - 1] as number)) % 360;
    if (d > 180) d = 360 - d;
    max = Math.max(max, d);
  }
  return max;
}

function sandbox(): GameState {
  return createNewGame({
    mode: 'Sandbox',
    difficulty: 'Normal',
    company: 'Uji FIX8',
    seed: 8080,
    sandbox: {
      unlimitedMoney: false,
      customCash: 1_000_000_000_000_000,
      instantConstruction: true,
      trackCostsInfoOnly: false,
    },
  });
}

const START: Coord = { lng: 106.8, lat: -6.2 };

/** Depo → rel tunggal lurus 3000 m ke arah timur → belokan 45° 1500 m dari ujungnya. */
function buildUserScenario(): GameState {
  let s = sandbox();
  s = run(s, {
    type: 'buildDepot',
    coord: START,
    kind: 'small',
    name: 'Depo 1',
    tracks: 6,
    expectedCost: depotBuildCost('small', 'Normal', 6),
  });
  s = tickN(s, 3);

  const straightEnd = dest(START, 90, 3000);
  const plan1 = previewTrackChain(s, null, { waypoints: [START, straightEnd], tracks: 1, structure: 'auto' });
  expect(plan1.valid).toBe(true);
  s = run(s, {
    type: 'buildTrackChain',
    request: { waypoints: [START, straightEnd], tracks: 1, structure: 'auto', expectedCost: plan1.totalCost },
  });
  s = tickN(s, 3);

  const endNode = s.segments.find((seg) => seg.status === 'active')!.toNodeId;
  const corner = s.nodes.find((node) => node.id === endNode)!.coord;
  const bend = dest(corner, 45, 1500);
  const plan2 = previewTrackChain(s, null, { waypoints: [corner, bend], tracks: 1, structure: 'auto' });
  expect(plan2.valid).toBe(true);
  s = run(s, {
    type: 'buildTrackChain',
    request: { waypoints: [corner, bend], tracks: 1, structure: 'auto', expectedCost: plan2.totalCost },
  });
  s = tickN(s, 3);
  return s;
}

describe('4B3-FIX8 — F8-1 sambungan rel belok di ujung rel (degree 2)', () => {
  it('tepat 2 segmen, tanpa stub lurus/segmen duplikat/wesel palsu, kurva kontinu mulus', () => {
    const s = buildUserScenario();
    const active = s.segments.filter((seg) => seg.status === 'active');
    expect(active).toHaveLength(2);

    // Tidak ada segmen ganda bertumpuk pada koordinat yang sama.
    expect(new Set(active.map((seg) => seg.id)).size).toBe(2);

    const first = active.find((seg) => seg.lengthM > 2000)!;
    const second = active.find((seg) => seg.id !== first.id)!;
    const g1 = geometryOf(first);
    const g2 = geometryOf(second);
    expect(g1.length).toBeGreaterThanOrEqual(2);
    expect(g2.length).toBeGreaterThanOrEqual(2);

    // Titik sambung kedua geometri identik (tanpa stub lurus menggantung).
    const joint1 = g1[g1.length - 1] as Coord;
    const joint2 = g2[0] as Coord;
    expect(distanceMeters(joint1, joint2)).toBeLessThan(0.05);

    // Titik ujung logis segmen mengikuti geometri (bukan sudut tajam terpisah).
    expect(distanceMeters(second.from, joint2)).toBeLessThan(0.05);
    expect(distanceMeters(first.to, joint1)).toBeLessThan(0.05);

    // Gabungan polyline mulus: tikungan per segmen kecil (C¹).
    const combined = [...g1, ...g2.slice(1)];
    expect(maxBendDeg(combined)).toBeLessThan(30);

    // Tidak ada wesel/percabangan palsu di node derajat 2.
    expect(s.switches.filter((sw) => sw.status === 'active')).toHaveLength(0);

    // Node sambung derajat 2 (1 masuk + 1 keluar).
    const jointNodeId = second.fromNodeId;
    const degree = active.filter(
      (seg) => seg.fromNodeId === jointNodeId || seg.toNodeId === jointNodeId,
    ).length;
    expect(degree).toBe(2);

    expect(validateState(s).ok).toBe(true);
  });
});

describe('4B3-FIX8 — F8-2 penempatan stasiun di atas rel eksisting (rel dulu → stasiun)', () => {
  it('stasiun langsung di atas segmen lurus memotong segmen secara atomik & memakai node stasiun', () => {
    let s = buildUserScenario();
    const straight = s.segments.filter((seg) => seg.status === 'active').find((seg) => seg.lengthM > 2000)!;
    const geometry = geometryOf(straight);
    // Titik pada 1/3 dan 2/3 panjang geometri (jauh dari ujung).
    const pointAtRatio = (ratio: number): Coord => {
      const total = polylineLengthM(geometry);
      const target = total * ratio;
      let acc = 0;
      for (let i = 1; i < geometry.length; i += 1) {
        const a = geometry[i - 1] as Coord;
        const b = geometry[i] as Coord;
        const leg = distanceMeters(a, b);
        if (acc + leg >= target) {
          const t = (target - acc) / Math.max(leg, 1e-9);
          return { lng: a.lng + (b.lng - a.lng) * t, lat: a.lat + (b.lat - a.lat) * t };
        }
        acc += leg;
      }
      return geometry[geometry.length - 1] as Coord;
    };
    const st1Coord = pointAtRatio(0.3);
    const st2Coord = pointAtRatio(0.7);

    // PENTING: tanpa splitSegmentId/alongM — engine wajib mendeteksi & memotong sendiri.
    s = run(s, {
      type: 'buildStation',
      coord: st1Coord,
      mode: 'KRL',
      name: 'Stasiun 1',
      tracks: 2,
      expectedCost: stationBuildCost('Normal', 2),
    });
    s = tickN(s, 3);
    s = run(s, {
      type: 'buildStation',
      coord: st2Coord,
      mode: 'KRL',
      name: 'Stasiun 2',
      tracks: 2,
      expectedCost: stationBuildCost('Normal', 2),
    });
    s = tickN(s, 3);

    const stations = s.stations.filter((st) => st.status === 'active');
    expect(stations).toHaveLength(2);
    for (const station of stations) {
      expect(station.nodeId).not.toBeNull();
      const nodeId = station.nodeId as string;
      const touching = s.segments.filter(
        (seg) => seg.status === 'active' && (seg.fromNodeId === nodeId || seg.toNodeId === nodeId),
      );
      expect(touching.length, `stasiun ${station.name} harus menjadi ujung segmen`).toBe(2);
      // Tidak ada segmen yang melewati badan node stasiun tanpa memotong.
      for (const seg of s.segments.filter((x) => x.status === 'active')) {
        const geo = geometryOf(seg);
        const inside = geo.some((p) => distanceMeters(p, station.coord) < 1);
        if (inside) expect(seg.fromNodeId === nodeId || seg.toNodeId === nodeId).toBe(true);
      }
    }

    // Segmen lama terpecah: jumlah segmen bertambah 2 (satu per stasiun).
    expect(s.segments.filter((seg) => seg.status === 'active').length).toBe(4);
    expect(validateState(s).ok).toBe(true);
  });

  it('self-heal save lama: stasiun di tengah segmen tanpa split dipulihkan saat deserialize', () => {
    const s = buildUserScenario();
    const straight = s.segments.find((seg) => seg.status === 'active' && seg.lengthM > 2000)!;
    const nodeId = 'node-legacy-st';
    const stCoord = { lng: (straight.from.lng + straight.to.lng) / 2, lat: (straight.from.lat + straight.to.lat) / 2 };
    const brokenNodes: TrackNode[] = [
      ...s.nodes,
      { id: nodeId, coord: stCoord, kind: 'station', stationId: 'st-legacy', depotId: null },
    ];
    const broken: GameState = {
      ...s,
      nodes: brokenNodes,
      stations: [
        ...s.stations,
        {
          id: 'st-legacy',
          name: 'Stasiun Lama',
          coord: stCoord,
          mode: 'KRL',
          status: 'active',
          platformTracks: 2,
          sidingTracks: 0,
          hasThroughTrack: true,
          platformPolicy: 'auto',
          upgrades: [],
          condition: 100,
          atClosureRisk: false,
          comfort: 60,
          buildCost: 1,
          builtAtTick: 0,
          constructionProjectId: null,
          upgradingProjectId: null,
          nodeId,
          connectedTrackCount: 0,
        },
      ],
    };
    const result = deserializeState(serializeState(broken));
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    const healed = result.state;
    const station = healed.stations.find((st) => st.id === 'st-legacy')!;
    expect(station.nodeId).toBe(nodeId);
    const touching = healed.segments.filter(
      (seg) => seg.status === 'active' && (seg.fromNodeId === nodeId || seg.toNodeId === nodeId),
    );
    expect(touching.length).toBe(2);
    expect(validateState(healed).ok).toBe(true);
  });
});

describe('4B3-FIX8 — F8-3 upgrade single → double berhenti di node stasiun', () => {
  it('hanya segmen antara Stasiun 1 & Stasiun 2 yang menjadi tracks=2, tanpa segmen paralel tumpang tindih', () => {
    let s = buildUserScenario();
    const straight = s.segments.find((seg) => seg.status === 'active' && seg.lengthM > 2000)!;
    const geometry = geometryOf(straight);
    const pointAtRatio = (ratio: number): Coord => {
      const total = polylineLengthM(geometry);
      const target = total * ratio;
      let acc = 0;
      for (let i = 1; i < geometry.length; i += 1) {
        const a = geometry[i - 1] as Coord;
        const b = geometry[i] as Coord;
        const leg = distanceMeters(a, b);
        if (acc + leg >= target) {
          const t = (target - acc) / Math.max(leg, 1e-9);
          return { lng: a.lng + (b.lng - a.lng) * t, lat: a.lat + (b.lat - a.lat) * t };
        }
        acc += leg;
      }
      return geometry[geometry.length - 1] as Coord;
    };
    for (const [name, ratio] of [
      ['Stasiun 1', 0.3],
      ['Stasiun 2', 0.7],
    ] as const) {
      s = run(s, {
        type: 'buildStation',
        coord: pointAtRatio(ratio),
        mode: 'KRL',
        name,
        tracks: 2,
        expectedCost: stationBuildCost('Normal', 2),
      });
      s = tickN(s, 3);
    }
    const st1 = s.stations.find((st) => st.name === 'Stasiun 1')!;
    const st2 = s.stations.find((st) => st.name === 'Stasiun 2')!;
    const middle = s.segments.find(
      (seg) =>
        seg.status === 'active' &&
        ((seg.fromNodeId === st1.nodeId && seg.toNodeId === st2.nodeId) ||
          (seg.fromNodeId === st2.nodeId && seg.toNodeId === st1.nodeId)),
    );
    expect(middle).toBeDefined();
    if (!middle) return;

    // Koridor dari segmen tengah TIDAK boleh menembus node stasiun ke depo / belokan.
    const corridor = findCorridorFromSegment(s, middle.id)!;
    expect(corridor.segmentIds).toEqual([middle.id]);

    const est = estimateUpgradeCorridor(s, corridor);
    const before = s.segments.filter((seg) => seg.status === 'active').length;
    s = run(s, {
      type: 'upgradeTrackCorridor',
      segmentId: middle.id,
      closeTrack: false,
      expectedCost: est.totalCost,
    });
    s = tickN(s, 3);

    const after = s.segments.filter((seg) => seg.status === 'active');
    expect(after).toHaveLength(before);
    expect(after.filter((seg) => seg.tracks === 2)).toHaveLength(1);
    expect(after.find((seg) => seg.id === middle.id)?.tracks).toBe(2);
    // Segmen lain (depo ↔ stasiun 1, stasiun 2 ↔ belokan, belokan) tetap single.
    for (const seg of after.filter((x) => x.id !== middle.id)) {
      expect(seg.tracks).toBe(1);
    }
    // Tidak ada dua segmen paralel dengan koordinat tumpang tindih.
    const signature = (seg: Segment): string => {
      const geo = geometryOf(seg);
      const first = geo[0] as Coord;
      const last = geo[geo.length - 1] as Coord;
      return `${first.lng.toFixed(5)},${first.lat.toFixed(5)}->${last.lng.toFixed(5)},${last.lat.toFixed(5)}`;
    };
    expect(new Set(after.map(signature)).size).toBe(after.length);
    expect(validateState(s).ok).toBe(true);
  });
});

describe('4B3-FIX8 — F8-4 pathfinding & geometri transisi 2 ↔ 1', () => {
  it('preferensi track ganda pada dua lintasan paralel sebanding', () => {
    const base = sandbox();
    const a: TrackNode = { id: 'nA', coord: { lng: 106.8, lat: -6.2 }, kind: 'buffer', stationId: null, depotId: null };
    const b: TrackNode = { id: 'nB', coord: { lng: 106.85, lat: -6.2 }, kind: 'buffer', stationId: null, depotId: null };
    const mk = (id: string, tracks: 1 | 2, len: number): Segment => ({
      id,
      fromNodeId: 'nA',
      toNodeId: 'nB',
      from: a.coord,
      to: b.coord,
      geometry: [a.coord, b.coord],
      tracks,
      structure: 'atGrade',
      status: 'active',
      speedClassKmh: 120,
      speedLimitKmh: 120,
      electrified: true,
      lengthM: len,
      buildCost: 1,
      terrainMix: [],
      constructionProjectId: null,
      builtAtTick: 0,
      connectedToStation: false,
      usable: true,
      capacityFactor: 1,
      satisfactionPenaltyPerDay: 0,
      upgrade: null,
    });
    const state: GameState = {
      ...base,
      nodes: [a, b],
      segments: [mk('seg-single', 1, 3000), mk('seg-double', 2, 3020)],
    };
    const route = findRailRouteByNodes(state, 'nA', 'nB');
    expect(route.ok).toBe(true);
    expect(route.segments.map((step) => step.segmentId)).toEqual(['seg-double']);
  });

  it('transisi tracks 2 ↔ 1 menyatu ke sumbu (wesel Y) tanpa celah/kink', () => {
    const base = sandbox();
    const origin: Coord = { lng: 106.8, lat: -6.2 };
    const mid = dest(origin, 90, 900);
    const end = dest(mid, 45, 900);
    const nodes: TrackNode[] = [
      { id: 'n0', coord: origin, kind: 'buffer', stationId: null, depotId: null },
      { id: 'n1', coord: mid, kind: 'junction', stationId: null, depotId: null },
      { id: 'n2', coord: end, kind: 'buffer', stationId: null, depotId: null },
    ];
    const mk = (id: string, from: string, to: string, a: Coord, b: Coord, tracks: 1 | 2): Segment => ({
      id,
      fromNodeId: from,
      toNodeId: to,
      from: a,
      to: b,
      geometry: [a, b],
      tracks,
      structure: 'atGrade',
      status: 'active',
      speedClassKmh: 120,
      speedLimitKmh: 120,
      electrified: true,
      lengthM: distanceMeters(a, b),
      buildCost: 1,
      terrainMix: [],
      constructionProjectId: null,
      builtAtTick: 0,
      connectedToStation: false,
      usable: true,
      capacityFactor: 1,
      satisfactionPenaltyPerDay: 0,
      upgrade: null,
    });
    const state: GameState = {
      ...base,
      nodes,
      segments: [
        mk('seg1', 'n0', 'n1', origin, mid, 2),
        mk('seg2', 'n1', 'n2', mid, end, 1),
      ],
    };
    const scene = buildDetailScene({
      signaling: buildSignalingSnapshot(state),
      segments: state.segments,
      stations: [],
      depots: [],
      segLaa: [],
      faults: [],
    });
    const seg1 = scene.segments.find((seg) => seg.segmentId === 'seg1')!;
    expect(seg1.laneRails).toHaveLength(2);
    for (const lane of seg1.laneRails) {
      const pts = lane.points;
      const last = pts[pts.length - 1] as Coord;
      // Ujung dekat node tunggal (n1) menyatu ke sumbu node.
      expect(distanceMeters(last, mid)).toBeLessThan(1.5);
    }
    // Tidak ada lompatan lateral besar pada sambungan (double → single) di node pasif.
    const laneFwd = seg1.laneRails.find((lane) => lane.lane === 'fwd' as never) ?? seg1.laneRails[0]!;
    const center = scene.segments.find((seg) => seg.segmentId === 'seg2')!.centerRail!;
    const laneEnd = laneFwd.points[laneFwd.points.length - 1] as Coord;
    const centerStart = center[0] as Coord;
    expect(center.length).toBeGreaterThanOrEqual(2);
    expect(distanceMeters(laneEnd, centerStart)).toBeLessThan(1.5);
  });
});

describe('4B3-FIX8 — F8-5 verifikasi sinyal pada topologi skenario pengguna', () => {
  it('blok & sinyal konsisten (tanpa segmentId yatim) setelah split stasiun + upgrade', () => {
    let s = buildUserScenario();
    const straight = s.segments.find((seg) => seg.status === 'active' && seg.lengthM > 2000)!;
    const geometry = geometryOf(straight);
    const pointAtRatio = (ratio: number): Coord => {
      const total = polylineLengthM(geometry);
      const target = total * ratio;
      let acc = 0;
      for (let i = 1; i < geometry.length; i += 1) {
        const a = geometry[i - 1] as Coord;
        const b = geometry[i] as Coord;
        const leg = distanceMeters(a, b);
        if (acc + leg >= target) {
          const t = (target - acc) / Math.max(leg, 1e-9);
          return { lng: a.lng + (b.lng - a.lng) * t, lat: a.lat + (b.lat - a.lat) * t };
        }
        acc += leg;
      }
      return geometry[geometry.length - 1] as Coord;
    };
    for (const [name, ratio] of [
      ['Stasiun 1', 0.3],
      ['Stasiun 2', 0.7],
    ] as const) {
      s = run(s, {
        type: 'buildStation',
        coord: pointAtRatio(ratio),
        mode: 'KRL',
        name,
        tracks: 2,
        expectedCost: stationBuildCost('Normal', 2),
      });
      s = tickN(s, 3);
    }
    const st1 = s.stations.find((st) => st.name === 'Stasiun 1')!;
    const st2 = s.stations.find((st) => st.name === 'Stasiun 2')!;
    const middle = s.segments.find(
      (seg) =>
        seg.status === 'active' &&
        ((seg.fromNodeId === st1.nodeId && seg.toNodeId === st2.nodeId) ||
          (seg.fromNodeId === st2.nodeId && seg.toNodeId === st1.nodeId)),
    )!;
    const segBefore = s.segments.find((seg) => seg.status === 'active' && seg.lengthM > 2000)!;
    s = run(s, {
      type: 'buildLaa',
      segmentId: middle.id,
      expectedCost: estimateLaa(middle, s.meta.difficulty, s.sandbox.instantConstruction).cost,
    });
    s = tickN(s, 3);
    void segBefore;
    // Gardu pada node stasiun 1 agar LAA berdaya.
    s = run(s, {
      type: 'buildGardu',
      coord: st1.coord,
      nodeId: st1.nodeId,
      expectedCost: garduBuildCost(s.meta.difficulty),
    });
    s = tickN(s, 3);
    const est = estimateUpgradeCorridor(s, findCorridorFromSegment(s, middle.id)!);
    s = run(s, {
      type: 'upgradeTrackCorridor',
      segmentId: middle.id,
      closeTrack: false,
      expectedCost: est.totalCost,
    });
    s = tickN(s, 3);

    const segIds = new Set(s.segments.filter((seg) => seg.status === 'active').map((seg) => seg.id));
    // Semua blok segmen/station menunjuk segmen yang ada (tidak ada id yatim).
    for (const block of s.signaling.blocks) {
      if (block.segmentId === null) continue;
      expect(segIds.has(block.segmentId), `blok ${block.id} yatim`).toBe(true);
    }
    for (const signal of s.signaling.signals) {
      if (signal.segmentId === null) continue;
      expect(segIds.has(signal.segmentId), `sinyal ${signal.id} yatim`).toBe(true);
    }
    // Sinyal unik per titik & tidak ada duplikat id.
    expect(new Set(s.signaling.signals.map((sig) => sig.id)).size).toBe(s.signaling.signals.length);
    // Segmen double hasil upgrade punya blok auto 350 m.
    const blocksOfMiddle = s.signaling.blocks.filter((block) => block.segmentId === middle.id);
    expect(blocksOfMiddle.length).toBeGreaterThanOrEqual(2);
    expect(blocksOfMiddle.every((block) => block.blockMode === 'auto-block-350')).toBe(true);
    expect(validateState(s).ok).toBe(true);
  });
});
