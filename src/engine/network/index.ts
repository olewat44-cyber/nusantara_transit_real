/**
 * network/index.ts — API publik modul jaringan rel (geometri, biaya, probe, validasi, graf)
 * serta materialisasi payload proyek rel & penerapan penyelesaiannya.
 */

export * from './geometry';
export * from './cost';
export * from './probe';
export * from './validation';
export * from './chain';
export * from './graph';
export * from './corridor';
export * from './ids';
export * from './splitSegment';

import { DEFAULT_TRACK_SPEED_CLASS_KMH } from '../balance';
import { projectPaceOf } from '../defaults';
import type {
  ConstructionProject,
  GameState,
  RegionData,
  SegLaa,
  Segment,
  Switch,
  SwitchKind,
  TerrainShare,
  TrackNode,
  TrackProjectPayload,
} from '../types';
import { switchCost } from './cost';
import { createRegionProbe } from './probe';
import { validateTrackPlan } from './validation';
import type { TrackGeometryPlan, TrackPlanRequest } from './validation';
import { validateTrackChain } from './chain';
import type { TrackChainPlan, TrackChainRequest } from '../types';
import { alignFilletEndpoints, projectPointOnSegment, recomputeFilletGeometry } from './geometry';
import { allocId, createIdSeq } from './ids';
import type { IdSeq } from './ids';

/**
 * Pratinjau rencana rel dari GameState + RegionData (dipakai UI; validasi sama persis
 * dengan yang dijalankan Engine saat Command buildTrack dieksekusi).
 */
export function previewTrackPlan(
  state: GameState,
  regionData: RegionData | null,
  request: TrackPlanRequest,
  options?: { readonly checkFunds?: boolean },
): TrackGeometryPlan {
  return validateTrackPlan(request, {
    nodes: state.nodes,
    segments: state.segments,
    stations: state.stations,
    probe: createRegionProbe(regionData),
    difficulty: state.meta.difficulty,
    instantConstruction: state.sandbox.instantConstruction,
    projectPace: projectPaceOf(state),
    cash: state.cash,
    unlimitedMoney: state.meta.mode === 'Sandbox' && state.sandbox.unlimitedMoney,
    checkFunds: options?.checkFunds ?? true,
  });
}

/**
 * Pratinjau rantai rel multi-titik (validasi sama persis dengan command buildTrackChain).
 */
export function previewTrackChain(
  state: GameState,
  regionData: RegionData | null,
  request: TrackChainRequest,
  options?: { readonly checkFunds?: boolean },
): TrackChainPlan {
  return validateTrackChain(request, {
    nodes: state.nodes,
    segments: state.segments,
    stations: state.stations,
    probe: createRegionProbe(regionData),
    difficulty: state.meta.difficulty,
    instantConstruction: state.sandbox.instantConstruction,
    projectPace: projectPaceOf(state),
    cash: state.cash,
    unlimitedMoney: state.meta.mode === 'Sandbox' && state.sandbox.unlimitedMoney,
    checkFunds: options?.checkFunds ?? true,
  });
}

/**
 * Ubah rencana rel tervalidasi menjadi payload proyek yang dapat diserialisasi.
 * Node baru (buffer untuk ujung bebas, junction untuk snap segmen) dialokasikan sekarang
 * agar ID deterministik dan tersimpan di state.
 */
