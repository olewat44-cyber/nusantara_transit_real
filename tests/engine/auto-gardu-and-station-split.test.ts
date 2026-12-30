import { describe, expect, it } from 'vitest';
import {
  AUTO_BLOCK_LENGTH_M,
  AUTO_BLOCK_MIN_TAIL_M,
  GARDU_POWER_RADIUS_M,
  MIN_STATION_SPLIT_MARGIN_M,
  RUNNING_HAND,
  SAVE_SCHEMA_VERSION,
  stationBuildPrice,
} from '../../src/engine/balance';
import { applyCommand, createNewGame, tick } from '../../src/engine/engine';
import type { ApplyCommandResult } from '../../src/engine/engine';
import type { Command, Phase3ACommand } from '../../src/engine/commands';
import {
  computeInstallLaaQuote,
  estimateLaa,
  garduBuildCost,
  planAutoGarduForSegments,
} from '../../src/engine/electrification';
import { buildTrackInspectorData } from '../../src/engine/inspector';
import {
  destinationPoint,
  findCorridorFromSegment,
  previewTrackPlan,
} from '../../src/engine/network';
import { deserializeState } from '../../src/engine/save/deserialize';
import { serializeState } from '../../src/engine/save/serialize';
import { validateState } from '../../src/engine/save/validate';
import type { Coord, GameState, RegionData, Segment } from '../../src/engine/types';
import {
  autoGarduPlacementTextUi,
  autoGarduPreviewTextUi,
  computeInstallLaaQuoteUi,
  planAutoGarduForSegmentsUi,
} from '../../src/ui/electrificationUi';

const A: Coord = { lng: 106.8, lat: -6.2 };

let cmdSeq = 0;
type CmdInput<T extends Phase3ACommand> = T extends unknown ? Omit<T, 'cmdId'> : never;
function cmd<T extends Phase3ACommand>(command: CmdInput<T>): T {
  cmdSeq += 1;
  return { ...(command as object), cmdId: `p4a-${cmdSeq}` } as T;
}

function run(
  state: GameState,
  command: Phase3ACommand | Command,
  regionData: RegionData | null = null,
): ApplyCommandResult {
  return applyCommand(state, command as Command, regionData);
}

function expectOk(result: ApplyCommandResult): GameState {
  expect(result.result).toMatchObject({ ok: true });
  return result.state;
}

function expectFail(result: ApplyCommandResult): string {
  expect(result.result).toMatchObject({ ok: false });
  if (result.result.ok) return '';
  return result.result.error;
}

function tickN(state: GameState, count: number): GameState {
  let current = state;
  for (let i = 0; i < count; i += 1) current = tick(current).state;
  return current;
}

function sandboxGame(): GameState {
  return createNewGame({
    mode: 'Sandbox',
    difficulty: 'Normal',
    company: 'PT Uji Gardu Otomatis',
    seed: 42,
    sandbox: {
      unlimitedMoney: false,
      customCash: 10_000_000_000_000_000,
      instantConstruction: true,
      trackCostsInfoOnly: false,
      operationalRisks: false,
    },
  });
}

function buildLine(
  state: GameState,
  start: Coord,
  end: Coord,
  tracks: 1 | 2 = 1,
): GameState {
  const plan = previewTrackPlan(state, null, { start, end, tracks, structure: 'atGrade' });
  expect(plan.issues).toEqual([]);
  const built = expectOk(
    run(state, {
      cmdId: `track-${(cmdSeq += 1)}`,
      type: 'buildTrack',
      request: { start, end, tracks, structure: 'atGrade', expectedCost: plan.preview.cost },
    }),
  );
  const next = tickN(built, 1);
  expect(next.segments.every((seg) => seg.status === 'active')).toBe(true);
  return next;
}

function installLaa(
  state: GameState,
  segmentId: string,
  autoPlaceGardu: boolean,
): { readonly state: GameState; readonly totalCost: number; readonly laaCost: number } {
  const quote = computeInstallLaaQuote(state, segmentId, { autoPlaceGardu });
  const next = expectOk(
    run(
      state,
      cmd({
        type: 'buildLaa',
        segmentId,
        expectedCost: quote.totalCost,
        autoPlaceGardu,
      }),
    ),
  );
  return { state: tickN(next, 1), totalCost: quote.totalCost, laaCost: quote.laaCost };
}

