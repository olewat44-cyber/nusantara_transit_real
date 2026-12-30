/**
 * stations/index.ts — Rumus & aturan stasiun dan depo (SYS-05) — murni.
 *
 * Semua konstanta berasal dari balance.ts. Modul ini tidak menyentuh state global;
 * fungsi menerima objek domain dan mengembalikan salinan baru.
 */

import {
  DEPOT_DEFAULT_NAME_PREFIX,
  DEPOT_LARGE_SLOTS,
  DEPOT_SMALL_SLOTS,
  DEPOT_UPGRADE_ADDED_SLOTS,
  MAX_DEPOT_TRACKS,
  MAX_STATION_TRACKS,
  MIN_DEPOT_TRACKS,
  MIN_STATION_TRACKS,
  STATION_ACCESSIBILITY_COMFORT,
  STATION_ACCESSIBILITY_DWELL_MULT,
  STATION_BASE_COMFORT,
  STATION_BASE_DWELL_SEC,
  STATION_CLOSURE_RISK_THRESHOLD,
  STATION_CONDITION_DECAY_CRISIS_PER_DAY,
  STATION_CONDITION_DECAY_PER_DAY,
  STATION_CONDITION_LOW_DWELL_MULT,
  STATION_CONDITION_LOW_THRESHOLD,
  STATION_DEFAULT_NAME_PREFIX,
  STATION_DWELL_BOARDING_SEC,
  STATION_DWELL_BOARDING_STEP,
  STATION_ENTRY_EXIT_SEC_DEFAULT,
  STATION_ENTRY_EXIT_SEC_MAX,
  STATION_ENTRY_EXIT_SEC_MIN,
  STATION_GATE_CAPACITY_MULT,
  STATION_GATE_DWELL_MULT,
  STATION_INITIAL_CONDITION,
  STATION_MAX_SIDING_TRACKS,
  STATION_MIN_DISTANCE_M,
  STATION_NAME_MAX_LEN,
  STATION_NAME_MIN_LEN,
  STATION_PAX_PER_TRACK_PER_HOUR,
  STATION_PLATFORM_UPGRADE_COMFORT,
  STATION_PLATFORM_UPGRADE_QUEUE_MULT,
  STATION_QUEUE_PER_TRACK,
  STATION_THROUGH_TRACK_MIN_PLATFORMS,
  STATION_UPGRADE_CAPACITY_FACTOR,
  STATION_UPGRADE_DWELL_FACTOR,
  DEPOT_MIN_DISTANCE_M,
  DEPOT_NAME_MAX_LEN,
  STATION_UPGRADES,
} from '../balance';
import type { StationUpgradeId } from '../balance';
import type {
  Coord,
  Depot,
  DepotKind,
  RegionData,
  Station,
  StationMode,
  StationPlatformPolicy,
  ZoneData,
} from '../types';
import { distanceMeters } from '../network/geometry';
import type { TerrainProbe } from '../network/probe';

export type PlacementIssueCode =
  | 'OUTSIDE_REGION'
  | 'IN_WATER'
  | 'TOO_CLOSE_STATION'
  | 'TOO_CLOSE_DEPOT'
  | 'NAME_INVALID'
  | 'NAME_DUPLICATE';

export interface PlacementIssue {
  readonly code: PlacementIssueCode;
  readonly message: string;
}

export function hasUpgrade(station: Pick<Station, 'upgrades'>, id: StationUpgradeId): boolean {
  return station.upgrades.includes(id);
}

/** Kapasitas penumpang per jam (jalur platform × 4.000 × gerbang otomatis 1,05; −20% saat upgrade). */
export function stationCapacityPerHour(
  station: Pick<Station, 'platformTracks' | 'upgrades' | 'isUpgrading'>,
): number {
  const base = station.platformTracks * STATION_PAX_PER_TRACK_PER_HOUR;
  let capacity = hasUpgrade(station, 'automatedGate') ? base * STATION_GATE_CAPACITY_MULT : base;
  if (station.isUpgrading === true) capacity *= STATION_UPGRADE_CAPACITY_FACTOR;
  return Math.round(capacity);
}

