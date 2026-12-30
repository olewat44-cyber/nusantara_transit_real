/**
 * engine/index.ts — Pintu masuk publik simulasi (hanya ekspor engine).
 */

export * from './balance';
export type * from './types';
export type { DepotKind } from './types';
export { DEFAULT_SANDBOX_OPTIONS, NORMAL_MODE_SANDBOX_OPTIONS, GAME_DEFAULTS } from './defaults';
export type {
  Command,
  CommandResult,
  CommandResultOk,
  CommandResultError,
  CommandErrorCode,
  CommandType,
  Phase2Command,
  BuildTrackCommand,
  UpgradeTrackCommand,
  DemolishTrackCommand,
  CancelProjectCommand,
  BuildStationCommand,
  BuildDepotCommand,
  UpgradeStationCommand,
  RenovateStationCommand,
  SellStationCommand,
  SetStationPolicyCommand,
  UpgradeDepotCommand,
  SellDepotCommand,
} from './commands';
export * from './network';
export * from './stations';
export { buildTrackInspectorData } from './inspector';
export * from './fleet';
export * from './economy';
export type { ConstructionApplyResult } from './construction';
export type {
  Snapshot,
  SnapshotDerived,
  SnapshotFleet,
  SnapshotFleetDepotUsage,
  BuildSnapshotParams,
  SimEvent,
  BudgetEnvelopeLine,
} from './snapshot';
export { buildFleetSnapshot } from './snapshot';
export {
  createNewGame,
  normalizeNewGameOptions,
  applyCommand,
  tick,
  buildSnapshot,
  type NewGameOptions,
  type NormalizedNewGameOptions,
  type ApplyCommandResult,
  type TickResult,
  type RuntimePatch,
  type SnapshotRuntime,
} from './engine';
export { computeTimeState, isWeekendDay, seasonOfMonth, weekdayIndexOf } from './time/calendar';
export { createTimeState, advanceTime, timeStateAt } from './time/time';
export {
  seedRng,
  nextUint32,
  nextFloat,
  nextInt,
  nextBool,
  splitmix32,
  type RngStep,
} from './time/prng';
export {
  createLoopState,
  clampSpeed,
  clampDtMs,
  catchUpMs,
  applyCatchUp,
  stepLoop,
  hasPendingTick,
  type LoopState,
  type LoopStepResult,
} from './time/clock';
export { serializeState, withPlayTime, type SaveEnvelope } from './save/serialize';
export { deserializeState, type DeserializeResult, type DeserializeErrorCode } from './save/deserialize';
export { migrateState, MIGRATIONS, CURRENT_SCHEMA_VERSION, type MigrationFn } from './save/migrations';
export { validateState, INVARIANTS, type ValidationResult, type InvariantCheck } from './save/validate';
export {
  haversineMeters,
  haversineKm,
  bearingDeg,
  projectLocalMeters,
  unprojectLocalMeters,
  isCoordInBbox,
  bboxCenter,
  bboxAreaKm2,
} from './world/coords';
export {
  buildRegionData,
  validateSourcesMetadata,
  validateRegionMeta,
  missingSourceFields,
  REQUIRED_SOURCE_FIELDS,
  type RegionBundleInput,
  type RegionBundleResult,
} from './world/regionData';
export { REGIONS, getRegionMetadata, getRegionFolder, getRegionDataPath, isRegionId } from './regions';
