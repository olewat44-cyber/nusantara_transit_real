// @vitest-environment jsdom
import { describe, expect, it } from 'vitest';
import type { Command, Phase3BCommandPayload } from '../../src/engine/commands';
import { computeLaaPower } from '../../src/engine/electrification/power';
import { applyCommand, createNewGame, tick } from '../../src/engine/engine';
import { buildSignalingSnapshot } from '../../src/engine/snapshot';
import type { SnapshotSignal } from '../../src/engine/snapshot';
import { rebuildBlocks } from '../../src/engine/signaling/blocks';
import type {
  Coord,
  Gardu,
  GameState,
  SegLaa,
  Segment,
  SignalAspect,
  SignalKind,
  Station,
  TrackNode,
} from '../../src/engine/types';
import { SimHost } from '../../src/worker/simHost';
import type { WorkerToUiMessage } from '../../src/worker/protocol';
import { buildSignalingDetailCollections } from '../../src/render/map/signalingDetailLayers';
import {
  OVERLAY_MAX_ELEMENTS,
  STATION_AVOID_BOTTOM_PX,
  STATION_AVOID_HALF_WIDTH_PX,
  STATION_AVOID_TOP_PX,
  SignalingOverlay,
  avoidStationOverlap,
  buildBoardTooltip,
  buildSignalTooltip,
  cullScreenAnchors,
  dedupeScreenPositions,
  overlayModeFor,
  sortByCenterDistance,
  type SignalingOverlayLabels,
  type ScreenAnchor,
} from '../../src/render/map/signalingOverlay';
import {
  DETAIL_ZOOM_THRESHOLD,
  MEDIUM_DETAIL_ZOOM_THRESHOLD,
  M_PER_DEG_LAT,
  buildDetailScene,
  polylineLengthM,
  type DetailBoardAnchor,
  type DetailScene,
} from '../../src/render/map/stationDetailGeometry';

// ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
// Fixture
// ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━

function offsetCoord(from: Coord, bearingDeg: number, distM: number): Coord {
  const rad = (bearingDeg * Math.PI) / 180;
  const mLon = M_PER_DEG_LAT * Math.cos((from.lat * Math.PI) / 180);
  return {
    lng: from.lng + (Math.sin(rad) * distM) / mLon,
    lat: from.lat + (Math.cos(rad) * distM) / M_PER_DEG_LAT,
  };
}

function makeSeg(id: string, fromNodeId: string, toNodeId: string, from: Coord, to: Coord, overrides: Partial<Segment> = {}): Segment {
  return {
    id,
    fromNodeId,
    toNodeId,
    from,
    to,
    geometry: overrides.geometry ?? [from, to],
    tracks: 2,
    structure: 'atGrade',
    status: 'active',
    speedClassKmh: 120,
    speedLimitKmh: 120,
    electrified: true,
    lengthM: polylineLengthM(overrides.geometry ?? [from, to]),
    buildCost: 1,
    terrainMix: [],
    constructionProjectId: null,
    builtAtTick: 0,
    connectedToStation: true,
    usable: true,
    capacityFactor: 1,
    satisfactionPenaltyPerDay: 0,
    upgrade: null,
    ...overrides,
  };
}

