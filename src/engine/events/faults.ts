/**
 * events/faults.ts — Gangguan persinyalan `signalDegraded` (SYS-11) & catatan event sinyal.
 *
 * Parameter wajib: laju 0,01/area/bulan, durasi 2–12 jam, biaya perbaikan Rp50–200 M
 * (langkah Rp10 M), batas 40 km/j, headway 600 dtk, maksimal 1 kereta/area.
 * Murni & deterministik: keacakan hanya dari state.rng; waktu dari tickNo.
 */

import {
  SIGNAL_DEGRADED_DURATION_MAX_HOURS,
  SIGNAL_DEGRADED_DURATION_MIN_HOURS,
  SIGNAL_DEGRADED_MAX_TRAINS_PER_AREA,
  SIGNAL_DEGRADED_RATE_PER_AREA_PER_MONTH,
  SIGNAL_DEGRADED_REPAIR_COST_MAX,
  SIGNAL_DEGRADED_REPAIR_COST_MIN,
  SIGNAL_DEGRADED_REPAIR_COST_STEP,
  SIGNAL_DEGRADED_TEST_DEFAULT_TICKS,
  SIGNALING_RECENT_EVENTS_MAX,
  TICKS_PER_HOUR,
  TICKS_PER_MONTH,
} from '../balance';
import { debitCash } from '../economy';
import { nextFloat, nextInt } from '../time/prng';
import type {
  GameState,
  ProbeTrain,
  SignalDegradedArea,
  SignalingEventRecord,
  SignalingEventType,
} from '../types';

export interface SignalingArea {
  readonly areaId: string;
  readonly segmentIds: ReadonlyArray<string>;
}

export interface SignalingEventRefs {
  readonly trainId?: string | null;
  readonly blockId?: string | null;
  readonly segmentId?: string | null;
  readonly areaId?: string | null;
}

/** Kelompokkan segmen aktif menjadi area persinyalan (komponen terhubung via node bersama). */
export function computeSignalingAreas(state: GameState): ReadonlyArray<SignalingArea> {
  const active = state.segments
    .filter((s) => s.status === 'active')
    .slice()
    .sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  const parent = new Map<string, string>();
  const find = (id: string): string => {
    let root = id;
    for (;;) {
      const p = parent.get(root);
      if (!p || p === root) break;
      root = p;
    }
    let cur = id;
    while (cur !== root) {
      const p = parent.get(cur) ?? root;
      parent.set(cur, root);
      cur = p;
    }
    return root;
  };
  const union = (a: string, b: string): void => {
    const ra = find(a);
    const rb = find(b);
    if (ra === rb) return;
    if (ra < rb) parent.set(rb, ra);
    else parent.set(ra, rb);
  };
  for (const seg of active) {
    if (!parent.has(seg.id)) parent.set(seg.id, seg.id);
  }
  const nodeOwner = new Map<string, string>();
  for (const seg of active) {
    for (const nodeId of [seg.fromNodeId, seg.toNodeId]) {
      const prev = nodeOwner.get(nodeId);
      if (prev === undefined) nodeOwner.set(nodeId, seg.id);
      else union(prev, seg.id);
    }
  }
  const groups = new Map<string, string[]>();
  for (const seg of active) {
    const root = find(seg.id);
    const list = groups.get(root);
    if (list) list.push(seg.id);
    else groups.set(root, [seg.id]);
  }
  const areas: SignalingArea[] = [];
  for (const segIds of groups.values()) {
    const sorted = [...segIds].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
    areas.push({ areaId: `area-${sorted[0]}`, segmentIds: sorted });
  }
  areas.sort((a, b) => (a.areaId < b.areaId ? -1 : a.areaId > b.areaId ? 1 : 0));
  return areas;
}

/** Tambahkan satu event ke `state.signaling.recentEvents` (dibatasi SIGNALING_RECENT_EVENTS_MAX). */
export function appendSignalingEvent(
  state: GameState,
  type: SignalingEventType,
  message: string,
  refs: SignalingEventRefs = {},
  tickOverride?: number,
): GameState {
  const tick = tickOverride ?? state.time.totalTick;
  const id = `sev-${state.nextEntitySeq}`;
  const record: SignalingEventRecord = {
    id,
    tick,
    type,
    message,
    trainId: refs.trainId ?? null,
    blockId: refs.blockId ?? null,
    segmentId: refs.segmentId ?? null,
    areaId: refs.areaId ?? null,
  };
  const all = [...state.signaling.recentEvents, record];
  const recentEvents = all.length > SIGNALING_RECENT_EVENTS_MAX ? all.slice(all.length - SIGNALING_RECENT_EVENTS_MAX) : all;
  return {
    ...state,
    nextEntitySeq: state.nextEntitySeq + 1,
    signaling: { ...state.signaling, recentEvents },
  };
}

