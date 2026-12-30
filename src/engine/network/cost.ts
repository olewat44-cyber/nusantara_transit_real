/**
 * cost.ts — Kalkulator biaya & waktu konstruksi rel, upgrade, pembongkaran, stasiun & depo.
 * Semua konstanta berasal dari balance.ts. Uang selalu integer rupiah aman.
 */

import {
  DEPOT_UPGRADE_ADDED_SLOTS,
  LAA_COST_PER_KM,
  STATION_MAJOR_REPAIR_COST,
  STATION_MAJOR_REPAIR_DAYS,
  STATION_RENOVATE_COST_RATE,
  STATION_RENOVATE_DAYS,
  STATION_SELL_REFUND_RATE,
  projectPaceTicks,
  STATION_BOOK_VALUE_RATE,
  STATION_DESIGN_LIFE_YEARS,
  SWITCH_COST_CROSSOVER,
  SWITCH_COST_SINGLE,
  TICKS_PER_YEAR,
  TRACK_BASE_COST_PER_KM,
  TRACK_BASE_COST_PER_KM_DOUBLE,
  TRACK_BUILD_KM_PER_DAY,
  TRACK_CANCEL_REFUND_RATE,
  TRACK_CONSTRUCTION_COST_FACTOR,
  TRACK_CONSTRUCTION_TIME_FACTOR,
  TRACK_DEMOLISH_COST_RATE,
  TRACK_MIN_BUILD_DAYS,
  TRACK_MIN_PROJECT_COST,
  TRACK_TERRAIN_COST_FACTOR,
  TRACK_UPGRADE_CLOSED_TIME_RATE,
  TRACK_UPGRADE_COST_RATE,
  TRACK_UPGRADE_LAA_COST_RATE,
  TRACK_UPGRADE_TIME_RATE,
  ASSET_DESIGN_LIFE_YEARS,
  DEPOT_BOOK_VALUE_RATE,
  TRACK_BOOK_VALUE_RATE,
  constructionCostMult,
  constructionTimeMult,
  depotBuildDays,
  depotBuildPrice,
  depotDefaultTracks,
  depotUpgradeDays,
  depotUpgradePrice,
  stationBuildDays,
  stationBuildPrice,
  stationUpgradeDays,
  stationUpgradePrice,
} from '../balance';
import type { DepotKind, Difficulty, ProjectPace, StationUpgradeId, TrackTerrainClass } from '../balance';

export { constructionCostMult, constructionTimeMult } from '../balance';
import type {
  ConstructionProject,
  Segment,
  SwitchKind,
  TerrainShare,
  TrackStructureKind,
  TrackTracks,
} from '../types';

export interface TrackEstimateParams {
  readonly shares: ReadonlyArray<TerrainShare>;
  readonly tracks: TrackTracks;
  readonly structure: TrackStructureKind;
  readonly switchKinds?: ReadonlyArray<SwitchKind>;
  readonly difficulty: Difficulty;
  readonly instantConstruction: boolean;
  /** Tempo proyek aktif (default `fast` dari `balance.ts`). */
  readonly projectPace?: ProjectPace;
}

export interface TrackEstimate {
  readonly cost: number;
  readonly days: number;
  readonly totalTicks: number;
  /** Biaya sebelum pengali kesulitan & lantai minimum. */
  readonly rawCost: number;
  readonly switchCost: number;
  readonly baseCost: number;
}

export function trackBaseCostPerKm(tracks: TrackTracks): number {
  return tracks === 2 ? TRACK_BASE_COST_PER_KM_DOUBLE : TRACK_BASE_COST_PER_KM;
}

export function trackTerrainFactor(terrain: TrackTerrainClass): number {
  return TRACK_TERRAIN_COST_FACTOR[terrain];
}

export function trackCostFactor(structure: TrackStructureKind): number {
  return TRACK_CONSTRUCTION_COST_FACTOR[structure];
}

