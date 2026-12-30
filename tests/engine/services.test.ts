/**
 * tests/engine/services.test.ts — Tahap 4B2: layanan KRL & dinas KAJJ.
 */

import { describe, expect, it } from 'vitest';
import { fleetPurchasePrice } from '../../src/engine/balance';
import { applyCommand, createNewGame, tick } from '../../src/engine/engine';
import { SERVICE_TIMING } from '../../src/engine/services/runtime';
import { computeDepotUsedSlots } from '../../src/engine/fleet';
import { validateState } from '../../src/engine/save/validate';
import { deserializeState } from '../../src/engine/save/deserialize';
import { serializeState } from '../../src/engine/save/serialize';
import { rebuildBlocks } from '../../src/engine/signaling/blocks';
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

const A: Coord = { lng: 106.8, lat: -6.2 };
const B: Coord = { lng: 106.81, lat: -6.2 };
const C: Coord = { lng: 106.82, lat: -6.2 };
const D: Coord = { lng: 106.83, lat: -6.2 };

let seq = 0;
function cmd(body: Record<string, unknown>): Command {
  seq += 1;
  return { cmdId: `svc-${seq}`, ...body } as Command;
}

function run(state: GameState, body: Record<string, unknown>): GameState {
  const applied = applyCommand(state, cmd(body));
  if (!applied.result.ok) throw new Error(`command gagal: ${applied.result.error}`);
  return applied.state;
}

function tryRun(state: GameState, body: Record<string, unknown>) {
  return applyCommand(state, cmd(body)).result;
}

function tickN(state: GameState, count: number): GameState {
  let current = state;
  for (let i = 0; i < count; i += 1) current = tick(current).state;
  return current;
}

function node(id: string, coord: Coord, kind: TrackNode['kind'], stationId: string | null = null, depotId: string | null = null): TrackNode {
  return { id, coord, kind, stationId, depotId };
}

function seg(id: string, fromNodeId: string, toNodeId: string, lengthM: number): Segment {
  return {
    id,
    fromNodeId,
    toNodeId,
    from: A,
    to: D,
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
  } as Segment;
}

function station(id: string, name: string, coord: Coord, nodeId: string): Station {
  return {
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
  };
}

function depot(id: string, name: string, coord: Coord, nodeId: string, slots = 12): Depot {
  return {
    id,
    name,
    coord,
    kind: 'small',
    slots,
    status: 'active',
    buildCost: 1,
    builtAtTick: 0,
    constructionProjectId: null,
    upgradingProjectId: null,
    nodeId,
  };
}

function unit(
  id: string,
  modelId: FleetUnit['modelId'],
  category: FleetUnit['category'],
  depotId: string,
  fleetNumber: string,
  extra: Partial<FleetUnit> = {},
): FleetUnit {
  return {
    id,
    name: fleetNumber,
    fleetNumber,
    buildYear: 2026,
    modelId,
    category,
    status: 'idle',
    depotId,
    purchasedAtTick: 0,
    deliveryRemainingTicks: 0,
    deliveryTotalTicks: 0,
    condition: 100,
    ageDays: 0,
    coachCount: 0,
    coupledCoachIds: [],
    formationCars: category === 'krl' ? 4 : 0,
    overheatHeat: 0,
    isOverheated: false,
    attachedLocomotiveId: null,
    purchaseCost: 1,
    maintenanceRemainingTicks: 0,
    maintenanceTotalTicks: 0,
    ...extra,
  };
}

interface NetOptions {
  readonly electrified?: boolean;
  readonly withDepotB?: boolean;
  readonly fleet?: Readonly<Record<string, FleetUnit>>;
}

