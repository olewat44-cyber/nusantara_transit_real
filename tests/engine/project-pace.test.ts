import { describe, expect, it } from 'vitest';
import {
  DEFAULT_PROJECT_PACE,
  MAX_CONCURRENT_PROJECTS_NORMAL,
  MAX_CONCURRENT_PROJECTS_SANDBOX,
  PROJECT_PACES,
  PROJECT_PACE_MULTIPLIERS,
  SAVE_SCHEMA_VERSION,
  TICKS_PER_DAY,
  fleetDeliveryTicks,
  fleetMaintenanceTicks,
  maxConcurrentProjects,
  normalizeProjectPace,
  projectPaceTicks,
} from '../../src/engine/balance';
import type { ProjectPace } from '../../src/engine/balance';
import type { Command, Phase2Command } from '../../src/engine/commands';
import { applyCommand, createNewGame, tick } from '../../src/engine/engine';
import {
  estimateUpgradeTrack,
  estimateTrack,
  previewTrackPlan,
  stationBuildCost,
  stationBuildTicks,
} from '../../src/engine';
import { garduBuildTicks, sensorBuildTicks } from '../../src/engine/electrification/cost';
import { projectPaceOf } from '../../src/engine/defaults';
import { deserializeState } from '../../src/engine/save/deserialize';
import { serializeState } from '../../src/engine/save/serialize';
import { validateState } from '../../src/engine/save/validate';
import type { Coord, GameState, RegionData } from '../../src/engine/types';

const A: Coord = { lng: 106.8, lat: -6.2 };
const B: Coord = { lng: 106.81, lat: -6.2 };
const DEPOT_COORD: Coord = { lng: 106.83, lat: -6.22 };
const GARDU_COORD: Coord = { lng: 106.805, lat: -6.2 };

let cmdSeq = 0;
type CmdInput<T extends Phase2Command> = T extends unknown ? Omit<T, 'cmdId'> : never;
function cmd<T extends Phase2Command>(command: CmdInput<T>): T {
  cmdSeq += 1;
  return { ...(command as object), cmdId: `pace-${cmdSeq}` } as T;
}

function tickN(state: GameState, count: number): GameState {
  let current = state;
  for (let i = 0; i < count; i += 1) current = tick(current).state;
  return current;
}

function game(overrides: Partial<GameState['sandbox']> = {}, mode: GameState['meta']['mode'] = 'Sandbox'): GameState {
  return createNewGame({
    mode,
    difficulty: 'Normal',
    company: 'PT Uji Tempo',
    seed: 42,
    sandbox: {
      unlimitedMoney: false,
      customCash: 900_000_000_000_000,
      instantConstruction: false,
      trackCostsInfoOnly: false,
      ...overrides,
    },
  });
}

function setPace(state: GameState, pace: ProjectPace, rescaleActive?: boolean): GameState {
  const result = applyCommand(state, {
    type: 'setProjectPace',
    cmdId: `pace-set-${pace}`,
    pace,
    ...(rescaleActive === undefined ? {} : { rescaleActive }),
  } as Command);
  expect(result.result).toMatchObject({ ok: true });
  return result.state;
}

function buildStation(state: GameState, coord: Coord, name: string, regionData: RegionData | null = null): GameState {
  const result = applyCommand(
    state,
    cmd({
      type: 'buildStation',
      coord,
      mode: 'KRL',
      name,
      expectedCost: stationBuildCost(state.meta.difficulty),
    }) as Command,
    regionData,
  );
  expect(result.result).toMatchObject({ ok: true });
  return result.state;
}

function buildDepot(state: GameState, coord: Coord, name: string, regionData: RegionData | null = null): GameState {
  const result = applyCommand(
    state,
    cmd({ type: 'buildDepot', coord, kind: 'small', name, expectedCost: 2_000_000_000_000 }) as Command,
    regionData,
  );
  expect(result.result).toMatchObject({ ok: true });
  return result.state;
}

