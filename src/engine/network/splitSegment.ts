/**
 * network/splitSegment.ts — Pemecahan satu segmen rel aktif menjadi dua pecahan bersih.
 *
 * Dipakai bersama oleh gardu manual (`splitForGardu`), gardu otomatis (`autoGardu`), dan
 * sisip stasiun di tengah segmen (`buildStation`). Patch murni: geometri dipotong tepat di
 * titik bersama (gap 0, objek `splitPoint` sama), biaya diwarisi proporsional dengan
 * konservasi eksak, LAA/sensor/fault aktif direplikasi, dan blok dipicu bangun ulang.
 */

import { GARDU_POWER_RADIUS_M } from '../balance';
import { recomputeLaaPower, withFaults } from '../electrification/power';
import { ensureSignalingFresh } from '../signaling/blocks';
import { distanceMeters, polylineLength, projectPointOnSegment } from './geometry';
import { allocId, createIdSeq } from './ids';
import type { IdSeq } from './ids';
import type {
  Coord,
  GameState,
  Gardu,
  PowerOutFault,
  SegLaa,
  Segment,
  SpatialSensor,
  Switch,
  TerrainShare,
  TrackNode,
  TrackNodeKind,
} from '../types';

/** Titik geometri segmen (fallback ujung-ke-ujung bila `geometry` belum ada). */
export function segmentGeometryPoints(segment: Pick<Segment, 'from' | 'to' | 'geometry'>): ReadonlyArray<Coord> {
  return segment.geometry && segment.geometry.length >= 2 ? segment.geometry : [segment.from, segment.to];
}

/** Skala terrainMix agar total panjang share = targetLengthM (proporsi terjaga). */
export function normalizeTerrainMix(
  mix: ReadonlyArray<TerrainShare>,
  targetLengthM: number,
): ReadonlyArray<TerrainShare> {
  const total = mix.reduce((sum, share) => sum + Math.max(0, share.lengthM), 0);
  if (!(targetLengthM > 0)) return [];
  if (total <= 1e-9) return [{ terrain: 'flat', lengthM: targetLengthM }];
  const ratio = targetLengthM / total;
  const scaled: TerrainShare[] = [];
  for (const share of mix) {
    const lengthM = Math.max(0, share.lengthM) * ratio;
    if (lengthM > 0) scaled.push({ ...share, lengthM });
  }
  return scaled;
}

export interface PolylineProjection {
  readonly coord: Coord;
  readonly alongM: number;
  readonly distanceM: number;
}

/** Proyeksi ortogonal titik ke polyline (kaki terdekat; deterministik: seri pertama menang). */
export function projectPointOnPolyline(point: Coord, points: ReadonlyArray<Coord>): PolylineProjection {
  if (points.length === 0) return { coord: point, alongM: 0, distanceM: 0 };
  const first = points[0] as Coord;
  if (points.length === 1) return { coord: first, alongM: 0, distanceM: distanceMeters(point, first) };
  let accumulated = 0;
  let best: PolylineProjection | null = null;
  for (let i = 1; i < points.length; i += 1) {
    const a = points[i - 1];
    const b = points[i];
    if (!a || !b) continue;
    const proj = projectPointOnSegment(point, a, b);
    const candidate: PolylineProjection = {
      coord: proj.point,
      alongM: accumulated + proj.alongM,
      distanceM: proj.distanceM,
    };
    if (!best || candidate.distanceM < best.distanceM - 1e-9) best = candidate;
    accumulated += distanceMeters(a, b);
  }
  return best ?? { coord: first, alongM: 0, distanceM: distanceMeters(point, first) };
}

/** Potong polyline segmen tepat di jarak busur alongM; panjang dihitung dari geometri aktual. */
export function sliceSegmentGeometryAt(
  points: ReadonlyArray<Coord>,
  alongM: number,
): { readonly first: ReadonlyArray<Coord>; readonly second: ReadonlyArray<Coord>; readonly splitPoint: Coord } | null {
  if (points.length < 2) return null;
  const total = polylineLength(points);
  if (total <= 1) return null;
  const target = Math.max(0, Math.min(total, alongM));
  if (target <= 1 || target >= total - 1) return null;
  const first: Coord[] = [points[0] as Coord];
  let acc = 0;
  for (let i = 1; i < points.length; i += 1) {
    const a = points[i - 1] as Coord;
    const b = points[i] as Coord;
    const segLen = distanceMeters(a, b);
    if (acc + segLen >= target - 1e-9) {
      const t = segLen > 1e-9 ? Math.max(0, Math.min(1, (target - acc) / segLen)) : 0;
      const splitPoint: Coord = {
        lng: a.lng + (b.lng - a.lng) * t,
        lat: a.lat + (b.lat - a.lat) * t,
      };
      first.push(splitPoint);
      const second: Coord[] = [splitPoint, ...points.slice(i)];
      return { first, second, splitPoint };
    }
    acc += segLen;
    first.push(b);
  }
  return null;
}

