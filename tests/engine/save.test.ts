import { describe, expect, it } from 'vitest';
import { SAVE_SCHEMA_VERSION } from '../../src/engine/balance';
import { createNewGame, tick } from '../../src/engine/engine';
import { deserializeState } from '../../src/engine/save/deserialize';
import { serializeState, withPlayTime } from '../../src/engine/save/serialize';
import { validateState, INVARIANTS } from '../../src/engine/save/validate';
import { rebuildBlocks } from '../../src/engine/signaling/blocks';
import type {
  GameState,
  Gardu,
  ProbeTrain,
  SegLaa,
  Segment,
  Station,
  TrackNode,
} from '../../src/engine/types';
import {
  compressText,
  computeChecksum,
  decompressToText,
  fnv1a64Hex,
  verifyChecksum,
} from '../../src/storage/codec';
import { loadFromRecord } from '../../src/storage/db';
import type { SaveRecord } from '../../src/storage/db';

function newState(seed = 9001): GameState {
  return createNewGame({ mode: 'Normal', difficulty: 'Normal', company: 'PT Uji', seed });
}

function tickN(state: GameState, count: number): GameState {
  let current = state;
  for (let i = 0; i < count; i += 1) current = tick(current).state;
  return current;
}

describe('Save/Load & Validator (SYS-13)', () => {
  it('roundtrip serialize → checksum → deserialize mempertahankan state & rng identik', async () => {
    const state = tickN(newState(), 1234);
    const json = serializeState(state);
    const checksum = await computeChecksum(json);
    expect(checksum.algorithm).toBe('sha256');
    expect(checksum.hex).toHaveLength(64);
    expect(await verifyChecksum(json, checksum.formatted)).toBe(true);

    const result = deserializeState(json);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.state).toEqual(state);
    expect(result.state.rng).toEqual(state.rng);
    expect(result.state.meta).toEqual(state.meta);
    expect(result.schemaVersion).toBe(SAVE_SCHEMA_VERSION);
    expect(result.migratedFrom).toBeNull();
    expect(JSON.stringify(result.state)).toBe(JSON.stringify(state));
  });

  it('totalTick lanjut deterministik pasca-load (1000 tick tambahan identik)', () => {
    const state = tickN(newState(), 500);
    const loaded = deserializeState(serializeState(state));
    expect(loaded.ok).toBe(true);
    if (!loaded.ok) return;
    const direct = tickN(state, 1000);
    const fromLoad = tickN(loaded.state, 1000);
    expect(fromLoad.time.totalTick).toBe(1500);
    expect(JSON.stringify(fromLoad)).toBe(JSON.stringify(direct));
    expect(fromLoad.rng).toEqual(direct.rng);
  });

  it('menolak schemaVersion lebih baru dengan pesan jelas', () => {
    const state = newState();
    const newer = JSON.stringify({ schemaVersion: SAVE_SCHEMA_VERSION + 5, savedAtGameTick: 0, state });
    const result = deserializeState(newer);
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.code).toBe('schema-too-new');
    expect(result.message).toContain('lebih baru');
    expect(result.message).toContain(String(SAVE_SCHEMA_VERSION + 5));
  });

  it('migrasi stub versi lama (skema 0) berjalan ke skema saat ini', () => {
    const legacy = JSON.stringify({
      schemaVersion: 0,
      state: {
        seed: 77,
        time: { totalTick: 100 },
        cash: 1_000,
      },
    });
    const result = deserializeState(legacy);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.migratedFrom).toBe(0);
    expect(result.state.schemaVersion).toBe(SAVE_SCHEMA_VERSION);
    expect(result.state.time.totalTick).toBe(100);
    expect(result.state.time.totalGameSec).toBe(600);
    expect(result.state.time.dayOfMonth).toBe(1);
    expect(result.state.meta.company).toBe('Nusantara Transit');
    expect(result.state.meta.mode).toBe('Normal');
    expect(result.state.segments).toEqual([]);
    expect(result.state.unlockedRegions).toEqual(['R0']);
    expect(result.state.cash).toBe(1_000);
    expect(validateState(result.state).ok).toBe(true);
  });

  it('migrasi skema 1 → 2 menambah state jaringan, buku besar bulan & amplop anggaran', () => {
    const v1State: Record<string, unknown> = {
      schemaVersion: 1,
      balancePreset: 'spec-exact',
      meta: {
        mode: 'Normal',
        difficulty: 'Hard',
        company: 'PT Lama',
        createdAtGameTick: 0,
        playTimeSec: 120,
      },
      seed: 123,
      time: { totalTick: 432_000 },
      rng: { s0: 1, s1: 2 },
      sandbox: { unlimitedMoney: false, customCash: 0 },
      cash: 5_000,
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
      nextEntitySeq: 7,
    };
    const legacy = JSON.stringify({ schemaVersion: 1, savedAtGameTick: 432_000, state: v1State });
    const result = deserializeState(legacy);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.migratedFrom).toBe(1);
    expect(result.schemaVersion).toBe(SAVE_SCHEMA_VERSION);
    expect(result.state.schemaVersion).toBe(SAVE_SCHEMA_VERSION);
    expect(result.state.meta.company).toBe('PT Lama');
    expect(result.state.cash).toBe(5_000);
    expect(result.state.nextEntitySeq).toBe(7);
    expect(result.state.segments).toEqual([]);
    expect(result.state.stations).toEqual([]);
    expect(result.state.depots).toEqual([]);
    expect(result.state.constructionProjects).toEqual([]);
    expect(result.state.nodes).toEqual([]);
    expect(result.state.switches).toEqual([]);
    expect(result.state.networkVersion).toBe(0);
    expect(result.state.stationVersion).toBe(0);
    expect(result.state.projectsVersion).toBe(0);
    expect(result.state.ledgerMonth.monthIndex).toBe(result.state.time.monthIndex);
    expect(result.state.ledgerMonth.entries).toEqual([]);
    expect(result.state.budgetEnvelope.baseBudget).toBe(140_000_000_000_000);
    expect(result.state.budgetEnvelope.spent).toEqual({});
    expect(validateState(result.state).ok).toBe(true);
  });

  it('INV-02/03/13 menolak state jaringan & proyek cacat', () => {
    const base = newState();
    const nodes = [
      { id: 'node-1', coord: { lng: 106.8, lat: -6.2 }, kind: 'station', stationId: 'st-1', depotId: null },
      { id: 'node-2', coord: { lng: 106.81, lat: -6.2 }, kind: 'buffer', stationId: null, depotId: null },
    ] as const;
    const segment = {
      id: 'seg-1',
      fromNodeId: 'node-1',
      toNodeId: 'node-2',
      from: { lng: 106.8, lat: -6.2 },
      to: { lng: 106.81, lat: -6.2 },
      tracks: 1,
      structure: 'atGrade',
      status: 'active',
      speedClassKmh: 120,
      speedLimitKmh: 120,
      electrified: false,
      lengthM: 1105,
      buildCost: 774_000_000_000,
      terrainMix: [{ terrain: 'flat', lengthM: 1105 }],
      constructionProjectId: null,
      builtAtTick: 0,
      connectedToStation: true,
      usable: true,
      capacityFactor: 1,
      satisfactionPenaltyPerDay: 0,
      upgrade: null,
    } as const;
    const station = {
      id: 'st-1',
      name: 'Stasiun Uji',
      coord: { lng: 106.8, lat: -6.2 },
      mode: 'KRL',
      status: 'active',
      platformTracks: 2,
      sidingTracks: 0,
      hasThroughTrack: false,
      platformPolicy: 'auto',
      upgrades: [],
      condition: 100,
      atClosureRisk: false,
      comfort: 60,
      buildCost: 3_000_000_000_000,
      builtAtTick: 0,
      constructionProjectId: null,
      upgradingProjectId: null,
      nodeId: 'node-1',
      connectedTrackCount: 1,
    } as const;
    const withNetwork: GameState = rebuildBlocks({
      ...base,
      networkVersion: base.networkVersion + 1,
      stationVersion: base.stationVersion + 1,
      nodes: nodes as unknown as GameState['nodes'],
      segments: [segment] as unknown as GameState['segments'],
      stations: [station] as unknown as GameState['stations'],
    });
    expect(validateState(withNetwork).ok).toBe(true);

    // INV-02: panjang segmen aktif nol.
    const badLength = validateState({
      ...withNetwork,
      segments: [{ ...segment, lengthM: 0 }],
    });
    expect(badLength.violations.map((v) => v.code)).toContain('INV-02');
    // INV-02: batas kecepatan melebihi kelas kecepatan.
    const badSpeed = validateState({
      ...withNetwork,
      segments: [{ ...segment, speedLimitKmh: 200 }],
    });
    expect(badSpeed.violations.map((v) => v.code)).toContain('INV-02');

    // INV-03: flag connectedToStation basi.
    const staleFlag = validateState({
      ...withNetwork,
      segments: [{ ...segment, connectedToStation: false }],
    });
    expect(staleFlag.violations.map((v) => v.code)).toContain('INV-03');
    // INV-03: connectedTrackCount stasiun tidak cocok.
    const badCount = validateState({
      ...withNetwork,
      stations: [{ ...station, connectedTrackCount: 0 }],
    });
    expect(badCount.violations.map((v) => v.code)).toContain('INV-03');

    // INV-13: proyek queued dengan payload tidak cocok dengan jenisnya.
    const badProject = validateState({
      ...withNetwork,
      constructionProjects: [
        {
          id: 'prj-1',
          kind: 'station',
          targetId: 'st-1',
          label: 'Stasiun',
          status: 'queued',
          startTick: 0,
          totalTicks: 10,
          remainingTicks: 10,
          cost: 1,
          payload: { kind: 'depot', depotId: 'dp-1', nodeId: 'node-1' },
        },
      ],
    });
    expect(badProject.violations.map((v) => v.code)).toContain('INV-13');
    // INV-13: target tidak ada.
    const missingTarget = validateState({
      ...withNetwork,
      constructionProjects: [
        {
          id: 'prj-1',
          kind: 'upgradeStation',
          targetId: 'st-missing',
          label: 'Upgrade',
          status: 'active',
          startTick: 0,
          totalTicks: 10,
          remainingTicks: 5,
          cost: 1,
          payload: { kind: 'upgradeStation', stationId: 'st-missing', upgradeId: 'addPlatform' },
        },
      ],
    });
    expect(missingTarget.violations.map((v) => v.code)).toContain('INV-13');
    // INV-13: dua proyek queued/active pada target yang sama.
    const upgradeProject = {
      id: 'prj-1',
      kind: 'upgradeStation' as const,
      targetId: 'st-1',
      label: 'Upgrade',
      status: 'queued' as const,
      startTick: 0,
      totalTicks: 10,
      remainingTicks: 10,
      cost: 1,
      payload: { kind: 'upgradeStation' as const, stationId: 'st-1', upgradeId: 'addPlatform' as const },
    };
    const duplicate = validateState({
      ...withNetwork,
      constructionProjects: [upgradeProject, { ...upgradeProject, id: 'prj-2', kind: 'renovation', payload: { kind: 'renovation', stationId: 'st-1' } }],
    });
    expect(duplicate.violations.map((v) => v.code)).toContain('INV-13');
  });

  it('load menghitung ulang flag konektivitas turunan yang basi sebelum validasi', () => {
    const base = newState();
    const nodes = [
      { id: 'node-1', coord: { lng: 106.8, lat: -6.2 }, kind: 'station', stationId: 'st-1', depotId: null },
      { id: 'node-2', coord: { lng: 106.81, lat: -6.2 }, kind: 'buffer', stationId: null, depotId: null },
    ];
    const segment = {
      id: 'seg-1',
      fromNodeId: 'node-1',
      toNodeId: 'node-2',
      from: { lng: 106.8, lat: -6.2 },
      to: { lng: 106.81, lat: -6.2 },
      tracks: 1,
      structure: 'atGrade',
      status: 'active',
      speedClassKmh: 120,
      speedLimitKmh: 120,
      electrified: false,
      lengthM: 1105,
      buildCost: 774_000_000_000,
      terrainMix: [{ terrain: 'flat', lengthM: 1105 }],
      constructionProjectId: null,
      builtAtTick: 0,
      connectedToStation: false,
      usable: true,
      capacityFactor: 1,
      satisfactionPenaltyPerDay: 0,
      upgrade: null,
    };
    const station = {
      id: 'st-1',
      name: 'Stasiun Uji',
      coord: { lng: 106.8, lat: -6.2 },
      mode: 'KRL',
      status: 'active',
      platformTracks: 2,
      sidingTracks: 0,
      hasThroughTrack: false,
      platformPolicy: 'auto',
      upgrades: [],
      condition: 100,
      atClosureRisk: false,
      comfort: 60,
      buildCost: 3_000_000_000_000,
      builtAtTick: 0,
      constructionProjectId: null,
      upgradingProjectId: null,
      nodeId: 'node-1',
      connectedTrackCount: 0,
    };
    const stale = { ...base, nodes, segments: [segment], stations: [station] };
    const result = deserializeState(JSON.stringify({ schemaVersion: SAVE_SCHEMA_VERSION, state: stale }));
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.state.segments[0]?.connectedToStation).toBe(true);
    expect(result.state.stations[0]?.connectedTrackCount).toBe(1);
    expect(validateState(result.state).ok).toBe(true);
  });

  it('JSON rusak ditolak sebagai parse-error', () => {
    const result = deserializeState('{"schemaVersion":1, "state": {');
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.code).toBe('parse-error');
  });

  it('checksum korup terdeteksi (SHA-256 & fallback FNV-1a 64-bit)', async () => {
    const state = newState();
    const json = serializeState(state);
    const tampered = `${json} `;

    const sha = await computeChecksum(json);
    expect(await verifyChecksum(tampered, sha.formatted)).toBe(false);
    expect(await verifyChecksum(json, 'sha256:deadbeef')).toBe(false);
    expect(await verifyChecksum(json, 'bukan-checksum')).toBe(false);

    // Fallback FNV-1a 64-bit (16 digit hex).
    const fallback = await computeChecksum(json, true);
    expect(fallback.algorithm).toBe('fnv1a64');
    expect(fallback.hex).toHaveLength(16);
    expect(fallback.hex).toBe(fnv1a64Hex(json));
    expect(await verifyChecksum(json, fallback.formatted)).toBe(true);
    expect(await verifyChecksum(tampered, fallback.formatted)).toBe(false);
  });

  it('save dengan checksum korup ditolak DAN tidak dihapus otomatis (record dikembalikan)', async () => {
    const state = tickN(newState(), 50);
    const json = serializeState(state);
    const checksum = await computeChecksum(json);
    const tamperedJson = json.replace('"company":"PT Uji"', '"company":"PT Diubah"');
    expect(tamperedJson).not.toBe(json);
    const payload = await compressText(tamperedJson);

    const record: SaveRecord = {
      slot: 'slot-1',
      kind: 'manual',
      name: 'Slot 1',
      createdAt: 1,
      updatedAt: 1,
      gameDate: 'Senin, Hari 1, Bln 1, Thn 1 · 00:00 WIB',
      mode: 'Normal',
      difficulty: 'Normal',
      playTimeSec: 0,
      schemaVersion: SAVE_SCHEMA_VERSION,
      checksum: checksum.formatted,
      sizeBytes: payload.sizeBytes,
      compressed: payload.compressed,
      blob: payload.blob,
    };

    const result = await loadFromRecord(record);
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.code).toBe('checksum-mismatch');
    // Record tetap tersedia untuk ditawarkan pemulihan (pemanggil tidak menghapus save).
    expect(result.record).not.toBeNull();
    expect(result.record?.slot).toBe('slot-1');
  });

  it('save valid (terkompresi gzip) dapat dimuat kembali lewat loadFromRecord', async () => {
    const state = withPlayTime(tickN(newState(4242), 321), 987);
    expect(state.meta.playTimeSec).toBe(987);
    const json = serializeState(state);
    const checksum = await computeChecksum(json);
    const payload = await compressText(json);
    expect(payload.compressed).toBe(true);
    expect(await decompressToText(payload.blob, payload.compressed)).toBe(json);

    const record: SaveRecord = {
      slot: 'quick',
      kind: 'quick',
      name: 'Quick Save',
      createdAt: 10,
      updatedAt: 10,
      gameDate: 'Senin, Hari 1, Bln 1, Thn 1 · 00:32 WIB',
      mode: 'Normal',
      difficulty: 'Normal',
      playTimeSec: 987,
      schemaVersion: SAVE_SCHEMA_VERSION,
      checksum: checksum.formatted,
      sizeBytes: payload.sizeBytes,
      compressed: payload.compressed,
      blob: payload.blob,
    };
    const result = await loadFromRecord(record);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.state.time.totalTick).toBe(321);
    expect(result.state.meta.playTimeSec).toBe(987);
    expect(result.state.rng).toEqual(state.rng);
  });

  it('INV-01, INV-02, INV-03, INV-04, INV-05, INV-07, INV-08, INV-09, INV-13, INV-14, INV-15 aktif dan menolak state cacat', () => {
    const active = INVARIANTS.filter((inv) => inv.active).map((inv) => inv.code);
    expect(active).toEqual([
      'INV-01',
      'INV-02',
      'INV-03',
      'INV-04',
      'INV-05',
      'INV-07',
      'INV-08',
      'INV-09',
      'INV-13',
      'INV-17',
      'INV-14',
      'INV-15',
    ]);
    expect(INVARIANTS.map((inv) => inv.code)).toContain('INV-17');
    const base = newState();
    expect(validateState(base).ok).toBe(true);

    // INV-01: kas negatif di mode Normal.
    const badMoney = validateState({ ...base, cash: -1 });
    expect(badMoney.ok).toBe(false);
    expect(badMoney.violations.map((v) => v.code)).toContain('INV-01');

    // INV-01: uang bukan integer aman.
    const badMoney2 = validateState({ ...base, cash: 1.5 });
    expect(badMoney2.violations.map((v) => v.code)).toContain('INV-01');
    const badDebt = validateState({ ...base, debt: -100 });
    expect(badDebt.violations.map((v) => v.code)).toContain('INV-01');

    // INV-14: state RNG nol / di luar uint32.
    const badRng = validateState({ ...base, rng: { s0: 0, s1: 0 } });
    expect(badRng.violations.map((v) => v.code)).toContain('INV-14');
    const badRng2 = validateState({ ...base, rng: { s0: -1, s1: 1.5 } });
    expect(badRng2.violations.map((v) => v.code)).toContain('INV-14');

    // INV-15: speed di luar rentang.
    const badSpeed = validateState({ ...base, speed: 99 });
    expect(badSpeed.violations.map((v) => v.code)).toContain('INV-15');
    // INV-15: turunan kalender tidak konsisten dengan totalTick.
    const badTime = validateState({
      ...base,
      time: { ...base.time, totalTick: 100, dayIndex: 99 },
    });
    expect(badTime.violations.map((v) => v.code)).toContain('INV-15');
    // INV-15: totalTick negatif.
    const badTick = validateState({ ...base, time: { ...base.time, totalTick: -1 } });
    expect(badTick.violations.map((v) => v.code)).toContain('INV-15');
  });

  it('state cacat dari JSON ditolak dengan invariant-failed', () => {
    const state = { ...newState(), rng: { s0: 0, s1: 0 } };
    const result = deserializeState(JSON.stringify({ schemaVersion: SAVE_SCHEMA_VERSION, state }));
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.code).toBe('invariant-failed');
      expect(result.violations?.map((v) => v.code)).toContain('INV-14');
    }
  });
});

// ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
// Tahap 3B — schema v4, migrasi v1→v2→v3→v4, rebuild blok saat deserialize & INV-07/08/09
// ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━

function networkSegment(id: string, fromNodeId: string, toNodeId: string, overrides: Partial<Segment> = {}): Segment {
  const [lngA, lngB] = fromNodeId === 'n-1' ? [106.8, 106.82] : [106.82, 106.84];
  return {
    id,
    fromNodeId,
    toNodeId,
    from: { lng: lngA, lat: -6.2 },
    to: { lng: lngB, lat: -6.2 },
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

/** State v4 valid: seg-1 double 700 m ber-LAA berdaya (auto-block-350) + seg-2 single 800 m + stasiun. */
function validNetworkState(): GameState {
  const base = newState(777);
  const nodes: TrackNode[] = [
    { id: 'n-1', coord: { lng: 106.8, lat: -6.2 }, kind: 'station', stationId: 'st-1', depotId: null },
    { id: 'n-2', coord: { lng: 106.82, lat: -6.2 }, kind: 'junction', stationId: null, depotId: null },
    { id: 'n-3', coord: { lng: 106.84, lat: -6.2 }, kind: 'buffer', stationId: null, depotId: null },
  ];
  const segments: Segment[] = [
    networkSegment('seg-1', 'n-1', 'n-2', { lengthM: 700 }),
    networkSegment('seg-2', 'n-2', 'n-3', { tracks: 1, electrified: false, lengthM: 800 }),
  ];
  const stations: Station[] = [
    {
      id: 'st-1',
      name: 'Stasiun 1',
      coord: { lng: 106.8, lat: -6.2 },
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
      nodeId: 'n-1',
      connectedTrackCount: 1,
    },
  ];
  const gardus: Gardu[] = [
    {
      id: 'gardu-1',
      name: 'Gardu 1',
      coord: { lng: 106.8, lat: -6.2 },
      status: 'active',
      capacityKva: 100_000,
      builtAtTick: 0,
      constructionProjectId: null,
      nodeId: 'n-1',
      buildCost: 1,
    },
  ];
  const segLaa: SegLaa[] = [
    {
      id: 'laa-seg-1',
      segmentId: 'seg-1',
      status: 'active',
      installedAtTick: 0,
      constructionProjectId: null,
      powered: true,
      distanceToGarduM: 0,
      poweredByGarduId: 'gardu-1',
    },
  ];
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

describe('Tahap 3B — schema v4, migrasi v3→v4 & INV-07/08/09', () => {
  it('migrasi v3→v4 mengisi signaling penuh & membangun ulang blok/topologi/seksi single track', () => {
    const built = validNetworkState();
    const raw = JSON.parse(JSON.stringify(built)) as Record<string, unknown>;
    // Simulasikan save Tahap 3A: hanya hook signaling { enabled: false }, tanpa blok/sinyal.
    raw['schemaVersion'] = 3;
    raw['signaling'] = { enabled: false };
    const legacy = JSON.stringify({ schemaVersion: 3, savedAtGameTick: built.time.totalTick, state: raw });
    const result = deserializeState(legacy);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.migratedFrom).toBe(3);
    expect(result.schemaVersion).toBe(SAVE_SCHEMA_VERSION);
    const st = result.state;
    expect(st.schemaVersion).toBe(SAVE_SCHEMA_VERSION);
    expect(st.signaling.enabled).toBe(true);
    expect(st.signaling.testProbes).toEqual([]);
    expect(st.signaling.signalDegradedAreas).toEqual([]);
    expect(st.signaling.routes).toEqual([]);
    expect(st.signaling.policies).toEqual({
      priorityOrder: ['KAJJ', 'KRL'],
      crossingPolicy: 'auto',
      minHeadwaySec: 180,
    });
    // Blok auto-block-350 untuk seg-1 (double + LAA berdaya): 2 blok 350 m per lajur.
    const seg1Blocks = (st.signaling.blocksBySegment['seg-1'] ?? []).map((id) =>
      st.signaling.blocks.find((b) => b.id === id),
    );
    expect(seg1Blocks).toHaveLength(4);
    expect(seg1Blocks.every((b) => b?.blockMode === 'auto-block-350')).toBe(true);
    expect(seg1Blocks.every((b) => Math.abs((b?.lengthM ?? 0) - 350) < 1e-6)).toBe(true);
    // seg-2 single track → satu blok both + seksi token.
    const seg2Blocks = st.signaling.blocksBySegment['seg-2'] ?? [];
    expect(seg2Blocks).toHaveLength(1);
    expect(st.signaling.singleTrackSections.map((s) => s.segmentId)).toEqual(['seg-2']);
    expect(st.signaling.singleTrackSections[0]?.blockId).toBe(seg2Blocks[0]);
    expect(st.signaling.singleTrackSections[0]?.tokenOwnerTrainId).toBeNull();
    // Topologi stasiun terbangun ulang.
    expect(st.signaling.stationTopologies['st-1']).toBeDefined();
    expect(st.signaling.speedBoards.length).toBeGreaterThan(0);
    expect(validateState(st).ok).toBe(true);
  });

  it('rantai migrasi penuh v1 → v2 → v3 → v4 berjalan dan menghasilkan state v4 valid', () => {
    const v1State: Record<string, unknown> = {
      schemaVersion: 1,
      balancePreset: 'spec-exact',
      meta: { mode: 'Normal', difficulty: 'Normal', company: 'PT Lama', createdAtGameTick: 0, playTimeSec: 0 },
      seed: 42,
      time: { totalTick: 100 },
      rng: { s0: 7, s1: 9 },
      sandbox: { unlimitedMoney: false, customCash: 0 },
      cash: 1_000,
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
      nextEntitySeq: 1,
    };
    const legacy = JSON.stringify({ schemaVersion: 1, savedAtGameTick: 100, state: v1State });
    const result = deserializeState(legacy);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.migratedFrom).toBe(1);
    expect(result.schemaVersion).toBe(SAVE_SCHEMA_VERSION);
    const st = result.state;
    expect(st.schemaVersion).toBe(SAVE_SCHEMA_VERSION);
    expect(st.signaling.enabled).toBe(true);
    expect(st.signaling.blocks).toEqual([]);
    expect(st.signaling.stationTopologies).toEqual({});
    expect(st.signaling.singleTrackSections).toEqual([]);
    expect(st.signaling.policies.minHeadwaySec).toBe(180);
    expect(st.electrification).toEqual({ version: 0, faults: [] });
    expect(st.faults).toEqual([]);
    expect(validateState(st).ok).toBe(true);
  });

  it('migrasi v2 → v5 menghitung ulang daya basi lalu membangun ulang blok dari LAA hasil hitung', () => {
    const built = validNetworkState();
    const raw = JSON.parse(JSON.stringify(built)) as Record<string, unknown>;
    raw['schemaVersion'] = 2;
    delete raw['electrification'];
    delete raw['faults'];
    delete raw['signaling'];
    delete raw['electrificationVersion'];
    // Klaim basi: LAA powered tanpa gardu terjangkau → harus dihitung ulang jadi mati.
    raw['gardus'] = [];
    raw['segLaa'] = (raw['segLaa'] as Array<Record<string, unknown>>).map((laa) => ({
      ...laa,
      powered: true,
      distanceToGarduM: 5,
    }));
    const legacy = JSON.stringify({ schemaVersion: 2, savedAtGameTick: built.time.totalTick, state: raw });
    const result = deserializeState(legacy);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.migratedFrom).toBe(2);
    const st = result.state;
    expect(st.schemaVersion).toBe(SAVE_SCHEMA_VERSION);
    expect(st.segLaa[0]?.powered).toBe(false);
    // Tanpa daya → seg-1 double track memakai blok konvensional (bukan auto-block-350).
    const seg1Blocks = (st.signaling.blocksBySegment['seg-1'] ?? []).map((id) =>
      st.signaling.blocks.find((b) => b.id === id),
    );
    expect(seg1Blocks).toHaveLength(2);
    expect(seg1Blocks.every((b) => b?.blockMode === 'conventional')).toBe(true);
    expect(st.signaling.enabled).toBe(true);
    expect(validateState(st).ok).toBe(true);
  });

  it('deserialize membangun ulang struktur turunan yang dimanipulasi walau versi turunan tampak segar', () => {
    const state = validNetworkState();
    const parsed = JSON.parse(serializeState(state)) as {
      schemaVersion: number;
      savedAtGameTick: number;
      state: Record<string, unknown>;
    };
    const sig = parsed.state['signaling'] as Record<string, unknown>;
    sig['blocks'] = [];
    sig['signals'] = [];
    sig['blocksBySegment'] = {};
    sig['stationTopologies'] = {};
    sig['singleTrackSections'] = [];
    sig['speedBoards'] = [];
    const result = deserializeState(JSON.stringify(parsed));
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.state.signaling.blocks).toEqual(state.signaling.blocks);
    expect(result.state.signaling.signals).toEqual(state.signaling.signals);
    expect(result.state.signaling.blocksBySegment).toEqual(state.signaling.blocksBySegment);
    expect(result.state.signaling.stationTopologies).toEqual(state.signaling.stationTopologies);
    expect(result.state.signaling.singleTrackSections).toEqual(state.signaling.singleTrackSections);
    expect(result.state.signaling.speedBoards).toEqual(state.signaling.speedBoards);
  });

  it('INV-07/08/09 aktif: menolak blok hilang, okupansi ganda, dan kebijakan headway tidak sah', () => {
    const state = validNetworkState();
    expect(validateState(state).ok).toBe(true);

    // INV-07: blok segmen aktif hilang dari blocksBySegment.
    const missingBlocks = validateState({
      ...state,
      signaling: { ...state.signaling, blocksBySegment: {} },
    });
    expect(missingBlocks.violations.map((v) => v.code)).toContain('INV-07');

    const block = state.signaling.blocks.find((b) => b.segmentId === 'seg-1')!;
    const probe = (id: string): ProbeTrain => ({
      id,
      name: id,
      propulsion: 'electric',
      serviceClass: 'KRL',
      trainLengthM: 100,
      maxSpeedKmh: 120,
      routeId: `route-${id}`,
      blockId: block.id,
      offsetM: 0,
      direction: 1,
      speedMs: 0,
      status: 'holding',
      enteredBlockAtTick: 0,
      waitedTicks: 0,
      totalDistanceM: 0,
      spadCount: 0,
      createdAtTick: 0,
    });
    // INV-08: dua kereta menempati blok yang sama.
    const doubleOccupancy = validateState({
      ...state,
      signaling: { ...state.signaling, testProbes: [probe('probe-1'), probe('probe-2')] },
    });
    expect(doubleOccupancy.violations.map((v) => v.code)).toContain('INV-08');

    // INV-09: headway di bawah 180 detik.
    const badHeadway = validateState({
      ...state,
      signaling: {
        ...state.signaling,
        policies: { ...state.signaling.policies, minHeadwaySec: 60 },
      },
    });
    expect(badHeadway.violations.map((v) => v.code)).toContain('INV-09');
  });
});
