/**
 * signaling/interlocking.ts — Interlocking rute parsial, prioritas, headway & anti-deadlock (SYS-06).
 *
 * Model reservasi: setiap rute kereta uji memiliki `steps` (blok berurutan dari blok awal
 * sampai ujung jalur). Blok yang dikunci = `steps[firstReservedIndex..reservedUpToIndex]`
 * (jendela pandang ke depan `ROUTE_RESERVE_LOOKAHEAD_BLOCKS` blok). Ekor reservasi dilepas
 * saat kereta maju; rute yang saling menunggu dalam siklus diselesaikan deterministik
 * dengan membatalkan satu korban (event `routeConflictResolved`) → anti-deadlock.
 *
 * Murni & deterministik: tanpa DOM, tanpa Math.random/Date.now.
 */

import {
  ROUTE_RESERVE_LOOKAHEAD_BLOCKS,
  SIGNAL_DEGRADED_HEADWAY_SEC,
  TICK_GAME_SEC,
} from '../balance';
import { activeDegradedAreaForSegment } from './aspects';
import { appendSignalingEvent } from '../events/faults';
import {
  acquireToken,
  canAcquireToken,
  findSectionByBlock,
  releaseAllTokensForTrain,
  releaseToken,
} from './tokens';
import type {
  Block,
  GameState,
  ProbeTrain,
  RouteStep,
  SignalRoute,
  SignalRouteStatus,
  TrainClass,
} from '../types';

/** Blok yang dikunci rute aktif (hanya status 'active'). */
export function lockedBlocksByRoute(state: GameState): ReadonlyMap<string, SignalRoute> {
  const map = new Map<string, SignalRoute>();
  for (const route of state.signaling.routes) {
    if (route.status !== 'active') continue;
    const lo = Math.max(0, route.firstReservedIndex);
    const hi = Math.min(route.steps.length - 1, route.reservedUpToIndex);
    for (let i = lo; i <= hi; i += 1) {
      const step = route.steps[i];
      if (step && !map.has(step.blockId)) map.set(step.blockId, route);
    }
  }
  return map;
}

/** Blok yang sedang ditempati kereta uji (status bukan 'arrived'). */
export function occupiedBlocksByProbe(state: GameState): ReadonlyMap<string, ProbeTrain> {
  const map = new Map<string, ProbeTrain>();
  for (const probe of state.signaling.testProbes) {
    if (probe.status === 'arrived') continue;
    if (!map.has(probe.blockId)) map.set(probe.blockId, probe);
  }
  return map;
}

/**
 * Bangun daftar langkah rute dari blok awal mengikuti transisi blok.
 * Berhenti di ujung jalur (tanpa transisi), saat blok berulang, atau mencapai maxSteps.
 */
export function buildRouteSteps(
  state: GameState,
  startBlockId: string,
  startDirection: 1 | -1,
  maxSteps = 64,
): ReadonlyArray<RouteStep> {
  const blocksById = new Map(state.signaling.blocks.map((b) => [b.id, b]));
  const startBlock = blocksById.get(startBlockId);
  if (!startBlock) return [];
  const steps: RouteStep[] = [];
  const visited = new Set<string>();
  let block: Block | undefined = startBlock;
  let direction: 1 | -1 = startDirection;
  for (let i = 0; i < maxSteps && block; i += 1) {
    if (visited.has(block.id)) break;
    visited.add(block.id);
    const signalId = block.signalIds[0] ?? '';
    steps.push({ blockId: block.id, direction, signalId });
    const transition = direction === 1 ? block.nextFwd[0] : block.nextBwd[0];
    if (!transition) break;
    const nextBlock = blocksById.get(transition.blockId);
    if (!nextBlock) break;
    block = nextBlock;
    direction = transition.direction;
  }
  return steps;
}

