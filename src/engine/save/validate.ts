/**
 * validate.ts — Validator invariant dasar untuk GameState (SYS-13).
 *
 * Aktif di Tahap 1: INV-01 (uang), INV-14 (RNG), INV-15 (waktu/speed).
 * Stub INV-02..INV-13, INV-16..INV-17 disiapkan agar mudah diperluas di tahap berikutnya.
 */

import {
  AUTO_BLOCK_LENGTH_M,
  AUTO_MIN_HEADWAY_SEC,
  FLEET_MODELS,
  GARDU_POWER_RADIUS_M,
  MAX_DEPOT_TRACKS,
  MAX_MIN_HEADWAY_SEC,
  COACH_UNITS_PER_DEPOT_SLOT,
  MAX_SPEED,
  MAX_STATION_TRACKS,
  MIN_DEPOT_TRACKS,
  MIN_SPEED,
  MIN_STATION_TRACKS,
  MONEY_MAX_SAFE,
  SAVE_SCHEMA_VERSION,
  SIGNAL_DEGRADED_DURATION_MAX_HOURS,
  SIGNAL_DEGRADED_MAX_TRAINS_PER_AREA,
  SIGNAL_DEGRADED_REPAIR_COST_MAX,
  SIGNAL_DEGRADED_REPAIR_COST_MIN,
  TICKS_PER_HOUR,
  TICKS_PER_MONTH,
} from '../balance';
import { recomputeSegmentConnectivity } from '../network/graph';
import { computeTimeState } from '../time/calendar';
import type { GameState, Segment, SignalingState, Station, TrackNode } from '../types';

export interface InvariantViolation {
  readonly code: string;
  readonly message: string;
}

export interface ValidationResult {
  readonly ok: boolean;
  readonly violations: ReadonlyArray<InvariantViolation>;
}

export interface InvariantContext {
  readonly state: Record<string, unknown>;
}

export interface InvariantCheck {
  readonly code: string;
  readonly description: string;
  /** true bila invariant terpenuhi. */
  readonly check: (ctx: InvariantContext) => boolean;
  /** Stub belum diaktifkan di Tahap 1. */
  readonly active: boolean;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isSafeMoney(value: unknown): boolean {
  return typeof value === 'number' && Number.isSafeInteger(value) && Math.abs(value) < MONEY_MAX_SAFE;
}

function isUint32(value: unknown): boolean {
  return typeof value === 'number' && Number.isInteger(value) && value >= 0 && value <= 0xffff_ffff;
}

function isFiniteNumber(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value);
}

function isCoord(value: unknown): boolean {
  if (!isRecord(value)) return false;
  return isFiniteNumber(value['lng']) && isFiniteNumber(value['lat']);
}

/** Node id yang ada pada state (array `nodes` valid). */
function nodeIdSet(state: Record<string, unknown>): Set<string> | null {
  const nodes = state['nodes'];
  if (!Array.isArray(nodes)) return null;
  const ids = new Set<string>();
  for (const node of nodes) {
    if (!isRecord(node) || typeof node['id'] !== 'string') return null;
    ids.add(node['id']);
  }
  return ids;
}

function asSegments(state: Record<string, unknown>): ReadonlyArray<Segment> | null {
  return Array.isArray(state['segments']) ? (state['segments'] as ReadonlyArray<Segment>) : null;
}

function asStations(state: Record<string, unknown>): ReadonlyArray<Station> | null {
  return Array.isArray(state['stations']) ? (state['stations'] as ReadonlyArray<Station>) : null;
}

function asNodes(state: Record<string, unknown>): ReadonlyArray<TrackNode> | null {
  return Array.isArray(state['nodes']) ? (state['nodes'] as ReadonlyArray<TrackNode>) : null;
}

/** INV-02: segmen aktif punya panjang, kelas/limit kecepatan, jalur, biaya, dan ujung yang valid. */
function checkActiveSegments(state: Record<string, unknown>): boolean {
  const segments = asSegments(state);
  const nodeIds = nodeIdSet(state);
  if (!segments || !nodeIds) return false;
  for (const seg of segments) {
    if (!isRecord(seg)) return false;
    if (seg.status !== 'active') continue;
    if (typeof seg.id !== 'string' || seg.id.length === 0) return false;
    if (typeof seg.fromNodeId !== 'string' || typeof seg.toNodeId !== 'string') return false;
    if (!nodeIds.has(seg.fromNodeId) || !nodeIds.has(seg.toNodeId)) return false;
    if (seg.fromNodeId === seg.toNodeId) return false;
    if (!isCoord(seg.from) || !isCoord(seg.to)) return false;
    if (!isFiniteNumber(seg.lengthM) || seg.lengthM <= 0) return false;
    if (!isFiniteNumber(seg.speedClassKmh) || seg.speedClassKmh <= 0) return false;
    if (!isFiniteNumber(seg.speedLimitKmh) || seg.speedLimitKmh <= 0) return false;
    if (seg.speedLimitKmh > seg.speedClassKmh) return false;
    if (seg.tracks !== 1 && seg.tracks !== 2) return false;
    if (typeof seg.buildCost !== 'number' || !Number.isSafeInteger(seg.buildCost) || seg.buildCost < 0) {
      return false;
    }
    if (!Array.isArray(seg.terrainMix)) return false;
  }
  return true;
}

/** INV-03: flag connectedToStation & connectedTrackCount konsisten dengan graf yang dihitung ulang. */
function checkConnectivityConsistency(state: Record<string, unknown>): boolean {
  const nodes = asNodes(state);
  const segments = asSegments(state);
  const stations = asStations(state);
  if (!nodes || !segments || !stations) return false;
  for (const seg of segments) {
    if (!isRecord(seg)) return false;
    if (seg.status === 'active') {
      if (typeof seg.fromNodeId !== 'string' || typeof seg.toNodeId !== 'string') return false;
      if (typeof seg.connectedToStation !== 'boolean') return false;
    }
  }
  for (const station of stations) {
    if (!isRecord(station)) return false;
    if (typeof station.connectedTrackCount !== 'number') return false;
  }
  let recomputed: ReturnType<typeof recomputeSegmentConnectivity>;
  try {
    recomputed = recomputeSegmentConnectivity(nodes, segments, stations);
  } catch {
    return false;
  }
  for (let i = 0; i < segments.length; i += 1) {
    const seg = segments[i];
    const expected = recomputed.segments[i];
    if (!seg || !expected) return false;
    if (seg.status === 'active') {
      if (seg.connectedToStation !== expected.connectedToStation) return false;
    } else if (seg.connectedToStation !== expected.connectedToStation) {
      return false;
    }
  }
  for (let i = 0; i < stations.length; i += 1) {
    const station = stations[i];
    const expected = recomputed.stations[i];
    if (!station || !expected) return false;
    if (station.connectedTrackCount !== expected.connectedTrackCount) return false;
  }
  return true;
}

