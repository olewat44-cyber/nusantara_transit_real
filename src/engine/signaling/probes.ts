/**
 * signaling/probes.ts — Simulasi pergerakan kereta uji (probe), pengereman & SPAD (SYS-06).
 *
 * Kereta uji ringan khusus Sandbox/debug/test: tanpa depo/armada Tahap 4.
 * Murni & deterministik: urutan probe berdasarkan id, waktu dari tickNo.
 */

import {
  PROBE_TRAIN_DEFAULT_LENGTH_M,
  PROBE_TRAIN_DEFAULT_MAX_SPEED_KMH,
  SPAD_DETECT_TOLERANCE_M,
  SPAD_STOP_MARGIN_M,
  TICK_GAME_SEC,
} from '../balance';
import { isSegmentElectrifiedUnpowered } from '../electrification/power';
import { appendSignalingEvent } from '../events/faults';
import { evaluateSignalAspect } from './aspects';
import {
  brakingDistanceM,
  effectiveProbeMaxSpeedMs,
  integrateMotion,
  KMH_TO_MS,
} from './braking';
import { releaseAllTokensForTrain, releaseUnusedTokens } from './tokens';
import type {
  Block,
  GameState,
  ProbeTrain,
  SignalRoute,
} from '../types';

function commitProbe(state: GameState, probe: ProbeTrain): GameState {
  return {
    ...state,
    signaling: {
      ...state.signaling,
      testProbes: state.signaling.testProbes.map((p) => (p.id === probe.id ? probe : p)),
    },
  };
}

function commitRoute(state: GameState, route: SignalRoute): GameState {
  return {
    ...state,
    signaling: {
      ...state.signaling,
      routes: state.signaling.routes.map((r) => (r.id === route.id ? route : r)),
    },
  };
}

/** Jarak dari posisi probe hingga ujung blok terakhir yang boleh ditempuh (otoritas gerak). */
function computeAuthorityDistanceM(
  probe: ProbeTrain,
  route: SignalRoute,
  currentIndex: number,
  blocksById: ReadonlyMap<string, Block>,
): { readonly distanceM: number; readonly reservedNext: boolean } {
  const lastReserved = Math.min(route.reservedUpToIndex, route.steps.length - 1);
  let distanceM = 0;
  for (let i = currentIndex; i <= lastReserved; i += 1) {
    const step = route.steps[i];
    if (!step) break;
    const block = blocksById.get(step.blockId);
    if (!block) break;
    const startOffset = i === currentIndex ? probe.offsetM : step.direction === 1 ? 0 : block.lengthM;
    const endOffset = step.direction === 1 ? block.lengthM : 0;
    const seg = step.direction === 1 ? endOffset - startOffset : startOffset - endOffset;
    distanceM += Math.max(0, seg);
  }
  return { distanceM, reservedNext: lastReserved > currentIndex };
}

