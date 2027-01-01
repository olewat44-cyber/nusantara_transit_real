/**
 * deserialize.ts — Parse, cek schemaVersion, migrasi, dan validasi state (murni).
 */

import { SAVE_SCHEMA_VERSION, normalizeProjectPace } from '../balance';
import type { Difficulty } from '../balance';
import { estimateLaa } from '../electrification/cost';
import { computeLaaPower } from '../electrification/power';
import { polylineLength } from '../network/geometry';
import { recomputeSegmentConnectivity } from '../network/graph';
import { allocId, createIdSeq } from '../network/ids';
import {
  projectPointOnPolyline,
  segmentGeometryPoints,
  sliceSegmentGeometryAt,
} from '../network/splitSegment';
import { depotTrackCount } from '../stations';
import {
  SIGNALING_GRAPH_VERSION,
  createInitialSignalingState,
  needsBlockRebuild,
  rebuildBlocks,
} from '../signaling/blocks';

export { SIGNALING_GRAPH_VERSION };
import type {
  Coord,
  GameState,
  Gardu,
  PowerOutFault,
  SegLaa,
  Segment,
  Station,
  TerrainShare,
  TrackNode,
} from '../types';
import { migrateState } from './migrations';
import { validateState } from './validate';
import type { InvariantViolation } from './validate';

export type DeserializeErrorCode =
  | 'parse-error'
  | 'invalid-envelope'
  | 'schema-too-new'
  | 'migration-failed'
  | 'invariant-failed';

export type DeserializeResult =
  | {
      readonly ok: true;
      readonly state: GameState;
      readonly schemaVersion: number;
      readonly migratedFrom: number | null;
    }
  | {
      readonly ok: false;
      readonly code: DeserializeErrorCode;
      readonly message: string;
      readonly violations?: ReadonlyArray<InvariantViolation>;
    };

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function fail(
  code: DeserializeErrorCode,
  message: string,
  violations?: ReadonlyArray<InvariantViolation>,
): DeserializeResult {
  return violations ? { ok: false, code, message, violations } : { ok: false, code, message };
}

/**
 * Perbaiki field `tracks` yang hilang/tidak valid pada save lama (kompatibilitas mundur).
 * Bila nilai bukan 1/2, inferensi diambil dari blok turunan lama segmen tersebut: adanya
 * lajur `fwd`/`bwd` menandakan jalur ganda (2), selain itu jalur tunggal (1). Nilai 1/2
 * yang sudah benar TIDAK pernah diubah sehingga double track hasil upgrade selalu bertahan.
 */
function repairSegmentTracks(record: Record<string, unknown>): Record<string, unknown> {
  const segments = record['segments'];
  if (!Array.isArray(segments)) return record;
  const signaling = record['signaling'];
  const blocks =
    isRecord(signaling) && Array.isArray(signaling['blocks']) ? signaling['blocks'] : null;
  let changed = false;
  const fixed = segments.map((segment) => {
    if (!isRecord(segment)) return segment;
    const tracks = segment['tracks'];
    if (tracks === 1 || tracks === 2) return segment;
    const id = typeof segment['id'] === 'string' ? segment['id'] : '';
    let inferred: 1 | 2 = 1;
    if (id.length > 0 && blocks !== null) {
      for (const block of blocks) {
        if (!isRecord(block) || block['segmentId'] !== id) continue;
        const lane = block['lane'];
        if (lane === 'fwd' || lane === 'bwd') {
          inferred = 2;
          break;
        }
      }
    }
    changed = true;
    return { ...segment, tracks: inferred };
  });
  return changed ? { ...record, segments: fixed } : record;
}

function parseCoord(value: unknown): Coord | null {
  if (!isRecord(value)) return null;
  const lng = value['lng'];
  const lat = value['lat'];
  if (typeof lng !== 'number' || typeof lat !== 'number') return null;
  if (!Number.isFinite(lng) || !Number.isFinite(lat)) return null;
  return { lng, lat };
}

function parseTerrainMix(value: unknown): TerrainShare[] {
  if (!Array.isArray(value)) return [];
  const mix: TerrainShare[] = [];
  for (const share of value) {
    if (!isRecord(share)) continue;
    const terrain = share['terrain'];
    const lengthM = share['lengthM'];
    if (typeof terrain !== 'string' || typeof lengthM !== 'number' || !(lengthM > 0)) continue;
    mix.push({ terrain: terrain as TerrainShare['terrain'], lengthM });
  }
  return mix;
}

