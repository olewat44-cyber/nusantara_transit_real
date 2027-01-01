/**
 * services/pathfinding.ts — Dijkstra deterministik di atas graf rel aktif (Tahap 4B2).
 *
 * Murni & deterministik: tanpa DOM/acak/waktu. Hanya melewati segmen `status === 'active'`
 * dan `usable !== false`. Tie-break: total jarak terpendek, lalu urutan `segmentId` leksikografis.
 */

import type { GameState, Segment, ServicePassedStation, ServiceRouteSegment } from '../types';

export type RouteStep = ServiceRouteSegment;

export interface RailRoute {
  readonly ok: boolean;
  readonly error: string | null;
  readonly nodeIds: ReadonlyArray<string>;
  readonly segments: ReadonlyArray<RouteStep>;
  readonly lengthM: number;
  readonly hasNonElectrifiedSegments: boolean;
  readonly nonElectrifiedSegmentIds: ReadonlyArray<string>;
}

function failRoute(error: string): RailRoute {
  return {
    ok: false,
    error,
    nodeIds: [],
    segments: [],
    lengthM: 0,
    hasNonElectrifiedSegments: false,
    nonElectrifiedSegmentIds: [],
  };
}

function segmentLength(seg: Segment): number {
  if (Number.isFinite(seg.lengthM) && seg.lengthM > 0) return seg.lengthM;
  const geo = seg.geometry && seg.geometry.length >= 2 ? seg.geometry : [seg.from, seg.to];
  let total = 0;
  for (let i = 1; i < geo.length; i += 1) {
    const a = geo[i - 1];
    const b = geo[i];
    if (!a || !b) continue;
    const refLat = (a.lat + b.lat) / 2;
    const dx = (b.lng - a.lng) * 111_320 * Math.cos((refLat * Math.PI) / 180);
    const dy = (b.lat - a.lat) * 111_320;
    total += Math.hypot(dx, dy);
  }
  return total;
}

export function stationNodeId(state: GameState, stationId: string): string | null {
  const station = state.stations.find((s) => s.id === stationId);
  return station?.nodeId ?? null;
}

export function depotNodeId(state: GameState, depotId: string): string | null {
  const depot = state.depots.find((d) => d.id === depotId);
  return depot?.nodeId ?? null;
}

interface Edge {
  readonly to: string;
  readonly segmentId: string;
  readonly dir: 'fwd' | 'bwd';
  readonly weight: number;
}

function activeSegments(state: GameState): ReadonlyArray<Segment> {
  return state.segments.filter(
    (seg) => seg.status === 'active' && seg.usable !== false && segmentLength(seg) > 0,
  );
}

export function electrifiedSegmentIds(state: GameState): ReadonlySet<string> {
  const set = new Set<string>();
  for (const laa of state.segLaa) {
    if (laa.status === 'active') set.add(laa.segmentId);
  }
  return set;
}

