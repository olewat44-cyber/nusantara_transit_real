import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { SAVE_SCHEMA_VERSION } from '../../src/engine/balance';
import type { Command } from '../../src/engine/commands';
import { estimateLaa, garduBuildCost } from '../../src/engine/electrification/cost';
import { applyCommand, buildSnapshot, createNewGame, tick } from '../../src/engine/engine';
import { buildTrackInspectorData } from '../../src/engine/inspector';
import {
  estimateUpgradeCorridor,
  estimateUpgradeTrack,
  findCorridorFromSegment,
  previewTrackChain,
  stationBuildCost,
} from '../../src/engine/network';
import { deserializeState } from '../../src/engine/save/deserialize';
import { buildNetworkCollections } from '../../src/render/map/networkLayers';
import { serializeState } from '../../src/engine/save/serialize';
import { validateState } from '../../src/engine/save/validate';
import type { GameState, Segment, Station, TrackNode } from '../../src/engine/types';
import { SimHost } from '../../src/worker/simHost';
import type { WorkerToUiMessage } from '../../src/worker/protocol';

let cmdSeq = 0;
function cmd(payload: Record<string, unknown>): Command {
  cmdSeq += 1;
  return { ...payload, cmdId: `cf-${cmdSeq}` } as Command;
}

function run(state: GameState, payload: Record<string, unknown>): GameState {
  const result = applyCommand(state, cmd(payload));
  if (!result.result.ok) throw new Error(`Command gagal (${String(payload.type)}): ${result.result.error}`);
  return result.state;
}

function tryRun(state: GameState, payload: Record<string, unknown>) {
  return applyCommand(state, cmd(payload)).result;
}

function tickN(state: GameState, count: number): GameState {
  let current = state;
  for (let i = 0; i < count; i += 1) current = tick(current).state;
  return current;
}

function offsetCoord(from: { readonly lng: number; readonly lat: number }, distM: number) {
  const mLon = 111_320 * Math.cos((from.lat * Math.PI) / 180);
  return { lng: from.lng + distM / mLon, lat: from.lat };
}


/** Bangun rel single track L meter Stasiun A ↔ Stasiun B + LAA opsional + gardu inline. */
function buildCorridor(totalM: number, garduDistances: ReadonlyArray<number>, withLaa = true): GameState {
  const start = { lng: 106.8, lat: -6.2 };
  const end = offsetCoord(start, totalM);
  let s = createNewGame({
    mode: 'Sandbox',
    difficulty: 'Normal',
    company: 'Uji Koridor',
    seed: 515,
    sandbox: {
      unlimitedMoney: false,
      customCash: 1_000_000_000_000_000,
      instantConstruction: true,
      trackCostsInfoOnly: false,
    },
  });
  s = run(s, {
    type: 'buildStation',
    coord: start,
    mode: 'KRL',
    name: 'Stasiun A',
    tracks: 2,
    expectedCost: stationBuildCost('Normal', 2),
  });
  s = run(s, {
    type: 'buildStation',
    coord: end,
    mode: 'KRL',
    name: 'Stasiun B',
    tracks: 2,
    expectedCost: stationBuildCost('Normal', 2),
  });
  s = tickN(s, 2);
  const plan = previewTrackChain(s, null, { waypoints: [start, end], tracks: 1, structure: 'auto' });
  expect(plan.valid).toBe(true);
  s = run(s, {
    type: 'buildTrackChain',
    request: { waypoints: [start, end], tracks: 1, structure: 'auto', expectedCost: plan.totalCost },
  });
  s = tickN(s, 2);
  const seg = s.segments[0]!;
  if (withLaa) {
    s = run(s, {
      type: 'buildLaa',
      segmentId: seg.id,
      expectedCost: estimateLaa(seg, s.meta.difficulty, true).cost,
    });
    s = tickN(s, 2);
  }
  // Gardu inline sepanjang rel (segmen terus dipecah).
  for (const distM of garduDistances) {
    const targetCoord = offsetCoord(start, distM);
    const segNow = s.segments.find((candidate) => {
      if (candidate.status !== 'active') return false;
      const lo = Math.min(candidate.from.lng, candidate.to.lng);
      const hi = Math.max(candidate.from.lng, candidate.to.lng);
      return targetCoord.lng > lo && targetCoord.lng < hi;
    });
    expect(segNow, `segmen untuk gardu ${distM} m`).toBeDefined();
    if (!segNow) continue;
    const towardEast = segNow.to.lng > segNow.from.lng;
    const frac = Math.abs(targetCoord.lng - segNow.from.lng) / Math.max(1e-9, Math.abs(segNow.to.lng - segNow.from.lng));
    const along = towardEast ? frac * segNow.lengthM : (1 - frac) * segNow.lengthM;
    s = run(s, {
      type: 'buildGardu',
      coord: targetCoord,
      segmentId: segNow.id,
      alongM: along,
      expectedCost: garduBuildCost(s.meta.difficulty),
    });
    s = tickN(s, 2);
  }
  return s;
}

function corridorState(withLaa = true): GameState {
  return buildCorridor(16_000, [3_000, 7_000, 12_000], withLaa);
}

function polylineLen(segment: Segment): number {
  const pts = segment.geometry && segment.geometry.length >= 2 ? segment.geometry : [segment.from, segment.to];
  let total = 0;
  for (let i = 1; i < pts.length; i += 1) {
    const a = pts[i - 1]!;
    const b = pts[i]!;
    const dx = (b.lng - a.lng) * 111_320 * Math.cos((((a.lat + b.lat) / 2) * Math.PI) / 180);
    const dy = (b.lat - a.lat) * 111_320;
    total += Math.hypot(dx, dy);
  }
  return total;
}

function upgradeCostSum(state: GameState, segments: ReadonlyArray<Segment>): number {
  return segments.reduce(
    (sum, segment) =>
      sum +
      estimateUpgradeTrack({
        segment,
        difficulty: state.meta.difficulty,
        instantConstruction: true,
        closeTrack: false,
      }).cost,
    0,
  );
}

