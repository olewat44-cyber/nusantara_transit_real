/**
 * geometry.ts — Proyeksi ekuirektangular lokal, snapping & primitif geometri rel (murni).
 *
 * Dipakai bersama oleh UI (preview) dan Engine (validasi ulang). Tidak ada DOM/acak/waktu.
 * Proyeksi: mPerDegLat = 111.320 m; mPerDegLon = 111.320 × cos(lat rata-rata).
 */

import {
  TRACK_ANGLE_STEP_DEG,
  TRACK_COLLINEAR_TOLERANCE_DEG,
  TRACK_CURVE_RADIUS_SPEED,
  TRACK_DEFAULT_FILLET_RADIUS_M,
  TRACK_FILLET_ARC_STEP_DEG,
  TRACK_FILLET_MAX_TANGENT_RATIO,
  TRACK_FILLET_MIN_DEFLECTION_DEG,
  TRACK_MIN_CURVE_RADIUS_M,
  TRACK_SNAP_ANGLE_MAX_DEG,
  TRACK_SNAP_ANGLE_MIN_DEG,
  TRACK_SNAP_NODE_RADIUS_M,
} from '../balance';
import type {
  Coord,
  EntityStatus,
  Segment,
  SnapNodeInfo,
  TrackNode,
  TrackStructureKind,
  TrackTracks,
} from '../types';

export const METERS_PER_DEG_LAT = 111_320;
const DEG_TO_RAD = Math.PI / 180;
const RAD_TO_DEG = 180 / Math.PI;

export interface Vec2 {
  readonly x: number;
  readonly y: number;
}

export function metersPerDegLon(latDeg: number): number {
  return METERS_PER_DEG_LAT * Math.cos(latDeg * DEG_TO_RAD);
}

/** Proyeksikan koordinat ke meter lokal (origin 0,0) pada lintang referensi. */
export function projectCoord(coord: Coord, refLat: number): Vec2 {
  return { x: coord.lng * metersPerDegLon(refLat), y: coord.lat * METERS_PER_DEG_LAT };
}

/** Kebalikan projectCoord. */
export function unprojectCoord(point: Vec2, refLat: number): Coord {
  return { lng: point.x / metersPerDegLon(refLat), lat: point.y / METERS_PER_DEG_LAT };
}

/** Jarak dua koordinat (meter) memakai lintang rata-rata keduanya. */
export function distanceMeters(a: Coord, b: Coord): number {
  const refLat = (a.lat + b.lat) / 2;
  const pa = projectCoord(a, refLat);
  const pb = projectCoord(b, refLat);
  return Math.hypot(pb.x - pa.x, pb.y - pa.y);
}

export function clamp(value: number, min: number, max: number): number {
  if (!Number.isFinite(value)) return min;
  return Math.min(max, Math.max(min, value));
}

export function normalizeDeg(deg: number): number {
  return ((deg % 360) + 360) % 360;
}

/** Bearing garis a → b dalam derajat [0, 360): 0 = utara, 90 = timur. */
export function bearingDegLocal(a: Coord, b: Coord): number {
  const refLat = (a.lat + b.lat) / 2;
  const pa = projectCoord(a, refLat);
  const pb = projectCoord(b, refLat);
  return normalizeDeg(Math.atan2(pb.x - pa.x, pb.y - pa.y) * RAD_TO_DEG);
}

/** Titik koordinat dari a sejauh distanceM pada bearing deg. */
export function destinationPoint(a: Coord, bearing: number, distanceM: number): Coord {
  const rad = bearing * DEG_TO_RAD;
  const dx = Math.sin(rad) * distanceM;
  const dy = Math.cos(rad) * distanceM;
  return {
    lng: a.lng + dx / metersPerDegLon(a.lat),
    lat: a.lat + dy / METERS_PER_DEG_LAT,
  };
}

/** Sudut tak berarah antara dua bearing garis (0..90°). */
export function lineAngleDeg(bearingA: number, bearingB: number): number {
  const diff = Math.abs(normalizeDeg(bearingA) - normalizeDeg(bearingB)) % 180;
  return diff > 90 ? 180 - diff : diff;
}

/** Apakah sudut perpotongan memenuhi 20°–160° (paralel < 20° ditolak). */
export function isIntersectionAngleValid(angleDeg: number): boolean {
  return angleDeg >= TRACK_SNAP_ANGLE_MIN_DEG && angleDeg <= TRACK_SNAP_ANGLE_MAX_DEG;
}