function stationFixture(): GameState {
  const base = createNewGame({ mode: 'Sandbox', difficulty: 'Normal', company: 'Overlay', seed: 707 });
  const origin: Coord = { lng: 106.8, lat: -6.2 };
  const n1 = offsetCoord(origin, 270, 1400);
  const n2 = origin;
  const n3 = offsetCoord(origin, 90, 1400);
  const n4 = offsetCoord(n3, 90, 800);
  const nodes: TrackNode[] = [
    { id: 'n-1', coord: n1, kind: 'junction', stationId: null, depotId: null },
    { id: 'n-2', coord: n2, kind: 'station', stationId: 'st-1', depotId: null },
    { id: 'n-3', coord: n3, kind: 'junction', stationId: null, depotId: null },
    { id: 'n-4', coord: n4, kind: 'buffer', stationId: null, depotId: null },
  ];
  const segments: Segment[] = [
    makeSeg('seg-a', 'n-1', 'n-2', n1, n2, { lengthM: 1400 }),
    makeSeg('seg-b', 'n-2', 'n-3', n2, n3, { lengthM: 1400 }),
    makeSeg('seg-c', 'n-3', 'n-4', n3, n4, { tracks: 1, electrified: false, lengthM: 800 }),
  ];
  const station: Station = {
    id: 'st-1',
    name: 'Stasiun Overlay',
    coord: n2,
    mode: 'KRL',
    status: 'active',
    platformTracks: 2,
    sidingTracks: 1,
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
    nodeId: 'n-2',
    connectedTrackCount: 2,
  };
  const gardus: Gardu[] = [
    { id: 'g', name: 'G', coord: n2, status: 'active', capacityKva: 100_000, builtAtTick: 0, constructionProjectId: null, nodeId: 'n-2', buildCost: 1 },
  ];
  const laaBase: SegLaa[] = segments
    .filter((s) => s.electrified)
    .map((s) => ({ id: `laa-${s.id}`, segmentId: s.id, status: 'active' as const, installedAtTick: 0, constructionProjectId: null }));
  const state: GameState = {
    ...base,
    nodes,
    segments,
    stations: [station],
    gardus,
    segLaa: computeLaaPower(nodes, segments, gardus, laaBase, []),
    electrification: { version: 1, faults: [] },
    faults: [],
    networkVersion: base.networkVersion + 1,
    stationVersion: base.stationVersion + 1,
    electrificationVersion: base.electrificationVersion + 1,
  };
  return rebuildBlocks(state);
}

function sceneOf(state: GameState): DetailScene {
  return buildDetailScene({
    signaling: buildSignalingSnapshot(state),
    segments: state.segments,
    stations: state.stations,
    segLaa: state.segLaa,
    faults: state.faults,
  });
}

function send(state: GameState, command: Phase3BCommandPayload): GameState {
  return applyCommand(state, { ...command, cmdId: 'c-ov' } as Command).state;
}

const LABELS: SignalingOverlayLabels = {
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
  modeAutoBlock: 'Blok Otomatis 350 m',
  modeSingleTrack: 'Token Blok Single Track',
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
  reasons: {
    clear: 'Jalur aman',
    'next-red': 'sinyal berikutnya merah',
    'exit-red': 'sinyal keluar merah',
    'block-occupied': 'blok terisi atau terkunci',
    'buffer-ahead': 'ujung jalur di depan',
  },
};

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
    lonLat: { lng: 106.8, lat: -6.2 },
    speedLimitKmh: 120,
    label: 'Uji',
    aspect,
    aspectMaxSpeedKmh: aspect === 'red' ? 0 : 120,
    aspectReason: 'clear',
    blockMode: 'auto-block-350',
    ...overrides,
  };
}

