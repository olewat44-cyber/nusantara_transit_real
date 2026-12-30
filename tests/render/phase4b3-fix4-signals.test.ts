/**
 * tests/render/phase4b3-fix4-signals.test.ts — 4B3-FIX4 poin 3 & 4.
 *
 * Topologi: n0 --s1 single 200--> n1(st-a) --s2 double 1400 (4 blok 350 m)--> n2(st-b,
 * hasThroughTrack) --s3 double 700--> n3(st-c).
 *
 *  - HEAD SETS RED: kepala lewat tiang → blok langsung terisi → sinyal (termasuk
 *    `Sinyal masuk`) langsung merah SEBELUM dwelling.
 *  - TAIL RELEASES: ekor (panjang rangkaian) melepas blok lama.
 *  - Anti self-block: `Sinyal langsung` tidak merah sebelum tiang saat blok keluar kosong.
 *  - Propagasi red→yellow→green.
 *  - Bypass throttle 10 Hz SimHost saat aspek sinyal berubah.
 */

import { describe, expect, it } from 'vitest';
import { createNewGame } from '../../src/engine/engine';
import { recomputeSegmentConnectivity } from '../../src/engine/network';
import { rebuildBlocks } from '../../src/engine/signaling/blocks';
import { computeAllSignalAspects, computeOccupiedBlocks, runTrainLengthM } from '../../src/engine/signaling/aspects';
import { SimHost } from '../../src/worker/simHost';
import type { WorkerToUiMessage } from '../../src/worker/protocol';
import type {
  FleetUnit,
  GameState,
  Segment,
  ServiceRun,
  Station,
  TrackNode,
} from '../../src/engine/types';

