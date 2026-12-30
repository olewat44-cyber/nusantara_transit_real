/**
 * trains/trainGeometry.ts — Fungsi MURNI penempatan rangkaian di atas rel (Tahap 4B1).
 *
 * Tanpa efek samping, tanpa DOM, tanpa MapLibre/Three.js:
 *  - `sampleConsistOnPath` : arc-length interpolation tiap gerbong mundur dari kepala kereta.
 *  - `resolveTrainRenderMode` : pemilih mode visual (2d-far / 2d-close / 3d-close) + histeresis zoom.
 *  - `buildDepotParkedConsists` : armada idle/maintenance terparkir rapi di jalur simpan hijau depo.
 *  - `buildProbeConsist` : kereta uji Sandbox memakai renderer yang sama.
 *
 * Konvensi repo (WAJIB sama dengan stationDetailGeometry.ts):
 *   DETAIL_ZOOM_THRESHOLD = 14.5 → DETAIL_ENTER_ZOOM 14.5, DETAIL_EXIT_ZOOM 14.2.
 */

import { DETAIL_ZOOM_THRESHOLD } from '../map/stationDetailGeometry';
import {
  buildConsistLayout,
  consistCouplerGapM,
  consistTotalLengthM,
  trainVisualOf,
  type ConsistLayoutSpec,
} from './trainVisualCatalog';
import type {
  LngLat,
  PlacedCar,
  TrainCategory,
  TrainModelId,
  TrainRenderConsist,
  TrainRenderMode,
} from './types';

const M_PER_DEG_LAT = 111_320;

/** Ambang masuk/keluar mode dekat dengan histeresis kecil (anti-kedip saat scroll). */
export const DETAIL_ENTER_ZOOM = Math.max(DETAIL_ZOOM_THRESHOLD, 14.5);
export const DETAIL_EXIT_ZOOM = DETAIL_ENTER_ZOOM - 0.3;

/** Di bawah zoom ini label nama kereta disembunyikan (tetap tampil lingkaran badge 2D Jauh). */
export const TRAIN_LABEL_MIN_ZOOM = 11.5;

/** Inset kepala rangkaian dari ujung leher jalur simpan depo & jarak aman ke buffer stop (meter). */
export const DEPOT_PARK_INSET_M = 8;
export const DEPOT_PARK_BUFFER_MARGIN_M = 6;

/** Skala terkecil yang masih boleh dipakai untuk parkir depo (compact fit). */
export const DEPOT_PARK_MIN_SCALE = 0.4;

export function metersPerDegLon(lat: number): number {
  return M_PER_DEG_LAT * Math.cos((lat * Math.PI) / 180);
}

export function lngLatDistanceM(a: LngLat, b: LngLat): number {
  const latRef = (a[1] + b[1]) / 2;
  const dx = (b[0] - a[0]) * metersPerDegLon(latRef);
  const dy = (b[1] - a[1]) * M_PER_DEG_LAT;
  return Math.hypot(dx, dy);
}

/** Tabel arc-length kumulatif (meter) sepanjang polyline. */
export function pathArcTable(path: ReadonlyArray<LngLat>): number[] {
  const table: number[] = [0];
  for (let i = 1; i < path.length; i += 1) {
    const prev = path[i - 1];
    const curr = path[i];
    if (!prev || !curr) {
      table.push(table[i - 1] ?? 0);
      continue;
    }
    table.push((table[i - 1] ?? 0) + lngLatDistanceM(prev, curr));
  }
  return table;
}

export function pathLengthM(path: ReadonlyArray<LngLat>): number {
  if (path.length < 2) return 0;
  const table = pathArcTable(path);
  return table[table.length - 1] ?? 0;
}

/** Titik pada jarak arc-length tertentu (di-clamp ke [0, panjang]). */
export function pointAtArcM(
  path: ReadonlyArray<LngLat>,
  table: ReadonlyArray<number>,
  arcM: number,
): LngLat {
  if (path.length === 0) return [0, 0];
  const first = path[0] ?? [0, 0];
  if (path.length === 1) return first;
  const total = table[table.length - 1] ?? 0;
  if (!Number.isFinite(arcM) || total <= 0) return first;
  const target = Math.max(0, Math.min(total, arcM));
  for (let i = 1; i < path.length; i += 1) {
    const prevArc = table[i - 1] ?? 0;
    const currArc = table[i] ?? 0;
    if (target > currArc && i < path.length - 1) continue;
    const a = path[i - 1] ?? first;
    const b = path[i] ?? first;
    const span = currArc - prevArc;
    const t = span > 1e-9 ? Math.max(0, Math.min(1, (target - prevArc) / span)) : 0;
    return [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t];
  }
  return path[path.length - 1] ?? first;
}

