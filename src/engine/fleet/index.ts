/**
 * fleet/index.ts — Handler mutasi armada Tahap 4A (SYS-07) & langkah tick armada.
 *
 * Murni & deterministik (tanpa DOM/random/waktu nyata). Seluruh perubahan state melalui
 * Command di Worker; kalkulator biaya berasal dari `balance.ts` (satu sumber dengan UI).
 */

import {
  COACH_BATCH_MAX,
  COACH_UNITS_PER_DEPOT_SLOT,
  FLEET_AGING_DECAY_MULT,
  FLEET_CONDITION_DECAY_PER_DAY,
  FLEET_MAINTENANCE_CONDITION_GAIN_MAX,
  FLEET_MAINTENANCE_CONDITION_GAIN_MIN,
  FLEET_MODELS,
  FLEET_OVERHEAT_THRESHOLD,
  fleetDeliveryTicks,
  fleetMaintenancePrice,
  fleetMaintenanceTicks,
  fleetNormalizeFormation,
  fleetPurchasePrice,
  fleetUnitSellValue,
} from '../balance';
import type { FleetModelId } from '../balance';
import type { CommandErrorCode, Phase4ACommand } from '../commands';
import { projectPaceOf } from '../defaults';
import { creditCash, debitCash } from '../economy';
import { allocId, createIdSeq } from '../network';
import { depotSlotCapacity } from '../stations';
import type { CoachSet, FleetState, FleetUnit, GameState } from '../types';
import { canLocomotiveTowKirow, selectNearestIdleLocomotiveForKirow } from './traits';
import { createShuntingTask } from './shunting';
import { allocateFleetNumber, gameYearOf } from './numbering';

export { FLEET_CATALOG, FLEET_CATEGORY_INFO, FLEET_CATEGORY_ORDER, fleetModelDisplayName, fleetModelsByCategory, fleetRemainingStock, getFleetModel, isFleetModelId } from './catalog';
export * from './traits';
export * from './numbering';

export type FleetApplyResult =
  | { readonly ok: true; readonly state: GameState }
  | { readonly ok: false; readonly state: GameState; readonly error: string; readonly code: CommandErrorCode };

function fail(state: GameState, error: string, code: CommandErrorCode): FleetApplyResult {
  return { ok: false, state, error, code };
}

/** State armada awal (dipakai createNewGame & migrasi v4→v5). */
export function createInitialFleetState(): FleetState {
  return { units: {}, usedStockByModel: {}, nextSerialByKey: {}, fleetVersion: 0, coachSets: {} };
}

function fundsOk(state: GameState, cost: number): boolean {
  if (state.meta.mode === 'Sandbox' && state.sandbox.unlimitedMoney) return true;
  return state.cash >= cost;
}

function priceMismatch(expected: number | undefined, actual: number): boolean {
  return expected !== undefined && Math.abs(expected - actual) > 1;
}

export function fleetUnits(state: Pick<GameState, 'fleet'>): ReadonlyArray<FleetUnit> {
  return Object.values(state.fleet.units);
}

/**
 * Rincian pemakaian slot satu depo (Tahap 4B1-FIX) — SATU SUMBER untuk engine, snapshot & UI:
 *  - lokomotif diesel, KRL, KRD NR, KUJR, Kirow = 1 slot jalur;
 *  - gerbong `coach` yang SEDANG TERANGKAI ke lokomotif = 0 slot tambahan (menumpang);
 *  - gerbong `coach` yang masih lepas dikelompokkan kompak: ceil(lepas / 8) slot jalur.
 */
export function depotSlotUsage(
  state: Pick<GameState, 'fleet'>,
  depotId: string,
): { readonly unitSlots: number; readonly looseCoaches: number; readonly coachSlots: number; readonly total: number } {
  let unitSlots = 0;
  let looseCoaches = 0;
  const looseIds = new Set<string>();
  for (const unit of Object.values(state.fleet.units)) {
    if (unit.depotId !== depotId || unit.status === 'retired') continue;
    if (unit.category === 'coach') {
      if (unit.attachedLocomotiveId === null) {
        looseCoaches += 1;
        looseIds.add(unit.id);
      }
      continue;
    }
    unitSlots += 1;
  }
  // Tahap 4B2-FIX: satu CoachSet lepas = ceil(n/8) slot; gerbong tanpa set dikelompokkan terpisah.
  let coachSlots = 0;
  const counted = new Set<string>();
  for (const set of Object.values(state.fleet.coachSets ?? {})) {
    if (set.depotId !== depotId || set.attachedLocomotiveId !== null) continue;
    const live = set.coachIds.filter((id) => looseIds.has(id));
    if (live.length === 0) continue;
    for (const id of live) counted.add(id);
    coachSlots += Math.ceil(live.length / COACH_UNITS_PER_DEPOT_SLOT);
  }
  let ungrouped = 0;
  for (const id of looseIds) if (!counted.has(id)) ungrouped += 1;
  coachSlots += Math.ceil(ungrouped / COACH_UNITS_PER_DEPOT_SLOT);
  return { unitSlots, looseCoaches, coachSlots, total: unitSlots + coachSlots };
}

/** Slot depo terpakai (unit retired tidak menempati slot; delivering tetap memesan slot). */
export function computeDepotUsedSlots(state: Pick<GameState, 'fleet'>, depotId: string): number {
  return depotSlotUsage(state, depotId).total;
}

export function usedSlotsInDepot(state: Pick<GameState, 'fleet'>, depotId: string): number {
  return computeDepotUsedSlots(state, depotId);
}

function withFleet(state: GameState, fleet: FleetState): GameState {
  return { ...state, fleet: { ...fleet, fleetVersion: fleet.fleetVersion + 1 } };
}

function replaceUnit(state: GameState, unit: FleetUnit): GameState {
  return withFleet(state, {
    ...state.fleet,
    units: { ...state.fleet.units, [unit.id]: unit },
  });
}

