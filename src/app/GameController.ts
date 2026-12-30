/**
 * GameController.ts — Jembatan Worker ↔ Simpan/Muat ↔ Store ↔ UI.
 *
 * Main thread tidak pernah memodifikasi GameState. Semua perubahan state simulasi
 * dikirim sebagai Command ke Worker; Worker membalas commandResult/snapshot/events/saveData.
 */

import {
  COMMAND_TIMEOUT_MS,
  COMPANY_NAME_DEFAULT,
  MAX_SPEED,
  MIN_SPEED,
  TRACK_ANGLE_STEP_DEG,
  STARTING_REGION_ID,
} from '../engine/balance';
import type { FleetModelId, ProjectPace } from '../engine/balance';
import type {
  Command,
  CommandResult,
  Phase2Command,
  Phase3ACommand,
  Phase3BCommand,
  Phase4ACommand,
  Phase4B2Command,
} from '../engine/commands';
import { createNewGame, type NormalizedNewGameOptions } from '../engine/engine';
import { previewTrackChain, previewTrackPlan, snapEndpointToAngleStep } from '../engine/network';
import type { TrackGeometryPlan, TrackPlanRequest } from '../engine/network';
import type { SimEvent, Snapshot } from '../engine/snapshot';
import type {
  Coord,
  CrossingPolicy,
  DepotKind,
  GameState,
  Propulsion,
  RegionData,
  SandboxOptions,
  SpatialSensorKind,
  StationMode,
  StationPlatformPolicy,
  TrackChainPlan,
  TrainClass,
  TrackChainRequest,
} from '../engine/types';
import type { StationUpgradeId } from '../engine/balance';
import { loadRegion } from '../storage/regionLoader';
import type { LoadedRegion } from '../storage/regionLoader';
import {
  clearSessionActive,
  deleteSave,
  findLatestValidAutosave,
  isIndexedDbAvailable,
  isSessionActive,
  latestValidAutosaveSummary,
  listSaveSummaries,
  loadSlot,
  loadUiSettings,
  markSessionActive,
  recordInstalledVersion,
  rotateAutosave,
  saveToSlot,
  saveUiSettings,
} from '../storage/db';
import type {
  LoadSettingsResult,
  SaveInput,
  SaveSlot,
  SaveSummary,
  SlotLoadResult,
  UiSettings,
} from '../storage/db';
import { getStoreState, useGameStore } from '../store/useGameStore';
import type { AppSettings, SaveSlotInfo } from '../store/useGameStore';
import { formatGameDate, formatRupiah } from '../ui/format';
import { STR } from '../ui/strings.id';
import { isWorkerToUiMessage } from '../worker/protocol';
import type {
  CommandResultMessage,
  RuntimeMessage,
  SaveDataMessage,
  UiToWorkerMessage,
  WorkerToUiMessage,
} from '../worker/protocol';

export type StartGameResult =
  | { readonly ok: true }
  | { readonly ok: false; readonly message: string };

type GlobalWithWorker = typeof globalThis & {
  Worker?: new (url: URL, options?: { type?: 'module' | 'classic'; name?: string }) => Worker;
};

export class GameController {
  private worker: Worker | null = null;
  private cmdSeq = 0;
  private pending = new Map<string, (result: CommandResult) => void>();
  private saveWaiters = new Map<string, (message: SaveDataMessage | null) => void>();

  private playTimeMs = 0;
  private lastSnapshotRealMs: number | null = null;
  private hiddenAtRealMs: number | null = null;
  private autosaveInFlight = false;
  private unloaded = false;

  // ━━━━━━━━━━━━━━━━━━━━━━━━ Inisialisasi ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━

  /** Muat pengaturan, meta, daftar save, dan deteksi crash recovery. */
  async init(): Promise<void> {
    const store = useGameStore.getState();
    const dbAvailable = isIndexedDbAvailable();
    store.setDbAvailable(dbAvailable);

    const loaded: LoadSettingsResult = await loadUiSettings();
    const appSettings: AppSettings = {
      graphicsQuality: loaded.settings.graphicsQuality,
      maxSpeedLimit: loaded.settings.maxSpeedLimit,
      autoSaveEnabled: loaded.storage === 'indexeddb' ? loaded.settings.autoSaveEnabled : false,
      autoPauseOnHidden: loaded.settings.autoPauseOnHidden,
      autoResumeOnVisible: loaded.settings.autoResumeOnVisible,
      language: loaded.settings.language,
    };
    store.setSettings(appSettings);
    if (loaded.warning) {
      store.setStorageWarning(loaded.warning);
      store.pushToast('warning', STR.toastStorageFallback);
    }

    await recordInstalledVersion();
    await this.refreshSaves();

    if (isSessionActive()) {
      const latest = await latestValidAutosaveSummary();
      if (latest) {
        store.setCrashRecovery({ slot: latest.slot, gameDate: latest.record.gameDate });
      } else {
        clearSessionActive();
      }
    }
  }

  private async refreshSaves(): Promise<void> {
    try {
      const summaries = await listSaveSummaries();
      useGameStore.getState().setSaves(summaries.map(toSlotInfo));
      useGameStore.getState().setDbAvailable(true);
    } catch {
      useGameStore.getState().setDbAvailable(false);
      useGameStore.getState().setSaves([]);
    }
  }

  // ━━━━━━━━━━━━━━━━━━━━━━━━ Worker ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━

  private ensureWorker(): Worker {
    if (this.worker) return this.worker;
    if (typeof (globalThis as GlobalWithWorker).Worker === 'undefined') {
      throw new Error('Web Worker tidak didukung browser ini.');
    }
    // Pola literal `new Worker(new URL(...))` wajib agar Vite membundel Worker terpisah.
    const worker = new Worker(new URL('../worker/sim.worker.ts', import.meta.url), {
      type: 'module',
      name: 'nusantara-transit-sim',
    });
    worker.addEventListener('message', (event: MessageEvent<unknown>) => {
      if (isWorkerToUiMessage(event.data)) this.onWorkerMessage(event.data);
    });
    worker.addEventListener('error', (event: ErrorEvent) => {
      useGameStore.getState().pushToast('error', `${STR.toastWorkerError} ${event.message}`);
    });
    this.worker = worker;
    return worker;
  }

