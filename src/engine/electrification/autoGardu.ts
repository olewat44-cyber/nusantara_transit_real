/**
 * electrification/autoGardu.ts — Perencana gardu otomatis saat memasang LAA.
 *
 * Murni & deterministik. Meniru formula daya `power.ts` lewat Dijkstra multi-sumber virtual:
 * - Sumber virtual: gardu `active`/`constructing` + proyek gardu `queued`/`active`.
 * - Edge virtual: segmen `active` dengan LAA `active`/`constructing`, proyek LAA `queued`/`active`,
 *   atau segmen target (yang akan dipasangi LAA).
 * - Target sudah tercakup bila `min(dist(from), dist(to)) + lengthM <= 12.000 m`.
 *
 * Penempatan bila belum tercakup:
 * - Panjang ≤ 12 km: gardu di node ujung (utamakan non-stasiun/non-depo, lalu derajat lebih
 *   tinggi, lalu ID ascending); bila semua kandidat terlalu dekat (< 100 m) dengan sumber/
 *   penempatan lain → fallback split di tengah.
 * - Panjang > 12 km: satu gardu di tengah (`ratio 0.5`) + split menjadi dua pecahan ≤ 10 km.
 */

import { AUTO_GARDU_MIN_DISTANCE_M, GARDU_POWER_RADIUS_M } from '../balance';
import { projectPaceOf } from '../defaults';
import { distanceMeters, polylineLength } from '../network/geometry';
import { segmentGeometryPoints, sliceSegmentGeometryAt } from '../network/splitSegment';
import { pointAlongPolyline } from '../network/validation';
import type { Coord, GameState, Segment, TrackNode } from '../types';
import { estimateLaa, garduBuildCost } from './cost';

export interface AutoGarduPlacement {
  readonly segmentId: string;
  readonly mode: 'node' | 'split';
  readonly nodeId: string | null;
  readonly coord: Coord;
  /** 0 = ujung `from`, 1 = ujung `to`, 0.5 = titik tengah (split). */
  readonly ratio: number;
  readonly alongM: number;
}

export interface AutoGarduPlan {
  readonly placements: ReadonlyArray<AutoGarduPlacement>;
  readonly garduCount: number;
  readonly garduUnitCost: number;
  readonly garduCost: number;
  /** Estimasi biaya LAA target pertama. */
  readonly laaCost: number;
  /** Jumlah estimasi biaya LAA seluruh target. */
  readonly totalLaaCost: number;
  readonly totalCost: number;
  /** `true` bila semua target sudah tercakup sumber virtual tanpa perlu gardu baru. */
  readonly covered: boolean;
}

export interface InstallLaaQuote {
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
  readonly placements: ReadonlyArray<AutoGarduPlacement>;
}

interface VirtualSource {
  readonly id: string;
  readonly nodeId: string;
  readonly coord: Coord;
}

interface SplitOverride {
  readonly virtualNodeId: string;
  readonly coord: Coord;
  readonly firstLengthM: number;
  readonly secondLengthM: number;
}

interface DistanceLabel {
  readonly distanceM: number;
  readonly garduId: string;
}

function pickBetter(
  current: DistanceLabel | undefined,
  distanceM: number,
  garduId: string,
): DistanceLabel | null {
  if (!current) return { distanceM, garduId };
  if (distanceM < current.distanceM - 1e-9) return { distanceM, garduId };
  if (Math.abs(distanceM - current.distanceM) <= 1e-9 && garduId < current.garduId) {
    return { distanceM, garduId };
  }
  return null;
}

/**
 * Sumber gardu virtual: gardu aktif/konstruksi + proyek gardu queued/active (termasuk yang
 * belum selesai). Hanya node yang ada di `state.nodes` (sinkron dengan `computeLaaPower`).
 */
