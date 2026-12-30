/**
 * electrificationUi.ts — Cermin kalkulator biaya & waktu Tahap 3A untuk pratinjau UI.
 *
 * UI tidak boleh mengimpor runtime engine/electrification (batas modul ESLint), jadi rumus
 * di sini disalin persis dari engine memakai konstanta `engine/balance`. Kesetaraan dengan
 * `estimateLaa`, `garduBuildCost`, `sensorBuildCost` diuji di tests/engine/electrification.test.ts.
 */

import {
  AUTO_GARDU_MIN_DISTANCE_M,
  DIFFICULTY_BALANCE,
  ELECTRIFICATION_REMOVE_COST_RATE,
  GARDU_BUILD_DAYS,
  GARDU_POWER_RADIUS_M,
  GARDU_UNIT_COST,
  LAA_BUILD_KM_PER_DAY,
  LAA_COST_PER_KM_BASE,
  LAA_MIN_BUILD_DAYS,
  LAA_MIN_PROJECT_COST,
  LAA_STRUCTURE_FACTOR,
  LAA_STRUCTURE_TIME_FACTOR,
  SENSOR_BASE_COST,
  SENSOR_BUILD_DAYS,
  projectPaceOf,
  projectPaceTicks,
} from '../engine/balance';
import type { Difficulty, LaaStructureKind, ProjectPace, SpatialSensorKind } from '../engine/balance';
import type { Coord, GameState, Segment, TrackNode } from '../engine/types';
import { formatRupiah } from './format';

export interface LaaEstimateUi {
  readonly cost: number;
  readonly days: number;
  readonly totalTicks: number;
  readonly km: number;
  readonly structureFactor: number;
}

/** Cermin `daysToTicks` engine: tempo proyek aktif diselesaikan oleh `projectPaceTicks` (balance.ts). */
function daysToTicksUi(days: number, instantConstruction: boolean, projectPace?: ProjectPace): number {
  return projectPaceTicks(days, instantConstruction, projectPace);
}

export function estimateLaaUi(
  segment: Pick<Segment, 'lengthM' | 'structure'>,
  difficulty: Difficulty,
  instantConstruction: boolean,
  projectPace?: ProjectPace,
): LaaEstimateUi {
  const km = Math.max(0, segment.lengthM) / 1000;
  const structure = segment.structure as LaaStructureKind;
  const structureFactor = LAA_STRUCTURE_FACTOR[structure] ?? 1;
  const timeFactor = LAA_STRUCTURE_TIME_FACTOR[structure] ?? 1;
  const rawCost = LAA_COST_PER_KM_BASE * km * structureFactor;
  const cost = Math.max(
    LAA_MIN_PROJECT_COST,
    Math.round(rawCost * DIFFICULTY_BALANCE[difficulty].constructionMult),
  );
  const rawDays =
    (km / LAA_BUILD_KM_PER_DAY) * timeFactor * DIFFICULTY_BALANCE[difficulty].constructionTimeMult;
  const days = Math.max(LAA_MIN_BUILD_DAYS, rawDays);
  const totalTicks = daysToTicksUi(days, instantConstruction, projectPace);
  return { cost, days, totalTicks, km, structureFactor };
}

export function garduBuildCostUi(difficulty: Difficulty): number {
  return Math.round(GARDU_UNIT_COST * DIFFICULTY_BALANCE[difficulty].constructionMult);
}

export function garduBuildTicksUi(
  difficulty: Difficulty,
  instantConstruction: boolean,
  projectPace?: ProjectPace,
): number {
  return daysToTicksUi(
    GARDU_BUILD_DAYS * DIFFICULTY_BALANCE[difficulty].constructionTimeMult,
    instantConstruction,
    projectPace,
  );
}

export function sensorBuildCostUi(difficulty: Difficulty): number {
  return Math.round(SENSOR_BASE_COST * DIFFICULTY_BALANCE[difficulty].constructionMult);
}

export function sensorBuildTicksUi(
  difficulty: Difficulty,
  instantConstruction: boolean,
  projectPace?: ProjectPace,
): number {
  return daysToTicksUi(
    SENSOR_BUILD_DAYS * DIFFICULTY_BALANCE[difficulty].constructionTimeMult,
    instantConstruction,
    projectPace,
  );
}