function buildStationInsert(
  state: GameState,
  segmentId: string,
  alongM: number,
  tracks = 2,
  name = 'Stasiun Tengah',
): ApplyCommandResult {
  const seg = state.segments.find((candidate) => candidate.id === segmentId);
  const coord = seg ? seg.from : A;
  return run(state, {
    cmdId: `st-${(cmdSeq += 1)}`,
    type: 'buildStation',
    coord,
    mode: 'KRL',
    name,
    expectedCost: stationBuildPrice(state.meta.difficulty, tracks),
    tracks,
    splitSegmentId: segmentId,
    alongM,
  });
}

function regionWithWater(): RegionData {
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
    geo: { land: [land], water: [water], dense: [] } as RegionData['geo'],
  };
}

describe('Tahap 4A — gardu otomatis saat memasang LAA', () => {
  it('GS-5.1 segmen ≤12 km: 1 gardu di node ujung non-stasiun, LAA berdaya setelah selesai', () => {
    let s = buildLine(sandboxGame(), A, { lng: 106.84, lat: -6.2 });
    expect(s.segments).toHaveLength(1);
    const seg = s.segments[0]!;
    const before = s.gardus.length;
    const quote = computeInstallLaaQuote(s, seg.id, { autoPlaceGardu: true });
    expect(quote.garduCount).toBe(1);
    expect(quote.placements).toHaveLength(1);
    expect(quote.placements[0]?.mode).toBe('node');
    expect(quote.totalCost).toBe(quote.laaCost + garduBuildCost('Normal'));
    expect(quote.alreadyCovered).toBe(false);

    const res = installLaa(s, seg.id, true);
    s = res.state;
    expect(s.segments).toHaveLength(1);
    expect(s.gardus).toHaveLength(before + 1);
    expect(s.gardus[0]?.status).toBe('active');
    const placedNodeId = quote.placements[0]?.nodeId;
    expect(s.gardus[0]?.nodeId).toBe(placedNodeId);
    expect(seg.fromNodeId !== undefined && seg.toNodeId !== undefined).toBe(true);
    // Kedua ujung bukan stasiun/depo → tie-break ID node lebih kecil.
    expect(placedNodeId).toBe([seg.fromNodeId, seg.toNodeId].sort()[0]);
    const segLaa = s.segLaa.filter((laa) => laa.segmentId === seg.id);
    expect(segLaa).toHaveLength(1);
    expect(segLaa[0]?.status).toBe('active');
    expect(segLaa[0]?.powered).toBe(true);
    expect(s.segments[0]?.electrified).toBe(true);
  });

  it('GS-5.2 target sudah tercakup gardu tetangga: 0 gardu baru, biaya = biaya LAA saja', () => {
    let s = buildLine(sandboxGame(), A, { lng: 106.81, lat: -6.2 });
    const firstSegId = s.segments[0]!.id;
    const first = installLaa(s, firstSegId, true);
    s = first.state;
    const garduId = s.gardus[0]!.id;

    // Bangun segmen kedua menyambung di ujung pertama (≈1 km).
    const b: Coord = { lng: 106.81, lat: -6.2 };
    const c: Coord = { lng: 106.82, lat: -6.2 };
    s = buildLine(s, b, c);
    expect(s.segments).toHaveLength(2);
    const second = s.segments.find((seg) => seg.id !== firstSegId)!;
    const quote = computeInstallLaaQuote(s, second.id, { autoPlaceGardu: true });
    expect(quote.alreadyCovered).toBe(true);
    expect(quote.coveringGarduId).toBe(garduId);
    expect(quote.garduCount).toBe(0);
    expect(quote.totalCost).toBe(quote.laaCost);
    const preview = autoGarduPreviewTextUi(quote);
    expect(preview).toContain(`sudah terjangkau Gardu ${garduId}`);

    const res = installLaa(s, second.id, true);
    s = res.state;
    expect(s.gardus).toHaveLength(1);
    expect(s.segments).toHaveLength(2);
    expect(s.segLaa.find((laa) => laa.segmentId === second.id)?.powered).toBe(true);
  });

  it('GS-5.3 segmen >12 km: split di tengah, 1 gardu, LAA dua pecahan konservasi biaya & berdaya', () => {
    const end = destinationPoint(A, Math.PI / 2, 15_000);
    let s = buildLine(sandboxGame(), A, end);
    expect(s.segments).toHaveLength(1);
    const seg = s.segments[0]!;
    expect(seg.lengthM).toBeGreaterThan(GARDU_POWER_RADIUS_M);
    const parentCost = seg.buildCost;
    const parentGeometry = seg.geometry ? [...seg.geometry] : [seg.from, seg.to];

    const quote = computeInstallLaaQuote(s, seg.id, { autoPlaceGardu: true });
    expect(quote.garduCount).toBe(1);
    const placement = quote.placements[0]!;
    expect(placement.mode).toBe('split');
    expect(placement.ratio).toBe(0.5);
    expect(placement.alongM).toBeCloseTo(seg.lengthM / 2, 0);
    const est = estimateLaa(seg, s.meta.difficulty, s.sandbox.instantConstruction);
    expect(quote.laaCost).toBe(est.cost);
    expect(quote.totalCost).toBe(est.cost + garduBuildCost('Normal'));

    s = installLaa(s, seg.id, true).state;
    expect(s.segments).toHaveLength(2);
    const segA = s.segments.find((candidate) => candidate.id === seg.id)!;
    const segB = s.segments.find((candidate) => candidate.id !== seg.id)!;
    expect(segA.toNodeId).toBe(segB.fromNodeId);
    const splitNode = s.nodes.find((node) => node.id === segA.toNodeId)!;
    expect(segA.geometry?.at(-1)).toBe(splitNode.coord);
    expect(segB.geometry?.[0]).toBe(splitNode.coord);
    expect(splitNode.coord).toBe(s.gardus[0]?.coord);
    expect(parentGeometry.at(-1)).toEqual(segB.geometry?.at(-1));
    expect(parentGeometry[0]).toEqual(segA.geometry?.[0]);
    expect(segA.lengthM + segB.lengthM).toBeCloseTo(seg.lengthM, 3);
    expect(segA.lengthM).toBeCloseTo(segB.lengthM, 3);
    expect(segA.buildCost + segB.buildCost).toBe(parentCost);
    expect(segA.tracks).toBe(seg.tracks);
    expect(segA.status).toBe('active');
    expect(segB.status).toBe('active');

    // LAA dipecah ke kedua pecahan dengan biaya konservasi eksak.
    const laaA = s.segLaa.find((laa) => laa.segmentId === segA.id);
    const laaB = s.segLaa.find((laa) => laa.segmentId === segB.id);
    expect(laaA?.status).toBe('active');
    expect(laaB?.status).toBe('active');
    expect((laaA?.buildCost ?? 0) + (laaB?.buildCost ?? 0)).toBe(Math.round(est.cost));
    expect(laaA?.powered).toBe(true);
    expect(laaB?.powered).toBe(true);
    expect(s.gardus).toHaveLength(1);
    expect(s.gardus[0]?.status).toBe('active');
    expect(validateState(s).ok).toBe(true);
  });

  it('GS-5.4 autoPlaceGardu=false (default engine): tanpa gardu & LAA tidak berdaya', () => {
    let s = buildLine(sandboxGame(), A, { lng: 106.84, lat: -6.2 });
    const seg = s.segments[0]!;
    const est = estimateLaa(seg, s.meta.difficulty, s.sandbox.instantConstruction);
    const quote = computeInstallLaaQuote(s, seg.id, { autoPlaceGardu: false });
    expect(quote.garduCount).toBe(0);
    expect(quote.totalCost).toBe(est.cost);
    const res = installLaa(s, seg.id, false);
    s = res.state;
    expect(s.gardus).toHaveLength(0);
    expect(s.segments).toHaveLength(1);
    expect(s.segLaa[0]?.status).toBe('active');
    expect(s.segLaa[0]?.powered).toBe(false);
    // State baru tanpa field autoPlaceGardu: default engine false, harga = biaya LAA saja, tanpa gardu.
    const fresh = buildLine(sandboxGame(), A, { lng: 106.84, lat: -6.2 });
    const freshSeg = fresh.segments[0]!;
    const freshEst = estimateLaa(freshSeg, fresh.meta.difficulty, fresh.sandbox.instantConstruction);
    const plainBuilt = expectOk(
      run(fresh, cmd({ type: 'buildLaa', segmentId: freshSeg.id, expectedCost: freshEst.cost })),
    );
    const plain = tickN(plainBuilt, 1);
    expect(plain.gardus).toHaveLength(0);
    expect(plain.segments).toHaveLength(1);
    expect(plain.segLaa[0]?.status).toBe('active');
    expect(plain.segLaa[0]?.powered).toBe(false);
  });

  it('GS-5.5 harga tidak cocok (expectedCost tanpa gardu) ditolak price-mismatch', () => {
    const s = buildLine(sandboxGame(), A, { lng: 106.84, lat: -6.2 });
    const seg = s.segments[0]!;
    const est = estimateLaa(seg, s.meta.difficulty, s.sandbox.instantConstruction);
    const mismatch = run(
      s,
      cmd({ type: 'buildLaa', segmentId: seg.id, expectedCost: est.cost, autoPlaceGardu: true }),
    );
    expect(mismatch.result).toMatchObject({ ok: false, code: 'price-mismatch' });
    expect(s).toEqual(s);
  });
});

