import { describe, expect, it } from 'vitest';
import {
  AUTO_BLOCK_LENGTH_M,
  AUTO_MIN_HEADWAY_SEC,
  RUNNING_HAND,
  SIGNAL_DEGRADED_MAX_SPEED_KMH,
} from '../../src/engine/balance';
import type { Command, Phase3BCommandPayload } from '../../src/engine/commands';
import { computeLaaPower } from '../../src/engine/electrification/power';
import { applyCommand, buildSnapshot, createNewGame, tick } from '../../src/engine/engine';
import { validateState } from '../../src/engine/save/validate';
import { computeSignalAspect } from '../../src/engine/signaling/aspects';
import { rebuildBlocks } from '../../src/engine/signaling/blocks';
import type { Gardu, GameState, SegLaa, Segment, Station, TrackNode } from '../../src/engine/types';
import { SimHost } from '../../src/worker/simHost';
import type { WorkerToUiMessage } from '../../src/worker/protocol';

const RUNTIME = { paused: true, speed: 1, tickMs: 0, ticksPerSec: 0, timestampRealMs: 0 };

function seg(id: string, fromNodeId: string, toNodeId: string, fromLng: number, toLng: number, overrides: Partial<Segment> = {}): Segment {
  return {
    id,
    fromNodeId,
    toNodeId,
    from: { lng: fromLng, lat: -6.2 },
    to: { lng: toLng, lat: -6.2 },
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
    connectedToStation: true,
    usable: true,
    capacityFactor: 1,
    satisfactionPenaltyPerDay: 0,
    upgrade: null,
    ...overrides,
  };
}

/**
 * Jaringan uji terintegrasi:
 * st-1 (n-1) → seg-a double 700 m ber-LAA berdaya → seg-b double 700 m ber-LAA berdaya
 * → seg-s single 800 m tanpa LAA (token) → n-4.
 * Stasiun st-1 punya jalur lurus, peron & 1 siding.
 */
function integratedState(): GameState {
  const base = createNewGame({ mode: 'Sandbox', difficulty: 'Normal', company: 'Uji Integrasi', seed: 606 });
  const nodes: TrackNode[] = [
    { id: 'n-1', coord: { lng: 106.8, lat: -6.2 }, kind: 'station', stationId: 'st-1', depotId: null },
    { id: 'n-2', coord: { lng: 106.82, lat: -6.2 }, kind: 'junction', stationId: null, depotId: null },
    { id: 'n-3', coord: { lng: 106.84, lat: -6.2 }, kind: 'junction', stationId: null, depotId: null },
    { id: 'n-4', coord: { lng: 106.86, lat: -6.2 }, kind: 'buffer', stationId: null, depotId: null },
  ];
  const segments: Segment[] = [
    seg('seg-a', 'n-1', 'n-2', 106.8, 106.82, { lengthM: 700 }),
    seg('seg-b', 'n-2', 'n-3', 106.82, 106.84, { lengthM: 700 }),
    seg('seg-s', 'n-3', 'n-4', 106.84, 106.86, { tracks: 1, electrified: false, lengthM: 800 }),
  ];
  const stations: Station[] = [
    {
      id: 'st-1',
      name: 'Stasiun Integrasi',
      coord: { lng: 106.8, lat: -6.2 },
      mode: 'KRL',
      status: 'active',
      platformTracks: 2,
      sidingTracks: 1,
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
      nodeId: 'n-1',
      connectedTrackCount: 1,
    },
  ];
  const gardus: Gardu[] = [
    {
      id: 'gardu-1',
      name: 'Gardu Integrasi',
      coord: { lng: 106.8, lat: -6.2 },
      status: 'active',
      capacityKva: 100_000,
      builtAtTick: 0,
      constructionProjectId: null,
      nodeId: 'n-1',
      buildCost: 1,
    },
  ];
  const laaBase: SegLaa[] = segments
    .filter((s) => s.electrified)
    .map((s) => ({
      id: `laa-${s.id}`,
      segmentId: s.id,
      status: 'active' as const,
      installedAtTick: 0,
      constructionProjectId: null,
    }));
  const segLaa = computeLaaPower(nodes, segments, gardus, laaBase, []);
  const withNetwork: GameState = {
    ...base,
    nodes,
    segments,
    stations,
    gardus,
    segLaa,
    electrification: { version: 1, faults: [] },
    faults: [],
    networkVersion: base.networkVersion + 1,
    stationVersion: base.stationVersion + 1,
    electrificationVersion: base.electrificationVersion + 1,
  };
  return rebuildBlocks(withNetwork);
}