/** Bearing (radian, 0 = utara, searah jarum jam) dari chord `from → to` dalam meter lokal. */
export function bearingBetweenM(from: LngLat, to: LngLat): number {
  const latRef = (from[1] + to[1]) / 2;
  const dx = (to[0] - from[0]) * metersPerDegLon(latRef);
  const dy = (to[1] - from[1]) * M_PER_DEG_LAT;
  if (Math.abs(dx) < 1e-12 && Math.abs(dy) < 1e-12) return 0;
  return Math.atan2(dx, dy);
}

/** Jarak tegak lurus sebuah titik ke polyline (meter) — dipakai uji akurasi sampler. */
export function distancePointToPolylineM(path: ReadonlyArray<LngLat>, point: LngLat): number {
  if (path.length === 0) return Number.POSITIVE_INFINITY;
  if (path.length === 1) return lngLatDistanceM(path[0] as LngLat, point);
  let best = Number.POSITIVE_INFINITY;
  for (let i = 1; i < path.length; i += 1) {
    const a = path[i - 1];
    const b = path[i];
    if (!a || !b) continue;
    const latRef = (a[1] + b[1]) / 2;
    const mPerLon = metersPerDegLon(latRef);
    const ax = 0;
    const ay = 0;
    const bx = (b[0] - a[0]) * mPerLon;
    const by = (b[1] - a[1]) * M_PER_DEG_LAT;
    const px = (point[0] - a[0]) * mPerLon;
    const py = (point[1] - a[1]) * M_PER_DEG_LAT;
    const len2 = bx * bx + by * by;
    const t = len2 > 1e-9 ? Math.max(0, Math.min(1, ((px - ax) * bx + (py - ay) * by) / len2)) : 0;
    const cx = bx * t;
    const cy = by * t;
    best = Math.min(best, Math.hypot(px - cx, py - cy));
  }
  return best;
}

/**
 * Tempatkan seluruh unit rangkaian di atas `path`.
 *
 * Setiap kereta dihitung MUNDUR berurutan dari `headArcM` (frontArc → rearArc → centerArc)
 * dengan celah kopler nyata di antaranya; ujung depan/belakang jatuh tepat di atas polyline
 * sehingga di tikungan setiap kereta otomatis berbelok mengikuti lekuk rel.
 */
export function sampleConsistOnPath(
  path: ReadonlyArray<LngLat>,
  headArcM: number,
  spec: ConsistLayoutSpec,
): PlacedCar[] {
  if (path.length < 2) return [];
  const layout = buildConsistLayout(spec);
  if (layout.length === 0) return [];
  const table = pathArcTable(path);
  const total = table[table.length - 1] ?? 0;
  if (!(total > 0)) return [];
  const gap = consistCouplerGapM(spec);
  const visual = trainVisualOf(spec.modelId);

  let cursor = Number.isFinite(headArcM) ? Math.max(0, Math.min(total, headArcM)) : total;
  const cars: PlacedCar[] = [];

  for (let i = 0; i < layout.length; i += 1) {
    const unit = layout[i];
    if (!unit) continue;
    if (cursor <= 1e-6) break;
    const frontArc = Math.min(total, cursor);
    const rearArc = Math.max(0, cursor - unit.lengthM);
    const lengthM = frontArc - rearArc;
    if (lengthM <= 0.05) break;
    const centerArc = (frontArc + rearArc) / 2;
    const front = pointAtArcM(path, table, frontArc);
    const rear = pointAtArcM(path, table, rearArc);
    const center = pointAtArcM(path, table, centerArc);
    const isLead = i === 0 || (visual.carCountMode === 'formation' && i === layout.length - 1);
    cars.push({
      index: i,
      role: unit.role,
      isLead,
      modelId: spec.modelId,
      lengthM,
      widthM: unit.widthM,
      heightM: unit.heightM,
      color: unit.color,
      accentColor: unit.accentColor,
      centerLngLat: center,
      frontLngLat: front,
      rearLngLat: rear,
      bearingRad: bearingBetweenM(rear, front),
    });
    cursor = rearArc - gap;
  }
  return cars;
}