export function trackTimeFactor(structure: TrackStructureKind): number {
  return TRACK_CONSTRUCTION_TIME_FACTOR[structure];
}

export function switchCost(kind: SwitchKind): number {
  return kind === 'crossover' ? SWITCH_COST_CROSSOVER : SWITCH_COST_SINGLE;
}

/**
 * Hari permainan → tick dengan tempo proyek aktif; 0 bila konstruksi instan (Sandbox).
 * `projectPace` default `fast` (0,25×) — sumber tunggal `projectPaceTicks` di balance.ts.
 */
export function daysToTicks(
  days: number,
  instantConstruction: boolean,
  projectPace?: ProjectPace,
): number {
  return projectPaceTicks(days, instantConstruction, projectPace);
}

/**
 * Estimasi biaya & waktu satu tarikan rel.
 * cost = max(Rp1 M, round((Σ basePerKm × subKm × fKonstruksi × fMedan + switchCost) × costMult))
 * days = max(0,25, Σ((subKm / 4) × fWaktuKonstruksi × fMedan) × timeMult)
 */
export function estimateTrack(params: TrackEstimateParams): TrackEstimate {
  const basePerKm = trackBaseCostPerKm(params.tracks);
  const fCost = trackCostFactor(params.structure);
  const fTime = trackTimeFactor(params.structure);
  const costMult = constructionCostMult(params.difficulty);
  const timeMult = constructionTimeMult(params.difficulty);

  let rawCost = 0;
  let rawDays = 0;
  for (const share of params.shares) {
    const subKm = Math.max(0, share.lengthM) / 1000;
    const fMedan = trackTerrainFactor(share.terrain);
    rawCost += basePerKm * subKm * fCost * fMedan;
    rawDays += (subKm / TRACK_BUILD_KM_PER_DAY) * fTime * fMedan;
  }
  const switches = params.switchKinds ?? [];
  let switchTotal = 0;
  for (const kind of switches) switchTotal += switchCost(kind);

  const cost = Math.max(TRACK_MIN_PROJECT_COST, Math.round((rawCost + switchTotal) * costMult));
  const days = Math.max(TRACK_MIN_BUILD_DAYS, rawDays * timeMult);
  const totalTicks = daysToTicks(days, params.instantConstruction, params.projectPace);
  return {
    cost,
    days,
    totalTicks,
    rawCost,
    switchCost: switchTotal,
    baseCost: Math.round(rawCost * costMult),
  };
}

/** Biaya LAA satu segmen (hook Tahap 3; dipakai penyesuaian upgrade segmen terlistriki). */
export function segmentLaaCost(segment: Pick<Segment, 'lengthM' | 'structure'>, difficulty: Difficulty): number {
  const km = Math.max(0, segment.lengthM) / 1000;
  return Math.round(LAA_COST_PER_KM * km * trackCostFactor(segment.structure) * constructionCostMult(difficulty));
}

/** Biaya membangun double track untuk geometri segmen yang sama (tanpa wesel). */
export function doubleTrackCostOfSegment(
  segment: Pick<Segment, 'terrainMix' | 'structure' | 'electrified' | 'lengthM'>,
  difficulty: Difficulty,
): TrackEstimate {
  return estimateTrack({
    shares: segment.terrainMix,
    tracks: 2,
    structure: segment.structure,
    switchKinds: [],
    difficulty,
    instantConstruction: false,
  });
}

export interface UpgradeTrackEstimate {
  readonly cost: number;
  readonly days: number;
  readonly totalTicks: number;
  readonly doubleTrackCost: number;
  readonly doubleTrackDays: number;
  readonly laaAdjustment: number;
}

/**
 * Upgrade single → double:
 * biaya = round(0,80 × biaya double track segmen yang sama) + (terlistriki ? 25% biaya LAA segmen : 0)
 * waktu = 0,70 × waktu double track; tutup jalur → 0,50 × waktu upgrade.
 */
