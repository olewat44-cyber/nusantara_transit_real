import { describe, expect, it } from 'vitest';
import type { Command, Phase3BCommandPayload } from '../../src/engine/commands';
import { computeLaaPower } from '../../src/engine/electrification/power';
import { applyCommand, createNewGame, tick } from '../../src/engine/engine';
import { buildSignalingSnapshot } from '../../src/engine/snapshot';
import { rebuildBlocks } from '../../src/engine/signaling/blocks';
import type {
  Coord,
  Gardu,
  GameState,
  SegLaa,
  Segment,
  Station,
  TrackNode,
} from '../../src/engine/types';
import {
  CORRIDOR_LANE_OFFSET_M,
  DETAIL_LANE_HALF_SPACING_M,
  DETAIL_ZOOM_THRESHOLD,
  MAIN_TRACK_OFFSET_M,
  MIN_BOARD_SEPARATION_M,
  SPAN_LINE_OFFSET_M,
  buildDetailScene,
  computeStationAxis,
  computeStationLayout,
  corridorLaneGeometry,
  dedupeBoardAnchors,
  localToWorld,
  metersPerDegLon,
  offsetPolylineM,
  pointAlongPolylineM,
  polylineLengthM,
  segmentGeometryPoints,
  sliceBlockPolyline,
  trimCorridorGeometry,
  worldToLocal,
} from '../../src/render/map/stationDetailGeometry';
import { M_PER_DEG_LAT } from '../../src/render/map/stationDetailGeometry';

// ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
// Helper fixture
// ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━

function offsetCoord(from: Coord, bearingDeg: number, distM: number): Coord {
  const rad = (bearingDeg * Math.PI) / 180;
  const mLon = M_PER_DEG_LAT * Math.cos((from.lat * Math.PI) / 180);
  return {
    lng: from.lng + (Math.sin(rad) * distM) / mLon,
    lat: from.lat + (Math.cos(rad) * distM) / M_PER_DEG_LAT,
  };
}

function distanceM(a: Coord, b: Coord): number {
  const latRef = (a.lat + b.lat) / 2;
  const dx = (a.lng - b.lng) * metersPerDegLon(latRef);
  const dy = (a.lat - b.lat) * M_PER_DEG_LAT;
  return Math.hypot(dx, dy);
}