describe('CF-1 — proporsi biaya split gardu & self-heal save lama', () => {
  it('rel 16 km + LAA dipecah 3 gardu → 4 segmen: lengthM/buildCost/terrainMix/segLaa proporsional & total upgrade = rel utuh', () => {
    const s = corridorState();
    const active = s.segments.filter((seg) => seg.status === 'active').sort((a, b) => a.from.lng - b.from.lng);
    expect(active).toHaveLength(4);
    expect(s.gardus).toHaveLength(3);
    const totalLength = active.reduce((sum, seg) => sum + seg.lengthM, 0);
    expect(totalLength).toBeGreaterThan(15_500);
    expect(totalLength).toBeLessThan(16_500);
    // Panjang tiap pecahan = panjang geometri poliline aktual.
    for (const segment of active) {
      expect(Math.abs(segment.lengthM - polylineLen(segment))).toBeLessThan(0.5);
    }
    // Panjang tidak seragam semua (3+4+5+4 km).
    const lengths = active.map((seg) => Math.round(seg.lengthM));
    expect(new Set(lengths).size).toBeGreaterThan(1);

    // buildCost total = biaya pembangunan rel awal (tidak terduplikasi).
    const parentBuildCost = active.reduce((sum, seg) => sum + seg.buildCost, 0);
    expect(parentBuildCost).toBeGreaterThan(0);
    const laaSegs = active
      .map((seg) => s.segLaa.find((laa) => laa.segmentId === seg.id && laa.status === 'active'))
      .filter((laa): laa is NonNullable<typeof laa> => laa !== undefined);
    expect(laaSegs).toHaveLength(4);
    const laaTotal = laaSegs.reduce((sum, laa) => sum + (laa.buildCost ?? 0), 0);
    // Hanya segmen ber-LAA yang mendapat penyesuaian +25%.
    const fullSynthetic = {
      terrainMix: [{ terrain: 'flat' as const, lengthM: totalLength }],
      structure: 'atGrade' as const,
      electrified: true,
      lengthM: totalLength,
    };
    const fullCost = estimateUpgradeTrack({
      segment: fullSynthetic,
      difficulty: s.meta.difficulty,
      instantConstruction: true,
      closeTrack: false,
    }).cost;
    const piecesCost = upgradeCostSum(s, active);
    // Bukan 4× lipat: selisih pembulatan sangat kecil (≤ Rp 1.000 dari total ~Rp 20 T).
    expect(Math.abs(piecesCost - fullCost)).toBeLessThan(1_000);
    expect(piecesCost).toBeLessThan(fullCost * 1.001);
    expect(laaTotal).toBeGreaterThan(0);
    // terrainMix tiap segmen = panjang aktualnya.
    for (const segment of active) {
      const mixTotal = segment.terrainMix.reduce((sum, share) => sum + share.lengthM, 0);
      expect(Math.abs(mixTotal - segment.lengthM)).toBeLessThan(1);
    }
  });

  it('rel 16 km tanpa LAA dipecah 3 gardu → total upgradeCost 4 pecahan = rel utuh (bukan 4×)', () => {
    const s = corridorState(false);
    const active = s.segments.filter((seg) => seg.status === 'active').sort((a, b) => a.from.lng - b.from.lng);
    expect(active).toHaveLength(4);
    expect(s.segLaa).toHaveLength(0);
    const totalLength = active.reduce((sum, seg) => sum + seg.lengthM, 0);
    const fullCost = estimateUpgradeTrack({
      segment: {
        terrainMix: [{ terrain: 'flat', lengthM: totalLength }],
        structure: 'atGrade',
        electrified: false,
        lengthM: totalLength,
      },
      difficulty: s.meta.difficulty,
      instantConstruction: true,
      closeTrack: false,
    }).cost;
    const piecesCost = upgradeCostSum(s, active);
    expect(Math.abs(piecesCost - fullCost)).toBeLessThan(1_000);
    // Total buildCost pecahan = buildCost rel awal 16 km (tidak terduplikasi).
    const buildSum = active.reduce((sum, seg) => sum + seg.buildCost, 0);
    expect(buildSum).toBeGreaterThan(totalLength * 650_000_000);
    expect(buildSum).toBeLessThan(totalLength * 800_000_000);
  });

  it('self-heal save lama: segmen terpecah yang lengthM/buildCost/terrainMix/segLaa disamakan induk dipulihkan saat deserialize', () => {
    const s = corridorState();
    const active = s.segments.filter((seg) => seg.status === 'active').sort((a, b) => a.from.lng - b.from.lng);
    expect(active).toHaveLength(4);
    const parentLen = active.reduce((sum, seg) => sum + seg.lengthM, 0);
    const parentBuildCost = active.reduce((sum, seg) => sum + seg.buildCost, 0);
    const parentLaaCost = active.reduce(
      (sum, seg) => sum + (s.segLaa.find((l) => l.segmentId === seg.id)?.buildCost ?? 0),
      0,
    );
    const expectedLengths = active.map((seg) => seg.lengthM);
    const healthyCost = upgradeCostSum(s, active);

    // Emulasi save lama rusak: setiap pecahan menyalin nilai induk utuh (4×).
    const broken: GameState = {
      ...s,
      segments: s.segments.map((seg) =>
        seg.status === 'active'
          ? {
              ...seg,
              lengthM: parentLen,
              buildCost: parentBuildCost,
              terrainMix: [{ terrain: 'flat', lengthM: parentLen }],
            }
          : seg,
      ),
      segLaa: s.segLaa.map((laa) => {
        const belongs = active.some((seg) => seg.id === laa.segmentId);
        return belongs ? { ...laa, buildCost: parentLaaCost } : laa;
      }),
    };
    const raw = JSON.parse(serializeState(broken)) as {
      schemaVersion: number;
      state: Record<string, unknown>;
    };
    const result = deserializeState(JSON.stringify(raw));
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    const healed = result.state;
    const healedActive = healed.segments
      .filter((seg) => seg.status === 'active')
      .sort((a, b) => a.from.lng - b.from.lng);
    for (let i = 0; i < healedActive.length; i += 1) {
      const seg = healedActive[i]!;
      expect(seg.lengthM).toBeCloseTo(expectedLengths[i]!, 1);
      const mixTotal = seg.terrainMix.reduce((sum, share) => sum + share.lengthM, 0);
      expect(Math.abs(mixTotal - seg.lengthM)).toBeLessThan(1);
    }
    expect(healedActive.reduce((sum, seg) => sum + seg.buildCost, 0)).toBe(parentBuildCost);
    expect(
      healedActive.reduce(
        (sum, seg) => sum + (healed.segLaa.find((l) => l.segmentId === seg.id)?.buildCost ?? 0),
        0,
      ),
    ).toBe(parentLaaCost);
    expect(Math.abs(upgradeCostSum(healed, healedActive) - healthyCost)).toBeLessThan(1_000);
    expect(validateState(healed).ok).toBe(true);
  });
});