/** INV-04: setiap SegLaa aktif merujuk segmen aktif; bila powered=true maka jarak gardu finite ≤ 12 km. */
function checkLaaConsistency(state: Record<string, unknown>): boolean {
  const segLaa = state['segLaa'];
  const segments = asSegments(state);
  if (!Array.isArray(segLaa) || !segments) return false;
  const activeSegmentIds = new Set<string>();
  for (const seg of segments) {
    if (!isRecord(seg)) return false;
    if (seg.status === 'active' && typeof seg.id === 'string') activeSegmentIds.add(seg.id);
  }
  for (const laa of segLaa) {
    if (!isRecord(laa)) return false;
    if (laa['status'] !== 'active') continue;
    if (typeof laa['segmentId'] !== 'string' || !activeSegmentIds.has(laa['segmentId'])) return false;
    const powered = laa['powered'];
    if (powered !== undefined && typeof powered !== 'boolean') return false;
    const distance = laa['distanceToGarduM'];
    if (distance !== undefined && distance !== null) {
      if (!isFiniteNumber(distance) || distance < 0) return false;
    }
    if (powered === true) {
      if (!isFiniteNumber(distance)) return false;
      if (distance > GARDU_POWER_RADIUS_M + 1e-6) return false;
    }
  }
  return true;
}

/** INV-13: proyek queued/active punya target & payload valid, tanpa proyek ganda pada target sama. */
function checkConstructionProjects(state: Record<string, unknown>): boolean {
  const projects = state['constructionProjects'];
  const nodes = asNodes(state);
  const segments = asSegments(state);
  const stations = asStations(state);
  const depots = state['depots'];
  const gardus = state['gardus'];
  const segLaa = state['segLaa'];
  const sensors = state['sensors'];
  if (
    !Array.isArray(projects) ||
    !nodes ||
    !segments ||
    !stations ||
    !Array.isArray(depots) ||
    !Array.isArray(gardus) ||
    !Array.isArray(segLaa) ||
    !Array.isArray(sensors)
  ) {
    return false;
  }

  const nodeIds = new Set<string>();
  for (const node of nodes) {
    if (!isRecord(node) || typeof node['id'] !== 'string') return false;
    nodeIds.add(node['id']);
  }
  const segmentIds = new Set<string>();
  for (const seg of segments) {
    if (!isRecord(seg) || typeof seg['id'] !== 'string') return false;
    segmentIds.add(seg['id']);
  }
  const stationIds = new Set<string>();
  for (const station of stations) {
    if (!isRecord(station) || typeof station['id'] !== 'string') return false;
    stationIds.add(station['id']);
  }
  const depotIds = new Set<string>();
  for (const depot of depots) {
    if (!isRecord(depot) || typeof depot['id'] !== 'string') return false;
    depotIds.add(depot['id']);
  }
  const garduIds = new Set<string>();
  for (const gardu of gardus) {
    if (!isRecord(gardu) || typeof gardu['id'] !== 'string') return false;
    garduIds.add(gardu['id']);
  }
  const segLaaIds = new Set<string>();
  for (const laa of segLaa) {
    if (!isRecord(laa) || typeof laa['id'] !== 'string') return false;
    segLaaIds.add(laa['id']);
  }
  const sensorIds = new Set<string>();
  for (const sensor of sensors) {
    if (!isRecord(sensor) || typeof sensor['id'] !== 'string') return false;
    sensorIds.add(sensor['id']);
  }

  const pendingTargets = new Set<string>();
  for (const project of projects) {
    if (!isRecord(project)) return false;
    if (project['status'] !== 'queued' && project['status'] !== 'active') continue;
    if (typeof project['id'] !== 'string' || project['id'].length === 0) return false;
    const kind = project['kind'];
    const targetId = project['targetId'];
    if (typeof kind !== 'string' || typeof targetId !== 'string' || targetId.length === 0) return false;
    const totalTicks = project['totalTicks'];
    const remainingTicks = project['remainingTicks'];
    if (typeof totalTicks !== 'number' || !Number.isSafeInteger(totalTicks) || totalTicks < 0) return false;
    if (
      typeof remainingTicks !== 'number' ||
      !Number.isSafeInteger(remainingTicks) ||
      remainingTicks < 0 ||
      remainingTicks > totalTicks
    ) {
      return false;
    }
    const payload = project['payload'];
    if (!isRecord(payload)) return false;
    if (payload['kind'] !== kind) return false;

    if (kind === 'track') {
      if (!Array.isArray(payload['newNodes'])) return false;
      if (!Array.isArray(payload['splits'])) return false;
      const fromNodeId = payload['fromNodeId'];
      const toNodeId = payload['toNodeId'];
      if (typeof fromNodeId !== 'string' || typeof toNodeId !== 'string') return false;
      if (fromNodeId === toNodeId) return false;
      const allNodes = new Set(nodeIds);
      for (const node of payload['newNodes']) {
        if (!isRecord(node) || typeof node['id'] !== 'string') return false;
        allNodes.add(node['id']);
      }
      if (!allNodes.has(fromNodeId) || !allNodes.has(toNodeId)) return false;
      if (targetId !== fromNodeId) return false;
      for (const split of payload['splits']) {
        if (!isRecord(split)) return false;
        const segId = split['segmentId'];
        if (typeof segId !== 'string' || !segmentIds.has(segId)) return false;
        if (typeof split['nodeId'] !== 'string' || !allNodes.has(split['nodeId'])) return false;
        if (!isFiniteNumber(split['alongM']) || split['alongM'] <= 0) return false;
      }
    } else if (kind === 'upgradeTrack') {
      const segmentId = payload['segmentId'];
      if (typeof segmentId !== 'string' || !segmentIds.has(segmentId)) return false;
      if (targetId !== segmentId) return false;
      const segment = segments.find((seg) => seg.id === segmentId);
      if (!segment || segment.status !== 'active') return false;
      const targets = payload['targets'];
      if (targets !== undefined) {
        if (!Array.isArray(targets) || targets.length === 0) return false;
        for (const target of targets) {
          if (!isRecord(target)) return false;
          const targetSegId = target['segmentId'];
          if (typeof targetSegId !== 'string' || !segmentIds.has(targetSegId)) return false;
          if (!isFiniteNumber(target['cost']) || (target['cost'] as number) < 0) return false;
        }
      }
    } else if (kind === 'station' || kind === 'depot') {
      const entityId = kind === 'station' ? payload['stationId'] : payload['depotId'];
      const nodeId = payload['nodeId'];
      const ids = kind === 'station' ? stationIds : depotIds;
      if (typeof entityId !== 'string' || !ids.has(entityId)) return false;
      if (typeof nodeId !== 'string' || !nodeIds.has(nodeId)) return false;
      if (targetId !== entityId) return false;
    } else if (kind === 'upgradeStation' || kind === 'renovation') {
      const stationId = payload['stationId'];
      if (typeof stationId !== 'string' || !stationIds.has(stationId)) return false;
      if (targetId !== stationId) return false;
    } else if (kind === 'upgradeDepot') {
      const depotId = payload['depotId'];
      if (typeof depotId !== 'string' || !depotIds.has(depotId)) return false;
      if (targetId !== depotId) return false;
    } else if (kind === 'laa') {
      const segmentId = payload['segmentId'];
      const segLaaId = payload['segLaaId'];
      if (typeof segmentId !== 'string' || !segmentIds.has(segmentId)) return false;
      if (typeof segLaaId !== 'string' || !segLaaIds.has(segLaaId)) return false;
      if (targetId !== segmentId) return false;
    } else if (kind === 'gardu') {
      const garduId = payload['garduId'];
      const nodeId = payload['nodeId'];
      if (typeof garduId !== 'string' || !garduIds.has(garduId)) return false;
      if (typeof nodeId !== 'string' || !nodeIds.has(nodeId)) return false;
      if (targetId !== garduId) return false;
    } else if (kind === 'sensor') {
      const sensorId = payload['sensorId'];
      const segmentId = payload['segmentId'];
      if (typeof sensorId !== 'string' || !sensorIds.has(sensorId)) return false;
      if (typeof segmentId !== 'string' || !segmentIds.has(segmentId)) return false;
      if (targetId !== sensorId) return false;
    } else {
      // Jenis proyek tahap lanjut tidak boleh muncul di skema Tahap 3A tanpa penanganannya.
      return false;
    }

    // Tidak boleh ada dua proyek queued/active pada target entitas yang sama (track punya target unik sendiri).
    if (kind !== 'track') {
      if (pendingTargets.has(targetId)) return false;
      pendingTargets.add(targetId);
    }
  }
  return true;
}

// ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
// Daftar invariant (INV-01 .. INV-17)
// ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━

export const INVARIANTS: ReadonlyArray<InvariantCheck> = [
  {
    code: 'INV-01',
    description: 'Uang: cash & debt adalah integer rupiah aman; debt ≥ 0; cash ≥ 0 (mode Normal).',
    active: true,
    check: ({ state }) => {
      if (!isSafeMoney(state['cash'])) return false;
      if (!isSafeMoney(state['debt'])) return false;
      if ((state['debt'] as number) < 0) return false;
      const meta = state['meta'];
      if (!isRecord(meta)) return false;
      if (meta['mode'] === 'Normal' && (state['cash'] as number) < 0) return false;
      return true;
    },
  },
  {
    code: 'INV-02',
    description:
      'Rel: segmen aktif punya panjang, kelas & batas kecepatan, jumlah jalur, biaya, dan ujung node yang valid.',
    active: true,
    check: ({ state }) => checkActiveSegments(state),
  },
  {
    code: 'INV-03',
    description:
      'Rel & stasiun: segmen aktif tersambung ke node valid; flag connectedToStation dan connectedTrackCount konsisten dengan graf yang dihitung ulang.',
    active: true,
    check: ({ state }) => checkConnectivityConsistency(state),
  },
  {
    code: 'INV-04',
    description:
      'LAA: setiap SegLaa aktif merujuk segmen aktif; bila powered=true maka jarak ke gardu finite dan ≤ 12.000 m.',
    active: true,
    check: ({ state }) => checkLaaConsistency(state),
  },
  {
    code: 'INV-05',
    description:
      'Armada & depo: unit per depo ≤ kapasitas slot (termasuk delivering); depotId valid; batas gerbong diesel (CC201 ≤ 8); stok JR205 ≤ 40; tautan Kirow valid; kondisi 0..100 & ageDays ≥ 0.',
    active: true,
    check: ({ state }) => checkFleetInvariants(state),
  },
  { code: 'INV-06', description: 'LAA: daya gardu mencukupi segmen terlistriki.', active: false, check: () => true },
  {
    code: 'INV-07',
    description:
      'Sinyal: blok sesuai syarat (auto-350 hanya 2 jalur + LAA berdaya, single track → token), sinyal tanpa referensi mati, seksi single track lengkap.',
    active: true,
    check: ({ state }) => checkSignalingBlocks(state),
  },
  {
    code: 'INV-08',
    description:
      'Okupansi: maksimal satu kereta per blok; rute aktif tidak berbagi blok atau menabrak kereta lain.',
    active: true,
    check: ({ state }) => checkSignalingOccupancy(state),
  },
  {
    code: 'INV-09',
    description:
      'Interlocking & token: headway minimum ≥ 180 dtk, satu pemilik token per seksi single track, gangguan sinyal maksimal satu kereta per area.',
    active: true,
    check: ({ state }) => checkSignalingInterlocking(state),
  },
  { code: 'INV-10', description: 'Trip: waktu berangkat < tiba & berurutan.', active: false, check: () => true },
  { code: 'INV-11', description: 'Penumpang: antrean & naik/turun tidak negatif.', active: false, check: () => true },
  { code: 'INV-12', description: 'Kontrak: progres ≤ target & status valid.', active: false, check: () => true },
  {
    code: 'INV-13',
    description:
      'Proyek konstruksi: proyek queued/active punya target & payload valid, tidak ada proyek ganda pada target yang sama.',
    active: true,
    check: ({ state }) => checkConstructionProjects(state),
  },
  {
    code: 'INV-17',
    description:
      'Layanan: line KRL all_passed, KAJJ manual >=2 stasiun & >=1 gerbong, unit valid, tidak ada unit dipakai 2 layanan, relasi gerbong-lokomotif sinkron.',
    active: true,
    check: ({ state }) => checkServiceInvariants(state),
  },
  {
    code: 'INV-14',
    description: 'RNG: s0 & s1 adalah uint32 valid dan tidak keduanya nol.',
    active: true,
    check: ({ state }) => {
      const rng = state['rng'];
      if (!isRecord(rng)) return false;
      const s0 = rng['s0'];
      const s1 = rng['s1'];
      if (!isUint32(s0) || !isUint32(s1)) return false;
      return !(s0 === 0 && s1 === 0);
    },
  },
  {
    code: 'INV-15',
    description:
      'Waktu: totalTick ≥ 0, turunan kalender konsisten dengan totalTick, speed di [MIN_SPEED, MAX_SPEED].',
    active: true,
    check: ({ state }) => {
      const time = state['time'];
      if (!isRecord(time)) return false;
      const totalTick = time['totalTick'];
      if (typeof totalTick !== 'number' || !Number.isSafeInteger(totalTick) || totalTick < 0) {
        return false;
      }
      const expected = computeTimeState(totalTick);
      const keys = [
        'totalGameSec',
        'dayIndex',
        'dayOfMonth',
        'monthIndex',
        'month',
        'year',
        'hour',
        'minute',
        'second',
        'isWeekend',
        'season',
        'isMonthClose',
        'isNewDay',
      ] as const;
      for (const key of keys) {
        if (time[key] !== expected[key]) return false;
      }
      const speed = state['speed'];
      if (speed !== undefined) {
        if (typeof speed !== 'number' || !Number.isFinite(speed)) return false;
        if (speed < MIN_SPEED || speed > MAX_SPEED) return false;
      }
      return true;
    },
  },
  { code: 'INV-16', description: 'Proyek konstruksi: remainingTicks ≤ totalTicks & ≥ 0.', active: false, check: () => true },
  { code: 'INV-17', description: 'Wilayah: wilayah aktif termasuk dalam unlockedRegions.', active: false, check: () => true },
];