export function electrificationRemovalCostUi(buildCost: number): number {
  return Math.round(Math.max(0, buildCost) * ELECTRIFICATION_REMOVE_COST_RATE);
}

/** Titik tengah kord segmen (from–to) untuk penempatan gardu di tengah segmen. */
export function segmentMidpointCoordUi(segment: Pick<Segment, 'from' | 'to'>): {
  readonly lng: number;
  readonly lat: number;
} {
  return {
    lng: (segment.from.lng + segment.to.lng) / 2,
    lat: (segment.from.lat + segment.to.lat) / 2,
  };
}

export const SENSOR_KIND_OPTIONS: ReadonlyArray<SpatialSensorKind> = [
  'floodAndLandslide',
  'flood',
  'landslide',
  'seismic',
  'wind',
];

// ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
// Cermin perencana gardu otomatis + kutipan `buildLaa` (harus setara engine)
// ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━

const UI_METERS_PER_DEG_LAT = 111_320;
const UI_DEG_TO_RAD = Math.PI / 180;

function uiMetersPerDegLon(latDeg: number): number {
  return UI_METERS_PER_DEG_LAT * Math.cos(latDeg * UI_DEG_TO_RAD);
}

/** Cermin `distanceMeters` engine (proyeksi ekuirektangular lokal). */
export function distanceMetersUi(a: Coord, b: Coord): number {
  const refLat = (a.lat + b.lat) / 2;
  const mPerLon = uiMetersPerDegLon(refLat);
  const dx = (b.lng - a.lng) * mPerLon;
  const dy = (b.lat - a.lat) * UI_METERS_PER_DEG_LAT;
  return Math.hypot(dx, dy);
}

function segmentGeometryPointsUi(segment: Pick<Segment, 'from' | 'to' | 'geometry'>): ReadonlyArray<Coord> {
  return segment.geometry && segment.geometry.length >= 2 ? segment.geometry : [segment.from, segment.to];
}

function polylineLengthUi(points: ReadonlyArray<Coord>): number {
  let total = 0;
  for (let i = 1; i < points.length; i += 1) {
    const a = points[i - 1];
    const b = points[i];
    if (a && b) total += distanceMetersUi(a, b);
  }
  return total;
}

/** Titik pada polyline sejauh `distanceM` dari titik pertama (cermin `pointAlongPolyline`). */
export function pointAlongPolylineUi(points: ReadonlyArray<Coord>, distanceM: number): Coord {
  if (points.length === 0) return { lng: 0, lat: 0 };
  const first = points[0] as Coord;
  if (points.length === 1 || distanceM <= 0) return first;
  let remaining = distanceM;
  for (let i = 0; i < points.length - 1; i += 1) {
    const a = points[i];
    const b = points[i + 1];
    if (!a || !b) continue;
    const leg = distanceMetersUi(a, b);
    if (leg <= 1e-9) continue;
    if (remaining <= leg || i === points.length - 2) {
      const t = Math.min(1, Math.max(0, remaining / leg));
      return { lng: a.lng + (b.lng - a.lng) * t, lat: a.lat + (b.lat - a.lat) * t };
    }
    remaining -= leg;
  }
  return points[points.length - 1] as Coord;
}

function splitGeometryAtHalfUi(points: ReadonlyArray<Coord>): {
  readonly coord: Coord;
  readonly firstLengthM: number;
  readonly secondLengthM: number;
} {
  const total = polylineLengthUi(points);
  const target = total * 0.5;
  let acc = 0;
  for (let i = 1; i < points.length; i += 1) {
    const a = points[i - 1] as Coord;
    const b = points[i] as Coord;
    const leg = distanceMetersUi(a, b);
    if (acc + leg >= target - 1e-9) {
      const t = leg > 1e-9 ? Math.max(0, Math.min(1, (target - acc) / leg)) : 0;
      const coord: Coord = {
        lng: a.lng + (b.lng - a.lng) * t,
        lat: a.lat + (b.lat - a.lat) * t,
      };
      const firstLengthM = acc + leg * t;
      return { coord, firstLengthM, secondLengthM: Math.max(0, total - firstLengthM) };
    }
    acc += leg;
  }
  return {
    coord: pointAlongPolylineUi(points, target),
    firstLengthM: target,
    secondLengthM: Math.max(0, total - target),
  };
}

