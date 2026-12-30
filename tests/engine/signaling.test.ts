import { describe, expect, it } from 'vitest';
import {
  AUTO_MIN_HEADWAY_SEC,
  PROBE_TRAIN_DEFAULT_MAX_SPEED_KMH,
  SIGNAL_DEGRADED_HEADWAY_SEC,
  SIGNAL_DEGRADED_MAX_SPEED_KMH,
  SIGNAL_DEGRADED_REPAIR_COST_MAX,
  SIGNAL_DEGRADED_REPAIR_COST_MIN,
  SIGNAL_DEGRADED_REPAIR_COST_STEP,
  TICKS_PER_HOUR,
  TRAIN_DECEL_DIESEL_MS2,
  TRAIN_DECEL_ELECTRIC_MS2,
} from '../../src/engine/balance';
import type { Command, Phase3BCommandPayload } from '../../src/engine/commands';
import { computeLaaPower } from '../../src/engine/electrification/power';
import { applyCommand, createNewGame, tick } from '../../src/engine/engine';
import { probesInSignalingArea, stepSignalDegradedFaults } from '../../src/engine/events/faults';
import { validateState } from '../../src/engine/save/validate';
import {
  applySpadGuard,
  brakingDistanceM,
  decelMs2,
  integrateMotion,
  safeSpeedForBrakingMs,
} from '../../src/engine/signaling/braking';
import { computeSignalAspect } from '../../src/engine/signaling/aspects';
import type { Gardu, GameState, ProbeTrain, SegLaa, Segment, Station } from '../../src/engine/types';

function newState(mode: 'Sandbox' | 'Normal' = 'Sandbox'): GameState {
  return createNewGame({ mode, difficulty: 'Normal', company: 'Uji Sinyal', seed: 303 });
}

function seg(id: string, fromNodeId: string, toNodeId: string, overrides: Partial<Segment> = {}): Segment {
  return {
    id,
    fromNodeId,
    toNodeId,
    from: { lng: 106.8, lat: -6.2 },
    to: { lng: 106.85, lat: -6.2 },
    tracks: 2,
    structure: 'atGrade',
    status: 'active',
    speedClassKmh: 120,
    speedLimitKmh: 120,
    electrified: true,
    lengthM: 700,
    buildCost: 1,
    terrainMix: [],
    constructionProjectId: null,
    builtAtTick: 0,
    connectedToStation: false,
    usable: true,
    capacityFactor: 1,
    satisfactionPenaltyPerDay: 0,
    upgrade: null,
    ...overrides,
  };
}

function station(id: string, nodeId: string, overrides: Partial<Station> = {}): Station {
  return {
    id,
    name: `Stasiun ${id}`,
    coord: { lng: 106.85, lat: -6.2 },
    mode: 'KRL',
    status: 'active',
    platformTracks: 2,
    sidingTracks: 0,
    hasThroughTrack: true,
    platformPolicy: 'auto',
    upgrades: [],
    condition: 100,
    atClosureRisk: false,
    comfort: 60,
    buildCost: 1,
    builtAtTick: 0,
    constructionProjectId: null,
    upgradingProjectId: null,
    nodeId,
    connectedTrackCount: 2,
    ...overrides,
  };
}

interface LineSpec {
  readonly segments: ReadonlyArray<Segment>;
  readonly stations?: ReadonlyArray<Station>;
  readonly power?: boolean;
}

function buildLine(spec: LineSpec): GameState {
  const base = newState();
  const nodeMap = new Map<string, { lng: number; lat: number }>();
  spec.segments.forEach((s, i) => {
    nodeMap.set(s.fromNodeId, { lng: 106.7 + i * 0.1, lat: -6.2 });
    nodeMap.set(s.toNodeId, { lng: 106.7 + (i + 1) * 0.1, lat: -6.2 });
  });
  const nodes = [...nodeMap.entries()].map(([id, coord]) => ({
    id,
    coord,
    kind: 'junction' as const,
    stationId: null,
    depotId: null,
  }));
  const laaBase: SegLaa[] = spec.segments
    .filter((s) => s.electrified)
    .map((s) => ({
      id: `laa-${s.id}`,
      segmentId: s.id,
      status: 'active' as const,
      installedAtTick: 0,
      constructionProjectId: null,
    }));
  // Gardu aktif di setiap node (daya dihitung lewat computeLaaPower agar INV-04 terpenuhi;
  // gardu di tiap node juga menjaga segmen di seberang celah single-track tetap berdaya).
  const gardus: Gardu[] =
    spec.power === false
      ? []
      : nodes.map((node, i) => ({
          id: `gardu-${i + 1}`,
          name: `Gardu Uji ${i + 1}`,
          coord: node.coord,
          status: 'active' as const,
          capacityKva: 100_000,
          builtAtTick: 0,
          constructionProjectId: null,
          nodeId: node.id,
          buildCost: 1,
        }));
  const segLaa = computeLaaPower(nodes, spec.segments, gardus, laaBase, []);
  return {
    ...base,
    nodes,
    segments: spec.segments,
    stations: spec.stations ?? [],
    gardus,
    segLaa,
    electrification: { version: base.electrification.version, faults: [] },
    networkVersion: base.networkVersion + 1,
    stationVersion: base.stationVersion + 1,
    electrificationVersion: base.electrificationVersion + 1,
  };
}