/** Buat rute baru (status pending) untuk probe berdasarkan blok & arahnya saat ini. */
export function createRouteForProbe(
  state: GameState,
  probe: ProbeTrain,
  tickNo: number,
  routeId: string,
): SignalRoute | null {
  const steps = buildRouteSteps(state, probe.blockId, probe.direction);
  if (steps.length === 0) return null;
  return {
    id: routeId,
    trainId: probe.id,
    steps,
    status: 'pending',
    priorityClass: probe.serviceClass,
    requestedAtTick: tickNo,
    grantedAtTick: null,
    resolvedAtTick: null,
    currentIndex: 0,
    firstReservedIndex: 0,
    reservedUpToIndex: -1,
    reason: null,
  };
}

function replaceRoute(state: GameState, route: SignalRoute): GameState {
  return {
    ...state,
    signaling: {
      ...state.signaling,
      routes: state.signaling.routes.map((r) => (r.id === route.id ? route : r)),
    },
  };
}

function updateProbe(state: GameState, probe: ProbeTrain): GameState {
  return {
    ...state,
    signaling: {
      ...state.signaling,
      testProbes: state.signaling.testProbes.map((p) => (p.id === probe.id ? probe : p)),
    },
  };
}

/** Cek headway minimum & batas 1 kereta/area degraded untuk memasuki blok. */
export function headwayConflict(
  state: GameState,
  block: Block,
  trainId: string,
  tickNo: number,
): boolean {
  const segmentId = block.segmentId;
  if (!segmentId) return false;
  const area = activeDegradedAreaForSegment(state, segmentId);
  let requiredSec = state.signaling.policies.minHeadwaySec;
  if (area) {
    requiredSec = Math.max(requiredSec, SIGNAL_DEGRADED_HEADWAY_SEC);
    // Maksimal 1 kereta per area terganggu: tolak bila ada kereta lain di area atau
    // rute aktif lain sudah mengunci blok di area tersebut.
    for (const probe of state.signaling.testProbes) {
      if (probe.id === trainId || probe.status === 'arrived') continue;
      const pb = state.signaling.blocks.find((b) => b.id === probe.blockId);
      if (pb?.segmentId && area.affectedSegmentIds.includes(pb.segmentId)) return true;
    }
    const areaBlocks = new Set(
      state.signaling.blocks
        .filter((b) => b.segmentId !== null && area.affectedSegmentIds.includes(b.segmentId))
        .map((b) => b.id),
    );
    for (const route of state.signaling.routes) {
      if (route.status !== 'active' || route.trainId === trainId) continue;
      const lo = Math.max(0, route.firstReservedIndex);
      const hi = Math.min(route.steps.length - 1, route.reservedUpToIndex);
      for (let i = lo; i <= hi; i += 1) {
        const step = route.steps[i];
        if (step && areaBlocks.has(step.blockId)) return true;
      }
    }
  }
  const ticksNeeded = Math.ceil(requiredSec / TICK_GAME_SEC);
  if (ticksNeeded <= 0) return false;
  const last = state.signaling.lastEntryTickByBlock[block.id];
  if (last !== undefined && tickNo - last < ticksNeeded) return true;
  if (area) {
    for (const b of state.signaling.blocks) {
      if (!b.segmentId || !area.affectedSegmentIds.includes(b.segmentId)) continue;
      const t = state.signaling.lastEntryTickByBlock[b.id];
      if (t !== undefined && tickNo - t < ticksNeeded) return true;
    }
  }
  return false;
}

/** Apakah rute `routeId` boleh mengunci blok `block` pada langkah berarah `direction`. */
export function canReserveBlock(
  state: GameState,
  block: Block,
  trainId: string,
  tickNo: number,
  direction: 1 | -1,
  routeId: string,
): boolean {
  const locked = lockedBlocksByRoute(state);
  const owner = locked.get(block.id);
  if (owner && owner.id !== routeId && owner.trainId !== trainId) return false;
  const occupied = occupiedBlocksByProbe(state);
  const occ = occupied.get(block.id);
  const ownOccupied = occ?.id === trainId;
  if (occ && !ownOccupied) return false;
  const section = findSectionByBlock(state, block.id);
  if (section) {
    if (section.tokenOwnerTrainId !== null && section.tokenOwnerTrainId !== trainId) return false;
    if (section.tokenOwnerTrainId === null && !canAcquireToken(state, section, trainId, { tick: tickNo, direction })) {
      return false;
    }
  }
  if (!ownOccupied && headwayConflict(state, block, trainId, tickNo)) return false;
  return true;
}