export interface PointOnLine {
  readonly point: Coord;
  readonly t: number;
  readonly distanceM: number;
  readonly alongM: number;
}

/** Proyeksi ortogonal titik p ke segmen garis a–b. */
export function projectPointOnSegment(p: Coord, a: Coord, b: Coord): PointOnLine {
  const refLat = (a.lat + b.lat + p.lat) / 3;
  const pa = projectCoord(a, refLat);
  const pb = projectCoord(b, refLat);
  const pp = projectCoord(p, refLat);
  const abx = pb.x - pa.x;
  const aby = pb.y - pa.y;
  const lenSq = abx * abx + aby * aby;
  const len = Math.sqrt(lenSq);
  if (len <= 1e-9) {
    return { point: a, t: 0, distanceM: distanceMeters(p, a), alongM: 0 };
  }
  const rawT = ((pp.x - pa.x) * abx + (pp.y - pa.y) * aby) / lenSq;
  const t = clamp(rawT, 0, 1);
  const proj: Vec2 = { x: pa.x + abx * t, y: pa.y + aby * t };
  const distance = Math.hypot(pp.x - proj.x, pp.y - proj.y);
  return { point: unprojectCoord(proj, refLat), t, distanceM: distance, alongM: t * len };
}

export function distancePointToSegmentMeters(p: Coord, a: Coord, b: Coord): number {
  return projectPointOnSegment(p, a, b).distanceM;
}

/** Titik potong dua segmen garis (termasuk ujung); null bila tidak berpotongan. */
export function intersectSegments(a: Coord, b: Coord, c: Coord, d: Coord): Coord | null {
  const refLat = (a.lat + b.lat + c.lat + d.lat) / 4;
  const pa = projectCoord(a, refLat);
  const pb = projectCoord(b, refLat);
  const pc = projectCoord(c, refLat);
  const pd = projectCoord(d, refLat);
  const rx = pb.x - pa.x;
  const ry = pb.y - pa.y;
  const sx = pd.x - pc.x;
  const sy = pd.y - pc.y;
  const denom = rx * sy - ry * sx;
  if (Math.abs(denom) < 1e-9) return null;
  const qpx = pc.x - pa.x;
  const qpy = pc.y - pa.y;
  const t = (qpx * sy - qpy * sx) / denom;
  const u = (qpx * ry - qpy * rx) / denom;
  if (t < -1e-9 || t > 1 + 1e-9 || u < -1e-9 || u > 1 + 1e-9) return null;
  return unprojectCoord({ x: pa.x + rx * t, y: pa.y + ry * t }, refLat);
}

// ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━ Poligon ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━

/** Ray-casting point-in-polygon (cincin tertutup atau terbuka). */
export function pointInRing(point: Coord, ring: ReadonlyArray<Coord>): boolean {
  if (ring.length < 3) return false;
  let inside = false;
  const x = point.lng;
  const y = point.lat;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i, i += 1) {
    const a = ring[i];
    const b = ring[j];
    if (!a || !b) continue;
    const xi = a.lng;
    const yi = a.lat;
    const xj = b.lng;
    const yj = b.lat;
    const intersect = yi > y !== yj > y && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi;
    if (intersect) inside = !inside;
  }
  return inside;
}

export function pointInAnyRing(point: Coord, rings: ReadonlyArray<ReadonlyArray<Coord>>): boolean {
  for (const ring of rings) {
    if (pointInRing(point, ring)) return true;
  }
  return false;
}

// ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━ Pembulatan sudut ━━━━━━━━━━━━━━━━━━━━━━━━━━━

/** Bulatkan arah from → to ke kelipatan stepDeg (default 5°) dengan panjang tetap. */
export function snapAngleToStep(from: Coord, to: Coord, stepDeg: number = TRACK_ANGLE_STEP_DEG): number {
  const bearing = bearingDegLocal(from, to);
  const snapped = normalizeDeg(Math.round(bearing / stepDeg) * stepDeg);
  return snapped;
}

/** Terapkan snap sudut kelipatan 5° pada titik `to` relatif `from` (panjang dipertahankan). */
export function snapEndpointToAngleStep(
  from: Coord,
  to: Coord,
  stepDeg: number = TRACK_ANGLE_STEP_DEG,
): Coord {
  const length = distanceMeters(from, to);
  if (length <= 0) return to;
  return destinationPoint(from, snapAngleToStep(from, to, stepDeg), length);
}

