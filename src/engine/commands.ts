/**
 * commands.ts — Discriminated union Command & CommandResult untuk protokol UI → Worker.
 *
 * Modul ini murni tipe. Pembuatan cmdId dilakukan di UI/app (bukan di engine).
 */

import type {
  DepotKind,
  FleetModelId,
  ProjectPace,
  SpatialSensorKind,
  StationUpgradeId,
  TrainTimeScale,
} from './balance';
import type { TrackPlanRequest } from './network/validation';
import type {
  Coord,
  CrossingPolicy,
  GameState,
  Propulsion,
  RegionData,
  SandboxOptions,
  StationMode,
  StationPlatformPolicy,
  TrackChainRequest,
  TrainClass,
} from './types';

export interface CommandBase {
  readonly cmdId: string;
}

/** Memulai simulasi dengan state awal dan data wilayah R0. */
export interface InitCommand extends CommandBase {
  readonly type: 'init';
  readonly state: GameState;
  readonly regionData: RegionData | null;
}

export interface SetSpeedCommand extends CommandBase {
  readonly type: 'setSpeed';
  readonly speed: number;
}

export interface SetPausedCommand extends CommandBase {
  readonly type: 'setPaused';
  readonly paused: boolean;
  readonly reason?: string;
}

export interface UpdateSandboxOptionsCommand extends CommandBase {
  readonly type: 'updateSandboxOptions';
  readonly patch: Partial<SandboxOptions>;
}

/**
 * Ubah tempo proyek & pengiriman (bukan cheat Sandbox; berlaku juga di mode Normal).
 * `rescaleActive` = true → proyek & pengiriman yang sedang berjalan ikut disesuaikan.
 */
export interface SetProjectPaceCommand extends CommandBase {
  readonly type: 'setProjectPace';
  readonly pace: ProjectPace;
  readonly rescaleActive?: boolean;
}

export interface SetTrainTimeScaleCommand extends CommandBase {
  readonly type: 'setTrainTimeScale';
  readonly scale: TrainTimeScale;
}

export interface RequestSaveCommand extends CommandBase {
  readonly type: 'requestSave';
  readonly slot: string;
  readonly reason?: string;
  /** Waktu bermain nyata (detik) dari main thread untuk dicatat di meta save. */
  readonly playTimeSec?: number;
}

export interface LoadStateCommand extends CommandBase {
  readonly type: 'loadState';
  readonly state: GameState;
  readonly regionData?: RegionData | null;
}

export interface RegionLoadedCommand extends CommandBase {
  readonly type: 'regionLoaded';
  readonly regionId: string;
  readonly regionData: RegionData;
}

// ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
// Command Tahap 2 — jaringan rel, stasiun, depo, proyek
// ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━

/** Validasi ulang di Engine memakai request yang sama dengan preview UI (termasuk expectedCost). */
export interface BuildTrackCommand extends CommandBase {
  readonly type: 'buildTrack';
  readonly request: TrackPlanRequest;
}

/** Rantai rel multi-titik: seluruh segmen valid dibuat sekaligus dengan node bersama. */
export interface BuildTrackChainCommand extends CommandBase {
  readonly type: 'buildTrackChain';
  readonly request: TrackChainRequest;
}

export interface UpgradeTrackCommand extends CommandBase {
  readonly type: 'upgradeTrack';
  readonly segmentId: string;
  readonly closeTrack: boolean;
  readonly expectedCost?: number;
}

/** Upgrade atomik seluruh koridor single→double melewati gardu inline (degree 2). */
export interface UpgradeTrackCorridorCommand extends CommandBase {
  readonly type: 'upgradeTrackCorridor';
  readonly segmentId: string;
  readonly closeTrack?: boolean;
  readonly keepOpen?: boolean;
  readonly expectedCost?: number;
}

export interface DemolishTrackCommand extends CommandBase {
  readonly type: 'demolishTrack';
  readonly segmentId: string;
}

