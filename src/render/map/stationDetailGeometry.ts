/**
 * stationDetailGeometry.ts — Transformasi geometri murni untuk visual zoom-in Tahap 3C.
 *
 * Modul ini TIDAK menyentuh DOM/MapLibre dan hanya mengimpor TIPE dari engine.
 * Semua data posisi, panjang, arah, dan aspek berasal dari `snapshot.signaling` (SYS-06).
 *
 * Sistem koordinat lokal stasiun:
 *  - X = sumbu jalur utama (heading mengikuti bearing segmen rel aktual; +X = arah `fwd`).
 *  - Y = tegak lurus sumbu (positif = sisi kiri arah +X).
 *  - `runningHand === 'right'` (default): lajur fwd di sisi kanan (Y negatif), lajur bwd di Y positif.
 *    `runningHand === 'left'` mencerminkan seluruh offset Y secara simetris.
 */

import type {
  Block,
  BlockMode,
  Coord,
  Depot,
  DepotTopology,
  PowerOutFault,
  ProbeTrain,
  RunningHand,
  Segment,
  SegLaa,
  SignalKind,
  SignalRoute,
  SpeedBoard,
  Station,
  StationTopology,
} from '../../engine/types';
import type { SnapshotSignal, SnapshotSignaling } from '../../engine/snapshot';

// ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
// Konstanta tampilan (semua [PROPOSED] kecuali yang bersumber dari aturan pengguna)
// ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━

/** Ambang zoom detail penuh (stasiun + blok 350 m + kapsul sinyal + papan kecepatan). */
export const DETAIL_ZOOM_THRESHOLD = 14.5;
/** Ambang zoom menengah: hanya titik indikator kecil tanpa garis span 350 m. */
export const MEDIUM_DETAIL_ZOOM_THRESHOLD = 12.5;
/** Ambang zoom label nama sinyal. */
export const SIGNAL_LABEL_ZOOM_THRESHOLD = 16.5;

/** Setengah panjang footprint stasiun pada zoom detail (meter). */
export const STATION_FOOTPRINT_HALF_M = 320;
export const STATION_FOOTPRINT_MIN_HALF_M = 120;
export const STATION_FOOTPRINT_MAX_HALF_M = 450;
/** Batas footprint terhadap panjang segmen tetangga terpendek. */
export const STATION_FOOTPRINT_SEGMENT_RATIO = 0.42;

/**
 * Setengah jarak antar-jalur double track (meter) — SATU SUMBER KEBENARAN untuk
 * jalur lurus stasiun, lajur koridor detail, dan garis LAA tengah.
 */
export const DETAIL_LANE_HALF_SPACING_M = 24;
/** Offset lateral jalur lurus utama dari sumbu stasiun (meter) = setengah jarak antar-jalur. */
export const MAIN_TRACK_OFFSET_M = DETAIL_LANE_HALF_SPACING_M;
/** Offset lateral jalur belok/peron pertama & langkah tambahan (meter). */
export const LOOP_TRACK_OFFSET_M = 74;
export const LOOP_TRACK_STEP_M = 34;
/** Offset lateral tambahan jalur simpan (meter). */
export const SIDING_TRACK_OFFSET_STEP_M = 34;
/** Panjang wesel masuk/keluar (meter). */
export const TURNOUT_LENGTH_M = 78;
/** Offset lateral ikon sinyal dari tepi jalur (meter). */
export const SIGNAL_SIDE_OFFSET_M = 30;
/** Offset lateral lajur fwd/bwd dari sumbu segmen koridor (meter) = setengah jarak antar-jalur. */
export const CORRIDOR_LANE_OFFSET_M = DETAIL_LANE_HALF_SPACING_M;
/** Margin zona eksklusi visual stasiun untuk span 350 m & sinyal blok koridor (meter). */
export const STATION_VISUAL_EXCLUSION_MARGIN_M = 70;
/** Offset lateral garis ukur span 350 m dari sumbu koridor (meter) — lebih luar dari kapsul sinyal. */
export const SPAN_LINE_OFFSET_M = 54;
/** Panjang tick batas span 350 m (meter, setengah panjang). */
export const SPAN_TICK_HALF_M = 8;
/** Setengah lebar poligon sorot blok terisi (meter). */
export const BLOCK_FILL_HALF_WIDTH_M = 24;
/** Jarak minimum antar papan kecepatan agar tidak bertumpuk (meter). */
export const MIN_BOARD_SEPARATION_M = 26;
/** Offset lateral jalur lurus stasiun vs jalur koridor (dipakai koneksi mulus). */
const DEFAULT_CORRIDOR_SPEED_KMH = 120;
const DEFAULT_LOOP_SPEED_KMH = 40;
const DEFAULT_SIDING_SPEED_KMH = 30;

export const M_PER_DEG_LAT = 111_320;
const DEG_TO_RAD = Math.PI / 180;
const TWO_PI = Math.PI * 2;

// ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
// Matematika dasar & proyeksi lokal
// ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━

export interface LocalPoint {
  readonly x: number;
  readonly y: number;
}

export interface LocalFrame {
  readonly origin: Coord;
  readonly headingRad: number;
}

export function clampNumber(value: number, min: number, max: number): number {
  if (!Number.isFinite(value)) return min;
  return Math.min(max, Math.max(min, value));
}

export function metersPerDegLon(lat: number): number {
  return M_PER_DEG_LAT * Math.cos(lat * DEG_TO_RAD);
}

/** Bearing (radian, 0 = utara, searah jarum jam) dari titik a ke b. */
export function bearingRad(a: Coord, b: Coord): number {
  const latRef = (a.lat + b.lat) / 2;
  const dx = (b.lng - a.lng) * metersPerDegLon(latRef);
  const dy = (b.lat - a.lat) * M_PER_DEG_LAT;
  return Math.atan2(dx, dy);
}

export function normalizeRad(rad: number): number {
  const mod = rad % TWO_PI;
  return mod < 0 ? mod + TWO_PI : mod;
}

export function localToWorld(frame: LocalFrame, point: LocalPoint): Coord {
  const sin = Math.sin(frame.headingRad);
  const cos = Math.cos(frame.headingRad);
  const east = point.x * sin - point.y * cos;
  const north = point.x * cos + point.y * sin;
  return {
    lng: frame.origin.lng + east / metersPerDegLon(frame.origin.lat),
    lat: frame.origin.lat + north / M_PER_DEG_LAT,
  };
}

export function worldToLocal(frame: LocalFrame, coord: Coord): LocalPoint {
  const sin = Math.sin(frame.headingRad);
  const cos = Math.cos(frame.headingRad);
  const east = (coord.lng - frame.origin.lng) * metersPerDegLon(frame.origin.lat);
  const north = (coord.lat - frame.origin.lat) * M_PER_DEG_LAT;
  return {
    x: east * sin + north * cos,
    y: -east * cos + north * sin,
  };
}

function toPlane(points: ReadonlyArray<Coord>, origin: Coord): LocalPoint[] {
  const mPerLon = metersPerDegLon(origin.lat);
  return points.map((point) => ({
    x: (point.lng - origin.lng) * mPerLon,
    y: (point.lat - origin.lat) * M_PER_DEG_LAT,
  }));
}

function fromPlane(points: ReadonlyArray<LocalPoint>, origin: Coord): Coord[] {
  const mPerLon = metersPerDegLon(origin.lat);
  return points.map((point) => ({
    lng: origin.lng + point.x / mPerLon,
    lat: origin.lat + point.y / M_PER_DEG_LAT,
  }));
}

// ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
// Operasi polyline (meter)
// ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━

export function polylineLengthM(points: ReadonlyArray<Coord>): number {
  if (points.length < 2) return 0;
  const origin = points[0] as Coord;
  const plane = toPlane(points, origin);
  let total = 0;
  for (let i = 1; i < plane.length; i += 1) {
    const a = plane[i - 1];
    const b = plane[i];
    if (a && b) total += Math.hypot(b.x - a.x, b.y - a.y);
  }
  return total;
}

function pointAlongPlane(plane: ReadonlyArray<LocalPoint>, distanceM: number): LocalPoint {
  if (plane.length === 0) return { x: 0, y: 0 };
  const first = plane[0] as LocalPoint;
  if (plane.length === 1 || distanceM <= 0) return first;
  let remaining = distanceM;
  for (let i = 1; i < plane.length; i += 1) {
    const a = plane[i - 1] as LocalPoint;
    const b = plane[i] as LocalPoint;
    const seg = Math.hypot(b.x - a.x, b.y - a.y);
    if (seg <= 1e-12) continue;
    if (remaining <= seg + 1e-9) {
      const t = Math.max(0, Math.min(1, remaining / seg));
      return { x: a.x + (b.x - a.x) * t, y: a.y + (b.y - a.y) * t };
    }
    remaining -= seg;
  }
  return plane[plane.length - 1] as LocalPoint;
}

/** Titik pada polyline sejauh `distanceM` dari titik pertama (dijepit ke panjang total). */
export function pointAlongPolylineM(points: ReadonlyArray<Coord>, distanceM: number): Coord {
  if (points.length === 0) return { lng: 0, lat: 0 };
  const origin = points[0] as Coord;
  const plane = toPlane(points, origin);
  const local = pointAlongPlane(plane, Math.max(0, distanceM));
  return fromPlane([local], origin)[0] as Coord;
}

/** Potong polyline menjadi rentang jarak [startM, endM] (meter dari titik pertama). */
export function slicePolylineM(
  points: ReadonlyArray<Coord>,
  startM: number,
  endM: number,
): ReadonlyArray<Coord> {
  if (points.length === 0) return [];
  const origin = points[0] as Coord;
  const plane = toPlane(points, origin);
  const total = polylineLengthM(points);
  const start = clampNumber(startM, 0, total);
  const end = clampNumber(endM, start, total);
  if (plane.length === 1 || end - start <= 1e-9) {
    const p = pointAlongPlane(plane, start);
    return [fromPlane([p], origin)[0] as Coord];
  }
  const result: LocalPoint[] = [pointAlongPlane(plane, start)];
  let cursor = 0;
  for (let i = 1; i < plane.length; i += 1) {
    const a = plane[i - 1] as LocalPoint;
    const b = plane[i] as LocalPoint;
    const segLen = Math.hypot(b.x - a.x, b.y - a.y);
    if (segLen <= 1e-12) continue;
    const segStart = cursor;
    const segEnd = cursor + segLen;
    cursor = segEnd;
    if (segEnd <= start + 1e-9 || segStart >= end - 1e-9) continue;
    const tA = Math.max(0, (start - segStart) / segLen);
    const tB = Math.min(1, (end - segStart) / segLen);
    const pa = { x: a.x + (b.x - a.x) * tA, y: a.y + (b.y - a.y) * tA };
    const pb = { x: a.x + (b.x - a.x) * tB, y: a.y + (b.y - a.y) * tB };
    const last = result[result.length - 1];
    if (!last || Math.hypot(pa.x - last.x, pa.y - last.y) > 1e-9) result.push(pa);
    if (Math.hypot(pb.x - pa.x, pb.y - pa.y) > 1e-9) result.push(pb);
  }
  if (result.length === 1) return [fromPlane(result, origin)[0] as Coord];
  return fromPlane(result, origin);
}

/** Potong polyline berdasarkan rasio panjang [r0, r1] (0..1). */
export function slicePolylineByRatio(
  points: ReadonlyArray<Coord>,
  r0: number,
  r1: number,
): ReadonlyArray<Coord> {
  const total = polylineLengthM(points);
  return slicePolylineM(points, total * clampNumber(r0, 0, 1), total * clampNumber(r1, 0, 1));
}

/** Offset lateral polyline (meter); positif = sisi KIRI arah perjalanan polyline. */
export function offsetPolylineM(points: ReadonlyArray<Coord>, lateralM: number): ReadonlyArray<Coord> {
  if (points.length === 0) return [];
  if (Math.abs(lateralM) <= 1e-9 || points.length === 1) return points.slice();
  const origin = points[0] as Coord;
  const plane = toPlane(points, origin);
  const normals: LocalPoint[] = [];
  for (let i = 0; i < plane.length; i += 1) {
    const prev = i > 0 ? plane[i - 1] : undefined;
    const cur = plane[i] as LocalPoint;
    const next = i < plane.length - 1 ? plane[i + 1] : undefined;
    const dirA = prev ? unit(cur.x - prev.x, cur.y - prev.y) : null;
    const dirB = next ? unit(next.x - cur.x, next.y - cur.y) : null;
    const dir = combineDirections(dirA, dirB);
    normals.push({ x: -dir.y, y: dir.x });
  }
  const result: LocalPoint[] = [];
  for (let i = 0; i < plane.length; i += 1) {
    const cur = plane[i] as LocalPoint;
    const prev = i > 0 ? plane[i - 1] : undefined;
    const next = i < plane.length - 1 ? plane[i + 1] : undefined;
    let scale = 1;
    const normal = normals[i] as LocalPoint;
    const dirA = prev ? unit(cur.x - prev.x, cur.y - prev.y) : null;
    const dirB = next ? unit(next.x - cur.x, next.y - cur.y) : null;
    const reference = dirA ?? dirB;
    if (reference) {
      const nRef = { x: -reference.y, y: reference.x };
      const dot = normal.x * nRef.x + normal.y * nRef.y;
      scale = dot > 0.35 ? 1 / dot : 1 / 0.35;
    }
    result.push({ x: cur.x + normal.x * lateralM * scale, y: cur.y + normal.y * lateralM * scale });
  }
  return fromPlane(result, origin);
}

/**
 * Offset lateral variabel sepanjang polyline (meter). `lateralAt(arcM, totalM)` menerima jarak busur
 * dari titik pertama. Dipakai untuk wesel transisi `tracks: 2 ↔ tracks: 1` (dua lajur menyatu ke
 * sumbu di dekat node) tanpa menggeser blok/sinyal.
 */
export function offsetPolylineVariableM(
  points: ReadonlyArray<Coord>,
  lateralAt: (arcM: number, totalM: number) => number,
): ReadonlyArray<Coord> {
  if (points.length === 0) return [];
  if (points.length === 1) return points.slice();
  const origin = points[0] as Coord;
  const plane = toPlane(points, origin);
  const total = polylineLengthM(points);
  const arcs: number[] = [0];
  for (let i = 1; i < plane.length; i += 1) {
    const a = plane[i - 1] as LocalPoint;
    const b = plane[i] as LocalPoint;
    arcs.push((arcs[i - 1] ?? 0) + Math.hypot(b.x - a.x, b.y - a.y));
  }
  const result: LocalPoint[] = [];
  for (let i = 0; i < plane.length; i += 1) {
    const lateralM = lateralAt(arcs[i] ?? 0, total);
    const cur = plane[i] as LocalPoint;
    const prev = i > 0 ? plane[i - 1] : undefined;
    const next = i < plane.length - 1 ? plane[i + 1] : undefined;
    const dirA = prev ? unit(cur.x - prev.x, cur.y - prev.y) : null;
    const dirB = next ? unit(next.x - cur.x, next.y - cur.y) : null;
    const dir = combineDirections(dirA, dirB);
    const normal = { x: -dir.y, y: dir.x };
    let scale = 1;
    const reference = dirA ?? dirB;
    if (reference) {
      const nRef = { x: -reference.y, y: reference.x };
      const dot = normal.x * nRef.x + normal.y * nRef.y;
      scale = dot > 0.35 ? 1 / dot : 1 / 0.35;
    }
    result.push({ x: cur.x + normal.x * lateralM * scale, y: cur.y + normal.y * lateralM * scale });
  }
  return fromPlane(result, origin);
}