/** Susun `ConsistLayoutSpec` dari sebuah `TrainRenderConsist` (satu sumber untuk semua mode). */
export function consistSpecOf(consist: TrainRenderConsist): ConsistLayoutSpec {
  return {
    modelId: consist.modelId,
    coachCount: consist.coachCount,
    attachedLocomotiveModelId: consist.attachedLocomotiveModelId ?? null,
    isReversed: consist.isReversed === true,
    compactScale: consist.compactScale ?? 1,
  };
}

/** Sampling satu rangkaian lengkap (dipakai renderer 2D Dekat dan 3D Dekat). */
export function sampleConsist(consist: TrainRenderConsist): PlacedCar[] {
  return sampleConsistOnPath(consist.trackPath, consist.headArcM, consistSpecOf(consist));
}

/** Bagian tengah rangkaian (untuk anchor kamera / label 2D Jauh). */
export function consistAnchorLngLat(cars: ReadonlyArray<PlacedCar>, path: ReadonlyArray<LngLat>, headArcM: number): LngLat {
  const middle = cars[Math.floor(cars.length / 2)];
  if (middle) return middle.centerLngLat;
  if (path.length === 0) return [0, 0];
  const table = pathArcTable(path);
  return pointAtArcM(path, table, headArcM);
}

// ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━ Pemilih mode visual ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━

function isNearMode(mode: TrainRenderMode | null | undefined): boolean {
  return mode === '2d-close' || mode === '3d-close';
}

/**
 * Tentukan mode render dari zoom + status kamera 3D.
 * Histeresis: masuk mode dekat pada `DETAIL_ENTER_ZOOM` (14,5) dan baru keluar di
 * `DETAIL_EXIT_ZOOM` (14,2) sehingga tidak berkedip saat user menggulir pas di ambang.
 */
export function resolveTrainRenderMode(
  zoom: number,
  is3D: boolean,
  previousMode?: TrainRenderMode | null,
): TrainRenderMode {
  const z = Number.isFinite(zoom) ? zoom : 0;
  const near = isNearMode(previousMode) ? z >= DETAIL_EXIT_ZOOM : z >= DETAIL_ENTER_ZOOM;
  if (!near) return '2d-far';
  return is3D ? '3d-close' : '2d-close';
}

/** Apakah mode saat ini menampilkan bodi kereta (2D Dekat / 3D Dekat). */
export function isCloseMode(mode: TrainRenderMode): boolean {
  return mode !== '2d-far';
}

// ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━ Armada terparkir di depo ━━━━━━━━━━━━━━━━━━━━━━━━━━━

export interface DepotSidingRail {
  readonly depotId: string;
  readonly trackIndex: number;
  /** Titik jalur simpan hijau: dari wesel (leher) menuju buffer stop. */
  readonly points: ReadonlyArray<LngLat>;
}

export interface DepotParkedUnit {
  readonly id: string;
  readonly name: string;
  readonly modelId: TrainModelId;
  readonly category: TrainCategory;
  /** Untuk lokomotif: jumlah gerbong terangkai. Untuk gerbong lepas: diabaikan (dikelompokkan). */
  readonly coachCount: number;
  readonly depotId: string;
  readonly status: string;
  readonly attachedLocomotiveModelId?: TrainModelId | null;
  /** Terisi bila gerbong sedang terangkai ke lokomotif (tidak digambar terpisah). */
  readonly attachedLocomotiveId?: string | null;
  /** Tahap 4B2-FIX — pengelompokan CoachSet agar satu rangkaian digambar menyatu. */
  readonly coachSetId?: string | null;
  readonly coachSetName?: string | null;
  /** Tahap 4B3-FIX2 — nomor jalur simpan yang stabil (1-based). */
  readonly depotTrackIndex?: number | null;
}

/** Satu jalur simpan depo menampung maksimal sekian gerbong lepas (sama dengan engine). */
export const COACH_PARK_GROUP_MAX = 8;

export interface DepotParkInput {
  readonly units: ReadonlyArray<DepotParkedUnit>;
  readonly sidings: ReadonlyArray<DepotSidingRail>;
}

