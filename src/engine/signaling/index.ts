/**
 * signaling/index.ts — API publik modul persinyalan Tahap 3B (SYS-06, SYS-11 hook).
 *
 * Murni & deterministik. Blok, sinyal, topologi stasiun, seksi single track,
 * rute, kereta uji & area signalDegraded dikelola di sini.
 */

export * from './speedLimits';
export * from './blocks';
export * from './aspects';
export * from './braking';
export * from './tokens';
export * from './interlocking';
export * from './probes';
export * from './commands';

import { ensureSignalingFresh } from './blocks';
import { stepSignalDegradedFaults } from '../events/faults';
import { refreshInterlocking } from './interlocking';
import { stepProbes } from './probes';
import type { GameState, SignalDegradedArea } from '../types';

export interface StepSignalingResult {
  readonly state: GameState;
  readonly startedSignalDegraded: ReadonlyArray<SignalDegradedArea>;
  readonly resolvedSignalDegraded: ReadonlyArray<SignalDegradedArea>;
}

/**
 * Langkah persinyalan per tick (dipanggil dari engine.tick):
 * 1. Pastikan blok/topologi mutakhir (rebuild otomatis bila versi turunan berubah).
 * 2. Selesaikan/gulir gangguan signalDegraded.
 * 3. Interlocking: reservasi rute, prioritas, headway, token, anti-deadlock.
 * 4. Gerakkan kereta uji (pengereman, aspek sinyal, SPAD, tiba).
 */
export function stepSignaling(initial: GameState, tickNo: number): StepSignalingResult {
  let state = ensureSignalingFresh(initial);
  const faultResult = stepSignalDegradedFaults(state, tickNo);
  state = faultResult.state;
  state = refreshInterlocking(state, tickNo);
  state = stepProbes(state, tickNo);
  return {
    state,
    startedSignalDegraded: faultResult.startedAreas,
    resolvedSignalDegraded: faultResult.resolvedAreas,
  };
}
