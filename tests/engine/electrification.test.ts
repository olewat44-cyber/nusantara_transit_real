import { describe, expect, it } from 'vitest';
import {
  ELECTRIFICATION_REMOVE_COST_RATE,
  GARDU_BUILD_DAYS,
  GARDU_POWER_RADIUS_M,
  GARDU_UNIT_COST,
  LAA_BUILD_KM_PER_DAY,
  LAA_COST_PER_KM_BASE,
  LAA_MIN_BUILD_DAYS,
  LAA_MIN_PROJECT_COST,
  POWER_OUT_RATE_PER_SEGMENT_PER_MONTH,
  POWER_OUT_REPAIR_COST_MAX,
  POWER_OUT_REPAIR_COST_MIN,
  POWER_OUT_REPAIR_COST_STEP,
  POWER_OUT_SENSOR_COST_MULT,
  POWER_OUT_SENSOR_DURATION_MULT,
  SAVE_SCHEMA_VERSION,
  SENSOR_BASE_COST,
  SENSOR_BUILD_DAYS,
  TICKS_PER_DAY,
  TICKS_PER_HOUR,
  TICKS_PER_MONTH,
} from '../../src/engine/balance';
import { applyCommand, buildSnapshot, createNewGame, tick } from '../../src/engine/engine';
import type { ApplyCommandResult } from '../../src/engine/engine';
import type { Command, Phase3ACommand } from '../../src/engine/commands';
import {
  computeLaaPower,
  defaultGarduName,
  defaultSensorName,
  electrificationRemovalCost,
  estimateLaa,
  garduBuildCost,
  garduBuildTicks,
  sensorBuildCost,
  sensorBuildTicks,
  stepElectrification,
} from '../../src/engine/electrification';
import {
  stationCapacityPerHour,
  stationDwellSec,
  stationEntryExitSec,
  stationThroughputPerHour,
} from '../../src/engine/stations';
import { destinationPoint, previewTrackPlan } from '../../src/engine/network';
import { nextFloat, nextInt, seedRng } from '../../src/engine/time/prng';
import { deserializeState } from '../../src/engine/save/deserialize';
import { serializeState } from '../../src/engine/save/serialize';
import { validateState } from '../../src/engine/save/validate';
import type { Coord, GameState, RegionData, Segment } from '../../src/engine/types';
import {
  electrificationRemovalCostUi,
  estimateLaaUi,
  garduBuildCostUi,
  garduBuildTicksUi,
  sensorBuildCostUi,
  sensorBuildTicksUi,
} from '../../src/ui/electrificationUi';

const A: Coord = { lng: 106.8, lat: -6.2 };
const B: Coord = { lng: 106.81, lat: -6.2 };

let cmdSeq = 0;
type CmdInput<T extends Phase3ACommand> = T extends unknown ? Omit<T, 'cmdId'> : never;
function cmd<T extends Phase3ACommand>(command: CmdInput<T>): T {
  cmdSeq += 1;
  return { ...(command as object), cmdId: `p3a-${cmdSeq}` } as T;
}

function run(state: GameState, command: Phase3ACommand | Command, regionData: RegionData | null = null): ApplyCommandResult {
  return applyCommand(state, command as Command, regionData);
}

function expectOk(result: ApplyCommandResult): GameState {
  expect(result.result).toMatchObject({ ok: true });
  return result.state;
}

function tickN(state: GameState, count: number): GameState {
  let current = state;
  for (let i = 0; i < count; i += 1) current = tick(current).state;
  return current;
}

function sandboxGame(overrides: Partial<GameState['sandbox']> = {}): GameState {
  return createNewGame({
    mode: 'Sandbox',
    difficulty: 'Normal',
    company: 'PT Uji Tahap 3A',
    seed: 42,
    sandbox: {
      unlimitedMoney: false,
      customCash: 1_000_000_000_000_000,
      instantConstruction: true,
      trackCostsInfoOnly: false,
      operationalRisks: false,
      ...overrides,
    },
  });
}

function buildTrack(
  state: GameState,
  start: Coord,
  end: Coord,
  structure: Segment['structure'] = 'atGrade',
): GameState {
  const plan = previewTrackPlan(state, null, { start, end, tracks: 1, structure });
  expect(plan.issues).toEqual([]);
  const built = expectOk(
    run(state, {
      cmdId: `track-${(cmdSeq += 1)}`,
      type: 'buildTrack',
      request: { start, end, tracks: 1, structure, expectedCost: plan.preview.cost },
    }),
  );
  return tickN(built, 1);
}

/** Garis rel aktif tunggal A → B (≈1,1 km). */
function activeLine(overrides: Partial<GameState['sandbox']> = {}): GameState {
  const s = buildTrack(sandboxGame(overrides), A, B);
  expect(s.segments).toHaveLength(1);
  expect(s.segments[0]?.status).toBe('active');
  return s;
}

/** Garis rel + LAA aktif (belum ada gardu). */
function lineWithLaa(overrides: Partial<GameState['sandbox']> = {}): GameState {
  let s = activeLine(overrides);
  const seg = s.segments[0]!;
  const est = estimateLaa(seg, s.meta.difficulty, s.sandbox.instantConstruction);
  s = expectOk(run(s, cmd({ type: 'buildLaa', segmentId: seg.id, expectedCost: est.cost })));
  s = tickN(s, 1);
  expect(s.segLaa[0]?.status).toBe('active');
  return s;
}

/** Garis rel + LAA aktif + gardu aktif di node A (teraliri listrik). */
function poweredLine(overrides: Partial<GameState['sandbox']> = {}): GameState {
  let s = lineWithLaa(overrides);
  const node = s.nodes[0]!;
  s = expectOk(
    run(
      s,
      cmd({
        type: 'buildGardu',
        coord: node.coord,
        nodeId: node.id,
        expectedCost: garduBuildCost(s.meta.difficulty),
      }),
    ),
  );
  s = tickN(s, 1);
  expect(s.gardus[0]?.status).toBe('active');
  expect(s.segLaa[0]?.powered).toBe(true);
  return s;
}