function tryReserveForward(
  state: GameState,
  route: SignalRoute,
  tickNo: number,
): { readonly state: GameState; readonly reservedUpToIndex: number } {
  const blocksById = new Map(state.signaling.blocks.map((b) => [b.id, b]));
  const startIndex = Math.max(route.reservedUpToIndex + 1, route.firstReservedIndex);
  const maxIndex = Math.min(
    route.steps.length - 1,
    Math.max(route.currentIndex, route.firstReservedIndex) + ROUTE_RESERVE_LOOKAHEAD_BLOCKS,
  );
  let work = state;
  let reserved = route.reservedUpToIndex;
  for (let i = startIndex; i <= maxIndex; i += 1) {
    const step = route.steps[i];
    if (!step) break;
    const block = blocksById.get(step.blockId);
    if (!block) break;
    if (!canReserveBlock(work, block, route.trainId, tickNo, step.direction, route.id)) break;
    const section = findSectionByBlock(work, block.id);
    if (section && section.tokenOwnerTrainId === null) {
      const acquired = acquireToken(work, section.segmentId, route.trainId, tickNo, step.direction);
      if (!acquired.ok) break;
      work = acquired.state;
    }
    reserved = i;
  }
  return { state: work, reservedUpToIndex: reserved };
}

/** Lepas token milik rute yang sudah selesai/dibatalkan atau bloknya tak lagi diperlukan. */
function reconcileTokens(state: GameState, tickNo: number): GameState {
  let work = state;
  for (const section of [...state.signaling.singleTrackSections]) {
    const ownerId = section.tokenOwnerTrainId;
    if (!ownerId) continue;
    const probe = work.signaling.testProbes.find((p) => p.id === ownerId);
    const route = work.signaling.routes.find((r) => r.trainId === ownerId && (r.status === 'active' || r.status === 'pending'));
    if (!probe || probe.status === 'arrived' || !route) {
      work = releaseToken(work, section.segmentId, ownerId, tickNo);
      continue;
    }
    const reserved =
      route.status === 'active' &&
      route.steps.slice(Math.max(0, route.firstReservedIndex), Math.min(route.steps.length, route.reservedUpToIndex + 1)).some((s) => s.blockId === section.blockId);
    if (!reserved && probe.blockId !== section.blockId) {
      work = releaseToken(work, section.segmentId, ownerId, tickNo);
    }
  }
  return work;
}

