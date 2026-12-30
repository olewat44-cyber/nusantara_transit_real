/**
 * graph.ts — Graf rel turunan (adjacency, komponen, konektivitas) — murni.
 *
 * Adjacency TIDAK pernah diserialisasi; selalu dihitung ulang dari nodes + segments
 * saat load / perubahan jaringan.
 */

import type { Depot, Segment, Station, Switch, TrackNode } from '../types';

export interface GraphComponent {
  readonly nodeIds: ReadonlyArray<string>;
  readonly segmentIds: ReadonlyArray<string>;
  readonly stationIds: ReadonlyArray<string>;
  readonly depotIds: ReadonlyArray<string>;
}

export interface GraphIndex {
  readonly nodesById: ReadonlyMap<string, TrackNode>;
  readonly segmentsById: ReadonlyMap<string, Segment>;
  readonly incidentSegments: ReadonlyMap<string, ReadonlyArray<string>>;
}

/** Segmen yang dianggap bagian dari jaringan operasional/konstruksi. */
function isLiveSegment(segment: Segment): boolean {
  return segment.status === 'active' || segment.status === 'constructing';
}

export function buildGraphIndex(
  nodes: ReadonlyArray<TrackNode>,
  segments: ReadonlyArray<Segment>,
): GraphIndex {
  const nodesById = new Map<string, TrackNode>();
  for (const node of nodes) nodesById.set(node.id, node);
  const segmentsById = new Map<string, Segment>();
  const incident = new Map<string, string[]>();
  for (const seg of segments) {
    segmentsById.set(seg.id, seg);
    if (!isLiveSegment(seg)) continue;
    for (const nodeId of [seg.fromNodeId, seg.toNodeId]) {
      const list = incident.get(nodeId);
      if (list) list.push(seg.id);
      else incident.set(nodeId, [seg.id]);
    }
  }
  return { nodesById, segmentsById, incidentSegments: incident };
}

/** Cari semua komponen terhubung dari graf (node + segmen hidup). */
export function findComponents(
  nodes: ReadonlyArray<TrackNode>,
  segments: ReadonlyArray<Segment>,
): ReadonlyArray<GraphComponent> {
  const index = buildGraphIndex(nodes, segments);
  const visitedNodes = new Set<string>();
  const visitedSegments = new Set<string>();
  const components: GraphComponent[] = [];

  for (const start of nodes) {
    if (visitedNodes.has(start.id)) continue;
    const nodeIds: string[] = [];
    const segmentIds: string[] = [];
    const stationIds: string[] = [];
    const depotIds: string[] = [];
    const queue: string[] = [start.id];
    visitedNodes.add(start.id);
    while (queue.length > 0) {
      const nodeId = queue.shift() as string;
      nodeIds.push(nodeId);
      const node = index.nodesById.get(nodeId);
      if (node) {
        if (node.stationId && !stationIds.includes(node.stationId)) stationIds.push(node.stationId);
        if (node.depotId && !depotIds.includes(node.depotId)) depotIds.push(node.depotId);
      }
      for (const segId of index.incidentSegments.get(nodeId) ?? []) {
        if (!visitedSegments.has(segId)) {
          visitedSegments.add(segId);
          segmentIds.push(segId);
        }
        const seg = index.segmentsById.get(segId);
        if (!seg) continue;
        const other = seg.fromNodeId === nodeId ? seg.toNodeId : seg.fromNodeId;
        if (index.nodesById.has(other) && !visitedNodes.has(other)) {
          visitedNodes.add(other);
          queue.push(other);
        }
      }
    }
    components.push({ nodeIds, segmentIds, stationIds, depotIds });
  }

  // Segmen hidup yang node ujungnya tidak ada (state rusak) tetap dihitung komponennya sendiri.
  for (const seg of segments) {
    if (!isLiveSegment(seg) || visitedSegments.has(seg.id)) continue;
    visitedSegments.add(seg.id);
    components.push({ nodeIds: [], segmentIds: [seg.id], stationIds: [], depotIds: [] });
  }

  return components;
}

export interface ConnectivityResult {
  readonly segments: ReadonlyArray<Segment>;
  readonly stations: ReadonlyArray<Station>;
}

/**
 * Hitung ulang index turunan:
 *  - segment.connectedToStation: komponen segmen memuat minimal satu node stasiun.
 *  - station.connectedTrackCount: jumlah ujung segmen aktif/konstruksi yang menempel.
 */
export function recomputeSegmentConnectivity(
  nodes: ReadonlyArray<TrackNode>,
  segments: ReadonlyArray<Segment>,
  stations: ReadonlyArray<Station>,
): ConnectivityResult {
  const index = buildGraphIndex(nodes, segments);
  const stationNodeIds = new Set<string>();
  for (const node of nodes) {
    if (node.stationId !== null || node.kind === 'station') stationNodeIds.add(node.id);
  }

  // Komponen yang memuat node stasiun.
  const connectedNodes = new Set<string>();
  const visited = new Set<string>();
  for (const nodeId of stationNodeIds) {
    if (visited.has(nodeId) || !index.nodesById.has(nodeId)) continue;
    const queue: string[] = [nodeId];
    visited.add(nodeId);
    while (queue.length > 0) {
      const current = queue.shift() as string;
      connectedNodes.add(current);
      for (const segId of index.incidentSegments.get(current) ?? []) {
        const seg = index.segmentsById.get(segId);
        if (!seg) continue;
        const other = seg.fromNodeId === current ? seg.toNodeId : seg.fromNodeId;
        if (index.nodesById.has(other) && !visited.has(other)) {
          visited.add(other);
          queue.push(other);
        }
      }
    }
  }

  const nextSegments = segments.map((seg) => {
    const connected = isLiveSegment(seg) && connectedNodes.has(seg.fromNodeId) && connectedNodes.has(seg.toNodeId);
    return seg.connectedToStation === connected ? seg : { ...seg, connectedToStation: connected };
  });

  const attachmentCount = new Map<string, number>();
  for (const seg of segments) {
    if (!isLiveSegment(seg)) continue;
    attachmentCount.set(seg.fromNodeId, (attachmentCount.get(seg.fromNodeId) ?? 0) + 1);
    attachmentCount.set(seg.toNodeId, (attachmentCount.get(seg.toNodeId) ?? 0) + 1);
  }
  const nextStations = stations.map((station) => {
    const count = station.nodeId ? (attachmentCount.get(station.nodeId) ?? 0) : 0;
    return station.connectedTrackCount === count ? station : { ...station, connectedTrackCount: count };
  });

  return { segments: nextSegments, stations: nextStations };
}

