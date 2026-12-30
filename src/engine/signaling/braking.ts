/**
 * signaling/braking.ts — Fisika pengereman, kurva kecepatan aman & SPAD (SYS-06).
 *
 * Perlambatan: KRL/listrik 0,8 m/s²; KAJJ/diesel 0,6 m/s².
 * Murni & deterministik: tanpa DOM, tanpa Math.random/Date.now.
 */

import {
  DIESEL_POWER_OUT_MAX_KMH,
  SPAD_STOP_MARGIN_M,
  TRAIN_ACCEL_DIESEL_MS2,
  TRAIN_ACCEL_ELECTRIC_MS2,
  TRAIN_DECEL_DIESEL_MS2,
  TRAIN_DECEL_ELECTRIC_MS2,
} from '../balance';
import type { Block, ProbeTrain, Propulsion } from '../types';

export const KMH_TO_MS = 1 / 3.6;
export const MS_TO_KMH = 3.6;

/** Perlambatan servis (m/s²) menurut propulsi. */
export function decelMs2(propulsion: Propulsion): number {
  return propulsion === 'diesel' ? TRAIN_DECEL_DIESEL_MS2 : TRAIN_DECEL_ELECTRIC_MS2;
}

/** Akselerasi normal (m/s²) menurut propulsi. */
export function accelMs2(propulsion: Propulsion): number {
  return propulsion === 'diesel' ? TRAIN_ACCEL_DIESEL_MS2 : TRAIN_ACCEL_ELECTRIC_MS2;
}

/** Jarak pengereman (meter) dari kecepatan v (m/s) hingga berhenti. */
export function brakingDistanceM(speedMs: number, propulsion: Propulsion): number {
  if (!Number.isFinite(speedMs) || speedMs <= 0) return 0;
  return (speedMs * speedMs) / (2 * decelMs2(propulsion));
}

/** Kecepatan maksimum (m/s) agar dapat berhenti dalam jarak tertentu. */
export function safeSpeedForBrakingMs(distanceM: number, propulsion: Propulsion): number {
  if (!Number.isFinite(distanceM) || distanceM <= 0) return 0;
  return Math.sqrt(2 * decelMs2(propulsion) * distanceM);
}

/** Kecepatan efektif maksimum probe (m/s) pada blok saat ini. */
export function effectiveProbeMaxSpeedMs(
  probe: ProbeTrain,
  block: Block,
  options: { readonly degraded?: boolean; readonly dieselPowerOut?: boolean } = {},
): number {
  let kmh = Math.min(probe.maxSpeedKmh, block.speedLimitKmh);
  if (options.degraded) kmh = Math.min(kmh, 40);
  if (options.dieselPowerOut && probe.propulsion === 'diesel') {
    kmh = Math.min(kmh, DIESEL_POWER_OUT_MAX_KMH);
  }
  return Math.max(0, kmh * KMH_TO_MS);
}

export interface SpadCheckParams {
  readonly nextOffsetM: number;
  readonly authorityEndOffsetM: number;
  readonly blockEndOffsetM: number;
}

export interface SpadCheckResult {
  readonly offsetM: number;
  readonly spad: boolean;
  readonly spadCount: number;
  readonly speedMs: number;
}

/**
 * Batasi gerak probe agar tidak melewati batas otoritas (akhir blok tanpa izin masuk).
 * Bila melewati batas → berhenti darurat di `authorityEnd - SPAD_STOP_MARGIN_M`,
 * kecepatan 0, dan `spadCount` bertambah.
 */
export function applySpadGuard(
  probe: ProbeTrain,
  params: SpadCheckParams,
  toleranceM = 1e-6,
): SpadCheckResult {
  const stopLimit = Math.max(0, params.authorityEndOffsetM - SPAD_STOP_MARGIN_M);
  if (params.nextOffsetM > params.authorityEndOffsetM + toleranceM) {
    const clamped = Math.min(stopLimit, Math.max(0, params.authorityEndOffsetM));
    return {
      offsetM: clamped,
      spad: true,
      spadCount: probe.spadCount + 1,
      speedMs: 0,
    };
  }
  const clampedOffset = Math.min(params.nextOffsetM, Math.max(0, params.blockEndOffsetM));
  return { offsetM: Math.max(0, clampedOffset), spad: false, spadCount: probe.spadCount, speedMs: probe.speedMs };
}

/**
 * Gerak satu tick (6 dtk) dengan akselerasi/pengereman servis menuju target kecepatan
 * dan batas jarak berhenti. Mengembalikan kecepatan & perpindahan (meter, selalu ≥ 0).
 */
export function integrateMotion(params: {
  readonly currentSpeedMs: number;
  readonly desiredSpeedMs: number;
  readonly distanceToStopM: number;
  readonly propulsion: Propulsion;
  readonly dtSec: number;
}): { readonly speedMs: number; readonly distanceM: number; readonly emergency: boolean } {
  const a = accelMs2(params.propulsion);
  const b = decelMs2(params.propulsion);
  const dt = Math.max(0, params.dtSec);
  const dist = Math.max(0, params.distanceToStopM);
  const v = Math.max(0, params.currentSpeedMs);
  const safe = safeSpeedForBrakingMs(dist, params.propulsion);
  const target = Math.max(0, Math.min(params.desiredSpeedMs, safe));
  let emergency = false;
  let vNext: number;
  if (v > target + 1e-9) {
    if ((v - target) / Math.max(dt, 1e-9) > b + 1e-9) emergency = true;
    vNext = Math.max(target, v - b * dt);
  } else if (v < target) {
    vNext = Math.min(target, v + a * dt);
  } else {
    vNext = v;
  }
  // Jarak tempuh kinematika rata-rata; berhenti tepat di batas bila tercapai dalam tick.
  let distance = ((v + vNext) / 2) * dt;
  if (distance >= dist) {
    distance = dist;
    vNext = 0;
  }
  // Jaga kurva pengereman tetap aman untuk sisa jarak setelah bergerak.
  const safeAfter = safeSpeedForBrakingMs(Math.max(0, dist - distance), params.propulsion);
  if (vNext > safeAfter) vNext = safeAfter;
  return { speedMs: Math.max(0, vNext), distanceM: Math.max(0, distance), emergency };
}