export interface CancelProjectCommand extends CommandBase {
  readonly type: 'cancelProject';
  readonly projectId: string;
}

export interface BuildStationCommand extends CommandBase {
  readonly type: 'buildStation';
  readonly coord: Coord;
  readonly mode: StationMode;
  readonly name?: string;
  readonly expectedCost?: number;
  /** Jumlah jalur peron awal (2..6; default 2). */
  readonly tracks?: number;
  /** Bila diisi: sisipkan stasiun di tengah segmen aktif ini (segmen dipecah di `alongM`). */
  readonly splitSegmentId?: string;
  /** Jarak titik sisip dari ujung `from` segmen (meter, sepanjang geometri). */
  readonly alongM?: number;
}

export interface BuildDepotCommand extends CommandBase {
  readonly type: 'buildDepot';
  readonly coord: Coord;
  readonly kind: DepotKind;
  readonly name?: string;
  readonly expectedCost?: number;
  /** Jumlah jalur/slot awal (6..28; default 6 untuk kind small, 18 untuk kind large). */
  readonly tracks?: number;
}

export interface UpgradeStationCommand extends CommandBase {
  readonly type: 'upgradeStation';
  readonly stationId: string;
  readonly upgradeId: StationUpgradeId;
  readonly expectedCost?: number;
  /** Target jumlah jalur peron untuk `addPlatform` (current+1..6; default +1). */
  readonly targetTracks?: number;
}

export interface RenovateStationCommand extends CommandBase {
  readonly type: 'renovateStation';
  readonly stationId: string;
  readonly expectedCost?: number;
}

export interface SellStationCommand extends CommandBase {
  readonly type: 'sellStation';
  readonly stationId: string;
}

export interface RenameStationCommand extends CommandBase {
  readonly type: 'renameStation';
  readonly stationId: string;
  readonly name: string;
}

export interface SetStationPolicyCommand extends CommandBase {
  readonly type: 'setStationPolicy';
  readonly stationId: string;
  readonly policy: StationPlatformPolicy;
}

export interface UpgradeDepotCommand extends CommandBase {
  readonly type: 'upgradeDepot';
  readonly depotId: string;
  readonly expectedCost?: number;
  /** Target jumlah jalur/slot depo (current+1..28; default +12 alias 6 → 18). */
  readonly targetTracks?: number;
}

export interface SellDepotCommand extends CommandBase {
  readonly type: 'sellDepot';
  readonly depotId: string;
}

export type Phase2Command =
  | BuildTrackCommand
  | BuildTrackChainCommand
  | UpgradeTrackCommand
  | UpgradeTrackCorridorCommand
  | DemolishTrackCommand
  | CancelProjectCommand
  | BuildStationCommand
  | BuildDepotCommand
  | UpgradeStationCommand
  | RenovateStationCommand
  | SellStationCommand
  | RenameStationCommand
  | SetStationPolicyCommand
  | UpgradeDepotCommand
  | SellDepotCommand;

// ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
// Command Tahap 3A — elektrifikasi (LAA), gardu, sensor & powerOut
// ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━

export interface BuildLaaCommand extends CommandBase {
  readonly type: 'buildLaa';
  readonly segmentId: string;
  readonly expectedCost?: number;
  /** Pasang gardu otomatis (default engine `false`; UI mengirim `true`). */
  readonly autoPlaceGardu?: boolean;
}

export interface RemoveLaaCommand extends CommandBase {
  readonly type: 'removeLaa';
  readonly segmentId: string;
}

export interface BuildGarduCommand extends CommandBase {
  readonly type: 'buildGardu';
  readonly coord: Coord;
  readonly nodeId?: string | null;
  readonly segmentId?: string | null;
  readonly alongM?: number;
  readonly name?: string;
  readonly expectedCost?: number;
}

export interface DemolishGarduCommand extends CommandBase {
  readonly type: 'demolishGardu';
  readonly garduId: string;
}

