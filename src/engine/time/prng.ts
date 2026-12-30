/**
 * prng.ts — PRNG deterministik 2×32-bit (xoroshiro64** dengan inisialisasi splitmix32).
 *
 * Satu-satunya sumber keacakan di engine. Tidak boleh menggunakan Math.random().
 * State disimpan di GameState.rng (s0, s1); fungsi di sini murni (tanpa mutasi global).
 */

import type { RNGState } from '../types';

export interface RngStep<T> {
  readonly value: T;
  readonly rng: RNGState;
}

const UINT32_RANGE = 0x1_0000_0000;

function rotl(x: number, k: number): number {
  return ((x << k) | (x >>> (32 - k))) >>> 0;
}

/** splitmix32 — dipakai untuk menurunkan dua word state dari satu seed. */
export function splitmix32(seed: number): number {
  let z = (seed + 0x9e3779b9) >>> 0;
  z = Math.imul(z ^ (z >>> 16), 0x21f0aaad) >>> 0;
  z = Math.imul(z ^ (z >>> 15), 0x735a2d97) >>> 0;
  return (z ^ (z >>> 15)) >>> 0;
}

/** Bentuk state PRNG 2×32-bit dari seed. State nol dihindari. */
export function seedRng(seed: number): RNGState {
  const base = seed >>> 0;
  const s0 = splitmix32(base);
  const s1 = splitmix32((s0 + 0x9e3779b9) >>> 0);
  if ((s0 | s1) === 0) {
    return { s0: 0x9e3779b9, s1: 0x243f6a88 };
  }
  return { s0, s1 };
}

/** Satu langkah xoroshiro64**; mengembalikan uint32 baru dan state berikutnya. */
export function nextUint32(rng: RNGState): RngStep<number> {
  const s0 = rng.s0 >>> 0;
  const s1 = rng.s1 >>> 0;
  const result = Math.imul(rotl(Math.imul(s0, 0x9e3779bb) >>> 0, 5), 5) >>> 0;
  const t = (s1 ^ s0) >>> 0;
  const nextS0 = (rotl(s0, 26) ^ t ^ ((t << 9) >>> 0)) >>> 0;
  const nextS1 = rotl(s1, 13);
  return { value: result, rng: { s0: nextS0, s1: nextS1 } };
}

/** Bilangan pecahan [0, 1). */
export function nextFloat(rng: RNGState): RngStep<number> {
  const step = nextUint32(rng);
  return { value: step.value / UINT32_RANGE, rng: step.rng };
}

/**
 * Bilangan bulat dalam rentang inklusif [min, max].
 * Bila min > max, keduanya ditukar.
 */
export function nextInt(rng: RNGState, min: number, max: number): RngStep<number> {
  const lo = Math.ceil(Math.min(min, max));
  const hi = Math.floor(Math.max(min, max));
  const span = hi - lo + 1;
  if (span <= 1) {
    return { value: lo, rng };
  }
  const step = nextFloat(rng);
  const value = lo + Math.min(span - 1, Math.floor(step.value * span));
  return { value, rng: step.rng };
}

/** Bernilai true dengan probabilitas p (0..1). */
export function nextBool(rng: RNGState, probability: number): RngStep<boolean> {
  const step = nextFloat(rng);
  return { value: step.value < probability, rng: step.rng };
}