/** Terapkan satu Command armada Tahap 4A. */
export function applyFleetCommand(state: GameState, command: Phase4ACommand): FleetApplyResult {
  switch (command.type) {
    case 'buyFleetUnit':
      return handleBuyFleetUnit(state, command);
    case 'sellFleetUnit':
      return handleSellFleetUnit(state, command.unitId);
    case 'assignFleetDepot':
      return handleAssignDepot(state, command.unitId, command.depotId);
    case 'setDieselCoaches':
      return handleSetCoaches(state, command.unitId, command.coachCount, command.expectedCost);
    case 'sendFleetToMaintenance':
      return handleSendToMaintenance(state, command.unitId, command.expectedCost);
    case 'coupleKirowLocomotive':
      return handleCoupleKirow(state, command.unitId, command.locomotiveId);
    case 'decoupleKirowLocomotive':
      return handleDecoupleKirow(state, command.unitId);
    case 'coupleCoaches':
      return handleCoupleCoaches(state, command);
    case 'decoupleCoaches':
      return handleDecoupleCoaches(state, command);
    case 'coupleCoachSet':
      return handleCoupleCoachSet(state, command);
    case 'cancelShunting':
      return handleCancelShunting(state, command.taskId);
    case 'splitCoachSet':
      return handleSplitCoachSet(state, command.coachSetId, command.splitAt);
    case 'mergeCoachSets':
      return handleMergeCoachSets(state, command.sourceSetId, command.targetSetId);
    default: {
      const exhaustive: never = command;
      return fail(
        state,
        `Command armada tidak dikenal: ${String((exhaustive as { type?: unknown }).type)}`,
        'invalid-command',
      );
    }
  }
}

