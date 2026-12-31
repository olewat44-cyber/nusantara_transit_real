/**
 * simHost.ts — Inti loop simulasi Worker, terpisah dari `self`/postMessage agar dapat diuji.
 *
 * Loop waktu tetap: timer 33 ms → dt nyata di-clamp 250 ms → akumulator permainan
 * (150 dtk permainan per dtk nyata @1× = 25 tick/dtk) → tick 6 dtk → maksimal 64 tick per langkah.
 * Snapshot dikirim maksimal 10 Hz saat berjalan; saat dijeda hanya bila state berubah.
 */

import { clampSpeed, applyCatchUp, catchUpMs, createLoopState, stepLoop } from '../engine/time/clock';
import type { LoopState } from '../engine/time/clock';
import {
  DEFAULT_SPEED,
  MIN_SPEED,
  SAVE_SCHEMA_VERSION,
  SNAPSHOT_INTERVAL_MS,
  WORKER_TICK_INTERVAL_MS,
} from '../engine/balance';
import { applyCommand, buildSnapshot, tick } from '../engine/engine';
import { computeAllSignalAspects } from '../engine/signaling/aspects';
import { serializeState, withPlayTime } from '../engine/save/serialize';
import type { SimEvent } from '../engine/snapshot';
import type { GameState, RegionData } from '../engine/types';
import type {
  Command,
  CommandErrorCode,
  CommandResult,
} from '../engine/commands';
import type {
  RuntimeSettings,
  UiToWorkerMessage,
  WorkerToUiMessage,
} from './protocol';

export interface SimHostDeps {
  /** Jam nyata (ms). Di Worker: performance.now; di tes: jam palsu. */
  readonly now: () => number;
  /** Kirim pesan ke main thread. */
  readonly post: (message: WorkerToUiMessage) => void;
}

const DEFAULT_RUNTIME_SETTINGS: RuntimeSettings = {
  autoPauseOnHidden: true,
  autoResumeOnVisible: false,
  maxSpeedLimit: 8,
  autoSaveEnabled: true,
};

const ROLLING_WINDOW = 40;

export class SimHost {
  private state: GameState | null = null;
  private regionData: RegionData | null = null;
  private loop: LoopState = createLoopState();
  private paused = true;
  private speed = DEFAULT_SPEED;
  private settings: RuntimeSettings = DEFAULT_RUNTIME_SETTINGS;

  private lastNowMs: number | null = null;
  private lastSnapshotMs = -Infinity;
  private hiddenAtMs: number | null = null;
  private pausedByHidden = false;

  private tickDurationsMs: number[] = [];
  private lastTickMs = 0;
  private lastTicksPerSec = 0;
  private tickWindowStartMs = 0;
  private tickWindowCount = 0;
  private snapshotTimesMs: number[] = [];
  private lastStatsMs = -Infinity;

  constructor(private readonly deps: SimHostDeps) {}

  // ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━ Pesan masuk ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━