  private onWorkerMessage(message: WorkerToUiMessage): void {
    switch (message.type) {
      case 'commandResult': {
        this.resolveCommand(message);
        return;
      }
      case 'saveData': {
        const waiter = this.saveWaiters.get(message.cmdId);
        if (waiter) {
          this.saveWaiters.delete(message.cmdId);
          waiter(message);
        }
        return;
      }
      case 'events': {
        this.handleEvents(message.events);
        return;
      }
      case 'snapshot': {
        this.handleSnapshot(message.snapshot);
        return;
      }
      case 'stats': {
        useGameStore.getState().setDebugStats({
          tickMs: message.tickMs,
          ticksPerSec: message.ticksPerSec,
          snapshotHz: message.snapshotHz,
          fps: 0,
        });
        return;
      }
      default: {
        const exhaustive: never = message;
        void exhaustive;
      }
    }
  }

  private resolveCommand(message: CommandResultMessage): void {
    const waiter = this.pending.get(message.result.cmdId);
    if (!waiter) return;
    this.pending.delete(message.result.cmdId);
    waiter(message.result);
  }

  private handleSnapshot(snapshot: Snapshot): void {
    if (this.lastSnapshotRealMs !== null && !snapshot.paused) {
      const delta = snapshot.timestampRealMs - this.lastSnapshotRealMs;
      if (delta > 0 && delta < 5000) this.playTimeMs += delta;
    }
    this.lastSnapshotRealMs = snapshot.timestampRealMs;
    useGameStore.getState().setSnapshot(snapshot);
  }

  private handleEvents(events: ReadonlyArray<SimEvent>): void {
    const store = useGameStore.getState();
    for (const event of events) {
      switch (event.type) {
        case 'autosaveDue':
          if (store.settings.autoSaveEnabled) void this.performAutosave();
          break;
        case 'autoPaused':
          store.pushToast('info', STR.toastAutoPaused);
          break;
        case 'autoResumed':
          store.pushToast('success', STR.toastAutoResumed);
          break;
        case 'catchUpApplied':
          if (event.caughtUpMs > 0) store.pushToast('info', STR.toastCatchUp);
          break;
        case 'powerOutStarted':
          store.pushToast(
            'warning',
            `${STR.toastPowerOutStarted}${event.faultId}${STR.toastPowerOutCostSuffix}${formatRupiah(event.repairCost)}`,
          );
          break;
        case 'powerOutResolved':
          store.pushToast(
            'info',
            `${STR.toastPowerOutResolved}${event.faultId}${STR.toastPowerOutCostSuffix}${formatRupiah(event.repairCost)}`,
          );
          break;
        case 'monthClose':
        case 'newDay':
          break;
        case 'fleetDelivered':
          store.pushToast('success', `${STR.toastFleetDelivered}${event.name}`);
          break;
        case 'error':
          store.pushToast('error', event.message);
          break;
        default: {
          const exhaustive: never = event;
          void exhaustive;
        }
      }
    }
  }

  private nextCmdId(prefix: string): string {
    this.cmdSeq += 1;
    const cryptoObj = (globalThis as { crypto?: { randomUUID?: () => string } }).crypto;
    if (cryptoObj && typeof cryptoObj.randomUUID === 'function') {
      return `${prefix}-${cryptoObj.randomUUID()}`;
    }
    return `${prefix}-${String(this.cmdSeq)}`;
  }

  private postToWorker(message: UiToWorkerMessage): void {
    const worker = this.ensureWorker();
    worker.postMessage(message);
  }

  /** Kirim Command dan tunggu commandResult (timeout 500 ms). */
  private sendCommand(
    build: (cmdId: string) => Command,
    cmdIdOverride?: string,
  ): Promise<{ cmdId: string; result: CommandResult }> {
    let cmdId = '';
    const id = cmdIdOverride ?? this.nextCmdId('cmd');
    const command = build(id);
    cmdId = command.cmdId;
    return new Promise((resolve) => {
      const timer = globalThis.setTimeout(() => {
        if (!this.pending.has(cmdId)) return;
        this.pending.delete(cmdId);
        const timeoutResult: CommandResult = {
          cmdId,
          ok: false,
          error: STR.toastCommandTimeout,
          code: 'unknown',
        };
        useGameStore.getState().pushToast('error', STR.toastCommandTimeout);
        resolve({ cmdId, result: timeoutResult });
      }, COMMAND_TIMEOUT_MS);
      this.pending.set(cmdId, (result) => {
        globalThis.clearTimeout(timer);
        resolve({ cmdId, result });
      });
      try {
        this.postToWorker(command);
      } catch (error) {
        globalThis.clearTimeout(timer);
        this.pending.delete(cmdId);
        useGameStore.getState().pushToast(
          'error',
          error instanceof Error ? error.message : STR.toastWorkerError,
        );
        resolve({
          cmdId,
          result: { cmdId, ok: false, error: STR.toastWorkerError, code: 'unknown' },
        });
      }
    });
  }

  private sendRuntime(message: RuntimeMessage): Promise<CommandResult> {
    return new Promise((resolve) => {
      const timer = globalThis.setTimeout(() => {
        if (!this.pending.has(message.cmdId)) return;
        this.pending.delete(message.cmdId);
        resolve({ cmdId: message.cmdId, ok: false, error: STR.toastCommandTimeout, code: 'unknown' });
      }, COMMAND_TIMEOUT_MS);
      this.pending.set(message.cmdId, (result) => {
        globalThis.clearTimeout(timer);
        resolve(result);
      });
      try {
        this.postToWorker(message);
      } catch {
        globalThis.clearTimeout(timer);
        this.pending.delete(message.cmdId);
        resolve({ cmdId: message.cmdId, ok: false, error: STR.toastWorkerError, code: 'unknown' });
      }
    });
  }

  // ━━━━━━━━━━━━━━━━━━━━━━━━ Alur permainan ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━

