import { describe, expect, it } from 'vitest';
import {
  DEPOT_LEAD_MAX_KMH,
  DEPOT_TRACK_MAX_KMH,
  MAX_DEPOT_TRACKS,
  MAX_STATION_TRACKS,
  MIN_DEPOT_TRACKS,
  MIN_STATION_TRACKS,
  SAVE_SCHEMA_VERSION,
  STATION_PLATFORM_LOOP_MAX_KMH,
  STATION_SIDING_MAX_KMH,
} from '../../src/engine/balance';
import { applyCommand, buildSnapshot, createNewGame, tick } from '../../src/engine/engine';
import type { ApplyCommandResult } from '../../src/engine/engine';
import type { Command, Phase2Command } from '../../src/engine/commands';
import {
  depotBuildCost,
  depotUpgradeCost,
  previewTrackChain,
  stationBuildCost,
  stationUpgradeCost,
} from '../../src/engine/network';
import { computeSignalAspect, evaluateSignalAspect } from '../../src/engine/signaling/aspects';
import { rebuildBlocks } from '../../src/engine/signaling/blocks';
import { deserializeState } from '../../src/engine/save/deserialize';
import { serializeState } from '../../src/engine/save/serialize';
import { validateState } from '../../src/engine/save/validate';
import {
  canApplyStationUpgrade,
  canUpgradeDepot,
  depotSlotCapacity,
  depotTrackCount,
  validateDepotTracks,
  validateStationTracks,
} from '../../src/engine/stations';
import type {
  Coord,
  Depot,
  GameState,
  ProbeTrain,
  RegionData,
  Segment,
  Station,
  TrackNode,
} from '../../src/engine/types';

const A: Coord = { lng: 106.8, lat: -6.2 };
const B: Coord = { lng: 106.81, lat: -6.2 };
const DEPOT_COORD: Coord = { lng: 106.8, lat: -6.22 };

let cmdSeq = 0;
type CmdInput<T extends Phase2Command> = T extends unknown ? Omit<T, 'cmdId'> : never;
function cmd<T extends Phase2Command>(command: CmdInput<T>): T {
  cmdSeq += 1;
  return { ...(command as object), cmdId: `cap-${cmdSeq}` } as T;
}

function run(state: GameState, command: Phase2Command, regionData: RegionData | null = null): ApplyCommandResult {
  return applyCommand(state, command as Command, regionData);
}

function expectOk(result: ApplyCommandResult): GameState {
  expect(result.result).toMatchObject({ ok: true });
  return result.state;
}

function expectFail(result: ApplyCommandResult): string {
  expect(result.result).toMatchObject({ ok: false });
  return result.result.ok ? '' : result.result.error;
}

function tickN(state: GameState, count: number): GameState {
  let current = state;
  for (let i = 0; i < count; i += 1) current = tick(current).state;
  return current;
}

function sandboxGame(instant = true): GameState {
  return createNewGame({
    mode: 'Sandbox',
    difficulty: 'Normal',
    company: 'PT Uji Kapasitas',
    seed: 77,
    sandbox: {
      unlimitedMoney: false,
      customCash: 1_000_000_000_000_000,
      instantConstruction: instant,
      trackCostsInfoOnly: false,
    },
  });
}

function buildStation(
  state: GameState,
  coord: Coord,
  name: string,
  tracks?: number,
): ApplyCommandResult {
  return run(
    state,
    cmd({
      type: 'buildStation',
      coord,
      mode: 'KRL',
      name,
      expectedCost: stationBuildCost(state.meta.difficulty, tracks),
      ...(tracks !== undefined ? { tracks } : {}),
    }),
  );
}

function buildDepot(state: GameState, coord: Coord, tracks: number, kind: 'small' | 'large' = 'small'): ApplyCommandResult {
  return run(
    state,
    cmd({
      type: 'buildDepot',
      coord,
      kind,
      expectedCost: depotBuildCost(kind, state.meta.difficulty, tracks),
      tracks,
    }),
  );
}

// ── Helper signaling (state rakitan langsung) ─────────────────────────────────