  handleMessage(message: UiToWorkerMessage): void {
    try {
      switch (message.type) {
        case 'init':
          this.onInit(message.state, message.regionData, message.cmdId);
          return;
        case 'loadState':
          this.onLoadState(message.state, message.cmdId, message.regionData);
          return;
        case 'regionLoaded':
          this.regionData = message.regionData;
          this.ok(message.cmdId);
          return;
        case 'requestSave':
          this.onRequestSave(message.cmdId, message.slot, message.reason ?? null, message.playTimeSec);
          return;
        case 'setSpeed':
          this.onSetSpeed(message);
          return;
        case 'setPaused':
          this.onSetPaused(message);
          return;
        case 'updateSandboxOptions':
        case 'setProjectPace':
        case 'setTrainTimeScale':
        case 'buildTrack':
        case 'buildTrackChain':
        case 'upgradeTrack':
        case 'upgradeTrackCorridor':
        case 'demolishTrack':
        case 'cancelProject':
        case 'buildStation':
        case 'buildDepot':
        case 'upgradeStation':
        case 'renovateStation':
        case 'sellStation':
        case 'setStationPolicy':
        case 'upgradeDepot':
        case 'sellDepot':
        case 'renameStation':
        case 'buildLaa':
        case 'removeLaa':
        case 'buildGardu':
        case 'demolishGardu':
        case 'buildSensor':
        case 'removeSensor':
        case 'repairPowerOut':
        case 'resolvePowerOut':
        case 'triggerTestPowerOut':
        case 'clearTestPowerOut':
        case 'setSignalPriority':
        case 'setCrossingPolicy':
        case 'setMinHeadway':
        case 'spawnProbeTrain':
        case 'removeProbeTrain':
        case 'clearProbeTrains':
        case 'triggerTestSignalDegraded':
        case 'clearTestSignalDegraded':
        case 'buyFleetUnit':
        case 'sellFleetUnit':
        case 'assignFleetDepot':
        case 'setDieselCoaches':
        case 'sendFleetToMaintenance':
        case 'coupleKirowLocomotive':
        case 'decoupleKirowLocomotive':
        case 'coupleCoaches':
        case 'decoupleCoaches':
        case 'coupleCoachSet':
        case 'cancelShunting':
        case 'splitCoachSet':
        case 'mergeCoachSets':
        case 'createKrlLine':
        case 'assignKrlToLine':
        case 'createAndDispatchKajj':
        case 'recallService':
        case 'stopService':
        case 'deleteService':
        case 'updateServiceName':
          this.onEngineCommand(message);
          return;
        case 'updateRuntimeSettings':
          this.onRuntimeSettings(message.cmdId, message.settings);
          return;
        case 'visibilityChanged':
          this.onVisibilityChanged(message.cmdId, message.hidden, message.elapsedMs);
          return;
        default: {
          const unknownCommand = message as { type?: unknown; cmdId?: string };
          this.err(unknownCommand.cmdId ?? 'unknown', `Pesan tidak dikenal: ${String(unknownCommand.type)}`, 'invalid-command');
        }
      }
    } catch (error) {
      const fallbackCmdId = 'cmdId' in message ? message.cmdId : 'unknown';
      this.err(fallbackCmdId, error instanceof Error ? error.message : 'Kesalahan Worker.', 'unknown');
    }
  }

  private onInit(state: GameState, regionData: RegionData | null, cmdId: string): void {
    this.state = state;
    this.regionData = regionData;
    this.loop = createLoopState();
    this.paused = false;
    this.pausedByHidden = false;
    this.hiddenAtMs = null;
    this.lastNowMs = this.deps.now();
    this.tickWindowStartMs = this.lastNowMs;
    this.tickWindowCount = 0;
    this.tickDurationsMs = [];
    this.ok(cmdId);
    this.postSnapshot(true);
  }

  private onLoadState(state: GameState, cmdId: string, regionData?: RegionData | null): void {
    this.state = state;
    if (regionData !== undefined) this.regionData = regionData;
    this.loop = createLoopState();
    this.pausedByHidden = false;
    this.hiddenAtMs = null;
    this.lastNowMs = this.deps.now();
    this.ok(cmdId);
    this.postSnapshot(true);
  }

  private onEngineCommand(command: Command): void {
    if (!this.state) {
      this.err(command.cmdId, 'Simulasi belum diinisialisasi.', 'not-initialized');
      return;
    }
    const applied = applyCommand(this.state, command, this.regionData);
    if (!applied.result.ok) {
      this.deps.post({ type: 'commandResult', result: applied.result });
      return;
    }
    const stateChanged = applied.state !== this.state;
    this.state = applied.state;
    if (applied.runtimePatch?.paused !== undefined) {
      this.setPausedInternal(applied.runtimePatch.paused);
    }
    if (applied.runtimePatch?.speed !== undefined) {
      this.setSpeedInternal(applied.runtimePatch.speed);
    }
    this.ok(command.cmdId);
    if (stateChanged) this.postSnapshot(true);
  }