  /** Muat data wilayah R0 (sekali) dan simpan ke store. */
  async loadRegionData(): Promise<LoadedRegion> {
    const store = useGameStore.getState();
    store.setRegionStatus('loading');
    store.setLoadingMessage(STR.loadingRegion);
    try {
      const loaded = await loadRegion(STARTING_REGION_ID);
      store.setRegion(loaded.region, loaded.baseMap);
      store.setRegionStatus('ready');
      store.setLoadingMessage(null);
      if (this.worker) {
        void this.sendCommand((cmdId) => ({
          type: 'regionLoaded',
          cmdId,
          regionId: loaded.region.id,
          regionData: loaded.region,
        }));
      }
      return loaded;
    } catch (error) {
      const message = error instanceof Error ? error.message : STR.toastRegionFailed;
      store.setRegionStatus('error', message);
      store.setLoadingMessage(null);
      throw error;
    }
  }

  /** Mulai permainan baru dari opsi New Game yang sudah dinormalisasi. */
  async startNewGame(options: NormalizedNewGameOptions): Promise<StartGameResult> {
    const store = useGameStore.getState();
    store.setCrashRecovery(null);
    let loaded: LoadedRegion;
    try {
      const existingRegion = store.region;
      const existingBase = store.baseMap;
      if (existingRegion && existingBase) {
        loaded = { region: existingRegion, baseMap: existingBase };
      } else {
        loaded = await this.loadRegionData();
      }
    } catch (error) {
      const message = error instanceof Error ? error.message : STR.toastRegionFailed;
      store.pushToast('error', `${STR.toastRegionFailed} ${message}`);
      return { ok: false, message };
    }

    const state: GameState = createNewGame({
      mode: options.mode,
      difficulty: options.difficulty,
      company: options.company,
      seed: options.seed,
      sandbox: options.sandbox,
    });
    return this.startWithState(state, loaded.region);
  }

  private async startWithState(state: GameState, region: RegionData): Promise<StartGameResult> {
    const store = useGameStore.getState();
    this.resetRuntimeTracking();
    store.setSnapshot(null);
    store.resetGameUi();
    store.setDebugStats(null);

    const cmdId = this.nextCmdId('init');
    const ack = this.sendCommand(() => ({ type: 'init', cmdId, state, regionData: region }));
    const { result } = await ack;
    if (!result.ok) {
      store.pushToast('error', result.error);
      return { ok: false, message: result.error };
    }

    // Terapkan batas kecepatan & preferensi runtime ke Worker.
    await this.pushRuntimeSettings(store.settings);
    markSessionActive();
    store.setScreen('game');
    store.setPanel('none');
    return { ok: true };
  }

  private resetRuntimeTracking(): void {
    this.playTimeMs = 0;
    this.lastSnapshotRealMs = null;
    this.hiddenAtRealMs = null;
    this.autosaveInFlight = false;
  }

  /** Muat save dari slot; bila gagal kembalikan hasil untuk ditangani UI (save tidak dihapus). */
  async continueFromSlot(slot: SaveSlot): Promise<SlotLoadResult> {
    const store = useGameStore.getState();
    const result = await loadSlot(slot);
    if (!result.ok) {
      store.pushToast('error', `${STR.toastLoadFailed} ${result.message}`);
      return result;
    }

    let region = store.region;
    if (!region) {
      try {
        const loaded = await this.loadRegionData();
        region = loaded.region;
      } catch {
        store.pushToast('error', STR.toastRegionFailed);
        return result;
      }
    }

    this.resetRuntimeTracking();
    store.setCrashRecovery(null);
    store.resetGameUi();
    store.setDebugStats(null);

    const cmdId = this.nextCmdId('load');
    const { result: ack } = await this.sendCommand(() => ({
      type: 'loadState',
      cmdId,
      state: result.state,
      regionData: region,
    }));
    if (!ack.ok) {
      store.pushToast('error', ack.error);
      return result;
    }
    await this.pushRuntimeSettings(store.settings);
    markSessionActive();
    store.setScreen('game');
    store.setPanel('none');
    store.pushToast('success', STR.toastLoaded);
    return result;
  }

  /** Pulihkan autosave valid terbaru (auto-1 → auto-2 → auto-3). */
  async recoverLatestAutosave(): Promise<boolean> {
    let dbOk = true;
    let found: { readonly found: true; readonly state: GameState } | { readonly found: false };
    try {
      found = await findLatestValidAutosave();
    } catch {
      dbOk = false;
      found = { found: false };
    }
    if (!dbOk) {
      useGameStore.getState().pushToast('error', STR.saveLoadNoAutosave);
      return false;
    }
    if (!found.found) {
      useGameStore.getState().pushToast('warning', STR.saveLoadNoAutosave);
      return false;
    }
    const state = found.state;
    const store = useGameStore.getState();
    let region = store.region;
    if (!region) {
      try {
        region = (await this.loadRegionData()).region;
      } catch {
        return false;
      }
    }
    this.resetRuntimeTracking();
    store.setCrashRecovery(null);
    store.resetGameUi();
    const cmdId = this.nextCmdId('load');
    const { result: ack } = await this.sendCommand(() => ({
      type: 'loadState',
      cmdId,
      state,
      regionData: region,
    }));
    if (!ack.ok) {
      store.pushToast('error', ack.error);
      return false;
    }
    await this.pushRuntimeSettings(store.settings);
    markSessionActive();
    store.setScreen('game');
    store.setPanel('none');
    store.pushToast('success', STR.toastLinkRestore);
    return true;
  }

  // ━━━━━━━━━━━━━━━━━━━━━━━━ Perintah simulasi ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━

  async setSpeed(speed: number): Promise<void> {
    const limit = Math.min(MAX_SPEED, Math.max(1, getStoreState().settings.maxSpeedLimit));
    const clamped = Math.min(limit, Math.max(MIN_SPEED, speed));
    await this.sendCommand((cmdId) => ({ type: 'setSpeed', cmdId, speed: clamped }));
  }

  async setPaused(paused: boolean, reason?: string): Promise<void> {
    await this.sendCommand((cmdId) =>
      reason === undefined
        ? { type: 'setPaused', cmdId, paused }
        : { type: 'setPaused', cmdId, paused, reason },
    );
  }

