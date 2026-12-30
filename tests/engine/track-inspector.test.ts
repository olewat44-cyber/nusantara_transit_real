import { describe, expect, it } from 'vitest';
import type { Command, Phase3BCommandPayload } from '../../src/engine/commands';
import { computeLaaPower } from '../../src/engine/electrification/power';
import { applyCommand, createNewGame, tick } from '../../src/engine/engine';
import { buildTrackInspectorData } from '../../src/engine/inspector';
import { estimateUpgradeTrack } from '../../src/engine/network';
import { rebuildBlocks } from '../../src/engine/signaling/blocks';
import type { Gardu, GameState, Segment, Station, TrackNode } from '../../src/engine/types';
import { validateState } from '../../src/engine/save/validate';
import { SimHost } from '../../src/worker/simHost';
import type { WorkerToUiMessage } from '../../src/worker/protocol';

function seg(
  id: string,
  fromNodeId: string,
  toNodeId: string,
  fromLng: number,
  toLng: number,
  overrides: Partial<Segment> = {},
): Segment {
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
    terrainMix: [{ terrain: 'flat', lengthM: 700 }],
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
 * st-1 (n-1) —seg-a double LAA berdaya— n-2 —seg-b double LAA berdaya— n-3
 * —seg-s single non-LAA 800 m— n-4(buffer).
 * Ditambah n-1 —seg-e single LAA berdaya 600 m— n-5 (junction, buntu).
 */
function integratedState(): GameState {
  const base = createNewGame({
    mode: 'Sandbox',
    difficulty: 'Normal',
    company: 'Uji Inspeksi',
    seed: 707,
    sandbox: {
      unlimitedMoney: false,
      customCash: 1_000_000_000_000_000,
      instantConstruction: false,
      trackCostsInfoOnly: false,
    },
  });
  const nodes: TrackNode[] = [
    { id: 'n-1', coord: { lng: 106.8, lat: -6.2 }, kind: 'station', stationId: 'st-1', depotId: null },
    { id: 'n-2', coord: { lng: 106.82, lat: -6.2 }, kind: 'junction', stationId: null, depotId: null },
    { id: 'n-3', coord: { lng: 106.84, lat: -6.2 }, kind: 'junction', stationId: null, depotId: null },
    { id: 'n-4', coord: { lng: 106.86, lat: -6.2 }, kind: 'buffer', stationId: null, depotId: null },
    { id: 'n-5', coord: { lng: 106.8, lat: -6.22 }, kind: 'junction', stationId: null, depotId: null },
  ];
  const segments: Segment[] = [
    seg('seg-a', 'n-1', 'n-2', 106.8, 106.82, { lengthM: 700 }),
    seg('seg-b', 'n-2', 'n-3', 106.82, 106.84, { lengthM: 700 }),
    seg('seg-s', 'n-3', 'n-4', 106.84, 106.86, { tracks: 1, electrified: false, lengthM: 800 }),
    seg('seg-e', 'n-1', 'n-5', 106.8, 106.8, {
      tracks: 1,
      electrified: true,
      lengthM: 600,
      to: { lng: 106.8, lat: -6.22 },
    }),
  ];
  const stations: Station[] = [
    {
      id: 'st-1',
      name: 'Stasiun Inspeksi',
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
      connectedTrackCount: 2,
    },
  ];
  const gardus: Gardu[] = [
    {
      id: 'gardu-1',
      name: 'Gardu Inspeksi',
      coord: { lng: 106.8, lat: -6.2 },
      status: 'active',
      capacityKva: 100_000,
      builtAtTick: 0,
      constructionProjectId: null,
      nodeId: 'n-1',
      buildCost: 1,
    },
  ];
  const laaBase = segments
    .filter((s) => s.electrified)
    .map((s) => ({
      id: `laa-${s.id}`,
      segmentId: s.id,
      status: 'active' as const,
      installedAtTick: 0,
      constructionProjectId: null,
      buildCost: 1,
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

function send(state: GameState, command: Phase3BCommandPayload & { cmdId?: string }): GameState {
  const res = applyCommand(state, { ...command, cmdId: command.cmdId ?? 'ti-1' } as Command);
  expect(res.result).toMatchObject({ ok: true });
  return res.state;
}

function tickN(state: GameState, n: number): GameState {
  let cur = state;
  for (let i = 0; i < n; i += 1) cur = tick(cur).state;
  return cur;
}

describe('DP-2 — kontrak baca-saja Panel Inspeksi Rel (snapshot helper)', () => {
  it('segmen tidak dikenal → null', () => {
    expect(buildTrackInspectorData(integratedState(), 'seg-tidak-ada')).toBeNull();
  });

  it('single non-LAA: mode token, LAA belum ada, ujung & seksi token terbaca', () => {
    const state = integratedState();
    const data = buildTrackInspectorData(state, 'seg-s');
    expect(data).not.toBeNull();
    if (!data) return;
    expect(data.segmentId).toBe('seg-s');
    expect(data.blockMode).toBe('single-track-token');
    expect(data.singleTrackSectionId).toBe('sts-seg-s');
    expect(data.laa.status).toBe('none');
    expect(data.laa.powered).toBe(false);
    expect(data.laa.garduId).toBeNull();
    expect(data.sensor.status).toBe('none');
    expect(data.powerOut.active).toBe(false);
    expect(data.endpoints.from?.kind).toBe('junction');
    expect(data.endpoints.to?.kind).toBe('buffer');
    expect(data.upgradeProject).toBeNull();
    expect(data.laaProject).toBeNull();
    expect(data.sensorProject).toBeNull();
    expect(data.traffic).toEqual([]);
    // Ringkasan sinyal: jumlah sinyal segmen = hijau+kuning+merah (> 0).
    const total = data.signalSummary.green + data.signalSummary.yellow + data.signalSummary.red;
    expect(total).toBeGreaterThan(0);
    expect(data.signalSummary.signalDegraded).toBe(false);
  });

  it('double ber-LAA berdaya: mode auto-block-350, gardu & jarak terbaca', () => {
    const state = integratedState();
    const data = buildTrackInspectorData(state, 'seg-a');
    expect(data).not.toBeNull();
    if (!data) return;
    expect(data.blockMode).toBe('auto-block-350');
    expect(data.laa.status).toBe('active');
    expect(data.laa.powered).toBe(true);
    expect(data.laa.garduId).toBe('gardu-1');
    expect(typeof data.laa.distanceToGarduM).toBe('number');
    expect(data.endpoints.from?.name).toBe('Stasiun Inspeksi');
    expect(data.endpoints.from?.kind).toBe('station');
    // Ujung A tersambung ke stasiun n-1 via node bersama.
    expect(data.endpoints.from?.nodeId).toBe('n-1');
  });

  it('powerOut aktif: LAA tidak berdaya & sisa durasi terbaca', () => {
    const base = integratedState();
    const endsTick = base.time.totalTick + 1200;
    const state: GameState = rebuildBlocks({
      ...base,
      faults: [
        {
          id: 'fault-1',
          segmentId: 'seg-b',
          garduId: 'gardu-1',
          startedTick: base.time.totalTick,
          endsTick,
          durationTicks: 1200,
          repairCost: 150_000_000_000,
          sensorAssisted: false,
          status: 'active',
          resolvedTick: null,
        },
      ],
      electrification: { version: 2, faults: [] },
      segLaa: base.segLaa.map((laa) => (laa.segmentId === 'seg-b' ? { ...laa, powered: false } : laa)),
      electrificationVersion: base.electrificationVersion + 1,
    });
    const data = buildTrackInspectorData(state, 'seg-b');
    expect(data).not.toBeNull();
    if (!data) return;
    expect(data.powerOut.active).toBe(true);
    expect(data.powerOut.faultId).toBe('fault-1');
    expect(data.powerOut.remainingTicks).toBe(1200);
    expect(data.powerOut.repairCost).toBe(150_000_000_000);
    expect(data.laa.status).toBe('active');
    expect(data.laa.powered).toBe(false);
    // Blok segmen yang dayanya putus kembali ke mode konvensional.
    expect(data.blockMode).toBe('conventional');
  });

  it('kereta uji: occupied, reserved, token-owner & queued terbaca dari snapshot', () => {
    let state = integratedState();
    // Spawn dua KRL: satu di seg-a (double), satu di seg-s (single, token).
    state = send(state, {
      type: 'spawnProbeTrain',
      segmentId: 'seg-a',
      direction: 'fwd',
      propulsion: 'electric',
      name: 'KRL Uji A',
    });
    state = send(state, {
      type: 'spawnProbeTrain',
      segmentId: 'seg-s',
      direction: 'fwd',
      propulsion: 'electric',
      name: 'KRL Uji S',
    });
    state = tickN(state, 2);

    // seg-a: kereta mengisi blok & memesan rute yang melewati seg-a.
    const dataA = buildTrackInspectorData(state, 'seg-a');
    expect(dataA).not.toBeNull();
    if (!dataA) return;
    expect(dataA.traffic.some((item) => item.role === 'occupied')).toBe(true);
    expect(dataA.traffic.some((item) => item.role === 'reserved')).toBe(true);
    const occupied = dataA.traffic.find((item) => item.role === 'occupied');
    expect(occupied?.name).toBe('KRL Uji A');
    expect(occupied?.trainClass).toBe('KRL');
    expect(occupied?.propulsion).toBe('electric');
    expect(occupied?.direction === 'forward' || occupied?.direction === 'backward').toBe(true);
    expect(typeof occupied?.speedKmh).toBe('number');

    // seg-s: kereta mengisi blok single track + memegang token (atau antre) + rute terpesan.
    const dataS = buildTrackInspectorData(state, 'seg-s');
    expect(dataS).not.toBeNull();
    if (!dataS) return;
    const roles = new Set(dataS.traffic.map((item) => item.role));
    expect(roles.has('occupied')).toBe(true);
    expect(roles.has('reserved')).toBe(true);
    expect(roles.has('token-owner')).toBe(true);
    expect(roles.has('queued')).toBe(true);
    const section = state.signaling.singleTrackSections.find((s) => s.segmentId === 'seg-s');
    expect(section?.tokenOwnerTrainId).toBeTruthy();
    expect(dataS.traffic.some((item) => item.role === 'token-owner' && item.trainId === section?.tokenOwnerTrainId)).toBe(
      true,
    );
    const queued = dataS.traffic.find((item) => item.role === 'queued');
    expect(queued?.blockId).toBe(section?.blockId);
    expect(queued?.trainId).not.toBe(section?.tokenOwnerTrainId);
  });

  it('estimasi upgrade single → double ber-LAA menyertakan penyesuaian LAA +25% dan cocok dengan engine', () => {
    const state = integratedState();
    const segE = state.segments.find((s) => s.id === 'seg-e');
    expect(segE).toBeDefined();
    if (!segE) return;
    const est = estimateUpgradeTrack({
      segment: segE,
      difficulty: state.meta.difficulty,
      instantConstruction: state.sandbox.instantConstruction,
      closeTrack: false,
    });
    expect(est.laaAdjustment).toBeGreaterThan(0);
    // Penyesuaian LAA = 25% biaya LAA segmen (dibulatkan).
    const singleSeg = { ...segE, tracks: 1 as const };
    const estNoLaa = estimateUpgradeTrack({
      segment: { ...singleSeg, electrified: false },
      difficulty: state.meta.difficulty,
      instantConstruction: state.sandbox.instantConstruction,
      closeTrack: false,
    });
    expect(est.cost - estNoLaa.cost).toBe(est.laaAdjustment);
    expect(estNoLaa.laaAdjustment).toBe(0);

    // Terapkan command upgradeTrack dengan expectedCost = est.cost → PRICE_MISMATCH = 0.
    const cashBefore = state.cash;
    const res = applyCommand(state, {
      type: 'upgradeTrack',
      cmdId: 'ti-up',
      segmentId: 'seg-e',
      closeTrack: false,
      expectedCost: est.cost,
    } as Command);
    expect(res.result).toMatchObject({ ok: true });
    expect(cashBefore - res.state.cash).toBe(est.cost);
    expect(validateState(res.state).violations).toEqual([]);
  });
});

describe("DP-5 — upgrade single → double (ber-LAA +25%) saat paused & perubahan mode blok", () => {
  it("command upgradeTrack diproses Worker saat paused; selesai → mode blok auto-block-350 & 0 pelanggaran invariant", () => {
    const state = integratedState();
    const segE = state.segments.find((seg) => seg.id === "seg-e");
    expect(segE).toBeDefined();
    if (!segE) return;
    expect(buildTrackInspectorData(state, "seg-e")?.blockMode).toBe("single-track-token");

    const est = estimateUpgradeTrack({
      segment: segE,
      difficulty: state.meta.difficulty,
      instantConstruction: state.sandbox.instantConstruction,
      closeTrack: false,
    });
    expect(est.laaAdjustment).toBeGreaterThan(0);
    expect(est.totalTicks).toBeGreaterThan(0);

    const messages: WorkerToUiMessage[] = [];
    const host = new SimHost({ now: () => 1_000, post: (message) => messages.push(message) });
    host.handleMessage({ type: "init", cmdId: "init", state, regionData: null });
    host.handleMessage({ type: "setPaused", cmdId: "pause", paused: true });
    host.handleMessage({
      type: "upgradeTrack",
      cmdId: "up",
      segmentId: "seg-e",
      closeTrack: false,
      expectedCost: est.cost,
    } as Command);

    const result = messages
      .filter((m): m is Extract<WorkerToUiMessage, { type: "commandResult" }> => m.type === "commandResult")
      .find((m) => m.result.cmdId === "up");
    expect(result?.result).toMatchObject({ ok: true });

    const afterCmd = host.getState() as GameState;
    // Paused: tick tidak maju, tetapi proyek upgrade sudah dibuat (PRICE_MISMATCH = 0 → tak ada error).
    expect(afterCmd.time.totalTick).toBe(state.time.totalTick);
    const project = afterCmd.constructionProjects.find(
      (p) => p.kind === "upgradeTrack" && p.targetId === "seg-e" && (p.status === "queued" || p.status === "active"),
    );
    expect(project).toBeDefined();
    expect(project?.cost).toBe(est.cost);
    expect(afterCmd.segments.find((seg) => seg.id === "seg-e")?.upgrade).not.toBeNull();
    // Panel inspeksi melaporkan proyek upgrade berjalan dengan progres.
    const runningData = buildTrackInspectorData(afterCmd, "seg-e");
    expect(runningData?.upgradeProject?.projectId).toBe(project?.id);
    expect(runningData?.upgradeProject?.progress).toBeGreaterThanOrEqual(0);

    // Selesaikan proyek dengan tick (di luar host) hingga jalur menjadi ganda.
    let cur = afterCmd;
    const limit = est.totalTicks + 50;
    for (let i = 0; i < limit; i += 1) {
      const current = cur.segments.find((seg) => seg.id === "seg-e");
      if (current && current.tracks === 2 && current.upgrade === null) break;
      cur = tick(cur).state;
    }
    const upgraded = cur.segments.find((seg) => seg.id === "seg-e");
    expect(upgraded?.tracks).toBe(2);
    expect(upgraded?.upgrade).toBeNull();
    // Mode blok otomatis berubah single-track-token → auto-block-350 (LAA berdaya).
    expect(buildTrackInspectorData(cur, "seg-e")?.blockMode).toBe("auto-block-350");
    const segBlocks = cur.signaling.blocks.filter((b) => b.segmentId === "seg-e");
    expect(segBlocks.length).toBeGreaterThan(0);
    expect(segBlocks.every((b) => b.blockMode === "auto-block-350")).toBe(true);
    expect(cur.segments.find((seg) => seg.id === "seg-e")?.electrified).toBe(true);

    // Invariant wajib: 0 pelanggaran.
    const violations = validateState(cur).violations;
    expect(violations).toEqual([]);
    for (const code of ["INV-01", "INV-02", "INV-03", "INV-04", "INV-07", "INV-08", "INV-09", "INV-13", "INV-14", "INV-15"]) {
      expect(violations.some((v) => v.code === code)).toBe(false);
    }
  });

  it("upgrade tanpa LAA: penyesuaian LAA = 0 dan biaya sama dengan estimasi engine", () => {
    const state = integratedState();
    const segS = state.segments.find((seg) => seg.id === "seg-s");
    expect(segS).toBeDefined();
    if (!segS) return;
    const est = estimateUpgradeTrack({
      segment: segS,
      difficulty: state.meta.difficulty,
      instantConstruction: state.sandbox.instantConstruction,
      closeTrack: false,
    });
    expect(est.laaAdjustment).toBe(0);
    const res = applyCommand(state, {
      type: "upgradeTrack",
      cmdId: "up2",
      segmentId: "seg-s",
      closeTrack: false,
      expectedCost: est.cost,
    } as Command);
    expect(res.result).toMatchObject({ ok: true });
    expect(state.cash - res.state.cash).toBe(est.cost);
  });
});
