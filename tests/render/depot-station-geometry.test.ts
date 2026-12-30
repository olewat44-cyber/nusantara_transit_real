import { describe, expect, it } from 'vitest';
import { createNewGame, buildSnapshot } from '../../src/engine/engine';
import { rebuildBlocks } from '../../src/engine/signaling/blocks';
import {
  DEPOT_LEAD_SPEED_KMH,
  DEPOT_TRACK_SPEED_KMH,
  M_PER_DEG_LAT,
  MIN_BOARD_SEPARATION_M,
  buildDetailScene,
  computeDepotLayout,
  computeDepotLeadCutM,
  depotWingPlan,
  metersPerDegLon,
  pointAlongPolylineM,
} from '../../src/render/map/stationDetailGeometry';
import type { Coord, Depot, GameState, Segment, Station, TrackNode } from '../../src/engine/types';

function offsetCoord(from: Coord, bearingDeg: number, distanceM: number): Coord {
  const rad = (bearingDeg * Math.PI) / 180;
  const north = Math.cos(rad) * distanceM;
  const east = Math.sin(rad) * distanceM;
  return {
    lng: from.lng + east / metersPerDegLon(from.lat),
    lat: from.lat + north / M_PER_DEG_LAT,
  };
}

function distanceM(a: Coord, b: Coord): number {
  const latRef = (a.lat + b.lat) / 2;
  const dx = (b.lng - a.lng) * metersPerDegLon(latRef);
  const dy = (b.lat - a.lat) * M_PER_DEG_LAT;
  return Math.hypot(dx, dy);
}

const CENTER: Coord = { lng: 106.8, lat: -6.2 };

function baseState(): GameState {
  return createNewGame({ mode: 'Sandbox', difficulty: 'Normal', company: 'Uji Geometri', seed: 909 });
}

function makeSegment(
  id: string,
  fromNodeId: string,
  toNodeId: string,
  from: Coord,
  to: Coord,
  overrides: Partial<Segment> = {},
): Segment {
  return {
    id,
    fromNodeId,
    toNodeId,
    from,
    to,
    geometry: [from, to],
    tracks: 1,
    structure: 'atGrade',
    status: 'active',
    speedClassKmh: 120,
    speedLimitKmh: 120,
    electrified: false,
    lengthM: distanceM(from, to),
    buildCost: 1,
    terrainMix: [],
    constructionProjectId: null,
    builtAtTick: 0,
    connectedToStation: false,
    usable: true,
    capacityFactor: 1,
    satisfactionPenaltyPerDay: 0,
    upgrade: null,
    ...overrides,
  };
}

function activeDepot(id: string, nodeId: string, slots: number): Depot {
  return {
    id,
    name: `Depo ${id}`,
    coord: CENTER,
    kind: slots > 6 ? 'large' : 'small',
    slots,
    status: 'active',
    buildCost: 1,
    builtAtTick: 0,
    constructionProjectId: null,
    upgradingProjectId: null,
    nodeId,
  };
}

function activeStation(id: string, nodeId: string, platformTracks: number): Station {
  return {
    id,
    name: `Stasiun ${id}`,
    coord: CENTER,
    mode: 'KRL',
    status: 'active',
    platformTracks,
    sidingTracks: 0,
    hasThroughTrack: platformTracks >= 4,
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
    connectedTrackCount: 2,
  };
}

function depotFixture(bearingDeg: number, slots: number) {
  const base = baseState();
  const far = offsetCoord(CENTER, bearingDeg, 900);
  const nodes: TrackNode[] = [
    { id: 'nd-depot', coord: CENTER, kind: 'depot', stationId: null, depotId: 'dp-1' },
    { id: 'nd-far', coord: far, kind: 'junction', stationId: null, depotId: null },
  ];
  const segments = [makeSegment('seg-acc', 'nd-depot', 'nd-far', CENTER, far)];
  const depot = activeDepot('dp-1', 'nd-depot', slots);
  const state = rebuildBlocks({
    ...base,
    nodes,
    segments,
    depots: [depot],
    networkVersion: base.networkVersion + 1,
    stationVersion: base.stationVersion + 1,
  });
  const topology = state.signaling.depotTopologies['dp-1'];
  const snap = buildSnapshot(state, {
    paused: true,
    speed: 1,
    tickMs: 0,
    ticksPerSec: 0,
    timestampRealMs: 0,
  });
  const layout = computeDepotLayout({
    depot,
    topology: topology!,
    signals: snap.signaling.signals,
    speedBoards: topology!.speedBoards,
    adjacentSegments: segments,
    runningHand: 'right',
  });
  const scene = buildDetailScene({
    signaling: snap.signaling,
    segments,
    stations: [],
    depots: [depot],
  });
  return { state, segments, depot, topology: topology!, layout, scene };
}