  async togglePaused(): Promise<void> {
    const snapshot = getStoreState().snapshot;
    if (!snapshot) return;
    await this.setPaused(!snapshot.paused);
  }

  async updateSandboxOptions(patch: Partial<SandboxOptions>): Promise<void> {
    await this.sendCommand((cmdId) => ({ type: 'updateSandboxOptions', cmdId, patch }));
  }

  /** Ubah tempo proyek & pengiriman (berlaku juga saat game dijeda). */
  async setProjectPace(pace: ProjectPace, rescaleActive: boolean): Promise<void> {
    const { result } = await this.sendCommand((cmdId) => ({
      type: 'setProjectPace',
      cmdId,
      pace,
      rescaleActive,
    }));
    if (!result.ok) useGameStore.getState().pushToast('error', result.error);
  }

  /** Tahap 4B3-FIX — ubah skala kecepatan operasi kereta (langsung aktif walau dijeda). */
  async setTrainTimeScale(scale: 'realistic' | 'medium' | 'fast'): Promise<void> {
    const { result } = await this.sendCommand((cmdId) => ({
      type: 'setTrainTimeScale',
      cmdId,
      scale,
    }));
    if (!result.ok) useGameStore.getState().pushToast('error', result.error);
  }

  // ━━━━━━━━━━━━━━━━━━━━━━━━ Command Tahap 2 ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━

  /** Kirim command Tahap 2; bila gagal tampilkan toast error dan kembalikan hasilnya. */
  private async sendPhase2(build: (cmdId: string) => Phase2Command): Promise<CommandResult> {
    const { result } = await this.sendCommand(build);
    if (!result.ok) useGameStore.getState().pushToast('error', result.error);
    return result;
  }

  /** Pratinjau rencana rel memakai validasi engine yang sama dengan command buildTrack. */
  previewTrack(request: TrackPlanRequest): TrackGeometryPlan | null {
    const store = getStoreState();
    if (!store.snapshot) return null;
    return previewTrackPlan(store.snapshot.state, store.region, request);
  }

  buildTrack(request: TrackPlanRequest): Promise<CommandResult> {
    return this.sendPhase2((cmdId) => ({ type: 'buildTrack', cmdId, request }));
  }

  /** Pratinjau rantai rel multi-titik (validasi sama dengan command buildTrackChain). */
  previewTrackChain(request: TrackChainRequest): TrackChainPlan | null {
    const store = getStoreState();
    if (!store.snapshot) return null;
    return previewTrackChain(store.snapshot.state, store.region, request);
  }

  buildTrackChain(request: TrackChainRequest): Promise<CommandResult> {
    return this.sendPhase2((cmdId) => ({ type: 'buildTrackChain', cmdId, request }));
  }

  /** Kunci sudut 5° opsional untuk ujung bebas rel (dipakai saat toggle aktif). */
  snapTrackCoord(from: Coord, to: Coord, enabled: boolean): Coord {
    if (!enabled) return to;
    return snapEndpointToAngleStep(from, to, TRACK_ANGLE_STEP_DEG);
  }

  upgradeTrack(segmentId: string, closeTrack: boolean, expectedCost?: number): Promise<CommandResult> {
    return this.sendPhase2((cmdId) =>
      expectedCost === undefined
        ? { type: 'upgradeTrack', cmdId, segmentId, closeTrack }
        : { type: 'upgradeTrack', cmdId, segmentId, closeTrack, expectedCost },
    );
  }

  upgradeTrackCorridor(
    segmentId: string,
    closeTrack: boolean,
    expectedCost?: number,
  ): Promise<CommandResult> {
    return this.sendPhase2((cmdId) =>
      expectedCost === undefined
        ? { type: 'upgradeTrackCorridor', cmdId, segmentId, closeTrack }
        : { type: 'upgradeTrackCorridor', cmdId, segmentId, closeTrack, expectedCost },
    );
  }

  demolishTrack(segmentId: string): Promise<CommandResult> {
    return this.sendPhase2((cmdId) => ({ type: 'demolishTrack', cmdId, segmentId }));
  }

  cancelProject(projectId: string): Promise<CommandResult> {
    return this.sendPhase2((cmdId) => ({ type: 'cancelProject', cmdId, projectId }));
  }

  buildStation(
    coord: Coord,
    mode: StationMode,
    name?: string,
    expectedCost?: number,
    tracks?: number,
    insert?: { readonly splitSegmentId: string; readonly alongM: number },
  ): Promise<CommandResult> {
    return this.sendPhase2((cmdId) => ({
      type: 'buildStation',
      cmdId,
      coord,
      mode,
      ...(name !== undefined ? { name } : {}),
      ...(expectedCost !== undefined ? { expectedCost } : {}),
      ...(tracks !== undefined ? { tracks } : {}),
      ...(insert !== undefined
        ? { splitSegmentId: insert.splitSegmentId, alongM: insert.alongM }
        : {}),
    }));
  }

  buildDepot(
    coord: Coord,
    kind: DepotKind,
    name?: string,
    expectedCost?: number,
    tracks?: number,
  ): Promise<CommandResult> {
    return this.sendPhase2((cmdId) => ({
      type: 'buildDepot',
      cmdId,
      coord,
      kind,
      ...(name !== undefined ? { name } : {}),
      ...(expectedCost !== undefined ? { expectedCost } : {}),
      ...(tracks !== undefined ? { tracks } : {}),
    }));
  }

  upgradeStation(
    stationId: string,
    upgradeId: StationUpgradeId,
    expectedCost?: number,
    targetTracks?: number,
  ): Promise<CommandResult> {
    return this.sendPhase2((cmdId) => ({
      type: 'upgradeStation',
      cmdId,
      stationId,
      upgradeId,
      ...(expectedCost !== undefined ? { expectedCost } : {}),
      ...(targetTracks !== undefined ? { targetTracks } : {}),
    }));
  }

  renovateStation(stationId: string, expectedCost?: number): Promise<CommandResult> {
    return this.sendPhase2((cmdId) =>
      expectedCost === undefined
        ? { type: 'renovateStation', cmdId, stationId }
        : { type: 'renovateStation', cmdId, stationId, expectedCost },
    );
  }