  private onSetSpeed(command: Extract<Command, { type: 'setSpeed' }>): void {
    if (!this.state) {
      this.err(command.cmdId, 'Simulasi belum diinisialisasi.', 'not-initialized');
      return;
    }
    const applied = applyCommand(this.state, command);
    if (!applied.result.ok) {
      this.deps.post({ type: 'commandResult', result: applied.result });
      return;
    }
    if (applied.runtimePatch?.speed !== undefined) {
      this.setSpeedInternal(applied.runtimePatch.speed);
    }
    // Kecepatan hanya berlaku mulai langkah berikutnya (di antara tick).
    this.ok(command.cmdId);
    this.postSnapshot(true);
  }

  private onSetPaused(command: Extract<Command, { type: 'setPaused' }>): void {
    if (!this.state) {
      this.err(command.cmdId, 'Simulasi belum diinisialisasi.', 'not-initialized');
      return;
    }
    this.setPausedInternal(command.paused);
    if (!command.paused && command.reason !== 'auto-resume') this.pausedByHidden = false;
    this.ok(command.cmdId);
    this.postSnapshot(true);
  }

  private onRuntimeSettings(cmdId: string, patch: Partial<RuntimeSettings>): void {
    this.settings = { ...this.settings, ...patch };
    this.setSpeedInternal(this.speed);
    this.ok(cmdId);
  }

  private onVisibilityChanged(cmdId: string, hidden: boolean, elapsedMs: number): void {
    const nowMs = this.deps.now();
    this.lastNowMs = nowMs;
    if (hidden) {
      this.hiddenAtMs = nowMs;
      this.tickWindowStartMs = nowMs;
      this.tickWindowCount = 0;
      if (this.settings.autoPauseOnHidden && !this.paused) {
        this.paused = true;
        this.pausedByHidden = true;
        this.emit([{ type: 'autoPaused', reason: 'tab-hidden' }]);
      }
      this.postSnapshot(true);
      this.ok(cmdId);
      return;
    }

    const hiddenElapsed =
      Number.isFinite(elapsedMs) && elapsedMs >= 0
        ? elapsedMs
        : this.hiddenAtMs !== null
          ? nowMs - this.hiddenAtMs
          : 0;
    this.hiddenAtMs = null;
    const events: SimEvent[] = [];

    if (this.pausedByHidden) {
      if (this.settings.autoResumeOnVisible) {
        this.paused = false;
        this.pausedByHidden = false;
        events.push({ type: 'autoResumed' });
      }
    }

    if (!this.paused) {
      const budget = catchUpMs(hiddenElapsed);
      if (budget > 0) {
        this.loop = applyCatchUp(this.loop, hiddenElapsed, this.speed);
        events.push({ type: 'catchUpApplied', caughtUpMs: budget, ticks: 0 });
      }
    }

    if (events.length > 0) this.emit(events);
    this.ok(cmdId);
    this.postSnapshot(true);
  }

  private onRequestSave(
    cmdId: string,
    slot: string,
    reason: string | null,
    playTimeSec: number | undefined,
  ): void {
    if (!this.state) {
      this.err(cmdId, 'Simulasi belum diinisialisasi.', 'not-initialized');
      return;
    }
    const stateForSave =
      playTimeSec !== undefined ? withPlayTime(this.state, playTimeSec) : this.state;
    const json = serializeState(stateForSave);
    this.deps.post({
      type: 'saveData',
      cmdId,
      slot,
      reason,
      json,
      schemaVersion: SAVE_SCHEMA_VERSION,
    });
    this.ok(cmdId);
  }

  private setPausedInternal(paused: boolean): void {
    if (this.paused === paused) return;
    this.paused = paused;
    if (!paused) {
      // Tahap 4B3: reset jam & akumulator agar tidak ada lonjakan dt saat Jeda → Lanjut.
      this.loop = createLoopState();
      this.lastNowMs = this.deps.now();
    }
  }

  private setSpeedInternal(requested: number): void {
    const limit = Math.min(8, Math.max(MIN_SPEED, this.settings.maxSpeedLimit));
    this.speed = Math.min(limit, clampSpeed(requested));
  }

  // ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━ Loop (dipanggil timer 33 ms) ━━━━━━━━━━━━━━━━━━━━━━━━━

