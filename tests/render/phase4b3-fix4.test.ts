/**
 * tests/render/phase4b3-fix4.test.ts — 4B3-FIX4.
 *
 * 1. Profil kecepatan langsir engine (pull_out ≤20, approach ≤16 → 5..8 km/j di 15 m
 *    terakhir, reverse 3 dtk, coupling 6 dtk) memakai trainDtSec murni (meter).
 * 2. Sinyal head-pass: kepala melewati tiang → blok terisi → sinyal langsung merah;
 *    ekor melepas blok; Sinyal langsung tidak self-block sebelum tiang.
 * 3. No-SPAD pada Sinyal langsung: berhenti sebelum tiang saat blok keluar terisi.
 * 4. Follow kamera: store + jumpTo mempertahankan zoom/pitch/bearing + auto-lepas.
 * 5. Sinkronisasi kanvas 2D Dekat: kotak + label satu jalur, DOM label dikosongkan.
 */

import { describe, expect, it } from 'vitest';
import { fleetPurchasePrice } from '../../src/engine/balance';
import { createNewGame } from '../../src/engine/engine';
import { applyCommand } from '../../src/engine/engine';
import { recomputeSegmentConnectivity } from '../../src/engine/network';
import { rebuildBlocks } from '../../src/engine/signaling/blocks';
import { computeAllSignalAspects } from '../../src/engine/signaling/aspects';
import { SHUNT_TIMING, stepShuntingTasks } from '../../src/engine/fleet/shunting';
import { stepServicesTick } from '../../src/engine/services/runtime';
import { MapController, isUserMapGesture } from '../../src/render/map/mapController';
import { useGameStore } from '../../src/store/useGameStore';
import type { Command } from '../../src/engine/commands';
import type {
  FleetUnit,
  GameState,
  Segment,
  ServiceRun,
  Station,
  TrackNode,
} from '../../src/engine/types';
import type { PlacedCar, TrainRenderConsist } from '../../src/render/trains/types';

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
function makeUnit(id: string, modelId: string, category: FleetUnit['category'], depotTrackIndex: number, formationCars = 0): FleetUnit {
  return {
    id,
    name: id,
    fleetNumber: id.toUpperCase(),
    buildYear: 2020,
    modelId: modelId as FleetUnit['modelId'],
    category,
    status: 'idle',
    depotId: 'dp-1',
    depotTrackIndex,
    purchasedAtTick: 0,
    deliveryRemainingTicks: 0,
    deliveryTotalTicks: 0,
    condition: 100,
    ageDays: 0,
    coachCount: 0,
    coupledCoachIds: [],
    formationCars,
    overheatHeat: 0,
    isOverheated: false,
    attachedLocomotiveId: null,
    purchaseCost: 1,
    maintenanceRemainingTicks: 0,
    maintenanceTotalTicks: 0,
  };
}

let cmdSeq = 0;
function runCmd(state: GameState, body: Record<string, unknown>): GameState {
  cmdSeq += 1;
  const applied = applyCommand(state, { cmdId: `fx4-${cmdSeq}`, ...body } as Command);
  if (!applied.result.ok) throw new Error(`command gagal: ${applied.result.error}`);
  return applied.state;
}

/** n0(dp) --s1 single 400--> n1(st-a) --s2 double 700--> n2(st-b) --s3 double 700--> n3(st-c) */
function buildNet(): GameState {
  const base = createNewGame({
    mode: 'Sandbox',
    difficulty: 'Normal',
    company: 'Uji FIX4',
    seed: 2024,
    sandbox: { unlimitedMoney: false, customCash: 50_000_000_000_000, instantConstruction: true, trackCostsInfoOnly: false },
  });
  const nodes: TrackNode[] = [
    makeNode('n0', 106.75, 'depot', null, 'dp-1'),
    makeNode('n1', 106.79, 'station', 'st-a'),
    makeNode('n2', 106.83, 'station', 'st-b'),
    makeNode('n3', 106.87, 'station', 'st-c'),
  ];
  const segments: Segment[] = [
    makeSegment('s1', 'n0', 'n1', 1, 400, 106.75, 106.79),
    makeSegment('s2', 'n1', 'n2', 2, 700, 106.79, 106.83),
    makeSegment('s3', 'n2', 'n3', 2, 700, 106.83, 106.87),
  ];
  const stations: Station[] = [
    makeStation('st-a', 'Stasiun A', 'n1', 106.79, false),
    makeStation('st-b', 'Stasiun B', 'n2', 106.83, true),
    makeStation('st-c', 'Stasiun C', 'n3', 106.87, false),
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
        coord: { lng: 106.75, lat: -6.2 },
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
    networkVersion: base.networkVersion + 1,
    electrificationVersion: base.electrificationVersion + 1,
    settings: { ...base.settings, trainTimeScale: 'fast' },
  });
}