  sellStation(stationId: string): Promise<CommandResult> {
    return this.sendPhase2((cmdId) => ({ type: 'sellStation', cmdId, stationId }));
  }

  setStationPolicy(stationId: string, policy: StationPlatformPolicy): Promise<CommandResult> {
    return this.sendPhase2((cmdId) => ({ type: 'setStationPolicy', cmdId, stationId, policy }));
  }

  renameStation(stationId: string, name: string): Promise<CommandResult> {
    return this.sendPhase2((cmdId) => ({ type: 'renameStation', cmdId, stationId, name }));
  }

  upgradeDepot(depotId: string, expectedCost?: number, targetTracks?: number): Promise<CommandResult> {
    return this.sendPhase2((cmdId) => ({
      type: 'upgradeDepot',
      cmdId,
      depotId,
      ...(expectedCost !== undefined ? { expectedCost } : {}),
      ...(targetTracks !== undefined ? { targetTracks } : {}),
    }));
  }

  sellDepot(depotId: string): Promise<CommandResult> {
    return this.sendPhase2((cmdId) => ({ type: 'sellDepot', cmdId, depotId }));
  }

  // ━━━━━━━━━━━━━━━━━━━━━━━━ Command Tahap 4A (armada) ━━━━━━━━━━━━━━━━━━━━━━━━━━━━

  /** Kirim command armada; bila gagal tampilkan toast error dan kembalikan hasilnya. */
  private async sendFleet(build: (cmdId: string) => Phase4ACommand): Promise<CommandResult> {
    const { result } = await this.sendCommand(build as (cmdId: string) => Command);
    if (!result.ok) useGameStore.getState().pushToast('error', result.error);
    return result;
  }

  buyFleetUnit(
    modelId: FleetModelId,
    depotId: string,
    options: {
      readonly name?: string;
      readonly formationCars?: number;
      /** Khusus kategori gerbong: jumlah unit batch (1..16). */
      readonly count?: number;
      readonly expectedCost?: number;
    } = {},
  ): Promise<CommandResult> {
    return this.sendFleet((cmdId) => ({
      type: 'buyFleetUnit',
      cmdId,
      modelId,
      depotId,
      ...(options.name !== undefined ? { name: options.name } : {}),
      ...(options.formationCars !== undefined ? { formationCars: options.formationCars } : {}),
      ...(options.count !== undefined ? { count: options.count } : {}),
      ...(options.expectedCost !== undefined ? { expectedCost: options.expectedCost } : {}),
    }));
  }

  private async sendService(build: (cmdId: string) => Phase4B2Command): Promise<CommandResult> {
    const { result } = await this.sendCommand(build as (cmdId: string) => Command);
    if (!result.ok) useGameStore.getState().pushToast('error', result.error);
    return result;
  }

  createKrlLine(input: {
    readonly depotId: string;
    readonly startStationId: string;
    readonly endStationId: string;
    readonly krlUnitIds: ReadonlyArray<string>;
    readonly name?: string;
  }): Promise<CommandResult> {
    return this.sendService((cmdId) => ({ type: 'createKrlLine', cmdId, ...input }));
  }

  assignKrlToLine(lineId: string, krlUnitIds: ReadonlyArray<string>): Promise<CommandResult> {
    return this.sendService((cmdId) => ({ type: 'assignKrlToLine', cmdId, lineId, krlUnitIds }));
  }

  createAndDispatchKajj(input: {
    readonly coachSetId?: string;
    readonly coachIds?: ReadonlyArray<string>;
    readonly stopStationIds: ReadonlyArray<string>;
    readonly coachDepotId: string;
    readonly name?: string;
  }): Promise<CommandResult> {
    return this.sendService((cmdId) => ({ type: 'createAndDispatchKajj', cmdId, ...input }));
  }

  coupleCoachSet(coachSetId: string, locomotiveId?: string): Promise<CommandResult> {
    return this.sendFleet((cmdId) => ({
      type: 'coupleCoachSet',
      cmdId,
      coachSetId,
      ...(locomotiveId ? { locomotiveId } : {}),
    }));
  }

  cancelShunting(taskId: string): Promise<CommandResult> {
    return this.sendFleet((cmdId) => ({ type: 'cancelShunting', cmdId, taskId }));
  }

  splitCoachSet(coachSetId: string, splitAt: number): Promise<CommandResult> {
    return this.sendFleet((cmdId) => ({ type: 'splitCoachSet', cmdId, coachSetId, splitAt }));
  }

  mergeCoachSets(sourceSetId: string, targetSetId: string): Promise<CommandResult> {
    return this.sendFleet((cmdId) => ({ type: 'mergeCoachSets', cmdId, sourceSetId, targetSetId }));
  }

  recallService(runId: string): Promise<CommandResult> {
    return this.sendService((cmdId) => ({ type: 'recallService', cmdId, runId }));
  }

  deleteService(lineId: string): Promise<CommandResult> {
    return this.sendService((cmdId) => ({ type: 'deleteService', cmdId, lineId }));
  }

  updateServiceName(lineId: string, name: string): Promise<CommandResult> {
    return this.sendService((cmdId) => ({ type: 'updateServiceName', cmdId, lineId, name }));
  }

  sellFleetUnit(unitId: string): Promise<CommandResult> {
    return this.sendFleet((cmdId) => ({ type: 'sellFleetUnit', cmdId, unitId }));
  }

  assignFleetDepot(unitId: string, depotId: string): Promise<CommandResult> {
    return this.sendFleet((cmdId) => ({ type: 'assignFleetDepot', cmdId, unitId, depotId }));
  }

  setDieselCoaches(unitId: string, coachCount: number, expectedCost?: number): Promise<CommandResult> {
    return this.sendFleet((cmdId) => ({
      type: 'setDieselCoaches',
      cmdId,
      unitId,
      coachCount,
      ...(expectedCost !== undefined ? { expectedCost } : {}),
    }));
  }