describe('Tahap 4A — sisip stasiun di tengah segmen rel', () => {
  it('GS-5.6 double track 10 km @40%: 4+6 km tetap 2 jalur, LAA berdaya, blok 350 m, topologi & koridor terpisah', () => {
    const end = destinationPoint(A, Math.PI / 2, 10_000);
    let s = buildLine(sandboxGame(), A, end, 2);
    expect(s.segments).toHaveLength(1);
    const parent = s.segments[0]!;
    expect(parent.tracks).toBe(2);
    const parentLength = parent.lengthM;
    const parentBuildCost = parent.buildCost;
    // LAA + gardu otomatis dulu agar kedua pecahan wajib mewarisi daya.
    s = installLaa(s, parent.id, true).state;
    expect(s.segLaa.find((laa) => laa.segmentId === parent.id)?.powered).toBe(true);
    const parentLaa = s.segLaa.find((laa) => laa.segmentId === parent.id)!;
    const parentLaaCost = parentLaa.buildCost;
    const parentLaaId = parentLaa.id;
    const networkVersionBefore = s.networkVersion;

    const alongM = parentLength * 0.4;
    const res = buildStationInsert(s, parent.id, alongM, 2, 'Stasiun Tengah');
    expect(res.result).toMatchObject({ ok: true });
    s = res.state;
    expect(s.networkVersion).toBe(networkVersionBefore + 1);
    expect(s.stations).toHaveLength(1);
    const station = s.stations[0]!;
    expect(station.status).toBe('constructing');
    expect(s.stationVersion).toBeGreaterThan(0);
    // Segmen sudah terpecah sejak command (proyek stasiun queued).
    expect(s.segments).toHaveLength(2);
    const segA = s.segments.find((seg) => seg.id === parent.id)!;
    const segB = s.segments.find((seg) => seg.id !== parent.id)!;
    expect(segA.lengthM).toBeCloseTo(parentLength * 0.4, 2);
    expect(segB.lengthM).toBeCloseTo(parentLength * 0.6, 2);
    expect(segA.lengthM + segB.lengthM).toBeCloseTo(parentLength, 3);
    expect(segA.tracks).toBe(2);
    expect(segB.tracks).toBe(2);
    expect(segA.buildCost + segB.buildCost).toBe(parentBuildCost);
    expect(segA.geometry?.at(-1)).toBe(segB.geometry?.[0]);
    expect(segA.geometry?.at(-1)).toEqual(station.coord);
    const stationNode = s.nodes.find((node) => node.id === station.nodeId)!;
    expect(stationNode.kind).toBe('station');
    expect(stationNode.stationId).toBe(station.id);
    expect(stationNode.coord).toEqual(station.coord);
    // LAA aktif direplikasi ke kedua pecahan, biaya konservasi eksak.
    const laaA = s.segLaa.find((laa) => laa.segmentId === segA.id)!;
    const laaB = s.segLaa.find((laa) => laa.segmentId === segB.id)!;
    expect(laaA.id).toBe(parentLaaId);
    expect(laaB.id).not.toBe(parentLaaId);
    expect(laaA.status).toBe('active');
    expect(laaB.status).toBe('active');
    expect(laaA.buildCost! + laaB.buildCost!).toBe(parentLaaCost);

    s = tickN(s, 1);
    const activeStation = s.stations.find((candidate) => candidate.id === station.id)!;
    expect(activeStation.status).toBe('active');
    expect(activeStation.constructionProjectId).toBeNull();
    const liveA = s.segments.find((seg) => seg.id === segA.id)!;
    const liveB = s.segments.find((seg) => seg.id === segB.id)!;
    expect(liveA.status).toBe('active');
    expect(liveB.status).toBe('active');
    expect(liveA.tracks).toBe(2);
    expect(liveB.tracks).toBe(2);
    expect(s.segLaa.find((laa) => laa.segmentId === liveA.id)?.powered).toBe(true);
    expect(s.segLaa.find((laa) => laa.segmentId === liveB.id)?.powered).toBe(true);

    // Blok otomatis 350 m untuk kedua segmen double track teraliri listrik.
    for (const segId of [liveA.id, liveB.id]) {
      const info = buildTrackInspectorData(s, segId);
      expect(info?.blockMode).toBe('auto-block-350');
      const blocks = s.signaling.blocks.filter(
        (block) => block.segmentId === segId && block.blockMode === 'auto-block-350',
      );
      expect(blocks.length).toBeGreaterThan(1);
      // Blok 350 m; sisa < 100 m digabung ke blok sebelumnya (AUTO_BLOCK_MIN_TAIL_M).
      expect(Math.max(...blocks.map((block) => block.lengthM))).toBeLessThanOrEqual(
        AUTO_BLOCK_LENGTH_M + AUTO_BLOCK_MIN_TAIL_M + 1e-6,
      );
      expect(blocks.some((block) => Math.abs(block.lengthM - AUTO_BLOCK_LENGTH_M) < 1e-3)).toBe(true);
    }

    // Topologi stasiun lengkap saat aktif.
    const topo = s.signaling.stationTopologies[station.id];
    expect(topo).toBeDefined();
    expect(topo?.platformBlockIds.length ?? 0).toBeGreaterThan(0);
    expect(topo?.throughBlockIds.length ?? 0).toBeGreaterThan(0);
    expect(topo?.entrySignalIds.length ?? 0).toBeGreaterThan(0);
    expect(topo?.exitSignalIds.length ?? 0).toBeGreaterThan(0);
    expect(topo?.runningHand).toBe(RUNNING_HAND);

    // Koridor rel kini berhenti di stasiun (dua anchor).
    const corridorA = findCorridorFromSegment(s, liveA.id);
    const corridorB = findCorridorFromSegment(s, liveB.id);
    expect(corridorA?.anchorEnd.kind).toBe('station');
    expect(corridorA?.anchorEnd.name).toBe(activeStation.name);
    expect(corridorA?.segmentIds).not.toContain(liveB.id);
    expect(corridorB?.anchorStart.kind).toBe('station');
    expect(corridorB?.anchorStart.name).toBe(activeStation.name);
    expect(corridorB?.segmentIds).not.toContain(liveA.id);
    expect(validateState(s).ok).toBe(true);
  });

  it('GS-5.7 single track: sisip stasiun mempertahankan 1 jalur pada kedua pecahan & koridor terpisah', () => {
    const end = destinationPoint(A, Math.PI / 2, 8_000);
    let s = buildLine(sandboxGame(), A, end, 1);
    const parent = s.segments[0]!;
    const res = buildStationInsert(s, parent.id, parent.lengthM / 2, 2, 'Stasiun Tunggal');
    expect(res.result).toMatchObject({ ok: true });
    s = tickN(res.state, 1);
    expect(s.segments).toHaveLength(2);
    expect(s.segments.every((seg) => seg.tracks === 1)).toBe(true);
    const station = s.stations[0]!;
    expect(station.status).toBe('active');
    const corridor = findCorridorFromSegment(s, parent.id);
    expect(corridor?.segmentCount).toBe(1);
    expect(corridor?.anchorEnd.kind).toBe('station');
    expect(s.signaling.stationTopologies[station.id]).toBeDefined();
    expect(validateState(s).ok).toBe(true);
  });

  it('GS-5.8 menolak: segmen non-aktif/upgrading, terlalu dekat ujung, LAA berjalan, kereta uji, air, depo dekat', () => {
    const end = destinationPoint(A, Math.PI / 2, 10_000);
    const base = buildLine(sandboxGame(), A, end, 2);
    const seg = base.segments[0]!;

    // Terlalu dekat ujung (< MIN_STATION_SPLIT_MARGIN_M).
    const tooCloseEnd = buildStationInsert(base, seg.id, MIN_STATION_SPLIT_MARGIN_M - 50);
    expect(tooCloseEnd.result).toMatchObject({ ok: false, code: 'validation-failed' });
    expect(expectFail(tooCloseEnd)).toContain(`${MIN_STATION_SPLIT_MARGIN_M} m`);
    expect(base.segments).toHaveLength(1);

    // Segmen tidak aktif.
    const constructing: GameState = {
      ...base,
      segments: base.segments.map((candidate) => ({ ...candidate, status: 'constructing' as const })),
    };
    const nonActive = buildStationInsert(constructing, seg.id, seg.lengthM / 2);
    expect(nonActive.result).toMatchObject({ ok: false, code: 'invalid-state' });
    expect(expectFail(nonActive)).toContain('aktif');

    // Segmen sedang di-upgrade.
    const upgrading: GameState = {
      ...base,
      segments: base.segments.map((candidate) => ({ ...candidate, upgrade: {} as Segment['upgrade'] })),
    };
    const upgradeFail = buildStationInsert(upgrading, seg.id, seg.lengthM / 2);
    expect(upgradeFail.result).toMatchObject({ ok: false, code: 'invalid-state' });
    expect(expectFail(upgradeFail)).toContain('upgrade');

    // Proyek LAA berjalan.
    const withLaAProject = expectOk(
      run(base, cmd({ type: 'buildLaa', segmentId: seg.id, autoPlaceGardu: false })),
    );
    const laaBusy = buildStationInsert(withLaAProject, seg.id, seg.lengthM / 2);
    expect(laaBusy.result).toMatchObject({ ok: false, code: 'invalid-state' });
    expect(expectFail(laaBusy)).toContain('LAA');

    // Kereta uji / rute aktif memakai segmen.
    const spawned = expectOk(
      run(base, {
        cmdId: `probe-${(cmdSeq += 1)}`,
        type: 'spawnProbeTrain',
        segmentId: seg.id,
        direction: 'fwd',
        name: 'Uji Sisip',
      }),
    );
    expect(spawned.signaling.testProbes).toHaveLength(1);
    const probeBusy = buildStationInsert(spawned, seg.id, seg.lengthM / 2);
    expect(probeBusy.result).toMatchObject({ ok: false, code: 'invalid-state' });
    expect(expectFail(probeBusy)).toMatch(/kereta uji|rute aktif/);

    // Terlalu dekat depo (< DEPOT_MIN_DISTANCE_M) — titik sisip di darat, nama & biaya valid.
    const midCoord = destinationPoint(A, Math.PI / 2, seg.lengthM / 2);
    const withDepot: GameState = {
      ...base,
      depots: [
        {
          ...(base.depots[0] ?? {
            id: 'dp-uji',
            name: 'Depo Uji',
            coord: midCoord,
            kind: 'small' as const,
            status: 'active' as const,
            capacityKva: 1,
            slots: 6,
            builtAtTick: 0,
            constructionProjectId: null,
            nodeId: 'node-depo-uji',
            upgrades: [],
            condition: 100,
            buildCost: 1,
            upgradingProjectId: null,
            isUpgrading: false,
          }),
          id: 'dp-uji',
          name: 'Depo Uji',
          coord: midCoord,
          status: 'active' as const,
        },
      ],
    };
    const depotFail = buildStationInsert(withDepot, seg.id, seg.lengthM / 2);
    expect(depotFail.result).toMatchObject({ ok: false, code: 'validation-failed' });
    expect(expectFail(depotFail)).toContain('Depo Uji');

    // Penolakan wilayah: titik sisip di perairan (RegionData).
    // Region uji punya teluk air 106.90..106.92, lat -6.30..-5.95; segmen 6,6 km dari barat ke timur
    // melintasinya dengan titik tengah tepat di perairan.
    const region = regionWithWater();
    const inletStart: Coord = { lng: 106.88, lat: -6.2 };
    const inletEnd: Coord = { lng: 106.94, lat: -6.2 };
    const inlet = buildLine(sandboxGame(), inletStart, inletEnd, 1);
    const inletSeg = inlet.segments[0]!;
    const alongWater = inletSeg.lengthM / 2;
    const waterFail = run(
      inlet,
      {
        cmdId: `st-${(cmdSeq += 1)}`,
        type: 'buildStation',
        coord: inletSeg.from,
        mode: 'KRL',
        name: 'Stasiun Air',
        expectedCost: stationBuildPrice('Normal', 2),
        tracks: 2,
        splitSegmentId: inletSeg.id,
        alongM: alongWater,
      },
      region,
    );
    expect(waterFail.result).toMatchObject({ ok: false, code: 'validation-failed' });
    expect(expectFail(waterFail)).toContain('daratan');
  });

  it('GS-5.9 roundtrip save skema 5 & invariant setelah split gardu + sisip stasiun', () => {
    expect(SAVE_SCHEMA_VERSION).toBe(9);
    const end = destinationPoint(A, Math.PI / 2, 15_000);
    let s = buildLine(sandboxGame(), A, end, 2);
    const seg = s.segments[0]!;
    s = installLaa(s, seg.id, true).state;
    const longest = s.segments.slice().sort((a, b) => b.lengthM - a.lengthM)[0]!;
    const res = buildStationInsert(s, longest.id, longest.lengthM / 2, 2, 'Stasiun Save');
    expect(res.result).toMatchObject({ ok: true });
    s = tickN(res.state, 1);
    expect(validateState(s).ok).toBe(true);
    const json = serializeState(s);
    const loaded = deserializeState(json);
    expect(loaded.ok).toBe(true);
    if (!loaded.ok) return;
    expect(loaded.schemaVersion).toBe(SAVE_SCHEMA_VERSION);
    expect(loaded.migratedFrom).toBeNull();
    expect(validateState(loaded.state).ok).toBe(true);
    expect(JSON.stringify(loaded.state)).toBe(JSON.stringify(s));
    expect(loaded.state.stations.some((station) => station.name === 'Stasiun Save')).toBe(true);
  });
});

