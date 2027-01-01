/**
 * signaling/blocks.ts — Pembentuk blok 350 m, topologi stasiun & penempatan sinyal (SYS-06).
 *
 * HAK TULIS EKSKLUSIF: hanya modul ini yang menulis `state.signaling.blocksBySegment`,
 * `blocks`, `signals`, `speedBoards`, `stationTopologies`, `singleTrackSections`.
 * Murni & deterministik (tanpa DOM/random/waktu nyata).
 */

import {
  AUTO_BLOCK_LENGTH_M,
  AUTO_BLOCK_MIN_TAIL_M,
  AUTO_TRACK_STRAIGHT_KMH,
  DEPOT_LEAD_BLOCK_LENGTH_M,
  DEPOT_LEAD_MAX_KMH,
  DEPOT_TRACK_BLOCK_LENGTH_M,
  DEPOT_TRACK_MAX_KMH,
  MIN_STATION_TRACKS,
  RUNNING_HAND,
  STATION_LOOP_BLOCK_LENGTH_M,
  STATION_PLATFORM_LOOP_MAX_KMH,
  STATION_SIDING_BLOCK_LENGTH_M,
  STATION_SIDING_MAX_KMH,
} from '../balance';
import { isSegmentElectrifiedAndPowered } from '../electrification/power';
import { polylineLength } from '../network/geometry';
import { pointAlongPolyline } from '../network/validation';
import { depotTrackCount } from '../stations';
import type {
  Block,
  BlockLane,
  BlockMode,
  BlockTransition,
  Coord,
  CrossingPolicy,
  Depot,
  DepotTopology,
  GameState,
  ProbeTrain,
  Segment,
  Signal,
  SignalKind,
  SignalingEventRecord,
  SignalingPolicies,
  SignalingState,
  SignalRoute,
  SingleTrackSection,
  SpeedBoard,
  Station,
  StationTopology,
} from '../types';
import { computeAutoSegmentSpeedKmh, generateSpeedBoards } from './speedLimits';

/**
 * 4B3-FIX6 — versi graf sinyal terarah (protectedBlockId/upstreamSignalIds/orientasi entry-exit).
 * Dinaikkan tanpa mengubah `SAVE_SCHEMA_VERSION` (tetap 9): save lama dengan graf versi
 * sebelumnya otomatis menjalankan `rebuildBlocks` saat deserialize.
 */
export const SIGNALING_GRAPH_VERSION = 3;

/** State persinyalan awal (dipakai createNewGame & migrasi v3→v4). */
export function createInitialSignalingState(): SignalingState {
  return {
    enabled: true,
    version: 0,
    blocks: [],
    signals: [],
    blocksBySegment: {},
    speedBoards: [],
    stationTopologies: {},
    depotTopologies: {},
    singleTrackSections: [],
    routes: [],
    recentEvents: [],
    testProbes: [],
    signalDegradedAreas: [],
    policies: {
      priorityOrder: ['KAJJ', 'KRL'],
      crossingPolicy: 'auto',
      minHeadwaySec: 180,
    },
    lastEntryTickByBlock: {},
    graphVersion: SIGNALING_GRAPH_VERSION,
    rebuiltAtNetworkVersion: -1,
    rebuiltAtStationVersion: -1,
    rebuiltAtElectrificationVersion: -1,
  };
}

/** Syarat wajib blok otomatis 350 m: segmen aktif, 2 jalur, LAA aktif & berdaya. */
export function isAutoBlock350Eligible(state: GameState, segment: Segment): boolean {
  return (
    segment.status === 'active' &&
    segment.tracks === 2 &&
    isSegmentElectrifiedAndPowered(state, segment.id)
  );
}

/** Mode blok untuk sebuah segmen aktif. */
export function blockModeForSegment(state: GameState, segment: Segment): BlockMode {
  if (isAutoBlock350Eligible(state, segment)) return 'auto-block-350';
  if (segment.tracks === 1) return 'single-track-token';
  return 'conventional';
}

/** Pecah panjang segmen menjadi blok 350 m; sisa < 100 m digabung ke blok sebelumnya. */
export function splitSegmentBlockRanges(lengthM: number): ReadonlyArray<{ startOffsetM: number; endOffsetM: number }> {
  const total = Math.max(0, lengthM);
  if (total <= 0) return [{ startOffsetM: 0, endOffsetM: 0 }];
  const ranges: Array<{ startOffsetM: number; endOffsetM: number }> = [];
  let cursor = 0;
  while (cursor < total - 1e-9) {
    const remaining = total - cursor;
    let chunk = Math.min(AUTO_BLOCK_LENGTH_M, remaining);
    if (remaining - chunk > 0 && remaining - chunk < AUTO_BLOCK_MIN_TAIL_M) {
      chunk = remaining;
    }
    ranges.push({ startOffsetM: cursor, endOffsetM: cursor + chunk });
    cursor += chunk;
  }
  return ranges;
}

function geometryOf(segment: Segment): ReadonlyArray<Coord> {
  return segment.geometry && segment.geometry.length >= 2 ? segment.geometry : [segment.from, segment.to];
}

/** Titik pada segmen menurut offset lane (lane bwd diukur dari toNode). */
export function segmentPointAtLaneOffset(segment: Segment, offsetM: number, lane: BlockLane): Coord {
  const geom = geometryOf(segment);
  const length = polylineLength(geom);
  const ratio = segment.lengthM > 0 ? Math.max(0, Math.min(1, offsetM / segment.lengthM)) : 0;
  const along = lane === 'bwd' ? length * (1 - ratio) : length * ratio;
  return pointAlongPolyline(geom, along);
}

function deflectionAtJoint(segA: Segment, nodeId: string, segB: Segment): number {
  const farA = segA.fromNodeId === nodeId ? segA.to : segA.from;
  const farB = segB.fromNodeId === nodeId ? segB.to : segB.from;
  const nodeCoord = segA.fromNodeId === nodeId ? segA.from : segA.to;
  const latRad = (nodeCoord.lat * Math.PI) / 180;
  const lngScale = Math.cos(latRad);
  const ax = (farA.lng - nodeCoord.lng) * lngScale;
  const ay = farA.lat - nodeCoord.lat;
  const bx = (farB.lng - nodeCoord.lng) * lngScale;
  const by = farB.lat - nodeCoord.lat;
  const magA = Math.hypot(ax, ay);
  const magB = Math.hypot(bx, by);
  if (magA <= 1e-12 || magB <= 1e-12) return 0;
  const cos = Math.max(-1, Math.min(1, (ax * bx + ay * by) / (magA * magB)));
  return 180 - (Math.acos(cos) * 180) / Math.PI;
}

