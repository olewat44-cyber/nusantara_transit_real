/**
 * serialize.ts — Serialisasi state ke envelope JSON kanonik (murni, tanpa I/O).
 */

import { SAVE_SCHEMA_VERSION } from '../balance';
import type { GameState } from '../types';

export interface SaveEnvelope {
  /** Versi skema GameState di dalam envelope. */
  readonly schemaVersion: number;
  /** totalTick saat save dibuat (untuk diagnosa). */
  readonly savedAtGameTick: number;
  readonly state: GameState;
}

/** Bentuk JSON kanonik: kunci envelope selalu berurutan sama. */
export function serializeState(state: GameState): string {
  const envelope: SaveEnvelope = {
    schemaVersion: SAVE_SCHEMA_VERSION,
    savedAtGameTick: state.time.totalTick,
    state,
  };
  return JSON.stringify(envelope);
}

/** Pengganti playTimeSec nyata (dari main thread) sebelum diserialisasi. */
export function withPlayTime(state: GameState, playTimeSec: number): GameState {
  const safe = Number.isFinite(playTimeSec) && playTimeSec > 0 ? Math.floor(playTimeSec) : 0;
  if (state.meta.playTimeSec === safe) return state;
  return { ...state, meta: { ...state.meta, playTimeSec: safe } };
}
