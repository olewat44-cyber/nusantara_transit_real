import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { applyCommand, createNewGame } from '../../src/engine/engine';
import type { ApplyCommandResult } from '../../src/engine/engine';
import type { Command, Phase2Command } from '../../src/engine/commands';
import { buildRegionData } from '../../src/engine/world/regionData';
import { extractRegionGeo } from '../../src/storage/regionLoader';
import {
  previewTrackChain,
  stationBuildCost,
  depotBuildCost,
  distanceMeters,
  destinationPoint,
} from '../../src/engine/network';
import type { Coord, GameState, RegionData } from '../../src/engine/types';

const R0_DIR = join(process.cwd(), 'public', 'data', 'regions', 'r0-jakarta');
function readJson(name: string): unknown {
  return JSON.parse(readFileSync(join(R0_DIR, name), 'utf8')) as unknown;
}
function loadRegion(): RegionData {
  const meta = readJson('meta.json');
  const zones = readJson('zones.json');
  const terrain = readJson('terrain.json');
  const inheritance = readJson('inheritance.json');
  const sources = readJson('sources.json');
  const built = buildRegionData({ meta, zones, terrain, inheritance, sources } as any);
  if (!built.ok) throw new Error(built.errors.join(' '));
  let region: RegionData = built.region as RegionData;
  try {
    const baseRaw = JSON.parse(readFileSync(join(R0_DIR, 'base.geojson'), 'utf8'));
    const geo = extractRegionGeo(baseRaw);
    if (geo) region = { ...region, geo } as RegionData;
  } catch {
    /* no base */
  }
  return region;
}

let cmdSeq = 0;
type CmdInput<T extends Phase2Command> = T extends unknown ? Omit<T, 'cmdId'> : never;
function cmd<T extends Phase2Command>(command: CmdInput<T>): T {
  cmdSeq += 1;
  return { ...(command as object), cmdId: `f213-${cmdSeq}` } as T;
}

function run(state: GameState, command: Phase2Command | Command, regionData: RegionData | null = null): ApplyCommandResult {
  return applyCommand(state, command as Command, regionData);
}

function expectOk(result: ApplyCommandResult): GameState {
  expect(result.result).toMatchObject({ ok: true });
  return result.state;
}

function sandboxGame(unlimited = true, instant = false): GameState {
  return createNewGame({
    mode: 'Sandbox',
    difficulty: 'Normal',
    company: 'PT Uji F2-13',
    seed: 42,
    sandbox: {
      unlimitedMoney: unlimited,
      customCash: 1_000_000_000_000_000,
      instantConstruction: instant,
      trackCostsInfoOnly: false,
    },
  });
}

function normalGame(difficulty: 'Easy' | 'Normal' | 'Hard' = 'Normal'): GameState {
  return createNewGame({ mode: 'Normal', difficulty, company: 'PT Uji Normal', seed: 7 });
}

function buildStation(state: GameState, coord: Coord, name: string, region: RegionData | null): GameState {
  return expectOk(
    run(state, cmd({ type: 'buildStation', coord, mode: 'KRL', name, expectedCost: stationBuildCost(state.meta.difficulty) }), region),
  );
}

function buildDepot(state: GameState, coord: Coord, kind: 'small' | 'large' = 'small', region: RegionData | null): GameState {
  return expectOk(
    run(state, cmd({ type: 'buildDepot', coord, kind, expectedCost: depotBuildCost(kind, state.meta.difficulty) }), region),
  );
}

