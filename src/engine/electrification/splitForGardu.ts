/**
 * electrification/splitForGardu.ts — Penempatan gardu (node atau tengah segmen)
 * dan pembungkus tipis pemecahan segmen untuk gardu manual.
 *
 * Logika pemecahan segmen bersama kini di `network/splitSegment.ts`; modul ini
 * mempertahankan API lama (`resolveGarduPlacement`, `splitSegmentForGardu`) dan
 * mengekspor ulang helper penamaan/tipe split.
 */

import { GARDU_SNAP_RADIUS_M } from '../balance';
import {
  createIdSeq,
  findNodeSnap,
  findSegmentSnap,
  pointAlongPolyline,
  polylineLength,
  projectPointOnPolyline,
  segmentGeometryPoints,
  splitSegmentAt,
} from '../network';
import type { SegmentSplitPatch } from '../network';
import type { Coord, GameState, Segment } from '../types';

export {
  GARDU_RADIUS_M,
  nextGarduName,
  nextSensorFragmentName,
  sensorBaseName,
} from '../network/splitSegment';
export type {
  ApplySegmentSplitResult,
  SegmentSplitPatch,
  SplitSegmentOptions,
} from '../network/splitSegment';

export type GarduPlacementResult =
  | {
      readonly ok: true;
      readonly nodeId: string;
      readonly coord: Coord;
      readonly split: { readonly segmentId: string; readonly alongM: number } | null;
    }
  | { readonly ok: false; readonly error: string; readonly code: 'not-found' | 'invalid-state' | 'validation-failed' };

function fail(
  error: string,
  code: 'not-found' | 'invalid-state' | 'validation-failed',
): GarduPlacementResult {
  return { ok: false, error, code };
}

function hasPendingGarduAtNode(state: GameState, nodeId: string): boolean {
  return state.constructionProjects.some(
    (project) =>
      (project.status === 'queued' || project.status === 'active') &&
      project.payload?.kind === 'gardu' &&
      project.payload.nodeId === nodeId,
  );
}

function garduAtNode(state: GameState, nodeId: string): boolean {
  return state.gardus.some(
    (gardu) => (gardu.status === 'active' || gardu.status === 'constructing') && gardu.nodeId === nodeId,
  );
}

/** Segmen yang tidak boleh dipecah karena masih ada proyek LAA/upgrade berjalan. */
function segmentLockedForSplit(state: GameState, segment: Segment): string | null {
  if (segment.upgrade !== null) return 'Segmen sedang di-upgrade; tidak dapat dipecah untuk gardu.';
  if (state.segLaa.some((laa) => laa.segmentId === segment.id && laa.status === 'constructing')) {
    return 'Segmen masih memiliki proyek LAA berjalan; selesaikan terlebih dahulu.';
  }
  if (
    state.constructionProjects.some(
      (project) =>
        (project.status === 'queued' || project.status === 'active') &&
        project.kind === 'laa' &&
        project.targetId === segment.id,
    )
  ) {
    return 'Segmen masih memiliki proyek LAA berjalan; selesaikan terlebih dahulu.';
  }
  return null;
}

export interface ResolveGarduRequest {
  readonly coord: Coord;
  readonly nodeId?: string | null;
  readonly segmentId?: string | null;
  readonly alongM?: number;
}

/** Tentukan lokasi gardu: node eksplisit/snap node, atau segmen aktif (dipecah bila di interior). */
export function resolveGarduPlacement(state: GameState, request: ResolveGarduRequest): GarduPlacementResult {
  let split: { segmentId: string; alongM: number } | null = null;

  const placeAtNode = (id: string): GarduPlacementResult => {
    const node = state.nodes.find((n) => n.id === id);
    if (!node) return fail('Node rel tidak ditemukan.', 'not-found');
    if (garduAtNode(state, node.id) || hasPendingGarduAtNode(state, node.id)) {
      return fail('Node ini sudah memiliki gardu atau proyek gardu.', 'invalid-state');
    }
    return { ok: true, nodeId: node.id, coord: node.coord, split: null };
  };

  const placeOnSegment = (seg: Segment, alongRaw: number): GarduPlacementResult => {
    if (seg.status !== 'active') return fail('Segmen rel tidak aktif.', 'invalid-state');
    const geometry = segmentGeometryPoints(seg);
    const geomLength = polylineLength(geometry);
    const alongM = Math.max(0, Math.min(geomLength, alongRaw));
    const edgeEpsilon = 1;
    if (alongM <= edgeEpsilon) return placeAtNode(seg.fromNodeId);
    if (alongM >= geomLength - edgeEpsilon) return placeAtNode(seg.toNodeId);
    const locked = segmentLockedForSplit(state, seg);
    if (locked) return fail(locked, 'invalid-state');
    const coord = pointAlongPolyline(geometry, alongM);
    split = { segmentId: seg.id, alongM };
    return { ok: true, nodeId: '', coord, split };
  };

  if (typeof request.nodeId === 'string' && request.nodeId.length > 0) {
    return placeAtNode(request.nodeId);
  }
  if (typeof request.segmentId === 'string' && request.segmentId.length > 0) {
    const seg = state.segments.find((s) => s.id === request.segmentId);
    if (!seg) return fail('Segmen rel tidak ditemukan.', 'not-found');
    const geometry = segmentGeometryPoints(seg);
    const geomLength = polylineLength(geometry);
    const proj = projectPointOnPolyline(request.coord, geometry);
    const alongM =
      typeof request.alongM === 'number' && Number.isFinite(request.alongM)
        ? Math.max(0, Math.min(geomLength, request.alongM))
        : proj.alongM;
    return placeOnSegment(seg, alongM);
  }

  const nodeSnap = findNodeSnap(request.coord, state.nodes, GARDU_SNAP_RADIUS_M);
  if (nodeSnap) return placeAtNode(nodeSnap.nodeId);

  const segSnap = findSegmentSnap(request.coord, state.segments, GARDU_SNAP_RADIUS_M);
  if (segSnap) {
    const seg = state.segments.find((s) => s.id === segSnap.segmentId);
    if (seg) return placeOnSegment(seg, segSnap.alongM);
  }
  // Radius snap sudah diperiksa findNodeSnap/findSegmentSnap di atas.
  return fail(
    `Gardu harus ditempatkan pada node rel atau segmen aktif dalam radius ${GARDU_SNAP_RADIUS_M} m.`,
    'validation-failed',
  );
}

/**
 * Pembungkus kompatibilitas: pecah segmen tertentu di `alongM` untuk penempatan gardu
 * (node junction baru). Mengembalikan patch murni atau null bila segmen tak dapat dipecah.
 */
export function splitSegmentForGardu(
  state: GameState,
  segmentId: string,
  alongM: number,
  coord: Coord,
  seq = createIdSeq(state.nextEntitySeq),
): SegmentSplitPatch | null {
  return splitSegmentAt(state, segmentId, alongM, { seq, coord, nodeKind: 'junction' });
}
