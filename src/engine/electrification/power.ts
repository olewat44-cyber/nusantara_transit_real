/**
 * electrification/power.ts — Perhitungan daya LAA (multi-source Dijkstra, radius 12 km)
 * dan simulasi gangguan powerOut (SYS-04, SYS-11 hook). Murni & deterministik.
 */

import {
  GARDU_POWER_RADIUS_M,
  POWER_OUT_DURATION_MAX_HOURS,
  POWER_OUT_DURATION_MIN_HOURS,
  POWER_OUT_RATE_PER_SEGMENT_PER_MONTH,
  POWER_OUT_REPAIR_COST_MAX,
  POWER_OUT_REPAIR_COST_MIN,
  POWER_OUT_REPAIR_COST_STEP,
  POWER_OUT_SENSOR_COST_MULT,
  POWER_OUT_SENSOR_DURATION_MULT,
  TICKS_PER_HOUR,
  TICKS_PER_MONTH,
} from '../balance';
import { computeLaaDamageMultiplier } from '../fleet/traits';
import { debitCash } from '../economy';
import { nextFloat, nextInt } from '../time/prng';
import type {
  ElectrificationState,
  GameState,
  Gardu,
  PowerOutFault,
  SegLaa,
  Segment,
  SpatialSensor,
  TrackNode,
} from '../types';