function handleBuyFleetUnit(
  state: GameState,
  command: Extract<Phase4ACommand, { type: 'buyFleetUnit' }>,
): FleetApplyResult {
  const spec = FLEET_MODELS[command.modelId as FleetModelId];
  if (!spec) return fail(state, 'Model armada tidak dikenal.', 'invalid-command');
  const depot = state.depots.find((candidate) => candidate.id === command.depotId);
  if (!depot) return fail(state, 'Depo tujuan tidak ditemukan.', 'not-found');
  if (depot.status !== 'active') {
    return fail(state, 'Depo tujuan belum beroperasi; selesaikan pembangunan depo terlebih dahulu.', 'invalid-state');
  }

  // Batch pembelian: khusus kategori gerbong (1..8 unit sekali klik, tiap unit bernomor sendiri).
  const batchCount =
    spec.category === 'coach'
      ? command.count === undefined
        ? 1
        : Math.round(command.count)
      : 1;
  if (spec.category === 'coach') {
    if (!Number.isFinite(batchCount) || batchCount < 1 || batchCount > COACH_BATCH_MAX) {
      return fail(
        state,
        `Jumlah gerbong per pembelian harus 1..${COACH_BATCH_MAX} unit.`,
        'validation-failed',
      );
    }
  }

  // Tahap 4B2: pembelian gerbong 100% terpisah dari lokomotif. Kartu diesel TIDAK
  // menerima parameter gerbong apa pun — gerbong dibeli di kategori Gerbong Penumpang.
  if (spec.category === 'diesel' && command.coachCount !== undefined && command.coachCount > 0) {
    return fail(
      state,
      'Gerbong penumpang dibeli terpisah di kategori Gerbong Penumpang, lalu dirangkai/ditugaskan.',
      'invalid-command',
    );
  }

  // Stok impor terbatas (JR205 maks 40 set).
  if (spec.stockLimit !== null) {
    const used = state.fleet.usedStockByModel[spec.id] ?? 0;
    if (used >= spec.stockLimit) {
      return fail(
        state,
        `Stok ${spec.nama} habis (${spec.stockLimit}/${spec.stockLimit} set terpakai).`,
        'validation-failed',
      );
    }
  }

  // Slot depo (adil): gerbong lepas dikelompokkan 8 unit per jalur simpan.
  const capacity = depotSlotCapacity(depot);
  const usage = depotSlotUsage(state, depot.id);
  const extraLoose = batchCount > 0 && spec.category === 'coach' ? batchCount : 0;
  const projected =
    spec.category === 'coach'
      ? usage.unitSlots + Math.ceil((usage.looseCoaches + extraLoose) / COACH_UNITS_PER_DEPOT_SLOT)
      : usage.unitSlots + 1 + Math.ceil(usage.looseCoaches / COACH_UNITS_PER_DEPOT_SLOT);
  if (projected > capacity) {
    return fail(
      state,
      `Slot depo penuh (${usage.total}/${capacity}). Upgrade depo atau pindahkan unit lain terlebih dahulu.`,
      'invalid-state',
    );
  }

  const formationCars =
    spec.formations.length > 0 && command.formationCars !== undefined
      ? Math.round(command.formationCars)
      : fleetNormalizeFormation(spec.id, command.formationCars);
  if (spec.formations.length > 0 && !spec.formations.includes(formationCars)) {
    return fail(
      state,
      `Formasi ${spec.nama} harus salah satu dari ${spec.formations.join('/')} kereta.`,
      'validation-failed',
    );
  }

  // Harga: murni unit yang dibeli (lokomotif kosong / batch gerbong). Tidak ada bundling.
  const coaches = 0;
  const unitPrice = fleetPurchasePrice(spec.id, coaches, state.meta.difficulty);
  const cost = unitPrice * batchCount;
  if (priceMismatch(command.expectedCost, cost)) {
    return fail(
      state,
      `Estimasi berubah: Rp${command.expectedCost ?? 0} → Rp${cost}. Tinjau ulang sebelum menyetujui.`,
      'price-mismatch',
    );
  }
  if (!fundsOk(state, cost)) return fail(state, 'Kas tidak cukup untuk membeli unit armada ini.', 'insufficient-funds');

  const seq = createIdSeq(state.nextEntitySeq);
  const deliveryTicks = fleetDeliveryTicks(
    spec.id,
    state.sandbox.instantConstruction,
    projectPaceOf(state),
  );
  const gameYear = gameYearOf(state.time.totalTick);
  const existingSameModel = fleetUnits(state).filter((unit) => unit.modelId === spec.id).length;
  let nextSerialByKey = state.fleet.nextSerialByKey;
  const created: FleetUnit[] = [];
  let firstName = '';
  for (let i = 0; i < batchCount; i += 1) {
    const allocation = allocateFleetNumber({
      modelId: spec.id,
      modelCount: existingSameModel + i,
      gameYear,
      nextSerialByKey,
    });
    nextSerialByKey = allocation.nextSerialByKey;
    const unitId = allocId(seq, 'fl');
    const customName = (command.name ?? '').trim().slice(0, 40);
    const name = batchCount === 1 && customName ? customName : allocation.fleetNumber;
    if (i === 0) firstName = name;
    created.push({
      id: unitId,
      name,
      fleetNumber: allocation.fleetNumber,
      buildYear: allocation.buildYear,
      modelId: spec.id,
      category: spec.category,
      status: deliveryTicks > 0 ? 'delivering' : 'idle',
      depotId: depot.id,
      purchasedAtTick: state.time.totalTick,
      deliveryRemainingTicks: deliveryTicks,
      deliveryTotalTicks: deliveryTicks,
      condition: 100,
      ageDays: 0,
      coachCount: coaches,
      coupledCoachIds: [],
      formationCars,
      overheatHeat: 0,
      isOverheated: false,
      attachedLocomotiveId: null,
      purchaseCost: unitPrice,
      maintenanceRemainingTicks: 0,
      maintenanceTotalTicks: 0,
    });
  }

  const units: Record<string, FleetUnit> = { ...state.fleet.units };
  const nextTrackIndex = (): number => {
    const used = new Set<number>();
    for (const u of Object.values(state.fleet.units)) {
      if (u.depotId === depot.id && typeof u.depotTrackIndex === 'number') used.add(u.depotTrackIndex);
    }
    for (const cs of Object.values(state.fleet.coachSets ?? {})) {
      if (cs.depotId === depot.id && typeof cs.depotTrackIndex === 'number') used.add(cs.depotTrackIndex);
    }
    let idx = 1;
    while (used.has(idx)) idx += 1;
    return idx;
  };
  const purchaseTrackIndex = nextTrackIndex();
  let coachSets: Record<string, CoachSet> = {
    ...(state.fleet.coachSets ?? {}),
  };
  let coachSetId: string | null = null;
  if (spec.category === 'coach' && created.length > 0) {
    const setId = allocId(seq, 'cs');
    const firstCoach = created[0];
    const lastCoach = created[created.length - 1];
    const prefix = spec.id === 'K1_COACH' ? 'Rangkaian K1' : 'Rangkaian K3';
    const label =
      created.length > 1 && firstCoach && lastCoach
        ? `${prefix} ${firstCoach.fleetNumber}–${lastCoach.fleetNumber}`
        : firstCoach
          ? `${prefix} ${firstCoach.fleetNumber}`
          : prefix;
    const usedTracks = purchaseTrackIndex;
    coachSetId = setId;
    coachSets[setId] = {
      id: setId,
      name: label,
      depotId: depot.id,
      modelId: spec.id,
      coachIds: created.map((u) => u.id),
      attachedLocomotiveId: null,
      status: 'idle',
      depotTrackIndex: usedTracks,
    };
  }
  for (const unit of created) {
    units[unit.id] = {
      ...unit,
      ...(coachSetId ? { coachSetId } : {}),
      depotTrackIndex: purchaseTrackIndex,
    };
  }

  const usedStockByModel =
    spec.stockLimit !== null
      ? { ...state.fleet.usedStockByModel, [spec.id]: (state.fleet.usedStockByModel[spec.id] ?? 0) + 1 }
      : state.fleet.usedStockByModel;
  let next: GameState = {
    ...state,
    nextEntitySeq: seq.next,
    fleet: {
      units,
      usedStockByModel,
      nextSerialByKey,
      fleetVersion: state.fleet.fleetVersion + 1,
      coachSets,
    },
  };
  next = debitCash(
    next,
    cost,
    'fleetPurchase',
    batchCount > 1 ? `Beli ${batchCount} gerbong ${firstName}` : `Beli armada ${firstName}`,
  );
  return { ok: true, state: next };
}

function slotsAfterChange(
  state: GameState,
  depotId: string,
  deltaUnitSlots: number,
  deltaLooseCoaches: number,
): number {
  const usage = depotSlotUsage(state, depotId);
  return (
    usage.unitSlots +
    deltaUnitSlots +
    Math.ceil(Math.max(0, usage.looseCoaches + deltaLooseCoaches) / COACH_UNITS_PER_DEPOT_SLOT)
  );
}

