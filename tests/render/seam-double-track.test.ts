import { describe, expect, it } from 'vitest';
import { estimateLaa } from '../../src/engine/electrification/cost';
import { garduBuildCost } from '../../src/engine/electrification/cost';
import { applyCommand, createNewGame, tick } from '../../src/engine/engine';
import { computeLaaPower } from '../../src/engine/electrification/power';
import {
  estimateUpgradeTrack,
  previewTrackChain,
  stationBuildCost,
} from '../../src/engine/network';
import { buildSignalingSnapshot } from '../../src/engine/snapshot';
import { rebuildBlocks } from '../../src/engine/signaling/blocks';
import type { Command } from '../../src/engine/commands';
import type {
  Coord,
  GameState,
  Gardu,
  SegLaa,
  Segment,
  Station,
  TrackNode,
} from '../../src/engine/types';
import {
  CORRIDOR_LANE_OFFSET_M,
  DETAIL_LANE_HALF_SPACING_M,
  M_PER_DEG_LAT,
  MAIN_TRACK_OFFSET_M,
  SIGNAL_SIDE_OFFSET_M,
  SPAN_LINE_OFFSET_M,
  STATION_VISUAL_EXCLUSION_MARGIN_M,
  buildDetailScene,
  corridorLaneGeometry,
  distanceMeters,
  metersPerDegLon,
  polylineLengthM,
  segmentGeometryPoints,
  trimCorridorGeometry,
  worldToLocal,
} from '../../src/render/map/stationDetailGeometry';
import { planOverlayElements } from '../../src/render/map/signalingOverlay';
import type { SignalingOverlayLabels, SignalingOverlayUpdateInput } from '../../src/render/map/signalingOverlay';
import { buildNetworkCollections } from '../../src/render/map/networkLayers';

// ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
// Helper geometri & fixture
// ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━

function offsetCoord(from: Coord, bearingDeg: number, distM: number): Coord {
  const rad = (bearingDeg * Math.PI) / 180;
  const mLon = M_PER_DEG_LAT * Math.cos((from.lat * Math.PI) / 180);
  return {
    lng: from.lng + (Math.sin(rad) * distM) / mLon,
    lat: from.lat + (Math.cos(rad) * distM) / M_PER_DEG_LAT,
  };
}

function distancePointToPolyline(point: Coord, line: ReadonlyArray<Coord>): number {
  let best = Infinity;
  for (let i = 0; i < line.length - 1; i += 1) {
    const a = line[i] as Coord;
    const b = line[i + 1] as Coord;
    const latRef = (a.lat + b.lat) / 2;
    const mLon = metersPerDegLon(latRef);
    const ax = a.lng * mLon;
    const ay = a.lat * M_PER_DEG_LAT;
    const bx = b.lng * mLon;
    const by = b.lat * M_PER_DEG_LAT;
    const px = point.lng * mLon;
    const py = point.lat * M_PER_DEG_LAT;
    const dx = bx - ax;
    const dy = by - ay;
    const len2 = dx * dx + dy * dy;
    const t = len2 <= 1e-9 ? 0 : Math.max(0, Math.min(1, ((px - ax) * dx + (py - ay) * dy) / len2));
    const cx = ax + dx * t;
    const cy = ay + dy * t;
    best = Math.min(best, Math.hypot(px - cx, py - cy));
  }
  return best;
}

function makeSeg(
  id: string,
  fromNodeId: string,
  toNodeId: string,
  from: Coord,
  to: Coord,
  overrides: Partial<Segment> = {},
): Segment {
  const geometry = overrides.geometry ?? [from, to];
  return {
    id,
    fromNodeId,
    toNodeId,
    from,
    to,
    geometry,
    tracks: 2,
    structure: 'atGrade',
    status: 'active',
    speedClassKmh: 120,
    speedLimitKmh: 120,
    electrified: true,
    lengthM: polylineLengthM(geometry),
    buildCost: 1,
    terrainMix: [],
    constructionProjectId: null,
    builtAtTick: 0,
    connectedToStation: true,
    usable: true,
    capacityFactor: 1,
    satisfactionPenaltyPerDay: 0,
    upgrade: null,
    ...overrides,
  };
}

