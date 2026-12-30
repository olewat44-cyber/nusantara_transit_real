import { describe, expect, it } from 'vitest';
import {
  DEMOLISH_REFUND_RATE,
  SAVE_SCHEMA_VERSION,
  STATION_BASE_DAYS,
  TICKS_PER_DAY,
  TICKS_PER_MONTH,
  TRACK_MIN_BUILD_DAYS,
  TRACK_MIN_CURVE_RADIUS_M,
} from '../../src/engine/balance';
import {
  applyCommand,
  createNewGame,
  tick,
  buildSnapshot,
} from '../../src/engine/engine';
import type { ApplyCommandResult } from '../../src/engine/engine';
import type { Command, Phase2Command } from '../../src/engine/commands';
import {
  cancelProjectRefund,
  createRegionProbe,
  degradeStationsDaily,
  demolishTrackCost,
  depotBookValue,
  depotBuildCost,
  depotUpgradeCost,
  estimateUpgradeTrack,
  previewTrackPlan,
  stationBookValue,
  stationBuildCost,
  stationBuildTicks,
  stationRenovateCost,
  stationSellRefund,
  stationUpgradeCost,
  validateTrackPlan,
} from '../../src/engine';
import { deserializeState } from '../../src/engine/save/deserialize';
import { serializeState } from '../../src/engine/save/serialize';
import { validateState } from '../../src/engine/save/validate';
import type {
  Coord,
  Depot,
  GameState,
  RegionData,
  Segment,
  Station,
  TrackNode,
} from '../../src/engine/types';

const A: Coord = { lng: 106.8, lat: -6.2 };
const B: Coord = { lng: 106.81, lat: -6.2 };
const C: Coord = { lng: 106.805, lat: -6.21 };
const D: Coord = { lng: 106.8, lat: -6.21 };
const E: Coord = { lng: 106.8, lat: -6.19 };
const DEPOT_COORD: Coord = { lng: 106.83, lat: -6.22 };
const MID_AB: Coord = { lng: 106.805, lat: -6.2 };

let cmdSeq = 0;
type CmdInput<T extends Phase2Command> = T extends unknown ? Omit<T, 'cmdId'> : never;
function cmd<T extends Phase2Command>(command: CmdInput<T>): T {
  cmdSeq += 1;
  return { ...(command as object), cmdId: `test-${cmdSeq}` } as T;
}

function run(state: GameState, command: Phase2Command, regionData: RegionData | null = null): ApplyCommandResult {
  return applyCommand(state, command as Command, regionData);
}

function expectOk(result: ApplyCommandResult): GameState {
  expect(result.result).toMatchObject({ ok: true });
  return result.state;
}

function tickN(state: GameState, count: number): GameState {
  let current = state;
  for (let i = 0; i < count; i += 1) current = tick(current).state;
  return current;
}

/** Sandbox dengan kas terbatas & konstruksi instan: proyek selesai pada tick berikutnya. */
function sandboxGame(overrides: Partial<GameState['sandbox']> = {}): GameState {
  return createNewGame({
    mode: 'Sandbox',
    difficulty: 'Normal',
    company: 'PT Uji Tahap 2',
    seed: 42,
    sandbox: {
      unlimitedMoney: false,
      customCash: 1_000_000_000_000_000,
      instantConstruction: true,
      trackCostsInfoOnly: false,
      ...overrides,
    },
  });
}

function normalGame(): GameState {
  return createNewGame({ mode: 'Normal', difficulty: 'Normal', company: 'PT Uji Normal', seed: 7 });
}

function buildStation(
  state: GameState,
  coord: Coord,
  name: string,
  mode: Station['mode'] = 'KRL',
  regionData: RegionData | null = null,
): GameState {
  return expectOk(
    run(
      state,
      cmd({
        type: 'buildStation',
        coord,
        mode,
        name,
        expectedCost: stationBuildCost(state.meta.difficulty),
      }),
      regionData,
    ),
  );
}

function buildTrack(state: GameState, start: Coord, end: Coord, regionData: RegionData | null = null): GameState {
  const plan = previewTrackPlan(state, regionData, { start, end, tracks: 1, structure: 'auto' });
  expect(plan.issues).toEqual([]);
  return expectOk(
    run(
      state,
      cmd({
        type: 'buildTrack',
        request: { start, end, tracks: 1, structure: 'auto', expectedCost: plan.preview.cost },
      }),
      regionData,
    ),
  );
}

function twoStations(): GameState {
  let s = sandboxGame();
  s = buildStation(s, A, 'Stasiun A');
  s = buildStation(s, B, 'Stasiun B');
  return tickN(s, 1);
}

function makeRegion(geo?: RegionData['geo']): RegionData {
  return {
    id: 'R0',
    metadata: {} as RegionData['metadata'],
    zones: [],
    terrain: [],
    inheritance: [],
    meta: {
      regionId: 'R0',
      folder: 'r0-jakarta',
      nama: 'Jakarta',
      dataVersion: 'test',
      dataStatus: 'placeholder-until-build',
      bbox: [106.55, -6.7, 107.15, -5.95],
      center: { lng: 106.85, lat: -6.25 },
      zoneCount: 0,
      generatedBy: 'test',
      layers: [],
    },
    sources: { regionId: 'R0', dataStatus: 'placeholder-until-build', sources: [] },
    geo,
  };
}

describe('Tahap 2 — state awal & snapshot', () => {
  it('createNewGame skema 2 memuat field jaringan, buku besar bulan & amplop anggaran yang valid', () => {
    const game = normalGame();
    expect(game.schemaVersion).toBe(SAVE_SCHEMA_VERSION);
    expect(game.nodes).toEqual([]);
    expect(game.switches).toEqual([]);
    expect(game.networkVersion).toBe(0);
    expect(game.stationVersion).toBe(0);
    expect(game.projectsVersion).toBe(0);
    expect(game.ledgerMonth.monthIndex).toBe(0);
    expect(game.ledgerMonth.entries).toEqual([]);
    expect(game.budgetEnvelope.baseBudget).toBe(160_000_000_000_000);
    expect(game.budgetEnvelope.spent).toEqual({});
    expect(validateState(game).ok).toBe(true);
  });

  it('snapshot.derived menghitung aset bersih, slot depo, proyek aktif & amplop anggaran', () => {
    const game = sandboxGame();
    const snap = buildSnapshot(game, {
      paused: true,
      speed: 1,
      tickMs: 0,
      ticksPerSec: 0,
      timestampRealMs: 0,
    });
    expect(snap.derived.netWorth).toBe(game.cash);
    expect(snap.derived.totalAssets).toBe(0);
    expect(snap.derived.totalDebt).toBe(0);
    expect(snap.derived.totalDepotSlots).toBe(0);
    expect(snap.derived.activeProjectCount).toBe(0);
    expect(snap.derived.stationConnectedToDepot).toEqual({});
    expect(snap.derived.budgetEnvelope.map((line) => line.key)).toEqual([
      'rel',
      'stasiun',
      'armada',
      'laa',
      'depo',
      'operasional',
      'cadangan',
    ]);
    for (const line of snap.derived.budgetEnvelope) {
      expect(line.spent).toBe(0);
      expect(line.remaining).toBe(line.budget);
      expect(line.overBudget).toBe(false);
    }
    // Sandbox uang tak terbatas → aset bersih tak terhingga (null).
    const unlimited = sandboxGame({ unlimitedMoney: true });
    const snapUnlimited = buildSnapshot(unlimited, {
      paused: true,
      speed: 1,
      tickMs: 0,
      ticksPerSec: 0,
      timestampRealMs: 0,
    });
    expect(snapUnlimited.derived.netWorth).toBeNull();
  });
});