function normalizeMixLength(mix: ReadonlyArray<TerrainShare>, targetLengthM: number): TerrainShare[] {
  if (!(targetLengthM > 0)) return [];
  const total = mix.reduce((sum, share) => sum + Math.max(0, share.lengthM), 0);
  if (total <= 1e-9) return [{ terrain: 'flat', lengthM: targetLengthM }];
  const ratio = targetLengthM / total;
  return mix
    .map((share) => ({ terrain: share.terrain, lengthM: share.lengthM * ratio }))
    .filter((share) => share.lengthM > 0);
}

/**
 * Self-heal metrik segmen hasil pemecahan gardu lama (sebelum CF-1):
 * bila segmen menempel pada node gardu inline (degree 2, bukan stasiun/depo) dan
 * lengthM/terrainMix tidak sesuai panjang poliline aktual (>5% atau >50 m), hitung ulang
 * lengthM, skalakan buildCost & segLaa.buildCost secara proporsional, dan normalkan
 * terrainMix ke panjang aktual — sehingga biaya upgrade kembali proporsional (bukan 4x).
 * Segmen lain tidak disentuh agar save/fixture lama tetap identik.
 */
function repairSegmentMetrics(record: Record<string, unknown>): Record<string, unknown> {
  const segmentsRaw = record['segments'];
  if (!Array.isArray(segmentsRaw)) return record;
  const nodesRaw = Array.isArray(record['nodes']) ? record['nodes'] : [];
  const stationsRaw = Array.isArray(record['stations']) ? record['stations'] : [];
  const depotsRaw = Array.isArray(record['depots']) ? record['depots'] : [];
  const gardusRaw = Array.isArray(record['gardus']) ? record['gardus'] : [];

  const stationNodeIds = new Set<string>();
  for (const st of stationsRaw) {
    if (isRecord(st) && typeof st['nodeId'] === 'string') stationNodeIds.add(st['nodeId']);
  }
  const depotNodeIds = new Set<string>();
  for (const dp of depotsRaw) {
    if (isRecord(dp) && typeof dp['nodeId'] === 'string') depotNodeIds.add(dp['nodeId']);
  }
  const garduNodeIds = new Set<string>();
  for (const g of gardusRaw) {
    if (!isRecord(g)) continue;
    const nodeId = g['nodeId'];
    const status = g['status'];
    if (typeof nodeId === 'string' && status !== 'removed') garduNodeIds.add(nodeId);
  }
  const nodeIds = new Set<string>();
  const nodeKind = new Map<string, string>();
  for (const node of nodesRaw) {
    if (!isRecord(node) || typeof node['id'] !== 'string') continue;
    nodeIds.add(node['id']);
    nodeKind.set(node['id'], typeof node['kind'] === 'string' ? node['kind'] : 'junction');
  }

  const degreeByNode = new Map<string, number>();
  for (const seg of segmentsRaw) {
    if (!isRecord(seg)) continue;
    if (seg['status'] !== 'active') continue;
    for (const key of ['fromNodeId', 'toNodeId'] as const) {
      const id = seg[key];
      if (typeof id === 'string') degreeByNode.set(id, (degreeByNode.get(id) ?? 0) + 1);
    }
  }
  const inlineGarduNode = (nodeId: unknown): boolean => {
    if (typeof nodeId !== 'string' || !nodeIds.has(nodeId)) return false;
    if (stationNodeIds.has(nodeId) || depotNodeIds.has(nodeId)) return false;
    const kind = nodeKind.get(nodeId);
    if (kind === 'station' || kind === 'depot' || kind === 'buffer') return false;
    if ((degreeByNode.get(nodeId) ?? 0) !== 2) return false;
    return garduNodeIds.has(nodeId);
  };

  const metaRaw = isRecord(record['meta']) ? record['meta'] : {};
  const difficulty: Difficulty =
    metaRaw['difficulty'] === 'Easy' || metaRaw['difficulty'] === 'Hard'
      ? metaRaw['difficulty']
      : 'Normal';
  const segLaaRaw = Array.isArray(record['segLaa']) ? record['segLaa'] : null;
  const laaUpdates = new Map<string, number>();
  let segmentsChanged = false;

  const fixedSegments = segmentsRaw.map((seg) => {
    if (!isRecord(seg)) return seg;
    const touchesInline =
      inlineGarduNode(seg['fromNodeId']) || inlineGarduNode(seg['toNodeId']);
    if (!touchesInline) return seg;
    const from = parseCoord(seg['from']);
    const to = parseCoord(seg['to']);
    const geometryRaw = seg['geometry'];
    let geometry: Coord[] = [];
    if (Array.isArray(geometryRaw)) {
      for (const point of geometryRaw) {
        const parsed = parseCoord(point);
        if (parsed) geometry.push(parsed);
      }
    }
    if (geometry.length < 2) {
      if (!from || !to) return seg;
      geometry = [from, to];
    }
    const geomLen = polylineLength(geometry);
    if (!(geomLen > 1)) return seg;
    const storedLen =
      typeof seg['lengthM'] === 'number' && Number.isFinite(seg['lengthM']) ? seg['lengthM'] : 0;
    const lenMismatch =
      !(storedLen > 0) || Math.abs(storedLen - geomLen) > Math.max(50, geomLen * 0.05);
    const mix = parseTerrainMix(seg['terrainMix']);
    const mixTotal = mix.reduce((sum, share) => sum + share.lengthM, 0);
    const mixMismatch = mix.length > 0 && Math.abs(mixTotal - geomLen) > Math.max(50, geomLen * 0.05);
    const structure = (seg['structure'] as Segment['structure']) ?? 'atGrade';
    if (!lenMismatch && !mixMismatch) {
      // Perbaiki LAA buildCost yang terduplikasi bila jelas berbeda dari biaya wajarnya.
      if (segLaaRaw && typeof seg['id'] === 'string') {
        for (const laa of segLaaRaw) {
          if (!isRecord(laa) || laa['segmentId'] !== seg['id']) continue;
          if (laa['status'] !== 'active') continue;
          const cost = laa['buildCost'];
          if (typeof cost !== 'number' || !(cost > 0)) continue;
          const expected = estimateLaa({ lengthM: geomLen, structure }, difficulty, true).cost;
          if (Math.abs(cost - expected) > Math.max(1_000, expected * 0.05)) {
            laaUpdates.set(String(laa['id']), expected);
          }
        }
      }
      return seg;
    }
    const ratio = storedLen > 0 ? geomLen / storedLen : 1;
    const rawCost = seg['buildCost'];
    const buildCost =
      typeof rawCost === 'number' && Number.isFinite(rawCost)
        ? Math.max(0, Math.round(rawCost * ratio))
        : rawCost;
    if (segLaaRaw && typeof seg['id'] === 'string') {
      for (const laa of segLaaRaw) {
        if (!isRecord(laa) || laa['segmentId'] !== seg['id']) continue;
        if (laa['status'] !== 'active') continue;
        const cost = laa['buildCost'];
        if (typeof cost === 'number' && Number.isFinite(cost)) {
          laaUpdates.set(String(laa['id']), Math.max(0, Math.round(cost * ratio)));
        }
      }
    }
    segmentsChanged = true;
    return {
      ...seg,
      lengthM: geomLen,
      buildCost,
      terrainMix: mix.length > 0 ? normalizeMixLength(mix, geomLen) : seg['terrainMix'],
    };
  });

  let next: Record<string, unknown> = record;
  if (segmentsChanged) next = { ...next, segments: fixedSegments };
  if (segLaaRaw && laaUpdates.size > 0) {
    const fixedLaa = segLaaRaw.map((laa) => {
      if (!isRecord(laa)) return laa;
      const id = typeof laa['id'] === 'string' ? laa['id'] : '';
      const updated = id.length > 0 ? laaUpdates.get(id) : undefined;
      return updated !== undefined ? { ...laa, buildCost: updated } : laa;
    });
    next = { ...next, segLaa: fixedLaa };
  }
  return next;
}