/** Nama dasar sensor tanpa akhiran fragmen/legacy `(cabang)`. */
export function sensorBaseName(name: string): string {
  const cleaned = name
    .replace(/\s*\(cabang\)\s*/giu, ' ')
    .replace(/\s*\(\d+\)\s*$/u, ' ')
    .trim();
  return cleaned.length > 0 ? cleaned : 'Sensor';
}

/**
 * Nama fragmen sensor yang bersih untuk hasil pemecahan segmen: `<nama dasar> (n)` dengan
 * n = jumlah sensor ber-nama-dasar sama + 1. Tidak pernah menumpuk `(cabang)`.
 */
export function nextSensorFragmentName(
  rawName: string,
  existing: ReadonlyArray<SpatialSensor>,
): string {
  const base = sensorBaseName(rawName);
  const sameBase = existing.filter((sensor) => sensorBaseName(sensor.name) === base).length;
  const index = Math.max(2, sameBase + 1);
  const suffix = ` (${index})`;
  const room = Math.max(1, 32 - suffix.length);
  return `${base.slice(0, room)}${suffix}`;
}

export interface SplitSegmentOptions {
  /** Counter ID bersama (mis. satu aksi membuat split + gardu/stasiun). Default dari state. */
  readonly seq?: IdSeq;
  /** Koordinat proyeksi (dipakai menghitung alongM bila `alongM` tidak finite). */
  readonly coord?: Coord;
  readonly nodeKind?: TrackNodeKind;
  readonly stationId?: string | null;
  readonly depotId?: string | null;
  /** ID node baru eksplisit; bila kosong dialokasikan dari `seq`. */
  readonly nodeId?: string;
}

export interface SegmentSplitPatch {
  readonly nodeId: string;
  readonly firstSegmentId: string;
  readonly secondSegmentId: string;
  readonly splitCoord: Coord;
  readonly nodes: ReadonlyArray<TrackNode>;
  readonly segments: ReadonlyArray<Segment>;
  readonly switches: ReadonlyArray<Switch>;
  readonly segLaa: ReadonlyArray<SegLaa>;
  readonly sensors: ReadonlyArray<SpatialSensor>;
  readonly faults: ReadonlyArray<PowerOutFault>;
  readonly nextEntitySeq: number;
}

/**
 * Patch murni: pecah segmen aktif di titik `alongM` menjadi dua pecahan. Segmen asli
 * mempertahankan ID untuk potongan pertama; potongan kedua mendapat ID baru. Node baru
 * berada tepat di titik potong geometri (kontinuitas `SM-6` terjaga, tanpa recompute fillet).
 */
