import { describe, expect, it } from 'vitest';
import { SAVE_SCHEMA_VERSION } from '../../src/engine/balance';
import type { Command } from '../../src/engine/commands';
import { estimateLaa } from '../../src/engine/electrification/cost';
import { garduBuildCost } from '../../src/engine/electrification/cost';
import { applyCommand, createNewGame, tick } from '../../src/engine/engine';
import { estimateUpgradeTrack, previewTrackChain, previewTrackPlan } from '../../src/engine/network';
import { deserializeState } from '../../src/engine/save/deserialize';
import { serializeState } from '../../src/engine/save/serialize';
import { validateState } from '../../src/engine/save/validate';
import { stationBuildCost } from '../../src/engine/network/cost';
import type { Coord, GameState } from '../../src/engine/types';

const A: Coord = { lng: 106.8, lat: -6.2 };
const B: Coord = { lng: 106.82, lat: -6.2 };

let cmdSeq = 0;
function cmd(payload: Record<string, unknown>): Command {
  cmdSeq += 1;
  return { ...payload, cmdId: `dt-${cmdSeq}` } as Command;
}

function ok(result: ReturnType<typeof applyCommand>): GameState {
  if (!result.result.ok) {
    throw new Error(`Command gagal: ${result.result.error} (${String(result.result.code ?? '-')})`);
  }
  return result.state;
}

function run(state: GameState, payload: Record<string, unknown>): GameState {
  return ok(applyCommand(state, cmd(payload)));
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
    company: 'Uji Double Track',
    seed: 4242,
    sandbox: {
      unlimitedMoney: false,
      customCash: 1_000_000_000_000_000,
      instantConstruction: instant,
      trackCostsInfoOnly: false,
    },
  });
}

function buildStations(state: GameState): GameState {
  let s = run(state, {
    type: 'buildStation',
    coord: A,
    mode: 'KRL',
    name: 'Stasiun A',
    tracks: 2,
    expectedCost: stationBuildCost('Normal', 2),
  });
  s = run(s, {
    type: 'buildStation',
    coord: B,
    mode: 'KRL',
    name: 'Stasiun B',
    tracks: 2,
    expectedCost: stationBuildCost('Normal', 2),
  });
  return tickN(s, 2);
}

function buildSingleLine(state: GameState): GameState {
  const plan = previewTrackChain(state, null, { waypoints: [A, B], tracks: 1, structure: 'auto' });
  expect(plan.valid).toBe(true);
  const s = run(state, {
    type: 'buildTrackChain',
    request: { waypoints: [A, B], tracks: 1, structure: 'auto', expectedCost: plan.totalCost },
  });
  return tickN(s, 2);
}

function addLaaAndGarduMid(state: GameState): { state: GameState; segmentIds: string[] } {
  let s = state;
  const seg = s.segments[0]!;
  const est = estimateLaa(seg, s.meta.difficulty, s.sandbox.instantConstruction);
  s = run(s, { type: 'buildLaa', segmentId: seg.id, expectedCost: est.cost });
  s = tickN(s, 2);
  const mid = { lng: (seg.from.lng + seg.to.lng) / 2, lat: (seg.from.lat + seg.to.lat) / 2 };
  s = run(s, {
    type: 'buildGardu',
    coord: mid,
    segmentId: seg.id,
    alongM: seg.lengthM / 2,
    expectedCost: garduBuildCost(s.meta.difficulty),
  });
  s = tickN(s, 2);
  return { state: s, segmentIds: s.segments.map((candidate) => candidate.id) };
}

function upgradeAllSegments(state: GameState): GameState {
  let s = state;
  for (const seg of s.segments) {
    const current = s.segments.find((candidate) => candidate.id === seg.id);
    if (!current || current.tracks !== 1) continue;
    const est = estimateUpgradeTrack({
      segment: current,
      difficulty: s.meta.difficulty,
      instantConstruction: s.sandbox.instantConstruction,
      closeTrack: false,
    });
    s = run(s, {
      type: 'upgradeTrack',
      segmentId: current.id,
      closeTrack: false,
      expectedCost: est.cost,
    });
  }
  const pending = s.constructionProjects.some(
    (project) => project.kind === 'upgradeTrack' && (project.status === 'queued' || project.status === 'active'),
  );
  return pending ? tickN(s, 2) : s;
}

function reload(state: GameState): GameState {
  const json = serializeState(state);
  // Simulasi penuh: string → JSON mentah → string (seperti blob IndexedDB).
  const roundTrip = JSON.stringify(JSON.parse(json) as unknown);
  const result = deserializeState(roundTrip);
  if (!result.ok) throw new Error(`deserialize gagal: ${result.message}`);
  expect(result.schemaVersion).toBe(SAVE_SCHEMA_VERSION);
  return result.state;
}

function blockModeOf(state: GameState, segmentId: string): string[] {
  return [...new Set(state.signaling.blocks.filter((b) => b.segmentId === segmentId).map((b) => b.blockMode))];
}