/** Apakah ada kereta uji aktif (bukan arrived) yang berada di area (segmen-segmen) tersebut. */
export function probesInSignalingArea(state: GameState, segmentIds: ReadonlyArray<string>): ReadonlyArray<ProbeTrain> {
  const segSet = new Set(segmentIds);
  const blockById = new Map(state.signaling.blocks.map((b) => [b.id, b]));
  const result: ProbeTrain[] = [];
  for (const probe of state.signaling.testProbes) {
    if (probe.status === 'arrived') continue;
    const block = blockById.get(probe.blockId);
    if (block?.segmentId && segSet.has(block.segmentId)) result.push(probe);
  }
  return result;
}

export interface SignalDegradedRollResult {
  readonly state: GameState;
  readonly startedAreas: ReadonlyArray<SignalDegradedArea>;
  readonly resolvedAreas: ReadonlyArray<SignalDegradedArea>;
}

function repairCostSteps(): { min: number; max: number } {
  const min = Math.max(1, Math.round(SIGNAL_DEGRADED_REPAIR_COST_MIN / SIGNAL_DEGRADED_REPAIR_COST_STEP));
  const max = Math.max(min, Math.round(SIGNAL_DEGRADED_REPAIR_COST_MAX / SIGNAL_DEGRADED_REPAIR_COST_STEP));
  return { min, max };
}

/**
 * Langkah tick: selesaikan area gangguan yang habis durasinya (bayar perbaikan bila bukan uji),
 * lalu gulir peluang gangguan baru per area aktif tanpa gangguan aktif.
 * Laju = 0,01 per area per bulan (TICKS_PER_MONTH = 432.000 tick).
 */
export function stepSignalDegradedFaults(initial: GameState, tickNo: number): SignalDegradedRollResult {
  let state = initial;
  const resolvedAreas: SignalDegradedArea[] = [];
  let repairTotal = 0;

  const afterEnd = state.signaling.signalDegradedAreas.map((area) => {
    if (area.status !== 'active' || area.endsTick > tickNo) return area;
    if (!area.testTriggered) repairTotal += area.repairCost;
    const resolved: SignalDegradedArea = { ...area, status: 'resolved', resolvedTick: tickNo };
    resolvedAreas.push(resolved);
    return resolved;
  });
  if (resolvedAreas.length > 0) {
    state = { ...state, signaling: { ...state.signaling, signalDegradedAreas: afterEnd } };
    if (repairTotal > 0) {
      state = debitCash(state, repairTotal, 'signalDegradedRepair', 'Perbaikan gangguan persinyalan (signalDegraded)');
    }
    for (const area of resolvedAreas) {
      state = appendSignalingEvent(
        state,
        'signalDegradedResolved',
        `Gangguan sinyal area ${area.areaId} selesai.`,
        { areaId: area.areaId },
        tickNo,
      );
    }
  }

  const risksOn = state.sandbox.operationalRisks !== false;
  const freqMult = Number.isFinite(state.sandbox.minorFaultFreqMult)
    ? Math.max(0, state.sandbox.minorFaultFreqMult)
    : 1;
  const perTickRate = (SIGNAL_DEGRADED_RATE_PER_AREA_PER_MONTH / TICKS_PER_MONTH) * freqMult;
  if (!risksOn || perTickRate <= 0) {
    return { state, startedAreas: [], resolvedAreas };
  }

  const areas = computeSignalingAreas(state);
  if (areas.length === 0) {
    return { state, startedAreas: [], resolvedAreas };
  }
  const activeAreaIds = new Set<string>();
  for (const area of state.signaling.signalDegradedAreas) {
    if (area.status === 'active') activeAreaIds.add(area.areaId);
  }

  let rng = state.rng;
  let nextEntitySeq = state.nextEntitySeq;
  const started: SignalDegradedArea[] = [];
  const steps = repairCostSteps();

  for (const area of areas) {
    if (activeAreaIds.has(area.areaId)) continue;
    // Aturan maksimal 1 kereta per area terganggu: gangguan baru tidak dimulai bila
    // area sedang ditempati lebih dari satu kereta (menunggu area lengang pada tick berikutnya).
    if (probesInSignalingArea(state, area.segmentIds).length > SIGNAL_DEGRADED_MAX_TRAINS_PER_AREA) continue;
    const roll = nextFloat(rng);
    rng = roll.rng;
    if (roll.value >= perTickRate) continue;

    const hoursStep = nextInt(rng, SIGNAL_DEGRADED_DURATION_MIN_HOURS, SIGNAL_DEGRADED_DURATION_MAX_HOURS);
    rng = hoursStep.rng;
    const costStep = nextInt(rng, steps.min, steps.max);
    rng = costStep.rng;
    const durationTicks = hoursStep.value * TICKS_PER_HOUR;
    const id = `sd-${nextEntitySeq}`;
    nextEntitySeq += 1;
    started.push({
      id,
      areaId: area.areaId,
      affectedSegmentIds: area.segmentIds,
      startedTick: tickNo,
      endsTick: tickNo + durationTicks,
      durationTicks,
      repairCost: costStep.value * SIGNAL_DEGRADED_REPAIR_COST_STEP,
      status: 'active',
      resolvedTick: null,
      testTriggered: false,
    });
  }

  if (started.length === 0) {
    return { state, startedAreas: [], resolvedAreas };
  }

  state = {
    ...state,
    rng,
    nextEntitySeq,
    signaling: {
      ...state.signaling,
      signalDegradedAreas: [...state.signaling.signalDegradedAreas, ...started],
    },
  };
  for (const area of started) {
    state = appendSignalingEvent(
      state,
      'signalDegradedStarted',
      `Gangguan sinyal area ${area.areaId} (${area.durationTicks / TICKS_PER_HOUR} jam).`,
      { areaId: area.areaId },
      tickNo,
    );
  }
  return { state, startedAreas: started, resolvedAreas };
}