/** Jaringan A—B—C—D (2 lajur) + depo A (dan opsional depo B). */
function makeNet(options: NetOptions = {}): GameState {
  const base = createNewGame({
    mode: 'Sandbox',
    difficulty: 'Normal',
    company: 'PT Uji Layanan',
    seed: 4,
    sandbox: { unlimitedMoney: false, customCash: 1_000_000_000_000_000, instantConstruction: true, trackCostsInfoOnly: false },
  });
  const nodes: TrackNode[] = [
    node('nA', A, 'station', 'st-a'),
    node('nB', B, 'station', 'st-b'),
    node('nC', C, 'station', 'st-c'),
    node('nD', D, 'station', 'st-d'),
    node('nDepotA', A, 'depot', null, 'depA'),
  ];
  const segments: Segment[] = [
    seg('s1', 'nA', 'nB', 1000),
    seg('s2', 'nB', 'nC', 1000),
    seg('s3', 'nC', 'nD', 1000),
    seg('dA', 'nDepotA', 'nA', 200),
  ];
  const depots: Depot[] = [depot('depA', 'Depo A', A, 'nDepotA')];
  if (options.withDepotB) {
    nodes.push(node('nDepotB', B, 'depot', null, 'depB'));
    segments.push(seg('dB', 'nDepotB', 'nB', 200));
    depots.push(depot('depB', 'Depo B', B, 'nDepotB'));
  }
  const stations: Station[] = [
    station('st-a', 'Stasiun A', A, 'nA'),
    station('st-b', 'Stasiun B', B, 'nB'),
    station('st-c', 'Stasiun C', C, 'nC'),
    station('st-d', 'Stasiun D', D, 'nD'),
  ];
  const segLaa = options.electrified === false
    ? []
    : segments.map((s, i) => ({
        id: `laa-${i}`,
        segmentId: s.id,
        status: 'active' as const,
        installedAtTick: 0,
        constructionProjectId: null,
        powered: true,
        distanceToGarduM: 100,
        poweredByGarduId: 'g-1',
      }));
  const units: Record<string, FleetUnit> = { ...(options.fleet ?? {}) };
  const conn = recomputeSegmentConnectivity(nodes, segments, stations);
  const next: GameState = {
    ...base,
    nodes,
    segments: conn.segments,
    stations: conn.stations,
    depots,
    segLaa,
    fleet: { ...base.fleet, units },
    networkVersion: base.networkVersion + 1,
  };
  return rebuildBlocks(next);
}

function krlUnit(id: string, depotId = 'depA'): FleetUnit {
  return unit(id, 'JR205', 'krl', depotId, `JR 205 14 ${id.slice(-2)}`, { formationCars: 4 });
}

function coaches(count: number, depotId: string, modelId: 'K3_COACH' | 'K1_COACH' = 'K3_COACH'): Record<string, FleetUnit> {
  const out: Record<string, FleetUnit> = {};
  for (let i = 0; i < count; i += 1) {
    const id = `c${depotId}${i}`;
    out[id] = unit(
      id,
      modelId,
      'coach',
      depotId,
      `${modelId === 'K1_COACH' ? 'K1 0' : 'K3 0'} 26 ${String(i + 1).padStart(2, '0')}`,
    );
  }
  return out;
}

describe('4B2-1 — pemisahan pembelian gerbong dari lokomotif', () => {
  it('CC201 hanya membeli 1 lokomotif kosong; parameter bundling gerbong ditolak', () => {
    let s = makeNet();
    const before = s.cash;
    s = run(s, {
      type: 'buyFleetUnit',
      modelId: 'CC201',
      depotId: 'depA',
      expectedCost: fleetPurchasePrice('CC201', 0, 'Normal'),
    });
    const loco = Object.values(s.fleet.units).find((u) => u.modelId === 'CC201')!;
    expect(loco.coupledCoachIds).toEqual([]);
    expect(loco.coachCount).toBe(0);
    expect(before - s.cash).toBe(fleetPurchasePrice('CC201', 0, 'Normal'));
    expect(Object.keys(s.fleet.units)).toHaveLength(1);

    const bundling = tryRun(s, {
      type: 'buyFleetUnit',
      modelId: 'CC201',
      depotId: 'depA',
      coachCount: 4,
      expectedCost: fleetPurchasePrice('CC201', 0, 'Normal'),
    });
    expect(bundling.ok).toBe(false);
  });
});

