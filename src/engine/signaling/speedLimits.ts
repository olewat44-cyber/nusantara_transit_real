/**
 * signaling/speedLimits.ts — Kecepatan otomatis berbasis geometri rel (SYS-06).
 *
 * Murni & deterministik: tanpa DOM, tanpa Math.random/Date.now.
 * Semua konstanta gameplay berasal dari balance.ts.
 */

import {
  AUTO_DEFLECTION_MILD_MAX_DEG_PER_KM,
  AUTO_DEFLECTION_MODERATE_MAX_DEG_PER_KM,
  AUTO_DEFLECTION_STRAIGHT_MAX_DEG_PER_KM,
  AUTO_TRACK_MILD_CURVE_KMH,
  AUTO_TRACK_MILD_RADIUS_MIN_M,
  AUTO_TRACK_MODERATE_CURVE_KMH,
  AUTO_TRACK_MODERATE_RADIUS_MIN_M,
  AUTO_TRACK_STRAIGHT_KMH,
  AUTO_TRACK_TIGHT_CURVE_KMH,
  AUTO_TRACK_TWISTY_KMH,
  AUTO_TURN_MIN_ANGLE_DEG,
  DEPOT_LEAD_MAX_KMH,
  DEPOT_TRACK_MAX_KMH,
  DIESEL_POWER_OUT_MAX_KMH,
  DEGRADED_MAX_SPEED_KMH,
  STATION_PLATFORM_LOOP_MAX_KMH,
  STATION_SIDING_MAX_KMH,
  TRACK_UPGRADE_OPEN_SPEED_CAP_KMH,
} from '../balance';
import { distanceMeters } from '../network/geometry';
import type { Block, Coord, Depot, Segment, SpeedBoard, Station } from '../types';

/** Metrik belokan segmen (derajat). */
export interface SegmentTurnMetrics {
  readonly turnCount: number;
  readonly totalDeflectionDeg: number;
}

/** Kontribusi belokan dari segmen tetangga di node bersama (opsional). */
export interface AdjacentTurnMetrics {
  readonly turnCount: number;
  readonly totalDeflectionDeg: number;
}

export interface AutoSpeedContext {
  /** Segmen sedang di-upgrade single→double tanpa tutup jalur. */
  readonly upgradeOpen?: boolean;
  /** Segmen berada di area gangguan sinyal aktif. */
  readonly signalDegraded?: boolean;
  /** KAJJ diesel melintasi segmen yang sedang powerOut. */
  readonly dieselPowerOut?: boolean;
}

function segmentGeometry(segment: Pick<Segment, 'from' | 'to' | 'geometry'>): ReadonlyArray<Coord> {
  return segment.geometry && segment.geometry.length >= 2 ? segment.geometry : [segment.from, segment.to];
}

function geometryLengthM(points: ReadonlyArray<Coord>): number {
  let total = 0;
  for (let i = 1; i < points.length; i += 1) {
    const a = points[i - 1];
    const b = points[i];
    if (a && b) total += distanceMeters(a, b);
  }
  return total;
}

function deflectionDeg(a: Coord, b: Coord, c: Coord): number {
  const bax = a.lng - b.lng;
  const bay = a.lat - b.lat;
  const bcx = c.lng - b.lng;
  const bcy = c.lat - b.lat;
  const magA = Math.hypot(bax, bay);
  const magB = Math.hypot(bcx, bcy);
  if (magA <= 1e-12 || magB <= 1e-12) return 0;
  const cos = Math.max(-1, Math.min(1, (bax * bcx + bay * bcy) / (magA * magB)));
  return (Math.acos(cos) * 180) / Math.PI;
}

/**
 * Hitung jumlah belokan (defleksi > 10°) dan total defleksi absolut dari geometri segmen
 * (termasuk titik-titik busur fillet) ditambah kontribusi tetangga bila diberikan.
 */
export function computeSegmentTurnMetrics(
  segment: Pick<Segment, 'from' | 'to' | 'geometry'>,
  adjacentTurns?: AdjacentTurnMetrics,
): SegmentTurnMetrics {
  const points = segmentGeometry(segment);
  let turnCount = 0;
  let totalDeflectionDeg = 0;
  for (let i = 1; i < points.length - 1; i += 1) {
    const prev = points[i - 1];
    const cur = points[i];
    const next = points[i + 1];
    if (!prev || !cur || !next) continue;
    const deg = deflectionDeg(prev, cur, next);
    if (deg > AUTO_TURN_MIN_ANGLE_DEG) {
      turnCount += 1;
      totalDeflectionDeg += deg;
    }
  }
  if (adjacentTurns) {
    turnCount += Math.max(0, adjacentTurns.turnCount);
    totalDeflectionDeg += Math.max(0, adjacentTurns.totalDeflectionDeg);
  }
  return { turnCount, totalDeflectionDeg };
}