export interface TriggerTestSignalDegradedResult {
  readonly ok: boolean;
  readonly state: GameState;
  readonly error?: string;
  readonly area?: SignalDegradedArea;
}

export interface TriggerTestSignalDegradedParams {
  readonly areaId?: string | null;
  readonly segmentId?: string | null;
  readonly durationTicks?: number | null;
  readonly tick?: number;
}

/** Trigger gangguan uji sandbox (maks 1 area aktif per areaId; tanpa biaya perbaikan). */
export function triggerTestSignalDegraded(
  state: GameState,
  params: TriggerTestSignalDegradedParams,
): TriggerTestSignalDegradedResult {
  const areas = computeSignalingAreas(state);
  let target: SignalingArea | undefined;
  if (params.areaId) target = areas.find((a) => a.areaId === params.areaId);
  else if (params.segmentId) target = areas.find((a) => a.segmentIds.includes(params.segmentId as string));
  if (!target) {
    return { ok: false, state, error: 'Area persinyalan tidak ditemukan atau belum ada segmen aktif.' };
  }
  const alreadyActive = state.signaling.signalDegradedAreas.some(
    (a) => a.status === 'active' && a.areaId === target?.areaId,
  );
  if (alreadyActive) {
    return { ok: false, state, error: `Area ${target.areaId} sudah mengalami gangguan sinyal aktif.` };
  }
  if (probesInSignalingArea(state, target.segmentIds).length > SIGNAL_DEGRADED_MAX_TRAINS_PER_AREA) {
    return {
      ok: false,
      state,
      error: `Area ${target.areaId} ditempati lebih dari satu kereta; gangguan sinyal tidak dapat dimulai.`,
    };
  }
  const tick = params.tick ?? state.time.totalTick;
  const maxTicks = SIGNAL_DEGRADED_DURATION_MAX_HOURS * TICKS_PER_HOUR;
  const rawDuration = params.durationTicks ?? SIGNAL_DEGRADED_TEST_DEFAULT_TICKS;
  const durationTicks = Math.max(
    1,
    Math.min(maxTicks, Number.isFinite(rawDuration) ? Math.round(rawDuration) : SIGNAL_DEGRADED_TEST_DEFAULT_TICKS),
  );
  const steps = repairCostSteps();
  const costStep = steps.min + (state.nextEntitySeq % (steps.max - steps.min + 1));
  const id = `sd-${state.nextEntitySeq}`;
  const area: SignalDegradedArea = {
    id,
    areaId: target.areaId,
    affectedSegmentIds: target.segmentIds,
    startedTick: tick,
    endsTick: tick + durationTicks,
    durationTicks,
    repairCost: costStep * SIGNAL_DEGRADED_REPAIR_COST_STEP,
    status: 'active',
    resolvedTick: null,
    testTriggered: true,
  };
  let next: GameState = {
    ...state,
    nextEntitySeq: state.nextEntitySeq + 1,
    signaling: {
      ...state.signaling,
      signalDegradedAreas: [...state.signaling.signalDegradedAreas, area],
    },
  };
  next = appendSignalingEvent(
    next,
    'signalDegradedStarted',
    `Gangguan sinyal uji area ${area.areaId} diaktifkan (${Math.round(durationTicks / TICKS_PER_HOUR)} jam).`,
    { areaId: area.areaId },
    tick,
  );
  return { ok: true, state: next, area };
}

/** Hapus/hentikan gangguan uji (areaId tertentu atau semua bila kosong). Tanpa biaya. */
export function clearTestSignalDegraded(
  state: GameState,
  areaId?: string | null,
  tickOverride?: number,
): GameState {
  const tick = tickOverride ?? state.time.totalTick;
  const resolved: SignalDegradedArea[] = [];
  const areas = state.signaling.signalDegradedAreas.map((area) => {
    if (area.status !== 'active' || !area.testTriggered) return area;
    if (areaId && area.areaId !== areaId) return area;
    const next: SignalDegradedArea = { ...area, status: 'resolved', resolvedTick: tick };
    resolved.push(next);
    return next;
  });
  if (resolved.length === 0) return state;
  let next: GameState = { ...state, signaling: { ...state.signaling, signalDegradedAreas: areas } };
  for (const area of resolved) {
    next = appendSignalingEvent(
      next,
      'signalDegradedResolved',
      `Gangguan sinyal uji area ${area.areaId} dihentikan.`,
      { areaId: area.areaId },
      tick,
    );
  }
  return next;
}