export function materializeTrackPayload(plan: TrackGeometryPlan, seq: IdSeq): TrackProjectPayload {
  const { preview, startSnap, endSnap, switchKinds } = plan;
  const newNodes: TrackNode[] = [];
  const splits: Array<{ nodeId: string; segmentId: string; alongM: number; coord: { lng: number; lat: number } }> = [];
  const newSwitches: Array<{ kind: SwitchKind; nodeId: string }> = [];

  const resolveEnd = (
    snap: typeof startSnap,
  ): string => {
    if (snap.kind === 'node') return snap.nodeId;
    const nodeId = allocId(seq, 'node');
    newNodes.push({
      id: nodeId,
      coord: snap.coord,
      kind: snap.kind === 'segment' ? 'junction' : 'buffer',
      stationId: null,
      depotId: null,
    });
    if (snap.kind === 'segment') {
      splits.push({
        nodeId,
        segmentId: snap.segmentId,
        alongM: snap.alongM,
        coord: snap.coord,
      });
    }
    return nodeId;
  };

  const fromNodeId = resolveEnd(startSnap);
  const toNodeId = resolveEnd(endSnap);

  if (startSnap.kind === 'segment') {
    newSwitches.push({ kind: switchKinds[0] ?? 'single', nodeId: fromNodeId });
  }
  if (endSnap.kind === 'segment') {
    newSwitches.push({
      kind: switchKinds[startSnap.kind === 'segment' ? 1 : 0] ?? 'single',
      nodeId: toNodeId,
    });
  }

  return {
    kind: 'track',
    from: preview.from,
    to: preview.to,
    tracks: preview.tracks,
    structure: preview.structure,
    speedClassKmh: DEFAULT_TRACK_SPEED_CLASS_KMH,
    speedLimitKmh: preview.speedLimitKmh,
    lengthM: preview.lengthM,
    terrainMix: preview.terrainMix,
    electrified: plan.electrified,
    startSnap,
    endSnap,
    fromNodeId,
    toNodeId,
    newNodes,
    splits,
    newSwitches,
    geometry: preview.geometry,
    curveRadiusM: preview.curveRadiusM,
  };
}

function scaleTerrainMix(mix: ReadonlyArray<TerrainShare>, ratio: number): ReadonlyArray<TerrainShare> {
  const scaled: TerrainShare[] = [];
  for (const share of mix) {
    const lengthM = share.lengthM * ratio;
    if (lengthM > 0) scaled.push({ terrain: share.terrain, lengthM });
  }
  return scaled;
}

export interface TrackCompletionPatch {
  readonly nodes: ReadonlyArray<TrackNode>;
  readonly segments: ReadonlyArray<Segment>;
  readonly switches: ReadonlyArray<Switch>;
  /** LAA hasil replikasi ke potongan segmen yang dipecah (referensi sama bila tak berubah). */
  readonly segLaa: ReadonlyArray<SegLaa>;
  readonly networkVersion: number;
  readonly nextEntitySeq: number;
}

/**
 * Terapkan penyelesaian proyek rel: tambah node baru, pecah segmen yang di-snap,
 * tambah segmen aktif + wesel, naikkan networkVersion.
 */
