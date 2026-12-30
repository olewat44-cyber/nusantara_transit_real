import { describe, expect, it } from 'vitest';
import { SAVE_SCHEMA_VERSION, TICKS_PER_DAY, TRACK_MIN_CURVE_RADIUS_M } from '../../src/engine/balance';
import { applyCommand, buildSnapshot, createNewGame, tick } from '../../src/engine/engine';
import type { ApplyCommandResult } from '../../src/engine/engine';
import type { Command, Phase2Command } from '../../src/engine/commands';
import {
  destinationPoint,
  distanceMeters,
  isStationConnectedToDepot,
  polylineLength,
  pointAlongPolyline,
  createRegionProbe,
  previewTrackChain,
  stationBuildCost,
  depotBuildCost,
  depotUpgradeCost,
} from '../../src/engine/network';
import { deserializeState } from '../../src/engine/save/deserialize';
import { formatRemainingDuration } from '../../src/ui/format';
import { serializeState } from '../../src/engine/save/serialize';
import { validateState } from '../../src/engine/save/validate';
import type { Coord, GameState, RegionData, Station } from '../../src/engine/types';

const A: Coord = { lng: 106.8, lat: -6.2 };
const B: Coord = { lng: 106.81, lat: -6.2 };
// Depo di selatan Stasiun A agar belokan A→B (timur) vs A→Depo (selatan) = 90° (R nyaman).
const DEPOT_COORD: Coord = { lng: 106.8, lat: -6.22 };

