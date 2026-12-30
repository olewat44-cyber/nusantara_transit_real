/**
 * time.ts — Fasade waktu: state awal & kemajuan satu tick. Murni (pure).
 */

import { computeTimeState } from './calendar';
import type { TimeState } from '../types';

/** State waktu awal (totalTick = 0). */
export function createTimeState(): TimeState {
  return computeTimeState(0);
}

/** Majukan waktu ke totalTick berikutnya. */
export function advanceTime(totalTick: number): TimeState {
  return computeTimeState(totalTick);
}

/** State waktu untuk totalTick tertentu. */
export function timeStateAt(totalTick: number): TimeState {
  return computeTimeState(totalTick);
}
