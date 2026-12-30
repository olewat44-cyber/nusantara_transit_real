import { describe, expect, it } from 'vitest';
import type { Command, Phase3BCommandPayload } from '../../src/engine/commands';
import { computeLaaPower } from '../../src/engine/electrification/power';
import { applyCommand, createNewGame, tick } from '../../src/engine/engine';
import { deserializeState } from '../../src/engine/save/deserialize';
import { serializeState } from '../../src/engine/save/serialize';
import { validateState } from '../../src/engine/save/validate';
import { buildSignalingSnapshot } from '../../src/engine/snapshot';
import { rebuildBlocks } from '../../src/engine/signaling/blocks';
import type {
  Coord,
  Gardu,
  GameState,
  SegLaa,
  Segment,
  Station,
  TrackNode,
} from '../../src/engine/types';
import { probesInSignalingArea } from '../../src/engine/events/faults';
import { SimHost } from '../../src/worker/simHost';
import type { WorkerToUiMessage } from '../../src/worker/protocol';

// ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
// Fixture jaringan mini Tahap 3
// ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━

function offsetCoord(from: Coord, bearingDeg: number, distM: number): Coord {
  const rad = (bearingDeg * Math.PI) / 180;
  const mLon = 111_320 * Math.cos((from.lat * Math.PI) / 180);
  return {
    lng: from.lng + (Math.sin(rad) * distM) / mLon,
    lat: from.lat + (Math.cos(rad) * distM) / 111_320,
  };
}

function makeSeg(id: string, a: string, b: string, ca: Coord, cb: Coord, o: Partial<Segment> = {}): Segment {
  return {
    id,
    fromNodeId: a,
    toNodeId: b,
    from: ca,
    to: cb,
    tracks: 2,
    structure: 'atGrade',
    status: 'active',
    speedClassKmh: 120,
    speedLimitKmh: 120,
    electrified: true,
    lengthM: 1400,
    buildCost: 1,
    terrainMix: [],
    constructionProjectId: null,
    builtAtTick: 0,
    connectedToStation: true,
    usable: true,
    capacityFactor: 1,
    satisfactionPenaltyPerDay: 0,
    upgrade: null,
    ...o,
  };
}

function makeStation(id: string, name: string, coord: Coord, nodeId: string, o: Partial<Station> = {}): Station {
  return {
    id,
    name,
    coord,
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
    connectedTrackCount: 1,
    ...o,
  };
}

/**
 * n-1(st-1) —seg-a double LAA 1400 m— n-2 —seg-b double LAA 1400 m— n-3
 * —seg-s single 1000 m— n-4(st-2, siding 2) —seg-c double non-LAA 700 m— n-5
 * —seg-e double LAA 700 m (gardu sendiri di n-5)— n-6.
 */
