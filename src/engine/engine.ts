/**
 * engine.ts — Fasade simulasi: createNewGame(), applyCommand(), tick(), buildSnapshot().
 *
 * Simulasi murni (pure TS): tanpa DOM, window, fetch, React, Zustand, maplibre-gl, three.
 * Satu-satunya sumber waktu adalah state.time.totalTick; keacakan hanya dari state.rng.
 */

import {
  BALANCE_PRESET,
  COMPANY_NAME_DEFAULT,
  COMPANY_NAME_MAX_LEN,
  COMPANY_NAME_MIN_LEN,
  DEFAULT_PROJECT_PACE,
  DEFAULT_SEED,
  DIFFICULTY_BALANCE,
  MONEY_MAX_SAFE,
  SAVE_SCHEMA_VERSION,
  STARTING_REGION_ID,
  TRACK_UPGRADE_OPEN_CAPACITY_FACTOR,
  TRACK_UPGRADE_OPEN_SATISFACTION_PENALTY_PER_DAY,
  TRACK_UPGRADE_OPEN_SPEED_CAP_KMH,
  maxConcurrentProjects,
} from './balance';
import type { Difficulty } from './balance';
import { DEFAULT_SANDBOX_OPTIONS, NORMAL_MODE_SANDBOX_OPTIONS } from './defaults';
import { isProjectPace, withProjectPace } from './pace';
import type { GameMode, GameState, RegionData, RNGState, SandboxOptions, TimeState } from './types';
import type { Command, CommandResult, Phase2Command, Phase3ACommand, Phase3BCommand } from './commands';
import { applyConstructionCommand } from './construction';
import { applyElectrificationCommand, recomputeLaaPower, stepElectrification } from './electrification';
import {
  applySignalingCommand,
  createInitialSignalingState,
  ensureSignalingFresh,
  PHASE3B_COMMAND_TYPES,
  rebuildBlocks,
  stepSignaling,
} from './signaling';
import { emptyLedgerMonth, ensureLedgerMonth, initialBudgetEnvelope } from './economy';
import { applyDepotUpgrade, applyStationRenovation, applyStationUpgrade, degradeStationsDaily } from './stations';
import { applyFleetCommand, createInitialFleetState, stepFleetTick } from './fleet';
import { stepShuntingTasks } from './fleet/shunting';
import { applyServiceCommand, createInitialServiceState, stepServicesTick, syncAheadSignals } from './services';
import type { Phase4B2Command } from './commands';
import type { Phase4ACommand } from './commands';
import { applyTrackCompletion, recomputeSegmentConnectivity } from './network';
import { buildSnapshot as makeSnapshot } from './snapshot';
import type { Snapshot } from './snapshot';
import { computeTimeState } from './time/calendar';
import { seedRng } from './time/prng';

// ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
// New game
// ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━

export interface NewGameOptions {
  readonly mode: GameMode;
  readonly difficulty: Difficulty;
  readonly company: string;
  readonly seed?: number | null;
  readonly sandbox?: Partial<SandboxOptions>;
}

export interface NormalizedNewGameOptions {
  readonly mode: GameMode;
  readonly difficulty: Difficulty;
  readonly company: string;
  readonly seed: number;
  readonly sandbox: SandboxOptions;
}

function normalizeCompanyName(raw: string): string {
  const trimmed = raw.trim().replace(/\s+/g, ' ');
  if (trimmed.length < COMPANY_NAME_MIN_LEN) return COMPANY_NAME_DEFAULT;
  return trimmed.slice(0, COMPANY_NAME_MAX_LEN);
}

function normalizeSeed(seed: number | null | undefined): number {
  if (seed === null || seed === undefined || !Number.isFinite(seed)) return DEFAULT_SEED;
  return Math.floor(Math.abs(seed)) >>> 0;
}

/** Normalisasi opsi New Game (dipakai juga oleh UI untuk pratinjau). */
export function normalizeNewGameOptions(options: NewGameOptions): NormalizedNewGameOptions {
  const mode: GameMode = options.mode === 'Sandbox' ? 'Sandbox' : 'Normal';
  const difficulty: Difficulty = mode === 'Normal' ? options.difficulty : 'Normal';
  const sandbox: SandboxOptions =
    mode === 'Sandbox'
      ? { ...DEFAULT_SANDBOX_OPTIONS, ...(options.sandbox ?? {}) }
      : NORMAL_MODE_SANDBOX_OPTIONS;
  return {
    mode,
    difficulty,
    company: normalizeCompanyName(options.company),
    seed: normalizeSeed(options.seed),
    sandbox,
  };
}