function makeNode(id: string, lng: number, kind: TrackNode['kind'], stationId: string | null = null, depotId: string | null = null): TrackNode {
  return { id, coord: { lng, lat: -6.2 }, kind, stationId, depotId };
}
function makeSegment(id: string, from: string, to: string, tracks: 1 | 2, lengthM: number, lngFrom: number, lngTo: number): Segment {
  return {
    id,
    fromNodeId: from,
    toNodeId: to,
    from: { lng: lngFrom, lat: -6.2 },
    to: { lng: lngTo, lat: -6.2 },
    geometry: [
      { lng: lngFrom, lat: -6.2 },
      { lng: lngTo, lat: -6.2 },
    ],
    tracks,
    structure: 'atGrade',
    status: 'active',
    speedClassKmh: 120,
    speedLimitKmh: 120,
    electrified: true,
    lengthM,
    buildCost: 1,
    terrainMix: [],
    constructionProjectId: null,
    builtAtTick: 0,
    connectedToStation: true,
    usable: true,
    capacityFactor: 1,
    satisfactionPenaltyPerDay: 0,
    upgrade: null,
  };
}
function makeStation(id: string, name: string, nodeId: string, lng: number, hasThroughTrack: boolean): Station {
  return {
    id,
    name,
    coord: { lng, lat: -6.2 },
    mode: 'KRL',
    status: 'active',
    platformTracks: 2,
    sidingTracks: 0,
    hasThroughTrack,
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
function makeUnit(id: string, modelId: string, category: FleetUnit['category']): FleetUnit {
  return {
    id,
    name: id,
    fleetNumber: id.toUpperCase(),
    buildYear: 2020,
    modelId: modelId as FleetUnit['modelId'],
    category,
    status: 'assigned',
    depotId: 'dp-1',
    depotTrackIndex: 0,
    purchasedAtTick: 0,
    deliveryRemainingTicks: 0,
    deliveryTotalTicks: 0,
    condition: 100,
    ageDays: 0,
    coachCount: 0,
    coupledCoachIds: [],
    formationCars: 0,
    overheatHeat: 0,
    isOverheated: false,
    attachedLocomotiveId: null,
    purchaseCost: 1,
    maintenanceRemainingTicks: 0,
    maintenanceTotalTicks: 0,
  };
}

/** n0(dp) --s1 single 200--> st-a --s2 double 1400--> st-b(through) --s3 double 700--> st-c. */
function buildSignalNet(): GameState {
  const base = createNewGame({
    mode: 'Sandbox',
    difficulty: 'Normal',
    company: 'Uji Sinyal FIX4',
    seed: 404,
    sandbox: { unlimitedMoney: false, customCash: 50_000_000_000_000, instantConstruction: true, trackCostsInfoOnly: false },
  });
  const nodes: TrackNode[] = [
    makeNode('n0', 106.74, 'depot', null, 'dp-1'),
    makeNode('n1', 106.76, 'station', 'st-a'),
    makeNode('n2', 106.83, 'station', 'st-b'),
    makeNode('n3', 106.89, 'station', 'st-c'),
  ];
  const segments: Segment[] = [
    makeSegment('s1', 'n0', 'n1', 1, 200, 106.74, 106.76),
    makeSegment('s2', 'n1', 'n2', 2, 1400, 106.76, 106.83),
    makeSegment('s3', 'n2', 'n3', 2, 700, 106.83, 106.89),
  ];
  const stations: Station[] = [
    makeStation('st-a', 'Stasiun A', 'n1', 106.76, false),
    makeStation('st-b', 'Stasiun B', 'n2', 106.83, true),
    makeStation('st-c', 'Stasiun C', 'n3', 106.89, false),
  ];
  const conn = recomputeSegmentConnectivity(nodes, segments, stations);
  return rebuildBlocks({
    ...base,
    nodes,
    segments: conn.segments,
    stations: conn.stations,
    depots: [
      {
        id: 'dp-1',
        name: 'Depo 1',
        coord: { lng: 106.74, lat: -6.2 },
        kind: 'small',
        slots: 6,
        status: 'active',
        buildCost: 1,
        builtAtTick: 0,
        constructionProjectId: null,
        upgradingProjectId: null,
        nodeId: 'n0',
      },
    ],
    segLaa: segments.map((sg, i) => ({
      id: `laa-${i}`,
      segmentId: sg.id,
      status: 'active' as const,
      installedAtTick: 0,
      constructionProjectId: null,
      powered: true,
      distanceToGarduM: 100,
      poweredByGarduId: 'g1',
    })),
    fleet: {
      ...base.fleet,
      units: {
        ...base.fleet.units,
        loco1: makeUnit('loco1', 'CC201', 'diesel'),
      },
    },
    networkVersion: base.networkVersion + 1,
    electrificationVersion: base.electrificationVersion + 1,
    settings: { ...base.settings, trainTimeScale: 'fast' },
  });
}

function fakeRun(head: number, coachCount = 4): ServiceRun {
  return {
    id: 'sv-sig',
    lineId: 'ln-sig',
    name: 'KA Sinyal',
    kind: 'kajj',
    color: '#2563EB',
    krlUnitId: null,
    locomotiveId: 'loco1',
    coachIds: Array.from({ length: coachCount }, (_, i) => `c${i + 1}`),
    coachDepotId: 'dp-1',
    locoDepotId: 'dp-1',
    phase: 'running',
    phaseRemainingSec: 0,
    direction: 1,
    pathKind: 'service',
    pathSegments: [{ segmentId: 's2', dir: 'fwd', startArcM: 0, endArcM: 1400 }],
    pathStops: [],
    pathLengthM: 1400,
    pathArcM: head,
    directionArc: 1,
    speedKmh: 60,
    targetSpeedKmh: 60,
    routeIndex: 0,
    currentSegmentId: 's2',
    currentArcM: head,
    nextStopStationId: 'st-b',
    lastPassedStationId: 'st-a',
    blockingReason: 'none',
    awaitingLocoReason: null,
    departureDelaySec: 0,
  } as ServiceRun;
}

function withRun(base: GameState, run: ServiceRun | null): GameState {
  return {
    ...base,
    services: {
      ...base.services,
      activeRuns: run ? { [run.id]: run } : {},
    },
  };
}

function aspectOf(state: GameState, id: string): string {
  return computeAllSignalAspects(state)[id]?.aspect ?? 'missing';
}

describe('4B3-FIX4 — 3. sinyal head-pass, tail release, anti self-block, propagasi', () => {
  const base = buildSignalNet();

  it('topologi: s2 = 4 blok 350 m, st-b punya blok through + Sinyal masuk/langsung/keluar', () => {
    const s2Blocks = base.signaling.blocks
      .filter((b) => b.segmentId === 's2' && b.lane === 'fwd')
      .sort((a, b) => a.startOffsetM - b.startOffsetM);
    expect(s2Blocks.map((b) => [b.startOffsetM, b.endOffsetM])).toEqual([
      [0, 350],
      [350, 700],
      [700, 1050],
      [1050, 1400],
    ]);
    const sigIds = new Set(base.signaling.signals.map((s) => s.id));
    for (const id of [
      'sig-blk-s2-fwd-0',
      'sig-blk-s2-fwd-1',
      'sig-blk-s2-fwd-2',
      'sig-blk-s2-fwd-3',
      'sig-entry-st-b-fwd',
      'sig-through-st-b-fwd',
    ]) {
      expect(sigIds.has(id), `sinyal ${id} ada`).toBe(true);
    }
    const stationBlocks = base.signaling.blocks.filter(
      (b) => b.stationId === 'st-b' && (b.kind === 'through' || b.kind === 'platform'),
    );
    expect(stationBlocks.some((b) => b.kind === 'through' && b.lane === 'fwd')).toBe(true);
    // Koordinat tiang sinyal st-b berjarak < 1 m dari batas blok (node st-b / ujung s2).
    const stB = base.stations.find((s) => s.id === 'st-b')!;
    const mast = base.signaling.signals.find((s) => s.id === 'sig-entry-st-b-fwd')!;
    const dLat = (mast.lonLat.lat - stB.coord.lat) * 111_320;
    const dLon = (mast.lonLat.lng - stB.coord.lng) * 111_320 * Math.cos((stB.coord.lat * Math.PI) / 180);
    expect(Math.hypot(dLat, dLon)).toBeLessThan(1);
  });

  it('head 1300..1399 → Sinyal masuk belum merah; head 1400/1401/1402 → merah sebelum dwelling', () => {
    const len = runTrainLengthM(base, fakeRun(0));
    expect(len).toBeGreaterThan(110);
    expect(len).toBeLessThan(125);
    for (const head of [1300, 1350, 1399]) {
      const st = withRun(base, fakeRun(head));
      expect(aspectOf(st, 'sig-entry-st-b-fwd'), `head ${head}`).not.toBe('red');
      // Sinyal langsung juga belum merah selama blok keluar s3 kosong & kepala < tiang.
      expect(aspectOf(st, 'sig-through-st-b-fwd'), `head ${head} through`).not.toBe('red');
    }
    for (const head of [1400, 1401, 1402]) {
      const st = withRun(base, fakeRun(head));
      expect(aspectOf(st, 'sig-entry-st-b-fwd'), `head ${head}`).toBe('red');
    }
    // Kepala di 1400 masih fase running (belum dwelling) — blok stasiun sudah terisi.
    const atMast = withRun(base, fakeRun(1400));
    const occupied = computeOccupiedBlocks(atMast);
    const throughBlock = atMast.signaling.blocks.find(
      (b) => b.stationId === 'st-b' && b.kind === 'through' && b.lane === 'fwd',
    );
    expect(throughBlock).toBeDefined();
    expect(occupied.has(throughBlock!.id)).toBe(true);
  });

  it('propagasi red→yellow→green & ekor melepas blok', () => {
    // head 1020 → tail 902.4 → blok-2 terisi (blok-1, blok-0 bebas).
    const a = computeAllSignalAspects(withRun(base, fakeRun(1020)));
    expect(a['sig-blk-s2-fwd-2']?.aspect).toBe('red');
    expect(a['sig-blk-s2-fwd-1']?.aspect).toBe('yellow');
    expect(a['sig-blk-s2-fwd-0']?.aspect).toBe('green');
    expect(a['sig-blk-s2-fwd-3']?.aspect).toBe('green');

    // head 1170 → tail 1052.4 (>1050) → blok-2 dilepas ekor; blok-3 terisi.
    const b = computeAllSignalAspects(withRun(base, fakeRun(1170)));
    expect(b['sig-blk-s2-fwd-3']?.aspect).toBe('red');
    // Blok-2 sudah tidak merah (dilepas ekor): kuning karena sinyal berikutnya merah.
    expect(b['sig-blk-s2-fwd-2']?.aspect).toBe('yellow');
    expect(b['sig-blk-s2-fwd-1']?.aspect).toBe('green');
    expect(b['sig-blk-s2-fwd-0']?.aspect).toBe('green');

    // Rangkaian lebih pendek (1 gerbong) → ekor lebih cepat lepas: head 1120 → tail ~1057.
    const short = withRun(base, fakeRun(1120, 1));
    const c = computeAllSignalAspects(short);
    expect(c['sig-blk-s2-fwd-2']?.aspect).not.toBe('red');
  });

  it('anti self-block: Sinyal langsung tidak merah sebelum tiang saat blok keluar kosong (0 merah palsu)', () => {
    for (const head of [700, 900, 1020, 1170, 1300, 1399]) {
      const st = withRun(base, fakeRun(head));
      expect(aspectOf(st, 'sig-through-st-b-fwd'), `head ${head}`).not.toBe('red');
    }
  });
});

describe('4B3-FIX4 — 4. SimHost bypass throttle 10 Hz saat aspek sinyal berubah', () => {
  it('snapshot langsung dikirim pada step yang mengubah aspek walau interval 10 Hz belum lewat', () => {
    const base = buildSignalNet();
    // Rangkaian panjang 4 gerbong; head 1399 → satu tick berikutnya kepala melewati tiang 1400.
    const run: ServiceRun = { ...fakeRun(1399), speedKmh: 80, targetSpeedKmh: 80 };
    const state = withRun(base, run);
    let nowMs = 10_000;
    const snapshots: Array<{ atMs: number; aspects: Record<string, string> }> = [];
    const host = new SimHost({
      now: () => nowMs,
      post: (msg: WorkerToUiMessage) => {
        if (msg.type === 'snapshot') {
          snapshots.push({
            atMs: nowMs,
            aspects: msg.snapshot.signaling.aspects as Record<string, string>,
          });
        }
      },
    });
    host.handleMessage({ type: 'init', cmdId: 'init', state, regionData: null });
    host.handleMessage({ type: 'setSpeed', cmdId: 'speed', speed: 1 });
    expect(aspectOf(state, 'sig-entry-st-b-fwd')).not.toBe('red');
    const baselineCount = snapshots.length;
    expect(baselineCount).toBeGreaterThanOrEqual(1);
    const baselineAt = snapshots[baselineCount - 1]!.atMs;
    // Hanya 33 ms (jauh < 100 ms interval 10 Hz); tick 6 dtk × fast ×4.
    for (let i = 0; i < 8; i += 1) {
      nowMs += 33;
      host.step();
      const last = snapshots[snapshots.length - 1];
      if (last && last.aspects['sig-entry-st-b-fwd'] === 'red') break;
    }
    const redIdx = snapshots.findIndex(
      (s, i) => i >= baselineCount && s.aspects['sig-entry-st-b-fwd'] === 'red',
    );
    expect(redIdx).toBeGreaterThanOrEqual(baselineCount);
    const redSnap = snapshots[redIdx]!;
    // Snapshot merah dikirim pada step 33 ms itu juga (bukan menunggu interval 10 Hz).
    expect(redSnap.atMs - baselineAt).toBeLessThan(100);
    expect(redSnap.atMs - baselineAt).toBeGreaterThan(0);
  });
});
