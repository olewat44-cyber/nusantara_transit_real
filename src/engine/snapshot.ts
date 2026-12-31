/**
 * snapshot.ts — Snapshot & BuildSnapshot untuk sinkronisasi Worker → UI.
 *
 * Snapshot dikirim maksimal 10 Hz. UI tidak pernah memutasi GameState langsung.
 */

import {
  MAX_DEPOT_TRACKS,
  MAX_STATION_TRACKS,
  MIN_DEPOT_TRACKS,
  MIN_STATION_TRACKS,
  RUNNING_HAND,
} from './balance';
import type {
  Block,
  BlockMode,
  DepotTopology,
  FleetUnit,
  GameState,
  ProbeTrain,
  RunningHand,
  Signal,
  SignalAspect,
  SignalDegradedArea,
  SignalingEventRecord,
  SignalingPolicies,
  SignalRoute,
  SingleTrackSection,
  SpeedBoard,
  StationTopology,
} from './types';
import {
  budgetEnvelopeLines,
  computeNetWorth,
  computeTotalAssets,
} from './economy';
import { computeAllSignalAspects } from './signaling/aspects';
import type { BudgetEnvelopeLine } from './economy';
import { bfsReachable, getTotalDepotSlots, hasAlternativePath, isStationConnectedToDepot, pointAlongPolyline, polylineLength } from './network';
import {
  depotTrackCount,
  stationCapacityPerHour,
  stationDwellSec,
  stationQueueCapacity,
  stationThroughputPerHour,
} from './stations';
import { computeLaaDamageMultiplier } from './fleet/traits';
import { computeDepotUsedSlots } from './fleet/index';

export type { BudgetEnvelopeLine };

/** Ringkasan armada baca-saja untuk UI (dihitung engine, tanpa mutasi). */
export interface SnapshotFleetDepotUsage {
  readonly depotId: string;
  readonly used: number;
  readonly capacity: number;
}

export interface SnapshotFleet {
  readonly units: ReadonlyArray<FleetUnit>;
  readonly usedStockByModel: Readonly<Record<string, number>>;
  readonly fleetVersion: number;
  readonly totalUnits: number;
  readonly deliveringCount: number;
  readonly idleCount: number;
  readonly maintenanceCount: number;
  readonly retiredCount: number;
  /** Slot terpakai (unit non-retired, termasuk delivering). */
  readonly usedSlots: number;
  /** Total kapasitas slot seluruh depo aktif/constructing. */
  readonly totalSlots: number;
  /** Pengali laju kerusakan LAA (KUJR aktif → 0,50). */
  readonly laaDamageMultiplier: number;
  readonly depotUsage: Readonly<Record<string, SnapshotFleetDepotUsage>>;
}

/** Angka turunan stasiun untuk UI (dihitung engine agar tidak ada duplikasi rumus). */
export interface StationDerivedStats {
  readonly capacityPerHour: number;
  readonly queueCapacity: number;
  readonly dwellSec: number;
  readonly throughputPerHour: number;
}

/** Nilai turunan yang dihitung dari state untuk ditampilkan UI (tidak diserialisasi). */
export interface SnapshotDerived {
  /** Aset bersih (kas + nilai buku aset − utang); null berarti tak terbatas (∞). */
  readonly netWorth: number | null;
  readonly totalAssets: number;
  readonly totalDebt: number;
  readonly totalDepotSlots: number;
  readonly activeProjectCount: number;
  readonly stationConnectedToDepot: Readonly<Record<string, boolean>>;
  /** Depo terhubung ke minimal satu stasiun lewat segmen aktif. */
  readonly depotConnectedToStation: Readonly<Record<string, boolean>>;
  /** Daftar ID stasiun yang dapat dijangkau tiap depo (graf segmen aktif). */
  readonly connectedStationsByDepot: Readonly<Record<string, ReadonlyArray<string>>>;
  readonly budgetEnvelope: ReadonlyArray<BudgetEnvelopeLine>;
  /** Statistik turunan per stasiun (id → angka). */
  readonly stationStats: Readonly<Record<string, StationDerivedStats>>;
  /** Segmen yang boleh ditutup selama upgrade (ada jalur alternatif a→b tanpa segmen itu). */
  readonly upgradeCloseAllowed: Readonly<Record<string, boolean>>;
  /** Status daya LAA per segmen (true bila teraliri gardu dalam radius 12 km & tanpa gangguan). */
  readonly laaPoweredBySegment: Readonly<Record<string, boolean>>;
  /** Jumlah gangguan powerOut yang masih aktif. */
  readonly activePowerOutCount: number;
  /** Batas kapasitas jalur stasiun (2..6) & depo (6..28) — sumber angka `balance.ts`. */
  readonly capacityLimits: CapacityLimits;
}