function initialCash(mode: GameMode, difficulty: Difficulty, sandbox: SandboxOptions): number {
  const raw = mode === 'Sandbox' ? (sandbox.unlimitedMoney ? sandbox.customCash : DIFFICULTY_BALANCE[difficulty].initialMoney) : DIFFICULTY_BALANCE[difficulty].initialMoney;
  const cash = Math.round(raw);
  return Math.min(MONEY_MAX_SAFE, Math.max(0, cash));
}

/** Buat GameState awal yang deterministik. */
export function createNewGame(options: NewGameOptions): GameState {
  const opts = normalizeNewGameOptions(options);
  const rng: RNGState = seedRng(opts.seed);
  const base: GameState = {
    schemaVersion: SAVE_SCHEMA_VERSION,
    balancePreset: BALANCE_PRESET,
    meta: {
      mode: opts.mode,
      difficulty: opts.difficulty,
      company: opts.company,
      createdAtGameTick: 0,
      playTimeSec: 0,
    },
    seed: opts.seed,
    time: computeTimeState(0),
    rng,
    sandbox: opts.sandbox,
    settings: { projectPace: DEFAULT_PROJECT_PACE },
    cash: initialCash(opts.mode, opts.difficulty, opts.sandbox),
    debt: 0,
    ledger: { entries: [], lastMonthCloseTick: null },
    segments: [],
    stations: [],
    depots: [],
    trainsets: [],
    services: createInitialServiceState(),
    routes: [],
    routeRequests: [],
    trips: [],
    stopTimes: [],
    gardus: [],
    segLaa: [],
    sensors: [],
    stationQueues: [],
    contracts: [],
    mitigations: [],
    constructionProjects: [],
    activeEvents: [],
    unlockedRegions: [STARTING_REGION_ID],
    activeRegionId: STARTING_REGION_ID,
    autosaveRequested: false,
    nextEntitySeq: 1,
    nodes: [],
    switches: [],
    networkVersion: 0,
    stationVersion: 0,
    projectsVersion: 0,
    ledgerMonth: emptyLedgerMonth(0),
    budgetEnvelope: initialBudgetEnvelope(opts.difficulty),
    electrification: { version: 0, faults: [] },
    faults: [],
    signaling: createInitialSignalingState(),
    electrificationVersion: 0,
    fleet: createInitialFleetState(),
    shuntingTasks: {},
  };
  return rebuildBlocks(base);
}

// ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
// applyCommand
// ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━

export interface RuntimePatch {
  readonly paused?: boolean;
  readonly speed?: number;
}

export interface ApplyCommandResult {
  readonly state: GameState;
  readonly result: CommandResult;
  /** Perubahan status runtime loop (diterapkan Worker, bukan bagian state deterministik). */
  readonly runtimePatch?: RuntimePatch;
}

function ok(cmdId: string, state: GameState, runtimePatch?: RuntimePatch): ApplyCommandResult {
  const base: ApplyCommandResult = { state, result: { cmdId, ok: true } };
  return runtimePatch ? { ...base, runtimePatch } : base;
}

const PHASE2_COMMAND_TYPES: ReadonlyArray<string> = [
  'buildTrack',
  'buildTrackChain',
  'upgradeTrack',
  'upgradeTrackCorridor',
  'demolishTrack',
  'cancelProject',
  'buildStation',
  'buildDepot',
  'upgradeStation',
  'renovateStation',
  'sellStation',
  'renameStation',
  'setStationPolicy',
  'upgradeDepot',
  'sellDepot',
];

const PHASE4A_COMMAND_TYPES: ReadonlyArray<string> = [
  'buyFleetUnit',
  'sellFleetUnit',
  'assignFleetDepot',
  'setDieselCoaches',
  'sendFleetToMaintenance',
  'coupleKirowLocomotive',
  'decoupleKirowLocomotive',
  'coupleCoaches',
  'decoupleCoaches',
  'coupleCoachSet',
  'cancelShunting',
  'splitCoachSet',
  'mergeCoachSets',
];

const PHASE4B2_COMMAND_TYPES: ReadonlyArray<string> = [
  'createKrlLine',
  'assignKrlToLine',
  'createAndDispatchKajj',
  'recallService',
  'stopService',
  'deleteService',
  'updateServiceName',
];