const PARKABLE_STATUSES: ReadonlyArray<string> = ['idle', 'maintenance', 'awaiting_pickup'];

function byString<T extends { readonly id: string }>(a: T, b: T): number {
  return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
}

/** Satu rangkaian terparkir yang sudah siap ditempatkan di jalur simpan. */
interface ParkDraft {
  readonly depotTrackIndex: number | null;
  readonly id: string;
  readonly label: string;
  readonly modelId: TrainModelId;
  readonly category: TrainCategory;
  readonly coachCount: number;
  readonly attachedLocomotiveModelId: TrainModelId | null;
}

/** Kelompokkan gerbong penumpang lepas per depo (8 unit = 1 jalur simpan, tanpa lokomotif). */
function looseCoachDrafts(units: ReadonlyArray<DepotParkedUnit>): ParkDraft[] {
  const byKey = new Map<string, DepotParkedUnit[]>();
  for (const unit of units) {
    if (unit.category !== 'coach') continue;
    if ((unit.attachedLocomotiveId ?? null) !== null) continue;
    const key = unit.coachSetId ? `${unit.depotId}#set#${unit.coachSetId}` : `${unit.depotId}#${unit.modelId}`;
    const list = byKey.get(key);
    if (list) list.push(unit);
    else byKey.set(key, [unit]);
  }
  const drafts: ParkDraft[] = [];
  for (const list of byKey.values()) {
    list.sort(byString);
    for (let i = 0; i < list.length; i += COACH_PARK_GROUP_MAX) {
      const chunk = list.slice(i, i + COACH_PARK_GROUP_MAX);
      const first = chunk[0];
      if (!first) continue;
      drafts.push({
        depotTrackIndex: typeof first.depotTrackIndex === 'number' ? first.depotTrackIndex : null,
        id: `depot-coach-${first.depotId}-${first.modelId}-${Math.floor(i / COACH_PARK_GROUP_MAX) + 1}`,
        label: chunk.length > 1 ? `${first.name}–${chunk[chunk.length - 1]?.name ?? ''} (${chunk.length})` : (first.coachSetName ?? first.name),
        modelId: first.modelId,
        category: 'coach',
        coachCount: chunk.length,
        attachedLocomotiveModelId: null,
      });
    }
  }
  return drafts;
}

/**
 * Parkirkan armada `idle`/`maintenance` rapi berurutan di jalur simpan hijau depo (1..N).
 * - Lokomotif tanpa gerbong tampil sebagai 1 lokomotif saja.
 * - Gerbong penumpang lepas tampil berkelompok (maks 8 per jalur) tanpa lokomotif.
 * - Kepala rangkaian menghadap leher keluar depo (tidak menembus buffer stop merah).
 * - Bila rangkaian lebih panjang dari jalur, dipakai versi *compact fit* (skala ≥ 0,4).
 */