export interface AutoGarduPlacementUi {
  readonly segmentId: string;
  readonly mode: 'node' | 'split';
  readonly nodeId: string | null;
  readonly coord: Coord;
  readonly ratio: number;
  readonly alongM: number;
}

export interface AutoGarduPlanUi {
  readonly placements: ReadonlyArray<AutoGarduPlacementUi>;
  readonly garduCount: number;
  readonly garduUnitCost: number;
  readonly garduCost: number;
  readonly laaCost: number;
  readonly totalLaaCost: number;
  readonly totalCost: number;
  readonly covered: boolean;
}

export interface InstallLaaQuoteUi {
  readonly segmentId: string;
  readonly laaCost: number;
  readonly laaDays: number;
  readonly laaTicks: number;
  readonly garduUnitCost: number;
  readonly garduCount: number;
  readonly garduCost: number;
  readonly totalCost: number;
  readonly autoPlaceGardu: boolean;
  readonly alreadyCovered: boolean;
  readonly coveringGarduId: string | null;
  readonly placements: ReadonlyArray<AutoGarduPlacementUi>;
}

interface VirtualSourceUi {
  readonly id: string;
  readonly nodeId: string;
  readonly coord: Coord;
}

interface SplitOverrideUi {
  readonly virtualNodeId: string;
  readonly coord: Coord;
  readonly firstLengthM: number;
  readonly secondLengthM: number;
}

interface DistanceLabelUi {
  readonly distanceM: number;
  readonly garduId: string;
}

function pickBetterUi(
  current: DistanceLabelUi | undefined,
  distanceM: number,
  garduId: string,
): DistanceLabelUi | null {
  if (!current) return { distanceM, garduId };
  if (distanceM < current.distanceM - 1e-9) return { distanceM, garduId };
  if (Math.abs(distanceM - current.distanceM) <= 1e-9 && garduId < current.garduId) {
    return { distanceM, garduId };
  }
  return null;
}

function collectVirtualSourcesUi(state: GameState): VirtualSourceUi[] {
  const nodeById = new Map<string, TrackNode>();
  for (const node of state.nodes) nodeById.set(node.id, node);
  const sources: VirtualSourceUi[] = [];
  const seen = new Set<string>();
  const add = (id: string | null | undefined, nodeId: string | null | undefined): void => {
    if (typeof id !== 'string' || id.length === 0) return;
    if (typeof nodeId !== 'string' || nodeId.length === 0) return;
    const node = nodeById.get(nodeId);
    if (!node) return;
    const key = `${id}|${nodeId}`;
    if (seen.has(key)) return;
    seen.add(key);
    sources.push({ id, nodeId, coord: node.coord });
  };
  for (const gardu of state.gardus) {
    if (gardu.status !== 'active' && gardu.status !== 'constructing') continue;
    add(gardu.id, gardu.nodeId);
  }
  for (const project of state.constructionProjects) {
    if (project.status !== 'queued' && project.status !== 'active') continue;
    const payload = project.payload;
    if (!payload || payload.kind !== 'gardu') continue;
    const gardu = state.gardus.find((candidate) => candidate.id === payload.garduId);
    add(payload.garduId, payload.nodeId ?? gardu?.nodeId ?? null);
  }
  return sources;
}

function hasVirtualLaaUi(state: GameState, segmentId: string, targetIds: ReadonlySet<string>): boolean {
  if (targetIds.has(segmentId)) return true;
  if (
    state.segLaa.some(
      (laa) => laa.segmentId === segmentId && (laa.status === 'active' || laa.status === 'constructing'),
    )
  ) {
    return true;
  }
  return state.constructionProjects.some(
    (project) =>
      (project.status === 'queued' || project.status === 'active') &&
      project.kind === 'laa' &&
      (project.targetId === segmentId ||
        (project.payload?.kind === 'laa' && project.payload.segmentId === segmentId)),
  );
}