function unit(x: number, y: number): LocalPoint {
  const mag = Math.hypot(x, y);
  if (mag <= 1e-12) return { x: 0, y: 0 };
  return { x: x / mag, y: y / mag };
}

function combineDirections(a: LocalPoint | null, b: LocalPoint | null): LocalPoint {
  if (a && b) {
    const sum = unit(a.x + b.x, a.y + b.y);
    if (sum.x !== 0 || sum.y !== 0) return sum;
    return a;
  }
  if (a) return a;
  if (b) return b;
  return { x: 0, y: 1 };
}

/** Titik tengah panjang busur sebuah polyline. */
export function polylineMidpointM(points: ReadonlyArray<Coord>): Coord {
  const total = polylineLengthM(points);
  return pointAlongPolylineM(points, total / 2);
}

// ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
// Layout stasiun (jalur lurus, trapesium peron, siding, wesel, buffer, anchor)
// ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━

/** Tanda sisi lajur sesuai running hand (+1 kanan, -1 kiri). */
export function handSignOf(runningHand: RunningHand): number {
  return runningHand === 'left' ? -1 : 1;
}

/** Jarak geodesi lokal dua koordinat (meter). */
export function distanceMeters(a: Coord, b: Coord): number {
  const latRef = (a.lat + b.lat) / 2;
  const dx = (a.lng - b.lng) * metersPerDegLon(latRef);
  const dy = (a.lat - b.lat) * M_PER_DEG_LAT;
  return Math.hypot(dx, dy);
}

/** Geometri lajur koridor (meter) searah from→to; double = offset ±DETAIL_LANE_HALF_SPACING_M. */
export function corridorLaneGeometry(
  segment: Pick<Segment, 'from' | 'to' | 'geometry'>,
  lane: 'fwd' | 'bwd',
  runningHand: RunningHand,
): ReadonlyArray<Coord> {
  const center = segmentGeometryPoints(segment);
  const handSign = handSignOf(runningHand);
  const lateral = (lane === 'fwd' ? -1 : 1) * DETAIL_LANE_HALF_SPACING_M * handSign;
  return offsetPolylineM(center, lateral);
}

export interface CorridorNodeEndpoint {
  readonly coord: Coord;
  readonly outwardTangentRad: number;
}

/**
 * Titik lajur koridor yang sudah di-trim cutM dari node stasiun + tangen keluar menjauhi stasiun.
 * lane = null → sumbu tengah (segmen single track / transisi Y simetris).
 */
export function corridorLaneAtNode(
  segment: Segment,
  nodeId: string,
  lane: 'fwd' | 'bwd' | null,
  cutM: number,
  runningHand: RunningHand,
): CorridorNodeEndpoint | null {
  const isFrom = segment.fromNodeId === nodeId;
  const isTo = segment.toNodeId === nodeId;
  if (!isFrom && !isTo) return null;
  const curve = lane === null ? segmentGeometryPoints(segment) : corridorLaneGeometry(segment, lane, runningHand);
  const total = polylineLengthM(curve);
  if (total <= 1e-6) return null;
  const cut = clampNumber(cutM, 0, total * 0.92);
  const arc = isFrom ? cut : total - cut;
  const coord = pointAlongPolylineM(curve, arc);
  const delta = Math.min(4, Math.max(0.5, total * 0.01));
  const nextArc = isFrom ? Math.min(total, arc + delta) : Math.max(0, arc - delta);
  const next = pointAlongPolylineM(curve, nextArc);
  return { coord, outwardTangentRad: bearingRad(coord, next) };
}

export interface CorridorCurvePoint {
  readonly coord: Coord;
  readonly outwardTangentRad: number;
}

/** Titik & tangen keluar (menjauhi stasiun) pada kurva koridor di jarak busur arcFromNode. */
export function corridorCurveAtNodeArc(
  curve: ReadonlyArray<Coord>,
  isFromNode: boolean,
  arcFromNode: number,
): CorridorCurvePoint | null {
  if (curve.length < 2) return null;
  const total = polylineLengthM(curve);
  if (total <= 1e-6) return null;
  const cut = clampNumber(arcFromNode, 0, total);
  const arc = isFromNode ? cut : total - cut;
  const coord = pointAlongPolylineM(curve, arc);
  const delta = Math.min(4, Math.max(0.5, total * 0.01));
  const nextArc = isFromNode ? Math.min(total, arc + delta) : Math.max(0, arc - delta);
  const next = pointAlongPolylineM(curve, nextArc);
  return { coord, outwardTangentRad: bearingRad(coord, next) };
}

/** Titik akhir kurva koridor (lane null = sumbu tengah) pada jarak arcM dari node. */
export function corridorEndpointAtNode(
  segment: Pick<Segment, 'from' | 'to' | 'geometry' | 'fromNodeId' | 'toNodeId'>,
  nodeId: string,
  lane: 'fwd' | 'bwd' | null,
  arcM: number,
  runningHand: RunningHand,
): CorridorCurvePoint | null {
  const isFrom = segment.fromNodeId === nodeId;
  const isTo = segment.toNodeId === nodeId;
  if (!isFrom && !isTo) return null;
  const curve = lane === null ? segmentGeometryPoints(segment) : corridorLaneGeometry(segment, lane, runningHand);
  return corridorCurveAtNodeArc(curve, isFrom, arcM);
}

/** Vektor satuan arah bearing (east, north) dalam meter. */
export function bearingVector(rad: number): { readonly east: number; readonly north: number } {
  return { east: Math.sin(rad), north: Math.cos(rad) };
}

/** Normal kiri (tegak lurus) dari arah bearing (east, north) dalam meter. */
export function leftNormalVector(rad: number): { readonly east: number; readonly north: number } {
  return { east: -Math.cos(rad), north: Math.sin(rad) };
}

/** Proyeksi vektor dua koordinat (meter) pada vektor east/north ternormalisasi. */
export function dotMeters(
  from: Coord,
  to: Coord,
  vec: { readonly east: number; readonly north: number },
): number {
  const latRef = (from.lat + to.lat) / 2;
  const dx = (to.lng - from.lng) * metersPerDegLon(latRef);
  const dy = (to.lat - from.lat) * M_PER_DEG_LAT;
  return dx * vec.east + dy * vec.north;
}

/** Parameter sampel Hermite (18 titik, rapat di kedua ujung agar sudut awal/akhir sangat landai). */
export const SEAM_HERMITE_SAMPLE_PARAMS: ReadonlyArray<number> = [
  0, 0.008, 0.025, 0.055, 0.1, 0.16, 0.23, 0.31, 0.41, 0.5, 0.59, 0.69, 0.77, 0.84, 0.9, 0.955, 0.985, 1,
];

/**
 * Kurva transisi Cubic Hermite (meter) dengan tangen ujung T0/T1 & handleLen yang sama.
 * Mengembalikan 18 titik termasuk P0 dan P1 (P1 tepat = end).
 */
export function cubicHermiteSeamCurve(
  p0: Coord,
  t0Rad: number,
  p1: Coord,
  t1Rad: number,
  handleLenM: number,
): ReadonlyArray<Coord> {
  const mLon = metersPerDegLon(p0.lat);
  const dxM = (p1.lng - p0.lng) * mLon;
  const dyM = (p1.lat - p0.lat) * M_PER_DEG_LAT;
  const dist = Math.hypot(dxM, dyM);
  if (dist <= 1e-4) return [p0, p1];
  const handle = Math.max(0, handleLenM);
  const v0 = bearingVector(t0Rad);
  const v1 = bearingVector(t1Rad);
  const c0 = { x: v0.east * handle, y: v0.north * handle };
  const c1 = { x: dxM - v1.east * handle, y: dyM - v1.north * handle };
  const pts: Coord[] = [];
  for (const t of SEAM_HERMITE_SAMPLE_PARAMS) {
    if (t <= 0) {
      pts.push(p0);
      continue;
    }
    if (t >= 1) {
      pts.push(p1);
      continue;
    }
    const u = 1 - t;
    const bx = 3 * u * u * t * c0.x + 3 * u * t * t * c1.x + t * t * t * dxM;
    const by = 3 * u * u * t * c0.y + 3 * u * t * t * c1.y + t * t * t * dyM;
    pts.push({ lng: p0.lng + bx / mLon, lat: p0.lat + by / M_PER_DEG_LAT });
  }
  const last = pts[pts.length - 1];
  if (!last) pts.push(p1);
  else pts[pts.length - 1] = p1;
  return pts;
}

/** Potong polyline koridor pada kedua ujung (cut dari fromNode & toNode). */
export function trimCorridorGeometry(
  curve: ReadonlyArray<Coord>,
  fromCutM: number,
  toCutM: number,
): ReadonlyArray<Coord> {
  const total = polylineLengthM(curve);
  if (total <= 1e-6) return [];
  const start = clampNumber(fromCutM, 0, total);
  const end = total - clampNumber(toCutM, 0, total);
  if (end - start <= 0.5) return [];
  return slicePolylineM(curve, start, end);
}

/**
 * Kurva transisi halus Hermite kubik (meter) dari start→end dengan tangen bearing (rad).
 * Titik akhir selalu tepat = end; titik awal tidak disertakan (start sudah ada di polyline).
 */
export function smoothTransitionCurve(
  start: Coord,
  startTangentRad: number,
  end: Coord,
  endTangentRad: number,
  sampleStepM = 12,
): ReadonlyArray<Coord> {
  const latRef = start.lat;
  const mLon = metersPerDegLon(latRef);
  const dx = (end.lng - start.lng) * mLon;
  const dy = (end.lat - start.lat) * M_PER_DEG_LAT;
  const dist = Math.hypot(dx, dy);
  if (dist <= 1e-4) return [];
  const t0 = { x: Math.sin(startTangentRad), y: Math.cos(startTangentRad) };
  const t1 = { x: Math.sin(endTangentRad), y: Math.cos(endTangentRad) };
  const dirX = dx / dist;
  const dirY = dy / dist;
  const baseHandle = Math.min(120, Math.max(12, dist * 0.42));
  const h0 = baseHandle * clampNumber(t0.x * dirX + t0.y * dirY, 0.15, 1);
  const h1 = baseHandle * clampNumber(t1.x * dirX + t1.y * dirY, 0.15, 1);
  const c0 = { x: t0.x * h0, y: t0.y * h0 };
  const c1 = { x: dx - t1.x * h1, y: dy - t1.y * h1 };
  const steps = Math.max(4, Math.min(16, Math.round(dist / sampleStepM)));
  const result: Coord[] = [];
  for (let i = 1; i <= steps; i += 1) {
    const t = i / steps;
    const u = 1 - t;
    const bx = 3 * u * u * t * c0.x + 3 * u * t * t * c1.x + t * t * t * dx;
    const by = 3 * u * u * t * c0.y + 3 * u * t * t * c1.y + t * t * t * dy;
    result.push({ lng: start.lng + bx / mLon, lat: start.lat + by / M_PER_DEG_LAT });
  }
  const last = result[result.length - 1];
  if (!last) result.push(end);
  else result[result.length - 1] = end;
  return result;
}

export function segmentGeometryPoints(segment: Pick<Segment, 'from' | 'to' | 'geometry'>): ReadonlyArray<Coord> {
  return segment.geometry && segment.geometry.length >= 2 ? segment.geometry : [segment.from, segment.to];
}

/** Polyline segmen diurutkan dari node stasiun keluar menuju ujung seberang. */
function pointsFromNode(
  segment: Segment,
  nodeId: string,
): { readonly points: ReadonlyArray<Coord>; readonly isFrom: boolean } | null {
  const geom = segmentGeometryPoints(segment);
  if (segment.fromNodeId === nodeId) return { points: geom, isFrom: true };
  if (segment.toNodeId === nodeId) return { points: [...geom].reverse(), isFrom: false };
  return null;
}

export interface StationAxis {
  readonly headingRad: number;
  readonly sourceSegmentId: string | null;
  readonly shortestAdjacentLengthM: number | null;
}

/**
 * Arah sumbu stasiun (+X = arah `fwd`): mengikuti bearing segmen rel aktif yang terhubung ke node stasiun.
 * Prioritas: segmen yang fromNodeId-nya node stasiun (fwd keluar dari stasiun), lalu terpanjang, lalu id.
 */
export function computeStationAxis(
  station: Pick<Station, 'coord' | 'nodeId'>,
  adjacentSegments: ReadonlyArray<Segment>,
): StationAxis {
  const nodeId = station.nodeId;
  if (!nodeId) return { headingRad: 0, sourceSegmentId: null, shortestAdjacentLengthM: null };
  const touching = adjacentSegments
    .filter((seg) => seg.status !== 'removed' && (seg.fromNodeId === nodeId || seg.toNodeId === nodeId))
    .slice()
    .sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  const active = touching.filter((seg) => seg.status === 'active');
  const pool = active.length > 0 ? active : touching;
  let shortest: number | null = null;
  for (const seg of pool) {
    if (seg.lengthM > 0 && (shortest === null || seg.lengthM < shortest)) shortest = seg.lengthM;
  }
  interface Candidate {
    readonly segId: string;
    readonly headingRad: number;
    readonly lengthM: number;
    readonly leavesStation: boolean;
  }
  const candidates: Candidate[] = [];
  for (const seg of pool) {
    const fromNode = pointsFromNode(seg, nodeId);
    if (!fromNode) continue;
    const first = fromNode.points[0];
    if (!first) continue;
    const probe = pointAlongPolylineM(fromNode.points, Math.min(80, Math.max(1, seg.lengthM / 4)));
    const outward = bearingRad(first, probe);
    // Arah fwd di stasiun: keluar bila fromNodeId = node, atau masuk (berlawanan arah keluar) bila toNodeId = node.
    const fwdHeading = fromNode.isFrom ? outward : normalizeRad(outward + Math.PI);
    candidates.push({
      segId: seg.id,
      headingRad: fwdHeading,
      lengthM: seg.lengthM,
      leavesStation: fromNode.isFrom,
    });
  }
  if (candidates.length === 0) {
    return { headingRad: 0, sourceSegmentId: null, shortestAdjacentLengthM: shortest };
  }
  candidates.sort((a, b) => {
    if (a.leavesStation !== b.leavesStation) return a.leavesStation ? -1 : 1;
    if (a.lengthM !== b.lengthM) return b.lengthM - a.lengthM;
    return a.segId < b.segId ? -1 : a.segId > b.segId ? 1 : 0;
  });
  const best = candidates[0] as Candidate;
  return { headingRad: best.headingRad, sourceSegmentId: best.segId, shortestAdjacentLengthM: shortest };
}