export function estimateUpgradeTrack(params: {
  readonly segment: Pick<Segment, 'terrainMix' | 'structure' | 'electrified' | 'lengthM'>;
  readonly difficulty: Difficulty;
  readonly instantConstruction: boolean;
  readonly closeTrack: boolean;
  readonly projectPace?: ProjectPace;
}): UpgradeTrackEstimate {
  const doubleEst = doubleTrackCostOfSegment(params.segment, params.difficulty);
  const laaAdjustment = params.segment.electrified
    ? Math.round(segmentLaaCost(params.segment, params.difficulty) * TRACK_UPGRADE_LAA_COST_RATE)
    : 0;
  const cost = Math.round(doubleEst.cost * TRACK_UPGRADE_COST_RATE) + laaAdjustment;
  const baseDays = doubleEst.days * TRACK_UPGRADE_TIME_RATE;
  const days = params.closeTrack ? baseDays * TRACK_UPGRADE_CLOSED_TIME_RATE : baseDays;
  const totalTicks = daysToTicks(days, params.instantConstruction, params.projectPace);
  return {
    cost,
    days,
    totalTicks,
    doubleTrackCost: doubleEst.cost,
    doubleTrackDays: doubleEst.days,
    laaAdjustment,
  };
}

/** Biaya bongkar rel = 10% buildCost asli segmen; refund 0. */
export function demolishTrackCost(segment: Pick<Segment, 'buildCost'>): number {
  return Math.round(segment.buildCost * TRACK_DEMOLISH_COST_RATE);
}

/** Refund pembatalan proyek queued = 50% biaya proyek. */
export function cancelProjectRefund(project: Pick<ConstructionProject, 'cost'>): number {
  return Math.round(project.cost * TRACK_CANCEL_REFUND_RATE);
}

// ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━ Stasiun & Depo ━━━━━━━━━━━━━━━━━━━━━━━━━━━━

/** Biaya bangun stasiun — delegasi ke kalkulator sumber tunggal `balance.ts`. */
export function stationBuildCost(difficulty: Difficulty, tracks?: number): number {
  return stationBuildPrice(difficulty, tracks);
}

export function stationBuildTicks(
  difficulty: Difficulty,
  instantConstruction: boolean,
  tracks?: number,
  projectPace?: ProjectPace,
): number {
  return daysToTicks(stationBuildDays(tracks) * constructionTimeMult(difficulty), instantConstruction, projectPace);
}

export function stationUpgradeCost(upgradeId: StationUpgradeId, difficulty: Difficulty, steps?: number): number {
  return stationUpgradePrice(upgradeId, difficulty, steps);
}

export function stationUpgradeTicks(
  upgradeId: StationUpgradeId,
  difficulty: Difficulty,
  instantConstruction: boolean,
  steps?: number,
  projectPace?: ProjectPace,
): number {
  return daysToTicks(
    stationUpgradeDays(upgradeId, steps) * constructionTimeMult(difficulty),
    instantConstruction,
    projectPace,
  );
}

/** Renovasi = 30% buildCost stasiun (buildCost sudah termasuk pengali); waktu 3 hari × timeMult. */
export function stationRenovateCost(buildCost: number): number {
  return Math.round(buildCost * STATION_RENOVATE_COST_RATE);
}

export function stationRenovateTicks(
  difficulty: Difficulty,
  instantConstruction: boolean,
  projectPace?: ProjectPace,
): number {
  return daysToTicks(STATION_RENOVATE_DAYS * constructionTimeMult(difficulty), instantConstruction, projectPace);
}

export function stationMajorRepairCost(difficulty: Difficulty): number {
  return Math.round(STATION_MAJOR_REPAIR_COST * constructionCostMult(difficulty));
}

export function stationMajorRepairTicks(
  difficulty: Difficulty,
  instantConstruction: boolean,
  projectPace?: ProjectPace,
): number {
  return daysToTicks(STATION_MAJOR_REPAIR_DAYS * constructionTimeMult(difficulty), instantConstruction, projectPace);
}

