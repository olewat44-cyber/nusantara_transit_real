/**
 * tests/engine/phase4b3-fix7.test.ts — 4B3-FIX7 (poin 1–5 engine).
 *
 * 1. Posisi berhenti di peron (origin & antara, fwd & bwd) — seluruh rangkaian di dalam peron.
 * 2. Stasiun tracks>=3: berhenti wajib jalur belok sebelah jalur langsung, kecepatan ≤40 km/j.
 * 3. Siklus sinyal stasiun deterministik (masuk kuning→merah; dwell merah; keluar merah→kuning
 *    ~2–3 dtk→hijau→berangkat→merah; pelepasan masuk kuning lalu hijau).
 * 4. Rantai sinyal blok aktif setelah stasiun & rebuild save lama (schema tetap 9).
 * 5. Hard anti-SPAD mutlak untuk semua tipe sinyal + fault/undefined + 8×.
 */

import { describe, expect, it } from 'vitest';
import { applyCommand, createNewGame } from '../../src/engine/engine';
import { fleetPurchasePrice, STATION_PLATFORM_HALF_ARC_M } from '../../src/engine/balance';
import { stepShuntingTasks } from '../../src/engine/fleet/shunting';
import { stepServicesTick, assignPathStationTracks } from '../../src/engine/services/runtime';
import {
  computeAllSignalAspects,
  evaluateSignalAspect,
} from '../../src/engine/signaling/aspects';
import { rebuildBlocks, SIGNALING_GRAPH_VERSION } from '../../src/engine/signaling/blocks';
import { deserializeState } from '../../src/engine/save/deserialize';
import { serializeState } from '../../src/engine/save/serialize';
import { recomputeSegmentConnectivity } from '../../src/engine/network';
import type { Command } from '../../src/engine/commands';
import type {
  Coord,
  Depot,
  FleetUnit,
  GameState,
  Segment,
  Station,
  TrackNode,
} from '../../src/engine/types';

const A: Coord = { lng: 106.76, lat: -6.2 };
const B: Coord = { lng: 106.82, lat: -6.2 };
const C: Coord = { lng: 106.9, lat: -6.2 };