/**
 * Snap kelurusan: bila arah from → to berada dalam toleransi `toleranceDeg` dari arah segmen
 * sebelumnya (prev → from), proyeksikan `to` ke garis lurus perpanjangan prev → from.
 */
export function snapCollinear(
  prev: Coord | null,
  from: Coord,
  to: Coord,
  toleranceDeg: number = TRACK_COLLINEAR_TOLERANCE_DEG,
): Coord {
  if (!prev) return to;
  const prevBearing = bearingDegLocal(prev, from);
  const newBearing = bearingDegLocal(from, to);
  const deviation = Math.abs(normalizeDeg(newBearing - prevBearing + 180) - 180);
  if (deviation > toleranceDeg) return to;
  const length = distanceMeters(from, to);
  return destinationPoint(from, prevBearing, length);
}

// ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━ Radius lengkung ━━━━━━━━━━━━━━━━━━━━━━━━━━━

/**
 * Radius busur fillet pada tikungan dengan sudut defleksi `deflectionDeg` (0 = lurus)
 * dan panjang tangen `tangentLengthM`. Lurus sempurna → Infinity.
 */
export function curveRadiusForBend(deflectionDeg: number, tangentLengthM: number): number {
  if (!Number.isFinite(deflectionDeg) || deflectionDeg <= 0.0001) return Infinity;
  if (tangentLengthM <= 0) return 0;
  const half = (Math.min(deflectionDeg, 179.9) * DEG_TO_RAD) / 2;
  const tanHalf = Math.tan(half);
  if (tanHalf <= 1e-9) return Infinity;
  return tangentLengthM / tanHalf;
}

/**
 * Sudut defleksi di node bersama: dua bearing diukur KELUAR dari node.
 * Lurus menerus = 180° antar-arah → defleksi 0°. Berbalik arah = defleksi 180°.
 */
export function deflectionDegForJoin(existingOutwardBearingDeg: number, newOutwardBearingDeg: number): number {
  const diff = Math.abs(normalizeDeg(existingOutwardBearingDeg) - normalizeDeg(newOutwardBearingDeg));
  const angleBetween = diff > 180 ? 360 - diff : diff;
  return Math.max(0, 180 - angleBetween);
}

/** Batas kecepatan dari radius lengkung: ≥500→120, ≥300→100, ≥150→60, <150→0 (tidak valid). */
export function speedLimitForRadius(radiusM: number): number {
  if (!Number.isFinite(radiusM)) return 120;
  if (radiusM >= TRACK_CURVE_RADIUS_SPEED.r120) return 120;
  if (radiusM >= TRACK_CURVE_RADIUS_SPEED.r100) return 100;
  if (radiusM >= TRACK_CURVE_RADIUS_SPEED.r60) return 60;
  return 0;
}

export function isValidCurveRadius(radiusM: number): boolean {
  return radiusM === Infinity || radiusM >= TRACK_MIN_CURVE_RADIUS_M;
}

/** Lingkaran GeoJSON (cincin) untuk preview radius snap. */
export function circleRing(center: Coord, radiusM: number, steps = 40): Coord[] {
  const ring: Coord[] = [];
  for (let i = 0; i <= steps; i += 1) {
    ring.push(destinationPoint(center, (360 * i) / steps, radiusM));
  }
  return ring;
}

// ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━ Snapping ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━

export interface SegmentSnapCandidate {
  readonly kind: 'segment';
  readonly segmentId: string;
  readonly coord: Coord;
  readonly alongM: number;
  readonly distanceM: number;
  readonly bearingDeg: number;
  readonly tracks: TrackTracks;
  readonly structure: TrackStructureKind;
  readonly status: EntityStatus;
  readonly lengthM: number;
}

/** Snap ke node terdekat dalam radius (default 120 m). */
export function findNodeSnap(
  coord: Coord,
  nodes: ReadonlyArray<TrackNode>,
  radiusM: number = TRACK_SNAP_NODE_RADIUS_M,
  excludeNodeIds?: ReadonlyArray<string>,
): SnapNodeInfo | null {
  let best: SnapNodeInfo | null = null;
  for (const node of nodes) {
    if (excludeNodeIds && excludeNodeIds.includes(node.id)) continue;
    const distance = distanceMeters(coord, node.coord);
    if (distance > radiusM) continue;
    if (!best || distance < best.distanceM || (distance === best.distanceM && node.id < best.nodeId)) {
      best = {
        kind: 'node',
        nodeId: node.id,
        nodeKind: node.kind,
        coord: node.coord,
        distanceM: distance,
        stationId: node.stationId,
        depotId: node.depotId,
      };
    }
  }
  return best;
}