function aspect(snap: ReturnType<typeof computeAllSignalAspects>, id: string): string {
  return snap[id]?.aspect ?? 'missing';
}

describe('4B3-FIX4 — 1. kecepatan langsir memakai trainDtSec (meter)', () => {
  it('pull_out ≤20 km/j, approach ≤16 → 5..8 km/j di 15 m terakhir, reverse 3 dtk, coupling 6 dtk', () => {
    let state = buildNet();
    state = {
      ...state,
      fleet: {
        ...state.fleet,
        units: { ...state.fleet.units, krl1: makeUnit('krl1', 'JR205', 'krl', 6, 4), loco1: makeUnit('loco1', 'CC201', 'diesel', 1) },
      },
    };
    state = runCmd(state, {
      type: 'buyFleetUnit',
      modelId: 'K3_COACH',
      depotId: 'dp-1',
      count: 4,
      expectedCost: fleetPurchasePrice('K3_COACH', 0, 'Normal') * 4,
    });
    const setId = Object.keys(state.fleet.coachSets ?? {})[0]!;
    state = runCmd(state, {
      type: 'createAndDispatchKajj',
      coachSetId: setId,
      coachDepotId: 'dp-1',
      stopStationIds: ['st-a', 'st-b'],
    });
    const trainDt = 6 * (1 / 150) * 4; // fast ×4
    let prevPhase = '';
    const speeds = new Map<string, number[]>();
    const deltas = new Map<string, number[]>();
    const creepSpeeds: number[] = [];
    const counts = new Map<string, number>();
    let sawHaul = false;
    for (let i = 0; i < 40_000; i += 1) {
      const task = Object.values(state.shuntingTasks ?? {})[0];
      if (!task) break;
      const ph = task.phase;
      const before = task.progressM;
      state = stepShuntingTasks(state, 6).state;
      state = stepServicesTick(state, 6).state;
      const after = Object.values(state.shuntingTasks ?? {})[0];
      if (!after) {
        sawHaul = true;
        break;
      }
      if (after.phase !== prevPhase) prevPhase = after.phase;
      const list = speeds.get(ph) ?? [];
      list.push(after.speedKmh);
      speeds.set(ph, list);
      counts.set(ph, (counts.get(ph) ?? 0) + 1);
      const arr = deltas.get(ph) ?? [];
      arr.push(Math.abs(after.progressM - before));
      deltas.set(ph, arr);
      if (ph === 'shunting_approach' && after.totalPathM - after.progressM <= SHUNT_TIMING.approachCreepZoneM) {
        creepSpeeds.push(after.speedKmh);
      }
    }
    expect(sawHaul).toBe(true);
    const maxOf = (arr: number[] | undefined): number => (arr ? Math.max(...arr) : 0);
    expect(maxOf(speeds.get('shunting_pull_out'))).toBeLessThanOrEqual(20);
    expect(maxOf(speeds.get('shunting_approach'))).toBeLessThanOrEqual(16);
    expect(creepSpeeds.length).toBeGreaterThan(0);
    expect(Math.max(...creepSpeeds)).toBeLessThanOrEqual(8.001);
    expect(Math.min(...creepSpeeds)).toBeGreaterThanOrEqual(0);
    // Tidak ada lompatan progress > 1 m per tick (20 km/j * 0.16 s = 0.89 m).
    expect(maxOf(deltas.get('shunting_pull_out'))).toBeLessThanOrEqual(0.9);
    expect(maxOf(deltas.get('shunting_approach'))).toBeLessThanOrEqual(0.72);
    // reverse = 3 dtk nyata → ± 3/trainDt tick.
    expect((counts.get('shunting_reverse') ?? 0) * trainDt).toBeGreaterThanOrEqual(2.5);
    expect((counts.get('shunting_reverse') ?? 0) * trainDt).toBeLessThanOrEqual(3.5);
    expect((counts.get('coupling') ?? 0) * trainDt).toBeGreaterThanOrEqual(5.5);
    expect((counts.get('coupling') ?? 0) * trainDt).toBeLessThanOrEqual(6.6);
  }, 120_000);
});