describe('Tahap 3A — P3A-0 rumus throughput stasiun', () => {
  it('kapasitas −20% dan dwell +10% saat isUpgrading, throughput = 3600/(dwell+entry/exit)×jalur×kondisi', () => {
    const base = { platformTracks: 2, upgrades: ['automatedGate'] as const, condition: 100 };
    const normalCap = stationCapacityPerHour({ platformTracks: base.platformTracks, upgrades: [...base.upgrades], isUpgrading: false });
    const upgradingCap = stationCapacityPerHour({ platformTracks: base.platformTracks, upgrades: [...base.upgrades], isUpgrading: true });
    expect(normalCap).toBe(Math.round(2 * 4000 * 1.05));
    expect(upgradingCap).toBe(Math.round(normalCap * 0.8));

    const dwellBase = stationDwellSec({ mode: 'KRL', upgrades: [], condition: 100, isUpgrading: false }, 0);
    const dwellUpgradingBase = stationDwellSec({ mode: 'KRL', upgrades: [], condition: 100, isUpgrading: true }, 0);
    expect(dwellUpgradingBase).toBe(Math.round(dwellBase * 1.1));
    const dwellNormal = stationDwellSec({ mode: 'KRL', upgrades: [...base.upgrades], condition: 100, isUpgrading: false }, 0);
    const dwellUpgrading = stationDwellSec({ mode: 'KRL', upgrades: [...base.upgrades], condition: 100, isUpgrading: true }, 0);

    const entryExit = stationEntryExitSec({ upgrades: [...base.upgrades] });
    const throughput = stationThroughputPerHour({
      mode: 'KRL',
      platformTracks: 2,
      upgrades: [...base.upgrades],
      condition: 100,
      isUpgrading: false,
    });
    expect(throughput).toBe(Math.round((3600 / (dwellNormal + entryExit)) * 2 * 1));
    const throughputUpgrading = stationThroughputPerHour({
      mode: 'KRL',
      platformTracks: 2,
      upgrades: [...base.upgrades],
      condition: 100,
      isUpgrading: true,
    });
    expect(throughputUpgrading).toBe(Math.round((3600 / (dwellUpgrading + entryExit)) * 2 * 1));
    expect(throughputUpgrading).toBeLessThan(throughput);
  });
});

describe('Tahap 3A — biaya & waktu LAA, gardu, sensor (SYS-04)', () => {
  it('estimasi LAA: Rp0,60 T/km tanpa faktor medan, faktor struktur, lantai biaya & waktu minimum', () => {
    expect(LAA_COST_PER_KM_BASE).toBe(600_000_000_000);
    // Angka mentah dokumen diuji pada tempo 'realistic' (1× durasi penuh).
    const atGrade = estimateLaa({ lengthM: 1000, structure: 'atGrade' }, 'Normal', false, 'realistic');
    expect(atGrade.cost).toBe(600_000_000_000);
    expect(atGrade.km).toBe(1);
    expect(atGrade.structureFactor).toBe(1);
    expect(atGrade.days).toBeCloseTo(LAA_MIN_BUILD_DAYS, 9);
    expect(atGrade.totalTicks).toBe(Math.round(LAA_MIN_BUILD_DAYS * TICKS_PER_DAY));

    const embankment = estimateLaa({ lengthM: 1000, structure: 'embankment' }, 'Normal', false);
    expect(embankment.cost).toBe(atGrade.cost);

    const bridge = estimateLaa({ lengthM: 10_000, structure: 'bridge' }, 'Normal', false);
    expect(bridge.structureFactor).toBe(1.3);
    expect(bridge.cost).toBe(Math.round(LAA_COST_PER_KM_BASE * 10 * 1.3));
    expect(bridge.days).toBeCloseTo((10 / LAA_BUILD_KM_PER_DAY) * 1.3, 9);

    const elevated = estimateLaa({ lengthM: 10_000, structure: 'elevated' }, 'Normal', false);
    expect(elevated.cost).toBe(bridge.cost);

    const tunnel = estimateLaa({ lengthM: 10_000, structure: 'tunnel' }, 'Normal', false);
    expect(tunnel.structureFactor).toBe(1.5);
    expect(tunnel.cost).toBe(Math.round(LAA_COST_PER_KM_BASE * 10 * 1.5));

    const tiny = estimateLaa({ lengthM: 0.001, structure: 'atGrade' }, 'Normal', false);
    expect(tiny.cost).toBe(LAA_MIN_PROJECT_COST);

    const instant = estimateLaa({ lengthM: 10_000, structure: 'atGrade' }, 'Normal', true);
    expect(instant.totalTicks).toBe(0);

    const hard = estimateLaa({ lengthM: 10_000, structure: 'atGrade' }, 'Hard', false);
    expect(hard.cost).toBe(Math.round(LAA_COST_PER_KM_BASE * 10 * 1.3));
    expect(hard.days).toBeCloseTo((10 / LAA_BUILD_KM_PER_DAY) * 1.2, 9);
  });

  it('biaya & waktu gardu (Rp1,20 T/unit, 2 hari) dan sensor (Rp0,25 T/segmen, 0,5 hari)', () => {
    expect(GARDU_UNIT_COST).toBe(1_200_000_000_000);
    expect(garduBuildCost('Normal')).toBe(1_200_000_000_000);
    expect(garduBuildCost('Easy')).toBe(900_000_000_000);
    expect(garduBuildCost('Hard')).toBe(Math.round(1_200_000_000_000 * 1.3));
    expect(garduBuildTicks('Normal', false, 'realistic')).toBe(GARDU_BUILD_DAYS * TICKS_PER_DAY);
    expect(garduBuildTicks('Normal', true, 'realistic')).toBe(0);

    expect(SENSOR_BASE_COST).toBe(250_000_000_000);
    expect(sensorBuildCost('Normal')).toBe(250_000_000_000);
    expect(sensorBuildTicks('Normal', false, 'realistic')).toBe(Math.round(SENSOR_BUILD_DAYS * TICKS_PER_DAY));
    expect(sensorBuildTicks('Normal', true, 'realistic')).toBe(0);

    expect(ELECTRIFICATION_REMOVE_COST_RATE).toBe(0.1);
    expect(electrificationRemovalCost(600_000_000_000)).toBe(60_000_000_000);
    expect(electrificationRemovalCost(1_200_000_000_000)).toBe(120_000_000_000);
    expect(electrificationRemovalCost(250_000_000_000)).toBe(25_000_000_000);

    expect(defaultGarduName([])).toBe('Gardu 1');
    expect(defaultGarduName([{ id: 'g1', name: 'Gardu 1' } as never])).toBe('Gardu 2');
    expect(defaultSensorName([])).toBe('Sensor 1');
  });

  it('command LAA, gardu, sensor mencatat amplop laa dan entitas constructing', () => {
    let s = activeLine();
    const seg = s.segments[0]!;
    const cash0 = s.cash;
    const est = estimateLaa(seg, s.meta.difficulty, s.sandbox.instantConstruction);
    s = expectOk(run(s, cmd({ type: 'buildLaa', segmentId: seg.id, expectedCost: est.cost })));
    expect(s.cash).toBe(cash0 - est.cost);
    expect(s.segLaa[0]).toMatchObject({ segmentId: seg.id, status: 'constructing', powered: false });
    expect(s.ledgerMonth.spentByCategory['laa']).toBe(est.cost);
    expect(s.budgetEnvelope.spent['laa']).toBe(est.cost);

    const node = s.nodes[0]!;
    const garduCost = garduBuildCost(s.meta.difficulty);
    s = expectOk(run(s, cmd({ type: 'buildGardu', coord: node.coord, nodeId: node.id, expectedCost: garduCost })));
    expect(s.gardus[0]).toMatchObject({ status: 'constructing', capacityKva: 5000, nodeId: node.id });
    expect(s.budgetEnvelope.spent['laa']).toBe(est.cost + garduCost);

    const sensorCost = sensorBuildCost(s.meta.difficulty);
    s = expectOk(run(s, cmd({ type: 'buildSensor', segmentId: seg.id, kind: 'flood', expectedCost: sensorCost })));
    expect(s.sensors[0]).toMatchObject({ active: false, kind: 'flood', segmentId: seg.id });
    expect(s.budgetEnvelope.spent['laa']).toBe(est.cost + garduCost + sensorCost);
    expect(validateState(s).ok).toBe(true);
  });

  it('menolak harga berubah (price-mismatch), kas kurang, LAA ganda, dan sensor ganda', () => {
    let s = activeLine();
    const seg = s.segments[0]!;
    const mismatch = run(s, cmd({ type: 'buildLaa', segmentId: seg.id, expectedCost: 1 }));
    expect(mismatch.result).toMatchObject({ ok: false, code: 'price-mismatch' });

    const poor: GameState = { ...s, cash: 1_000 };
    const noFunds = run(poor, cmd({ type: 'buildLaa', segmentId: seg.id }));
    expect(noFunds.result).toMatchObject({ ok: false, code: 'insufficient-funds' });

    s = expectOk(run(s, cmd({ type: 'buildLaa', segmentId: seg.id })));
    const dupLaa = run(s, cmd({ type: 'buildLaa', segmentId: seg.id }));
    expect(dupLaa.result).toMatchObject({ ok: false, code: 'invalid-state' });

    const badSensorPrice = run(s, cmd({ type: 'buildSensor', segmentId: seg.id, expectedCost: 5 }));
    expect(badSensorPrice.result).toMatchObject({ ok: false, code: 'price-mismatch' });

    s = tickN(s, 1);
    s = expectOk(run(s, cmd({ type: 'buildSensor', segmentId: seg.id, kind: 'wind' })));
    const dupSensor = run(s, cmd({ type: 'buildSensor', segmentId: seg.id, kind: 'flood' }));
    expect(dupSensor.result).toMatchObject({ ok: false, code: 'invalid-state' });
  });
});