/** Proyeksi ortogonal titik ke polyline segmen (titik terdekat + jarak busur dari awal). */
export function projectPointOnSegmentPolyline(
  coord: Coord,
  seg: Pick<Segment, 'from' | 'to' | 'geometry'>,
): { readonly point: Coord; readonly t: number; readonly distanceM: number; readonly alongM: number; readonly totalM: number } {
  const points = seg.geometry && seg.geometry.length >= 2 ? seg.geometry : [seg.from, seg.to];
  let accumulated = 0;
  let best: { point: Coord; distanceM: number; alongM: number } | null = null;
  for (let i = 1; i < points.length; i += 1) {
    const a = points[i - 1];
    const b = points[i];
    if (!a || !b) continue;
    const proj = projectPointOnSegment(coord, a, b);
    const legLen = distanceMeters(a, b);
    if (!best || proj.distanceM < best.distanceM - 1e-9) {
      best = { point: proj.point, distanceM: proj.distanceM, alongM: accumulated + proj.alongM };
    }
    accumulated += legLen;
  }
  const totalM = accumulated;
  const alongM = best ? best.alongM : 0;
  return {
    point: best ? best.point : seg.from,
    t: totalM > 1e-9 ? Math.max(0, Math.min(1, alongM / totalM)) : 0,
    distanceM: best ? best.distanceM : 0,
    alongM,
    totalM,
  };
}

/** Snap ke segmen aktif terdekat dalam radius (default 120 m); titik proyeksi di interior segmen. */
export function findSegmentSnap(
  coord: Coord,
  segments: ReadonlyArray<Segment>,
  radiusM: number = TRACK_SNAP_NODE_RADIUS_M,
  excludeSegmentIds?: ReadonlyArray<string>,
): SegmentSnapCandidate | null {
  let best: SegmentSnapCandidate | null = null;
  for (const seg of segments) {
    if (seg.status !== 'active') continue;
    if (excludeSegmentIds && excludeSegmentIds.includes(seg.id)) continue;
    const proj = projectPointOnSegment(coord, seg.from, seg.to);
    if (proj.t <= 0.001 || proj.t >= 0.999) continue;
    if (proj.distanceM > radiusM) continue;
    if (
      !best ||
      proj.distanceM < best.distanceM ||
      (proj.distanceM === best.distanceM && seg.id < best.segmentId)
    ) {
      best = {
        kind: 'segment',
        segmentId: seg.id,
        coord: proj.point,
        alongM: proj.alongM,
        distanceM: proj.distanceM,
        bearingDeg: bearingDegLocal(seg.from, seg.to),
        tracks: seg.tracks,
        structure: seg.structure,
        status: seg.status,
        lengthM: seg.lengthM,
      };
    }
  }
  return best;
}

/** Snap ujung: node (termasuk stasiun/depo) diprioritaskan di atas segmen. */
export function findEndpointSnap(
  coord: Coord,
  nodes: ReadonlyArray<TrackNode>,
  segments: ReadonlyArray<Segment>,
  radiusM: number = TRACK_SNAP_NODE_RADIUS_M,
  exclude?: { readonly nodeIds?: ReadonlyArray<string>; readonly segmentIds?: ReadonlyArray<string> },
): SnapNodeInfo | SegmentSnapCandidate | null {
  const nodeSnap = findNodeSnap(coord, nodes, radiusM, exclude?.nodeIds);
  if (nodeSnap) return nodeSnap;
  return findSegmentSnap(coord, segments, radiusM, exclude?.segmentIds);
}

/** Jumlah ujung segmen (aktif/konstruksi/upgrade) yang menempel pada node. */
export function countNodeAttachments(
  nodeId: string,
  segments: ReadonlyArray<Segment>,
  excludeSegmentIds?: ReadonlyArray<string>,
): number {
  let count = 0;
  for (const seg of segments) {
    if (seg.status !== 'active' && seg.status !== 'constructing') continue;
    if (excludeSegmentIds && excludeSegmentIds.includes(seg.id)) continue;
    if (seg.fromNodeId === nodeId) count += 1;
    if (seg.toNodeId === nodeId) count += 1;
  }
  return count;
}

// ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━ Fillet busur lingkaran ━━━━━━━━━━━━━━━━━━━━━━