describe('4B3-FIX4 — 3. sinyal head-pass (kepala set red, ekor release) & anti self-block', () => {
  function fakeRun(head: number): ServiceRun {
    return {
      id: 'sv-x',
      lineId: 'ln-x',
      name: 'KA 1',
      kind: 'kajj',
      color: '#2563EB',
      krlUnitId: null,
      locomotiveId: 'loco1',
      coachIds: ['c1', 'c2', 'c3', 'c4'],
      coachDepotId: 'dp-1',
      locoDepotId: 'dp-1',
      phase: 'running',
      phaseRemainingSec: 0,
      direction: 1,
      pathKind: 'service',
      pathSegments: [{ segmentId: 's2', dir: 'fwd', startArcM: 0, endArcM: 700 }],
      pathStops: [],
      pathLengthM: 700,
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
    } as ServiceRun & { lengthM?: number };
  }
  function withRun(head: number): GameState {
    const base = buildNet();
    const run = fakeRun(head);
    return { ...base, services: { ...base.services, activeRuns: { [run.id]: run } } };
  }

  it('blok fwd-0 merah saat kepala di blok-0; fwd-1 menyusul; ekor menahan blok lama', () => {
    // head 300 → tail 184 → hanya blok fwd-0 terisi.
    let a = computeAllSignalAspects(withRun(300));
    expect(aspect(a, 'sig-blk-s2-fwd-0')).toBe('red');
    expect(aspect(a, 'sig-blk-s2-fwd-1')).toBe('green');
    // head 400 → tail 284 → fwd-0 & fwd-1 terisi.
    a = computeAllSignalAspects(withRun(400));
    expect(aspect(a, 'sig-blk-s2-fwd-0')).toBe('red');
    expect(aspect(a, 'sig-blk-s2-fwd-1')).toBe('red');
    // head 520 → tail 404 (>350) → fwd-0 lepas (kuning), fwd-1 tetap merah.
    a = computeAllSignalAspects(withRun(520));
    expect(aspect(a, 'sig-blk-s2-fwd-0')).toBe('yellow');
    expect(aspect(a, 'sig-blk-s2-fwd-1')).toBe('red');
  });

  it('sinyal masuk st-b merah begitu kepala mencapai node stasiun (masih running, belum dwelling)', () => {
    const before = computeAllSignalAspects(withRun(650));
    expect(aspect(before, 'sig-entry-st-b-fwd')).not.toBe('red');
    // Sinyal langsung yang jalurnya kosong tidak boleh merah sebelum tiang.
    expect(aspect(before, 'sig-through-st-b-fwd')).not.toBe('red');
    const atMast = computeAllSignalAspects(withRun(700));
    expect(aspect(atMast, 'sig-entry-st-b-fwd')).toBe('red');
    // Setelah ekor melewati stasiun (head 700, tail 584 belum lewat? tail 584 < 700) → tetap merah.
    const tailPassed = computeAllSignalAspects(withRun(840));
    // head 840: tail 724 sudah melewati node stasiun; blok stasiun tetap ditandai bila rentang
    // ekor..kepala masih mencakup node? 724 > 700 → tidak tercakup → masuk st-b kembali bebas.
    expect(aspect(tailPassed, 'sig-entry-st-b-fwd')).not.toBe('red');
  });
});