  step(): void {
    const nowMs = this.deps.now();
    if (this.lastNowMs === null) {
      this.lastNowMs = nowMs;
      this.tickWindowStartMs = nowMs;
      return;
    }
    const dtRealMs = Math.min(Math.max(0, nowMs - this.lastNowMs), 100);
    this.lastNowMs = nowMs;

    if (!this.state) return;

    let dirty = false;
    if (!this.paused) {
      const result = stepLoop(this.loop, dtRealMs, this.speed);
      this.loop = result.loop;
      if (result.ticks > 0) {
        const sigBefore = signalAspectSignature(this.state);
        const events: SimEvent[] = [];
        const faultStatus = new Map(this.state.faults.map((fault) => [fault.id, fault.status]));
        const priorFleetStatus = new Map(
          Object.values(this.state.fleet.units).map((unit) => [unit.id, unit.status]),
        );
        const tickStartedMs = nowMs;
        for (let i = 0; i < result.ticks; i += 1) {
          const tickStart = this.deps.now();
          const ticked = tick(this.state);
          this.state = ticked.state;
          const time = this.state.time;
          for (const unit of Object.values(this.state.fleet.units)) {
            const prior = priorFleetStatus.get(unit.id);
            if (prior === 'delivering' && unit.status === 'idle') {
              events.push({ type: 'fleetDelivered', tick: time.totalTick, unitId: unit.id, name: unit.name });
            }
            priorFleetStatus.set(unit.id, unit.status);
          }
          for (const fault of this.state.faults) {
            const previous = faultStatus.get(fault.id);
            if (fault.status === 'active' && previous !== 'active') {
              events.push({
                type: 'powerOutStarted',
                tick: time.totalTick,
                faultId: fault.id,
                segmentId: fault.segmentId,
                repairCost: fault.repairCost,
                durationTicks: fault.durationTicks,
                sensorAssisted: fault.sensorAssisted,
              });
            } else if (fault.status === 'resolved' && previous === 'active') {
              events.push({
                type: 'powerOutResolved',
                tick: time.totalTick,
                faultId: fault.id,
                segmentId: fault.segmentId,
                repairCost: fault.repairCost,
              });
            }
            faultStatus.set(fault.id, fault.status);
          }
          if (time.isMonthClose) {
            events.push({ type: 'monthClose', tick: time.totalTick, monthIndex: time.monthIndex });
          }
          if (time.isNewDay) {
            events.push({ type: 'newDay', tick: time.totalTick, dayIndex: time.dayIndex });
          }
          if (this.state.autosaveRequested) {
            events.push({
              type: 'autosaveDue',
              tick: time.totalTick,
              reason: time.isMonthClose ? 'month-close' : 'biweekly',
            });
          }
          const duration = this.deps.now() - tickStart;
          this.tickDurationsMs.push(duration);
          if (this.tickDurationsMs.length > ROLLING_WINDOW) this.tickDurationsMs.shift();
        }
        const consumed = this.deps.now() - tickStartedMs;
        this.lastTickMs = this.tickDurationsMs.length > 0 ? average(this.tickDurationsMs) : 0;
        void consumed;

        this.tickWindowCount += result.ticks;
        const windowMs = nowMs - this.tickWindowStartMs;
        if (windowMs >= 1000) {
          this.lastTicksPerSec = (this.tickWindowCount / windowMs) * 1000;
          this.tickWindowStartMs = nowMs;
          this.tickWindowCount = 0;
        }

        if (events.length > 0) this.emit(events);
        dirty = true;
        // 4B3-FIX4: perubahan aspek sinyal langsung dikirim (bypass throttle 10 Hz).
        if (signalAspectSignature(this.state) !== sigBefore) {
          this.postSnapshot(true);
        }
      }
    }

    if (dirty && nowMs - this.lastSnapshotMs >= this.snapshotIntervalMs()) {
      this.postSnapshot(false);
    }

    if (dirty && nowMs - this.lastStatsMs >= 1000) {
      this.lastStatsMs = nowMs;
      this.deps.post({
        type: 'stats',
        tickMs: round3(this.lastTickMs),
        ticksPerSec: round3(this.lastTicksPerSec),
        snapshotHz: this.computeSnapshotHz(nowMs),
        memoryHintMb: memoryHintMb(),
      });
    }
  }

