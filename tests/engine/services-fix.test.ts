/**
 * tests/engine/services-fix.test.ts — Tahap 4B2-FIX: CoachSet, langsir tanpa teleport, migrasi v8.
 */

import { describe, expect, it } from 'vitest';
import { fleetPurchasePrice, SAVE_SCHEMA_VERSION } from '../../src/engine/balance';
import { applyCommand, createNewGame, tick } from '../../src/engine/engine';
import { SHUNT_TIMING, SHUNT_YARD } from '../../src/engine/fleet/shunting';
import { computeDepotUsedSlots } from '../../src/engine/fleet';
import { validateState } from '../../src/engine/save/validate';
import { stepServicesTick } from '../../src/engine/services/runtime';
import { stepShuntingTasks } from '../../src/engine/fleet/shunting';
import { computeAllSignalAspects } from '../../src/engine/signaling/aspects';
import { deserializeState } from '../../src/engine/save/deserialize';
import { serializeState } from '../../src/engine/save/serialize';
import { buildDepotParkedConsists } from '../../src/render/trains/trainGeometry';
import { recomputeSegmentConnectivity } from '../../src/engine/network';
import { rebuildBlocks } from '../../src/engine/signaling/blocks';
import type { Command } from '../../src/engine/commands';
import type { Coord, Depot, FleetUnit, GameState, Segment, Station, TrackNode } from '../../src/engine/types';

const A: Coord = { lng: 106.8, lat: -6.2 };
const B: Coord = { lng: 106.81, lat: -6.2 };

let seq = 0;
function cmd(body: Record<string, unknown>): Command {
  seq += 1;
  return { cmdId: `fx-${seq}`, ...body } as Command;
}
function run(state: GameState, body: Record<string, unknown>): GameState {
  const applied = applyCommand(state, cmd(body));
  if (!applied.result.ok) throw new Error(`command gagal: ${applied.result.error}`);
  return applied.state;
}
function tickN(state: GameState, n: number): GameState {
  let s = state;
  for (let i = 0; i < n; i += 1) s = tick(s).state;
  return s;
}

function makeNet(): GameState {
  const base = createNewGame({
    mode: 'Sandbox',
    difficulty: 'Normal',
    company: 'PT Fix',
    seed: 9,
    sandbox: { unlimitedMoney: false, customCash: 50_000_000_000_000, instantConstruction: true, trackCostsInfoOnly: false },
  });
  const node = (id: string, coord: Coord, kind: TrackNode['kind'], stationId: string | null = null, depotId: string | null = null): TrackNode => ({
    id,
    coord,
    kind,
    stationId,
    depotId,
  });
  const seg = (id: string, fromNodeId: string, toNodeId: string, lengthM: number): Segment =>
    ({
      id,
      fromNodeId,
      toNodeId,
      from: A,
      to: B,
      tracks: 2,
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
    }) as Segment;
  const station = (id: string, name: string, coord: Coord, nodeId: string): Station => ({
    id,
    name,
    coord,
    mode: 'KRL',
    status: 'active',
    platformTracks: 2,
    sidingTracks: 0,
    hasThroughTrack: false,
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
  });
  const depot: Depot = {
    id: 'depA',
    name: 'Depo A',
    coord: A,
    kind: 'small',
    slots: 12,
    status: 'active',
    buildCost: 1,
    builtAtTick: 0,
    constructionProjectId: null,
    upgradingProjectId: null,
    nodeId: 'nDepotA',
  };
  const nodes: TrackNode[] = [
    node('nA', A, 'station', 'st-a'),
    node('nB', B, 'station', 'st-b'),
    node('nDepotA', A, 'depot', null, 'depA'),
  ];
  const segments: Segment[] = [seg('s1', 'nA', 'nB', 1100), seg('dA', 'nDepotA', 'nA', 200)];
  const stations: Station[] = [station('st-a', 'Stasiun A', A, 'nA'), station('st-b', 'Stasiun B', B, 'nB')];
  const conn = recomputeSegmentConnectivity(nodes, segments, stations);
  return rebuildBlocks({
    ...base,
    nodes,
    segments: conn.segments,
    stations: conn.stations,
    depots: [depot],
    segLaa: segments.map((sg, i) => ({
      id: 'laa-' + i,
      segmentId: sg.id,
      status: 'active' as const,
      installedAtTick: 0,
      constructionProjectId: null,
      powered: true,
      distanceToGarduM: 100,
      poweredByGarduId: 'g1',
    })),
    networkVersion: 1,
  });
}