function makeSeg(
  id: string,
  fromNodeId: string,
  toNodeId: string,
  from: Coord,
  to: Coord,
  overrides: Partial<Segment> = {},
): Segment {
  const geometry = overrides.geometry ?? [from, to];
  return {
    id,
    fromNodeId,
    toNodeId,
    from,
    to,
    geometry,
    tracks: 2,
    structure: 'atGrade',
    status: 'active',
    speedClassKmh: 120,
    speedLimitKmh: 120,
    electrified: true,
    lengthM: polylineLengthM(geometry),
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

interface FixtureOptions {
  readonly platformTracks?: number;
  readonly sidingTracks?: number;
  readonly segBLen?: number;
  readonly segBElectrified?: boolean;
  readonly segAUnpowered?: boolean;
  readonly segBPowerOut?: boolean;
  readonly singleTrackTail?: boolean;
  readonly stationAtOriginOnly?: boolean;
}

/**
 * Fixture dasar: n-1 —(seg-a 1400 m double ber-LAA)— n-2 (st-1) —(seg-b double ber-LAA)— n-3
 * —(seg-c single 800 m)— n-4. Arah koridor = timur (bearing 90°).
 */
function stationFixture(options: FixtureOptions = {}): GameState {
  const base = createNewGame({ mode: 'Sandbox', difficulty: 'Normal', company: 'Uji Detail', seed: 404 });
  const origin: Coord = { lng: 106.8, lat: -6.2 };
  const segBLen = options.segBLen ?? 1400;
  const n1 = offsetCoord(origin, 270, 1400);
  const n2 = origin;
  const n3 = offsetCoord(n2, 90, segBLen);
  const n4 = offsetCoord(n3, 90, 800);
  const nodes: TrackNode[] = [
    { id: 'n-1', coord: n1, kind: 'junction', stationId: null, depotId: null },
    { id: 'n-2', coord: n2, kind: 'station', stationId: 'st-1', depotId: null },
    { id: 'n-3', coord: n3, kind: 'junction', stationId: null, depotId: null },
    { id: 'n-4', coord: n4, kind: 'buffer', stationId: null, depotId: null },
  ];
  const segBOverrides: Partial<Segment> =
    options.segBElectrified === false ? { lengthM: segBLen, electrified: false } : { lengthM: segBLen };
  const segments: Segment[] = [
    makeSeg('seg-a', 'n-1', 'n-2', n1, n2, { lengthM: 1400 }),
    makeSeg('seg-b', 'n-2', 'n-3', n2, n3, segBOverrides),
    makeSeg('seg-c', 'n-3', 'n-4', n3, n4, {
      tracks: 1,
      electrified: options.singleTrackTail === true,
      lengthM: 800,
    }),
  ];
  const stations: Station[] = [
    {
      id: 'st-1',
      name: 'Stasiun Uji',
      coord: n2,
      mode: 'KRL',
      status: 'active',
      platformTracks: options.platformTracks ?? 2,
      sidingTracks: options.sidingTracks ?? 1,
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
    },
  ];
  const gardus: Gardu[] = [
    {
      id: 'gardu-1',
      name: 'Gardu Uji',
      coord: n2,
      status: 'active',
      capacityKva: 100_000,
      builtAtTick: 0,
      constructionProjectId: null,
      nodeId: 'n-2',
      buildCost: 1,
    },
  ];
  const laaBase: SegLaa[] = segments
    .filter((s) => s.electrified)
    .map((s) => ({
      id: `laa-${s.id}`,
      segmentId: s.id,
      status: 'active' as const,
      installedAtTick: 0,
      constructionProjectId: null,
    }));
  let segLaa = computeLaaPower(nodes, segments, gardus, laaBase, []);
  if (options.segAUnpowered) {
    segLaa = segLaa.map((laa) => (laa.segmentId === 'seg-a' ? { ...laa, powered: false } : laa));
  }
  if (options.segBPowerOut) {
    segLaa = segLaa.map((laa) => (laa.segmentId === 'seg-b' ? { ...laa, powered: false } : laa));
  }
  const state: GameState = {
    ...base,
    nodes,
    segments,
    stations,
    gardus,
    segLaa,
    electrification: { version: 1, faults: [] },
    faults: [],
    networkVersion: base.networkVersion + 1,
    stationVersion: base.stationVersion + 1,
    electrificationVersion: base.electrificationVersion + 1,
  };
  return rebuildBlocks(state);
}

function sceneOf(state: GameState): ReturnType<typeof buildDetailScene> {
  return buildDetailScene({
    signaling: buildSignalingSnapshot(state),
    segments: state.segments,
    stations: state.stations,
    segLaa: state.segLaa,
    faults: state.faults,
  });
}

function send(state: GameState, command: Phase3BCommandPayload): GameState {
  return applyCommand(state, { ...command, cmdId: 'c-detail' } as Command).state;
}

// ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
// P3C-1 — Geometri zoom-in stasiun & blok 350 m
// ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━

describe('P3C-1 Geometri detail stasiun & blok 350 m', () => {
  it('proyeksi lokal ↔ dunia bolak-balik akurat & bebas NaN pada semua bearing', () => {
    const origin: Coord = { lng: 106.8, lat: -6.2 };
    for (const bearingDeg of [0, 45, 90, 180, 270]) {
      const frame = { origin, headingRad: (bearingDeg * Math.PI) / 180 };
      for (const point of [
        { x: 120, y: -40 },
        { x: -300, y: 75 },
        { x: 0, y: 0 },
      ]) {
        const world = localToWorld(frame, point);
        const back = worldToLocal(frame, world);
        expect(Number.isFinite(world.lng)).toBe(true);
        expect(Number.isFinite(world.lat)).toBe(true);
        expect(Math.hypot(back.x - point.x, back.y - point.y)).toBeLessThan(1e-6);
      }
    }
    expect(DETAIL_ZOOM_THRESHOLD).toBe(14.5);
  });

  it('sumbu stasiun mengikuti bearing segmen aktual (0/45/90/180/270°)', () => {
    const origin: Coord = { lng: 106.8, lat: -6.2 };
    for (const bearingDeg of [0, 45, 90, 180, 270]) {
      const other = offsetCoord(origin, bearingDeg, 1200);
      const segment = makeSeg('seg-x', 'ns', 'nx', origin, other, { lengthM: 1200 });
      const axis = computeStationAxis({ coord: origin, nodeId: 'ns' }, [segment]);
      const expected = ((bearingDeg * Math.PI) / 180) % (Math.PI * 2);
      const diff = Math.abs(Math.atan2(Math.sin(axis.headingRad - expected), Math.cos(axis.headingRad - expected)));
      expect(diff).toBeLessThan(1e-6);
      expect(axis.sourceSegmentId).toBe('seg-x');
      expect(axis.shortestAdjacentLengthM).toBe(1200);
    }
  });

  it('sambungan ujung jalur utama ke segmen tetangga tanpa celah (gap < 0,01 m)', () => {
    expect(MAIN_TRACK_OFFSET_M).toBe(DETAIL_LANE_HALF_SPACING_M);
    expect(CORRIDOR_LANE_OFFSET_M).toBe(DETAIL_LANE_HALF_SPACING_M);
    const state = stationFixture();
    const scene = sceneOf(state);
    const layout = scene.stations.find((s) => s.stationId === 'st-1');
    expect(layout).toBeDefined();
    if (!layout) return;
    expect(layout.connectionHead).not.toBeNull();
    expect(layout.connectionTail).not.toBeNull();
    const segA = state.segments.find((s) => s.id === 'seg-a') as Segment;
    const segB = state.segments.find((s) => s.id === 'seg-b') as Segment;

    // Titik potong pada segmen tetangga (jarak cutM dari node stasiun).
    const cutB = layout.cutConnections.find((c) => c.segmentId === 'seg-b');
    const cutA = layout.cutConnections.find((c) => c.segmentId === 'seg-a');
    expect(cutB?.nodeSide).toBe('from');
    expect(cutA?.nodeSide).toBe('to');
    const expectedHead = pointAlongPolylineM(segmentGeometryPoints(segB), cutB?.cutM ?? 0);
    const reversedA = [...segmentGeometryPoints(segA)].reverse();
    const expectedTail = pointAlongPolylineM(reversedA, cutA?.cutM ?? 0);
    expect(distanceM(layout.connectionHead as Coord, expectedHead)).toBeLessThan(0.01);
    expect(distanceM(layout.connectionTail as Coord, expectedTail)).toBeLessThan(0.01);

    // Ujung jalur lurus stasiun harus sama persis dengan awal lajur koridor yang sudah di-trim
    // (bukan lagi titik tengah centerline) — gap < 0,01 m untuk kedua lajur.
    for (const lane of ['fwd', 'bwd'] as const) {
      const main = layout.rails.find((r) => r.role === 'main' && r.lane === lane);
      expect(main).toBeDefined();
      if (!main) continue;
      const first = main.points[0] as Coord;
      const last = main.points[main.points.length - 1] as Coord;
      const laneA = trimCorridorGeometry(
        corridorLaneGeometry(segA, lane, 'right'),
        0,
        cutA?.cutM ?? 0,
      );
      const laneB = trimCorridorGeometry(
        corridorLaneGeometry(segB, lane, 'right'),
        cutB?.cutM ?? 0,
        0,
      );
      expect(laneA.length).toBeGreaterThanOrEqual(2);
      expect(laneB.length).toBeGreaterThanOrEqual(2);
      expect(distanceM(first, laneA[laneA.length - 1] as Coord)).toBeLessThan(0.01);
      expect(distanceM(last, laneB[0] as Coord)).toBeLessThan(0.01);
      for (const p of main.points) {
        expect(Number.isFinite(p.lng) && Number.isFinite(p.lat)).toBe(true);
      }
    }
  });

  it('layout stasiun 2/4/6 peron + siding: jalur belok < 50 km/j, siding < 50 km/j, sinyal lengkap', () => {
    for (const platformTracks of [2, 4, 6]) {
      const state = stationFixture({ platformTracks, sidingTracks: 2 });
      const scene = sceneOf(state);
      const layout = scene.stations.find((s) => s.stationId === 'st-1');
      expect(layout).toBeDefined();
      if (!layout) return;
      // Kapasitas patch: 1 loop per jalur peron (2/4/6 jalur → 2/4/6 loop).
      const loopRails = layout.rails.filter((r) => r.role === 'loop');
      expect(loopRails).toHaveLength(platformTracks);
      for (const rail of loopRails) {
        expect(rail.speedKmh).toBeLessThan(50);
        expect(rail.speedKmh).toBe(40);
      }
      const sidingRails = layout.rails.filter((r) => r.role === 'siding');
      expect(sidingRails).toHaveLength(2);
      for (const rail of sidingRails) {
        expect(rail.speedKmh).toBeLessThan(50);
        expect(rail.speedKmh).toBe(30);
      }
      // Sinyal: entry 2, through 2, exit per jalur peron + sinyal blok per siding.
      expect(layout.signalAnchors.filter((a) => a.kind === 'entry')).toHaveLength(2);
      expect(layout.signalAnchors.filter((a) => a.kind === 'through')).toHaveLength(2);
      expect(layout.signalAnchors.filter((a) => a.kind === 'exit')).toHaveLength(platformTracks);
      expect(layout.signalAnchors.filter((a) => a.kind === 'block')).toHaveLength(2);
      for (const anchor of layout.signalAnchors) {
        expect(Number.isFinite(anchor.coord.lng) && Number.isFinite(anchor.coord.lat)).toBe(true);
      }
      // Papan kecepatan: semua label peron & siding < 50 km/j.
      const boardLabels = layout.boardAnchors.map((b) => b.label);
      expect(boardLabels).toContain('40km/j');
      expect(boardLabels).toContain('30km/j');
      for (const board of layout.boardAnchors) {
        if (board.anchorKind === 'station-loop') expect(board.speedKmh).toBeLessThan(50);
        if (board.anchorKind === 'siding') expect(board.speedKmh).toBeLessThan(50);
      }
      // Deduplikasi: tidak ada dua board lebih dekat dari ambang minimum.
      for (let i = 0; i < layout.boardAnchors.length; i += 1) {
        for (let j = i + 1; j < layout.boardAnchors.length; j += 1) {
          const a = layout.boardAnchors[i] as (typeof layout.boardAnchors)[number];
          const b = layout.boardAnchors[j] as (typeof layout.boardAnchors)[number];
          expect(distanceM(a.coord, b.coord)).toBeGreaterThanOrEqual(MIN_BOARD_SEPARATION_M - 1e-6);
        }
      }
      // Buffer stop: tidak ada di sisi yang tersambung segmen.
      expect(layout.bufferStops.filter((b) => b.id.includes('main'))).toHaveLength(0);
      expect(layout.bufferStops.filter((b) => b.id.includes('siding'))).toHaveLength(2);
    }
  });

  it('stasiun terminus single track: buffer stop bersih, sinyal & papan tetap valid tanpa NaN', () => {
    const base = createNewGame({ mode: 'Sandbox', difficulty: 'Normal', company: 'Terminus', seed: 505 });
    const origin: Coord = { lng: 106.8, lat: -6.2 };
    const end = offsetCoord(origin, 90, 900);
    const nodes: TrackNode[] = [
      { id: 'nt-1', coord: origin, kind: 'station', stationId: 'st-t', depotId: null },
      { id: 'nt-2', coord: end, kind: 'buffer', stationId: null, depotId: null },
    ];
    const segment = makeSeg('seg-t', 'nt-1', 'nt-2', origin, end, {
      tracks: 1,
      electrified: false,
      lengthM: 900,
    });
    const station: Station = {
      id: 'st-t',
      name: 'Terminus',
      coord: origin,
      mode: 'KRL',
      status: 'active',
      platformTracks: 2,
      sidingTracks: 0,
      hasThroughTrack: false,
      platformPolicy: 'auto',
      upgrades: [],
      condition: 100,
      atClosureRisk: false,
      comfort: 60,
      buildCost: 1,
      builtAtTick: 0,
      constructionProjectId: null,
      upgradingProjectId: null,
      nodeId: 'nt-1',
      connectedTrackCount: 1,
    };
    const state: GameState = rebuildBlocks({
      ...base,
      nodes,
      segments: [segment],
      stations: [station],
      segLaa: [],
      networkVersion: base.networkVersion + 1,
      stationVersion: base.stationVersion + 1,
    });
    const scene = sceneOf(state);
    const layout = scene.stations.find((s) => s.stationId === 'st-t');
    expect(layout).toBeDefined();
    if (!layout) return;
    // Sisi tanpa rel (−X) punya buffer stop untuk kedua jalur utama.
    expect(layout.bufferStops.filter((b) => !b.id.includes('siding')).length).toBeGreaterThanOrEqual(2);
    expect(layout.connectionTail).toBeNull();
    expect(layout.connectionHead).not.toBeNull();
    const loopRails = layout.rails.filter((r) => r.role === 'loop');
    expect(loopRails.length).toBeGreaterThanOrEqual(2);
    for (const rail of loopRails) expect(rail.speedKmh).toBeLessThan(50);
    expect(layout.signalAnchors.some((a) => a.kind === 'entry')).toBe(true);
    expect(layout.signalAnchors.some((a) => a.kind === 'exit')).toBe(true);
    expect(layout.signalAnchors.some((a) => a.kind === 'through')).toBe(false);
    for (const anchor of [...layout.signalAnchors, ...layout.boardAnchors]) {
      expect(Number.isFinite(anchor.coord.lng) && Number.isFinite(anchor.coord.lat)).toBe(true);
    }
  });

  it('RUNNING_HAND left mencerminkan posisi sinyal & papan secara simetris terhadap right', () => {
    const state = stationFixture();
    const snap = buildSignalingSnapshot(state);
    const topology = snap.stationTopologies['st-1'];
    expect(topology).toBeDefined();
    if (!topology) return;
    const station = state.stations[0] as Station;
    const baseInput = {
      station,
      topology,
      signals: snap.signals,
      speedBoards: topology.speedBoards,
      adjacentSegments: state.segments,
    };
    const right = computeStationLayout({ ...baseInput, runningHand: 'right' });
    const left = computeStationLayout({ ...baseInput, runningHand: 'left' });
    expect(right.headingRad).toBeCloseTo(left.headingRad, 9);
    expect(right.halfLengthM).toBe(left.halfLengthM);
    expect(left.signalAnchors).toHaveLength(right.signalAnchors.length);
    for (const anchor of right.signalAnchors) {
      const other = left.signalAnchors.find((a) => a.signalId === anchor.signalId);
      expect(other).toBeDefined();
      if (!other) continue;
      const lr = worldToLocal(right.frame, anchor.coord);
      const ll = worldToLocal(left.frame, other.coord);
      expect(distanceM(other.coord, { lng: anchor.coord.lng, lat: 2 * right.frame.origin.lat - anchor.coord.lat })).toBeLessThan(0.05);
      expect(ll.x).toBeCloseTo(lr.x, 2);
      expect(ll.y).toBeCloseTo(-lr.y, 2);
    }
    // Papan kecepatan juga dicerminkan.
    const rightBoard = right.boardAnchors.find((b) => b.anchorKind === 'station-loop' && b.lane === 'fwd');
    const leftBoard = left.boardAnchors.find((b) => b.anchorKind === 'station-loop' && b.lane === 'fwd');
    expect(rightBoard).toBeDefined();
    expect(leftBoard).toBeDefined();
    if (rightBoard && leftBoard) {
      const lr = worldToLocal(right.frame, rightBoard.coord);
      const ll = worldToLocal(left.frame, leftBoard.coord);
      expect(ll.y).toBeCloseTo(-lr.y, 6);
    }
    // Lajur fwd (right) berada di sisi Y negatif sumbu; ter-mirror ke Y positif pada left.
    const fwdLoopRight = right.rails.find((r) => r.role === 'loop' && r.lane === 'fwd' && r.id.endsWith('-0'));
    const fwdLoopLeft = left.rails.find((r) => r.role === 'loop' && r.lane === 'fwd' && r.id.endsWith('-0'));
    if (fwdLoopRight && fwdLoopLeft) {
      const midR = worldToLocal(right.frame, fwdLoopRight.points[1] as Coord);
      const midL = worldToLocal(left.frame, fwdLoopLeft.points[1] as Coord);
      expect(midR.y).toBeLessThan(0);
      expect(midL.y).toBeGreaterThan(0);
    }
  });

  it('blok 350 m: segmen double berdaya dipecah 350 m per lajur + span, sinyal blok & lane rails', () => {
    const state = stationFixture();
    const scene = sceneOf(state);
    const segA = scene.segments.find((s) => s.segmentId === 'seg-a');
    expect(segA).toBeDefined();
    if (!segA) return;
    expect(segA.mode).toBe('auto-block-350');
    expect(segA.autoBlock).toBe(true);
    expect(segA.blocks).toHaveLength(8); // 1400 m → 4 blok × 2 lajur
    expect(segA.laneRails).toHaveLength(2);
    expect(segA.statusLabel).toBeNull();
    const fwdBlocks = segA.blocks.filter((b) => b.lane === 'fwd').sort((a, b) => a.index - b.index);
    expect(fwdBlocks).toHaveLength(4);
    // Blok jauh dari stasiun: span 350 m penuh + kapsul sinyal.
    for (const block of fwdBlocks.slice(0, 2)) {
      expect(block.span).not.toBeNull();
      expect(block.span?.label).toBe('350m');
      expect(block.span?.ticks).toHaveLength(2);
      expect(block.span?.points.length).toBeGreaterThanOrEqual(2);
      expect(block.span?.labelCoord.lng).toBeTypeOf('number');
      expect(block.signalAnchors).toHaveLength(1);
      expect(block.fillPolygon.length).toBeGreaterThanOrEqual(4);
    }
    // Blok yang menembus zona eksklusi stasiun dipotong (label panjang terlihat), blok paling
    // dekat stasiun disembunyikan total (span null, tanpa kapsul sinyal blok).
    const clipped = fwdBlocks[2] as (typeof fwdBlocks)[number];
    expect(clipped.span).not.toBeNull();
    expect(Number.parseInt(clipped.span?.label ?? '0', 10)).toBeGreaterThan(0);
    expect(Number.parseInt(clipped.span?.label ?? '0', 10)).toBeLessThan(350);
    const hidden = fwdBlocks[3] as (typeof fwdBlocks)[number];
    expect(hidden.span).toBeNull();
    expect(hidden.signalAnchors).toHaveLength(0);
    // Blok fwd pertama dekat fromNode (n-1, barat), blok bwd pertama dekat toNode (n-2, timur).
    const seg = state.segments.find((s) => s.id === 'seg-a') as Segment;
    const fwd0 = fwdBlocks[0] as (typeof fwdBlocks)[number];
    const bwdBlocks = segA.blocks.filter((b) => b.lane === 'bwd').sort((a, b) => a.index - b.index);
    const bwd0 = bwdBlocks[0] as (typeof bwdBlocks)[number];
    expect(distanceM(fwd0.points[0] as Coord, seg.from)).toBeLessThan(1);
    expect(distanceM(bwd0.points[0] as Coord, seg.to)).toBeLessThan(1);
    // Span sejajar kapsul sinyal di sisi yang sama namun lebih luar (offsetInner < offsetOuter).
    const spanMid = fwd0.span?.labelCoord as Coord;
    const signalAnchor = fwd0.signalAnchors[0]?.coord as Coord;
    const frame = { origin: seg.from, headingRad: (90 * Math.PI) / 180 };
    const localSpan = worldToLocal(frame, spanMid);
    const localSignal = worldToLocal(frame, signalAnchor);
    expect(localSpan.y).toBeLessThan(0); // span di sisi kanan arah fwd (sama dengan kapsul)
    expect(localSignal.y).toBeLessThan(0); // kapsul sinyal di sisi kanan arah fwd
    expect(Math.abs(localSpan.y)).toBeGreaterThan(Math.abs(localSignal.y) + 20);
    expect(Math.abs(localSpan.y)).toBeGreaterThan(CORRIDOR_LANE_OFFSET_M + SPAN_LINE_OFFSET_M - 2);
  });

  it('pemotongan blok pada kurva mengikuti poliline (bukan garis lurus) & offset span konstan', () => {
    // Bangun segmen melengkung (busur lingkaran R = 600 m, panjang ±1.050 m).
    const origin: Coord = { lng: 106.8, lat: -6.2 };
    const radius = 600;
    const angle = 1050 / radius;
    const points: Coord[] = [];
    for (let i = 0; i <= 14; i += 1) {
      const t = (angle * i) / 14;
      points.push(localToWorldPoint(origin, radius, t));
    }
    const curved = makeSeg('seg-curve', 'c-1', 'c-2', points[0] as Coord, points[points.length - 1] as Coord, {
      geometry: points,
      lengthM: polylineLengthM(points),
    });
    // Blok dipotong mengikuti rasio offset segmen.
    const blockFwd = sliceBlockPolyline(curved, 'fwd', { startOffsetM: 0, endOffsetM: curved.lengthM / 3 });
    expect(blockFwd.length).toBeGreaterThanOrEqual(3);
    const chord = distanceM(blockFwd[0] as Coord, blockFwd[blockFwd.length - 1] as Coord);
    const arc = polylineLengthM(blockFwd);
    expect(arc).toBeGreaterThan(chord + 4); // busur jelas lebih panjang dari tali busur
    const blockBwd = sliceBlockPolyline(curved, 'bwd', { startOffsetM: 0, endOffsetM: curved.lengthM / 3 });
    // Blok bwd index 0 berada di ujung toNode (dekat titik terakhir geometri).
    expect(distanceM(blockBwd[0] as Coord, curved.to)).toBeLessThan(1);
    // Offset span konstan di titik tengah busur: tidak melayang keluar tikungan.
    const span = offsetPolylineM(blockFwd, CORRIDOR_LANE_OFFSET_M + SPAN_LINE_OFFSET_M);
    expect(span.length).toBe(blockFwd.length);
    const midSpan = span[Math.floor(span.length / 2)] as Coord;
    expect(Number.isFinite(midSpan.lng) && Number.isFinite(midSpan.lat)).toBe(true);
    for (let i = 0; i < span.length; i += 1) {
      const d = distanceM(span[i] as Coord, blockFwd[i] as Coord);
      expect(d).toBeGreaterThan(CORRIDOR_LANE_OFFSET_M + SPAN_LINE_OFFSET_M - 6);
      expect(d).toBeLessThan(CORRIDOR_LANE_OFFSET_M + SPAN_LINE_OFFSET_M + 6);
    }

    // Scene penuh untuk segmen lengkung: auto-block-350 tetap terbentuk dengan label 350m.
    const base = createNewGame({ mode: 'Sandbox', difficulty: 'Normal', company: 'Kurva', seed: 606 });
    const nodes: TrackNode[] = [
      { id: 'c-1', coord: curved.from, kind: 'junction', stationId: null, depotId: null },
      { id: 'c-2', coord: curved.to, kind: 'buffer', stationId: null, depotId: null },
    ];
    const gardu: Gardu = {
      id: 'g-c',
      name: 'G Kurva',
      coord: curved.from,
      status: 'active',
      capacityKva: 100_000,
      builtAtTick: 0,
      constructionProjectId: null,
      nodeId: 'c-1',
      buildCost: 1,
    };
    const laaBase: SegLaa[] = [
      { id: 'laa-curve', segmentId: 'seg-curve', status: 'active', installedAtTick: 0, constructionProjectId: null },
    ];
    const state: GameState = rebuildBlocks({
      ...base,
      nodes,
      segments: [curved],
      stations: [],
      gardus: [gardu],
      segLaa: computeLaaPower(nodes, [curved], [gardu], laaBase, []),
      electrification: { version: 1, faults: [] },
      faults: [],
      networkVersion: base.networkVersion + 1,
      electrificationVersion: base.electrificationVersion + 1,
    });
    const scene = sceneOf(state);
    const segScene = scene.segments.find((s) => s.segmentId === 'seg-curve');
    expect(segScene?.mode).toBe('auto-block-350');
    expect(segScene?.blocks.length).toBeGreaterThanOrEqual(6);
    for (const block of segScene?.blocks ?? []) {
      expect(block.span?.label).toMatch(/m$/);
      expect(Number.isFinite(block.span?.labelCoord.lng)).toBe(true);
    }
  });

  it('non-auto-350 jujur: single track & double non-LAA tanpa span 350 m; powerOut ditandai', () => {
    // Single track seg-c pada fixture standar.
    const state = stationFixture();
    const scene = sceneOf(state);
    const segC = scene.segments.find((s) => s.segmentId === 'seg-c');
    expect(segC?.mode).toBe('single-track');
    expect(segC?.autoBlock).toBe(false);
    expect(segC?.statusKind).toBe('single-track');
    expect(segC?.laneRails).toHaveLength(0);
    expect(segC?.statusLabel?.kind).toBe('single-track');
    for (const block of segC?.blocks ?? []) {
      expect(block.span).toBeNull();
      expect(block.blockMode).toBe('single-track-token');
    }

    // Double track belum ber-LAA (seg-b electrified = false).
    const convState = stationFixture({ segBElectrified: false });
    const convScene = sceneOf(convState);
    const segBConv = convScene.segments.find((s) => s.segmentId === 'seg-b');
    expect(segBConv?.mode).toBe('conventional');
    expect(segBConv?.autoBlock).toBe(false);
    expect(segBConv?.statusKind).toBe('conventional');
    expect(segBConv?.statusLabel?.kind).toBe('conventional');
    for (const block of segBConv?.blocks ?? []) {
      expect(block.span).toBeNull();
      expect(block.blockMode).toBe('conventional');
    }
    // Tidak ada satu pun span untuk segmen conventional.
    expect(convScene.spanLabels.some((label) => label.blockId.includes('seg-b'))).toBe(false);

    // Double track LAA putus (powered=false) → status power-out, tanpa span.
    const outageState = stationFixture({ segBPowerOut: true });
    const outageScene = sceneOf(outageState);
    const segBOut = outageScene.segments.find((s) => s.segmentId === 'seg-b');
    expect(segBOut?.mode).toBe('power-out');
    expect(segBOut?.statusKind).toBe('power-out');
    expect(segBOut?.statusLabel?.kind).toBe('power-out');
    for (const block of segBOut?.blocks ?? []) {
      expect(block.span).toBeNull();
      expect(block.highlight).toBe('power-out');
    }
    expect(outageScene.spanLabels.some((label) => label.blockId.includes('seg-b'))).toBe(false);
    // seg-a tetap auto-block-350.
    expect(outageScene.segments.find((s) => s.segmentId === 'seg-a')?.mode).toBe('auto-block-350');
  });

  it('deduplikasi papan kecepatan: anchor rapat dibuang deterministik', () => {
    const a = { boardId: 'b1', coord: { lng: 106.8, lat: -6.2 } };
    const b = { boardId: 'b2', coord: { lng: 106.8, lat: -6.2 + 5 / M_PER_DEG_LAT } }; // 5 m
    const c = { boardId: 'b3', coord: { lng: 106.8, lat: -6.2 + 200 / M_PER_DEG_LAT } }; // 200 m
    const kept = dedupeBoardAnchors([a, b, c], MIN_BOARD_SEPARATION_M);
    expect(kept.map((k) => k.boardId)).toEqual(['b1', 'b3']);
  });

  it('highlight blok: terisi (merah), dipesan rute (biru), terganggu (kuning) & probe marker', () => {
    let state = stationFixture();
    // Spawn probe KRL di seg-b → menempati blok pertama & rute aktif memesan blok berikutnya.
    state = send(state, { type: 'spawnProbeTrain', segmentId: 'seg-b', direction: 'fwd', name: 'P1' });
    state = tick(state).state;
    const probe = state.signaling.testProbes[0];
    expect(probe).toBeDefined();
    const scene = sceneOf(state);
    expect(scene.probes).toHaveLength(1);
    const marker = scene.probes[0];
    expect(marker?.probeId).toBe(probe?.id);
    expect(Number.isFinite(marker?.coord.lng) && Number.isFinite(marker?.coord.lat)).toBe(true);
    const segB = scene.segments.find((s) => s.segmentId === 'seg-b');
    expect(segB).toBeDefined();
    const occupied = segB?.blocks.filter((b) => b.highlight === 'occupied') ?? [];
    expect(occupied.some((b) => b.blockId === probe?.blockId)).toBe(true);
    expect(segB?.blocks.some((b) => b.highlight === 'reserved')).toBe(true);
    // Probe marker berada di sekitar seg-b (bukan NaN / koordinat 0,0).
    expect(Math.abs((marker?.coord.lng ?? 0) - 106.8)).toBeLessThan(0.05);
    expect(Math.abs((marker?.coord.lat ?? 0) - -6.2)).toBeLessThan(0.05);

    // Area signalDegraded aktif pada seg-a → blok bebas di seg-a disorot 'degraded' (kuning).
    const snap = buildSignalingSnapshot(state);
    const snapDeg = {
      ...snap,
      signalDegradedAreas: [
        {
          id: 'sd-uji',
          areaId: 'area-seg-a',
          affectedSegmentIds: ['seg-a'],
          startedTick: 0,
          endsTick: 600,
          durationTicks: 600,
          repairCost: 50_000_000_000,
          status: 'active' as const,
          resolvedTick: null,
          testTriggered: true,
        },
      ],
    };
    const sceneDeg = buildDetailScene({
      signaling: snapDeg,
      segments: state.segments,
      stations: state.stations,
      segLaa: state.segLaa,
      faults: state.faults,
    });
    const segA = sceneDeg.segments.find((s) => s.segmentId === 'seg-a');
    expect(segA?.blocks.some((b) => b.highlight === 'degraded')).toBe(true);
  });

  it('sinkronisasi kaskade aspek dari snapshot: blok elektrik merah/kuning/hijau & exit merah → entry kuning', () => {
    const base = stationFixture({ platformTracks: 2, sidingTracks: 0 });
    // Tempatkan probe listrik di blok fwd-2 seg-b (indeks 2) → B_n merah, B_{n-1} kuning, B_{n-2} hijau.
    const occupiedBlockId = 'blk-seg-b-fwd-2';
    const withProbe: GameState = {
      ...base,
      signaling: {
        ...base.signaling,
        testProbes: [
          {
            id: 'probe-snap',
            name: 'Snap',
            propulsion: 'electric',
            serviceClass: 'KRL',
            trainLengthM: 100,
            maxSpeedKmh: 120,
            routeId: 'route-snap',
            blockId: occupiedBlockId,
            offsetM: 20,
            direction: 1,
            speedMs: 0,
            status: 'holding',
            enteredBlockAtTick: 0,
            waitedTicks: 0,
            totalDistanceM: 20,
            spadCount: 0,
            createdAtTick: 0,
          },
        ],
      },
    };
    const snap = buildSignalingSnapshot(withProbe);
    const aspectOf = (signalId: string): string | undefined =>
      snap.signals.find((s) => s.id === signalId)?.aspect;
    // Kaskade 350 m pada lajur fwd seg-b.
    expect(aspectOf('sig-blk-seg-b-fwd-2')).toBe('red');
    expect(aspectOf('sig-blk-seg-b-fwd-1')).toBe('yellow');
    expect(aspectOf('sig-blk-seg-b-fwd-0')).toBe('green');
    // 4B3-FIX5: tiang Sinyal keluar berdiri di UJUNG PERON → yang dijaga exit/through adalah blok
    // PERTAMA SETELAH peron (seg-b fwd-1); blok fwd-0 adalah badan peron itu sendiri. Karena fwd-1
    // bebas, exit/through hijau; entry hijau. Untuk menguji exit merah, pakai blok fwd-1 terisi.
    const occupiedFirst: GameState = {
      ...withProbe,
      signaling: {
        ...withProbe.signaling,
        testProbes: withProbe.signaling.testProbes.map((p) => ({ ...p, blockId: 'blk-seg-b-fwd-1' })),
      },
    };
    const snap2 = buildSignalingSnapshot(occupiedFirst);
    const aspect2 = (signalId: string): string | undefined =>
      snap2.signals.find((s) => s.id === signalId)?.aspect;
    expect(aspect2('sig-exit-st-1-fwd')).toBe('red');
    expect(aspect2('sig-through-st-1-fwd')).toBe('red');
    expect(aspect2('sig-entry-st-1-fwd')).toBe('yellow');
    const entryDetail = snap2.signals.find((s) => s.id === 'sig-entry-st-1-fwd');
    expect(entryDetail?.aspectReason).toBe('exit-red');
    // Anchor sinyal peta tersedia untuk seluruh sinyal stasiun & blok.
    const scene = buildDetailScene({
      signaling: snap2,
      segments: occupiedFirst.segments,
      stations: occupiedFirst.stations,
      segLaa: occupiedFirst.segLaa,
      faults: occupiedFirst.faults,
    });
    const anchorIds = new Set(scene.signalAnchors.map((a) => a.signalId));
    expect(anchorIds.has('sig-entry-st-1-fwd')).toBe(true);
    expect(anchorIds.has('sig-exit-st-1-fwd')).toBe(true);
    expect(anchorIds.has('sig-through-st-1-fwd')).toBe(true);
    // Sinyal blok koridor yang menumpuk di zona eksklusi stasiun disembunyikan; blok di luar zona tetap ada.
    expect(anchorIds.has('sig-blk-seg-b-fwd-1')).toBe(false);
    expect(anchorIds.has('sig-blk-seg-b-fwd-2')).toBe(true);
    // Papan kecepatan koridor (dari snapshot.signaling.speedBoards) & stasiun masuk scene.
    expect(scene.boardAnchors.some((b) => b.anchorKind === 'segment' && b.segmentId === 'seg-a')).toBe(true);
    expect(scene.boardAnchors.some((b) => b.anchorKind === 'station-loop' && b.speedKmh < 50)).toBe(true);
    expect(scene.boardAnchors.some((b) => b.anchorKind === 'station-through')).toBe(true);
  });

  it('stasiun terminus: semua sinyal di sisi ujung buntu (buffer stop) beraspek merah', () => {
    // Rel hanya masuk dari sisi barat ke stasiun di ujung timur (toNodeId); sisi timur = ujung buntu.
    const base = createNewGame({ mode: 'Sandbox', difficulty: 'Normal', company: 'Terminus Uji', seed: 808 });
    const origin: Coord = { lng: 106.8, lat: -6.2 };
    const west = offsetCoord(origin, 270, 1400);
    const nodes: TrackNode[] = [
      { id: 'n-1', coord: west, kind: 'junction', stationId: null, depotId: null },
      { id: 'n-2', coord: origin, kind: 'station', stationId: 'st-t', depotId: null },
    ];
    const segIn = makeSeg('seg-in', 'n-1', 'n-2', west, origin, { lengthM: 1400 });
    const st: Station = {
      id: 'st-t',
      name: 'Stasiun Terminus',
      coord: origin,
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
      nodeId: 'n-2',
      connectedTrackCount: 1,
    };
    const gardu: Gardu = {
      id: 'g-t',
      name: 'Gardu T',
      coord: origin,
      status: 'active',
      capacityKva: 100_000,
      builtAtTick: 0,
      constructionProjectId: null,
      nodeId: 'n-2',
      buildCost: 1,
    };
    const laaBase: SegLaa[] = [
      { id: 'laa-in', segmentId: 'seg-in', status: 'active', installedAtTick: 0, constructionProjectId: null },
    ];
    const state: GameState = rebuildBlocks({
      ...base,
      nodes,
      segments: [segIn],
      stations: [st],
      gardus: [gardu],
      segLaa: computeLaaPower(nodes, [segIn], [gardu], laaBase, []),
      electrification: { version: 1, faults: [] },
      faults: [],
      networkVersion: base.networkVersion + 1,
      stationVersion: base.stationVersion + 1,
      electrificationVersion: base.electrificationVersion + 1,
    });
    const snap = buildSignalingSnapshot(state);
    const scene = buildDetailScene({
      signaling: snap,
      segments: state.segments,
      stations: state.stations,
      segLaa: state.segLaa,
      faults: state.faults,
    });
    const layout = scene.stations.find((s) => s.stationId === 'st-t');
    expect(layout).toBeDefined();
    if (!layout) return;
    // Sisi +X (head) adalah ujung buntu: ada buffer stop main di sisi head.
    expect(layout.bufferStops.some((b) => b.id.includes('head'))).toBe(true);
    const aspectById = new Map(snap.signals.map((s) => [s.id, s.aspect]));
    let checkedDeadSide = 0;
    for (const anchor of layout.signalAnchors) {
      const local = worldToLocal(layout.frame, anchor.coord);
      if (local.x <= 20) continue; // hanya sinyal stasiun di sisi buntu (+X)
      checkedDeadSide += 1;
      expect(aspectById.get(anchor.signalId), anchor.signalId).toBe('red');
    }
    expect(checkedDeadSide).toBeGreaterThanOrEqual(3);
    // Eksplisit: sinyal masuk tanpa pendekat di sisi buntu & sinyal keluar/langsung ke buffer = merah.
    expect(aspectById.get('sig-entry-st-t-bwd')).toBe('red');
    expect(aspectById.get('sig-exit-st-t-fwd')).toBe('red');
    expect(aspectById.get('sig-through-st-t-fwd')).toBe('red');
    // Sisi yang punya rel: masuk fwd kuning (kaskade keluar merah), keluar bwd hijau.
    expect(aspectById.get('sig-entry-st-t-fwd')).toBe('yellow');
    expect(aspectById.get('sig-exit-st-t-bwd')).toBe('green');
  });
});

/** Titik pada busur lingkaran radius R (meter) di sekitar origin (heading 0 = utara). */
function localToWorldPoint(origin: Coord, radius: number, t: number): { lng: number; lat: number } {
  const frame = { origin, headingRad: 0 };
  // Busur mulai dari utara, berbelok ke timur: x(lokal) = R*sin(t) utara, y(lokal) = -R*(1-cos(t)) timur.
  const local = { x: radius * Math.sin(t), y: -radius * (1 - Math.cos(t)) };
  return localToWorld(frame, local);
}