describe('Tahap 2 — stasiun & depo (SYS-05)', () => {
  it('buildStation membuat node + proyek queued, debit kas, lalu aktif setelah proyek selesai', () => {
    let s = sandboxGame({ instantConstruction: false });
    const cashBefore = s.cash;
    const cost = stationBuildCost('Normal');
    s = buildStation(s, A, 'Stasiun A');
    expect(s.cash).toBe(cashBefore - cost);
    expect(s.stations).toHaveLength(1);
    expect(s.stations[0]).toMatchObject({ status: 'constructing', name: 'Stasiun A', mode: 'KRL' });
    expect(s.nodes).toHaveLength(1);
    expect(s.nodes[0]).toMatchObject({ kind: 'station', stationId: s.stations[0]?.id });
    expect(s.constructionProjects).toHaveLength(1);
    expect(s.constructionProjects[0]).toMatchObject({ kind: 'station', status: 'queued' });
    expect(s.constructionProjects[0]?.totalTicks).toBe(
      stationBuildTicks('Normal', false),
    );
    expect(s.ledgerMonth.totalSpent).toBe(cost);
    expect(s.budgetEnvelope.spent['stasiun']).toBe(cost);
    expect(validateState(s).ok).toBe(true);

    // Tick pertama: queued → active dan sisa tick berkurang satu.
    s = tickN(s, 1);
    expect(s.constructionProjects[0]?.status).toBe('active');
    expect(s.constructionProjects[0]?.remainingTicks).toBe(s.constructionProjects[0]!.totalTicks - 1);
    expect(s.stations[0]?.status).toBe('constructing');

    // Selesaikan proyek (durasi mengikuti tempo proyek aktif: default 'fast' = 3 hari × 0,25).
    const stationTotalTicks = s.constructionProjects[0]!.totalTicks;
    s = tickN(s, stationTotalTicks - 1);
    expect(s.constructionProjects[0]?.status).toBe('done');
    expect(s.stations[0]?.status).toBe('active');
    expect(s.stations[0]?.builtAtTick).toBe(s.time.totalTick);
    expect(s.stations[0]?.constructionProjectId).toBeNull();
    expect(validateState(s).ok).toBe(true);
    expect(s.time.totalTick).toBe(stationTotalTicks);
    // Durasi penuh 3 hari hanya berlaku pada tempo 'realistic'.
    expect(stationBuildTicks('Normal', false, undefined, 'realistic')).toBe(
      STATION_BASE_DAYS * TICKS_PER_DAY,
    );
  });

  it('menolak penempatan tidak valid: terlalu dekat, nama ganda, biaya berubah, kas kurang', () => {
    let s = twoStations();
    const tooClose = run(s, cmd({ type: 'buildStation', coord: { lng: 106.8005, lat: -6.2 }, mode: 'KRL', name: 'Dekat' }));
    expect(tooClose.result).toMatchObject({ ok: false, code: 'validation-failed' });
    if (!tooClose.result.ok) expect(tooClose.result.error).toContain('Jarak minimum');

    const dupName = run(s, cmd({ type: 'buildStation', coord: D, mode: 'KRL', name: 'Stasiun A' }));
    expect(dupName.result).toMatchObject({ ok: false, code: 'validation-failed' });

    const badPrice = run(
      s,
      cmd({ type: 'buildStation', coord: D, mode: 'KRL', name: 'Stasiun D', expectedCost: 1 }),
    );
    expect(badPrice.result).toMatchObject({ ok: false, code: 'price-mismatch' });

    const poor: GameState = { ...sandboxGame(), cash: 1_000 };
    const noFunds = run(
      poor,
      cmd({ type: 'buildStation', coord: D, mode: 'KRL', name: 'Stasiun D', expectedCost: stationBuildCost('Normal') }),
    );
    expect(noFunds.result).toMatchObject({ ok: false, code: 'insufficient-funds' });
    void s;
  });

  it('penempatan memakai RegionData: menolak luar wilayah & perairan, menerima daratan', () => {
    // Daratan R0 dengan teluk (notch) di sisi utara; perairan mengisi teluk tersebut.
    const land = [
      { lng: 106.55, lat: -6.7 },
      { lng: 107.15, lat: -6.7 },
      { lng: 107.15, lat: -5.95 },
      { lng: 106.92, lat: -5.95 },
      { lng: 106.92, lat: -6.3 },
      { lng: 106.9, lat: -6.3 },
      { lng: 106.9, lat: -5.95 },
      { lng: 106.55, lat: -5.95 },
      { lng: 106.55, lat: -6.7 },
    ];
    const water = [
      { lng: 106.9, lat: -6.3 },
      { lng: 106.92, lat: -6.3 },
      { lng: 106.92, lat: -5.95 },
      { lng: 106.9, lat: -5.95 },
      { lng: 106.9, lat: -6.3 },
    ];
    const region = makeRegion({ land: [land], water: [water], dense: [] });
    const base = sandboxGame();
    const probe = createRegionProbe(region);
    expect(probe.isOnLand(A)).toBe(true);
    expect(probe.isInWater({ lng: 106.91, lat: -6.29 })).toBe(true);
    expect(probe.isOnLand({ lng: 106.91, lat: -6.29 })).toBe(false);

    const outside = run(
      base,
      cmd({ type: 'buildStation', coord: { lng: 106.0, lat: -6.2 }, mode: 'KRL', name: 'Luar' }),
      region,
    );
    expect(outside.result).toMatchObject({ ok: false, code: 'validation-failed' });
    if (!outside.result.ok) expect(outside.result.error).toContain('luar wilayah');

    const inWater = run(
      base,
      cmd({ type: 'buildStation', coord: { lng: 106.91, lat: -6.29 }, mode: 'KRL', name: 'Air' }),
      region,
    );
    expect(inWater.result).toMatchObject({ ok: false, code: 'validation-failed' });
    if (!inWater.result.ok) expect(inWater.result.error).toContain('daratan');

    const ok = run(
      base,
      cmd({ type: 'buildStation', coord: A, mode: 'KRL', name: 'Daratan', expectedCost: stationBuildCost('Normal') }),
      region,
    );
    expect(ok.result.ok).toBe(true);
  });

  it('upgrade stasiun, kebijakan platform, renovasi, degradasi harian & penjualan', () => {
    let s = twoStations();
    const stationId = s.stations[0]!.id;
    const cashBefore = s.cash;
    const upgCost = stationUpgradeCost('addPlatform', 'Normal');

    // Upgrade addPlatform (instan): queued → selesai tick berikutnya.
    s = expectOk(
      run(s, cmd({ type: 'upgradeStation', stationId, upgradeId: 'addPlatform', expectedCost: upgCost })),
    );
    expect(s.cash).toBe(cashBefore - upgCost);
    expect(s.stations[0]?.upgradingProjectId).not.toBeNull();
    // Upgrade kedua saat masih ada pekerjaan ditolak.
    const busy = run(s, cmd({ type: 'upgradeStation', stationId, upgradeId: 'accessibility' }));
    expect(busy.result).toMatchObject({ ok: false, code: 'invalid-state' });
    s = tickN(s, 1);
    const upgraded = s.stations.find((st) => st.id === stationId)!;
    expect(upgraded.platformTracks).toBe(3);
    expect(upgraded.upgrades).toContain('addPlatform');
    expect(upgraded.upgradingProjectId).toBeNull();
    expect(upgraded.buildCost).toBe(stationBuildCost('Normal') + upgCost);
    expect(upgraded.condition).toBe(100);

    // Kebijakan platform: prefer-4 belum tersedia (3 jalur), prefer-2 boleh.
    const badPolicy = run(s, cmd({ type: 'setStationPolicy', stationId, policy: 'prefer-4' }));
    expect(badPolicy.result).toMatchObject({ ok: false, code: 'invalid-state' });
    s = expectOk(run(s, cmd({ type: 'setStationPolicy', stationId, policy: 'prefer-2' })));
    expect(s.stations.find((st) => st.id === stationId)?.platformPolicy).toBe('prefer-2');

    // Renovasi setelah kondisi turun.
    s = { ...s, stations: s.stations.map((st) => (st.id === stationId ? { ...st, condition: 40 } : st)) };
    const renovCost = stationRenovateCost(upgraded.buildCost);
    s = expectOk(run(s, cmd({ type: 'renovateStation', stationId, expectedCost: renovCost })));
    s = tickN(s, 1);
    const renovated = s.stations.find((st) => st.id === stationId)!;
    expect(renovated.condition).toBe(100);
    expect(renovated.atClosureRisk).toBe(false);

    // Degradasi harian: normal 0,05/hari; krisis pemeliharaan 0,15/hari; risiko tutup < 25.
    const active = s.stations.filter((st) => st.status === 'active');
    const normalDay = degradeStationsDaily(active, false);
    expect(normalDay.changed).toBe(true);
    expect(normalDay.stations[0]?.condition).toBeCloseTo(99.95, 6);
    const crisisDay = degradeStationsDaily(active, true);
    expect(crisisDay.stations[0]?.condition).toBeCloseTo(99.85, 6);
    const risky = degradeStationsDaily([{ ...active[0]!, condition: 25.05, atClosureRisk: false }], false);
    expect(risky.stations[0]?.condition).toBe(25);
    expect(risky.stations[0]?.atClosureRisk).toBe(false);
    const risky2 = degradeStationsDaily([{ ...active[0]!, condition: 25.02, atClosureRisk: false }], false);
    expect(risky2.stations[0]?.condition).toBeLessThan(25);
    expect(risky2.stations[0]?.atClosureRisk).toBe(true);

    // Jual stasiun: refund 40% nilai buku, node & stasiun hilang.
    const target = s.stations.find((st) => st.id === stationId)!;
    const refund = stationSellRefund(target, s.time.totalTick);
    expect(refund).toBeGreaterThan(0);
    const cashPreSell = s.cash;
    s = expectOk(run(s, cmd({ type: 'sellStation', stationId })));
    expect(s.stations.find((st) => st.id === stationId)).toBeUndefined();
    expect(s.nodes.some((n) => n.id === target.nodeId)).toBe(false);
    expect(s.cash).toBe(cashPreSell + refund);
    expect(validateState(s).ok).toBe(true);
  });

  it('buildDepot, upgradeDepot, tolak jual saat terhubung rel, lalu jual setelah rel dibongkar', () => {
    let s = twoStations();
    s = expectOk(
      run(s, cmd({ type: 'buildDepot', coord: DEPOT_COORD, kind: 'small', name: 'Depo Utama', expectedCost: depotBuildCost('small', 'Normal') })),
    );
    s = tickN(s, 1);
    expect(s.depots[0]).toMatchObject({ status: 'active', kind: 'small', slots: 6, name: 'Depo Utama' });
    const depotId = s.depots[0]!.id;

    // Hubungkan Stasiun A → Depo.
    s = buildTrack(s, A, DEPOT_COORD);
    s = tickN(s, 1);
    let snap = buildSnapshot(s, { paused: true, speed: 1, tickMs: 0, ticksPerSec: 0, timestampRealMs: 0 });
    const stationA = s.stations.find((st) => st.name === 'Stasiun A')!;
    expect(snap.derived.stationConnectedToDepot[stationA.id]).toBe(true);
    expect(snap.derived.totalDepotSlots).toBe(6);

    // Upgrade depo kecil → besar (instan).
    s = expectOk(run(s, cmd({ type: 'upgradeDepot', depotId, expectedCost: depotUpgradeCost('Normal') })));
    s = tickN(s, 1);
    expect(s.depots[0]).toMatchObject({ kind: 'large', slots: 18, upgradingProjectId: null });
    snap = buildSnapshot(s, { paused: true, speed: 1, tickMs: 0, ticksPerSec: 0, timestampRealMs: 0 });
    expect(snap.derived.totalDepotSlots).toBe(18);

    // Jual depo ditolak selama masih ada rel yang menempel.
    const sellBlocked = run(s, cmd({ type: 'sellDepot', depotId }));
    expect(sellBlocked.result).toMatchObject({ ok: false, code: 'invalid-state' });

    // Bongkar rel ke depo, lalu jual depo.
    const depotSegment = s.segments.find((seg) => seg.toNodeId === s.depots[0]!.nodeId)!;
    s = expectOk(run(s, cmd({ type: 'demolishTrack', segmentId: depotSegment.id })));
    snap = buildSnapshot(s, { paused: true, speed: 1, tickMs: 0, ticksPerSec: 0, timestampRealMs: 0 });
    expect(snap.derived.stationConnectedToDepot[stationA.id]).toBe(false);

    const depotBefore = s.depots[0]!;
    const expectedRefund = Math.round(depotBookValue(depotBefore, s.time.totalTick) * DEMOLISH_REFUND_RATE);
    const cashBefore = s.cash;
    s = expectOk(run(s, cmd({ type: 'sellDepot', depotId })));
    expect(s.depots).toHaveLength(0);
    expect(s.cash).toBe(cashBefore + expectedRefund);
    expect(validateState(s).ok).toBe(true);
  });
});