const PHASE3A_COMMAND_TYPES: ReadonlyArray<string> = [
  'buildLaa',
  'removeLaa',
  'buildGardu',
  'demolishGardu',
  'buildSensor',
  'removeSensor',
  'repairPowerOut',
  'resolvePowerOut',
  'triggerTestPowerOut',
  'clearTestPowerOut',
];

/**
 * Terapkan satu Command ke state. Murni: tidak memutasi state lama.
 * Command 'init', 'requestSave', 'regionLoaded' ditangani Worker (bukan di sini).
 */
export function applyCommand(
  state: GameState,
  command: Command,
  regionData: RegionData | null = null,
): ApplyCommandResult {
  switch (command.type) {
    case 'setSpeed': {
      if (!Number.isFinite(command.speed)) {
        return {
          state,
          result: {
            cmdId: command.cmdId,
            ok: false,
            error: 'Kecepatan tidak valid.',
            code: 'invalid-speed',
          },
        };
      }
      const speed = Math.min(state.sandbox.maxSpeed, Math.max(0.5, command.speed));
      return ok(command.cmdId, state, { speed });
    }
    case 'setPaused': {
      return ok(command.cmdId, state, { paused: command.paused });
    }
    case 'setProjectPace': {
      if (!isProjectPace(command.pace)) {
        return {
          state,
          result: {
            cmdId: command.cmdId,
            ok: false,
            error: 'Tempo proyek tidak dikenal.',
            code: 'invalid-command',
          },
        };
      }
      return ok(
        command.cmdId,
        withProjectPace(state, command.pace, command.rescaleActive === true),
      );
    }
    case 'setTrainTimeScale': {
      const scale = command.scale;
      if (scale !== 'realistic' && scale !== 'medium' && scale !== 'fast') {
        return {
          state,
          result: { cmdId: command.cmdId, ok: false, error: 'Skala kecepatan kereta tidak dikenal.', code: 'invalid-command' },
        };
      }
      return ok(command.cmdId, {
        ...state,
        settings: { ...(state.settings ?? {}), trainTimeScale: scale },
      });
    }
    case 'updateSandboxOptions': {
      const patch = command.patch;
      const sandbox: SandboxOptions = { ...state.sandbox, ...patch };
      const cash =
        state.meta.mode === 'Sandbox' && sandbox.unlimitedMoney
          ? Math.min(MONEY_MAX_SAFE, Math.max(0, Math.round(sandbox.customCash)))
          : state.cash;
      return ok(command.cmdId, { ...state, sandbox, cash });
    }
    case 'loadState': {
      return ok(command.cmdId, command.state);
    }
    case 'init':
    case 'requestSave':
    case 'regionLoaded': {
      // Ditangani Worker; dari sisi engine tidak mengubah state.
      return ok(command.cmdId, state);
    }
    default: {
      const commandType = (command as { type: string }).type;
      if (PHASE4B2_COMMAND_TYPES.includes(commandType)) {
        const applied = applyServiceCommand(state, command as unknown as Phase4B2Command);
        if (!applied.ok) {
          return {
            state,
            result: { cmdId: command.cmdId, ok: false, error: applied.error, code: applied.code },
          };
        }
        return ok(command.cmdId, applied.state);
      }
      if (PHASE4A_COMMAND_TYPES.includes(commandType)) {
        const applied = applyFleetCommand(state, command as unknown as Phase4ACommand);
        if (!applied.ok) {
          return {
            state,
            result: { cmdId: command.cmdId, ok: false, error: applied.error, code: applied.code },
          };
        }
        return ok(command.cmdId, applied.state);
      }
      if (PHASE3B_COMMAND_TYPES.includes(commandType)) {
        const applied = applySignalingCommand(state, command as unknown as Phase3BCommand);
        if (!applied.ok) {
          return {
            state,
            result: { cmdId: command.cmdId, ok: false, error: applied.error, code: applied.code },
          };
        }
        return ok(command.cmdId, ensureSignalingFresh(applied.state));
      }
      if (PHASE3A_COMMAND_TYPES.includes(commandType)) {
        const applied = applyElectrificationCommand(state, command as unknown as Phase3ACommand);
        if (!applied.ok) {
          return {
            state,
            result: { cmdId: command.cmdId, ok: false, error: applied.error, code: applied.code },
          };
        }
        return ok(command.cmdId, ensureSignalingFresh(applied.state));
      }
      if (PHASE2_COMMAND_TYPES.includes(commandType)) {
        const applied = applyConstructionCommand(state, command as unknown as Phase2Command, regionData);
        if (!applied.ok) {
          return {
            state,
            result: { cmdId: command.cmdId, ok: false, error: applied.error, code: applied.code },
          };
        }
        return ok(command.cmdId, ensureSignalingFresh(applied.state));
      }
      const cmdId = (command as { cmdId: string }).cmdId;
      return {
        state,
        result: { cmdId, ok: false, error: 'Command tidak dikenal.', code: 'invalid-command' },
      };
    }
  }
}

// ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
// tick — 12 langkah menurut arsitektur
// ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━

export interface TickResult {
  readonly state: GameState;
  readonly advanced: boolean;
}

/** Terapkan efek operasional saat upgrade rel mulai berjalan (queued → active). */
function activateSegmentUpgrade(state: GameState, projectId: string): GameState {
  let changed = false;
  const segments = state.segments.map((seg) => {
    const up = seg.upgrade;
    if (!up || up.projectId !== projectId) return seg;
    changed = true;
    if (up.closeTrack) {
      return { ...seg, usable: false };
    }
    return {
      ...seg,
      usable: true,
      capacityFactor: TRACK_UPGRADE_OPEN_CAPACITY_FACTOR,
      satisfactionPenaltyPerDay: TRACK_UPGRADE_OPEN_SATISFACTION_PENALTY_PER_DAY,
      speedLimitKmh: Math.min(seg.speedLimitKmh, TRACK_UPGRADE_OPEN_SPEED_CAP_KMH),
    };
  });
  return changed ? { ...state, segments, networkVersion: state.networkVersion + 1 } : state;
}

/** Terapkan penyelesaian proyek ke entitas target. */
function completeProject(state: GameState, projectId: string, tickNo: number): GameState {
  const project = state.constructionProjects.find((p) => p.id === projectId);
  const payload = project?.payload;
  if (!project || !payload) return state;

  switch (payload.kind) {
    case 'track': {
      const patch = applyTrackCompletion(state, project, tickNo);
      const withTrack: GameState = {
        ...state,
        nodes: patch.nodes,
        segments: patch.segments,
        switches: patch.switches,
        segLaa: patch.segLaa,
        networkVersion: patch.networkVersion,
        nextEntitySeq: patch.nextEntitySeq,
      };
      // Segmen yang dipecah oleh snap interior mewarisi LAA aktif → hitung ulang daya
      // agar status powered/versi elektrifikasi tetap sinkron (blok 350 m bertahan).
      return patch.segLaa !== state.segLaa ? recomputeLaaPower(withTrack) : withTrack;
    }
    case 'station': {
      return {
        ...state,
        stations: state.stations.map((s) =>
          s.id === payload.stationId
            ? { ...s, status: 'active', builtAtTick: tickNo, constructionProjectId: null }
            : s,
        ),
        stationVersion: state.stationVersion + 1,
      };
    }
    case 'depot': {
      return {
        ...state,
        depots: state.depots.map((d) =>
          d.id === payload.depotId
            ? { ...d, status: 'active', builtAtTick: tickNo, constructionProjectId: null }
            : d,
        ),
        stationVersion: state.stationVersion + 1,
      };
    }
    case 'upgradeTrack': {
      const targets =
        payload.targets && payload.targets.length > 0
          ? payload.targets
          : [
              {
                segmentId: payload.segmentId,
                origSpeedLimitKmh: payload.origSpeedLimitKmh,
                origCapacityFactor: payload.origCapacityFactor,
                origSatisfactionPenalty: payload.origSatisfactionPenalty,
                cost: project.cost,
              },
            ];
      const targetById = new Map(targets.map((target) => [target.segmentId, target]));
      return {
        ...state,
        segments: state.segments.map((seg) => {
          const target = targetById.get(seg.id);
          if (!target) return seg;
          return {
            ...seg,
            tracks: 2,
            speedLimitKmh: Math.min(seg.speedClassKmh, target.origSpeedLimitKmh),
            usable: true,
            capacityFactor: 1,
            satisfactionPenaltyPerDay: 0,
            upgrade: null,
            buildCost: seg.buildCost + target.cost,
          };
        }),
        networkVersion: state.networkVersion + 1,
      };
    }
    case 'upgradeStation': {
      return {
        ...state,
        stations: state.stations.map((s) =>
          s.id === payload.stationId
            ? applyStationUpgrade(s, payload.upgradeId, project.cost, payload.targetTracks)
            : s,
        ),
        stationVersion: state.stationVersion + 1,
      };
    }
    case 'renovation': {
      return {
        ...state,
        stations: state.stations.map((s) => (s.id === payload.stationId ? applyStationRenovation(s) : s)),
        stationVersion: state.stationVersion + 1,
      };
    }
    case 'upgradeDepot': {
      return {
        ...state,
        depots: state.depots.map((d) =>
          d.id === payload.depotId ? applyDepotUpgrade(d, project.cost, payload.targetTracks) : d,
        ),
        stationVersion: state.stationVersion + 1,
      };
    }
    case 'laa': {
      const completed: GameState = {
        ...state,
        segLaa: state.segLaa.map((laa) =>
          laa.id === payload.segLaaId
            ? {
                ...laa,
                status: 'active',
                installedAtTick: tickNo,
                constructionProjectId: null,
              }
            : laa,
        ),
        segments: state.segments.map((seg) =>
          seg.id === payload.segmentId ? { ...seg, electrified: true } : seg,
        ),
        networkVersion: state.networkVersion + 1,
      };
      return recomputeLaaPower(completed);
    }
    case 'gardu': {
      const completed: GameState = {
        ...state,
        gardus: state.gardus.map((g) =>
          g.id === payload.garduId
            ? { ...g, status: 'active', builtAtTick: tickNo, constructionProjectId: null }
            : g,
        ),
      };
      return recomputeLaaPower(completed);
    }
    case 'sensor': {
      return {
        ...state,
        sensors: state.sensors.map((s) =>
          s.id === payload.sensorId
            ? {
                ...s,
                active: true,
                installedAtTick: tickNo,
                constructionProjectId: null,
              }
            : s,
        ),
      };
    }
    default:
      return state;
  }
}

