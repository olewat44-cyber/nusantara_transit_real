/**
 * corridor.ts — Penelusuran koridor rel murni (melewati gardu inline degree 2)
 * dan kalkulator biaya upgrade koridor single → double.
 *
 * Tidak ada field persisten baru di GameState: seluruh koridor diturunkan dari graf
 * `nodes` + `segments` + `gardus`, sehingga langsung bekerja untuk save lama (schema 5).
 */

import type {
  ConstructionProject,
  CorridorAnchor,
  CorridorInfo,
  Coord,
  GameState,
  Segment,
} from '../types';
import { daysToTicks, estimateUpgradeTrack } from './cost';
import { distanceMeters } from './geometry';
import { hasAlternativePath } from './graph';
import { segmentGeometryPoints } from './splitSegment';
import type { Difficulty, ProjectPace } from '../balance';

// `segmentGeometryPoints` didefinisikan di `splitSegment.ts` dan diekspor ulang oleh `network/index.ts`.

/** Proyek upgradeTrack (tunggal atau koridor) yang mencakup segmen ini? */
export function projectCoversSegment(project: ConstructionProject, segmentId: string): boolean {
  if (project.kind !== 'upgradeTrack') return false;
  const payload = project.payload;
  if (!payload || payload.kind !== 'upgradeTrack') return false;
  if (payload.segmentId === segmentId) return true;
  const targets = payload.targets;
  if (!targets) return false;
  return targets.some((target) => target.segmentId === segmentId);
}

/** Node gardu inline (pass-through): bukan stasiun/depo, tepat 2 segmen aktif, ada gardu. */
export function isInlineGarduNode(state: GameState, nodeId: string): boolean {
  const node = state.nodes.find((candidate) => candidate.id === nodeId);
  if (!node) return false;
  if (node.kind === 'station' || node.kind === 'depot' || node.kind === 'buffer') return false;
  if (node.stationId !== null || node.depotId !== null) return false;
  if (state.stations.some((station) => station.nodeId === nodeId)) return false;
  if (state.depots.some((depot) => depot.nodeId === nodeId)) return false;
  if (state.gardus.every((gardu) => gardu.nodeId !== nodeId || gardu.status === 'removed')) return false;
  const degree = state.segments.filter(
    (seg) => seg.status === 'active' && (seg.fromNodeId === nodeId || seg.toNodeId === nodeId),
  ).length;
  return degree === 2;
}

function anchorOf(state: GameState, nodeId: string): CorridorAnchor {
  const station = state.stations.find(
    (candidate) =>
      candidate.nodeId === nodeId ||
      state.nodes.some((node) => node.id === nodeId && node.stationId === candidate.id),
  );
  if (station) {
    return {
      nodeId,
      kind: 'station',
      name: station.name,
      label: station.name.trim().length > 0 ? station.name : 'Stasiun',
    };
  }
  const depot = state.depots.find(
    (candidate) =>
      candidate.nodeId === nodeId ||
      state.nodes.some((node) => node.id === nodeId && node.depotId === candidate.id),
  );
  if (depot) {
    return {
      nodeId,
      kind: 'depot',
      name: depot.name,
      label: depot.name.trim().length > 0 ? depot.name : 'Depo',
    };
  }
  const node = state.nodes.find((candidate) => candidate.id === nodeId);
  const degree = state.segments.filter(
    (seg) => seg.status === 'active' && (seg.fromNodeId === nodeId || seg.toNodeId === nodeId),
  ).length;
  if (!node) return { nodeId, kind: 'unknown', name: null, label: 'Titik Tidak Dikenal' };
  if (node.kind === 'buffer' || degree <= 1) {
    return { nodeId, kind: 'buffer', name: null, label: 'Ujung Buntu' };
  }
  return { nodeId, kind: 'junction', name: null, label: 'Simpang' };
}

/** Cari segmen aktif lain yang terhubung ke node (selain segmen saat ini). */
function otherActiveSegmentAt(state: GameState, nodeId: string, excludeSegmentId: string): Segment | null {
  const candidates = state.segments
    .filter(
      (seg) =>
        seg.status === 'active' &&
        seg.id !== excludeSegmentId &&
        (seg.fromNodeId === nodeId || seg.toNodeId === nodeId),
    )
    .slice()
    .sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  return candidates[0] ?? null;
}

function oppositeNode(segment: Segment, nodeId: string): string {
  return segment.fromNodeId === nodeId ? segment.toNodeId : segment.fromNodeId;
}