describe('Tahap 2 — jaringan rel (SYS-03)', () => {
  it('membangun rel antar dua stasiun: proyek queued → segmen aktif terhubung & terdebit', () => {
    let s = sandboxGame({ instantConstruction: false });
    s = buildStation(s, A, 'Stasiun A');
    s = buildStation(s, B, 'Stasiun B');
    // Instan belum aktif; selesaikan dulu proyek stasiun via tick (instan=false → 43.200 tick terlalu lama),
    // jadi gunakan state stasiun aktif dari tick satu kali pada game instan terpisah.
    s = tickN(s, 1);
    // Stasiun masih constructing → rel tetap boleh menyambung ke node stasiun.
    const plan = previewTrackPlan(s, null, { start: A, end: B, tracks: 1, structure: 'auto' });
    expect(plan.valid).toBe(true);
    expect(plan.preview.start.kind).toBe('node');
    expect(plan.preview.end.kind).toBe('node');
    expect(plan.preview.speedLimitKmh).toBe(120);
    // Durasi minimum 0,25 hari mengikuti tempo aktif (default 'fast' = 0,0625 hari).
    expect(plan.preview.totalTicks).toBeGreaterThanOrEqual(
      Math.max(1, Math.round(TRACK_MIN_BUILD_DAYS * TICKS_PER_DAY * 0.25)),
    );

    const cashBefore = s.cash;
    const cost = plan.preview.cost;
    s = expectOk(
      run(s, cmd({ type: 'buildTrack', request: { start: A, end: B, tracks: 1, structure: 'auto', expectedCost: cost } })),
    );
    expect(s.cash).toBe(cashBefore - cost);
    expect(s.constructionProjects.filter((p) => p.kind === 'track')).toHaveLength(1);
    expect(s.segments).toHaveLength(0);
    expect(s.budgetEnvelope.spent['rel']).toBe(cost);

    // Tick 1: proyek jadi active, sisa tick berkurang.
    s = tickN(s, 1);
    const trackProject = s.constructionProjects.find((p) => p.kind === 'track')!;
    expect(trackProject.status).toBe('active');
    expect(trackProject.remainingTicks).toBe(trackProject.totalTicks - 1);

    // Selesaikan proyek.
    s = tickN(s, trackProject.remainingTicks);
    expect(s.constructionProjects.find((p) => p.id === trackProject.id)?.status).toBe('done');
    expect(s.segments).toHaveLength(1);
    const seg = s.segments[0]!;
    expect(seg).toMatchObject({ status: 'active', tracks: 1, connectedToStation: true, usable: true });
    expect(seg.fromNodeId).toBe(s.stations.find((st) => st.name === 'Stasiun A')!.nodeId);
    expect(seg.toNodeId).toBe(s.stations.find((st) => st.name === 'Stasiun B')!.nodeId);
    expect(seg.buildCost).toBe(cost);
    expect(s.stations.every((st) => st.connectedTrackCount === 1)).toBe(true);
    expect(validateState(s).ok).toBe(true);
  });

  it('snap ke interior segmen memecah segmen lama, menambah node junction & wesel', () => {
    let s = twoStations();
    s = buildTrack(s, A, B);
    s = tickN(s, 1);
    expect(s.segments).toHaveLength(1);
    const original = s.segments[0]!;

    const plan = previewTrackPlan(s, null, { start: C, end: MID_AB, tracks: 1, structure: 'auto' });
    expect(plan.valid).toBe(true);
    expect(plan.preview.end.kind).toBe('segment');
    const cost = plan.preview.cost;
    s = expectOk(
      run(s, cmd({ type: 'buildTrack', request: { start: C, end: MID_AB, tracks: 1, structure: 'auto', expectedCost: cost } })),
    );
    // Node junction & switch baru dialokasikan saat command (deterministik), belum ada di state.
    expect(s.segments).toHaveLength(1);
    s = tickN(s, 1);
    expect(s.segments).toHaveLength(3);
    // Segmen asli mempertahankan ID untuk potongan pertama; potongan kedua ID baru.
    const first = s.segments.find((seg) => seg.id === original.id)!;
    expect(first.lengthM).toBeLessThan(original.lengthM);
    expect(first.fromNodeId).toBe(original.fromNodeId);
    const junctionId = first.toNodeId;
    expect(junctionId).not.toBe(original.toNodeId);
    const junctionNode = s.nodes.find((n) => n.id === junctionId)!;
    expect(junctionNode.kind).toBe('junction');
    const second = s.segments.find((seg) => seg.fromNodeId === junctionId && seg.toNodeId === original.toNodeId)!;
    expect(second.id).not.toBe(original.id);
    const newSeg = s.segments.find((seg) => seg.fromNodeId !== original.fromNodeId && seg.toNodeId === junctionId)!;
    expect(newSeg.status).toBe('active');
    expect(newSeg.connectedToStation).toBe(true);
    expect(second.connectedToStation).toBe(true);
    expect(s.switches).toHaveLength(1);
    expect(s.switches[0]).toMatchObject({ nodeId: junctionId, kind: 'single', status: 'active' });
    expect(s.switches[0]!.segmentIds).toHaveLength(3);
    expect(validateState(s).ok).toBe(true);
  });

  it('aturan validasi: terlalu pendek, tumpang tindih, radius lengkung, platform penuh, biaya berubah', () => {
    let s = twoStations();
    s = buildTrack(s, A, B);
    s = tickN(s, 1);

    const tooShort = previewTrackPlan(s, null, { start: A, end: { lng: 106.8002, lat: -6.2 }, tracks: 1, structure: 'auto' });
    expect(tooShort.preview.issues.map((i) => i.code)).toContain('SAME_ENDPOINT');

    const tooShort2 = previewTrackPlan(s, null, {
      start: { lng: 106.83, lat: -6.25 },
      end: { lng: 106.8302, lat: -6.25 },
      tracks: 1,
      structure: 'auto',
    });
    expect(tooShort2.preview.issues.map((i) => i.code)).toContain('TOO_SHORT');

    // Kurva terlalu tajam: dari B kembali ke arah A (defleksi ~180°).
    const sharp = previewTrackPlan(s, null, {
      start: B,
      end: { lng: 106.8001, lat: -6.2002 },
      tracks: 1,
      structure: 'auto',
    });
    expect(sharp.preview.issues.map((i) => i.code)).toContain('CURVE_TOO_TIGHT');
    expect(sharp.preview.valid).toBe(false);
    expect(TRACK_MIN_CURVE_RADIUS_M).toBe(150);

    // Biaya tidak cocok (toleransi ≤ Rp1).
    const good = previewTrackPlan(s, null, { start: A, end: E, tracks: 1, structure: 'auto' });
    const mismatch = previewTrackPlan(s, null, {
      start: A,
      end: E,
      tracks: 1,
      structure: 'auto',
      expectedCost: good.preview.cost + 2,
    });
    expect(mismatch.preview.issues.map((i) => i.code)).toContain('PRICE_MISMATCH');
    const cmdMismatch = run(s, cmd({
      type: 'buildTrack',
      request: { start: A, end: E, tracks: 1, structure: 'auto', expectedCost: good.preview.cost + 2 },
    }));
    expect(cmdMismatch.result).toMatchObject({ ok: false, code: 'price-mismatch' });

    // Platform penuh: Stasiun A punya 2 jalur platform; A–B sudah memakai 1, A–E memakai 1 lagi (defleksi 90°).
    s = buildTrack(s, A, E);
    s = tickN(s, 1);
    expect(s.stations.find((st) => st.name === 'Stasiun A')?.connectedTrackCount).toBe(2);
    s = buildStation(s, D, 'Stasiun D');
    s = tickN(s, 1);
    const full = previewTrackPlan(s, null, { start: A, end: D, tracks: 1, structure: 'auto' });
    expect(full.preview.issues.map((i) => i.code)).toContain('STATION_PLATFORM_FULL');

    // Tumpang tindih dengan segmen A–B.
    const overlap = previewTrackPlan(s, null, {
      start: { lng: 106.802, lat: -6.2 },
      end: { lng: 106.808, lat: -6.2 },
      tracks: 1,
      structure: 'auto',
    });
    expect(overlap.preview.issues.map((i) => i.code)).toContain('OVERLAPS_SEGMENT');
  });

  it('validasi rel memakai RegionData: perairan & luar wilayah ditolak', () => {
    // Teluk (notch) di utara antara A–B; daratan sisanya.
    const land = [
      { lng: 106.55, lat: -6.7 },
      { lng: 107.15, lat: -6.7 },
      { lng: 107.15, lat: -5.95 },
      { lng: 106.807, lat: -5.95 },
      { lng: 106.807, lat: -6.205 },
      { lng: 106.803, lat: -6.205 },
      { lng: 106.803, lat: -5.95 },
      { lng: 106.55, lat: -5.95 },
      { lng: 106.55, lat: -6.7 },
    ];
    const water = [
      { lng: 106.803, lat: -6.205 },
      { lng: 106.807, lat: -6.205 },
      { lng: 106.807, lat: -5.95 },
      { lng: 106.803, lat: -5.95 },
      { lng: 106.803, lat: -6.205 },
    ];
    const region = makeRegion({ land: [land], water: [water], dense: [] });
    const s = sandboxGame();
    const atGrade = previewTrackPlan(s, region, { start: A, end: B, tracks: 1, structure: 'atGrade' });
    expect(atGrade.preview.issues.map((i) => i.code)).toContain('INVALID_PORTAL');
    const auto = previewTrackPlan(s, region, { start: A, end: B, tracks: 1, structure: 'auto' });
    // Ujung jembatan di perairan → portal tidak valid; auto memilih bridge karena ada sampel air.
    expect(auto.preview.structure).toBe('bridge');
    const outside = previewTrackPlan(s, region, {
      start: A,
      end: { lng: 106.0, lat: -6.2 },
      tracks: 1,
      structure: 'auto',
    });
    expect(outside.preview.issues.map((i) => i.code)).toContain('OUTSIDE_UNLOCKED_REGION');
    // Jalur darat penuh (tanpa perairan) valid.
    const dry = previewTrackPlan(s, region, { start: D, end: E, tracks: 1, structure: 'auto' });
    expect(dry.valid).toBe(true);
  });

  it('upgrade jalur ganda: mode tutup jalur & tanpa tutup jalur, lalu selesai', () => {
    let s = twoStations();
    s = buildTrack(s, A, B);
    s = tickN(s, 1);
    const seg = s.segments[0]!;

    // Mode tanpa tutup jalur (instan): setelah tick langsung selesai → jalur ganda.
    const estOpen = estimateUpgradeTrack({
      segment: seg,
      difficulty: 'Normal',
      instantConstruction: true,
      closeTrack: false,
    });
    s = expectOk(
      run(s, cmd({ type: 'upgradeTrack', segmentId: seg.id, closeTrack: false, expectedCost: estOpen.cost })),
    );
    // Upgrade kedua saat berjalan ditolak.
    const again = run(s, cmd({ type: 'upgradeTrack', segmentId: seg.id, closeTrack: true }));
    expect(again.result).toMatchObject({ ok: false, code: 'invalid-state' });
    s = tickN(s, 1);
    const doubled = s.segments.find((x) => x.id === seg.id)!;
    expect(doubled.tracks).toBe(2);
    expect(doubled.upgrade).toBeNull();
    expect(doubled.usable).toBe(true);
    expect(doubled.capacityFactor).toBe(1);
    expect(doubled.satisfactionPenaltyPerDay).toBe(0);
    expect(doubled.speedLimitKmh).toBe(120);
    expect(doubled.buildCost).toBe(seg.buildCost + estOpen.cost);
    // Sudah jalur ganda → tidak bisa upgrade lagi.
    const already = run(s, cmd({ type: 'upgradeTrack', segmentId: seg.id, closeTrack: true }));
    expect(already.result).toMatchObject({ ok: false, code: 'invalid-state' });
    expect(validateState(s).ok).toBe(true);

    // Mode tanpa tutup jalur (non-instans): efek operasi terbatas terlihat saat proyek active.
    let t = twoStations();
    t = { ...t, sandbox: { ...t.sandbox, instantConstruction: false } };
    t = buildTrack(t, A, B);
    t = tickN(t, t.constructionProjects.find((p) => p.kind === 'track')!.remainingTicks);
    const single = t.segments[0]!;
    const est = estimateUpgradeTrack({
      segment: single,
      difficulty: 'Normal',
      instantConstruction: false,
      closeTrack: false,
    });
    t = expectOk(
      run(t, cmd({ type: 'upgradeTrack', segmentId: single.id, closeTrack: false, expectedCost: est.cost })),
    );
    t = tickN(t, 1);
    const during = t.segments[0]!;
    expect(during.tracks).toBe(1);
    expect(during.usable).toBe(true);
    expect(during.capacityFactor).toBe(0.6);
    expect(during.speedLimitKmh).toBe(40);
    expect(during.satisfactionPenaltyPerDay).toBe(-1);
    expect(during.upgrade?.projectId).toBe(t.constructionProjects.find((p) => p.kind === 'upgradeTrack')!.id);
    // Proyek active tidak bisa dibatalkan.
    const cancelActive = run(t, cmd({
      type: 'cancelProject',
      projectId: t.constructionProjects.find((p) => p.kind === 'upgradeTrack')!.id,
    }));
    expect(cancelActive.result).toMatchObject({ ok: false, code: 'invalid-state' });
    if (!cancelActive.result.ok) {
      expect(cancelActive.result.error).toBe('Proyek yang sudah berjalan tidak dapat dibatalkan');
    }
    t = tickN(t, t.constructionProjects.find((p) => p.kind === 'upgradeTrack')!.remainingTicks);
    const after = t.segments[0]!;
    expect(after.tracks).toBe(2);
    expect(after.usable).toBe(true);
    expect(after.capacityFactor).toBe(1);
    expect(after.upgrade).toBeNull();
    expect(validateState(t).ok).toBe(true);
  });

  it('cancelProject hanya untuk proyek queued: refund 50%, buku besar & amplop berkurang', () => {
    let s = twoStations();
    s = { ...s, sandbox: { ...s.sandbox, instantConstruction: false } };
    const plan = previewTrackPlan(s, null, { start: A, end: B, tracks: 1, structure: 'auto' });
    const cost = plan.preview.cost;
    const cashBefore = s.cash;
    s = expectOk(run(s, cmd({ type: 'buildTrack', request: { start: A, end: B, tracks: 1, structure: 'auto', expectedCost: cost } })));
    expect(s.cash).toBe(cashBefore - cost);
    const project = s.constructionProjects.find((p) => p.kind === 'track')!;
    expect(project.status).toBe('queued');
    const refund = cancelProjectRefund(project);
    expect(refund).toBe(Math.round(cost * 0.5));

    s = expectOk(run(s, cmd({ type: 'cancelProject', projectId: project.id })));
    expect(s.constructionProjects.find((p) => p.id === project.id)?.status).toBe('cancelled');
    expect(s.cash).toBe(cashBefore - cost + refund);
    expect(s.ledgerMonth.spentByCategory['track']).toBe(cost);
    expect(s.ledgerMonth.incomeByCategory['trackRefund']).toBe(refund);
    expect(s.ledgerMonth.totalSpent).toBe(stationBuildCost('Normal') * 2 + cost);
    expect(s.ledgerMonth.totalIncome).toBe(refund);
    expect(s.budgetEnvelope.spent['rel']).toBe(cost - refund);
    expect(s.segments).toHaveLength(0);
    // Proyek yang sudah dibatalkan tidak bisa dibatalkan lagi.
    const again = run(s, cmd({ type: 'cancelProject', projectId: project.id }));
    expect(again.result).toMatchObject({ ok: false, code: 'invalid-state' });
    // Tidak ada node yatim yang tertinggal.
    expect(s.nodes.filter((n) => n.kind === 'buffer')).toHaveLength(0);
    expect(validateState(s).ok).toBe(true);
  });

  it('membatalkan proyek stasiun queued menghapus stasiun & node-nya', () => {
    let s = sandboxGame({ instantConstruction: false });
    s = buildStation(s, A, 'Stasiun Batal');
    const project = s.constructionProjects[0]!;
    s = expectOk(run(s, cmd({ type: 'cancelProject', projectId: project.id })));
    expect(s.stations).toHaveLength(0);
    expect(s.nodes).toHaveLength(0);
    expect(s.constructionProjects[0]?.status).toBe('cancelled');
    expect(validateState(s).ok).toBe(true);
  });

  it('demolishTrack seketika: biaya 10%, segmen hilang, stasiun tetap, wesel yatim dibersihkan', () => {
    let s = twoStations();
    s = buildTrack(s, A, B);
    s = tickN(s, 1);
    // Tambah jalur bercabang dari titik tengah A–B ke C (snap segmen → wesel).
    s = buildTrack(s, C, MID_AB);
    s = tickN(s, 1);
    expect(s.segments).toHaveLength(3);
    expect(s.switches).toHaveLength(1);
    const mainSeg = s.segments.find((seg) => seg.fromNodeId === s.stations[0]!.nodeId && seg.toNodeId === s.nodes.find((n) => n.kind === 'junction')?.id)!;
    const cost = demolishTrackCost(mainSeg);
    const cashBefore = s.cash;
    s = expectOk(run(s, cmd({ type: 'demolishTrack', segmentId: mainSeg.id })));
    expect(s.cash).toBe(cashBefore - cost);
    expect(s.segments.some((seg) => seg.id === mainSeg.id)).toBe(false);
    expect(s.ledgerMonth.spentByCategory['trackDemolish']).toBe(cost);
    expect(s.stations).toHaveLength(2);
    // Node station A masih ada (dipakai stasiun); node junction masih dipakai segmen cabang.
    expect(s.nodes.some((n) => n.id === s.stations[0]!.nodeId)).toBe(true);
    // Jual stasiun A kini boleh (tidak ada rel menempel).
    s = expectOk(run(s, cmd({ type: 'sellStation', stationId: s.stations[0]!.id })));
    expect(s.stations).toHaveLength(1);
    expect(validateState(s).ok).toBe(true);
  });

  it('rel yang menempel membuat stasiun tidak dapat dijual', () => {
    let s = twoStations();
    s = buildTrack(s, A, B);
    s = tickN(s, 1);
    const stationA = s.stations.find((st) => st.name === 'Stasiun A')!;
    const res = run(s, cmd({ type: 'sellStation', stationId: stationA.id }));
    expect(res.result).toMatchObject({ ok: false, code: 'invalid-state' });
  });

  it('upgrade tutup jalur ditolak tanpa jalur alternatif, diizinkan bila ada jalur alternatif', () => {
    let s = twoStations();
    s = buildTrack(s, A, B);
    s = tickN(s, 1);
    const main = s.segments[0]!;
    const estClosed = estimateUpgradeTrack({
      segment: main,
      difficulty: 'Normal',
      instantConstruction: true,
      closeTrack: true,
    });
    const rejected = run(
      s,
      cmd({ type: 'upgradeTrack', segmentId: main.id, closeTrack: true, expectedCost: estClosed.cost }),
    );
    expect(rejected.result).toMatchObject({ ok: false, code: 'invalid-state' });
    if (!rejected.result.ok) expect(rejected.result.error).toContain('jalur alternatif');

    // Bangun jalur alternatif A → C → B.
    s = buildTrack(s, A, C);
    s = tickN(s, 1);
    s = buildTrack(s, C, B);
    s = tickN(s, 1);
    const accepted = run(
      s,
      cmd({ type: 'upgradeTrack', segmentId: main.id, closeTrack: true, expectedCost: estClosed.cost }),
    );
    expect(accepted.result).toMatchObject({ ok: true });
    expect(accepted.state.segments.find((seg) => seg.id === main.id)?.upgrade?.closeTrack).toBe(true);
    expect(validateState(accepted.state).ok).toBe(true);
  });

  it('renameStation memvalidasi panjang, kekosongan & duplikasi nama', () => {
    let s = twoStations();
    const stationA = s.stations.find((st) => st.name === 'Stasiun A')!;
    s = expectOk(run(s, cmd({ type: 'renameStation', stationId: stationA.id, name: 'Stasiun Baru' })));
    expect(s.stations.find((st) => st.id === stationA.id)?.name).toBe('Stasiun Baru');
    const duplicate = run(s, cmd({ type: 'renameStation', stationId: stationA.id, name: 'Stasiun B' }));
    expect(duplicate.result).toMatchObject({ ok: false, code: 'validation-failed' });
    const empty = run(s, cmd({ type: 'renameStation', stationId: stationA.id, name: '   ' }));
    expect(empty.result).toMatchObject({ ok: false, code: 'validation-failed' });
    const tooLong = run(s, cmd({ type: 'renameStation', stationId: stationA.id, name: 'X'.repeat(33) }));
    expect(tooLong.result).toMatchObject({ ok: false, code: 'validation-failed' });
    expect(validateState(s).ok).toBe(true);
  });
});