/**
 * 4B3-FIX8 (F8-2): self-heal save lama — stasiun yang duduk di atas badan segmen aktif tetapi
 * belum menjadi `fromNodeId`/`toNodeId` dipotong secara atomik pada load (schema tetap 9).
 */
function repairUnsplitStations(record: Record<string, unknown>): Record<string, unknown> {
  const nodesRaw = record['nodes'];
  const segmentsRaw = record['segments'];
  const stationsRaw = record['stations'];
  if (!Array.isArray(nodesRaw) || !Array.isArray(segmentsRaw) || !Array.isArray(stationsRaw)) {
    return record;
  }
  try {
    const nodes = [...(nodesRaw as TrackNode[])];
    let segments = [...(segmentsRaw as Segment[])];
    const stations = [...(stationsRaw as Station[])];
    let seq = createIdSeq(typeof record['nextEntitySeq'] === 'number' ? (record['nextEntitySeq'] as number) : 0);
    let changed = false;
    const segLaaRaw = Array.isArray(record['segLaa']) ? [...(record['segLaa'] as SegLaa[])] : null;
    let segLaa: SegLaa[] | null = segLaaRaw;
    for (let si = 0; si < stations.length; si += 1) {
      const station = stations[si] as Station;
      if (!station.nodeId) continue;
      if (station.status === 'removed') continue;
      const attached = segments.some(
        (seg) => seg.status === 'active' && (seg.fromNodeId === station.nodeId || seg.toNodeId === station.nodeId),
      );
      if (attached) continue;
      const nodeIndex = nodes.findIndex((node) => node.id === station.nodeId);
      if (nodeIndex < 0) continue;
      const node = nodes[nodeIndex] as TrackNode;
      let targetIndex = -1;
      let alongM = 0;
      let splitPoint: Coord | null = null;
      for (let i = 0; i < segments.length; i += 1) {
        const seg = segments[i] as Segment;
        if (seg.status !== 'active') continue;
        if (seg.fromNodeId === station.nodeId || seg.toNodeId === station.nodeId) continue;
        const geometry = segmentGeometryPoints(seg);
        const total = polylineLength(geometry);
        if (total <= 2) continue;
        const proj = projectPointOnPolyline(node.coord, geometry);
        if (proj.distanceM > 60) continue;
        if (proj.alongM < 1 || proj.alongM > total - 1) continue;
        const slice = sliceSegmentGeometryAt(geometry, proj.alongM);
        if (!slice) continue;
        targetIndex = i;
        alongM = proj.alongM;
        splitPoint = slice.splitPoint;
        break;
      }
      if (targetIndex < 0 || !splitPoint) continue;
      const parent = segments[targetIndex] as Segment;
      const geometry = segmentGeometryPoints(parent);
      const slice = sliceSegmentGeometryAt(geometry, alongM);
      if (!slice) continue;
      const firstLen = polylineLength(slice.first);
      const secondLen = polylineLength(slice.second);
      if (firstLen <= 1 || secondLen <= 1) continue;
      const t = firstLen / Math.max(firstLen + secondLen, 1);
      const secondId = allocId(seq, 'seg');
      const firstCost = Math.round(Math.max(0, parent.buildCost) * t);
      const first: Segment = {
        ...parent,
        toNodeId: station.nodeId,
        to: splitPoint,
        lengthM: firstLen,
        buildCost: firstCost,
        upgrade: null,
        geometry: slice.first,
      };
      const second: Segment = {
        ...parent,
        id: secondId,
        fromNodeId: station.nodeId,
        from: splitPoint,
        lengthM: secondLen,
        buildCost: Math.max(0, Math.round(parent.buildCost) - firstCost),
        upgrade: null,
        geometry: slice.second,
      };
      segments.splice(targetIndex, 1, first, second);
      const nextNodes = [...nodes];
      nextNodes[nodeIndex] = { ...node, coord: splitPoint, kind: 'station', stationId: station.id };
      nodes.splice(0, nodes.length, ...nextNodes);
      if (segLaa) {
        const parentLaa = segLaa.find((laa) => laa.segmentId === parent.id && laa.status === 'active');
        if (parentLaa) {
          segLaa = [
            ...segLaa,
            {
              ...parentLaa,
              id: allocId(seq, 'laa'),
              segmentId: secondId,
              constructionProjectId: null,
              powered: false,
              distanceToGarduM: null,
              poweredByGarduId: null,
            },
          ];
        }
      }
      changed = true;
    }
    if (!changed) return record;
    return {
      ...record,
      nodes,
      segments,
      stations,
      ...(segLaa ? { segLaa } : {}),
      nextEntitySeq: seq.next,
    };
  } catch {
    return record;
  }
}

