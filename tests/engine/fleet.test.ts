import { describe, expect, it } from 'vitest';
import {
  DIESEL_COACH_COST,
  FLEET_KUJR_MIN_CONDITION,
  FLEET_MODELS,
  FLEET_MODEL_IDS,
  FLEET_OVERHEAT_THRESHOLD,
  POWER_OUT_RATE_PER_SEGMENT_PER_MONTH,
  SAVE_SCHEMA_VERSION,
  TICKS_PER_DAY,
  TICKS_PER_MONTH,
  fleetDeliveryTicks,
  fleetMaintenancePrice,
  fleetPurchasePrice,
  fleetUnitSellValue,
} from '../../src/engine/balance';
import type { FleetModelId } from '../../src/engine/balance';
import type { Command, Phase2Command, Phase4ACommand } from '../../src/engine/commands';
import { stepElectrification } from '../../src/engine/electrification/power';
import { applyCommand, createNewGame, tick } from '../../src/engine/engine';
import {
  canLocomotiveTowKirow,
  canUnitServeRoute,
  computeEffectiveSpeedOnGrade,
  computeLaaDamageMultiplier,
  computeMaintenanceCost,
  computeUnitBookValue,
  createInitialFleetState,
  selectNearestIdleLocomotiveForKirow,
  stepFleetTick,
  stepUnitThermal,
} from '../../src/engine/fleet';
import { depotBuildCost, depotUpgradeCost } from '../../src/engine/network';
import { deserializeState } from '../../src/engine/save/deserialize';
import { serializeState } from '../../src/engine/save/serialize';
import { validateState } from '../../src/engine/save/validate';
import { nextFloat, seedRng } from '../../src/engine/time/prng';
import type { Coord, FleetUnit, GameState, RegionData } from '../../src/engine/types';

const A: Coord = { lng: 106.8, lat: -6.2 };

let cmdSeq = 0;
type Phase2Input<T extends Phase2Command> = T extends unknown ? Omit<T, 'cmdId'> : never;
function cmd2<T extends Phase2Command>(command: Phase2Input<T>): T {
  cmdSeq += 1;
  return { ...(command as object), cmdId: `f2-${cmdSeq}` } as T;
}
type Phase4Input<T extends Phase4ACommand> = T extends unknown ? Omit<T, 'cmdId'> : never;
function cmd4<T extends Phase4ACommand>(command: Phase4Input<T>): T {
  cmdSeq += 1;
  return { ...(command as object), cmdId: `f4-${cmdSeq}` } as T;
}

function runCommand(state: GameState, command: Command, region: RegionData | null = null): GameState {
  const res = applyCommand(state, command, region);
  if (!res.result.ok) throw new Error(`command gagal: ${res.result.error}`);
  return res.state;
}

function tryCommand(state: GameState, command: Command): { ok: boolean; error: string; code: string; state: GameState } {
  const res = applyCommand(state, command);
  return {
    ok: res.result.ok,
    error: res.result.ok ? '' : res.result.error,
    code: res.result.ok ? '' : res.result.code,
    state: res.state,
  };
}

function tickN(state: GameState, count: number): GameState {
  let current = state;
  for (let i = 0; i < count; i += 1) current = tick(current).state;
  return current;
}

function newGame(instant = true, cash = 50_000_000_000_000): GameState {
  return createNewGame({
    mode: 'Sandbox',
    difficulty: 'Normal',
    company: 'PT Uji Armada',
    seed: 4242,
    sandbox: {
      unlimitedMoney: false,
      customCash: cash,
      instantConstruction: instant,
      trackCostsInfoOnly: false,
    },
  });
}

/** State dengan satu depo aktif (slot 6) di koordinat A. */
function withDepot(instant = true, cash = 50_000_000_000_000, tracks = 6): GameState {
  let s = newGame(instant, cash);
  s = runCommand(
    s,
    cmd2({ type: 'buildDepot', coord: A, kind: tracks > 6 ? 'large' : 'small', tracks, expectedCost: depotBuildCost('small', 'Normal', tracks) }),
  );
  s = tickN(s, instant ? 1 : 6);
  expect(s.depots[0]?.status).toBe('active');
  return s;
}

function buy(
  state: GameState,
  modelId: FleetModelId,
  options: {
    depotId?: string;
    coachCount?: number;
    coachModelId?: FleetModelId;
    autoCouple?: boolean;
    formationCars?: number;
    expectedCost?: number;
    count?: number;
  } = {},
): GameState {
  const depotId = options.depotId ?? state.depots[0]!.id;
  const count = options.count ?? 1;
  // Tahap 4B1-FIX2: lokomotif diesel default tanpa gerbong; gerbong awal opsional berbayar terpisah.
  const coachCount = options.coachCount ?? 0;
  const coachModelId: FleetModelId = options.coachModelId ?? 'K3_COACH';
  const coachCost =
    coachCount > 0 ? fleetPurchasePrice(coachModelId, 0, state.meta.difficulty) * coachCount : 0;
  const expectedCost =
    options.expectedCost ?? fleetPurchasePrice(modelId, 0, state.meta.difficulty) * count + coachCost;
  return runCommand(
    state,
    cmd4({
      type: 'buyFleetUnit',
      modelId,
      depotId,
      ...(options.coachCount !== undefined ? { coachCount: options.coachCount } : {}),
      ...(options.coachModelId !== undefined ? { coachModelId: options.coachModelId } : {}),
      ...(options.autoCouple !== undefined ? { autoCouple: options.autoCouple } : {}),
      ...(options.formationCars !== undefined ? { formationCars: options.formationCars } : {}),
      ...(options.count !== undefined ? { count: options.count } : {}),
      expectedCost,
    }),
  );
}

function firstUnit(state: GameState): FleetUnit {
  const unit = Object.values(state.fleet.units)[0];
  if (!unit) throw new Error('tidak ada unit armada');
  return unit;
}