function asSignaling(state: Record<string, unknown>): SignalingState | null {
  const sig = state['signaling'];
  if (!isRecord(sig)) return null;
  if (
    !Array.isArray(sig['blocks']) ||
    !Array.isArray(sig['signals']) ||
    !Array.isArray(sig['testProbes']) ||
    !Array.isArray(sig['routes']) ||
    !Array.isArray(sig['singleTrackSections']) ||
    !Array.isArray(sig['signalDegradedAreas']) ||
    !isRecord(sig['policies']) ||
    !isRecord(sig['blocksBySegment']) ||
    !isRecord(sig['stationTopologies']) ||
    !isRecord(sig['depotTopologies']) ||
    !isRecord(sig['lastEntryTickByBlock'])
  ) {
    return null;
  }
  return sig as unknown as SignalingState;
}

/** Mode blok yang diharapkan untuk segmen aktif (auto-350 hanya bila 2 jalur & LAA aktif berdaya). */
function expectedBlockMode(state: Record<string, unknown>, seg: Segment): string {
  if (seg.status !== 'active') return '';
  const segLaa = Array.isArray(state['segLaa']) ? (state['segLaa'] as ReadonlyArray<Record<string, unknown>>) : [];
  const powered = segLaa.some(
    (l) => l['segmentId'] === seg.id && l['status'] === 'active' && l['powered'] === true,
  );
  if (seg.tracks === 2 && seg.electrified === true && powered) return 'auto-block-350';
  if (seg.tracks === 1) return 'single-track-token';
  return 'conventional';
}

/**
 * INV-05: armada & kapasitas depo (Tahap 4B1-FIX: gerbong terpisah + nomor sarana unik).
 * - setiap unit merujuk depo valid (bukan removed);
 * - slot depo: 1 unit non-gerbong = 1 slot; gerbong `coach` terangkai = 0 slot tambahan;
 *   gerbong `coach` lepas dikelompokkan ceil(n / 8) slot jalur (≤ kapasitas depo 6..28);
 * - modelId valid; coachCount ≤ maxCoaches (CC201 ≤ 8, CC203 ≤ 12, CC206 ≤ 16);
 * - usedStockByModel JR205 ≤ 40;
 * - tautan Kirow: attachedLocomotiveId untuk KIROW/coach, merujuk lokomotif diesel valid,
 *   relasi dua arah konsisten (`loco.coupledCoachIds` ↔ `coach.attachedLocomotiveId`),
 *   satu lokomotif maksimal satu Kirow;
 * - `fleetNumber` unik di seluruh armada;
 * - condition ∈ [0,100], ageDays ≥ 0.
 */
