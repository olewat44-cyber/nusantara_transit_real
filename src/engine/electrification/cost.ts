/**
 * electrification/cost.ts — Kalkulator biaya & waktu LAA, gardu, sensor, dan pembongkaran.
 * Semua konstanta berasal dari balance.ts; uang selalu integer rupiah aman.
 */

import {
  ELECTRIFICATION_REMOVE_COST_RATE,
  GARDU_BUILD_DAYS,
  GARDU_DEFAULT_NAME_PREFIX,
  GARDU_NAME_MAX_LEN,
  GARDU_UNIT_COST,
  LAA_BUILD_KM_PER_DAY,
  LAA_COST_PER_KM_BASE,
  LAA_MIN_BUILD_DAYS,
  LAA_MIN_PROJECT_COST,
  LAA_STRUCTURE_FACTOR,
  LAA_STRUCTURE_TIME_FACTOR,
  SENSOR_BASE_COST,
  SENSOR_BUILD_DAYS,
  SENSOR_DEFAULT_NAME_PREFIX,
  SENSOR_NAME_MAX_LEN,
} from '../balance';
import type { Difficulty, LaaStructureKind, ProjectPace } from '../balance';
import { constructionCostMult, constructionTimeMult, daysToTicks } from '../network/cost';
import type { Gardu, Segment, SpatialSensor } from '../types';

export interface LaaEstimate {
  readonly cost: number;
  readonly days: number;
  readonly totalTicks: number;
  readonly km: number;
  readonly structureFactor: number;
}

export function laaStructureFactor(structure: LaaStructureKind): number {
  return LAA_STRUCTURE_FACTOR[structure] ?? 1;
}

export function laaTimeFactor(structure: LaaStructureKind): number {
  return LAA_STRUCTURE_TIME_FACTOR[structure] ?? 1;
}

/**
 * Estimasi LAA satu segmen:
 * biaya = max(Rp1 juta, round(0,60 T/km × km × faktor struktur × costMult)) — tanpa faktor medan.
 * waktu = max(0,25 hari, (km / 6) × faktor struktur × timeMult); 0 tick bila konstruksi instan.
 */
export function estimateLaa(
  segment: Pick<Segment, 'lengthM' | 'structure'>,
  difficulty: Difficulty,
  instantConstruction: boolean,
  projectPace?: ProjectPace,
): LaaEstimate {
  const km = Math.max(0, segment.lengthM) / 1000;
  const structureFactor = laaStructureFactor(segment.structure);
  const rawCost = LAA_COST_PER_KM_BASE * km * structureFactor;
  const cost = Math.max(LAA_MIN_PROJECT_COST, Math.round(rawCost * constructionCostMult(difficulty)));
  const rawDays = (km / LAA_BUILD_KM_PER_DAY) * laaTimeFactor(segment.structure) * constructionTimeMult(difficulty);
  const days = Math.max(LAA_MIN_BUILD_DAYS, rawDays);
  const totalTicks = daysToTicks(days, instantConstruction, projectPace);
  return { cost, days, totalTicks, km, structureFactor };
}

/** Biaya gardu per unit = Rp1,20 T × constructionCostMult. */
export function garduBuildCost(difficulty: Difficulty): number {
  return Math.round(GARDU_UNIT_COST * constructionCostMult(difficulty));
}

/** Waktu pembangunan gardu = 2 hari × constructionTimeMult; 0 bila instan. */
export function garduBuildTicks(
  difficulty: Difficulty,
  instantConstruction: boolean,
  projectPace?: ProjectPace,
): number {
  return daysToTicks(GARDU_BUILD_DAYS * constructionTimeMult(difficulty), instantConstruction, projectPace);
}

/** Biaya sensor per segmen = Rp0,25 T × constructionCostMult. */
export function sensorBuildCost(difficulty: Difficulty): number {
  return Math.round(SENSOR_BASE_COST * constructionCostMult(difficulty));
}

/** Waktu pemasangan sensor = 0,5 hari × constructionTimeMult; 0 bila instan. */
export function sensorBuildTicks(
  difficulty: Difficulty,
  instantConstruction: boolean,
  projectPace?: ProjectPace,
): number {
  return daysToTicks(SENSOR_BUILD_DAYS * constructionTimeMult(difficulty), instantConstruction, projectPace);
}

/** Biaya pembongkaran/pencabutan = 10% biaya bangun (tanpa refund). */
export function electrificationRemovalCost(buildCost: number): number {
  return Math.round(Math.max(0, buildCost) * ELECTRIFICATION_REMOVE_COST_RATE);
}

function uniqueName(base: string, existing: ReadonlyArray<string>, maxLen: number): string {
  const trimmed = base.trim().slice(0, maxLen);
  const names = new Set(existing);
  if (!names.has(trimmed)) return trimmed;
  let n = 2;
  while (n < 10_000) {
    const suffix = ` ${n}`;
    const candidate = `${trimmed.slice(0, Math.max(1, maxLen - suffix.length))}${suffix}`;
    if (!names.has(candidate)) return candidate;
    n += 1;
  }
  return trimmed;
}

export function defaultGarduName(existing: ReadonlyArray<Gardu>): string {
  const names = existing.map((g) => g.name);
  let n = existing.length + 1;
  while (names.includes(`${GARDU_DEFAULT_NAME_PREFIX} ${n}`)) n += 1;
  return uniqueName(`${GARDU_DEFAULT_NAME_PREFIX} ${n}`, names, GARDU_NAME_MAX_LEN);
}

export function defaultSensorName(existing: ReadonlyArray<SpatialSensor>): string {
  const names = existing.map((s) => s.name);
  let n = existing.length + 1;
  while (names.includes(`${SENSOR_DEFAULT_NAME_PREFIX} ${n}`)) n += 1;
  return uniqueName(`${SENSOR_DEFAULT_NAME_PREFIX} ${n}`, names, SENSOR_NAME_MAX_LEN);
}

export function validateGarduName(
  raw: string | undefined,
  existing: ReadonlyArray<Gardu>,
): { readonly ok: true; readonly name: string } | { readonly ok: false; readonly message: string } {
  if (raw === undefined) return { ok: true, name: '' };
  const name = raw.trim().replace(/\s+/g, ' ');
  if (name.length < 1 || name.length > GARDU_NAME_MAX_LEN) {
    return { ok: false, message: `Nama gardu harus 1–${GARDU_NAME_MAX_LEN} karakter.` };
  }
  if (existing.some((g) => g.name.toLowerCase() === name.toLowerCase())) {
    return { ok: false, message: 'Nama gardu sudah dipakai.' };
  }
  return { ok: true, name };
}

export function validateSensorName(
  raw: string | undefined,
  existing: ReadonlyArray<SpatialSensor>,
): { readonly ok: true; readonly name: string } | { readonly ok: false; readonly message: string } {
  if (raw === undefined) return { ok: true, name: '' };
  const name = raw.trim().replace(/\s+/g, ' ');
  if (name.length < 1 || name.length > SENSOR_NAME_MAX_LEN) {
    return { ok: false, message: `Nama sensor harus 1–${SENSOR_NAME_MAX_LEN} karakter.` };
  }
  if (existing.some((s) => s.name.toLowerCase() === name.toLowerCase())) {
    return { ok: false, message: 'Nama sensor sudah dipakai.' };
  }
  return { ok: true, name };
}