/** Hitung ulang flag konektivitas turunan (connectedToStation, connectedTrackCount). */
function rebuildDerivedConnectivity(record: Record<string, unknown>): Record<string, unknown> {
  const nodes = record['nodes'];
  const segments = record['segments'];
  const stations = record['stations'];
  if (!Array.isArray(nodes) || !Array.isArray(segments) || !Array.isArray(stations)) return record;
  if (nodes.length === 0 && segments.length === 0 && stations.length === 0) return record;
  try {
    const conn = recomputeSegmentConnectivity(
      nodes as ReadonlyArray<TrackNode>,
      segments as ReadonlyArray<Segment>,
      stations as ReadonlyArray<Station>,
    );
    const segmentsChanged = conn.segments.some((seg, index) => seg !== segments[index]);
    const stationsChanged = conn.stations.some((station, index) => station !== stations[index]);
    if (!segmentsChanged && !stationsChanged) return record;
    return {
      ...record,
      segments: segmentsChanged ? conn.segments : segments,
      stations: stationsChanged ? conn.stations : stations,
    };
  } catch {
    // Data rusak: biarkan validateState yang melaporkan pelanggaran.
    return record;
  }
}

/** Hitung ulang status daya LAA dari nodes + segments + gardus + faults (tidak percaya nilai turunan save). */
function rebuildLaaPower(record: Record<string, unknown>): Record<string, unknown> {
  const nodes = record['nodes'];
  const segments = record['segments'];
  const gardus = record['gardus'];
  const segLaa = record['segLaa'];
  const faults = record['faults'];
  if (!Array.isArray(nodes) || !Array.isArray(segments) || !Array.isArray(segLaa)) return record;
  try {
    const nextSegLaa = computeLaaPower(
      nodes as ReadonlyArray<TrackNode>,
      segments as ReadonlyArray<Segment>,
      Array.isArray(gardus) ? (gardus as ReadonlyArray<Gardu>) : [],
      segLaa as ReadonlyArray<SegLaa>,
      Array.isArray(faults) ? (faults as ReadonlyArray<PowerOutFault>) : [],
    );
    const changed = nextSegLaa.some((laa, index) => laa !== segLaa[index]);
    if (!changed) return record;
    const prevVersion = record['electrificationVersion'];
    const version = typeof prevVersion === 'number' && Number.isInteger(prevVersion) ? prevVersion + 1 : 1;
    return {
      ...record,
      segLaa: nextSegLaa,
      electrificationVersion: version,
      electrification: { version, faults: Array.isArray(faults) ? faults : [] },
    };
  } catch {
    // Data rusak: biarkan validateState yang melaporkan pelanggaran.
    return record;
  }
}