function checkFleetInvariants(state: Record<string, unknown>): boolean {
  const fleet = state['fleet'];
  const depots = state['depots'];
  if (!isRecord(fleet) || !Array.isArray(depots)) return false;
  const units = fleet['units'];
  const usedStock = fleet['usedStockByModel'];
  if (!isRecord(units) || !isRecord(usedStock)) return false;
  if (typeof fleet['fleetVersion'] !== 'number' || !Number.isFinite(fleet['fleetVersion'])) return false;
  if (fleet['nextSerialByKey'] !== undefined && !isRecord(fleet['nextSerialByKey'])) return false;
  if (isRecord(fleet['nextSerialByKey'])) {
    for (const count of Object.values(fleet['nextSerialByKey'])) {
      if (!isFiniteNumber(count) || count < 0) return false;
    }
  }
  const depotById = new Map<string, Record<string, unknown>>();
  for (const depot of depots) {
    if (!isRecord(depot) || typeof depot['id'] !== 'string') return false;
    depotById.set(depot['id'], depot);
  }
  for (const [modelId, count] of Object.entries(usedStock)) {
    if (typeof count !== 'number' || !Number.isFinite(count) || count < 0) return false;
    const stockLimit = FLEET_MODELS.JR205.stockLimit;
    if (modelId === 'JR205' && stockLimit !== null && count > stockLimit) return false;
  }
  const looseCoachesByDepot = new Map<string, number>();
  const unitSlotsByDepot = new Map<string, number>();
  const unitById = new Map<string, Record<string, unknown>>();
  for (const [unitId, rawUnit] of Object.entries(units)) {
    if (!isRecord(rawUnit)) return false;
    if (rawUnit['id'] !== unitId) return false;
    unitById.set(unitId, rawUnit);
  }
  const attachedLocos = new Set<string>();
  const fleetNumbers = new Set<string>();
  const looseCoachIdsByDepot = new Map<string, Set<string>>();
  for (const rawUnit of unitById.values()) {
    const modelId = rawUnit['modelId'];
    if (typeof modelId !== 'string' || !(modelId in FLEET_MODELS)) return false;
    const spec = FLEET_MODELS[modelId as keyof typeof FLEET_MODELS];
    const status = rawUnit['status'];
    if (
      status !== 'delivering' &&
      status !== 'idle' &&
      status !== 'maintenance' &&
      status !== 'assigned' &&
      status !== 'shunting' &&
      status !== 'retired'
    ) {
      return false;
    }
    const fleetNumber = rawUnit['fleetNumber'];
    if (typeof fleetNumber !== 'string' || fleetNumber.length === 0) return false;
    if (fleetNumbers.has(fleetNumber)) return false;
    fleetNumbers.add(fleetNumber);
    const depotId = rawUnit['depotId'];
    if (typeof depotId !== 'string') return false;
    const depot = depotById.get(depotId);
    if (!depot || depot['status'] === 'removed') return false;
    if (status !== 'retired') {
      if (spec.category === 'coach') {
        if (rawUnit['attachedLocomotiveId'] === null) {
          looseCoachesByDepot.set(depotId, (looseCoachesByDepot.get(depotId) ?? 0) + 1);
          const ids = looseCoachIdsByDepot.get(depotId) ?? new Set<string>();
          ids.add(rawUnit['id'] as string);
          looseCoachIdsByDepot.set(depotId, ids);
        }
      } else {
        unitSlotsByDepot.set(depotId, (unitSlotsByDepot.get(depotId) ?? 0) + 1);
      }
    }
    const condition = rawUnit['condition'];
    if (!isFiniteNumber(condition) || condition < 0 || condition > 100) return false;
    const ageDays = rawUnit['ageDays'];
    if (!isFiniteNumber(ageDays) || ageDays < 0) return false;
    const coachCount = rawUnit['coachCount'];
    if (!isFiniteNumber(coachCount) || !Number.isInteger(coachCount) || coachCount < 0) return false;
    if (spec.maxCoaches > 0 && coachCount > spec.maxCoaches) return false;
    const formationCars = rawUnit['formationCars'];
    if (!isFiniteNumber(formationCars) || !Number.isInteger(formationCars) || formationCars < 0) return false;

    // Rangkaian gerbong: relasi dua arah yang konsisten.
    if (rawUnit['coupledCoachIds'] !== undefined) {
      const coupled = rawUnit['coupledCoachIds'];
      if (!Array.isArray(coupled)) return false;
      if (spec.category !== 'diesel' && coupled.length > 0) return false;
      if (spec.maxCoaches > 0 && coupled.length > spec.maxCoaches) return false;
      if (coachCount !== coupled.length) return false;
      for (const coachId of coupled) {
        if (typeof coachId !== 'string') return false;
        if (coachId === rawUnit['id']) return false;
        const coach = unitById.get(coachId);
        if (!coach) return false;
        if (coach['category'] !== 'coach') return false;
        if (coach['attachedLocomotiveId'] !== rawUnit['id']) return false;
        if (coach['depotId'] !== depotId) return false;
      }
    }

    const attached = rawUnit['attachedLocomotiveId'];
    if (attached !== null) {
      if (modelId !== 'KIROW' && spec.category !== 'coach') return false;
      if (typeof attached !== 'string' || attached === rawUnit['id']) return false;
      const loco = unitById.get(attached);
      if (!loco) return false;
      const locoModelId = loco['modelId'];
      if (typeof locoModelId !== 'string' || !(locoModelId in FLEET_MODELS)) return false;
      if (FLEET_MODELS[locoModelId as keyof typeof FLEET_MODELS].category !== 'diesel') return false;
      if (spec.category === 'coach') {
        const coupled = Array.isArray(loco['coupledCoachIds'])
          ? (loco['coupledCoachIds'] as ReadonlyArray<unknown>)
          : [];
        if (!coupled.includes(rawUnit['id'])) return false;
      } else {
        // KIROW: satu lokomotif maksimal menarik satu Kirow.
        if (attachedLocos.has(attached)) return false;
        attachedLocos.add(attached);
      }
    }
  }
  const depotIds = new Set<string>([...unitSlotsByDepot.keys(), ...looseCoachesByDepot.keys()]);
  const fleetRawSets = isRecord(fleet['coachSets']) ? (fleet['coachSets'] as Record<string, unknown>) : {};
  for (const depotId of depotIds) {
    const depot = depotById.get(depotId);
    if (!depot) return false;
    const slotsRaw =
      typeof depot['slots'] === 'number' && Number.isFinite(depot['slots'])
        ? Math.round(depot['slots'])
        : MIN_DEPOT_TRACKS;
    const capacity = Math.min(MAX_DEPOT_TRACKS, Math.max(MIN_DEPOT_TRACKS, slotsRaw));
    let coachSlots = 0;
    const counted = new Set<string>();
    const looseIds = looseCoachIdsByDepot.get(depotId) ?? new Set<string>();
    for (const rawSet of Object.values(fleetRawSets)) {
      if (!isRecord(rawSet) || rawSet['depotId'] !== depotId) continue;
      if (rawSet['attachedLocomotiveId'] !== null) continue;
      const ids = Array.isArray(rawSet['coachIds']) ? (rawSet['coachIds'] as string[]) : [];
      const live = ids.filter((id) => looseIds.has(id));
      if (live.length === 0) continue;
      for (const id of live) counted.add(id);
      coachSlots += Math.ceil(live.length / COACH_UNITS_PER_DEPOT_SLOT);
    }
    let ungrouped = 0;
    for (const id of looseIds) if (!counted.has(id)) ungrouped += 1;
    coachSlots += Math.ceil(ungrouped / COACH_UNITS_PER_DEPOT_SLOT);
    const used = (unitSlotsByDepot.get(depotId) ?? 0) + coachSlots;
    if (used > capacity) return false;
  }
  return true;
}