/** Scene sintetis: koordinat = piksel / 1000 agar proyeksi uji deterministik. */
function syntheticScene(counts: { readonly signals: number; readonly boards: number }): {
  scene: DetailScene;
  signals: SnapshotSignal[];
  project: (coord: Coord) => { x: number; y: number };
} {
  const signals: SnapshotSignal[] = [];
  const signalAnchors: DetailScene['signalAnchors'][number][] = [];
  for (let i = 0; i < counts.signals; i += 1) {
    const id = `sig-${String(i).padStart(3, '0')}`;
    const x = 40 + ((i * 73) % 720);
    const y = 40 + ((i * 41) % 520);
    const aspect: SignalAspect = i % 3 === 0 ? 'green' : i % 3 === 1 ? 'yellow' : 'red';
    signals.push(
      snapSignal(id, i % 4 === 0 ? 'entry' : i % 4 === 1 ? 'through' : i % 4 === 2 ? 'exit' : 'block', aspect, {
        aspectReason: i % 4 === 0 && aspect === 'yellow' ? 'exit-red' : 'clear',
      }),
    );
    signalAnchors.push({ signalId: id, coord: { lng: x / 1000, lat: y / 1000 }, source: 'station' });
  }
  const boardAnchors: DetailBoardAnchor[] = [];
  for (let i = 0; i < counts.boards; i += 1) {
    const x = 60 + ((i * 97) % 680);
    const y = 60 + ((i * 59) % 480);
    boardAnchors.push({
      boardId: `board-${i}`,
      coord: { lng: x / 1000, lat: y / 1000 },
      speedKmh: i % 2 === 0 ? 120 : 40,
      label: i % 2 === 0 ? '120km/j' : '40km/j',
      anchorKind: i % 2 === 0 ? 'station-through' : 'station-loop',
      stationId: 'st-1',
      segmentId: null,
      direction: 'both',
      blockMode: null,
    });
  }
  const scene: DetailScene = {
    stations: [],
    depots: [],
    segments: [],
    probes: [],
    cutBySegment: {},
    signalAnchors,
    boardAnchors,
    spanLabels: [{ blockId: 'blk-seg-b-fwd-0', coord: { lng: 0.4, lat: 0.3 }, label: '350m' }],
    statusLabels: [{ id: 'status-seg-c', segmentId: 'seg-c', coord: { lng: 0.25, lat: 0.2 }, kind: 'single-track' }],
    depotBadges: [],
  };
  return {
    scene,
    signals,
    project: (coord) => ({ x: coord.lng * 1000, y: coord.lat * 1000 }),
  };
}

// ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
// P3C-5 — Pengujian filter zoom, culling, dedupe, tooltip & overlay DOM
// ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━