/** BFS ketersambungan antar-node memakai segmen aktif & usable (opsional tanpa satu segmen). */
export function bfsReachable(
  nodes: ReadonlyArray<TrackNode>,
  segments: ReadonlyArray<Segment>,
  startNodeId: string,
  excludeSegmentId?: string,
): Set<string> {
  const nodeIds = new Set(nodes.map((node) => node.id));
  const adjacency = new Map<string, string[]>();
  for (const seg of segments) {
    if (seg.status !== 'active' || !seg.usable) continue;
    if (excludeSegmentId !== undefined && seg.id === excludeSegmentId) continue;
    if (!nodeIds.has(seg.fromNodeId) || !nodeIds.has(seg.toNodeId)) continue;
    const a = adjacency.get(seg.fromNodeId);
    if (a) a.push(seg.toNodeId);
    else adjacency.set(seg.fromNodeId, [seg.toNodeId]);
    const b = adjacency.get(seg.toNodeId);
    if (b) b.push(seg.fromNodeId);
    else adjacency.set(seg.toNodeId, [seg.fromNodeId]);
  }
  const reached = new Set<string>();
  if (!nodeIds.has(startNodeId)) return reached;
  const queue: string[] = [startNodeId];
  reached.add(startNodeId);
  while (queue.length > 0) {
    const current = queue.shift() as string;
    for (const next of adjacency.get(current) ?? []) {
      if (!reached.has(next)) {
        reached.add(next);
        queue.push(next);
      }
    }
  }
  return reached;
}

/** Apakah masih ada jalur alternatif from → to tanpa segmen `excludeSegmentId`. */
export function hasAlternativePath(
  nodes: ReadonlyArray<TrackNode>,
  segments: ReadonlyArray<Segment>,
  fromNodeId: string,
  toNodeId: string,
  excludeSegmentId: string,
): boolean {
  return bfsReachable(nodes, segments, fromNodeId, excludeSegmentId).has(toNodeId);
}

export function getTotalDepotSlots(depots: ReadonlyArray<Depot>): number {
  let total = 0;
  for (const depot of depots) {
    if (depot.status === 'active' || depot.status === 'constructing') total += depot.slots;
  }
  return total;
}

/** Apakah stasiun terhubung (transitif lewat segmen aktif) ke minimal satu depo. */
export function isStationConnectedToDepot(
  nodes: ReadonlyArray<TrackNode>,
  segments: ReadonlyArray<Segment>,
  station: Pick<Station, 'nodeId'>,
  depots: ReadonlyArray<Depot>,
): boolean {
  if (!station.nodeId) return false;
  const depotNodeIds = new Set<string>();
  for (const node of nodes) {
    if (node.depotId !== null || node.kind === 'depot') depotNodeIds.add(node.id);
  }
  for (const depot of depots) {
    if (depot.nodeId) depotNodeIds.add(depot.nodeId);
  }
  if (depotNodeIds.size === 0) return false;
  const reached = bfsReachable(nodes, segments, station.nodeId);
  for (const id of reached) {
    if (depotNodeIds.has(id)) return true;
  }
  return false;
}

/** Segmen aktif/konstruksi yang menempel pada node tertentu. */
export function incidentSegmentsOf(
  nodeId: string,
  segments: ReadonlyArray<Segment>,
  excludeSegmentIds?: ReadonlyArray<string>,
): ReadonlyArray<Segment> {
  return segments.filter((seg) => {
    if (!isLiveSegment(seg)) return false;
    if (excludeSegmentIds && excludeSegmentIds.includes(seg.id)) return false;
    return seg.fromNodeId === nodeId || seg.toNodeId === nodeId;
  });
}

/** Bersihkan node junction/buffer yatim (tanpa segmen & bukan node stasiun/depo). */
export function pruneOrphanNodes(
  nodes: ReadonlyArray<TrackNode>,
  segments: ReadonlyArray<Segment>,
  removedNodeIds: ReadonlyArray<string>,
): ReadonlyArray<TrackNode> {
  const removed = new Set(removedNodeIds);
  const used = new Set<string>();
  for (const seg of segments) {
    if (!isLiveSegment(seg)) continue;
    used.add(seg.fromNodeId);
    used.add(seg.toNodeId);
  }
  return nodes.filter((node) => {
    if (!removed.has(node.id)) return true;
    if (node.kind === 'station' || node.kind === 'depot') return true;
    if (node.stationId !== null || node.depotId !== null) return true;
    return used.has(node.id);
  });
}

/** Buang switch yang node-nya sudah tidak ada / tidak lagi junction. */
export function pruneOrphanSwitches(
  switches: ReadonlyArray<Switch>,
  nodes: ReadonlyArray<TrackNode>,
): ReadonlyArray<Switch> {
  const nodeIds = new Set(nodes.map((node) => node.id));
  return switches.filter((sw) => nodeIds.has(sw.nodeId));
}