/**
 * Bangun ulang blok, sinyal, topologi stasiun, papan kecepatan & seksi single track dari
 * data jaringan + daya LAA (tidak pernah mempercayai struktur turunan yang tersimpan).
 * Save yang versi turunannya sudah segar mempertahankan nomor `signaling.version` agar
 * round-trip serialize → deserialize tetap identik.
 */
/**
 * Lengkapi preferensi `settings.projectPace` (save v5 lama belum punya field ini).
 * Nilai tidak dikenal → fallback bersih ke default engine (`fast`); schemaVersion tetap 5.
 */
function repairProjectPace(record: Record<string, unknown>): Record<string, unknown> {
  const raw = record['settings'];
  const settings = isRecord(raw) ? raw : {};
  const pace = normalizeProjectPace(settings['projectPace']);
  if (settings['projectPace'] === pace) return record;
  return { ...record, settings: { ...settings, projectPace: pace } };
}

function rebuildSignalingStructure(record: Record<string, unknown>): Record<string, unknown> {
  const rawSignaling = record['signaling'];
  try {
    const initial = createInitialSignalingState();
    const normalized = (isRecord(rawSignaling) ? { ...initial, ...rawSignaling } : initial) as unknown as Record<string, unknown>;
    const prepared = { ...record, signaling: normalized } as unknown as GameState;
    // 4B3-FIX6: save dengan graf sinyal lama (tanpa protectedBlockId/upstreamSignalIds atau
    // graphVersion < SIGNALING_GRAPH_VERSION) wajib rebuildBlocks meski versi jaringan sama.
    const rawSignals = isRecord(rawSignaling) && Array.isArray(rawSignaling['signals'])
      ? rawSignaling['signals']
      : null;
    const oldGraph =
      rawSignals === null ||
      rawSignals.some(
        (sig) =>
          !isRecord(sig) ||
          typeof sig['dirSign'] !== 'number' ||
          typeof sig['protectedBlockId'] === 'undefined' ||
          !Array.isArray(sig['upstreamSignalIds']),
      ) ||
      (isRecord(rawSignaling) && rawSignaling['graphVersion'] !== SIGNALING_GRAPH_VERSION);
    const wasStale = !isRecord(rawSignaling) || oldGraph || needsBlockRebuild(prepared);
    const rebuilt = rebuildBlocks(prepared);
    const previousVersion = isRecord(rawSignaling) && typeof rawSignaling['version'] === 'number' ? rawSignaling['version'] : 0;
    const nextSignaling = wasStale ? rebuilt.signaling : { ...rebuilt.signaling, version: previousVersion };
    return { ...record, signaling: nextSignaling } as unknown as Record<string, unknown>;
  } catch {
    // Data rusak: biarkan validateState yang melaporkan pelanggaran.
    return record;
  }
}