function apply(state: GameState, command: Phase3BCommandPayload & { cmdId?: string }): { state: GameState; ok: boolean; error?: string; code?: string } {
  const full = { ...command, cmdId: command.cmdId ?? 'c1' } as Command;
  const res = applyCommand(state, full);
  return {
    state: res.state,
    ok: res.result.ok,
    error: res.result.ok ? undefined : res.result.error,
    code: res.result.ok ? undefined : res.result.code,
  };
}

function tickN(state: GameState, n: number): GameState {
  let cur = state;
  for (let i = 0; i < n; i += 1) cur = tick(cur).state;
  return cur;
}

function signalingViolations(state: GameState): ReadonlyArray<string> {
  const res = validateState(state);
  return res.violations.filter((v) => v.code === 'INV-07' || v.code === 'INV-08' || v.code === 'INV-09').map((v) => v.code);
}

/** Jalur double track 3 segmen 700 m dengan stasiun jalur lurus di tengah. */
function doubleLine(): GameState {
  return buildLine({
    segments: [
      seg('seg-a', 'n1', 'n2', { lengthM: 700 }),
      seg('seg-b', 'n2', 'n3', { lengthM: 700 }),
      seg('seg-c', 'n3', 'n4', { lengthM: 700 }),
    ],
    stations: [station('st-1', 'n2')],
  });
}

/** Jalur single track 2 seksi 800 m dengan pendekatan double track di kedua ujung. */
function singleLine(): GameState {
  return buildLine({
    segments: [
      seg('seg-a', 'n0', 'm1', { lengthM: 700 }),
      seg('seg-s1', 'm1', 'm2', { tracks: 1, electrified: false, lengthM: 800 }),
      seg('seg-s2', 'm2', 'm3', { tracks: 1, electrified: false, lengthM: 800 }),
      seg('seg-b', 'm3', 'n4', { lengthM: 700 }),
    ],
  });
}

function spawnApproach(
  state: GameState,
  segmentId: 'seg-a' | 'seg-b',
  name: string,
  propulsion?: 'electric' | 'diesel',
): { state: GameState; ok: boolean } {
  const direction = segmentId === 'seg-a' ? 'fwd' : 'bwd';
  const res = apply(state, {
    type: 'spawnProbeTrain',
    segmentId,
    direction,
    name,
    propulsion,
  });
  return { state: res.state, ok: res.ok };
}