function buildTrack(state: GameState, regionData: RegionData | null = null): GameState {
  const plan = previewTrackPlan(state, regionData, { start: A, end: B, tracks: 1, structure: 'auto' });
  expect(plan.valid).toBe(true);
  const result = applyCommand(
    state,
    cmd({
      type: 'buildTrack',
      request: { start: A, end: B, tracks: 1, structure: 'auto', expectedCost: plan.preview.cost },
    }) as Command,
    regionData,
  );
  expect(result.result).toMatchObject({ ok: true });
  return result.state;
}

describe('PC-2/PC-4 — sistem tempo proyek (projectPace)', () => {
  it('multiplier tunggal: fast 0,25× / normal 0,50× / realistic 1× dan default `fast`', () => {
    expect(PROJECT_PACES).toEqual(['fast', 'normal', 'realistic']);
    expect(DEFAULT_PROJECT_PACE).toBe('fast');
    expect(PROJECT_PACE_MULTIPLIERS).toEqual({ fast: 0.25, normal: 0.5, realistic: 1 });
    expect(normalizeProjectPace(undefined)).toBe('fast');
    expect(normalizeProjectPace('ngawur')).toBe('fast');
    expect(normalizeProjectPace('realistic')).toBe('realistic');
  });

  it('durasi konstruksi fast = 0,25× realistic, normal = 0,50× realistic (stasiun, rel, gardu, sensor)', () => {
    const realisticStation = stationBuildTicks('Normal', false, undefined, 'realistic');
    const normalStation = stationBuildTicks('Normal', false, undefined, 'normal');
    const fastStation = stationBuildTicks('Normal', false, undefined, 'fast');
    expect(fastStation).toBe(Math.round(realisticStation * 0.25));
    expect(normalStation).toBe(Math.round(realisticStation * 0.5));
    // 3 hari → 18 jam game pada tempo default 'fast'.
    expect(fastStation).toBe(Math.round(0.75 * TICKS_PER_DAY));

    const garduRealistic = garduBuildTicks('Normal', false, 'realistic');
    expect(garduBuildTicks('Normal', false, 'fast')).toBe(Math.round(garduRealistic * 0.25));
    const sensorRealistic = sensorBuildTicks('Normal', false, 'realistic');
    expect(sensorBuildTicks('Normal', false, 'fast')).toBe(Math.round(sensorRealistic * 0.25));

    const shares = [{ terrain: 'flat' as const, lengthM: 6_000 }];
    const realisticTrack = estimateTrack({
      shares,
      tracks: 1,
      structure: 'atGrade',
      difficulty: 'Normal',
      instantConstruction: false,
      projectPace: 'realistic',
    }).totalTicks;
    const fastTrack = estimateTrack({
      shares,
      tracks: 1,
      structure: 'atGrade',
      difficulty: 'Normal',
      instantConstruction: false,
      projectPace: 'fast',
    }).totalTicks;
    expect(fastTrack).toBe(Math.round(realisticTrack * 0.25));

    const upgradeRealistic = estimateUpgradeTrack({
      segment: { terrainMix: shares, structure: 'atGrade', electrified: false, lengthM: 6_000 },
      difficulty: 'Normal',
      instantConstruction: false,
      closeTrack: false,
      projectPace: 'realistic',
    }).totalTicks;
    const upgradeNormal = estimateUpgradeTrack({
      segment: { terrainMix: shares, structure: 'atGrade', electrified: false, lengthM: 6_000 },
      difficulty: 'Normal',
      instantConstruction: false,
      closeTrack: false,
      projectPace: 'normal',
    }).totalTicks;
    expect(upgradeNormal).toBe(Math.round(upgradeRealistic * 0.5));

    // Pengiriman & perawatan armada ikut tempo yang sama.
    expect(fleetDeliveryTicks('CLI125', false, 'fast')).toBe(Math.round(10 * TICKS_PER_DAY * 0.25));
    expect(fleetDeliveryTicks('CLI125', false, 'normal')).toBe(Math.round(10 * TICKS_PER_DAY * 0.5));
    expect(fleetDeliveryTicks('CLI125', false, 'realistic')).toBe(10 * TICKS_PER_DAY);
    expect(fleetMaintenanceTicks(false, 'fast')).toBe(Math.round(2 * TICKS_PER_DAY * 0.25));
    expect(fleetMaintenanceTicks(false, 'realistic')).toBe(2 * TICKS_PER_DAY);
  });

  it('instantConstruction → 0 tick; non-instan selalu ≥ 1 tick', () => {
    expect(projectPaceTicks(3, true, 'fast')).toBe(0);
    expect(garduBuildTicks('Normal', true, 'fast')).toBe(0);
    expect(sensorBuildTicks('Normal', true, 'realistic')).toBe(0);
    expect(fleetDeliveryTicks('CC201', true, 'fast')).toBe(0);
    expect(projectPaceTicks(0.0001, false, 'fast')).toBe(1);
  });

  it('mengganti projectPace tidak mengubah biaya (PRICE_MISMATCH 0)', () => {
    const base = game();
    const planFast = previewTrackPlan(base, null, { start: A, end: B, tracks: 1, structure: 'auto' });
    const stationCost = stationBuildCost('Normal');
    let state = buildTrack(base);
    state = buildStation(state, A, 'Stasiun A');
    const projectCost = state.constructionProjects.reduce((sum, p) => sum + p.cost, 0);
    for (const pace of PROJECT_PACES) {
      state = setPace(state, pace, true);
      expect(state.constructionProjects.reduce((sum, p) => sum + p.cost, 0)).toBe(projectCost);
      expect(state.cash).toBe(base.cash - projectCost);
    }
    // Estimasi biaya preview tetap sama di semua tempo.
    for (const pace of PROJECT_PACES) {
      const paced = setPace(base, pace, false);
      const plan = previewTrackPlan(paced, null, { start: A, end: B, tracks: 1, structure: 'auto' });
      expect(plan.preview.cost).toBe(planFast.preview.cost);
      expect(stationBuildCost('Normal')).toBe(stationCost);
    }
    expect(projectCost).toBeGreaterThan(0);
  });

  it('rescaleActive: proyek 50% selesai mempertahankan rasio progress & menyusut 4× (realistic → fast)', () => {
    let state = game();
    // Tempo 'realistic' dipilih dulu agar proyek dibuat dengan durasi penuh 3 hari.
    state = setPace(state, 'realistic', false);
    state = buildStation(state, A, 'Stasiun A');
    const projectId = state.constructionProjects[0]!.id;
    const totalRealistic = state.constructionProjects[0]!.totalTicks;
    expect(totalRealistic).toBe(Math.round(3 * TICKS_PER_DAY));

    // Jalankan separuh durasi → progress ≈ 50%.
    state = tickN(state, Math.floor(totalRealistic / 2));
    const midway = state.constructionProjects[0]!;
    expect(midway.status).toBe('active');
    const progressBefore = 1 - midway.remainingTicks / midway.totalTicks;
    expect(progressBefore).toBeGreaterThan(0.45);
    expect(progressBefore).toBeLessThan(0.55);

    state = setPace(state, 'fast', true);
    const rescaled = state.constructionProjects[0]!;
    const progressAfter = 1 - rescaled.remainingTicks / rescaled.totalTicks;
    expect(progressAfter).toBeCloseTo(progressBefore, 2);
    expect(rescaled.totalTicks).toBe(Math.round(totalRealistic * 0.25));
    expect(rescaled.remainingTicks).toBeLessThanOrEqual(rescaled.totalTicks);
    expect(rescaled.remainingTicks).toBeGreaterThanOrEqual(1);
    expect(rescaled.status).toBe('active');
    // Invarian save tetap 0 pelanggaran.
    const validation = validateState(state);
    expect(validation.ok).toBe(true);
    expect(validation.violations).toEqual([]);

    // Proyek selesai setelah sisa tick hasil rescale.
    state = tickN(state, rescaled.remainingTicks);
    expect(state.constructionProjects.find((p) => p.id === projectId)?.status).toBe('done');
    expect(state.stations[0]?.status).toBe('active');
  });

  it('rescaleActive juga menyesuaikan pengiriman & perawatan armada yang berjalan', () => {
    let state = game({ instantConstruction: true });
    state = buildDepot(state, DEPOT_COORD, 'Depo A');
    state = tickN(state, 1);
    state = applyCommand(state, {
      type: 'updateSandboxOptions',
      cmdId: 'opt-instan-off',
      patch: { instantConstruction: false },
    } as Command).state;
    state = setPace(state, 'realistic', false);
    const depotId = state.depots[0]!.id;
    const bought = applyCommand(state, {
      type: 'buyFleetUnit',
      cmdId: 'buy-1',
      modelId: 'CLI125',
      depotId,
      formationCars: 8,
    } as Command);
    expect(bought.result).toMatchObject({ ok: true });
    state = bought.state;
    const unitId = Object.keys(state.fleet.units)[0]!;
    expect(state.fleet.units[unitId]?.deliveryTotalTicks).toBe(10 * TICKS_PER_DAY);

    state = tickN(state, TICKS_PER_DAY); // 1 dari 10 hari terkirim
    state = setPace(state, 'fast', true);
    const rescaled = state.fleet.units[unitId]!;
    expect(rescaled.deliveryTotalTicks).toBe(Math.round(10 * TICKS_PER_DAY * 0.25));
    const progress = 1 - rescaled.deliveryRemainingTicks / rescaled.deliveryTotalTicks;
    expect(progress).toBeCloseTo(0.1, 1);
    expect(rescaled.deliveryRemainingTicks).toBeLessThanOrEqual(rescaled.deliveryTotalTicks);
    expect(rescaled.deliveryRemainingTicks).toBeGreaterThanOrEqual(1);
  });

  it('kapasitas proyek paralel naik (Normal 6 / Sandbox 12) & queued tetap tertib', () => {
    expect(maxConcurrentProjects('Normal', false)).toBe(MAX_CONCURRENT_PROJECTS_NORMAL);
    expect(maxConcurrentProjects('Sandbox', false)).toBe(MAX_CONCURRENT_PROJECTS_SANDBOX);
    expect(maxConcurrentProjects('Normal', true)).toBe(Number.POSITIVE_INFINITY);
    expect(MAX_CONCURRENT_PROJECTS_NORMAL).toBeGreaterThanOrEqual(4);
    expect(MAX_CONCURRENT_PROJECTS_SANDBOX).toBeGreaterThanOrEqual(8);

    // 4 proyek sekaligus (stasiun + depo + rel + gardu) langsung aktif, tidak mengantre.
    let state = game();
    state = buildTrack(state);
    state = buildStation(state, A, 'Stasiun A');
    state = buildDepot(state, DEPOT_COORD, 'Depo A');
    const stationNode = state.nodes.find((node) => node.kind === 'station');
    expect(stationNode).toBeDefined();
    const gardu = applyCommand(state, {
      type: 'buildGardu',
      cmdId: 'gardu-1',
      coord: GARDU_COORD,
      nodeId: stationNode?.id ?? null,
      segmentId: null,
      name: 'Gardu 1',
      expectedCost: 1_200_000_000_000,
    } as Command);
    expect(gardu.result).toMatchObject({ ok: true });
    state = gardu.state;
    const kinds = state.constructionProjects.map((p) => p.kind);
    expect(kinds).toContain('track');
    expect(kinds).toContain('station');
    expect(kinds).toContain('depot');
    expect(kinds).toContain('gardu');

    state = tickN(state, 1);
    const active = state.constructionProjects.filter((p) => p.status === 'active');
    expect(active.length).toBe(state.constructionProjects.length);
    expect(state.constructionProjects.every((p) => p.status !== 'queued')).toBe(true);
  });

  it('proyek melebihi batas masuk queued lalu aktif saat slot kosong (mode Normal)', () => {
    let state = game(
      { unlimitedMoney: true, customCash: 900_000_000_000_000, instantConstruction: false },
      'Normal',
    );
    const limit = MAX_CONCURRENT_PROJECTS_NORMAL;
    // Buat limit + 2 proyek stasiun berjauhan (nama & koordinat unik).
    for (let i = 0; i < limit + 2; i += 1) {
      const coord: Coord = { lng: 106.7 + i * 0.02, lat: -6.2 };
      state = buildStation(state, coord, `Stasiun ${i + 1}`);
    }
    state = tickN(state, 1);
    const active = state.constructionProjects.filter((p) => p.status === 'active');
    const queued = state.constructionProjects.filter((p) => p.status === 'queued');
    expect(active.length).toBe(limit);
    expect(queued.length).toBe(2);
    // Setelah proyek aktif pertama selesai, proyek queued berikutnya dipromosikan.
    const firstActive = active[0]!;
    state = tickN(state, firstActive.remainingTicks + 1);
    expect(state.constructionProjects.some((p) => p.status === 'done')).toBe(true);
    expect(state.constructionProjects.filter((p) => p.status === 'queued').length).toBeLessThan(2);
    // Tidak pernah ada lebih dari batas proyek aktif bersamaan.
    expect(state.constructionProjects.filter((p) => p.status === 'active').length).toBeLessThanOrEqual(limit);
  });

  it('setProjectPace diproses saat game dijeda & tidak mengubah fisika/jam (TICKS_PER_DAY tetap)', () => {
    const state = game();
    expect(projectPaceOf(state)).toBe('fast');
    expect(projectPaceOf({ settings: undefined })).toBe('fast');
    const changed = setPace(state, 'normal', true);
    expect(projectPaceOf(changed)).toBe('normal');
    expect(changed.time.totalTick).toBe(state.time.totalTick);
    expect(SAVE_SCHEMA_VERSION).toBe(9);
    expect(TICKS_PER_DAY).toBe(14_400);

    // Command tidak dikenal → error invalid-command (bukan crash).
    const bad = applyCommand(state, { type: 'setProjectPace', cmdId: 'bad', pace: 'kilat' } as unknown as Command);
    expect(bad.result).toMatchObject({ ok: false, code: 'invalid-command' });
  });

  it('save/load roundtrip schemaVersion 5 mempertahankan projectPace; save lama tanpa field → fallback `fast`', () => {
    let state = game();
    state = setPace(state, 'normal', false);
    const json = serializeState(state);
    const parsedEnvelope = JSON.parse(json) as { schemaVersion: number };
    expect(parsedEnvelope.schemaVersion).toBe(9);
    const loaded = deserializeState(json);
    expect(loaded.ok).toBe(true);
    if (loaded.ok) {
      expect(loaded.schemaVersion).toBe(9);
      expect(projectPaceOf(loaded.state)).toBe('normal');
      expect(loaded.state.schemaVersion).toBe(9);
    }

    // Fixture v5 lama: tanpa field `settings` sama sekali.
    const legacyRaw = JSON.parse(json) as { schemaVersion: number; state: Record<string, unknown> };
    delete legacyRaw.state['settings'];
    const legacy = deserializeState(JSON.stringify(legacyRaw));
    expect(legacy.ok).toBe(true);
    if (legacy.ok) {
      expect(legacy.schemaVersion).toBe(9);
      expect(legacy.state.schemaVersion).toBe(9);
      expect(legacy.state.settings?.projectPace).toBe('fast');
      expect(projectPaceOf(legacy.state)).toBe('fast');
    }

    // Nilai tempo tidak dikenal pada save → fallback bersih ke `fast`.
    const brokenRaw = JSON.parse(json) as { schemaVersion: number; state: Record<string, unknown> };
    brokenRaw.state['settings'] = { projectPace: 'kilat' };
    const broken = deserializeState(JSON.stringify(brokenRaw));
    expect(broken.ok).toBe(true);
    if (broken.ok) expect(projectPaceOf(broken.state)).toBe('fast');
  });
});