describe('F2-13 — PRICE_MISMATCH pada Setujui Bangun (integrasi)', () => {
  it('skenario screenshot: 2 stasiun ~12,474 m, Sandbox unlimited, paused, jalur tunggal, auto', () => {
    const region = loadRegion();
    const A: Coord = { lng: 106.8, lat: -6.2 };
    const B: Coord = destinationPoint(A, 90, 12_474);
    expect(distanceMeters(A, B)).toBeCloseTo(12_474, -1);

    let s = sandboxGame(true, false);
    s = buildStation(s, A, 'Stasiun Baru', region);
    s = buildStation(s, B, 'Stasiun Baru 2', region);

    const waypoints = [A, B];
    const plan = previewTrackChain(s, region, {
      waypoints,
      tracks: 1,
      structure: 'auto',
      electrified: false,
      autoSplit: true,
    });
    expect(plan.valid).toBe(true);
    expect(plan.segments).toHaveLength(1);

    const payload = {
      waypoints,
      tracks: 1 as const,
      structure: 'auto' as const,
      electrified: false,
      autoSplit: true,
      expectedCost: plan.totalCost,
    };
    const beforeProjects = s.constructionProjects.length;
    const res = run(s, cmd({ type: 'buildTrackChain', request: payload }), region);
    expect(res.result).toMatchObject({ ok: true });
    const next = res.state;
    expect(next.constructionProjects.length).toBe(beforeProjects + 1);
    expect(Math.abs((res.result as any).actualCost ?? plan.totalCost - plan.totalCost)).toBe(0);
  });

  it('jalur ganda (tracks: 2)', () => {
    const region = loadRegion();
    const A: Coord = { lng: 106.8, lat: -6.2 };
    const B: Coord = destinationPoint(A, 90, 5_000);
    let s = sandboxGame(true, false);
    s = buildStation(s, A, 'S1', region);
    s = buildStation(s, B, 'S2', region);
    const waypoints = [A, B];
    const plan = previewTrackChain(s, region, { waypoints, tracks: 2, structure: 'auto', electrified: false, autoSplit: true });
    expect(plan.valid).toBe(true);
    const payload = { waypoints, tracks: 2 as const, structure: 'auto' as const, electrified: false, autoSplit: true, expectedCost: plan.totalCost };
    const res = run(s, cmd({ type: 'buildTrackChain', request: payload }), region);
    expect(res.result).toMatchObject({ ok: true });
  });

  it('3 titik berbelok (curve fillet)', () => {
    const region = loadRegion();
    const A: Coord = { lng: 106.8, lat: -6.2 };
    const B: Coord = destinationPoint(A, 90, 4_000);
    const C: Coord = destinationPoint(B, 0, 4_000);
    let s = sandboxGame(true, false);
    s = buildStation(s, A, 'S1', region);
    s = buildStation(s, B, 'S2', region);
    s = buildStation(s, C, 'S3', region);
    const waypoints = [A, B, C];
    const plan = previewTrackChain(s, region, { waypoints, tracks: 1, structure: 'auto', electrified: false, autoSplit: true });
    expect(plan.valid).toBe(true);
    const payload = { waypoints, tracks: 1 as const, structure: 'auto' as const, electrified: false, autoSplit: true, expectedCost: plan.totalCost };
    const res = run(s, cmd({ type: 'buildTrackChain', request: payload }), region);
    expect(res.result).toMatchObject({ ok: true });
  });

  it('auto-split > 20 km', () => {
    const region = loadRegion();
    const A: Coord = { lng: 106.8, lat: -6.2 };
    const B: Coord = destinationPoint(A, 90, 25_000);
    let s = sandboxGame(true, false);
    s = buildStation(s, A, 'S1', region);
    s = buildStation(s, B, 'S2', region);
    const waypoints = [A, B];
    const plan = previewTrackChain(s, region, { waypoints, tracks: 1, structure: 'auto', electrified: false, autoSplit: true });
    expect(plan.valid).toBe(true);
    const payload = { waypoints, tracks: 1 as const, structure: 'auto' as const, electrified: false, autoSplit: true, expectedCost: plan.totalCost };
    const res = run(s, cmd({ type: 'buildTrackChain', request: payload }), region);
    expect(res.result).toMatchObject({ ok: true });
  });

  it('stasiun ke depo', () => {
    const region = loadRegion();
    const A: Coord = { lng: 106.8, lat: -6.2 };
    const D: Coord = { lng: 106.8, lat: -6.22 };
    let s = sandboxGame(true, false);
    s = buildStation(s, A, 'S1', region);
    s = buildDepot(s, D, 'small', region);
    const waypoints = [A, D];
    const plan = previewTrackChain(s, region, { waypoints, tracks: 1, structure: 'auto', electrified: false, autoSplit: true });
    expect(plan.valid).toBe(true);
    const payload = { waypoints, tracks: 1 as const, structure: 'auto' as const, electrified: false, autoSplit: true, expectedCost: plan.totalCost };
    const res = run(s, cmd({ type: 'buildTrackChain', request: payload }), region);
    expect(res.result).toMatchObject({ ok: true });
  });

  for (const diff of ['Easy', 'Normal', 'Hard'] as const) {
    it(`mode Normal ${diff}: buildTrackChain tanpa PRICE_MISMATCH`, () => {
      const region = loadRegion();
      const A: Coord = { lng: 106.8, lat: -6.2 };
      const B: Coord = destinationPoint(A, 90, 8_000);
      let s = normalGame(diff);
      // beri uang cukup
      s = { ...s, cash: 1_000_000_000_000_000 } as GameState;
      s = buildStation(s, A, 'S1', region);
      s = buildStation(s, B, 'S2', region);
      const waypoints = [A, B];
      const plan = previewTrackChain(s, region, { waypoints, tracks: 1, structure: 'auto', electrified: false, autoSplit: true });
      expect(plan.valid).toBe(true);
      const payload = { waypoints, tracks: 1 as const, structure: 'auto' as const, electrified: false, autoSplit: true, expectedCost: plan.totalCost };
      const res = run(s, cmd({ type: 'buildTrackChain', request: payload }), region);
      expect(res.result).toMatchObject({ ok: true });
    });
  }
});