describe('P4A-1 — katalog armada & balancing', () => {
  it('10 model dalam 4 kategori (termasuk gerbong terpisah) dengan harga, batas gerbong, stok, dan sifat khas resmi', () => {
    expect(FLEET_MODEL_IDS).toHaveLength(10);
    expect(FLEET_MODELS.K3_COACH).toMatchObject({ category: 'coach', price: 30_000_000_000, deliveryDays: 0.5, maxAgeYears: 30, requiresLocomotive: true });
    expect(FLEET_MODELS.K1_COACH).toMatchObject({ category: 'coach', price: 55_000_000_000, deliveryDays: 1, maxAgeYears: 30, requiresLocomotive: true });
    expect(FLEET_MODELS.CC201).toMatchObject({ category: 'diesel', price: 180_000_000_000, deliveryDays: 1, maxSpeedKmh: 100, maxCoaches: 8, defaultCoaches: 4 });
    expect(FLEET_MODELS.CC203).toMatchObject({ category: 'diesel', price: 350_000_000_000, deliveryDays: 2, maxCoaches: 12, defaultCoaches: 6, gradeSpeedFactor: 0.9, overheatRiskMult: 2.2, overheatThresholdPct: 1.5 });
    expect(FLEET_MODELS.CC206).toMatchObject({ category: 'diesel', price: 550_000_000_000, deliveryDays: 3, maxCoaches: 16, defaultCoaches: 8, gradeSpeedFactor: 1.0, overheatRiskMult: 0.35 });
    expect(FLEET_MODELS.CC201.gradeSpeedFactor).toBe(0.6);
    expect(FLEET_MODELS.CC201.gradeSoftThresholdPct).toBe(1.0);
    expect(FLEET_MODELS.JR205).toMatchObject({ category: 'krl', price: 400_000_000_000, deliveryDays: 0.5, maxSpeedKmh: 100, stockLimit: 40, maxAgeYears: 15, maintenanceFreqMult: 1.8, degradationMult: 1.8 });
    expect(FLEET_MODELS.JR205.formations).toEqual([4, 6, 8, 10, 12]);
    expect(FLEET_MODELS.CLI125).toMatchObject({ category: 'krl', price: 1_200_000_000_000, deliveryDays: 10, maxSpeedKmh: 120, maxAgeYears: 30, maintenanceFreqMult: 0.6, degradationMult: 0.55 });
    expect(FLEET_MODELS.CLI125.formations).toEqual([8, 12]);
    expect(FLEET_MODELS.KRD_NR).toMatchObject({ category: 'support', price: 280_000_000_000, deliveryDays: 2, maxSpeedKmh: 90, supportRole: 'rescue_breakdown', selfPropelled: true, requiresElectricPower: false });
    expect(FLEET_MODELS.KUJR).toMatchObject({ category: 'support', price: 320_000_000_000, deliveryDays: 2, maxSpeedKmh: 80, supportRole: 'laa_maintenance', laaDamageReductionMult: 0.5 });
    expect(FLEET_MODELS.KIROW).toMatchObject({ category: 'support', price: 450_000_000_000, deliveryDays: 5, maxSpeedKmh: 80, supportRole: 'rescue_heavy', selfPropelled: false, requiresLocomotive: true });
    // Kelebihan/kekurangan Bahasa Indonesia tersedia untuk kartu UI.
    for (const id of FLEET_MODEL_IDS) {
      expect(FLEET_MODELS[id].pros.length).toBeGreaterThan(0);
      expect(FLEET_MODELS[id].cons.length).toBeGreaterThan(0);
    }
    expect(DIESEL_COACH_COST).toBe(30_000_000_000);
  });

  it('kalkulator biaya bersama: harga beli, gerbong, perawatan, nilai jual & pengali kesulitan', () => {
    expect(fleetPurchasePrice('CC201', 4, 'Normal')).toBe(180e9 + 4 * 30e9);
    expect(fleetPurchasePrice('CC201', 4, 'Hard')).toBe(Math.round((180e9 + 4 * 30e9) * 1.15));
    // coachCount > maxCoaches dijepit ke batas (validasi penolakan ada di engine command).
    expect(fleetPurchasePrice('CC201', 99, 'Normal')).toBe(fleetPurchasePrice('CC201', 8, 'Normal'));
    expect(fleetPurchasePrice('JR205', 0, 'Normal')).toBe(400e9);
    // Angka mentah dokumen diuji pada tempo 'realistic' (1× durasi penuh).
    expect(fleetDeliveryTicks('CLI125', false, 'realistic')).toBe(10 * TICKS_PER_DAY);
    expect(fleetDeliveryTicks('JR205', false, 'realistic')).toBe(Math.round(0.5 * TICKS_PER_DAY));
    expect(fleetDeliveryTicks('CLI125', true, 'realistic')).toBe(0);
    expect(fleetMaintenancePrice('CC201', 'Normal')).toBe(Math.round(180e9 * 0.03 * 1.0));
    expect(fleetMaintenancePrice('CC206', 'Normal')).toBe(Math.round(550e9 * 0.03 * 1.8));
    // Nilai jual: 50% × kondisi × umur, minimum 10%.
    const fresh = fleetUnitSellValue({ modelId: 'CC201', purchaseCost: 300e9, condition: 100, ageDays: 0 });
    expect(fresh).toBe(Math.round(300e9 * 0.5));
    const aged = fleetUnitSellValue({ modelId: 'CC201', purchaseCost: 300e9, condition: 100, ageDays: 30 * 365 });
    expect(aged).toBe(Math.round(300e9 * 0.1));
    const half = fleetUnitSellValue({ modelId: 'CC201', purchaseCost: 300e9, condition: 50, ageDays: 0 });
    expect(half).toBe(Math.round(300e9 * 0.5 * 0.5));
  });
});