/**
 * Telusuri koridor dari satu segmen: berjalan ke kedua ujung melewati node gardu inline
 * (degree 2, anti-siklus) sampai berhenti di stasiun, depo, ujung buntu, atau simpang nyata.
 */
export function findCorridorFromSegment(state: GameState, segmentId: string): CorridorInfo | null {
  const seed = state.segments.find((seg) => seg.id === segmentId);
  if (!seed || seed.status === 'removed') return null;

  const inlineGarduIds: string[] = [];
  const visitedSegments = new Set<string>([seed.id]);
  const collectGarduAt = (nodeId: string): void => {
    for (const gardu of state.gardus) {
      if (gardu.nodeId === nodeId && gardu.status !== 'removed' && !inlineGarduIds.includes(gardu.id)) {
        inlineGarduIds.push(gardu.id);
      }
    }
  };

  const walk = (startNodeId: string): { ids: string[]; anchorNodeId: string } => {
    const discovered: string[] = [];
    let currentNodeId = startNodeId;
    let currentSegment = seed;
    // Batas aman iterasi (anti-siklus & anti-data korup).
    for (let step = 0; step < state.segments.length + 2; step += 1) {
      if (!isInlineGarduNode(state, currentNodeId)) break;
      const next = otherActiveSegmentAt(state, currentNodeId, currentSegment.id);
      if (!next) break;
      if (visitedSegments.has(next.id)) break;
      visitedSegments.add(next.id);
      collectGarduAt(currentNodeId);
      discovered.push(next.id);
      currentSegment = next;
      currentNodeId = oppositeNode(next, currentNodeId);
    }
    return { ids: discovered, anchorNodeId: currentNodeId };
  };

  const forward = walk(seed.toNodeId);
  const backward = walk(seed.fromNodeId);
  const segmentIds = [...backward.ids.slice().reverse(), seed.id, ...forward.ids];
  const startNodeId = backward.anchorNodeId;
  const endNodeId = forward.anchorNodeId;
  // Jika siklus melingkar (start == end pada node yang sama), tetap aman: label simpang.
  const anchorStart = anchorOf(state, startNodeId);
  const anchorEnd = anchorOf(state, endNodeId);

  const segments = segmentIds
    .map((id) => state.segments.find((seg) => seg.id === id))
    .filter((seg): seg is Segment => seg !== undefined);
  const upgradingCount = segments.filter(
    (seg) =>
      seg.upgrade !== null ||
      state.constructionProjects.some(
        (project) =>
          (project.status === 'queued' || project.status === 'active') &&
          projectCoversSegment(project, seg.id),
      ),
  ).length;
  const constructingCount = segments.filter((seg) => seg.status === 'constructing').length;
  const doubleCount = segments.filter((seg) => seg.status === 'active' && seg.tracks === 2).length;
  const singleSegmentIds = segments
    .filter(
      (seg) =>
        seg.status === 'active' &&
        seg.tracks === 1 &&
        seg.upgrade === null &&
        !state.constructionProjects.some(
          (project) =>
            (project.status === 'queued' || project.status === 'active') &&
            projectCoversSegment(project, seg.id),
        ),
    )
    .map((seg) => seg.id);
  const totalLengthM = segments.reduce((sum, seg) => sum + Math.max(0, seg.lengthM), 0);

  return {
    seedSegmentId: seed.id,
    segmentIds,
    segmentCount: segmentIds.length,
    anchorStart,
    anchorEnd,
    label: `${anchorStart.label} ↔ ${anchorEnd.label}`,
    inlineGarduIds,
    inlineGarduCount: inlineGarduIds.length,
    totalLengthM,
    singleSegmentIds,
    singleCount: singleSegmentIds.length,
    doubleCount,
    upgradingCount,
    constructingCount,
  };
}

export interface CorridorUpgradeEstimate {
  readonly baseCost: number;
  readonly laaAdjustment: number;
  readonly totalCost: number;
  readonly daysOpen: number;
  readonly daysClosed: number;
  readonly totalUpgradeLengthM: number;
  readonly closeTrackAllowed: boolean;
}