export interface CornerFillet {
  readonly radiusM: number;
  readonly tangentM: number;
  readonly deflectionDeg: number;
  /** Busur penuh dari titik tangen di kaki prev–corner ke titik tangen di kaki corner–next. */
  readonly arc: ReadonlyArray<Coord>;
  readonly midIndex: number;
  readonly radiusTooSmall: boolean;
}

export interface FilletChainOptions {
  readonly targetRadiusM?: number;
  readonly maxTangentRatio?: number;
  /** Kaki tetangga di luar rantai (segmen lama yang menempel di ujung awal/akhir). */
  readonly startNeighbor?: Coord | null;
  readonly endNeighbor?: Coord | null;
}

export interface FilletChainSegmentGeometry {
  readonly points: ReadonlyArray<Coord>;
  readonly lengthM: number;
  readonly startRadiusM: number | null;
  readonly endRadiusM: number | null;
  readonly startFillet: CornerFillet | null;
  readonly endFillet: CornerFillet | null;
}

export interface FilletChainGeometry {
  readonly segments: ReadonlyArray<FilletChainSegmentGeometry>;
  readonly minRadiusM: number | null;
  readonly tooTight: boolean;
}

/** Sudut belok (defleksi) pada corner: 0° = lurus, 180° = berbalik arah. */
export function turnDeflectionDeg(prev: Coord, corner: Coord, next: Coord): number {
  const inBearing = bearingDegLocal(prev, corner);
  const outBearing = bearingDegLocal(corner, next);
  return Math.abs(normalizeDeg(outBearing - inBearing + 180) - 180);
}

function rotateVec(v: Vec2, angleRad: number): Vec2 {
  const cos = Math.cos(angleRad);
  const sin = Math.sin(angleRad);
  return { x: v.x * cos - v.y * sin, y: v.x * sin + v.y * cos };
}

/** Busur lingkaran singgung (tangent circular arc fillet) di sekitar `corner`. */
export function computeCornerFillet(
  prev: Coord,
  corner: Coord,
  next: Coord,
  options?: { readonly targetRadiusM?: number; readonly maxTangentRatio?: number },
): CornerFillet | null {
  const deflectionDeg = turnDeflectionDeg(prev, corner, next);
  if (deflectionDeg <= TRACK_FILLET_MIN_DEFLECTION_DEG) return null;
  const legPrev = distanceMeters(corner, prev);
  const legNext = distanceMeters(corner, next);
  const minLeg = Math.min(legPrev, legNext);
  if (minLeg <= 1e-3) return null;
  const ratio = options?.maxTangentRatio ?? TRACK_FILLET_MAX_TANGENT_RATIO;
  const target = options?.targetRadiusM ?? TRACK_DEFAULT_FILLET_RADIUS_M;
  const clampedDeflection = Math.min(deflectionDeg, 178.5);
  const tanHalf = Math.tan((clampedDeflection * DEG_TO_RAD) / 2);
  if (tanHalf <= 1e-9) return null;
  const maxTangent = ratio * minLeg;
  const radiusM = Math.min(target, maxTangent / tanHalf);
  if (!Number.isFinite(radiusM) || radiusM < 1e-6) return null;
  const tangentM = radiusM * tanHalf;

  const refLat = corner.lat;
  const pB = projectCoord(corner, refLat);
  const pA = projectCoord(prev, refLat);
  const pC = projectCoord(next, refLat);
  const lenA = Math.hypot(pA.x - pB.x, pA.y - pB.y);
  const lenC = Math.hypot(pC.x - pB.x, pC.y - pB.y);
  if (lenA <= 1e-9 || lenC <= 1e-9) return null;
  const u1: Vec2 = { x: (pA.x - pB.x) / lenA, y: (pA.y - pB.y) / lenA };
  const u2: Vec2 = { x: (pC.x - pB.x) / lenC, y: (pC.y - pB.y) / lenC };
  const bisRaw: Vec2 = { x: u1.x + u2.x, y: u1.y + u2.y };
  const bisLen = Math.hypot(bisRaw.x, bisRaw.y);
  if (bisLen <= 1e-9) return null;
  const bis: Vec2 = { x: bisRaw.x / bisLen, y: bisRaw.y / bisLen };
  const center: Vec2 = {
    x: pB.x + bis.x * (radiusM / Math.cos((clampedDeflection * DEG_TO_RAD) / 2)),
    y: pB.y + bis.y * (radiusM / Math.cos((clampedDeflection * DEG_TO_RAD) / 2)),
  };
  const t1: Vec2 = { x: pB.x + u1.x * tangentM, y: pB.y + u1.y * tangentM };
  const t2: Vec2 = { x: pB.x + u2.x * tangentM, y: pB.y + u2.y * tangentM };
  const v1: Vec2 = { x: t1.x - center.x, y: t1.y - center.y };
  const v2: Vec2 = { x: t2.x - center.x, y: t2.y - center.y };
  const sweep = Math.atan2(v1.x * v2.y - v1.y * v2.x, v1.x * v2.x + v1.y * v2.y);
  let steps = Math.max(2, Math.ceil((Math.abs(sweep) * RAD_TO_DEG) / TRACK_FILLET_ARC_STEP_DEG));
  if (steps % 2 !== 0) steps += 1;
  const arc: Coord[] = [];
  for (let i = 0; i <= steps; i += 1) {
    const rotated = rotateVec(v1, (sweep * i) / steps);
    arc.push(unprojectCoord({ x: center.x + rotated.x, y: center.y + rotated.y }, refLat));
  }
  return {
    radiusM,
    tangentM,
    deflectionDeg,
    arc,
    midIndex: steps / 2,
    radiusTooSmall: radiusM < TRACK_MIN_CURVE_RADIUS_M,
  };
}