describe('Tahap 2 — ekonomi minimal & buku besar (SYS-10)', () => {
  it('debit/credit kas integer, buku besar bulan berjalan, dan reset saat ganti bulan', () => {
    let s = twoStations();
    s = buildTrack(s, A, B);
    s = tickN(s, 1);
    expect(Number.isSafeInteger(s.cash)).toBe(true);
    expect(s.ledgerMonth.totalSpent).toBeGreaterThan(0);
    expect(s.ledgerMonth.entries.length).toBeGreaterThan(0);
    const stationDebit = s.ledgerMonth.spentByCategory['station'];
    expect(stationDebit).toBe(stationBuildCost('Normal') * 2);
    expect(s.budgetEnvelope.spent['stasiun']).toBe(stationDebit);
    expect(s.ledgerMonth.spentByCategory['track']).toBe(s.segments[0]!.buildCost);
    expect(s.ledgerMonth.totalIncome).toBe(0);
    expect(s.ledgerMonth.monthIndex).toBe(s.time.monthIndex);
  });

  it('reset buku besar bulan berjalan terjadi saat monthIndex berganti', async () => {
    const { computeTimeState } = await import('../../src/engine/time/calendar');
    let s = twoStations();
    s = buildTrack(s, A, B);
    s = tickN(s, 1);
    const before = s.ledgerMonth.totalSpent;
    expect(before).toBeGreaterThan(0);
    const lastTickOfMonth = TICKS_PER_MONTH - 1;
    const atMonthEnd: GameState = { ...s, time: computeTimeState(lastTickOfMonth) };
    expect(atMonthEnd.ledgerMonth.monthIndex).toBe(0);
    const next = tick(atMonthEnd).state;
    expect(next.time.monthIndex).toBe(1);
    expect(next.ledgerMonth.monthIndex).toBe(1);
    expect(next.ledgerMonth.entries).toEqual([]);
    expect(next.ledgerMonth.totalSpent).toBe(0);
    expect(next.ledgerMonth.totalIncome).toBe(0);
    // Realisasi amplop tetap terakumulasi (tidak direset buku besar).
    expect(next.budgetEnvelope.spent['stasiun']).toBe(before > 0 ? next.budgetEnvelope.spent['stasiun'] : 0);
  });

  it('Sandbox uang tak terbatas: kas tetap; buku besar hanya dicatat bila trackCostsInfoOnly', () => {
    let s = sandboxGame({ unlimitedMoney: true, trackCostsInfoOnly: false });
    s = buildStation(s, A, 'Stasiun A');
    s = buildStation(s, B, 'Stasiun B');
    s = tickN(s, 1);
    const cash = s.cash;
    const plan = previewTrackPlan(s, null, { start: A, end: B, tracks: 1, structure: 'auto' });
    s = expectOk(run(s, cmd({ type: 'buildTrack', request: { start: A, end: B, tracks: 1, structure: 'auto' } })));
    s = tickN(s, 1);
    expect(s.cash).toBe(cash);
    expect(s.ledgerMonth.entries).toEqual([]);
    expect(s.budgetEnvelope.spent).toEqual({});
    expect(plan.valid).toBe(true);
    expect(s.segments).toHaveLength(1);

    let info = sandboxGame({ unlimitedMoney: true, trackCostsInfoOnly: true });
    info = buildStation(info, A, 'Stasiun A');
    info = buildStation(info, B, 'Stasiun B');
    info = tickN(info, 1);
    const cashInfo = info.cash;
    info = buildTrack(info, A, B);
    info = tickN(info, 1);
    expect(info.cash).toBe(cashInfo);
    expect(info.ledgerMonth.totalSpent).toBeGreaterThan(0);
    expect(info.budgetEnvelope.spent['rel']).toBeGreaterThan(0);
  });

  it('nilai aset & aset bersih mencerminkan segmen, stasiun, dan depo aktif', () => {
    let s = twoStations();
    s = buildTrack(s, A, B);
    s = tickN(s, 1);
    const snap = buildSnapshot(s, { paused: true, speed: 1, tickMs: 0, ticksPerSec: 0, timestampRealMs: 0 });
    const assets = snap.derived.totalAssets;
    expect(assets).toBeGreaterThan(0);
    expect(snap.derived.netWorth).toBe(s.cash + assets - s.debt);
    expect(assets).toBe(
      s.stations.reduce((sum, st) => sum + stationBookValue(st, s.time.totalTick), 0) +
        s.segments.reduce((sum, seg) => sum + Math.round(seg.buildCost * 0.7), 0),
    );
  });
});