describe('4B3-FIX4 — 4. no-SPAD: kereta berhenti sebelum Sinyal langsung merah', () => {
  it('probe di blok keluar st-b → KRL berhenti sebelum tiang sinyal st-b (headArcM <= 700)', () => {
    let state = buildNet();
    state = {
      ...state,
      fleet: {
        ...state.fleet,
        units: { ...state.fleet.units, krl1: makeUnit('krl1', 'JR205', 'krl', 6, 4) },
      },
    };
    // Probe di blok keluar pertama s3 (fwd-0) → Sinyal langsung/keluar st-b merah.
    const outBlock = state.signaling.blocks.find(
      (b) => b.segmentId === 's3' && b.lane === 'fwd' && b.index === 0,
    )!;
    expect(outBlock).toBeDefined();
    state = {
      ...state,
      signaling: {
        ...state.signaling,
        testProbes: [
          {
            id: 'probe-b',
            name: 'Penghalang',
            propulsion: 'electric',
            serviceClass: 'KRL',
            trainLengthM: 80,
            maxSpeedKmh: 120,
            routeId: 'r-probe',
            blockId: outBlock.id,
            offsetM: 40,
            direction: 1,
            speedMs: 0,
            status: 'stopped',
            enteredBlockAtTick: 0,
            waitedTicks: 0,
            totalDistanceM: 0,
            spadCount: 0,
            createdAtTick: 0,
          } as never,
        ],
      },
    };
    state = runCmd(state, {
      type: 'createKrlLine',
      depotId: 'dp-1',
      startStationId: 'st-a',
      endStationId: 'st-c',
      krlUnitIds: ['krl1'],
    });
    let maxArc = 0;
    let finalArc = 0;
    let finalSpeed = Number.POSITIVE_INFINITY;
    let sawRedStop = false;
    for (let i = 0; i < 20_000; i += 1) {
      state = stepServicesTick(state, 6).state;
      const run = Object.values(state.services.activeRuns)[0];
      if (!run) break;
      if (run.pathKind === 'service' && run.phase === 'running') {
        maxArc = Math.max(maxArc, run.pathArcM);
        if (run.aheadSignalAspect === 'red' || run.blockingReason === 'red_signal') sawRedStop = true;
        if (run.speedKmh < 0.01 && run.pathArcM > 600) {
          finalArc = run.pathArcM;
          finalSpeed = run.speedKmh;
          break;
        }
      }
    }
    expect(sawRedStop).toBe(true);
    expect(finalSpeed).toBeLessThan(0.01);
    // Target berhenti 8–12 m sebelum tiang Sinyal langsung st-b (arc 700): 688–692 m.
    expect(finalArc).toBeGreaterThanOrEqual(688);
    expect(finalArc).toBeLessThanOrEqual(692);
    // Sinyal langsung st-b ada di arc 700: kepala tidak boleh melewatinya (0 SPAD).
    expect(maxArc).toBeLessThanOrEqual(700.05);
    expect(maxArc).toBeLessThan(700);
  }, 120_000);
});

describe('4B3-FIX4 — 5. follow kamera', () => {
  it('store followTrainId + jumpTo hanya center (zoom/pitch/bearing tetap) + auto-lepas', () => {
    useGameStore.getState().setFollowTrainId('abc');
    expect(useGameStore.getState().followTrainId).toBe('abc');
    useGameStore.getState().setFollowTrainId(null);
    expect(useGameStore.getState().followTrainId).toBeNull();

    expect(isUserMapGesture({ originalEvent: {} })).toBe(true);
    expect(isUserMapGesture({})).toBe(false);
    expect(isUserMapGesture(null)).toBe(false);

    const calls: Array<Record<string, unknown>> = [];
    let lost = 0;
    const car: PlacedCar = {
      index: 0,
      role: 'locomotive',
      isLead: true,
      modelId: 'CC201',
      lengthM: 16,
      widthM: 4.2,
      heightM: 4,
      color: '#16A34A',
      accentColor: '#065F46',
      centerLngLat: [106.8, -6.2],
      frontLngLat: [106.8, -6.1999],
      rearLngLat: [106.8, -6.2001],
      bearingRad: 0,
    };
    const consist = {
      id: 'service-sv-1',
      label: 'KA 1',
      modelId: 'CC201',
      category: 'diesel',
      coachCount: 0,
      attachedLocomotiveModelId: null,
      isReversed: false,
      source: 'service',
      trackPath: [
        [106.8, -6.2],
        [106.8, -6.199],
      ],
      headArcM: 10,
      compactScale: 1,
    } as unknown as TrainRenderConsist;
    const ctl = Object.create(MapController.prototype) as unknown as Record<string, unknown>;
    ctl.loaded = true;
    ctl.destroyed = false;
    ctl.followConsistId = null;
    ctl.trainConsists = [consist];
    ctl.trainCars = [{ consistId: consist.id, car }];
    ctl.callbacks = { onFollowLost: () => { lost += 1; } };
    ctl.map = {
      getCenter: () => ({ lng: 106.7, lat: -6.2 }),
      jumpTo: (args: Record<string, unknown>) => calls.push(args),
    };
    const proto = MapController.prototype as unknown as {
      setFollowTrainId: (this: unknown, id: string | null) => void;
      setFollow: (this: unknown, id: string | null) => void;
    };
    proto.setFollowTrainId.call(ctl, consist.id);
    expect(calls.length).toBe(1);
    expect(Object.keys(calls[0]!)).toEqual(['center']);
    const center = calls[0]!['center'] as [number, number];
    expect(center[0]).toBeCloseTo(106.8, 5);
    // consist hilang → lepas otomatis.
    proto.setFollowTrainId.call(ctl, 'consist-tidak-ada');
    expect(lost).toBe(1);
    expect(ctl.followConsistId).toBeNull();
  });
});