/** Batas min/max kapasitas jalur (dibaca UI & render, tanpa angka ajaib). */
export interface CapacityLimits {
  readonly minStationTracks: number;
  readonly maxStationTracks: number;
  readonly minDepotTracks: number;
  readonly maxDepotTracks: number;
}

export interface ConstructionProgress {
  readonly id: string;
  readonly kind: string;
  readonly anchor: readonly [number, number];
  readonly remainingTicks: number;
  readonly totalTicks: number;
  readonly status: 'queued' | 'active';
  readonly progress: number;
}

/** Sinyal beserta aspek hasil fungsi murni saat snapshot dibangun (tidak pernah disimpan di state). */
export interface SnapshotSignal extends Signal {
  readonly aspect: SignalAspect;
  readonly aspectMaxSpeedKmh: number;
  /** Alasan aspek (kode murni engine, mis. 'next-red' / 'exit-red' / 'power-out-krl') untuk tooltip. */
  readonly aspectReason: string;
  /** Mode blok yang dilindungi (auto-block-350 / single-track-token / conventional), bila ada. */
  readonly blockMode: BlockMode | null;
}

/** Kontrak baca-saja persinyalan untuk UI (siap dipakai zoom-in Tahap 3C & panel PPKA Tahap 3D). */
export interface SnapshotSignaling {
  readonly blocks: ReadonlyArray<Block>;
  readonly signals: ReadonlyArray<SnapshotSignal>;
  readonly aspects: Readonly<Record<string, SignalAspect>>;
  readonly speedBoards: ReadonlyArray<SpeedBoard>;
  readonly stationTopologies: Readonly<Record<string, StationTopology>>;
  /** Topologi depo: leher akses 40 km/j, jalur simpan 1..28 (30 km/j), sinyal entry/exit. */
  readonly depotTopologies: Readonly<Record<string, DepotTopology>>;
  readonly singleTrackSections: ReadonlyArray<SingleTrackSection>;
  readonly routes: ReadonlyArray<SignalRoute>;
  readonly recentEvents: ReadonlyArray<SignalingEventRecord>;
  readonly testProbes: ReadonlyArray<ProbeTrain>;
  readonly signalDegradedAreas: ReadonlyArray<SignalDegradedArea>;
  readonly policies: SignalingPolicies;
  readonly runningHand: RunningHand;
}

/** Bangun view persinyalan murni: aspek dihitung sekali di sini, UI tidak perlu menurunkan rumus. */
export function buildSignalingSnapshot(state: GameState): SnapshotSignaling {
  const detail = computeAllSignalAspects(state, { inferOwnRoute: true });
  const blockById = new Map(state.signaling.blocks.map((block) => [block.id, block]));
  const aspects: Record<string, SignalAspect> = {};
  const signals: SnapshotSignal[] = state.signaling.signals.map((signal) => {
    const evaluated = detail[signal.id];
    const aspect: SignalAspect = evaluated?.aspect ?? 'red';
    aspects[signal.id] = aspect;
    const governedBlock = signal.governedBlockIds.length > 0 ? blockById.get(signal.governedBlockIds[0] ?? '') : undefined;
    return {
      ...signal,
      aspect,
      aspectMaxSpeedKmh: evaluated?.maxSpeedKmh ?? 0,
      aspectReason: evaluated?.reason ?? 'missing-signal',
      blockMode: governedBlock?.blockMode ?? null,
    };
  });
  return {
    blocks: state.signaling.blocks,
    signals,
    aspects,
    speedBoards: state.signaling.speedBoards,
    stationTopologies: state.signaling.stationTopologies,
    depotTopologies: state.signaling.depotTopologies ?? {},
    singleTrackSections: state.signaling.singleTrackSections,
    routes: state.signaling.routes,
    recentEvents: state.signaling.recentEvents,
    testProbes: state.signaling.testProbes,
    signalDegradedAreas: state.signaling.signalDegradedAreas,
    policies: state.signaling.policies,
    runningHand: RUNNING_HAND,
  };
}

export interface Snapshot {
  readonly state: GameState;
  /** Status runtime loop (bukan bagian state deterministik). */
  readonly paused: boolean;
  readonly speed: number;
  readonly tickMs: number;
  readonly ticksPerSec: number;
  readonly timestampRealMs: number;
  readonly derived: SnapshotDerived;
  readonly constructionProgress: ReadonlyArray<ConstructionProgress>;
  /** View persinyalan baca-saja (blok 350 m, sinyal + aspek murni, topologi stasiun, rute, kereta uji). */
  readonly signaling: SnapshotSignaling;
  /** Ringkasan armada baca-saja (Tahap 4A). */
  readonly fleet: SnapshotFleet;
}