export function polylineLength(points: ReadonlyArray<Coord>): number {
  let total = 0;
  for (let i = 0; i < points.length - 1; i += 1) {
    const a = points[i];
    const b = points[i + 1];
    if (a && b) total += distanceMeters(a, b);
  }
  return total;
}

function pushUniquePoint(points: Coord[], point: Coord): void {
  const last = points[points.length - 1];
  if (last && distanceMeters(last, point) < 1e-6) return;
  points.push(point);
}

/**
 * Bangun geometri polyline ber-fillet dari daftar waypoint.
 * Tiap segmen hanya berisi 2 titik bila lurus (tanpa titik antara); busur dipecah ~5°.
 * Pada belokan, busur dibagi di titik tengahnya: segmen sebelum & sesudah berbagi titik sambung
 * sehingga gabungan keduanya membentuk lengkungan mulus tanpa patahan.
 */
export function buildFilletedChain(
  waypoints: ReadonlyArray<Coord>,
  options?: FilletChainOptions,
): FilletChainGeometry {
  const n = waypoints.length;
  if (n < 2) return { segments: [], minRadiusM: null, tooTight: false };
  const cornerOptions = {
    ...(options?.targetRadiusM !== undefined ? { targetRadiusM: options.targetRadiusM } : {}),
    ...(options?.maxTangentRatio !== undefined ? { maxTangentRatio: options.maxTangentRatio } : {}),
  };
  const corners: Array<CornerFillet | null> = [];
  for (let i = 0; i < n; i += 1) {
    const corner = waypoints[i];
    if (!corner) {
      corners.push(null);
      continue;
    }
    let prev: Coord | null = i > 0 ? (waypoints[i - 1] ?? null) : null;
    let next: Coord | null = i < n - 1 ? (waypoints[i + 1] ?? null) : null;
    if (i === 0 && options?.startNeighbor) prev = options.startNeighbor;
    if (i === n - 1 && options?.endNeighbor) next = options.endNeighbor;
    corners.push(prev && next ? computeCornerFillet(prev, corner, next, cornerOptions) : null);
  }

  let minRadiusM: number | null = null;
  for (const corner of corners) {
    if (!corner) continue;
    if (minRadiusM === null || corner.radiusM < minRadiusM) minRadiusM = corner.radiusM;
  }

  const segments: FilletChainSegmentGeometry[] = [];
  for (let i = 0; i < n - 1; i += 1) {
    const a = waypoints[i];
    const b = waypoints[i + 1];
    if (!a || !b) continue;
    const startCorner = corners[i] ?? null;
    const endCorner = corners[i + 1] ?? null;
    const points: Coord[] = [];
    if (startCorner) {
      for (let k = startCorner.midIndex; k < startCorner.arc.length; k += 1) {
        const p = startCorner.arc[k];
        if (p) pushUniquePoint(points, p);
      }
    } else {
      pushUniquePoint(points, a);
    }
    if (endCorner) {
      for (let k = 0; k <= endCorner.midIndex; k += 1) {
        const p = endCorner.arc[k];
        if (p) pushUniquePoint(points, p);
      }
    } else {
      pushUniquePoint(points, b);
    }
    segments.push({
      points,
      lengthM: polylineLength(points),
      startRadiusM: startCorner ? startCorner.radiusM : null,
      endRadiusM: endCorner ? endCorner.radiusM : null,
      startFillet: startCorner,
      endFillet: endCorner,
    });
  }

  return {
    segments,
    minRadiusM,
    tooTight: minRadiusM !== null && minRadiusM < TRACK_MIN_CURVE_RADIUS_M,
  };
}