/** Kecepatan otomatis tiap segmen aktif (dengan kontribusi belokan di node bersama). */
export function computeAutoSpeedsBySegment(state: GameState): Readonly<Record<string, number>> {
  const result: Record<string, number> = {};
  const active = state.segments.filter((seg) => seg.status === 'active');
  for (const seg of active) {
    let turnCount = 0;
    let totalDeflectionDeg = 0;
    for (const nodeId of [seg.fromNodeId, seg.toNodeId]) {
      for (const other of active) {
        if (other.id === seg.id) continue;
        if (other.fromNodeId !== nodeId && other.toNodeId !== nodeId) continue;
        const deg = deflectionAtJoint(seg, nodeId, other);
        if (deg > 10) {
          turnCount += 1;
          totalDeflectionDeg += deg;
        }
      }
    }
    result[seg.id] = computeAutoSegmentSpeedKmh(seg, { turnCount, totalDeflectionDeg });
  }
  return result;
}

function sortTransitions(list: ReadonlyArray<BlockTransition>, blocksById: ReadonlyMap<string, Block>): ReadonlyArray<BlockTransition> {
  return [...list].sort((a, b) => {
    const ba = blocksById.get(a.blockId);
    const bb = blocksById.get(b.blockId);
    const sa = ba?.speedLimitKmh ?? 0;
    const sb = bb?.speedLimitKmh ?? 0;
    if (sa !== sb) return sb - sa;
    if (a.blockId !== b.blockId) return a.blockId < b.blockId ? -1 : 1;
    return a.direction - b.direction;
  });
}

interface StructuralResult {
  readonly blocks: ReadonlyArray<Block>;
  readonly signals: ReadonlyArray<Signal>;
  readonly blocksBySegment: Readonly<Record<string, ReadonlyArray<string>>>;
  readonly speedBoards: ReadonlyArray<SpeedBoard>;
  readonly stationTopologies: Readonly<Record<string, StationTopology>>;
  readonly depotTopologies: Readonly<Record<string, DepotTopology>>;
  readonly singleTrackSections: ReadonlyArray<SingleTrackSection>;
}

/** Id blok peron stasiun: jalur ke-0 memakai id lama (`...-platform-<lane>`), jalur tambahan berindeks. */
export function stationPlatformBlockId(stationId: string, lane: 'fwd' | 'bwd', k: number): string {
  return k === 0 ? `blk-${stationId}-platform-${lane}` : `blk-${stationId}-platform-${lane}-${k}`;
}

/** Id sinyal keluar stasiun per jalur peron (jalur ke-0 memakai id lama). */
export function stationExitSignalId(stationId: string, lane: 'fwd' | 'bwd', k: number): string {
  return k === 0 ? `sig-exit-${stationId}-${lane}` : `sig-exit-${stationId}-${lane}-${k}`;
}

/** Jumlah jalur peron pada sisi lajur (distribusi simetris: fwd = ceil(P/2), bwd = floor(P/2)). */
export function stationPlatformsPerLane(platformTracks: number, lane: 'fwd' | 'bwd'): number {
  const tracks = Math.max(MIN_STATION_TRACKS, Math.round(platformTracks));
  return lane === 'fwd' ? Math.max(1, Math.ceil(tracks / 2)) : Math.max(1, Math.floor(tracks / 2));
}