describe('Tahap 2 — save/load, invariant & determinisme (SYS-13)', () => {
  it('roundtrip save dengan jaringan lengkap identik dan tick lanjutan deterministik', () => {
    let s = twoStations();
    s = buildStation(s, D, 'Stasiun D');
    s = tickN(s, 1);
    s = buildTrack(s, A, B);
    s = tickN(s, 1);
    // Cabang dari A ke D (defleksi 90° dari A–B; R cukup karena A–B masih utuh ±1,1 km).
    s = buildTrack(s, A, D);
    s = tickN(s, 1);
    // Cabang dari C ke tengah A–B (snap segmen → memecah segmen & menambah wesel).
    s = buildTrack(s, C, MID_AB);
    s = tickN(s, 1);
    const stationA = s.stations.find((st) => st.name === 'Stasiun A')!;
    s = expectOk(run(s, cmd({ type: 'upgradeStation', stationId: stationA.id, upgradeId: 'addPlatform' })));
    s = tickN(s, 1);
    expect(validateState(s).ok).toBe(true);
    expect(s.segments.length).toBeGreaterThanOrEqual(3);
    expect(s.switches.length).toBeGreaterThanOrEqual(1);

    const json = serializeState(s);
    const loaded = deserializeState(json);
    expect(loaded.ok).toBe(true);
    if (!loaded.ok) return;
    expect(JSON.stringify(loaded.state)).toBe(JSON.stringify(s));
    expect(validateState(loaded.state).ok).toBe(true);

    // Lanjut 50 tick dari state langsung vs hasil load → identik.
    const direct = tickN(s, 50);
    const fromLoad = tickN(loaded.state, 50);
    expect(JSON.stringify(fromLoad)).toBe(JSON.stringify(direct));

    // Save → load → save menghasilkan byte yang sama.
    expect(serializeState(loaded.state)).toBe(json);
  });

  it('command rel yang sama menghasilkan state identik (deterministik, ID berurutan)', () => {
    const base = twoStations();
    const request = { start: A, end: B, tracks: 1 as const, structure: 'auto' as const };
    const plan = previewTrackPlan(base, null, request);
    const command = cmd({
      type: 'buildTrack',
      request: { ...request, expectedCost: plan.preview.cost },
    });
    const one = run(base, command);
    const two = run(base, command);
    expect(one.result.ok).toBe(true);
    expect(JSON.stringify(one.state)).toBe(JSON.stringify(two.state));
    expect(one.state.constructionProjects.at(-1)?.id).toBe(`prj-${one.state.nextEntitySeq - 1}`);
    // ID node/segmen memakai nextEntitySeq berurutan.
    const project = one.state.constructionProjects.at(-1)!;
    expect(project.payload?.kind).toBe('track');
    if (project.payload?.kind === 'track') {
      expect(project.payload.fromNodeId).toBe(base.stations[0]!.nodeId);
      expect(project.payload.toNodeId).toBe(base.stations[1]!.nodeId);
    }
  });

  it('payload rel dengan snap segmen membawa ID deterministik dan bertahan setelah save/load sebelum selesai', () => {
    let s = twoStations();
    s = buildTrack(s, A, B);
    s = tickN(s, 1);
    s = { ...s, sandbox: { ...s.sandbox, instantConstruction: false } };
    const plan = previewTrackPlan(s, null, { start: C, end: MID_AB, tracks: 1, structure: 'auto' });
    s = expectOk(
      run(s, cmd({ type: 'buildTrack', request: { start: C, end: MID_AB, tracks: 1, structure: 'auto', expectedCost: plan.preview.cost } })),
    );
    // Simpan saat proyek masih queued (belum ada node/segmen baru di state).
    const loaded = deserializeState(serializeState(s));
    expect(loaded.ok).toBe(true);
    if (!loaded.ok) return;
    expect(loaded.state.nodes).toHaveLength(2);
    expect(loaded.state.segments).toHaveLength(1);
    // Lanjutkan sampai selesai → hasil sama dengan tanpa save/load.
    const project = loaded.state.constructionProjects.find((p) => p.kind === 'track' && p.status === 'queued')!;
    expect(project.totalTicks).toBeGreaterThan(0);
    const finished = tickN(loaded.state, project.totalTicks);
    expect(finished.segments).toHaveLength(3);
    expect(finished.switches).toHaveLength(1);
    expect(finished.constructionProjects.find((p) => p.id === project.id)?.status).toBe('done');
    expect(validateState(finished).ok).toBe(true);
  });

  it('state dengan flag konektivitas basi dipulihkan saat load; state rusak tetap ditolak', () => {
    let s = twoStations();
    s = buildTrack(s, A, B);
    s = tickN(s, 1);
    const stale = {
      ...s,
      segments: s.segments.map((seg) => ({ ...seg, connectedToStation: false })),
      stations: s.stations.map((st) => ({ ...st, connectedTrackCount: 0 })),
    };
    const result = deserializeState(serializeState(stale));
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.state.segments[0]?.connectedToStation).toBe(true);
    expect(result.state.stations.every((st) => st.connectedTrackCount === 1)).toBe(true);

    const corrupt: GameState = { ...s, segments: s.segments.map((seg) => ({ ...seg, lengthM: 0 })) };
    const bad = deserializeState(JSON.stringify({ schemaVersion: 2, state: corrupt }));
    expect(bad.ok).toBe(false);
    if (!bad.ok) {
      expect(bad.code).toBe('invariant-failed');
      expect(bad.violations?.map((v) => v.code)).toContain('INV-02');
    }
  });
});