export function buildDepotParkedConsists(input: DepotParkInput): TrainRenderConsist[] {
  const sidingsByDepot = new Map<string, DepotSidingRail[]>();
  for (const siding of input.sidings) {
    if (!siding || siding.points.length < 2) continue;
    const list = sidingsByDepot.get(siding.depotId);
    if (list) list.push(siding);
    else sidingsByDepot.set(siding.depotId, [siding]);
  }
  for (const list of sidingsByDepot.values()) {
    list.sort((a, b) => a.trackIndex - b.trackIndex);
  }

  const unitsByDepot = new Map<string, DepotParkedUnit[]>();
  for (const unit of input.units) {
    if (!PARKABLE_STATUSES.includes(unit.status)) continue;
    const list = unitsByDepot.get(unit.depotId);
    if (list) list.push(unit);
    else unitsByDepot.set(unit.depotId, [unit]);
  }

  const result: TrainRenderConsist[] = [];
  for (const [depotId, units] of unitsByDepot) {
    const sidings = sidingsByDepot.get(depotId) ?? [];
    if (sidings.length === 0) continue;
    const drafts: ParkDraft[] = [];
    const locos = units.filter((unit) => unit.category !== 'coach').sort(byString);
    for (const unit of locos) {
      drafts.push({
        depotTrackIndex: typeof unit.depotTrackIndex === 'number' ? unit.depotTrackIndex : null,
        id: `depot-${unit.id}`,
        label: unit.name,
        modelId: unit.modelId,
        category: unit.category,
        coachCount: unit.coachCount,
        attachedLocomotiveModelId: unit.attachedLocomotiveModelId ?? null,
      });
    }
    drafts.push(...looseCoachDrafts(units));
    const taken = new Set<number>();
    for (const d of drafts) {
      if (typeof d.depotTrackIndex === 'number') taken.add(d.depotTrackIndex);
    }
    drafts.forEach((draft, i) => {
      let siding = undefined as DepotSidingRail | undefined;
      if (typeof draft.depotTrackIndex === 'number') {
        siding = sidings.find((s) => s.trackIndex === draft.depotTrackIndex);
      }
      if (!siding) {
        // fallback deterministik: pilih jalur pertama yang tidak terpakai oleh draft ber-index eksplisit
        const free = sidings.find((s) => !taken.has(s.trackIndex)) ?? sidings[i];
        if (free) taken.add(free.trackIndex);
        siding = free;
      }
      if (!siding) return;
      // Balik arah: path[0] = buffer stop, ujung akhir = leher keluar depo (kepala rangkaian).
      const reversedPath: LngLat[] = [...siding.points].reverse().map((p) => [p[0], p[1]] as LngLat);
      const total = pathLengthM(reversedPath);
      if (!(total > 0)) return;
      const headArcM = Math.max(0, total - DEPOT_PARK_INSET_M);
      const available = Math.max(0, headArcM - DEPOT_PARK_BUFFER_MARGIN_M);
      const baseSpec: ConsistLayoutSpec = {
        modelId: draft.modelId,
        coachCount: draft.coachCount,
        attachedLocomotiveModelId: draft.attachedLocomotiveModelId,
        compactScale: 1,
      };
      const needed = consistTotalLengthM(baseSpec);
      const scale =
        needed <= 0 || needed <= available ? 1 : Math.max(DEPOT_PARK_MIN_SCALE, available / needed);
      result.push({
        id: draft.id,
        label: draft.label,
        modelId: draft.modelId,
        category: draft.category,
        coachCount: draft.coachCount,
        attachedLocomotiveModelId: draft.attachedLocomotiveModelId,
        isReversed: false,
        source: 'depot_parked',
        trackPath: reversedPath,
        headArcM,
        compactScale: scale,
      });
    });
  }
  return result;
}

// ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━ Kereta uji Sandbox ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━

export interface ProbeConsistInput {
  readonly probeId: string;
  readonly name: string;
  readonly modelId: TrainModelId;
  /** Jumlah gerbong pilihan pemain; 0/undefined = otomatis dari panjang kereta uji. */
  readonly coachCount?: number | null;
  readonly path: ReadonlyArray<LngLat>;
  readonly headArcM: number;
}

/** Bungkus satu kereta uji menjadi `TrainRenderConsist` (renderer 4B1 yang sama). */
export function buildProbeConsist(input: ProbeConsistInput): TrainRenderConsist {
  const visual = trainVisualOf(input.modelId);
  const requested =
    typeof input.coachCount === 'number' && Number.isFinite(input.coachCount) && input.coachCount > 0
      ? input.coachCount
      : visual.defaultCars;
  return {
    id: `probe-${input.probeId}`,
    label: input.name,
    modelId: input.modelId,
    category: visual.category,
    coachCount: requested,
    attachedLocomotiveModelId: null,
    isReversed: false,
    source: 'probe',
    trackPath: input.path,
    headArcM: input.headArcM,
    compactScale: 1,
  };
}

/** Jumlah gerbong otomatis dari panjang kereta uji engine (meter). */
export function coachCountForLength(modelId: TrainModelId, trainLengthM: number): number {
  const visual = trainVisualOf(modelId);
  if (visual.carCountMode === 'single') return 1;
  if (visual.carCountMode === 'formation') {
    const count = Math.round(trainLengthM / Math.max(1, visual.car.lengthM));
    return Math.max(visual.minCars, Math.min(visual.maxCars, count || visual.defaultCars));
  }
  const rest = Math.max(0, trainLengthM - visual.lead.lengthM);
  const count = Math.round(rest / Math.max(1, visual.car.lengthM + visual.couplerGapM));
  return Math.max(0, Math.min(visual.maxCars, count));
}