function node(id: string, coord: Coord, kind: TrackNode['kind'] = 'junction', depotId: string | null = null): TrackNode {
  return { id, coord, kind, stationId: null, depotId };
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
    electrified: false,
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

function activeStation(id: string, nodeId: string, platformTracks: number): Station {
  return {
    id,
    name: `Stasiun ${id}`,
    coord: { lng: 106.85, lat: -6.2 },
    mode: 'KRL',
    status: 'active',
    platformTracks,
    sidingTracks: 0,
    hasThroughTrack: platformTracks >= 4,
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
  };
}

function activeDepot(id: string, nodeId: string, slots: number): Depot {
  return {
    id,
    name: `Depo ${id}`,
    coord: { lng: 106.85, lat: -6.2 },
    kind: slots > 6 ? 'large' : 'small',
    slots,
    status: 'active',
    buildCost: 1,
    builtAtTick: 0,
    constructionProjectId: null,
    upgradingProjectId: null,
    nodeId,
  };
}

function baseNet(): GameState {
  const state = createNewGame({ mode: 'Sandbox', difficulty: 'Normal', company: 'Uji Sinyal', seed: 303 });
  const segA = seg('seg-a', 'n1', 'n2');
  const segB = seg('seg-b', 'n2', 'n3');
  return {
    ...state,
    nodes: [node('n1', A), node('n2', { lng: 106.85, lat: -6.2 }), node('n3', B), node('n4', { lng: 106.85, lat: -6.22 }, 'depot', 'dp-1')],
    segments: [segA, segB],
    networkVersion: state.networkVersion + 1,
  };
}

function probeOn(blockId: string, id = 'p-1'): ProbeTrain {
  return {
    id,
    name: id,
    routeId: `r-${id}`,
    blockId,
    direction: 1,
    offsetM: 0,
    speedMs: 0,
    maxSpeedKmh: 120,
    propulsion: 'electric',
    serviceClass: 'KRL',
    trainLengthM: 100,
    status: 'stopped',
    enteredBlockAtTick: 0,
    waitedTicks: 0,
    totalDistanceM: 0,
    spadCount: 0,
    createdAtTick: 0,
  };
}

function withProbes(state: GameState, probes: ReadonlyArray<ProbeTrain>): GameState {
  return { ...state, signaling: { ...state.signaling, testProbes: probes } };
}

// ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
// CAP-1 — Kapasitas & upgrade stasiun (2..6 jalur) & depo (6..28 jalur)
// ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━

describe('CAP-1 — kapasitas & upgrade stasiun 2..6 jalur', () => {
  it('konstanta sumber tunggal & validasi batas', () => {
    expect(MIN_STATION_TRACKS).toBe(2);
    expect(MAX_STATION_TRACKS).toBe(6);
    expect(validateStationTracks(1).ok).toBe(false);
    expect(validateStationTracks(2).ok).toBe(true);
    expect(validateStationTracks(6).ok).toBe(true);
    expect(validateStationTracks(7).ok).toBe(false);
    expect(validateStationTracks(7).reason).toContain('maksimal 6');
  });

  it('buildStation: default 2 jalur, menerima 2..6, menolak < 2 dan > 6', () => {
    let s = sandboxGame();
    const built = expectOk(buildStation(s, A, 'Stasiun Dua'));
    const st = built.stations[0];
    expect(st?.platformTracks).toBe(2);
    expect(st?.hasThroughTrack).toBe(false);
    expect(built.cash).toBeLessThan(s.cash);

    s = sandboxGame();
    const msgLow = expectFail(buildStation(s, A, 'Stasiun Satu', 1));
    expect(msgLow).toContain('minimal 2');
    const msgHigh = expectFail(buildStation(s, A, 'Stasiun Tujuh', 7));
    expect(msgHigh).toContain('maksimal 6');

    for (const tracks of [2, 3, 4, 5, 6]) {
      const game = sandboxGame();
      const res = buildStation(game, A, `Stasiun ${tracks}`, tracks);
      const ok = expectOk(res);
      expect(ok.stations[0]?.platformTracks).toBe(tracks);
      expect(ok.stations[0]?.hasThroughTrack).toBe(tracks >= 4);
      // Satu sumber biaya: biaya preview = biaya engine (tidak ada price-mismatch).
      expect(game.cash - ok.cash).toBe(stationBuildCost('Normal', tracks));
    }
  });

  it('upgradeStation: wajib active, dukung +1..+n hingga 6, tolak target <= current / > 6', () => {
    let s = sandboxGame();
    const start = buildStation(s, A, 'Stasiun Upgrade', 2);
    s = expectOk(start);
    const stationId = s.stations[0]!.id;

    // Masih constructing → tolak dengan pesan jelas.
    const constructing = run(
      s,
      cmd({ type: 'upgradeStation', stationId, upgradeId: 'addPlatform', targetTracks: 3 }),
    );
    expect(expectFail(constructing)).toBe('Tunggu pembangunan stasiun selesai sebelum upgrade jalur.');

    // Selesaikan pembangunan → active.
    s = tickN(s, 5);
    expect(s.stations[0]?.status).toBe('active');

    // 2 → 4 (+2 jalur) dengan biaya proporsional 2× addPlatform.
    const up1 = expectOk(
      run(
        s,
        cmd({
          type: 'upgradeStation',
          stationId,
          upgradeId: 'addPlatform',
          targetTracks: 4,
          expectedCost: stationUpgradeCost('addPlatform', 'Normal', 2),
        }),
      ),
    );
    expect(s.cash - up1.cash).toBe(stationUpgradeCost('addPlatform', 'Normal', 2));
    s = tickN(up1, 5);
    expect(s.stations[0]?.platformTracks).toBe(4);
    expect(s.stations[0]?.hasThroughTrack).toBe(true);

    // 4 → 6.
    s = tickN(
      expectOk(
        run(
          s,
          cmd({
            type: 'upgradeStation',
            stationId,
            upgradeId: 'addPlatform',
            targetTracks: 6,
            expectedCost: stationUpgradeCost('addPlatform', 'Normal', 2),
          }),
        ),
      ),
      5,
    );
    expect(s.stations[0]?.platformTracks).toBe(6);

    // Sudah maksimum → tolak.
    const atMax = run(
      s,
      cmd({ type: 'upgradeStation', stationId, upgradeId: 'addPlatform', targetTracks: 6 }),
    );
    expect(expectFail(atMax)).toContain('maksimum');

    // Target > 6 ditolak (stasiun 6 jalur → maksimum; stasiun 4 jalur → maksimal 6).
    const over = run(
      s,
      cmd({ type: 'upgradeStation', stationId, upgradeId: 'addPlatform', targetTracks: 7 }),
    );
    expect(expectFail(over)).toContain('maksimum');
    expect(canApplyStationUpgrade(activeStation('st-4', 'n2', 4), 'addPlatform', 7).reason).toContain(
      'maksimal 6',
    );

    // Target <= current ditolak (stasiun 4 jalur rakitan).
    const mid = activeStation('st-mid', 'n2', 4);
    expect(canApplyStationUpgrade(mid, 'addPlatform', 4).ok).toBe(false);
    expect(canApplyStationUpgrade(mid, 'addPlatform', 3).ok).toBe(false);
    expect(canApplyStationUpgrade(mid, 'addPlatform', 5).ok).toBe(true);
  });

  it('upgrade stasiun constructing ditolak dengan pesan sebelum upgrade jalur', () => {
    const constructing = { ...activeStation('st-c', 'n2', 2), status: 'constructing' as const };
    expect(canApplyStationUpgrade(constructing, 'addPlatform', 3)).toMatchObject({
      ok: false,
      reason: 'Tunggu pembangunan stasiun selesai sebelum upgrade jalur.',
    });
  });
});

describe('CAP-1 — kapasitas & upgrade depo 6..28 jalur', () => {
  it('konstanta sumber tunggal & validasi batas 6..28', () => {
    expect(MIN_DEPOT_TRACKS).toBe(6);
    expect(MAX_DEPOT_TRACKS).toBe(28);
    expect(validateDepotTracks(5).ok).toBe(false);
    expect(validateDepotTracks(6).ok).toBe(true);
    expect(validateDepotTracks(18).ok).toBe(true);
    expect(validateDepotTracks(28).ok).toBe(true);
    expect(validateDepotTracks(29).ok).toBe(false);
    expect(validateDepotTracks(29).reason).toContain('maksimal 28');
  });

  it('buildDepot: default 6 jalur, menerima 6..28, menolak < 6 dan > 28, slot = jalur', () => {
    const s = sandboxGame();
    const msgLow = expectFail(buildDepot(s, DEPOT_COORD, 5));
    expect(msgLow).toContain('minimal 6');
    const msgHigh = expectFail(buildDepot(s, DEPOT_COORD, 29));
    expect(msgHigh).toContain('maksimal 28');

    for (const tracks of [6, 12, 18, 28]) {
      const game = sandboxGame();
      const ok = expectOk(buildDepot(game, DEPOT_COORD, tracks));
      const depot = ok.depots[0]!;
      expect(depot.slots).toBe(tracks);
      expect(depotTrackCount(depot)).toBe(tracks);
      expect(depotSlotCapacity(depot)).toBe(tracks);
      expect(game.cash - ok.cash).toBe(depotBuildCost('small', 'Normal', tracks));
    }

    // Kompatibel lama: kind 'large' tanpa tracks → 18 slot (dalam 6..28).
    const legacy = sandboxGame();
    const okLegacy = expectOk(
      run(
        legacy,
        cmd({
          type: 'buildDepot',
          coord: DEPOT_COORD,
          kind: 'large',
          expectedCost: depotBuildCost('large', legacy.meta.difficulty),
        }),
      ),
    );
    expect(okLegacy.depots[0]?.slots).toBe(18);
  });

  it('upgradeDepot: wajib active, bertahap 6 → 18 → 28, tolak constructing/target <= current/> 28', () => {
    let s = sandboxGame();
    s = expectOk(buildDepot(s, DEPOT_COORD, 6));
    const depotId = s.depots[0]!.id;

    const constructing = run(s, cmd({ type: 'upgradeDepot', depotId, targetTracks: 8 }));
    expect(expectFail(constructing)).toBe('Tunggu pembangunan depo selesai sebelum upgrade jalur.');

    s = tickN(s, 5);
    expect(s.depots[0]?.status).toBe('active');

    // 6 → 8 (+2 jalur).
    const upA = expectOk(
      run(
        s,
        cmd({
          type: 'upgradeDepot',
          depotId,
          targetTracks: 8,
          expectedCost: depotUpgradeCost('Normal', 2),
        }),
      ),
    );
    expect(s.cash - upA.cash).toBe(depotUpgradeCost('Normal', 2));
    s = tickN(upA, 5);
    expect(s.depots[0]?.slots).toBe(8);

    // 8 → 18 (+10 jalur).
    s = tickN(
      expectOk(
        run(
          s,
          cmd({
            type: 'upgradeDepot',
            depotId,
            targetTracks: 18,
            expectedCost: depotUpgradeCost('Normal', 10),
          }),
        ),
      ),
      5,
    );
    expect(s.depots[0]?.slots).toBe(18);

    // 18 → 28 (+10 jalur) maksimum.
    s = tickN(
      expectOk(
        run(
          s,
          cmd({
            type: 'upgradeDepot',
            depotId,
            targetTracks: 28,
            expectedCost: depotUpgradeCost('Normal', 10),
          }),
        ),
      ),
      5,
    );
    expect(s.depots[0]?.slots).toBe(28);
    expect(depotSlotCapacity(s.depots[0]!)).toBe(28);

    const atMax = run(s, cmd({ type: 'upgradeDepot', depotId, targetTracks: 28 }));
    expect(expectFail(atMax)).toContain('maksimum');

    const over = run(s, cmd({ type: 'upgradeDepot', depotId, targetTracks: 29 }));
    expect(expectFail(over)).toContain('maksimal 28');

    // Target <= current ditolak.
    const mid = activeDepot('dp-mid', 'n4', 18);
    expect(canUpgradeDepot(mid, 18).ok).toBe(false);
    expect(canUpgradeDepot(mid, 12).ok).toBe(false);
    expect(canUpgradeDepot(mid, 19).ok).toBe(true);
    expect(canUpgradeDepot(mid, 28).ok).toBe(true);
  });

  it('upgradeDepot tanpa targetTracks mempertahankan kompatibilitas lama (+12 jalur / +DEPOT_UPGRADE_COST)', () => {
    let s = sandboxGame();
    s = tickN(expectOk(buildDepot(s, DEPOT_COORD, 6)), 5);
    const depotId = s.depots[0]!.id;
    const legacyCost = depotUpgradeCost('Normal');
    const up = expectOk(
      run(s, cmd({ type: 'upgradeDepot', depotId, expectedCost: legacyCost })),
    );
    expect(s.cash - up.cash).toBe(legacyCost);
    const done = tickN(up, 5);
    expect(done.depots[0]?.slots).toBe(18);
    expect(done.depots[0]?.kind).toBe('large');
  });

  it('depo 18 slot (save lama) tetap valid & dapat di-upgrade ke 19..28', () => {
    const legacyDepot = activeDepot('dp-1', 'n4', 18);
    expect(depotTrackCount(legacyDepot)).toBe(18);
    expect(validateDepotTracks(19).ok).toBe(true);
    expect(canUpgradeDepot(legacyDepot, 19).ok).toBe(true);
    expect(canUpgradeDepot(legacyDepot, 28).ok).toBe(true);
  });
});

// ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
// CAP-2 — Topologi, sinyal & batas kecepatan stasiun multi-jalur + depo
// ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━

describe('CAP-2 — topologi & sinyal stasiun 2..6 jalur', () => {
  it('setiap jumlah jalur peron membangun blok peron 40 km/j, exit per jalur, kaskade entry', () => {
    for (const tracks of [2, 3, 4, 5, 6]) {
      const base = baseNet();
      const state = rebuildBlocks({
        ...base,
        stations: [activeStation('st-1', 'n2', tracks)],
        stationVersion: base.stationVersion + 1,
      });
      const topo = state.signaling.stationTopologies['st-1'];
      expect(topo).toBeDefined();
      expect(topo!.platformBlockIds).toHaveLength(tracks);
      expect(topo!.exitSignalIds).toHaveLength(tracks);
      expect(topo!.entrySignalIds).toHaveLength(2);
      expect(topo!.platformTrackCount).toBe(tracks);
      for (const blockId of topo!.platformBlockIds) {
        const block = state.signaling.blocks.find((b) => b.id === blockId);
        expect(block?.kind).toBe('platform');
        expect(block?.speedLimitKmh).toBe(STATION_PLATFORM_LOOP_MAX_KMH);
        expect(block!.speedLimitKmh).toBeLessThan(50);
      }
      for (const exitId of topo!.exitSignalIds) {
        expect(state.signaling.signals.some((s) => s.id === exitId && s.kind === 'exit')).toBe(true);
      }
      // Entry fwd: jumlah cabang = jumlah peron lajur fwd + blok lurus; kaskade sejajar.
      const fwdPlatforms = Math.max(1, Math.ceil(tracks / 2));
      const entryFwd = state.signaling.signals.find((s) => s.id === 'sig-entry-st-1-fwd');
      expect(entryFwd?.branchBlockIds).toHaveLength(fwdPlatforms + 1);
      expect(entryFwd?.nextSignalIds).toHaveLength(fwdPlatforms + 1);
    }
  });

  it('siding tetap 30 km/j & papan kecepatan stasiun tetap < 50 km/j', () => {
    const base = baseNet();
    const state = rebuildBlocks({
      ...base,
      stations: [{ ...activeStation('st-1', 'n2', 6), sidingTracks: 2 }],
      stationVersion: base.stationVersion + 1,
    });
    const sidingBlocks = state.signaling.blocks.filter((b) => b.kind === 'siding');
    expect(sidingBlocks).toHaveLength(2);
    for (const block of sidingBlocks) expect(block.speedLimitKmh).toBe(STATION_SIDING_MAX_KMH);
  });
});

describe('CAP-2 — topologi, sinyal & kecepatan depo (6..28 jalur)', () => {
  function depotState(slots: number): GameState {
    const base = baseNet();
    // Segmen akses dari jaringan (n2) ke node depo (n4).
    const accessSeg = seg('seg-depot', 'n2', 'n4', {
      from: { lng: 106.85, lat: -6.2 },
      to: { lng: 106.85, lat: -6.22 },
      lengthM: 800,
    });
    return rebuildBlocks({
      ...base,
      segments: [...base.segments, accessSeg],
      depots: [activeDepot('dp-1', 'n4', slots)],
      stationVersion: base.stationVersion + 1,
    });
  }

  it('depotTopologies: leher 40 km/j, jalur simpan 30 km/j (semua < 50), jumlah = slots', () => {
    for (const slots of [6, 12, 18, 28]) {
      const state = depotState(slots);
      const topo = state.signaling.depotTopologies['dp-1'];
      expect(topo).toBeDefined();
      expect(topo!.trackCount).toBe(slots);
      expect(topo!.trackBlockIds).toHaveLength(slots);
      expect(topo!.leadBlockIds).toHaveLength(2);
      expect(topo!.connected).toBe(true);
      for (const leadId of topo!.leadBlockIds) {
        const block = state.signaling.blocks.find((b) => b.id === leadId);
        expect(block?.kind).toBe('depot-lead');
        expect(block?.speedLimitKmh).toBe(DEPOT_LEAD_MAX_KMH);
        expect(block!.speedLimitKmh).toBeLessThan(50);
      }
      for (const trackId of topo!.trackBlockIds) {
        const block = state.signaling.blocks.find((b) => b.id === trackId);
        expect(block?.kind).toBe('depot-track');
        expect(block?.speedLimitKmh).toBe(DEPOT_TRACK_MAX_KMH);
        expect(block!.speedLimitKmh).toBeLessThan(50);
        expect(block?.nextFwd).toEqual([]);
      }
      expect(topo!.entrySignalIds).toEqual(['sig-entry-dp-1']);
      // Depo buntu satu sumbu akses → satu sinyal keluar (lajur yang punya segmen keluar saja).
      expect(topo!.exitSignalIds).toHaveLength(1);
      // Papan kecepatan: 1 leher 40 km/j + 1 jalur simpan 30 km/j (bukan 28 papan bertumpuk).
      const boards = state.signaling.speedBoards.filter((b) => b.refId === 'dp-1');
      expect(boards.filter((b) => b.anchorKind === 'depot-lead')).toHaveLength(1);
      expect(boards.filter((b) => b.anchorKind === 'depot-track')).toHaveLength(1);
      expect(boards.find((b) => b.anchorKind === 'depot-lead')?.speedKmh).toBe(40);
      expect(boards.find((b) => b.anchorKind === 'depot-track')?.speedKmh).toBe(30);
    }
  });

  it('sinyal masuk depo: KUNING saat ada jalur bebas (bukan hijau ke buffer), MERAH saat semua terisi', () => {
    const state = depotState(6);
    // Semua jalur kosong → boleh masuk tetapi ujung buntu → kuning.
    const entry = evaluateSignalAspect(state, 'sig-entry-dp-1');
    expect(entry.aspect).toBe('yellow');
    expect(entry.reason).toBe('no-exit-signal');
    expect(computeSignalAspect(state, 'sig-entry-dp-1')).not.toBe('green');

    // Satu jalur terisi → masih kuning (jalur lain bebas).
    const oneOccupied = withProbes(state, [probeOn('blk-dp-1-track-1')]);
    expect(computeSignalAspect(oneOccupied, 'sig-entry-dp-1')).toBe('yellow');

    // Semua jalur terisi → merah.
    const allOccupied = withProbes(
      state,
      Array.from({ length: 6 }, (_, i) => probeOn(`blk-dp-1-track-${i + 1}`, `p-${i}`)),
    );
    expect(computeSignalAspect(allOccupied, 'sig-entry-dp-1')).toBe('red');

    // Leher terisi → merah meski jalur simpan bebas.
    const leadOccupied = withProbes(state, [probeOn('blk-dp-1-lead-fwd')]);
    expect(computeSignalAspect(leadOccupied, 'sig-entry-dp-1')).toBe('red');
  });

  it('sinyal keluar depo: hijau saat aman bergabung, merah saat blok luar terisi, kuning saat penerus merah', () => {
    const state = depotState(6);
    // Cari exit yang melindungi blok keluar nyata (exit bwd menghadap segmen akses dari n2 → n4).
    const exits = state.signaling.depotTopologies['dp-1']!.exitSignalIds;
    const exitWithBlock = exits.find((id) => {
      const sig = state.signaling.signals.find((s) => s.id === id);
      return sig !== undefined && sig.governedBlockIds.length > 0;
    });
    expect(exitWithBlock).toBeDefined();
    const exitSig = state.signaling.signals.find((s) => s.id === exitWithBlock)!;
    // Blok keluar terisi → merah.
    const occupied = withProbes(state, [probeOn(exitSig.governedBlockIds[0]!)]);
    expect(computeSignalAspect(occupied, exitWithBlock!)).toBe('red');
    // Jalur tidak dikenal / exit tanpa blok keluar → merah aman (buffer).
    const deadExit = exits.find((id) => {
      const sig = state.signaling.signals.find((s) => s.id === id);
      return sig !== undefined && sig.governedBlockIds.length === 0;
    });
    if (deadExit) expect(computeSignalAspect(state, deadExit)).toBe('red');
    // Saat blok keluar bebas & penerus bebas → tidak merah.
    expect(computeSignalAspect(state, exitWithBlock!)).not.toBe('red');
  });

  it('snapshot.signaling mengekspos depotTopologies + batas kapasitas (schemaVersion 5)', () => {
    const state = depotState(28);
    const snap = buildSnapshot(state, { paused: true, speed: 1, tickMs: 0, ticksPerSec: 0, timestampRealMs: 0 });
    expect(snap.signaling.depotTopologies['dp-1']?.trackCount).toBe(28);
    expect(snap.signaling.depotTopologies['dp-1']?.trackBlockIds).toHaveLength(28);
    expect(snap.derived.capacityLimits).toEqual({
      minStationTracks: 2,
      maxStationTracks: 6,
      minDepotTracks: 6,
      maxDepotTracks: 28,
    });
    expect(SAVE_SCHEMA_VERSION).toBe(9);
  });

  it('validasi state (INV-07) menerima topologi depo & menolak jumlah blok jalur simpan yang salah', () => {
    const state = depotState(6);
    expect(validateState(state).violations.filter((v) => v.code === 'INV-07')).toHaveLength(0);

    // Rusak: hapus satu blok jalur simpan dari topologi → INV-07.
    const topo = state.signaling.depotTopologies['dp-1']!;
    const broken: GameState = {
      ...state,
      signaling: {
        ...state.signaling,
        depotTopologies: {
          'dp-1': { ...topo, trackBlockIds: topo.trackBlockIds.slice(0, 5) },
        },
      },
    };
    expect(validateState(broken).violations.map((v) => v.code)).toContain('INV-07');
  });

  it('save/load roundtrip mempertahankan depotTopologies & upgrade bertahap 6 → 18 → 28', () => {
    let s = sandboxGame();
    s = tickN(expectOk(buildDepot(s, DEPOT_COORD, 6)), 5);
    const depotId = s.depots[0]!.id;
    // Sambungkan rel akses dari stasiun.
    s = expectOk(buildStation(s, A, 'Stasiun Asal', 2));
    const plan = previewTrackChain(s, null, {
      waypoints: [A, DEPOT_COORD],
      tracks: 2,
      structure: 'auto',
    });
    expect(plan.valid).toBe(true);
    s = expectOk(
      run(
        s,
        cmd({
          type: 'buildTrackChain',
          request: { waypoints: [A, DEPOT_COORD], tracks: 2, structure: 'auto', expectedCost: plan.totalCost },
        }),
      ),
    );
    s = tickN(s, 10);

    s = tickN(
      expectOk(
        run(s, cmd({ type: 'upgradeDepot', depotId, targetTracks: 18, expectedCost: depotUpgradeCost('Normal', 12) })),
      ),
      10,
    );
    expect(s.depots[0]?.slots).toBe(18);
    expect(s.signaling.depotTopologies[depotId]?.trackCount).toBe(18);

    s = tickN(
      expectOk(
        run(s, cmd({ type: 'upgradeDepot', depotId, targetTracks: 28, expectedCost: depotUpgradeCost('Normal', 10) })),
      ),
      10,
    );
    const finalState = rebuildBlocks(s);
    expect(finalState.depots[0]?.slots).toBe(28);
    expect(finalState.signaling.depotTopologies[depotId]?.trackBlockIds).toHaveLength(28);
    expect(validateState(finalState).violations).toEqual([]);

    const json = serializeState(finalState);
    const parsed = deserializeState(json);
    expect(parsed.ok).toBe(true);
    if (!parsed.ok) return;
    expect(parsed.schemaVersion).toBe(9);
    expect(parsed.state.depots[0]?.slots).toBe(28);
    expect(parsed.state.signaling.depotTopologies[depotId]?.trackCount).toBe(28);
    expect(parsed.state.signaling.depotTopologies[depotId]?.trackBlockIds).toHaveLength(28);
    expect(validateState(parsed.state).violations).toEqual([]);
  });
});

// ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
// CAP-5 — Integrasi penuh: stasiun 2→4→6 & depo 6→18→28 + save/load roundtrip
// ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━

describe('CAP-5 — alur integrasi kapasitas stasiun & depo', () => {
  const REQUIRED_INVARIANTS = ['INV-01', 'INV-02', 'INV-03', 'INV-04', 'INV-07', 'INV-08', 'INV-09', 'INV-13', 'INV-14', 'INV-15'];

  it('bangun → active → upgrade bertahap → topologi, kecepatan & invariant terjaga', () => {
    let s = sandboxGame();
    // 1) Bangun stasiun 2 jalur + depo 6 jalur.
    s = expectOk(buildStation(s, A, 'Stasiun Integrasi', 2));
    s = expectOk(buildDepot(s, DEPOT_COORD, 6));
    s = tickN(s, 6);
    const stationId = s.stations[0]!.id;
    const depotId = s.depots[0]!.id;
    expect(s.stations[0]?.platformTracks).toBe(2);
    expect(s.depots[0]?.slots).toBe(6);

    // 2) Sambungkan rel akses Stasiun → Depo.
    const plan = previewTrackChain(s, null, {
      waypoints: [A, DEPOT_COORD],
      tracks: 2,
      structure: 'auto',
    });
    expect(plan.valid).toBe(true);
    s = expectOk(
      run(
        s,
        cmd({
          type: 'buildTrackChain',
          request: { waypoints: [A, DEPOT_COORD], tracks: 2, structure: 'auto', expectedCost: plan.totalCost },
        }),
      ),
    );
    s = tickN(s, 12);
    expect(s.segments.some((seg) => seg.status === 'active')).toBe(true);

    // 3) Upgrade stasiun bertahap 2 → 4 → 6.
    s = tickN(
      expectOk(
        run(
          s,
          cmd({
            type: 'upgradeStation',
            stationId,
            upgradeId: 'addPlatform',
            targetTracks: 4,
            expectedCost: stationUpgradeCost('addPlatform', s.meta.difficulty, 2),
          }),
        ),
      ),
      8,
    );
    expect(s.stations[0]?.platformTracks).toBe(4);
    s = tickN(
      expectOk(
        run(
          s,
          cmd({
            type: 'upgradeStation',
            stationId,
            upgradeId: 'addPlatform',
            targetTracks: 6,
            expectedCost: stationUpgradeCost('addPlatform', s.meta.difficulty, 2),
          }),
        ),
      ),
      8,
    );
    expect(s.stations[0]?.platformTracks).toBe(6);

    // 4) Upgrade depo bertahap 6 → 18 → 28.
    s = tickN(
      expectOk(
        run(
          s,
          cmd({
            type: 'upgradeDepot',
            depotId,
            targetTracks: 18,
            expectedCost: depotUpgradeCost(s.meta.difficulty, 12),
          }),
        ),
      ),
      10,
    );
    expect(s.depots[0]?.slots).toBe(18);
    s = tickN(
      expectOk(
        run(
          s,
          cmd({
            type: 'upgradeDepot',
            depotId,
            targetTracks: 28,
            expectedCost: depotUpgradeCost(s.meta.difficulty, 10),
          }),
        ),
      ),
      10,
    );
    s = rebuildBlocks(s);

    // 5) Verifikasi kapasitas, topologi, kecepatan & sinyal.
    expect(s.depots[0]?.slots).toBe(28);
    expect(depotSlotCapacity(s.depots[0]!)).toBe(28);
    expect(signalingSlotTotal(s)).toBe(28);
    const stationTopo = s.signaling.stationTopologies[stationId];
    expect(stationTopo?.platformBlockIds).toHaveLength(6);
    expect(stationTopo?.exitSignalIds).toHaveLength(6);
    for (const blockId of stationTopo?.platformBlockIds ?? []) {
      const block = s.signaling.blocks.find((b) => b.id === blockId);
      expect(block?.speedLimitKmh).toBe(STATION_PLATFORM_LOOP_MAX_KMH);
      expect(block!.speedLimitKmh).toBeLessThan(50);
    }
    const depotTopo = s.signaling.depotTopologies[depotId];
    expect(depotTopo?.trackBlockIds).toHaveLength(28);
    expect(depotTopo?.connected).toBe(true);
    for (const blockId of depotTopo?.leadBlockIds ?? []) {
      const block = s.signaling.blocks.find((b) => b.id === blockId);
      expect(block?.speedLimitKmh).toBe(DEPOT_LEAD_MAX_KMH);
      expect(block!.speedLimitKmh).toBeLessThan(50);
    }
    for (const blockId of depotTopo?.trackBlockIds ?? []) {
      const block = s.signaling.blocks.find((b) => b.id === blockId);
      expect(block?.speedLimitKmh).toBe(DEPOT_TRACK_MAX_KMH);
      expect(block!.speedLimitKmh).toBeLessThan(50);
    }
    // Sinyal masuk depo tidak pernah hijau ke buffer; tepat satu sinyal keluar pada sumbu leher.
    expect(computeSignalAspect(s, `sig-entry-${depotId}`)).not.toBe('green');
    const depotExitIds = s.signaling.depotTopologies[depotId]?.exitSignalIds ?? [];
    expect(depotExitIds).toHaveLength(1);
    expect(
      s.signaling.signals.some((sig) => sig.id === depotExitIds[0] && sig.governedBlockIds.length > 0),
    ).toBe(true);
    // Papan kecepatan depo 40 & 30 km/j (satu per jenis).
    const depotBoards = s.signaling.speedBoards.filter((b) => b.refId === depotId);
    expect(depotBoards.some((b) => b.anchorKind === 'depot-lead' && b.speedKmh === 40)).toBe(true);
    expect(depotBoards.some((b) => b.anchorKind === 'depot-track' && b.speedKmh === 30)).toBe(true);

    // 6) Invariant: 0 pelanggaran & seluruh INV wajib tidak muncul.
    const violations = validateState(s).violations;
    expect(violations).toEqual([]);
    for (const code of REQUIRED_INVARIANTS) {
      expect(violations.some((v) => v.code === code)).toBe(false);
    }

    // 7) Save/load roundtrip mempertahankan jumlah jalur stasiun 6 & depo 28.
    const parsed = deserializeState(serializeState(s));
    expect(parsed.ok).toBe(true);
    if (!parsed.ok) return;
    expect(parsed.schemaVersion).toBe(9);
    expect(parsed.state.stations[0]?.platformTracks).toBe(6);
    expect(parsed.state.depots[0]?.slots).toBe(28);
    expect(parsed.state.signaling.stationTopologies[stationId]?.platformBlockIds).toHaveLength(6);
    expect(parsed.state.signaling.depotTopologies[depotId]?.trackBlockIds).toHaveLength(28);
    expect(validateState(parsed.state).violations).toEqual([]);
  });

  it('save lama dengan depo 18 slot: deserialize tetap valid & bisa di-upgrade ke 28', () => {
    let s = sandboxGame();
    s = tickN(expectOk(buildDepot(s, DEPOT_COORD, 18)), 8);
    s = rebuildBlocks(s);
    const depotId = s.depots[0]!.id;
    expect(s.depots[0]?.slots).toBe(18);
    expect(s.signaling.depotTopologies[depotId]?.trackBlockIds).toHaveLength(18);

    const parsed = deserializeState(serializeState(s));
    expect(parsed.ok).toBe(true);
    if (!parsed.ok) return;
    expect(parsed.schemaVersion).toBe(9);
    expect(parsed.state.depots[0]?.slots).toBe(18);
    expect(parsed.state.signaling.depotTopologies[depotId]?.trackCount).toBe(18);
    expect(validateState(parsed.state).violations).toEqual([]);

    // Lanjutkan upgrade 18 → 28 dari state hasil load.
    let resumed = parsed.state;
    resumed = tickN(
      expectOk(
        run(
          resumed,
          cmd({
            type: 'upgradeDepot',
            depotId,
            targetTracks: 28,
            expectedCost: depotUpgradeCost(resumed.meta.difficulty, 10),
          }),
        ),
      ),
      10,
    );
    resumed = rebuildBlocks(resumed);
    expect(resumed.depots[0]?.slots).toBe(28);
    expect(resumed.signaling.depotTopologies[depotId]?.trackBlockIds).toHaveLength(28);
    expect(validateState(resumed).violations).toEqual([]);
  });
});

/** Total slot depo turunan (sama seperti snapshot.derived.totalDepotSlots). */
function signalingSlotTotal(state: GameState): number {
  return state.depots.reduce((total, depot) => (depot.status === 'removed' ? total : total + depot.slots), 0);
}