describe('P4A-2 — handler mutasi armada & proteksi', () => {
  it('beli: validasi model, depo, batas gerbong CC201 ≤ 8, slot penuh, expectedCost & dana', () => {
    const base = withDepot(true);
    // Model tidak dikenal.
    expect(tryCommand(base, cmd4({ type: 'buyFleetUnit', modelId: 'X999' as FleetModelId, depotId: base.depots[0]!.id })).code).toBe('invalid-command');
    // Depo tidak ada.
    expect(tryCommand(base, cmd4({ type: 'buyFleetUnit', modelId: 'CC201', depotId: 'dp-tidak-ada' })).ok).toBe(false);
    // Tahap 4B2: pembelian gerbong dibundel ke lokomotif ditolak (harus terpisah).
    const over = tryCommand(
      base,
      cmd4({ type: 'buyFleetUnit', modelId: 'CC201', depotId: base.depots[0]!.id, coachCount: 9 }),
    );
    expect(over.ok).toBe(false);
    expect(over.code).toBe('invalid-command');
    expect(
      tryCommand(base, cmd4({ type: 'buyFleetUnit', modelId: 'CC203', depotId: base.depots[0]!.id, coachCount: 1 })).ok,
    ).toBe(false);
    // expectedCost salah → price-mismatch.
    expect(
      tryCommand(
        base,
        cmd4({ type: 'buyFleetUnit', modelId: 'CC201', depotId: base.depots[0]!.id, expectedCost: 1 }),
      ).code,
    ).toBe('price-mismatch');
    // Dana tidak cukup.
    const poor: GameState = { ...withDepot(true), cash: 100_000_000 };
    expect(
      tryCommand(
        poor,
        cmd4({
          type: 'buyFleetUnit',
          modelId: 'CC201',
          depotId: poor.depots[0]!.id,
          expectedCost: fleetPurchasePrice('CC201', 0, 'Normal'),
        }),
      ).code,
    ).toBe('insufficient-funds');

    // Beli sukses: kas berkurang tepat = expectedCost, amplop anggaran armada terpakai.
    const cost = fleetPurchasePrice('CC201', 0, 'Normal');
    const after = buy(base, 'CC201', { expectedCost: cost });
    expect(base.cash - after.cash).toBe(cost);
    expect(after.budgetEnvelope.spent['armada']).toBe(cost);
    const unit = firstUnit(after);
    expect(unit).toMatchObject({
      modelId: 'CC201',
      category: 'diesel',
      status: 'idle',
      // Tahap 4B1-FIX: lokomotif datang KOSONG tanpa gerbong.
      coachCount: 0,
      coupledCoachIds: [],
      condition: 100,
      ageDays: 0,
      overheatHeat: 0,
      isOverheated: false,
      attachedLocomotiveId: null,
      purchaseCost: cost,
    });
    expect(after.fleet.fleetVersion).toBeGreaterThan(base.fleet.fleetVersion);
  });

  it('beli non-instan: status delivering & sisa tick sesuai waktu kirim; CLI-125 10 hari', () => {
    const instantBase = withDepot(true, 50_000_000_000_000, 12);
    const nonInstant = applyCommand(instantBase, {
      type: 'updateSandboxOptions',
      cmdId: 'opt-1',
      patch: { instantConstruction: false },
    } as Command).state;
    // Angka mentah dokumen (CLI-125 = 10 hari) diuji pada tempo 'realistic'.
    const base = applyCommand(nonInstant, {
      type: 'setProjectPace',
      cmdId: 'pace-1',
      pace: 'realistic',
    } as Command).state;
    const withCli = buy(base, 'CLI125', { formationCars: 8 });
    const cli = firstUnit(withCli);
    expect(cli.status).toBe('delivering');
    expect(cli.deliveryTotalTicks).toBe(10 * TICKS_PER_DAY);
    expect(cli.deliveryRemainingTicks).toBe(10 * TICKS_PER_DAY);
    const withJr = buy(withCli, 'JR205', { formationCars: 10 });
    const jr = Object.values(withJr.fleet.units).find((u) => u.modelId === 'JR205')!;
    expect(jr.status).toBe('delivering');
    expect(jr.deliveryTotalTicks).toBe(Math.round(0.5 * TICKS_PER_DAY));
    expect(jr.formationCars).toBe(10);
    // Formasi tidak valid ditolak.
    expect(
      tryCommand(
        base,
        cmd4({ type: 'buyFleetUnit', modelId: 'CLI125', depotId: base.depots[0]!.id, formationCars: 5 }),
      ).code,
    ).toBe('validation-failed');
    // Stok JR205 berkurang.
    expect(withJr.fleet.usedStockByModel['JR205']).toBe(1);
    // Simulasi pengiriman selesai → idle lewat stepFleetTick.
    const done = stepFleetTick({ ...withJr, fleet: { ...withJr.fleet, units: { [jr.id]: { ...jr, deliveryRemainingTicks: 1 } } } }, false);
    const delivered = done.state.fleet.units[jr.id]!;
    expect(delivered.status).toBe('idle');
    expect(delivered.deliveryRemainingTicks).toBe(0);
    expect(done.events.some((e) => e.type === 'fleetDelivered' && e.unitId === jr.id)).toBe(true);
  });

  it('stok impor JR205 dibatasi 40 set & slot depo penuh ditolak sampai upgrade', () => {
    const base = withDepot(true);
    // Stok habis (40 terpakai) → tolak.
    const stockFull: GameState = {
      ...base,
      fleet: { ...base.fleet, usedStockByModel: { JR205: 40 } },
    };
    const rejected = tryCommand(
      stockFull,
      cmd4({
        type: 'buyFleetUnit',
        modelId: 'JR205',
        depotId: base.depots[0]!.id,
        formationCars: 8,
        expectedCost: fleetPurchasePrice('JR205', 0, 'Normal'),
      }),
    );
    expect(rejected.ok).toBe(false);
    expect(rejected.error).toContain('Stok');

    // Depo 6 slot: 6 unit instant memenuhi semua slot; unit ke-7 ditolak.
    let s = base;
    for (let i = 0; i < 6; i += 1) s = buy(s, 'KRD_NR');
    expect(Object.keys(s.fleet.units)).toHaveLength(6);
    const seventh = tryCommand(
      s,
      cmd4({
        type: 'buyFleetUnit',
        modelId: 'KRD_NR',
        depotId: s.depots[0]!.id,
        expectedCost: fleetPurchasePrice('KRD_NR', 0, 'Normal'),
      }),
    );
    expect(seventh.ok).toBe(false);
    expect(seventh.error).toContain('Slot depo penuh');

    // Upgrade depo ke 10 slot → unit ke-7 & ke-8 sukses.
    s = tickN(
      runCommand(
        s,
        cmd2({
          type: 'upgradeDepot',
          depotId: s.depots[0]!.id,
          targetTracks: 10,
          expectedCost: depotUpgradeCost('Normal', 4),
        }),
      ),
      2,
    );
    expect(s.depots[0]?.slots).toBe(10);
    s = buy(s, 'KRD_NR');
    s = buy(s, 'KRD_NR');
    expect(Object.keys(s.fleet.units)).toHaveLength(8);
    expect(validateState(s).violations).toEqual([]);
  });

  it('rangkai & lepas gerbong terpisah (CC201 ≤ 8), perawatan, pindah depo, jual & proteksi Kirow', () => {
    let s = withDepot(true);
    // Tahap 4B1-FIX: lokomotif datang kosong, gerbong dibeli terpisah (batch 8 unit).
    s = buy(s, 'CC201');
    s = buy(s, 'K3_COACH', { count: 8 });
    const locoId = Object.values(s.fleet.units).find((u) => u.modelId === 'CC201')!.id;
    const coachIds = Object.values(s.fleet.units)
      .filter((u) => u.modelId === 'K3_COACH')
      .map((u) => u.id)
      .sort();
    expect(coachIds).toHaveLength(8);
    // Rangkai 8 gerbong ke CC201 → sukses, dua arah konsisten.
    s = runCommand(s, cmd4({ type: 'coupleCoaches', locomotiveId: locoId, coachIds }));
    expect(s.fleet.units[locoId]?.coupledCoachIds).toHaveLength(8);
    expect(s.fleet.units[locoId]?.coachCount).toBe(8);
    expect(s.fleet.units[coachIds[0]!]?.attachedLocomotiveId).toBe(locoId);
    // Lepas 1 gerbong (8 → 7).
    s = runCommand(s, cmd4({ type: 'decoupleCoaches', locomotiveId: locoId, coachIds: [coachIds[0]!] }));
    expect(s.fleet.units[locoId]?.coupledCoachIds).toHaveLength(7);
    expect(s.fleet.units[coachIds[0]!]?.attachedLocomotiveId).toBeNull();
    // Rangkai kembali (7 → 8).
    s = runCommand(s, cmd4({ type: 'coupleCoaches', locomotiveId: locoId, coachIds: [coachIds[0]!] }));
    expect(s.fleet.units[locoId]?.coachCount).toBe(8);
    // Di atas 8 ditolak (COACH_LIMIT_EXCEEDED).
    s = buy(s, 'K3_COACH', { count: 1, depotId: s.depots[0]!.id });
    const extraCoach = Object.values(s.fleet.units).find(
      (u) => u.modelId === 'K3_COACH' && !coachIds.includes(u.id),
    )!;
    const over = tryCommand(s, cmd4({ type: 'coupleCoaches', locomotiveId: locoId, coachIds: [extraCoach.id] }));
    expect(over.code).toBe('coach-limit-exceeded');
    expect(over.error).toContain('maksimal hanya menarik 8');
    const unitId = locoId;
    // Unit dalam pengiriman tidak bisa dijual.
    const delivering: GameState = {
      ...s,
      fleet: { ...s.fleet, units: { [unitId]: { ...s.fleet.units[unitId]!, status: 'delivering' } } },
    };
    expect(tryCommand(delivering, cmd4({ type: 'sellFleetUnit', unitId })).ok).toBe(false);
    // Jual lokomotif → gerbong TIDAK ikut terhapus, hanya dilepas.
    const sellLoco = runCommand(s, cmd4({ type: 'sellFleetUnit', unitId }));
    expect(sellLoco.fleet.units[unitId]).toBeUndefined();
    expect(sellLoco.fleet.units[coachIds[0]!]?.attachedLocomotiveId).toBeNull();

    // Perawatan: kondisi 40 → +27 (maks 100) setelah selesai, overheat direset.
    const m0 = buy(s, 'CC201');
    const maintUnitId = Object.values(m0.fleet.units).find((u) => u.modelId === 'CC201' && u.id !== unitId)!.id;
    const damaged: GameState = {
      ...m0,
      fleet: {
        ...m0.fleet,
        units: { [maintUnitId]: { ...m0.fleet.units[maintUnitId]!, condition: 40, overheatHeat: 80, isOverheated: false } },
      },
    };
    const maintCost = computeMaintenanceCost({ modelId: 'CC201' }, 'Normal');
    expect(maintCost).toBe(fleetMaintenancePrice('CC201', 'Normal'));
    const damagedNonInstant = applyCommand(
      applyCommand(damaged, {
        type: 'updateSandboxOptions',
        cmdId: 'opt-2',
        patch: { instantConstruction: false },
      } as Command).state,
      { type: 'setProjectPace', cmdId: 'pace-2', pace: 'realistic' } as Command,
    ).state;
    let m = runCommand(damagedNonInstant, cmd4({ type: 'sendFleetToMaintenance', unitId: maintUnitId, expectedCost: maintCost }));
    expect(m.fleet.units[maintUnitId]?.maintenanceTotalTicks).toBe(2 * TICKS_PER_DAY);
    expect(m.fleet.units[maintUnitId]?.status).toBe('maintenance');
    expect(damaged.cash - m.cash).toBe(maintCost);
    const after = stepFleetTick(
      { ...m, fleet: { ...m.fleet, units: { [maintUnitId]: { ...m.fleet.units[maintUnitId]!, maintenanceRemainingTicks: 1 } } } },
      false,
    );
    const repaired = after.state.fleet.units[maintUnitId]!;
    expect(repaired.status).toBe('idle');
    expect(repaired.condition).toBeGreaterThan(40);
    expect(repaired.condition).toBeLessThanOrEqual(100);
    expect(repaired.overheatHeat).toBe(0);
    expect(repaired.isOverheated).toBe(false);
    expect(after.events.some((e) => e.type === 'fleetMaintenanceDone')).toBe(true);

    // Jual unit mengkredit nilai jual & menghapus unit.
    const sellValue = fleetUnitSellValue(m.fleet.units[maintUnitId]!);
    expect(sellValue).toBeGreaterThan(0);
    const cashBeforeSell = m.cash;
    const sold = runCommand(m, cmd4({ type: 'sellFleetUnit', unitId: maintUnitId }));
    expect(sold.fleet.units[maintUnitId]).toBeUndefined();
    expect(sold.cash - cashBeforeSell).toBe(sellValue);
    expect(sold.budgetEnvelope.spent['armada']).toBeGreaterThanOrEqual(0);
  });

  it('Kirow: wajib ditarik lokomotif diesel idle; taut/lepas & proteksi jual lokomotif', () => {
    let s = withDepot(true);
    s = buy(s, 'CC201');
    s = buy(s, 'KIROW');
    const loco = Object.values(s.fleet.units).find((u) => u.modelId === 'CC201')!;
    const kirow = Object.values(s.fleet.units).find((u) => u.modelId === 'KIROW')!;
    // Tanpa lokomotif tertaut: tidak bisa melayani rute.
    expect(canUnitServeRoute(kirow, false)).toBe(false);
    // Taut otomatis → memilih CC201 idle terdekat.
    const coupled = runCommand(s, cmd4({ type: 'coupleKirowLocomotive', unitId: kirow.id }));
    expect(coupled.fleet.units[kirow.id]?.attachedLocomotiveId).toBe(loco.id);
    expect(canUnitServeRoute(coupled.fleet.units[kirow.id]!, false)).toBe(true);
    // Lokomotif yang sedang menarik Kirow tidak bisa dijual.
    const sellLoco = tryCommand(coupled, cmd4({ type: 'sellFleetUnit', unitId: loco.id }));
    expect(sellLoco.ok).toBe(false);
    expect(sellLoco.error).toContain('menarik');
    // Kirow kedua tanpa lokomotif tersisa → gagal taut otomatis.
    s = buy(coupled, 'KIROW');
    const secondKirow = Object.values(s.fleet.units).find((u) => u.modelId === 'KIROW' && u.id !== kirow.id)!;
    const noLoco = tryCommand(s, cmd4({ type: 'coupleKirowLocomotive', unitId: secondKirow.id }));
    expect(noLoco.ok).toBe(false);
    // Lepas tautan → Kirow kembali tidak bisa melayani.
    const decoupled = runCommand(coupled, cmd4({ type: 'decoupleKirowLocomotive', unitId: kirow.id }));
    expect(decoupled.fleet.units[kirow.id]?.attachedLocomotiveId).toBeNull();
    // Jual Kirow saat tertaut membolehkan (loco tetap ada).
    const soldKirow = runCommand(coupled, cmd4({ type: 'sellFleetUnit', unitId: kirow.id }));
    expect(soldKirow.fleet.units[kirow.id]).toBeUndefined();
    expect(soldKirow.fleet.units[loco.id]).toBeDefined();
  });

  it('sellDepot menolak depo yang masih berisi armada (DEPOT_NOT_EMPTY)', () => {
    let s = withDepot(true);
    s = buy(s, 'KRD_NR');
    const depotId = s.depots[0]!.id;
    const res = tryCommand(s, cmd2({ type: 'sellDepot', depotId }));
    expect(res.ok).toBe(false);
    expect(res.code).toBe('depot-not-empty');
    expect(res.error).toContain('DEPOT_NOT_EMPTY');
    // Jual unit → depo kosong → jual depo sukses.
    const unitId = firstUnit(s).id;
    s = runCommand(s, cmd4({ type: 'sellFleetUnit', unitId }));
    const okSell = tryCommand(s, cmd2({ type: 'sellDepot', depotId }));
    expect(okSell.ok).toBe(true);
  });

  it('pindah depo memindahkan slot ke depo aktif lain yang masih kosong', () => {
    let s = withDepot(true, 50_000_000_000_000, 6);
    // Depo kedua di koordinat berbeda.
    const B: Coord = { lng: 106.9, lat: -6.2 };
    s = tickN(
      runCommand(
        s,
        cmd2({ type: 'buildDepot', coord: B, kind: 'small', tracks: 6, expectedCost: depotBuildCost('small', 'Normal', 6) }),
      ),
      1,
    );
    s = buy(s, 'KRD_NR');
    const unit = firstUnit(s);
    const otherDepot = s.depots.find((d) => d.id !== unit.depotId)!;
    const moved = runCommand(s, cmd4({ type: 'assignFleetDepot', unitId: unit.id, depotId: otherDepot.id }));
    expect(moved.fleet.units[unit.id]?.depotId).toBe(otherDepot.id);
    expect(validateState(moved).violations).toEqual([]);
  });
});