/** Kapasitas antrean (jalur platform × 1.000; upgrade peron ×1,5). */
export function stationQueueCapacity(station: Pick<Station, 'platformTracks' | 'upgrades'>): number {
  const base = station.platformTracks * STATION_QUEUE_PER_TRACK;
  return hasUpgrade(station, 'platformUpgrade') ? Math.round(base * STATION_PLATFORM_UPGRADE_QUEUE_MULT) : base;
}

/** Nilai kenyamanan dasar + upgrade. */
export function stationComfort(station: Pick<Station, 'upgrades'>): number {
  let comfort = STATION_BASE_COMFORT;
  if (hasUpgrade(station, 'platformUpgrade')) comfort += STATION_PLATFORM_UPGRADE_COMFORT;
  if (hasUpgrade(station, 'accessibility')) comfort += STATION_ACCESSIBILITY_COMFORT;
  return comfort;
}

/** Waktu naik-turun (dwell) kereta di stasiun (detik) untuk sejumlah penumpang naik. */
export function stationDwellSec(
  station: Pick<Station, 'mode' | 'upgrades' | 'condition' | 'isUpgrading'>,
  boardingPax = 0,
): number {
  let dwell = STATION_BASE_DWELL_SEC[station.mode];
  const steps = Math.max(0, Math.ceil(boardingPax / STATION_DWELL_BOARDING_STEP));
  dwell += steps * STATION_DWELL_BOARDING_SEC;
  if (hasUpgrade(station, 'accessibility')) dwell *= STATION_ACCESSIBILITY_DWELL_MULT;
  if (hasUpgrade(station, 'automatedGate')) dwell *= STATION_GATE_DWELL_MULT;
  if (station.condition < STATION_CONDITION_LOW_THRESHOLD) dwell *= STATION_CONDITION_LOW_DWELL_MULT;
  if (station.isUpgrading === true) dwell *= STATION_UPGRADE_DWELL_FACTOR;
  return Math.round(dwell);
}

/** Waktu masuk/keluar stasiun (detik) — 60..120, turun bila aksesibilitas ada. */
export function stationEntryExitSec(station: Pick<Station, 'upgrades'>): number {
  const base = hasUpgrade(station, 'accessibility')
    ? STATION_ENTRY_EXIT_SEC_DEFAULT * STATION_ACCESSIBILITY_DWELL_MULT
    : STATION_ENTRY_EXIT_SEC_DEFAULT;
  return Math.round(Math.min(STATION_ENTRY_EXIT_SEC_MAX, Math.max(STATION_ENTRY_EXIT_SEC_MIN, base)));
}

/**
 * Throughput lintas kereta per jam = 3600 / (dwell + waktu masuk/keluar) × jalur platform
 * × faktor kondisi (0,5..1). Dwell sudah memperhitungkan efek upgrade berjalan.
 */
export function stationThroughputPerHour(
  station: Pick<Station, 'mode' | 'platformTracks' | 'upgrades' | 'condition' | 'isUpgrading'>,
): number {
  const conditionFactor = Math.max(0.5, Math.min(1, station.condition / STATION_INITIAL_CONDITION));
  const dwell = stationDwellSec(station, 0);
  const entryExit = stationEntryExitSec(station);
  const cycleSec = Math.max(1, dwell + entryExit);
  return Math.round((3600 / cycleSec) * station.platformTracks * conditionFactor);
}

export function isAtClosureRisk(condition: number): boolean {
  return condition < STATION_CLOSURE_RISK_THRESHOLD;
}

export interface UpgradeCheck {
  readonly ok: boolean;
  readonly reason?: string;
}

/** Validasi jumlah jalur peron stasiun saat dibangun/di-upgrade (2 s.d. 6 jalur). */
export function validateStationTracks(tracks: number): UpgradeCheck {
  if (!Number.isFinite(tracks) || !Number.isInteger(tracks)) {
    return { ok: false, reason: 'Jumlah jalur peron harus bilangan bulat.' };
  }
  if (tracks < MIN_STATION_TRACKS) {
    return { ok: false, reason: `Jumlah jalur peron minimal ${MIN_STATION_TRACKS} (diminta ${tracks}).` };
  }
  if (tracks > MAX_STATION_TRACKS) {
    return { ok: false, reason: `Jumlah jalur peron maksimal ${MAX_STATION_TRACKS} (diminta ${tracks}).` };
  }
  return { ok: true };
}

