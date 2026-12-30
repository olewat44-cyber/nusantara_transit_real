/**
 * trains/servicePath.ts — Bangun polyline rute dinas untuk renderer 4B1 (Tahap 4B2).
 *
 * Murni render: menggabungkan geometri segmen rute dan menggeser lajur kanan/kiri pada
 * jalur ganda sesuai `RUNNING_HAND` + `DETAIL_LANE_HALF_SPACING_M` sehingga kereta berjalan
 * tepat di tengah lajurnya (bukan di tengah antara dua rel).
 */

import type { Segment, ServiceRouteSegment } from '../../engine/types';
import { DETAIL_LANE_HALF_SPACING_M } from '../map/stationDetailGeometry';
import type { LngLat } from './types';

const M_PER_DEG_LAT = 111_320;

function offsetPoint(point: LngLat, refPoint: LngLat, eastM: number, northM: number): LngLat {
  const mPerLon = M_PER_DEG_LAT * Math.cos((point[1] * Math.PI) / 180);
  const next: LngLat = [point[0] + eastM / mPerLon, point[1] + northM / M_PER_DEG_LAT];
  void refPoint;
  return next;
}

/** Geser seluruh polyline ke kanan (atau kiri) arah jelajah sebesar `halfM`. */
export function offsetPolyline(points: ReadonlyArray<LngLat>, halfM: number, side: 'right' | 'left'): LngLat[] {
  if (points.length < 2 || halfM === 0) return points.map((p) => [p[0], p[1]] as LngLat);
  const sign = side === 'right' ? 1 : -1;
  const result: LngLat[] = [];
  for (let i = 0; i < points.length; i += 1) {
    const prev = points[Math.max(0, i - 1)] as LngLat;
    const next = points[Math.min(points.length - 1, i + 1)] as LngLat;
    const curr = points[i] as LngLat;
    const refLat = curr[1];
    const mPerLon = M_PER_DEG_LAT * Math.cos((refLat * Math.PI) / 180);
    const dx = (next[0] - prev[0]) * mPerLon;
    const dy = (next[1] - prev[1]) * M_PER_DEG_LAT;
    const len = Math.hypot(dx, dy);
    if (len < 1e-6) {
      result.push([curr[0], curr[1]]);
      continue;
    }
    const ex = (dy / len) * sign;
    const ey = (-dx / len) * sign;
    result.push(offsetPoint(curr, curr, ex * halfM, ey * halfM));
  }
  return result;
}

export interface ServicePathBuild {
  readonly path: LngLat[];
  readonly lengthM: number;
}

/**
 * Susun polyline untuk daftar segmen rute. `reverse = true` membalik arah jelajah
 * (dipakai saat kereta berjalan balik: terminus → origin).
 */
export function buildServiceTrackPath(
  segmentsById: ReadonlyMap<string, Segment>,
  routeSegments: ReadonlyArray<ServiceRouteSegment>,
  reverse: boolean,
  runningHand: 'right' | 'left',
): ServicePathBuild {
  const steps = reverse ? [...routeSegments].reverse() : [...routeSegments];
  const path: LngLat[] = [];
  let lengthM = 0;
  for (const step of steps) {
    const seg = segmentsById.get(step.segmentId);
    if (!seg) continue;
    const geometry = seg.geometry && seg.geometry.length >= 2 ? seg.geometry : [seg.from, seg.to];
    let points: LngLat[] = geometry.map((p) => [p.lng, p.lat] as LngLat);
    const dir = reverse ? (step.dir === 'fwd' ? 'bwd' : 'fwd') : step.dir;
    if (dir === 'bwd') points = points.reverse();
    if (seg.tracks === 2) {
      points = offsetPolyline(points, DETAIL_LANE_HALF_SPACING_M, runningHand);
    }
    if (points.length === 0) continue;
    if (path.length > 0) {
      const last = path[path.length - 1] as LngLat;
      const first = points[0] as LngLat;
      if (Math.abs(last[0] - first[0]) < 1e-7 && Math.abs(last[1] - first[1]) < 1e-7) {
        points = points.slice(1);
      }
    }
    path.push(...points);
    lengthM += Math.max(0, step.endArcM - step.startArcM);
  }
  return { path: path.length >= 2 ? path : [], lengthM };
}