describe('P4A-2 — trait balancing murni (siap Tahap 4B)', () => {
  function fakeUnit(overrides: Partial<FleetUnit>): FleetUnit {
    return {
      id: 'fl-1',
      name: 'Uji',
      fleetNumber: 'CC 201 83 01',
      buildYear: 1983,
      modelId: 'CC201',
      category: 'diesel',
      status: 'idle',
      depotId: 'dp-1',
      purchasedAtTick: 0,
      deliveryRemainingTicks: 0,
      deliveryTotalTicks: 0,
      condition: 100,
      ageDays: 0,
      coachCount: 4,
      coupledCoachIds: [],
      formationCars: 0,
      overheatHeat: 0,
      isOverheated: false,
      attachedLocomotiveId: null,
      purchaseCost: 1,
      maintenanceRemainingTicks: 0,
      maintenanceTotalTicks: 0,
      ...overrides,
    };
  }

  it('computeEffectiveSpeedOnGrade: penalti tanjakan CC201, keunggulan CC203/CC206, Kirow tanpa lokomotif = 0', () => {
    const cc201 = fakeUnit({ modelId: 'CC201', category: 'diesel' });
    const cc203 = fakeUnit({ modelId: 'CC203', category: 'diesel' });
    const cc206 = fakeUnit({ modelId: 'CC206', category: 'diesel' });
    expect(computeEffectiveSpeedOnGrade(cc201, 100, 0)).toBe(100);
    expect(computeEffectiveSpeedOnGrade(cc201, 100, 1.0)).toBe(100); // belum di atas ambang 1%
    expect(computeEffectiveSpeedOnGrade(cc201, 100, 2.5)).toBe(Math.round(100 * 0.6));
    expect(computeEffectiveSpeedOnGrade(cc203, 120, 2.5)).toBe(Math.round(120 * 0.9));
    expect(computeEffectiveSpeedOnGrade(cc206, 120, 2.5)).toBe(120);
    // Batas kecepatan model (Kirow 80 km/j saat ditarik).
    const kirow = fakeUnit({ modelId: 'KIROW', category: 'support', attachedLocomotiveId: null, coachCount: 0 });
    expect(computeEffectiveSpeedOnGrade(kirow, 120, 0)).toBe(0);
    expect(computeEffectiveSpeedOnGrade({ ...kirow, attachedLocomotiveId: 'fl-loco' }, 120, 0)).toBe(80);
    // Overheat → berhenti.
    expect(computeEffectiveSpeedOnGrade({ ...cc206, isOverheated: true }, 120, 0)).toBe(0);
  });

  it('stepUnitThermal: CC203 cepat overheat di tanjakan, CC206 tahan panas, mendingin saat berhenti (murni)', () => {
    const cc203 = fakeUnit({ modelId: 'CC203', category: 'diesel', overheatHeat: 0 });
    const cc206 = fakeUnit({ modelId: 'CC206', category: 'diesel', overheatHeat: 0 });
    // 60 dtk menanjak 2% beban penuh.
    const h203 = stepUnitThermal(cc203, 2, 1, true, 60);
    const h206 = stepUnitThermal(cc206, 2, 1, true, 60);
    expect(cc203.overheatHeat).toBe(0); // input tidak dimutasi (murni)
    expect(h203.overheatHeat).toBeGreaterThan(h206.overheatHeat);
    expect(h203.isOverheated).toBe(false);
    // CC203 mencapai overheat lebih cepat daripada CC206.
    let heat203 = 0;
    let steps203 = 0;
    while (heat203 < FLEET_OVERHEAT_THRESHOLD && steps203 < 2000) {
      const step = stepUnitThermal(fakeUnit({ modelId: 'CC203', overheatHeat: heat203 }), 3, 1, true, 10);
      heat203 = step.overheatHeat;
      steps203 += 1;
    }
    expect(steps203).toBeLessThan(2000);
    // CC206 setelah durasi yang sama jauh lebih dingin & tidak overheat.
    let heat206 = 0;
    for (let i = 0; i < steps203; i += 1) {
      heat206 = stepUnitThermal(fakeUnit({ modelId: 'CC206', overheatHeat: heat206 }), 3, 1, true, 10).overheatHeat;
    }
    expect(heat206).toBeLessThan(heat203);
    // Berhenti → mendingin.
    const cooled = stepUnitThermal(fakeUnit({ modelId: 'CC203', overheatHeat: 80 }), 0, 0, false, 60);
    expect(cooled.overheatHeat).toBeLessThan(80);
    // KRL tidak punya panas mesin diesel.
    const krl = stepUnitThermal(fakeUnit({ modelId: 'JR205', category: 'krl' }), 2, 1, true, 60);
    expect(krl.overheatHeat).toBe(0);
  });

  it('canLocomotiveTowKirow, canUnitServeRoute & computeLaaDamageMultiplier (KUJR)', () => {
    const idle = fakeUnit({ modelId: 'CC203', condition: 20 });
    expect(canLocomotiveTowKirow(idle)).toBe(true);
    expect(canLocomotiveTowKirow({ ...idle, condition: 19.9 })).toBe(false);
    expect(canLocomotiveTowKirow({ ...idle, isOverheated: true })).toBe(false);
    expect(canLocomotiveTowKirow({ ...idle, status: 'maintenance' })).toBe(false);
    expect(canLocomotiveTowKirow(fakeUnit({ modelId: 'JR205', category: 'krl' }))).toBe(false);

    const krl = fakeUnit({ modelId: 'JR205', category: 'krl' });
    expect(canUnitServeRoute(krl, true)).toBe(true);
    expect(canUnitServeRoute(krl, false)).toBe(false);
    const diesel = fakeUnit({ modelId: 'CC201', category: 'diesel' });
    expect(canUnitServeRoute(diesel, false)).toBe(true);
    expect(canUnitServeRoute({ ...diesel, status: 'retired' }, true)).toBe(false);

    const base = withDepot(true);
    expect(computeLaaDamageMultiplier(base)).toBe(1);
    const withKujr = buy(base, 'KUJR');
    expect(computeLaaDamageMultiplier(withKujr)).toBe(0.5);
    const kujrId = Object.values(withKujr.fleet.units).find((u) => u.modelId === 'KUJR')!.id;
    const delivering = {
      ...withKujr,
      fleet: { ...withKujr.fleet, units: { [kujrId]: { ...withKujr.fleet.units[kujrId]!, status: 'delivering' as const } } },
    };
    expect(computeLaaDamageMultiplier(delivering)).toBe(1);
    const lowCond = {
      ...withKujr,
      fleet: {
        ...withKujr.fleet,
        units: { [kujrId]: { ...withKujr.fleet.units[kujrId]!, condition: FLEET_KUJR_MIN_CONDITION - 1 } },
      },
    };
    expect(computeLaaDamageMultiplier(lowCond)).toBe(1);
  });

  it('KUJR aktif menurunkan laju gangguan LAA (powerOut) −50% secara deterministik di stepElectrification', () => {
    // Cari RNG dengan roll pertama di [0.26, 0.49) agar ambang 0.5 vs 0.25 terbedakan.
    let chosen = seedRng(1);
    let found = false;
    for (let seed = 1; seed < 5000; seed += 1) {
      const rng = seedRng(seed);
      const roll = nextFloat(rng);
      if (roll.value >= 0.26 && roll.value < 0.49) {
        chosen = rng;
        found = true;
        break;
      }
    }
    expect(found).toBe(true);
    const baseRate = POWER_OUT_RATE_PER_SEGMENT_PER_MONTH / TICKS_PER_MONTH;
    // freqMult agar ambang tanpa KUJR = 0.5 (dengan KUJR = 0.25).
    const freqMult = 0.5 / baseRate;

    const buildState = (withKujr: boolean): GameState => {
      const base = newGame(true);
      const nodes = [
        { id: 'n-1', coord: A, kind: 'junction' as const, stationId: null, depotId: null },
        { id: 'n-2', coord: { lng: 106.82, lat: -6.2 }, kind: 'buffer' as const, stationId: null, depotId: null },
        { id: 'nd-d', coord: { lng: 106.84, lat: -6.2 }, kind: 'depot' as const, stationId: null, depotId: 'dp-1' },
      ];
      const laa = {
        id: 'laa-seg-1',
        segmentId: 'seg-1',
        status: 'active' as const,
        installedAtTick: 0,
        constructionProjectId: null,
        powered: true,
        distanceToGarduM: 100,
        poweredByGarduId: 'gardu-1',
        buildCost: 1,
      };
      const state: GameState = {
        ...base,
        nodes,
        segments: [
          {
            id: 'seg-1',
            fromNodeId: 'n-1',
            toNodeId: 'n-2',
            from: A,
            to: { lng: 106.82, lat: -6.2 },
            tracks: 2,
            structure: 'atGrade',
            status: 'active',
            speedClassKmh: 120,
            speedLimitKmh: 120,
            electrified: true,
            lengthM: 800,
            buildCost: 1,
            terrainMix: [],
            constructionProjectId: null,
            builtAtTick: 0,
            connectedToStation: false,
            usable: true,
            capacityFactor: 1,
            satisfactionPenaltyPerDay: 0,
            upgrade: null,
          },
        ],
        depots: [
          {
            id: 'dp-1',
            name: 'Depo',
            coord: { lng: 106.84, lat: -6.2 },
            kind: 'small',
            slots: 6,
            status: 'active',
            buildCost: 1,
            builtAtTick: 0,
            constructionProjectId: null,
            upgradingProjectId: null,
            nodeId: 'nd-d',
          },
        ],
        gardus: [
          {
            id: 'gardu-1',
            name: 'Gardu 1',
            coord: A,
            status: 'active',
            capacityKva: 5000,
            builtAtTick: 0,
            constructionProjectId: null,
            nodeId: 'n-1',
            buildCost: 1,
          },
        ],
        segLaa: [laa],
        faults: [],
        electrification: { version: 1, faults: [] },
        sandbox: { ...base.sandbox, minorFaultFreqMult: freqMult, operationalRisks: true },
        rng: chosen,
        fleet: withKujr
          ? {
              units: { 'fl-kujr': fakeUnit({ id: 'fl-kujr', modelId: 'KUJR', category: 'support', status: 'idle', condition: 80, depotId: 'dp-1' }) },
              usedStockByModel: {},
              nextSerialByKey: {},
              fleetVersion: 1,
            }
          : createInitialFleetState(),
      };
      return state;
    };

    const without = buildState(false);
    const withKujr = buildState(true);
    expect(computeLaaDamageMultiplier(without)).toBe(1);
    expect(computeLaaDamageMultiplier(withKujr)).toBe(0.5);
    const r1 = stepElectrification(without, 1);
    const r2 = stepElectrification(withKujr, 1);
    expect(r1.startedFaults).toHaveLength(1);
    expect(r2.startedFaults).toHaveLength(0);
  });

  it('selectNearestIdleLocomotiveForKirow: utamakan depo sama, jarak terdekat, lalu prioritas model', () => {
    const base = withDepot(true);
    const locoA = fakeUnit({ id: 'fl-a', modelId: 'CC201', category: 'diesel', depotId: 'dp-1' });
    const locoB = fakeUnit({ id: 'fl-b', modelId: 'CC206', category: 'diesel', depotId: 'dp-2' });
    const state: GameState = {
      ...base,
      depots: [
        { ...base.depots[0]!, id: 'dp-1', coord: { lng: 106.8, lat: -6.2 } },
        { ...base.depots[0]!, id: 'dp-2', coord: { lng: 107.0, lat: -6.2 } },
      ],
      fleet: {
        units: { 'fl-a': locoA, 'fl-b': locoB, 'fl-k': fakeUnit({ id: 'fl-k', modelId: 'KIROW', category: 'support', depotId: 'dp-1', attachedLocomotiveId: null }) },
        usedStockByModel: {},
        nextSerialByKey: {},
        fleetVersion: 1,
      },
    };
    // Target depo dp-1 → locoA (depo sama) walaupun CC206 lebih tinggi prioritasnya.
    expect(selectNearestIdleLocomotiveForKirow(state, 'dp-1')?.id).toBe('fl-a');
    // Target depo dp-2 → locoB.
    expect(selectNearestIdleLocomotiveForKirow(state, 'dp-2')?.id).toBe('fl-b');
    // Dua loco di depo yang sama → prioritas model CC206 > CC201.
    const sameDepot: GameState = {
      ...state,
      fleet: {
        ...state.fleet,
        units: {
          'fl-a': { ...locoA },
          'fl-b': { ...locoB, depotId: 'dp-1' },
          'fl-k': state.fleet.units['fl-k']!,
        },
      },
    };
    expect(selectNearestIdleLocomotiveForKirow(sameDepot, 'dp-1')?.id).toBe('fl-b');
  });

  it('computeUnitBookValue mendelegasikan depresiasi umur & kondisi', () => {
    const unit = fakeUnit({ modelId: 'CC206', purchaseCost: 600e9, condition: 80, ageDays: 0 });
    expect(computeUnitBookValue(unit)).toBe(fleetUnitSellValue(unit));
    expect(computeUnitBookValue(unit)).toBe(Math.round(600e9 * 0.5 * 0.8));
  });
});