function handleSellFleetUnit(state: GameState, unitId: string): FleetApplyResult {
  const unit = state.fleet.units[unitId];
  if (!unit) return fail(state, 'Unit armada tidak ditemukan.', 'not-found');
  if (unit.status === 'delivering') {
    return fail(state, 'Unit masih dalam pengiriman; tidak dapat dijual.', 'invalid-state');
  }
  if (unit.status === 'assigned') {
    return fail(state, 'Unit sedang bertugas pada layanan aktif; tarik ke depo terlebih dahulu.', 'invalid-state');
  }
  if (unit.category === 'coach' && unit.attachedLocomotiveId !== null) {
    return fail(
      state,
      `${unit.name} masih terangkai pada lokomotif. Lepas gerbong terlebih dahulu sebelum menjual.`,
      'invalid-state',
    );
  }
  const towing = fleetUnits(state).find(
    (other) => other.attachedLocomotiveId === unit.id && other.category !== 'coach',
  );
  if (towing) {
    return fail(
      state,
      `${unit.name} sedang menarik ${towing.name}. Lepas tautan Kirow terlebih dahulu sebelum menjual.`,
      'invalid-state',
    );
  }
  const depot = state.depots.find((candidate) => candidate.id === unit.depotId);
  const capacity = depot ? depotSlotCapacity(depot) : 0;
  // Lokomotif yang dijual melepas gerbongnya dulu (gerbong tetap milik pemain, tidak ikut terhapus).
  const released = unit.coupledCoachIds.length;
  if (released > 0 && slotsAfterChange(state, unit.depotId, -1, released) > capacity) {
    return fail(
      state,
      'Slot depo tidak cukup untuk menampung gerbong yang dilepas. Pindahkan sebagian gerbong dulu.',
      'invalid-state',
    );
  }
  const units: Record<string, FleetUnit> = { ...state.fleet.units };
  for (const coachId of unit.coupledCoachIds) {
    const coach = units[coachId];
    if (coach && coach.attachedLocomotiveId === unit.id) {
      units[coachId] = { ...coach, attachedLocomotiveId: null };
    }
  }
  const refund = fleetUnitSellValue(unit);
  delete units[unitId];
  let next = withFleet(state, { ...state.fleet, units });
  next = creditCash(next, refund, 'fleetSale', `Jual armada ${unit.name}`);
  return { ok: true, state: next };
}

function handleAssignDepot(state: GameState, unitId: string, depotId: string): FleetApplyResult {
  const unit = state.fleet.units[unitId];
  if (!unit) return fail(state, 'Unit armada tidak ditemukan.', 'not-found');
  if (unit.status !== 'idle' && unit.status !== 'maintenance') {
    return fail(state, 'Hanya unit menganggur atau dalam perawatan yang dapat dipindah depo.', 'invalid-state');
  }
  if (unit.category === 'coach' && unit.attachedLocomotiveId !== null) {
    return fail(
      state,
      'Gerbong sedang terangkai. Pindahkan lokomotifnya (rangkaian ikut pindah) atau lepas dulu.',
      'invalid-state',
    );
  }
  const depot = state.depots.find((candidate) => candidate.id === depotId);
  if (!depot) return fail(state, 'Depo tujuan tidak ditemukan.', 'not-found');
  if (depot.status !== 'active') return fail(state, 'Depo tujuan belum beroperasi.', 'invalid-state');
  if (unit.depotId === depotId) return { ok: true, state };
  const capacity = depotSlotCapacity(depot);
  const usage = depotSlotUsage(state, depotId);
  const projected =
    unit.category === 'coach'
      ? usage.unitSlots + Math.ceil((usage.looseCoaches + 1) / COACH_UNITS_PER_DEPOT_SLOT)
      : usage.total + 1;
  if (projected > capacity) {
    return fail(state, `Slot depo tujuan penuh (${usage.total}/${capacity}).`, 'invalid-state');
  }
  // Lokomotif membawa seluruh gerbong yang terangkai (0 slot tambahan di depo tujuan).
  if (unit.coupledCoachIds.length === 0) {
    return { ok: true, state: replaceUnit(state, { ...unit, depotId }) };
  }
  const units: Record<string, FleetUnit> = { ...state.fleet.units };
  units[unit.id] = { ...unit, depotId };
  for (const coachId of unit.coupledCoachIds) {
    const coach = units[coachId];
    if (coach && coach.attachedLocomotiveId === unit.id) units[coachId] = { ...coach, depotId };
  }
  return { ok: true, state: withFleet(state, { ...state.fleet, units }) };
}

/** Gerbong lepas yang memenuhi syarat untuk dirangkai ke sebuah lokomotif di depo yang sama. */
function eligibleLooseCoaches(state: GameState, loco: FleetUnit): ReadonlyArray<FleetUnit> {
  return fleetUnits(state)
    .filter(
      (unit) =>
        unit.category === 'coach' &&
        unit.status === 'idle' &&
        unit.attachedLocomotiveId === null &&
        unit.depotId === loco.depotId,
    )
    .slice()
    .sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
}

function coupleCoachesTo(
  state: GameState,
  loco: FleetUnit,
  coachIds: ReadonlyArray<string>,
): FleetApplyResult {
  if (loco.category !== 'diesel') {
    return fail(state, 'Hanya lokomotif diesel yang dapat merangkai gerbong penumpang.', 'invalid-state');
  }
  const spec = FLEET_MODELS[loco.modelId];
  if (!spec || spec.maxCoaches <= 0) {
    return fail(state, 'Unit ini tidak dapat menarik gerbong penumpang.', 'invalid-state');
  }
  if (loco.status !== 'idle') {
    return fail(state, 'Lokomotif harus menganggur (idle) untuk merangkai gerbong.', 'invalid-state');
  }
  if (coachIds.length === 0) return { ok: true, state };
  const unique = new Set(coachIds);
  if (unique.size !== coachIds.length) {
    return fail(state, 'Daftar gerbong berisi id ganda.', 'validation-failed');
  }
  const total = loco.coupledCoachIds.length + coachIds.length;
  if (total > spec.maxCoaches) {
    return fail(
      state,
      `${spec.nama} maksimal hanya menarik ${spec.maxCoaches} gerbong (diminta ${total}).`,
      'coach-limit-exceeded',
    );
  }
  for (const coachId of coachIds) {
    const coach = state.fleet.units[coachId];
    if (!coach) return fail(state, 'Gerbong tidak ditemukan.', 'not-found');
    if (coach.category !== 'coach') {
      return fail(state, `${coach.name} bukan gerbong penumpang.`, 'invalid-state');
    }
    if (coach.status !== 'idle') {
      return fail(state, `${coach.name} belum menganggur (masih dikirim/diperbaiki).`, 'invalid-state');
    }
    if (coach.attachedLocomotiveId !== null) {
      return fail(state, `${coach.name} sudah terangkai pada lokomotif lain.`, 'invalid-state');
    }
    if (coach.depotId !== loco.depotId) {
      return fail(state, `${coach.name} berada di depo lain. Rangkai hanya di depo yang sama.`, 'invalid-state');
    }
  }
  const units: Record<string, FleetUnit> = { ...state.fleet.units };
  const coupled = [...loco.coupledCoachIds, ...coachIds];
  units[loco.id] = { ...loco, coupledCoachIds: coupled, coachCount: coupled.length };
  for (const coachId of coachIds) {
    const coach = units[coachId];
    if (coach) units[coachId] = { ...coach, attachedLocomotiveId: loco.id };
  }
  return { ok: true, state: withFleet(state, { ...state.fleet, units }) };
}