function send(
  state: GameState,
  command: Phase3BCommandPayload & { cmdId?: string },
): { state: GameState; ok: boolean; code?: string; error?: string } {
  const res = applyCommand(state, { ...command, cmdId: command.cmdId ?? 'c1' } as Command);
  return {
    state: res.state,
    ok: res.result.ok,
    code: res.result.ok ? undefined : res.result.code,
    error: res.result.ok ? undefined : res.result.error,
  };
}

function tickN(state: GameState, n: number): GameState {
  let cur = state;
  for (let i = 0; i < n; i += 1) cur = tick(cur).state;
  return cur;
}

describe('P3B-5 Integrasi snapshot, command & tick persinyalan', () => {
  it('snapshot.signaling mengekspos kontrak lengkap untuk Tahap 3C/3D', () => {
    const state = integratedState();
    expect(state.segLaa.every((laa) => laa.powered === true)).toBe(true);
    const snap = buildSnapshot(state, RUNTIME);
    const sig = snap.signaling;

    // Blok: seg-a & seg-b double berdaya → auto-block-350 (350 m per blok), seg-s single → token.
    const segA = (state.signaling.blocksBySegment['seg-a'] ?? []).map((id) =>
      state.signaling.blocks.find((b) => b.id === id),
    );
    expect(segA).toHaveLength(4);
    expect(segA.every((b) => b?.blockMode === 'auto-block-350')).toBe(true);
    expect(segA.every((b) => Math.abs((b?.lengthM ?? 0) - AUTO_BLOCK_LENGTH_M) < 1e-6)).toBe(true);
    const segS = (state.signaling.blocksBySegment['seg-s'] ?? []).map((id) =>
      state.signaling.blocks.find((b) => b.id === id),
    );
    expect(segS).toHaveLength(1);
    expect(segS[0]?.blockMode).toBe('single-track-token');
    expect(segS[0]?.lane).toBe('both');

    // Blok stasiun: lurus, peron (40 km/j), siding (30 km/j) — semuanya < 50 km/j untuk loop/siding.
    const topo = sig.stationTopologies['st-1'];
    expect(topo).toBeDefined();
    expect(topo?.runningHand).toBe(RUNNING_HAND);
    expect(topo?.hasThroughTrack).toBe(true);
    expect(topo?.throughBlockIds.length).toBe(2);
    expect(topo?.platformBlockIds.length).toBe(2);
    expect(topo?.sidingBlockIds.length).toBe(1);
    expect(topo?.entrySignalIds.length).toBe(2);
    expect(topo?.throughSignalIds.length).toBe(2);
    expect(topo?.exitSignalIds.length).toBe(2);
    expect(topo?.speedBoards.length).toBeGreaterThan(0);
    const blockById = new Map(sig.blocks.map((b) => [b.id, b]));
    for (const id of topo?.platformBlockIds ?? []) {
      expect(blockById.get(id)?.speedLimitKmh).toBeLessThan(50);
    }
    for (const id of topo?.sidingBlockIds ?? []) {
      expect(blockById.get(id)?.speedLimitKmh).toBeLessThan(50);
    }

    // Sinyal: keempat jenis hadir; aspek dihitung murni & konsisten dengan computeSignalAspect.
    const kinds = new Set(sig.signals.map((s) => s.kind));
    expect(kinds.has('entry')).toBe(true);
    expect(kinds.has('through')).toBe(true);
    expect(kinds.has('exit')).toBe(true);
    expect(kinds.has('block')).toBe(true);
    expect(sig.signals.length).toBe(state.signaling.signals.length);
    for (const signal of sig.signals) {
      expect(signal.aspect).toBe(computeSignalAspect(state, signal.id));
      expect(sig.aspects[signal.id]).toBe(signal.aspect);
      expect(signal.aspectMaxSpeedKmh).toBeGreaterThanOrEqual(0);
    }
    // Aspek tidak pernah disimpan di state.
    for (const stored of state.signaling.signals) {
      expect('aspect' in stored).toBe(false);
    }

    // Papan kecepatan & seksi single track.
    expect(sig.speedBoards.length).toBeGreaterThan(0);
    for (const board of sig.speedBoards) {
      expect(board.label).toBe(`${board.speedKmh}km/j`);
    }
    expect(sig.singleTrackSections).toHaveLength(1);
    expect(sig.singleTrackSections[0]?.segmentId).toBe('seg-s');
    expect(sig.singleTrackSections[0]?.tokenOwnerTrainId).toBeNull();

    // Kontainer baca-saja lain + kebijakan default.
    expect(sig.routes).toEqual([]);
    expect(sig.testProbes).toEqual([]);
    expect(sig.recentEvents).toEqual([]);
    expect(sig.signalDegradedAreas).toEqual([]);
    expect(sig.policies).toEqual({
      priorityOrder: ['KAJJ', 'KRL'],
      crossingPolicy: 'auto',
      minHeadwaySec: AUTO_MIN_HEADWAY_SEC,
    });
    expect(sig.runningHand).toBe('right');
  });

  it('8 command 3B lewat engine → tick → snapshot mencerminkan perubahan', () => {
    let state = integratedState();
    expect(validateState(state).ok).toBe(true);

    // Kebijakan: validasi & penerapan.
    expect(send(state, { type: 'setMinHeadway', minHeadwaySec: 120 }).code).toBe('validation-failed');
    const minH = send(state, { type: 'setMinHeadway', minHeadwaySec: 240 });
    expect(minH.ok).toBe(true);
    state = minH.state;
    expect(send(state, { type: 'setCrossingPolicy', policy: 'prefer-fwd' as never }).ok).toBe(true);
    state = send(state, { type: 'setCrossingPolicy', policy: 'prefer-fwd' }).state;
    expect(send(state, { type: 'setSignalPriority', priorityOrder: [] }).code).toBe('validation-failed');
    state = send(state, { type: 'setSignalPriority', priorityOrder: ['KRL', 'KAJJ'] }).state;

    let snap = buildSnapshot(state, RUNTIME);
    expect(snap.signaling.policies.minHeadwaySec).toBe(240);
    expect(snap.signaling.policies.crossingPolicy).toBe('prefer-fwd');
    expect(snap.signaling.policies.priorityOrder).toEqual(['KRL', 'KAJJ']);

    // spawnProbeTrain → rute pending → tick → aktif → bergerak → tiba.
    const spawned = send(state, { type: 'spawnProbeTrain', segmentId: 'seg-a', direction: 'fwd', name: 'Uji' });
    expect(spawned.ok).toBe(true);
    state = spawned.state;
    snap = buildSnapshot(state, RUNTIME);
    expect(snap.signaling.testProbes).toHaveLength(1);
    expect(snap.signaling.routes).toHaveLength(1);
    expect(snap.signaling.routes[0]?.status).toBe('pending');
    expect(snap.signaling.recentEvents.some((e) => e.type === 'probeSpawned')).toBe(true);
    const probeId = snap.signaling.testProbes[0]?.id as string;

    state = tickN(state, 1);
    snap = buildSnapshot(state, RUNTIME);
    expect(snap.signaling.routes[0]?.status).toBe('active');

    let arrived = false;
    for (let i = 0; i < 400; i += 1) {
      state = tick(state).state;
      expect(validateState(state).ok).toBe(true);
      if (state.signaling.testProbes.find((p) => p.id === probeId)?.status === 'arrived') {
        arrived = true;
        break;
      }
    }
    expect(arrived).toBe(true);
    snap = buildSnapshot(state, RUNTIME);
    expect(snap.signaling.routes[0]?.status).toBe('released');
    const eventTypes = snap.signaling.recentEvents.map((e) => e.type);
    expect(eventTypes).toContain('routeGranted');
    expect(eventTypes).toContain('probeArrived');

    // signalDegraded uji: aktif → aspek kuning & batas 40 km/j → resolusi.
    const degraded = send(state, { type: 'triggerTestSignalDegraded', segmentId: 'seg-b', durationTicks: 600 });
    expect(degraded.ok).toBe(true);
    state = degraded.state;
    snap = buildSnapshot(state, RUNTIME);
    expect(snap.signaling.signalDegradedAreas).toHaveLength(1);
    expect(snap.signaling.signalDegradedAreas[0]?.status).toBe('active');
    const degradedSignal = snap.signaling.signals.find(
      (s) => s.segmentId === 'seg-b' && s.aspect === 'yellow',
    );
    expect(degradedSignal).toBeDefined();
    expect(degradedSignal?.aspectMaxSpeedKmh).toBe(SIGNAL_DEGRADED_MAX_SPEED_KMH);
    expect(send(state, { type: 'triggerTestSignalDegraded', segmentId: 'seg-b' }).ok).toBe(false);
    const cleared = send(state, { type: 'clearTestSignalDegraded' });
    expect(cleared.ok).toBe(true);
    state = cleared.state;
    snap = buildSnapshot(state, RUNTIME);
    expect(snap.signaling.signalDegradedAreas.every((a) => a.status === 'resolved')).toBe(true);
    expect(snap.signaling.recentEvents.some((e) => e.type === 'signalDegradedResolved')).toBe(true);

    // removeProbeTrain & clearProbeTrains.
    const second = send(state, { type: 'spawnProbeTrain', segmentId: 'seg-a', direction: 'bwd', name: 'Uji 2' });
    expect(second.ok).toBe(true);
    state = second.state;
    const removed = send(state, { type: 'removeProbeTrain', probeId });
    expect(removed.ok).toBe(true);
    state = removed.state;
    expect(send(state, { type: 'removeProbeTrain', probeId: 'probe-tidak-ada' }).code).toBe('not-found');
    const clearedProbes = send(state, { type: 'clearProbeTrains' });
    expect(clearedProbes.ok).toBe(true);
    state = clearedProbes.state;
    snap = buildSnapshot(state, RUNTIME);
    expect(snap.signaling.testProbes).toEqual([]);
    expect(snap.signaling.singleTrackSections.every((s) => s.tokenOwnerTrainId === null)).toBe(true);
    expect(validateState(state).ok).toBe(true);
  });

  it('aspek pada snapshot murni dari okupansi: B_n merah → B_{n-1} kuning → B_{n-2} hijau', () => {
    const base = integratedState();
    const occupiedBlock = base.signaling.blocks.find((b) => b.id === 'blk-seg-b-fwd-0');
    expect(occupiedBlock).toBeDefined();
    const withProbe: GameState = {
      ...base,
      signaling: {
        ...base.signaling,
        testProbes: [
          {
            id: 'probe-snap',
            name: 'Snap',
            propulsion: 'electric',
            serviceClass: 'KRL',
            trainLengthM: 100,
            maxSpeedKmh: 120,
            routeId: 'route-probe-snap',
            blockId: 'blk-seg-b-fwd-0',
            offsetM: 40,
            direction: 1,
            speedMs: 0,
            status: 'holding',
            enteredBlockAtTick: 0,
            waitedTicks: 0,
            totalDistanceM: 40,
            spadCount: 0,
            createdAtTick: 0,
          },
        ],
      },
    };
    const snap = buildSnapshot(withProbe, RUNTIME);
    const byId = new Map(snap.signaling.signals.map((s) => [s.id, s]));
    expect(byId.get('sig-blk-seg-b-fwd-0')?.aspect).toBe('red');
    expect(byId.get('sig-blk-seg-a-fwd-1')?.aspect).toBe('yellow');
    expect(byId.get('sig-blk-seg-a-fwd-0')?.aspect).toBe('green');
    expect(byId.get('sig-blk-seg-b-fwd-0')?.aspectMaxSpeedKmh).toBe(0);
    // Arah berlawanan tidak terpengaruh oleh blok lajur fwd yang terisi.
    expect(byId.get('sig-blk-seg-b-bwd-0')?.aspect).toBe('green');
  });

  it('Worker (SimHost) merutekan command 3B dan mengirim snapshot dengan view signaling', () => {
    const messages: WorkerToUiMessage[] = [];
    const host = new SimHost({ now: () => 1_000, post: (message) => messages.push(message) });
    const state = integratedState();
    host.handleMessage({ type: 'init', cmdId: 'init', state, regionData: null });
    host.handleMessage({ type: 'setSignalPriority', cmdId: 'prio', priorityOrder: ['KRL', 'KAJJ'] });
    host.handleMessage({ type: 'spawnProbeTrain', cmdId: 'spawn', segmentId: 'seg-a', direction: 'fwd', name: 'W' });

    const results = messages.filter(
      (m): m is Extract<WorkerToUiMessage, { type: 'commandResult' }> => m.type === 'commandResult',
    );
    expect(results.some((r) => r.result.cmdId === 'prio' && r.result.ok)).toBe(true);
    expect(results.some((r) => r.result.cmdId === 'spawn' && r.result.ok)).toBe(true);

    const snapshots = messages.filter(
      (m): m is Extract<WorkerToUiMessage, { type: 'snapshot' }> => m.type === 'snapshot',
    );
    const last = snapshots[snapshots.length - 1];
    expect(last?.snapshot.signaling.testProbes).toHaveLength(1);
    expect(last?.snapshot.signaling.policies.priorityOrder).toEqual(['KRL', 'KAJJ']);
    expect(last?.snapshot.signaling.blocks.length).toBeGreaterThan(0);
    expect(last?.snapshot.signaling.signals.every((s) => ['red', 'yellow', 'green'].includes(s.aspect))).toBe(true);
  });
});
