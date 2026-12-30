/**
 * fleet/traits.ts — Helper trait armada murni (siap dipakai Tahap 4B).
 *
 * Semua fungsi deterministik & tanpa efek samping: penalti tanjakan, simulasi panas mesin
 * (overheat CC203), syarat layanan (KRL wajib LAA berdaya, Kirow wajib lokomotif), pemilihan
 * lokomotif penarik terdekat, efek KUJR terhadap kerusakan LAA, dan nilai jual unit.
 */

import {
  FLEET_KUJR_MIN_CONDITION,
  FLEET_KIROW_LOCO_MIN_CONDITION,
  FLEET_MODELS,
  FLEET_OVERHEAT_THRESHOLD,
  FLEET_THERMAL_COOL_PER_SEC,
  FLEET_THERMAL_GAIN_PER_SEC,
  FLEET_THERMAL_PASSIVE_COOL_PER_SEC,
  fleetMaintenancePrice,
  fleetPurchasePrice,
  fleetUnitSellValue,
} from '../balance';
import type { Difficulty, FleetModelId } from '../balance';
import { distanceMeters } from '../network/geometry';
import type { FleetUnit, GameState } from '../types';

function clamp(value: number, min: number, max: number): number {
  if (!Number.isFinite(value)) return min;
  return Math.min(max, Math.max(min, value));
}

/**
 * Kecepatan efektif unit pada tanjakan `gradePct` (%) — penalti tanjakan CC201 (0,60 di atas 1%),
 * keunggulan CC203 (0,90) & CC206 (1,00), serta batas kecepatan model. Kirow tanpa lokomotif
 * penarik tidak dapat bergerak (0 km/j).
 */
export function computeEffectiveSpeedOnGrade(
  unit: Pick<FleetUnit, 'modelId' | 'category' | 'attachedLocomotiveId' | 'isOverheated'>,
  baseSpeedKmh: number,
  gradePct: number,
): number {
  const spec = FLEET_MODELS[unit.modelId];
  if (!spec) return 0;
  if (spec.requiresLocomotive && (unit.attachedLocomotiveId ?? null) === null) return 0;
  if (spec.category === 'coach') return 0;
  if (unit.isOverheated) return 0;
  let speed = Math.min(Math.max(0, baseSpeedKmh), spec.maxSpeedKmh);
  const grade = Number.isFinite(gradePct) ? gradePct : 0;
  if (spec.category === 'diesel' && grade > spec.gradeSoftThresholdPct) {
    speed *= spec.gradeSpeedFactor;
  }
  return Math.max(0, Math.round(speed));
}

export interface ThermalStepResult {
  readonly overheatHeat: number;
  readonly isOverheated: boolean;
}

/**
 * Simulasi panas mesin diesel sederhana (0..100).
 * - Berhenti/dingin: mendingin `FLEET_THERMAL_COOL_PER_SEC` per detik.
 * - Bergerak: panas naik sebanding beban & tanjakan × `overheatRiskMult` model
 *   (CC203 = 2,2 cepat overheat; CC206 = 0,35 tahan panas).
 */
export function stepUnitThermal(
  unit: Pick<FleetUnit, 'modelId' | 'category' | 'overheatHeat' | 'isOverheated'>,
  gradePct: number,
  loadRatio: number,
  isMoving: boolean,
  dtSec: number,
): ThermalStepResult {
  const spec = FLEET_MODELS[unit.modelId];
  const dt = Number.isFinite(dtSec) ? Math.max(0, dtSec) : 0;
  if (!spec || spec.category !== 'diesel' || dt === 0) {
    return { overheatHeat: unit.overheatHeat, isOverheated: unit.isOverheated };
  }
  const load = clamp(loadRatio, 0, 1.5);
  const grade = Number.isFinite(gradePct) ? Math.max(0, gradePct) : 0;
  let ratePerSec: number;
  if (!isMoving) {
    ratePerSec = -FLEET_THERMAL_COOL_PER_SEC;
  } else {
    const gradeStress = grade / 10;
    const thresholdStress = Math.max(0, grade - spec.overheatThresholdPct) / 5;
    const risk = spec.overheatRiskMult * (1 + thresholdStress);
    ratePerSec =
      FLEET_THERMAL_GAIN_PER_SEC * risk * (0.35 + 0.65 * load + gradeStress) -
      FLEET_THERMAL_PASSIVE_COOL_PER_SEC;
  }
  const heat = clamp(unit.overheatHeat + ratePerSec * dt, 0, FLEET_OVERHEAT_THRESHOLD);
  return {
    overheatHeat: Math.round(heat * 1000) / 1000,
    isOverheated: heat >= FLEET_OVERHEAT_THRESHOLD,
  };
}

/**
 * Apakah unit boleh melayani rute dengan kondisi kelistrikan tertentu.
 * KRL wajib LAA aktif & berdaya; diesel/KRD/KUJR bisa di jalur non-LAA maupun powerOut;
 * Kirow wajib tertaut lokomotif penarik.
 */
