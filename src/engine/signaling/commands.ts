/**
 * signaling/commands.ts — Penanganan 8 Command Tahap 3B:
 * setSignalPriority, setCrossingPolicy, setMinHeadway, spawnProbeTrain,
 * removeProbeTrain, clearProbeTrains, triggerTestSignalDegraded, clearTestSignalDegraded.
 *
 * Semua perubahan state murni & deterministik.
 */

import {
  AUTO_MIN_HEADWAY_SEC,
  MAX_MIN_HEADWAY_SEC,
  PROBE_TRAIN_DEFAULT_LENGTH_M,
  PROBE_TRAIN_DEFAULT_MAX_SPEED_KMH,
  TEST_PROBE_MAX_COUNT,
} from '../balance';
import type { CommandErrorCode, Phase3BCommand } from '../commands';
import {
  appendSignalingEvent,
  clearTestSignalDegraded,
  probesInSignalingArea,
  triggerTestSignalDegraded,
} from '../events/faults';
import { activeDegradedAreaForSegment } from './aspects';
import { ensureSignalingFresh } from './blocks';
import { cancelRoute, createRouteForProbe } from './interlocking';
import { releaseAllTokensForTrain } from './tokens';
import type {
  Block,
  CrossingPolicy,
  GameState,
  ProbeTrain,
  SignalRoute,
  TrainClass,
} from '../types';

export type SignalingCommandResult =
  | { readonly ok: true; readonly state: GameState }
  | { readonly ok: false; readonly error: string; readonly code: CommandErrorCode };

function fail(error: string, code: CommandErrorCode = 'validation-failed'): SignalingCommandResult {
  return { ok: false, error, code };
}

const VALID_TRAIN_CLASSES: ReadonlyArray<TrainClass> = ['KAJJ', 'KRL'];
const VALID_CROSSING_POLICIES: ReadonlyArray<CrossingPolicy> = ['auto', 'prefer-fwd', 'prefer-bwd'];

function resolveStartBlock(
  state: GameState,
  command: Extract<Phase3BCommand, { type: 'spawnProbeTrain' }>,
): { readonly block: Block; readonly direction: 1 | -1 } | null {
  const blocks = state.signaling.blocks;
  if (command.blockId) {
    const block = blocks.find((b) => b.id === command.blockId);
    if (!block) return null;
    // Blok lajur berarah (fwd/bwd) selalu dilalui dengan arah +1; hanya blok `both` yang memakai arah perintah.
    const direction: 1 | -1 = block.lane === 'both' && command.direction === 'bwd' ? -1 : 1;
    return { block, direction };
  }
  if (!command.segmentId) return null;
  const segmentId = command.segmentId;
  const segBlocks = blocks
    .filter((b) => b.segmentId === segmentId)
    .slice()
    .sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  if (segBlocks.length === 0) return null;
  const dirName = command.direction === 'bwd' ? 'bwd' : 'fwd';
  const bothBlock = segBlocks.find((b) => b.lane === 'both');
  if (bothBlock) {
    return { block: bothBlock, direction: dirName === 'fwd' ? 1 : -1 };
  }
  const laneBlock = segBlocks.find((b) => b.lane === dirName && b.index === 0) ?? segBlocks.find((b) => b.lane === dirName);
  if (!laneBlock) return null;
  return { block: laneBlock, direction: 1 };
}