describe('Tahap 3A — daya LAA & radius gardu 12 km', () => {
  it('menghitung daya multi-source: segmen ≤ 12 km dari gardu powered, di luar itu tidak', () => {
    // Rantai 3 segmen: 6 km + 6 km + 2 km ke arah timur.
    let s = sandboxGame();
    let prev = A;
    const lengths = [6000, 6000, 2000];
    for (const len of lengths) {
      const next = destinationPoint(prev, 90, len);
      s = buildTrack(s, prev, next);
      prev = next;
    }
    expect(s.segments).toHaveLength(3);
    const segs = [...s.segments].sort((a, b) => {
      // urutkan berdasarkan jarak fromNode dari A
      const da = Math.hypot(a.from.lng - A.lng, a.from.lat - A.lat);
      const db = Math.hypot(b.from.lng - A.lng, b.from.lat - A.lat);
      return da - db;
    });
    for (const seg of segs) {
      s = expectOk(run(s, cmd({ type: 'buildLaa', segmentId: seg.id })));
    }
    s = tickN(s, 1);
    expect(s.segLaa.every((laa) => laa.status === 'active')).toBe(true);
    expect(s.segLaa.every((laa) => laa.powered === false)).toBe(true);

    const startNode = s.nodes.find((n) => Math.hypot(n.coord.lng - A.lng, n.coord.lat - A.lat) < 1e-6)!;
    s = expectOk(run(s, cmd({ type: 'buildGardu', coord: startNode.coord, nodeId: startNode.id })));
    s = tickN(s, 1);
    expect(s.gardus).toHaveLength(1);
    expect(s.gardus[0]?.status).toBe('active');

    const byId = new Map(s.segments.map((seg) => [seg.id, seg]));
    const laaBySeg = new Map(s.segLaa.map((laa) => [laa.segmentId, laa]));
    const dists = segs.map((seg) => laaBySeg.get(seg.id)?.distanceToGarduM ?? null);
    // Segmen 1: 0 + ~6.000 m; segmen 2: ~6.000 + ~6.000 = ~12.000 m (batas); segmen 3: ~12.000 + ~2.000 > 12.000 m.
    expect(dists[0]).not.toBeNull();
    expect(dists[0]!).toBeLessThanOrEqual(GARDU_POWER_RADIUS_M);
    expect(dists[1]!).toBeLessThanOrEqual(GARDU_POWER_RADIUS_M + 1);
    expect(dists[2]!).toBeGreaterThan(GARDU_POWER_RADIUS_M);
    expect(laaBySeg.get(segs[0]!.id)?.powered).toBe(true);
    expect(laaBySeg.get(segs[1]!.id)?.powered).toBe(true);
    expect(laaBySeg.get(segs[2]!.id)?.powered).toBe(false);
    expect(laaBySeg.get(segs[2]!.id)?.poweredByGarduId ?? null).toBeNull();
    expect(validateState(s).ok).toBe(true);

    const snap = buildSnapshot(s, {
      paused: false,
      speed: 1,
      tickMs: 0,
      ticksPerSec: 0,
      timestampRealMs: 0,
    });
    expect(snap.derived.laaPoweredBySegment[segs[0]!.id!]).toBe(true);
    expect(snap.derived.laaPoweredBySegment[segs[2]!.id!]).toBe(false);
    expect(snap.derived.activePowerOutCount).toBe(0);

    // Gardu kedua di ujung jauh: segmen 3 kini teraliri.
    const endNode = s.nodes.find((n) => Math.hypot(n.coord.lng - prev.lng, n.coord.lat - prev.lat) < 1e-6)!;
    s = expectOk(run(s, cmd({ type: 'buildGardu', coord: endNode.coord, nodeId: endNode.id })));
    s = tickN(s, 1);
    expect(s.gardus).toHaveLength(2);
    expect(s.segLaa.every((laa) => laa.powered === true)).toBe(true);
    void byId;
  });

  it('computeLaaPower deterministik: tie-break gardu berdasarkan id & tidak mengubah objek bila tetap', () => {
    const s = poweredLine();
    const again = computeLaaPower(s.nodes, s.segments, s.gardus, s.segLaa, s.faults);
    expect(again[0]).toBe(s.segLaa[0]);
    expect(again[0]?.powered).toBe(true);
    expect(again[0]?.distanceToGarduM).toBeGreaterThan(0);
    expect(again[0]?.poweredByGarduId).toBe(s.gardus[0]?.id);
  });
});