  sendFleetToMaintenance(unitId: string, expectedCost?: number): Promise<CommandResult> {
    return this.sendFleet((cmdId) => ({
      type: 'sendFleetToMaintenance',
      cmdId,
      unitId,
      ...(expectedCost !== undefined ? { expectedCost } : {}),
    }));
  }

  coupleKirowLocomotive(unitId: string, locomotiveId?: string): Promise<CommandResult> {
    return this.sendFleet((cmdId) => ({
      type: 'coupleKirowLocomotive',
      cmdId,
      unitId,
      ...(locomotiveId !== undefined ? { locomotiveId } : {}),
    }));
  }

  decoupleKirowLocomotive(unitId: string): Promise<CommandResult> {
    return this.sendFleet((cmdId) => ({ type: 'decoupleKirowLocomotive', cmdId, unitId }));
  }

  // ━━ Tahap 4B1-FIX: rangkai & lepas gerbong penumpang terpisah ━━

  coupleCoaches(locomotiveId: string, coachIds: ReadonlyArray<string>): Promise<CommandResult> {
    return this.sendFleet((cmdId) => ({ type: 'coupleCoaches', cmdId, locomotiveId, coachIds }));
  }

  decoupleCoaches(locomotiveId: string, coachIds?: ReadonlyArray<string>): Promise<CommandResult> {
    return this.sendFleet((cmdId) => ({
      type: 'decoupleCoaches',
      cmdId,
      locomotiveId,
      ...(coachIds !== undefined ? { coachIds } : {}),
    }));
  }

  // ━━━━━━━━━━━━━━━━━━━━━━━━ Command Tahap 3A ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━

  /** Kirim command Tahap 3A; bila gagal tampilkan toast error dan kembalikan hasilnya. */
  private async sendPhase3A(build: (cmdId: string) => Phase3ACommand): Promise<CommandResult> {
    const { result } = await this.sendCommand(build as (cmdId: string) => Command);
    if (!result.ok) useGameStore.getState().pushToast('error', result.error);
    return result;
  }

  buildLaa(segmentId: string, expectedCost?: number, autoPlaceGardu = true): Promise<CommandResult> {
    return this.sendPhase3A((cmdId) => ({
      type: 'buildLaa',
      cmdId,
      segmentId,
      autoPlaceGardu,
      ...(expectedCost !== undefined ? { expectedCost } : {}),
    }));
  }

  removeLaa(segmentId: string): Promise<CommandResult> {
    return this.sendPhase3A((cmdId) => ({ type: 'removeLaa', cmdId, segmentId }));
  }

  buildGardu(
    coord: Coord,
    placement: {
      readonly nodeId?: string | null;
      readonly segmentId?: string | null;
      readonly alongM?: number;
      readonly name?: string;
    } = {},
    expectedCost?: number,
  ): Promise<CommandResult> {
    return this.sendPhase3A((cmdId) => ({
      type: 'buildGardu',
      cmdId,
      coord,
      ...(placement.nodeId !== undefined ? { nodeId: placement.nodeId } : {}),
      ...(placement.segmentId !== undefined ? { segmentId: placement.segmentId } : {}),
      ...(placement.alongM !== undefined ? { alongM: placement.alongM } : {}),
      ...(placement.name !== undefined ? { name: placement.name } : {}),
      ...(expectedCost !== undefined ? { expectedCost } : {}),
    }));
  }

  demolishGardu(garduId: string): Promise<CommandResult> {
    return this.sendPhase3A((cmdId) => ({ type: 'demolishGardu', cmdId, garduId }));
  }

  buildSensor(
    segmentId: string,
    kind?: SpatialSensorKind,
    expectedCost?: number,
    name?: string,
  ): Promise<CommandResult> {
    return this.sendPhase3A((cmdId) => ({
      type: 'buildSensor',
      cmdId,
      segmentId,
      ...(kind !== undefined ? { kind } : {}),
      ...(name !== undefined ? { name } : {}),
      ...(expectedCost !== undefined ? { expectedCost } : {}),
    }));
  }

  removeSensor(sensorId: string): Promise<CommandResult> {
    return this.sendPhase3A((cmdId) => ({ type: 'removeSensor', cmdId, sensorId }));
  }

  repairPowerOut(faultId: string): Promise<CommandResult> {
    return this.sendPhase3A((cmdId) => ({ type: 'repairPowerOut', cmdId, faultId }));
  }

  /** Alias eksplisit untuk memperbaiki gangguan listrik (semantik sama dengan repairPowerOut). */
  resolvePowerOut(faultId: string): Promise<CommandResult> {
    return this.sendPhase3A((cmdId) => ({ type: 'resolvePowerOut', cmdId, faultId }));
  }

  // ━━━━━━━━━━━━━━━━━━━━━━━━ Pengaturan & runtime ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━

  // ━━━━━━━━━━━━━━━━━━━━━━━━ Command Tahap 3B (uji ringan Sandbox) ━━━━━━━━━━━━━━━━

  /** Kirim command Tahap 3B; bila gagal tampilkan toast error dan kembalikan hasilnya. */
  private async sendPhase3B(build: (cmdId: string) => Phase3BCommand): Promise<CommandResult> {
    const { result } = await this.sendCommand(build as (cmdId: string) => Command);
    if (!result.ok) useGameStore.getState().pushToast('error', result.error);
    return result;
  }

  /** Spawn kereta uji ringan (khusus Sandbox/debug) pada segmen tertentu. */
  spawnProbeTrain(params: {
    readonly segmentId?: string;
    readonly blockId?: string;
    readonly direction?: 'fwd' | 'bwd';
    readonly propulsion?: Propulsion;
    readonly name?: string;
    readonly offsetM?: number;
  }): Promise<CommandResult> {
    return this.sendPhase3B((cmdId) => ({
      type: 'spawnProbeTrain',
      cmdId,
      ...(params.segmentId !== undefined ? { segmentId: params.segmentId } : {}),
      ...(params.blockId !== undefined ? { blockId: params.blockId } : {}),
      ...(params.direction !== undefined ? { direction: params.direction } : {}),
      ...(params.propulsion !== undefined ? { propulsion: params.propulsion } : {}),
      ...(params.name !== undefined ? { name: params.name } : {}),
      ...(params.offsetM !== undefined ? { offsetM: params.offsetM } : {}),
    }));
  }