/** Nilai buku aset linear terhadap umur desain. */
export function assetBookValue(
  buildCost: number,
  builtAtTick: number | null,
  currentTick: number,
  bookRate: number,
  lifeYears: number,
): number {
  if (builtAtTick === null) return 0;
  const ageYears = Math.max(0, (currentTick - builtAtTick) / TICKS_PER_YEAR);
  return Math.round(bookRate * buildCost * Math.max(0, 1 - ageYears / lifeYears));
}

/** Nilai buku stasiun = round(0,70 × buildCost × max(0, 1 − umurTahun / 30)). */
export function stationBookValue(
  station: { readonly buildCost: number; readonly builtAtTick: number | null },
  currentTick: number,
): number {
  return assetBookValue(station.buildCost, station.builtAtTick, currentTick, STATION_BOOK_VALUE_RATE, STATION_DESIGN_LIFE_YEARS);
}

/** Refund jual stasiun = 40% nilai buku. */
export function stationSellRefund(station: { buildCost: number; builtAtTick: number | null }, currentTick: number): number {
  return Math.round(stationBookValue(station, currentTick) * STATION_SELL_REFUND_RATE);
}

export function segmentBookValue(segment: Pick<Segment, 'buildCost' | 'builtAtTick'>, currentTick: number): number {
  return assetBookValue(segment.buildCost, segment.builtAtTick, currentTick, TRACK_BOOK_VALUE_RATE, ASSET_DESIGN_LIFE_YEARS);
}

export function depotBookValue(depot: { buildCost: number; builtAtTick: number | null }, currentTick: number): number {
  return assetBookValue(depot.buildCost, depot.builtAtTick, currentTick, DEPOT_BOOK_VALUE_RATE, ASSET_DESIGN_LIFE_YEARS);
}

function depotTracksOf(kind: DepotKind, tracks: number | undefined): number {
  return typeof tracks === 'number' && Number.isFinite(tracks) && tracks > 0
    ? Math.round(tracks)
    : depotDefaultTracks(kind);
}

/** Biaya bangun depo — delegasi ke kalkulator sumber tunggal `balance.ts`. */
export function depotBuildCost(kind: DepotKind, difficulty: Difficulty, tracks?: number): number {
  return depotBuildPrice(depotTracksOf(kind, tracks), difficulty);
}

export function depotBuildTicks(
  kind: DepotKind,
  difficulty: Difficulty,
  instantConstruction: boolean,
  tracks?: number,
  projectPace?: ProjectPace,
): number {
  return daysToTicks(
    depotBuildDays(depotTracksOf(kind, tracks)) * constructionTimeMult(difficulty),
    instantConstruction,
    projectPace,
  );
}

/** Jumlah jalur tambahan default upgrade depo lama (6 → 18 = +12 jalur). */
export function depotUpgradeDefaultDelta(): number {
  return DEPOT_UPGRADE_ADDED_SLOTS;
}

/** Biaya upgrade depo proporsional per tambahan jalur (default +12 jalur = DEPOT_UPGRADE_COST). */
export function depotUpgradeCost(difficulty: Difficulty, deltaTracks: number = DEPOT_UPGRADE_ADDED_SLOTS): number {
  return depotUpgradePrice(deltaTracks, difficulty);
}

export function depotUpgradeTicks(
  difficulty: Difficulty,
  instantConstruction: boolean,
  deltaTracks: number = DEPOT_UPGRADE_ADDED_SLOTS,
  projectPace?: ProjectPace,
): number {
  return daysToTicks(
    depotUpgradeDays(deltaTracks) * constructionTimeMult(difficulty),
    instantConstruction,
    projectPace,
  );
}

/** Uang selalu integer rupiah aman. */
export function safeMoney(value: number): number {
  if (!Number.isFinite(value)) return 0;
  const rounded = Math.round(value);
  const limit = Number.MAX_SAFE_INTEGER - 1;
  return Math.min(limit, Math.max(-limit, rounded));
}