/** Validasi jumlah jalur/slot depo saat dibangun/di-upgrade (6 s.d. 28 jalur). */
export function validateDepotTracks(tracks: number): UpgradeCheck {
  if (!Number.isFinite(tracks) || !Number.isInteger(tracks)) {
    return { ok: false, reason: 'Jumlah jalur depo harus bilangan bulat.' };
  }
  if (tracks < MIN_DEPOT_TRACKS) {
    return { ok: false, reason: `Jumlah jalur depo minimal ${MIN_DEPOT_TRACKS} (diminta ${tracks}).` };
  }
  if (tracks > MAX_DEPOT_TRACKS) {
    return { ok: false, reason: `Jumlah jalur depo maksimal ${MAX_DEPOT_TRACKS} (diminta ${tracks}).` };
  }
  return { ok: true };
}

/** Jumlah jalur/slot depo saat ini (dijepit 6..28; save lama 18 slot tetap valid). */
export function depotTrackCount(depot: Pick<Depot, 'slots'>): number {
  const raw = Number.isFinite(depot.slots) && depot.slots > 0 ? Math.round(depot.slots) : MIN_DEPOT_TRACKS;
  return Math.min(MAX_DEPOT_TRACKS, Math.max(MIN_DEPOT_TRACKS, raw));
}

/** Target jalur default upgrade depo (kompatibel lama: 6 → 18 alias +12 jalur, dibatasi 28). */
export function defaultDepotUpgradeTarget(depot: Pick<Depot, 'slots'>): number {
  return Math.min(MAX_DEPOT_TRACKS, depotTrackCount(depot) + DEPOT_UPGRADE_ADDED_SLOTS);
}

/** Cek apakah upgrade jalur depo ke `targetTracks` boleh dilakukan (wajib `active`). */
export function canUpgradeDepot(
  depot: Pick<Depot, 'status' | 'slots' | 'upgradingProjectId'>,
  targetTracks: number,
): UpgradeCheck {
  if (depot.status === 'constructing') {
    return { ok: false, reason: 'Tunggu pembangunan depo selesai sebelum upgrade jalur.' };
  }
  if (depot.status !== 'active') {
    return { ok: false, reason: 'Depo belum beroperasi.' };
  }
  if (depot.upgradingProjectId !== null) {
    return { ok: false, reason: 'Masih ada upgrade yang berjalan di depo ini.' };
  }
  const range = validateDepotTracks(targetTracks);
  if (!range.ok) return range;
  const current = depotTrackCount(depot);
  if (targetTracks === current && current >= MAX_DEPOT_TRACKS) {
    return { ok: false, reason: `Jalur depo sudah maksimum (${MAX_DEPOT_TRACKS}).` };
  }
  if (targetTracks <= current) {
    return {
      ok: false,
      reason: `Target jalur (${targetTracks}) harus lebih besar dari jalur saat ini (${current}).`,
    };
  }
  return { ok: true };
}

/** Selisih jalur upgrade stasiun (addPlatform); default +1 jalur. */
export function stationPlatformUpgradeDelta(
  station: Pick<Station, 'platformTracks'>,
  targetTracks?: number,
): number {
  const current = station.platformTracks;
  const target = targetTracks === undefined ? current + 1 : Math.round(targetTracks);
  return target - current;
}