function buildStructure(state: GameState, previous: SignalingState): StructuralResult {
  const autoSpeeds = computeAutoSpeedsBySegment(state);
  const segments = [...state.segments].filter((s) => s.status === 'active').sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  const stations = [...state.stations].filter((s) => s.status === 'active').sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  const stationByNodeId = new Map<string, Station>();
  for (const st of stations) if (st.nodeId) stationByNodeId.set(st.nodeId, st);
  const depots = [...state.depots].filter((d) => d.status === 'active').sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  const depotByNodeId = new Map<string, Depot>();
  for (const dp of depots) if (dp.nodeId) depotByNodeId.set(dp.nodeId, dp);

  const blockDrafts = new Map<string, {
    id: string;
    segmentId: string | null;
    stationId: string | null;
    kind: Block['kind'];
    lane: BlockLane;
    blockMode: BlockMode;
    index: number;
    startOffsetM: number;
    endOffsetM: number;
    lengthM: number;
    speedLimitKmh: number;
    originNodeId: string | null;
    destNodeId: string | null;
    signalIds: string[];
    nextFwd: ReadonlyArray<BlockTransition>;
    nextBwd: ReadonlyArray<BlockTransition>;
  }>();
  const signalDrafts = new Map<string, {
    id: string;
    kind: SignalKind;
    blockId: string | null;
    governedBlockIds: string[];
    branchBlockIds: string[];
    nextSignalIds: string[];
    nextBlockIds: string[];
    segmentId: string | null;
    stationId: string | null;
    depotId: string | null;
    lane: BlockLane;
    offsetM: number;
    lonLat: Coord;
    speedLimitKmh: number;
    label: string;
    dirSign: 1 | -1;
    protectedBlockId: string | null;
    upstreamSignalIds: string[];
  }>();
  const blocksBySegment: Record<string, string[]> = {};
  const singleTrackBlockBySegment = new Map<string, string>();

  const addSignal = (draft: {
    id: string;
    kind: SignalKind;
    blockId: string | null;
    segmentId: string | null;
    stationId: string | null;
    depotId?: string | null;
    lane: BlockLane;
    offsetM: number;
    lonLat: Coord;
    speedLimitKmh: number;
    label: string;
  }): void => {
    signalDrafts.set(draft.id, {
      ...draft,
      depotId: draft.depotId ?? null,
      governedBlockIds: draft.blockId ? [draft.blockId] : [],
      branchBlockIds: [],
      nextSignalIds: [],
      nextBlockIds: [],
      dirSign: draft.id.endsWith('-bwd') ? -1 : draft.lane === 'bwd' ? -1 : 1,
      protectedBlockId: draft.blockId,
      upstreamSignalIds: [],
    });
  };

  // ── 1. Blok segmen ──────────────────────────────────────────────────────────
  for (const seg of segments) {
    const mode = blockModeForSegment(state, seg);
    const speed = autoSpeeds[seg.id] ?? seg.speedLimitKmh;
    const lanes: ReadonlyArray<BlockLane> = mode === 'single-track-token' ? ['both'] : ['fwd', 'bwd'];
    blocksBySegment[seg.id] = [];
    for (const lane of lanes) {
      const origin = lane === 'bwd' ? seg.toNodeId : seg.fromNodeId;
      const dest = lane === 'bwd' ? seg.fromNodeId : seg.toNodeId;
      const ranges =
        mode === 'auto-block-350'
          ? splitSegmentBlockRanges(seg.lengthM)
          : [{ startOffsetM: 0, endOffsetM: Math.max(0, seg.lengthM) }];
      ranges.forEach((range, index) => {
        const id = `blk-${seg.id}-${lane}-${index}`;
        const draft = {
          id,
          segmentId: seg.id,
          stationId: null,
          kind: 'segment' as const,
          lane,
          blockMode: mode,
          index,
          startOffsetM: range.startOffsetM,
          endOffsetM: range.endOffsetM,
          lengthM: Math.max(0, range.endOffsetM - range.startOffsetM),
          speedLimitKmh: speed,
          originNodeId: origin,
          destNodeId: dest,
          signalIds: [] as string[],
          nextFwd: [] as BlockTransition[],
          nextBwd: [] as BlockTransition[],
        };
        blockDrafts.set(id, draft);
        blocksBySegment[seg.id]?.push(id);
        if (mode === 'single-track-token') singleTrackBlockBySegment.set(seg.id, id);
        if (lane === 'both') {
          const fwdId = `sig-${id}-fwd`;
          const bwdId = `sig-${id}-bwd`;
          addSignal({
            id: fwdId,
            kind: 'block',
            blockId: id,
            segmentId: seg.id,
            stationId: null,
            lane: 'both',
            offsetM: range.startOffsetM,
            lonLat: segmentPointAtLaneOffset(seg, range.startOffsetM, 'fwd'),
            speedLimitKmh: speed,
            label: `${speed}km/j`,
          });
          addSignal({
            id: bwdId,
            kind: 'block',
            blockId: id,
            segmentId: seg.id,
            stationId: null,
            lane: 'both',
            offsetM: range.endOffsetM,
            lonLat: segmentPointAtLaneOffset(seg, range.endOffsetM, 'fwd'),
            speedLimitKmh: speed,
            label: `${speed}km/j`,
          });
          draft.signalIds.push(fwdId, bwdId);
        } else {
          const sigId = `sig-${id}`;
          addSignal({
            id: sigId,
            kind: 'block',
            blockId: id,
            segmentId: seg.id,
            stationId: null,
            lane,
            offsetM: range.startOffsetM,
            lonLat: segmentPointAtLaneOffset(seg, range.startOffsetM, lane),
            speedLimitKmh: speed,
            label: `${speed}km/j`,
          });
          draft.signalIds.push(sigId);
        }
      });
    }
  }

  // ── 2. Blok stasiun (through / platform / siding) ───────────────────────────
  const stationHasThrough = new Map<string, boolean>();
  const stationCorridorSpeed = new Map<string, number>();
  const stationPlatformIdsByLane = new Map<string, { readonly fwd: ReadonlyArray<string>; readonly bwd: ReadonlyArray<string> }>();
  for (const st of stations) {
    const adjacent = segments.filter((seg) => seg.fromNodeId === st.nodeId || seg.toNodeId === st.nodeId);
    const hasThrough = st.hasThroughTrack || adjacent.some((seg) => seg.tracks === 2);
    stationHasThrough.set(st.id, hasThrough);
    const corridor = adjacent.reduce((max, seg) => Math.max(max, autoSpeeds[seg.id] ?? 0), 0);
    stationCorridorSpeed.set(st.id, corridor > 0 ? corridor : AUTO_TRACK_STRAIGHT_KMH);
    if (!st.nodeId) continue;
    const platformIds: Record<'fwd' | 'bwd', string[]> = { fwd: [], bwd: [] };
    for (const lane of ['fwd', 'bwd'] as const) {
      const lanePlatforms = stationPlatformsPerLane(st.platformTracks, lane);
      for (let k = 0; k < lanePlatforms; k += 1) {
        const platformId = stationPlatformBlockId(st.id, lane, k);
        platformIds[lane].push(platformId);
        blockDrafts.set(platformId, {
          id: platformId,
          segmentId: null,
          stationId: st.id,
          kind: 'platform',
          lane,
          blockMode: 'conventional',
          index: k,
          startOffsetM: 0,
          endOffsetM: STATION_LOOP_BLOCK_LENGTH_M,
          lengthM: STATION_LOOP_BLOCK_LENGTH_M,
          speedLimitKmh: STATION_PLATFORM_LOOP_MAX_KMH,
          originNodeId: st.nodeId,
          destNodeId: st.nodeId,
          signalIds: [`sig-entry-${st.id}-${lane}`],
          nextFwd: [],
          nextBwd: [],
        });
      }
      if (hasThrough) {
        const throughId = `blk-${st.id}-through-${lane}`;
        blockDrafts.set(throughId, {
          id: throughId,
          segmentId: null,
          stationId: st.id,
          kind: 'through',
          lane,
          blockMode: 'conventional',
          index: 0,
          startOffsetM: 0,
          endOffsetM: STATION_LOOP_BLOCK_LENGTH_M,
          lengthM: STATION_LOOP_BLOCK_LENGTH_M,
          speedLimitKmh: stationCorridorSpeed.get(st.id) ?? AUTO_TRACK_STRAIGHT_KMH,
          originNodeId: st.nodeId,
          destNodeId: st.nodeId,
          signalIds: [`sig-entry-${st.id}-${lane}`],
          nextFwd: [],
          nextBwd: [],
        });
      }
    }
    stationPlatformIdsByLane.set(st.id, { fwd: platformIds.fwd, bwd: platformIds.bwd });
    for (let i = 0; i < st.sidingTracks; i += 1) {
      const sidingId = `blk-${st.id}-siding-${i}`;
      const sigId = `sig-${sidingId}`;
      blockDrafts.set(sidingId, {
        id: sidingId,
        segmentId: null,
        stationId: st.id,
        kind: 'siding',
        lane: 'both',
        blockMode: 'conventional',
        index: i,
        startOffsetM: 0,
        endOffsetM: STATION_SIDING_BLOCK_LENGTH_M,
        lengthM: STATION_SIDING_BLOCK_LENGTH_M,
        speedLimitKmh: STATION_SIDING_MAX_KMH,
        originNodeId: st.nodeId,
        destNodeId: st.nodeId,
        signalIds: [sigId],
        nextFwd: [],
        nextBwd: [],
      });
      addSignal({
        id: sigId,
        kind: 'block',
        blockId: sidingId,
        segmentId: null,
        stationId: st.id,
        lane: 'both',
        offsetM: 0,
        lonLat: st.coord,
        speedLimitKmh: STATION_SIDING_MAX_KMH,
        label: `${STATION_SIDING_MAX_KMH}km/j`,
      });
    }
  }

  // ── 2b. Blok depo: leher akses 40 km/j + jalur simpan 30 km/j (6..28 jalur) ──
  const depotLeadIds = new Map<string, { readonly fwd: string; readonly bwd: string }>();
  const depotTrackIds = new Map<string, ReadonlyArray<string>>();
  const blockDepotId = new Map<string, string>();
  for (const dp of depots) {
    if (!dp.nodeId) continue;
    const entrySignalId = `sig-entry-${dp.id}`;
    const leadFwd = `blk-${dp.id}-lead-fwd`;
    const leadBwd = `blk-${dp.id}-lead-bwd`;
    for (const lane of ['fwd', 'bwd'] as const) {
      const leadId = lane === 'fwd' ? leadFwd : leadBwd;
      blockDrafts.set(leadId, {
        id: leadId,
        segmentId: null,
        stationId: null,
        kind: 'depot-lead',
        lane,
        blockMode: 'conventional',
        index: 0,
        startOffsetM: 0,
        endOffsetM: DEPOT_LEAD_BLOCK_LENGTH_M,
        lengthM: DEPOT_LEAD_BLOCK_LENGTH_M,
        speedLimitKmh: DEPOT_LEAD_MAX_KMH,
        originNodeId: dp.nodeId,
        destNodeId: dp.nodeId,
        signalIds: [entrySignalId],
        nextFwd: [],
        nextBwd: [],
      });
      blockDepotId.set(leadId, dp.id);
    }
    const trackIds: string[] = [];
    const trackTotal = depotTrackCount(dp);
    for (let i = 0; i < trackTotal; i += 1) {
      const trackId = `blk-${dp.id}-track-${i + 1}`;
      const trackSignalId = `sig-${trackId}`;
      trackIds.push(trackId);
      blockDrafts.set(trackId, {
        id: trackId,
        segmentId: null,
        stationId: null,
        kind: 'depot-track',
        lane: 'both',
        blockMode: 'conventional',
        index: i,
        startOffsetM: 0,
        endOffsetM: DEPOT_TRACK_BLOCK_LENGTH_M,
        lengthM: DEPOT_TRACK_BLOCK_LENGTH_M,
        speedLimitKmh: DEPOT_TRACK_MAX_KMH,
        originNodeId: dp.nodeId,
        destNodeId: dp.nodeId,
        signalIds: [trackSignalId],
        nextFwd: [],
        nextBwd: [],
      });
      blockDepotId.set(trackId, dp.id);
      addSignal({
        id: trackSignalId,
        kind: 'block',
        blockId: trackId,
        segmentId: null,
        stationId: null,
        depotId: dp.id,
        lane: 'both',
        offsetM: 0,
        lonLat: dp.coord,
        speedLimitKmh: DEPOT_TRACK_MAX_KMH,
        label: `${DEPOT_TRACK_MAX_KMH}km/j`,
      });
    }
    depotLeadIds.set(dp.id, { fwd: leadFwd, bwd: leadBwd });
    depotTrackIds.set(dp.id, trackIds);
  }

  // ── 3. Wiring transisi blok & sinyal ────────────────────────────────────────
  const blocksById = new Map<string, Block>();
  for (const [id, d] of blockDrafts) blocksById.set(id, { ...d });

  const stationBlockFor = (st: Station, lineDir: 'fwd' | 'bwd'): string | null => {
    const throughId = `blk-${st.id}-through-${lineDir}`;
    if (blockDrafts.has(throughId)) return throughId;
    const platformId = `blk-${st.id}-platform-${lineDir}`;
    return blockDrafts.has(platformId) ? platformId : null;
  };

  const segmentOutgoing = (nodeId: string, lineDir: 'fwd' | 'bwd'): BlockTransition[] => {
    const result: BlockTransition[] = [];
    for (const seg of segments) {
      const ids = blocksBySegment[seg.id] ?? [];
      if (ids.length === 0) continue;
      const mode = blockModeForSegment(state, seg);
      if (mode === 'single-track-token') {
        const blockId = ids[0];
        const block = blockId ? blockDrafts.get(blockId) : undefined;
        if (!blockId || !block) continue;
        // Single track tetap sadar lajur arah: 'fwd' keluar dari fromNode, 'bwd' keluar dari toNode.
        // (Tanpa ini sinyal keluar stasiun buntu & depo buntu menjadi ganda / tidak merah buffer.)
        if (lineDir === 'fwd' && seg.fromNodeId === nodeId) {
          result.push({ blockId, direction: 1, signalId: block.signalIds[0] ?? '' });
        } else if (lineDir === 'bwd' && seg.toNodeId === nodeId) {
          result.push({ blockId, direction: -1, signalId: block.signalIds[1] ?? '' });
        }
        continue;
      }
      const firstId = (ids.length > 0 ? ids : []).find((bid) => {
        const b = blockDrafts.get(bid);
        return b !== undefined && b.lane === lineDir && b.index === 0;
      });
      const first = firstId ? blockDrafts.get(firstId) : undefined;
      if (!firstId || !first) continue;
      if (lineDir === 'fwd' && seg.fromNodeId === nodeId && first.lane === 'fwd') {
        result.push({ blockId: firstId, direction: 1, signalId: first.signalIds[0] ?? '' });
      } else if (lineDir === 'bwd' && seg.toNodeId === nodeId && first.lane === 'bwd') {
        result.push({ blockId: firstId, direction: 1, signalId: first.signalIds[0] ?? '' });
      }
    }
    return result;
  };

  const successorsAtNode = (
    nodeId: string,
    lineDir: 'fwd' | 'bwd',
    fromStationBlock: boolean,
  ): BlockTransition[] => {
    const dp = depotByNodeId.get(nodeId);
    if (dp && !fromStationBlock) {
      const lead = depotLeadIds.get(dp.id);
      const leadId = lead ? (lineDir === 'fwd' ? lead.fwd : lead.bwd) : null;
      if (leadId && blockDrafts.has(leadId)) {
        return [{ blockId: leadId, direction: 1, signalId: `sig-entry-${dp.id}` }];
      }
    }
    const st = stationByNodeId.get(nodeId);
    if (st && !fromStationBlock) {
      const blockId = stationBlockFor(st, lineDir);
      if (blockId) {
        const entrySignalId = `sig-entry-${st.id}-${lineDir}`;
        return [{ blockId, direction: 1, signalId: entrySignalId }];
      }
    }
    return segmentOutgoing(nodeId, lineDir);
  };

  const finalTransitions: Record<string, { nextFwd: ReadonlyArray<BlockTransition>; nextBwd: ReadonlyArray<BlockTransition> }> = {};
  for (const [id, block] of blockDrafts) {
    let nextFwd: BlockTransition[] = [];
    let nextBwd: BlockTransition[] = [];
    if (block.kind === 'segment') {
      if (block.lane === 'both') {
        if (block.destNodeId) nextFwd = successorsAtNode(block.destNodeId, 'fwd', false);
        if (block.originNodeId) nextBwd = successorsAtNode(block.originNodeId, 'bwd', false);
      } else {
        // blok dalam satu lajur: lanjut ke blok berikutnya di segmen yang sama
        const nextIndex = block.index + 1;
        const nextId = `blk-${block.segmentId}-${block.lane}-${nextIndex}`;
        const nextBlock = blockDrafts.get(nextId);
        if (nextBlock) {
          nextFwd = [{ blockId: nextId, direction: 1, signalId: nextBlock.signalIds[0] ?? '' }];
        } else if (block.destNodeId) {
          nextFwd = successorsAtNode(block.destNodeId, block.lane === 'bwd' ? 'bwd' : 'fwd', false);
        }
      }
    } else if (block.kind === 'through' || block.kind === 'platform') {
      const lineDir = block.lane === 'bwd' ? 'bwd' : 'fwd';
      if (block.destNodeId) nextFwd = successorsAtNode(block.destNodeId, lineDir, true);
    } else if (block.kind === 'depot-lead') {
      // Leher depo bercabang ke seluruh jalur simpan (semua berujung buffer stop).
      const dpId = blockDepotId.get(block.id);
      const tracks = dpId ? depotTrackIds.get(dpId) ?? [] : [];
      nextFwd = tracks.map((trackId) => ({
        blockId: trackId,
        direction: 1 as const,
        signalId: blockDrafts.get(trackId)?.signalIds[0] ?? '',
      }));
      nextBwd = [];
    }
    finalTransitions[id] = {
      nextFwd: sortTransitions(nextFwd, blocksById),
      nextBwd: sortTransitions(nextBwd, blocksById),
    };
  }

  for (const [id, draft] of blockDrafts) {
    const trans = finalTransitions[id];
    if (trans) {
      draft.nextFwd = trans.nextFwd;
      draft.nextBwd = trans.nextBwd;
    }
  }

  // Sinyal blok segmen → sinyal penerus.
  for (const seg of segments) {
    const ids = blocksBySegment[seg.id] ?? [];
    for (const blockId of ids) {
      const block = blockDrafts.get(blockId);
      if (!block) continue;
      if (block.lane === 'both') {
        const fwdSig = signalDrafts.get(`sig-${blockId}-fwd`);
        const bwdSig = signalDrafts.get(`sig-${blockId}-bwd`);
        const tF = block.nextFwd[0];
        const tB = block.nextBwd[0];
        if (fwdSig) {
          fwdSig.nextSignalIds = tF ? [tF.signalId] : [];
          fwdSig.nextBlockIds = tF ? [tF.blockId] : [];
        }
        if (bwdSig) {
          bwdSig.nextSignalIds = tB ? [tB.signalId] : [];
          bwdSig.nextBlockIds = tB ? [tB.blockId] : [];
        }
      } else {
        const sig = signalDrafts.get(block.signalIds[0] ?? '');
        const t = block.nextFwd[0];
        if (sig) {
          sig.nextSignalIds = t ? [t.signalId] : [];
          sig.nextBlockIds = t ? [t.blockId] : [];
        }
      }
    }
  }

  // Sinyal entry / exit / through stasiun (satu sinyal keluar per jalur peron 1..6).
  for (const st of stations) {
    if (!st.nodeId) continue;
    const hasThrough = stationHasThrough.get(st.id) === true;
    const corridorSpeed = stationCorridorSpeed.get(st.id) ?? AUTO_TRACK_STRAIGHT_KMH;
    for (const lane of ['fwd', 'bwd'] as const) {
      const lanePlatformIds = stationPlatformIdsByLane.get(st.id)?.[lane] ?? [];
      const firstPlatformId = lanePlatformIds[0] ?? stationPlatformBlockId(st.id, lane, 0);
      const throughId = hasThrough ? `blk-${st.id}-through-${lane}` : null;
      const entryId = `sig-entry-${st.id}-${lane}`;
      const throughSignalId = hasThrough ? `sig-through-${st.id}-${lane}` : null;
      const outgoing = segmentOutgoing(st.nodeId, lane);
      const first = outgoing[0] ?? null;
      const makeStationExitSignal = (id: string, kind: SignalKind, label: string): void => {
        const draft = signalDrafts.get(id);
        if (!draft) return;
        draft.kind = kind;
        draft.blockId = first ? first.blockId : null;
        // 4B3-FIX5: tiang Sinyal keluar / Sinyal langsung berdiri di UJUNG PERON
        // (`offsetM = STATION_LOOP_BLOCK_LENGTH_M`). Blok yang dijaganya adalah blok
        // PERTAMA SETELAH peron — bukan blok 0 segmen keluar yang bertumpang-tindih dengan
        // blok peron. Tanpa ini Sinyal keluar/langsung ikut merah begitu kepala kereta
        // melewati Sinyal masuk (= masih berdiri di peron), padahal blok depannya kosong.
        const firstBlock = first ? blockDrafts.get(first.blockId) : undefined;
        const afterPlatform =
          firstBlock && firstBlock.kind === 'segment'
            ? blockDrafts.get(`blk-${firstBlock.segmentId}-${firstBlock.lane}-${firstBlock.index + 1}`)
            : undefined;
        const governed = afterPlatform ?? firstBlock;
        draft.governedBlockIds = governed ? [governed.id] : [];
        draft.protectedBlockId = governed ? governed.id : null;
        const nextAfterGoverned = governed?.nextFwd[0] ?? null;
        draft.nextSignalIds = nextAfterGoverned ? [nextAfterGoverned.signalId] : [];
        draft.nextBlockIds = nextAfterGoverned ? [nextAfterGoverned.blockId] : [];
        draft.speedLimitKmh = corridorSpeed;
        draft.label = label;
      };
      const exitIds: string[] = [];
      lanePlatformIds.forEach((_, k) => {
        const exitId = stationExitSignalId(st.id, lane, k);
        const exitLabel = k === 0 ? `Keluar ${st.name}` : `Keluar ${st.name} P${k + 1}`;
        addSignal({
          id: exitId,
          kind: 'exit',
          blockId: first ? first.blockId : null,
          segmentId: null,
          stationId: st.id,
          lane,
          offsetM: STATION_LOOP_BLOCK_LENGTH_M,
          lonLat: st.coord,
          speedLimitKmh: corridorSpeed,
          label: exitLabel,
        });
        makeStationExitSignal(exitId, 'exit', exitLabel);
        exitIds.push(exitId);
      });
      if (throughSignalId) {
        addSignal({
          id: throughSignalId,
          kind: 'through',
          blockId: first ? first.blockId : null,
          segmentId: null,
          stationId: st.id,
          lane,
          offsetM: STATION_LOOP_BLOCK_LENGTH_M,
          lonLat: st.coord,
          speedLimitKmh: corridorSpeed,
          label: `Langsung ${st.name}`,
        });
        makeStationExitSignal(throughSignalId, 'through', `Langsung ${st.name}`);
      }
      if (!signalDrafts.has(entryId)) {
        addSignal({
          id: entryId,
          kind: 'entry',
          blockId: firstPlatformId,
          segmentId: null,
          stationId: st.id,
          lane,
          offsetM: 0,
          lonLat: st.coord,
          speedLimitKmh: STATION_PLATFORM_LOOP_MAX_KMH,
          label: `Masuk ${st.name}`,
        });
      }
      // Sinyal masuk sah bila ada rel datang ke sisi stasiun ini (single-track berlaku dua arah).
      const hasIncomingApproach = segments.some((seg) => {
        if (seg.tracks === 1) return seg.fromNodeId === st.nodeId || seg.toNodeId === st.nodeId;
        return lane === 'fwd' ? seg.toNodeId === st.nodeId : seg.fromNodeId === st.nodeId;
      });
      const entry = signalDrafts.get(entryId);
      if (entry) {
        entry.kind = 'entry';
        entry.blockId = firstPlatformId;
        entry.speedLimitKmh = STATION_PLATFORM_LOOP_MAX_KMH;
        entry.label = `Masuk ${st.name}`;
        if (hasIncomingApproach) {
          const branchBlocks = [...lanePlatformIds, ...(throughId ? [throughId] : [])];
          const branchNextSignals = [...exitIds, ...(throughSignalId ? [throughSignalId] : [])];
          entry.governedBlockIds = branchBlocks;
          entry.branchBlockIds = branchBlocks;
          entry.protectedBlockId = firstPlatformId;
          entry.nextSignalIds = branchNextSignals;
          entry.nextBlockIds = branchBlocks.map(() => (first ? first.blockId : ''));
        } else {
          entry.governedBlockIds = [];
          entry.branchBlockIds = [];
          entry.protectedBlockId = null;
          entry.nextSignalIds = [];
          entry.nextBlockIds = [];
        }
      }
    }
  }

  // Sinyal depo: 1 entry (masuk dari jaringan) + exit HANYA untuk lajur yang benar-benar
  // punya segmen keluar (depo buntu 1 akses → 1 exit; tanpa exit "buffer" merah palsu).
  const depotExitSignalIds = new Map<string, string[]>();
  for (const dp of depots) {
    if (!dp.nodeId) continue;
    const lead = depotLeadIds.get(dp.id);
    const trackIds = depotTrackIds.get(dp.id) ?? [];
    if (!lead) continue;
    const entryId = `sig-entry-${dp.id}`;
    if (!signalDrafts.has(entryId)) {
      addSignal({
        id: entryId,
        kind: 'entry',
        blockId: lead.fwd,
        segmentId: null,
        stationId: null,
        depotId: dp.id,
        lane: 'fwd',
        offsetM: 0,
        lonLat: dp.coord,
        speedLimitKmh: DEPOT_LEAD_MAX_KMH,
        label: `Masuk Depo ${dp.name}`,
      });
    }
    const entry = signalDrafts.get(entryId);
    if (entry) {
      // Leher (lead) wajib bebas + minimal satu jalur simpan bebas; tanpa sinyal keluar
      // (jalur berujung buffer stop) → KUNING, tidak pernah HIJAU lurus ke buffer.
      entry.kind = 'entry';
      entry.blockId = lead.fwd;
      entry.depotId = dp.id;
      entry.speedLimitKmh = DEPOT_LEAD_MAX_KMH;
      entry.label = `Masuk Depo ${dp.name}`;
      entry.governedBlockIds = [lead.fwd, lead.bwd, ...trackIds];
      entry.branchBlockIds = [...trackIds];
      entry.protectedBlockId = lead.fwd;
      entry.nextSignalIds = [];
      entry.nextBlockIds = trackIds.map(() => '');
    }
    const createdExitIds: string[] = [];
    for (const lane of ['fwd', 'bwd'] as const) {
      const outgoing = segmentOutgoing(dp.nodeId, lane);
      const first = outgoing[0] ?? null;
      if (!first) continue;
      const exitId = `sig-exit-${dp.id}-${lane}`;
      const b2 = first ? blockDrafts.get(first.blockId)?.nextFwd[0] ?? null : null;
      const firstBlock = first ? blockDrafts.get(first.blockId) : undefined;
      const corridorSpeed =
        firstBlock?.segmentId && autoSpeeds[firstBlock.segmentId] !== undefined
          ? (autoSpeeds[firstBlock.segmentId] as number)
          : DEPOT_LEAD_MAX_KMH;
      addSignal({
        id: exitId,
        kind: 'exit',
        blockId: first ? first.blockId : null,
        segmentId: null,
        stationId: null,
        depotId: dp.id,
        lane,
        offsetM: DEPOT_LEAD_BLOCK_LENGTH_M,
        lonLat: dp.coord,
        speedLimitKmh: corridorSpeed,
        label: `Keluar Depo ${dp.name}`,
      });
      const draft = signalDrafts.get(exitId);
      if (draft) {
        draft.governedBlockIds = [first.blockId];
        draft.protectedBlockId = first.blockId;
        draft.nextSignalIds = b2 ? [b2.signalId] : [];
        draft.nextBlockIds = b2 ? [b2.blockId] : [];
      }
      createdExitIds.push(exitId);
    }
    depotExitSignalIds.set(dp.id, createdExitIds);
  }

  // ── 3b. Graf sinyal terarah: upstream 1 langkah searah & selajur ─────────────
  for (const s of signalDrafts.values()) {
    if (s.protectedBlockId === null) {
      s.protectedBlockId = s.blockId ?? s.governedBlockIds[0] ?? null;
    }
    s.dirSign = s.id.endsWith('-bwd') ? -1 : s.lane === 'bwd' ? -1 : 1;
  }
  for (const s of signalDrafts.values()) {
    const upstream: string[] = [];
    for (const u of signalDrafts.values()) {
      if (u.id === s.id) continue;
      if (u.dirSign !== s.dirSign) continue;
      if (u.lane !== s.lane && u.lane !== 'both' && s.lane !== 'both') continue;
      if (u.nextSignalIds.includes(s.id)) upstream.push(u.id);
    }
    upstream.sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
    s.upstreamSignalIds = upstream;
  }

  // ── 4. Susun hasil akhir & topologi stasiun ─────────────────────────────────
  const blocks: Block[] = [];
  const blocksFinalById = new Map<string, Block>();
  for (const [id, d] of blockDrafts) {
    const block: Block = {
      id: d.id,
      segmentId: d.segmentId,
      stationId: d.stationId,
      kind: d.kind,
      lane: d.lane,
      blockMode: d.blockMode,
      index: d.index,
      startOffsetM: d.startOffsetM,
      endOffsetM: d.endOffsetM,
      lengthM: d.lengthM,
      speedLimitKmh: d.speedLimitKmh,
      originNodeId: d.originNodeId,
      destNodeId: d.destNodeId,
      signalIds: d.signalIds,
      nextFwd: d.nextFwd,
      nextBwd: d.nextBwd,
    };
    blocksFinalById.set(id, block);
    blocks.push(block);
  }
  blocks.sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  const signals: Signal[] = [];
  for (const s of signalDrafts.values()) {
    signals.push({
      id: s.id,
      kind: s.kind,
      blockId: s.blockId,
      governedBlockIds: s.governedBlockIds,
      branchBlockIds: s.branchBlockIds,
      nextSignalIds: s.nextSignalIds,
      nextBlockIds: s.nextBlockIds,
      segmentId: s.segmentId,
      stationId: s.stationId,
      depotId: s.depotId,
      lane: s.lane,
      offsetM: s.offsetM,
      lonLat: s.lonLat,
      speedLimitKmh: s.speedLimitKmh,
      label: s.label,
      dirSign: s.dirSign,
      protectedBlockId: s.protectedBlockId,
      upstreamSignalIds: s.upstreamSignalIds,
    });
  }
  signals.sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));

  const stationThroughSpeed: Record<string, number> = {};
  for (const st of stations) stationThroughSpeed[st.id] = stationCorridorSpeed.get(st.id) ?? AUTO_TRACK_STRAIGHT_KMH;
  const speedBoards = generateSpeedBoards({
    segments: state.segments,
    stations: state.stations,
    depots: state.depots,
    blocks,
    autoSpeedBySegment: autoSpeeds,
    stationThroughSpeedByStation: stationThroughSpeed,
    pointAt: (seg, offsetM) => segmentPointAtLaneOffset(seg, offsetM, 'fwd'),
  });

  const stationTopologies: Record<string, StationTopology> = {};
  for (const st of stations) {
    if (!st.nodeId) continue;
    const throughBlockIds: string[] = [];
    const platformBlockIds: string[] = [];
    const sidingBlockIds: string[] = [];
    const entrySignalIds: string[] = [];
    const throughSignalIds: string[] = [];
    const exitSignalIds: string[] = [];
    for (const lane of ['fwd', 'bwd'] as const) {
      const lanePlatformIds = stationPlatformIdsByLane.get(st.id)?.[lane] ?? [];
      lanePlatformIds.forEach((blockId, k) => {
        platformBlockIds.push(blockId);
        exitSignalIds.push(stationExitSignalId(st.id, lane, k));
      });
      entrySignalIds.push(`sig-entry-${st.id}-${lane}`);
      if (stationHasThrough.get(st.id)) {
        throughBlockIds.push(`blk-${st.id}-through-${lane}`);
        throughSignalIds.push(`sig-through-${st.id}-${lane}`);
      }
    }
    for (let i = 0; i < st.sidingTracks; i += 1) sidingBlockIds.push(`blk-${st.id}-siding-${i}`);
    const stationBoards = speedBoards.filter((b) => b.refId === st.id);
    stationTopologies[st.id] = {
      stationId: st.id,
      throughBlockIds,
      platformBlockIds,
      sidingBlockIds,
      entrySignalIds,
      throughSignalIds,
      exitSignalIds,
      runningHand: RUNNING_HAND,
      speedBoards: stationBoards,
      hasThroughTrack: stationHasThrough.get(st.id) === true,
      platformTrackCount: Math.max(MIN_STATION_TRACKS, Math.round(st.platformTracks)),
    };
  }

  // Topologi depo: leher akses 40 km/j, jalur simpan 1..N (6..28) 30 km/j, sinyal entry/exit.
  const depotTopologies: Record<string, DepotTopology> = {};
  for (const dp of depots) {
    const lead = depotLeadIds.get(dp.id);
    const trackIds = depotTrackIds.get(dp.id) ?? [];
    if (!lead) continue;
    const depotBoards = speedBoards.filter((b) => b.refId === dp.id);
    const connected = segments.some((seg) => seg.fromNodeId === dp.nodeId || seg.toNodeId === dp.nodeId);
    depotTopologies[dp.id] = {
      depotId: dp.id,
      leadBlockIds: [lead.fwd, lead.bwd],
      trackBlockIds: [...trackIds],
      entrySignalIds: [`sig-entry-${dp.id}`],
      exitSignalIds: [...(depotExitSignalIds.get(dp.id) ?? [])],
      speedBoards: depotBoards,
      trackCount: trackIds.length,
      connected,
    };
  }

  // ── 5. Seksi single track (Token Blok Q-31) ─────────────────────────────────
  const previousOwnerBySegment = new Map<string, SingleTrackSection>();
  for (const section of previous.singleTrackSections) previousOwnerBySegment.set(section.segmentId, section);
  const singleTrackSections: SingleTrackSection[] = [];
  for (const seg of segments) {
    const blockId = singleTrackBlockBySegment.get(seg.id);
    if (!blockId) continue;
    const prev = previousOwnerBySegment.get(seg.id);
    const keepOwner = prev && prev.blockId === blockId ? prev : null;
    singleTrackSections.push({
      id: `sts-${seg.id}`,
      segmentId: seg.id,
      blockId,
      fromNodeId: seg.fromNodeId,
      toNodeId: seg.toNodeId,
      tokenOwnerTrainId: keepOwner?.tokenOwnerTrainId ?? null,
      tokenAcquiredAtTick: keepOwner?.tokenAcquiredAtTick ?? null,
      policy: keepOwner?.policy ?? null,
    });
  }

  return {
    blocks,
    signals,
    blocksBySegment,
    speedBoards,
    stationTopologies,
    depotTopologies,
    singleTrackSections,
  };
}