function decoupleCoachesFrom(
  state: GameState,
  loco: FleetUnit,
  coachIds: ReadonlyArray<string>,
): FleetApplyResult {
  if (coachIds.length === 0) return { ok: true, state };
  for (const coachId of coachIds) {
    if (!loco.coupledCoachIds.includes(coachId)) {
      return fail(state, 'Gerbong tidak terangkai pada lokomotif ini.', 'invalid-state');
    }
  }
  const depot = state.depots.find((candidate) => candidate.id === loco.depotId);
  const capacity = depot ? depotSlotCapacity(depot) : 0;
  if (slotsAfterChange(state, loco.depotId, 0, coachIds.length) > capacity) {
    return fail(
      state,
      `Slot depo penuh untuk gerbong lepas (${capacity} jalur). Lepas sebagian atau kosongkan jalur dulu.`,
      'invalid-state',
    );
  }
  const units: Record<string, FleetUnit> = { ...state.fleet.units };
  const remaining = loco.coupledCoachIds.filter((id) => !coachIds.includes(id));
  units[loco.id] = { ...loco, coupledCoachIds: remaining, coachCount: remaining.length };
  for (const coachId of coachIds) {
    const coach = units[coachId];
    if (coach) units[coachId] = { ...coach, attachedLocomotiveId: null };
  }
  return { ok: true, state: withFleet(state, { ...state.fleet, units }) };
}

function handleCoupleCoaches(
  state: GameState,
  command: Extract<Phase4ACommand, { type: 'coupleCoaches' }>,
): FleetApplyResult {
  const loco = state.fleet.units[command.locomotiveId];
  if (!loco) return fail(state, 'Lokomotif tidak ditemukan.', 'not-found');
  return coupleCoachesTo(state, loco, command.coachIds ?? []);
}

function handleDecoupleCoaches(
  state: GameState,
  command: Extract<Phase4ACommand, { type: 'decoupleCoaches' }>,
): FleetApplyResult {
  const loco = state.fleet.units[command.locomotiveId];
  if (!loco) return fail(state, 'Lokomotif tidak ditemukan.', 'not-found');
  const ids = command.coachIds && command.coachIds.length > 0 ? command.coachIds : [...loco.coupledCoachIds];
  return decoupleCoachesFrom(state, loco, ids);
}

/**
 * Command lama `setDieselCoaches`: kini mengatur jumlah gerbong TERANGKAI dengan memakai
 * gerbong `coach` milik pemain yang sedang lepas di depo yang sama (tanpa biaya tambahan).
 */
function handleSetCoaches(
  state: GameState,
  unitId: string,
  coachCount: number,
  _expectedCost: number | undefined,
): FleetApplyResult {
  const unit = state.fleet.units[unitId];
  if (!unit) return fail(state, 'Unit armada tidak ditemukan.', 'not-found');
  const spec = FLEET_MODELS[unit.modelId];
  if (!spec || spec.maxCoaches <= 0) {
    return fail(state, 'Unit ini tidak memakai gerbong penumpang.', 'invalid-state');
  }
  if (unit.status !== 'idle') {
    return fail(state, 'Gerbong hanya dapat diubah saat unit menganggur (idle).', 'invalid-state');
  }
  if (!Number.isFinite(coachCount) || !Number.isInteger(coachCount) || coachCount < 0) {
    return fail(state, 'Jumlah gerbong harus bilangan bulat ≥ 0.', 'validation-failed');
  }
  if (coachCount > spec.maxCoaches) {
    return fail(
      state,
      `${spec.nama} maksimal hanya menarik ${spec.maxCoaches} gerbong (diminta ${coachCount}).`,
      'coach-limit-exceeded',
    );
  }
  const current = unit.coupledCoachIds.length;
  if (coachCount === current) return { ok: true, state };
  if (coachCount < current) {
    return decoupleCoachesFrom(state, unit, unit.coupledCoachIds.slice(coachCount));
  }
  const need = coachCount - current;
  const pool = eligibleLooseCoaches(state, unit);
  if (pool.length < need) {
    return fail(
      state,
      `Tidak ada cukup gerbong lepas di depo ini (butuh ${need}, tersedia ${pool.length}). Beli gerbong terlebih dahulu.`,
      'validation-failed',
    );
  }
  return coupleCoachesTo(
    state,
    unit,
    pool.slice(0, need).map((coach) => coach.id),
  );
}