function stationFixture(bearingDeg: number, platformTracks: number) {
  const base = baseState();
  const head = offsetCoord(CENTER, bearingDeg, 900);
  const tail = offsetCoord(CENTER, (bearingDeg + 180) % 360, 900);
  const nodes: TrackNode[] = [
    { id: 'nd-st', coord: CENTER, kind: 'station', stationId: 'st-1', depotId: null },
    { id: 'nd-head', coord: head, kind: 'junction', stationId: null, depotId: null },
    { id: 'nd-tail', coord: tail, kind: 'junction', stationId: null, depotId: null },
  ];
  const segments = [
    makeSegment('seg-head', 'nd-st', 'nd-head', CENTER, head),
    makeSegment('seg-tail', 'nd-tail', 'nd-st', tail, CENTER),
  ];
  const station = activeStation('st-1', 'nd-st', platformTracks);
  const state = rebuildBlocks({
    ...base,
    nodes,
    segments,
    stations: [station],
    networkVersion: base.networkVersion + 1,
    stationVersion: base.stationVersion + 1,
  });
  const snap = buildSnapshot(state, {
    paused: true,
    speed: 1,
    tickMs: 0,
    ticksPerSec: 0,
    timestampRealMs: 0,
  });
  const scene = buildDetailScene({
    signaling: snap.signaling,
    segments,
    stations: [station],
  });
  return { state, segments, station, scene, snap };
}

describe('CAP-3 — geometri stasiun 2..6 jalur peron', () => {
  it('distribusi loop simetris (2:1+1, 3:2+1, 4:2+2, 5:3+2, 6:3+3) & semua jalur peron < 50 km/j', () => {
    const expected: Record<number, { fwd: number; bwd: number }> = {
      2: { fwd: 1, bwd: 1 },
      3: { fwd: 2, bwd: 1 },
      4: { fwd: 2, bwd: 2 },
      5: { fwd: 3, bwd: 2 },
      6: { fwd: 3, bwd: 3 },
    };
    for (const tracks of [2, 3, 4, 5, 6]) {
      const { scene } = stationFixture(90, tracks);
      const layout = scene.stations[0];
      expect(layout).toBeDefined();
      if (!layout) return;
      const loops = layout.rails.filter((r) => r.role === 'loop');
      expect(loops).toHaveLength(tracks);
      expect(loops.filter((r) => r.lane === 'fwd')).toHaveLength(expected[tracks]!.fwd);
      expect(loops.filter((r) => r.lane === 'bwd')).toHaveLength(expected[tracks]!.bwd);
      for (const rail of loops) {
        expect(rail.speedKmh).toBe(40);
        expect(rail.speedKmh).toBeLessThan(50);
      }
      // Sinyal exit per jalur peron + entry/through 2 masing-masing.
      expect(layout.signalAnchors.filter((a) => a.kind === 'exit')).toHaveLength(tracks);
      expect(layout.signalAnchors.filter((a) => a.kind === 'entry')).toHaveLength(2);
      // Jalur lurus (through) hanya untuk stasiun ≥ 4 jalur peron.
      expect(layout.signalAnchors.filter((a) => a.kind === 'through')).toHaveLength(tracks >= 4 ? 2 : 0);
      // Tidak ada koordinat NaN.
      for (const rail of layout.rails) {
        for (const p of rail.points) {
          expect(Number.isFinite(p.lng) && Number.isFinite(p.lat)).toBe(true);
        }
      }
      for (const anchor of [...layout.signalAnchors, ...layout.boardAnchors, ...layout.turnouts]) {
        const coord = 'coord' in anchor ? anchor.coord : anchor;
        expect(Number.isFinite(coord.lng) && Number.isFinite(coord.lat)).toBe(true);
      }
    }
  });

  it('sambungan jalur utama ke segmen tetap tanpa celah (gap < 0,01 m) pada semua jalur 2..6', () => {
    for (const tracks of [2, 3, 4, 5, 6]) {
      const { scene, segments } = stationFixture(45, tracks);
      const layout = scene.stations[0];
      if (!layout) throw new Error('layout stasiun tidak ada');
      const seg = segments[0] as Segment;
      if (!seg.geometry) throw new Error('segmen tanpa geometri');
      // Single track: ujung transisi Y stasiun bertemu tepat di titik trim rel tunggal koridor (P1 center).
      const cut = layout.cutConnections.find((c) => c.segmentId === seg.id);
      expect(cut).toBeDefined();
      const p1center = pointAlongPolylineM(seg.geometry, cut?.cutM ?? 0);
      const mainRail = layout.rails.find((r) => r.role === 'main' && r.lane === 'fwd');
      if (!mainRail) throw new Error('rel utama tidak ada');
      const edge = mainRail.points[mainRail.points.length - 1] as Coord;
      expect(distanceM(edge, p1center)).toBeLessThan(0.01);
    }
  });
});

