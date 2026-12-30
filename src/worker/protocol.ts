/**
 * protocol.ts — Kontrak pesan UI ↔ Worker (tipe saja).
 *
 * UI → Worker : Command (engine/commands.ts) + pesan kontrol runtime
 *               (visibilityChanged, updateRuntimeSettings). Semua pesan punya cmdId.
 * Worker → UI : commandResult, snapshot (10 Hz), events, saveData, stats.
 */

import type { Command, CommandResult } from '../engine/commands';
import type { SimEvent, Snapshot } from '../engine/snapshot';

export interface RuntimeSettings {
  readonly autoPauseOnHidden: boolean;
  readonly autoResumeOnVisible: boolean;
  readonly maxSpeedLimit: number;
  readonly autoSaveEnabled: boolean;
}

/** Main thread memberi tahu Worker saat tab disembunyikan/ditampilkan lagi. */
export interface VisibilityChangedMessage {
  readonly type: 'visibilityChanged';
  readonly cmdId: string;
  readonly hidden: boolean;
  /** Lama tab tersembunyi (ms nyata) menurut main thread. */
  readonly elapsedMs: number;
}

/** Preferensi runtime (bukan state deterministik): autosave, auto-pause, batas kecepatan. */
export interface UpdateRuntimeSettingsMessage {
  readonly type: 'updateRuntimeSettings';
  readonly cmdId: string;
  readonly settings: Partial<RuntimeSettings>;
}

export type RuntimeMessage = VisibilityChangedMessage | UpdateRuntimeSettingsMessage;

export type UiToWorkerMessage = Command | RuntimeMessage;

// ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
// Worker → UI
// ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━

export interface CommandResultMessage {
  readonly type: 'commandResult';
  readonly result: CommandResult;
}

export interface SnapshotMessage {
  readonly type: 'snapshot';
  readonly snapshot: Snapshot;
}

export interface EventsMessage {
  readonly type: 'events';
  readonly events: ReadonlyArray<SimEvent>;
}

export interface SaveDataMessage {
  readonly type: 'saveData';
  readonly cmdId: string;
  readonly slot: string;
  readonly reason: string | null;
  readonly json: string;
  readonly schemaVersion: number;
}

/** Statistik debug opsional (dikirim paling sering 1× per detik saat mode debug). */
export interface StatsMessage {
  readonly type: 'stats';
  readonly tickMs: number;
  readonly ticksPerSec: number;
  readonly snapshotHz: number;
  readonly memoryHintMb: number | null;
}

export type WorkerToUiMessage =
  | CommandResultMessage
  | SnapshotMessage
  | EventsMessage
  | SaveDataMessage
  | StatsMessage;

export function isUiToWorkerMessage(value: unknown): value is UiToWorkerMessage {
  if (typeof value !== 'object' || value === null) return false;
  const record = value as Record<string, unknown>;
  return typeof record['type'] === 'string' && typeof record['cmdId'] === 'string';
}

export function isWorkerToUiMessage(value: unknown): value is WorkerToUiMessage {
  if (typeof value !== 'object' || value === null) return false;
  const record = value as Record<string, unknown>;
  return typeof record['type'] === 'string';
}