export interface BuildSnapshotParams {
  readonly state: GameState;
  readonly paused: boolean;
  readonly speed: number;
  readonly tickMs: number;
  readonly ticksPerSec: number;
  readonly timestampRealMs: number;
}

export function computeDerived(state: GameState): SnapshotDerived {
  const stationConnectedToDepot: Record<string, boolean> = {};
  const depotConnectedToStation: Record<string, boolean> = {};
  const connectedStationsByDepot: Record<string, ReadonlyArray<string>> = {};
  for (const depot of state.depots) {
    if (!depot.nodeId) {
      depotConnectedToStation[depot.id] = false;
      connectedStationsByDepot[depot.id] = [];
      continue;
    }
    const reached = bfsReachable(state.nodes, state.segments, depot.nodeId);
    const connectedIds: string[] = [];
    for (const station of state.stations) {
      if (station.nodeId && reached.has(station.nodeId)) connectedIds.push(station.id);
    }
    connectedIds.sort();
    connectedStationsByDepot[depot.id] = connectedIds;
    depotConnectedToStation[depot.id] = connectedIds.length > 0;
  }
  const stationStats: Record<string, StationDerivedStats> = {};
  for (const station of state.stations) {
    stationConnectedToDepot[station.id] = isStationConnectedToDepot(
      state.nodes,
      state.segments,
      station,
      state.depots,
    );
    stationStats[station.id] = {
      capacityPerHour: stationCapacityPerHour(station),
      queueCapacity: stationQueueCapacity(station),
      dwellSec: stationDwellSec(station, 0),
      throughputPerHour: stationThroughputPerHour(station),
    };
  }
  const upgradeCloseAllowed: Record<string, boolean> = {};
  for (const seg of state.segments) {
    if (seg.status === 'active' && seg.tracks === 1) {
      upgradeCloseAllowed[seg.id] = hasAlternativePath(
        state.nodes,
        state.segments,
        seg.fromNodeId,
        seg.toNodeId,
        seg.id,
      );
    }
  }
  let activeProjectCount = 0;
  for (const project of state.constructionProjects) {
    if (project.status === 'queued' || project.status === 'active') activeProjectCount += 1;
  }
  const laaPoweredBySegment: Record<string, boolean> = {};
  for (const laa of state.segLaa) {
    if (laa.status === 'active') laaPoweredBySegment[laa.segmentId] = laa.powered === true;
  }
  const activePowerOutCount = state.faults.filter((fault) => fault.status === 'active').length;
  return {
    netWorth: computeNetWorth(state),
    totalAssets: computeTotalAssets(state),
    totalDebt: state.debt,
    totalDepotSlots: getTotalDepotSlots(state.depots),
    activeProjectCount,
    stationConnectedToDepot,
    depotConnectedToStation,
    connectedStationsByDepot,
    budgetEnvelope: budgetEnvelopeLines(state),
    stationStats,
    upgradeCloseAllowed,
    laaPoweredBySegment,
    activePowerOutCount,
    capacityLimits: {
      minStationTracks: MIN_STATION_TRACKS,
      maxStationTracks: MAX_STATION_TRACKS,
      minDepotTracks: MIN_DEPOT_TRACKS,
      maxDepotTracks: MAX_DEPOT_TRACKS,
    },
  };
}

function constructionProgressAnchor(
  state: GameState,
  project: GameState['constructionProjects'][number],
): readonly [number, number] | null {
  const payload = project.payload;
  if (!payload) return null;
  if (payload.kind === 'track') {
    const geometry = payload.geometry && payload.geometry.length >= 2 ? payload.geometry : [payload.from, payload.to];
    const lengthM = polylineLength(geometry);
    const mid = pointAlongPolyline(geometry, lengthM / 2);
    return [mid.lng, mid.lat];
  }
  if (payload.kind === 'upgradeTrack') {
    if (payload.anchor) return [payload.anchor.lng, payload.anchor.lat];
    const segment = state.segments.find((seg) => seg.id === payload.segmentId);
    if (!segment) return null;
    const geometry =
      segment.geometry && segment.geometry.length >= 2 ? segment.geometry : [segment.from, segment.to];
    const lengthM = polylineLength(geometry);
    const mid = pointAlongPolyline(geometry, lengthM / 2);
    return [mid.lng, mid.lat];
  }
  if (payload.kind === 'station' || payload.kind === 'upgradeStation' || payload.kind === 'renovation') {
    const station = state.stations.find((s) => s.id === payload.stationId);
    if (station) return [station.coord.lng, station.coord.lat];
    return null;
  }
  if (payload.kind === 'depot' || payload.kind === 'upgradeDepot') {
    const depot = state.depots.find((d) => d.id === payload.depotId);
    if (depot) return [depot.coord.lng, depot.coord.lat];
    return null;
  }
  if (payload.kind === 'laa') {
    const segment = state.segments.find((seg) => seg.id === payload.segmentId);
    if (!segment) return null;
    const geometry =
      segment.geometry && segment.geometry.length >= 2 ? segment.geometry : [segment.from, segment.to];
    const mid = pointAlongPolyline(geometry, polylineLength(geometry) / 2);
    return [mid.lng, mid.lat];
  }
  if (payload.kind === 'gardu') {
    const gardu = state.gardus.find((g) => g.id === payload.garduId);
    if (gardu) return [gardu.coord.lng, gardu.coord.lat];
    return null;
  }
  if (payload.kind === 'sensor') {
    const sensor = state.sensors.find((s) => s.id === payload.sensorId);
    if (sensor) return [sensor.coord.lng, sensor.coord.lat];
    return null;
  }
  return null;
}

