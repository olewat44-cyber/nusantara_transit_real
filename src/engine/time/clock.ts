/**
 * clock.ts — Akumulator waktu tetap (fixed timestep) murni untuk loop simulasi.
 *
 * Dipakai Worker (dan diuji langsung di Vitest):
 *  - dt nyata di-clamp ke MAX_DT_MS (250 ms)
 *  - saat pause, akumulator tidak disentuh (sisa tetap ada)
 *  - catch-up setelah tab hidden dibatasi MAX_CATCHUP_REAL_MS (2 dtk nyata)
 *  - maksimal MAX_TICKS_PER_STEP (64) tick per langkah
 *  - kecepatan dibaca di awal langkah (hanya berlaku di antara tick)
 */

import {
  GAME_SEC_PER_REAL_SEC_AT_1X,
  MAX_CATCHUP_REAL_MS,
  MAX_DT_MS,
  MAX_SPEED,
  MAX_TICKS_PER_STEP,
  MIN_SPEED,
  TICK_GAME_SEC,
} from '../balance';

const EPSILON = 1e-9;

export interface LoopState {
  /** Sisa waktu permainan (detik) yang belum dikonversi menjadi tick. */
  readonly accumulatorGameSec: number;
  /** Total ms nyata yang sudah dipakai untuk catch-up pada langkah terakhir. */
  readonly lastCatchUpMs: number;
}

export interface LoopStepResult {
  readonly loop: LoopState;
  readonly ticks: number;
}

export function createLoopState(): LoopState {
  return { accumulatorGameSec: 0, lastCatchUpMs: 0 };
}

/** Batasi kecepatan ke rentang yang sah. */
export function clampSpeed(speed: number): number {
  if (!Number.isFinite(speed)) return MIN_SPEED;
  return Math.min(MAX_SPEED, Math.max(MIN_SPEED, speed));
}

/** Clamp delta waktu nyata ke [0, MAX_DT_MS]. */
export function clampDtMs(dtRealMs: number): number {
  if (!Number.isFinite(dtRealMs) || dtRealMs <= 0) return 0;
  return Math.min(dtRealMs, MAX_DT_MS);
}

/** Berapa ms nyata yang boleh dikejar setelah tab kembali dari hidden (maks 2 dtk). */
export function catchUpMs(hiddenElapsedMs: number): number {
  if (!Number.isFinite(hiddenElapsedMs) || hiddenElapsedMs <= 0) return 0;
  return Math.min(hiddenElapsedMs, MAX_CATCHUP_REAL_MS);
}

/**
 * Tambahkan waktu kejar setelah tab kembali terlihat. Total dt yang ditambahkan
 * ke akumulator dibatasi `MAX_CATCHUP_REAL_MS` (2 dtk nyata) × speed.
 */
export function applyCatchUp(
  loop: LoopState,
  hiddenElapsedMs: number,
  speed: number,
): LoopState {
  const budgetMs = catchUpMs(hiddenElapsedMs);
  if (budgetMs <= 0) return loop;
  const addedGameSec = (budgetMs / 1000) * clampSpeed(speed) * GAME_SEC_PER_REAL_SEC_AT_1X;
  return {
    accumulatorGameSec: loop.accumulatorGameSec + addedGameSec,
    lastCatchUpMs: budgetMs,
  };
}

/**
 * Satu langkah loop: tambah akumulator dari dt nyata lalu konversi ke jumlah tick.
 * Kecepatan dibaca sekali di awal langkah (tidak berubah di tengah tick).
 */
export function stepLoop(loop: LoopState, dtRealMs: number, speed: number): LoopStepResult {
  const dtMs = clampDtMs(dtRealMs);
  if (dtMs <= 0) {
    return { loop: { accumulatorGameSec: loop.accumulatorGameSec, lastCatchUpMs: 0 }, ticks: 0 };
  }

  let accumulator = loop.accumulatorGameSec + (dtMs / 1000) * clampSpeed(speed) * GAME_SEC_PER_REAL_SEC_AT_1X;
  let ticks = 0;

  while (accumulator + EPSILON >= TICK_GAME_SEC && ticks < MAX_TICKS_PER_STEP) {
    accumulator = Math.max(0, accumulator - TICK_GAME_SEC);
    ticks += 1;
  }

  // Batas pengaman tercapai: buang sisa penuh agar antrean tidak menumpuk tanpa batas.
  if (ticks >= MAX_TICKS_PER_STEP) {
    accumulator = accumulator % TICK_GAME_SEC;
  }

  return {
    loop: { accumulatorGameSec: accumulator, lastCatchUpMs: 0 },
    ticks,
  };
}

/** Apakah tick berikutnya sudah tersedia di akumulator. */
export function hasPendingTick(loop: LoopState): boolean {
  return loop.accumulatorGameSec + EPSILON >= TICK_GAME_SEC;
}