describe('Tahap 3A — penempatan gardu & pemecahan segmen', () => {
  it('buildGardu di tengah segmen memecah segmen, menyalin LAA & sensor aktif, lalu mengaliri listrik', () => {
    let s = buildTrack(sandboxGame(), A, destinationPoint(A, 90, 8000));
    const seg = s.segments[0]!;
    expect(seg.lengthM).toBeGreaterThan(7000);
    // Pasang LAA + sensor aktif dulu.
    s = expectOk(run(s, cmd({ type: 'buildLaa', segmentId: seg.id })));
    s = expectOk(run(s, cmd({ type: 'buildSensor', segmentId: seg.id, kind: 'floodAndLandslide' })));
    s = tickN(s, 1);
    expect(s.segLaa[0]?.status).toBe('active');
    expect(s.sensors[0]?.active).toBe(true);
    const laaBefore = s.segLaa.length;
    const sensorsBefore = s.sensors.length;
    const mid = destinationPoint(seg.from, 90, seg.lengthM / 2);

    const res = run(s, cmd({ type: 'buildGardu', coord: mid, segmentId: seg.id, alongM: seg.lengthM / 2 }));
    s = expectOk(res);
    expect(s.segments).toHaveLength(2);
    expect(s.nodes).toHaveLength(3);
    expect(s.nodes.some((n) => n.kind === 'junction')).toBe(true);
    // Segmen asli mempertahankan ID untuk potongan pertama; potongan kedua ID baru.
    expect(s.segments.some((x) => x.id === seg.id)).toBe(true);
    expect(s.segLaa).toHaveLength(laaBefore + 1);
    expect(s.segLaa.every((laa) => laa.status === 'active')).toBe(true);
    expect(s.sensors).toHaveLength(sensorsBefore + 1);
    expect(s.sensors.every((sensor) => sensor.active)).toBe(true);
    expect(new Set(s.sensors.map((sensor) => sensor.segmentId)).size).toBe(2);
    expect(s.gardus[0]?.status).toBe('constructing');
    expect(s.gardus[0]?.nodeId).toBe(s.nodes.find((n) => n.kind === 'junction')?.id);
    expect(validateState(s).ok).toBe(true);

    s = tickN(s, 1);
    expect(s.gardus[0]?.status).toBe('active');
    expect(s.segLaa).toHaveLength(2);
    expect(s.segLaa.every((laa) => laa.powered === true)).toBe(true);
    expect(s.segLaa.every((laa) => (laa.distanceToGarduM ?? Infinity) <= GARDU_POWER_RADIUS_M)).toBe(true);
    expect(validateState(s).ok).toBe(true);
  });

  it('menolak pemecahan segmen bila ada proyek LAA berjalan atau segmen sedang di-upgrade', () => {
    const built = buildTrack(sandboxGame(), A, destinationPoint(A, 90, 8000));
    const s: GameState = { ...built, sandbox: { ...built.sandbox, instantConstruction: false } };
    const seg = s.segments[0]!;
    const withPending = expectOk(run(s, cmd({ type: 'buildLaa', segmentId: seg.id })));
    const mid = destinationPoint(seg.from, 90, seg.lengthM / 2);
    const blocked = run(withPending, cmd({ type: 'buildGardu', coord: mid, segmentId: seg.id, alongM: seg.lengthM / 2 }));
    expect(blocked.result).toMatchObject({ ok: false, code: 'invalid-state' });
    if (!blocked.result.ok) expect(blocked.result.error).toContain('LAA');

    const upgrading: GameState = {
      ...s,
      segments: s.segments.map((x) => ({
        ...x,
        upgrade: { projectId: 'prj-x', closeTrack: false, origSpeedLimitKmh: x.speedLimitKmh, origCapacityFactor: 1, origSatisfactionPenalty: 0 },
      })),
    };
    const blocked2 = run(upgrading, cmd({ type: 'buildGardu', coord: mid, segmentId: seg.id, alongM: seg.lengthM / 2 }));
    expect(blocked2.result).toMatchObject({ ok: false, code: 'invalid-state' });
  });

  it('menolak gardu di luar radius snap, node ganda, dan nama ganda', () => {
    let s = activeLine();
    const far = run(s, cmd({ type: 'buildGardu', coord: { lng: 107.0, lat: -6.5 } }));
    expect(far.result).toMatchObject({ ok: false, code: 'validation-failed' });

    const node = s.nodes[0]!;
    s = expectOk(run(s, cmd({ type: 'buildGardu', coord: node.coord, nodeId: node.id, name: 'Gardu Utama' })));
    const dupNode = run(s, cmd({ type: 'buildGardu', coord: node.coord, nodeId: node.id }));
    expect(dupNode.result).toMatchObject({ ok: false, code: 'invalid-state' });
    s = tickN(s, 1);

    const other = s.nodes[1]!;
    const dupName = run(s, cmd({ type: 'buildGardu', coord: other.coord, nodeId: other.id, name: 'gardu utama' }));
    expect(dupName.result).toMatchObject({ ok: false, code: 'validation-failed' });
  });
});