/** Langkah 3: promosikan proyek queued → active, kurangi sisa tick, selesaikan yang habis. */
function advanceProjects(initial: GameState, tickNo: number): GameState {
  if (initial.constructionProjects.length === 0) return initial;
  let working = initial;
  let statusChanged = false;
  const nextProjects = [...working.constructionProjects];
  // Batas proyek paralel (Normal 6, Sandbox 12; tak terbatas saat konstruksi instan).
  const concurrencyCap = maxConcurrentProjects(
    working.meta.mode,
    working.sandbox.instantConstruction,
  );
  let runningCount = 0;
  for (const project of nextProjects) {
    if (project.status === 'active') runningCount += 1;
  }

  for (let i = 0; i < nextProjects.length; i += 1) {
    const project = nextProjects[i];
    if (!project) continue;
    let current = project;

    if (current.status === 'queued') {
      if (runningCount >= concurrencyCap) {
        // Tetap mengantre tertib sampai ada slot proyek aktif yang selesai.
        continue;
      }
      runningCount += 1;
      current = { ...current, status: 'active' };
      statusChanged = true;
      if (current.payload?.kind === 'upgradeTrack') {
        working = activateSegmentUpgrade(working, current.id);
      }
    }

    if (current.status !== 'active') {
      nextProjects[i] = current;
      continue;
    }

    if (current.totalTicks === 0 || current.remainingTicks <= 1) {
      // Selesai: terapkan efek ke state, lalu tandai proyek 'done'.
      working = completeProject(working, current.id, tickNo);
      current = { ...current, status: 'done', remainingTicks: 0 };
      statusChanged = true;
    } else {
      current = { ...current, remainingTicks: current.remainingTicks - 1 };
    }
    nextProjects[i] = current;
  }

  const merged = nextProjects.map((project) => {
    const existing = initial.constructionProjects.find((p) => p.id === project.id);
    return existing && existing.status === project.status && existing.remainingTicks === project.remainingTicks
      ? existing
      : project;
  });

  working = {
    ...working,
    constructionProjects: merged,
    projectsVersion: statusChanged ? working.projectsVersion + 1 : working.projectsVersion,
  };
  return working;
}