describe('4B2-2 — KRL line otomatis semua stasiun berhenti', () => {
  it('A→D: B & C otomatis isStop=true, berhenti bergantian lalu putar balik', () => {
    const krl = krlUnit('u-01');
    let s = makeNet({ fleet: { 'u-01': krl } });
    const applied = applyCommand(s, cmd({
      type: 'createKrlLine',
      depotId: 'depA',
      startStationId: 'st-a',
      endStationId: 'st-d',
      krlUnitIds: ['u-01'],
    }));
    expect(applied.result.ok).toBe(true);
    s = applied.state;
    const line = Object.values(s.services.lines)[0]!;
    expect(line.kind).toBe('krl');
    expect(line.stopMode).toBe('all_passed');
    expect(line.passedStations.map((p) => p.stationId)).toEqual(['st-a', 'st-b', 'st-c', 'st-d']);
    expect(line.passedStations.every((p) => p.isStop)).toBe(true);
    expect(validateState(s).violations).toEqual([]);

    // Jalankan sampai KRL berhenti di setiap stasiun (A,B,C,D) lalu berbalik.
    const visitedStops: string[] = [];
    let prevPhase = '';
    let maxDirection = 1;
    for (let i = 0; i < 120000; i += 1) {
      s = tick(s).state;
      const runNow = Object.values(s.services.activeRuns)[0]!;
      if (runNow.phase === 'dwelling' && prevPhase !== 'dwelling') {
        if (!visitedStops.includes(runNow.nextStopStationId ?? '')) {
          visitedStops.push(runNow.nextStopStationId ?? '');
        }
      }
      if (runNow.direction === -1) maxDirection = -1;
      prevPhase = runNow.phase;
      if (maxDirection === -1 && visitedStops.includes('st-c')) break;
    }
    expect(visitedStops.slice(0, 4)).toEqual(['st-a', 'st-b', 'st-c', 'st-d']);
    expect(visitedStops).toContain('st-c');
    expect(maxDirection).toBe(-1);
  });

  it('menolak line KRL bila ada segmen tanpa LAA', () => {
    const krl = krlUnit('u-01');
    const s = makeNet({ electrified: false, fleet: { 'u-01': krl } });
    const applied = applyCommand(s, cmd({
      type: 'createKrlLine',
      depotId: 'depA',
      startStationId: 'st-a',
      endStationId: 'st-d',
      krlUnitIds: ['u-01'],
    }));
    expect(applied.result.ok).toBe(false);
    if (applied.result.ok) return;
    expect(applied.result.error).toContain('LAA');
  });
});

describe('4B2-3 — KAJJ manual melewati stasiun yang tidak diklik', () => {
  it('pilih 4 K3, klik A & D saja → B & C "Lewat" (tidak dwelling)', () => {
    const fleet: Record<string, FleetUnit> = {
      ...coaches(4, 'depA'),
      locoA: unit('locoA', 'CC201', 'diesel', 'depA', 'CC 201 83 01'),
    };
    let s = makeNet({ fleet });
    const applied = applyCommand(s, cmd({
      type: 'createAndDispatchKajj',
      coachIds: ['c'+'depA0', 'cdepA1', 'cdepA2', 'cdepA3'],
      stopStationIds: ['st-a', 'st-d'],
      coachDepotId: 'depA',
      name: 'KA 192 Bogowonto',
    }));
    expect(applied.result.ok).toBe(true);
    s = applied.state;
    const line = Object.values(s.services.lines)[0]!;
    expect(line.stopMode).toBe('manual');
    const byId = new Map(line.passedStations.map((p) => [p.stationId, p.isStop]));
    expect(byId.get('st-a')).toBe(true);
    expect(byId.get('st-d')).toBe(true);
    expect(byId.get('st-b')).toBe(false);
    expect(byId.get('st-c')).toBe(false);
    expect(validateState(s).violations).toEqual([]);

    const dwellStations = new Set<string>();
    let prevPhase = '';
    for (let i = 0; i < 120000; i += 1) {
      s = tick(s).state;
      const runNow = Object.values(s.services.activeRuns)[0]!;
      if (!runNow) break;
      if (runNow.phase === 'dwelling' && prevPhase !== 'dwelling') {
        dwellStations.add(runNow.nextStopStationId ?? '');
      }
      prevPhase = runNow.phase;
      if (dwellStations.has('st-d')) break;
    }
    expect(dwellStations.has('st-b')).toBe(false);
    expect(dwellStations.has('st-c')).toBe(false);
    expect(dwellStations.has('st-d')).toBe(true);
  });
});