let cmdSeq = 0;
type CmdInput<T extends Phase2Command> = T extends unknown ? Omit<T, 'cmdId'> : never;
function cmd<T extends Phase2Command>(command: CmdInput<T>): T {
  cmdSeq += 1;
  return { ...(command as object), cmdId: `fix-${cmdSeq}` } as T;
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

function sandboxGame(overrides: Partial<GameState['sandbox']> = {}): GameState {
  return createNewGame({
    mode: 'Sandbox',
    difficulty: 'Normal',
    company: 'PT Uji Fix Tahap 2',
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

function buildStation(state: GameState, coord: Coord, name: string, mode: Station['mode'] = 'KRL'): GameState {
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
    ),
  );
}

function buildDepot(state: GameState, coord: Coord, kind: 'small' | 'large' = 'small'): GameState {
  return expectOk(
    run(
      state,
      cmd({ type: 'buildDepot', coord, kind, expectedCost: depotBuildCost(kind, state.meta.difficulty) }),
    ),
  );
}

function buildChain(state: GameState, waypoints: ReadonlyArray<Coord>): GameState {
  const plan = previewTrackChain(state, null, { waypoints, tracks: 1, structure: 'auto' });
  expect(plan.issues).toEqual([]);
  expect(plan.valid).toBe(true);
  return expectOk(
    run(
      state,
      cmd({
        type: 'buildTrackChain',
        request: { waypoints, tracks: 1, structure: 'auto', expectedCost: plan.totalCost },
      }),
    ),
  );
}

function snapshotOf(state: GameState) {
  return buildSnapshot(state, { paused: true, speed: 1, tickMs: 0, ticksPerSec: 0, timestampRealMs: 0 });
}

describe('Fix Tahap 2 — Bug 1: builder rantai rel multi-titik', () => {
  it('P1→P2→P3→P4: titik lama tidak bergeser, segmen berurutan berbagi node bersama', () => {
    let s = sandboxGame();
    const P1: Coord = { lng: 106.78, lat: -6.2 };
    const P2: Coord = { lng: 106.79, lat: -6.2 };
    const P3: Coord = { lng: 106.79, lat: -6.19 };
    const P4: Coord = { lng: 106.8, lat: -6.19 };
    const waypoints = [P1, P2, P3, P4];
    const plan = previewTrackChain(s, null, { waypoints, tracks: 1, structure: 'auto' });
    expect(plan.valid).toBe(true);
    expect(plan.segments).toHaveLength(3);
    // Waypoint sisipan tetap di koordinat klik (tidak ikut bergeser).
    expect(plan.resolvedNodes[1]?.coord).toEqual(P2);
    expect(plan.resolvedNodes[2]?.coord).toEqual(P3);

    s = buildChain(s, waypoints);
    s = tickN(s, 1);
    expect(s.segments).toHaveLength(3);
    const seg1 = s.segments[0]!;
    const seg2 = s.segments[1]!;
    const seg3 = s.segments[2]!;
    // Segmen 1 & 2 berbagi node P2; segmen 2 & 3 berbagi node P3.
    expect(seg1.toNodeId).toBe(seg2.fromNodeId);
    expect(seg2.toNodeId).toBe(seg3.fromNodeId);
    const nodeP2 = s.nodes.find((n) => n.id === seg1.toNodeId)!;
    const nodeP3 = s.nodes.find((n) => n.id === seg2.toNodeId)!;
    expect(distanceMeters(nodeP2.coord, P2)).toBeLessThan(0.01);
    expect(distanceMeters(nodeP3.coord, P3)).toBeLessThan(0.01);
    expect(validateState(s).ok).toBe(true);
  });

  it('auto-split 45.000 m menjadi 3 segmen tersambung masing-masing ≤ 20.000 m', () => {
    const start: Coord = { lng: 106.6, lat: -6.3 };
    const end = destinationPoint(start, 75, 45_000);
    expect(distanceMeters(start, end)).toBeCloseTo(45_000, -1);
    const s = sandboxGame();
    const plan = previewTrackChain(s, null, { waypoints: [start, end], tracks: 1, structure: 'auto' });
    expect(plan.autoSplit).toBe(true);
    expect(plan.autoSplitCount).toBe(2);
    expect(plan.segments).toHaveLength(3);
    for (const seg of plan.segments) {
      expect(seg.lengthM).toBeLessThanOrEqual(20_000);
    }
    const total = plan.segments.reduce((sum, seg) => sum + seg.lengthM, 0);
    expect(total).toBeCloseTo(45_000, -1);
    expect(plan.valid).toBe(true);

    // Tanpa auto-split, leg > 20 km ditolak TOO_LONG (aturan engine tetap).
    const noSplit = previewTrackChain(s, null, {
      waypoints: [start, end],
      tracks: 1,
      structure: 'auto',
      autoSplit: false,
    });
    expect(noSplit.issues.map((i) => i.code)).toContain('TOO_LONG');
    expect(noSplit.valid).toBe(false);

    let built = buildChain(s, [start, end]);
    built = tickN(built, 1);
    expect(built.segments).toHaveLength(3);
    for (let i = 0; i < 2; i += 1) {
      expect(built.segments[i]!.toNodeId).toBe(built.segments[i + 1]!.fromNodeId);
    }
    expect(validateState(built).ok).toBe(true);
  });

  it('segmen lurus 15.000 m dan 20.000 m valid, 1 segmen utuh [A, B]', () => {
    const s = sandboxGame();
    for (const km of [15_000, 20_000]) {
      const start: Coord = { lng: 106.6, lat: -6.3 };
      const end = destinationPoint(start, 90, km);
      const plan = previewTrackChain(s, null, { waypoints: [start, end], tracks: 1, structure: 'auto' });
      expect(plan.valid).toBe(true);
      expect(plan.segments).toHaveLength(1);
      expect(plan.segments[0]?.geometry).toHaveLength(2);
      const built = buildChain(s, [start, end]);
      const done = tickN(built, 1);
      expect(done.segments).toHaveLength(1);
      expect(done.segments[0]?.geometry).toHaveLength(2);
      expect(validateState(done).ok).toBe(true);
    }
  });

  it('roundtrip save/load segmen 15–20 km tetap valid', () => {
    let s = sandboxGame();
    const start: Coord = { lng: 106.6, lat: -6.3 };
    const end = destinationPoint(start, 90, 18_000);
    s = buildChain(s, [start, end]);
    s = tickN(s, 1);
    expect(validateState(s).ok).toBe(true);
    const loaded = deserializeState(serializeState(s));
    expect(loaded.ok).toBe(true);
    if (!loaded.ok) return;
    expect(validateState(loaded.state).ok).toBe(true);
    expect(loaded.state.segments[0]?.lengthM).toBeGreaterThan(15_000);
  });

  it('TOO_LONG terpicu untuk panjang > 20.000 m (20.001 m)', () => {
    const s = sandboxGame();
    const start: Coord = { lng: 106.6, lat: -6.3 };
    const end = destinationPoint(start, 90, 20_001);
    const plan = previewTrackChain(s, null, { waypoints: [start, end], tracks: 1, structure: 'auto', autoSplit: false });
    expect(plan.issues.map((i) => i.code)).toContain('TOO_LONG');
    expect(plan.valid).toBe(false);
  });
});

describe('Fix Tahap 2 — Bug 2: lengkungan fillet busur lingkaran', () => {
  it('belokan 90° menghasilkan busur halus, radius akurat, panjang dari geometri & tersimpan saat save/load', () => {
    let s = sandboxGame();
    const W1: Coord = { lng: 106.78, lat: -6.2 };
    const W2: Coord = { lng: 106.81, lat: -6.2 };
    const W3: Coord = { lng: 106.81, lat: -6.17 };
    const plan = previewTrackChain(s, null, { waypoints: [W1, W2, W3], tracks: 1, structure: 'auto' });
    expect(plan.valid).toBe(true);
    expect(plan.segments).toHaveLength(2);
    expect(plan.curveRadiusM).not.toBeNull();
    expect(plan.curveRadiusM!).toBeGreaterThanOrEqual(TRACK_MIN_CURVE_RADIUS_M);
    expect(plan.curveRadiusM!).toBeCloseTo(500, 0);
    for (const seg of plan.segments) {
      expect(seg.geometry.length).toBeGreaterThan(4);
      expect(seg.lengthM).toBeCloseTo(polylineLength(seg.geometry), 6);
      expect(seg.lengthM).toBeLessThan(distanceMeters(seg.from, seg.to));
    }
    // Busur dibagi di titik tengah: ujung geometri segmen 1 = awal geometri segmen 2 (mulus).
    const g1 = plan.segments[0]!.geometry;
    const g2 = plan.segments[1]!.geometry;
    expect(distanceMeters(g1[g1.length - 1]!, g2[0]!)).toBeLessThan(0.01);
    expect(plan.speedLimitKmh).toBe(120);

    s = buildChain(s, [W1, W2, W3]);
    s = tickN(s, 1);
    expect(s.segments).toHaveLength(2);
    for (const seg of s.segments) {
      expect(seg.geometry && seg.geometry.length).toBeGreaterThan(4);
      expect(seg.curveRadiusM).not.toBeNull();
      expect(seg.lengthM).toBeCloseTo(polylineLength(seg.geometry!), 6);
      expect(seg.speedLimitKmh).toBeLessThanOrEqual(seg.speedClassKmh);
    }
    expect(validateState(s).ok).toBe(true);

    // Roundtrip save/load (schemaVersion tetap 2) mempertahankan geometri & radius.
    const json = serializeState(s);
    const loaded = deserializeState(json);
    expect(loaded.ok).toBe(true);
    if (!loaded.ok) return;
    expect(loaded.state.schemaVersion).toBe(SAVE_SCHEMA_VERSION);
    expect(loaded.state.segments[0]?.geometry).toEqual(s.segments[0]?.geometry);
    expect(loaded.state.segments[0]?.curveRadiusM).toBe(s.segments[0]?.curveRadiusM);
    expect(validateState(loaded.state).ok).toBe(true);
  });

  it('belokan terlalu tajam ditandai CURVE_TOO_TIGHT dengan radius < 150 m', () => {
    const s = sandboxGame();
    const W1 = destinationPoint({ lng: 106.8, lat: -6.2 }, 270, 70);
    const W2: Coord = { lng: 106.8, lat: -6.2 };
    const W3 = destinationPoint(W2, 0, 70);
    const plan = previewTrackChain(s, null, { waypoints: [W1, W2, W3], tracks: 1, structure: 'auto' });
    expect(plan.curveRadiusM).not.toBeNull();
    expect(plan.curveRadiusM!).toBeLessThan(TRACK_MIN_CURVE_RADIUS_M);
    expect(plan.issues.map((i) => i.code)).toContain('CURVE_TOO_TIGHT');
    expect(plan.issues.map((i) => i.code)).toContain('CURVE_TOO_TIGHT');
    expect(plan.valid).toBe(false);
  });

  it('belokan terhadap segmen lama di stasiun/node membuat kedua segmen ber-curve', () => {
    let s = sandboxGame();
    s = buildStation(s, A, 'Stasiun A');
    s = buildStation(s, B, 'Stasiun B');
    s = tickN(s, 1);
    s = buildChain(s, [A, B]);
    s = tickN(s, 1);
    const C2: Coord = { lng: 106.81, lat: -6.21 };
    // Perpanjang dari stasiun B berbelok 90° ke selatan.
    const plan = previewTrackChain(s, null, { waypoints: [B, C2], tracks: 1, structure: 'auto' });
    expect(plan.issues).toEqual([]);
    expect(plan.curveRadiusM).not.toBeNull();
    s = buildChain(s, [B, C2]);
    s = tickN(s, 1);
    expect(s.segments).toHaveLength(2);
    for (const seg of s.segments) {
      expect(seg.geometry && seg.geometry.length).toBeGreaterThan(2);
      expect(seg.curveRadiusM).not.toBeNull();
    }
    expect(validateState(s).ok).toBe(true);
  });
});

describe('Fix Tahap 2 — Bug 3: koneksi rel ke stasiun & depo', () => {
  it('stasiun & depo bisa dihubungkan (constructing maupun active), konektivitas benar & invarian lulus', () => {
    let s = sandboxGame();
    s = buildStation(s, A, 'Stasiun A');
    s = buildStation(s, B, 'Stasiun B');
    s = buildDepot(s, DEPOT_COORD, 'small');
    // Saat status masih constructing: node stasiun & depo sudah ada dan dapat di-snap.
    const buildingA = s.stations.find((st) => st.name === 'Stasiun A')!;
    const buildingDepot = s.depots[0]!;
    expect(buildingA.status).toBe('constructing');
    expect(buildingDepot.status).toBe('constructing');
    expect(s.nodes.some((n) => n.id === buildingA.nodeId && n.kind === 'station')).toBe(true);
    expect(s.nodes.some((n) => n.id === buildingDepot.nodeId && n.kind === 'depot')).toBe(true);

    // Rel Stasiun A → Depo dan Stasiun A → Stasiun B, keduanya saat masih constructing.
    s = buildChain(s, [A, DEPOT_COORD]);
    s = tickN(s, 1);
    // Stasiun A (2 platform) kini punya 1 sambungan; sambungan kedua (ke B) tetap diizinkan.
    s = buildChain(s, [A, B]);
    // Depo small dapat di-upgrade setelah aktif (instan → tick).
    s = tickN(s, 1);
    expect(s.stations.every((st) => st.status === 'active')).toBe(true);
    expect(s.depots[0]?.status).toBe('active');
    expect(s.segments).toHaveLength(2);
    const stationA = s.stations.find((st) => st.name === 'Stasiun A')!;
    const stationB = s.stations.find((st) => st.name === 'Stasiun B')!;
    expect(stationA.connectedTrackCount).toBe(2);
    expect(stationB.connectedTrackCount).toBe(1);
    expect(s.segments.every((seg) => seg.connectedToStation)).toBe(true);
    expect(isStationConnectedToDepot(s.nodes, s.segments, stationA, s.depots)).toBe(true);
    expect(isStationConnectedToDepot(s.nodes, s.segments, stationB, s.depots)).toBe(true);
    expect(validateState(s).ok).toBe(true);

    const snap = snapshotOf(s);
    expect(snap.derived.stationConnectedToDepot[stationA.id]).toBe(true);
    expect(snap.derived.depotConnectedToStation[s.depots[0]!.id]).toBe(true);

    // Upgrade depo lalu save/load roundtrip: konektivitas tetap konsisten.
    s = expectOk(
      run(s, cmd({ type: 'upgradeDepot', depotId: s.depots[0]!.id, expectedCost: depotUpgradeCost('Normal') })),
    );
    s = tickN(s, 1);
    expect(s.depots[0]?.kind).toBe('large');
    const loaded = deserializeState(serializeState(s));
    expect(loaded.ok).toBe(true);
    if (!loaded.ok) return;
    expect(validateState(loaded.state).ok).toBe(true);
    const loadedA = loaded.state.stations.find((st) => st.name === 'Stasiun A')!;
    expect(isStationConnectedToDepot(loaded.state.nodes, loaded.state.segments, loadedA, loaded.state.depots)).toBe(true);
  });

  it('stasiun 2 platform menerima 2 sambungan, sambungan ketiga ditolak STATION_PLATFORM_FULL', () => {
    let s = sandboxGame();
    s = buildStation(s, A, 'Stasiun A');
    s = buildStation(s, B, 'Stasiun B');
    s = tickN(s, 1);
    s = buildChain(s, [A, B]);
    s = tickN(s, 1);
    const E: Coord = { lng: 106.8, lat: -6.19 };
    s = buildChain(s, [A, E]);
    s = tickN(s, 1);
    expect(s.stations.find((st) => st.name === 'Stasiun A')?.connectedTrackCount).toBe(2);
    const D: Coord = { lng: 106.8, lat: -6.21 };
    const third = previewTrackChain(s, null, { waypoints: [A, D], tracks: 1, structure: 'auto' });
    expect(third.issues.map((i) => i.code)).toContain('STATION_PLATFORM_FULL');
    expect(third.valid).toBe(false);
    expect(validateState(s).ok).toBe(true);
  });
});

describe('Fix Tahap 2 — Bug 4: garis lurus murni tanpa zig-zag', () => {
  it('segmen lurus tunggal punya tepat 2 titik [A, B] baik di pratinjau maupun state', () => {
    let s = sandboxGame();
    const start: Coord = { lng: 106.79, lat: -6.2 };
    const end: Coord = { lng: 106.81, lat: -6.2 };
    const plan = previewTrackChain(s, null, { waypoints: [start, end], tracks: 1, structure: 'auto' });
    expect(plan.valid).toBe(true);
    expect(plan.segments[0]?.geometry).toHaveLength(2);
    expect(plan.segments[0]?.geometry[0]).toEqual(start);
    expect(plan.segments[0]?.geometry[1]).toEqual(end);
    expect(plan.segments[0]?.curveRadiusM).toBeNull();
    expect(plan.curveRadiusM).toBeNull();

    s = buildChain(s, [start, end]);
    s = tickN(s, 1);
    const seg = s.segments[0]!;
    expect(seg.geometry).toHaveLength(2);
    expect(seg.geometry?.[0]).toEqual(start);
    expect(seg.geometry?.[1]).toEqual(end);
    expect(seg.curveRadiusM).toBeNull();
    expect(seg.speedLimitKmh).toBe(120);
    expect(seg.lengthM).toBeCloseTo(distanceMeters(start, end), 6);
    expect(validateState(s).ok).toBe(true);
  });

  it('proyek rel instant selesai pada tick pertama (TICKS_PER_DAY tidak relevan)', () => {
    let s = sandboxGame();
    s = buildChain(s, [A, B]);
    s = tickN(s, 1);
    expect(s.segments).toHaveLength(1);
    expect(s.constructionProjects[0]?.status).toBe('done');
    expect(TICKS_PER_DAY).toBe(14_400);
  });
});

describe('F2-9 — progress bar snapshot & format durasi', () => {
  it('anchor rel ber-curve berada di titik tengah sepanjang kurva', () => {
    let s = sandboxGame({ instantConstruction: false });
    const W1: Coord = { lng: 106.78, lat: -6.2 };
    const W2: Coord = { lng: 106.81, lat: -6.2 };
    const W3: Coord = { lng: 106.81, lat: -6.17 };
    s = buildChain(s, [W1, W2, W3]);
    const snap = snapshotOf(s);
    expect(snap.constructionProgress).toHaveLength(2);
    for (let i = 0; i < s.constructionProjects.length; i += 1) {
      const project = s.constructionProjects[i]!;
      const item = snap.constructionProgress.find((p) => p.id === project.id)!;
      const payload = project.payload as { geometry?: ReadonlyArray<Coord>; from: Coord; to: Coord };
      const geometry = payload.geometry && payload.geometry.length >= 2 ? payload.geometry : [payload.from, payload.to];
      const mid = pointAlongPolyline(geometry, polylineLength(geometry) / 2);
      expect(item.anchor[0]).toBeCloseTo(mid.lng, 9);
      expect(item.anchor[1]).toBeCloseTo(mid.lat, 9);
    }
    expect(snap.constructionProgress[0]!.progress).toBe(0);
  });

  it('anchor stasiun & depo cocok; progress naik monoton & tanpa NaN (totalTicks > 0)', () => {
    let s = sandboxGame({ instantConstruction: false });
    s = buildStation(s, A, 'Stasiun A');
    s = buildDepot(s, DEPOT_COORD, 'small');
    let snap = snapshotOf(s);
    expect(snap.constructionProgress).toHaveLength(2);
    const stationItem = snap.constructionProgress.find((p) => p.kind === 'station')!;
    const depotItem = snap.constructionProgress.find((p) => p.kind === 'depot')!;
    expect(stationItem.anchor).toEqual([A.lng, A.lat]);
    expect(depotItem.anchor).toEqual([DEPOT_COORD.lng, DEPOT_COORD.lat]);
    expect(Number.isNaN(stationItem.progress)).toBe(false);
    expect(stationItem.progress).toBe(0);

    s = tickN(s, 1);
    snap = snapshotOf(s);
    const nextStation = snap.constructionProgress.find((p) => p.kind === 'station')!;
    expect(nextStation.progress).toBeGreaterThan(0);
    expect(nextStation.progress).toBeLessThan(1);
  });

  it('konstruksi instan menghasilkan daftar overlay kosong', () => {
    let s = sandboxGame({ instantConstruction: true });
    s = buildStation(s, A, 'Stasiun A');
    s = buildDepot(s, DEPOT_COORD, 'small');
    const snap = snapshotOf(s);
    expect(snap.constructionProgress).toHaveLength(0);
  });

  it('proyek selesai langsung hilang dari daftar overlay', () => {
    let s = sandboxGame({ instantConstruction: false });
    s = buildStation(s, A, 'Stasiun A');
    const total = s.constructionProjects[0]!.totalTicks;
    s = tickN(s, total);
    const snap = snapshotOf(s);
    expect(snap.constructionProgress).toHaveLength(0);
  });

  it('formatRemainingDuration: <1 mnt, menit, jam, hari', () => {
    expect(formatRemainingDuration(5)).toBe('< 1 mnt');
    expect(formatRemainingDuration(300)).toBe('30 mnt');
    expect(formatRemainingDuration(600 * 5 + 10 * 20)).toBe('5 jam 20 mnt');
    expect(formatRemainingDuration(14_400 * 2 + 14_400 * 0.3)).toMatch(/hari/);
  });

  it('save/load di tengah progress mempertahankan progress bar', () => {
    let s = sandboxGame({ instantConstruction: false });
    s = buildStation(s, A, 'Stasiun A');
    const total = s.constructionProjects[0]!.totalTicks;
    s = tickN(s, Math.floor(total / 2));
    const before = snapshotOf(s).constructionProgress[0]!;
    const loaded = deserializeState(serializeState(s));
    expect(loaded.ok).toBe(true);
    if (!loaded.ok) return;
    const after = buildSnapshot(loaded.state, { paused: true, speed: 1, tickMs: 0, ticksPerSec: 0, timestampRealMs: 0 }).constructionProgress[0]!;
    expect(after.progress).toBeCloseTo(before.progress, 6);
    expect(after.remainingTicks).toBe(before.remainingTicks);
  });
});

describe('F2-10 — kemiringan palsu Jakarta & interpolasi elevasi', () => {
  function flatTerrainRegion(): RegionData {
    const samples: Array<{ coord: { lng: number; lat: number }; elevationM: number; terrainClass: string }> = [];
    for (let lat = -6.7; lat <= -5.95 + 1e-9; lat += 0.1) {
      for (let lng = 106.55; lng <= 107.15 + 1e-9; lng += 0.1) {
        samples.push({ coord: { lng: Math.round(lng * 100000) / 100000, lat: Math.round(lat * 100000) / 100000 }, elevationM: 10, terrainClass: 'flat' });
      }
    }
    return {
      id: 'R0',
      metadata: {} as RegionData['metadata'],
      zones: [],
      terrain: samples as unknown as RegionData['terrain'],
      inheritance: [],
      meta: { bbox: [106.55, -6.7, 107.15, -5.95] } as unknown as RegionData['meta'],
      sources: {} as RegionData['sources'],
    } as RegionData;
  }

  function steepTerrainRegion(): RegionData {
    const samples: Array<{ coord: { lng: number; lat: number }; elevationM: number; terrainClass: string }> = [];
    for (let lat = -6.7; lat <= -5.95 + 1e-9; lat += 0.1) {
      for (let lng = 106.55; lng <= 107.15 + 1e-9; lng += 0.1) {
        const elev = (lng - 106.7) * 10000;
        samples.push({ coord: { lng: Math.round(lng * 100000) / 100000, lat: Math.round(lat * 100000) / 100000 }, elevationM: Math.max(0, elev), terrainClass: 'flat' });
      }
    }
    return {
      id: 'R0',
      metadata: {} as RegionData['metadata'],
      zones: [],
      terrain: samples as unknown as RegionData['terrain'],
      inheritance: [],
      meta: { bbox: [106.55, -6.7, 107.15, -5.95] } as unknown as RegionData['meta'],
      sources: {} as RegionData['sources'],
    } as RegionData;
  }

  it('rute datar 4 segmen ~55 km di Jabodetabek lulus validasi (auto) tanpa GRADE_TOO_STEEP', () => {
    const region = flatTerrainRegion();
    const s = sandboxGame();
    const waypoints: Coord[] = [
      { lng: 106.70, lat: -6.12 },
      { lng: 106.78, lat: -6.20 },
      { lng: 106.88, lat: -6.30 },
      { lng: 106.98, lat: -6.38 },
      { lng: 107.05, lat: -6.45 },
    ];
    const plan = previewTrackChain(s, region, { waypoints, tracks: 1, structure: 'auto', electrified: false, autoSplit: true });
    expect(plan.valid).toBe(true);
    expect(plan.issues.some((i) => i.code === 'GRADE_TOO_STEEP')).toBe(false);
    expect(plan.segments.length).toBeGreaterThanOrEqual(4);
  });

  it('lereng curam nyata (500 m / 5 km) tetap ditolak GRADE_TOO_STEEP', () => {
    const region = steepTerrainRegion();
    const s = sandboxGame();
    const plan = previewTrackChain(s, region, {
      waypoints: [{ lng: 106.70, lat: -6.20 }, { lng: 106.75, lat: -6.20 }],
      tracks: 1,
      structure: 'auto',
      electrified: false,
      autoSplit: true,
    });
    expect(plan.valid).toBe(false);
    expect(plan.issues.some((i) => i.code === 'GRADE_TOO_STEEP')).toBe(true);
  });

  it('interpolasi elevasi halus: titik tengah dua sampel tidak loncat (nearest-neighbor)', () => {
    const samples = [
      { coord: { lng: 106.7, lat: -6.215 }, elevationM: 0, terrainClass: 'flat' },
      { coord: { lng: 106.715, lat: -6.215 }, elevationM: 100, terrainClass: 'flat' },
      { coord: { lng: 106.7, lat: -6.185 }, elevationM: 0, terrainClass: 'flat' },
      { coord: { lng: 106.715, lat: -6.185 }, elevationM: 100, terrainClass: 'flat' },
    ];
    const region = {
      id: 'R0',
      metadata: {} as RegionData['metadata'],
      zones: [],
      terrain: samples as unknown as RegionData['terrain'],
      inheritance: [],
      meta: { bbox: [106.55, -6.7, 107.15, -5.95] } as unknown as RegionData['meta'],
      sources: {} as RegionData['sources'],
    } as RegionData;
    const probe = createRegionProbe(region);
    const mid = { lng: 106.7075, lat: -6.2 };
    expect(probe.elevationAt(mid)).toBeCloseTo(50, 5);
  });
});