/** Rekonsiliasi rute, kereta uji & token setelah blok dibangun ulang (menjaga INV-07/08/09). */
function reconcileAfterRebuild(
  previous: SignalingState,
  structure: StructuralResult,
): Pick<SignalingState, 'routes' | 'testProbes' | 'singleTrackSections' | 'lastEntryTickByBlock'> {
  const blocksById = new Map(structure.blocks.map((b) => [b.id, b]));
  const routeById = new Map(previous.routes.map((r) => [r.id, r]));
  const probeById = new Map(previous.testProbes.map((p) => [p.id, p]));

  const routeValid = (route: SignalRoute): boolean =>
    route.steps.length > 0 &&
    route.steps.every((step) => blocksById.has(step.blockId));

  const routes: SignalRoute[] = previous.routes.map((route) => {
    if (route.status !== 'active' && route.status !== 'pending') return route;
    if (routeValid(route)) return route;
    return {
      ...route,
      status: 'cancelled',
      resolvedAtTick: route.resolvedAtTick,
      firstReservedIndex: route.steps.length,
      reservedUpToIndex: route.steps.length - 1,
      reason: route.reason ?? 'blocks-rebuilt',
    };
  });
  const nextRouteById = new Map(routes.map((r) => [r.id, r]));

  // Kereta uji yang bloknya hilang atau rute dibatalkan.
  const droppedProbeIds = new Set<string>();
  const candidates: ProbeTrain[] = [];
  for (const probe of previous.testProbes) {
    const block = blocksById.get(probe.blockId);
    const route = nextRouteById.get(probe.routeId);
    if (!block || !route) {
      droppedProbeIds.add(probe.id);
      continue;
    }
    if (route.status === 'cancelled') {
      const clamped = Math.max(block.startOffsetM, Math.min(block.endOffsetM, probe.offsetM));
      candidates.push({ ...probe, offsetM: clamped, speedMs: 0, status: 'stopped' });
    } else {
      candidates.push(probe);
    }
  }

  // Cegah dua kereta berada pada blok yang sama pasca-rebuild (blok bisa bergabung).
  const occupied = new Set<string>();
  const keptProbes: ProbeTrain[] = [];
  for (const probe of candidates.sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0))) {
    if (occupied.has(probe.blockId)) {
      droppedProbeIds.add(probe.id);
      continue;
    }
    occupied.add(probe.blockId);
    keptProbes.push(probe);
  }
  keptProbes.sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));

  // Rute milik kereta yang dibuang → dibatalkan & kunci dilepas.
  const cancelledRouteIds = new Set<string>();
  for (const probe of previous.testProbes) {
    if (!droppedProbeIds.has(probe.id)) continue;
    const route = nextRouteById.get(probe.routeId);
    if (route && (route.status === 'active' || route.status === 'pending')) {
      cancelledRouteIds.add(route.id);
      nextRouteById.set(route.id, {
        ...route,
        status: 'cancelled',
        firstReservedIndex: route.steps.length,
        reservedUpToIndex: route.steps.length - 1,
        reason: route.reason ?? 'probe-removed-on-rebuild',
      });
    }
  }

  // Rute yatim (tanpa kereta hidup) yang masih aktif → batalkan.
  const liveTrainIds = new Set(keptProbes.map((p) => p.id));
  for (const [routeId, route] of nextRouteById) {
    if ((route.status === 'active' || route.status === 'pending') && !liveTrainIds.has(route.trainId)) {
      cancelledRouteIds.add(routeId);
      nextRouteById.set(routeId, {
        ...route,
        status: 'cancelled',
        firstReservedIndex: route.steps.length,
        reservedUpToIndex: route.steps.length - 1,
        reason: route.reason ?? 'route-orphan',
      });
    }
  }

  // Jika setelah rekonsiliasi ada dua rute aktif berbagi blok, batalkan yang lebih baru (deterministik).
  const lockedBy = new Map<string, string>();
  const activeRoutes = [...nextRouteById.values()]
    .filter((r) => r.status === 'active')
    .sort((a, b) => {
      const ta = a.grantedAtTick ?? a.requestedAtTick;
      const tb = b.grantedAtTick ?? b.requestedAtTick;
      if (ta !== tb) return ta - tb;
      return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
    });
  for (const route of activeRoutes) {
    const lo = Math.max(0, route.firstReservedIndex);
    const hi = Math.min(route.steps.length - 1, route.reservedUpToIndex);
    let conflict = false;
    for (let i = lo; i <= hi; i += 1) {
      const step = route.steps[i];
      if (step && lockedBy.has(step.blockId)) conflict = true;
    }
    if (conflict) {
      cancelledRouteIds.add(route.id);
      nextRouteById.set(route.id, {
        ...route,
        status: 'cancelled',
        firstReservedIndex: route.steps.length,
        reservedUpToIndex: route.steps.length - 1,
        reason: 'route-conflict-rebuild',
      });
    } else {
      for (let i = lo; i <= hi; i += 1) {
        const step = route.steps[i];
        if (step) lockedBy.set(step.blockId, route.id);
      }
    }
  }

  // Kereta yang rutenya dibatalkan karena konflik → berhenti aman.
  const finalProbes = keptProbes.map((probe) => {
    const route = nextRouteById.get(probe.routeId);
    if (route && route.status === 'cancelled') {
      return { ...probe, speedMs: 0, status: 'stopped' as const };
    }
    return probe;
  });

  // Token single track: pertahankan hanya jika pemilik masih ada & rute masih mencakup blok seksi.
  const ownerAlive = new Set(finalProbes.map((p) => p.id));
  const singleTrackSections = structure.singleTrackSections.map((section) => {
    if (!section.tokenOwnerTrainId) return section;
    const owner = ownerAlive.has(section.tokenOwnerTrainId)
      ? finalProbes.find((p) => p.id === section.tokenOwnerTrainId)
      : undefined;
    const ownerRoute = owner ? nextRouteById.get(owner.routeId) : undefined;
    const covers =
      ownerRoute &&
      (ownerRoute.status === 'active' || ownerRoute.status === 'pending') &&
      ownerRoute.steps.some((s) => s.blockId === section.blockId);
    if (!owner || !covers) {
      return { ...section, tokenOwnerTrainId: null, tokenAcquiredAtTick: null };
    }
    return section;
  });

  const lastEntryTickByBlock: Record<string, number> = {};
  for (const [blockId, tick] of Object.entries(previous.lastEntryTickByBlock)) {
    if (blocksById.has(blockId)) lastEntryTickByBlock[blockId] = tick;
  }

  void routeById;
  void probeById;
  void cancelledRouteIds;
  return {
    routes: [...nextRouteById.values()].sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0)),
    testProbes: finalProbes,
    singleTrackSections,
    lastEntryTickByBlock,
  };
}