/** Rute terpendek antar dua node rel (Dijkstra deterministik). */
export function findRailRouteByNodes(
  state: GameState,
  fromNodeId: string,
  toNodeId: string,
): RailRoute {
  const nodeIds = new Set(state.nodes.map((n) => n.id));
  if (!nodeIds.has(fromNodeId) || !nodeIds.has(toNodeId)) {
    return failRoute('Node rel tidak ditemukan.');
  }
  if (fromNodeId === toNodeId) {
    return {
      ok: true,
      error: null,
      nodeIds: [fromNodeId],
      segments: [],
      lengthM: 0,
      hasNonElectrifiedSegments: false,
      nonElectrifiedSegmentIds: [],
    };
  }
  const adjacency = new Map<string, Edge[]>();
  const segsById = new Map<string, Segment>();
  for (const seg of activeSegments(state)) {
    segsById.set(seg.id, seg);
    // 4B3-FIX8: tie-breaker kapasitas — jalur ganda sedikit lebih disukai daripada jalur
    // tunggal yang panjangnya sebanding (tidak memaksa memutar jauh).
    const baseLength = segmentLength(seg);
    const w = seg.tracks >= 2 ? baseLength : baseLength * 1.01;
    const add = (from: string, to: string, dir: 'fwd' | 'bwd'): void => {
      const list = adjacency.get(from);
      const edge: Edge = { to, segmentId: seg.id, dir, weight: w };
      if (list) list.push(edge);
      else adjacency.set(from, [edge]);
    };
    add(seg.fromNodeId, seg.toNodeId, 'fwd');
    add(seg.toNodeId, seg.fromNodeId, 'bwd');
  }
  for (const list of adjacency.values()) {
    list.sort((a, b) =>
      a.segmentId < b.segmentId ? -1 : a.segmentId > b.segmentId ? 1 : a.weight - b.weight,
    );
  }

  interface Best {
    readonly dist: number;
    readonly key: string;
    readonly prev: string | null;
    readonly segId: string | null;
    readonly dir: 'fwd' | 'bwd';
    readonly done: boolean;
  }
  const best = new Map<string, Best>();
  best.set(fromNodeId, { dist: 0, key: '', prev: null, segId: null, dir: 'fwd', done: false });

  const compare = (a: Best, b: Best): number => {
    if (a.dist !== b.dist) return a.dist - b.dist;
    if (a.key === b.key) return 0;
    return a.key < b.key ? -1 : 1;
  };

  let current: string | null = fromNodeId;
  while (current !== null) {
    const curBest = best.get(current);
    if (!curBest) break;
    if (curBest.done) break;
    best.set(current, { ...curBest, done: true });
    if (current === toNodeId) break;
    for (const edge of adjacency.get(current) ?? []) {
      const nextDist = curBest.dist + edge.weight;
      const nextKey = curBest.key === '' ? edge.segmentId : `${curBest.key}>${edge.segmentId}`;
      const existing = best.get(edge.to);
      if (
        !existing ||
        (!existing.done &&
          (nextDist < existing.dist || (nextDist === existing.dist && nextKey < existing.key)))
      ) {
        best.set(edge.to, {
          dist: nextDist,
          key: nextKey,
          prev: current,
          segId: edge.segmentId,
          dir: edge.dir,
          done: false,
        });
      }
    }
    // Pilih node berikutnya dengan (dist, key) terkecil yang belum final.
    let pick: { id: string; best: Best } | null = null;
    for (const [id, entry] of best) {
      if (entry.done) continue;
      if (pick === null || compare(entry, pick.best) < 0) pick = { id, best: entry };
    }
    current = pick ? pick.id : null;
  }

  const target = best.get(toNodeId);
  if (!target || !target.done) {
    return failRoute('Depo tidak terhubung dengan jaringan jalur ke stasiun tujuan.');
  }

  const steps: Array<{ nodeId: string; segId: string; dir: 'fwd' | 'bwd' }> = [];
  let cursor: string | null = toNodeId;
  while (cursor !== null) {
    const entry = best.get(cursor);
    if (!entry || entry.segId === null || entry.prev === null) break;
    steps.push({ nodeId: cursor, segId: entry.segId, dir: entry.dir });
    cursor = entry.prev;
  }
  steps.reverse();

  const electrified = electrifiedSegmentIds(state);
  const missing: string[] = [];
  const segments: RouteStep[] = [];
  let arc = 0;
  const pathNodes: string[] = [fromNodeId];
  for (const step of steps) {
    const seg = segsById.get(step.segId);
    if (!seg) continue;
    const len = segmentLength(seg);
    segments.push({ segmentId: step.segId, dir: step.dir, startArcM: arc, endArcM: arc + len });
    arc += len;
    pathNodes.push(step.nodeId);
    if (!electrified.has(step.segId) && !missing.includes(step.segId)) missing.push(step.segId);
  }
  return {
    ok: true,
    error: null,
    nodeIds: pathNodes,
    segments,
    lengthM: arc,
    hasNonElectrifiedSegments: missing.length > 0,
    nonElectrifiedSegmentIds: missing,
  };
}

/** Rute terpendek antar dua stasiun. */
export function findRouteBetweenStations(
  state: GameState,
  fromStationId: string,
  toStationId: string,
): RailRoute {
  const from = stationNodeId(state, fromStationId);
  const to = stationNodeId(state, toStationId);
  if (!from || !to) return failRoute('Stasiun tidak ditemukan atau belum tersambung ke rel.');
  return findRailRouteByNodes(state, from, to);
}

/** Rute dari node depo ke node stasiun. */
export function findDepotToStationRoute(
  state: GameState,
  depotId: string,
  stationId: string,
): RailRoute {
  const from = depotNodeId(state, depotId);
  const to = stationNodeId(state, stationId);
  if (!from) return failRoute('Depo tidak terhubung dengan jaringan jalur ke stasiun tujuan.');
  if (!to) return failRoute('Stasiun tujuan tidak ditemukan atau belum tersambung ke rel.');
  return findRailRouteByNodes(state, from, to);
}

/** Rute antar dua depo (skenario penjemputan gerbong lintas depo). */
export function findDepotToDepotRoute(
  state: GameState,
  fromDepotId: string,
  toDepotId: string,
): RailRoute {
  const from = depotNodeId(state, fromDepotId);
  const to = depotNodeId(state, toDepotId);
  if (!from || !to) return failRoute('Depo tidak terhubung dengan jaringan jalur ke stasiun tujuan.');
  return findRailRouteByNodes(state, from, to);
}

export interface MultiStopRouteOptions {
  readonly stopMode: 'all_passed' | 'manual';
  readonly requireElectrified?: boolean;
}

export interface MultiStopRoute {
  readonly ok: boolean;
  readonly error: string | null;
  readonly segments: ReadonlyArray<RouteStep>;
  readonly lengthM: number;
  readonly passedStations: ReadonlyArray<ServicePassedStation>;
  readonly hasNonElectrifiedSegments: boolean;
  readonly nonElectrifiedSegmentIds: ReadonlyArray<string>;
}