function handleSendToMaintenance(
  state: GameState,
  unitId: string,
  expectedCost: number | undefined,
): FleetApplyResult {
  const unit = state.fleet.units[unitId];
  if (!unit) return fail(state, 'Unit armada tidak ditemukan.', 'not-found');
  if (unit.status !== 'idle') {
    return fail(state, 'Hanya unit menganggur (idle) yang dapat dikirim ke perawatan.', 'invalid-state');
  }
  const cost = fleetMaintenancePrice(unit.modelId, state.meta.difficulty);
  if (priceMismatch(expectedCost, cost)) {
    return fail(
      state,
      `Estimasi berubah: Rp${expectedCost ?? 0} → Rp${cost}. Tinjau ulang sebelum menyetujui.`,
      'price-mismatch',
    );
  }
  if (!fundsOk(state, cost)) return fail(state, 'Kas tidak cukup untuk biaya perawatan unit.', 'insufficient-funds');
  const ticks = fleetMaintenanceTicks(state.sandbox.instantConstruction, projectPaceOf(state));
  const gain = Math.round((FLEET_MAINTENANCE_CONDITION_GAIN_MIN + FLEET_MAINTENANCE_CONDITION_GAIN_MAX) / 2);
  let next: GameState;
  if (ticks <= 0) {
    next = replaceUnit(state, {
      ...unit,
      status: 'idle',
      condition: Math.min(100, unit.condition + gain),
      overheatHeat: 0,
      isOverheated: false,
      maintenanceRemainingTicks: 0,
      maintenanceTotalTicks: 0,
    });
  } else {
    next = replaceUnit(state, {
      ...unit,
      status: 'maintenance',
      maintenanceRemainingTicks: ticks,
      maintenanceTotalTicks: ticks,
    });
  }
  next = debitCash(next, cost, 'fleetMaintenance', `Perawatan armada ${unit.name}`);
  return { ok: true, state: next };
}

function handleCoupleCoachSet(
  state: GameState,
  command: Extract<Phase4ACommand, { type: 'coupleCoachSet' }>,
): FleetApplyResult {
  const set = state.fleet.coachSets?.[command.coachSetId];
  if (!set) return fail(state, 'Rangkaian gerbong tidak ditemukan.', 'not-found');
  if (set.attachedLocomotiveId !== null) {
    return fail(state, 'Rangkaian ini sudah terangkai pada lokomotif.', 'invalid-state');
  }
  if (set.coachIds.length === 0) return fail(state, 'Rangkaian tidak memiliki gerbong.', 'invalid-state');
  const depot = state.depots.find((d) => d.id === set.depotId);
  if (!depot || !depot.nodeId) return fail(state, 'Depo rangkaian tidak terhubung ke rel.', 'invalid-state');
  const coachCount = set.coachIds.length;
  for (const coachId of set.coachIds) {
    const coach = state.fleet.units[coachId];
    if (!coach) return fail(state, 'Gerbong rangkaian tidak ditemukan.', 'not-found');
    if (coach.status !== 'idle') {
      return fail(state, `${coach.name} belum menganggur (idle).`, 'invalid-state');
    }
    if (coach.attachedLocomotiveId !== null) {
      return fail(state, `${coach.name} masih tertaut ke lokomotif lain.`, 'invalid-state');
    }
  }
  let loco: FleetUnit | null = null;
  if (command.locomotiveId) {
    const candidate = state.fleet.units[command.locomotiveId];
    if (!candidate) return fail(state, 'Lokomotif tidak ditemukan.', 'not-found');
    if (candidate.category !== 'diesel') return fail(state, 'Hanya lokomotif diesel yang dapat merangkai gerbong.', 'invalid-state');
    if (candidate.status !== 'idle') return fail(state, 'Lokomotif harus menganggur (idle) untuk langsir.', 'invalid-state');
    if (candidate.depotId !== set.depotId) return fail(state, 'Lokomotif dan rangkaian harus berada di depo yang sama.', 'invalid-state');
    const spec = FLEET_MODELS[candidate.modelId];
    if (!spec || spec.maxCoaches < coachCount) {
      return fail(state, `Lokomotif tidak cukup kuat (maks ${spec?.maxCoaches ?? 0} gerbong).`, 'coach-limit-exceeded');
    }
    if (candidate.coupledCoachIds.length > 0) {
      return fail(state, 'Lepas gerbong lokomotif terlebih dahulu sebelum langsir rangkaian baru.', 'invalid-state');
    }
    loco = candidate;
  } else {
    const candidates = Object.values(state.fleet.units)
      .filter((u) => {
        if (u.category !== 'diesel' || u.status !== 'idle' || u.depotId !== set.depotId) return false;
        if (u.coupledCoachIds.length > 0 || u.isOverheated) return false;
        const spec = FLEET_MODELS[u.modelId];
        return spec !== undefined && spec.maxCoaches >= coachCount;
      })
      .sort((a, b) => {
        const capA = FLEET_MODELS[a.modelId]?.maxCoaches ?? 0;
        const capB = FLEET_MODELS[b.modelId]?.maxCoaches ?? 0;
        if (capA !== capB) return capA - capB;
        return a.fleetNumber < b.fleetNumber ? -1 : a.fleetNumber > b.fleetNumber ? 1 : 0;
      });
    loco = candidates[0] ?? null;
  }
  if (!loco) return fail(state, `Tidak ada lokomotif diesel menganggur yang muat ${coachCount} gerbong di depo ini.`, 'validation-failed');
  if (Object.values(state.shuntingTasks ?? {}).some((t) => t.locomotiveId === loco!.id)) {
    return fail(state, 'Lokomotif sedang bertugas langsir lain.', 'invalid-state');
  }
  const created = createShuntingTask(state, {
    kind: 'couple_set',
    locomotive: loco,
    depotId: set.depotId,
    coachSetId: set.id,
    coachIds: set.coachIds,
    serviceRunId: null,
  });
  const units: Record<string, FleetUnit> = {
    ...state.fleet.units,
    [loco.id]: { ...loco, status: 'shunting' },
  };
  const coachSets = {
    ...(state.fleet.coachSets ?? {}),
    [set.id]: { ...set, status: 'awaiting_pickup' as const },
  };
  return {
    ok: true,
    state: {
      ...state,
      nextEntitySeq: created.nextSeq,
      fleet: { ...state.fleet, units, coachSets, fleetVersion: state.fleet.fleetVersion + 1 },
      shuntingTasks: { ...(state.shuntingTasks ?? {}), [created.task.id]: created.task },
    },
  };
}