interface SeamFixtureOptions {
  readonly bearingDeg?: number;
  readonly angleDeg?: number;
  readonly platformTracks?: number;
  readonly tailTracks?: 1 | 2;
  readonly headTracks?: 1 | 2;
  readonly tailLengthM?: number;
  readonly headLengthM?: number;
}

/**
 * Stasiun di origin; segmen tail (berlawanan bearing) dan head (bearing + angle) bertemu di node stasiun.
 * Semua segmen ber-LAA & berdaya (gardu di origin) → auto-block-350 untuk double track.
 */
function seamFixture(options: SeamFixtureOptions = {}): GameState {
  const bearing = options.bearingDeg ?? 90;
  const angle = options.angleDeg ?? 0;
  const headBearing = bearing + angle;
  const tailBearing = bearing + 180;
  const origin: Coord = { lng: 106.8, lat: -6.2 };
  const tailLen = options.tailLengthM ?? 1600;
  const headLen = options.headLengthM ?? 1600;
  const endTail = offsetCoord(origin, tailBearing, tailLen);
  const endHead = offsetCoord(origin, headBearing, headLen);
  const nodes: TrackNode[] = [
    { id: 'n-tail', coord: endTail, kind: 'buffer', stationId: null, depotId: null },
    { id: 'n-st', coord: origin, kind: 'station', stationId: 'st-1', depotId: null },
    { id: 'n-head', coord: endHead, kind: 'buffer', stationId: null, depotId: null },
  ];
  const segments: Segment[] = [
    makeSeg('seg-tail', 'n-tail', 'n-st', endTail, origin, {
      tracks: options.tailTracks ?? 2,
      lengthM: tailLen,
    }),
    makeSeg('seg-head', 'n-st', 'n-head', origin, endHead, {
      tracks: options.headTracks ?? 2,
      lengthM: headLen,
    }),
  ];
  const station: Station = {
    id: 'st-1',
    name: 'Stasiun Seam',
    coord: origin,
    mode: 'KRL',
    status: 'active',
    platformTracks: options.platformTracks ?? 2,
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
    nodeId: 'n-st',
    connectedTrackCount: 2,
  };
  const base = createNewGame({ mode: 'Sandbox', difficulty: 'Normal', company: 'Uji Seam', seed: 606 });
  const gardus: Gardu[] = [
    {
      id: 'g-seam',
      name: 'Gardu Seam',
      coord: origin,
      status: 'active',
      capacityKva: 100_000,
      builtAtTick: 0,
      constructionProjectId: null,
      nodeId: 'n-st',
      buildCost: 1,
    },
  ];
  const laaBase: SegLaa[] = segments
    .filter((seg) => seg.electrified)
    .map((seg) => ({
      id: `laa-${seg.id}`,
      segmentId: seg.id,
      status: 'active' as const,
      installedAtTick: 0,
      constructionProjectId: null,
    }));
  const segLaa = computeLaaPower(nodes, segments, gardus, laaBase, []);
  const state: GameState = {
    ...base,
    nodes,
    segments,
    stations: [station],
    gardus,
    segLaa,
    electrification: { version: 1, faults: [] },
    faults: [],
    networkVersion: base.networkVersion + 1,
    stationVersion: base.stationVersion + 1,
    electrificationVersion: base.electrificationVersion + 1,
  };
  return rebuildBlocks(state);
}

function sceneOf(state: GameState) {
  return buildDetailScene({
    signaling: buildSignalingSnapshot(state),
    segments: state.segments,
    stations: state.stations,
    depots: state.depots,
    segLaa: state.segLaa,
    faults: state.faults,
  });
}

const BEARINGS = [0, 45, 90, 180, 270] as const;

// ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
// SM-4 — Tes zero-gap & match lebar
// ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━