/** Radius lengkung efektif minimum (meter); Infinity bila lurus. */
export function computeSegmentMinCurveRadiusM(
  segment: Pick<Segment, 'from' | 'to' | 'geometry' | 'curveRadiusM'>,
): number {
  if (typeof segment.curveRadiusM === 'number' && Number.isFinite(segment.curveRadiusM) && segment.curveRadiusM > 0) {
    return segment.curveRadiusM;
  }
  const points = segmentGeometry(segment);
  let minRadius = Infinity;
  for (let i = 1; i < points.length - 1; i += 1) {
    const prev = points[i - 1];
    const cur = points[i];
    const next = points[i + 1];
    if (!prev || !cur || !next) continue;
    const deg = deflectionDeg(prev, cur, next);
    if (deg <= AUTO_TURN_MIN_ANGLE_DEG) continue;
    const chord = Math.min(distanceMeters(prev, cur), distanceMeters(cur, next));
    if (chord <= 1e-9) continue;
    const radius = chord / (2 * Math.sin(((deg * Math.PI) / 180) / 2));
    if (radius > 0 && radius < minRadius) minRadius = radius;
  }
  return minRadius;
}

function radiusSpeedLimitKmh(radiusM: number): number {
  if (radiusM < AUTO_TRACK_MODERATE_RADIUS_MIN_M) return AUTO_TRACK_TIGHT_CURVE_KMH;
  if (radiusM < AUTO_TRACK_MILD_RADIUS_MIN_M) return AUTO_TRACK_MODERATE_CURVE_KMH;
  return AUTO_TRACK_STRAIGHT_KMH;
}

function deflectionSpeedLimitKmh(degPerKm: number): number {
  if (degPerKm < AUTO_DEFLECTION_STRAIGHT_MAX_DEG_PER_KM) return AUTO_TRACK_STRAIGHT_KMH;
  if (degPerKm < AUTO_DEFLECTION_MILD_MAX_DEG_PER_KM) return AUTO_TRACK_MILD_CURVE_KMH;
  if (degPerKm <= AUTO_DEFLECTION_MODERATE_MAX_DEG_PER_KM) return AUTO_TRACK_MODERATE_CURVE_KMH;
  return AUTO_TRACK_TWISTY_KMH;
}

/**
 * Kecepatan otomatis jalur utama berdasarkan radius terkecil & kepadatan belokan.
 * - Radius: R ≥ 500 → 120; 300 ≤ R < 500 → 100; R < 300 → 60.
 * - Kepadatan (derajat/km): < 15 → 120; < 45 → 110; ≤ 90 → 100; > 90 → 80.
 * - Nilai akhir = min(radius, kepadatan, speedLimitKmh, speedClassKmh, upgrade-open cap).
 */
export function computeAutoSegmentSpeedKmh(
  segment: Segment,
  adjacentTurns?: AdjacentTurnMetrics,
): number {
  const lengthM =
    segment.lengthM > 0 ? segment.lengthM : geometryLengthM(segmentGeometry(segment));
  const radiusM = computeSegmentMinCurveRadiusM(segment);
  const radiusLimit = radiusSpeedLimitKmh(radiusM);
  const metrics = computeSegmentTurnMetrics(segment, adjacentTurns);
  const degPerKm = lengthM > 0 ? metrics.totalDeflectionDeg / (lengthM / 1000) : metrics.totalDeflectionDeg;
  const densityLimit = deflectionSpeedLimitKmh(degPerKm);
  let speed = Math.min(radiusLimit, densityLimit);
  if (Number.isFinite(segment.speedLimitKmh) && segment.speedLimitKmh > 0) {
    speed = Math.min(speed, segment.speedLimitKmh);
  }
  if (Number.isFinite(segment.speedClassKmh) && segment.speedClassKmh > 0) {
    speed = Math.min(speed, segment.speedClassKmh);
  }
  if (segment.upgrade && !segment.upgrade.closeTrack) {
    speed = Math.min(speed, TRACK_UPGRADE_OPEN_SPEED_CAP_KMH);
  }
  return Math.max(0, Math.round(speed));
}