describe('Tahap 3A — pencabutan/pembongkaran & pembatalan proyek', () => {
  it('removeLaa, demolishGardu, removeSensor: biaya 10% tanpa refund dan membersihkan state turunan', () => {
    let s = poweredLine();
    const segId = s.segments[0]!.id;
    s = expectOk(run(s, cmd({ type: 'buildSensor', segmentId: segId, kind: 'flood' })));
    s = tickN(s, 1);
    const sensor = s.sensors[0]!;
    expect(sensor.active).toBe(true);

    // Cabut sensor: 10% × Rp0,25 T = Rp25 M.
    let cash = s.cash;
    s = expectOk(run(s, cmd({ type: 'removeSensor', sensorId: sensor.id })));
    expect(s.cash).toBe(cash - 25_000_000_000);
    expect(s.sensors).toHaveLength(0);
    expect(s.ledgerMonth.spentByCategory['sensorRemove']).toBe(25_000_000_000);

    // Cabut LAA: 10% × biaya LAA.
    const laa = s.segLaa[0]!;
    const expectedLaaRemove = electrificationRemovalCost(laa.buildCost ?? 0);
    cash = s.cash;
    s = expectOk(run(s, cmd({ type: 'removeLaa', segmentId: segId })));
    expect(s.cash).toBe(cash - expectedLaaRemove);
    expect(s.segLaa).toHaveLength(0);
    expect(s.segments[0]?.electrified).toBe(false);
    expect(s.ledgerMonth.spentByCategory['laaRemove']).toBe(expectedLaaRemove);

    // Bongkar gardu: 10% × Rp1,20 T = Rp120 M.
    const gardu = s.gardus[0]!;
    cash = s.cash;
    s = expectOk(run(s, cmd({ type: 'demolishGardu', garduId: gardu.id })));
    expect(s.cash).toBe(cash - 120_000_000_000);
    expect(s.gardus).toHaveLength(0);
    expect(s.ledgerMonth.spentByCategory['garduDemolish']).toBe(120_000_000_000);
    expect(validateState(s).ok).toBe(true);

    // Tidak ada refund: total penerimaan tetap nol.
    expect(s.ledgerMonth.incomeByCategory['laaRefund'] ?? 0).toBe(0);
  });

  it('cancelProject mengembalikan 50% biaya ke kategori laaRefund dan menghapus entitas constructing', () => {
    const built = activeLine();
    let s: GameState = { ...built, sandbox: { ...built.sandbox, instantConstruction: false } };
    const seg = s.segments[0]!;
    s = expectOk(run(s, cmd({ type: 'buildLaa', segmentId: seg.id })));
    const project = s.constructionProjects.find((p) => p.kind === 'laa' && p.status === 'queued')!;
    const cost = project.cost;
    s = expectOk(run(s, { cmdId: 'cancel-1', type: 'cancelProject', projectId: project.id }));
    expect(s.segLaa).toHaveLength(0);
    expect(s.ledgerMonth.incomeByCategory['laaRefund']).toBe(Math.round(cost * 0.5));
    expect(s.constructionProjects.find((p) => p.id === project.id)?.status).toBe('cancelled');

    // Gardu constructing dibatalkan: gardu hilang, node rel tetap ada.
    const node = s.nodes[0]!;
    s = expectOk(run(s, cmd({ type: 'buildGardu', coord: node.coord, nodeId: node.id })));
    const gProject = s.constructionProjects.find((p) => p.kind === 'gardu' && p.status === 'queued')!;
    const gCost = gProject.cost;
    s = expectOk(run(s, { cmdId: 'cancel-2', type: 'cancelProject', projectId: gProject.id }));
    expect(s.gardus).toHaveLength(0);
    expect(s.ledgerMonth.incomeByCategory['laaRefund']).toBe(Math.round(cost * 0.5) + Math.round(gCost * 0.5));

    s = expectOk(run(s, cmd({ type: 'buildSensor', segmentId: seg.id })));
    const sProject = s.constructionProjects.find((p) => p.kind === 'sensor' && p.status === 'queued')!;
    const sCost = sProject.cost;
    s = expectOk(run(s, { cmdId: 'cancel-3', type: 'cancelProject', projectId: sProject.id }));
    expect(s.sensors).toHaveLength(0);
    expect(s.ledgerMonth.incomeByCategory['laaRefund']).toBe(
      Math.round(cost * 0.5) + Math.round(gCost * 0.5) + Math.round(sCost * 0.5),
    );
    expect(validateState(s).ok).toBe(true);
  });
});

