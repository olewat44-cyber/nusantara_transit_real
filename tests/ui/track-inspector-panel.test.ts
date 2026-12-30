import { describe, expect, it } from 'vitest';
import { computeLaaPower } from '../../src/engine/electrification/power';
import { createNewGame } from '../../src/engine/engine';
import { buildTrackInspectorData } from '../../src/engine/inspector';
import { estimateUpgradeTrack } from '../../src/engine/network';
import { rebuildBlocks } from '../../src/engine/signaling/blocks';
import type { GameState, Segment, TrackNode } from '../../src/engine/types';
import { NETWORK_PICK_TOLERANCE_PX, pickBoxAround, pickNetworkEntity } from '../../src/render/picking';
import {
  trackInspectorBlockModeLabel,
  trackInspectorLaaBadge,
  trackInspectorRoleLabel,
  trackInspectorUpgradeBreakdown,
} from '../../src/ui/screens/TrackInspectorPanel';

function mkSeg(id: string, a: string, b: string, overrides: Partial<Segment> = {}): Segment {
  return {
    id,
    fromNodeId: a,
    toNodeId: b,
    from: { lng: 106.8, lat: -6.2 },
    to: { lng: 106.84, lat: -6.2 },
    geometry: undefined,
    tracks: 1,
    structure: 'atGrade',
    status: 'active',
    speedClassKmh: 120,
    speedLimitKmh: 120,
    electrified: false,
    lengthM: 800,
    buildCost: 1,
    terrainMix: [{ terrain: 'flat', lengthM: 800 }],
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

function fixture(electrified: boolean): GameState {
  const base = createNewGame({
    mode: 'Sandbox',
    difficulty: 'Normal',
    company: 'Uji Panel',
    seed: 4242,
    sandbox: {
      unlimitedMoney: false,
      customCash: 1_000_000_000_000_000,
      instantConstruction: false,
      trackCostsInfoOnly: false,
    },
  });
  const nodes: TrackNode[] = [
    { id: 'n-1', coord: { lng: 106.8, lat: -6.2 }, kind: 'junction', stationId: null, depotId: null },
    { id: 'n-2', coord: { lng: 106.84, lat: -6.2 }, kind: 'buffer', stationId: null, depotId: null },
  ];
  const segment = mkSeg('seg-1', 'n-1', 'n-2', { electrified, tracks: 1 });
  const gardus = electrified
    ? [
        {
          id: 'gardu-1',
          name: 'Gardu Uji',
          coord: { lng: 106.8, lat: -6.2 },
          status: 'active' as const,
          capacityKva: 100_000,
          builtAtTick: 0,
          constructionProjectId: null,
          nodeId: 'n-1',
          buildCost: 1,
        },
      ]
    : [];
  const laaBase = electrified
    ? [
        {
          id: 'laa-seg-1',
          segmentId: 'seg-1',
          status: 'active' as const,
          installedAtTick: 0,
          constructionProjectId: null,
          buildCost: 1,
        },
      ]
    : [];
  const segLaa = computeLaaPower(nodes, [segment], gardus, laaBase, []);
  return rebuildBlocks({
    ...base,
    nodes,
    segments: [segment],
    gardus,
    segLaa,
    electrification: { version: 1, faults: [] },
    faults: [],
    networkVersion: base.networkVersion + 1,
    electrificationVersion: base.electrificationVersion + 1,
  });
}

describe('DP-3/DP-4 — helper Panel Inspeksi Rel & picking rel', () => {
  it('label mode blok & peran kereta konsisten (Bahasa Indonesia)', () => {
    expect(trackInspectorBlockModeLabel('auto-block-350')).toContain('Auto-Block 350');
    expect(trackInspectorBlockModeLabel('conventional')).toContain('Konvensional');
    expect(trackInspectorBlockModeLabel('single-track-token')).toContain('Token');
    expect(trackInspectorBlockModeLabel(null)).toContain('Konvensional');

    expect(trackInspectorRoleLabel('occupied')).toBe('Mengisi');
    expect(trackInspectorRoleLabel('reserved')).toBe('Memesan rute');
    expect(trackInspectorRoleLabel('queued')).toBe('Antre');
    expect(trackInspectorRoleLabel('token-owner').length).toBeGreaterThan(3);
  });

  it('badge LAA: none / installing / powered / unpowered / power-out', () => {
    const single = fixture(true);
    const data = buildTrackInspectorData(single, 'seg-1');
    expect(data).not.toBeNull();
    if (!data) return;
    expect(trackInspectorLaaBadge(data)).toBe('powered');

    expect(
      trackInspectorLaaBadge({ ...data, laa: { ...data.laa, status: 'none', powered: false } }),
    ).toBe('none');
    expect(
      trackInspectorLaaBadge({ ...data, laa: { ...data.laa, status: 'constructing', powered: false } }),
    ).toBe('installing');
    expect(
      trackInspectorLaaBadge({ ...data, laa: { ...data.laa, powered: false } }),
    ).toBe('unpowered');
    expect(
      trackInspectorLaaBadge({
        ...data,
        powerOut: { active: true, faultId: 'f-1', remainingTicks: 600, repairCost: 1 },
      }),
    ).toBe('power-out');

    const nonElec = fixture(false);
    const nonElecData = buildTrackInspectorData(nonElec, 'seg-1');
    expect(nonElecData).not.toBeNull();
    if (nonElecData) expect(trackInspectorLaaBadge(nonElecData)).toBe('none');
  });

  it('estimasi upgrade panel = kalkulator engine persis (termasuk +25% LAA) → PRICE_MISMATCH = 0', () => {
    for (const electrified of [false, true]) {
      const state = fixture(electrified);
      const segment = state.segments[0]!;
      for (const closeTrack of [false, true]) {
        const ui = trackInspectorUpgradeBreakdown(segment, state.meta.difficulty, closeTrack);
        const engine = estimateUpgradeTrack({
          segment,
          difficulty: state.meta.difficulty,
          instantConstruction: state.sandbox.instantConstruction,
          closeTrack,
        });
        expect(ui.totalCost).toBe(engine.cost);
        expect(Math.abs(ui.totalCost - engine.cost)).toBe(0);
        expect(ui.days).toBeCloseTo(engine.days, 10);
        expect(ui.laaAdjustment).toBe(engine.laaAdjustment);
        expect(ui.baseCost + ui.laaAdjustment).toBe(ui.totalCost);
        if (electrified) expect(ui.laaAdjustment).toBeGreaterThan(0);
        else expect(ui.laaAdjustment).toBe(0);
      }
    }
    // Cermin UI harus sama dengan helper ContextPanel (satu sumber angka).
    const state = fixture(true);
    const segment = state.segments[0]!;
    const breakdown = trackInspectorUpgradeBreakdown(segment, 'Normal', false);
    expect(breakdown.totalCost).toBe(estimateUpgradeTrack({
      segment,
      difficulty: 'Normal',
      instantConstruction: false,
      closeTrack: false,
    }).cost);
  });

  it('picking rel: toleransi klik ±11 px & pemilihan entity segmen dari fitur ter-render', () => {
    expect(NETWORK_PICK_TOLERANCE_PX).toBe(11);
    expect(pickBoxAround(200, 150)).toEqual([
      [189, 139],
      [211, 161],
    ]);
    const pick = pickNetworkEntity([
      { layer: { id: 'nt-zones' }, properties: { id: 'zona-1' } },
      { layer: { id: 'nt-segments-constructing' }, properties: { id: 'seg-9' } },
    ]);
    expect(pick).toEqual({ kind: 'segment', id: 'seg-9' });
    expect(pickNetworkEntity([])).toBeNull();
  });
});