export function splitSegmentAt(
  state: GameState,
  segmentId: string,
  alongM: number,
  options: SplitSegmentOptions = {},
): SegmentSplitPatch | null {
  const index = state.segments.findIndex((seg) => seg.id === segmentId);
  if (index < 0) return null;
  const seg = state.segments[index];
  if (!seg) return null;
  if (seg.status !== 'active') return null;
  const parentGeometry = segmentGeometryPoints(seg);
  const parentGeomLen = polylineLength(parentGeometry);
  if (parentGeomLen <= 2) return null;
  let targetAlong = alongM;
  if (!Number.isFinite(targetAlong) && options.coord) {
    targetAlong = projectPointOnPolyline(options.coord, parentGeometry).alongM;
  }
  if (!Number.isFinite(targetAlong)) return null;
  const slice = sliceSegmentGeometryAt(parentGeometry, targetAlong);
  if (!slice) return null;
  const firstPts = slice.first;
  const secondPts = slice.second;
  const splitPoint = slice.splitPoint;

  // Panjang tiap pecahan dihitung murni dari geometri poliline aktualnya (bukan salinan parent).
  const firstLength = polylineLength(firstPts);
  const secondLength = polylineLength(secondPts);
  if (firstLength <= 1 || secondLength <= 1) return null;
  const totalLength = firstLength + secondLength;
  const t = firstLength / Math.max(totalLength, 1);

  const seq = options.seq ?? createIdSeq(state.nextEntitySeq);
  const nodeId =
    typeof options.nodeId === 'string' && options.nodeId.length > 0
      ? options.nodeId
      : allocId(seq, 'node');
  const secondId = allocId(seq, 'seg');
  const node: TrackNode = {
    id: nodeId,
    coord: splitPoint,
    kind: options.nodeKind ?? 'junction',
    stationId: options.stationId ?? null,
    depotId: options.depotId ?? null,
  };

  // Biaya dibagi proporsional dengan jaminan exact: costA + costB === parent.buildCost.
  const parentBuildCost = Math.max(0, Math.round(seg.buildCost));
  const firstCost = Math.round(parentBuildCost * t);
  const secondCost = Math.max(0, parentBuildCost - firstCost);
  const firstTerrainMix = normalizeTerrainMix(seg.terrainMix, firstLength);
  const secondTerrainMix = normalizeTerrainMix(seg.terrainMix, secondLength);

  const first: Segment = {
    ...seg,
    toNodeId: nodeId,
    to: splitPoint,
    lengthM: firstLength,
    buildCost: firstCost,
    terrainMix: firstTerrainMix,
    upgrade: null,
    geometry: firstPts,
  };
  const second: Segment = {
    ...seg,
    id: secondId,
    fromNodeId: nodeId,
    from: splitPoint,
    lengthM: secondLength,
    buildCost: secondCost,
    terrainMix: secondTerrainMix,
    upgrade: null,
    geometry: secondPts,
  };

  const segments: Segment[] = [...state.segments];
  segments.splice(index, 1, first, second);

  // Replikasi LAA aktif ke potongan kedua dengan buildCost dibagi proporsional
  // (laaA.buildCost + laaB.buildCost === parentLaa.buildCost).
  let segLaa: SegLaa[] = [...state.segLaa];
  const existingLaa = state.segLaa.find((laa) => laa.segmentId === segmentId && laa.status === 'active');
  if (existingLaa) {
    const parentLaaCost = Math.max(0, Math.round(existingLaa.buildCost ?? 0));
    const firstLaaCost = Math.round(parentLaaCost * t);
    const secondLaaCost = Math.max(0, parentLaaCost - firstLaaCost);
    segLaa = state.segLaa.map((laa) =>
      laa.id === existingLaa.id ? { ...laa, buildCost: firstLaaCost } : laa,
    );
    segLaa = [
      ...segLaa,
      {
        ...existingLaa,
        id: allocId(seq, 'laa'),
        segmentId: secondId,
        constructionProjectId: null,
        powered: false,
        distanceToGarduM: null,
        poweredByGarduId: null,
        buildCost: secondLaaCost,
      },
    ];
  }

  // Replikasi sensor aktif ke potongan kedua (tanpa biaya tambahan; nama fragmen bersih).
  let sensors: SpatialSensor[] = [...state.sensors];
  const activeSensors = state.sensors.filter((sensor) => sensor.segmentId === segmentId && sensor.active);
  for (const sensor of activeSensors) {
    sensors = [
      ...sensors,
      {
        ...sensor,
        id: allocId(seq, 'sen'),
        name: nextSensorFragmentName(sensor.name, sensors),
        segmentId: secondId,
        constructionProjectId: null,
        buildCost: 0,
      },
    ];
  }

  // Gangguan powerOut aktif pada segmen induk diteruskan ke potongan kedua agar separuh
  // jaringan tidak kembali berdaya saat separuh lainnya masih terganggu.
  const faults: PowerOutFault[] = [...state.faults];
  for (const fault of state.faults) {
    if (fault.status !== 'active' || fault.segmentId !== segmentId) continue;
    faults.push({
      ...fault,
      id: allocId(seq, 'fault'),
      segmentId: secondId,
    });
  }

  const switches: Switch[] = state.switches.map((sw) =>
    sw.segmentIds.includes(segmentId) && !sw.segmentIds.includes(secondId)
      ? { ...sw, segmentIds: [...sw.segmentIds, secondId] }
      : sw,
  );

  const nodes: TrackNode[] = [...state.nodes, node];

  return {
    nodeId,
    firstSegmentId: seg.id,
    secondSegmentId: secondId,
    splitCoord: splitPoint,
    nodes,
    segments,
    switches,
    segLaa,
    sensors,
    faults,
    nextEntitySeq: seq.next,
  };
}

export type ApplySegmentSplitResult =
  | { readonly ok: true; readonly state: GameState; readonly patch: SegmentSplitPatch }
  | { readonly ok: false; readonly state: GameState; readonly error: string };

/**
 * Terapkan hasil `splitSegmentAt` ke state: bump `networkVersion`, sinkronkan fault +
 * `electrificationVersion`, hitung ulang daya LAA, lalu bangun ulang blok/sinyal/topologi.
 */
export function applySegmentSplit(
  state: GameState,
  segmentId: string,
  alongM: number,
  options: SplitSegmentOptions = {},
): ApplySegmentSplitResult {
  const patch = splitSegmentAt(state, segmentId, alongM, options);
  if (!patch) {
    return { ok: false, state, error: 'Segmen terlalu pendek atau tidak dapat dipecah.' };
  }
  let next: GameState = {
    ...state,
    nodes: patch.nodes,
    segments: patch.segments,
    switches: patch.switches,
    segLaa: patch.segLaa,
    sensors: patch.sensors,
    nextEntitySeq: patch.nextEntitySeq,
    networkVersion: state.networkVersion + 1,
  };
  next = withFaults(next, patch.faults);
  next = recomputeLaaPower(next);
  next = ensureSignalingFresh(next);
  return { ok: true, state: next, patch };
}

/** Gardu default (dipakai untuk penamaan deterministik). */
export function nextGarduName(existing: ReadonlyArray<Gardu>): string {
  return `Gardu ${existing.length + 1}`;
}

/** Ekspor radius agar UI dapat menggambar lingkaran layanan gardu. */
export const GARDU_RADIUS_M = GARDU_POWER_RADIUS_M;