function locoUnit(): FleetUnit {
  return {
    id: 'locoA',
    name: 'CC 201 83 01',
    fleetNumber: 'CC 201 83 01',
    buildYear: 1983,
    modelId: 'CC201',
    category: 'diesel',
    status: 'idle',
    depotId: 'depA',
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

describe('4B2-FIX — CoachSet 1 rangkaian utuh', () => {
  it('beli batch 6 K3 → 1 CoachSet berisi 6 gerbong unik, 1 slot depo, parkir menyatu tanpa lokomotif', () => {
    let s = makeNet();
    s = run(s, {
      type: 'buyFleetUnit',
      modelId: 'K3_COACH',
      depotId: 'depA',
      count: 6,
      expectedCost: fleetPurchasePrice('K3_COACH', 0, 'Normal') * 6,
    });
    const sets = Object.values(s.fleet.coachSets ?? {});
    expect(sets).toHaveLength(1);
    expect(sets[0]?.coachIds).toHaveLength(6);
    const coaches = sets[0]!.coachIds.map((id) => s.fleet.units[id]!);
    expect(coaches.map((c) => c.fleetNumber)).toEqual([
      'K3 0 26 01',
      'K3 0 26 02',
      'K3 0 26 03',
      'K3 0 26 04',
      'K3 0 26 05',
      'K3 0 26 06',
    ]);
    expect(coaches.every((c) => c.coachSetId === sets[0]!.id)).toBe(true);
    expect(computeDepotUsedSlots(s, 'depA')).toBe(1);
    expect(validateState(s).violations).toEqual([]);

    const sidings = [
      {
        depotId: 'depA',
        trackIndex: 1,
        points: [
          [A.lng, A.lat],
          [A.lng, A.lat + 0.0014],
        ] as ReadonlyArray<readonly [number, number]>,
      },
    ];
    const consists = buildDepotParkedConsists({
      units: coaches.map((c) => ({
        id: c.id,
        name: c.fleetNumber,
        modelId: c.modelId,
        category: c.category,
        coachCount: 0,
        depotId: c.depotId,
        status: c.status,
        attachedLocomotiveId: null,
        coachSetId: c.coachSetId ?? null,
      })),
      sidings,
    });
    expect(consists).toHaveLength(1);
    expect(consists[0]?.category).toBe('coach');
    expect(consists[0]?.coachCount).toBe(6);
  });

  it('Pisah 4 + 2 lalu Gabung kembali jadi 6', () => {
    let s = makeNet();
    s = run(s, {
      type: 'buyFleetUnit',
      modelId: 'K3_COACH',
      depotId: 'depA',
      count: 6,
      expectedCost: fleetPurchasePrice('K3_COACH', 0, 'Normal') * 6,
    });
    const setId = Object.keys(s.fleet.coachSets ?? {})[0]!;
    s = run(s, { type: 'splitCoachSet', coachSetId: setId, splitAt: 4 });
    const afterSplit = Object.values(s.fleet.coachSets ?? {});
    expect(afterSplit).toHaveLength(2);
    expect(afterSplit.map((x) => x.coachIds.length).sort((a, b) => a - b)).toEqual([2, 4]);
    const partA = afterSplit.find((x) => x.coachIds.length === 4)!;
    const partB = afterSplit.find((x) => x.coachIds.length === 2)!;
    s = run(s, { type: 'mergeCoachSets', sourceSetId: partB.id, targetSetId: partA.id });
    const afterMerge = Object.values(s.fleet.coachSets ?? {});
    expect(afterMerge).toHaveLength(1);
    expect(afterMerge[0]?.coachIds).toHaveLength(6);
    expect(validateState(s).violations).toEqual([]);
  });
});

describe('4B2-FIX — langsir nyata tanpa teleport', () => {
  it('coupleCoachSet: tick 0 belum terangkai, lokomotif melintasi leher & coupling tanpa loncatan', () => {
    let s = makeNet();
    s = { ...s, fleet: { ...s.fleet, units: { locoA: locoUnit() } } };
    s = run(s, {
      type: 'buyFleetUnit',
      modelId: 'K3_COACH',
      depotId: 'depA',
      count: 6,
      expectedCost: fleetPurchasePrice('K3_COACH', 0, 'Normal') * 6,
    });
    const setId = Object.keys(s.fleet.coachSets ?? {})[0]!;
    s = run(s, { type: 'coupleCoachSet', coachSetId: setId });
    expect(s.fleet.units['locoA']?.coupledCoachIds).toEqual([]);
    expect(s.fleet.units['locoA']?.status).toBe('shunting');
    expect(s.fleet.coachSets?.[setId]?.status).toBe('awaiting_pickup');
    const taskId = Object.keys(s.shuntingTasks ?? {})[0]!;
    expect(taskId).toBeTruthy();

    const maxPerTick = (SHUNT_TIMING.maxSpeedKmh / 3.6) * 6 + 0.01;
    let prevProgress = 0;
    let sawCoupling = false;
    let sawReverse = false;
    let coupled = 0;
    for (let i = 0; i < 15000; i += 1) {
      s = tick(s).state;
      const task = s.shuntingTasks?.[taskId];
      if (task) {
        const delta = Math.abs(task.progressM - prevProgress);
        expect(delta).toBeLessThanOrEqual(maxPerTick);
        prevProgress = task.progressM;
        if (task.phase === 'shunting_reverse') sawReverse = true;
        if (task.phase === 'coupling') sawCoupling = true;
        // Selama langsir, gerbong belum terangkai.
        expect(s.fleet.units['locoA']?.coupledCoachIds.length ?? 0).toBe(0);
      } else {
        coupled = s.fleet.units['locoA']?.coupledCoachIds.length ?? 0;
        break;
      }
    }
    expect(sawReverse).toBe(true);
    expect(sawCoupling).toBe(true);
    expect(coupled).toBe(6);
    expect(s.fleet.units['locoA']?.status).toBe('idle');
    expect(s.fleet.coachSets?.[setId]?.attachedLocomotiveId).toBe('locoA');
    expect(validateState(s).violations).toEqual([]);
  });

  it('KAJJ depo sama: melewati fase langsir sebelum hauling_out & running', () => {
    let s = makeNet();
    s = { ...s, fleet: { ...s.fleet, units: { locoA: locoUnit() } } };
    s = run(s, {
      type: 'buyFleetUnit',
      modelId: 'K3_COACH',
      depotId: 'depA',
      count: 4,
      expectedCost: fleetPurchasePrice('K3_COACH', 0, 'Normal') * 4,
    });
    const setId = Object.keys(s.fleet.coachSets ?? {})[0]!;
    s = run(s, {
      type: 'createAndDispatchKajj',
      coachSetId: setId,
      coachDepotId: 'depA',
      stopStationIds: ['st-a', 'st-b'],
    });
    let sawShunting = false;
    let sawCoupling = false;
    let sawHauling = false;
    for (let i = 0; i < 15000; i += 1) {
      s = tick(s).state;
      const r = Object.values(s.services.activeRuns)[0];
      if (!r) continue;
      if (r.phase === 'shunting_pull_out' || r.phase === 'shunting_approach' || r.phase === 'shunting_reverse') {
        sawShunting = true;
        expect(s.fleet.units['locoA']?.coupledCoachIds.length ?? 0).toBe(0);
      }
      if (r.phase === 'coupling') sawCoupling = true;
      if (r.phase === 'hauling_out') {
        sawHauling = true;
        expect(s.fleet.units['locoA']?.coupledCoachIds.length).toBe(4);
        break;
      }
    }
    expect(sawShunting).toBe(true);
    expect(sawCoupling).toBe(true);
    expect(sawHauling).toBe(true);
    expect(validateState(s).violations).toEqual([]);
  });
});

describe('4B2-FIX — migrasi v1→v8 & roundtrip di tengah langsir', () => {
  it('schemaVersion 8, save v1 dimigrasi & save mid-shunting roundtrip', () => {
    expect(SAVE_SCHEMA_VERSION).toBe(9);
    let s = makeNet();
    s = { ...s, fleet: { ...s.fleet, units: { locoA: locoUnit() } } };
    s = run(s, {
      type: 'buyFleetUnit',
      modelId: 'K3_COACH',
      depotId: 'depA',
      count: 4,
      expectedCost: fleetPurchasePrice('K3_COACH', 0, 'Normal') * 4,
    });
    const setId = Object.keys(s.fleet.coachSets ?? {})[0]!;
    s = run(s, { type: 'coupleCoachSet', coachSetId: setId });
    s = tickN(s, 3);
    const midTask = Object.values(s.shuntingTasks ?? {})[0]!;
    expect(['shunting_pull_out', 'shunting_reverse', 'shunting_approach']).toContain(midTask.phase);
    const loaded = deserializeState(serializeState(s));
    expect(loaded.ok).toBe(true);
    if (!loaded.ok) return;
    expect(loaded.state.shuntingTasks).toEqual(s.shuntingTasks);
    let after = loaded.state;
    for (let i = 0; i < 15000; i += 1) {
      after = tick(after).state;
      if (Object.keys(after.shuntingTasks ?? {}).length === 0) break;
    }
    expect(after.fleet.units['locoA']?.coupledCoachIds).toHaveLength(4);
    expect(validateState(after).violations).toEqual([]);

    const fresh = createNewGame({ mode: 'Sandbox', difficulty: 'Normal', company: 'Migrasi', seed: 1 });
    const env = JSON.parse(serializeState(fresh)) as {
      schemaVersion: number;
      savedAtGameTick: number;
      state: Record<string, unknown>;
    };
    env.schemaVersion = 1;
    env.state['schemaVersion'] = 1;
    env.state['services'] = [];
    delete env.state['shuntingTasks'];
    const migrated = deserializeState(JSON.stringify(env));
    expect(migrated.ok).toBe(true);
    if (!migrated.ok) return;
    expect(migrated.state.schemaVersion).toBe(9);
    expect(migrated.state.services).toBeDefined();
  });
});

describe('4B3 — kalibrasi laju, sinyal merah & powerOut', () => {
  it('laju kereta 1× terkendali (<=250 m per detik nyata) dan dwell/sinyal terbaca', () => {
    let s = makeNet();
    const krl: FleetUnit = {
      ...locoUnit(),
      id: 'krl1',
      fleetNumber: 'JR 205 14 01',
      modelId: 'JR205',
      category: 'krl',
      formationCars: 4,
    };
    s = { ...s, fleet: { ...s.fleet, units: { krl1: krl } } };
    s = run(s, {
      type: 'createKrlLine',
      depotId: 'depA',
      startStationId: 'st-a',
      endStationId: 'st-b',
      krlUnitIds: ['krl1'],
    });
    const startArcRun = Object.values(s.services.activeRuns)[0]!;
    const startArc = startArcRun.pathArcM;
    // 25 tick = 1 detik nyata pada 1×.
    for (let i = 0; i < 25; i += 1) s = tick(s).state;
    const r = Object.values(s.services.activeRuns)[0]!;
    const moved = Math.abs(r.pathArcM - startArc);
    expect(moved).toBeLessThanOrEqual(250);
    expect(r.activeSpeedLimitKmh ?? 100).toBeGreaterThan(0);
  });

  it('powerOut: KRL berhenti (blockingReason power_out), diesel tetap melaju', () => {
    const fault = {
      id: 'f1',
      segmentId: 's1',
      status: 'active',
      startedAtTick: 0,
      repairCost: 1,
      durationTicks: 99999,
      sensorAssisted: false,
    } as never;

    // ── KRL: berhenti saat powerOut ──
    let k = makeNet();
    const krl: FleetUnit = {
      ...locoUnit(),
      id: 'krl1',
      fleetNumber: 'JR 205 14 01',
      modelId: 'JR205',
      category: 'krl',
      formationCars: 4,
    };
    k = { ...k, fleet: { ...k.fleet, units: { krl1: krl } }, faults: [fault] };
    k = run(k, {
      type: 'createKrlLine',
      depotId: 'depA',
      startStationId: 'st-a',
      endStationId: 'st-b',
      krlUnitIds: ['krl1'],
    });
    let sawPowerStop = false;
    for (let i = 0; i < 8000; i += 1) {
      // Langsung langkah layanan (tanpa engine fault resolution) agar fault tetap aktif.
      k = stepServicesTick({ ...k, faults: [fault] }, 6).state;
      const r = Object.values(k.services.activeRuns)[0];
      if (!r) break;
      if (r.blockingReason === 'power_out') {
        sawPowerStop = true;
        break;
      }
    }
    expect(sawPowerStop).toBe(true);

    // ── Diesel: tetap melaju saat powerOut ──
    let d = makeNet();
    d = { ...d, fleet: { ...d.fleet, units: { locoA: locoUnit() } }, faults: [fault] };
    d = run(d, {
      type: 'buyFleetUnit',
      modelId: 'K3_COACH',
      depotId: 'depA',
      count: 4,
      expectedCost: fleetPurchasePrice('K3_COACH', 0, 'Normal') * 4,
    });
    const setId = Object.keys(d.fleet.coachSets ?? {})[0]!;
    d = run(d, {
      type: 'createAndDispatchKajj',
      coachSetId: setId,
      coachDepotId: 'depA',
      stopStationIds: ['st-a', 'st-b'],
    });
    let movedDiesel = false;
    let prevArc = -1;
    let prevPhase = '';
    let sawServiceRunning = false;
    for (let i = 0; i < 15000; i += 1) {
      d = stepShuntingTasks({ ...d, faults: [fault] }, 6).state;
      d = stepServicesTick({ ...d, faults: [fault] }, 6).state;
      const r = Object.values(d.services.activeRuns)[0];
      if (!r) break;
      expect(r.blockingReason).not.toBe('power_out');
      if (r.pathKind === 'service' && r.phase === 'running') {
        sawServiceRunning = true;
        if (prevPhase === 'running' && prevArc >= 0 && Math.abs(r.pathArcM - prevArc) > 0.5) {
          movedDiesel = true;
          break;
        }
        prevArc = r.pathArcM;
      }
      prevPhase = r.phase;
    }
    expect(sawServiceRunning).toBe(true);
    expect(movedDiesel).toBe(true);
  });
});

describe('4B3 — no-SPAD: berhenti sebelum blok terisi, lanjut saat bebas', () => {
  it('kereta melambat (<=40 kuning) lalu berhenti sebelum blok berisi probe, lanjut saat probe pergi', () => {
    let s = makeNet();
    const krl: FleetUnit = {
      ...locoUnit(),
      id: 'krl1',
      fleetNumber: 'JR 205 14 01',
      modelId: 'JR205',
      category: 'krl',
      formationCars: 4,
    };
    s = { ...s, fleet: { ...s.fleet, units: { krl1: krl } } };
    s = run(s, {
      type: 'createKrlLine',
      depotId: 'depA',
      startStationId: 'st-a',
      endStationId: 'st-b',
      krlUnitIds: ['krl1'],
    });
    // Pilih blok pertama di s1 yang dimulai >= 350 m dari ujung (kuliah auto-block 350).
    // 4B3-FIX4: blok sadar lajur — pakai lajur yang benar-benar dilalui kereta (bukan lane lawan).
    const blocks = s.signaling.blocks.filter(
      (b) => b.segmentId === 's1' && b.startOffsetM >= 350 && b.lane !== 'bwd',
    );
    const targetBlock = blocks[0];
    expect(targetBlock).toBeDefined();
    const blockNearArc = targetBlock!.startOffsetM; // service path: st-a di arc 0 (startArcM=0)
    const probe = {
      id: 'probe-red',
      name: 'Probe Merah',
      routeId: 'r-probe',
      blockId: targetBlock!.id,
      direction: 1,
      offsetM: targetBlock!.startOffsetM + 20,
      speedMs: 0,
      maxSpeedKmh: 0,
      propulsion: 'electric' as const,
      serviceClass: 'KRL' as const,
      trainLengthM: 60,
      status: 'stopped' as const,
      enteredBlockAtTick: 0,
      waitedTicks: 0,
      totalDistanceM: 0,
      spadCount: 0,
      createdAtTick: 0,
    };
    let s2 = s;
    s2 = { ...s2, signaling: { ...s2.signaling, testProbes: [probe as never] } };
    let sawCaution = false;
    let stopped = false;
    for (let i = 0; i < 6000; i += 1) {
      s2 = stepServicesTick(s2, 6).state;
      const r = Object.values(s2.services.activeRuns)[0];
      if (!r) break;
      if (r.pathKind !== 'service' || (r.phase !== 'running' && r.phase !== 'dwelling')) continue;
      if (r.aheadSignalAspect === 'yellow' || r.blockingReason === 'yellow_caution') sawCaution = true;
      const distToStopLine = blockNearArc - 10 - r.pathArcM;
      // Garansi anti-SPAD: kepala kereta tidak pernah melewati stop line.
      expect(distToStopLine).toBeGreaterThanOrEqual(-3);
      if (r.speedKmh === 0 && r.phase === 'dwelling' && r.pathArcM >= blockNearArc - 40) {
        stopped = true;
        break;
      }
    }
    expect(sawCaution).toBe(true);
    // Kereta berhenti sebelum stop line (bukan menembus blok).
    const finalRun = Object.values(s2.services.activeRuns)[0]!;
    expect(finalRun.pathArcM).toBeLessThanOrEqual(blockNearArc - 5);

    // Probe pergi → akhirnya blok bebas dan kereta melanjutkan perjalanan melewati batas blok.
    s2 = { ...s2, signaling: { ...s2.signaling, testProbes: [] } };
    let passed = false;
    for (let i = 0; i < 6000; i += 1) {
      s2 = stepServicesTick(s2, 6).state;
      const r = Object.values(s2.services.activeRuns)[0];
      if (!r) break;
      if (r.pathKind === 'service' && r.pathArcM >= blockNearArc + 5) {
        passed = true;
        break;
      }
    }
    expect(passed).toBe(true);
    void stopped;
  });
});

describe('4B3-FIX — KAJJ langsir nyata (tick 0 belum menyatu)', () => {
  it('depo sama: tick 0 phase shunting_pull_out, 0 gerbong terangkai > 10 dtk nyata', () => {
    let s = makeNet();
    s = { ...s, fleet: { ...s.fleet, units: { locoA: locoUnit() } } };
    s = run(s, {
      type: 'buyFleetUnit',
      modelId: 'K3_COACH',
      depotId: 'depA',
      count: 4,
      expectedCost: fleetPurchasePrice('K3_COACH', 0, 'Normal') * 4,
    });
    const setId = Object.keys(s.fleet.coachSets ?? {})[0]!;
    s = run(s, {
      type: 'createAndDispatchKajj',
      coachSetId: setId,
      coachDepotId: 'depA',
      stopStationIds: ['st-a', 'st-b'],
    });
    const r0 = Object.values(s.services.activeRuns)[0]!;
    expect(r0.phase).toBe('shunting_pull_out');
    expect(s.fleet.units['locoA']?.coupledCoachIds).toEqual([]);
    expect(s.fleet.coachSets?.[setId]?.status).toBe('awaiting_pickup');

    // > 10 detik nyata di 1× = 250 tick; lokomotif masih belum terangkai.
    for (let i = 0; i < 250; i += 1) s = tick(s).state;
    expect(s.fleet.units['locoA']?.coupledCoachIds.length ?? 0).toBe(0);
    const r1 = Object.values(s.services.activeRuns)[0]!;
    expect(['shunting_pull_out', 'shunting_reverse', 'shunting_approach']).toContain(r1.phase);
    // Akhirnya (banyak tick kemudian) baru coupling & hauling_out.
    let hauled = false;
    for (let i = 0; i < 6000; i += 1) {
      s = tick(s).state;
      const r = Object.values(s.services.activeRuns)[0];
      if (!r) break;
      if (r.phase === 'hauling_out') {
        hauled = true;
        expect(s.fleet.units['locoA']?.coupledCoachIds.length).toBe(4);
        break;
      }
    }
    expect(hauled).toBe(true);
  });
});

describe('4B3-FIX — transisi single→double masuk stasiun utama', () => {
  it('KRL dari single track meluncur melewati garpu double track dan berhenti di stasiun utama', () => {
    const base = makeNet();
    // Bangun ulang: nA --single(500)--> nMid --double(500)--> nB
    const nodes = [
      ...base.nodes.filter((n) => n.id !== 'nB' && n.id !== 'nDepotA'),
      { id: 'nMid', coord: { lng: 106.805, lat: -6.2 }, kind: 'junction', stationId: null, depotId: null } as never,
      ...base.nodes.filter((n) => n.id === 'nB' || n.id === 'nDepotA'),
    ];
    const s1 = base.segments.find((sg) => sg.id === 's1')!;
    const mk = (id: string, from: string, to: string, tracks: 1 | 2, len: number) => ({
      ...s1,
      id,
      fromNodeId: from,
      toNodeId: to,
      tracks,
      lengthM: len,
    });
    const segments = [mk('sS', 'nA', 'nMid', 1, 500), mk('sD', 'nMid', 'nB', 2, 500), base.segments.find((sg) => sg.id === 'dA')!];
    const conn = recomputeSegmentConnectivity(nodes as never, segments as never, base.stations);
    let s: GameState = rebuildBlocks({
      ...base,
      nodes: nodes as never,
      segments: conn.segments,
      stations: conn.stations,
      segLaa: segments.map((sg, i) => ({
        id: 'laa-' + i,
        segmentId: sg.id,
        status: 'active' as const,
        installedAtTick: 0,
        constructionProjectId: null,
        powered: true,
        distanceToGarduM: 100,
        poweredByGarduId: 'g1',
      })),
    } as never);
    const krl: FleetUnit = {
      ...locoUnit(),
      id: 'krl1',
      fleetNumber: 'JR 205 14 01',
      modelId: 'JR205',
      category: 'krl',
      formationCars: 4,
    };
    s = { ...s, fleet: { ...s.fleet, units: { krl1: krl } } };
    s = run(s, {
      type: 'createKrlLine',
      depotId: 'depA',
      startStationId: 'st-a',
      endStationId: 'st-b',
      krlUnitIds: ['krl1'],
    });
    let stuckAtJunction = false;
    let reachedStop = false;
    let prevArc = -1;
    for (let i = 0; i < 15000; i += 1) {
      s = tick(s).state;
      const r = Object.values(s.services.activeRuns)[0];
      if (!r) break;
      if (r.pathKind === 'service') {
        if (r.phase === 'dwelling' && r.nextStopStationId === 'st-b') {
          reachedStop = true;
          break;
        }
        // Tidak boleh macet (speed 0) di sekitar garpu (arc 500) dengan alasan apapun.
        if (
          r.phase === 'running' &&
          r.pathArcM > 430 &&
          r.pathArcM < 560 &&
          r.speedKmh === 0 &&
          prevArc === r.pathArcM
        ) {
          stuckAtJunction = true;
          break;
        }
        prevArc = r.pathArcM;
      }
    }
    expect(stuckAtJunction).toBe(false);
    expect(reachedStop).toBe(true);
  });
});

describe('4B3-FIX2 — langsi KAJJ stabil (track index, anti tembus, sinyal live)', () => {
  it('depotTrackIndex CoachSet STABIL & lokomotif tidak menembus gerbong (gap >= 0.5m)', () => {
    let s = makeNet();
    s = run(s, {
      type: 'buyFleetUnit',
      modelId: 'CC201',
      depotId: 'depA',
      expectedCost: fleetPurchasePrice('CC201', 0, 'Normal'),
    });
    s = run(s, {
      type: 'buyFleetUnit',
      modelId: 'K3_COACH',
      depotId: 'depA',
      count: 4,
      expectedCost: fleetPurchasePrice('K3_COACH', 0, 'Normal') * 4,
    });
    const loco = Object.values(s.fleet.units).find((u) => u.modelId === 'CC201')!;
    const setId = Object.keys(s.fleet.coachSets ?? {})[0]!;
    const set = s.fleet.coachSets![setId]!;
    expect(typeof loco.depotTrackIndex).toBe('number');
    expect(typeof set.depotTrackIndex).toBe('number');
    expect(loco.depotTrackIndex).not.toBe(set.depotTrackIndex);
    const initialTrack = set.depotTrackIndex!;

    s = run(s, {
      type: 'createAndDispatchKajj',
      coachSetId: setId,
      coachDepotId: 'depA',
      stopStationIds: ['st-a', 'st-b'],
    });
    expect(s.fleet.coachSets![setId]?.depotTrackIndex).toBe(initialTrack);

    // Uji 1D: selama shunting_approach, ujung terdekat lokomotif >= coachFront + 0.5 m.
    const maxSpeed = SHUNT_TIMING.maxSpeedKmh / 3.6;
    const dtTick = 6 * (1 / 150); // realistic
    const frontS = 8 + 4 * 25; // rearMargin + n*coachLen
    let prevProgress = 0;
    let sawApproach = false;
    let sawCoupling = false;
    let haulingStartArc: number | null = null;
    let maxDelta = 0;
    for (let i = 0; i < 6000; i += 1) {
      s = tick(s).state;
      const task = Object.values(s.shuntingTasks ?? {})[0];
      const run = Object.values(s.services.activeRuns)[0];
      if (task) {
        const delta = Math.abs(task.progressM - prevProgress);
        maxDelta = Math.max(maxDelta, delta);
        prevProgress = task.progressM;
        if (task.phase === 'shunting_approach') {
          sawApproach = true;
          // 4B3-FIX4: `progressM` fase approach juga memuat tempuh LADDER depo (dari headshunt
          // internal menyusuri wesel ke leher jalur gerbong) — itu bukan gerak di dalam jalur
          // simpan. Koordinat-s lokomotif = sisa tempuh setelah bagian ladder dikeluarkan.
          const approachTotalM = task.totalPathM - task.leg1M;
          const ladderM = Math.max(
            0,
            approachTotalM -
              (SHUNT_YARD.headshuntM -
                (SHUNT_YARD.locoLengthM - SHUNT_YARD.parkInsetM + SHUNT_YARD.couplerGapM)),
          );
          const travelledInSidingM = Math.max(0, task.progressM - task.leg1M - ladderM);
          const nearS = 200 - travelledInSidingM;
          expect(nearS).toBeGreaterThanOrEqual(frontS + 0.5);
        }
        if (task.phase === 'coupling') sawCoupling = true;
        expect(s.fleet.coachSets![setId]?.depotTrackIndex).toBe(initialTrack);
      } else if (run) {
        if (run.phase === 'hauling_out') {
          haulingStartArc = run.pathArcM;
          expect(run.coachTrackIndex).toBe(initialTrack);
          expect(run.coachFrontS).toBe(frontS);
          break;
        }
      }
    }
    expect(sawApproach).toBe(true);
    expect(sawCoupling).toBe(true);
    expect(haulingStartArc).not.toBeNull();
    expect(maxDelta).toBeLessThanOrEqual(maxSpeed * dtTick + 0.05);
    expect(s.fleet.coachSets![setId]?.depotTrackIndex).toBe(initialTrack);
  });

  it('sinyal blok & stasiun berubah live saat kereta dinas menempati blok', () => {
    let s = makeNet();
    const krl: FleetUnit = {
      ...locoUnit(),
      id: 'krl1',
      fleetNumber: 'JR 205 14 01',
      modelId: 'JR205',
      category: 'krl',
      formationCars: 4,
    };
    s = { ...s, fleet: { ...s.fleet, units: { krl1: krl } } };
    s = run(s, {
      type: 'createKrlLine',
      depotId: 'depA',
      startStationId: 'st-a',
      endStationId: 'st-b',
      krlUnitIds: ['krl1'],
    });
    let redSeen = false;
    let aspectsChange = false;
    for (let i = 0; i < 8000; i += 1) {
      s = tick(s).state;
      const r = Object.values(s.services.activeRuns)[0];
      if (!r) break;
      if (r.pathKind === 'service' && r.currentSegmentId === 's1') {
        const aspects = Object.values(computeAllSignalAspects(s)).map((d) => d.aspect);
        if (aspects.includes('red')) redSeen = true;
        if (aspects.includes('green') || aspects.includes('yellow')) aspectsChange = true;
        if (redSeen) break;
      }
    }
    expect(redSeen).toBe(true);
    void aspectsChange;
  });
});