function runDijkstraUi(
  state: GameState,
  targetIds: ReadonlySet<string>,
  sources: ReadonlyArray<VirtualSourceUi>,
  splits: ReadonlyMap<string, SplitOverrideUi>,
): Map<string, DistanceLabelUi> {
  const adjacency = new Map<string, Array<{ readonly to: string; readonly lengthM: number }>>();
  const addEdge = (from: string, to: string, lengthM: number): void => {
    const length = Math.max(0, lengthM);
    const forward = adjacency.get(from);
    if (forward) forward.push({ to, lengthM: length });
    else adjacency.set(from, [{ to, lengthM: length }]);
    const backward = adjacency.get(to);
    if (backward) backward.push({ to: from, lengthM: length });
    else adjacency.set(to, [{ to: from, lengthM: length }]);
  };
  for (const seg of state.segments) {
    if (seg.status !== 'active') continue;
    if (!hasVirtualLaaUi(state, seg.id, targetIds)) continue;
    const split = splits.get(seg.id);
    if (split) {
      addEdge(seg.fromNodeId, split.virtualNodeId, split.firstLengthM);
      addEdge(split.virtualNodeId, seg.toNodeId, split.secondLengthM);
    } else {
      addEdge(seg.fromNodeId, seg.toNodeId, Math.max(0, seg.lengthM));
    }
  }

  const dist = new Map<string, DistanceLabelUi>();
  for (const source of sources) {
    const better = pickBetterUi(dist.get(source.nodeId), 0, source.id);
    if (better) dist.set(source.nodeId, better);
  }
  const visited = new Set<string>();
  for (;;) {
    let currentId: string | null = null;
    let currentLabel: DistanceLabelUi | null = null;
    for (const [nodeId, label] of dist) {
      if (visited.has(nodeId)) continue;
      if (
        currentLabel === null ||
        label.distanceM < currentLabel.distanceM - 1e-9 ||
        (Math.abs(label.distanceM - currentLabel.distanceM) <= 1e-9 &&
          (currentId === null || nodeId < currentId))
      ) {
        currentId = nodeId;
        currentLabel = label;
      }
    }
    if (currentId === null || currentLabel === null) break;
    visited.add(currentId);
    const edges = adjacency.get(currentId) ?? [];
    for (const edge of edges) {
      if (visited.has(edge.to)) continue;
      const candidate = currentLabel.distanceM + edge.lengthM;
      const better = pickBetterUi(dist.get(edge.to), candidate, currentLabel.garduId);
      if (better) dist.set(edge.to, better);
    }
  }
  return dist;
}

function nearestForSegmentUi(
  segment: Pick<Segment, 'fromNodeId' | 'toNodeId'>,
  dist: ReadonlyMap<string, DistanceLabelUi>,
): DistanceLabelUi | null {
  const a = dist.get(segment.fromNodeId);
  const b = dist.get(segment.toNodeId);
  if (a && b) return pickBetterUi(a, b.distanceM, b.garduId) ?? a;
  return a ?? b ?? null;
}

function isCoveredUi(
  segment: Pick<Segment, 'fromNodeId' | 'toNodeId' | 'lengthM'>,
  dist: ReadonlyMap<string, DistanceLabelUi>,
): boolean {
  const nearest = nearestForSegmentUi(segment, dist);
  if (!nearest) return false;
  return nearest.distanceM + Math.max(0, segment.lengthM) <= GARDU_POWER_RADIUS_M + 1e-6;
}

function isStationOrDepotNodeUi(state: GameState, node: TrackNode): boolean {
  if (node.kind === 'station' || node.kind === 'depot') return true;
  if (node.stationId !== null || node.depotId !== null) return true;
  if (state.stations.some((station) => station.nodeId === node.id)) return true;
  return state.depots.some((depot) => depot.nodeId === node.id);
}

function activeDegreeUi(state: GameState, nodeId: string): number {
  let count = 0;
  for (const seg of state.segments) {
    if (seg.status !== 'active') continue;
    if (seg.fromNodeId === nodeId) count += 1;
    if (seg.toNodeId === nodeId) count += 1;
  }
  return count;
}