/** Estimasi biaya & waktu upgrade seluruh segmen single dalam koridor (kalkulator bersama). */
export function estimateUpgradeCorridor(
  state: GameState,
  corridor: CorridorInfo,
): CorridorUpgradeEstimate {
  const difficulty: Difficulty = state.meta.difficulty;
  let baseCost = 0;
  let laaAdjustment = 0;
  let totalCost = 0;
  let daysOpen = 0;
  let daysClosed = 0;
  let totalUpgradeLengthM = 0;
  let closeTrackAllowed = corridor.singleSegmentIds.length > 0;
  for (const segmentId of corridor.singleSegmentIds) {
    const segment = state.segments.find((seg) => seg.id === segmentId);
    if (!segment) continue;
    const openEst = estimateUpgradeTrack({
      segment,
      difficulty,
      instantConstruction: false,
      closeTrack: false,
    });
    const closedEst = estimateUpgradeTrack({
      segment,
      difficulty,
      instantConstruction: false,
      closeTrack: true,
    });
    totalCost += openEst.cost;
    laaAdjustment += openEst.laaAdjustment;
    baseCost += Math.max(0, openEst.cost - openEst.laaAdjustment);
    daysOpen += openEst.days;
    daysClosed += closedEst.days;
    totalUpgradeLengthM += Math.max(0, segment.lengthM);
    if (closeTrackAllowed) {
      const alternative = hasAlternativePath(
        state.nodes,
        state.segments,
        segment.fromNodeId,
        segment.toNodeId,
        segment.id,
      );
      if (!alternative) closeTrackAllowed = false;
    }
  }
  return {
    baseCost,
    laaAdjustment,
    totalCost,
    daysOpen,
    daysClosed,
    totalUpgradeLengthM,
    closeTrackAllowed,
  };
}

/** Tick proyek koridor berdasarkan total panjang (bukan paralel 4× cepat). */
export function corridorUpgradeTicks(
  estimate: CorridorUpgradeEstimate,
  closeTrack: boolean,
  instantConstruction: boolean,
  projectPace?: ProjectPace,
): number {
  const days = closeTrack ? estimate.daysClosed : estimate.daysOpen;
  return daysToTicks(days, instantConstruction, projectPace);
}

function pointAtArcOnGeometry(points: ReadonlyArray<Coord>, arcM: number): Coord {
  if (points.length === 0) return { lng: 0, lat: 0 };
  if (points.length === 1) return points[0] as Coord;
  let remaining = Math.max(0, arcM);
  for (let i = 1; i < points.length; i += 1) {
    const a = points[i - 1] as Coord;
    const b = points[i] as Coord;
    const segLen = distanceMeters(a, b);
    if (remaining <= segLen || i === points.length - 1) {
      const t = segLen > 1e-9 ? Math.max(0, Math.min(1, remaining / segLen)) : 0;
      return { lng: a.lng + (b.lng - a.lng) * t, lat: a.lat + (b.lat - a.lat) * t };
    }
    remaining -= segLen;
  }
  return points[points.length - 1] as Coord;
}

/** Titik tengah koridor (berdasarkan total panjang) untuk progress bar tunggal di peta. */
export function corridorAnchorPoint(state: GameState, corridor: CorridorInfo): Coord | null {
  const segments = corridor.segmentIds
    .map((id) => state.segments.find((seg) => seg.id === id))
    .filter((seg): seg is Segment => seg !== undefined && seg.status === 'active');
  if (segments.length === 0) return null;
  const total = segments.reduce((sum, seg) => sum + Math.max(0, seg.lengthM), 0);
  let remaining = total / 2;
  let previousEnd: Coord | null = null;
  for (const segment of segments) {
    const baseGeometry = segmentGeometryPoints(segment);
    let geometry: ReadonlyArray<Coord> = baseGeometry;
    if (previousEnd && baseGeometry.length >= 2) {
      const first = baseGeometry[0] as Coord;
      const last = baseGeometry[baseGeometry.length - 1] as Coord;
      if (distanceMeters(last, previousEnd) < distanceMeters(first, previousEnd)) {
        geometry = [...baseGeometry].reverse();
      }
    }
    const segmentLength = Math.max(0, segment.lengthM);
    if (remaining <= segmentLength + 1e-6) {
      return pointAtArcOnGeometry(geometry, remaining);
    }
    remaining -= segmentLength;
    previousEnd = geometry[geometry.length - 1] ?? null;
  }
  const lastSegment = segments[segments.length - 1] as Segment;
  const lastGeometry = segmentGeometryPoints(lastSegment);
  return lastGeometry[lastGeometry.length - 1] ?? lastSegment.to;
}