describe('4B2-4 — penjemputan gerbong otomatis lintas depo', () => {
  it('gerbong di Depo A, CC201 di Depo B → fetching_coaches (0 gerbong) → coupling → hauling_out → running', () => {
    const fleet: Record<string, FleetUnit> = {
      ...coaches(4, 'depA'),
      locoB: unit('locoB', 'CC201', 'diesel', 'depB', 'CC 201 83 01'),
    };
    let s = makeNet({ withDepotB: true, fleet });
    const applied = applyCommand(s, cmd({
      type: 'createAndDispatchKajj',
      coachIds: ['cdepA0', 'cdepA1', 'cdepA2', 'cdepA3'],
      stopStationIds: ['st-a', 'st-d'],
      coachDepotId: 'depA',
    }));
    expect(applied.result.ok).toBe(true);
    s = applied.state;
    let run = Object.values(s.services.activeRuns)[0]!;
    expect(run.phase).toBe('fetching_coaches');
    expect(s.fleet.units['locoB']?.coupledCoachIds).toEqual([]);

    let sawCoupling = false;
    let sawHauling = false;
    let sawRunning = false;
    let coupledDuringHaul = 0;
    for (let i = 0; i < 120000; i += 1) {
      s = tick(s).state;
      const next = Object.values(s.services.activeRuns)[0];
      if (!next) break;
      run = next;
      if (run.phase === 'coupling') sawCoupling = true;
      if (run.phase === 'hauling_out') {
        sawHauling = true;
        coupledDuringHaul = s.fleet.units['locoB']?.coupledCoachIds.length ?? 0;
      }
      if (run.phase === 'running') {
        sawRunning = true;
        break;
      }
    }
    expect(sawCoupling).toBe(true);
    expect(sawHauling).toBe(true);
    expect(sawRunning).toBe(true);
    expect(coupledDuringHaul).toBe(4);
    expect(s.fleet.units['locoB']?.coupledCoachIds).toHaveLength(4);
    expect(validateState(s).violations).toEqual([]);
  });
});

describe('4B2-5 — batas kapasitas lokomotif & waiting_loco', () => {
  it('10 gerbong + CC201 (maks 8) → waiting_loco; tambah CC203 → otomatis berangkat', () => {
    const fleet: Record<string, FleetUnit> = {
      ...coaches(10, 'depA'),
      locoA: unit('locoA', 'CC201', 'diesel', 'depA', 'CC 201 83 01'),
    };
    let s = makeNet({ fleet });
    const coachIds = Object.keys(fleet).filter((id) => id.startsWith('c'));
    const applied = applyCommand(s, cmd({
      type: 'createAndDispatchKajj',
      coachIds,
      stopStationIds: ['st-a', 'st-d'],
      coachDepotId: 'depA',
    }));
    expect(applied.result.ok).toBe(true);
    s = applied.state;
    let run = Object.values(s.services.activeRuns)[0]!;
    expect(run.phase).toBe('waiting_loco');
    expect(run.locomotiveId).toBeNull();
    // Tambahkan CC203 idle di depo yang sama → tick berikutnya otomatis dispatch.
    s = {
      ...s,
      fleet: {
        ...s.fleet,
        units: {
          ...s.fleet.units,
          loco203: unit('loco203', 'CC203', 'diesel', 'depA', 'CC 203 95 01'),
        },
      },
    };
    s = tickN(s, 1);
    run = Object.values(s.services.activeRuns)[0]!;
    expect(run.locomotiveId).toBe('loco203');
    expect(
      run.phase === 'shunting_pull_out' || run.phase === 'coupling' || run.phase === 'hauling_out',
    ).toBe(true);
  });
});