function tooCloseToSourcesUi(coord: Coord, sources: ReadonlyArray<VirtualSourceUi>): boolean {
  for (const source of sources) {
    if (distanceMetersUi(coord, source.coord) < AUTO_GARDU_MIN_DISTANCE_M - 1e-9) return true;
  }
  return false;
}

interface EndpointCandidateUi {
  readonly nodeId: string;
  readonly coord: Coord;
  readonly stationRank: number;
  readonly degree: number;
  readonly ratio: number;
}

function endpointCandidateUi(
  state: GameState,
  endpointNodeId: string,
  endpointCoord: Coord,
  ratio: number,
): EndpointCandidateUi {
  const node = state.nodes.find((candidate) => candidate.id === endpointNodeId);
  const coord = node ? node.coord : endpointCoord;
  const stationRank = node && isStationOrDepotNodeUi(state, node) ? 1 : 0;
  return {
    nodeId: endpointNodeId,
    coord,
    stationRank,
    degree: activeDegreeUi(state, endpointNodeId),
    ratio,
  };
}

function makeSplitPlacementUi(
  segment: Segment,
  sources: VirtualSourceUi[],
  splits: Map<string, SplitOverrideUi>,
  planIndex: number,
): AutoGarduPlacementUi {
  const geometry = segmentGeometryPointsUi(segment);
  const geomLength = polylineLengthUi(geometry);
  const ratio = 0.5;
  const alongM = geomLength * ratio;
  const half = splitGeometryAtHalfUi(geometry);
  const virtualNodeId = `__vsplit:${segment.id}`;
  splits.set(segment.id, {
    virtualNodeId,
    coord: half.coord,
    firstLengthM: half.firstLengthM,
    secondLengthM: half.secondLengthM,
  });
  sources.push({
    id: `__planned_split:${planIndex}:${segment.id}`,
    nodeId: virtualNodeId,
    coord: half.coord,
  });
  return {
    segmentId: segment.id,
    mode: 'split',
    nodeId: null,
    coord: half.coord,
    ratio,
    alongM,
  };
}

/** Cermin `planAutoGarduForSegments` engine. */
export function planAutoGarduForSegmentsUi(
  state: GameState,
  targetSegmentIds: ReadonlyArray<string>,
): AutoGarduPlanUi {
  const difficulty = state.meta.difficulty;
  const instant = state.sandbox.instantConstruction;
  const pace = projectPaceOf(state);
  const garduUnitCost = garduBuildCostUi(difficulty);
  const targetIds = new Set(targetSegmentIds);
  const validTargets: Segment[] = [];
  for (const id of targetSegmentIds) {
    const seg = state.segments.find((candidate) => candidate.id === id);
    if (seg && seg.status === 'active') validTargets.push(seg);
  }

  const sources = collectVirtualSourcesUi(state);
  const splits = new Map<string, SplitOverrideUi>();
  const placements: AutoGarduPlacementUi[] = [];
  let laaCost = 0;
  let totalLaaCost = 0;

  for (let i = 0; i < validTargets.length; i += 1) {
    const seg = validTargets[i];
    if (!seg) continue;
    const estimate = estimateLaaUi(seg, difficulty, instant, pace);
    if (i === 0) laaCost = estimate.cost;
    totalLaaCost += estimate.cost;

    const dist = runDijkstraUi(state, targetIds, sources, splits);
    if (isCoveredUi(seg, dist)) continue;

    const segLength = Math.max(0, seg.lengthM);
    if (segLength <= GARDU_POWER_RADIUS_M + 1e-6) {
      const geometry = segmentGeometryPointsUi(seg);
      const geomLength = polylineLengthUi(geometry);
      const candidates = [
        endpointCandidateUi(state, seg.fromNodeId, seg.from, 0),
        endpointCandidateUi(state, seg.toNodeId, seg.to, 1),
      ]
        .filter((candidate) => !tooCloseToSourcesUi(candidate.coord, sources))
        .sort((a, b) =>
          a.stationRank !== b.stationRank
            ? a.stationRank - b.stationRank
            : b.degree !== a.degree
              ? b.degree - a.degree
              : a.nodeId < b.nodeId
                ? -1
                : a.nodeId > b.nodeId
                  ? 1
                  : 0,
        );
      const chosen = candidates[0];
      if (chosen) {
        placements.push({
          segmentId: seg.id,
          mode: 'node',
          nodeId: chosen.nodeId,
          coord: chosen.coord,
          ratio: chosen.ratio,
          alongM: chosen.ratio * geomLength,
        });
        sources.push({
          id: `__planned_node:${placements.length}:${seg.id}`,
          nodeId: chosen.nodeId,
          coord: chosen.coord,
        });
        continue;
      }
    }
    placements.push(makeSplitPlacementUi(seg, sources, splits, placements.length));
  }

  const garduCount = placements.length;
  const garduCost = garduCount * garduUnitCost;
  return {
    placements,
    garduCount,
    garduUnitCost,
    garduCost,
    laaCost,
    totalLaaCost,
    totalCost: totalLaaCost + garduCost,
    covered: validTargets.length > 0 && placements.length === 0,
  };
}