function computeConstructionProgress(state: GameState): ReadonlyArray<ConstructionProgress> {
  const result: ConstructionProgress[] = [];
  for (const project of state.constructionProjects) {
    if (project.status !== 'queued' && project.status !== 'active') continue;
    if (project.totalTicks <= 0) continue;
    const anchor = constructionProgressAnchor(state, project);
    if (!anchor) continue;
    const progress = Math.min(1, Math.max(0, 1 - project.remainingTicks / project.totalTicks));
    result.push({
      id: project.id,
      kind: project.kind,
      anchor,
      remainingTicks: project.remainingTicks,
      totalTicks: project.totalTicks,
      status: project.status as 'queued' | 'active',
      progress: Number.isFinite(progress) ? progress : 0,
    });
  }
  return result;
}

/** Bangun ringkasan armada read-only dari state (murni). */
export function buildFleetSnapshot(state: GameState): SnapshotFleet {
  const units = Object.values(state.fleet.units).slice().sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  const depotUsage: Record<string, SnapshotFleetDepotUsage> = {};
  let totalSlots = 0;
  let usedSlots = 0;
  for (const depot of state.depots) {
    if (depot.status === 'removed') continue;
    const capacity = depotTrackCount(depot);
    const used = computeDepotUsedSlots(state, depot.id);
    totalSlots += capacity;
    usedSlots += used;
    depotUsage[depot.id] = { depotId: depot.id, used, capacity };
  }
  let deliveringCount = 0;
  let idleCount = 0;
  let maintenanceCount = 0;
  let retiredCount = 0;
  for (const unit of units) {
    if (unit.status === 'delivering') deliveringCount += 1;
    else if (unit.status === 'idle' || unit.status === 'assigned' || unit.status === 'shunting') idleCount += 1;
    else if (unit.status === 'maintenance') maintenanceCount += 1;
    else if (unit.status === 'retired') retiredCount += 1;
  }
  return {
    units,
    usedStockByModel: state.fleet.usedStockByModel,
    fleetVersion: state.fleet.fleetVersion,
    totalUnits: units.length,
    deliveringCount,
    idleCount,
    maintenanceCount,
    retiredCount,
    usedSlots,
    totalSlots,
    laaDamageMultiplier: computeLaaDamageMultiplier(state),
    depotUsage,
  };
}

export function buildSnapshot(params: BuildSnapshotParams): Snapshot {
  return {
    state: params.state,
    paused: params.paused,
    speed: params.speed,
    tickMs: params.tickMs,
    ticksPerSec: params.ticksPerSec,
    timestampRealMs: params.timestampRealMs,
    derived: computeDerived(params.state),
    constructionProgress: computeConstructionProgress(params.state),
    signaling: buildSignalingSnapshot(params.state),
    fleet: buildFleetSnapshot(params.state),
  };
}

/** Event simulasi yang dikirim Worker ke UI di luar snapshot. */
export type SimEvent =
  | { readonly type: 'autosaveDue'; readonly tick: number; readonly reason: 'month-close' | 'biweekly' }
  | { readonly type: 'monthClose'; readonly tick: number; readonly monthIndex: number }
  | { readonly type: 'newDay'; readonly tick: number; readonly dayIndex: number }
  | { readonly type: 'fleetDelivered'; readonly tick: number; readonly unitId: string; readonly name: string }
  | { readonly type: 'autoPaused'; readonly reason: 'tab-hidden' }
  | { readonly type: 'autoResumed' }
  | { readonly type: 'catchUpApplied'; readonly caughtUpMs: number; readonly ticks: number }
  | {
      readonly type: 'powerOutStarted';
      readonly tick: number;
      readonly faultId: string;
      readonly segmentId: string;
      readonly repairCost: number;
      readonly durationTicks: number;
      readonly sensorAssisted: boolean;
    }
  | {
      readonly type: 'powerOutResolved';
      readonly tick: number;
      readonly faultId: string;
      readonly segmentId: string;
      readonly repairCost: number;
    }
  | { readonly type: 'error'; readonly message: string };