/** INV-07: blok sesuai syarat, sinyal tanpa referensi mati, seksi single track lengkap. */
function checkSignalingBlocks(state: Record<string, unknown>): boolean {
  const sig = asSignaling(state);
  const segments = asSegments(state);
  const stations = asStations(state);
  if (!sig || !segments || !stations) return false;
  if (sig.enabled !== true) return false;
  const blocksById = new Map(sig.blocks.map((b) => [b.id, b]));
  const signalIds = new Set(sig.signals.map((s) => s.id));
  if (blocksById.size !== sig.blocks.length) return false;
  if (signalIds.size !== sig.signals.length) return false;

  // Referensi sinyal & transisi blok tidak boleh mati.
  for (const block of sig.blocks) {
    if (typeof block.lengthM !== 'number' || !(block.lengthM >= 0)) return false;
    if (!(block.startOffsetM >= 0 && block.endOffsetM >= block.startOffsetM)) return false;
    for (const sid of block.signalIds) if (!signalIds.has(sid)) return false;
    for (const t of [...block.nextFwd, ...block.nextBwd]) {
      if (!blocksById.has(t.blockId) || !signalIds.has(t.signalId)) return false;
      if (t.direction !== 1 && t.direction !== -1) return false;
    }
  }
  for (const signal of sig.signals) {
    if (signal.blockId !== null && !blocksById.has(signal.blockId)) return false;
    for (const bid of signal.governedBlockIds) if (!blocksById.has(bid)) return false;
    for (const bid of signal.branchBlockIds) if (!blocksById.has(bid)) return false;
    for (const sid of signal.nextSignalIds) if (!signalIds.has(sid)) return false;
    for (const bid of signal.nextBlockIds) if (bid !== '' && !blocksById.has(bid)) return false;
  }

  // Blok segmen aktif sesuai mode & panjangnya.
  for (const seg of segments) {
    if (seg.status !== 'active') continue;
    const expected = expectedBlockMode(state, seg);
    const ids = sig.blocksBySegment[seg.id];
    if (!Array.isArray(ids) || ids.length === 0) return false;
    const segBlocks = ids.map((id) => blocksById.get(id));
    if (segBlocks.some((b) => !b || b.segmentId !== seg.id)) return false;
    const valid = segBlocks as ReadonlyArray<NonNullable<(typeof segBlocks)[number]>>;
    if (valid.some((b) => b.blockMode !== expected)) return false;
    if (expected === 'auto-block-350') {
      for (const lane of ['fwd', 'bwd'] as const) {
        const laneBlocks = valid.filter((b) => b.lane === lane).sort((a, b) => a.startOffsetM - b.startOffsetM);
        if (laneBlocks.length === 0) return false;
        let cursor = 0;
        for (const b of laneBlocks) {
          if (Math.abs(b.startOffsetM - cursor) > 1e-6) return false;
          if (b.lengthM > AUTO_BLOCK_LENGTH_M + 100 + 1e-6) return false;
          cursor = b.endOffsetM;
        }
        if (Math.abs(cursor - seg.lengthM) > 1e-3) return false;
      }
    } else if (expected === 'single-track-token') {
      if (valid.length !== 1) return false;
      const only = valid[0];
      if (!only || only.lane !== 'both') return false;
      if (Math.abs(only.lengthM - seg.lengthM) > 1e-3) return false;
    } else {
      if (valid.length !== 2) return false;
      for (const lane of ['fwd', 'bwd'] as const) {
        const laneBlocks = valid.filter((b) => b.lane === lane);
        if (laneBlocks.length !== 1) return false;
        if (Math.abs((laneBlocks[0]?.lengthM ?? 0) - seg.lengthM) > 1e-3) return false;
      }
    }
  }

  // Topologi stasiun aktif merujuk blok & sinyal yang ada (jalur peron 2..6).
  for (const st of stations) {
    if (st.status !== 'active' || !st.nodeId) continue;
    const topo = sig.stationTopologies[st.id];
    if (!topo) return false;
    for (const bid of [...topo.throughBlockIds, ...topo.platformBlockIds, ...topo.sidingBlockIds]) {
      if (!blocksById.has(bid)) return false;
    }
    for (const sid of [...topo.entrySignalIds, ...topo.throughSignalIds, ...topo.exitSignalIds]) {
      if (!signalIds.has(sid)) return false;
    }
    if (st.platformTracks < MIN_STATION_TRACKS || st.platformTracks > MAX_STATION_TRACKS) return false;
    const expectedPlatforms = Math.max(MIN_STATION_TRACKS, Math.round(st.platformTracks));
    if (topo.platformBlockIds.length !== expectedPlatforms) return false;
  }

  // Topologi depo aktif merujuk blok & sinyal yang ada (jalur/slot 6..28).
  const rawDepots = Array.isArray(state['depots']) ? (state['depots'] as ReadonlyArray<Record<string, unknown>>) : [];
  for (const dp of rawDepots) {
    const dpId = dp['id'];
    const dpStatus = dp['status'];
    const dpNodeId = dp['nodeId'];
    if (typeof dpId !== 'string' || dpStatus !== 'active' || typeof dpNodeId !== 'string') continue;
    const topo = sig.depotTopologies[dpId];
    if (!topo) return false;
    for (const bid of [...topo.leadBlockIds, ...topo.trackBlockIds]) {
      if (!blocksById.has(bid)) return false;
    }
    for (const sid of [...topo.entrySignalIds, ...topo.exitSignalIds]) {
      if (!signalIds.has(sid)) return false;
    }
    const rawSlots = typeof dp['slots'] === 'number' && Number.isFinite(dp['slots']) ? Math.round(dp['slots']) : MIN_DEPOT_TRACKS;
    const expectedTracks = Math.min(MAX_DEPOT_TRACKS, Math.max(MIN_DEPOT_TRACKS, rawSlots));
    if (topo.trackBlockIds.length !== expectedTracks) return false;
    if (topo.trackCount !== expectedTracks) return false;
  }

  // Seksi single track: satu per segmen single-token, tanpa seksi liar.
  const singleSegIds = new Set(
    segments
      .filter((s) => s.status === 'active' && expectedBlockMode(state, s) === 'single-track-token')
      .map((s) => s.id),
  );
  const seenSeg = new Set<string>();
  for (const section of sig.singleTrackSections) {
    if (!singleSegIds.has(section.segmentId)) return false;
    if (seenSeg.has(section.segmentId)) return false;
    seenSeg.add(section.segmentId);
    const block = blocksById.get(section.blockId);
    if (!block || block.segmentId !== section.segmentId) return false;
  }
  if (seenSeg.size !== singleSegIds.size) return false;
  return true;
}