  removeProbeTrain(probeId: string): Promise<CommandResult> {
    return this.sendPhase3B((cmdId) => ({ type: 'removeProbeTrain', cmdId, probeId }));
  }

  clearProbeTrains(): Promise<CommandResult> {
    return this.sendPhase3B((cmdId) => ({ type: 'clearProbeTrains', cmdId }));
  }

  setSignalPriority(priorityOrder: ReadonlyArray<TrainClass>): Promise<CommandResult> {
    return this.sendPhase3B((cmdId) => ({ type: 'setSignalPriority', cmdId, priorityOrder }));
  }

  setCrossingPolicy(policy: CrossingPolicy): Promise<CommandResult> {
    return this.sendPhase3B((cmdId) => ({ type: 'setCrossingPolicy', cmdId, policy }));
  }

  setMinHeadway(minHeadwaySec: number): Promise<CommandResult> {
    return this.sendPhase3B((cmdId) => ({ type: 'setMinHeadway', cmdId, minHeadwaySec }));
  }

  triggerTestSignalDegraded(segmentId: string, durationTicks?: number): Promise<CommandResult> {
    return this.sendPhase3B((cmdId) =>
      durationTicks === undefined
        ? { type: 'triggerTestSignalDegraded', cmdId, segmentId }
        : { type: 'triggerTestSignalDegraded', cmdId, segmentId, durationTicks },
    );
  }

  clearTestSignalDegraded(): Promise<CommandResult> {
    return this.sendPhase3B((cmdId) => ({ type: 'clearTestSignalDegraded', cmdId }));
  }

  triggerTestPowerOut(segmentId: string, durationTicks?: number): Promise<CommandResult> {
    return this.sendPhase3A((cmdId) =>
      durationTicks === undefined
        ? { type: 'triggerTestPowerOut', cmdId, segmentId }
        : { type: 'triggerTestPowerOut', cmdId, segmentId, durationTicks },
    );
  }

  clearTestPowerOut(segmentId?: string): Promise<CommandResult> {
    return this.sendPhase3A((cmdId) =>
      segmentId === undefined
        ? { type: 'clearTestPowerOut', cmdId }
        : { type: 'clearTestPowerOut', cmdId, segmentId },
    );
  }

  private async pushRuntimeSettings(settings: AppSettings): Promise<void> {
    if (!this.worker) return;
    await this.sendRuntime({
      type: 'updateRuntimeSettings',
      cmdId: this.nextCmdId('rt'),
      settings: {
        autoPauseOnHidden: settings.autoPauseOnHidden,
        autoResumeOnVisible: settings.autoResumeOnVisible,
        maxSpeedLimit: settings.maxSpeedLimit,
        autoSaveEnabled: settings.autoSaveEnabled,
      },
    });
  }

  async updateSettings(patch: Partial<AppSettings>): Promise<void> {
    const store = useGameStore.getState();
    const next: AppSettings = { ...store.settings, ...patch };
    store.setSettings(next);
    const uiSettings: UiSettings = {
      graphicsQuality: next.graphicsQuality,
      maxSpeedLimit: Math.min(MAX_SPEED, Math.max(1, Math.round(next.maxSpeedLimit))),
      autoSaveEnabled: next.autoSaveEnabled,
      autoPauseOnHidden: next.autoPauseOnHidden,
      autoResumeOnVisible: next.autoResumeOnVisible,
      language: 'id-ID',
    };
    const persisted = await saveUiSettings(uiSettings);
    if (persisted.fallbackUsed) {
      store.setStorageWarning(STR.settingsStorageWarning);
      store.pushToast('warning', STR.settingsStorageWarning);
    }
    await this.pushRuntimeSettings(next);
    if (this.worker) {
      // Terapkan ulang batas kecepatan pada kecepatan berjalan.
      const snapshot = getStoreState().snapshot;
      if (snapshot && snapshot.speed > next.maxSpeedLimit) await this.setSpeed(next.maxSpeedLimit);
    }
    store.pushToast('success', STR.settingsSaved);
  }

  // ━━━━━━━━━━━━━━━━━━━━━━━━ Tab hidden ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━

  onVisibilityChanged(hidden: boolean): void {
    if (!this.worker) return;
    const settings = getStoreState().settings;
    if (hidden) {
      this.hiddenAtRealMs = Date.now();
      void this.sendRuntime({ type: 'visibilityChanged', cmdId: this.nextCmdId('vis'), hidden: true, elapsedMs: 0 });
      return;
    }
    const elapsed = this.hiddenAtRealMs === null ? 0 : Math.max(0, Date.now() - this.hiddenAtRealMs);
    this.hiddenAtRealMs = null;
    void this.sendRuntime({
      type: 'visibilityChanged',
      cmdId: this.nextCmdId('vis'),
      hidden: false,
      elapsedMs: elapsed,
    }).then(() => {
      const snapshot = getStoreState().snapshot;
      if (snapshot?.paused && settings.autoPauseOnHidden && !settings.autoResumeOnVisible) {
        getStoreState().pushToast('info', STR.toastPausedHiddenNoResume);
      }
    });
  }

  // ━━━━━━━━━━━━━━━━━━━━━━━━ Simpan / Autosave ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━

  private playTimeSec(): number {
    return Math.floor(this.playTimeMs / 1000);
  }

  private async requestSaveData(
    slot: SaveSlot,
  ): Promise<{ data: SaveDataMessage | null; error?: string }> {
    const cmdId = this.nextCmdId('save');
    const dataPromise = new Promise<SaveDataMessage | null>((resolve) => {
      const timer = globalThis.setTimeout(() => {
        if (this.saveWaiters.delete(cmdId)) resolve(null);
      }, COMMAND_TIMEOUT_MS + 200);
      this.saveWaiters.set(cmdId, (message) => {
        globalThis.clearTimeout(timer);
        resolve(message);
      });
    });
    const { result } = await this.sendCommand(
      (id) => ({
        type: 'requestSave',
        cmdId: id,
        slot,
        reason: slot === 'quick' ? 'quick' : slot.startsWith('auto') ? 'autosave' : 'manual',
        playTimeSec: this.playTimeSec(),
      }),
      cmdId,
    );
    if (!result.ok) {
      this.saveWaiters.delete(cmdId);
      return { data: null, error: result.error ?? 'requestSave gagal.' };
    }
    const data = await dataPromise;
    if (!data) return { data: null, error: 'saveData: timeout menunggu Worker.' };
    return { data };
  }

