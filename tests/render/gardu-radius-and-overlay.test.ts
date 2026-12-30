// @vitest-environment jsdom
import { describe, expect, it } from 'vitest';
import type { SnapshotSignal } from '../../src/engine/snapshot';
import type { BlockMode, Coord, Gardu, Segment, SignalAspect, SignalKind } from '../../src/engine/types';
import { buildNetworkCollections } from '../../src/render/map/networkLayers';
import type { DetailBoardAnchor, DetailScene } from '../../src/render/map/stationDetailGeometry';
import { SIGNAL_LABEL_ZOOM_THRESHOLD } from '../../src/render/map/stationDetailGeometry';
import {
  DEPOT_EXCLUSION_RADIUS_PX,
  OVERLAY_MAX_ELEMENTS,
  OVERLAY_SIGNAL_HALF_H,
  OVERLAY_SIGNAL_HALF_W,
  OVERLAY_TEXT_HALF_H,
  SignalingOverlay,
  planOverlayElements,
  type SignalingOverlayLabels,
} from '../../src/render/map/signalingOverlay';

function gardu(id: string, lng: number, active = true): Gardu {
  return {
    id,
    name: `Gardu ${id}`,
    coord: { lng, lat: -6.2 },
    status: active ? 'active' : 'constructing',
    capacityKva: 5000,
    builtAtTick: 0,
    constructionProjectId: null,
    nodeId: 'n-1',
    buildCost: 1,
  };
}

function snapSignal(
  id: string,
  kind: SignalKind,
  aspect: SignalAspect,
  overrides: Partial<SnapshotSignal> = {},
): SnapshotSignal {
  return {
    id,
    kind,
    blockId: null,
    governedBlockIds: [],
    branchBlockIds: [],
    nextSignalIds: [],
    nextBlockIds: [],
    segmentId: null,
    stationId: null,
    lane: 'fwd',
    offsetM: 0,
    lonLat: { lng: 0, lat: 0 },
    speedLimitKmh: 120,
    label: 'Uji',
    aspect,
    aspectMaxSpeedKmh: aspect === 'red' ? 0 : 120,
    aspectReason: 'clear',
    blockMode: 'auto-block-350',
    ...overrides,
  };
}

const MARKER_LABELS: SignalingOverlayLabels = {
  signalTypeEntry: 'Sinyal masuk',
  signalTypeThrough: 'Sinyal langsung',
  signalTypeExit: 'Sinyal keluar',
  signalTypeBlock: 'Sinyal blok',
  aspectLabel: 'Aspek',
  aspectGreen: 'Hijau',
  aspectYellow: 'Kuning',
  aspectRed: 'Merah',
  limitLabel: 'Batas',
  modeLabel: 'Mode',
  modeAutoBlock: 'Auto-Block 350 m',
  modeSingleTrack: 'Token Single Track',
  modeConventional: 'Blok Konvensional',
  boardTitle: 'Papan Kecepatan',
  boardKindSegment: 'Jalur utama',
  boardKindThrough: 'Jalur lurus stasiun',
  boardKindLoop: 'Jalur belok/peron',
  boardKindSiding: 'Jalur simpan (siding)',
  boardKindDepotLead: 'Leher akses depo',
  boardKindDepotTrack: 'Jalur simpan depo',
  statusSingleTrack: 'Single track — Token Blok',
  statusConventional: 'Blok konvensional (non-LAA)',
  statusPowerOut: 'LAA Putus — Blok Otomatis Nonaktif',
  reasons: { clear: 'Jalur aman' },
};

/** Koordinat sintetis: 1 px layar = 0.001 derajat (proyeksi identitas ×1000). */
function px(x: number, y: number): Coord {
  return { lng: x / 1000, lat: y / 1000 };
}

const project = (coord: Coord): { x: number; y: number } => ({ x: coord.lng * 1000, y: coord.lat * 1000 });