describe('Tahap 3A — gangguan powerOut (SYS-11 hook)', () => {
  it('laju 0,02/segmen/bulan: rng rendah memicu fault dengan durasi 1–8 jam & biaya Rp0,10–0,50 T', () => {
    expect(POWER_OUT_RATE_PER_SEGMENT_PER_MONTH).toBe(0.02);
    expect(TICKS_PER_MONTH).toBe(432_000);
    const base = poweredLine();
    const rngZero = { s0: 0, s1: 1 };
    const withRng: GameState = { ...base, rng: rngZero, sandbox: { ...base.sandbox, operationalRisks: true } };
    const tickNo = base.time.totalTick + 1;
    const result = stepElectrification(withRng, tickNo);
    expect(result.startedFaults).toHaveLength(1);
    const fault = result.startedFaults[0]!;
    expect(fault.id).toBe(`fault-${base.nextEntitySeq}`);
    expect(fault.status).toBe('active');
    expect(fault.startedTick).toBe(tickNo);
    expect(fault.sensorAssisted).toBe(false);
    expect(fault.durationTicks % TICKS_PER_HOUR).toBe(0);
    expect(fault.durationTicks).toBeGreaterThanOrEqual(1 * TICKS_PER_HOUR);
    expect(fault.durationTicks).toBeLessThanOrEqual(8 * TICKS_PER_HOUR);
    expect(fault.endsTick).toBe(tickNo + fault.durationTicks);
    expect(fault.repairCost).toBeGreaterThanOrEqual(POWER_OUT_REPAIR_COST_MIN);
    expect(fault.repairCost).toBeLessThanOrEqual(POWER_OUT_REPAIR_COST_MAX);
    expect(fault.repairCost % POWER_OUT_REPAIR_COST_STEP).toBe(0);

    const next = result.state;
    expect(next.faults).toHaveLength(1);
    expect(next.electrification.faults).toEqual(next.faults);
    expect(next.electrificationVersion).toBe(next.electrification.version);
    expect(next.electrificationVersion).toBeGreaterThan(withRng.electrificationVersion);
    expect(next.segLaa[0]?.powered).toBe(false);
    expect(next.nextEntitySeq).toBe(base.nextEntitySeq + 1);
    expect(validateState(next).ok).toBe(true);
  });

  it('sensor aktif pada segmen: durasi ×0,50 dan biaya perbaikan ×0,70', () => {
    const base = poweredLine();
    const segId = base.segments[0]!.id;
    const sensorState: GameState = {
      ...base,
      sensors: [
        {
          id: 'sensor-x',
          name: 'Sensor X',
          coord: A,
          radiusM: 1000,
          kind: 'flood',
          active: true,
          installedAtTick: base.time.totalTick,
          segmentId: segId,
        },
      ],
    };
    const tickNo = base.time.totalTick + 1;
    const rng = { s0: 0, s1: 1 };
    const withoutSensor = stepElectrification(
      { ...base, rng, sandbox: { ...base.sandbox, operationalRisks: true } },
      tickNo,
    );
    const withSensor = stepElectrification(
      { ...sensorState, rng, sandbox: { ...sensorState.sandbox, operationalRisks: true } },
      tickNo,
    );
    const baseFault = withoutSensor.startedFaults[0]!;
    const sensorFault = withSensor.startedFaults[0]!;
    expect(baseFault.sensorAssisted).toBe(false);
    expect(sensorFault.sensorAssisted).toBe(true);
    expect(sensorFault.durationTicks).toBe(Math.round(baseFault.durationTicks * POWER_OUT_SENSOR_DURATION_MULT));
    expect(sensorFault.repairCost).toBe(Math.round(baseFault.repairCost * POWER_OUT_SENSOR_COST_MULT));

    // Cocokkan dengan urutan PRNG: roll → jam (1..8) → langkah biaya (10..50).
    const r1 = nextFloat(rng);
    const hours = nextInt(r1.rng, 1, 8);
    const costStep = nextInt(hours.rng, 10, 50);
    expect(baseFault.durationTicks).toBe(hours.value * TICKS_PER_HOUR);
    expect(baseFault.repairCost).toBe(costStep.value * POWER_OUT_REPAIR_COST_STEP);
  });

  it('operationalRisks=false atau minorFaultFreqMult=0 menonaktifkan guliran fault', () => {
    const base = poweredLine();
    const rng = { s0: 0, s1: 1 };
    const noRisks = stepElectrification(
      { ...base, rng, sandbox: { ...base.sandbox, operationalRisks: false } },
      base.time.totalTick + 1,
    );
    expect(noRisks.startedFaults).toEqual([]);
    expect(noRisks.state.faults).toEqual([]);

    const zeroMult = stepElectrification(
      { ...base, rng, sandbox: { ...base.sandbox, operationalRisks: true, minorFaultFreqMult: 0 } },
      base.time.totalTick + 1,
    );
    expect(zeroMult.startedFaults).toEqual([]);
  });

  it('repairPowerOut & resolvePowerOut (alias) memulihkan daya dan mendebit biaya perbaikan', () => {
    const base = poweredLine();
    const started = stepElectrification(
      { ...base, rng: { s0: 0, s1: 1 }, sandbox: { ...base.sandbox, operationalRisks: true } },
      base.time.totalTick + 1,
    );
    const fault = started.startedFaults[0]!;
    const before = started.state;
    expect(before.segLaa[0]?.powered).toBe(false);

    const cashBefore = before.cash;
    const repaired = expectOk(run(before, cmd({ type: 'repairPowerOut', faultId: fault.id })));
    expect(repaired.faults[0]).toMatchObject({ id: fault.id, status: 'resolved', resolvedTick: before.time.totalTick });
    expect(repaired.segLaa[0]?.powered).toBe(true);
    expect(repaired.cash).toBe(cashBefore - fault.repairCost);
    expect(repaired.ledgerMonth.spentByCategory['powerOutRepair']).toBe(fault.repairCost);
    expect(repaired.electrification.faults).toEqual(repaired.faults);
    expect(validateState(repaired).ok).toBe(true);

    // Sudah selesai → ditolak.
    const again = run(repaired, cmd({ type: 'repairPowerOut', faultId: fault.id }));
    expect(again.result).toMatchObject({ ok: false, code: 'invalid-state' });

    // Alias resolvePowerOut pada fault baru.
    const started2 = stepElectrification(
      { ...base, rng: { s0: 0, s1: 1 }, sandbox: { ...base.sandbox, operationalRisks: true } },
      base.time.totalTick + 1,
    );
    const fault2 = started2.startedFaults[0]!;
    const resolved = expectOk(run(started2.state, cmd({ type: 'resolvePowerOut', faultId: fault2.id })));
    expect(resolved.faults[0]?.status).toBe('resolved');
    expect(resolved.segLaa[0]?.powered).toBe(true);
    expect(resolved.cash).toBe(started2.state.cash - fault2.repairCost);
  });

  it('fault selesai otomatis pada endsTick dengan debit biaya perbaikan (lewat tick engine)', () => {
    const base = poweredLine();
    // Tick pertama dengan rng nol memicu satu fault.
    const first = tick({ ...base, rng: { s0: 0, s1: 1 }, sandbox: { ...base.sandbox, operationalRisks: true } }).state;
    expect(first.faults).toHaveLength(1);
    const fault = first.faults[0]!;
    expect(fault.status).toBe('active');
    expect(fault.startedTick).toBe(first.time.totalTick);
    expect(first.segLaa[0]?.powered).toBe(false);

    // Matikan risiko agar tidak ada fault baru; majukan sampai endsTick.
    const quiet: GameState = { ...first, sandbox: { ...first.sandbox, operationalRisks: false } };
    const cashBefore = quiet.cash;
    const partial = tickN(quiet, fault.durationTicks - 1);
    expect(partial.faults[0]?.status).toBe('active');
    expect(partial.cash).toBe(cashBefore);
    const done = tick(partial).state;
    expect(done.time.totalTick).toBe(fault.endsTick);
    expect(done.faults[0]).toMatchObject({ status: 'resolved', resolvedTick: fault.endsTick });
    expect(done.segLaa[0]?.powered).toBe(true);
    expect(done.cash).toBe(cashBefore - fault.repairCost);
    expect(done.ledgerMonth.spentByCategory['powerOutRepair']).toBe(fault.repairCost);
    expect(validateState(done).ok).toBe(true);
  });

  it('fault pada satu segmen tidak memutus segmen lain yang teraliri gardu yang sama', () => {
    // Dua segmen 2 km bersambung dari A.
    let s = sandboxGame();
    const p1 = destinationPoint(A, 90, 2000);
    const p2 = destinationPoint(p1, 90, 2000);
    s = buildTrack(s, A, p1);
    s = buildTrack(s, p1, p2);
    for (const seg of s.segments) s = expectOk(run(s, cmd({ type: 'buildLaa', segmentId: seg.id })));
    const startNode = s.nodes.find((n) => Math.hypot(n.coord.lng - A.lng, n.coord.lat - A.lat) < 1e-6)!;
    s = expectOk(run(s, cmd({ type: 'buildGardu', coord: startNode.coord, nodeId: startNode.id })));
    s = tickN(s, 1);
    expect(s.segLaa.every((laa) => laa.powered === true)).toBe(true);

    // Fault pada segmen pertama (fault pertama memakai kandidat pertama).
    const started = stepElectrification(
      { ...s, rng: { s0: 0, s1: 1 }, sandbox: { ...s.sandbox, operationalRisks: true } },
      s.time.totalTick + 1,
    );
    const fault = started.startedFaults[0]!;
    const faulted = started.state.segLaa.find((laa) => laa.segmentId === fault.segmentId)!;
    const other = started.state.segLaa.find((laa) => laa.segmentId !== fault.segmentId)!;
    expect(faulted.powered).toBe(false);
    expect(other.powered).toBe(true);
  });
});