export interface BuildSensorCommand extends CommandBase {
  readonly type: 'buildSensor';
  readonly segmentId: string;
  readonly kind?: SpatialSensorKind;
  readonly coord?: Coord;
  readonly name?: string;
  readonly expectedCost?: number;
}

export interface RemoveSensorCommand extends CommandBase {
  readonly type: 'removeSensor';
  readonly sensorId: string;
}

export interface RepairPowerOutCommand extends CommandBase {
  readonly type: 'repairPowerOut';
  readonly faultId: string;
}

/** Alias eksplisit untuk memperbaiki gangguan listrik (semantik sama dengan repairPowerOut). */
export interface ResolvePowerOutCommand extends CommandBase {
  readonly type: 'resolvePowerOut';
  readonly faultId: string;
}

/** Uji Sandbox/debug: picu gangguan listrik (powerOut) pada satu segmen. */
export interface TriggerTestPowerOutCommand extends CommandBase {
  readonly type: 'triggerTestPowerOut';
  readonly segmentId: string;
  readonly durationTicks?: number;
}

/** Uji Sandbox/debug: pulihkan gangguan listrik pada segmen / fault tertentu (atau semua bila kosong). */
export interface ClearTestPowerOutCommand extends CommandBase {
  readonly type: 'clearTestPowerOut';
  readonly segmentId?: string;
  readonly faultId?: string;
}

export type Phase3ACommand =
  | BuildLaaCommand
  | RemoveLaaCommand
  | BuildGarduCommand
  | DemolishGarduCommand
  | BuildSensorCommand
  | RemoveSensorCommand
  | RepairPowerOutCommand
  | ResolvePowerOutCommand
  | TriggerTestPowerOutCommand
  | ClearTestPowerOutCommand;

// ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
// Command Tahap 3B — persinyalan, interlocking, token, kebijakan & kereta uji
// ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━

export interface SetSignalPriorityCommand extends CommandBase {
  readonly type: 'setSignalPriority';
  readonly priorityOrder: ReadonlyArray<TrainClass>;
}

export interface SetCrossingPolicyCommand extends CommandBase {
  readonly type: 'setCrossingPolicy';
  readonly policy: CrossingPolicy;
}

export interface SetMinHeadwayCommand extends CommandBase {
  readonly type: 'setMinHeadway';
  readonly minHeadwaySec: number;
}

export interface SpawnProbeTrainCommand extends CommandBase {
  readonly type: 'spawnProbeTrain';
  /** Segmen awal (pilih blok pertama sesuai arah). */
  readonly segmentId?: string;
  /** Atau langsung blok awal tertentu. */
  readonly blockId?: string;
  /** Arah perjalanan relatif terhadap segmen (default 'fwd'). */
  readonly direction?: 'fwd' | 'bwd';
  readonly propulsion?: Propulsion;
  readonly maxSpeedKmh?: number;
  readonly name?: string;
  readonly offsetM?: number;
}

export interface RemoveProbeTrainCommand extends CommandBase {
  readonly type: 'removeProbeTrain';
  readonly probeId: string;
}

export interface ClearProbeTrainsCommand extends CommandBase {
  readonly type: 'clearProbeTrains';
}

export interface TriggerTestSignalDegradedCommand extends CommandBase {
  readonly type: 'triggerTestSignalDegraded';
  readonly areaId?: string;
  readonly segmentId?: string;
  readonly durationTicks?: number;
}

export interface ClearTestSignalDegradedCommand extends CommandBase {
  readonly type: 'clearTestSignalDegraded';
  readonly areaId?: string;
}

/** Omit distributif atas union: tiap varian tetap mempertahankan field payload-nya sendiri. */
type DistributiveOmit<T, K extends PropertyKey> = T extends unknown ? Omit<T, K> : never;