/** Cek apakah upgrade boleh dibeli untuk stasiun saat ini. */
export function canApplyStationUpgrade(
  station: Pick<Station, 'status' | 'platformTracks' | 'sidingTracks' | 'upgrades' | 'upgradingProjectId'>,
  upgradeId: StationUpgradeId,
  targetTracks?: number,
): UpgradeCheck {
  if (station.status === 'constructing') {
    return { ok: false, reason: 'Tunggu pembangunan stasiun selesai sebelum upgrade jalur.' };
  }
  if (station.status !== 'active') {
    return { ok: false, reason: 'Stasiun belum beroperasi.' };
  }
  if (station.upgradingProjectId !== null) {
    return { ok: false, reason: 'Masih ada upgrade yang berjalan di stasiun ini.' };
  }
  const spec = STATION_UPGRADES[upgradeId];
  if (!spec) return { ok: false, reason: 'Upgrade tidak dikenal.' };
  if (upgradeId === 'addPlatform') {
    if (station.platformTracks >= MAX_STATION_TRACKS) {
      return { ok: false, reason: `Jalur platform sudah maksimum (${MAX_STATION_TRACKS}).` };
    }
    const target = targetTracks === undefined ? station.platformTracks + 1 : targetTracks;
    const range = validateStationTracks(target);
    if (!range.ok) return range;
    if (target <= station.platformTracks) {
      return {
        ok: false,
        reason: `Target jalur (${target}) harus lebih besar dari jalur saat ini (${station.platformTracks}).`,
      };
    }
    return { ok: true };
  }
  if (upgradeId === 'addSiding') {
    if (station.sidingTracks >= STATION_MAX_SIDING_TRACKS) {
      return { ok: false, reason: `Jalur simpan sudah maksimum (${STATION_MAX_SIDING_TRACKS}).` };
    }
    return { ok: true };
  }
  if (station.upgrades.includes(upgradeId)) {
    return { ok: false, reason: 'Fasilitas ini sudah terpasang.' };
  }
  return { ok: true };
}

/** Terapkan efek upgrade yang sudah selesai dibangun; buildCost ditambah biaya proyek. */
export function applyStationUpgrade(
  station: Station,
  upgradeId: StationUpgradeId,
  cost: number,
  targetTracks?: number,
): Station {
  const upgrades = station.upgrades.includes(upgradeId)
    ? station.upgrades
    : [...station.upgrades, upgradeId];
  const requestedTracks =
    upgradeId === 'addPlatform'
      ? targetTracks === undefined
        ? station.platformTracks + 1
        : Math.round(targetTracks)
      : station.platformTracks;
  const platformTracks =
    upgradeId === 'addPlatform'
      ? Math.min(MAX_STATION_TRACKS, Math.max(station.platformTracks, requestedTracks))
      : station.platformTracks;
  const sidingTracks =
    upgradeId === 'addSiding'
      ? Math.min(STATION_MAX_SIDING_TRACKS, station.sidingTracks + 1)
      : station.sidingTracks;
  const hasThroughTrack = platformTracks >= STATION_THROUGH_TRACK_MIN_PLATFORMS;
  return {
    ...station,
    upgrades,
    platformTracks,
    sidingTracks,
    hasThroughTrack,
    comfort: stationComfort({ upgrades }),
    buildCost: station.buildCost + cost,
    upgradingProjectId: null,
    isUpgrading: false,
  };
}

/** Terapkan penyelesaian renovasi: kondisi kembali 100, tidak berisiko tutup. */
export function applyStationRenovation(station: Station): Station {
  return {
    ...station,
    condition: STATION_INITIAL_CONDITION,
    atClosureRisk: false,
    upgradingProjectId: null,
    isUpgrading: false,
  };
}

/** Terapkan penyelesaian upgrade jalur depo (default +12 jalur alias 6 → 18, maksimum 28 jalur). */
export function applyDepotUpgrade(depot: Depot, cost: number, targetTracks?: number): Depot {
  const current = depotTrackCount(depot);
  const requested = targetTracks === undefined ? current + DEPOT_UPGRADE_ADDED_SLOTS : Math.round(targetTracks);
  const slots = Math.min(MAX_DEPOT_TRACKS, Math.max(current, requested));
  return {
    ...depot,
    kind: slots > DEPOT_SMALL_SLOTS ? 'large' : depot.kind,
    slots,
    buildCost: depot.buildCost + cost,
    upgradingProjectId: null,
  };
}