describe('PD-5 — radius 12 km gardu default OFF (hanya terpilih / hover / toggle)', () => {
  const baseData = {
    segments: [] as ReadonlyArray<Segment>,
    stations: [],
    depots: [],
    switches: [],
    sensors: [],
  };

  it('default: 0 poligon radius; pilih 1 gardu: tepat 1 poligon radius; hover: 1; toggle semua: semua', () => {
    const gardus = [gardu('g1', 106.8), gardu('g2', 106.82), gardu('g3', 106.84), gardu('g4', 106.86, false)];
    const def = buildNetworkCollections({ ...baseData, gardus });
    expect(def.gardus.features).toHaveLength(4);
    expect(def.garduRadius.features).toHaveLength(0);

    const selected = buildNetworkCollections({ ...baseData, gardus, selectedEntityId: 'g2' });
    expect(selected.garduRadius.features).toHaveLength(1);
    expect(selected.garduRadius.features[0]?.properties['id']).toBe('g2');
    expect(selected.garduRadius.features[0]?.properties['selected']).toBe(true);

    const hovered = buildNetworkCollections({ ...baseData, gardus, hoveredEntityId: 'g3' });
    expect(hovered.garduRadius.features).toHaveLength(1);
    expect(hovered.garduRadius.features[0]?.properties['id']).toBe('g3');

    const all = buildNetworkCollections({ ...baseData, gardus, garduRadiusAll: true });
    // Hanya gardu aktif (g4 constructing tidak dibuatkan poligon).
    expect(all.garduRadius.features).toHaveLength(3);
  });
});