/** Setengah footprint stasiun, adaptif terhadap panjang segmen tetangga terpendek. */
export function computeFootprintHalfLengthM(shortestAdjacentLengthM: number | null): number {
  if (shortestAdjacentLengthM === null || !Number.isFinite(shortestAdjacentLengthM)) {
    return STATION_FOOTPRINT_HALF_M;
  }
  return clampNumber(
    shortestAdjacentLengthM * STATION_FOOTPRINT_SEGMENT_RATIO,
    STATION_FOOTPRINT_MIN_HALF_M,
    STATION_FOOTPRINT_MAX_HALF_M,
  );
}

export interface StationRailLine {
  readonly id: string;
  readonly role: 'main' | 'loop' | 'siding';
  readonly lane: 'fwd' | 'bwd';
  readonly points: ReadonlyArray<Coord>;
  readonly speedKmh: number;
  readonly blockId: string | null;
}

export interface StationBufferStop {
  readonly id: string;
  readonly points: ReadonlyArray<Coord>;
}

export interface StationSignalAnchor {
  readonly signalId: string;
  readonly kind: SignalKind;
  readonly lane: 'fwd' | 'bwd';
  /** Arah hadap sinyal: +1 searah fwd stasiun, -1 arah lawan (bwd). */
  readonly dirSign: 1 | -1;
  readonly coord: Coord;
  readonly stationId: string;
}

export interface StationBoardAnchor {
  readonly boardId: string;
  readonly anchorKind: SpeedBoard['anchorKind'];
  readonly lane: 'fwd' | 'bwd';
  readonly coord: Coord;
  readonly speedKmh: number;
  readonly label: string;
  readonly stationId: string;
}

export interface StationCutConnection {
  readonly segmentId: string;
  readonly nodeSide: 'from' | 'to';
  readonly cutM: number;
}

export interface StationSeamTransition {
  readonly segmentId: string;
  readonly nodeSide: 'from' | 'to';
  readonly trimDistanceM: number;
  readonly transitionLenM: number;
  /** Garis tengah transisi dari P0_mid (badan stasiun) ke P1_center (trim koridor). */
  readonly centerPoints: ReadonlyArray<Coord>;
}

export interface StationLayout {
  readonly stationId: string;
  readonly origin: Coord;
  readonly headingRad: number;
  readonly halfLengthM: number;
  readonly frame: LocalFrame;
  readonly rails: ReadonlyArray<StationRailLine>;
  readonly turnouts: ReadonlyArray<Coord>;
  readonly bufferStops: ReadonlyArray<StationBufferStop>;
  readonly signalAnchors: ReadonlyArray<StationSignalAnchor>;
  readonly boardAnchors: ReadonlyArray<StationBoardAnchor>;
  readonly cutConnections: ReadonlyArray<StationCutConnection>;
  readonly seamTransitions: ReadonlyArray<StationSeamTransition>;
  readonly connectionHead: Coord | null;
  readonly connectionTail: Coord | null;
}

export interface StationLayoutInput {
  readonly station: Station;
  readonly topology: StationTopology;
  readonly signals: ReadonlyArray<SnapshotSignal>;
  readonly speedBoards: ReadonlyArray<SpeedBoard>;
  readonly adjacentSegments: ReadonlyArray<Segment>;
  readonly runningHand: RunningHand;
}

/** Ambil lajur & indeks jalur peron dari id blok/sinyal (`...-platform-fwd-1`, `...-exit-st-1-bwd-2`). */
export function parseLaneAndIndex(id: string): { readonly lane: 'fwd' | 'bwd'; readonly index: number } | null {
  const match = /-(fwd|bwd)(?:-(\d+))?$/.exec(id);
  if (!match) return null;
  const lane = match[1] === 'bwd' ? 'bwd' : 'fwd';
  const index = match[2] === undefined ? 0 : Number(match[2]);
  return { lane, index: Number.isFinite(index) ? index : 0 };
}

function inferSignalKind(id: string, fallback: SignalKind): SignalKind {
  if (id.startsWith('sig-entry-')) return 'entry';
  if (id.startsWith('sig-through-')) return 'through';
  if (id.startsWith('sig-exit-')) return 'exit';
  return fallback;
}

/** Deduplikasi papan kecepatan yang posisinya terlalu rapat (deterministik, urutan dipertahankan). */
export function dedupeBoardAnchors<T extends { readonly coord: Coord; readonly boardId: string }>(
  anchors: ReadonlyArray<T>,
  minDistanceM: number = MIN_BOARD_SEPARATION_M,
): ReadonlyArray<T> {
  const kept: T[] = [];
  for (const anchor of anchors) {
    let tooClose = false;
    for (const existing of kept) {
      const latRef = (existing.coord.lat + anchor.coord.lat) / 2;
      const dx = (anchor.coord.lng - existing.coord.lng) * metersPerDegLon(latRef);
      const dy = (anchor.coord.lat - existing.coord.lat) * M_PER_DEG_LAT;
      if (Math.hypot(dx, dy) < minDistanceM) {
        tooClose = true;
        break;
      }
    }
    if (!tooClose) kept.push(anchor);
  }
  return kept;
}