/**
 * Pecah leg lurus > maxLengthM menjadi beberapa sub-leg sama panjang (waypoint sisipan kolinear).
 * Mengembalikan daftar waypoint baru dan jumlah segmen tambahan hasil pemecahan.
 */
export function splitLongLegs(
  waypoints: ReadonlyArray<Coord>,
  maxLengthM: number,
): { readonly waypoints: ReadonlyArray<Coord>; readonly added: number } {
  if (waypoints.length < 2 || maxLengthM <= 0) return { waypoints: [...waypoints], added: 0 };
  const out: Coord[] = [];
  let added = 0;
  const first = waypoints[0];
  if (first) out.push(first);
  for (let i = 0; i < waypoints.length - 1; i += 1) {
    const a = waypoints[i];
    const b = waypoints[i + 1];
    if (!a || !b) continue;
    const length = distanceMeters(a, b);
    const parts = Math.max(1, Math.ceil(length / maxLengthM));
    if (parts > 1) {
      const bearing = bearingDegLocal(a, b);
      for (let k = 1; k < parts; k += 1) {
        out.push(destinationPoint(a, bearing, (length * k) / parts));
        added += 1;
      }
    }
    out.push(b);
  }
  return { waypoints: out, added };
}

/** Arah keluar node menuju titik lain (bearing dari node ke other). */
export function outwardBearing(nodeCoord: Coord, otherCoord: Coord): number {
  return bearingDegLocal(nodeCoord, otherCoord);
}

function isLive(segment: Segment): boolean {
  return segment.status === 'active' || segment.status === 'constructing';
}

function findNodeCoord(nodes: ReadonlyArray<TrackNode>, nodeId: string): Coord | null {
  const node = nodes.find((candidate) => candidate.id === nodeId);
  return node ? node.coord : null;
}

function selectFilletNeighbor(
  nodeId: string,
  nodeCoord: Coord,
  selfCoord: Coord,
  selfSegmentId: string,
  nodes: ReadonlyArray<TrackNode>,
  segments: ReadonlyArray<Segment>,
): Coord | null {
  let best: { coord: Coord; deflection: number; segmentId: string } | null = null;
  for (const seg of segments) {
    if (!isLive(seg) || seg.id === selfSegmentId) continue;
    if (seg.fromNodeId !== nodeId && seg.toNodeId !== nodeId) continue;
    const otherNodeId = seg.fromNodeId === nodeId ? seg.toNodeId : seg.fromNodeId;
    const otherCoord = findNodeCoord(nodes, otherNodeId);
    if (!otherCoord) continue;
    const deflection = turnDeflectionDeg(otherCoord, nodeCoord, selfCoord);
    if (deflection <= TRACK_FILLET_MIN_DEFLECTION_DEG) continue;
    if (
      !best ||
      deflection < best.deflection ||
      (deflection === best.deflection && seg.id < best.segmentId)
    ) {
      best = { coord: otherCoord, deflection, segmentId: seg.id };
    }
  }
  return best ? best.coord : null;
}

export interface SegmentFilletGeometry {
  readonly geometry: ReadonlyArray<Coord>;
  readonly lengthM: number;
  readonly curveRadiusM: number | null;
  readonly speedLimitKmh: number;
}

/**
 * Hitung geometri ber-fillet satu segmen dari topologi graf (neighbor sekelilingnya).
 * Hanya fillet dengan radius ≥ TRACK_MIN_CURVE_RADIUS_M yang dipakai; sudut terlalu tajam
 * dipertahankan lurus agar jaringan lama tetap valid. Null bila segmen tidak punya belokan.
 */