/** Payload Command Tahap 3B tanpa cmdId (dipakai UI/Worker/test untuk membangun command). */
export type Phase3BCommandPayload = DistributiveOmit<Phase3BCommand, 'cmdId'>;

export type Phase3BCommand =
  | SetSignalPriorityCommand
  | SetCrossingPolicyCommand
  | SetMinHeadwayCommand
  | SpawnProbeTrainCommand
  | RemoveProbeTrainCommand
  | ClearProbeTrainsCommand
  | TriggerTestSignalDegradedCommand
  | ClearTestSignalDegradedCommand;

// ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
// Command Tahap 4A — armada (SYS-07)
// ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━

export interface BuyFleetUnitCommand extends CommandBase {
  readonly type: 'buyFleetUnit';
  readonly modelId: FleetModelId;
  readonly depotId: string;
  readonly name?: string;
  /**
   * @deprecated Tahap 4B1-FIX: lokomotif diesel selalu dibeli TANPA gerbong
   * (`coupledCoachIds: []`). Nilai ini hanya divalidasi batas atasnya.
   */
  readonly coachCount?: number;
  /** Formasi rangkaian (khusus KRL; default spec.defaultFormation). */
  readonly formationCars?: number;
  /** Khusus kategori gerbong: jumlah unit per pembelian batch (1..8). */
  readonly count?: number;
  /** Tahap 4B1-FIX2: gerbong awal opsional untuk lokomotif diesel (0..maxCoaches). */
  readonly coachModelId?: FleetModelId;
  /** Bila true, gerbong awal langsung dirangkai ke lokomotif (bawaan: tetap terpisah). */
  readonly autoCouple?: boolean;
  readonly expectedCost?: number;
}

export interface SellFleetUnitCommand extends CommandBase {
  readonly type: 'sellFleetUnit';
  readonly unitId: string;
}

export interface AssignFleetDepotCommand extends CommandBase {
  readonly type: 'assignFleetDepot';
  readonly unitId: string;
  readonly depotId: string;
}

export interface SetDieselCoachesCommand extends CommandBase {
  readonly type: 'setDieselCoaches';
  readonly unitId: string;
  readonly coachCount: number;
  /** Signed: positif biaya tambah, negatif refund pengurangan (dari kalkulator bersama). */
  readonly expectedCost?: number;
}

export interface SendFleetToMaintenanceCommand extends CommandBase {
  readonly type: 'sendFleetToMaintenance';
  readonly unitId: string;
  readonly expectedCost?: number;
}

export interface CoupleKirowLocomotiveCommand extends CommandBase {
  readonly type: 'coupleKirowLocomotive';
  readonly unitId: string;
  /** Bila kosong → pilih otomatis lokomotif diesel menganggur terdekat. */
  readonly locomotiveId?: string;
}

export interface DecoupleKirowLocomotiveCommand extends CommandBase {
  readonly type: 'decoupleKirowLocomotive';
  readonly unitId: string;
}

/** Tahap 4B1-FIX — rangkai gerbong penumpang terpisah ke lokomotif diesel. */
export interface CoupleCoachesCommand extends CommandBase {
  readonly type: 'coupleCoaches';
  readonly locomotiveId: string;
  readonly coachIds: ReadonlyArray<string>;
}

/** Tahap 4B1-FIX — lepas gerbong penumpang dari lokomotif (kembali jadi unit mandiri). */
export interface DecoupleCoachesCommand extends CommandBase {
  readonly type: 'decoupleCoaches';
  readonly locomotiveId: string;
  /** Kosong = lepas seluruh gerbong rangkaian. */
  readonly coachIds?: ReadonlyArray<string>;
}

export interface CreateKrlLineCommand extends CommandBase {
  readonly type: 'createKrlLine';
  readonly depotId: string;
  readonly startStationId: string;
  readonly endStationId: string;
  readonly krlUnitIds: ReadonlyArray<string>;
  readonly name?: string;
  readonly color?: string;
}