/** Bangun layout lengkap satu stasiun (sumbu mengikuti segmen aktual, tersambung tepat di titik potong). */
export function computeStationLayout(input: StationLayoutInput): StationLayout {
  const { station, topology, signals, speedBoards, adjacentSegments, runningHand } = input;
  const handSign = handSignOf(runningHand);
  const axis = computeStationAxis(station, adjacentSegments);
  const frame: LocalFrame = { origin: station.coord, headingRad: axis.headingRad };
  /** Koordinat lokal (x = searah sumbu +fwd, y lateral dengan fwd negatif) → dunia (ter-cermin sesuai runningHand). */
  const toWorldLocal = (x: number, y: number): Coord => localToWorld(frame, { x, y: y * handSign });

  const mainY = DETAIL_LANE_HALF_SPACING_M;
  const loopBaseY = LOOP_TRACK_OFFSET_M;
  const loopStep = LOOP_TRACK_STEP_M;
  const L0 = computeFootprintHalfLengthM(axis.shortestAdjacentLengthM);
  const nodeId = station.nodeId;

  // ── Kandidat sambungan segmen tetangga (sebelum penentuan panjang badan & trim) ──
  interface RawConnection {
    readonly segment: Segment;
    readonly isFrom: boolean;
    readonly nodeSide: 'from' | 'to';
    readonly fromPoints: ReadonlyArray<Coord>;
    readonly baseLocal: LocalPoint;
  }
  const rawConnections: RawConnection[] = [];
  if (nodeId) {
    for (const seg of adjacentSegments) {
      if (seg.status !== 'active') continue;
      const fromNode = pointsFromNode(seg, nodeId);
      if (!fromNode) continue;
      const baseArc = Math.min(L0, Math.max(1, seg.lengthM * 0.45));
      const basePoint = pointAlongPolylineM(fromNode.points, baseArc);
      rawConnections.push({
        segment: seg,
        isFrom: fromNode.isFrom,
        nodeSide: fromNode.isFrom ? 'from' : 'to',
        fromPoints: fromNode.points,
        baseLocal: worldToLocal(frame, basePoint),
      });
    }
  }
  let headRaw: RawConnection | null = null;
  let tailRaw: RawConnection | null = null;
  for (const dep of rawConnections) {
    if (dep.baseLocal.x >= 0) {
      if (
        !headRaw ||
        dep.baseLocal.x > headRaw.baseLocal.x ||
        (dep.baseLocal.x === headRaw.baseLocal.x && dep.segment.id < headRaw.segment.id)
      ) {
        headRaw = dep;
      }
    } else if (
      !tailRaw ||
      dep.baseLocal.x < tailRaw.baseLocal.x ||
      (dep.baseLocal.x === tailRaw.baseLocal.x && dep.segment.id < tailRaw.segment.id)
    ) {
      tailRaw = dep;
    }
  }

  // Badan stasiun mungkin dipendekkan hanya bila segmen tetangga terlalu pendek untuk leher transisi.
  let bodyHalfLen = L0;
  for (const raw of rawConnections) {
    const seg = raw.segment;
    const minTrans = seg.tracks === 2 ? 85 : Math.max(100, mainY * 8);
    const maxAllowed = Math.max(20, seg.lengthM * 0.45);
    const effectiveMin = Math.min(minTrans, maxAllowed);
    const trimCap = Math.max(40, seg.lengthM * 0.88);
    if (bodyHalfLen + effectiveMin > trimCap) {
      bodyHalfLen = Math.max(24, Math.min(bodyHalfLen, trimCap - effectiveMin));
    }
  }
  const L = bodyHalfLen;
  const turn = Math.min(TURNOUT_LENGTH_M, Math.max(18, L * 0.34));

  interface ConnSeam {
    readonly segment: Segment;
    readonly isFrom: boolean;
    readonly nodeSide: 'from' | 'to';
    readonly cutM: number;
    readonly centerPoint: Coord;
    readonly local: LocalPoint;
    readonly dirSign: 1 | -1;
    readonly dvM: number;
    readonly transitionLenM: number;
    readonly centerPoints: ReadonlyArray<Coord>;
    readonly laneTransitions: { readonly fwd?: ReadonlyArray<Coord>; readonly bwd?: ReadonlyArray<Coord> };
  }

  const connSeams: ConnSeam[] = [];
  const seamTransitions: StationSeamTransition[] = [];
  for (const raw of rawConnections) {
    const seg = raw.segment;
    const segLen = Math.max(1, seg.lengthM);
    const baseArc = Math.min(L, segLen * 0.9);
    const baseCenter = nodeId
      ? corridorEndpointAtNode(seg, nodeId, null, baseArc, runningHand)
      : null;
    const baseLocal = baseCenter ? worldToLocal(frame, baseCenter.coord) : raw.baseLocal;
    const dv = Math.abs(baseLocal.y);
    const minTrans = seg.tracks === 2 ? 85 : Math.max(100, mainY * 8);
    const maxAllowed = Math.max(20, segLen * 0.45);
    const rawTrans = Math.max(minTrans, dv * 7);
    let transitionLen = Math.min(maxAllowed, rawTrans);
    const maxTrim = Math.max(L + 20, segLen * 0.88);
    if (L + transitionLen > maxTrim) transitionLen = Math.max(20, maxTrim - L);
    const trimDistance = Math.min(segLen * 0.92, L + transitionLen);
    const centerAtTrim = nodeId
      ? corridorEndpointAtNode(seg, nodeId, null, trimDistance, runningHand)
      : null;
    const centerPoint =
      centerAtTrim?.coord ?? pointAlongPolylineM(raw.fromPoints, Math.min(trimDistance, segLen));
    const local = worldToLocal(frame, centerPoint);
    const dirSign: 1 | -1 = local.x >= 0 ? 1 : -1;

    let centerPoints: ReadonlyArray<Coord> = [];
    let laneTransitions: { readonly fwd?: ReadonlyArray<Coord>; readonly bwd?: ReadonlyArray<Coord> } = {};
    const isHead = raw === headRaw;
    const isTail = raw === tailRaw;
    if ((isHead || isTail) && centerAtTrim && nodeId) {
      // ── Zona 2: leher transisi halus (Cubic Hermite C1) dari badan stasiun ke titik trim koridor ──
      const T0 = dirSign === 1 ? axis.headingRad : normalizeRad(axis.headingRad + Math.PI);
      const P0mid = toWorldLocal(dirSign * L, 0);
      const P0fwd = toWorldLocal(dirSign * L, -mainY);
      const P0bwd = toWorldLocal(dirSign * L, +mainY);
      const P1mid = centerAtTrim.coord;
      const T1 = centerAtTrim.outwardTangentRad;
      const distMid = distanceMeters(P0mid, P1mid);
      const handleLen = Math.min(distMid * 0.45, transitionLen * 0.55);
      centerPoints = cubicHermiteSeamCurve(P0mid, T0, P1mid, T1, handleLen);
      if (seg.tracks === 2) {
        const fwdEnd = corridorEndpointAtNode(seg, nodeId, 'fwd', trimDistance, runningHand);
        const bwdEnd = corridorEndpointAtNode(seg, nodeId, 'bwd', trimDistance, runningHand);
        if (fwdEnd && bwdEnd) {
          const n0 = leftNormalVector(T0);
          const n1 = leftNormalVector(T1);
          const sideFwd = dotMeters(P1mid, fwdEnd.coord, n1);
          const sideBwd = dotMeters(P1mid, bwdEnd.coord, n1);
          const leftEnd = sideFwd >= sideBwd ? fwdEnd.coord : bwdEnd.coord;
          const rightEnd = sideFwd >= sideBwd ? bwdEnd.coord : fwdEnd.coord;
          const stationFwdSide = dotMeters(P0mid, P0fwd, n0);
          const stationBwdSide = dotMeters(P0mid, P0bwd, n0);
          const leftLane: 'fwd' | 'bwd' = stationFwdSide >= stationBwdSide ? 'fwd' : 'bwd';
          const fwdTarget = leftLane === 'fwd' ? leftEnd : rightEnd;
          const bwdTarget = leftLane === 'fwd' ? rightEnd : leftEnd;
          laneTransitions = {
            fwd: cubicHermiteSeamCurve(P0fwd, T0, fwdTarget, T1, handleLen),
            bwd: cubicHermiteSeamCurve(P0bwd, T0, bwdTarget, T1, handleLen),
          };
        }
      } else {
        // Single track: wesel Y simetris halus — kedua rel badan bertemu di P1 tengah (tanpa dinding '[').
        laneTransitions = {
          fwd: cubicHermiteSeamCurve(P0fwd, T0, P1mid, T1, handleLen),
          bwd: cubicHermiteSeamCurve(P0bwd, T0, P1mid, T1, handleLen),
        };
      }
      seamTransitions.push({
        segmentId: seg.id,
        nodeSide: raw.nodeSide,
        trimDistanceM: trimDistance,
        transitionLenM: transitionLen,
        centerPoints,
      });
    }
    connSeams.push({
      segment: seg,
      isFrom: raw.isFrom,
      nodeSide: raw.nodeSide,
      cutM: trimDistance,
      centerPoint,
      local,
      dirSign,
      dvM: dv,
      transitionLenM: transitionLen,
      centerPoints,
      laneTransitions,
    });
  }

  const findConn = (raw: RawConnection | null): ConnSeam | null =>
    raw === null
      ? null
      : connSeams.find((c) => c.segment.id === raw.segment.id && c.nodeSide === raw.nodeSide) ?? null;
  const headConn = findConn(headRaw);
  const tailConn = findConn(tailRaw);
  const connectionHead = headConn ? headConn.centerPoint : null;
  const connectionTail = tailConn ? tailConn.centerPoint : null;

  const uniqueCuts: StationCutConnection[] = [];
  for (const conn of connSeams) {
    const cut: StationCutConnection = {
      segmentId: conn.segment.id,
      nodeSide: conn.nodeSide,
      cutM: conn.cutM,
    };
    if (!uniqueCuts.some((c) => c.segmentId === cut.segmentId && c.nodeSide === cut.nodeSide)) {
      uniqueCuts.push(cut);
    }
  }

  const pushUnique = (points: Coord[], coord: Coord): void => {
    const last = points[points.length - 1];
    if (last && distanceMeters(last, coord) <= 0.001) return;
    points.push(coord);
  };

  // ── Rail rel stasiun ──
  const rails: StationRailLine[] = [];
  const bufferStops: StationBufferStop[] = [];
  const turnouts: Coord[] = [];

  const throughBlockFwd = topology.throughBlockIds.find((id) => id.endsWith('-fwd')) ?? null;
  const throughBlockBwd = topology.throughBlockIds.find((id) => id.endsWith('-bwd')) ?? null;
  const platformBlockFwd = topology.platformBlockIds.find((id) => parseLaneAndIndex(id)?.lane === 'fwd') ?? null;
  const platformBlockBwd = topology.platformBlockIds.find((id) => parseLaneAndIndex(id)?.lane === 'bwd') ?? null;

  const throughBoard = speedBoards.find((b) => b.anchorKind === 'station-through');
  const loopBoard = speedBoards.find((b) => b.anchorKind === 'station-loop');
  const sidingBoard = speedBoards.find((b) => b.anchorKind === 'siding');
  const throughSpeed = throughBoard?.speedKmh ?? DEFAULT_CORRIDOR_SPEED_KMH;
  const loopSpeed = loopBoard?.speedKmh ?? DEFAULT_LOOP_SPEED_KMH;
  const sidingSpeed = sidingBoard?.speedKmh ?? DEFAULT_SIDING_SPEED_KMH;

  const mainSwitchHalf = Math.max(4, L - turn);

  for (const lane of ['fwd', 'bwd'] as const) {
    const side = lane === 'fwd' ? -1 : 1;
    const trackY = side * mainY;
    const worldPoints: Coord[] = [];

    // Zona 2 (sisi ekor): rail berjalan koridor → badan stasiun.
    const tailTransition = tailConn?.laneTransitions[lane];
    if (tailTransition && tailTransition.length >= 2) {
      for (let i = tailTransition.length - 1; i >= 0; i -= 1) {
        const sample = tailTransition[i];
        if (sample) pushUnique(worldPoints, sample);
      }
    } else {
      pushUnique(worldPoints, toWorldLocal(-L, trackY));
      bufferStops.push({
        id: `buf-${station.id}-${lane}-tail`,
        points: [toWorldLocal(-L, trackY - 6), toWorldLocal(-L, trackY + 6)],
      });
    }

    // Zona 1: badan stasiun lurus sejajar (v = ±halfLaneSpacingM).
    pushUnique(worldPoints, toWorldLocal(-L, trackY));
    if (mainSwitchHalf < L - 0.5) pushUnique(worldPoints, toWorldLocal(-mainSwitchHalf, trackY));
    if (mainSwitchHalf < L - 0.5) pushUnique(worldPoints, toWorldLocal(mainSwitchHalf, trackY));
    pushUnique(worldPoints, toWorldLocal(L, trackY));

    // Zona 2 (sisi kepala): badan stasiun → titik trim koridor (P1).
    const headTransition = headConn?.laneTransitions[lane];
    if (headTransition && headTransition.length >= 2) {
      for (const sample of headTransition) pushUnique(worldPoints, sample);
    } else {
      bufferStops.push({
        id: `buf-${station.id}-${lane}-head`,
        points: [toWorldLocal(L, trackY - 6), toWorldLocal(L, trackY + 6)],
      });
    }

    turnouts.push(toWorldLocal(-mainSwitchHalf, trackY), toWorldLocal(mainSwitchHalf, trackY));
    rails.push({
      id: `rail-${station.id}-main-${lane}`,
      role: 'main',
      lane,
      points: worldPoints,
      speedKmh: throughSpeed,
      blockId: lane === 'fwd' ? throughBlockFwd : throughBlockBwd,
    });
  }

  // ── Jalur belok/peron (trapesium bertingkat) — 2..6 jalur peron, distribusi simetris ──
  // fwd = ceil(jalur/2), bwd = floor(jalur/2) → 2: 1+1, 3: 2+1, 4: 2+2, 5: 3+2, 6: 3+3.
  const platformCount = Math.max(2, Math.round(station.platformTracks));
  const loopsByLane: Record<'fwd' | 'bwd', number> = {
    fwd: Math.max(1, Math.ceil(platformCount / 2)),
    bwd: Math.max(1, Math.floor(platformCount / 2)),
  };
  const loopsPerSide = Math.max(loopsByLane.fwd, loopsByLane.bwd);
  interface LoopInfo {
    readonly halfInner: number;
    readonly corner: number;
    readonly innerY: number;
    readonly outerY: number;
  }
  /** Kurva-S C¹ (Hermite halus, tangent horizontal di kedua ujung) untuk wesel belok. */
  const smoothS = (
    x0: number,
    y0: number,
    x1: number,
    y1: number,
  ): Array<{ readonly x: number; readonly y: number }> => {
    const run = Math.abs(x1 - x0);
    const steps = Math.max(6, Math.ceil(run / 4));
    const pts: Array<{ readonly x: number; readonly y: number }> = [];
    for (let i = 0; i <= steps; i += 1) {
      const t = i / steps;
      const ease = t * t * (3 - 2 * t);
      pts.push({ x: x0 + (x1 - x0) * t, y: y0 + (y1 - y0) * ease });
    }
    return pts;
  };
  const loopInfos: Record<'fwd' | 'bwd', LoopInfo[]> = { fwd: [], bwd: [] };
  for (const lane of ['fwd', 'bwd'] as const) {
    const side = lane === 'fwd' ? -1 : 1;
    const laneLoops = loopsByLane[lane];
    for (let k = 0; k < laneLoops; k += 1) {
      const innerAbs = k === 0 ? mainY : loopBaseY + (k - 1) * loopStep;
      const outerAbs = loopBaseY + k * loopStep;
      const innerY = side * innerAbs;
      const outerY = side * outerAbs;
      // Jalur belok k menempel ke jalur dalam (main/loop sebelumnya) pada titik wesel;
      // transisi C¹ memakai run memadai agar Δbearing per 5 m tetap halus.
      const halfInner = Math.max(
        8,
        k === 0 ? mainSwitchHalf : (loopInfos[lane][k - 1]?.corner ?? mainSwitchHalf),
      );
      const delta = Math.abs(outerY - innerY);
      const maxRun = Math.max(4, halfInner - Math.max(4, halfInner * 0.25));
      const run = Math.max(6, Math.min(delta * 1.5, maxRun));
      const corner = Math.max(2, halfInner - run);
      loopInfos[lane].push({ halfInner, corner, innerY, outerY });
      const left = smoothS(-halfInner, innerY, -corner, outerY);
      const middle = [{ x: -corner, y: outerY }, { x: corner, y: outerY }];
      const right = smoothS(corner, outerY, halfInner, innerY);
      const pts = [...left, ...middle.slice(1), ...right.slice(1)];
      // Titik ujung loop tepat di titik wesel pada jalur lurus pasangannya.
      turnouts.push(
        toWorldLocal(-halfInner, innerY),
        toWorldLocal(-corner, outerY),
        toWorldLocal(corner, outerY),
        toWorldLocal(halfInner, innerY),
      );
      rails.push({
        id: `rail-${station.id}-loop-${lane}-${k}`,
        role: 'loop',
        lane,
        points: pts.map((p) => toWorldLocal(p.x, p.y)),
        speedKmh: loopSpeed,
        blockId: k === 0 ? (lane === 'fwd' ? platformBlockFwd : platformBlockBwd) : null,
      });
    }
  }

  // ── Jalur simpan (siding) di sisi luar jalur belok ──
  const sidingCount = Math.max(0, Math.min(4, station.sidingTracks));
  const outerLoopAbs = loopBaseY + (loopsPerSide - 1) * loopStep;
  const outerLoopInfo =
    loopInfos.bwd[loopInfos.bwd.length - 1] ?? loopInfos.fwd[loopInfos.fwd.length - 1] ?? null;
  const outerStraightHalf = outerLoopInfo ? Math.max(6, outerLoopInfo.corner) : Math.max(6, L * 0.2);
  const sidingStartX = -Math.min(L * 0.36, outerStraightHalf);
  const sidingYs: number[] = [];
  for (let i = 0; i < sidingCount; i += 1) {
    const yAbs = outerLoopAbs + SIDING_TRACK_OFFSET_STEP_M + i * SIDING_TRACK_OFFSET_STEP_M;
    sidingYs.push(yAbs);
    const y = +yAbs;
    const innerY = +outerLoopAbs;
    const pts: Array<{ readonly x: number; readonly y: number }> = [
      { x: sidingStartX, y: innerY },
      { x: -L * 0.16, y },
      { x: L * 0.24, y },
    ];
    rails.push({
      id: `rail-${station.id}-siding-${i}`,
      role: 'siding',
      lane: 'bwd',
      points: pts.map((p) => toWorldLocal(p.x, p.y)),
      speedKmh: sidingSpeed,
      blockId: topology.sidingBlockIds[i] ?? null,
    });
    bufferStops.push({
      id: `buf-${station.id}-siding-${i}`,
      points: [toWorldLocal(L * 0.24, y - 5), toWorldLocal(L * 0.24, y + 5)],
    });
    turnouts.push(toWorldLocal(sidingStartX, innerY));
  }

  // ── Anchor sinyal stasiun (entry / through / exit per jalur peron) ──
  // Selalu diukur dari rel miliknya yang aktual (jarak lateral = SIGNAL_SIDE_OFFSET_M).
  const signalById = new Map(signals.map((s) => [s.id, s]));
  const signalAnchors: StationSignalAnchor[] = [];
  const edgeInset = Math.min(10, Math.max(4, L * 0.04));
  for (const signalId of [
    ...topology.entrySignalIds,
    ...topology.throughSignalIds,
    ...topology.exitSignalIds,
  ]) {
    const parsed = parseLaneAndIndex(signalId);
    if (!parsed) continue;
    const lane = parsed.lane;
    const trackIndex = parsed.index;
    const stored = signalById.get(signalId);
    const kind = inferSignalKind(signalId, stored?.kind ?? 'block');
    const side = lane === 'fwd' ? -1 : 1;
    const trackY = side * mainY;
    let x = 0;
    let y = trackY + side * SIGNAL_SIDE_OFFSET_M;
    if (kind === 'entry') {
      x = lane === 'fwd' ? -(L - edgeInset) : L - edgeInset;
      x = clampNumber(x, -(L - 1), L - 1);
      y = trackY + side * SIGNAL_SIDE_OFFSET_M;
    } else if (kind === 'through') {
      const inset = Math.min(14, Math.max(2, L * 0.1));
      x = lane === 'fwd' ? L - inset : -(L - inset);
      y = trackY + side * SIGNAL_SIDE_OFFSET_M;
    } else if (kind === 'exit') {
      const laneLoops = loopInfos[lane];
      const info = laneLoops[Math.min(Math.max(0, trackIndex), Math.max(0, laneLoops.length - 1))];
      if (info) {
        const anchorX = Math.max(4, info.corner - 4);
        x = lane === 'fwd' ? anchorX : -anchorX;
        y = info.outerY + side * SIGNAL_SIDE_OFFSET_M;
      } else {
        x = lane === 'fwd' ? mainSwitchHalf - 4 : -(mainSwitchHalf - 4);
        y = trackY + side * SIGNAL_SIDE_OFFSET_M;
      }
    }
    signalAnchors.push({
      signalId,
      kind,
      lane,
      dirSign: lane === 'bwd' ? -1 : 1,
      coord: toWorldLocal(x, y),
      stationId: station.id,
    });
  }
  // Sinyal blok untuk tiap jalur simpan (melindungi siding).
  for (let i = 0; i < sidingCount; i += 1) {
    const sidingBlockId = topology.sidingBlockIds[i];
    if (!sidingBlockId) continue;
    const sig = signals.find(
      (candidate) => candidate.kind === 'block' && candidate.governedBlockIds.includes(sidingBlockId),
    );
    if (!sig) continue;
    const y = sidingYs[i] ?? outerLoopAbs + SIDING_TRACK_OFFSET_STEP_M;
    signalAnchors.push({
      signalId: sig.id,
      kind: 'block',
      lane: 'bwd',
      dirSign: -1,
      coord: toWorldLocal(-L * 0.12, y + SIGNAL_SIDE_OFFSET_M),
      stationId: station.id,
    });
  }

  // ── Anchor papan kecepatan (diamond) per lajur & jenis jalur ──
  const boardAnchors: StationBoardAnchor[] = [];
  const throughBoardId = throughBoard?.id ?? `sb-st-through-${station.id}`;
  const loopBoardId = loopBoard?.id ?? `sb-st-loop-${station.id}`;
  const sidingBoardId = sidingBoard?.id ?? `sb-st-siding-${station.id}`;
  for (const lane of ['fwd', 'bwd'] as const) {
    const side = lane === 'fwd' ? -1 : 1;
    const trackY = side * mainY;
    boardAnchors.push({
      boardId: `${throughBoardId}-${lane}`,
      anchorKind: 'station-through',
      lane,
      coord: toWorldLocal(lane === 'fwd' ? -L * 0.24 : L * 0.24, trackY),
      speedKmh: throughSpeed,
      label: `${Math.round(throughSpeed)}km/j`,
      stationId: station.id,
    });
    boardAnchors.push({
      boardId: `${loopBoardId}-${lane}-0`,
      anchorKind: 'station-loop',
      lane,
      coord: toWorldLocal(lane === 'fwd' ? -L * 0.16 : L * 0.16, side * loopBaseY),
      speedKmh: loopSpeed,
      label: `${Math.round(loopSpeed)}km/j`,
      stationId: station.id,
    });
    for (let k = 1; k < loopsByLane[lane]; k += 1) {
      const yAbs = loopBaseY + k * loopStep;
      boardAnchors.push({
        boardId: `${loopBoardId}-${lane}-${k}`,
        anchorKind: 'station-loop',
        lane,
        coord: toWorldLocal(k % 2 === 1 ? -L * 0.2 : L * 0.2, side * yAbs),
        speedKmh: loopSpeed,
        label: `${Math.round(loopSpeed)}km/j`,
        stationId: station.id,
      });
    }
  }
  for (let i = 0; i < sidingCount; i += 1) {
    const y = sidingYs[i] ?? outerLoopAbs + SIDING_TRACK_OFFSET_STEP_M;
    boardAnchors.push({
      boardId: `${sidingBoardId}-s${i}`,
      anchorKind: 'siding',
      lane: 'bwd',
      coord: toWorldLocal(L * 0.02, y),
      speedKmh: sidingSpeed,
      label: `${Math.round(sidingSpeed)}km/j`,
      stationId: station.id,
    });
  }

  return {
    stationId: station.id,
    origin: station.coord,
    headingRad: axis.headingRad,
    halfLengthM: L,
    frame,
    rails,
    turnouts,
    bufferStops,
    signalAnchors,
    boardAnchors: dedupeBoardAnchors(boardAnchors),
    cutConnections: uniqueCuts,
    seamTransitions,
    connectionHead,
    connectionTail,
  };
}

// ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
// Tata letak depo — parallel ladder yard 6..28 jalur (gaya seragam stasiun)
// ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━

/** Kecepatan tampilan leher akses depo (km/j, < 50). */
export const DEPOT_LEAD_SPEED_KMH = 40;
/** Kecepatan tampilan jalur simpan depo (km/j, < 50). */
export const DEPOT_TRACK_SPEED_KMH = 30;
/** Ambang jumlah jalur: ≤ 8 = satu sayap ladder, > 8 = dua sayap seimbang (atas & bawah leher). */
export const DEPOT_SINGLE_WING_MAX_TRACKS = 8;
export const DEPOT_TRACK_COUNT_MIN = 6;
export const DEPOT_TRACK_COUNT_MAX = 28;
/** [PROPOSED] Lebar maksimum satu sayap ladder (meter) agar tidak menutupi satu kecamatan. */
export const DEPOT_WING_MAX_EXTENT_M = 220;
export const DEPOT_TRACK_SPACING_MIN_M = 12;
export const DEPOT_TRACK_SPACING_MAX_M = 26;
/** [PROPOSED] Lebar total lateral sayap tunggal (≤ 8 jalur) & per sayap (9..28 jalur). */
export const DEPOT_SINGLE_WING_LATERAL_M = 150;
export const DEPOT_WING_LATERAL_M = 180;
/** Sudut tulang ladder (wesel sisir) terhadap sumbu leher — jaminan nol persilangan. */
export const DEPOT_LADDER_ANGLE_DEG = 26;
/** [PROPOSED] Panjang badan jalur simpan setelah wesel terakhir (meter). */
export const DEPOT_BODY_LENGTH_MIN_M = 140;
export const DEPOT_BODY_LENGTH_MAX_M = 240;
export const DEPOT_BODY_LENGTH_RATIO = 0.55;
/** Offset lateral kapsul sinyal & papan dari sumbu leher (meter). */
export const DEPOT_SIGNAL_LATERAL_M = 36;
export const DEPOT_BOARD_LATERAL_M = 10;
/** [PROPOSED] Panjang leher depo minimum (meter) agar papan 40km/j & sinyal tersusun lega. */
export const DEPOT_LEAD_MIN_M = 450;
/** Margin zona eksklusi visual di sekitar footprint leher depo (meter). */
export const DEPOT_VISUAL_EXCLUSION_MARGIN_M = 90;

export interface DepotRailLine {
  readonly id: string;
  readonly role: 'lead' | 'ladder' | 'track';
  readonly points: ReadonlyArray<Coord>;
  readonly speedKmh: number;
  readonly blockId: string | null;
  /** Indeks jalur simpan 1..N (null untuk leher & tulang ladder). */
  readonly trackIndex: number | null;
}

export interface DepotBoardAnchor {
  readonly boardId: string;
  readonly anchorKind: 'depot-lead' | 'depot-track';
  readonly coord: Coord;
  readonly speedKmh: number;
  readonly label: string;
  readonly depotId: string;
}

export interface DepotSignalAnchor {
  readonly signalId: string;
  readonly kind: SignalKind;
  readonly coord: Coord;
  readonly depotId: string;
}

export interface DepotLayout {
  readonly depotId: string;
  readonly origin: Coord;
  readonly headingRad: number;
  readonly halfLengthM: number;
  readonly frame: LocalFrame;
  readonly trackCount: number;
  readonly spacingM: number;
  readonly twoWings: boolean;
  readonly rails: ReadonlyArray<DepotRailLine>;
  readonly turnouts: ReadonlyArray<Coord>;
  readonly bufferStops: ReadonlyArray<StationBufferStop>;
  readonly signalAnchors: ReadonlyArray<DepotSignalAnchor>;
  readonly boardAnchors: ReadonlyArray<DepotBoardAnchor>;
  readonly badge: { readonly coord: Coord; readonly text: string } | null;
  readonly cutConnections: ReadonlyArray<StationCutConnection>;
  readonly connectionHead: Coord | null;
  readonly connectionTail: Coord | null;
}

export interface DepotLayoutInput {
  readonly depot: Depot;
  readonly topology: DepotTopology;
  readonly signals: ReadonlyArray<SnapshotSignal>;
  readonly speedBoards: ReadonlyArray<SpeedBoard>;
  readonly adjacentSegments: ReadonlyArray<Segment>;
  readonly runningHand: RunningHand;
}

/** Panjang potongan rel akses untuk leher depo (meter) — minimum lega agar papan & sinyal tidak berhimpit. */
export function computeDepotLeadCutM(segmentLengthM: number): number {
  const length = Math.max(0, segmentLengthM);
  return Math.min(length * 0.48, Math.max(computeFootprintHalfLengthM(length), DEPOT_LEAD_MIN_M));
}

/** Jumlah jalur simpan & jumlah baris per sayap untuk sebuah depo. */
export function depotWingPlan(trackCount: number): {
  readonly tracks: number;
  readonly twoWings: boolean;
  readonly upper: number;
  readonly lower: number;
  readonly maxPerWing: number;
  readonly spacingM: number;
} {
  const tracks = Math.min(DEPOT_TRACK_COUNT_MAX, Math.max(DEPOT_TRACK_COUNT_MIN, Math.round(trackCount)));
  const twoWings = tracks > DEPOT_SINGLE_WING_MAX_TRACKS;
  const upper = twoWings ? Math.ceil(tracks / 2) : tracks;
  const lower = twoWings ? Math.floor(tracks / 2) : 0;
  const maxPerWing = Math.max(1, Math.max(upper, lower));
  const spacingM = twoWings
    ? clampNumber(DEPOT_WING_LATERAL_M / maxPerWing, DEPOT_TRACK_SPACING_MIN_M, DEPOT_TRACK_SPACING_MAX_M)
    : clampNumber(
        DEPOT_SINGLE_WING_LATERAL_M / Math.max(1, tracks - 1),
        DEPOT_TRACK_SPACING_MIN_M,
        DEPOT_TRACK_SPACING_MAX_M,
      );
  return { tracks, twoWings, upper, lower, maxPerWing, spacingM };
}

/** Satu jalur simpan terencana dalam koordinat lokal depo (u = sepanjang leher, v = lateral kanan). */
export interface DepotPlannedTrack {
  readonly index: number;
  readonly wingSign: 1 | -1;
  readonly uTurn: number;
  readonly v: number;
}

/** Tulang ladder (garis miring wesel sisir) satu sayap. */
export interface DepotPlannedSpine {
  readonly sign: 1 | -1;
  readonly endU: number;
  readonly endV: number;
}

export interface DepotGeometryPlan {
  readonly tracks: number;
  readonly twoWings: boolean;
  readonly spacingM: number;
  readonly stepU: number;
  readonly bodyLengthM: number;
  readonly uEnd: number;
  readonly plannedTracks: ReadonlyArray<DepotPlannedTrack>;
  readonly spines: ReadonlyArray<DepotPlannedSpine>;
}

/**
 * Rencana geometri wesel sisir (parallel ladder yard) — DIJAMIN nol persilangan:
 * - Setiap jalur bercabang dari SATU garis tulang miring (spine) pada titik wesel berurutan
 *   (u_turn, v_turn) yang kolinear, lalu membentang sejajar sumbu u sampai u_end.
 * - Jalur k tidak pernah memotong jalur lain maupun tulang ladder di luar titik weselnya.
 * - Semua buffer stop sejajar pada satu garis u = u_end.
 */
export function buildDepotGeometry(input: {
  readonly trackCount: number;
  readonly straightFirstTrack: boolean;
  readonly bodyLengthM: number;
}): DepotGeometryPlan {
  const plan = depotWingPlan(input.trackCount);
  const spacing = plan.spacingM;
  const stepU = spacing / Math.tan(DEPOT_LADDER_ANGLE_DEG * DEG_TO_RAD);
  const plannedTracks: DepotPlannedTrack[] = [];
  const spines: DepotPlannedSpine[] = [];
  let nextIndex = 1;
  if (!plan.twoWings) {
    // Kasus 1 (6..8 jalur): satu sayap. Bila depo buntu (tanpa sambungan sisi jauh),
    // jalur 1 menerus lurus dari leher (v=0), jalur 2..N bercabang dari tulang miring.
    const straight = input.straightFirstTrack;
    for (let j = 0; j < plan.upper; j += 1) {
      const v = straight ? j * spacing : (j + 1) * spacing;
      const uTurn = straight ? j * stepU : (j + 1) * stepU;
      plannedTracks.push({ index: nextIndex, wingSign: 1, uTurn, v });
      nextIndex += 1;
    }
    const last = plannedTracks[plannedTracks.length - 1];
    if (last) spines.push({ sign: 1, endU: last.uTurn, endV: last.v });
  } else {
    // Kasus 2 (9..28 jalur): dua sayap simetris (kanan +v = ceil, kiri -v = floor) dari satu wesel pembagi.
    const buildWing = (sign: 1 | -1, count: number): void => {
      let lastU = 0;
      let lastV = 0;
      for (let j = 1; j <= count; j += 1) {
        const v = sign * j * spacing;
        const uTurn = j * stepU;
        plannedTracks.push({ index: nextIndex, wingSign: sign, uTurn, v });
        nextIndex += 1;
        lastU = uTurn;
        lastV = v;
      }
      if (count > 0) spines.push({ sign, endU: lastU, endV: lastV });
    };
    buildWing(1, plan.upper);
    buildWing(-1, plan.lower);
  }
  const maxTurnU = plannedTracks.reduce((max, track) => Math.max(max, track.uTurn), 0);
  const body = Math.max(1, input.bodyLengthM);
  return {
    tracks: plan.tracks,
    twoWings: plan.twoWings,
    spacingM: spacing,
    stepU,
    bodyLengthM: body,
    uEnd: maxTurnU + body,
    plannedTracks,
    spines,
  };
}