/** INV-08: okupansi — maksimal 1 kereta per blok; rute aktif tidak berbagi blok / menabrak kereta lain. */
function checkSignalingOccupancy(state: Record<string, unknown>): boolean {
  const sig = asSignaling(state);
  if (!sig) return false;
  const blocksById = new Map(sig.blocks.map((b) => [b.id, b]));
  const occupied = new Map<string, string>();
  for (const probe of sig.testProbes) {
    if (!blocksById.has(probe.blockId)) return false;
    if (probe.status === 'arrived') continue;
    if (occupied.has(probe.blockId)) return false;
    occupied.set(probe.blockId, probe.id);
    const block = blocksById.get(probe.blockId);
    if (!block) return false;
    if (!(probe.offsetM >= -1e-6 && probe.offsetM <= block.lengthM + 1e-6)) return false;
    if (!Number.isFinite(probe.speedMs) || probe.speedMs < -1e-9) return false;
  }
  const reservedBy = new Map<string, string>();
  for (const route of sig.routes) {
    if (route.steps.length === 0) return false;
    if (route.status !== 'active') {
      if (route.status === 'pending' && route.reservedUpToIndex >= route.firstReservedIndex) return false;
      continue;
    }
    if (route.firstReservedIndex < 0) return false;
    if (route.reservedUpToIndex >= route.steps.length) return false;
    if (route.currentIndex < route.firstReservedIndex || route.currentIndex > route.reservedUpToIndex) return false;
    for (let i = route.firstReservedIndex; i <= route.reservedUpToIndex; i += 1) {
      const step = route.steps[i];
      if (!step || !blocksById.has(step.blockId)) return false;
      const other = reservedBy.get(step.blockId);
      if (other !== undefined && other !== route.id) return false;
      reservedBy.set(step.blockId, route.id);
      const occ = occupied.get(step.blockId);
      if (occ !== undefined && occ !== route.trainId) return false;
    }
  }
  return true;
}

/** INV-09: interlocking/token/kebijakan — headway ≥ 180 dtk, token 1 pemilik, degraded maks 1 kereta/area. */
function checkSignalingInterlocking(state: Record<string, unknown>): boolean {
  const sig = asSignaling(state);
  if (!sig) return false;
  const policies = sig.policies;
  if (!Number.isFinite(policies.minHeadwaySec)) return false;
  if (policies.minHeadwaySec < AUTO_MIN_HEADWAY_SEC || policies.minHeadwaySec > MAX_MIN_HEADWAY_SEC) return false;
  if (!['auto', 'prefer-fwd', 'prefer-bwd'].includes(policies.crossingPolicy)) return false;
  if (!Array.isArray(policies.priorityOrder) || policies.priorityOrder.length === 0) return false;
  for (const cls of policies.priorityOrder) {
    if (cls !== 'KAJJ' && cls !== 'KRL') return false;
  }
  const probeById = new Map(sig.testProbes.map((p) => [p.id, p]));
  const blocksById = new Map(sig.blocks.map((b) => [b.id, b]));
  const activeRouteByTrain = new Map<string, (typeof sig.routes)[number]>();
  for (const route of sig.routes) {
    if (route.status === 'active' && !activeRouteByTrain.has(route.trainId)) activeRouteByTrain.set(route.trainId, route);
  }
  for (const section of sig.singleTrackSections) {
    const ownerId = section.tokenOwnerTrainId;
    if (ownerId === null) continue;
    const probe = probeById.get(ownerId);
    if (!probe || probe.status === 'arrived') return false;
    const route = activeRouteByTrain.get(ownerId);
    let covers = probe.blockId === section.blockId;
    if (route) {
      for (let i = route.firstReservedIndex; i <= route.reservedUpToIndex; i += 1) {
        if (route.steps[i]?.blockId === section.blockId) covers = true;
      }
    }
    if (!covers) return false;
  }
  const activeAreas = sig.signalDegradedAreas.filter((a) => a.status === 'active');
  const seenAreas = new Set<string>();
  for (const area of activeAreas) {
    if (seenAreas.has(area.areaId)) return false;
    seenAreas.add(area.areaId);
    if (area.affectedSegmentIds.length === 0) return false;
    if (!(area.durationTicks > 0) || area.durationTicks > SIGNAL_DEGRADED_DURATION_MAX_HOURS * TICKS_PER_HOUR) return false;
    if (area.endsTick !== area.startedTick + area.durationTicks) return false;
    if (area.repairCost < SIGNAL_DEGRADED_REPAIR_COST_MIN || area.repairCost > SIGNAL_DEGRADED_REPAIR_COST_MAX) {
      return false;
    }
    if (area.repairCost % 10_000_000_000 !== 0) return false;
    let trainsInArea = 0;
    for (const probe of sig.testProbes) {
      if (probe.status === 'arrived') continue;
      const block = blocksById.get(probe.blockId);
      if (block?.segmentId && area.affectedSegmentIds.includes(block.segmentId)) trainsInArea += 1;
    }
    if (trainsInArea > SIGNAL_DEGRADED_MAX_TRAINS_PER_AREA) return false;
  }
  return true;
}