/** Cari siklus tunggu (wait-for) antar rute aktif/pending; null bila tidak ada deadlock. */
export function findDeadlockCycle(state: GameState): ReadonlyArray<string> | null {
  const locked = lockedBlocksByRoute(state);
  const relevant = state.signaling.routes.filter((r) => r.status === 'active' || r.status === 'pending');
  const byId = new Map(relevant.map((r) => [r.id, r]));
  const edges = new Map<string, string[]>();
  for (const route of relevant) {
    let nextIndex: number;
    if (route.status === 'pending') {
      nextIndex = route.firstReservedIndex;
    } else {
      const windowMax = Math.min(
        route.steps.length - 1,
        Math.max(route.currentIndex, route.firstReservedIndex) + ROUTE_RESERVE_LOOKAHEAD_BLOCKS,
      );
      // Jendela reservasi masih penuh → rute belum membutuhkan blok berikutnya.
      nextIndex = route.reservedUpToIndex < windowMax ? route.reservedUpToIndex + 1 : route.steps.length;
    }
    const step = route.steps[nextIndex];
    if (!step) {
      edges.set(route.id, []);
      continue;
    }
    const holder = locked.get(step.blockId);
    if (holder && holder.id !== route.id && byId.has(holder.id)) {
      edges.set(route.id, [holder.id]);
    } else {
      edges.set(route.id, []);
    }
  }
  // Warna: 0 belum, 1 sedang di-stack, 2 selesai. Iterasi id terurut → deterministik.
  const color = new Map<string, number>();
  const stack: string[] = [];
  const sortedIds = relevant.map((r) => r.id).sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
  const dfs = (id: string): ReadonlyArray<string> | null => {
    color.set(id, 1);
    stack.push(id);
    for (const next of edges.get(id) ?? []) {
      const c = color.get(next) ?? 0;
      if (c === 1) {
        const start = stack.indexOf(next);
        return stack.slice(start);
      }
      if (c === 0) {
        const found = dfs(next);
        if (found) return found;
      }
    }
    stack.pop();
    color.set(id, 2);
    return null;
  };
  for (const id of sortedIds) {
    if ((color.get(id) ?? 0) === 0) {
      const found = dfs(id);
      if (found) return found;
    }
  }
  return null;
}

function priorityRank(state: GameState, cls: TrainClass): number {
  const index = state.signaling.policies.priorityOrder.indexOf(cls);
  return index < 0 ? state.signaling.policies.priorityOrder.length : index;
}

/** Pilih korban deadlock: prioritas terendah → permintaan terbaru → id terbesar. */
function pickDeadlockVictim(state: GameState, cycle: ReadonlyArray<string>): string | null {
  let best: SignalRoute | null = null;
  for (const id of cycle) {
    const route = state.signaling.routes.find((r) => r.id === id);
    if (!route) continue;
    if (!best) {
      best = route;
      continue;
    }
    const ra = priorityRank(state, route.priorityClass);
    const rb = priorityRank(state, best.priorityClass);
    if (ra > rb) best = route;
    else if (ra === rb) {
      if (route.requestedAtTick > best.requestedAtTick) best = route;
      else if (route.requestedAtTick === best.requestedAtTick && route.id > best.id) best = route;
    }
  }
  return best?.id ?? null;
}

export interface CancelRouteOptions {
  readonly status?: SignalRouteStatus;
  readonly reason?: string;
  readonly stopProbe?: boolean;
  readonly eventType?: 'routeConflictResolved';
}

/** Batalkan rute: lepas kunci & token, hentikan probe aman (deterministik). */
export function cancelRoute(
  state: GameState,
  routeId: string,
  tickNo: number,
  options: CancelRouteOptions = {},
): GameState {
  const route = state.signaling.routes.find((r) => r.id === routeId);
  if (!route) return state;
  const cancelled: SignalRoute = {
    ...route,
    status: options.status ?? 'cancelled',
    resolvedAtTick: tickNo,
    firstReservedIndex: route.steps.length,
    reservedUpToIndex: route.steps.length - 1,
    reason: options.reason ?? route.reason ?? 'conflict-resolved',
  };
  let work = replaceRoute(state, cancelled);
  work = releaseAllTokensForTrain(work, route.trainId, tickNo);
  const probe = work.signaling.testProbes.find((p) => p.id === route.trainId);
  if (probe && options.stopProbe !== false) {
    work = updateProbe(work, { ...probe, speedMs: 0, status: 'stopped' });
  }
  if (options.eventType === 'routeConflictResolved') {
    work = appendSignalingEvent(
      work,
      'routeConflictResolved',
      `Konflik rute ${route.id} diselesaikan (${cancelled.reason}); kereta ${route.trainId} dihentikan aman.`,
      { trainId: route.trainId, blockId: route.steps[route.currentIndex]?.blockId ?? null },
      tickNo,
    );
  }
  return work;
}