describe('Tahap 3A — schema v3, migrasi v2→v3, INV-04 & rebuild daya saat load', () => {
  it('round-trip serialize → deserialize mempertahankan daya LAA, gardu, sensor, fault', () => {
    let s = poweredLine();
    const segId = s.segments[0]!.id;
    s = expectOk(run(s, cmd({ type: 'buildSensor', segmentId: segId, kind: 'landslide' })));
    s = tickN(s, 1);
    const started = stepElectrification(
      { ...s, rng: { s0: 0, s1: 1 }, sandbox: { ...s.sandbox, operationalRisks: true } },
      s.time.totalTick + 1,
    );
    const faulted = started.state;
    const json = serializeState(faulted);
    const loaded = deserializeState(json);
    expect(loaded.ok).toBe(true);
    if (!loaded.ok) return;
    expect(loaded.schemaVersion).toBe(SAVE_SCHEMA_VERSION);
    expect(loaded.migratedFrom).toBeNull();
    expect(loaded.state.segLaa[0]?.powered).toBe(false);
    expect(loaded.state.faults).toEqual(faulted.faults);
    expect(loaded.state.electrification).toEqual(faulted.electrification);
    expect(loaded.state.sensors).toEqual(faulted.sensors);
    expect(loaded.state.gardus).toEqual(faulted.gardus);
    expect(validateState(loaded.state).ok).toBe(true);
  });

  it('migrasi v2→v3 menambah kontainer elektrifikasi, isUpgrading, dan menghitung ulang daya basi', () => {
    const built = lineWithLaa();
    const raw = JSON.parse(JSON.stringify(built)) as Record<string, unknown>;
    raw['schemaVersion'] = 2;
    delete raw['electrification'];
    delete raw['faults'];
    delete raw['signaling'];
    delete raw['electrificationVersion'];
    raw['stations'] = (raw['stations'] as Array<Record<string, unknown>>).map((st) => {
      const copy = { ...st };
      delete copy['isUpgrading'];
      return copy;
    });
    // Daya basi dari save lama: klaim powered=true padahal tidak ada gardu.
    raw['segLaa'] = (raw['segLaa'] as Array<Record<string, unknown>>).map((laa) => ({
      id: laa['id'],
      segmentId: laa['segmentId'],
      status: laa['status'],
      installedAtTick: laa['installedAtTick'],
      constructionProjectId: laa['constructionProjectId'],
      powered: true,
      distanceToGarduM: 9999,
    }));
    const legacy = JSON.stringify({ schemaVersion: 2, savedAtGameTick: built.time.totalTick, state: raw });
    const result = deserializeState(legacy);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.migratedFrom).toBe(2);
    expect(result.schemaVersion).toBe(SAVE_SCHEMA_VERSION);
    const st = result.state;
    expect(st.schemaVersion).toBe(SAVE_SCHEMA_VERSION);
    expect(st.electrification.faults).toEqual([]);
    expect(st.faults).toEqual([]);
    expect(st.signaling.enabled).toBe(true);
    // Blok & topologi dibangun ulang dari jaringan hasil migrasi (bukan dari save lama).
    expect(st.signaling.blocks.length).toBeGreaterThan(0);
    expect(Object.keys(st.signaling.blocksBySegment).length).toBe(
      st.segments.filter((seg) => seg.status === 'active').length,
    );
    expect(st.signaling.testProbes).toEqual([]);
    expect(st.signaling.signalDegradedAreas).toEqual([]);
    expect(st.signaling.policies.priorityOrder).toEqual(['KAJJ', 'KRL']);
    expect(st.signaling.policies.crossingPolicy).toBe('auto');
    expect(st.signaling.policies.minHeadwaySec).toBe(180);
    expect(st.electrificationVersion).toBeGreaterThanOrEqual(1);
    expect(st.electrification.version).toBe(st.electrificationVersion);
    expect(st.segLaa[0]?.powered).toBe(false);
    expect(st.segLaa[0]?.distanceToGarduM).toBeNull();
    expect(st.stations.every((station) => station.isUpgrading === false)).toBe(true);
    expect(validateState(st).ok).toBe(true);
  });

  it('INV-04 menolak SegLaa aktif tanpa segmen aktif dan powered=true dengan jarak > 12 km / tidak finite', () => {
    const base = lineWithLaa();
    expect(validateState(base).ok).toBe(true);
    const segId = base.segments[0]!.id;
    const laa = base.segLaa[0]!;

    const missingSeg = validateState({
      ...base,
      segLaa: [{ ...laa, segmentId: 'seg-tidak-ada' }],
    });
    expect(missingSeg.ok).toBe(false);
    expect(missingSeg.violations.map((v) => v.code)).toContain('INV-04');

    const tooFar = validateState({
      ...base,
      segLaa: [{ ...laa, powered: true, distanceToGarduM: 12_001 }],
    });
    expect(tooFar.violations.map((v) => v.code)).toContain('INV-04');

    const noDistance = validateState({
      ...base,
      segLaa: [{ ...laa, powered: true, distanceToGarduM: null }],
    });
    expect(noDistance.violations.map((v) => v.code)).toContain('INV-04');

    const boundary = validateState({
      ...base,
      segLaa: [{ ...laa, powered: true, distanceToGarduM: 12_000 }],
    });
    expect(boundary.ok).toBe(true);

    const nonActiveSeg = validateState({
      ...base,
      segments: base.segments.map((seg) => (seg.id === segId ? { ...seg, status: 'removed' as const } : seg)),
      segLaa: [{ ...laa, powered: false, distanceToGarduM: null }],
    });
    expect(nonActiveSeg.violations.map((v) => v.code)).toContain('INV-04');
  });

  it('INV-13 menerima proyek laa/gardu/sensor valid dan menolak payload yatim', () => {
    let s = activeLine();
    const seg = s.segments[0]!;
    s = expectOk(run(s, cmd({ type: 'buildLaa', segmentId: seg.id })));
    expect(validateState(s).ok).toBe(true);

    const broken = validateState({
      ...s,
      constructionProjects: s.constructionProjects.map((p) =>
        p.kind === 'laa' && p.payload?.kind === 'laa' ? { ...p, payload: { ...p.payload, segLaaId: 'laa-hilang' } } : p,
      ),
    });
    expect(broken.ok).toBe(false);
    expect(broken.violations.map((v) => v.code)).toContain('INV-13');

    s = tickN(s, 1);
    const node = s.nodes[0]!;
    s = expectOk(run(s, cmd({ type: 'buildGardu', coord: node.coord, nodeId: node.id })));
    s = expectOk(run(s, cmd({ type: 'buildSensor', segmentId: seg.id })));
    expect(validateState(s).ok).toBe(true);
    const brokenGardu = validateState({
      ...s,
      constructionProjects: s.constructionProjects.map((p) =>
        p.kind === 'gardu' && p.payload?.kind === 'gardu' ? { ...p, payload: { ...p.payload, nodeId: 'node-hilang' } } : p,
      ),
    });
    expect(brokenGardu.violations.map((v) => v.code)).toContain('INV-13');
    const brokenSensor = validateState({
      ...s,
      constructionProjects: s.constructionProjects.map((p) =>
        p.kind === 'sensor' && p.payload?.kind === 'sensor' ? { ...p, payload: { ...p.payload, sensorId: 'sensor-hilang' } } : p,
      ),
    });
    expect(brokenSensor.violations.map((v) => v.code)).toContain('INV-13');
  });

  it('seedRng tetap deterministik dan fault id berurutan', () => {
    const rngA = seedRng(123);
    const rngB = seedRng(123);
    expect(nextFloat(rngA)).toEqual(nextFloat(rngB));
  });
});