  // ━━━━━━━━━━━━━━━━━━━━━━━━ Bantuan ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━

  private ok(cmdId: string): void {
    this.deps.post({ type: 'commandResult', result: { cmdId, ok: true } });
  }

  private err(
    cmdId: string,
    error: string,
    code: 'not-initialized' | 'invalid-command' | 'save-not-available' | 'unknown' | CommandErrorCode,
  ): void {
    const result: CommandResult = { cmdId, ok: false, error, code };
    this.deps.post({ type: 'commandResult', result });
  }

  private emit(events: ReadonlyArray<SimEvent>): void {
    this.deps.post({ type: 'events', events });
  }

  /**
   * Interval snapshot adaptif: 10 Hz pada 1x, lebih hemat CPU pada 2x/4x/8x
   * (4x/8x → ~180 ms ≈ 5-6 Hz) agar main thread tidak dibanjiri rebuild GeoJSON/DOM.
   */
  private snapshotIntervalMs(): number {
    if (this.speed >= 4) return Math.round(SNAPSHOT_INTERVAL_MS * 1.8);
    if (this.speed >= 2) return Math.round(SNAPSHOT_INTERVAL_MS * 1.3);
    return SNAPSHOT_INTERVAL_MS;
  }

  private postSnapshot(force: boolean): void {
    if (!this.state) return;
    const nowMs = this.deps.now();
    if (!force && nowMs - this.lastSnapshotMs < this.snapshotIntervalMs()) return;
    const snapshot = buildSnapshot(this.state, {
      paused: this.paused,
      speed: this.speed,
      tickMs: round3(this.lastTickMs),
      ticksPerSec: round3(this.lastTicksPerSec),
      timestampRealMs: nowMs,
    });
    this.lastSnapshotMs = nowMs;
    this.snapshotTimesMs.push(nowMs);
    if (this.snapshotTimesMs.length > ROLLING_WINDOW) this.snapshotTimesMs.shift();
    this.deps.post({ type: 'snapshot', snapshot });
  }

  private computeSnapshotHz(nowMs: number): number {
    const windowMs = WORKER_TICK_INTERVAL_MS * 30;
    const recent = this.snapshotTimesMs.filter((t) => nowMs - t <= windowMs);
    if (recent.length < 2) return 0;
    const first = recent[0];
    const last = recent[recent.length - 1];
    if (first === undefined || last === undefined || last <= first) return 0;
    return round3(((recent.length - 1) / (last - first)) * 1000);
  }

  // ━━━━━━━━━━━━━━━━━━━━━━━━ Akses baca untuk diagnosa / tes ━━━━━━━━━━━━━━━━━━━━━━━━━

  getState(): GameState | null {
    return this.state;
  }

  getRegionData(): RegionData | null {
    return this.regionData;
  }

  getLoop(): LoopState {
    return this.loop;
  }

  isPaused(): boolean {
    return this.paused;
  }

  isPausedByHidden(): boolean {
    return this.pausedByHidden;
  }

  getSpeed(): number {
    return this.speed;
  }
}

/** Sidik aspek seluruh sinyal — deteksi perubahan aspek pada satu tick. */
function signalAspectSignature(state: GameState): string {
  const detail = computeAllSignalAspects(state, { inferOwnRoute: true });
  let out = '';
  for (const id of Object.keys(detail).sort()) out += detail[id]?.aspect.charAt(0) ?? '?';
  return out;
}

function average(values: ReadonlyArray<number>): number {
  if (values.length === 0) return 0;
  let sum = 0;
  for (const value of values) sum += value;
  return sum / values.length;
}

function round3(value: number): number {
  return Math.round(value * 1000) / 1000;
}

interface PerformanceMemory {
  readonly usedJSHeapSize?: number;
}

function memoryHintMb(): number | null {
  const perf = (globalThis as { performance?: { memory?: PerformanceMemory } }).performance;
  const bytes = perf?.memory?.usedJSHeapSize;
  if (typeof bytes !== 'number' || !Number.isFinite(bytes)) return null;
  return Math.round((bytes / (1024 * 1024)) * 10) / 10;
}