function checkServiceInvariants(state: Record<string, unknown>): boolean {
  const services = state['services'];
  const fleet = state['fleet'];
  if (!isRecord(services) || !isRecord(fleet)) return false;
  const lines = services['lines'];
  const runs = services['activeRuns'];
  if (!isRecord(lines) || !isRecord(runs)) return false;
  if (typeof services['nextServiceSeq'] !== 'number' || !Number.isFinite(services['nextServiceSeq'])) return false;
  const units = isRecord(fleet['units']) ? (fleet['units'] as Record<string, unknown>) : {};
  const unitIds = new Set(Object.keys(units));
  const usedUnits = new Set<string>();
  for (const [lineId, rawLine] of Object.entries(lines)) {
    if (!isRecord(rawLine) || rawLine['id'] !== lineId) return false;
    const kind = rawLine['kind'];
    const stopMode = rawLine['stopMode'];
    if (kind !== 'krl' && kind !== 'kajj') return false;
    if (kind === 'krl' && stopMode !== 'all_passed') return false;
    if (kind === 'kajj' && stopMode !== 'manual') return false;
    const stops = rawLine['stopStationIds'];
    const segments = rawLine['routeSegments'];
    if (!Array.isArray(stops) || !Array.isArray(segments)) return false;
    if (new Set(stops).size < 2) return false;
  }
  for (const [runId, rawRun] of Object.entries(runs)) {
    if (!isRecord(rawRun) || rawRun['id'] !== runId) return false;
    const lineId = rawRun['lineId'];
    if (typeof lineId !== 'string' || !isRecord(lines[lineId])) return false;
    const line = lines[lineId] as Record<string, unknown>;
    const kind = rawRun['kind'];
    const phase = rawRun['phase'];
    if (kind !== 'krl' && kind !== 'kajj') return false;
    const krlUnitId = rawRun['krlUnitId'];
    const locomotiveId = rawRun['locomotiveId'];
    const coachIds = rawRun['coachIds'];
    if (!Array.isArray(coachIds)) return false;
    if (kind === 'krl') {
      if (typeof krlUnitId !== 'string' || !unitIds.has(krlUnitId)) return false;
      const unit = units[krlUnitId];
      if (!isRecord(unit) || unit['category'] !== 'krl') return false;
      if (usedUnits.has(krlUnitId)) return false;
      usedUnits.add(krlUnitId);
    } else {
      if (coachIds.length < 1) return false;
      for (const coachId of coachIds) {
        if (typeof coachId !== 'string' || !unitIds.has(coachId)) return false;
        const coach = units[coachId];
        if (!isRecord(coach) || coach['category'] !== 'coach') return false;
        if (usedUnits.has(coachId)) return false;
        usedUnits.add(coachId);
      }
      if (phase !== 'waiting_loco') {
        if (typeof locomotiveId !== 'string' || !unitIds.has(locomotiveId)) return false;
        const loco = units[locomotiveId];
        if (!isRecord(loco) || loco['category'] !== 'diesel') return false;
        if (usedUnits.has(locomotiveId)) return false;
        usedUnits.add(locomotiveId);
        const spec = FLEET_MODELS[loco['modelId'] as keyof typeof FLEET_MODELS];
        if (!spec) return false;
        const coupled = Array.isArray(loco['coupledCoachIds']) ? (loco['coupledCoachIds'] as unknown[]) : [];
        if (coupled.length > spec.maxCoaches) return false;
        if (phase !== 'fetching_coaches' && phase !== 'coupling' && phase !== 'shunting_pull_out' && phase !== 'shunting_reverse' && phase !== 'shunting_approach') {
          if (coupled.length !== coachIds.length) return false;
          for (const coachId of coachIds) {
            const coach = units[coachId as string];
            if (!isRecord(coach) || coach['attachedLocomotiveId'] !== locomotiveId) return false;
          }
        }
      }
    }
    if (typeof line['kind'] === 'string' && line['kind'] !== kind) return false;
  }
  return true;
}

// ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
// Validasi struktur dasar + invariant aktif
// ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━

const REQUIRED_OBJECT_FIELDS = [
  'meta',
  'time',
  'rng',
  'sandbox',
  'ledger',
  'ledgerMonth',
  'budgetEnvelope',
  'electrification',
  'signaling',
  'fleet',
  'services',
] as const;
const REQUIRED_ARRAY_FIELDS = [
  'nodes',
  'switches',
  'segments',
  'stations',
  'depots',
  'trainsets',
  'routes',
  'routeRequests',
  'trips',
  'stopTimes',
  'gardus',
  'segLaa',
  'sensors',
  'faults',
  'stationQueues',
  'contracts',
  'mitigations',
  'constructionProjects',
  'activeEvents',
  'unlockedRegions',
] as const;

export function validateState(state: unknown): ValidationResult {
  const violations: InvariantViolation[] = [];

  if (!isRecord(state)) {
    return { ok: false, violations: [{ code: 'STRUCT', message: 'State bukan objek.' }] };
  }

  if (state['schemaVersion'] !== SAVE_SCHEMA_VERSION) {
    violations.push({
      code: 'STRUCT',
      message: `schemaVersion tidak sesuai (diharapkan ${SAVE_SCHEMA_VERSION}).`,
    });
  }

  for (const field of REQUIRED_OBJECT_FIELDS) {
    if (!isRecord(state[field])) {
      violations.push({ code: 'STRUCT', message: `Field '${field}' tidak ada atau bukan objek.` });
    }
  }
  for (const field of REQUIRED_ARRAY_FIELDS) {
    if (!Array.isArray(state[field])) {
      violations.push({ code: 'STRUCT', message: `Field '${field}' tidak ada atau bukan array.` });
    }
  }
  const budgetEnvelope = state['budgetEnvelope'];
  if (isRecord(budgetEnvelope)) {
    const baseBudget = budgetEnvelope['baseBudget'];
    if (typeof baseBudget !== 'number' || !Number.isSafeInteger(baseBudget) || baseBudget < 0) {
      violations.push({ code: 'STRUCT', message: "Field 'budgetEnvelope.baseBudget' tidak valid." });
    }
    if (!isRecord(budgetEnvelope['spent'])) {
      violations.push({ code: 'STRUCT', message: "Field 'budgetEnvelope.spent' tidak valid." });
    }
  }
  const ledgerMonth = state['ledgerMonth'];
  if (isRecord(ledgerMonth)) {
    if (!Array.isArray(ledgerMonth['entries'])) {
      violations.push({ code: 'STRUCT', message: "Field 'ledgerMonth.entries' tidak valid." });
    }
    if (typeof ledgerMonth['monthIndex'] !== 'number') {
      violations.push({ code: 'STRUCT', message: "Field 'ledgerMonth.monthIndex' tidak valid." });
    }
  }
  if (violations.length > 0) {
    return { ok: false, violations };
  }

  for (const invariant of INVARIANTS) {
    if (!invariant.active) continue;
    let passed: boolean;
    try {
      passed = invariant.check({ state });
    } catch {
      passed = false;
    }
    if (!passed) {
      violations.push({ code: invariant.code, message: invariant.description });
    }
  }

  return { ok: violations.length === 0, violations };
}

/** Validator dengan tipe sempit (setelah validateState lolos). */
export type ValidatedState = GameState;

/** Bulan penuh pertama (dipakai uji batas bulan). */
export const FIRST_MONTH_CLOSE_TICK = TICKS_PER_MONTH;