describe('SM-4 — sambungan stasiun ↔ double track: lebar & gap', () => {
  it('satu sumber jarak antar-jalur: stasiun, koridor detail, dan spasi = DETAIL_LANE_HALF_SPACING_M', () => {
    expect(MAIN_TRACK_OFFSET_M).toBe(DETAIL_LANE_HALF_SPACING_M);
    expect(CORRIDOR_LANE_OFFSET_M).toBe(DETAIL_LANE_HALF_SPACING_M);
    expect(DETAIL_LANE_HALF_SPACING_M).toBeGreaterThan(0);
  });

  it('stasiun 2/4/6 peron ↔ koridor double (lurus & miring 15°/30°) di semua bearing: gap < 0,01 m & lebar identik', () => {
    for (const bearingDeg of BEARINGS) {
      for (const angleDeg of [0, 15, 30]) {
        for (const platformTracks of [2, 4, 6]) {
          const state = seamFixture({ bearingDeg, angleDeg, platformTracks });
          const scene = sceneOf(state);
          const layout = scene.stations.find((s) => s.stationId === 'st-1');
          expect(layout).toBeDefined();
          if (!layout) continue;
          const segTail = state.segments.find((s) => s.id === 'seg-tail')!;
          const segHead = state.segments.find((s) => s.id === 'seg-head')!;
          const cutTail = layout.cutConnections.find((c) => c.segmentId === 'seg-tail');
          const cutHead = layout.cutConnections.find((c) => c.segmentId === 'seg-head');
          expect(cutTail).toBeDefined();
          expect(cutHead).toBeDefined();

          // Lebar jalur lurus stasiun = 2 × half spacing (diukur dari titik tengah lurus).
          for (const lane of ['fwd', 'bwd'] as const) {
            const main = layout.rails.find((r) => r.role === 'main' && r.lane === lane);
            expect(main).toBeDefined();
            if (!main) continue;
            const first = main.points[0] as Coord;
            const last = main.points[main.points.length - 1] as Coord;
            const corridorTail = trimCorridorGeometry(
              corridorLaneGeometry(segTail, lane, 'right'),
              0,
              cutTail?.cutM ?? 0,
            );
            const corridorHead = trimCorridorGeometry(
              corridorLaneGeometry(segHead, lane, 'right'),
              cutHead?.cutM ?? 0,
              0,
            );
            expect(corridorTail.length).toBeGreaterThanOrEqual(2);
            expect(corridorHead.length).toBeGreaterThanOrEqual(2);
            // Gap sambungan ujung stasiun ↔ koridor ter-trim < 0,01 m.
            expect(distanceMeters(first, corridorTail[corridorTail.length - 1] as Coord)).toBeLessThan(0.01);
            expect(distanceMeters(last, corridorHead[0] as Coord)).toBeLessThan(0.01);
          }

          // Lebar antara kedua lajur koridor detail = 2 × half spacing (< 0,01 m selisih).
          for (const segId of ['seg-tail', 'seg-head']) {
            const segScene = scene.segments.find((s) => s.segmentId === segId);
            expect(segScene?.laneRails).toHaveLength(2);
            const fwd = segScene?.laneRails.find((l) => l.lane === 'fwd');
            const bwd = segScene?.laneRails.find((l) => l.lane === 'bwd');
            expect(fwd).toBeDefined();
            expect(bwd).toBeDefined();
            if (!fwd || !bwd) continue;
            // Sampel beberapa titik tengah: jarak ke lajur lawan = 2 × half spacing.
            const sample = fwd.points[Math.floor(fwd.points.length / 2)] as Coord;
            const lateralDistance = distancePointToPolyline(sample, bwd.points);
            expect(Math.abs(lateralDistance - 2 * DETAIL_LANE_HALF_SPACING_M)).toBeLessThan(0.01);
          }

          // Garis LAA tengah tepat di tengah (jarak ke kiri = jarak ke kanan).
          for (const segId of ['seg-tail', 'seg-head']) {
            const segScene = scene.segments.find((s) => s.segmentId === segId);
            expect(segScene?.laaLine?.length ?? 0).toBeGreaterThanOrEqual(2);
            const laaFwd = segScene?.laneRails.find((l) => l.lane === 'fwd');
            const laaBwd = segScene?.laneRails.find((l) => l.lane === 'bwd');
            if (!laaFwd || !laaBwd || !segScene?.laaLine) continue;
            const stationMainFwd = layout.rails.find((r) => r.role === 'main' && r.lane === 'fwd');
            const stationMainBwd = layout.rails.find((r) => r.role === 'main' && r.lane === 'bwd');
            for (const point of segScene.laaLine) {
              const dLeft = distancePointToPolyline(point, laaFwd.points);
              const dRight = distancePointToPolyline(point, laaBwd.points);
              const dSFwd = stationMainFwd ? distancePointToPolyline(point, stationMainFwd.points) : Infinity;
              const dSBwd = stationMainBwd ? distancePointToPolyline(point, stationMainBwd.points) : Infinity;
              // Uji titik bagian koridor (di luar Zona 2 transisi Hermite): tepat tengah dua lajur koridor.
              if (Math.min(dSFwd, dSBwd) < 80) continue;
              const diff = Math.abs(dLeft - dRight);
              expect(diff).toBeLessThan(0.05);
              expect(dLeft).toBeGreaterThan(DETAIL_LANE_HALF_SPACING_M - 1);
            }
          }
        }
      }
    }
  });

  it('cabang platform loop: kedua ujung diagonal tepat di titik wesel jalur lurus pasangannya (gap < 0,01 m)', () => {
    for (const platformTracks of [2, 4, 6]) {
      const state = seamFixture({ platformTracks });
      const scene = sceneOf(state);
      const layout = scene.stations[0]!;
      const loopRails = layout.rails.filter((r) => r.role === 'loop');
      expect(loopRails).toHaveLength(platformTracks);
      for (const loop of loopRails) {
        const start = loop.points[0] as Coord;
        const end = loop.points[loop.points.length - 1] as Coord;
        // Titik ujung harus sama dengan salah satu titik wesel (turnouts).
        const startTurnout = layout.turnouts.some((t) => distanceMeters(t, start) < 0.01);
        const endTurnout = layout.turnouts.some((t) => distanceMeters(t, end) < 0.01);
        expect(startTurnout).toBe(true);
        expect(endTurnout).toBe(true);
        // Titik ujung juga harus menempel tepat pada jalur lurus pasangannya (bukan stub).
        const innerCandidates = layout.rails.filter(
          (r) => r.role === 'main' || (r.role === 'loop' && r.id !== loop.id),
        );
        const nearestStart = Math.min(...innerCandidates.map((r) => distancePointToPolyline(start, r.points)));
        const nearestEnd = Math.min(...innerCandidates.map((r) => distancePointToPolyline(end, r.points)));
        expect(nearestStart).toBeLessThan(0.01);
        expect(nearestEnd).toBeLessThan(0.01);
      }
    }
  });

  it('kasus campuran single ↔ double: sisi single memakai Y simetris (kedua rel bertemu di titik tengah), sisi double 1-ke-1', () => {
    const state = seamFixture({ platformTracks: 2, tailTracks: 1, headTracks: 2 });
    const scene = sceneOf(state);
    const layout = scene.stations[0]!;
    const segTail = state.segments.find((s) => s.id === 'seg-tail')!;
    const segHead = state.segments.find((s) => s.id === 'seg-head')!;
    const cutTail = layout.cutConnections.find((c) => c.segmentId === 'seg-tail')!;
    const cutHead = layout.cutConnections.find((c) => c.segmentId === 'seg-head')!;
    const mainFwd = layout.rails.find((r) => r.role === 'main' && r.lane === 'fwd')!;
    const mainBwd = layout.rails.find((r) => r.role === 'main' && r.lane === 'bwd')!;

    // Sisi single (tail): kedua ujung rel utama bertemu di satu titik tengah yang sama.
    const tailFwd = mainFwd.points[0] as Coord;
    const tailBwd = mainBwd.points[0] as Coord;
    expect(distanceMeters(tailFwd, tailBwd)).toBeLessThan(0.01);
    const centerTrim = trimCorridorGeometry(
      segmentGeometryPoints(segTail),
      0,
      cutTail.cutM,
    );
    expect(distanceMeters(tailFwd, centerTrim[centerTrim.length - 1] as Coord)).toBeLessThan(0.01);
    expect(scene.segments.find((s) => s.segmentId === 'seg-tail')?.centerRail?.length ?? 0).toBeGreaterThanOrEqual(2);

    // Sisi double (head): 1-ke-1 ke masing-masing lajur ter-trim.
    for (const lane of ['fwd', 'bwd'] as const) {
      const main = layout.rails.find((r) => r.role === 'main' && r.lane === lane)!;
      const headEnd = main.points[main.points.length - 1] as Coord;
      const laneHead = trimCorridorGeometry(
        corridorLaneGeometry(segHead, lane, 'right'),
        cutHead.cutM,
        0,
      );
      expect(distanceMeters(headEnd, laneHead[0] as Coord)).toBeLessThan(0.01);
    }
  });
});

// ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
// SM-4 — Tes upgrade single → double
// ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━

let cmdSeq = 0;
function cmd(payload: Record<string, unknown>): Command {
  cmdSeq += 1;
  return { ...payload, cmdId: `seam-${cmdSeq}` } as Command;
}
function run(state: GameState, payload: Record<string, unknown>): GameState {
  const result = applyCommand(state, cmd(payload));
  if (!result.result.ok) throw new Error(`Command gagal: ${result.result.error}`);
  return result.state;
}
function tickN(state: GameState, count: number): GameState {
  let current = state;
  for (let i = 0; i < count; i += 1) current = tick(current).state;
  return current;
}

describe('SM-4 — upgrade single → double mengganti sambungan ke 2 lajur simetris tanpa celah', () => {
  it('sebelum upgrade: single center; sesudah upgrade: 2 lane simetris + LAA tepat di tengah + gap < 0,01 m', () => {
    const A: Coord = { lng: 106.8, lat: -6.2 };
    const B: Coord = { lng: 106.82, lat: -6.2 };
    let s = createNewGame({
      mode: 'Sandbox',
      difficulty: 'Normal',
      company: 'Uji Upgrade Seam',
      seed: 909,
      sandbox: {
        unlimitedMoney: false,
        customCash: 1_000_000_000_000_000,
        instantConstruction: true,
        trackCostsInfoOnly: false,
      },
    });
    s = run(s, {
      type: 'buildStation',
      coord: A,
      mode: 'KRL',
      name: 'Stasiun A',
      tracks: 2,
      expectedCost: stationBuildCost('Normal', 2),
    });
    s = run(s, {
      type: 'buildStation',
      coord: B,
      mode: 'KRL',
      name: 'Stasiun B',
      tracks: 2,
      expectedCost: stationBuildCost('Normal', 2),
    });
    s = tickN(s, 2);
    const plan = previewTrackChain(s, null, { waypoints: [A, B], tracks: 1, structure: 'auto' });
    s = run(s, {
      type: 'buildTrackChain',
      request: { waypoints: [A, B], tracks: 1, structure: 'auto', expectedCost: plan.totalCost },
    });
    s = tickN(s, 2);
    const seg = s.segments[0]!;
    s = run(s, {
      type: 'buildLaa',
      segmentId: seg.id,
      expectedCost: estimateLaa(seg, s.meta.difficulty, s.sandbox.instantConstruction).cost,
    });
    s = tickN(s, 2);
    // Pindahkan gardu ke node stasiun A agar LAA berdaya.
    const stationNode = s.nodes.find((n) => Math.abs(n.coord.lng - A.lng) < 1e-6)?.id;
    expect(stationNode).toBeDefined();
    s = tickN(
      run(s, {
        type: 'buildGardu',
        coord: A,
        nodeId: stationNode,
        expectedCost: garduBuildCost(s.meta.difficulty),
      }),
      2,
    );

    const preScene = sceneOf(s);
    const preLayout = preScene.stations.find((st) => st.stationId === s.stations[0]!.id);
    expect(preLayout).toBeDefined();
    if (!preLayout) return;
    const preFwd = preLayout.rails.find((r) => r.role === 'main' && r.lane === 'fwd')!;
    const preBwd = preLayout.rails.find((r) => r.role === 'main' && r.lane === 'bwd')!;
    const preSegScene = preScene.segments.find((sc) => sc.segmentId === seg.id)!;
    expect(preSegScene.laneRails).toHaveLength(0);
    expect(preSegScene.centerRail?.length ?? 0).toBeGreaterThanOrEqual(2);
    expect(preSegScene.laaLine?.length ?? 0).toBeGreaterThanOrEqual(2);

    // Upgrade ke double track.
    const est = estimateUpgradeTrack({
      segment: s.segments[0]!,
      difficulty: s.meta.difficulty,
      instantConstruction: true,
      closeTrack: false,
    });
    s = run(s, {
      type: 'upgradeTrack',
      segmentId: seg.id,
      closeTrack: false,
      expectedCost: est.cost,
    });
    s = tickN(s, 2);
    expect(s.segments[0]?.tracks).toBe(2);

    const postScene = sceneOf(s);
    const postSegScene = postScene.segments.find((sc) => sc.segmentId === seg.id)!;
    expect(postSegScene.autoBlock).toBe(true);
    expect(postSegScene.laneRails).toHaveLength(2);
    expect(postSegScene.laaLine?.length ?? 0).toBeGreaterThanOrEqual(2);
    const postLayout = postScene.stations.find((st) => st.stationId === s.stations[0]!.id)!;
    const laneFwd = postSegScene.laneRails.find((l) => l.lane === 'fwd')!;
    const laneBwd = postSegScene.laneRails.find((l) => l.lane === 'bwd')!;
    // Gap stasiun ↔ koridor < 0,01 m pada kedua lajur (sisi stasiun A = fromNode segmen).
    const postFwd = postLayout.rails.find((r) => r.role === 'main' && r.lane === 'fwd')!;
    const postBwd = postLayout.rails.find((r) => r.role === 'main' && r.lane === 'bwd')!;
    expect(distanceMeters(postFwd.points[postFwd.points.length - 1] as Coord, laneFwd.points[0] as Coord)).toBeLessThan(0.01);
    expect(distanceMeters(postBwd.points[postBwd.points.length - 1] as Coord, laneBwd.points[0] as Coord)).toBeLessThan(0.01);
    // Lebar rel stasiun setelah upgrade = lebar koridor = 2 × half spacing.
    // LAA tepat di tengah (jarak ke kiri = kanan).
    for (const point of postSegScene.laaLine ?? []) {
      const dLeft = distancePointToPolyline(point, laneFwd.points);
      const dRight = distancePointToPolyline(point, laneBwd.points);
      expect(Math.abs(dLeft - dRight)).toBeLessThan(0.05);
    }
    // Sebelum upgrade ujung kedua rel utama stasiun bertemu di titik tengah (single), sesudah
    // upgrade keduanya terpisah 2 × half spacing.
    expect(distanceMeters(preFwd.points[preFwd.points.length - 1] as Coord, preBwd.points[preBwd.points.length - 1] as Coord)).toBeLessThan(0.01);
    expect(distanceMeters(postFwd.points[postFwd.points.length - 1] as Coord, postBwd.points[postBwd.points.length - 1] as Coord)).toBeGreaterThan(10);
  });
});

// ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
// SM-4 — Tes sisi span 350 m berlawanan, eksklusi stasiun, kapsul sinyal
// ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━

describe('SM-4 — span 350 m berlawanan sisi, eksklusi stasiun & posisi kapsul sinyal', () => {
  it('normal lateral span fwd dan bwd berlawanan arah (dot < 0) dan berjarak sama dari sumbu', () => {
    const state = seamFixture({ bearingDeg: 90, angleDeg: 0 });
    const scene = sceneOf(state);
    const segHead = state.segments.find((s) => s.id === 'seg-head')!;
    const segScene = scene.segments.find((s) => s.segmentId === 'seg-head')!;
    const frame = { origin: segHead.from, headingRad: (90 * Math.PI) / 180 };
    const fwdBlock = segScene.blocks
      .filter((b) => b.lane === 'fwd' && b.span !== null)
      .sort((a, b) => a.index - b.index)[0]!;
    const bwdBlock = segScene.blocks
      .filter((b) => b.lane === 'bwd' && b.span !== null)
      .sort((a, b) => a.index - b.index)[0]!;
    expect(fwdBlock.span).not.toBeNull();
    expect(bwdBlock.span).not.toBeNull();
    const fwdLocal = worldToLocal(frame, fwdBlock.span!.labelCoord);
    const bwdLocal = worldToLocal(frame, bwdBlock.span!.labelCoord);
    // Sumbu lokal: +y = kiri arah timur (utara). Span fwd di kanan (y<0), bwd di kiri (y>0).
    expect(Math.sign(fwdLocal.y)).not.toBe(Math.sign(bwdLocal.y));
    const dot = Math.sign(fwdLocal.y) * Math.sign(bwdLocal.y);
    expect(dot).toBeLessThan(0);
    expect(Math.abs(Math.abs(fwdLocal.y) - Math.abs(bwdLocal.y))).toBeLessThan(1.5);
    expect(Math.abs(fwdLocal.y)).toBeGreaterThan(CORRIDOR_LANE_OFFSET_M + SPAN_LINE_OFFSET_M - 3);

    // Kapsul sinyal blok juga harus di sisi berlawanan untuk fwd vs bwd.
    const fwdSig = fwdBlock.signalAnchors[0]?.coord;
    const bwdSig = bwdBlock.signalAnchors[0]?.coord;
    if (fwdSig && bwdSig) {
      const fSigLocal = worldToLocal(frame, fwdSig);
      const bSigLocal = worldToLocal(frame, bwdSig);
      expect(Math.sign(fSigLocal.y)).not.toBe(Math.sign(bSigLocal.y));
    }
  });

  it('0 segmen span visual memotong footprint stasiun + margin transisi', () => {
    for (const platformTracks of [2, 6]) {
      const state = seamFixture({ platformTracks, bearingDeg: 90 });
      const scene = sceneOf(state);
      const layout = scene.stations[0]!;
      const L = layout.halfLengthM;
      const margin = STATION_VISUAL_EXCLUSION_MARGIN_M;
      for (const segScene of scene.segments) {
        const seg = state.segments.find((s) => s.id === segScene.segmentId)!;
        const frame = { origin: layout.origin, headingRad: layout.headingRad };
        // Sisi segmen relatif stasiun.
        const segLocalStart = worldToLocal(frame, seg.from);
        const towardPositive = segLocalStart.x >= 0;
        for (const block of segScene.blocks) {
          if (!block.span) continue;
          for (const point of block.span.points) {
            const local = worldToLocal(frame, point);
            // Tidak boleh ada titik span di dalam footprint stasiun.
            expect(Math.abs(local.x) > L || Math.abs(local.y) > 220).toBe(true);
            // Harus berada di luar zona eksklusi (L + margin) pada arah segmen.
            if (towardPositive) {
              expect(local.x).toBeGreaterThanOrEqual(L + margin - 1.5);
            } else {
              expect(local.x).toBeLessThanOrEqual(-(L + margin) + 1.5);
            }
          }
        }
      }
    }
  });

  it('setiap kapsul sinyal stasiun berada dekat rel miliknya (tidak ada sinyal melayang)', () => {
    for (const platformTracks of [2, 4, 6]) {
      const state = seamFixture({ platformTracks });
      const scene = sceneOf(state);
      const layout = scene.stations[0]!;
      const mainRails = layout.rails.filter((r) => r.role === 'main');
      const loopRails = layout.rails.filter((r) => r.role === 'loop');
      for (const anchor of layout.signalAnchors) {
        if (anchor.kind === 'block') continue;
        const ownRails =
          anchor.kind === 'exit'
            ? loopRails.filter((r) => r.lane === anchor.lane)
            : mainRails.filter((r) => r.lane === anchor.lane);
        const candidates = ownRails.length > 0 ? ownRails : layout.rails;
        const minDist = Math.min(...candidates.map((rail) => distancePointToPolyline(anchor.coord, rail.points)));
        // Tepat SIGNAL_SIDE_OFFSET_M dari rel miliknya (toleransi kecil untuk diagonal loop).
        expect(minDist).toBeLessThan(SIGNAL_SIDE_OFFSET_M + 12);
        expect(minDist).toBeGreaterThan(SIGNAL_SIDE_OFFSET_M - 12);
      }
      // Kapsul entry/through tepat SIGNAL_SIDE_OFFSET_M dari rel lurus utama.
      for (const anchor of layout.signalAnchors.filter((a) => a.kind === 'entry' || a.kind === 'through')) {
        const own = mainRails.find((r) => r.lane === anchor.lane)!;
        const d = distancePointToPolyline(anchor.coord, own.points);
        expect(d).toBeGreaterThan(SIGNAL_SIDE_OFFSET_M - 1);
        expect(d).toBeLessThan(SIGNAL_SIDE_OFFSET_M + 1);
      }
    }
  });

  it('overlay menyembunyikan kapsul sinyal blok koridor yang menumpuk < 46 px dari sinyal stasiun', () => {
    const state = seamFixture({ platformTracks: 2 });
    const scene = sceneOf(state);
    const snap = buildSignalingSnapshot(state);
    const labels: SignalingOverlayLabels = {
      signalTypeEntry: 'Masuk',
      signalTypeThrough: 'Langsung',
      signalTypeExit: 'Keluar',
      signalTypeBlock: 'Blok',
      aspectLabel: 'Aspek',
      aspectGreen: 'Hijau',
      aspectYellow: 'Kuning',
      aspectRed: 'Merah',
      limitLabel: 'Batas',
      modeLabel: 'Mode',
      modeAutoBlock: 'Otomatis 350 m',
      modeSingleTrack: 'Token tunggal',
      modeConventional: 'Konvensional',
      boardTitle: 'Papan',
      boardKindSegment: 'Segmen',
      boardKindThrough: 'Lurus',
      boardKindLoop: 'Loop',
      boardKindSiding: 'Siding',
      boardKindDepotLead: 'Leher depo',
      boardKindDepotTrack: 'Jalur depo',
      statusSingleTrack: 'Single',
      statusConventional: 'Konvensional',
      statusPowerOut: 'Power out',
      reasons: {},
    };
    const stationSignal = scene.signalAnchors.find((a) => {
      const sig = snap.signals.find((s) => s.id === a.signalId);
      return sig?.stationId != null && sig.kind === 'entry';
    });
    expect(stationSignal).toBeDefined();
    if (!stationSignal) return;
    // Proyeksi dunia → layar linear (meter → px): sinyal blok dekat stasiun dibuat 10 px dari sinyal entry.
    const mLon = metersPerDegLon(stationSignal.coord.lat);
    const project = (coord: Coord): { x: number; y: number } => ({
      x: (coord.lng - stationSignal.coord.lng) * mLon * 0.1,
      y: -(coord.lat - stationSignal.coord.lat) * M_PER_DEG_LAT * 0.1,
    });
    const input: SignalingOverlayUpdateInput = {
      scene,
      signals: snap.signals,
      project,
      viewport: { width: 1200, height: 800, zoom: 16.5, bearing: 0, pitch: 0 },
      detailEnabled: true,
      interactive: false,
    };
    const planned = planOverlayElements(input, labels);
    const visibleIds = new Set(planned.elements.filter((el) => el.kind === 'signal').map((el) => el.id));
    expect(visibleIds.has(stationSignal.signalId)).toBe(true);
    // Cari sinyal blok yang diproyeksikan < 46 px dari sinyal stasiun (jika ada) → tidak boleh tampil.
    for (const anchor of scene.signalAnchors) {
      const sig = snap.signals.find((s) => s.id === anchor.signalId);
      if (!sig || sig.kind !== 'block' || sig.stationId != null) continue;
      const p = project(anchor.coord);
      const sp = project(stationSignal.coord);
      const d = Math.hypot(p.x - sp.x, p.y - sp.y);
      if (d < 46) {
        expect(visibleIds.has(sig.id)).toBe(false);
      }
    }
  });

  it('layer jaringan umum menyembunyikan segmen yang sudah dirender detail (hiddenSegmentIds)', () => {
    const state = seamFixture({ platformTracks: 2 });
    const collections = buildNetworkCollections({
      segments: state.segments,
      stations: state.stations,
      depots: state.depots,
      switches: state.switches,
      segLaa: state.segLaa,
      gardus: state.gardus,
      faults: state.faults,
      hiddenSegmentIds: ['seg-head'],
    });
    const segIds = collections.segments.features
      .filter((f) => f.properties['kind'] === 'segment')
      .map((f) => f.properties['id']);
    expect(segIds).not.toContain('seg-head');
    expect(segIds).toContain('seg-tail');
  });
});