/**
 * Bangun ulang seluruh blok, sinyal, topologi stasiun, papan kecepatan & seksi single track.
 * Murni: mengembalikan state baru; mempertahankan kebijakan, gangguan, event & objek yang tak berubah.
 */
export function rebuildBlocks(state: GameState): GameState {
  const previous = state.signaling;
  const structure = buildStructure(state, previous);
  const reconciled = reconcileAfterRebuild(previous, structure);
  const signaling: SignalingState = {
    ...previous,
    enabled: true,
    version: previous.version + 1,
    blocks: structure.blocks,
    signals: structure.signals,
    blocksBySegment: structure.blocksBySegment,
    speedBoards: structure.speedBoards,
    stationTopologies: structure.stationTopologies,
    depotTopologies: structure.depotTopologies,
    singleTrackSections: reconciled.singleTrackSections,
    routes: reconciled.routes,
    testProbes: reconciled.testProbes,
    lastEntryTickByBlock: reconciled.lastEntryTickByBlock,
    graphVersion: SIGNALING_GRAPH_VERSION,
    rebuiltAtNetworkVersion: state.networkVersion,
    rebuiltAtStationVersion: state.stationVersion,
    rebuiltAtElectrificationVersion: state.electrificationVersion,
  };
  return { ...state, signaling };
}