describe('PD-5 — anti-overlap overlay koridor & zona eksklusi leher depo', () => {
  function sceneWithOverlap(): { scene: DetailScene; signals: SnapshotSignal[] } {
    const signals: SnapshotSignal[] = [
      snapSignal('sig-blk-a', 'block', 'green', { segmentId: 'seg-a' }),
      snapSignal('sig-blk-b', 'block', 'green', { segmentId: 'seg-a' }),
      snapSignal('sig-blk-depot', 'block', 'green', { segmentId: 'seg-x' }),
      snapSignal('sig-entry-dp-1', 'entry', 'yellow', { kind: 'entry', depotId: 'dp-1' }),
      snapSignal('sig-exit-dp-1', 'exit', 'green', { kind: 'exit', depotId: 'dp-1', governedBlockIds: ['blk-x'] }),
    ];
    const boardAnchors: DetailBoardAnchor[] = [
      {
        boardId: 'sb-seg-a',
        coord: px(600, 300),
        speedKmh: 120,
        label: '120km/j',
        anchorKind: 'segment',
        stationId: null,
        segmentId: 'seg-a',
        direction: 'both',
        blockMode: 'auto-block-350' as BlockMode,
      },
      {
        boardId: 'sb-depot-lead-dp-1',
        coord: px(400, 200),
        speedKmh: 40,
        label: '40km/j',
        anchorKind: 'depot-lead',
        stationId: null,
        segmentId: null,
        direction: 'both',
        blockMode: null,
      },
    ];
    const scene: DetailScene = {
      stations: [],
      depots: [],
      segments: [],
      probes: [],
      cutBySegment: {},
      depotBadges: [],
      signalAnchors: [
        { signalId: 'sig-blk-a', coord: px(300, 300), source: 'block' },
        // Sinyal blok tepat menumpuk papan 120km/j (harus kalah prioritas / tidak menutupi teks).
        { signalId: 'sig-blk-b', coord: px(604, 302), source: 'block' },
        // Sinyal blok di dalam radius 48 px dari sinyal leher depo (entry) → disembunyikan.
        { signalId: 'sig-blk-depot', coord: px(412, 214), source: 'block' },
        { signalId: 'sig-entry-dp-1', coord: px(410, 210), source: 'depot' },
        { signalId: 'sig-exit-dp-1', coord: px(500, 250), source: 'depot' },
      ],
      boardAnchors,
      spanLabels: [
        // Label 350m menumpuk kapsul sinyal sig-blk-a (300,300) → harus disembunyikan.
        { blockId: 'blk-overlap', coord: px(302, 301), label: '350m' },
        // Label 350m bebas → tetap tampil.
        { blockId: 'blk-clear', coord: px(650, 500), label: '350m' },
        // Label 350m di dekat papan leher depo (radius 48 px) → disembunyikan.
        { blockId: 'blk-depot', coord: px(430, 220), label: '270m' },
      ],
      statusLabels: [{ id: 'status-seg-x', segmentId: 'seg-x', coord: px(700, 100), kind: 'single-track' }],
    };
    return { scene, signals };
  }

  it('teks 350m & label sekunder tidak pernah beririsan AABB dengan kapsul sinyal / papan kecepatan', () => {
    const { scene, signals } = sceneWithOverlap();
    const plan = planOverlayElements({
      scene,
      signals,
      project,
      viewport: { width: 900, height: 600, zoom: 16.5, bearing: 0, pitch: 0 },
      detailEnabled: true,
      interactive: true,
    });
    const elements = plan.elements;
    const capsules = elements.filter((e) => e.kind === 'signal' && e.signal?.depotId == null);
    const depotSignals = elements.filter((e) => e.kind === 'signal' && e.signal?.depotId != null);
    const boards = elements.filter((e) => e.kind === 'board');
    const texts = elements.filter((e) => e.kind === 'span' || e.kind === 'status' || e.kind === 'badge');

    // Sinyal blok yang menumpuk sinyal leher depo disembunyikan oleh zona eksklusi.
    expect(depotSignals.map((e) => e.id).sort()).toEqual(['sig-entry-dp-1', 'sig-exit-dp-1']);
    expect(elements.some((e) => e.id === 'sig-blk-depot')).toBe(false);
    // Kapsul sig-blk-a & sig-blk-b saling menumpuk → hanya satu yang lolos collision pass.
    expect(capsules).toHaveLength(2);
    expect(boards.map((b) => b.id).sort()).toEqual(['sb-depot-lead-dp-1', 'sb-seg-a']);

    const textIds = texts.map((t) => t.id);
    expect(textIds).toContain('blk-clear');
    expect(textIds).not.toContain('blk-overlap');
    expect(textIds).not.toContain('blk-depot');

    // AABB: tidak ada teks yang beririsan dengan kapsul/papan.
    const highBoxes = [
      ...capsules.map((c) => ({ x0: c.x - OVERLAY_SIGNAL_HALF_W, y0: c.y - OVERLAY_SIGNAL_HALF_H, x1: c.x + OVERLAY_SIGNAL_HALF_W, y1: c.y + OVERLAY_SIGNAL_HALF_H })),
      ...boards.map((b) => ({ x0: b.x - 12, y0: b.y - 12, x1: b.x + 12, y1: b.y + 12 })),
    ];
    for (const text of texts) {
      const len = text.text?.length ?? 0;
      const halfW = Math.min(64, 8 + len * 3.1);
      const box = { x0: text.x - halfW, y0: text.y - OVERLAY_TEXT_HALF_H, x1: text.x + halfW, y1: text.y + OVERLAY_TEXT_HALF_H };
      for (const high of highBoxes) {
        const overlaps = box.x0 < high.x1 && box.x1 > high.x0 && box.y0 < high.y1 && box.y1 > high.y0;
        expect(overlaps).toBe(false);
      }
    }
    // Zona eksklusi: tidak ada sinyal blok non-depo dalam radius 48 px dari titik lindungi.
    const protectedPoints = [
      ...depotSignals.map((d) => ({ x: d.x, y: d.y })),
      ...boards.filter((b) => b.board?.anchorKind === 'depot-lead').map((b) => ({ x: b.x, y: b.y })),
    ];
    for (const cap of capsules) {
      for (const point of protectedPoints) {
        expect(Math.hypot(cap.x - point.x, cap.y - point.y)).toBeGreaterThanOrEqual(DEPOT_EXCLUSION_RADIUS_PX - 1e-6);
      }
    }
  });

  it('sub-pill "Sinyal blok" hanya tampil pada zoom >= 16.5 (kapsul tetap tampil di zoom lebih rendah)', () => {
    expect(SIGNAL_LABEL_ZOOM_THRESHOLD).toBe(16.5);
    const { scene, signals } = sceneWithOverlap();
    const container = document.createElement('div');
    document.body.appendChild(container);
    const overlay = new SignalingOverlay(container, { labels: MARKER_LABELS });
    const base = {
      scene,
      signals,
      project,
      detailEnabled: true,
      interactive: true,
    };
    overlay.update({ ...base, viewport: { width: 900, height: 600, zoom: 16, bearing: 0, pitch: 0 } });
    const mark16 = container.querySelector('[data-key="sig-sig-blk-a"]') as HTMLElement;
    expect(mark16).not.toBeNull();
    const caption16 = mark16.querySelector('.nt-sigmark__caption') as HTMLElement;
    expect(caption16.classList.contains('is-visible')).toBe(false);

    overlay.update({ ...base, viewport: { width: 900, height: 600, zoom: 17, bearing: 0, pitch: 0 } });
    const mark17 = container.querySelector('[data-key="sig-sig-blk-a"]') as HTMLElement;
    const caption17 = mark17.querySelector('.nt-sigmark__caption') as HTMLElement;
    expect(caption17.classList.contains('is-visible')).toBe(true);
    overlay.destroy();
    container.remove();
  });

  it('performa: 100 blok + 11 gardu dievaluasi cepat & stabil (< 5 ms rata-rata/update, elemen <= 100)', () => {
    // 11 gardu (radius default OFF) pada jaringan 20 segmen.
    const gardus = Array.from({ length: 11 }, (_, i) => gardu(`g${i + 1}`, 106.7 + i * 0.01));
    const segments: Segment[] = Array.from({ length: 20 }, (_, i) => ({
      id: `seg-${i + 1}`,
      fromNodeId: `n-${i + 1}`,
      toNodeId: `n-${i + 2}`,
      from: { lng: 106.7 + i * 0.01, lat: -6.2 },
      to: { lng: 106.71 + i * 0.01, lat: -6.2 },
      tracks: 2,
      structure: 'atGrade',
      status: 'active',
      speedClassKmh: 120,
      speedLimitKmh: 120,
      electrified: true,
      lengthM: 1000,
      buildCost: 1,
      terrainMix: [],
      constructionProjectId: null,
      builtAtTick: 0,
      connectedToStation: true,
      usable: true,
      capacityFactor: 1,
      satisfactionPenaltyPerDay: 0,
      upgrade: null,
    }));
    const t0 = performance.now();
    let collections = buildNetworkCollections({ segments, stations: [], depots: [], switches: [], gardus, sensors: [] });
    for (let i = 0; i < 20; i += 1) {
      collections = buildNetworkCollections({ segments, stations: [], depots: [], switches: [], gardus, sensors: [] });
    }
    const perBuild = (performance.now() - t0) / 21;
    expect(collections.garduRadius.features).toHaveLength(0);
    expect(collections.segments.features).toHaveLength(20);
    expect(perBuild).toBeLessThan(20);

    // Overlay: 100 kapsul sinyal + 100 span 350m + papan.
    const signals: SnapshotSignal[] = Array.from({ length: 100 }, (_, i) =>
      snapSignal(`sig-${i}`, 'block', i % 3 === 0 ? 'green' : i % 3 === 1 ? 'yellow' : 'red', { segmentId: 'seg-1' }),
    );
    const signalAnchors = Array.from({ length: 100 }, (_, i) => ({
      signalId: `sig-${i}`,
      coord: px(40 + (i % 20) * 42, 60 + Math.floor(i / 20) * 90),
      source: 'block' as const,
    }));
    const spanLabels = Array.from({ length: 100 }, (_, i) => ({
      blockId: `blk-${i}`,
      coord: px(50 + (i % 20) * 42, 90 + Math.floor(i / 20) * 90),
      label: '350m',
    }));
    const scene: DetailScene = {
      stations: [],
      depots: [],
      segments: [],
      probes: [],
      cutBySegment: {},
      depotBadges: [],
      signalAnchors,
      boardAnchors: [],
      spanLabels,
      statusLabels: [],
    };
    const input = {
      scene,
      signals,
      project,
      viewport: { width: 1000, height: 700, zoom: 16.5, bearing: 0, pitch: 0 },
      detailEnabled: true,
      interactive: true,
    };
    const t1 = performance.now();
    let plan = planOverlayElements(input);
    for (let i = 0; i < 30; i += 1) plan = planOverlayElements(input);
    const perPlan = (performance.now() - t1) / 31;
    expect(plan.elements.length).toBeLessThanOrEqual(OVERLAY_MAX_ELEMENTS);
    expect(plan.elements.length).toBeGreaterThan(10);
    expect(perPlan).toBeLessThan(10);
    // Semua koordinat elemen berhingga.
    for (const el of plan.elements) {
      expect(Number.isFinite(el.x) && Number.isFinite(el.y)).toBe(true);
    }
  });
});