/** Cermin `computeInstallLaaQuote` engine. */
export function computeInstallLaaQuoteUi(
  state: GameState,
  segmentId: string,
  options?: { readonly autoPlaceGardu?: boolean },
): InstallLaaQuoteUi {
  const autoPlaceGardu = options?.autoPlaceGardu === true;
  const difficulty = state.meta.difficulty;
  const instant = state.sandbox.instantConstruction;
  const pace = projectPaceOf(state);
  const segment = state.segments.find((candidate) => candidate.id === segmentId);
  const valid = segment !== undefined && segment.status === 'active';
  const garduUnitCost = garduBuildCostUi(difficulty);
  const plan = planAutoGarduForSegmentsUi(state, [segmentId]);
  const estimate = segment ? estimateLaaUi(segment, difficulty, instant, pace) : null;

  let alreadyCovered = false;
  let coveringGarduId: string | null = null;
  if (valid && segment) {
    const existingSources = collectVirtualSourcesUi(state);
    const dist = runDijkstraUi(state, new Set([segmentId]), existingSources, new Map());
    const nearest = nearestForSegmentUi(segment, dist);
    if (nearest && nearest.distanceM + Math.max(0, segment.lengthM) <= GARDU_POWER_RADIUS_M + 1e-6) {
      alreadyCovered = true;
      coveringGarduId = nearest.garduId;
    }
  }

  const placements = autoPlaceGardu && valid ? plan.placements : [];
  const garduCount = placements.length;
  const garduCost = garduCount * garduUnitCost;
  const laaCost = estimate ? estimate.cost : 0;
  return {
    segmentId,
    laaCost,
    laaDays: estimate ? estimate.days : 0,
    laaTicks: estimate ? estimate.totalTicks : 0,
    garduUnitCost,
    garduCount,
    garduCost,
    totalCost: laaCost + garduCost,
    autoPlaceGardu,
    alreadyCovered,
    coveringGarduId,
    placements,
  };
}

/** Teks pratinjau gardu otomatis untuk tombol Pasang LAA (default ON di seluruh UI). */
export function autoGarduPreviewTextUi(quote: InstallLaaQuoteUi): string | null {
  if (!quote.autoPlaceGardu) return null;
  if (quote.alreadyCovered) {
    return `sudah terjangkau Gardu ${quote.coveringGarduId ?? '-'} — tanpa gardu baru`;
  }
  if (quote.garduCount <= 0) return null;
  return `Pasang LAA ${formatRupiah(quote.laaCost)} + ${quote.garduCount} Gardu Otomatis ${formatRupiah(quote.garduCost)} = Total ${formatRupiah(quote.totalCost)}`;
}

/** Label ringkas lokasi gardu otomatis (node / tengah segmen). */
export function autoGarduPlacementTextUi(quote: InstallLaaQuoteUi): string | null {
  if (!quote.autoPlaceGardu || quote.placements.length === 0) return null;
  const placement = quote.placements[0];
  if (!placement) return null;
  if (placement.mode === 'split') return 'Gardu otomatis di tengah segmen (+ pemecahan segmen)';
  return `Gardu otomatis di node ${placement.nodeId ?? '-'}`;
}