/** Bangun layout lengkap satu depo (parallel ladder yard) — murni, tersambung tepat ke rel akses. */
export function computeDepotLayout(input: DepotLayoutInput): DepotLayout {
  const { depot, topology, signals, speedBoards, adjacentSegments, runningHand } = input;
  const handSign = runningHand === 'left' ? -1 : 1;
  const axis = computeStationAxis({ coord: depot.coord, nodeId: depot.nodeId }, adjacentSegments);
  const L = computeFootprintHalfLengthM(axis.shortestAdjacentLengthM);
  const nodeId = depot.nodeId;

  // Titik sambung ke segmen akses (dipotong sepanjang L dari node depo).
  interface DepotConnection {
    readonly segmentId: string;
    readonly isFrom: boolean;
    readonly coord: Coord;
    readonly cutM: number;
  }
  const connections: DepotConnection[] = [];
  if (nodeId) {
    for (const seg of adjacentSegments) {
      if (seg.status !== 'active') continue;
      const fromNode = pointsFromNode(seg, nodeId);
      if (!fromNode) continue;
      // Leher depo diberi panjang lega (>= DEPOT_LEAD_MIN_M) agar papan 40km/j & sinyal tidak berhimpit.
      const cutM = computeDepotLeadCutM(seg.lengthM);
      const point = pointAlongPolylineM(fromNode.points, cutM);
      connections.push({ segmentId: seg.id, isFrom: fromNode.isFrom, coord: point, cutM });
    }
  }

  // Orientasi: arah +X = masuk ke halaman depo; sambungan jaringan di sisi -X bila memungkinkan.
  let headingRad = axis.headingRad;
  const pickConnections = (frameIn: LocalFrame): {
    readonly head: DepotConnection | null;
    readonly tail: DepotConnection | null;
  } => {
    let head: DepotConnection | null = null;
    let tail: DepotConnection | null = null;
    for (const conn of connections) {
      const local = worldToLocal(frameIn, conn.coord);
      if (local.x >= 0) {
        if (!head || local.x > worldToLocal(frameIn, head.coord).x) head = conn;
      } else if (!tail || local.x < worldToLocal(frameIn, tail.coord).x) {
        tail = conn;
      }
    }
    return { head, tail };
  };
  let picked = pickConnections({ origin: depot.coord, headingRad });
  if (!picked.tail && picked.head) {
    headingRad = normalizeRad(headingRad + Math.PI);
    picked = pickConnections({ origin: depot.coord, headingRad });
  }
  const frame: LocalFrame = { origin: depot.coord, headingRad };
  const headConn = picked.head ? worldToLocal(frame, picked.head.coord) : null;
  const tailConn = picked.tail ? worldToLocal(frame, picked.tail.coord) : null;
  const cutConnections: StationCutConnection[] = [];
  for (const conn of [picked.head, picked.tail]) {
    if (!conn) continue;
    if (cutConnections.some((c) => c.segmentId === conn.segmentId && c.nodeSide === (conn.isFrom ? 'from' : 'to'))) {
      continue;
    }
    cutConnections.push({
      segmentId: conn.segmentId,
      nodeSide: conn.isFrom ? 'from' : 'to',
      cutM: conn.cutM,
    });
  }

  const leadSpeed =
    speedBoards.find((b) => b.anchorKind === 'depot-lead')?.speedKmh ?? DEPOT_LEAD_SPEED_KMH;
  const trackSpeed =
    speedBoards.find((b) => b.anchorKind === 'depot-track')?.speedKmh ?? DEPOT_TRACK_SPEED_KMH;

  // Koordinat lokal (u, v): u = sepanjang leher menuju dalam halaman depo, v = lateral KANAN arah masuk.
  // File lokal memakai +y = kiri, sehingga v dipetakan ke y = -v (lalu dicerminkan handSign).
  const toWorldUV = (u: number, v: number): Coord => localToWorld(frame, { x: u, y: -v * handSign });

  const bodyLength = clampNumber(
    DEPOT_BODY_LENGTH_RATIO * L,
    DEPOT_BODY_LENGTH_MIN_M,
    DEPOT_BODY_LENGTH_MAX_M,
  );
  // Depo buntu (tanpa sambungan sisi jauh): jalur 1 menerus lurus dari leher (v = 0).
  const straightFirstTrack = headConn === null;
  const geometry = buildDepotGeometry({
    trackCount: topology.trackCount,
    straightFirstTrack,
    bodyLengthM: bodyLength,
  });
  const spacing = geometry.spacingM;
  const uEnd = geometry.uEnd;
  const leadStartU = tailConn ? tailConn.x : -L;

  const rails: DepotRailLine[] = [];
  const turnouts: Coord[] = [];
  const bufferStops: StationBufferStop[] = [];

  // ── Leher akses (lead) 40 km/j: berhenti tepat di u = 0 (titik masuk wesel leher/ladder) ──
  const leadPts: LocalPoint[] = [];
  leadPts.push(tailConn ?? { x: -L, y: 0 });
  leadPts.push({ x: 0, y: 0 });
  if (headConn) leadPts.push({ x: headConn.x, y: headConn.y });
  rails.push({
    id: `rail-${depot.id}-lead`,
    role: 'lead',
    points: leadPts.map((p) => localToWorld(frame, { x: p.x, y: p.y * handSign })),
    speedKmh: leadSpeed,
    blockId: topology.leadBlockIds[0] ?? null,
    trackIndex: null,
  });
  if (!headConn && !tailConn) {
    bufferStops.push({
      id: `buf-${depot.id}-lead-tail`,
      points: [toWorldUV(-L, -6), toWorldUV(-L, 6)],
    });
  }

  // ── Tulang ladder miring (wesel sisir) — semua titik wesel kolinear sepanjang garis ini ──
  for (const spine of geometry.spines) {
    rails.push({
      id: `rail-${depot.id}-ladder-${spine.sign > 0 ? 'right' : 'left'}`,
      role: 'ladder',
      points: [toWorldUV(0, 0), toWorldUV(spine.endU, spine.endV)],
      speedKmh: trackSpeed,
      blockId: null,
      trackIndex: null,
    });
  }

  // ── Jalur simpan 30 km/j: sejajar sumbu u dari titik wesel sampai u_end (buffer sejajar) ──
  for (const track of geometry.plannedTracks) {
    rails.push({
      id: `rail-${depot.id}-track-${track.index}`,
      role: 'track',
      points: [toWorldUV(track.uTurn, track.v), toWorldUV(uEnd, track.v)],
      speedKmh: trackSpeed,
      blockId: topology.trackBlockIds[track.index - 1] ?? null,
      trackIndex: track.index,
    });
    // Wesel belah ketupat `<>` digambar pada titik cabang di tulang ladder.
    turnouts.push(toWorldUV(track.uTurn, track.v));
    bufferStops.push({
      id: `buf-${depot.id}-track-${track.index}`,
      points: [toWorldUV(uEnd, track.v - 6), toWorldUV(uEnd, track.v + 6)],
    });
  }

  // ── Sinyal kapsul: S.Keluar dekat halaman (sisi +v), S.Masuk di sisi luar dekat jaringan (sisi -v) ──
  const signalAnchors: DepotSignalAnchor[] = [];
  const signalById = new Map(signals.map((s) => [s.id, s]));
  const exitYardU = leadStartU * 0.18;
  const leadBoardU = leadStartU * 0.52;
  const entryOuterU = leadStartU * 0.88;
  topology.exitSignalIds.forEach((signalId, i) => {
    const isHeadSide = i > 0 && headConn !== null && headConn.x > 0;
    const u = isHeadSide && headConn ? headConn.x * 0.88 : exitYardU;
    const v = i === 0 ? DEPOT_SIGNAL_LATERAL_M : -DEPOT_SIGNAL_LATERAL_M;
    signalAnchors.push({
      signalId,
      kind: signalById.get(signalId)?.kind ?? 'exit',
      coord: toWorldUV(u, v),
      depotId: depot.id,
    });
  });
  for (const signalId of topology.entrySignalIds) {
    signalAnchors.push({
      signalId,
      kind: signalById.get(signalId)?.kind ?? 'entry',
      coord: toWorldUV(entryOuterU, -DEPOT_SIGNAL_LATERAL_M),
      depotId: depot.id,
    });
  }

  // ── Papan kecepatan: 40 km/j di tengah leher; 30 km/j di tengah area jalur simpan hijau ──
  const boardAnchors: DepotBoardAnchor[] = [];
  const leadBoard = speedBoards.find((b) => b.anchorKind === 'depot-lead');
  const trackBoard = speedBoards.find((b) => b.anchorKind === 'depot-track');
  boardAnchors.push({
    boardId: leadBoard?.id ?? `sb-depot-lead-${depot.id}`,
    anchorKind: 'depot-lead',
    coord: toWorldUV(topology.exitSignalIds.length > 0 ? leadBoardU : leadStartU / 2, DEPOT_BOARD_LATERAL_M),
    speedKmh: leadSpeed,
    label: `${Math.round(leadSpeed)}km/j`,
    depotId: depot.id,
  });
  const trackBoardId = trackBoard?.id ?? `sb-depot-track-${depot.id}`;
  const wingGroups = new Map<1 | -1, DepotPlannedTrack[]>();
  for (const track of geometry.plannedTracks) {
    const group = wingGroups.get(track.wingSign);
    if (group) group.push(track);
    else wingGroups.set(track.wingSign, [track]);
  }
  if (geometry.twoWings) {
    for (const sign of [1, -1] as const) {
      const group = wingGroups.get(sign) ?? [];
      if (group.length === 0) continue;
      const vCenter = group.reduce((sum, t) => sum + t.v, 0) / group.length;
      const uTurnMid = group.reduce((sum, t) => sum + t.uTurn, 0) / group.length;
      boardAnchors.push({
        boardId: `${trackBoardId}-${sign > 0 ? 'right' : 'left'}`,
        anchorKind: 'depot-track',
        coord: toWorldUV((uTurnMid + uEnd) / 2, vCenter),
        speedKmh: trackSpeed,
        label: `${Math.round(trackSpeed)}km/j`,
        depotId: depot.id,
      });
    }
  } else {
    const singleGroup = wingGroups.get(1) ?? [];
    const vCenter =
      singleGroup.length > 0 ? singleGroup.reduce((sum, t) => sum + t.v, 0) / singleGroup.length : spacing;
    const uTurnMid =
      singleGroup.length > 0 ? singleGroup.reduce((sum, t) => sum + t.uTurn, 0) / singleGroup.length : 0;
    boardAnchors.push({
      boardId: trackBoardId,
      anchorKind: 'depot-track',
      coord: toWorldUV((uTurnMid + uEnd) / 2, vCenter),
      speedKmh: trackSpeed,
      label: `${Math.round(trackSpeed)}km/j`,
      depotId: depot.id,
    });
  }

  // ── Badge ringkas: di sisi luar batas terluar halaman depo (bukan di atas jalur/ikon/sinyal) ──
  const allV = geometry.plannedTracks.map((t) => t.v);
  const maxV = allV.length > 0 ? Math.max(...allV) : 0;
  const minV = allV.length > 0 ? Math.min(...allV) : 0;
  const badgeOuterMargin = spacing * 1.25;
  const badgeV = geometry.twoWings ? minV - badgeOuterMargin : maxV + badgeOuterMargin;
  const badgeU = (uEnd + geometry.spines.reduce((max, spine) => Math.max(max, spine.endU), 0)) / 2;
  const badge = {
    coord: toWorldUV(badgeU, badgeV),
    text: `Depo: ${geometry.tracks} jalur · ${Math.round(trackSpeed)}km/j`,
  };

  return {
    depotId: depot.id,
    origin: depot.coord,
    headingRad,
    halfLengthM: L,
    frame,
    trackCount: geometry.tracks,
    spacingM: spacing,
    twoWings: geometry.twoWings,
    rails,
    turnouts,
    bufferStops,
    signalAnchors,
    boardAnchors: dedupeBoardAnchors(boardAnchors),
    badge,
    cutConnections,
    connectionHead: headConn ? localToWorld(frame, headConn) : null,
    connectionTail: tailConn ? localToWorld(frame, tailConn) : null,
  };
}

// ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
// Geometri koridor blok 350 m, garis ukur span, occupancy & probe
// ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━

export type DepotWingKind = 'single' | 'upper' | 'lower';

export type BlockHighlightState = 'free' | 'occupied' | 'reserved' | 'degraded' | 'power-out';
export type SegmentStatusKind = 'single-track' | 'conventional' | 'power-out';
export type SegmentDetailMode = 'auto-block-350' | 'single-track' | 'conventional' | 'power-out';

export interface BlockSignalAnchor {
  readonly signalId: string;
  readonly coord: Coord;
  readonly lane: 'fwd' | 'bwd';
}

export interface BlockSpanGeometry {
  readonly points: ReadonlyArray<Coord>;
  readonly ticks: ReadonlyArray<{ readonly from: Coord; readonly to: Coord }>;
  readonly labelCoord: Coord;
  readonly label: string;
}

export interface BlockScene {
  readonly blockId: string;
  readonly segmentId: string;
  readonly lane: 'fwd' | 'bwd' | 'both';
  readonly blockMode: BlockMode;
  readonly index: number;
  readonly lengthM: number;
  readonly points: ReadonlyArray<Coord>;
  readonly railPoints: ReadonlyArray<Coord>;
  readonly fillPolygon: ReadonlyArray<Coord>;
  readonly span: BlockSpanGeometry | null;
  readonly signalAnchors: ReadonlyArray<BlockSignalAnchor>;
  readonly highlight: BlockHighlightState;
}

export interface SegmentDetailScene {
  readonly segmentId: string;
  readonly mode: SegmentDetailMode;
  readonly autoBlock: boolean;
  readonly statusKind: SegmentStatusKind | null;
  readonly blocks: ReadonlyArray<BlockScene>;
  readonly laneRails: ReadonlyArray<{
    readonly lane: 'fwd' | 'bwd';
    readonly points: ReadonlyArray<Coord>;
  }>;
  /** Rel tengah segmen single track (meter-offset detail). */
  readonly centerRail?: ReadonlyArray<Coord> | null;
  /** Garis LAA tengah segmen ber-elektrifikasi (meter-offset detail). */
  readonly laaLine?: ReadonlyArray<Coord> | null;
  readonly statusLabel: { readonly coord: Coord; readonly kind: SegmentStatusKind } | null;
}

export interface DetailSignalAnchor {
  readonly signalId: string;
  readonly coord: Coord;
  readonly source: 'station' | 'block' | 'depot';
  readonly lane?: 'fwd' | 'bwd' | 'both';
  readonly dirSign?: 1 | -1;
}

export interface DetailBoardAnchor {
  readonly boardId: string;
  readonly coord: Coord;
  readonly speedKmh: number;
  readonly label: string;
  readonly anchorKind: SpeedBoard['anchorKind'];
  readonly stationId: string | null;
  readonly segmentId: string | null;
  readonly direction: 'fwd' | 'bwd' | 'both';
  readonly blockMode: BlockMode | null;
}

export interface DetailSpanLabel {
  readonly blockId: string;
  readonly coord: Coord;
  readonly label: string;
}

export interface DetailStatusLabel {
  readonly id: string;
  readonly segmentId: string;
  readonly coord: Coord;
  readonly kind: SegmentStatusKind;
}

export interface DetailProbeMarker {
  readonly probeId: string;
  readonly coord: Coord;
  readonly propulsion: 'electric' | 'diesel';
}

export interface SegmentCut {
  readonly startCutM: number;
  readonly endCutM: number;
}

export interface DetailSceneInput {
  readonly signaling: SnapshotSignaling;
  readonly segments: ReadonlyArray<Segment>;
  readonly stations: ReadonlyArray<Station>;
  readonly depots?: ReadonlyArray<Depot>;
  readonly segLaa?: ReadonlyArray<SegLaa>;
  readonly faults?: ReadonlyArray<PowerOutFault>;
}

export interface DetailDepotBadge {
  readonly id: string;
  readonly depotId: string;
  readonly coord: Coord;
  readonly text: string;
}

export interface DetailScene {
  readonly stations: ReadonlyArray<StationLayout>;
  readonly depots: ReadonlyArray<DepotLayout>;
  readonly segments: ReadonlyArray<SegmentDetailScene>;
  readonly probes: ReadonlyArray<DetailProbeMarker>;
  readonly cutBySegment: Readonly<Record<string, SegmentCut>>;
  readonly signalAnchors: ReadonlyArray<DetailSignalAnchor>;
  readonly boardAnchors: ReadonlyArray<DetailBoardAnchor>;
  readonly spanLabels: ReadonlyArray<DetailSpanLabel>;
  readonly statusLabels: ReadonlyArray<DetailStatusLabel>;
  readonly depotBadges: ReadonlyArray<DetailDepotBadge>;
}

/** Polyline segmen diurutkan sesuai arah lajur (bwd = reversed, offset diukur dari toNode). */
function orderedLaneGeometry(segment: Segment, lane: 'fwd' | 'bwd' | 'both'): ReadonlyArray<Coord> {
  const geom = segmentGeometryPoints(segment);
  return lane === 'bwd' ? [...geom].reverse() : geom;
}

function ratioToArc(segment: Segment, lane: 'fwd' | 'bwd' | 'both', offsetM: number, totalM: number): number {
  const ratio = segment.lengthM > 0 ? clampNumber(offsetM / segment.lengthM, 0, 1) : 0;
  return lane === 'bwd' ? totalM * ratio : totalM * ratio;
}

/** Slice blok pada lajur tertentu; offset diukur dari origin lajur (fwd: fromNode, bwd: toNode). */
/** Polyline segmen tersisa setelah dipotong pada kedua ujung sejauh cutStartM/cutEndM (meter). */
function keptSegmentGeometry(
  segment: Segment,
  cutStartM: number,
  cutEndM: number,
): ReadonlyArray<Coord> {
  const geom = segmentGeometryPoints(segment);
  const total = polylineLengthM(geom);
  const keepStart = Math.max(0, Math.min(total, cutStartM));
  const keepEnd = Math.max(keepStart, total - Math.max(0, cutEndM));
  if (keepEnd - keepStart <= 0.5) return [];
  return slicePolylineM(geom, keepStart, keepEnd);
}

export function sliceBlockPolyline(segment: Segment, lane: 'fwd' | 'bwd' | 'both', block: Pick<Block, 'startOffsetM' | 'endOffsetM'>): ReadonlyArray<Coord> {
  const ordered = orderedLaneGeometry(segment, lane);
  const total = polylineLengthM(ordered);
  if (total <= 1e-9) return [ordered[0] ?? segment.from];
  const r0 = segment.lengthM > 0 ? clampNumber(block.startOffsetM / segment.lengthM, 0, 1) : 0;
  const r1 = segment.lengthM > 0 ? clampNumber(block.endOffsetM / segment.lengthM, 0, 1) : 1;
  return slicePolylineM(ordered, r0 * total, Math.max(r0 * total, r1 * total));
}

function pointOnOffsetLane(
  segment: Segment,
  lane: 'fwd' | 'bwd' | 'both',
  offsetM: number,
  lateralM: number,
): Coord {
  const ordered = orderedLaneGeometry(segment, lane);
  const total = polylineLengthM(ordered);
  const offsetPoly = Math.abs(lateralM) > 1e-9 ? offsetPolylineM(ordered, lateralM) : ordered;
  const arc = ratioToArc(segment, lane, offsetM, total);
  return pointAlongPolylineM(offsetPoly, arc);
}

function perpendicularTick(points: ReadonlyArray<Coord>, atEnd: boolean, halfLengthM: number): { from: Coord; to: Coord } | null {
  if (points.length < 2) return null;
  const anchor = atEnd ? points[points.length - 1] : points[0];
  if (!anchor) return null;
  const neighbor = atEnd ? points[points.length - 2] : points[1];
  if (!neighbor) return null;
  const latRef = (anchor.lat + neighbor.lat) / 2;
  const mPerLon = metersPerDegLon(latRef);
  const dx = (anchor.lng - neighbor.lng) * mPerLon;
  const dy = (anchor.lat - neighbor.lat) * M_PER_DEG_LAT;
  const mag = Math.hypot(dx, dy);
  if (mag <= 1e-9) return null;
  const ux = dx / mag;
  const uy = dy / mag;
  const nx = -uy;
  const ny = ux;
  const offset = (sign: 1 | -1): Coord => ({
    lng: anchor.lng + (sign * nx * halfLengthM) / mPerLon,
    lat: anchor.lat + (sign * ny * halfLengthM) / M_PER_DEG_LAT,
  });
  return { from: offset(-1), to: offset(1) };
}