/** Langkah 4: hitung ulang konektivitas turunan graf + degradasi kondisi stasiun harian. */
function stepNetworkAndStations(initial: GameState, isNewDay: boolean): GameState {
  let working = initial;
  let stationChanged = false;

  if (working.nodes.length > 0 || working.segments.length > 0) {
    const conn = recomputeSegmentConnectivity(working.nodes, working.segments, working.stations);
    const segChanged = conn.segments.some((seg, index) => seg !== working.segments[index]);
    const stationCountChanged = conn.stations.some((st, index) => st !== working.stations[index]);
    if (segChanged || stationCountChanged) {
      working = {
        ...working,
        segments: segChanged ? conn.segments : working.segments,
        stations: stationCountChanged ? conn.stations : working.stations,
        stationVersion: stationCountChanged ? working.stationVersion + 1 : working.stationVersion,
      };
      if (stationCountChanged) stationChanged = true;
    }
  }

  if (isNewDay && working.stations.length > 0) {
    const crisis = working.activeEvents.some((event) => event.type === 'maintenanceCrisis' && !event.resolved);
    const degraded = degradeStationsDaily(working.stations, crisis);
    if (degraded.changed) {
      working = { ...working, stations: degraded.stations, stationVersion: working.stationVersion + 1 };
      stationChanged = true;
    }
  }
  void stationChanged;
  return working;
}

/**
 * Majukan simulasi tepat satu tick (6 dtk permainan).
 * Tahap 2: langkah 1–4 & 8 (buku besar bulan berjalan) aktif; langkah 5–7, 9–11 no-op terstruktur;
 * langkah 12 mencatat autosave.
 */
export function tick(state: GameState): TickResult {
  // Langkah 1: antrean Command diterapkan sebelum tick() dipanggil (Worker).
  // Langkah 2: totalTick++ dan turunan kalender (hari/bulan/musim/akhir pekan).
  const tickNo = state.time.totalTick + 1;
  const nextTime: TimeState = computeTimeState(tickNo);
  let next: GameState = { ...state, time: nextTime };

  // Langkah 3: proyek konstruksi rel, stasiun, depo & progres pembangunan.
  next = advanceProjects(next, tickNo);

  // Langkah 4: validasi jaringan rel, stasiun, depo (konektivitas + degradasi harian).
  next = stepNetworkAndStations(next, nextTime.isNewDay);

  // Langkah 5: LAA, gardu, sensor & gangguan powerOut (SYS-04, SYS-11 hook).
  next = stepElectrification(next, tickNo).state;

  // Langkah 6: armada — pengiriman, perawatan, degradasi kondisi & penuaan (SYS-07 Tahap 4A).
  next = stepFleetTick(next, nextTime.isNewDay).state;

  // Langkah 6b: layanan kereta berjalan (KRL line & dinas KAJJ) — Tahap 4B2.
  next = stepServicesTick(next, 6).state;
  next = stepShuntingTasks(next, 6).state;
  // Langkah 7:  permintaan & simulasi penumpang                         [kontrak Tahap 6]

  // Langkah 8: ekonomi bulanan — Tahap 2 hanya reset buku besar bulan berjalan.
  next = ensureLedgerMonth(next);

  // Langkah 9: persinyalan, interlocking, token, kereta uji & gangguan signalDegraded (SYS-06, SYS-11).
  next = stepSignaling(next, tickNo).state;
  // 4B3-FIX6: aspek sinyal bisa berubah di langkah 9 → sinkronkan `Sinyal depan` kartu.
  next = syncAheadSignals(next);

  // Langkah 10: pembukaan wilayah R1–R12                              [kontrak Tahap 7]
  // Langkah 11: event sistem & notifikasi                               [kontrak Tahap 3/6]

  // Langkah 12: catat flag autosaveRequested.
  next = { ...next, autosaveRequested: nextTime.isAutosaveDue };

  return { state: next, advanced: true };
}

// ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
// buildSnapshot
// ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━

export interface SnapshotRuntime {
  readonly paused: boolean;
  readonly speed: number;
  readonly tickMs: number;
  readonly ticksPerSec: number;
  readonly timestampRealMs: number;
}

export function buildSnapshot(state: GameState, runtime: SnapshotRuntime): Snapshot {
  return makeSnapshot({
    state,
    paused: runtime.paused,
    speed: runtime.speed,
    tickMs: runtime.tickMs,
    ticksPerSec: runtime.ticksPerSec,
    timestampRealMs: runtime.timestampRealMs,
  });
}