function collectVirtualSources(state: GameState): VirtualSource[] {
  const nodeById = new Map<string, TrackNode>();
  for (const node of state.nodes) nodeById.set(node.id, node);
  const sources: VirtualSource[] = [];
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

function hasVirtualLaa(state: GameState, segmentId: string, targetIds: ReadonlySet<string>): boolean {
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

function runDijkstra(
  state: GameState,
  targetIds: ReadonlySet<string>,
  sources: ReadonlyArray<VirtualSource>,
  splits: ReadonlyMap<string, SplitOverride>,
): Map<string, DistanceLabel> {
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
    if (!hasVirtualLaa(state, seg.id, targetIds)) continue;
    const split = splits.get(seg.id);
    if (split) {
      addEdge(seg.fromNodeId, split.virtualNodeId, split.firstLengthM);
      addEdge(split.virtualNodeId, seg.toNodeId, split.secondLengthM);
    } else {
      addEdge(seg.fromNodeId, seg.toNodeId, Math.max(0, seg.lengthM));
    }
  }

  const dist = new Map<string, DistanceLabel>();
  for (const source of sources) {
    const better = pickBetter(dist.get(source.nodeId), 0, source.id);
    if (better) dist.set(source.nodeId, better);
  }
  const visited = new Set<string>();
  for (;;) {
    let currentId: string | null = null;
    let currentLabel: DistanceLabel | null = null;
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
      const better = pickBetter(dist.get(edge.to), candidate, currentLabel.garduId);
      if (better) dist.set(edge.to, better);
    }
  }
  return dist;
}

function nearestForSegment(
  segment: Pick<Segment, 'fromNodeId' | 'toNodeId'>,
  dist: ReadonlyMap<string, DistanceLabel>,
): DistanceLabel | null {
  const a = dist.get(segment.fromNodeId);
  const b = dist.get(segment.toNodeId);
  if (a && b) return pickBetter(a, b.distanceM, b.garduId) ?? a;
  return a ?? b ?? null;
}

function isCovered(
  segment: Pick<Segment, 'fromNodeId' | 'toNodeId' | 'lengthM'>,
  dist: ReadonlyMap<string, DistanceLabel>,
): boolean {
  const nearest = nearestForSegment(segment, dist);
  if (!nearest) return false;
  return nearest.distanceM + Math.max(0, segment.lengthM) <= GARDU_POWER_RADIUS_M + 1e-6;
}

function isStationOrDepotNode(state: GameState, node: TrackNode): boolean {
  if (node.kind === 'station' || node.kind === 'depot') return true;
  if (node.stationId !== null || node.depotId !== null) return true;
  if (state.stations.some((station) => station.nodeId === node.id)) return true;
  return state.depots.some((depot) => depot.nodeId === node.id);
}

function activeDegree(state: GameState, nodeId: string): number {
  let count = 0;
  for (const seg of state.segments) {
    if (seg.status !== 'active') continue;
    if (seg.fromNodeId === nodeId) count += 1;
    if (seg.toNodeId === nodeId) count += 1;
  }
  return count;
}

function tooCloseToSources(coord: Coord, sources: ReadonlyArray<VirtualSource>): boolean {
  for (const source of sources) {
    if (distanceMeters(coord, source.coord) < AUTO_GARDU_MIN_DISTANCE_M - 1e-9) return true;
  }
  return false;
}

interface EndpointCandidate {
  readonly nodeId: string;
  readonly coord: Coord;
  readonly stationRank: number;
  readonly degree: number;
  readonly ratio: number;
}

function makeSplitPlacement(
  state: GameState,
  segment: Segment,
  sources: VirtualSource[],
  splits: Map<string, SplitOverride>,
  planIndex: number,
): AutoGarduPlacement {
  const geometry = segmentGeometryPoints(segment);
  const geomLength = polylineLength(geometry);
  const ratio = 0.5;
  const alongM = geomLength * ratio;
  const slice = sliceSegmentGeometryAt(geometry, alongM);
  const coord = slice ? slice.splitPoint : pointAlongPolyline(geometry, alongM);
  const firstLengthM = slice ? polylineLength(slice.first) : Math.max(0, segment.lengthM * ratio);
  const secondLengthM = slice
    ? polylineLength(slice.second)
    : Math.max(0, segment.lengthM - firstLengthM);
  const virtualNodeId = `__vsplit:${segment.id}`;
  splits.set(segment.id, { virtualNodeId, coord, firstLengthM, secondLengthM });
  sources.push({
    id: `__planned_split:${planIndex}:${segment.id}`,
    nodeId: virtualNodeId,
    coord,
  });
  void state;
  return {
    segmentId: segment.id,
    mode: 'split',
    nodeId: null,
    coord,
    ratio,
    alongM,
  };
}