function makeUnit(id: string, modelId: string, category: FleetUnit['category']): FleetUnit {
  return {
    id,
    name: id,
    fleetNumber: id.toUpperCase(),
    buildYear: 2020,
    modelId: modelId as FleetUnit['modelId'],
    category,
    status: 'idle',
    depotId: 'dp-1',
    depotTrackIndex: 1,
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

function mkSeg(
  id: string,
  fromNodeId: string,
  toNodeId: string,
  tracks: 1 | 2,
  lengthM: number,
  from: Coord,
  to: Coord,
): Segment {
  return {
    id,
    fromNodeId,
    toNodeId,
    from,
    to,
    geometry: [from, to],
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
  } as Segment;
}

function mkStation(
  id: string,
  name: string,
  nodeId: string,
  coord: Coord,
  platformTracks: number,
  hasThrough: boolean,
): Station {
  return {
    id,
    name,
    coord,
    mode: 'KRL',
    status: 'active',
    platformTracks,
    sidingTracks: 0,
    hasThroughTrack: hasThrough,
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

/**
 * Jaringan uji FIX7:
 *   n0 (depo dp-1) --d1 single 200--> st-a --s1 double 1300--> st-b --s2 double 1400--> st-c
 * st-b dapat diberi 3/4/6 jalur; st-a & st-b punya jalur langsung.
 */
function buildNet(stBPlatformTracks = 4, fast = true, s2LengthM = 1400): GameState {
  const base = createNewGame({
    mode: 'Sandbox',
    difficulty: 'Normal',
    company: 'Uji FIX7',
    seed: 707,
    sandbox: {
      unlimitedMoney: false,
      customCash: 50_000_000_000_000,
      instantConstruction: true,
      trackCostsInfoOnly: false,
    },
  });
  const nodes: TrackNode[] = [
    { id: 'n0', coord: A, kind: 'depot', stationId: null, depotId: 'dp-1' },
    { id: 'n1', coord: A, kind: 'station', stationId: 'st-a', depotId: null },
    { id: 'n2', coord: B, kind: 'station', stationId: 'st-b', depotId: null },
    { id: 'n3', coord: C, kind: 'station', stationId: 'st-c', depotId: null },
  ];
  const segments: Segment[] = [
    mkSeg('d1', 'n0', 'n1', 1, 200, A, A),
    mkSeg('s1', 'n1', 'n2', 2, 1300, A, B),
    mkSeg('s2', 'n2', 'n3', 2, s2LengthM, B, C),
  ];
  const stations: Station[] = [
    mkStation('st-a', 'Stasiun A', 'n1', A, 2, true),
    mkStation('st-b', 'Stasiun B', 'n2', B, stBPlatformTracks, true),
    mkStation('st-c', 'Stasiun C', 'n3', C, 2, false),
  ];
  const conn = recomputeSegmentConnectivity(nodes, segments, stations);
  const depot: Depot = {
    id: 'dp-1',
    name: 'Depo 1',
    coord: A,
    kind: 'small',
    slots: 6,
    status: 'active',
    buildCost: 1,
    builtAtTick: 0,
    constructionProjectId: null,
    upgradingProjectId: null,
    nodeId: 'n0',
  };
  return rebuildBlocks({
    ...base,
    nodes,
    segments: conn.segments,
    stations: conn.stations,
    depots: [depot],
    gardus: [
      {
        id: 'g1',
        name: 'Gardu 1',
        coord: A,
        status: 'active',
        capacityKva: 100000,
        builtAtTick: 0,
        constructionProjectId: null,
        nodeId: 'n0',
        buildCost: 1,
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
      units: { ...base.fleet.units, loco1: makeUnit('loco1', 'CC201', 'diesel') },
    },
    networkVersion: base.networkVersion + 1,
    electrificationVersion: base.electrificationVersion + 1,
    settings: { ...base.settings, trainTimeScale: fast ? 'fast' : 'realistic' },
  });
}

let cmdSeq = 0;
function runCmd(state: GameState, body: Record<string, unknown>): GameState {
  cmdSeq += 1;
  const res = applyCommand(state, { cmdId: `f7-${cmdSeq}`, ...body } as Command);
  if (!res.result.ok) throw new Error(`command gagal: ${res.result.error}`);
  return res.state;
}

function dispatchService(state: GameState, stops: ReadonlyArray<string>): GameState {
  let s = runCmd(state, {
    type: 'buyFleetUnit',
    modelId: 'K3_COACH',
    depotId: 'dp-1',
    count: 4,
    expectedCost: fleetPurchasePrice('K3_COACH', 0, 'Normal') * 4,
  });
  const coachSetId = Object.keys(s.fleet.coachSets ?? {})[0]!;
  s = runCmd(s, {
    type: 'createAndDispatchKajj',
    coachSetId,
    coachDepotId: 'dp-1',
    stopStationIds: [...stops],
  });
  return s;
}

function stepBoth(state: GameState, dt = 6): GameState {
  const a = stepShuntingTasks(state, dt).state;
  return stepServicesTick(a, dt).state;
}

function advanceToService(state: GameState, maxTicks = 8000): GameState {
  let s = state;
  for (let i = 0; i < maxTicks; i += 1) {
    s = stepBoth(s, 6);
    const run = Object.values(s.services.activeRuns)[0];
    if (!run) break;
    if (run.pathKind === 'service' && run.phase === 'dwelling' && run.pathArcM < 10) return s;
  }
  return s;
}

function probeOn(blockId: string, id = 'probe-f7'): NonNullable<GameState['signaling']['testProbes'][number]> {
  return {
    id,
    name: id,
    propulsion: 'electric',
    serviceClass: 'KRL',
    trainLengthM: 60,
    maxSpeedKmh: 0,
    routeId: `route-${id}`,
    blockId,
    offsetM: 20,
    direction: 1,
    speedMs: 0,
    status: 'stopped',
    enteredBlockAtTick: 0,
    waitedTicks: 0,
    totalDistanceM: 20,
    spadCount: 0,
    createdAtTick: 0,
  };
}

const STB_ARC = 1300;
const STC_ARC = 2700;

describe('4B3-FIX7 — 1. posisi berhenti tepat di peron (origin, antara, fwd, bwd)', () => {
  it('dwell st-a (0), st-b (1300) fwd, dan st-b (1300) bwd seluruhnya di dalam peron', () => {
    let s = advanceToService(dispatchService(buildNet(4), ['st-a', 'st-b', 'st-c']));
    const run0 = Object.values(s.services.activeRuns)[0]!;
    expect(run0.phase).toBe('dwelling');
    expect(Math.abs(run0.pathArcM - 0)).toBeLessThanOrEqual(1);
    expect(run0.pathArcM).toBeGreaterThanOrEqual(-STATION_PLATFORM_HALF_ARC_M);

    let dwellAtB: number | null = null;
    let bodyInPlatform = false;
    let visitedC = false;
    let dwellAtBReturn: number | null = null;
    let returnDir = false;
    for (let i = 0; i < 30000; i += 1) {
      s = stepBoth(s, 6);
      const r = Object.values(s.services.activeRuns)[0];
      if (!r) break;
      if (
        r.phase === 'dwelling' &&
        r.pathKind === 'service' &&
        r.nextStopStationId === 'st-b' &&
        r.direction === 1 &&
        dwellAtB === null
      ) {
        dwellAtB = r.pathArcM;
        const len = 4 * 24 + 16 + 4 * 1.4;
        bodyInPlatform =
          r.pathArcM - len >= STB_ARC - STATION_PLATFORM_HALF_ARC_M - 1 &&
          r.pathArcM <= STB_ARC + STATION_PLATFORM_HALF_ARC_M + 1;
      }
      if (r.phase === 'dwelling' && r.nextStopStationId === 'st-c') visitedC = true;
      if (visitedC && r.direction === -1) returnDir = true;
      if (
        returnDir &&
        r.phase === 'dwelling' &&
        r.nextStopStationId === 'st-b' &&
        r.direction === -1
      ) {
        dwellAtBReturn = r.pathArcM;
        break;
      }
    }
    expect(dwellAtB).not.toBeNull();
    expect(Math.abs((dwellAtB ?? 0) - STB_ARC)).toBeLessThanOrEqual(1);
    expect(bodyInPlatform).toBe(true);
    expect(visitedC).toBe(true);
    expect(dwellAtBReturn).not.toBeNull();
    expect(Math.abs((dwellAtBReturn ?? 0) - STB_ARC)).toBeLessThanOrEqual(1);
  }, 60_000);
});

describe('4B3-FIX7 — 2. stasiun tracks>=3 wajib jalur belok sebelah jalur langsung + ≤40 km/j', () => {
  it('assignPathStationTracks: berhenti → k=0 (bukan through -1); lewat → -1; k0 terisi → k berikutnya', () => {
    for (const tracks of [3, 4, 6]) {
      const state = buildNet(tracks);
      const segs = [
        { segmentId: 's1', dir: 'fwd' as const, startArcM: 0, endArcM: 1300 },
        { segmentId: 's2', dir: 'fwd' as const, startArcM: 1300, endArcM: 2700 },
      ];
      const stops = [
        { stationId: 'st-b', arcM: STB_ARC, isStop: true },
        { stationId: 'st-c', arcM: STC_ARC, isStop: true },
      ];
      const assigned = assignPathStationTracks(state, segs, stops, 1);
      expect(assigned['st-b'], `tracks=${tracks}`).toBe(0);
      expect(assigned['st-b']).not.toBe(-1);
      expect(Math.abs((assigned['st-b'] ?? 99) - -1)).toBe(1);
      // Lewat (isStop false) memakai jalur langsung (through).
      const passAssigned = assignPathStationTracks(state, segs, [
        { stationId: 'st-b', arcM: STB_ARC, isStop: false },
      ], 1);
      expect(passAssigned['st-b'], `tracks=${tracks} lewat`).toBe(-1);
      // Jalur belok k=0 terisi probe → pindah ke jalur belok kosong berikutnya (k=1).
      const k0Block = state.signaling.blocks.find(
        (b) => b.stationId === 'st-b' && b.kind === 'platform' && b.lane === 'fwd' && b.index === 0,
      );
      expect(k0Block).toBeDefined();
      const occupiedState: GameState = {
        ...state,
        signaling: { ...state.signaling, testProbes: [probeOn(k0Block!.id)] },
      };
      const nextAssigned = assignPathStationTracks(occupiedState, segs, stops, 1);
      expect(nextAssigned['st-b'], `tracks=${tracks} k0 terisi`).toBe(1);
    }
  });

  it('kecepatan saat masuk/melalui jalur belok & wesel keluar ≤ 40 km/j', () => {
    let s = advanceToService(dispatchService(buildNet(4), ['st-a', 'st-b', 'st-c']));
    let maxInZone = 0;
    let sawZone = false;
    let sawExitZone = false;
    for (let i = 0; i < 20000; i += 1) {
      s = stepBoth(s, 6);
      const r = Object.values(s.services.activeRuns)[0];
      if (!r) break;
      const inApproachZone =
        r.phase === 'running' && r.pathArcM >= STB_ARC - 300 && r.pathArcM <= STB_ARC + 1;
      const inExitZone =
        (r.phase === 'departing_clear' || r.phase === 'running') &&
        r.pathArcM >= STB_ARC &&
        r.pathArcM <= STB_ARC + 300;
      if (inApproachZone || inExitZone) {
        if (inApproachZone) sawZone = true;
        if (inExitZone) sawExitZone = true;
        maxInZone = Math.max(maxInZone, r.speedKmh);
        expect(r.speedKmh).toBeLessThanOrEqual(40.5);
        expect(r.activeSpeedLimitKmh ?? 40).toBeLessThanOrEqual(40);
      }
      if (sawExitZone && r.pathArcM > STB_ARC + 300) break;
    }
    expect(sawZone).toBe(true);
    expect(sawExitZone).toBe(true);
    expect(maxInZone).toBeGreaterThan(0);
    expect(maxInZone).toBeLessThanOrEqual(40.5);
  }, 60_000);
});

describe('4B3-FIX7 — 3. siklus sinyal stasiun deterministik', () => {
  it('masuk kuning → masuk merah saat lewat tiang → dwell merah → keluar kuning ~2,5 dtk → hijau → jalan → keluar merah → masuk kuning/hijau', () => {
    let s = advanceToService(dispatchService(buildNet(4), ['st-a', 'st-b', 'st-c']));
    const entryMast = STB_ARC - STATION_PLATFORM_HALF_ARC_M;
    const exitMast = STB_ARC + STATION_PLATFORM_HALF_ARC_M;

    let sawApproachYellow = false;
    let sawEntryRedAfterPass = false;
    let sawDwellBothRed = false;
    let prepareTicks = 0;
    let sawPrepareYellow = false;
    let sawClearGreen = false;
    let movedAfterGreen = false;
    let sawExitRedAfterPass = false;
    let sawEntryYellowRelease = false;
    let sawEntryGreenAfter = false;
    let speedBeforeGreen = 0;
    let exitWasGreen = false;

    for (let i = 0; i < 20000; i += 1) {
      s = stepBoth(s, 6);
      const r = Object.values(s.services.activeRuns)[0];
      if (!r) break;
      const aspects = computeAllSignalAspects(s, { inferOwnRoute: true });
      const entry = aspects['sig-entry-st-b-fwd']?.aspect;
      const exit = aspects['sig-exit-st-b-fwd']?.aspect;

      if (r.phase === 'running' && r.direction === 1 && r.pathArcM < entryMast && r.pathArcM > entryMast - 120) {
        if (entry === 'yellow' && exit === 'red') sawApproachYellow = true;
      }
      if (r.phase === 'running' && r.direction === 1 && r.pathArcM >= entryMast + 1 && r.pathArcM <= entryMast + 80) {
        if (entry === 'red' && exit === 'red') sawEntryRedAfterPass = true;
      }
      if (
        r.phase === 'dwelling' &&
        r.direction === 1 &&
        r.nextStopStationId === 'st-b' &&
        Math.abs(r.pathArcM - STB_ARC) < 1
      ) {
        if (entry === 'red' && exit === 'red') sawDwellBothRed = true;
      }
      if (r.phase === 'departing_prepare' && r.direction === 1 && Math.abs(r.pathArcM - STB_ARC) < 1) {
        prepareTicks += 1;
        if (exit === 'yellow') sawPrepareYellow = true;
        expect(r.speedKmh).toBe(0);
        speedBeforeGreen = r.speedKmh;
      }
      if (r.phase === 'departing_clear' && r.direction === 1 && exit === 'green') {
        sawClearGreen = true;
        exitWasGreen = true;
      }
      if (
        exitWasGreen &&
        (r.phase === 'departing_clear' || r.phase === 'running') &&
        r.direction === 1 &&
        r.pathArcM > STB_ARC + 20 &&
        r.pathArcM < exitMast
      ) {
        if (r.speedKmh > 0) movedAfterGreen = true;
      }
      if (r.direction === 1 && r.phase === 'running' && r.pathArcM >= exitMast + 1 && r.pathArcM <= exitMast + 120) {
        if (exit === 'red') sawExitRedAfterPass = true;
      }
      if (
        r.direction === 1 &&
        r.phase === 'running' &&
        r.pathArcM > exitMast + STATION_PLATFORM_HALF_ARC_M &&
        r.pathArcM < STC_ARC - 400
      ) {
        if (entry === 'yellow' && exit !== 'green') sawEntryYellowRelease = true;
        if (entry === 'green') sawEntryGreenAfter = true;
      }
      if (r.phase === 'dwelling' && r.nextStopStationId === 'st-c') break;
    }
    expect(sawApproachYellow).toBe(true);
    expect(sawEntryRedAfterPass).toBe(true);
    expect(sawDwellBothRed).toBe(true);
    expect(sawPrepareYellow).toBe(true);
    expect(prepareTicks).toBeGreaterThanOrEqual(10);
    expect(prepareTicks).toBeLessThanOrEqual(25);
    expect(speedBeforeGreen).toBe(0);
    expect(sawClearGreen).toBe(true);
    expect(movedAfterGreen).toBe(true);
    expect(sawExitRedAfterPass).toBe(true);
    expect(sawEntryYellowRelease).toBe(true);
    expect(sawEntryGreenAfter).toBe(true);
  }, 60_000);

  it('blok depan terisi saat akan berangkat → Sinyal keluar tetap merah & kereta tidak berangkat', () => {
    let s = advanceToService(dispatchService(buildNet(4), ['st-a', 'st-b', 'st-c']));
    // Majukan sampai dwell di st-b.
    for (let i = 0; i < 15000; i += 1) {
      s = stepBoth(s, 6);
      const r = Object.values(s.services.activeRuns)[0];
      if (!r) break;
      if (r.phase === 'dwelling' && r.nextStopStationId === 'st-b') break;
    }
    const exitSig = s.signaling.signals.find((sg) => sg.id === 'sig-exit-st-b-fwd')!;
    const governed = exitSig.governedBlockIds[0]!;
    let blocked: GameState = { ...s, signaling: { ...s.signaling, testProbes: [probeOn(governed)] } };
    for (let i = 0; i < 500; i += 1) {
      blocked = stepBoth(blocked, 6);
      const r = Object.values(blocked.services.activeRuns)[0]!;
      expect(r.speedKmh).toBe(0);
      expect(Math.abs(r.pathArcM - STB_ARC)).toBeLessThan(1);
      const aspects = computeAllSignalAspects(blocked, { inferOwnRoute: true });
      expect(aspects['sig-exit-st-b-fwd']?.aspect).toBe('red');
    }
    // Probe pergi → akhirnya berangkat melewati exit mast.
    const freed: GameState = { ...blocked, signaling: { ...blocked.signaling, testProbes: [] } };
    let departed = false;
    let cur = freed;
    for (let i = 0; i < 1000; i += 1) {
      cur = stepBoth(cur, 6);
      const r = Object.values(cur.services.activeRuns)[0]!;
      if (r.phase === 'running' && r.pathArcM > STB_ARC + STATION_PLATFORM_HALF_ARC_M) {
        departed = true;
        break;
      }
    }
    expect(departed).toBe(true);
  }, 60_000);
});

describe('4B3-FIX7 — 4. rantai sinyal blok aktif setelah stasiun & rebuild save lama', () => {
  it('sinyal blok s2 berubah green → red → yellow → green berurutan saat kereta melintas', () => {
    const net = buildNet(4, true, 2100);
    let s = advanceToService(dispatchService(net, ['st-a', 'st-b', 'st-c']));
    const blockSigIds = ['sig-blk-s2-fwd-1', 'sig-blk-s2-fwd-2', 'sig-blk-s2-fwd-3'];
    for (const id of blockSigIds) {
      expect(s.signaling.signals.some((sg) => sg.id === id), id).toBe(true);
    }
    const history: Record<string, string[]> = {};
    for (const id of blockSigIds) history[id] = [];
    let leftB = false;
    for (let i = 0; i < 20000; i += 1) {
      s = stepBoth(s, 6);
      const r = Object.values(s.services.activeRuns)[0];
      if (!r) break;
      if (r.pathArcM > STB_ARC + 5) leftB = true;
      if (!leftB) continue;
      const aspects = computeAllSignalAspects(s, { inferOwnRoute: true });
      for (const id of blockSigIds) {
        const a = aspects[id]?.aspect ?? 'missing';
        const arr = history[id]!;
        if (arr[arr.length - 1] !== a) arr.push(a);
      }
      if (r.phase === 'dwelling' && r.nextStopStationId === 'st-c') break;
    }
    for (const id of blockSigIds) {
      const h = history[id]!;
      expect(h, `${id} history=${h.join('→')}`).toContain('red');
      const rIdx = h.indexOf('red');
      expect(h.slice(rIdx), `${id} after red: ${h.join('→')}`).toContain('yellow');
      const yIdx = h.indexOf('yellow', rIdx);
      expect(yIdx).toBeGreaterThanOrEqual(0);
      expect(h.slice(yIdx + 1), `${id} after yellow: ${h.join('→')}`).toContain('green');
    }
  }, 60_000);

  it('save lama graphVersion 2 → deserialize rebuildBlocks (graphVersion 3) tanpa ubah schema 9', () => {
    const base = buildNet(4);
    const stale: GameState = {
      ...base,
      signaling: {
        ...base.signaling,
        graphVersion: 2,
        signals: base.signaling.signals.map((sg) =>
          sg.id.startsWith('sig-blk-') ? { ...sg, nextSignalIds: [], nextBlockIds: [] } : sg,
        ),
      },
    };
    const json = serializeState(stale);
    const loaded = deserializeState(json);
    expect(loaded.ok).toBe(true);
    if (!loaded.ok) return;
    expect(loaded.schemaVersion).toBe(9);
    expect(loaded.state.signaling.graphVersion).toBe(SIGNALING_GRAPH_VERSION);
    expect(SIGNALING_GRAPH_VERSION).toBeGreaterThanOrEqual(3);
const blk = loaded.state.signaling.signals.find((sg) => sg.id === 'sig-blk-s2-fwd-1');
    expect(blk).toBeDefined();
    expect(blk?.nextSignalIds.length ?? 0).toBeGreaterThan(0);
    expect(blk?.upstreamSignalIds?.length ?? 0).toBeGreaterThan(0);
  });
});

describe('4B3-FIX7 — 5. hard anti-SPAD mutlak (semua tipe sinyal, fault/undefined, 8×)', () => {
  function serviceRunState(): { state: GameState; runId: string } {
    let s = advanceToService(dispatchService(buildNet(4), ['st-a', 'st-b', 'st-c']));
    // Majukan sampai service running di awal s1 (lepas platform st-a).
    for (let i = 0; i < 2000; i += 1) {
      s = stepBoth(s, 6);
      const r = Object.values(s.services.activeRuns)[0];
      if (r && r.phase === 'running' && r.pathArcM > 300) break;
    }
    return { state: s, runId: Object.keys(s.services.activeRuns)[0]! };
  }

  function placeRunBefore(state: GameState, runId: string, arc: number): GameState {
    const run = state.services.activeRuns[runId]!;
    const placed = { ...run, pathArcM: arc, currentArcM: arc, speedKmh: 100, targetSpeedKmh: 100, phase: 'running' as const };
    return {
      ...state,
      services: { ...state.services, activeRuns: { ...state.services.activeRuns, [runId]: placed } },
    };
  }

  const cases: Array<{ name: string; signalId: string; mastArc: number; fault: 'missingBlock' | 'undefinedGov' }> = [
    { name: 'entry', signalId: 'sig-entry-st-b-fwd', mastArc: STB_ARC - STATION_PLATFORM_HALF_ARC_M, fault: 'missingBlock' },
    { name: 'exit', signalId: 'sig-exit-st-b-fwd', mastArc: STB_ARC + STATION_PLATFORM_HALF_ARC_M, fault: 'missingBlock' },
    { name: 'through', signalId: 'sig-through-st-b-fwd', mastArc: STB_ARC + STATION_PLATFORM_HALF_ARC_M, fault: 'missingBlock' },
    { name: 'block', signalId: 'sig-blk-s1-fwd-2', mastArc: 700, fault: 'missingBlock' },
  ];

  for (const c of cases) {
    it(`sinyal ${c.name} error/rusak saat 100 km/j (8×) → 0 SPAD (≤ tiang−2, speed 0)`, () => {
      const base = serviceRunState();
      let s = placeRunBefore(base.state, base.runId, c.mastArc - 120);
      // Rusakkan sinyal target: referensi blok hilang → kegagalan verifikasi (fault).
      const corrupted: GameState = {
        ...s,
        signaling: {
          ...s.signaling,
          signals: s.signaling.signals.map((sg) =>
            sg.id === c.signalId
              ? c.fault === 'missingBlock'
                ? { ...sg, governedBlockIds: ['blk-tidak-ada'] }
                : ({ ...sg, governedBlockIds: undefined } as unknown as typeof sg)
              : sg,
          ),
        },
      };
      s = corrupted;
      let stopped = false;
      let maxArc = 0;
      for (let i = 0; i < 400; i += 1) {
        s = stepBoth(s, 6);
        const r = Object.values(s.services.activeRuns)[0]!;
        maxArc = Math.max(maxArc, r.pathArcM);
        expect(r.pathArcM).toBeLessThanOrEqual(c.mastArc - 2 + 1e-3);
        if (r.speedKmh === 0) {
          stopped = true;
          expect(r.pathArcM).toBeLessThanOrEqual(c.mastArc - 2 + 1e-3);
          break;
        }
      }
      expect(stopped).toBe(true);
      expect(maxArc).toBeLessThanOrEqual(c.mastArc - 2 + 1e-3);
    });
  }

  it('signalDegraded (gangguan) diperlakukan MERAH fail-safe: berhenti sebelum tiang', () => {
    const base = serviceRunState();
    const targetId = 'sig-blk-s1-fwd-2';
    const mastArc = 700;
    let s = placeRunBefore(base.state, base.runId, mastArc - 120);
    s = {
      ...s,
      signaling: {
        ...s.signaling,
        signalDegradedAreas: [
          {
            id: 'sd-f7',
            areaId: 'area-f7',
            affectedSegmentIds: ['s1'],
            startedTick: 0,
            endsTick: 999999,
            durationTicks: 999999,
            repairCost: 1,
            status: 'active',
            resolvedTick: null,
            testTriggered: true,
          },
        ],
      },
    };
    let stopped = false;
    for (let i = 0; i < 400; i += 1) {
      s = stepBoth(s, 6);
      const r = Object.values(s.services.activeRuns)[0]!;
      expect(r.pathArcM).toBeLessThanOrEqual(mastArc - 2 + 1e-3);
      if (r.speedKmh === 0) {
        stopped = true;
        break;
      }
    }
    expect(stopped).toBe(true);
    expect(targetId).toBe('sig-blk-s1-fwd-2');
  });

  it('undefined aspect / sinyal tanpa blok terjaga dianggap fault → berhenti sebelum tiang', () => {
    const base = serviceRunState();
    const mastArc = 700;
    let s = placeRunBefore(base.state, base.runId, mastArc - 80);
    s = {
      ...s,
      signaling: {
        ...s.signaling,
        signals: s.signaling.signals.map((sg) =>
          sg.id === 'sig-blk-s1-fwd-2'
            ? ({ ...sg, governedBlockIds: null } as unknown as typeof sg)
            : sg,
        ),
      },
    };
    let stopped = false;
    for (let i = 0; i < 200; i += 1) {
      s = stepBoth(s, 6);
      const r = Object.values(s.services.activeRuns)[0]!;
      expect(r.pathArcM).toBeLessThanOrEqual(mastArc - 2 + 1e-3);
      if (r.speedKmh === 0) {
        stopped = true;
        expect(['signal_fault', 'red_signal']).toContain(r.blockingReason);
        break;
      }
    }
    expect(stopped).toBe(true);
  });

  it('aspek sinyal blok pada blok terisi = merah (stopRequired)', () => {
    const s = buildNet(4);
    const probeBlock = s.signaling.blocks.find(
      (b) => b.segmentId === 's1' && b.lane === 'fwd' && b.index === 1,
    )!;
    const withProbe: GameState = {
      ...s,
      signaling: { ...s.signaling, testProbes: [probeOn(probeBlock.id)] },
    };
    const detail = evaluateSignalAspect(withProbe, 'sig-blk-s1-fwd-1');
    expect(detail.aspect).toBe('red');
    expect(detail.stopRequired).toBe(true);
  });
});