/** Poligon sorot tipis di sekitar polyline blok (tutup). */
export function blockStripPolygon(points: ReadonlyArray<Coord>, halfWidthM: number): ReadonlyArray<Coord> {
  if (points.length < 2) return [];
  const left = offsetPolylineM(points, halfWidthM);
  const right = offsetPolylineM(points, -halfWidthM);
  if (left.length === 0 || right.length === 0) return [];
  const ring: Coord[] = [...left, ...[...right].reverse()];
  const first = ring[0];
  if (first) ring.push(first);
  return ring;
}

/** Posisi dunia sebuah probe di dalam bloknya (block-local offsetM, arah step rute). */
export function computeProbeCoord(
  probe: ProbeTrain,
  blocks: ReadonlyArray<Block>,
  routes: ReadonlyArray<SignalRoute>,
  segments: ReadonlyArray<Segment>,
  runningHand: RunningHand,
): Coord | null {
  const block = blocks.find((b) => b.id === probe.blockId);
  if (!block || !block.segmentId) return null;
  const segment = segments.find((s) => s.id === block.segmentId);
  if (!segment) return null;
  const route =
    routes.find((r) => r.id === probe.routeId) ??
    routes.find((r) => r.trainId === probe.id && (r.status === 'active' || r.status === 'pending'));
  const step = route?.steps.find((s) => s.blockId === block.id);
  const dir = step?.direction ?? probe.direction;
  const handSign = runningHand === 'left' ? -1 : 1;
  const localFromLaneOrigin = dir === 1 ? probe.offsetM : block.lengthM - probe.offsetM;
  const laneCoord = block.startOffsetM + clampNumber(localFromLaneOrigin, 0, block.lengthM);
  let offsetFromFromNode: number;
  let lateralM: number;
  if (block.lane === 'fwd') {
    offsetFromFromNode = laneCoord;
    lateralM = -CORRIDOR_LANE_OFFSET_M * handSign;
  } else if (block.lane === 'bwd') {
    offsetFromFromNode = segment.lengthM - laneCoord;
    lateralM = CORRIDOR_LANE_OFFSET_M * handSign;
  } else {
    offsetFromFromNode = block.startOffsetM + clampNumber(probe.offsetM, 0, block.lengthM);
    lateralM = 0;
  }
  const forward = segmentGeometryPoints(segment);
  const total = polylineLengthM(forward);
  if (total <= 1e-9) return forward[0] ?? segment.from;
  const ratio = segment.lengthM > 0 ? clampNumber(offsetFromFromNode / segment.lengthM, 0, 1) : 0;
  const poly = Math.abs(lateralM) > 1e-9 ? offsetPolylineM(forward, lateralM) : forward;
  return pointAlongPolylineM(poly, ratio * total);
}

export interface ProbeTrack {
  /** Polyline lajur tempat probe berada, sudah berorientasi arah gerak probe. */
  readonly path: ReadonlyArray<Coord>;
  /** Jarak arc-length posisi probe dari `path[0]` (meter). */
  readonly headArcM: number;
}

/**
 * Lajur rel (polyline lajur koridor) tempat sebuah probe berada + posisi arc-length-nya.
 * Dipakai renderer kereta 4B1 agar rangkaian kereta uji mengikuti lekuk rel sebenarnya
 * (single track, double track, maupun sisi lajur sesuai `runningHand`).
 */
export function computeProbeTrack(
  probe: ProbeTrain,
  blocks: ReadonlyArray<Block>,
  routes: ReadonlyArray<SignalRoute>,
  segments: ReadonlyArray<Segment>,
  runningHand: RunningHand,
): ProbeTrack | null {
  const block = blocks.find((b) => b.id === probe.blockId);
  if (!block || !block.segmentId) return null;
  const segment = segments.find((s) => s.id === block.segmentId);
  if (!segment) return null;
  const route =
    routes.find((r) => r.id === probe.routeId) ??
    routes.find((r) => r.trainId === probe.id && (r.status === 'active' || r.status === 'pending'));
  const step = route?.steps.find((s) => s.blockId === block.id);
  const dir = step?.direction ?? probe.direction;
  const handSign = runningHand === 'left' ? -1 : 1;
  const localFromLaneOrigin = dir === 1 ? probe.offsetM : block.lengthM - probe.offsetM;
  const laneCoord = block.startOffsetM + clampNumber(localFromLaneOrigin, 0, block.lengthM);
  let offsetFromFromNode: number;
  let lateralM: number;
  let moveSign: number;
  if (block.lane === 'fwd') {
    offsetFromFromNode = laneCoord;
    lateralM = -CORRIDOR_LANE_OFFSET_M * handSign;
    moveSign = dir;
  } else if (block.lane === 'bwd') {
    offsetFromFromNode = segment.lengthM - laneCoord;
    lateralM = CORRIDOR_LANE_OFFSET_M * handSign;
    moveSign = -dir;
  } else {
    offsetFromFromNode = laneCoord;
    lateralM = 0;
    moveSign = dir;
  }
  const forward = segmentGeometryPoints(segment);
  const total = polylineLengthM(forward);
  if (total <= 1e-9 || forward.length < 2) return null;
  const ratio = segment.lengthM > 0 ? clampNumber(offsetFromFromNode / segment.lengthM, 0, 1) : 0;
  const poly = Math.abs(lateralM) > 1e-9 ? offsetPolylineM(forward, lateralM) : forward;
  const arcAtProbe = ratio * total;
  if (moveSign >= 0) return { path: poly, headArcM: arcAtProbe };
  return { path: [...poly].reverse(), headArcM: Math.max(0, total - arcAtProbe) };
}

function isSegmentPowerOut(segment: Segment, segLaa: ReadonlyArray<SegLaa>, faults: ReadonlyArray<PowerOutFault>): boolean {
  if (segment.electrified !== true) return false;
  const activeFault = faults.some((f) => f.status === 'active' && f.segmentId === segment.id);
  if (activeFault) return true;
  const laa = segLaa.find((l) => l.segmentId === segment.id && l.status !== 'removed');
  return laa !== undefined && laa.status === 'active' && laa.powered !== true;
}