/** Apakah blok/topologi perlu dibangun ulang karena versi turunan berubah. */
export function needsBlockRebuild(state: GameState): boolean {
  const sig = state.signaling;
  if (!sig.enabled) return true;
  if (sig.blocks.length === 0 && state.segments.some((s) => s.status === 'active')) return true;
  if (sig.rebuiltAtNetworkVersion !== state.networkVersion) return true;
  if (sig.rebuiltAtStationVersion !== state.stationVersion) return true;
  if (sig.rebuiltAtElectrificationVersion !== state.electrificationVersion) return true;
  if ((sig.graphVersion ?? 0) !== SIGNALING_GRAPH_VERSION) return true;
  // Save lama: sinyal tanpa graf terarah wajib dibangun ulang.
  for (const signal of sig.signals) {
    if (typeof signal.dirSign !== 'number') return true;
    if (typeof signal.protectedBlockId === 'undefined') return true;
    if (!Array.isArray(signal.upstreamSignalIds)) return true;
  }
  return false;
}

/** Pastikan blok & topologi mutakhir; state lama dikembalikan apa adanya bila sudah segar. */
export function ensureSignalingFresh(state: GameState): GameState {
  return needsBlockRebuild(state) ? rebuildBlocks(state) : state;
}

export type { CrossingPolicy, SignalingEventRecord, SignalingPolicies };