  private buildSaveInput(slot: SaveSlot, data: SaveDataMessage, index: number): Omit<SaveInput, 'slot' | 'kind'> {
    const snapshot = getStoreState().snapshot;
    const state = snapshot?.state;
    const nowMs = Date.now();
    const name =
      slot === 'quick'
        ? 'Quick Save'
        : slot.startsWith('auto')
          ? `Autosave ${slot.slice(-1)}`
          : `Slot ${index}`;
    return {
      name,
      json: data.json,
      gameDate: state ? formatGameDate(state.time) : '-',
      mode: state?.meta.mode ?? 'Normal',
      difficulty: state?.meta.difficulty ?? 'Normal',
      playTimeSec: this.playTimeSec(),
      schemaVersion: data.schemaVersion,
      nowMs,
    };
  }

  private async writeSave(
    slot: SaveSlot,
    data: SaveDataMessage,
  ): Promise<{ ok: boolean; message?: string }> {
    const kind: 'auto' | 'manual' | 'quick' = slot === 'quick' ? 'quick' : slot.startsWith('auto') ? 'auto' : 'manual';
    const index = /^slot-(\d+)$/.exec(slot)?.[1] ?? '0';
    const base = this.buildSaveInput(slot, data, Number(index));
    try {
      if (kind === 'auto') {
        await rotateAutosave(base);
      } else {
        await saveToSlot({ ...base, slot, kind });
      }
      const nowMs = Date.now();
      useGameStore.getState().setLastSavedAt(nowMs);
      await this.refreshSaves();
      return { ok: true };
    } catch (error) {
      const message = error instanceof Error ? `${error.name}: ${error.message}` : String(error);
      const store = useGameStore.getState();
      store.pushToast('error', `${STR.toastSaveFailed} ${message}`);
      if (import.meta.env.DEV) {
        console.error('[save] writeSave gagal:', error);
      }
      if (!isIndexedDbAvailable()) {
        store.setDbAvailable(false);
        store.setStorageWarning(STR.settingsStorageWarning);
        store.pushToast('warning', STR.toastStorageFallback);
      }
      return { ok: false, message };
    }
  }

  /** Simpan manual ke slot-1..6 atau quick. */
  async saveManual(slot: SaveSlot): Promise<{ ok: boolean; message?: string }> {
    if (!this.worker || !getStoreState().snapshot) {
      useGameStore.getState().pushToast('warning', STR.saveLoadNotInGame);
      return { ok: false, message: STR.saveLoadNotInGame };
    }
    const requested = await this.requestSaveData(slot);
    if (!requested.data) {
      const message = requested.error ?? 'saveData tidak diterima dari Worker.';
      useGameStore.getState().pushToast('error', `${STR.toastSaveFailed} ${message}`);
      return { ok: false, message };
    }
    const written = await this.writeSave(slot, requested.data);
    if (written.ok) {
      useGameStore.getState().pushToast('success', slot === 'quick' ? STR.toastQuickSaved : STR.toastSaved);
    }
    return written;
  }

  async quickSave(): Promise<boolean> {
    const result = await this.saveManual('quick');
    return result.ok;
  }

  private async performAutosave(): Promise<void> {
    if (this.autosaveInFlight || !this.worker || !getStoreState().settings.autoSaveEnabled) return;
    this.autosaveInFlight = true;
    try {
      const requested = await this.requestSaveData('auto-1');
      if (!requested.data) return;
      const written = await this.writeSave('auto-1', requested.data);
      if (written.ok) useGameStore.getState().pushToast('success', STR.toastAutosaved);
    } finally {
      this.autosaveInFlight = false;
    }
  }

  async removeSave(slot: SaveSlot): Promise<void> {
    try {
      await deleteSave(slot);
      await this.refreshSaves();
    } catch {
      useGameStore.getState().pushToast('error', STR.toastSaveFailed);
    }
  }

  async reloadSaves(): Promise<void> {
    await this.refreshSaves();
  }

  // ━━━━━━━━━━━━━━━━━━━━━━━━ Keluar ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━

  /** Keluar normal ke Main Menu: hentikan Worker dan hapus penanda sesi. */
  exitToMenu(showToast = true): void {
    if (this.worker) {
      this.worker.terminate();
      this.worker = null;
    }
    this.pending.clear();
    this.saveWaiters.clear();
    this.resetRuntimeTracking();
    clearSessionActive();
    const store = useGameStore.getState();
    store.setSnapshot(null);
    store.resetGameUi();
    store.setDebugStats(null);
    store.setDebugMode(false);
    store.setSpikeEnabled(false);
    store.setScreen('main-menu');
    store.setPanel('none');
    if (showToast) store.pushToast('info', STR.toastExited);
    void this.refreshSaves();
  }

  /** Dipanggil pada beforeunload normal: sesi ditutup bersih → bukan crash. */
  onNormalUnload(): void {
    if (this.unloaded) return;
    this.unloaded = true;
    clearSessionActive();
  }

  isWorkerRunning(): boolean {
    return this.worker !== null;
  }
}

function toSlotInfo(summary: SaveSummary): SaveSlotInfo {
  return {
    slot: summary.slot,
    kind: summary.kind,
    name: summary.name,
    createdAt: summary.createdAt,
    updatedAt: summary.updatedAt,
    gameDate: summary.gameDate,
    mode: summary.mode,
    difficulty: summary.difficulty,
    playTimeSec: summary.playTimeSec,
    schemaVersion: summary.schemaVersion,
    checksum: summary.checksum,
    sizeBytes: summary.sizeBytes,
    compressed: summary.compressed,
  };
}

export const DEFAULT_COMPANY_NAME = COMPANY_NAME_DEFAULT;