describe('CF-2/CF-3 — findCorridorFromSegment, command atomik & UI data', () => {
  it('findCorridorFromSegment melewati 3 gardu inline: 4 segmen terurut, label stasiun, total panjang & single count', () => {
    const s = corridorState();
    const first = s.segments.filter((seg) => seg.status === 'active').sort((a, b) => a.from.lng - b.from.lng)[0]!;
    const corridor = findCorridorFromSegment(s, first.id);
    expect(corridor).not.toBeNull();
    if (!corridor) return;
    expect(corridor.segmentCount).toBe(4);
    expect(corridor.segmentIds).toHaveLength(4);
    expect(corridor.anchorStart.kind).toBe('station');
    expect(corridor.anchorStart.name).toBe('Stasiun A');
    expect(corridor.anchorEnd.kind).toBe('station');
    expect(corridor.anchorEnd.name).toBe('Stasiun B');
    expect(corridor.label).toBe('Stasiun A ↔ Stasiun B');
    expect(corridor.inlineGarduCount).toBe(3);
    expect(corridor.singleCount).toBe(4);
    expect(corridor.doubleCount).toBe(0);
    expect(corridor.totalLengthM).toBeGreaterThan(15_500);
    // Terurut kontinu dari Stasiun A (fromNodeId node stasiun A) ke Stasiun B.
    const segments = corridor.segmentIds.map((id) => s.segments.find((seg) => seg.id === id)!);
    for (let i = 1; i < segments.length; i += 1) {
      const prev = segments[i - 1]!;
      const next = segments[i]!;
      expect(prev.toNodeId === next.fromNodeId || prev.fromNodeId === next.toNodeId).toBe(true);
    }
    // Data inspector memuat koridor + estimasi biaya engine (single source).
    const inspector = buildTrackInspectorData(s, first.id);
    expect(inspector?.corridor).toBeDefined();
    const est = estimateUpgradeCorridor(s, corridor);
    expect(inspector?.corridor?.upgradeTotalCost).toBe(est.totalCost);
    expect(inspector?.corridor?.upgradeLaaAdjustment).toBe(est.laaAdjustment);
    expect(inspector?.corridor?.upgradeBaseCost).toBe(est.baseCost);
    // Jalur tunggal tunggal tanpa jalur alternatif → opsi tutup jalur tidak tersedia.
    expect(inspector?.corridor?.closeTrackAllowed).toBe(false);
  });

  it('upgradeTrackCorridor atomik via SimHost saat paused: 4 segmen sekaligus, PRICE_MISMATCH 0, blok 350 m, 1 progress bar, save/load tetap double', () => {
    let s = corridorState();
    const first = s.segments.filter((seg) => seg.status === 'active').sort((a, b) => a.from.lng - b.from.lng)[0]!;
    const corridor = findCorridorFromSegment(s, first.id)!;
    const est = estimateUpgradeCorridor(s, corridor);
    const cashBefore = s.cash;

    // Harga salah → PRICE_MISMATCH, 0 segmen berubah.
    const mismatchState = applyCommand(
      s,
      cmd({ type: 'upgradeTrackCorridor', segmentId: first.id, closeTrack: false, expectedCost: est.totalCost - 10_000 }),
    );
    expect(mismatchState.result.ok).toBe(false);
    if (!mismatchState.result.ok) expect(mismatchState.result.code).toBe('price-mismatch');
    expect(mismatchState.state).toBe(s);

    // Dana kurang → insufficient-funds, 0 segmen berubah (atomik).
    const poor: GameState = { ...s, cash: 100_000 };
    const rejectResult = applyCommand(
      poor,
      cmd({
        type: 'upgradeTrackCorridor',
        segmentId: first.id,
        closeTrack: false,
        expectedCost: est.totalCost,
      }),
    );
    expect(rejectResult.result.ok).toBe(false);
    if (!rejectResult.result.ok) expect(rejectResult.result.code).toBe('insufficient-funds');
    // Atomik: 0 segmen berubah (tidak setengah ter-upgrade), kas tetap.
    expect(rejectResult.state).toBe(poor);
    expect(poor.segments.filter((seg) => seg.status === 'active').every((seg) => seg.tracks === 1 && seg.upgrade === null)).toBe(true);
    expect(poor.cash).toBe(100_000);

    // Jalankan lewat SimHost dalam keadaan paused.
    let nowMs = 1000;
    const messages: WorkerToUiMessage[] = [];
    const host = new SimHost({ now: () => nowMs, post: (message) => messages.push(message) });
    host.handleMessage({ type: 'init', cmdId: 'init', state: s, regionData: null });
    host.handleMessage({ type: 'setPaused', cmdId: 'pause', paused: true });
    expect(host.isPaused()).toBe(true);
    host.handleMessage(
      cmd({ type: 'upgradeTrackCorridor', segmentId: first.id, closeTrack: false, expectedCost: est.totalCost }) as never,
    );
    const results = messages.filter(
      (m): m is Extract<WorkerToUiMessage, { type: 'commandResult' }> => m.type === 'commandResult',
    );
    const cmdResult = results[results.length - 1];
    expect(cmdResult?.result.ok).toBe(true);
    const afterCommand = host.getState()!;
    expect(afterCommand.cash).toBe(cashBefore - est.totalCost);
    const project = afterCommand.constructionProjects.find(
      (p) => p.kind === 'upgradeTrack' && (p.status === 'queued' || p.status === 'active'),
    );
    expect(project).toBeDefined();
    expect(project?.cost).toBe(est.totalCost);
    expect(project?.payload?.kind).toBe('upgradeTrack');
    if (project?.payload?.kind === 'upgradeTrack') {
      expect(project.payload.targets).toHaveLength(4);
      expect(project.payload.targets?.reduce((sum, target) => sum + target.cost, 0)).toBe(est.totalCost);
    }
    // Semua segmen bertanda upgrade sejak proyek dibuat; belum ada yang tracks=2.
    expect(afterCommand.segments.filter((seg) => seg.status === 'active').every((seg) => seg.upgrade !== null)).toBe(true);
    expect(afterCommand.segments.filter((seg) => seg.status === 'active').every((seg) => seg.tracks === 1)).toBe(true);
    // Durasi realistis (non-instan): total tick berbasis total panjang koridor (bukan paralel 4x),
    // dan snapshot hanya memuat 1 bar progress (di titik tengah koridor).
    const nonInstantBefore = run(s, {
      type: 'updateSandboxOptions',
      patch: { instantConstruction: false },
    });
    const nonInstantAfter = applyCommand(
      nonInstantBefore,
      cmd({ type: 'upgradeTrackCorridor', segmentId: first.id, closeTrack: false, expectedCost: est.totalCost }),
    );
    expect(nonInstantAfter.result.ok).toBe(true);
    const slowProject = nonInstantAfter.state.constructionProjects.find(
      (p) => p.kind === 'upgradeTrack' && (p.status === 'queued' || p.status === 'active'),
    );
    const singleTicks = estimateUpgradeTrack({
      segment: first,
      difficulty: s.meta.difficulty,
      instantConstruction: false,
      closeTrack: false,
    }).totalTicks;
    expect(slowProject?.totalTicks).toBeGreaterThan(singleTicks * 3);
    const snapDuring = buildSnapshot(nonInstantAfter.state, {
      paused: true,
      speed: 1,
      tickMs: 0,
      ticksPerSec: 0,
      timestampRealMs: nowMs,
    });
    expect(snapDuring.constructionProgress).toHaveLength(1);
    expect(snapDuring.constructionProgress[0]?.kind).toBe('upgradeTrack');

    // Selesaikan proyek (instant → totalTicks 0, selesai pada tick berikutnya).
    host.handleMessage({ type: 'setPaused', cmdId: 'unpause', paused: false });
    for (let i = 0; i < 3; i += 1) {
      nowMs += 40;
      host.step();
    }
    const finished = host.getState()!;
    s = finished;
    const activeAfter = s.segments.filter((seg) => seg.status === 'active');
    expect(activeAfter).toHaveLength(4);
    expect(activeAfter.every((seg) => seg.tracks === 2)).toBe(true);
    expect(activeAfter.every((seg) => seg.upgrade === null)).toBe(true);
    for (const segment of activeAfter) {
      const blocks = s.signaling.blocks.filter((block) => block.segmentId === segment.id);
      expect(blocks.length).toBeGreaterThanOrEqual(2);
      expect(blocks.every((block) => block.blockMode === 'auto-block-350')).toBe(true);
    }
    const postCorridor = findCorridorFromSegment(s, first.id)!;
    expect(postCorridor.singleCount).toBe(0);
    expect(postCorridor.doubleCount).toBe(4);
    expect(validateState(s).ok).toBe(true);

    // Save/load roundtrip schema 5: keempat segmen tetap double.
    const loaded = deserializeState(serializeState(s));
    expect(loaded.ok).toBe(true);
    if (!loaded.ok) return;
    expect(loaded.schemaVersion).toBe(SAVE_SCHEMA_VERSION);
    expect(loaded.state.segments.filter((seg) => seg.status === 'active').every((seg) => seg.tracks === 2)).toBe(true);
    expect(validateState(loaded.state).ok).toBe(true);

    // Semua koridor sudah double → command ditolak dengan pesan jelas.
    const allDouble = tryRun(s, {
      type: 'upgradeTrackCorridor',
      segmentId: first.id,
      closeTrack: false,
      expectedCost: 0,
    });
    expect(allDouble.ok).toBe(false);
    if (!allDouble.ok) {
      expect(allDouble.code).toBe('invalid-state');
      expect(allDouble.error).toContain('Seluruh koridor sudah berstatus jalur ganda');
    }
  });

  it('upgrade parsial: segmen 1 sudah double → koridor hanya menagih & meng-upgrade segmen 2..4', () => {
    let s = corridorState();
    const active = s.segments.filter((seg) => seg.status === 'active').sort((a, b) => a.from.lng - b.from.lng);
    const first = active[0]!;
    // Upgrade segmen pertama saja lebih dulu.
    const firstEst = estimateUpgradeTrack({
      segment: first,
      difficulty: s.meta.difficulty,
      instantConstruction: true,
      closeTrack: false,
    });
    s = tickN(
      run(s, { type: 'upgradeTrack', segmentId: first.id, closeTrack: false, expectedCost: firstEst.cost }),
      2,
    );
    expect(s.segments.find((seg) => seg.id === first.id)?.tracks).toBe(2);

    const corridor = findCorridorFromSegment(s, first.id)!;
    expect(corridor.segmentCount).toBe(4);
    expect(corridor.singleCount).toBe(3);
    expect(corridor.doubleCount).toBe(1);
    expect(corridor.singleSegmentIds).not.toContain(first.id);
    const est = estimateUpgradeCorridor(s, corridor);
    const remaining = s.segments.filter(
      (seg) => seg.status === 'active' && corridor.singleSegmentIds.includes(seg.id),
    );
    expect(Math.abs(est.totalCost - upgradeCostSum(s, remaining))).toBeLessThan(1_000);

    const cashBefore = s.cash;
    s = run(s, {
      type: 'upgradeTrackCorridor',
      segmentId: first.id,
      closeTrack: false,
      expectedCost: est.totalCost,
    });
    expect(s.cash).toBe(cashBefore - est.totalCost);
    s = tickN(s, 2);
    const activeAfter = s.segments.filter((seg) => seg.status === 'active');
    expect(activeAfter.every((seg) => seg.tracks === 2)).toBe(true);
    expect(findCorridorFromSegment(s, first.id)?.doubleCount).toBe(4);
    expect(validateState(s).ok).toBe(true);
  });

  it('batas koridor: berhenti di stasiun, depo, ujung buntu, simpang degree ≥ 3, dan aman pada loop melingkar', () => {
    const base = createNewGame({ mode: 'Sandbox', difficulty: 'Normal', company: 'Uji Batas', seed: 616 });
    const mkNode = (id: string, lng: number, over: Partial<TrackNode> = {}): TrackNode => ({
      id,
      coord: { lng, lat: -6.2 },
      kind: 'junction',
      stationId: null,
      depotId: null,
      ...over,
    });
    let seq = 0;
    const mkSeg = (id: string, from: string, to: string, lngA: number, lngB: number): Segment => {
      seq += 1;
      return {
        id,
        fromNodeId: from,
        toNodeId: to,
        from: { lng: lngA, lat: -6.2 },
        to: { lng: lngB, lat: -6.2 },
        tracks: 1,
        structure: 'atGrade',
        status: 'active',
        speedClassKmh: 120,
        speedLimitKmh: 120,
        electrified: true,
        lengthM: Math.abs(lngB - lngA) * 110_000,
        buildCost: 1000 * seq,
        terrainMix: [],
        constructionProjectId: null,
        builtAtTick: 0,
        connectedToStation: true,
        usable: true,
        capacityFactor: 1,
        satisfactionPenaltyPerDay: 0,
        upgrade: null,
      };
    };
    const mkGardu = (id: string, nodeId: string) => ({
      id,
      name: id,
      coord: { lng: 106.8, lat: -6.2 },
      status: 'active' as const,
      capacityKva: 100_000,
      builtAtTick: 0,
      constructionProjectId: null,
      nodeId,
      buildCost: 1,
    });

    // Kasus 1: stasiun A (nSt) — g1 — g3Loop? Buat: stA - g1 - depoNode - buffer? Uji batas depo & buffer & junction.
    const nodes: TrackNode[] = [
      mkNode('nA', 106.8, { kind: 'station', stationId: 'stA' }),
      mkNode('g1', 106.81),
      mkNode('nDep', 106.82, { kind: 'depot', depotId: 'dp1' }),
      mkNode('g2', 106.83),
      mkNode('nJunc', 106.84),
      mkNode('nBranchEnd', 106.84),
      mkNode('nBuffer', 106.85, { kind: 'buffer' }),
    ];
    const segments: Segment[] = [
      mkSeg('s1', 'nA', 'g1', 106.8, 106.81),
      mkSeg('s2', 'g1', 'nDep', 106.81, 106.82),
      mkSeg('s3', 'nDep', 'g2', 106.82, 106.83),
      mkSeg('s4', 'g2', 'nJunc', 106.83, 106.84),
      mkSeg('s5', 'nJunc', 'nBuffer', 106.84, 106.85),
      mkSeg('s6', 'nJunc', 'nBranchEnd', 106.84, 106.84),
    ];
    const stations: Station[] = [
      {
        id: 'stA',
        name: 'Stasiun A',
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
        nodeId: 'nA',
        connectedTrackCount: 1,
      },
    ];
    const depot = {
      id: 'dp1',
      name: 'Depo Uji',
      coord: { lng: 106.82, lat: -6.2 },
      kind: 'small' as const,
      status: 'active' as const,
      slots: 6,
      builtAtTick: 0,
      constructionProjectId: null,
      upgradingProjectId: null,
      nodeId: 'nDep',
      buildCost: 1,
    };
    const state1: GameState = {
      ...base,
      nodes,
      segments,
      stations,
      depots: [depot],
      gardus: [mkGardu('gd1', 'g1'), mkGardu('gd2', 'g2'), mkGardu('gdJunc', 'nJunc')],
    };
    // Transisi nJunc degree 3 + gardu → bukan inline pass-through: berhenti di nJunc.
    const c1 = findCorridorFromSegment(state1, 's4')!;
    // g2 inline (degree 2 + gardu) dilewati; nDep (depo) dan nJunc (degree 3) menghentikan koridor.
    expect(c1.segmentIds).toEqual(['s3', 's4']);
    expect(c1.segmentIds).not.toContain('s2');
    expect(c1.segmentIds).not.toContain('s5');
    expect(c1.segmentIds).not.toContain('s6');
    expect(c1.anchorStart.kind).toBe('depot');
    expect(c1.anchorStart.name).toBe('Depo Uji');
    expect(c1.anchorEnd.kind).toBe('junction');
    expect(c1.inlineGarduCount).toBe(1);
    // Rantai stasiun A — g1 — ... : g1 inline dilewati sampai nA (stasiun) berhenti.
    const chainState: GameState = {
      ...state1,
      nodes: [
        mkNode('nA2', 106.8, { kind: 'station', stationId: 'stA' }),
        mkNode('g1b', 106.81),
        mkNode('nEnd', 106.82, { kind: 'buffer' }),
      ],
      segments: [
        mkSeg('cs1', 'nA2', 'g1b', 106.8, 106.81),
        mkSeg('cs2', 'g1b', 'nEnd', 106.81, 106.82),
      ],
      depots: [],
      gardus: [mkGardu('gdChain', 'g1b')],
    };
    const chainCorridor = findCorridorFromSegment(chainState, 'cs1')!;
    expect(chainCorridor.segmentIds).toEqual(['cs1', 'cs2']);
    expect(chainCorridor.inlineGarduCount).toBe(1);
    expect(chainCorridor.anchorStart.kind).toBe('station');
    expect(chainCorridor.anchorStart.name).toBe('Stasiun A');
    expect(chainCorridor.anchorEnd.kind).toBe('buffer');

    // Kasus 2: ujung buntu (buffer) — s5 sendirian dari junction ke buffer.
    const c2 = findCorridorFromSegment(state1, 's5')!;
    expect(c2.segmentIds).toEqual(['s5']);
    expect(c2.anchorStart.kind).toBe('junction');
    expect(c2.anchorEnd.kind).toBe('buffer');

    // Kasus 3: loop melingkar 3 node/3 segmen, semua degree 2 + gardu → berhenti aman (tanpa infinite).
    const loopNodes: TrackNode[] = [
      mkNode('l1', 106.9),
      mkNode('l2', 106.91),
      mkNode('l3', 106.905),
    ];
    const loopSegs: Segment[] = [
      mkSeg('ls1', 'l1', 'l2', 106.9, 106.91),
      mkSeg('ls2', 'l2', 'l3', 106.91, 106.905),
      mkSeg('ls3', 'l3', 'l1', 106.905, 106.9),
    ];
    const loopState: GameState = {
      ...base,
      nodes: loopNodes,
      segments: loopSegs,
      stations: [],
      depots: [],
      gardus: [mkGardu('gl1', 'l1'), mkGardu('gl2', 'l2'), mkGardu('gl3', 'l3')],
    };
    const c3 = findCorridorFromSegment(loopState, 'ls1');
    expect(c3).not.toBeNull();
    if (c3) {
      expect(c3.segmentIds.length).toBeLessThanOrEqual(3);
      expect(new Set(c3.segmentIds).size).toBe(c3.segmentIds.length);
    }
  });
});