export interface AssignKrlToLineCommand extends CommandBase {
  readonly type: 'assignKrlToLine';
  readonly lineId: string;
  readonly krlUnitIds: ReadonlyArray<string>;
}

export interface CreateAndDispatchKajjCommand extends CommandBase {
  readonly type: 'createAndDispatchKajj';
  /** Tahap 4B2-FIX — pilih 1 rangkaian gerbong (CoachSet). */
  readonly coachSetId?: string;
  readonly coachIds?: ReadonlyArray<string>;
  readonly stopStationIds: ReadonlyArray<string>;
  readonly coachDepotId: string;
  readonly name?: string;
  readonly color?: string;
}

export interface RecallServiceCommand extends CommandBase {
  readonly type: 'recallService';
  readonly runId: string;
}

export interface StopServiceCommand extends CommandBase {
  readonly type: 'stopService';
  readonly runId: string;
}

export interface DeleteServiceCommand extends CommandBase {
  readonly type: 'deleteService';
  readonly lineId: string;
}

export interface UpdateServiceNameCommand extends CommandBase {
  readonly type: 'updateServiceName';
  readonly lineId: string;
  readonly name: string;
}

export interface CoupleCoachSetCommand extends CommandBase {
  readonly type: 'coupleCoachSet';
  readonly coachSetId: string;
  readonly locomotiveId?: string;
}

export interface CancelShuntingCommand extends CommandBase {
  readonly type: 'cancelShunting';
  readonly taskId: string;
}

export interface SplitCoachSetCommand extends CommandBase {
  readonly type: 'splitCoachSet';
  readonly coachSetId: string;
  readonly splitAt: number;
}

export interface MergeCoachSetsCommand extends CommandBase {
  readonly type: 'mergeCoachSets';
  readonly sourceSetId: string;
  readonly targetSetId: string;
}

export type Phase4B2Command =
  | CreateKrlLineCommand
  | AssignKrlToLineCommand
  | CreateAndDispatchKajjCommand
  | RecallServiceCommand
  | StopServiceCommand
  | DeleteServiceCommand
  | UpdateServiceNameCommand;

export type Phase4ACommand =
  | CoupleCoachSetCommand
  | CancelShuntingCommand
  | SplitCoachSetCommand
  | MergeCoachSetsCommand
  | BuyFleetUnitCommand
  | SellFleetUnitCommand
  | AssignFleetDepotCommand
  | SetDieselCoachesCommand
  | SendFleetToMaintenanceCommand
  | CoupleKirowLocomotiveCommand
  | DecoupleKirowLocomotiveCommand
  | CoupleCoachesCommand
  | DecoupleCoachesCommand;

export type Command =
  | InitCommand
  | SetSpeedCommand
  | SetPausedCommand
  | UpdateSandboxOptionsCommand
  | SetProjectPaceCommand
  | SetTrainTimeScaleCommand
  | RequestSaveCommand
  | LoadStateCommand
  | RegionLoadedCommand
  | Phase2Command
  | Phase3ACommand
  | Phase3BCommand
  | Phase4ACommand
  | Phase4B2Command;

export type CommandType = Command['type'];

// ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
// CommandResult (Worker → UI)
// ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━

export interface CommandResultOk {
  readonly cmdId: string;
  readonly ok: true;
}

export interface CommandResultError {
  readonly cmdId: string;
  readonly ok: false;
  readonly error: string;
  readonly code: CommandErrorCode;
}

export type CommandErrorCode =
  | 'not-initialized'
  | 'invalid-command'
  | 'invalid-speed'
  | 'save-not-available'
  | 'not-found'
  | 'invalid-state'
  | 'validation-failed'
  | 'insufficient-funds'
  | 'price-mismatch'
  | 'coach-limit-exceeded'
  | 'depot-not-empty'
  | 'station-in-use'
  | 'segment-in-use'
  | 'unknown';

export type CommandResult = CommandResultOk | CommandResultError;