/**
 * Langkah interlocking utama (dipanggil tiap tick sebelum pergerakan probe):
 * 1. Sinkronkan indeks rute aktif, lepas ekor reservasi & rute selesai.
 * 2. Berikan rute pending & perluas reservasi rute aktif sesuai prioritas.
 * 3. Deteksi siklus tunggu → batalkan korban (anti-deadlock).
 * 4. Rekonsiliasi token single track.
 */
export function refreshInterlocking(initial: GameState, tickNo: number): GameState {
  let state = initial;
  const probeById = new Map(state.signaling.testProbes.map((p) => [p.id, p]));

  // 1. Sinkronisasi indeks & pelepasan ekor.
  const synced: SignalRoute[] = state.signaling.routes.map((route) => {
    if (route.status !== 'active') return route;
    const probe = probeById.get(route.trainId);
    if (!probe || probe.status === 'arrived') {
      return {
        ...route,
        status: 'released' as const,
        resolvedAtTick: tickNo,
        firstReservedIndex: route.steps.length,
        reservedUpToIndex: route.steps.length - 1,
      };
    }
    const idx = route.steps.findIndex((s) => s.blockId === probe.blockId);
    if (idx < 0) return route;
    const firstReservedIndex = Math.min(route.steps.length, Math.max(route.firstReservedIndex, idx));
    return { ...route, currentIndex: idx, firstReservedIndex };
  });
  state = { ...state, signaling: { ...state.signaling, routes: synced } };

  // 2. Urutan pelayanan: aktif dulu (lanjutkan yang berjalan), lalu pending menurut prioritas.
  const order = state.signaling.routes
    .filter((r) => r.status === 'active' || r.status === 'pending')
    .slice()
    .sort((a, b) => {
      if (a.status !== b.status) return a.status === 'active' ? -1 : 1;
      const pa = priorityRank(state, a.priorityClass);
      const pb = priorityRank(state, b.priorityClass);
      if (pa !== pb) return pa - pb;
      if (a.requestedAtTick !== b.requestedAtTick) return a.requestedAtTick - b.requestedAtTick;
      return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
    })
    .map((r) => r.id);

  for (const routeId of order) {
    const current = state.signaling.routes.find((r) => r.id === routeId);
    if (!current || (current.status !== 'active' && current.status !== 'pending')) continue;
    const probe = state.signaling.testProbes.find((p) => p.id === current.trainId);
    if (!probe || probe.status === 'arrived') continue;
    const before = current.reservedUpToIndex;
    const res = tryReserveForward(state, current, tickNo);
    state = res.state;
    const granted = res.reservedUpToIndex >= current.firstReservedIndex;
    const nextRoute: SignalRoute = {
      ...current,
      reservedUpToIndex: res.reservedUpToIndex,
      status: current.status === 'pending' && granted ? 'active' : current.status,
      grantedAtTick: current.grantedAtTick ?? (granted ? tickNo : null),
    };
    state = replaceRoute(state, nextRoute);
    if (current.status === 'pending' && granted) {
      state = appendSignalingEvent(
        state,
        'routeGranted',
        `Rute ${current.id} diberikan (${current.priorityClass}).`,
        { trainId: current.trainId, blockId: current.steps[current.currentIndex]?.blockId ?? null },
        tickNo,
      );
    }
    if (current.status === 'pending' && !granted && before === res.reservedUpToIndex) {
      // Tetap menunggu; waitedTicks probe ditambahkan di langkah pergerakan.
    }
  }

  // 3. Anti-deadlock.
  for (let guard = 0; guard < 16; guard += 1) {
    const cycle = findDeadlockCycle(state);
    if (!cycle) break;
    const victimId = pickDeadlockVictim(state, cycle);
    if (!victimId) break;
    state = cancelRoute(state, victimId, tickNo, {
      status: 'cancelled',
      reason: 'deadlock-resolved',
      stopProbe: true,
      eventType: 'routeConflictResolved',
    });
  }

  // 4. Rekonsiliasi token.
  state = reconcileTokens(state, tickNo);
  return state;
}