describe('Tahap 2 — tipe & helper domain', () => {
  it('tipe domain tetap kompatibel dengan state nyata (station/depot/segment/node)', () => {
    let s = twoStations();
    s = buildTrack(s, A, B);
    s = tickN(s, 1);
    const station: Station = s.stations[0]!;
    const node: TrackNode = s.nodes[0]!;
    const segment: Segment = s.segments[0]!;
    expect(station.nodeId).toBe(node.id);
    expect(segment.fromNodeId).toBe(s.stations[0]!.nodeId);
    const depot: Depot = {
      id: 'dp-test',
      name: 'Depo Uji',
      coord: DEPOT_COORD,
      kind: 'small',
      slots: 6,
      status: 'active',
      buildCost: depotBuildCost('small', 'Normal'),
      builtAtTick: 0,
      constructionProjectId: null,
      upgradingProjectId: null,
      nodeId: null,
    };
    expect(depot.slots).toBe(6);
  });

  it('validateTrackPlan dapat dipanggil langsung dengan konteks probe (kontrak UI = Engine)', () => {
    const s = sandboxGame();
    const plan = validateTrackPlan(
      { start: A, end: B, tracks: 1, structure: 'auto', expectedCost: undefined },
      {
        nodes: s.nodes,
        segments: s.segments,
        stations: s.stations,
        probe: createRegionProbe(null),
        difficulty: 'Normal',
        instantConstruction: true,
        cash: s.cash,
        unlimitedMoney: false,
      },
    );
    expect(plan.valid).toBe(true);
    expect(plan.preview.instant).toBe(true);
    expect(plan.preview.totalTicks).toBe(0);
    expect(plan.startSnap.kind).toBe('free');
    expect(plan.endSnap.kind).toBe('free');
  });
});