/**
 * Perbaiki `depotTrackIndex` yang hilang/null/undefined atau bertabrakan di depo yang sama
 * pada save lama (v5→v9), secara deterministik tanpa mengubah indeks valid yang sudah unik.
 */
function repairDepotTrackIndices(record: Record<string, unknown>): Record<string, unknown> {
  const fleetRaw = record['fleet'];
  if (!isRecord(fleetRaw)) return record;
  const unitsRaw = fleetRaw['units'];
  if (!isRecord(unitsRaw)) return record;
  const coachSetsRaw = isRecord(fleetRaw['coachSets']) ? fleetRaw['coachSets'] : null;
  const depotsRaw = Array.isArray(record['depots']) ? record['depots'] : [];
  const maxTracksByDepot = new Map<string, number>();
  for (const dp of depotsRaw) {
    if (!isRecord(dp) || typeof dp['id'] !== 'string') continue;
    const slots = typeof dp['slots'] === 'number' ? dp['slots'] : 6;
    maxTracksByDepot.set(dp['id'], depotTrackCount({ slots }));
  }

  const units: Record<string, Record<string, unknown>> = {};
  for (const [id, u] of Object.entries(unitsRaw)) {
    units[id] = isRecord(u) ? { ...u } : (u as Record<string, unknown>);
  }
  const coachSets: Record<string, Record<string, unknown>> | null = coachSetsRaw ? {} : null;
  if (coachSets && coachSetsRaw) {
    for (const [id, cs] of Object.entries(coachSetsRaw)) {
      coachSets[id] = isRecord(cs) ? { ...cs } : (cs as Record<string, unknown>);
    }
  }

  const usedByDepot = new Map<string, Set<number>>();
  const claim = (depotId: string, desired: unknown): number => {
    const maxTracks = Math.max(2, maxTracksByDepot.get(depotId) ?? 6);
    let used = usedByDepot.get(depotId);
    if (!used) {
      used = new Set<number>();
      usedByDepot.set(depotId, used);
    }
    if (typeof desired === 'number' && Number.isFinite(desired)) {
      const rounded = Math.round(desired);
      if (rounded >= 1 && rounded <= maxTracks && !used.has(rounded)) {
        used.add(rounded);
        return rounded;
      }
    }
    for (let t = 1; t <= maxTracks; t += 1) {
      if (!used.has(t)) {
        used.add(t);
        return t;
      }
    }
    return 1;
  };

  let changed = false;
  // 1. Alokasikan untuk CoachSet terlebih dahulu (deterministik urut ID).
  if (coachSets) {
    for (const setId of Object.keys(coachSets).sort()) {
      const cs = coachSets[setId];
      if (!cs || cs['attachedLocomotiveId']) continue;
      const depotId = typeof cs['depotId'] === 'string' ? cs['depotId'] : '';
      if (!depotId) continue;
      const idx = claim(depotId, cs['depotTrackIndex']);
      if (cs['depotTrackIndex'] !== idx) {
        cs['depotTrackIndex'] = idx;
        changed = true;
      }
      const coachIds = Array.isArray(cs['coachIds']) ? cs['coachIds'] : [];
      for (const cid of coachIds) {
        if (typeof cid !== 'string') continue;
        const u = units[cid];
        if (u && u['depotTrackIndex'] !== idx) {
          u['depotTrackIndex'] = idx;
          changed = true;
        }
      }
    }
  }

  // 2. Alokasikan untuk unit non-gerbong (lokomotif, KRL, support) yang belum terikat.
  for (const unitId of Object.keys(units).sort()) {
    const u = units[unitId];
    if (!u || u['category'] === 'coach') continue;
    const depotId = typeof u['depotId'] === 'string' ? u['depotId'] : '';
    if (!depotId) continue;
    const idx = claim(depotId, u['depotTrackIndex']);
    if (u['depotTrackIndex'] !== idx) {
      u['depotTrackIndex'] = idx;
      changed = true;
    }
  }

  // 3. Gerbong lepas tanpa CoachSet.
  for (const unitId of Object.keys(units).sort()) {
    const u = units[unitId];
    if (!u || u['category'] !== 'coach') continue;
    if (u['attachedLocomotiveId'] || (typeof u['coachSetId'] === 'string' && coachSets?.[u['coachSetId']])) continue;
    const depotId = typeof u['depotId'] === 'string' ? u['depotId'] : '';
    if (!depotId) continue;
    const idx = claim(depotId, u['depotTrackIndex']);
    if (u['depotTrackIndex'] !== idx) {
      u['depotTrackIndex'] = idx;
      changed = true;
    }
  }

  if (!changed) return record;
  return {
    ...record,
    fleet: {
      ...fleetRaw,
      units,
      ...(coachSets ? { coachSets } : {}),
    },
  };
}