function handleCancelShunting(state: GameState, taskId: string): FleetApplyResult {
  const tasks = state.shuntingTasks ?? {};
  const task = tasks[taskId];
  if (!task) return fail(state, 'Tugas langsir tidak ditemukan.', 'not-found');
  const units: Record<string, FleetUnit> = { ...state.fleet.units };
  const loco = units[task.locomotiveId];
  if (loco && loco.status === 'shunting') units[loco.id] = { ...loco, status: 'idle' };
  const coachSets = { ...(state.fleet.coachSets ?? {}) };
  if (task.coachSetId && coachSets[task.coachSetId]) {
    coachSets[task.coachSetId] = { ...coachSets[task.coachSetId]!, status: 'idle' };
  }
  const nextTasks = { ...tasks };
  delete nextTasks[taskId];
  return {
    ok: true,
    state: {
      ...state,
      fleet: { ...state.fleet, units, coachSets, fleetVersion: state.fleet.fleetVersion + 1 },
      shuntingTasks: nextTasks,
    },
  };
}

function handleSplitCoachSet(state: GameState, coachSetId: string, splitAt: number): FleetApplyResult {
  const set = state.fleet.coachSets?.[coachSetId];
  if (!set) return fail(state, 'Rangkaian gerbong tidak ditemukan.', 'not-found');
  if (set.attachedLocomotiveId !== null) {
    return fail(state, 'Lepas rangkaian dari lokomotif sebelum memisah.', 'invalid-state');
  }
  const idx = Math.round(splitAt);
  if (!Number.isFinite(idx) || idx < 1 || idx >= set.coachIds.length) {
    return fail(state, 'Posisi pisah tidak valid.', 'validation-failed');
  }
  const seq = createIdSeq(state.nextEntitySeq);
  const newId = allocId(seq, 'cs');
  const partA = set.coachIds.slice(0, idx);
  const partB = set.coachIds.slice(idx);
  const units: Record<string, FleetUnit> = { ...state.fleet.units };
  for (const id of partB) {
    const coach = units[id];
    if (coach) units[id] = { ...coach, coachSetId: newId };
  }
  const sets = {
    ...(state.fleet.coachSets ?? {}),
    [set.id]: { ...set, coachIds: partA, name: set.name + ' (A)' },
    [newId]: {
      ...set,
      id: newId,
      coachIds: partB,
      name: set.name + ' (B)',
      depotTrackIndex: (set.depotTrackIndex ?? 1) + 1,
    },
  };
  return {
    ok: true,
    state: {
      ...state,
      nextEntitySeq: seq.next,
      fleet: { ...state.fleet, units, coachSets: sets, fleetVersion: state.fleet.fleetVersion + 1 },
    },
  };
}

function handleMergeCoachSets(state: GameState, sourceSetId: string, targetSetId: string): FleetApplyResult {
  if (sourceSetId === targetSetId) return fail(state, 'Tidak dapat menggabung rangkaian dengan dirinya sendiri.', 'validation-failed');
  const source = state.fleet.coachSets?.[sourceSetId];
  const target = state.fleet.coachSets?.[targetSetId];
  if (!source || !target) return fail(state, 'Rangkaian gerbong tidak ditemukan.', 'not-found');
  if (source.attachedLocomotiveId !== null || target.attachedLocomotiveId !== null) {
    return fail(state, 'Lepas rangkaian dari lokomotif sebelum menggabung.', 'invalid-state');
  }
  if (source.depotId !== target.depotId) {
    return fail(state, 'Hanya rangkaian di depo yang sama yang dapat digabung.', 'invalid-state');
  }
  const merged = [...target.coachIds, ...source.coachIds];
  if (merged.length > COACH_BATCH_MAX) {
    return fail(state, `Total gerbong gabungan melebihi ${COACH_BATCH_MAX}.`, 'validation-failed');
  }
  const units: Record<string, FleetUnit> = { ...state.fleet.units };
  for (const id of source.coachIds) {
    const coach = units[id];
    if (coach) units[id] = { ...coach, coachSetId: target.id };
  }
  const sets = { ...(state.fleet.coachSets ?? {}) };
  sets[target.id] = { ...target, coachIds: merged };
  delete sets[source.id];
  return {
    ok: true,
    state: {
      ...state,
      fleet: { ...state.fleet, units, coachSets: sets, fleetVersion: state.fleet.fleetVersion + 1 },
    },
  };
}