export function applyTrackCompletion(
  state: GameState,
  project: ConstructionProject,
  tick: number,
): TrackCompletionPatch {
  const payload = project.payload;
  if (!payload || payload.kind !== 'track') {
    return {
      nodes: state.nodes,
      segments: state.segments,
      switches: state.switches,
      segLaa: state.segLaa,
      networkVersion: state.networkVersion,
      nextEntitySeq: state.nextEntitySeq,
    };
  }
  const seq = createIdSeq(state.nextEntitySeq);
  let nodes: TrackNode[] = [...state.nodes, ...payload.newNodes];
  let segments: Segment[] = [...state.segments];
  const switches: Switch[] = [...state.switches];
  let segLaa: SegLaa[] | null = null;

  // 1. Pemecahan segmen pada snap interior (segmen asli mempertahankan ID untuk potongan pertama).
  const splitSegmentIds = new Map<string, string[]>();
  for (const split of payload.splits) {
    const index = segments.findIndex((seg) => seg.id === split.segmentId);
    if (index < 0) continue;
    const seg = segments[index];
    if (!seg) continue;
    const t = Math.max(0.001, Math.min(0.999, split.alongM / Math.max(seg.lengthM, 1)));
    const firstLength = Math.min(seg.lengthM, Math.max(0, split.alongM));
    const secondLength = Math.max(0, seg.lengthM - firstLength);
    const firstCost = Math.round(seg.buildCost * t);
    const secondId = allocId(seq, 'seg');
    const first: Segment = {
      ...seg,
      toNodeId: split.nodeId,
      to: split.coord,
      lengthM: firstLength,
      buildCost: firstCost,
      terrainMix: scaleTerrainMix(seg.terrainMix, t),
      upgrade: null,
    };
    const second: Segment = {
      ...seg,
      id: secondId,
      fromNodeId: split.nodeId,
      from: split.coord,
      lengthM: secondLength,
      buildCost: Math.max(0, seg.buildCost - firstCost),
      terrainMix: scaleTerrainMix(seg.terrainMix, 1 - t),
      upgrade: null,
    };
    segments.splice(index, 1, first, second);
    // Replikasi LAA aktif ke potongan kedua agar segmen ber-LAA tidak kehilangan daya
    // (dan blok 350 m) setelah pemecahan oleh proyek rel baru.
    const existingLaa = state.segLaa.find(
      (laa) => laa.segmentId === split.segmentId && laa.status === 'active',
    );
    if (existingLaa) {
      segLaa ??= [...state.segLaa];
      if (!segLaa.some((laa) => laa.segmentId === secondId && laa.status !== 'removed')) {
        segLaa.push({
          ...existingLaa,
          id: allocId(seq, 'laa'),
          segmentId: secondId,
          constructionProjectId: null,
          powered: false,
          distanceToGarduM: null,
          poweredByGarduId: null,
          buildCost: Math.round((existingLaa.buildCost ?? 0) * (1 - t)),
        });
      }
    }
    const list = splitSegmentIds.get(split.nodeId);
    if (list) list.push(secondId);
    else splitSegmentIds.set(split.nodeId, [secondId]);
  }

  // 2. Segmen baru.
  const newSegmentId = allocId(seq, 'seg');
  const newSegment: Segment = {
    id: newSegmentId,
    fromNodeId: payload.fromNodeId,
    toNodeId: payload.toNodeId,
    from: payload.from,
    to: payload.to,
    tracks: payload.tracks,
    structure: payload.structure,
    status: 'active',
    speedClassKmh: payload.speedClassKmh,
    speedLimitKmh: payload.speedLimitKmh,
    electrified: payload.electrified,
    lengthM: payload.lengthM,
    buildCost: project.cost,
    terrainMix: payload.terrainMix,
    constructionProjectId: project.id,
    builtAtTick: tick,
    connectedToStation: false,
    usable: true,
    capacityFactor: 1,
    satisfactionPenaltyPerDay: 0,
    upgrade: null,
    geometry:
      payload.geometry && payload.geometry.length >= 2 ? payload.geometry : [payload.from, payload.to],
    curveRadiusM: payload.curveRadiusM ?? null,
  };
  segments = [...segments, newSegment];

  // 3. Wesel pada node junction hasil snap segmen interior.
  for (const sw of payload.newSwitches) {
    const attached = segments
      .filter((seg) => seg.fromNodeId === sw.nodeId || seg.toNodeId === sw.nodeId)
      .map((seg) => seg.id);
    switches.push({
      id: allocId(seq, 'sw'),
      nodeId: sw.nodeId,
      kind: sw.kind,
      segmentIds: attached,
      status: 'active',
      constructionProjectId: project.id,
      buildCost: switchCost(sw.kind),
      builtAtTick: tick,
    });
  }

  nodes = nodes.filter((node, index, all) => all.findIndex((other) => other.id === node.id) === index);

  // 4. Hitung ulang geometri ber-fillet seluruh segmen hidup (belokan baru di node bersama).
  segments = [...recomputeFilletGeometry(nodes, segments)];
  // 4B3-FIX8: ujung geometri diselaraskan dengan node pasif derajat 2 (tanpa stub lurus).
  const aligned = alignFilletEndpoints(nodes, segments);
  nodes = [...aligned.nodes];
  segments = [...aligned.segments];

  return {
    nodes,
    segments,
    switches,
    segLaa: segLaa ?? state.segLaa,
    networkVersion: state.networkVersion + 1,
    nextEntitySeq: seq.next,
  };
}

/** Titik proyeksi pada segmen (dipakai untuk memecah geometri); diekspor untuk pengujian. */
export function alongSegment(seg: Pick<Segment, 'from' | 'to'>, coord: { lng: number; lat: number }): number {
  return projectPointOnSegment(coord, seg.from, seg.to).alongM;
}