/** Gerakkan satu probe selama satu tick; mengembalikan state baru. */
function stepOneProbe(initial: GameState, probeId: string, tickNo: number): GameState {
  let state = initial;
  const probe = state.signaling.testProbes.find((p) => p.id === probeId);
  if (!probe || probe.status === 'arrived' || probe.status === 'stopped') return state;
  const route = state.signaling.routes.find(
    (r) => r.trainId === probe.id && (r.status === 'active' || r.status === 'pending'),
  );
  if (!route || route.status !== 'active') {
    state = commitProbe(state, {
      ...probe,
      speedMs: 0,
      status: 'holding',
      waitedTicks: probe.waitedTicks + 1,
    });
    return state;
  }
  const blocksById = new Map(state.signaling.blocks.map((b) => [b.id, b]));
  let stepIdx = route.steps.findIndex((s) => s.blockId === probe.blockId);
  if (stepIdx < 0) {
    state = commitProbe(state, { ...probe, speedMs: 0, status: 'holding', waitedTicks: probe.waitedTicks + 1 });
    return state;
  }
  let routeWork: SignalRoute = { ...route, currentIndex: stepIdx };
  let probeWork: ProbeTrain = { ...probe, status: 'running' };

  // ── Otoritas gerak & batas kecepatan ──────────────────────────────────────
  let { distanceM: distToAuthority, reservedNext } = computeAuthorityDistanceM(
    probeWork,
    routeWork,
    stepIdx,
    blocksById,
  );
  const currentStep = routeWork.steps[stepIdx];
  const currentBlock = currentStep ? blocksById.get(currentStep.blockId) : undefined;
  if (!currentStep || !currentBlock) {
    return commitProbe(state, { ...probe, speedMs: 0, status: 'holding', waitedTicks: probe.waitedTicks + 1 });
  }
  const distToCurrentEnd =
    currentStep.direction === 1 ? currentBlock.lengthM - probeWork.offsetM : probeWork.offsetM;

  const nextStep = routeWork.steps[stepIdx + 1];
  let signalRedAhead = false;
  let desiredSpeedMs = effectiveProbeMaxSpeedMs(probeWork, currentBlock);

  // Gangguan sinyal / daya pada blok sekarang dan blok berikutnya yang terpesan.
  const segDegraded = (segmentId: string | null): boolean =>
    !!segmentId &&
    state.signaling.signalDegradedAreas.some(
      (a) => a.status === 'active' && a.affectedSegmentIds.includes(segmentId),
    );
  const degradedNow = segDegraded(currentBlock.segmentId);
  if (degradedNow) desiredSpeedMs = effectiveProbeMaxSpeedMs(probeWork, currentBlock, { degraded: true });
  const powerOutNow = !!currentBlock.segmentId && isSegmentElectrifiedUnpowered(state, currentBlock.segmentId);
  if (powerOutNow) {
    if (probeWork.serviceClass === 'KRL') desiredSpeedMs = 0;
    else desiredSpeedMs = effectiveProbeMaxSpeedMs(probeWork, currentBlock, { dieselPowerOut: true });
  }

  if (reservedNext && nextStep) {
    const nextBlock = blocksById.get(nextStep.blockId);
    if (nextBlock) {
      const aspect = evaluateSignalAspect(state, nextStep.signalId, {
        trainId: probeWork.id,
        trainClass: probeWork.serviceClass,
      });
      if (aspect.aspect === 'red') {
        signalRedAhead = true;
        reservedNext = false;
        distToAuthority = Math.max(0, distToCurrentEnd);
      } else {
        desiredSpeedMs = Math.min(desiredSpeedMs, aspect.maxSpeedKmh * KMH_TO_MS);
        if (nextBlock.speedLimitKmh > 0) {
          desiredSpeedMs = Math.min(desiredSpeedMs, nextBlock.speedLimitKmh * KMH_TO_MS);
        }
        const degradedNext = segDegraded(nextBlock.segmentId);
        const powerOutNext = !!nextBlock.segmentId && isSegmentElectrifiedUnpowered(state, nextBlock.segmentId);
        if (degradedNext) desiredSpeedMs = Math.min(desiredSpeedMs, 40 * KMH_TO_MS);
        if (powerOutNext) {
          if (probeWork.serviceClass === 'KRL') {
            signalRedAhead = true;
            reservedNext = false;
            distToAuthority = Math.max(0, distToCurrentEnd);
          } else {
            desiredSpeedMs = Math.min(desiredSpeedMs, 40 * KMH_TO_MS);
          }
        }
      }
    } else {
      reservedNext = false;
      distToAuthority = Math.max(0, distToCurrentEnd);
    }
  }
  if (!reservedNext) distToAuthority = Math.max(0, Math.min(distToAuthority, distToCurrentEnd));
  if (signalRedAhead) distToAuthority = Math.max(0, distToCurrentEnd);

  // ── Deteksi SPAD: kecepatan saat ini tak mampu berhenti sebelum batas otoritas ──
  const stopDist = brakingDistanceM(probeWork.speedMs, probeWork.propulsion);
  let spad = false;
  if (probeWork.speedMs > 0 && stopDist > distToAuthority + SPAD_DETECT_TOLERANCE_M) {
    spad = true;
  }

  let newSpeedMs: number;
  let moveDistanceM: number;
  if (spad) {
    newSpeedMs = 0;
    moveDistanceM = 0;
  } else {
    const motion = integrateMotion({
      currentSpeedMs: probeWork.speedMs,
      desiredSpeedMs,
      distanceToStopM: distToAuthority,
      propulsion: probeWork.propulsion,
      dtSec: TICK_GAME_SEC,
    });
    newSpeedMs = motion.speedMs;
    moveDistanceM = motion.distanceM;
    if (motion.emergency && probeWork.speedMs > 0) spad = true;
  }

  // ── Pindahkan probe melintasi batas blok ───────────────────────────────────
  let blockId = probeWork.blockId;
  let offset = probeWork.offsetM;
  let direction: 1 | -1 = currentStep.direction;
  let remaining = moveDistanceM;
  let moved = 0;
  let enteredBlock = false;
  const lastEntryUpdates: Record<string, number> = {};
  let arrived = false;
  let guard = 0;
  while (remaining > 1e-9 && guard < 64) {
    guard += 1;
    const step = routeWork.steps[stepIdx];
    const block = step ? blocksById.get(step.blockId) : undefined;
    if (!step || !block) break;
    direction = step.direction;
    const endOffset = direction === 1 ? block.lengthM : 0;
    const distToEnd = Math.max(0, direction === 1 ? endOffset - offset : offset - endOffset);
    if (remaining <= distToEnd + 1e-9) {
      const delta = Math.min(remaining, distToEnd);
      offset += direction * delta;
      moved += delta;
      break;
    }
    // Perlu menyeberang ke blok berikutnya.
    const next = routeWork.steps[stepIdx + 1];
    const nextBlock = next ? blocksById.get(next.blockId) : undefined;
    const reserved = routeWork.reservedUpToIndex >= stepIdx + 1;
    const occupiedByOther =
      !!nextBlock &&
      state.signaling.testProbes.some(
        (p) => p.id !== probeWork.id && p.status !== 'arrived' && p.blockId === nextBlock.id,
      );
    let canEnter = !!next && !!nextBlock && reserved && !occupiedByOther && !signalRedAhead;
    if (canEnter && next) {
      const aspect = evaluateSignalAspect(state, next.signalId, {
        trainId: probeWork.id,
        trainClass: probeWork.serviceClass,
      });
      if (aspect.aspect === 'red') canEnter = false;
    }
    if (!canEnter) {
      moved += distToEnd;
      offset = endOffset;
      if (remaining > SPAD_DETECT_TOLERANCE_M) {
        spad = true;
        offset =
          direction === 1
            ? Math.max(0, endOffset - SPAD_STOP_MARGIN_M)
            : Math.min(block.lengthM, endOffset + SPAD_STOP_MARGIN_M);
      }
      newSpeedMs = 0;
      break;
    }
    remaining -= distToEnd;
    moved += distToEnd;
    stepIdx += 1;
    blockId = next?.blockId ?? blockId;
    const entered = blocksById.get(blockId);
    direction = next?.direction ?? direction;
    offset = entered ? (direction === 1 ? 0 : entered.lengthM) : 0;
    enteredBlock = true;
    lastEntryUpdates[blockId] = tickNo;
    if (entered && entered.lengthM <= 0) continue;
  }
  void enteredBlock;

  const finalBlock = blocksById.get(blockId);
  if (finalBlock) offset = Math.max(0, Math.min(finalBlock.lengthM, offset));
  const finalStep = routeWork.steps[stepIdx];
  if (finalStep && stepIdx === routeWork.steps.length - 1 && finalBlock) {
    const atEnd = finalStep.direction === 1 ? offset >= finalBlock.lengthM - 1e-6 : offset <= 1e-6;
    if (atEnd) arrived = true;
  }

  probeWork = {
    ...probeWork,
    blockId,
    offsetM: offset,
    direction,
    speedMs: arrived ? 0 : Math.max(0, newSpeedMs),
    totalDistanceM: probeWork.totalDistanceM + moved,
    enteredBlockAtTick: enteredBlock ? tickNo : probeWork.enteredBlockAtTick,
    spadCount: probeWork.spadCount + (spad ? 1 : 0),
    status: arrived ? 'arrived' : newSpeedMs > 0.01 ? 'running' : 'holding',
    waitedTicks: arrived || newSpeedMs > 0.01 ? probeWork.waitedTicks : probeWork.waitedTicks + 1,
  };

  // Update rute: indeks maju, ekor reservasi dilepas; rute selesai saat tiba.
  routeWork = {
    ...routeWork,
    currentIndex: stepIdx,
    firstReservedIndex: Math.min(routeWork.steps.length, Math.max(routeWork.firstReservedIndex, stepIdx)),
  };
  if (arrived) {
    routeWork = {
      ...routeWork,
      status: 'released',
      resolvedAtTick: tickNo,
      firstReservedIndex: routeWork.steps.length,
      reservedUpToIndex: routeWork.steps.length - 1,
    };
  }

  const lastEntryTickByBlock: Record<string, number> = { ...state.signaling.lastEntryTickByBlock };
  for (const [bid, t] of Object.entries(lastEntryUpdates)) lastEntryTickByBlock[bid] = t;

  state = {
    ...state,
    signaling: { ...state.signaling, lastEntryTickByBlock },
  };
  state = commitProbe(state, probeWork);
  state = commitRoute(state, routeWork);

  if (spad) {
    state = appendSignalingEvent(
      state,
      'emergencyBrake',
      `Kereta ${probeWork.name} melakukan pengereman darurat (SPAD) pada blok ${probeWork.blockId}.`,
      { trainId: probeWork.id, blockId: probeWork.blockId },
      tickNo,
    );
  }
  if (arrived) {
    state = releaseAllTokensForTrain(state, probeWork.id, tickNo);
    state = appendSignalingEvent(
      state,
      'probeArrived',
      `Kereta ${probeWork.name} tiba di ujung rute.`,
      { trainId: probeWork.id, blockId: probeWork.blockId },
      tickNo,
    );
  } else {
    // Lepas token single track yang bloknya sudah keluar dari ekor reservasi & blok saat ini.
    const stillNeeded = new Set<string>([probeWork.blockId]);
    for (let i = Math.max(0, routeWork.firstReservedIndex); i <= Math.min(routeWork.steps.length - 1, routeWork.reservedUpToIndex); i += 1) {
      const s = routeWork.steps[i];
      if (s) stillNeeded.add(s.blockId);
    }
    state = releaseUnusedTokens(state, probeWork.id, stillNeeded, tickNo);
  }
  return state;
}

/** Gerakkan semua probe berurutan berdasarkan id (deterministik). */
export function stepProbes(initial: GameState, tickNo: number): GameState {
  let state = initial;
  const ids = state.signaling.testProbes.map((p) => p.id).sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
  for (const id of ids) {
    state = stepOneProbe(state, id, tickNo);
  }
  return state;
}

/** Nilai default panjang & kecepatan probe untuk pembuatan perintah. */
export function defaultProbeSpecs(): {
  readonly trainLengthM: number;
  readonly maxSpeedKmh: number;
} {
  return { trainLengthM: PROBE_TRAIN_DEFAULT_LENGTH_M, maxSpeedKmh: PROBE_TRAIN_DEFAULT_MAX_SPEED_KMH };
}