/** Batas kecepatan efektif setelah faktor operasional (gangguan sinyal / KAJJ saat powerOut). */
export function applyEffectiveSpeedCapKmh(autoSpeedKmh: number, ctx?: AutoSpeedContext): number {
  let speed = autoSpeedKmh;
  if (ctx?.signalDegraded) speed = Math.min(speed, DEGRADED_MAX_SPEED_KMH);
  if (ctx?.dieselPowerOut) speed = Math.min(speed, DIESEL_POWER_OUT_MAX_KMH);
  if (ctx?.upgradeOpen) speed = Math.min(speed, TRACK_UPGRADE_OPEN_SPEED_CAP_KMH);
  return speed;
}

/** Kecepatan loop peron & siding stasiun (dijamin < 50 km/j). */
export function stationLoopSpeedKmh(): number {
  return STATION_PLATFORM_LOOP_MAX_KMH;
}
export function stationSidingSpeedKmh(): number {
  return STATION_SIDING_MAX_KMH;
}
/** Kecepatan leher akses & jalur simpan depo (dijamin < 50 km/j). */
export function depotLeadSpeedKmh(): number {
  return DEPOT_LEAD_MAX_KMH;
}
export function depotTrackSpeedKmh(): number {
  return DEPOT_TRACK_MAX_KMH;
}

export interface SpeedBoardBuildParams {
  readonly segments: ReadonlyArray<Segment>;
  readonly stations: ReadonlyArray<Station>;
  readonly depots?: ReadonlyArray<Depot>;
  readonly blocks: ReadonlyArray<Block>;
  readonly autoSpeedBySegment: Readonly<Record<string, number>>;
  readonly stationThroughSpeedByStation?: Readonly<Record<string, number>>;
  readonly pointAt: (segment: Segment, offsetM: number) => Coord;
}

function boardLabel(speedKmh: number): string {
  return `${Math.round(speedKmh)}km/j`;
}

/**
 * Turunkan metadata papan kecepatan dari blok & segmen.
 * Id deterministik: `sb-<anchor>-<ref>-<dir>`.
 */
export function generateSpeedBoards(params: SpeedBoardBuildParams): ReadonlyArray<SpeedBoard> {
  const boards: SpeedBoard[] = [];
  const seen = new Set<string>();
  for (const segment of params.segments) {
    if (segment.status !== 'active') continue;
    const speed = params.autoSpeedBySegment[segment.id] ?? segment.speedLimitKmh;
    const id = `sb-seg-${segment.id}`;
    if (seen.has(id)) continue;
    seen.add(id);
    const mid = params.pointAt(segment, segment.lengthM / 2);
    boards.push({
      id,
      anchorKind: 'segment',
      refId: segment.id,
      blockId: null,
      lonLat: mid,
      direction: 'both',
      speedKmh: speed,
      label: boardLabel(speed),
    });
  }
  for (const station of params.stations) {
    if (station.status !== 'active') continue;
    const throughSpeed = params.stationThroughSpeedByStation?.[station.id] ?? AUTO_TRACK_STRAIGHT_KMH;
    const loopSpeed = STATION_PLATFORM_LOOP_MAX_KMH;
    const sidingSpeed = STATION_SIDING_MAX_KMH;
    const push = (
      suffix: string,
      anchorKind: SpeedBoard['anchorKind'],
      speedKmh: number,
      blockId: string | null,
    ): void => {
      const id = `sb-${suffix}-${station.id}`;
      if (seen.has(id)) return;
      seen.add(id);
      boards.push({
        id,
        anchorKind,
        refId: station.id,
        blockId,
        lonLat: station.coord,
        direction: 'both',
        speedKmh,
        label: boardLabel(speedKmh),
      });
    };
    push('st-through', 'station-through', throughSpeed, null);
    push('st-loop', 'station-loop', loopSpeed, null);
    if (station.sidingTracks > 0) push('st-siding', 'siding', sidingSpeed, null);
  }
  // Depo: 1 papan leher 40 km/j + 1 papan jalur simpan 30 km/j (tidak per jalur agar tidak bertumpuk).
  for (const depot of params.depots ?? []) {
    if (depot.status !== 'active') continue;
    const pushDepot = (suffix: string, anchorKind: SpeedBoard['anchorKind'], speedKmh: number): void => {
      const id = `sb-${suffix}-${depot.id}`;
      if (seen.has(id)) return;
      seen.add(id);
      boards.push({
        id,
        anchorKind,
        refId: depot.id,
        blockId: null,
        lonLat: depot.coord,
        direction: 'both',
        speedKmh,
        label: boardLabel(speedKmh),
      });
    };
    pushDepot('depot-lead', 'depot-lead', DEPOT_LEAD_MAX_KMH);
    pushDepot('depot-track', 'depot-track', DEPOT_TRACK_MAX_KMH);
  }
  return boards;
}