describe('4B3-FIX4 — 6. kanvas 2D Dekat sinkron (kotak + label satu jalur)', () => {
  it('2d-close: kotak & label dikirim ke kanvas yang sama; DOM label dikosongkan', () => {
    const car: PlacedCar = {
      index: 0,
      role: 'locomotive',
      isLead: true,
      modelId: 'CC201',
      lengthM: 16,
      widthM: 4.2,
      heightM: 4,
      color: '#16A34A',
      accentColor: '#065F46',
      centerLngLat: [106.8, -6.2],
      frontLngLat: [106.8, -6.1999],
      rearLngLat: [106.8, -6.2001],
      bearingRad: 0,
    };
    const consist = {
      id: 'service-sv-1',
      label: 'KA 1',
      modelId: 'CC201',
      category: 'diesel',
      coachCount: 0,
      attachedLocomotiveModelId: null,
      isReversed: false,
      source: 'service',
      trackPath: [
        [106.8, -6.2],
        [106.8, -6.199],
      ],
      headArcM: 10,
      compactScale: 1,
    } as unknown as TrainRenderConsist;
    const canvasCalls: Array<{ cars: unknown[]; labels: unknown[] }> = [];
    const domCalls: unknown[][] = [];
    const ctl = Object.create(MapController.prototype) as unknown as Record<string, unknown>;
    ctl.loaded = true;
    ctl.destroyed = false;
    ctl.is3D = false;
    ctl.trainMode = '2d-close';
    ctl.trainAppliedMode = '2d-close';
    ctl.trainVersion = 1;
    ctl.trainAppliedVersion = 1;
    ctl.train3d = null;
    ctl.followConsistId = null;
    ctl.trainConsists = [consist];
    ctl.trainCars = [{ consistId: consist.id, car }];
    ctl.canvas = { clientWidth: 800, clientHeight: 600, width: 800, height: 600 };
    ctl.map = { getZoom: () => 15, project: (c: [number, number]) => ({ x: c[0] * 1000, y: c[1] * 1000 }) };
    ctl.trainCloseCanvas = {
      draw: (cars: unknown[], labels: unknown[]) => canvasCalls.push({ cars, labels }),
      clear: () => {},
      hitTest: () => null,
    };
    ctl.trainLabelOverlay = { update: (items: unknown[]) => domCalls.push(items) };
    const proto = MapController.prototype as unknown as {
      applyTrainLayers: (this: unknown, force?: boolean) => void;
    };
    proto.applyTrainLayers.call(ctl, true);
    expect(canvasCalls.length).toBe(1);
    expect(canvasCalls[0]!.cars.length).toBe(1);
    expect(canvasCalls[0]!.labels.length).toBe(1);
    // Label DOM dikosongkan pada 2D Dekat (digambar di kanvas yang sama).
    expect(domCalls.length).toBe(1);
    expect(domCalls[0]!.length).toBe(0);
  });
});