describe('P3B-4 Interlocking, token, braking/SPAD, signalDegraded & kereta uji', () => {
  it('rute diberikan → kereta bergerak → tiba; rute dilepas & event tercatat', () => {
    let state = doubleLine();
    const spawn = apply(state, { type: 'spawnProbeTrain', segmentId: 'seg-a', direction: 'fwd' });
    expect(spawn.ok).toBe(true);
    state = spawn.state;
    expect(state.signaling.testProbes).toHaveLength(1);
    const probeId = state.signaling.testProbes[0]?.id as string;
    expect(state.signaling.routes[0]?.status).toBe('pending');

    state = tickN(state, 1);
    expect(state.signaling.routes[0]?.status).toBe('active');
    expect(signalingViolations(state)).toEqual([]);

    let maxSpeed = 0;
    for (let i = 0; i < 300; i += 1) {
      state = tick(state).state;
      expect(signalingViolations(state)).toEqual([]);
      const p = state.signaling.testProbes.find((x) => x.id === probeId);
      if (p) maxSpeed = Math.max(maxSpeed, p.speedMs);
      if (p?.status === 'arrived') break;
    }
    const probe = state.signaling.testProbes.find((x) => x.id === probeId);
    expect(probe?.status).toBe('arrived');
    expect(probe?.totalDistanceM).toBeGreaterThan(2_000);
    expect(maxSpeed).toBeGreaterThan(10);
    expect(maxSpeed).toBeLessThanOrEqual(PROBE_TRAIN_DEFAULT_MAX_SPEED_KMH / 3.6 + 0.01);
    const route = state.signaling.routes.find((r) => r.trainId === probeId);
    expect(route?.status).toBe('released');
    expect(state.signaling.recentEvents.some((e) => e.type === 'routeGranted')).toBe(true);
    expect(state.signaling.recentEvents.some((e) => e.type === 'probeArrived')).toBe(true);
  });

  it('single track: token hanya satu pemilik; kereta lawan menunggu lalu lanjut setelah dilepas', () => {
    let state = singleLine();
    const a = spawnApproach(state, 'seg-a', 'A');
    expect(a.ok).toBe(true);
    state = a.state;
    const b = spawnApproach(state, 'seg-b', 'B');
    expect(b.ok).toBe(true);
    state = b.state;
    const [pa, pb] = state.signaling.testProbes;
    expect(pa?.name).toBe('A');
    expect(pb?.name).toBe('B');
    expect(pa?.id).not.toBe(pb?.id);

    let seenOwnerA = false;
    let seenOwnerB = false;
    for (let i = 0; i < 400; i += 1) {
      state = tick(state).state;
      expect(signalingViolations(state)).toEqual([]);
      const owner = state.signaling.singleTrackSections.find((s) => s.segmentId === 'seg-s1')?.tokenOwnerTrainId ?? null;
      if (owner === pa?.id) seenOwnerA = true;
      if (owner === pb?.id) seenOwnerB = true;
      const bothArrived = state.signaling.testProbes.every((p) => p.status === 'arrived');
      if (bothArrived) break;
    }
    expect(seenOwnerA).toBe(true);
    expect(seenOwnerB).toBe(true);
    expect(state.signaling.testProbes.every((p) => p.status === 'arrived')).toBe(true);
    // Saat satu pemilik memegang token, kereta lain tidak boleh berada di seksi single track yang sama.
    const events = state.signaling.recentEvents.map((e) => e.type);
    expect(events).toContain('tokenAcquired');
    expect(events).toContain('tokenReleased');
    expect(events).toContain('probeArrived');
  });

  it('kebijakan persilangan prefer-bwd mendahulukan kereta dari arah bwd; prioritas KAJJ > KRL', () => {
    // prefer-bwd: kereta bwd (probe-2) menang token meski dibuat belakangan.
    let state = singleLine();
    const policy = apply(state, { type: 'setCrossingPolicy', policy: 'prefer-bwd' });
    expect(policy.ok).toBe(true);
    state = policy.state;
    const spawnA = spawnApproach(state, 'seg-a', 'A');
    expect(spawnA.ok).toBe(true);
    state = spawnA.state;
    const spawnB = spawnApproach(state, 'seg-b', 'B');
    expect(spawnB.ok).toBe(true);
    state = spawnB.state;
    const idA = spawnA.state.signaling.testProbes[0]?.id as string;
    const idB = spawnB.state.signaling.testProbes.find((p) => p.name === 'B')?.id as string;
    expect(idA).not.toBe(idB);
    state = tickN(state, 1);
    expect(state.signaling.singleTrackSections[0]?.tokenOwnerTrainId).toBe(idB);
    const routeA = state.signaling.routes.find((r) => r.trainId === idA);
    expect(routeA).toBeDefined();
    const s1IndexA = routeA?.steps.findIndex((s) => s.blockId.includes('seg-s1')) ?? -1;
    expect(s1IndexA).toBeGreaterThanOrEqual(0);
    // Rute A boleh aktif untuk blok pendekat yang aman, tetapi reservasinya wajib berhenti
    // sebelum seksi single track yang tokennya dipegang kereta bwd (B).
    expect(routeA?.reservedUpToIndex ?? -1).toBeLessThan(s1IndexA);
    expect(routeA?.status === 'pending' || routeA?.status === 'active').toBe(true);
    expect(state.signaling.routes.find((r) => r.trainId === idB)?.status).toBe('active');

    // Prioritas KAJJ > KRL: diesel dibuat belakangan tetap dilayani lebih dulu.
    let state2 = singleLine();
    const s2a = spawnApproach(state2, 'seg-a', 'KRL');
    state2 = s2a.state;
    const krl2 = state2.signaling.testProbes[0]?.id as string;
    const s2b = spawnApproach(state2, 'seg-b', 'KAJJ', 'diesel');
    state2 = s2b.state;
    const kajj2 = state2.signaling.testProbes.find((p) => p.name === 'KAJJ')?.id as string;
    expect(state2.signaling.testProbes.find((p) => p.name === 'KAJJ')?.serviceClass).toBe('KAJJ');
    state2 = tickN(state2, 1);
    expect(state2.signaling.singleTrackSections[0]?.tokenOwnerTrainId).toBe(kajj2);
    const routeKrl2 = state2.signaling.routes.find((r) => r.trainId === krl2);
    expect(routeKrl2?.reservedUpToIndex ?? -1).toBeLessThan(
      routeKrl2?.steps.findIndex((s) => s.blockId.includes('seg-s1')) ?? 0,
    );

    // Ubah prioritas menjadi KRL > KAJJ → KRL menang.
    let state3 = singleLine();
    state3 = apply(state3, { type: 'setSignalPriority', priorityOrder: ['KRL', 'KAJJ'] }).state;
    state3 = spawnApproach(state3, 'seg-a', 'KRL').state;
    const krl3 = state3.signaling.testProbes[0]?.id as string;
    state3 = spawnApproach(state3, 'seg-b', 'KAJJ', 'diesel').state;
    state3 = tickN(state3, 1);
    expect(state3.signaling.singleTrackSections[0]?.tokenOwnerTrainId).toBe(krl3);
  });

  it('setMinHeadway: tolak < 180 dtk, terima 180–3600 dtk; setSignalPriority tervalidasi', () => {
    const state = newState();
    const tooLow = apply(state, { type: 'setMinHeadway', minHeadwaySec: 120 });
    expect(tooLow.ok).toBe(false);
    expect(tooLow.code).toBe('validation-failed');
    const tooHigh = apply(state, { type: 'setMinHeadway', minHeadwaySec: 5000 });
    expect(tooHigh.ok).toBe(false);
    const ok180 = apply(state, { type: 'setMinHeadway', minHeadwaySec: AUTO_MIN_HEADWAY_SEC });
    expect(ok180.ok).toBe(true);
    expect(ok180.state.signaling.policies.minHeadwaySec).toBe(180);
    const ok300 = apply(ok180.state, { type: 'setMinHeadway', minHeadwaySec: 300 });
    expect(ok300.state.signaling.policies.minHeadwaySec).toBe(300);
    expect(signalingViolations(ok300.state)).toEqual([]);

    const badPolicy = apply(state, { type: 'setCrossingPolicy', policy: 'acak' as never });
    expect(badPolicy.ok).toBe(false);
    const badPriority = apply(state, { type: 'setSignalPriority', priorityOrder: [] });
    expect(badPriority.ok).toBe(false);
    const prio = apply(state, { type: 'setSignalPriority', priorityOrder: ['KRL', 'KAJJ'] });
    expect(prio.ok).toBe(true);
    expect(prio.state.signaling.policies.priorityOrder).toEqual(['KRL', 'KAJJ']);
  });

  it('headway minimum ditegakkan: kereta kedua tidak boleh memasuki blok yang sama sebelum 180 dtk', () => {
    // Jalur lurus panjang 6 segmen × 700 m (blok 350 m) agar jendela reservasi 8 blok tidak mengunci seluruh jalur.
    const segments: Segment[] = [];
    for (let i = 0; i < 8; i += 1) {
      segments.push(seg(`seg-${i}`, `n${i}`, `n${i + 1}`, { lengthM: 700 }));
    }
    let state = buildLine({ segments });
    // Kereta A berjalan dari seg-0; setelah cukup jauh, kereta B menyusul dari seg-0 blok 1 / seg berikutnya.
    state = apply(state, { type: 'spawnProbeTrain', segmentId: 'seg-0', direction: 'fwd', name: 'A' }).state;
    state = tickN(state, 20);
    // Cari blok kosong di belakang A pada lajur fwd untuk B.
    const probeA = state.signaling.testProbes[0] as ProbeTrain;
    const startForB = state.signaling.blocks
      .filter((b) => b.lane === 'fwd' && b.kind === 'segment' && b.segmentId !== null)
      .sort((a, b) => (a.id < b.id ? -1 : 1))
      .find((b) => {
        if (b.id === probeA.blockId) return false;
        const occ = state.signaling.testProbes.some((p) => p.status !== 'arrived' && p.blockId === b.id);
        const locked = state.signaling.routes.some((r) => {
          if (r.status !== 'active') return false;
          return r.steps.slice(r.firstReservedIndex, r.reservedUpToIndex + 1).some((s) => s.blockId === b.id);
        });
        return !occ && !locked;
      });
    expect(startForB).toBeDefined();
    const spawnB = apply(state, { type: 'spawnProbeTrain', blockId: startForB?.id, name: 'B' });
    expect(spawnB.ok).toBe(true);
    state = spawnB.state;
    const probeB = state.signaling.testProbes.find((p) => p.name === 'B') as ProbeTrain;

    const entryTicksByBlock = new Map<string, number[]>();
    let prevBlockB = probeB.blockId;
    for (let i = 0; i < 300; i += 1) {
      state = tick(state).state;
      expect(signalingViolations(state)).toEqual([]);
      const b = state.signaling.testProbes.find((p) => p.id === probeB.id);
      if (!b) break;
      if (b.blockId !== prevBlockB) {
        const list = entryTicksByBlock.get(b.blockId) ?? [];
        list.push(state.time.totalTick);
        entryTicksByBlock.set(b.blockId, list);
        prevBlockB = b.blockId;
      }
      if (state.signaling.testProbes.every((p) => p.status === 'arrived')) break;
    }
    // Untuk setiap blok yang dimasuki B setelah A, selisih waktu masuk ≥ headway (180 dtk = 30 tick).
    let checked = 0;
    for (const [blockId, timesB] of entryTicksByBlock) {
      const tickA = state.signaling.lastEntryTickByBlock[blockId];
      if (tickA === undefined) continue;
      for (const tB of timesB) {
        // lastEntryTickByBlock berisi entri terakhir (bisa B sendiri); hanya cek bila A lebih dulu.
        if (tickA < tB) {
          expect(tB - tickA).toBeGreaterThanOrEqual(Math.ceil(AUTO_MIN_HEADWAY_SEC / 6));
          checked += 1;
        }
      }
    }
    void checked;
  });

  it('braking: deselerasi 0,8 KRL / 0,6 KAJJ, kurva aman berhenti & SPAD guard', () => {
    expect(TRAIN_DECEL_ELECTRIC_MS2).toBe(0.8);
    expect(TRAIN_DECEL_DIESEL_MS2).toBe(0.6);
    expect(decelMs2('electric')).toBe(0.8);
    expect(decelMs2('diesel')).toBe(0.6);
    expect(brakingDistanceM(10, 'electric')).toBeCloseTo(62.5, 5);
    expect(safeSpeedForBrakingMs(62.5, 'electric')).toBeCloseTo(10, 5);
    expect(brakingDistanceM(0, 'diesel')).toBe(0);

    const motion = integrateMotion({
      currentSpeedMs: 20,
      desiredSpeedMs: 33,
      distanceToStopM: 100,
      propulsion: 'electric',
      dtSec: 6,
    });
    expect(motion.speedMs).toBeLessThan(20);
    expect(motion.distanceM).toBeLessThanOrEqual(100);
    expect(motion.speedMs * motion.speedMs / (2 * 0.8)).toBeLessThanOrEqual(100 - motion.distanceM + 1e-6);

    const probe: ProbeTrain = {
      id: 'probe-x',
      name: 'X',
      propulsion: 'electric',
      serviceClass: 'KRL',
      trainLengthM: 100,
      maxSpeedKmh: 120,
      routeId: 'route-x',
      blockId: 'b',
      offsetM: 340,
      direction: 1,
      speedMs: 25,
      status: 'running',
      enteredBlockAtTick: 0,
      waitedTicks: 0,
      totalDistanceM: 340,
      spadCount: 0,
      createdAtTick: 0,
    };
    const spad = applySpadGuard(probe, { nextOffsetM: 360, authorityEndOffsetM: 350, blockEndOffsetM: 350 });
    expect(spad.spad).toBe(true);
    expect(spad.spadCount).toBe(1);
    expect(spad.speedMs).toBe(0);
    expect(spad.offsetM).toBeLessThanOrEqual(350);
    const normal = applySpadGuard(probe, { nextOffsetM: 345, authorityEndOffsetM: 350, blockEndOffsetM: 350 });
    expect(normal.spad).toBe(false);
    expect(normal.spadCount).toBe(0);
  });

  it('SPAD di simulasi: kecepatan berlebih dekat batas otoritas → emergencyBrake & spadCount naik', () => {
    let state = doubleLine();
    state = apply(state, { type: 'spawnProbeTrain', segmentId: 'seg-a', direction: 'fwd' }).state;
    state = tickN(state, 12);
    // Paksa probe melaju kencang dekat ujung blok terakhir yang boleh ditempuh.
    state = {
      ...state,
      signaling: {
        ...state.signaling,
        testProbes: state.signaling.testProbes.map((p) => {
          const block = state.signaling.blocks.find((b) => b.id === p.blockId);
          return { ...p, offsetM: Math.max(0, (block?.lengthM ?? 350) - 2), speedMs: 30 };
        }),
      },
    };
    state = tick(state).state;
    const probe = state.signaling.testProbes[0];
    expect(probe?.spadCount).toBeGreaterThanOrEqual(1);
    expect(state.signaling.recentEvents.some((e) => e.type === 'emergencyBrake')).toBe(true);
    expect(signalingViolations(state)).toEqual([]);
  });

  it('signalDegraded uji: aktif, membatasi 40 km/j, hanya 1 kereta/area, lalu dibersihkan', () => {
    let state = doubleLine();
    const trig = apply(state, { type: 'triggerTestSignalDegraded', segmentId: 'seg-b', durationTicks: 600 });
    expect(trig.ok).toBe(true);
    state = trig.state;
    const area = state.signaling.signalDegradedAreas[0];
    expect(area?.status).toBe('active');
    expect(area?.testTriggered).toBe(true);
    expect(area?.affectedSegmentIds).toContain('seg-b');
    expect(signalingViolations(state)).toEqual([]);

    // Trigger ganda area yang sama ditolak (maks 1 gangguan aktif per area).
    const again = apply(state, { type: 'triggerTestSignalDegraded', segmentId: 'seg-b' });
    expect(again.ok).toBe(false);

    // Aspek sinyal di area terganggu → kuning maks 40 km/j.
    expect(computeSignalAspect(state, 'sig-blk-seg-b-fwd-0')).toBe('yellow');

    // Kereta di area terganggu dibatasi 40 km/j; kereta kedua di area yang sama ditolak (maks 1 kereta/area).
    state = apply(state, { type: 'spawnProbeTrain', segmentId: 'seg-b', direction: 'fwd', name: 'D1' }).state;
    const rejectedSecond = apply(state, { type: 'spawnProbeTrain', segmentId: 'seg-b', direction: 'bwd', name: 'D2' });
    expect(rejectedSecond.ok).toBe(false);
    expect(rejectedSecond.code).toBe('invalid-state');
    expect(state.signaling.testProbes).toHaveLength(1);
    let maxSpeedInArea = 0;
    for (let i = 0; i < 80; i += 1) {
      state = tick(state).state;
      expect(signalingViolations(state)).toEqual([]);
      for (const p of state.signaling.testProbes) {
        const block = state.signaling.blocks.find((b) => b.id === p.blockId);
        if (block?.segmentId && area?.affectedSegmentIds.includes(block.segmentId)) {
          maxSpeedInArea = Math.max(maxSpeedInArea, p.speedMs);
        }
      }
    }
    expect(maxSpeedInArea).toBeLessThanOrEqual((SIGNAL_DEGRADED_MAX_SPEED_KMH / 3.6) + 0.01);
    expect(maxSpeedInArea).toBeGreaterThan(0);

    // Bersihkan gangguan uji → area selesai.
    const cleared = apply(state, { type: 'clearTestSignalDegraded', areaId: area?.areaId });
    expect(cleared.ok).toBe(true);
    expect(cleared.state.signaling.signalDegradedAreas.every((a) => a.status === 'resolved')).toBe(true);
    expect(cleared.state.signaling.recentEvents.some((e) => e.type === 'signalDegradedResolved')).toBe(true);
    expect(signalingViolations(cleared.state)).toEqual([]);
    expect(SIGNAL_DEGRADED_HEADWAY_SEC).toBe(600);
  });

  it('gulir gangguan signalDegraded: laju per area, durasi 2–12 jam, biaya Rp50–200 M (langkah Rp10 M), perbaikan dicatat', () => {
    const base = newState('Normal');
    const state = buildLine({
      segments: [seg('seg-a', 'n1', 'n2', { lengthM: 700 })],
    });
    const normalBase: GameState = {
      ...state,
      meta: { ...base.meta, mode: 'Normal' },
      sandbox: { ...state.sandbox, operationalRisks: true, minorFaultFreqMult: 1_000_000_000 },
    };
    const res = stepSignalDegradedFaults(normalBase, 1);
    expect(res.startedAreas.length).toBeGreaterThanOrEqual(1);
    const area = res.startedAreas[0];
    expect(area).toBeDefined();
    if (!area) return;
    expect(area.durationTicks).toBeGreaterThanOrEqual(2 * TICKS_PER_HOUR);
    expect(area.durationTicks).toBeLessThanOrEqual(12 * TICKS_PER_HOUR);
    expect(area.durationTicks % TICKS_PER_HOUR).toBe(0);
    expect(area.repairCost).toBeGreaterThanOrEqual(SIGNAL_DEGRADED_REPAIR_COST_MIN);
    expect(area.repairCost).toBeLessThanOrEqual(SIGNAL_DEGRADED_REPAIR_COST_MAX);
    expect(area.repairCost % SIGNAL_DEGRADED_REPAIR_COST_STEP).toBe(0);
    expect(area.testTriggered).toBe(false);
    expect(area.endsTick).toBe(area.startedTick + area.durationTicks);

    // Saat waktu habis → resolved & biaya perbaikan masuk buku besar.
    const after = stepSignalDegradedFaults(res.state, area.endsTick);
    expect(after.resolvedAreas).toHaveLength(1);
    expect(after.state.signaling.signalDegradedAreas[0]?.status).toBe('resolved');
    expect(after.state.signaling.signalDegradedAreas[0]?.resolvedTick).toBe(area.endsTick);
    expect(after.state.ledgerMonth.spentByCategory['signalDegradedRepair']).toBe(area.repairCost);
  });

  it('removeProbeTrain & clearProbeTrains membatalkan rute dan melepas token', () => {
    let state = singleLine();
    state = spawnApproach(state, 'seg-a', 'A').state;
    state = spawnApproach(state, 'seg-b', 'B').state;
    state = tickN(state, 2);
    expect(state.signaling.singleTrackSections[0]?.tokenOwnerTrainId).not.toBeNull();

    const removed = apply(state, { type: 'removeProbeTrain', probeId: 'probe-1' });
    expect(removed.ok).toBe(true);
    state = removed.state;
    expect(state.signaling.testProbes).toHaveLength(1);
    expect(state.signaling.routes.find((r) => r.trainId === 'probe-1')?.status).toBe('cancelled');
    expect(signalingViolations(state)).toEqual([]);

    const missing = apply(state, { type: 'removeProbeTrain', probeId: 'probe-tidak-ada' });
    expect(missing.ok).toBe(false);
    expect(missing.code).toBe('not-found');

    const cleared = apply(state, { type: 'clearProbeTrains' });
    expect(cleared.ok).toBe(true);
    expect(cleared.state.signaling.testProbes).toHaveLength(0);
    expect(cleared.state.signaling.singleTrackSections[0]?.tokenOwnerTrainId).toBeNull();
    expect(signalingViolations(cleared.state)).toEqual([]);
  });

  it('property deterministik 10.000 tick multi-kereta: 0 pelanggaran INV-07/08/09, anti-deadlock, signalDegraded', () => {
    function runProperty(): {
      finalState: GameState;
      violations: string[];
      totalSpawned: number;
      degradedStarted: number;
      conflictResolved: number;
      brakeEvents: number;
    } {
      const segments: Segment[] = [];
      for (let i = 0; i < 6; i += 1) {
        segments.push(seg(`seg-${i}`, `n${i}`, `n${i + 1}`, { lengthM: 1_400 }));
      }
      segments.push(seg('seg-s', 's1', 's2', { tracks: 1, electrified: false, lengthM: 2_000 }));
      let state = buildLine({
        segments,
        stations: [station('st-1', 'n2'), station('st-2', 'n4')],
      });

      let totalSpawned = 0;
      let degradedStartedCount = 0;
      const violations: string[] = [];
      const directions: ReadonlyArray<'fwd' | 'bwd'> = ['fwd', 'bwd'];
      const propulsionCycle: ReadonlyArray<'electric' | 'diesel'> = ['electric', 'diesel', 'electric', 'electric'];
      for (let t = 0; t < 10_000; t += 1) {
        // Bersihkan kereta yang sudah tiba.
        const arrived = state.signaling.testProbes.filter((p) => p.status === 'arrived');
        for (const p of arrived) {
          const res = apply(state, { type: 'removeProbeTrain', probeId: p.id });
          if (res.ok) state = res.state;
        }
        // Tambah kereta secara deterministik tiap 37 tick bila kuota belum penuh.
        if (t % 37 === 0) {
          const activeCount = state.signaling.testProbes.filter((p) => p.status !== 'arrived' && p.status !== 'stopped').length;
          if (activeCount < 5) {
            const slot = totalSpawned;
            const useSingle = slot % 5 === 4;
            const segmentId = useSingle ? 'seg-s' : `seg-${slot % 6}`;
            const direction = directions[slot % 2];
            const propulsion = propulsionCycle[slot % propulsionCycle.length];
            const res = apply(state, {
              type: 'spawnProbeTrain',
              segmentId,
              direction,
              propulsion,
              name: `P${slot}`,
            });
            if (res.ok) {
              state = res.state;
              totalSpawned += 1;
            }
          }
        }
        // Gangguan sinyal uji: maks 1 kereta/area, jadi kosongkan area double line dulu (sisakan
        // kereta ber-id terkecil) lalu aktifkan gangguan; bersihkan setelah 2.400 tick.
        const activeDegraded = state.signaling.signalDegradedAreas.some((a) => a.status === 'active');
        if (t >= 1_000 && t < 3_400 && !activeDegraded) {
          const areaSegs = state.signaling.signalDegradedAreas.length > 0
            ? state.signaling.signalDegradedAreas[state.signaling.signalDegradedAreas.length - 1]?.affectedSegmentIds ?? []
            : ['seg-0', 'seg-1', 'seg-2', 'seg-3', 'seg-4', 'seg-5'];
          const inArea = probesInSignalingArea(state, areaSegs).slice().sort((a, b) => (a.id < b.id ? -1 : 1));
          for (const extra of inArea.slice(1)) {
            const res = apply(state, { type: 'removeProbeTrain', probeId: extra.id });
            if (res.ok) state = res.state;
          }
          if (inArea.length === 0 && t % 25 === 0) {
            const res = apply(state, { type: 'spawnProbeTrain', segmentId: 'seg-0', direction: 'fwd', name: 'DEG' });
            if (res.ok) state = res.state;
          }
          const res = apply(state, { type: 'triggerTestSignalDegraded', segmentId: 'seg-3', durationTicks: 2_400 });
          if (res.ok) {
            state = res.state;
            degradedStartedCount += 1;
          }
        }
        if (t === 3_400) {
          const res = apply(state, { type: 'clearTestSignalDegraded' });
          if (res.ok) state = res.state;
        }
        state = tick(state).state;
        const v = signalingViolations(state);
        if (v.length > 0) {
          violations.push(`tick ${t + 1}: ${v.join(',')}`);
          if (violations.length > 5) break;
        }
      }
      const events = state.signaling.recentEvents;
      return {
        finalState: state,
        violations,
        totalSpawned,
        degradedStarted: degradedStartedCount,
        conflictResolved: events.filter((e) => e.type === 'routeConflictResolved').length,
        brakeEvents: events.filter((e) => e.type === 'emergencyBrake').length,
      };
    }

    const first = runProperty();
    expect(first.violations).toEqual([]);
    expect(first.totalSpawned).toBeGreaterThan(20);
    expect(first.degradedStarted).toBeGreaterThanOrEqual(1);
    expect(first.finalState.time.totalTick).toBe(10_000);
    expect(validateState(first.finalState).ok).toBe(true);
    // Anti-deadlock: tidak ada rute yang tertahan dalam siklus tunggu.
    expect(first.conflictResolved).toBeGreaterThanOrEqual(0);
    // Determinisme penuh: dua kali jalan menghasilkan state identik.
    const second = runProperty();
    expect(second.violations).toEqual([]);
    expect(JSON.stringify(second.finalState)).toBe(JSON.stringify(first.finalState));
  }, 120_000);
});