/** Sambungkan berurutan `stopStationIds[0] → ... → [k-1]` menjadi satu rute multi-stop. */
export function findMultiStopRoute(
  state: GameState,
  stopStationIds: ReadonlyArray<string>,
  options: MultiStopRouteOptions,
): MultiStopRoute {
  if (stopStationIds.length < 2) {
    return {
      ok: false,
      error: 'Minimal 2 stasiun pemberhentian diperlukan.',
      segments: [],
      lengthM: 0,
      passedStations: [],
      hasNonElectrifiedSegments: false,
      nonElectrifiedSegmentIds: [],
    };
  }
  const nodeToStation = new Map<string, string>();
  for (const station of state.stations) {
    if (station.nodeId) nodeToStation.set(station.nodeId, station.id);
  }
  const segments: RouteStep[] = [];
  const passed: string[] = [];
  const missing: string[] = [];
  const stopSet = new Set(stopStationIds);
  let arc = 0;
  for (let i = 0; i < stopStationIds.length - 1; i += 1) {
    const fromId = stopStationIds[i];
    const toId = stopStationIds[i + 1];
    if (!fromId || !toId) continue;
    const leg = findRouteBetweenStations(state, fromId, toId);
    if (!leg.ok) {
      return {
        ok: false,
        error: leg.error ?? 'Rute antar stasiun tidak tersambung.',
        segments: [],
        lengthM: 0,
        passedStations: [],
        hasNonElectrifiedSegments: false,
        nonElectrifiedSegmentIds: [],
      };
    }
    if (options.requireElectrified === true && leg.hasNonElectrifiedSegments) {
      for (const id of leg.nonElectrifiedSegmentIds) {
        if (!missing.includes(id)) missing.push(id);
      }
    }
    for (const step of leg.segments) {
      const len = step.endArcM - step.startArcM;
      segments.push({
        segmentId: step.segmentId,
        dir: step.dir,
        startArcM: arc,
        endArcM: arc + len,
      });
      arc += len;
    }
    for (const nodeId of leg.nodeIds) {
      const stationId = nodeToStation.get(nodeId);
      if (!stationId) continue;
      if (passed.length === 0 || passed[passed.length - 1] !== stationId) passed.push(stationId);
    }
  }
  const passedStations: ServicePassedStation[] = passed.map((stationId) => ({
    stationId,
    isStop: options.stopMode === 'all_passed' ? true : stopSet.has(stationId),
  }));
  // Pastikan origin & terminus berhenti pada mode manual.
  if (options.stopMode === 'manual') {
    for (const id of stopStationIds) {
      const entry = passedStations.find((p) => p.stationId === id);
      if (entry && !entry.isStop) {
        const idx = passedStations.indexOf(entry);
        passedStations[idx] = { stationId: id, isStop: true };
      }
    }
  }
  if (options.requireElectrified === true && missing.length > 0) {
    return {
      ok: false,
      error: 'Sebagian jalur KRL belum memiliki LAA. Pasang LAA terlebih dahulu.',
      segments,
      lengthM: arc,
      passedStations,
      hasNonElectrifiedSegments: true,
      nonElectrifiedSegmentIds: missing,
    };
  }
  return {
    ok: true,
    error: null,
    segments,
    lengthM: arc,
    passedStations,
    hasNonElectrifiedSegments: false,
    nonElectrifiedSegmentIds: [],
  };
}

/** Posisi (arcM) stasiun sepanjang daftar segmen rute berurutan. */
export function pathStopsFromRoute(
  state: GameState,
  segments: ReadonlyArray<RouteStep>,
  stopMode: 'all_passed' | 'manual',
  manualStopIds: ReadonlyArray<string>,
): { readonly stops: ReadonlyArray<ServicePathStopResult>; readonly lengthM: number } {
  const nodeToStation = new Map<string, string>();
  for (const station of state.stations) {
    if (station.nodeId) nodeToStation.set(station.nodeId, station.id);
  }
  const segById = new Map(state.segments.map((s) => [s.id, s]));
  const manualSet = new Set(manualStopIds);
  const stops: ServicePathStopResult[] = [];
  const visited = new Set<string>();
  for (const step of segments) {
    const seg = segById.get(step.segmentId);
    if (!seg) continue;
    const arrivalNode = step.dir === 'fwd' ? seg.toNodeId : seg.fromNodeId;
    const stationId = nodeToStation.get(arrivalNode);
    if (stationId && !visited.has(`${stationId}@${step.endArcM}`)) {
      visited.add(`${stationId}@${step.endArcM}`);
      stops.push({
        stationId,
        arcM: step.endArcM,
        isStop: stopMode === 'all_passed' ? true : manualSet.has(stationId),
      });
    }
  }
  const lengthM = segments.length > 0 ? (segments[segments.length - 1]?.endArcM ?? 0) : 0;
  return { stops, lengthM };
}

export interface ServicePathStopResult {
  readonly stationId: string;
  readonly arcM: number;
  readonly isStop: boolean;
}