describe('FX-1 — persistensi double track setelah save/load', () => {
  it('upgrade single → double ber-LAA + gardu (segmen dipecah gardu) bertahan setelah serialize → JSON → deserialize', () => {
    let s = buildStations(sandboxGame());
    s = buildSingleLine(s);
    const powered = addLaaAndGarduMid(s);
    s = powered.state;
    expect(powered.segmentIds).toHaveLength(2); // gardu memecah tengah segmen
    expect(s.gardus).toHaveLength(1);
    expect(s.segLaa.filter((l) => l.status === 'active')).toHaveLength(2);

    s = upgradeAllSegments(s);
    const upgraded = s.segments.map((seg) => ({ id: seg.id, tracks: seg.tracks }));
    expect(upgraded.every((seg) => seg.tracks === 2)).toBe(true);
    for (const id of powered.segmentIds) {
      expect(blockModeOf(s, id)).toEqual(['auto-block-350']);
    }
    expect(s.segments.every((seg) => seg.electrified)).toBe(true);
    expect(s.gardus.every((g) => g.status === 'active')).toBe(true);

    const loaded = reload(s);
    expect(loaded.segments.map((seg) => ({ id: seg.id, tracks: seg.tracks }))).toEqual(upgraded);
    expect(loaded.segments.every((seg) => seg.tracks === 2)).toBe(true);
    expect(loaded.segments.every((seg) => seg.electrified)).toBe(true);
    expect(loaded.gardus).toHaveLength(1);
    expect(loaded.gardus[0]?.status).toBe('active');
    expect(loaded.segLaa.filter((l) => l.status === 'active' && l.powered)).toHaveLength(2);
    for (const id of powered.segmentIds) {
      expect(blockModeOf(loaded, id)).toEqual(['auto-block-350']);
    }
    expect(validateState(loaded).ok).toBe(true);
    expect(validateState(loaded).violations).toHaveLength(0);
  });

  it('upgrade yang sedang berjalan (≈50%) lalu save/load tetap dilanjutkan hingga tracks === 2 & auto-block-350', () => {
    let s = buildStations(sandboxGame());
    s = buildSingleLine(s);
    const powered = addLaaAndGarduMid(s);
    s = powered.state;
    // Matikan konstruksi instan agar proyek upgrade berjalan bertahap.
    s = run(s, { type: 'updateSandboxOptions', patch: { instantConstruction: false } });
    const target = s.segments[0]!;
    const est = estimateUpgradeTrack({
      segment: target,
      difficulty: s.meta.difficulty,
      instantConstruction: false,
      closeTrack: false,
    });
    expect(est.totalTicks).toBeGreaterThan(2);
    s = run(s, {
      type: 'upgradeTrack',
      segmentId: target.id,
      closeTrack: false,
      expectedCost: est.cost,
    });
    s = tickN(s, Math.floor(est.totalTicks / 2));
    const project = s.constructionProjects.find(
      (p) => p.kind === 'upgradeTrack' && p.targetId === target.id,
    );
    expect(project?.status).toBe('active');
    expect(project?.remainingTicks).toBeGreaterThan(0);
    expect(s.segments.find((seg) => seg.id === target.id)?.tracks).toBe(1);

    let loaded = reload(s);
    const loadedProject = loaded.constructionProjects.find(
      (p) => p.kind === 'upgradeTrack' && p.targetId === target.id,
    );
    expect(loadedProject?.remainingTicks).toBe(project?.remainingTicks);
    expect(loaded.segments.find((seg) => seg.id === target.id)?.upgrade).not.toBeNull();

    loaded = tickN(loaded, est.totalTicks + 5);
    expect(loaded.segments.find((seg) => seg.id === target.id)?.tracks).toBe(2);
    expect(blockModeOf(loaded, target.id)).toEqual(['auto-block-350']);
    expect(validateState(loaded).ok).toBe(true);
  });

  it('upgrade selesai lalu gardu memecah segmen double track → save/load tetap 2 jalur & ber-LAA di kedua potongan', () => {
    let s = buildStations(sandboxGame());
    s = buildSingleLine(s);
    const seg = s.segments[0]!;
    const laaEst = estimateLaa(seg, s.meta.difficulty, s.sandbox.instantConstruction);
    s = tickN(run(s, { type: 'buildLaa', segmentId: seg.id, expectedCost: laaEst.cost }), 2);
    s = upgradeAllSegments(s);
    expect(s.segments[0]?.tracks).toBe(2);

    const upSeg = s.segments[0]!;
    const mid = { lng: (upSeg.from.lng + upSeg.to.lng) / 2, lat: (upSeg.from.lat + upSeg.to.lat) / 2 };
    s = run(s, {
      type: 'buildGardu',
      coord: mid,
      segmentId: upSeg.id,
      alongM: upSeg.lengthM / 2,
      expectedCost: garduBuildCost(s.meta.difficulty),
    });
    s = tickN(s, 2);
    expect(s.segments).toHaveLength(2);
    expect(s.segments.every((candidate) => candidate.tracks === 2)).toBe(true);
    expect(s.segLaa.filter((l) => l.status === 'active')).toHaveLength(2);

    const loaded = reload(s);
    expect(loaded.segments).toHaveLength(2);
    expect(loaded.segments.every((candidate) => candidate.tracks === 2)).toBe(true);
    for (const candidate of loaded.segments) {
      expect(blockModeOf(loaded, candidate.id)).toEqual(['auto-block-350']);
    }
    expect(validateState(loaded).ok).toBe(true);
  });

  it('jalur double track yang dibangun langsung (buildTrackChain tracks=2) bertahan setelah save/load', () => {
    let s = buildStations(sandboxGame());
    const plan = previewTrackChain(s, null, { waypoints: [A, B], tracks: 2, structure: 'auto' });
    expect(plan.valid).toBe(true);
    s = tickN(
      run(s, {
        type: 'buildTrackChain',
        request: { waypoints: [A, B], tracks: 2, structure: 'auto', expectedCost: plan.totalCost },
      }),
      2,
    );
    expect(s.segments.every((seg) => seg.tracks === 2)).toBe(true);
    const loaded = reload(s);
    expect(loaded.segments.every((seg) => seg.tracks === 2)).toBe(true);
    expect(validateState(loaded).ok).toBe(true);
  });

  it('pemecahan segmen double track ber-LAA oleh proyek rel baru mereplikasi LAA ke potongan kedua', () => {
    let s = buildStations(sandboxGame());
    let straight = buildSingleLine(s);
    const seg = straight.segments[0]!;
    const laaEst = estimateLaa(seg, s.meta.difficulty, s.sandbox.instantConstruction);
    straight = tickN(run(straight, { type: 'buildLaa', segmentId: seg.id, expectedCost: laaEst.cost }), 2);
    straight = run(straight, {
      type: 'buildGardu',
      coord: seg.from,
      nodeId: straight.nodes.find((n) => Math.abs(n.coord.lng - A.lng) < 1e-9)?.id ?? 'n-1',
      expectedCost: garduBuildCost(straight.meta.difficulty),
    });
    straight = tickN(straight, 2);
    straight = upgradeAllSegments(straight);
    expect(straight.segments.every((candidate) => candidate.tracks === 2)).toBe(true);
    expect(blockModeOf(straight, seg.id)).toEqual(['auto-block-350']);

    // Bangun rel baru yang snap ke tengah segmen double ber-LAA → segmen dipecah dua.
    const mid = { lng: (seg.from.lng + seg.to.lng) / 2, lat: (seg.from.lat + seg.to.lat) / 2 };
    const end = { lng: mid.lng, lat: -6.22 };
    const plan = previewTrackPlan(straight, null, { start: mid, end, tracks: 1, structure: 'atGrade' });
    expect(plan.issues).toEqual([]);
    straight = run(straight, {
      type: 'buildTrack',
      request: { start: mid, end, tracks: 1, structure: 'atGrade', expectedCost: plan.preview.cost },
    });
    straight = tickN(straight, 2);
    const electrified = straight.segments.filter((candidate) => candidate.electrified);
    expect(electrified.length).toBeGreaterThanOrEqual(2);
    for (const candidate of electrified) {
      expect(straight.segLaa.some((l) => l.segmentId === candidate.id && l.status === 'active')).toBe(true);
      expect(blockModeOf(straight, candidate.id)).toEqual(['auto-block-350']);
    }

    const loaded = reload(straight);
    for (const candidate of loaded.segments.filter((c) => c.electrified)) {
      expect(candidate.tracks).toBe(2);
      expect(blockModeOf(loaded, candidate.id)).toEqual(['auto-block-350']);
    }
    expect(validateState(loaded).ok).toBe(true);
  });

  it('save lama tanpa field tracks dipulihkan dari blok turunan (lajur fwd/bwd → tracks 2) tanpa mengubah tracks valid', () => {
    const base = buildStations(sandboxGame());
    let s = buildSingleLine(base);
    s = upgradeAllSegments(s);
    const loaded = reload(s);
    const seg = loaded.segments[0]!;
    expect(seg.tracks).toBe(2);

    const envelope = JSON.parse(serializeState(s)) as {
      schemaVersion: number;
      state: Record<string, unknown> & { segments: Array<Record<string, unknown>> };
    };
    // Hapus `tracks` dari segmen (simulasi save lama), blok turunan masih punya lajur ganda.
    envelope.state.segments = envelope.state.segments.map((raw) => {
      const { tracks: _drop, ...rest } = raw;
      return rest;
    });
    const repaired = deserializeState(JSON.stringify(envelope));
    expect(repaired.ok).toBe(true);
    if (!repaired.ok) return;
    expect(repaired.state.segments[0]?.tracks).toBe(2);
    expect(blockModeOf(repaired.state, seg.id)).not.toEqual(['single-track-token']);
    expect(validateState(repaired.state).ok).toBe(true);
  });
});