function finalNetwork(): GameState {
  const base = createNewGame({ mode: 'Sandbox', difficulty: 'Normal', company: 'Tahap 3 Final', seed: 3131 });
  const n1: Coord = { lng: 106.79, lat: -6.2 };
  const n2 = offsetCoord(n1, 90, 1400);
  const n3 = offsetCoord(n2, 90, 1400);
  const n4 = offsetCoord(n3, 90, 1000);
  const n5 = offsetCoord(n4, 90, 700);
  const n6 = offsetCoord(n5, 90, 700);
  const nodes: TrackNode[] = [
    { id: 'n-1', coord: n1, kind: 'station', stationId: 'st-1', depotId: null },
    { id: 'n-2', coord: n2, kind: 'junction', stationId: null, depotId: null },
    { id: 'n-3', coord: n3, kind: 'junction', stationId: null, depotId: null },
    { id: 'n-4', coord: n4, kind: 'station', stationId: 'st-2', depotId: null },
    { id: 'n-5', coord: n5, kind: 'junction', stationId: null, depotId: null },
    { id: 'n-6', coord: n6, kind: 'buffer', stationId: null, depotId: null },
  ];
  const segments: Segment[] = [
    makeSeg('seg-a', 'n-1', 'n-2', n1, n2, { lengthM: 1400 }),
    makeSeg('seg-b', 'n-2', 'n-3', n2, n3, { lengthM: 1400 }),
    makeSeg('seg-s', 'n-3', 'n-4', n3, n4, { tracks: 1, electrified: false, lengthM: 1000 }),
    makeSeg('seg-c', 'n-4', 'n-5', n4, n5, { electrified: false, lengthM: 700 }),
    makeSeg('seg-e', 'n-5', 'n-6', n5, n6, { lengthM: 700 }),
  ];
  const stations: Station[] = [
    makeStation('st-1', 'Stasiun Barat', n1, 'n-1', { platformTracks: 4, sidingTracks: 1, connectedTrackCount: 1 }),
    makeStation('st-2', 'Stasiun Timur', n4, 'n-4', { platformTracks: 2, sidingTracks: 2, connectedTrackCount: 2 }),
  ];
  const gardus: Gardu[] = [
    {
      id: 'g-mid',
      name: 'Gardu Tengah',
      coord: n2,
      status: 'active',
      capacityKva: 100_000,
      builtAtTick: 0,
      constructionProjectId: null,
      nodeId: 'n-2',
      buildCost: 1,
    },
    {
      id: 'g-east',
      name: 'Gardu Timur',
      coord: n5,
      status: 'active',
      capacityKva: 100_000,
      builtAtTick: 0,
      constructionProjectId: null,
      nodeId: 'n-5',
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
  const state: GameState = {
    ...base,
    nodes,
    segments,
    stations,
    gardus,
    segLaa: computeLaaPower(nodes, segments, gardus, laaBase, []),
    electrification: { version: 1, faults: [] },
    faults: [],
    networkVersion: base.networkVersion + 1,
    stationVersion: base.stationVersion + 1,
    electrificationVersion: base.electrificationVersion + 1,
  };
  return rebuildBlocks(state);
}

function send(
  state: GameState,
  command: Phase3BCommandPayload | Record<string, unknown>,
): { state: GameState; ok: boolean; code?: string; error?: string } {
  const res = applyCommand(state, { ...command, cmdId: 'c-3d' } as unknown as Command);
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

// ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
// P3D-4 — Property test gabungan 3A+3B+3C+3D (10.000+ tick deterministik)
// ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━

interface PropertyOutcome {
  readonly finalState: GameState;
  readonly violations: string[];
  readonly totalSpawned: number;
  readonly powerOutTriggered: boolean;
  readonly powerOutCleared: boolean;
  readonly degradedTriggered: number;
  readonly minHeadwayTooLowRejected: boolean;
  readonly minHeadwayAccepted: boolean;
  readonly policyChanges: number;
}

function runFinalProperty(): PropertyOutcome {
  let state = finalNetwork();
  let totalSpawned = 0;
  let powerOutTriggered = false;
  let powerOutCleared = false;
  let degradedTriggered = 0;
  let minHeadwayTooLowRejected = false;
  let minHeadwayAccepted = false;
  let policyChanges = 0;
  const violations: string[] = [];
  const directions: ReadonlyArray<'fwd' | 'bwd'> = ['fwd', 'bwd'];
  const propulsionCycle: ReadonlyArray<'electric' | 'diesel'> = ['electric', 'diesel', 'electric', 'electric'];
  const segmentCycle: ReadonlyArray<string> = ['seg-a', 'seg-b', 'seg-c', 'seg-e', 'seg-s'];

  for (let t = 0; t < 10_000; t += 1) {
    // Bersihkan probe yang sudah tiba.
    for (const probe of state.signaling.testProbes.filter((p) => p.status === 'arrived')) {
      const res = send(state, { type: 'removeProbeTrain', probeId: probe.id });
      if (res.ok) state = res.state;
    }

    // Spawn probe deterministik.
    if (t % 31 === 0) {
      const active = state.signaling.testProbes.filter(
        (p) => p.status !== 'arrived' && p.status !== 'stopped',
      ).length;
      if (active < 4) {
        const slot = totalSpawned;
        const res = send(state, {
          type: 'spawnProbeTrain',
          segmentId: segmentCycle[slot % segmentCycle.length],
          direction: directions[slot % 2],
          propulsion: propulsionCycle[slot % propulsionCycle.length],
          name: `P${slot}`,
        });
        if (res.ok) {
          state = res.state;
          totalSpawned += 1;
        }
      }
    }

    // Perubahan kebijakan PPKA di tengah simulasi.
    if (t === 120) {
      const bad = send(state, { type: 'setMinHeadway', minHeadwaySec: 120 });
      minHeadwayTooLowRejected = !bad.ok && bad.code === 'validation-failed';
      const good = send(state, { type: 'setMinHeadway', minHeadwaySec: 240 });
      if (good.ok) {
        state = good.state;
        minHeadwayAccepted = true;
        policyChanges += 1;
      }
    }
    if (t === 200) {
      const res = send(state, { type: 'setSignalPriority', priorityOrder: ['KRL', 'KAJJ'] });
      if (res.ok) {
        state = res.state;
        policyChanges += 1;
      }
    }
    if (t === 600) {
      const res = send(state, { type: 'setSignalPriority', priorityOrder: ['KAJJ', 'KRL'] });
      if (res.ok) {
        state = res.state;
        policyChanges += 1;
      }
    }
    if (t === 700) {
      const res = send(state, { type: 'setCrossingPolicy', policy: 'prefer-bwd' });
      if (res.ok) {
        state = res.state;
        policyChanges += 1;
      }
    }
    if (t === 3_300) {
      const res = send(state, { type: 'setCrossingPolicy', policy: 'auto' });
      if (res.ok) {
        state = res.state;
        policyChanges += 1;
      }
      const res2 = send(state, { type: 'setMinHeadway', minHeadwaySec: 180 });
      if (res2.ok) {
        state = res2.state;
        policyChanges += 1;
      }
    }

    // powerOut uji pada seg-e (LAA + gardu sendiri) lalu dipulihkan.
    if (t === 2_000) {
      const res = send(state, { type: 'triggerTestPowerOut', segmentId: 'seg-e', durationTicks: 400 });
      if (res.ok) {
        state = res.state;
        powerOutTriggered = true;
      }
    }
    if (t === 2_300) {
      const res = send(state, { type: 'clearTestPowerOut', segmentId: 'seg-e' });
      if (res.ok) {
        state = res.state;
        powerOutCleared = true;
      }
    }

    // signalDegraded uji: maksimal 1 kereta per area → sisakan probe id terkecil di area.
    const activeDegraded = state.signaling.signalDegradedAreas.some((a) => a.status === 'active');
    if (t >= 4_000 && t < 5_600 && !activeDegraded) {
      const allSegmentIds = state.segments.filter((s) => s.status === 'active').map((s) => s.id);
      const inArea = probesInSignalingArea(state, allSegmentIds)
        .slice()
        .sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
      for (const extra of inArea.slice(1)) {
        const res = send(state, { type: 'removeProbeTrain', probeId: extra.id });
        if (res.ok) state = res.state;
      }
      if (inArea.length === 0 && t % 25 === 0) {
        const res = send(state, {
          type: 'spawnProbeTrain',
          segmentId: 'seg-a',
          direction: 'fwd',
          propulsion: 'electric',
          name: 'DEG',
        });
        if (res.ok) state = res.state;
      }
      const res = send(state, { type: 'triggerTestSignalDegraded', segmentId: 'seg-b', durationTicks: 1_200 });
      if (res.ok) {
        state = res.state;
        degradedTriggered += 1;
      }
    }
    if (t === 5_600) {
      const res = send(state, { type: 'clearTestSignalDegraded' });
      if (res.ok) state = res.state;
    }

    state = tick(state).state;

    const validated = validateState(state);
    if (!validated.ok) {
      for (const violation of validated.violations) {
        violations.push(`tick ${t + 1}: ${violation.code} — ${violation.message}`);
      }
      if (violations.length > 8) break;
    }
  }

  return {
    finalState: state,
    violations,
    totalSpawned,
    powerOutTriggered,
    powerOutCleared,
    degradedTriggered,
    minHeadwayTooLowRejected,
    minHeadwayAccepted,
    policyChanges,
  };
}

describe('P3D-4 Verifikasi akhir Tahap 3 — property test gabungan 10.000+ tick', () => {
  it(
    '10.000 tick deterministik: 0 pelanggaran INV-01/02/03/04/07/08/09/13/14/15, powerOut, signalDegraded & kebijakan PPKA',
    () => {
      const first = runFinalProperty();
      expect(first.violations).toEqual([]);
      expect(first.finalState.time.totalTick).toBe(10_000);
      expect(first.totalSpawned).toBeGreaterThan(20);
      expect(first.powerOutTriggered).toBe(true);
      expect(first.powerOutCleared).toBe(true);
      expect(first.degradedTriggered).toBeGreaterThanOrEqual(1);
      expect(first.minHeadwayTooLowRejected).toBe(true);
      expect(first.minHeadwayAccepted).toBe(true);
      expect(first.policyChanges).toBeGreaterThanOrEqual(5);
      // State akhir valid penuh (semua invarian aktif).
      const finalValidation = validateState(first.finalState);
      expect(finalValidation.ok).toBe(true);
      expect(finalValidation.violations).toEqual([]);
      // Kebijakan akhir kembali ke default setelah siklus perubahan.
      expect(first.finalState.signaling.policies.minHeadwaySec).toBe(180);
      expect(first.finalState.signaling.policies.crossingPolicy).toBe('auto');
      expect(first.finalState.signaling.policies.priorityOrder).toEqual(['KAJJ', 'KRL']);

      // Determinisme penuh: dua kali jalan → state identik.
      const second = runFinalProperty();
      expect(second.violations).toEqual([]);
      expect(JSON.stringify(second.finalState)).toBe(JSON.stringify(first.finalState));
    },
    150_000,
  );

  it('powerOut: KRL berhenti & auto-block-350 nonaktif; KAJJ diesel lewat maks 40 km/j; pulih kembali', () => {
    // Segmen pendek 400 m (auto-350 = 1 blok tergabung; conventional = 1 blok dengan id sama) agar probe tidak
    // terbuang rekonsiliasi blok saat mode blok berubah.
    const shortNetwork = (): GameState => {
      const base = createNewGame({ mode: 'Sandbox', difficulty: 'Normal', company: 'PO Pendek', seed: 4141 });
      const p1: Coord = { lng: 106.8, lat: -6.2 };
      const p2 = offsetCoord(p1, 90, 400);
      const nodes: TrackNode[] = [
        { id: 'p-1', coord: p1, kind: 'junction', stationId: null, depotId: null },
        { id: 'p-2', coord: p2, kind: 'buffer', stationId: null, depotId: null },
      ];
      const seg = makeSeg('seg-p', 'p-1', 'p-2', p1, p2, { lengthM: 400 });
      const gardu: Gardu = {
        id: 'g-p',
        name: 'Gardu P',
        coord: p1,
        status: 'active',
        capacityKva: 100_000,
        builtAtTick: 0,
        constructionProjectId: null,
        nodeId: 'p-1',
        buildCost: 1,
      };
      const laaBase: SegLaa[] = [
        { id: 'laa-p', segmentId: 'seg-p', status: 'active', installedAtTick: 0, constructionProjectId: null },
      ];
      return rebuildBlocks({
        ...base,
        nodes,
        segments: [seg],
        gardus: [gardu],
        segLaa: computeLaaPower(nodes, [seg], [gardu], laaBase, []),
        electrification: { version: 1, faults: [] },
        faults: [],
        networkVersion: base.networkVersion + 1,
        electrificationVersion: base.electrificationVersion + 1,
      });
    };

    // ── KRL listrik: powerOut → berhenti di tempat; pulih → auto-350 kembali & jalan lagi ──
    let state = shortNetwork();
    expect(state.signaling.blocks.filter((b) => b.segmentId === 'seg-p').every((b) => b.blockMode === 'auto-block-350')).toBe(true);
    const spawnedKrl = send(state, {
      type: 'spawnProbeTrain',
      segmentId: 'seg-p',
      direction: 'fwd',
      propulsion: 'electric',
      name: 'KRL-PO',
    });
    expect(spawnedKrl.ok).toBe(true);
    state = tickN(spawnedKrl.state, 2);
    const krlId = state.signaling.testProbes[0]?.id as string;
    const movingKrl = state.signaling.testProbes.find((p) => p.id === krlId);
    expect(movingKrl?.speedMs).toBeGreaterThan(0);

    const triggered = send(state, { type: 'triggerTestPowerOut', segmentId: 'seg-p' });
    expect(triggered.ok).toBe(true);
    state = triggered.state;
    expect(state.faults.some((f) => f.status === 'active' && f.segmentId === 'seg-p')).toBe(true);
    expect(state.segLaa.find((l) => l.segmentId === 'seg-p')?.powered).toBe(false);
    // Blok auto-350 nonaktif → conventional (tanpa pemecahan 350 m).
    expect(
      state.signaling.blocks.filter((b) => b.segmentId === 'seg-p').every((b) => b.blockMode === 'conventional'),
    ).toBe(true);
    // Sinyal KRL untuk seg-p merah dengan alasan power-out-krl.
    const snapOut = buildSignalingSnapshot(state);
    expect(
      snapOut.signals.some(
        (s) => s.segmentId === 'seg-p' && s.kind === 'block' && s.aspect === 'red' && s.aspectReason === 'power-out-krl',
      ),
    ).toBe(true);
    // KRL berhenti total & blok tetap terkunci rute aktif.
    state = tickN(state, 25);
    const krl = state.signaling.testProbes.find((p) => p.id === krlId);
    expect(krl).toBeDefined();
    expect(krl?.speedMs).toBe(0);
    expect(state.signaling.routes.find((r) => r.trainId === krlId)?.status).toBe('active');

    // Pulihkan daya → auto-block-350 kembali & KRL melanjutkan perjalanan.
    const cleared = send(state, { type: 'clearTestPowerOut', segmentId: 'seg-p' });
    expect(cleared.ok).toBe(true);
    state = cleared.state;
    expect(state.faults.some((f) => f.status === 'active' && f.segmentId === 'seg-p')).toBe(false);
    expect(state.segLaa.find((l) => l.segmentId === 'seg-p')?.powered).toBe(true);
    expect(
      state.signaling.blocks.filter((b) => b.segmentId === 'seg-p').every((b) => b.blockMode === 'auto-block-350'),
    ).toBe(true);
    state = tickN(state, 3);
    const krlAfter = state.signaling.testProbes.find((p) => p.id === krlId);
    expect(krlAfter?.speedMs ?? 0).toBeGreaterThan(0);
    expect(validateState(state).ok).toBe(true);

    // ── KAJJ diesel saat powerOut: tetap boleh lewat, maks 40 km/j ──
    let dieselState = shortNetwork();
    const spawnDiesel = send(dieselState, {
      type: 'spawnProbeTrain',
      segmentId: 'seg-p',
      direction: 'fwd',
      propulsion: 'diesel',
      name: 'KAJJ-PO',
    });
    expect(spawnDiesel.ok).toBe(true);
    dieselState = spawnDiesel.state;
    const dieselId = dieselState.signaling.testProbes[0]?.id as string;
    expect(dieselState.signaling.testProbes[0]?.serviceClass).toBe('KAJJ');
    const dieselOut = send(dieselState, { type: 'triggerTestPowerOut', segmentId: 'seg-p' });
    expect(dieselOut.ok).toBe(true);
    dieselState = dieselOut.state;
    let maxDieselSpeed = 0;
    let movedTicks = 0;
    for (let i = 0; i < 8; i += 1) {
      dieselState = tick(dieselState).state;
      const probe = dieselState.signaling.testProbes.find((p) => p.id === dieselId);
      if (probe && probe.status === 'running') {
        movedTicks += 1;
        maxDieselSpeed = Math.max(maxDieselSpeed, probe.speedMs);
      }
    }
    expect(movedTicks).toBeGreaterThan(0);
    expect(maxDieselSpeed).toBeGreaterThan(0);
    expect(maxDieselSpeed).toBeLessThanOrEqual(40 / 3.6 + 0.05);
    expect(validateState(dieselState).ok).toBe(true);

    // Trigger ganda pada segmen yang sama ditolak.
    const duplicate = send(dieselState, { type: 'triggerTestPowerOut', segmentId: 'seg-p' });
    expect(duplicate.ok).toBe(false);
    // Menghapus fault yang tidak ada ditolak jelas.
    const clearNone = send(shortNetwork(), { type: 'clearTestPowerOut', segmentId: 'seg-p' });
    expect(clearNone.ok).toBe(false);
    expect(clearNone.code).toBe('not-found');
  });

  it('command PPKA & uji diproses Worker meski game dijeda (paused)', () => {
    const messages: WorkerToUiMessage[] = [];
    const host = new SimHost({ now: () => 1_000, post: (message) => messages.push(message) });
    const state = finalNetwork();
    host.handleMessage({ type: 'init', cmdId: 'init', state, regionData: null });
    host.handleMessage({ type: 'setPaused', cmdId: 'pause', paused: true });
    host.handleMessage({ type: 'setSignalPriority', cmdId: 'prio', priorityOrder: ['KRL', 'KAJJ'] });
    host.handleMessage({ type: 'setMinHeadway', cmdId: 'h-bad', minHeadwaySec: 120 });
    host.handleMessage({ type: 'setMinHeadway', cmdId: 'h-ok', minHeadwaySec: 240 });
    host.handleMessage({ type: 'setCrossingPolicy', cmdId: 'cross', policy: 'prefer-fwd' });
    host.handleMessage({
      type: 'spawnProbeTrain',
      cmdId: 'spawn',
      segmentId: 'seg-a',
      direction: 'fwd',
      propulsion: 'electric',
      name: 'Paused Probe',
    });
    host.handleMessage({ type: 'triggerTestPowerOut', cmdId: 'po', segmentId: 'seg-e' });
    host.handleMessage({ type: 'triggerTestSignalDegraded', cmdId: 'sd', segmentId: 'seg-b' });

    const results = messages.filter(
      (m): m is Extract<WorkerToUiMessage, { type: 'commandResult' }> => m.type === 'commandResult',
    );
    const resultOf = (cmdId: string): { ok: boolean; code?: string } | undefined => {
      const found = results.find((r) => r.result.cmdId === cmdId);
      if (!found) return undefined;
      return found.result.ok ? { ok: true } : { ok: false, code: found.result.code };
    };
    expect(resultOf('prio')?.ok).toBe(true);
    expect(resultOf('h-bad')).toEqual({ ok: false, code: 'validation-failed' });
    expect(resultOf('h-ok')?.ok).toBe(true);
    expect(resultOf('cross')?.ok).toBe(true);
    expect(resultOf('spawn')?.ok).toBe(true);
    expect(resultOf('po')?.ok).toBe(true);
    expect(resultOf('sd')?.ok).toBe(true);

    const st = host.getState() as GameState;
    // State berubah walau paused & tick tidak maju.
    expect(st.time.totalTick).toBe(0);
    expect(st.signaling.policies.priorityOrder).toEqual(['KRL', 'KAJJ']);
    expect(st.signaling.policies.minHeadwaySec).toBe(240);
    expect(st.signaling.policies.crossingPolicy).toBe('prefer-fwd');
    expect(st.signaling.testProbes).toHaveLength(1);
    expect(st.faults.some((f) => f.status === 'active' && f.segmentId === 'seg-e')).toBe(true);
    expect(st.signaling.signalDegradedAreas.some((a) => a.status === 'active')).toBe(true);
    // Hapus probe & pulihkan gangguan via command juga berhasil saat paused.
    const probeId = st.signaling.testProbes[0]?.id as string;
    host.handleMessage({ type: 'removeProbeTrain', cmdId: 'rm', probeId });
    host.handleMessage({ type: 'clearTestPowerOut', cmdId: 'clear-po' });
    host.handleMessage({ type: 'clearTestSignalDegraded', cmdId: 'clear-sd' });
    const results2 = messages.filter(
      (m): m is Extract<WorkerToUiMessage, { type: 'commandResult' }> => m.type === 'commandResult',
    );
    expect(results2.some((r) => r.result.cmdId === 'rm' && r.result.ok)).toBe(true);
    expect(results2.some((r) => r.result.cmdId === 'clear-po' && r.result.ok)).toBe(true);
    expect(results2.some((r) => r.result.cmdId === 'clear-sd' && r.result.ok)).toBe(true);
    const finalState = host.getState() as GameState;
    expect(finalState.signaling.testProbes).toHaveLength(0);
    expect(finalState.faults.some((f) => f.status === 'active')).toBe(false);
    expect(finalState.signaling.signalDegradedAreas.every((a) => a.status === 'resolved')).toBe(true);
    expect(validateState(finalState).ok).toBe(true);
  });

  it('save/load roundtrip schemaVersion 5 mempertahankan LAA, gardu, kebijakan PPKA, probe, fault & gangguan', () => {
    let state = finalNetwork();
    state = send(state, { type: 'setSignalPriority', priorityOrder: ['KRL', 'KAJJ'] }).state;
    state = send(state, { type: 'setMinHeadway', minHeadwaySec: 300 }).state;
    state = send(state, { type: 'setCrossingPolicy', policy: 'prefer-bwd' }).state;
    state = send(state, { type: 'spawnProbeTrain', segmentId: 'seg-a', direction: 'fwd', propulsion: 'electric', name: 'Save KRL' }).state;
    state = tickN(state, 40);
    state = send(state, { type: 'triggerTestPowerOut', segmentId: 'seg-e', durationTicks: 600 }).state;
    const sd = send(state, { type: 'triggerTestSignalDegraded', segmentId: 'seg-b', durationTicks: 1_200 });
    if (sd.ok) state = sd.state;
    expect(validateState(state).ok).toBe(true);

    const json = serializeState(state);
    const loaded = deserializeState(json);
    expect(loaded.ok).toBe(true);
    if (!loaded.ok) return;
    expect(loaded.schemaVersion).toBe(9);
    expect(loaded.migratedFrom).toBeNull();
    expect(loaded.state.schemaVersion).toBe(9);
    expect(loaded.state.gardus).toEqual(state.gardus);
    expect(loaded.state.segLaa).toEqual(state.segLaa);
    expect(loaded.state.faults).toEqual(state.faults);
    expect(loaded.state.signaling.policies).toEqual(state.signaling.policies);
    expect(loaded.state.signaling.testProbes).toEqual(state.signaling.testProbes);
    expect(loaded.state.signaling.signalDegradedAreas).toEqual(state.signaling.signalDegradedAreas);
    expect(loaded.state.rng).toEqual(state.rng);
    expect(JSON.stringify(loaded.state)).toBe(JSON.stringify(state));
    expect(validateState(loaded.state).ok).toBe(true);
  });

  it('migrasi rantai v1 → v2 → v3 → v4 → v5 dan v3 → v4 → v5 tetap lulus setelah Tahap 4A', () => {
    const v1State: Record<string, unknown> = {
      schemaVersion: 1,
      balancePreset: 'spec-exact',
      meta: { mode: 'Normal', difficulty: 'Normal', company: 'PT Lama', createdAtGameTick: 0, playTimeSec: 0 },
      seed: 1234,
      time: { totalTick: 500 },
      rng: { s0: 11, s1: 22 },
      sandbox: { unlimitedMoney: false, customCash: 0 },
      cash: 2_000,
      debt: 0,
      ledger: { entries: [], lastMonthCloseTick: null },
      segments: [],
      stations: [],
      depots: [],
      trainsets: [],
      services: [],
      routes: [],
      routeRequests: [],
      trips: [],
      stopTimes: [],
      gardus: [],
      segLaa: [],
      sensors: [],
      stationQueues: [],
      contracts: [],
      mitigations: [],
      constructionProjects: [],
      activeEvents: [],
      unlockedRegions: ['R0'],
      activeRegionId: 'R0',
      autosaveRequested: false,
      nextEntitySeq: 3,
    };
    const v1 = deserializeState(JSON.stringify({ schemaVersion: 1, savedAtGameTick: 500, state: v1State }));
    expect(v1.ok).toBe(true);
    if (!v1.ok) return;
    expect(v1.migratedFrom).toBe(1);
    expect(v1.schemaVersion).toBe(9);
    expect(v1.state.schemaVersion).toBe(9);
    expect(v1.state.signaling.enabled).toBe(true);
    expect(v1.state.signaling.policies.minHeadwaySec).toBe(180);
    expect(v1.state.gardus).toEqual([]);
    expect(validateState(v1.state).ok).toBe(true);

    // v3 (Tahap 3A): jaringan dari finalNetwork dengan hook signaling lama { enabled: false }.
    const built = finalNetwork();
    const raw = JSON.parse(JSON.stringify(built)) as Record<string, unknown>;
    raw['schemaVersion'] = 3;
    raw['signaling'] = { enabled: false };
    const v3 = deserializeState(JSON.stringify({ schemaVersion: 3, savedAtGameTick: built.time.totalTick, state: raw }));
    expect(v3.ok).toBe(true);
    if (!v3.ok) return;
    expect(v3.migratedFrom).toBe(3);
    expect(v3.state.schemaVersion).toBe(9);
    expect(v3.state.signaling.enabled).toBe(true);
    const activeSegIds = v3.state.segments.filter((s) => s.status === 'active').map((s) => s.id).sort();
    expect(Object.keys(v3.state.signaling.blocksBySegment).sort()).toEqual(activeSegIds);
    expect(Object.keys(v3.state.signaling.stationTopologies).sort()).toEqual(['st-1', 'st-2']);
    expect(v3.state.signaling.singleTrackSections.map((s) => s.segmentId)).toEqual(['seg-s']);
    expect(v3.state.faults).toEqual([]);
    expect(validateState(v3.state).ok).toBe(true);
  });
});