describe('P3C-5 Overlay sinyal: zoom threshold, culling, dedupe & tooltip', () => {
  it('mode overlay mengikuti zoom threshold & toggle detail', () => {
    expect(MEDIUM_DETAIL_ZOOM_THRESHOLD).toBe(12.5);
    expect(DETAIL_ZOOM_THRESHOLD).toBe(14.5);
    expect(overlayModeFor(11, true)).toBe('hidden');
    expect(overlayModeFor(12.49, true)).toBe('hidden');
    expect(overlayModeFor(12.5, true)).toBe('compact');
    expect(overlayModeFor(14.49, true)).toBe('compact');
    expect(overlayModeFor(14.5, true)).toBe('full');
    expect(overlayModeFor(17, true)).toBe('full');
    expect(overlayModeFor(16, false)).toBe('hidden');
    expect(overlayModeFor(Number.NaN, true)).toBe('hidden');
  });

  it('viewport culling membuang anchor di luar batas + margin 80 px', () => {
    const viewport = { width: 800, height: 600, zoom: 16, bearing: 0, pitch: 0 };
    const anchors: ScreenAnchor[] = [
      { id: 'inside', x: 400, y: 300 },
      { id: 'edge-in', x: -70, y: 300 },
      { id: 'edge-out', x: -90, y: 300 },
      { id: 'far-right', x: 900, y: 300 },
      { id: 'bottom-out', x: 400, y: 700 },
      { id: 'nan', x: Number.NaN, y: 10 },
    ];
    const visible = cullScreenAnchors(anchors, viewport);
    expect(visible.map((a) => a.id)).toEqual(['inside', 'edge-in']);
  });

  it('dedupe posisi layar membuang anchor rapat & deterministik; sort dari pusat layar', () => {
    const viewport = { width: 800, height: 600, zoom: 16, bearing: 0, pitch: 0 };
    const anchors: ScreenAnchor[] = [
      { id: 'b', x: 100, y: 100 },
      { id: 'a', x: 100, y: 100 },
      { id: 'near', x: 108, y: 104 },
      { id: 'far', x: 400, y: 300 },
    ];
    const sorted = sortByCenterDistance(anchors, viewport);
    expect(sorted[0]?.id).toBe('far'); // paling dekat pusat layar
    const deduped = dedupeScreenPositions(sorted, 26);
    expect(deduped.map((a) => a.id)).toEqual(['far', 'near']);
  });

  it('tooltip sinyal & papan kecepatan berisi info ringkas sesuai contoh spesifikasi', () => {
    const entryYellow = snapSignal('sig-entry-st-1-fwd', 'entry', 'yellow', {
      aspectReason: 'exit-red',
      aspectMaxSpeedKmh: 40,
      speedLimitKmh: 40,
      blockMode: 'auto-block-350',
    });
    const tip = buildSignalTooltip(LABELS, entryYellow);
    expect(tip.title).toBe('Sinyal masuk');
    expect(tip.lines[0]).toBe('Aspek: Kuning (sinyal keluar merah)');
    expect(tip.lines).toContain('Batas: 40 km/j');
    expect(tip.lines).toContain('Mode: Blok Otomatis 350 m');

    const board: DetailBoardAnchor = {
      boardId: 'b-loop',
      coord: { lng: 106.8, lat: -6.2 },
      speedKmh: 40,
      label: '40km/j',
      anchorKind: 'station-loop',
      stationId: 'st-1',
      segmentId: null,
      direction: 'both',
      blockMode: null,
    };
    const boardTip = buildBoardTooltip(LABELS, board);
    expect(boardTip.title).toBe('Papan Kecepatan');
    expect(boardTip.lines).toContain('Jalur belok/peron');
    expect(boardTip.lines).toContain('Batas: 40 km/j');

    const autoBoard: DetailBoardAnchor = {
      ...board,
      boardId: 'b-seg',
      anchorKind: 'segment',
      speedKmh: 120,
      label: '120km/j',
      blockMode: 'auto-block-350',
    };
    const autoTip = buildBoardTooltip(LABELS, autoBoard);
    expect(autoTip.lines).toContain('Jalur utama');
    expect(autoTip.lines).toContain('Mode: Blok Otomatis 350 m');
    expect(autoTip.lines).toContain('Batas: 120 km/j');
  });

  it('overlay DOM: kapsul 3-slot, diamond kuning, label 350m, dots zoom menengah, culling & batas 120 elemen', () => {
    const container = document.createElement('div');
    document.body.appendChild(container);
    const overlay = new SignalingOverlay(container, { labels: LABELS });
    const { scene, signals, project } = syntheticScene({ signals: 6, boards: 4 });
    const viewport = { width: 800, height: 600, zoom: 16, bearing: 0, pitch: 0 };
    overlay.update({ scene, signals, project, viewport, detailEnabled: true, interactive: true });

    const root = container.querySelector('.nt-sig-overlay');
    expect(root?.classList.contains('is-interactive')).toBe(true);
    const signalMarks = container.querySelectorAll('.nt-sigmark--signal');
    expect(signalMarks.length).toBe(6);
    // Kapsul memiliki 3 slot; hanya satu slot aktif sesuai aspek.
    const signalEl = (signalId: string): HTMLElement =>
      container.querySelector(`[data-key="sig-${signalId}"]`) as HTMLElement;
    const first = signalEl('sig-000');
    expect(first.querySelectorAll('.nt-sigcapsule__slot').length).toBe(3);
    expect(first.querySelectorAll('.nt-sigcapsule__slot.is-on').length).toBe(1);
    expect(first.dataset['aspect']).toBe('green');
    const second = signalEl('sig-001');
    expect(second.dataset['aspect']).toBe('yellow');
    expect(second.querySelectorAll('.nt-sigcapsule__slot.is-on.is-yellow').length).toBe(1);
    const third = signalEl('sig-002');
    expect(third.dataset['aspect']).toBe('red');
    expect(third.querySelectorAll('.nt-sigcapsule__slot.is-on.is-red').length).toBe(1);

    const boards = container.querySelectorAll('.nt-sigmark--board');
    expect(boards.length).toBe(4);
    const boardText = boards[0]?.querySelector('.nt-speedboard__text')?.textContent ?? '';
    expect(boardText).toMatch(/^(\d+)km\/j$/);
    // Label span 350 m & status single track hadir.
    const spanLabels = [...container.querySelectorAll('.nt-spanlabel')].map((el) => el.textContent);
    expect(spanLabels).toContain('350m');
    const statusLabels = [...container.querySelectorAll('.nt-statuslabel')].map((el) => el.textContent);
    expect(statusLabels).toContain('Single track — Token Blok');
    expect(overlay.getActiveElementCount()).toBeLessThanOrEqual(OVERLAY_MAX_ELEMENTS);

    // Hover menampilkan tooltip ringkas.
    const entryYellow = signalEl('sig-000');
    entryYellow.dispatchEvent(new Event('pointerenter'));
    const tooltip = container.querySelector('.nt-sig-tooltip') as HTMLElement;
    expect(tooltip.hidden).toBe(false);
    expect(tooltip.textContent).toContain('Sinyal masuk');
    expect(tooltip.textContent).toContain('Aspek: Hijau');
    entryYellow.dispatchEvent(new Event('pointerleave'));
    expect(tooltip.hidden).toBe(true);

    // Mode inspeksi nonaktif → pointer-events mati (tidak menghalangi alat Bangun Rel).
    overlay.update({ scene, signals, project, viewport, detailEnabled: true, interactive: false });
    expect(container.querySelector('.nt-sig-overlay')?.classList.contains('is-interactive')).toBe(false);
    expect((container.querySelector('.nt-sigmark--signal') as HTMLElement).classList.contains('is-interactive')).toBe(false);

    // Zoom menengah (12.5–14.5): hanya titik indikator kecil tanpa kapsul/diamond/span.
    overlay.update({
      scene,
      signals,
      project,
      viewport: { ...viewport, zoom: 13.2 },
      detailEnabled: true,
      interactive: true,
    });
    expect(container.querySelectorAll('.nt-sigmark--signal').length).toBe(0);
    expect(container.querySelectorAll('.nt-sigmark--board').length).toBe(0);
    expect(container.querySelectorAll('.nt-spanlabel').length).toBe(0);
    expect(container.querySelectorAll('.nt-sigdot').length).toBeGreaterThan(0);

    // Toggle OFF / zoom jauh → semua elemen dibersihkan.
    overlay.update({ scene, signals, project, viewport, detailEnabled: false, interactive: true });
    expect(overlay.getActiveElementCount()).toBe(0);
    overlay.update({
      scene,
      signals,
      project,
      viewport: { ...viewport, zoom: 10 },
      detailEnabled: true,
      interactive: true,
    });
    expect(overlay.getActiveElementCount()).toBe(0);

    overlay.destroy();
    container.remove();
  });

  it('overlay DOM: culling viewport & batas maksimum 120 elemen pada jaringan padat', () => {
    const container = document.createElement('div');
    document.body.appendChild(container);
    const overlay = new SignalingOverlay(container, { labels: LABELS });
    const base = syntheticScene({ signals: 200, boards: 80 });
    // Tambah anchor jauh di luar layar → harus ter-cull.
    const signals = [...base.signals, snapSignal('sig-offscreen', 'block', 'red')];
    const scene: DetailScene = {
      ...base.scene,
      signalAnchors: [
        ...base.scene.signalAnchors,
        { signalId: 'sig-offscreen', coord: { lng: 5.0, lat: 5.0 }, source: 'block' },
      ],
    };
    const project = base.project;
    const viewport = { width: 400, height: 300, zoom: 16, bearing: 0, pitch: 0 };
    overlay.update({ scene, signals, project, viewport, detailEnabled: true, interactive: true });
    const total = overlay.getActiveElementCount();
    expect(total).toBeLessThanOrEqual(OVERLAY_MAX_ELEMENTS);
    expect(container.querySelectorAll('.nt-sigmark--signal').length).toBeLessThanOrEqual(70);
    expect(container.querySelectorAll('.nt-sigmark--board').length).toBeLessThanOrEqual(30);
    // Anchor offscreen tidak pernah dibuat.
    expect(container.querySelector('[data-key="sig-sig-offscreen"]')).toBeNull();
    overlay.destroy();
    container.remove();
  });

  it('avoidStationOverlap mendorong sinyal/papan keluar zona ikon & label stasiun', () => {
    const stations = [{ id: 'st-1', x: 400, y: 300 }];
    const anchors: ScreenAnchor[] = [
      { id: 'sig-above', x: 402, y: 288 },
      { id: 'sig-center', x: 400, y: 300 },
      { id: 'sig-below', x: 398, y: 322 },
      { id: 'sig-side', x: 380, y: 300 },
      { id: 'sig-far', x: 400, y: 520 },
    ];
    const adjusted = avoidStationOverlap(anchors, stations);
    for (const anchor of adjusted.slice(0, 4)) {
      const dx = anchor.x - 400;
      const dy = anchor.y - 300;
      const inside =
        Math.abs(dx) < STATION_AVOID_HALF_WIDTH_PX &&
        dy > -STATION_AVOID_TOP_PX &&
        dy < STATION_AVOID_BOTTOM_PX;
      expect(inside, anchor.id).toBe(false);
    }
    expect(adjusted[4]).toEqual(anchors[4]);
    expect(avoidStationOverlap(anchors, [])).toEqual(anchors);
  });

  it('overlay DOM: sinyal di pusat stasiun digeser keluar zona ikon/label stasiun', () => {
    const container = document.createElement('div');
    document.body.appendChild(container);
    const overlay = new SignalingOverlay(container, { labels: LABELS });
    const scene: DetailScene = {
      stations: [],
      depots: [],
      segments: [],
      probes: [],
      cutBySegment: {},
      signalAnchors: [{ signalId: 'sig-center', coord: { lng: 0.4, lat: 0.3 }, source: 'station' }],
      boardAnchors: [],
      spanLabels: [],
      statusLabels: [],
      depotBadges: [],
    };
    overlay.update({
      scene,
      signals: [snapSignal('sig-center', 'entry', 'yellow', { aspectReason: 'exit-red' })],
      project: (coord) => ({ x: coord.lng * 1000, y: coord.lat * 1000 }),
      viewport: { width: 800, height: 600, zoom: 16, bearing: 75, pitch: 0 },
      detailEnabled: true,
      interactive: true,
      stationAnchors: [{ id: 'st-1', x: 400, y: 300 }],
    });
    const mark = container.querySelector('[data-key="sig-sig-center"]') as HTMLElement;
    expect(mark).not.toBeNull();
    const transform = mark.style.transform;
    const match = /translate3d\((-?[\d.]+)px,\s*(-?[\d.]+)px/.exec(transform);
    expect(match).not.toBeNull();
    const x = Number(match?.[1]);
    const y = Number(match?.[2]);
    const dx = x - 400;
    const dy = y - 300;
    const inside =
      Math.abs(dx) < STATION_AVOID_HALF_WIDTH_PX &&
      dy > -STATION_AVOID_TOP_PX &&
      dy < STATION_AVOID_BOTTOM_PX;
    expect(inside).toBe(false);
    overlay.destroy();
    container.remove();
  });

  it('overlay DOM: dedupe diamond pada layar mencegah dua papan bertumpuk', () => {
    const container = document.createElement('div');
    document.body.appendChild(container);
    const overlay = new SignalingOverlay(container, { labels: LABELS });
    const scene: DetailScene = {
      stations: [],
      depots: [],
      segments: [],
      probes: [],
      cutBySegment: {},
      signalAnchors: [],
      depotBadges: [],
      boardAnchors: [
        {
          boardId: 'b1',
          coord: { lng: 0.3, lat: 0.3 },
          speedKmh: 120,
          label: '120km/j',
          anchorKind: 'segment',
          stationId: null,
          segmentId: 'seg-a',
          direction: 'both',
          blockMode: 'auto-block-350',
        },
        {
          boardId: 'b2',
          coord: { lng: 0.305, lat: 0.3 }, // hanya 5 px dari b1
          speedKmh: 40,
          label: '40km/j',
          anchorKind: 'station-loop',
          stationId: 'st-1',
          segmentId: null,
          direction: 'both',
          blockMode: null,
        },
        {
          boardId: 'b3',
          coord: { lng: 0.6, lat: 0.4 }, // jauh
          speedKmh: 40,
          label: '40km/j',
          anchorKind: 'station-loop',
          stationId: 'st-1',
          segmentId: null,
          direction: 'both',
          blockMode: null,
        },
      ],
      spanLabels: [],
      statusLabels: [],
    };
    overlay.update({
      scene,
      signals: [],
      project: (coord) => ({ x: coord.lng * 1000, y: coord.lat * 1000 }),
      viewport: { width: 800, height: 600, zoom: 16, bearing: 0, pitch: 0 },
      detailEnabled: true,
      interactive: true,
    });
    const boards = [...container.querySelectorAll('.nt-sigmark--board')].map((el) => el.getAttribute('data-key'));
    expect(boards).toHaveLength(2);
    expect(boards).toContain('board-b3');
    overlay.destroy();
    container.remove();
  });
});

// ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
// P3C-5 — Koleksi fitur layer & anti-regresi engine/snapshot
// ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━

describe('P3C-5 Layer detail & sinkronisasi snapshot', () => {
  it('koleksi fitur: rel stasiun/loop/siding/buffer/wesel, span & tick 350 m, tanpa span untuk non-auto', () => {
    let state = stationFixture();
    state = send(state, { type: 'spawnProbeTrain', segmentId: 'seg-b', direction: 'fwd', name: 'P' });
    state = tick(state).state;
    const scene = sceneOf(state);
    const collections = buildSignalingDetailCollections(scene);
    const kinds = (features: ReadonlyArray<{ properties: Record<string, unknown> }>, kind: string): number =>
      features.filter((f) => f.properties['kind'] === kind).length;

    expect(kinds(collections.lines.features, 'station-main')).toBe(2);
    expect(kinds(collections.lines.features, 'station-loop')).toBe(2);
    expect(kinds(collections.lines.features, 'station-siding')).toBe(1);
    expect(kinds(collections.lines.features, 'station-buffer')).toBeGreaterThanOrEqual(1);
    expect(kinds(collections.lines.features, 'corridor-rail')).toBeGreaterThan(0);
    // Span 350 m hanya untuk segmen auto-block-350 (seg-a & seg-b), bukan seg-c single track.
    const spanFeatures = collections.lines.features.filter((f) => f.properties['kind'] === 'block-span');
    expect(spanFeatures.length).toBeGreaterThan(0);
    expect(spanFeatures.every((f) => f.properties['segmentId'] !== 'seg-c')).toBe(true);
    expect(kinds(collections.lines.features, 'block-span-tick')).toBeGreaterThanOrEqual(spanFeatures.length);
    // Sorot okupansi blok terisi (merah) muncul dari probe aktif.
    const occupiedFills = collections.fills.features.filter((f) => f.properties['state'] === 'occupied');
    expect(occupiedFills.length).toBeGreaterThan(0);
    expect(occupiedFills.every((f) => f.properties['segmentId'] === 'seg-b')).toBe(true);
    // Marker probe & wesel.
    expect(kinds(collections.probes.features, 'probe')).toBe(1);
    expect(kinds(collections.markers.features, 'turnout')).toBeGreaterThan(0);
    // Setiap geometri polyline valid & tidak NaN.
    for (const line of collections.lines.features) {
      const coords = (line.geometry as { coordinates: Array<[number, number]> }).coordinates;
      expect(coords.length).toBeGreaterThanOrEqual(2);
      for (const [lng, lat] of coords) {
        expect(Number.isFinite(lng) && Number.isFinite(lat)).toBe(true);
      }
    }
  });

  it('jalur tanpa span: single track & double non-LAA hanya punya status label, tanpa block-span/fill span', () => {
    const state = stationFixture();
    const scene = sceneOf(state);
    // seg-c single track: tidak ada lane rail & tidak ada span.
    const segC = scene.segments.find((s) => s.segmentId === 'seg-c');
    expect(segC?.autoBlock).toBe(false);
    expect(segC?.blocks.every((b) => b.span === null)).toBe(true);
    expect(scene.statusLabels.some((s) => s.segmentId === 'seg-c' && s.kind === 'single-track')).toBe(true);
    const collections = buildSignalingDetailCollections(scene);
    const segCSpan = collections.lines.features.filter(
      (f) => f.properties['segmentId'] === 'seg-c' && f.properties['kind'] === 'block-span',
    );
    expect(segCSpan).toHaveLength(0);
    // Semua span yang ada berada di segmen auto-block-350.
    const autoIds = new Set(scene.segments.filter((s) => s.autoBlock).map((s) => s.segmentId));
    for (const f of collections.lines.features) {
      if (f.properties['kind'] === 'block-span' || f.properties['kind'] === 'block-span-tick') {
        expect(autoIds.has(String(f.properties['segmentId']))).toBe(true);
      }
    }
  });

  it('Worker (SimHost) menangani spawnProbeTrain/removeProbeTrain/clearProbeTrains + snapshot propagasi aspek', async () => {
    const messages: WorkerToUiMessage[] = [];
    const host = new SimHost({ now: () => 1_000, post: (message) => messages.push(message) });
    const state = stationFixture();
    host.handleMessage({ type: 'init', cmdId: 'init', state, regionData: null });
    host.handleMessage({ type: 'spawnProbeTrain', cmdId: 'spawn', segmentId: 'seg-b', direction: 'fwd', name: 'W' });
    const results = messages.filter(
      (m): m is Extract<WorkerToUiMessage, { type: 'commandResult' }> => m.type === 'commandResult',
    );
    expect(results.some((r) => r.result.cmdId === 'spawn' && r.result.ok)).toBe(true);
    const snapshot = host.getState();
    expect(snapshot?.signaling.testProbes).toHaveLength(1);
    const probeId = snapshot?.signaling.testProbes[0]?.id as string;
    // Pemain menjalankan tick via loop Worker: majukan waktu nyata.
    host.handleMessage({ type: 'setSpeed', cmdId: 'spd', speed: 8 });
    // Akses loop internal via getState setelah tick manual engine (SimHost memakai engine tick yang sama).
    const afterTick = tick(host.getState() as GameState).state;
    expect(afterTick.time.totalTick).toBe(1);
    host.handleMessage({ type: 'removeProbeTrain', cmdId: 'rm', probeId });
    host.handleMessage({ type: 'clearProbeTrains', cmdId: 'clr' });
    const results2 = messages.filter(
      (m): m is Extract<WorkerToUiMessage, { type: 'commandResult' }> => m.type === 'commandResult',
    );
    expect(results2.some((r) => r.result.cmdId === 'rm' && r.result.ok)).toBe(true);
    expect(results2.some((r) => r.result.cmdId === 'clr' && r.result.ok)).toBe(true);
    expect(host.getState()?.signaling.testProbes).toHaveLength(0);
    const snapshots = messages.filter(
      (m): m is Extract<WorkerToUiMessage, { type: 'snapshot' }> => m.type === 'snapshot',
    );
    const last = snapshots[snapshots.length - 1];
    expect(last?.snapshot.signaling.testProbes).toEqual([]);
    // Snapshot memuat aspek murni & mode blok untuk detail zoom-in.
    const anySignal = last?.snapshot.signaling.signals[0];
    expect(anySignal?.aspect).toMatch(/^(red|yellow|green)$/);
    expect(typeof anySignal?.aspectReason).toBe('string');
    expect(['auto-block-350', 'single-track-token', 'conventional', null]).toContain(anySignal?.blockMode ?? null);
  });
});