function handleCoupleKirow(state: GameState, unitId: string, locomotiveId?: string): FleetApplyResult {
  const unit = state.fleet.units[unitId];
  if (!unit) return fail(state, 'Unit armada tidak ditemukan.', 'not-found');
  if (unit.modelId !== 'KIROW') return fail(state, 'Hanya Gerbong Kereta Kirow yang perlu ditarik lokomotif.', 'invalid-state');
  if (unit.status === 'delivering' || unit.status === 'maintenance') {
    return fail(state, 'Kirow masih dalam pengiriman/perawatan.', 'invalid-state');
  }
  if (unit.attachedLocomotiveId !== null) {
    return fail(state, 'Kirow sudah tertaut ke lokomotif. Lepas tautan terlebih dahulu.', 'invalid-state');
  }
  let loco: FleetUnit;
  if (locomotiveId !== undefined && locomotiveId !== '') {
    const candidate = state.fleet.units[locomotiveId];
    if (!candidate) return fail(state, 'Lokomotif penarik tidak ditemukan.', 'not-found');
    if (candidate.status === 'delivering' || candidate.status === 'maintenance') {
      return fail(state, 'Lokomotif masih dalam pengiriman/perawatan.', 'invalid-state');
    }
    if (!canLocomotiveTowKirow(candidate)) {
      return fail(
        state,
        'Lokomotif penarik harus diesel, menganggur (idle), tidak overheat, dan kondisi ≥ 20.',
        'invalid-state',
      );
    }
    const otherTowing = fleetUnits(state).find(
      (other) =>
        other.id !== unit.id && other.attachedLocomotiveId === candidate.id && other.category !== 'coach',
    );
    if (otherTowing) {
      return fail(state, `Lokomotif ${candidate.name} sudah menarik ${otherTowing.name}.`, 'invalid-state');
    }
    loco = candidate;
  } else {
    const selected = selectNearestIdleLocomotiveForKirow(state, unit.depotId);
    if (!selected) {
      return fail(
        state,
        'Tidak ada lokomotif diesel menganggur yang layak. Siapkan CC201/CC203/CC206 berstatus idle.',
        'invalid-state',
      );
    }
    loco = selected;
  }
  return { ok: true, state: replaceUnit(state, { ...unit, attachedLocomotiveId: loco.id }) };
}

function handleDecoupleKirow(state: GameState, unitId: string): FleetApplyResult {
  const unit = state.fleet.units[unitId];
  if (!unit) return fail(state, 'Unit armada tidak ditemukan.', 'not-found');
  if (unit.modelId !== 'KIROW') return fail(state, 'Unit ini bukan Gerbong Kereta Kirow.', 'invalid-state');
  if (unit.attachedLocomotiveId === null) return { ok: true, state };
  return { ok: true, state: replaceUnit(state, { ...unit, attachedLocomotiveId: null }) };
}

/** Event armada yang dipancarkan saat tick (dipakai Worker untuk notifikasi UI). */
export type FleetTickEvent =
  | { readonly type: 'fleetDelivered'; readonly unitId: string; readonly name: string }
  | { readonly type: 'fleetMaintenanceDone'; readonly unitId: string; readonly name: string };

export interface FleetTickResult {
  readonly state: GameState;
  readonly events: ReadonlyArray<FleetTickEvent>;
}

/**
 * Langkah tick armada (dipanggil engine tick, deterministik):
 * - turunkan sisa pengiriman → unit tiba menjadi `idle`;
 * - turunkan sisa perawatan → pulihkan kondisi (+25..30, maks 100), reset overheat;
 * - degradasi kondisi harian & penuaan (`ageDays`); unit melewati umur desain menua 2×;
 *   kondisi ≤ 0 → `retired`.
 */
export function stepFleetTick(state: GameState, isNewDay: boolean): FleetTickResult {
  const units = Object.values(state.fleet.units);
  if (units.length === 0) return { state, events: [] };
  const events: FleetTickEvent[] = [];
  let changed = false;
  const nextUnits: Record<string, FleetUnit> = { ...state.fleet.units };
  const gain = Math.round((FLEET_MAINTENANCE_CONDITION_GAIN_MIN + FLEET_MAINTENANCE_CONDITION_GAIN_MAX) / 2);
  for (const unit of units) {
    let next = unit;
    if (unit.status === 'delivering' && unit.deliveryRemainingTicks > 0) {
      const remaining = unit.deliveryRemainingTicks - 1;
      if (remaining <= 0) {
        next = { ...next, status: 'idle', deliveryRemainingTicks: 0 };
        events.push({ type: 'fleetDelivered', unitId: unit.id, name: unit.name });
      } else {
        next = { ...next, deliveryRemainingTicks: remaining };
      }
    } else if (unit.status === 'maintenance') {
      const remaining = unit.maintenanceRemainingTicks - 1;
      if (remaining <= 0) {
        next = {
          ...next,
          status: 'idle',
          maintenanceRemainingTicks: 0,
          maintenanceTotalTicks: 0,
          condition: Math.min(100, next.condition + gain),
          overheatHeat: 0,
          isOverheated: false,
        };
        events.push({ type: 'fleetMaintenanceDone', unitId: unit.id, name: unit.name });
      } else {
        next = { ...next, maintenanceRemainingTicks: remaining };
      }
    }
    if (isNewDay && next.status !== 'retired') {
      const spec = FLEET_MODELS[next.modelId];
      if (spec) {
        const ageYears = next.ageDays / 365;
        const agingMult = ageYears >= spec.maxAgeYears ? FLEET_AGING_DECAY_MULT : 1;
        const decay = FLEET_CONDITION_DECAY_PER_DAY * spec.degradationMult * spec.maintenanceFreqMult * agingMult;
        const condition = Math.max(0, Math.round((next.condition - decay) * 1000) / 1000);
        const ageDays = next.ageDays + 1;
        if (condition <= 0) {
          next = { ...next, ageDays, condition: 0, status: 'retired', overheatHeat: 0, isOverheated: false };
        } else {
          next = { ...next, ageDays, condition };
        }
      }
    }
    if (next !== unit) {
      nextUnits[unit.id] = next;
      changed = true;
    }
  }
  if (!changed) return { state, events: [] };
  const fleet: FleetState = { ...state.fleet, units: nextUnits, fleetVersion: state.fleet.fleetVersion + 1 };
  return { state: { ...state, fleet }, events };
}

/** Reset panas mesin (dipakai perawatan & pengujian). */
export function resetOverheat(unit: FleetUnit): FleetUnit {
  if (unit.overheatHeat === 0 && !unit.isOverheated) return unit;
  return { ...unit, overheatHeat: 0, isOverheated: false };
}

/** Batas panas maksimum (ekspor untuk UI/test). */
export const FLEET_HEAT_MAX = FLEET_OVERHEAT_THRESHOLD;