function endpointCandidate(
  state: GameState,
  endpointNodeId: string,
  endpointCoord: Coord,
  ratio: number,
): EndpointCandidate {
  const node = state.nodes.find((candidate) => candidate.id === endpointNodeId);
  const coord = node ? node.coord : endpointCoord;
  const stationRank = node && isStationOrDepotNode(state, node) ? 1 : 0;
  return {
    nodeId: endpointNodeId,
    coord,
    stationRank,
    degree: activeDegree(state, endpointNodeId),
    ratio,
  };
}

/**
 * Rencana penempatan gardu otomatis untuk daftar segmen target (dalam urutan diberikan).
 * Penempatan sebelumnya diperlakukan sebagai sumber virtual untuk target berikutnya.
 */
export function planAutoGarduForSegments(
  state: GameState,
  targetSegmentIds: ReadonlyArray<string>,
): AutoGarduPlan {
  const difficulty = state.meta.difficulty;
  const instant = state.sandbox.instantConstruction;
  const pace = projectPaceOf(state);
  const garduUnitCost = garduBuildCost(difficulty);
  const targetIds = new Set(targetSegmentIds);
  const validTargets: Segment[] = [];
  for (const id of targetSegmentIds) {
    const seg = state.segments.find((candidate) => candidate.id === id);
    if (seg && seg.status === 'active') validTargets.push(seg);
  }

  const sources = collectVirtualSources(state);
  const splits = new Map<string, SplitOverride>();
  const placements: AutoGarduPlacement[] = [];
  let laaCost = 0;
  let totalLaaCost = 0;

  for (let i = 0; i < validTargets.length; i += 1) {
    const seg = validTargets[i];
    if (!seg) continue;
    const est = estimateLaa(seg, difficulty, instant, pace);
    if (i === 0) laaCost = est.cost;
    totalLaaCost += est.cost;

    const dist = runDijkstra(state, targetIds, sources, splits);
    if (isCovered(seg, dist)) continue;

    const segLength = Math.max(0, seg.lengthM);
    if (segLength <= GARDU_POWER_RADIUS_M + 1e-6) {
      const geometry = segmentGeometryPoints(seg);
      const geomLength = polylineLength(geometry);
      const candidates = [
        endpointCandidate(state, seg.fromNodeId, seg.from, 0),
        endpointCandidate(state, seg.toNodeId, seg.to, 1),
      ]
        .filter((candidate) => !tooCloseToSources(candidate.coord, sources))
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
    // Panjang > 12 km, atau semua kandidat ujung terlalu dekat sumber/penempatan lain.
    placements.push(makeSplitPlacement(state, seg, sources, splits, placements.length));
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

/**
 * Kutipan pemasangan LAA satu segmen (dipakai UI & handler `buildLaa`).
 * `autoPlaceGardu` default `false` di level fungsi (UI selalu mengirim pilihan pengguna).
 */
export function computeInstallLaaQuote(
  state: GameState,
  segmentId: string,
  options?: { readonly autoPlaceGardu?: boolean },
): InstallLaaQuote {
  const autoPlaceGardu = options?.autoPlaceGardu === true;
  const difficulty = state.meta.difficulty;
  const instant = state.sandbox.instantConstruction;
  const pace = projectPaceOf(state);
  const segment = state.segments.find((candidate) => candidate.id === segmentId);
  const valid = segment !== undefined && segment.status === 'active';
  const garduUnitCost = garduBuildCost(difficulty);
  const plan = planAutoGarduForSegments(state, [segmentId]);
  const est = segment
    ? estimateLaa(segment, difficulty, instant, pace)
    : { cost: 0, days: 0, totalTicks: 0, km: 0, structureFactor: 1 };

  let alreadyCovered = false;
  let coveringGarduId: string | null = null;
  if (valid && segment) {
    const existingSources = collectVirtualSources(state);
    const dist = runDijkstra(state, new Set([segmentId]), existingSources, new Map());
    const nearest = nearestForSegment(segment, dist);
    if (
      nearest &&
      nearest.distanceM + Math.max(0, segment.lengthM) <= GARDU_POWER_RADIUS_M + 1e-6
    ) {
      alreadyCovered = true;
      coveringGarduId = nearest.garduId;
    }
  }

  const placements = autoPlaceGardu && valid ? plan.placements : [];
  const garduCount = placements.length;
  const garduCost = garduCount * garduUnitCost;
  const laaCost = segment ? est.cost : 0;
  return {
    segmentId,
    laaCost,
    laaDays: segment ? est.days : 0,
    laaTicks: segment ? est.totalTicks : 0,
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