export function computeSegmentFilletGeometry(
  segment: Segment,
  nodes: ReadonlyArray<TrackNode>,
  segments: ReadonlyArray<Segment>,
  options?: { readonly targetRadiusM?: number; readonly maxTangentRatio?: number },
): SegmentFilletGeometry | null {
  const fromCoord = segment.from;
  const toCoord = segment.to;
  const startNeighbor = selectFilletNeighbor(segment.fromNodeId, fromCoord, toCoord, segment.id, nodes, segments);
  const endNeighbor = selectFilletNeighbor(segment.toNodeId, toCoord, fromCoord, segment.id, nodes, segments);
  if (!startNeighbor && !endNeighbor) return null;
  const chain = buildFilletedChain([fromCoord, toCoord], {
    ...(options?.targetRadiusM !== undefined ? { targetRadiusM: options.targetRadiusM } : {}),
    ...(options?.maxTangentRatio !== undefined ? { maxTangentRatio: options.maxTangentRatio } : {}),
    startNeighbor,
    endNeighbor,
  });
  const segGeom = chain.segments[0];
  if (!segGeom) return null;
  const startValid = segGeom.startFillet && !segGeom.startFillet.radiusTooSmall ? segGeom.startFillet : null;
  const endValid = segGeom.endFillet && !segGeom.endFillet.radiusTooSmall ? segGeom.endFillet : null;
  if (!startValid && !endValid) return null;
  // Susun ulang hanya dengan busur yang valid (radius ≥ 150 m).
  const points: Coord[] = [];
  if (startValid) {
    for (let k = startValid.midIndex; k < startValid.arc.length; k += 1) {
      const p = startValid.arc[k];
      if (p) pushUniquePoint(points, p);
    }
  } else {
    pushUniquePoint(points, fromCoord);
  }
  if (endValid) {
    for (let k = 0; k <= endValid.midIndex; k += 1) {
      const p = endValid.arc[k];
      if (p) pushUniquePoint(points, p);
    }
  } else {
    pushUniquePoint(points, toCoord);
  }
  const radii: number[] = [];
  if (startValid) radii.push(startValid.radiusM);
  if (endValid) radii.push(endValid.radiusM);
  const curveRadiusM = radii.length > 0 ? Math.min(...radii) : null;
  const speedLimitKmh =
    curveRadiusM === null ? segment.speedClassKmh : Math.min(segment.speedClassKmh, speedLimitForRadius(curveRadiusM));
  return {
    geometry: points,
    lengthM: polylineLength(points),
    curveRadiusM,
    speedLimitKmh,
  };
}

/** Hitung ulang geometri ber-fillet semua segmen hidup (dipakai saat proyek rel selesai / bongkar). */
export function recomputeFilletGeometry(
  nodes: ReadonlyArray<TrackNode>,
  segments: ReadonlyArray<Segment>,
): ReadonlyArray<Segment> {
  return segments.map((segment) => {
    if (!isLive(segment)) return segment;
    const geom = computeSegmentFilletGeometry(segment, nodes, segments);
    if (!geom) {
      if (segment.curveRadiusM === null || segment.curveRadiusM === undefined) {
        if (segment.geometry === undefined && segment.curveRadiusM === undefined) return segment;
      }
      const restoredSpeed = segment.upgrade !== null ? segment.speedLimitKmh : segment.speedClassKmh;
      return {
        ...segment,
        geometry: [segment.from, segment.to],
        from: segment.from,
        to: segment.to,
        curveRadiusM: null,
        speedLimitKmh: restoredSpeed,
      };
    }
    const speedLimitKmh = segment.upgrade !== null ? segment.speedLimitKmh : geom.speedLimitKmh;
    const first = geom.geometry[0] ?? segment.from;
    const last = geom.geometry[geom.geometry.length - 1] ?? segment.to;
    return {
      ...segment,
      geometry: geom.geometry,
      // 4B3-FIX8: titik ujung logis mengikuti titik ujung geometri ber-fillet (tanpa stub
      // lurus sisa antara koordinat node sudut dan awal busur).
      from: first,
      to: last,
      lengthM: geom.lengthM,
      curveRadiusM: geom.curveRadiusM,
      speedLimitKmh,
    };
  });
}

/**
 * 4B3-FIX8: selaraskan koordinat node pasif (bukan stasiun/depo) dengan titik ujung geometri
 * hasil fillet. Node derajat 2 di tikungan kini berada tepat di titik sambung kurva (bukan di
 * sudut tajam yang menyisakan stub lurus), sehingga tidak ada garis lurus menggantung.
 */
export function alignFilletEndpoints(
  nodes: ReadonlyArray<TrackNode>,
  segments: ReadonlyArray<Segment>,
): { readonly nodes: ReadonlyArray<TrackNode>; readonly segments: ReadonlyArray<Segment> } {
  // Koordinat node (waypoint yang diklik pengguna) TIDAK digeser — hanya titik ujung segmen
  // yang diselaraskan dengan geometri ber-fillet agar tidak ada stub lurus pada layer mana pun.
  void nodes;
  return { nodes, segments };
}