/**
 * Ubah JSON save menjadi GameState tervalidasi.
 * - schemaVersion lebih baru dari aplikasi → ditolak dengan pesan jelas.
 * - schemaVersion lebih lama → rantai migrasi dijalankan.
 * - invariant gagal → ditolak (pemanggil TIDAK menghapus save otomatis).
 */
export function deserializeState(json: string): DeserializeResult {
  let parsed: unknown;
  try {
    parsed = JSON.parse(json) as unknown;
  } catch {
    return fail('parse-error', 'Berkas save rusak: JSON tidak dapat dibaca.');
  }

  if (!isRecord(parsed)) {
    return fail('invalid-envelope', 'Berkas save rusak: envelope tidak valid.');
  }

  const envelopeVersion = parsed['schemaVersion'];
  const rawState = parsed['state'];
  if (typeof envelopeVersion !== 'number' || !Number.isInteger(envelopeVersion) || envelopeVersion < 0) {
    return fail('invalid-envelope', 'Berkas save rusak: schemaVersion tidak valid.');
  }
  if (!isRecord(rawState)) {
    return fail('invalid-envelope', 'Berkas save rusak: state tidak ditemukan.');
  }

  if (envelopeVersion > SAVE_SCHEMA_VERSION) {
    return fail(
      'schema-too-new',
      `Save dibuat oleh versi aplikasi yang lebih baru (skema ${envelopeVersion}); aplikasi ini hanya mendukung skema ${SAVE_SCHEMA_VERSION}.`,
    );
  }

  let stateRecord: Record<string, unknown> = rawState;
  let migratedFrom: number | null = null;

  if (envelopeVersion < SAVE_SCHEMA_VERSION) {
    try {
      const migrated = migrateState(rawState, envelopeVersion);
      stateRecord = migrated.state;
      if (migrated.migrated) migratedFrom = envelopeVersion;
    } catch {
      return fail('migration-failed', `Migrasi save dari skema ${envelopeVersion} gagal.`);
    }
  }

  // Adjacency/flag turunan tidak pernah dipercaya dari save: hitung ulang dari nodes + segments
  // sebelum validasi invariant, sehingga state lama yang flag-nya basi tetap dapat dipulihkan.
  stateRecord = repairSegmentTracks(stateRecord);
  stateRecord = repairSegmentMetrics(stateRecord);
  stateRecord = repairUnsplitStations(stateRecord);
  stateRecord = rebuildDerivedConnectivity(stateRecord);
  stateRecord = rebuildLaaPower(stateRecord);
  stateRecord = repairProjectPace(stateRecord);
  stateRecord = repairDepotTrackIndices(stateRecord);
  stateRecord = rebuildSignalingStructure(stateRecord);

  const validated = validateState(stateRecord);
  if (!validated.ok) {
    return fail(
      'invariant-failed',
      'Save gagal validasi invariant.',
      validated.violations,
    );
  }

  return {
    ok: true,
    state: stateRecord as unknown as GameState,
    schemaVersion: SAVE_SCHEMA_VERSION,
    migratedFrom,
  };
}