/** Terapkan satu Command Tahap 3B ke state. */
export function applySignalingCommand(state: GameState, command: Phase3BCommand): SignalingCommandResult {
  let work = ensureSignalingFresh(state);
  const tickNo = work.time.totalTick;

  switch (command.type) {
    case 'setSignalPriority': {
      const raw = command.priorityOrder;
      if (!Array.isArray(raw) || raw.length === 0) {
        return fail('Urutan prioritas sinyal tidak boleh kosong.');
      }
      const seen = new Set<TrainClass>();
      const order: TrainClass[] = [];
      for (const cls of raw) {
        if (!VALID_TRAIN_CLASSES.includes(cls)) {
          return fail(`Kelas kereta tidak dikenal: ${String(cls)}.`);
        }
        if (!seen.has(cls)) {
          seen.add(cls);
          order.push(cls);
        }
      }
      for (const cls of VALID_TRAIN_CLASSES) {
        if (!seen.has(cls)) order.push(cls);
      }
      work = {
        ...work,
        signaling: { ...work.signaling, policies: { ...work.signaling.policies, priorityOrder: order } },
      };
      work = appendSignalingEvent(work, 'policyChanged', `Prioritas sinyal diubah menjadi ${order.join(' > ')}.`, {}, tickNo);
      return { ok: true, state: work };
    }

    case 'setCrossingPolicy': {
      if (!VALID_CROSSING_POLICIES.includes(command.policy)) {
        return fail(`Kebijakan persilangan tidak dikenal: ${String(command.policy)}.`);
      }
      const policy = command.policy;
      work = {
        ...work,
        signaling: {
          ...work.signaling,
          policies: { ...work.signaling.policies, crossingPolicy: policy },
          singleTrackSections: work.signaling.singleTrackSections.map((s) => ({ ...s, policy })),
        },
      };
      work = appendSignalingEvent(work, 'policyChanged', `Kebijakan persilangan single track: ${policy}.`, {}, tickNo);
      return { ok: true, state: work };
    }

    case 'setMinHeadway': {
      const value = command.minHeadwaySec;
      if (!Number.isFinite(value)) return fail('Headway minimum tidak valid.');
      if (value < AUTO_MIN_HEADWAY_SEC) {
        return fail(`Headway minimum tidak boleh kurang dari ${AUTO_MIN_HEADWAY_SEC} detik.`);
      }
      if (value > MAX_MIN_HEADWAY_SEC) {
        return fail(`Headway minimum tidak boleh lebih dari ${MAX_MIN_HEADWAY_SEC} detik.`);
      }
      const minHeadwaySec = Math.round(value);
      work = {
        ...work,
        signaling: { ...work.signaling, policies: { ...work.signaling.policies, minHeadwaySec } },
      };
      work = appendSignalingEvent(work, 'policyChanged', `Headway minimum diubah menjadi ${minHeadwaySec} detik.`, {}, tickNo);
      return { ok: true, state: work };
    }

    case 'spawnProbeTrain': {
      if (work.signaling.testProbes.length >= TEST_PROBE_MAX_COUNT) {
        return fail(`Jumlah kereta uji maksimal ${TEST_PROBE_MAX_COUNT}.`, 'invalid-state');
      }
      const start = resolveStartBlock(work, command);
      if (!start) return fail('Segmen atau blok awal kereta uji tidak ditemukan.', 'not-found');
      const occupied = work.signaling.testProbes.some(
        (p) => p.status !== 'arrived' && p.blockId === start.block.id,
      );
      if (occupied) return fail(`Blok ${start.block.id} sudah ditempati kereta uji lain.`, 'invalid-state');
      const lockedByOther = work.signaling.routes.some((r) => {
        if (r.status !== 'active') return false;
        const lo = Math.max(0, r.firstReservedIndex);
        const hi = Math.min(r.steps.length - 1, r.reservedUpToIndex);
        for (let i = lo; i <= hi; i += 1) {
          if (r.steps[i]?.blockId === start.block.id) return true;
        }
        return false;
      });
      if (lockedByOther) {
        return fail(`Blok ${start.block.id} sedang dikunci rute aktif lain.`, 'invalid-state');
      }
      const startArea = activeDegradedAreaForSegment(work, start.block.segmentId);
      if (startArea) {
        const others = probesInSignalingArea(work, startArea.affectedSegmentIds).filter((p) => p.id !== '');
        if (others.length >= 1) {
          return fail(
            `Area ${startArea.areaId} sedang mengalami gangguan sinyal dan sudah ditempati kereta lain (maks 1 kereta/area).`,
            'invalid-state',
          );
        }
      }

      const propulsion = command.propulsion === 'diesel' ? 'diesel' : 'electric';
      const serviceClass: TrainClass = propulsion === 'diesel' ? 'KAJJ' : 'KRL';
      const rawSpeed = command.maxSpeedKmh;
      const maxSpeedKmh =
        typeof rawSpeed === 'number' && Number.isFinite(rawSpeed)
          ? Math.max(1, Math.min(PROBE_TRAIN_DEFAULT_MAX_SPEED_KMH, rawSpeed))
          : PROBE_TRAIN_DEFAULT_MAX_SPEED_KMH;
      const defaultOffset = start.direction === 1 ? 0 : start.block.lengthM;
      const rawOffset = command.offsetM;
      const offsetM =
        typeof rawOffset === 'number' && Number.isFinite(rawOffset)
          ? Math.max(0, Math.min(start.block.lengthM, rawOffset))
          : defaultOffset;

      const seq = work.nextEntitySeq;
      const probeId = `probe-${seq}`;
      const routeId = `route-${probeId}`;
      const probe: ProbeTrain = {
        id: probeId,
        name: command.name?.trim() || `Uji ${seq}`,
        propulsion,
        serviceClass,
        trainLengthM: PROBE_TRAIN_DEFAULT_LENGTH_M,
        maxSpeedKmh,
        routeId,
        blockId: start.block.id,
        offsetM,
        direction: start.direction,
        speedMs: 0,
        status: 'holding',
        enteredBlockAtTick: tickNo,
        waitedTicks: 0,
        totalDistanceM: 0,
        spadCount: 0,
        createdAtTick: tickNo,
      };
      work = {
        ...work,
        nextEntitySeq: seq + 1,
        signaling: {
          ...work.signaling,
          testProbes: [...work.signaling.testProbes, probe],
          lastEntryTickByBlock: { ...work.signaling.lastEntryTickByBlock, [start.block.id]: tickNo },
        },
      };
      const route = createRouteForProbe(work, probe, tickNo, routeId);
      if (!route) return fail('Tidak dapat membangun rute untuk kereta uji.', 'invalid-state');
      work = {
        ...work,
        signaling: { ...work.signaling, routes: [...work.signaling.routes, route] },
      };
      work = appendSignalingEvent(
        work,
        'probeSpawned',
        `Kereta uji ${probe.name} (${probe.serviceClass}) dibuat di blok ${probe.blockId}.`,
        { trainId: probe.id, blockId: probe.blockId, segmentId: start.block.segmentId },
        tickNo,
      );
      return { ok: true, state: work };
    }

    case 'removeProbeTrain': {
      const probe = work.signaling.testProbes.find((p) => p.id === command.probeId);
      if (!probe) return fail('Kereta uji tidak ditemukan.', 'not-found');
      const route = work.signaling.routes.find(
        (r) => r.trainId === probe.id && (r.status === 'active' || r.status === 'pending'),
      );
      if (route) {
        work = cancelRoute(work, route.id, tickNo, { status: 'cancelled', reason: 'probe-removed', stopProbe: false });
      }
      work = releaseAllTokensForTrain(work, probe.id, tickNo);
      work = {
        ...work,
        signaling: {
          ...work.signaling,
          testProbes: work.signaling.testProbes.filter((p) => p.id !== probe.id),
        },
      };
      work = appendSignalingEvent(
        work,
        'probeRemoved',
        `Kereta uji ${probe.name} dihapus.`,
        { trainId: probe.id, blockId: probe.blockId },
        tickNo,
      );
      return { ok: true, state: work };
    }

    case 'clearProbeTrains': {
      const probes = work.signaling.testProbes
        .slice()
        .sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
      for (const probe of probes) {
        const route = work.signaling.routes.find(
          (r) => r.trainId === probe.id && (r.status === 'active' || r.status === 'pending'),
        );
        if (route) {
          work = cancelRoute(work, route.id, tickNo, { status: 'cancelled', reason: 'probes-cleared', stopProbe: false });
        }
        work = releaseAllTokensForTrain(work, probe.id, tickNo);
        work = appendSignalingEvent(
          work,
          'probeRemoved',
          `Kereta uji ${probe.name} dihapus (bersihkan semua).`,
          { trainId: probe.id, blockId: probe.blockId },
          tickNo,
        );
      }
      work = {
        ...work,
        signaling: { ...work.signaling, testProbes: [] },
      };
      return { ok: true, state: work };
    }

    case 'triggerTestSignalDegraded': {
      const result = triggerTestSignalDegraded(work, {
        areaId: command.areaId ?? null,
        segmentId: command.segmentId ?? null,
        durationTicks: command.durationTicks ?? null,
        tick: tickNo,
      });
      if (!result.ok) return fail(result.error ?? 'Gagal mengaktifkan gangguan sinyal uji.', 'invalid-state');
      return { ok: true, state: result.state };
    }

    case 'clearTestSignalDegraded': {
      work = clearTestSignalDegraded(work, command.areaId ?? null, tickNo);
      return { ok: true, state: work };
    }

    default: {
      return fail('Command persinyalan tidak dikenal.', 'invalid-command');
    }
  }
}

/** Daftar tipe Command Tahap 3B (untuk routing engine). */
export const PHASE3B_COMMAND_TYPES: ReadonlyArray<string> = [
  'setSignalPriority',
  'setCrossingPolicy',
  'setMinHeadway',
  'spawnProbeTrain',
  'removeProbeTrain',
  'clearProbeTrains',
  'triggerTestSignalDegraded',
  'clearTestSignalDegraded',
];

export type { SignalRoute };