describe('Tahap 4A — geometri SM-6 & paritas cermin UI', () => {
  it('GS-5.10 split gardu otomatis lurus & miring 15°: sambungan kontinual tanpa patahan, panjang total utuh', () => {
    for (const bearingDeg of [90, 105]) {
      const end = destinationPoint(A, (bearingDeg * Math.PI) / 180, 15_000);
      let s = buildLine(sandboxGame(), A, end, 1);
      const seg = s.segments[0]!;
      const originalLength = seg.lengthM;
      const originalEnd = seg.to;
      s = installLaa(s, seg.id, true).state;
      expect(s.segments).toHaveLength(2);
      const segA = s.segments.find((candidate) => candidate.id === seg.id)!;
      const segB = s.segments.find((candidate) => candidate.id !== seg.id)!;
      expect(segA.geometry?.at(-1)).toBe(segB.geometry?.[0]);
      expect(segA.to).toEqual(segB.from);
      expect(segA.lengthM + segB.lengthM).toBeCloseTo(originalLength, 0);
      expect(segB.to.lng).toBeCloseTo(originalEnd.lng, 6);
      expect(segB.to.lat).toBeCloseTo(originalEnd.lat, 6);
      // Arah kedua pecahan segaris (tanpa tekukan): selisih sudut ≈ 0.
      const dirA = Math.atan2(segA.to.lat - segA.from.lat, segA.to.lng - segA.from.lng);
      const dirB = Math.atan2(segB.to.lat - segB.from.lat, segB.to.lng - segB.from.lng);
      expect(Math.abs(dirA - dirB)).toBeLessThan(1e-6);
    }
  });

  it('GS-5.11 paritas planner/kutipan engine vs cermin UI + teks pratinjau', () => {
    const end = destinationPoint(A, Math.PI / 2, 15_000);
    const longState = buildLine(sandboxGame(), A, end);
    const longSeg = longState.segments[0]!;
    const enginePlan = planAutoGarduForSegments(longState, [longSeg.id]);
    const uiPlan = planAutoGarduForSegmentsUi(longState, [longSeg.id]);
    expect(uiPlan.garduCount).toBe(enginePlan.garduCount);
    expect(uiPlan.garduCost).toBe(enginePlan.garduCost);
    expect(uiPlan.laaCost).toBe(enginePlan.laaCost);
    expect(uiPlan.totalCost).toBe(enginePlan.totalCost);
    expect(uiPlan.covered).toBe(enginePlan.covered);
    expect(uiPlan.placements.map((p) => p.mode)).toEqual(enginePlan.placements.map((p) => p.mode));
    expect(uiPlan.placements[0]?.alongM).toBeCloseTo(enginePlan.placements[0]?.alongM ?? -1, 6);
    expect(uiPlan.placements[0]?.ratio).toBe(enginePlan.placements[0]?.ratio);
    expect(uiPlan.placements[0]?.coord.lng).toBeCloseTo(enginePlan.placements[0]?.coord.lng ?? NaN, 9);
    expect(uiPlan.placements[0]?.coord.lat).toBeCloseTo(enginePlan.placements[0]?.coord.lat ?? NaN, 9);

    const engineQuote = computeInstallLaaQuote(longState, longSeg.id, { autoPlaceGardu: true });
    const uiQuote = computeInstallLaaQuoteUi(longState, longSeg.id, { autoPlaceGardu: true });
    expect(uiQuote.laaCost).toBe(engineQuote.laaCost);
    expect(uiQuote.laaDays).toBe(engineQuote.laaDays);
    expect(uiQuote.laaTicks).toBe(engineQuote.laaTicks);
    expect(uiQuote.garduUnitCost).toBe(engineQuote.garduUnitCost);
    expect(uiQuote.garduCount).toBe(engineQuote.garduCount);
    expect(uiQuote.garduCost).toBe(engineQuote.garduCost);
    expect(uiQuote.totalCost).toBe(engineQuote.totalCost);
    expect(uiQuote.alreadyCovered).toBe(engineQuote.alreadyCovered);
    const preview = autoGarduPreviewTextUi(uiQuote);
    expect(preview).toContain('Pasang LAA');
    expect(preview).toContain('1 Gardu Otomatis');
    expect(preview).toContain('Total');
    expect(autoGarduPlacementTextUi(uiQuote)).toBe('Gardu otomatis di tengah segmen (+ pemecahan segmen)');
    for (const [id, quote] of [
      [longSeg.id, engineQuote],
      [longSeg.id, uiQuote],
    ] as const) {
      expect(id).toBe(longSeg.id);
      expect(quote.totalCost).toBe(engineQuote.laaCost + garduBuildCost('Normal'));
    }

    // Segmen pendek ≤12 km → penempatan node; cermin UI = engine.
    const shortState = buildLine(sandboxGame(), A, { lng: 106.84, lat: -6.2 });
    const shortSeg = shortState.segments[0]!;
    const shortPlanEngine = planAutoGarduForSegments(shortState, [shortSeg.id]);
    const shortPlanUi = planAutoGarduForSegmentsUi(shortState, [shortSeg.id]);
    expect(shortPlanUi.placements).toHaveLength(1);
    expect(shortPlanUi.placements[0]?.mode).toBe('node');
    expect(shortPlanUi.placements[0]?.nodeId).toBe(shortPlanEngine.placements[0]?.nodeId);
    expect(shortPlanUi.placements[0]?.coord).toEqual(shortPlanEngine.placements[0]?.coord);
    expect(shortPlanUi.totalCost).toBe(shortPlanEngine.totalCost);
    const shortUiQuote = computeInstallLaaQuoteUi(shortState, shortSeg.id, { autoPlaceGardu: true });
    expect(autoGarduPlacementTextUi(shortUiQuote)).toContain('Gardu otomatis di node');
    expect(autoGarduPreviewTextUi(shortUiQuote)).toContain('Gardu Otomatis');

    // Mode OFF: tanpa pratinjau gardu.
    const offQuote = computeInstallLaaQuoteUi(shortState, shortSeg.id, { autoPlaceGardu: false });
    expect(offQuote.garduCount).toBe(0);
    expect(autoGarduPreviewTextUi(offQuote)).toBeNull();
    expect(autoGarduPlacementTextUi(offQuote)).toBeNull();
  });

  it('GS-5.12 PRICE_MISMATCH 0 pada seluruh perintah biaya Tahap 4A (LAA/gardu/stasiun sisip)', () => {
    const end = destinationPoint(A, Math.PI / 2, 10_000);
    const s = buildLine(sandboxGame(), A, end, 2);
    const quote = computeInstallLaaQuote(s, s.segments[0]!.id, { autoPlaceGardu: true });
    const laaResult = run(
      s,
      cmd({
        type: 'buildLaa',
        segmentId: s.segments[0]!.id,
        expectedCost: quote.totalCost,
        autoPlaceGardu: true,
      }),
    );
    expect(laaResult.result).toMatchObject({ ok: true });
    // expectedCost = stationBuildPrice persis; tidak ada mismatch karena toleransi ≤ Rp1.
    const stationCost = stationBuildPrice('Normal', 2);
    const stationResult = run(s, {
      cmdId: `st-${(cmdSeq += 1)}`,
      type: 'buildStation',
      coord: A,
      mode: 'KRL',
      name: 'Harga Pas',
      expectedCost: stationCost,
      tracks: 2,
      splitSegmentId: s.segments[0]!.id,
      alongM: s.segments[0]!.lengthM / 2,
    });
    expect(stationResult.result).toMatchObject({ ok: true });
    // Harga bergeser > Rp1 pada kedua perintah ditolak price-mismatch.
    const driftedLaa = run(
      s,
      cmd({
        type: 'buildLaa',
        segmentId: s.segments[0]!.id,
        expectedCost: quote.totalCost - 2,
        autoPlaceGardu: true,
      }),
    );
    expect(driftedLaa.result).toMatchObject({ ok: false, code: 'price-mismatch' });
    const driftedStation = run(s, {
      cmdId: `st-${(cmdSeq += 1)}`,
      type: 'buildStation',
      coord: A,
      mode: 'KRL',
      name: 'Harga Geser',
      expectedCost: stationCost - 2,
      tracks: 2,
      splitSegmentId: s.segments[0]!.id,
      alongM: s.segments[0]!.lengthM / 2,
    });
    expect(driftedStation.result).toMatchObject({ ok: false, code: 'price-mismatch' });
  });
});