describe('P4A-3 & P4A-5 — migrasi v5, INV-05 & integrasi penuh', () => {
  it('schemaVersion = 5; save v4 lama dimigrasikan (fleet kosong) & tetap valid', () => {
    expect(SAVE_SCHEMA_VERSION).toBe(9);
    const state = withDepot(true);
    const parsed = JSON.parse(serializeState(state)) as {
      schemaVersion: number;
      savedAtGameTick: number;
      state: Record<string, unknown>;
    };
    // Turunkan ke save v4 lama: hapus fleet & set schemaVersion 4.
    parsed.schemaVersion = 4;
    parsed.state['schemaVersion'] = 4;
    delete parsed.state['fleet'];
    const migrated = deserializeState(JSON.stringify(parsed));
    expect(migrated.ok).toBe(true);
    if (!migrated.ok) return;
    expect(migrated.migratedFrom).toBe(4);
    expect(migrated.schemaVersion).toBe(9);
    expect(migrated.state.schemaVersion).toBe(9);
    expect(migrated.state.fleet).toEqual({
      units: {},
      usedStockByModel: {},
      nextSerialByKey: {},
      fleetVersion: 0,
      coachSets: {},
    });
    expect(validateState(migrated.state).violations).toEqual([]);
  });

  it('INV-05 aktif menolak state armada cacat (kapasitas, gerbong CC201, stok JR205, tautan Kirow, kondisi)', () => {
    const base = withDepot(true);
    const ok = buy(base, 'KRD_NR');
    expect(validateState(ok).violations).toEqual([]);
    const unitId = firstUnit(ok).id;
    const depotId = ok.depots[0]!.id;
    const mutate = (patch: Partial<FleetUnit>): GameState => ({
      ...ok,
      fleet: { ...ok.fleet, units: { [unitId]: { ...firstUnit(ok), ...patch } } },
    });
    const codes = (state: GameState): ReadonlyArray<string> =>
      validateState(state).violations.map((v) => v.code);
    // coachCount CC201 > 8 (gunakan unit CC201).
    const cc201 = buy(base, 'CC201');
    const cc201Id = firstUnit(cc201).id;
    const badCoach: GameState = {
      ...cc201,
      fleet: { ...cc201.fleet, units: { [cc201Id]: { ...firstUnit(cc201), coachCount: 9 } } },
    };
    expect(codes(badCoach)).toContain('INV-05');
    // Stok JR205 > 40.
    expect(codes({ ...ok, fleet: { ...ok.fleet, usedStockByModel: { JR205: 41 } } })).toContain('INV-05');
    // DepotId tidak valid.
    expect(codes(mutate({ depotId: 'dp-hilang' }))).toContain('INV-05');
    // Kondisi di luar 0..100.
    expect(codes(mutate({ condition: 150 }))).toContain('INV-05');
    // Kapasitas depo terlampaui (7 unit di depo 6 slot).
    const units: Record<string, FleetUnit> = {};
    for (let i = 0; i < 7; i += 1) {
      units[`fl-x${i}`] = { ...firstUnit(ok), id: `fl-x${i}`, depotId };
    }
    expect(codes({ ...ok, fleet: { ...ok.fleet, units } })).toContain('INV-05');
    // Kirow tertaut ke unit non-diesel → INV-05.
    const cc201Unit = firstUnit(cc201);
    const kirowUnit: FleetUnit = {
      ...cc201Unit,
      id: 'fl-kirow',
      fleetNumber: 'KRW 26 01',
      modelId: 'KIROW',
      category: 'support',
      coachCount: 0,
      attachedLocomotiveId: cc201Id,
      depotId,
    };
    expect(
      codes({
        ...ok,
        fleet: {
          ...ok.fleet,
          units: { [cc201Unit.id]: { ...cc201Unit, depotId }, 'fl-kirow': kirowUnit },
        },
      }),
    ).toEqual([]);
    const badKirow: FleetUnit = { ...kirowUnit, attachedLocomotiveId: 'fl-hilang' };
    expect(
      codes({
        ...ok,
        fleet: { ...ok.fleet, units: { [cc201Unit.id]: { ...cc201Unit, depotId }, 'fl-kirow': badKirow } },
      }),
    ).toContain('INV-05');
  });

  it('skenario integrasi lengkap: 8 model, batas slot & upgrade, Kirow tertaut, KUJR, save/load v5', () => {
    let s = withDepot(true, 100_000_000_000_000, 6);
    // Tahap 4B2: lokomotif dibeli kosong (tanpa bundling gerbong).
    const over = tryCommand(
      s,
      cmd4({ type: 'buyFleetUnit', modelId: 'CC201', depotId: s.depots[0]!.id, coachCount: 9 }),
    );
    expect(over.code).toBe('invalid-command');
    s = buy(s, 'CC201');
    s = buy(s, 'CC203');
    s = buy(s, 'CC206');
    s = buy(s, 'JR205', { formationCars: 8 });
    s = buy(s, 'CLI125', { formationCars: 8 });
    s = buy(s, 'KRD_NR');
    expect(Object.values(s.fleet.units).filter((u) => u.category !== 'coach')).toHaveLength(6);
    expect(Object.keys(s.fleet.units)).toHaveLength(6);
    expect(s.fleet.usedStockByModel['JR205']).toBe(1);
    // Slot 6 penuh → unit ke-7 ditolak.
    const full = tryCommand(
      s,
      cmd4({ type: 'buyFleetUnit', modelId: 'KUJR', depotId: s.depots[0]!.id, expectedCost: fleetPurchasePrice('KUJR', 0, 'Normal') }),
    );
    expect(full.ok).toBe(false);
    // Upgrade depo ke 10 slot → KUJR & Kirow masuk.
    s = runCommand(
      s,
      cmd2({ type: 'upgradeDepot', depotId: s.depots[0]!.id, targetTracks: 10, expectedCost: depotUpgradeCost('Normal', 4) }),
    );
    s = tickN(s, 2);
    expect(s.depots[0]?.slots).toBe(10);
    s = buy(s, 'KUJR');
    s = buy(s, 'KIROW');
    expect(Object.values(s.fleet.units).filter((u) => u.category !== 'coach')).toHaveLength(8);
    expect(Object.keys(s.fleet.units)).toHaveLength(8);
    expect(computeLaaDamageMultiplier(s)).toBe(0.5);
    // Tautkan Kirow otomatis ke lokomotif diesel idle (prioritas CC206).
    const kirow = Object.values(s.fleet.units).find((u) => u.modelId === 'KIROW')!;
    s = runCommand(s, cmd4({ type: 'coupleKirowLocomotive', unitId: kirow.id }));
    const attached = s.fleet.units[kirow.id]?.attachedLocomotiveId;
    expect(attached).toBeTruthy();
    expect(s.fleet.units[attached!]?.category).toBe('diesel');
    expect(canUnitServeRoute(s.fleet.units[kirow.id]!, false)).toBe(true);
    // Simpan → muat ulang: schemaVersion 5 & seluruh armada utuh; 0 pelanggaran invarian.
    const json = serializeState(s);
    const loaded = deserializeState(json);
    expect(loaded.ok).toBe(true);
    if (!loaded.ok) return;
    expect(loaded.schemaVersion).toBe(9);
    expect(loaded.state.schemaVersion).toBe(9);
    expect(Object.keys(loaded.state.fleet.units)).toHaveLength(8);
    expect(loaded.state.fleet.usedStockByModel['JR205']).toBe(1);
    expect(loaded.state.fleet.units[kirow.id]?.attachedLocomotiveId).toBe(attached);
    expect(validateState(loaded.state).violations).toEqual([]);
    expect(loaded.state.fleet.units[kirow.id]?.modelId).toBe('KIROW');
    // Semua model terwakili.
    const models = new Set(Object.values(loaded.state.fleet.units).map((u) => u.modelId));
    expect(models.size).toBe(8);
  });
});