describe('4B2-6 — recall ke depo', () => {
  it('Tarik ke Depo mengembalikan lokomotif & gerbong idle dan siap dipakai lagi', () => {
    const fleet: Record<string, FleetUnit> = {
      ...coaches(4, 'depA'),
      locoA: unit('locoA', 'CC201', 'diesel', 'depA', 'CC 201 83 01'),
    };
    let s = makeNet({ fleet });
    s = applyCommand(s, cmd({
      type: 'createAndDispatchKajj',
      coachIds: ['cdepA0', 'cdepA1', 'cdepA2', 'cdepA3'],
      stopStationIds: ['st-a', 'st-d'],
      coachDepotId: 'depA',
    })).state;
    s = tickN(s, 20);
    const runId = Object.keys(s.services.activeRuns)[0]!;
    s = run(s, { type: 'recallService', runId });
    for (let i = 0; i < 120000; i += 1) {
      s = tick(s).state;
      if (Object.keys(s.services.activeRuns).length === 0) break;
    }
    expect(Object.keys(s.services.activeRuns)).toHaveLength(0);
    const loco = s.fleet.units['locoA']!;
    expect(loco.status).toBe('idle');
    expect(loco.coupledCoachIds).toEqual([]);
    for (const id of ['cdepA0', 'cdepA1', 'cdepA2', 'cdepA3']) {
      expect(s.fleet.units[id]?.status).toBe('idle');
      expect(s.fleet.units[id]?.attachedLocomotiveId).toBeNull();
    }
    expect(validateState(s).violations).toEqual([]);
    expect(computeDepotUsedSlots(s, 'depA')).toBe(1 + 1);
  });
});

describe('4B2-7 — migrasi v1→v7 & roundtrip save saat kereta bergerak', () => {
  it('migrasi v1 sampai v7 menghasilkan services object & save mid-run roundtrip', () => {
    const fleet: Record<string, FleetUnit> = {
      ...coaches(4, 'depA'),
      locoA: unit('locoA', 'CC201', 'diesel', 'depA', 'CC 201 83 01'),
    };
    let s = makeNet({ fleet });
    s = applyCommand(s, cmd({
      type: 'createAndDispatchKajj',
      coachIds: ['cdepA0', 'cdepA1', 'cdepA2', 'cdepA3'],
      stopStationIds: ['st-a', 'st-d'],
      coachDepotId: 'depA',
    })).state;
    s = tickN(s, 15);
    const json = serializeState(s);
    const loaded = deserializeState(json);
    expect(loaded.ok).toBe(true);
    if (!loaded.ok) return;
    expect(loaded.state.services).toEqual(s.services);
    expect(validateState(loaded.state).violations).toEqual([]);

    // Migrasi v1 mentah → v7.
    const base = createNewGame({ mode: 'Sandbox', difficulty: 'Normal', company: 'Migrasi', seed: 1 });
    const v1: Record<string, unknown> = {
      schemaVersion: 1,
      seed: 1,
      time: { totalTick: 0 },
      meta: { mode: 'Sandbox', difficulty: 'Normal', company: 'Migrasi' },
      cash: 100,
      services: [],
    };
    // via deserialize: bungkus envelope v1 lewat serialize state v7 lalu downgrade versi.
    const env = JSON.parse(serializeState({ ...base, services: { lines: {}, activeRuns: {}, nextServiceSeq: 1, serviceVersion: 0 } })) as {
      schemaVersion: number;
      savedAtGameTick: number;
      state: Record<string, unknown>;
    };
    env.schemaVersion = 1;
    env.state['schemaVersion'] = 1;
    env.state['services'] = [];
    const migrated = deserializeState(JSON.stringify(env));
    expect(migrated.ok).toBe(true);
    if (!migrated.ok) return;
    expect(migrated.state.schemaVersion).toBe(9);
    expect(migrated.state.services).toEqual({ lines: {}, activeRuns: {}, nextServiceSeq: 1, serviceVersion: 0 });
    void v1;
  });
});

describe('4B2 — timing constants', () => {
  it('dwell, turnaround, coupling terisi wajar', () => {
    expect(SERVICE_TIMING.krlDwellSec).toBeGreaterThanOrEqual(15);
    expect(SERVICE_TIMING.kajjDwellSec).toBeGreaterThanOrEqual(30);
    expect(SERVICE_TIMING.couplingSec).toBeGreaterThanOrEqual(10);
    expect(SERVICE_TIMING.krlTurnaroundSec).toBeGreaterThanOrEqual(30);
  });
});