export function canUnitServeRoute(
  unit: Pick<FleetUnit, 'modelId' | 'category' | 'status' | 'attachedLocomotiveId' | 'isOverheated'>,
  isElectrifiedAndPowered: boolean,
): boolean {
  const spec = FLEET_MODELS[unit.modelId];
  if (!spec) return false;
  if (unit.status === 'retired') return false;
  if (spec.requiresElectricPower) return isElectrifiedAndPowered;
  if (unit.modelId === 'KIROW') return (unit.attachedLocomotiveId ?? null) !== null;
  return true;
}

/** Lokomotif diesel layak menarik Kirow: idle, tidak overheat, kondisi ≥ 20. */
export function canLocomotiveTowKirow(
  loco: Pick<FleetUnit, 'category' | 'status' | 'isOverheated' | 'condition' | 'modelId'>,
): boolean {
  if (loco.category !== 'diesel') return false;
  if (loco.status !== 'idle') return false;
  if (loco.isOverheated) return false;
  if (!Number.isFinite(loco.condition) || loco.condition < FLEET_KIROW_LOCO_MIN_CONDITION) return false;
  return FLEET_MODELS[loco.modelId]?.category === 'diesel';
}

/**
 * Id lokomotif yang sedang tertaut ke Kirow lain (agar tidak dipakai ganda).
 * Gerbong penumpang `coach` yang terangkai TIDAK dihitung (boleh berbagi lokomotif).
 */
export function attachedLocomotiveIds(state: Pick<GameState, 'fleet'>): ReadonlySet<string> {
  const used = new Set<string>();
  for (const unit of Object.values(state.fleet.units)) {
    if (unit.attachedLocomotiveId && unit.category !== 'coach') used.add(unit.attachedLocomotiveId);
  }
  return used;
}

const LOCO_PRIORITY: Readonly<Record<string, number>> = { CC206: 0, CC203: 1, CC201: 2 };

/**
 * Pilih lokomotif diesel menganggur terdekat untuk menarik Kirow (deterministik):
 * depo yang sama → jarak koordinat depo terdekat → prioritas model (CC206 > CC203 > CC201) → id.
 */
export function selectNearestIdleLocomotiveForKirow(
  state: Pick<GameState, 'fleet' | 'depots'>,
  targetDepotId: string | null,
): FleetUnit | null {
  const attached = attachedLocomotiveIds(state);
  const targetDepot = targetDepotId ? state.depots.find((d) => d.id === targetDepotId) ?? null : null;
  const candidates = Object.values(state.fleet.units).filter(
    (unit) => canLocomotiveTowKirow(unit) && !attached.has(unit.id),
  );
  if (candidates.length === 0) return null;
  const depotCoord = (depotId: string) => state.depots.find((d) => d.id === depotId)?.coord ?? null;
  const scored = candidates.map((unit) => {
    const unitCoord = depotCoord(unit.depotId);
    const sameDepot = targetDepotId !== null && unit.depotId === targetDepotId;
    const dist =
      unitCoord && targetDepot ? distanceMeters(unitCoord, targetDepot.coord) : Number.POSITIVE_INFINITY;
    return {
      unit,
      sameDepot: sameDepot ? 0 : 1,
      dist,
      modelRank: LOCO_PRIORITY[unit.modelId] ?? 9,
    };
  });
  scored.sort((a, b) => {
    if (a.sameDepot !== b.sameDepot) return a.sameDepot - b.sameDepot;
    if (a.dist !== b.dist) return a.dist - b.dist;
    if (a.modelRank !== b.modelRank) return a.modelRank - b.modelRank;
    return a.unit.id < b.unit.id ? -1 : a.unit.id > b.unit.id ? 1 : 0;
  });
  return scored[0]?.unit ?? null;
}

/**
 * Pengali laju kerusakan LAA (powerOut): 0,50 (−50%) bila pemain memiliki KUJR aktif
 * (idle/assigned, kondisi ≥ 25, tidak dalam pengiriman/perawatan); selain itu 1,0.
 */
export function computeLaaDamageMultiplier(state: Pick<GameState, 'fleet'>): number {
  let multiplier = 1;
  for (const unit of Object.values(state.fleet.units)) {
    if (unit.modelId !== 'KUJR') continue;
    if (unit.status !== 'idle' && unit.status !== 'assigned') continue;
    if (!Number.isFinite(unit.condition) || unit.condition < FLEET_KUJR_MIN_CONDITION) continue;
    const factor = FLEET_MODELS.KUJR.laaDamageReductionMult;
    if (Number.isFinite(factor) && factor > 0 && factor < multiplier) multiplier = factor;
  }
  return multiplier;
}

/** Nilai jual unit (depresiasi umur & kondisi) — delegasi ke kalkulator `balance.ts`. */
export function computeUnitBookValue(
  unit: Pick<FleetUnit, 'modelId' | 'purchaseCost' | 'condition' | 'ageDays'>,
): number {
  return fleetUnitSellValue(unit);
}

/** Biaya beli unit (satu sumber dengan UI). */
export function computeFleetPurchaseCost(
  modelId: FleetModelId,
  coachCount: number | undefined,
  difficulty: Difficulty,
): number {
  return fleetPurchasePrice(modelId, coachCount, difficulty);
}

/** Biaya perawatan manual unit (satu sumber dengan UI). */
export function computeMaintenanceCost(
  unit: Pick<FleetUnit, 'modelId'>,
  difficulty: Difficulty,
): number {
  return fleetMaintenancePrice(unit.modelId, difficulty);
}