export interface PowerSource {
  readonly nodeId: string;
  readonly garduId: string;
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
 * Hitung ulang status daya setiap SegLaa.
 * - Sumber: gardu aktif yang memiliki node rel.
 * - Lintasan: hanya segmen aktif yang memiliki LAA aktif.
 * - distanceToGarduM = min(distNodeA, distNodeB) + panjang segmen; powered bila ≤ 12.000 m
 *   dan tidak ada gangguan powerOut aktif pada segmen tersebut.
 */
export function computeLaaPower(
  nodes: ReadonlyArray<TrackNode>,
  segments: ReadonlyArray<Segment>,
  gardus: ReadonlyArray<Gardu>,
  segLaa: ReadonlyArray<SegLaa>,
  faults: ReadonlyArray<PowerOutFault>,
): ReadonlyArray<SegLaa> {
  const segmentById = new Map<string, Segment>();
  for (const seg of segments) segmentById.set(seg.id, seg);
  const nodeIds = new Set<string>();
  for (const node of nodes) nodeIds.add(node.id);

  // Hanya segmen aktif yang LAA-nya aktif yang dapat menghantarkan daya.
  const activeLaaSegmentIds = new Set<string>();
  for (const laa of segLaa) {
    if (laa.status !== 'active') continue;
    const seg = segmentById.get(laa.segmentId);
    if (seg && seg.status === 'active') activeLaaSegmentIds.add(seg.id);
  }

  const adjacency = new Map<string, Array<{ readonly to: string; readonly lengthM: number }>>();
  const addEdge = (from: string, to: string, lengthM: number): void => {
    const list = adjacency.get(from);
    if (list) list.push({ to, lengthM });
    else adjacency.set(from, [{ to, lengthM }]);
  };
  for (const seg of segments) {
    if (seg.status !== 'active') continue;
    if (!activeLaaSegmentIds.has(seg.id)) continue;
    const lengthM = Math.max(0, seg.lengthM);
    addEdge(seg.fromNodeId, seg.toNodeId, lengthM);
    addEdge(seg.toNodeId, seg.fromNodeId, lengthM);
  }

  // Multi-source Dijkstra dari seluruh gardu aktif (deterministik: tie-break id).
  const dist = new Map<string, DistanceLabel>();
  const visited = new Set<string>();
  const sortedGardus = [...gardus]
    .filter((g) => g.status === 'active' && typeof g.nodeId === 'string' && nodeIds.has(g.nodeId))
    .sort((a, b) => a.id.localeCompare(b.id));
  for (const gardu of sortedGardus) {
    const nodeId = gardu.nodeId as string;
    const better = pickBetter(dist.get(nodeId), 0, gardu.id);
    if (better) dist.set(nodeId, better);
  }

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

  const faultedSegments = new Set<string>();
  for (const fault of faults) {
    if (fault.status === 'active') faultedSegments.add(fault.segmentId);
  }

  return segLaa.map((laa) => {
    let powered = false;
    let distanceToGarduM: number | null = null;
    let poweredByGarduId: string | null = null;
    if (laa.status === 'active') {
      const seg = segmentById.get(laa.segmentId);
      if (seg && seg.status === 'active') {
        const a = dist.get(seg.fromNodeId);
        const b = dist.get(seg.toNodeId);
        let nearest: DistanceLabel | null = null;
        if (a && b) nearest = pickBetter(a, b.distanceM, b.garduId) ?? a;
        else if (a) nearest = a;
        else if (b) nearest = b;
        if (nearest) {
          const total = nearest.distanceM + Math.max(0, seg.lengthM);
          distanceToGarduM = Math.round(total * 1000) / 1000;
          if (total <= GARDU_POWER_RADIUS_M + 1e-6) {
            poweredByGarduId = nearest.garduId;
            powered = !faultedSegments.has(seg.id);
          }
        }
      }
    }
    const prevPowered = laa.powered === true;
    const prevDistance = laa.distanceToGarduM ?? null;
    const prevBy = laa.poweredByGarduId ?? null;
    if (
      prevPowered === powered &&
      prevDistance === distanceToGarduM &&
      prevBy === poweredByGarduId &&
      laa.powered !== undefined &&
      laa.distanceToGarduM !== undefined &&
      laa.poweredByGarduId !== undefined
    ) {
      return laa;
    }
    return {
      ...laa,
      powered,
      distanceToGarduM,
      poweredByGarduId,
    };
  });
}

/** Tulis ulang fault list ke kontainer `faults` + `electrification` secara sinkron. */
export function withFaults(state: GameState, faults: ReadonlyArray<PowerOutFault>): GameState {
  const version = state.electrificationVersion + 1;
  const electrification: ElectrificationState = { version, faults };
  return {
    ...state,
    faults,
    electrification,
    electrificationVersion: version,
  };
}

/** Hitung ulang daya LAA dan simpan ke state (versi turunan naik bila ada perubahan). */
export function recomputeLaaPower(state: GameState): GameState {
  const nextSegLaa = computeLaaPower(
    state.nodes,
    state.segments,
    state.gardus,
    state.segLaa,
    state.faults,
  );
  const changed = nextSegLaa.some((laa, index) => laa !== state.segLaa[index]);
  if (!changed) return state;
  const version = state.electrificationVersion + 1;
  const electrification: ElectrificationState = { version, faults: state.faults };
  return {
    ...state,
    segLaa: nextSegLaa,
    electrification,
    electrificationVersion: version,
  };
}

/** Apakah segmen aktif ter-elektrifikasi (LAA aktif) DAN berdaya (powered === true). */
export function isSegmentElectrifiedAndPowered(state: GameState, segmentId: string): boolean {
  const seg = state.segments.find((s) => s.id === segmentId);
  if (!seg || seg.status !== 'active' || !seg.electrified) return false;
  const laa = state.segLaa.find((l) => l.segmentId === segmentId && l.status === 'active');
  return !!laa && laa.powered === true;
}

/** Apakah segmen aktif ter-elektrifikasi (LAA aktif) tetapi sedang tidak berdaya. */
export function isSegmentElectrifiedUnpowered(state: GameState, segmentId: string): boolean {
  const seg = state.segments.find((s) => s.id === segmentId);
  if (!seg || seg.status !== 'active' || !seg.electrified) return false;
  const laa = state.segLaa.find((l) => l.segmentId === segmentId && l.status === 'active');
  return !!laa && laa.powered !== true;
}

export function hasActiveSensorForSegment(
  sensors: ReadonlyArray<SpatialSensor>,
  segmentId: string,
): boolean {
  return sensors.some((sensor) => sensor.active && sensor.segmentId === segmentId);
}

export interface PowerOutRollResult {
  readonly state: GameState;
  readonly startedFaults: ReadonlyArray<PowerOutFault>;
  readonly resolvedFaults: ReadonlyArray<PowerOutFault>;
}

/**
 * Langkah 5 tick: selesaikan gangguan yang habis durasinya (bayar biaya perbaikan),
 * lalu gulir peluang powerOut baru untuk setiap segmen teraliri yang belum terganggu.
 * Laju = 0,02 per segmen per bulan (TICKS_PER_MONTH = 432.000 tick).
 */
export function stepElectrification(initial: GameState, tickNo: number): PowerOutRollResult {
  let state = initial;
  const resolvedFaults: PowerOutFault[] = [];
  let repairTotal = 0;

  const afterEnd = state.faults.map((fault) => {
    if (fault.status !== 'active' || fault.endsTick > tickNo) return fault;
    repairTotal += fault.repairCost;
    const resolved: PowerOutFault = { ...fault, status: 'resolved', resolvedTick: tickNo };
    resolvedFaults.push(resolved);
    return resolved;
  });
  if (resolvedFaults.length > 0) {
    state = withFaults(state, afterEnd);
    if (repairTotal > 0) {
      state = debitCash(state, repairTotal, 'powerOutRepair', 'Perbaikan gangguan listrik (powerOut)');
    }
    state = recomputeLaaPower(state);
  }

  const risksOn = state.sandbox.operationalRisks !== false;
  const freqMult = Number.isFinite(state.sandbox.minorFaultFreqMult)
    ? Math.max(0, state.sandbox.minorFaultFreqMult)
    : 1;
  // KUJR aktif mengurangi laju kerusakan/gangguan LAA (mis. 0,50 = −50% [PROPOSED]).
  const fleetLaaMult = computeLaaDamageMultiplier(state);
  const perTickRate = (POWER_OUT_RATE_PER_SEGMENT_PER_MONTH / TICKS_PER_MONTH) * freqMult * fleetLaaMult;
  if (!risksOn || perTickRate <= 0) {
    return { state, startedFaults: [], resolvedFaults };
  }

  const faultedSegments = new Set<string>();
  for (const fault of state.faults) {
    if (fault.status === 'active') faultedSegments.add(fault.segmentId);
  }
  const candidates = state.segLaa.filter(
    (laa) => laa.status === 'active' && laa.powered === true && !faultedSegments.has(laa.segmentId),
  );
  if (candidates.length === 0) {
    return { state, startedFaults: [], resolvedFaults };
  }

  let rng = state.rng;
  let nextEntitySeq = state.nextEntitySeq;
  const newFaults: PowerOutFault[] = [];
  const stepMin = Math.max(1, Math.round(POWER_OUT_REPAIR_COST_MIN / POWER_OUT_REPAIR_COST_STEP));
  const stepMax = Math.max(stepMin, Math.round(POWER_OUT_REPAIR_COST_MAX / POWER_OUT_REPAIR_COST_STEP));

  for (const laa of candidates) {
    const roll = nextFloat(rng);
    rng = roll.rng;
    if (roll.value >= perTickRate) continue;

    const hoursStep = nextInt(rng, POWER_OUT_DURATION_MIN_HOURS, POWER_OUT_DURATION_MAX_HOURS);
    rng = hoursStep.rng;
    const costStep = nextInt(rng, stepMin, stepMax);
    rng = costStep.rng;
    const sensorAssisted = hasActiveSensorForSegment(state.sensors, laa.segmentId);
    const baseDuration = hoursStep.value * TICKS_PER_HOUR;
    const durationTicks = sensorAssisted
      ? Math.max(1, Math.round(baseDuration * POWER_OUT_SENSOR_DURATION_MULT))
      : baseDuration;
    const baseCost = costStep.value * POWER_OUT_REPAIR_COST_STEP;
    const repairCost = sensorAssisted
      ? Math.round(baseCost * POWER_OUT_SENSOR_COST_MULT)
      : baseCost;
    const faultId = `fault-${nextEntitySeq}`;
    nextEntitySeq += 1;
    newFaults.push({
      id: faultId,
      segmentId: laa.segmentId,
      garduId: laa.poweredByGarduId ?? null,
      startedTick: tickNo,
      endsTick: tickNo + durationTicks,
      durationTicks,
      repairCost,
      sensorAssisted,
      status: 'active',
      resolvedTick: null,
    });
  }

  if (newFaults.length === 0) {
    return { state, startedFaults: [], resolvedFaults };
  }

  state = {
    ...state,
    rng,
    nextEntitySeq,
  };
  state = withFaults(state, [...state.faults, ...newFaults]);
  state = recomputeLaaPower(state);
  return { state, startedFaults: newFaults, resolvedFaults };
}