describe('CAP-3 — geometri depo parallel ladder yard 6..28 jalur', () => {
  it('rencana sayap: ≤ 8 jalur satu sayap, 9..28 dua sayap seimbang dengan spacing kompak', () => {
    const single = depotWingPlan(6);
    expect(single.twoWings).toBe(false);
    expect(single.upper).toBe(6);
    expect(single.lower).toBe(0);
    expect(depotWingPlan(8).twoWings).toBe(false);

    for (const tracks of [9, 12, 18, 28]) {
      const plan = depotWingPlan(tracks);
      expect(plan.tracks).toBe(tracks);
      expect(plan.twoWings).toBe(true);
      expect(plan.upper + plan.lower).toBe(tracks);
      expect(Math.abs(plan.upper - plan.lower)).toBeLessThanOrEqual(1);
      expect(plan.maxPerWing * plan.spacingM).toBeLessThanOrEqual(220 + 1e-6);
      expect(plan.spacingM).toBeGreaterThanOrEqual(12);
    }
  });

  it('6/12/18/28 jalur pada bearing 0/45/90/180/270°: ladder, buffer, wesel, sinyal & papan tanpa NaN', () => {
    for (const slots of [6, 12, 18, 28]) {
      for (const bearing of [0, 45, 90, 180, 270]) {
        const { layout, topology } = depotFixture(bearing, slots);
        expect(layout.trackCount).toBe(slots);
        expect(topology.trackBlockIds).toHaveLength(slots);

        // Rel: 1 leher 40 km/j + seluruh jalur simpan 30 km/j (semua < 50 km/j).
        const lead = layout.rails.filter((r) => r.role === 'lead');
        const tracks = layout.rails.filter((r) => r.role === 'track');
        expect(lead).toHaveLength(1);
        expect(tracks).toHaveLength(slots);
        expect(lead[0]?.speedKmh).toBe(DEPOT_LEAD_SPEED_KMH);
        expect(lead[0]?.speedKmh).toBeLessThan(50);
        for (const rail of tracks) {
          expect(rail.speedKmh).toBe(DEPOT_TRACK_SPEED_KMH);
          expect(rail.speedKmh).toBeLessThan(50);
        }

        // Wesel ladder `<>` & buffer stop per jalur simpan.
        expect(layout.turnouts).toHaveLength(slots);
        expect(layout.bufferStops.filter((b) => b.id.includes('-track-'))).toHaveLength(slots);

        // Sinyal kapsul: 1 entry (leher masuk) + 1 exit (satu sumbu akses — tanpa exit ganda).
        expect(layout.signalAnchors.filter((a) => a.kind === 'entry')).toHaveLength(1);
        expect(layout.signalAnchors.filter((a) => a.kind === 'exit')).toHaveLength(1);

        // Papan kecepatan: 1 diamond 40 km/j (leher) + 1..2 diamond 30 km/j (per sayap).
        const leadBoards = layout.boardAnchors.filter((b) => b.anchorKind === 'depot-lead');
        const trackBoards = layout.boardAnchors.filter((b) => b.anchorKind === 'depot-track');
        expect(leadBoards).toHaveLength(1);
        expect(leadBoards[0]?.speedKmh).toBe(40);
        expect(leadBoards[0]?.label).toBe('40km/j');
        expect(trackBoards.length).toBeGreaterThanOrEqual(1);
        expect(trackBoards.length).toBeLessThanOrEqual(2);
        for (const board of trackBoards) {
          expect(board.speedKmh).toBe(30);
          expect(board.label).toBe('30km/j');
        }
        // Badge ringkas (bukan 28 papan bertumpuk).
        expect(layout.badge?.text).toBe(`Depo: ${slots} jalur · 30km/j`);
        // Papan tidak saling bertumpuk.
        for (let i = 0; i < layout.boardAnchors.length; i += 1) {
          for (let j = i + 1; j < layout.boardAnchors.length; j += 1) {
            const a = layout.boardAnchors[i];
            const b = layout.boardAnchors[j];
            if (!a || !b) continue;
            expect(distanceM(a.coord, b.coord)).toBeGreaterThanOrEqual(MIN_BOARD_SEPARATION_M - 1e-6);
          }
        }

        // Semua koordinat berhingga (tanpa NaN) pada semua bearing.
        for (const rail of layout.rails) {
          for (const p of rail.points) {
            expect(Number.isFinite(p.lng) && Number.isFinite(p.lat)).toBe(true);
          }
        }
        for (const buffer of layout.bufferStops) {
          for (const p of buffer.points) {
            expect(Number.isFinite(p.lng) && Number.isFinite(p.lat)).toBe(true);
          }
        }
        for (const anchor of [...layout.signalAnchors, ...layout.boardAnchors]) {
          expect(Number.isFinite(anchor.coord.lng) && Number.isFinite(anchor.coord.lat)).toBe(true);
        }
      }
    }
  });

  it('leher depo tersambung tanpa celah (gap < 0,01 m) ke titik potong rel akses pada semua bearing', () => {
    for (const bearing of [0, 45, 90, 180, 270]) {
      const { layout, segments } = depotFixture(bearing, 12);
      const seg = segments[0] as Segment;
      if (!seg.geometry) throw new Error('segmen akses tanpa geometri');
      const cutM = computeDepotLeadCutM(seg.lengthM);
      const cutPoint = pointAlongPolylineM(seg.geometry, cutM);
      const lead = layout.rails.find((r) => r.role === 'lead');
      if (!lead) throw new Error('leher depo tidak ada');
      const start = lead.points[0] as Coord;
      expect(distanceM(start, cutPoint)).toBeLessThan(0.01);
      // Jalur simpan bercabang tepat dari leher (titik awal ladder berada di y lokal 0).
      expect(layout.connectionHead !== null || layout.connectionTail !== null).toBe(true);
    }
  });

  it('buildDetailScene memuat seluruh depo, badge, sinyal & papan (culling-friendly, tanpa NaN)', () => {
    const { scene } = depotFixture(90, 28);
    expect(scene.depots).toHaveLength(1);
    const depotLayout = scene.depots[0];
    expect(depotLayout?.trackCount).toBe(28);
    expect(scene.depotBadges).toHaveLength(1);
    expect(scene.depotBadges[0]?.text).toBe('Depo: 28 jalur · 30km/j');
    // Sinyal depo masuk ke scene (kapsul 3-slot) & papan kecepatan 40/30 km/j.
    const depotSignals = scene.signalAnchors.filter((a) => a.source === 'depot');
    expect(depotSignals.filter((a) => a.signalId === 'sig-entry-dp-1')).toHaveLength(1);
    expect(depotSignals.filter((a) => a.signalId.startsWith('sig-exit-dp-1'))).toHaveLength(1);
    const depotBoards = scene.boardAnchors.filter(
      (b) => b.anchorKind === 'depot-lead' || b.anchorKind === 'depot-track',
    );
    expect(depotBoards.some((b) => b.speedKmh === 40)).toBe(true);
    expect(depotBoards.some((b) => b.speedKmh === 30)).toBe(true);
    expect(depotBoards.every((b) => b.speedKmh < 50)).toBe(true);
    // Masking: segmen akses dipotong pada sisi node depo.
    expect(scene.cutBySegment['seg-acc']).toBeDefined();
    expect((scene.cutBySegment['seg-acc']?.startCutM ?? 0) > 0 || (scene.cutBySegment['seg-acc']?.endCutM ?? 0) > 0).toBe(
      true,
    );
  });
});