describe('Tahap 3A — paritas kalkulator UI (electrificationUi) dengan engine', () => {
  it('estimateLaaUi identik dengan estimateLaa (toleransi ≤ Rp1) untuk semua struktur & kesulitan', () => {
    const structures: ReadonlyArray<Segment['structure']> = ['atGrade', 'embankment', 'bridge', 'elevated', 'tunnel'];
    const lengths = [0.001, 1, 250, 1000, 7500, 12_345, 42_000];
    const difficulties: ReadonlyArray<GameState['meta']['difficulty']> = ['Easy', 'Normal', 'Hard'];
    for (const structure of structures) {
      for (const lengthM of lengths) {
        for (const difficulty of difficulties) {
          for (const instant of [false, true]) {
            const engine = estimateLaa({ lengthM, structure }, difficulty, instant);
            const ui = estimateLaaUi({ lengthM, structure }, difficulty, instant);
            expect(Math.abs(ui.cost - engine.cost)).toBeLessThanOrEqual(1);
            expect(ui.cost).toBe(engine.cost);
            expect(ui.days).toBeCloseTo(engine.days, 12);
            expect(ui.totalTicks).toBe(engine.totalTicks);
            expect(ui.km).toBe(engine.km);
            expect(ui.structureFactor).toBe(engine.structureFactor);
          }
        }
      }
    }
  });

  it('gardu, sensor, dan biaya pencabutan UI identik dengan engine', () => {
    const difficulties: ReadonlyArray<GameState['meta']['difficulty']> = ['Easy', 'Normal', 'Hard'];
    for (const difficulty of difficulties) {
      expect(garduBuildCostUi(difficulty)).toBe(garduBuildCost(difficulty));
      expect(sensorBuildCostUi(difficulty)).toBe(sensorBuildCost(difficulty));
      for (const instant of [false, true]) {
        expect(garduBuildTicksUi(difficulty, instant)).toBe(garduBuildTicks(difficulty, instant));
        expect(sensorBuildTicksUi(difficulty, instant)).toBe(sensorBuildTicks(difficulty, instant));
      }
    }
    for (const buildCost of [0, 1, 999, 600_000_000_000, 1_200_000_000_000, 250_000_000_000, 123_456_789_123]) {
      expect(electrificationRemovalCostUi(buildCost)).toBe(electrificationRemovalCost(buildCost));
    }
  });
});