export function initialStationCondition(): number {
  return STATION_INITIAL_CONDITION;
}

/**
 * Degradasi kondisi harian semua stasiun aktif.
 * Normal 0,05/hari; saat krisis pemeliharaan (maintenanceCrisis) 0,15/hari.
 * `atClosureRisk` = kondisi < 25.
 */
export function degradeStationsDaily(
  stations: ReadonlyArray<Station>,
  maintenanceCrisis: boolean,
): { readonly stations: ReadonlyArray<Station>; readonly changed: boolean } {
  const decay = maintenanceCrisis ? STATION_CONDITION_DECAY_CRISIS_PER_DAY : STATION_CONDITION_DECAY_PER_DAY;
  let changed = false;
  const next = stations.map((station) => {
    if (station.status !== 'active') return station;
    const condition = Math.max(0, Math.round((station.condition - decay) * 1000) / 1000);
    const atClosureRisk = isAtClosureRisk(condition);
    if (condition === station.condition && atClosureRisk === station.atClosureRisk) return station;
    changed = true;
    return { ...station, condition, atClosureRisk };
  });
  return { stations: changed ? next : stations, changed };
}

export function stationModeLabel(mode: StationMode): string {
  return mode === 'KAJJ' ? 'KA Jarak Jauh' : 'KRL Commuter';
}

export const STATION_PLATFORM_POLICIES: ReadonlyArray<StationPlatformPolicy> = [
  'auto',
  'prefer-1',
  'prefer-2',
  'prefer-3',
  'prefer-4',
  'prefer-5',
  'prefer-6',
];

// ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
// Penempatan & penamaan
// ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━

/** Zona terdekat dari titik (berdasarkan pusat zona; lalu poligon). */
export function nearestZone(region: RegionData | null, coord: Coord): ZoneData | null {
  if (!region || region.zones.length === 0) return null;
  let best: ZoneData | null = null;
  let bestDist = Number.POSITIVE_INFINITY;
  for (const zone of region.zones) {
    const d = distanceMeters(coord, zone.center);
    if (d < bestDist) {
      bestDist = d;
      best = zone;
    }
  }
  return best;
}

/** Nama stasiun default dari zona terdekat; dijamin unik terhadap stasiun yang ada. */
export function defaultStationName(region: RegionData | null, coord: Coord, existing: ReadonlyArray<Station>): string {
  const zone = nearestZone(region, coord);
  const base = zone ? `${STATION_DEFAULT_NAME_PREFIX} ${zone.id}` : `${STATION_DEFAULT_NAME_PREFIX} Baru`;
  return uniqueName(base, existing.map((s) => s.name), STATION_NAME_MAX_LEN);
}

export function defaultDepotName(existing: ReadonlyArray<Depot>): string {
  const names = new Set(existing.map((d) => d.name));
  let n = existing.length + 1;
  while (names.has(`${DEPOT_DEFAULT_NAME_PREFIX} ${n}`)) n += 1;
  return `${DEPOT_DEFAULT_NAME_PREFIX} ${n}`;
}

function uniqueName(base: string, existingNames: ReadonlyArray<string>, maxLen: number): string {
  const trimmed = base.trim().slice(0, maxLen);
  const names = new Set(existingNames);
  if (!names.has(trimmed)) return trimmed;
  let n = 2;
  while (n < 1000) {
    const suffix = ` ${n}`;
    const candidate = `${trimmed.slice(0, Math.max(1, maxLen - suffix.length))}${suffix}`;
    if (!names.has(candidate)) return candidate;
    n += 1;
  }
  return trimmed;
}

export function validateStationName(
  raw: string | undefined,
  existing: ReadonlyArray<Station>,
  ignoreId?: string,
): { readonly ok: true; readonly name: string } | { readonly ok: false; readonly issue: PlacementIssue } {
  if (raw === undefined) return { ok: true, name: '' };
  const name = raw.trim().replace(/\s+/g, ' ');
  if (name.length < STATION_NAME_MIN_LEN || name.length > STATION_NAME_MAX_LEN) {
    return {
      ok: false,
      issue: {
        code: 'NAME_INVALID',
        message: `Nama stasiun harus ${STATION_NAME_MIN_LEN}–${STATION_NAME_MAX_LEN} karakter.`,
      },
    };
  }
  if (existing.some((station) => station.id !== ignoreId && station.name.toLowerCase() === name.toLowerCase())) {
    return { ok: false, issue: { code: 'NAME_DUPLICATE', message: 'Nama stasiun sudah dipakai.' } };
  }
  return { ok: true, name };
}