/** Bangun seluruh scene detail zoom-in (stasiun + blok 350 m + probe + label) dari snapshot.read-only. */
export function buildDetailScene(input: DetailSceneInput): DetailScene {
  const { signaling, segments, stations } = input;
  const segLaa = input.segLaa ?? [];
  const faults = input.faults ?? [];
  const handSign = signaling.runningHand === 'left' ? -1 : 1;
  const segmentsSorted = segments
    .filter((seg) => seg.status === 'active')
    .slice()
    .sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  const stationsSorted = stations
    .filter((st) => st.status === 'active' && st.nodeId !== null)
    .slice()
    .sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  const depotsSorted = (input.depots ?? [])
    .filter((dp) => dp.status === 'active' && dp.nodeId !== null)
    .slice()
    .sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));

  // 4B3-FIX8: node fasilitas (stasiun/depo) memakai transisi seam sendiri; node pasif dipakai
  // untuk wesel transisi tracks 2 ↔ 1.
  const facilityNodeIds = new Set<string>();
  for (const st of stationsSorted) if (st.nodeId) facilityNodeIds.add(st.nodeId);
  for (const dp of depotsSorted) if (dp.nodeId) facilityNodeIds.add(dp.nodeId);
  const activeSegmentsForTaper = segments.filter((seg) => seg.status === 'active');
  const adjacentSingleAt = (nodeId: string, selfId: string): boolean =>
    activeSegmentsForTaper.some(
      (other) =>
        other.id !== selfId &&
        other.tracks === 1 &&
        (other.fromNodeId === nodeId || other.toNodeId === nodeId),
    );

  // ── Stasiun ──
  const stationLayouts: StationLayout[] = [];
  const signalAnchors: DetailSignalAnchor[] = [];
  const boardAnchorsRaw: DetailBoardAnchor[] = [];
  const cutBySegment: Record<string, SegmentCut> = {};
  const stationCutsBySegment: Record<string, { fromCutM: number; toCutM: number }> = {};
  const seamTransitionBySegment: Record<
    string,
    { from?: StationSeamTransition; to?: StationSeamTransition }
  > = {};
  for (const station of stationsSorted) {
    const topology = signaling.stationTopologies[station.id];
    if (!topology) continue;
    const layout = computeStationLayout({
      station,
      topology,
      signals: signaling.signals,
      speedBoards: topology.speedBoards,
      adjacentSegments: segments,
      runningHand: signaling.runningHand,
    });
    stationLayouts.push(layout);
    for (const transition of layout.seamTransitions) {
      const entry = seamTransitionBySegment[transition.segmentId] ?? {};
      entry[transition.nodeSide] = transition;
      seamTransitionBySegment[transition.segmentId] = entry;
    }
    for (const anchor of layout.signalAnchors) {
      signalAnchors.push({
        signalId: anchor.signalId,
        coord: anchor.coord,
        source: 'station',
        lane: anchor.lane,
        dirSign: anchor.dirSign,
      });
    }
    for (const board of layout.boardAnchors) {
      boardAnchorsRaw.push({
        boardId: board.boardId,
        coord: board.coord,
        speedKmh: board.speedKmh,
        label: board.label,
        anchorKind: board.anchorKind,
        stationId: board.stationId,
        segmentId: null,
        direction: 'both',
        blockMode: null,
      });
    }
    for (const cut of layout.cutConnections) {
      const current = cutBySegment[cut.segmentId] ?? { startCutM: 0, endCutM: 0 };
      if (cut.nodeSide === 'from') {
        cutBySegment[cut.segmentId] = { startCutM: Math.max(current.startCutM, cut.cutM), endCutM: current.endCutM };
      } else {
        cutBySegment[cut.segmentId] = { startCutM: current.startCutM, endCutM: Math.max(current.endCutM, cut.cutM) };
      }
      const stationCut = stationCutsBySegment[cut.segmentId] ?? { fromCutM: 0, toCutM: 0 };
      if (cut.nodeSide === 'from') stationCut.fromCutM = Math.max(stationCut.fromCutM, cut.cutM);
      else stationCut.toCutM = Math.max(stationCut.toCutM, cut.cutM);
      stationCutsBySegment[cut.segmentId] = stationCut;
    }
  }

  // ── Depo (parallel ladder yard 6..28 jalur) ──
  const depotLayouts: DepotLayout[] = [];
  const depotBadges: DetailDepotBadge[] = [];
  // Potongan segmen pada sisi node depo (untuk zona eksklusi visual span & sinyal blok).
  const depotCutsBySegment: Record<string, { fromCutM: number; toCutM: number }> = {};
  for (const depot of depotsSorted) {
    const topology = signaling.depotTopologies?.[depot.id];
    if (!topology) continue;
    const layout = computeDepotLayout({
      depot,
      topology,
      signals: signaling.signals,
      speedBoards: topology.speedBoards,
      adjacentSegments: segments,
      runningHand: signaling.runningHand,
    });
    depotLayouts.push(layout);
    for (const anchor of layout.signalAnchors) {
      signalAnchors.push({ signalId: anchor.signalId, coord: anchor.coord, source: 'depot' });
    }
    for (const board of layout.boardAnchors) {
      boardAnchorsRaw.push({
        boardId: board.boardId,
        coord: board.coord,
        speedKmh: board.speedKmh,
        label: board.label,
        anchorKind: board.anchorKind,
        stationId: null,
        segmentId: null,
        direction: 'both',
        blockMode: null,
      });
    }
    if (layout.badge) {
      depotBadges.push({
        id: `depot-badge-${depot.id}`,
        depotId: depot.id,
        coord: layout.badge.coord,
        text: layout.badge.text,
      });
    }
    for (const cut of layout.cutConnections) {
      const current = cutBySegment[cut.segmentId] ?? { startCutM: 0, endCutM: 0 };
      if (cut.nodeSide === 'from') {
        cutBySegment[cut.segmentId] = { startCutM: Math.max(current.startCutM, cut.cutM), endCutM: current.endCutM };
      } else {
        cutBySegment[cut.segmentId] = { startCutM: current.startCutM, endCutM: Math.max(current.endCutM, cut.cutM) };
      }
      const depotCut = depotCutsBySegment[cut.segmentId] ?? { fromCutM: 0, toCutM: 0 };
      if (cut.nodeSide === 'from') depotCut.fromCutM = Math.max(depotCut.fromCutM, cut.cutM);
      else depotCut.toCutM = Math.max(depotCut.toCutM, cut.cutM);
      depotCutsBySegment[cut.segmentId] = depotCut;
    }
  }

  // ── Highlight state & occupancy ──
  const probes = signaling.testProbes;
  const occupiedBlocks = new Set<string>();
  for (const probe of probes) {
    if (probe.status !== 'arrived') occupiedBlocks.add(probe.blockId);
  }
  const reservedBlocks = new Set<string>();
  for (const route of signaling.routes) {
    if (route.status !== 'active') continue;
    const lo = Math.max(0, route.firstReservedIndex);
    const hi = Math.min(route.steps.length - 1, route.reservedUpToIndex);
    for (let i = lo; i <= hi; i += 1) {
      const step = route.steps[i];
      if (step) reservedBlocks.add(step.blockId);
    }
  }
  const degradedSegments = new Set<string>();
  for (const area of signaling.signalDegradedAreas) {
    if (area.status !== 'active') continue;
    for (const id of area.affectedSegmentIds) degradedSegments.add(id);
  }
  const blockState = (block: Block, segment: Segment, powerOut: boolean): BlockHighlightState => {
    if (occupiedBlocks.has(block.id)) return 'occupied';
    if (reservedBlocks.has(block.id)) return 'reserved';
    if (degradedSegments.has(segment.id)) return 'degraded';
    if (powerOut) return 'power-out';
    return 'free';
  };

  // ── Segmen & blok ──
  const segmentScenes: SegmentDetailScene[] = [];
  const spanLabels: DetailSpanLabel[] = [];
  const statusLabels: DetailStatusLabel[] = [];
  const blockById = new Map<string, Block>();
  for (const block of signaling.blocks) blockById.set(block.id, block);

  for (const segment of segmentsSorted) {
    const blocksOfSeg = signaling.blocks
      .filter((b) => b.segmentId === segment.id)
      .slice()
      .sort((a, b) => {
        if (a.lane !== b.lane) return a.lane < b.lane ? -1 : 1;
        return a.index - b.index;
      });
    const modeFromBlocks = blocksOfSeg[0]?.blockMode;
    const powerOut = isSegmentPowerOut(segment, segLaa, faults);
    const blockMode: BlockMode = modeFromBlocks ?? (segment.tracks === 1 ? 'single-track-token' : 'conventional');
    const autoBlock = blockMode === 'auto-block-350';
    const statusKind: SegmentStatusKind | null = autoBlock
      ? null
      : blockMode === 'single-track-token'
        ? 'single-track'
        : powerOut
          ? 'power-out'
          : 'conventional';

    // Zona eksklusi visual stasiun + transisi wesel & leher depo (data blok logis SYS-06 utuh).
    const len = segment.lengthM;
    const stationCut = stationCutsBySegment[segment.id];
    const depotCut = depotCutsBySegment[segment.id];
    const stationExclFrom =
      stationCut && stationCut.fromCutM > 0
        ? stationCut.fromCutM + STATION_VISUAL_EXCLUSION_MARGIN_M
        : 0;
    const stationExclTo =
      stationCut && stationCut.toCutM > 0
        ? stationCut.toCutM + STATION_VISUAL_EXCLUSION_MARGIN_M
        : 0;
    const depotExclFrom =
      depotCut && depotCut.fromCutM > 0
        ? depotCut.fromCutM + DEPOT_VISUAL_EXCLUSION_MARGIN_M
        : 0;
    const depotExclTo =
      depotCut && depotCut.toCutM > 0
        ? depotCut.toCutM + DEPOT_VISUAL_EXCLUSION_MARGIN_M
        : 0;
    const exclFromM = Math.min(len, Math.max(stationExclFrom, depotExclFrom));
    const exclToM = Math.min(len, Math.max(stationExclTo, depotExclTo));
    const visibleStartM = Math.min(len, exclFromM);
    const visibleEndM = Math.max(visibleStartM, len - exclToM);

    const blockScenes: BlockScene[] = [];
    for (const block of blocksOfSeg) {
      const lane = block.lane;
      const points = sliceBlockPolyline(segment, lane, block);
      const railLateral =
        lane === 'both' ? 0 : -CORRIDOR_LANE_OFFSET_M * handSign;
      const railPoints =
        Math.abs(railLateral) > 1e-9 && points.length >= 2 ? offsetPolylineM(points, railLateral) : points;
      const fillPolygon = blockStripPolygon(railPoints, BLOCK_FILL_HALF_WIDTH_M);

      // Posisi blok dalam koordinat busur dari fromNode (untuk klip span & sinyal).
      const measuredFromTo = lane === 'bwd';
      const blockStartFrom = measuredFromTo ? len - block.endOffsetM : block.startOffsetM;
      const blockEndFrom = measuredFromTo ? len - block.startOffsetM : block.endOffsetM;
      const blockFullyHidden =
        (exclFromM > 0 && blockEndFrom <= visibleStartM + 0.5) ||
        (exclToM > 0 && blockStartFrom >= visibleEndM - 0.5);

      // Sinyal blok: disembunyikan bila jangkarnya jatuh di zona eksklusi stasiun/depo.
      const signalFromArc = measuredFromTo ? len - block.startOffsetM : block.startOffsetM;
      const signalInExclusion =
        (exclFromM > 0 && signalFromArc <= visibleStartM + 0.5) ||
        (exclToM > 0 && signalFromArc >= visibleEndM - 0.5);
      const blockSignals =
        blockFullyHidden || signalInExclusion
          ? []
          : signaling.signals
              .filter((s) => s.kind === 'block' && s.segmentId === segment.id && s.governedBlockIds.includes(block.id))
              .slice()
              .sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
      const anchors: BlockSignalAnchor[] = [];
      // Kapsul sinyal di sisi luar lajur masing-masing (fwd & bwd berlawanan sisi);
      // garis span lebih luar lagi di sisi yang sama dengan kapsulnya (frame lajur terurut).
      for (const sig of blockSignals) {
        let signalLane: 'fwd' | 'bwd';
        if (lane === 'both') {
          signalLane = sig.id.endsWith('-bwd') ? 'bwd' : 'fwd';
        } else {
          signalLane = lane;
        }
        const signalLateral =
          lane === 'both'
            ? -SIGNAL_SIDE_OFFSET_M * handSign
            : -(CORRIDOR_LANE_OFFSET_M + SIGNAL_SIDE_OFFSET_M) * handSign;
        const coord = pointOnOffsetLane(segment, signalLane, block.startOffsetM, signalLateral);
        anchors.push({ signalId: sig.id, coord, lane: signalLane });
      }

      // Garis ukur span 350 m / 410 m: dipotong pada zona eksklusi stasiun/depo.
      let span: BlockSpanGeometry | null = null;
      if (autoBlock && points.length >= 2 && !blockFullyHidden) {
        const localAllowedStart = measuredFromTo ? len - visibleEndM : visibleStartM;
        const localAllowedEnd = measuredFromTo ? len - visibleStartM : visibleEndM;
        const interStart = Math.max(block.startOffsetM, localAllowedStart);
        const interEnd = Math.min(block.endOffsetM, localAllowedEnd);
        if (interEnd - interStart >= 12) {
          const totalPtsLen = polylineLengthM(points);
          let spanBasePoints: ReadonlyArray<Coord> = points;
          if (interStart > block.startOffsetM + 0.5 || interEnd < block.endOffsetM - 0.5) {
            const r0 = clampNumber((interStart - block.startOffsetM) / Math.max(block.lengthM, 1), 0, 1);
            const r1 = clampNumber((interEnd - block.startOffsetM) / Math.max(block.lengthM, 1), 0, 1);
            const sliced = slicePolylineM(points, r0 * totalPtsLen, r1 * totalPtsLen);
            if (sliced.length >= 2) spanBasePoints = sliced;
          }
          if (spanBasePoints.length >= 2) {
            const spanLateral =
              lane === 'both'
                ? -SPAN_LINE_OFFSET_M * handSign
                : -(CORRIDOR_LANE_OFFSET_M + SPAN_LINE_OFFSET_M) * handSign;
            const spanPoints = offsetPolylineM(spanBasePoints, spanLateral);
            const startTick = perpendicularTick(spanPoints, false, SPAN_TICK_HALF_M);
            const endTick = perpendicularTick(spanPoints, true, SPAN_TICK_HALF_M);
            const ticks: Array<{ from: Coord; to: Coord }> = [];
            if (startTick) ticks.push(startTick);
            if (endTick) ticks.push(endTick);
            const labelCoord = polylineMidpointM(spanPoints);
            const clipped = interEnd - interStart < block.lengthM - 0.5;
            const label = clipped
              ? `${Math.round(interEnd - interStart)}m`
              : `${Math.round(block.lengthM)}m`;
            span = { points: spanPoints, ticks, labelCoord, label };
            spanLabels.push({ blockId: block.id, coord: labelCoord, label });
          }
        }
      }

      blockScenes.push({
        blockId: block.id,
        segmentId: segment.id,
        lane,
        blockMode: block.blockMode,
        index: block.index,
        lengthM: block.lengthM,
        points,
        railPoints,
        fillPolygon,
        span,
        signalAnchors: anchors,
        highlight: blockState(block, segment, powerOut),
      });
      for (const anchor of anchors) {
        signalAnchors.push({
          signalId: anchor.signalId,
          coord: anchor.coord,
          source: 'block',
          lane: anchor.lane,
          dirSign: anchor.lane === 'bwd' ? -1 : 1,
        });
      }
    }

    // Masking: rel/label yang berada di dalam footprint stasiun/depo (cutBySegment) dipotong agar
    // tidak menimpa jalur detail stasiun/depo (mis. highlight di tengah node depo).
    const segCut = cutBySegment[segment.id];
    const cutStartM = segCut ? Math.max(0, segCut.startCutM) : 0;
    const cutEndM = segCut ? Math.max(0, segCut.endCutM) : 0;
    const isDoubleTrack = segment.tracks === 2 || autoBlock || blocksOfSeg.some((b) => b.lane !== 'both');
    const laneRails: Array<{ readonly lane: 'fwd' | 'bwd'; readonly points: ReadonlyArray<Coord> }> = [];
    let centerRail: ReadonlyArray<Coord> | null = null;
    if (isDoubleTrack) {
      // 4B3-FIX8: transisi tracks 2 ↔ 1 di node pasif — dua lajur menyatu ke sumbu (wesel Y)
      // sepanjang zona transisi, sehingga tidak ada garis ganda berhenti mendadak / kink.
      const centerGeometry = segmentGeometryPoints(segment);
      const centerTotal = polylineLengthM(centerGeometry);
      const taperFrom =
        !facilityNodeIds.has(segment.fromNodeId) && adjacentSingleAt(segment.fromNodeId, segment.id);
      const taperTo =
        !facilityNodeIds.has(segment.toNodeId) && adjacentSingleAt(segment.toNodeId, segment.id);
      const taperLenM = Math.min(110, Math.max(20, centerTotal * 0.36));
      const handSignTaper = signaling.runningHand === 'left' ? -1 : 1;
      // Sampel rapat di zona transisi agar wesel Y benar-benar melengkung (bukan garis lurus
      // 900 m dari offset ke sumbu).
      const taperGeometry: ReadonlyArray<Coord> = (() => {
        if (!taperFrom && !taperTo) return centerGeometry;
        const arcs = new Set<number>([0, centerTotal]);
        const samples = 7;
        if (taperFrom) {
          for (let k = 1; k <= samples; k += 1) {
            arcs.add(Math.min(centerTotal, (taperLenM * k) / samples));
          }
        }
        if (taperTo) {
          for (let k = 1; k <= samples; k += 1) {
            arcs.add(Math.max(0, centerTotal - (taperLenM * k) / samples));
          }
        }
        return [...arcs]
          .sort((a, b) => a - b)
          .map((arc) => pointAlongPolylineM(centerGeometry, arc));
      })();
      for (const lane of ['fwd', 'bwd'] as const) {
        let laneGeometry: ReadonlyArray<Coord>;
        if (taperFrom || taperTo) {
          const laneLat = (lane === 'fwd' ? -1 : 1) * DETAIL_LANE_HALF_SPACING_M * handSignTaper;
          laneGeometry = offsetPolylineVariableM(taperGeometry, (arcM) => {
            let factor = 1;
            if (taperFrom) factor = Math.min(factor, arcM / taperLenM);
            if (taperTo) factor = Math.min(factor, (centerTotal - arcM) / taperLenM);
            return laneLat * Math.max(0, Math.min(1, factor));
          });
          // Titik ujung transisi tepat di sumbu node (tanpa celah).
          const firstGeom = laneGeometry[0];
          const lastGeom = laneGeometry[laneGeometry.length - 1];
          if (taperFrom && firstGeom && centerGeometry[0]) {
            laneGeometry = [centerGeometry[0], ...laneGeometry.slice(1)];
          }
          if (taperTo && lastGeom && centerGeometry[centerGeometry.length - 1]) {
            laneGeometry = [
              ...laneGeometry.slice(0, -1),
              centerGeometry[centerGeometry.length - 1] as Coord,
            ];
          }
        } else {
          laneGeometry = corridorLaneGeometry(segment, lane, signaling.runningHand);
        }
        const trimmed = trimCorridorGeometry(laneGeometry, cutStartM, cutEndM);
        if (trimmed.length >= 2) laneRails.push({ lane, points: trimmed });
      }
    } else {
      const trimmed = trimCorridorGeometry(segmentGeometryPoints(segment), cutStartM, cutEndM);
      if (trimmed.length >= 2) centerRail = trimmed;
    }
    const laaCorridor = trimCorridorGeometry(segmentGeometryPoints(segment), cutStartM, cutEndM);
    let laaCenter: ReadonlyArray<Coord> = laaCorridor;
    if (laaCorridor.length >= 2) {
      const seam = seamTransitionBySegment[segment.id];
      const transFrom = seam?.from;
      if (transFrom && transFrom.centerPoints.length >= 2) {
        // Zona 2 dari badan stasiun (P0_mid) sampai titik trim koridor (P1_center).
        laaCenter = [...transFrom.centerPoints.slice(0, -1), ...laaCenter];
      }
      const transTo = seam?.to;
      if (transTo && transTo.centerPoints.length >= 2) {
        const suffix = [...transTo.centerPoints].reverse();
        laaCenter = [...laaCenter, ...suffix.slice(1)];
      }
    }
    const laaLine: ReadonlyArray<Coord> | null =
      segment.electrified === true && laaCenter.length >= 2 ? laaCenter : null;

    const keptGeometry = keptSegmentGeometry(segment, cutStartM, cutEndM);
    const statusLabel =
      statusKind && keptGeometry.length >= 2
        ? { coord: polylineMidpointM(keptGeometry), kind: statusKind }
        : null;
    if (statusLabel) {
      statusLabels.push({
        id: `status-${segment.id}`,
        segmentId: segment.id,
        coord: statusLabel.coord,
        kind: statusLabel.kind,
      });
    }
    segmentScenes.push({
      segmentId: segment.id,
      mode: autoBlock ? 'auto-block-350' : blockMode === 'single-track-token' ? 'single-track' : powerOut ? 'power-out' : 'conventional',
      autoBlock,
      statusKind,
      blocks: blockScenes,
      laneRails,
      centerRail,
      laaLine,
      statusLabel,
    });
  }

  // ── Papan kecepatan koridor (dari snapshot.signaling.speedBoards) ──
  for (const board of signaling.speedBoards) {
    if (board.anchorKind !== 'segment') continue;
    const segScene = segmentScenes.find((s) => s.segmentId === board.refId);
    boardAnchorsRaw.push({
      boardId: board.id,
      coord: board.lonLat,
      speedKmh: board.speedKmh,
      label: board.label,
      anchorKind: board.anchorKind,
      stationId: null,
      segmentId: board.refId,
      direction: board.direction,
      blockMode: segScene ? (segScene.autoBlock ? 'auto-block-350' : segScene.mode === 'single-track' ? 'single-track-token' : 'conventional') : null,
    });
  }

  // ── Probe aktif ──
  const probeMarkers: DetailProbeMarker[] = [];
  for (const probe of probes) {
    if (probe.status === 'arrived') continue;
    const coord = computeProbeCoord(probe, signaling.blocks, signaling.routes, segments, signaling.runningHand);
    if (!coord) continue;
    probeMarkers.push({ probeId: probe.id, coord, propulsion: probe.propulsion });
  }

  // Deduplikasi sinyal (stasiun menang) & papan kecepatan (jarak minimum).
  const seenSignals = new Set<string>();
  const uniqueSignalAnchors: DetailSignalAnchor[] = [];
  for (const anchor of signalAnchors) {
    if (seenSignals.has(anchor.signalId)) continue;
    seenSignals.add(anchor.signalId);
    uniqueSignalAnchors.push(anchor);
  }
  const uniqueBoards = dedupeBoardAnchors(boardAnchorsRaw);

  return {
    stations: stationLayouts,
    depots: depotLayouts,
    segments: segmentScenes,
    probes: probeMarkers,
    cutBySegment,
    signalAnchors: uniqueSignalAnchors,
    boardAnchors: uniqueBoards,
    spanLabels,
    statusLabels,
    depotBadges,
  };
}