describe('CF-6 — audit 14,2 km 4 segmen, layout panel, wiring & highlight koridor', () => {
  it('skenario 14,2 km + LAA dipecah 3 gardu (3,0+3,8+3,6+3,8 km): biaya tiap segmen proporsional & total = rel utuh (selisih ≤ Rp10)', () => {
    const s = buildCorridor(14_200, [3_000, 6_800, 10_400]);
    const active = s.segments
      .filter((seg) => seg.status === 'active')
      .sort((a, b) => a.from.lng - b.from.lng);
    expect(active).toHaveLength(4);
    const lengths = active.map((seg) => seg.lengthM);
    expect(lengths[0]).toBeCloseTo(3_000, -1);
    expect(lengths[1]).toBeCloseTo(3_800, -1);
    expect(lengths[2]).toBeCloseTo(3_600, -1);
    expect(lengths[3]).toBeCloseTo(3_800, -1);
    for (const seg of active) {
      expect(seg.lengthM).toBeLessThan(4_000);
      expect(Math.abs(seg.lengthM - polylineLen(seg))).toBeLessThan(0.5);
    }
    const corridor = findCorridorFromSegment(s, active[0]!.id)!;
    expect(corridor.segmentCount).toBe(4);
    expect(corridor.inlineGarduCount).toBe(3);
    expect(corridor.totalLengthM).toBeGreaterThan(14_150);
    expect(corridor.totalLengthM).toBeLessThan(14_250);
    const est = estimateUpgradeCorridor(s, corridor);
    const unsplit = estimateUpgradeTrack({
      segment: {
        terrainMix: [{ terrain: 'flat', lengthM: corridor.totalLengthM }],
        structure: 'atGrade',
        electrified: true,
        lengthM: corridor.totalLengthM,
      },
      difficulty: s.meta.difficulty,
      instantConstruction: true,
      closeTrack: false,
    });
    // Total koridor = biaya rel utuh 14,2 km (selisih pembulatan ≤ Rp10, bukan 4×).
    expect(Math.abs(est.totalCost - unsplit.cost)).toBeLessThanOrEqual(10);
    expect(est.totalCost).toBeLessThan(unsplit.cost * 1.001);
    // Tiap segmen jauh lebih murah dari total koridor dan proporsional panjangnya.
    const segCosts = active.map((seg) => {
      const one = estimateUpgradeTrack({
        segment: seg,
        difficulty: s.meta.difficulty,
        instantConstruction: true,
        closeTrack: false,
      });
      const expected = (est.totalCost * seg.lengthM) / corridor.totalLengthM;
      expect(one.cost).toBeLessThan(est.totalCost);
      expect(one.cost).toBeLessThan(est.totalCost * 0.35);
      expect(Math.abs(one.cost - expected)).toBeLessThan(10);
      expect(one.laaAdjustment).toBeGreaterThan(0);
      return one.cost;
    });
    // Tidak ada dua segmen dengan panjang berbeda yang jatuh ke harga flat sama.
    expect(segCosts[1]).toBeGreaterThan(segCosts[0]!);
    expect(segCosts[0]).not.toBe(segCosts[2]);
    expect(Math.abs(segCosts[1]! - segCosts[3]!)).toBeLessThan(10);
    expect(segCosts.reduce((sum, cost) => sum + cost, 0)).toBe(est.totalCost);
    expect(
      active.reduce((sum, seg) => {
        const one = estimateUpgradeTrack({
          segment: seg,
          difficulty: s.meta.difficulty,
          instantConstruction: true,
          closeTrack: false,
        });
        return sum + one.laaAdjustment;
      }, 0),
    ).toBe(est.laaAdjustment);
    // Inspector memakai angka engine yang sama untuk tombol koridor.
    const inspector = buildTrackInspectorData(s, active[0]!.id);
    expect(inspector?.corridor?.upgradeTotalCost).toBe(est.totalCost);
    expect(inspector?.corridor?.upgradeBaseCost).toBe(est.baseCost);
    expect(inspector?.corridor?.upgradeLaaAdjustment).toBe(est.laaAdjustment);
  });

  it('upgradeTrackCorridor 14,2 km: instant ON & OFF (paused) mengubah keempat segmen jadi tracks 2 + auto-block-350 & 1 progress bar', () => {
    // ── Instant ON ──
    let instantState = buildCorridor(14_200, [3_000, 6_800, 10_400]);
    const active = instantState.segments
      .filter((seg) => seg.status === 'active')
      .sort((a, b) => a.from.lng - b.from.lng);
    const corridor = findCorridorFromSegment(instantState, active[0]!.id)!;
    const est = estimateUpgradeCorridor(instantState, corridor);
    instantState = run(instantState, {
      type: 'upgradeTrackCorridor',
      segmentId: active[0]!.id,
      closeTrack: false,
      expectedCost: est.totalCost,
    });
    instantState = tickN(instantState, 3);
    for (const seg of instantState.segments.filter((x) => x.status === 'active')) {
      expect(seg.tracks).toBe(2);
      const blocks = instantState.signaling.blocks.filter((b) => b.segmentId === seg.id);
      expect(blocks.length).toBeGreaterThanOrEqual(2);
      expect(blocks.every((b) => b.blockMode === 'auto-block-350')).toBe(true);
    }

    // ── Instant OFF via SimHost paused ──
    let slowBase = buildCorridor(14_200, [3_000, 6_800, 10_400]);
    slowBase = run(slowBase, { type: 'updateSandboxOptions', patch: { instantConstruction: false } });
    const slowActive = slowBase.segments
      .filter((seg) => seg.status === 'active')
      .sort((a, b) => a.from.lng - b.from.lng);
    const slowCorridor = findCorridorFromSegment(slowBase, slowActive[0]!.id)!;
    const slowEst = estimateUpgradeCorridor(slowBase, slowCorridor);
    let nowMs = 1000;
    const messages: WorkerToUiMessage[] = [];
    const host = new SimHost({ now: () => nowMs, post: (message) => messages.push(message) });
    host.handleMessage({ type: 'init', cmdId: 'init', state: slowBase, regionData: null });
    host.handleMessage({ type: 'setPaused', cmdId: 'pause', paused: true });
    host.handleMessage(
      cmd({
        type: 'upgradeTrackCorridor',
        segmentId: slowActive[0]!.id,
        closeTrack: false,
        expectedCost: slowEst.totalCost,
      }) as never,
    );
    const cmdResults = messages.filter(
      (m): m is Extract<WorkerToUiMessage, { type: 'commandResult' }> => m.type === 'commandResult',
    );
    expect(cmdResults[cmdResults.length - 1]?.result.ok).toBe(true);
    const afterCmd = host.getState()!;
    const project = afterCmd.constructionProjects.find(
      (p) => p.kind === 'upgradeTrack' && (p.status === 'queued' || p.status === 'active'),
    );
    expect(project).toBeDefined();
    expect(project!.totalTicks).toBeGreaterThan(1000);
    expect(afterCmd.segments.filter((seg) => seg.status === 'active').every((seg) => seg.upgrade !== null)).toBe(true);
    const snapDuring = buildSnapshot(afterCmd, {
      paused: true,
      speed: 1,
      tickMs: 0,
      ticksPerSec: 0,
      timestampRealMs: nowMs,
    });
    expect(snapDuring.constructionProgress).toHaveLength(1);
    expect(snapDuring.constructionProgress[0]?.id).toBe(project!.id);
    // Selesaikan dengan tick murni → keempat segmen double + 350 m.
    const finished = tickN(afterCmd, project!.totalTicks + 5);
    const finishedActive = finished.segments.filter((seg) => seg.status === 'active');
    expect(finishedActive).toHaveLength(4);
    expect(finishedActive.every((seg) => seg.tracks === 2 && seg.upgrade === null)).toBe(true);
    for (const seg of finishedActive) {
      const blocks = finished.signaling.blocks.filter((b) => b.segmentId === seg.id);
      expect(blocks.length).toBeGreaterThanOrEqual(2);
      expect(blocks.every((b) => b.blockMode === 'auto-block-350')).toBe(true);
    }
    expect(validateState(finished).ok).toBe(true);
    const loaded = deserializeState(serializeState(finished));
    expect(loaded.ok).toBe(true);
    if (loaded.ok) {
      expect(loaded.state.segments.filter((seg) => seg.status === 'active').every((seg) => seg.tracks === 2)).toBe(true);
    }
  });

  it('save lama 14,2 km korup (lengthM/buildCost/terrainMix/segLaa disamakan 14,2 km di 4 segmen) dipulihkan self-heal', () => {
    const healthy = buildCorridor(14_200, [3_000, 6_800, 10_400]);
    const active = healthy.segments
      .filter((seg) => seg.status === 'active')
      .sort((a, b) => a.from.lng - b.from.lng);
    const expectedLengths = active.map((seg) => seg.lengthM);
    const parentLen = active.reduce((sum, seg) => sum + seg.lengthM, 0);
    const parentBuild = active.reduce((sum, seg) => sum + seg.buildCost, 0);
    const parentLaa = active.reduce(
      (sum, seg) => sum + (healthy.segLaa.find((l) => l.segmentId === seg.id)?.buildCost ?? 0),
      0,
    );
    const unsplit = estimateUpgradeTrack({
      segment: {
        terrainMix: [{ terrain: 'flat', lengthM: parentLen }],
        structure: 'atGrade',
        electrified: true,
        lengthM: parentLen,
      },
      difficulty: healthy.meta.difficulty,
      instantConstruction: true,
      closeTrack: false,
    }).cost;
    const broken: GameState = {
      ...healthy,
      segments: healthy.segments.map((seg) =>
        seg.status === 'active'
          ? {
              ...seg,
              lengthM: parentLen,
              buildCost: parentBuild,
              terrainMix: [{ terrain: 'flat', lengthM: parentLen }],
            }
          : seg,
      ),
      segLaa: healthy.segLaa.map((laa) =>
        active.some((seg) => seg.id === laa.segmentId) ? { ...laa, buildCost: parentLaa } : laa,
      ),
    };
    const healedResult = deserializeState(serializeState(broken));
    expect(healedResult.ok).toBe(true);
    if (!healedResult.ok) return;
    const healed = healedResult.state;
    const healedActive = healed.segments
      .filter((seg) => seg.status === 'active')
      .sort((a, b) => a.from.lng - b.from.lng);
    expect(healedActive).toHaveLength(4);
    let healedUpgradeSum = 0;
    for (let i = 0; i < healedActive.length; i += 1) {
      const seg = healedActive[i]!;
      expect(seg.lengthM).toBeCloseTo(expectedLengths[i]!, -1);
      expect(seg.lengthM).toBeLessThan(4_000);
      expect(seg.buildCost).toBeLessThan(parentBuild * 0.35);
      const laa = healed.segLaa.find((l) => l.segmentId === seg.id)!;
      expect(laa.buildCost ?? 0).toBeLessThan(parentLaa * 0.35);
      const one = estimateUpgradeTrack({
        segment: seg,
        difficulty: healed.meta.difficulty,
        instantConstruction: true,
        closeTrack: false,
      });
      expect(one.cost).toBeLessThan(unsplit * 0.35);
      healedUpgradeSum += one.cost;
    }
    expect(healedActive.reduce((sum, seg) => sum + seg.buildCost, 0)).toBe(parentBuild);
    expect(
      healedActive.reduce(
        (sum, seg) => sum + (healed.segLaa.find((l) => l.segmentId === seg.id)?.buildCost ?? 0),
        0,
      ),
    ).toBe(parentLaa);
    expect(Math.abs(healedUpgradeSum - unsplit)).toBeLessThanOrEqual(10);
    expect(validateState(healed).ok).toBe(true);
  });

  it('layout, wiring UI→Worker & highlight koridor: upgrade di atas spesifikasi, KONTEKS PETA tersembunyi, halo 4 segmen + aksen segmen terpilih', () => {
    const panelSrc = readFileSync('src/ui/screens/TrackInspectorPanel.tsx', 'utf8');
    const mapHudSrc = readFileSync('src/ui/screens/MapHud.tsx', 'utf8');
    const appSrc = readFileSync('src/app/App.tsx', 'utf8');
    const controllerSrc = readFileSync('src/app/GameController.ts', 'utf8');
    const simHostSrc = readFileSync('src/worker/simHost.ts', 'utf8');
    const css = readFileSync('src/app/app.css', 'utf8');
    const strings = readFileSync('src/ui/strings.id.ts', 'utf8');
    const layersSrc = readFileSync('src/render/map/networkLayers.ts', 'utf8');

    // Tombol utama koridor memicu command upgradeTrackCorridor (bukan upgradeTrack).
    expect(panelSrc).toContain("kind: 'upgrade-corridor'");
    expect(panelSrc).toContain('onUpgradeTrackCorridor?.(segment.id');
    expect(panelSrc).toContain('data-testid="track-inspector-upgrade-corridor-btn"');
    expect(panelSrc).toContain("'track-inspector-upgrade-single-btn'");
    expect(controllerSrc).toContain("type: 'upgradeTrackCorridor'");
    expect(simHostSrc).toContain("case 'upgradeTrackCorridor'");
    expect(appSrc).toContain('onUpgradeTrackCorridor={handleUpgradeTrackCorridor}');
    // Blok upgrade dipromosikan sebelum Spesifikasi & panel punya area scroll internal.
    const upgradeIdx = panelSrc.indexOf('data-testid="track-inspector-upgrade"');
    const specIdx = panelSrc.indexOf('data-testid="track-inspector-spec"');
    expect(upgradeIdx).toBeGreaterThan(0);
    expect(specIdx).toBeGreaterThan(upgradeIdx);
    expect(panelSrc).toContain('nt-track-inspector__body');
    expect(panelSrc).toContain('track-inspector-corridor-upgrade-scope');
    expect(panelSrc).toContain('track-inspector-single-upgrade-scope');
    // KONTEKS PETA disembunyikan saat inspeksi terbuka.
    expect(mapHudSrc).toContain('inspectorActive');
    expect(mapHudSrc).toContain('nt-hud-right--inspector');
    expect(appSrc).toContain('inspectorActive=');
    expect(css).toContain('.nt-hud-right--inspector');
    expect(css).toMatch(/\.nt-hud-right--inspector \.nt-track-inspector__body \{[^}]*overflow-y:\s*auto/s);
    // Label perbandingan harga & teks koridor Indonesia.
    expect(strings).toContain("trackInspectorUpgradeScopeCorridor: 'Seluruh Koridor'");
    expect(strings).toContain("trackInspectorUpgradeScopeSingle: 'Segmen Ini Saja'");
    expect(strings).toContain("trackInspectorCorridorSubtitleClicked: 'Diklik'");
    expect(strings).toContain("trackInspectorCorridorSingleRemaining: 'jalur tunggal tersisa'");
    expect(strings).toContain("trackInspectorCorridorDoubleRemaining: 'sudah ganda'");
    // Halo koridor kontras 0.45–0.65 + aksen segmen terpilih.
    expect(layersSrc).toContain("'#14B8A6'");
    expect(layersSrc).toContain("'#22D3EE'");
    expect(layersSrc).toMatch(/'line-opacity': \['case', \['==', \['get', 'selected'\], true\], 0\.58, 0\.45\]/);

    // Fitur highlight GeoJSON: 4 segmen koridor, tepat 1 segmen terpilih sebagai aksen.
    const s = buildCorridor(14_200, [3_000, 6_800, 10_400]);
    const active = s.segments
      .filter((seg) => seg.status === 'active')
      .sort((a, b) => a.from.lng - b.from.lng);
    const collections = buildNetworkCollections({
      segments: s.segments,
      stations: s.stations,
      depots: s.depots,
      switches: s.switches,
      segLaa: s.segLaa,
      gardus: s.gardus,
      faults: s.faults,
      corridorHighlightSegmentIds: active.map((seg) => seg.id),
      corridorSelectedSegmentId: active[1]!.id,
    });
    expect(collections.corridorHighlight.features).toHaveLength(4);
    const selectedFeatures = collections.corridorHighlight.features.filter(
      (feature) => feature.properties['selected'] === true,
    );
    expect(selectedFeatures).toHaveLength(1);
    expect(selectedFeatures[0]?.properties['id']).toBe(active[1]!.id);
  });
});