export function validateDepotName(
  raw: string | undefined,
  existing: ReadonlyArray<Depot>,
  ignoreId?: string,
): { readonly ok: true; readonly name: string } | { readonly ok: false; readonly issue: PlacementIssue } {
  if (raw === undefined) return { ok: true, name: '' };
  const name = raw.trim().replace(/\s+/g, ' ');
  if (name.length < 1 || name.length > DEPOT_NAME_MAX_LEN) {
    return { ok: false, issue: { code: 'NAME_INVALID', message: `Nama depo harus 1–${DEPOT_NAME_MAX_LEN} karakter.` } };
  }
  if (existing.some((depot) => depot.id !== ignoreId && depot.name.toLowerCase() === name.toLowerCase())) {
    return { ok: false, issue: { code: 'NAME_DUPLICATE', message: 'Nama depo sudah dipakai.' } };
  }
  return { ok: true, name };
}

/** Validasi penempatan stasiun: di dalam wilayah, di daratan, tidak terlalu dekat stasiun lain. */
export function validateStationPlacement(
  coord: Coord,
  probe: TerrainProbe,
  stations: ReadonlyArray<Station>,
): ReadonlyArray<PlacementIssue> {
  const issues: PlacementIssue[] = [];
  if (!probe.isInsideRegion(coord)) {
    issues.push({ code: 'OUTSIDE_REGION', message: 'Stasiun berada di luar wilayah terbuka (R0).' });
  } else if (!probe.isOnLand(coord)) {
    issues.push({ code: 'IN_WATER', message: 'Stasiun harus dibangun di daratan, bukan di perairan.' });
  }
  for (const station of stations) {
    if (station.status === 'removed') continue;
    if (distanceMeters(coord, station.coord) < STATION_MIN_DISTANCE_M) {
      issues.push({
        code: 'TOO_CLOSE_STATION',
        message: `Jarak minimum antar-stasiun ${STATION_MIN_DISTANCE_M} m (terlalu dekat dengan ${station.name}).`,
      });
      break;
    }
  }
  return issues;
}

/** Validasi penempatan depo: di dalam wilayah, di daratan, tidak terlalu dekat depo lain. */
export function validateDepotPlacement(
  coord: Coord,
  probe: TerrainProbe,
  depots: ReadonlyArray<Depot>,
): ReadonlyArray<PlacementIssue> {
  const issues: PlacementIssue[] = [];
  if (!probe.isInsideRegion(coord)) {
    issues.push({ code: 'OUTSIDE_REGION', message: 'Depo berada di luar wilayah terbuka (R0).' });
  } else if (!probe.isOnLand(coord)) {
    issues.push({ code: 'IN_WATER', message: 'Depo harus dibangun di daratan, bukan di perairan.' });
  }
  for (const depot of depots) {
    if (depot.status === 'removed') continue;
    if (distanceMeters(coord, depot.coord) < DEPOT_MIN_DISTANCE_M) {
      issues.push({
        code: 'TOO_CLOSE_DEPOT',
        message: `Jarak minimum antar-depo ${DEPOT_MIN_DISTANCE_M} m (terlalu dekat dengan ${depot.name}).`,
      });
      break;
    }
  }
  return issues;
}

export function depotBaseSlots(kind: DepotKind): number {
  return kind === 'large' ? DEPOT_LARGE_SLOTS : DEPOT_SMALL_SLOTS;
}

/** Jumlah jalur/slot 1 jalur depo = 1 slot rangkaian (Tahap 4). */
export function depotSlotCapacity(depot: Pick<Depot, 'slots'>): number {
  return depotTrackCount(depot);
}
