import { describe, expect, it } from 'vitest';
import { computeLaaPower } from '../../src/engine/electrification/power';
import { createNewGame } from '../../src/engine/engine';
import { buildSignalingSnapshot } from '../../src/engine/snapshot';
import { rebuildBlocks } from '../../src/engine/signaling/blocks';
import type { Coord, Gardu, GameState, SegLaa, Segment, Station, TrackNode } from '../../src/engine/types';
import {
  buildPpkaLayout,
  computePpkaBlockStates,
  type PpkaInput,
} from '../../src/ui/components/ppkaLayout';
import {
  aspectText,
  describeSelection,
  focusCoordFor,
  reasonText,
  segmentPointAtRatio,
} from '../../src/ui/screens/PpkaPanel';

function offsetCoord(from: Coord, bearingDeg: number, distM: number): Coord {
  const rad = (bearingDeg * Math.PI) / 180;
  const mLon = 111_320 * Math.cos((from.lat * Math.PI) / 180);
  return {
    lng: from.lng + (Math.sin(rad) * distM) / mLon,
    lat: from.lat + (Math.cos(rad) * distM) / 111_320,
  };
}

function makeSeg(id: string, a: string, b: string, ca: Coord, cb: Coord, o: Partial<Segment> = {}): Segment {
  return {
    id,
    fromNodeId: a,
    toNodeId: b,
    from: ca,
    to: cb,
    tracks: 2,
    structure: 'atGrade',
    status: 'active',
    speedClassKmh: 120,
    speedLimitKmh: 120,
    electrified: true,
    lengthM: 1400,
    buildCost: 1,
    terrainMix: [],
    constructionProjectId: null,
    builtAtTick: 0,
    connectedToStation: true,
    usable: true,
    capacityFactor: 1,
    satisfactionPenaltyPerDay: 0,
    upgrade: null,
    ...o,
  };
}

function panelFixture(): GameState {
  const base = createNewGame({ mode: 'Sandbox', difficulty: 'Normal', company: 'Panel PPKA', seed: 5151 });
  const n1: Coord = { lng: 106.8, lat: -6.2 };
  const n2 = offsetCoord(n1, 90, 1400);
  const n3 = offsetCoord(n2, 90, 1400);
  const nodes: TrackNode[] = [
    { id: 'n-1', coord: n1, kind: 'station', stationId: 'st-1', depotId: null },
    { id: 'n-2', coord: n2, kind: 'junction', stationId: null, depotId: null },
    { id: 'n-3', coord: n3, kind: 'buffer', stationId: null, depotId: null },
  ];
  const segments: Segment[] = [
    makeSeg('seg-a', 'n-1', 'n-2', n1, n2, { lengthM: 1400 }),
    makeSeg('seg-b', 'n-2', 'n-3', n2, n3, { lengthM: 1400, tracks: 1, electrified: false }),
  ];
  const station: Station = {
    id: 'st-1',
    name: 'Stasiun Panel',
    coord: n1,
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
    nodeId: 'n-1',
    connectedTrackCount: 1,
  };
  const gardu: Gardu = {
    id: 'g-1',
    name: 'Gardu Panel',
    coord: n2,
    status: 'active',
    capacityKva: 100_000,
    builtAtTick: 0,
    constructionProjectId: null,
    nodeId: 'n-2',
    buildCost: 1,
  };
  const laaBase: SegLaa[] = [
    { id: 'laa-seg-a', segmentId: 'seg-a', status: 'active', installedAtTick: 0, constructionProjectId: null },
  ];
  return rebuildBlocks({
    ...base,
    nodes,
    segments,
    stations: [station],
    gardus: [gardu],
    segLaa: computeLaaPower(nodes, segments, [gardu], laaBase, []),
    electrification: { version: 1, faults: [] },
    faults: [],
    networkVersion: base.networkVersion + 1,
    stationVersion: base.stationVersion + 1,
    electrificationVersion: base.electrificationVersion + 1,
  });
}

function inputOf(state: GameState): PpkaInput {
  const snap = buildSignalingSnapshot(state);
  return {
    blocks: snap.blocks,
    signals: snap.signals,
    stations: state.stations,
    segments: state.segments,
    speedBoards: snap.speedBoards,
    stationTopologies: snap.stationTopologies,
    singleTrackSections: snap.singleTrackSections,
    routes: snap.routes,
    testProbes: snap.testProbes,
    signalDegradedAreas: snap.signalDegradedAreas,
    policies: snap.policies,
    runningHand: snap.runningHand,
    segLaa: state.segLaa,
    faults: state.faults,
    recentEvents: snap.recentEvents,
  };
}

describe('P3D-4 Panel PPKA: helper detail, fokus peta & kartu detail', () => {
  it('helper detail: teks alasan/aspek, titik segmen, fokus peta & kartu detail sinyal', () => {
    const state = panelFixture();
    const input = inputOf(state);
    expect(reasonText('exit-red')).toBe('sinyal keluar merah');
    expect(reasonText('next-red')).toBe('sinyal berikutnya merah');
    expect(reasonText('alasan-tak-dikenal')).toBe('alasan-tak-dikenal');
    expect(aspectText('green')).toBe('Hijau');
    expect(aspectText('yellow')).toBe('Kuning');
    expect(aspectText('red')).toBe('Merah');

    const segA = state.segments.find((s) => s.id === 'seg-a') as Segment;
    const mid = segmentPointAtRatio(segA, 0.5);
    const p0 = segmentPointAtRatio(segA, 0);
    const p1 = segmentPointAtRatio(segA, 1);
    expect(p0.lng).toBeCloseTo(segA.from.lng, 6);
    expect(p1.lng).toBeCloseTo(segA.to.lng, 6);
    expect(mid.lng).toBeGreaterThan(p0.lng);
    expect(mid.lng).toBeLessThan(p1.lng);

    // Fokus di peta untuk stasiun, blok, sinyal, seksi & papan.
    const stationFocus = focusCoordFor(input, { kind: 'station', id: 'st-1' });
    expect(stationFocus).toEqual(state.stations[0]?.coord);
    const blockFocus = focusCoordFor(input, { kind: 'block', id: 'blk-seg-a-fwd-0' });
    expect(blockFocus).not.toBeNull();
    expect(Number.isFinite(blockFocus?.lng) && Number.isFinite(blockFocus?.lat)).toBe(true);
    const signalFocus = focusCoordFor(input, { kind: 'signal', id: 'sig-blk-seg-a-fwd-0' });
    expect(signalFocus).not.toBeNull();
    const section = input.singleTrackSections[0];
    expect(section).toBeDefined();
    if (section) {
      const secFocus = focusCoordFor(input, { kind: 'section', id: section.id });
      expect(secFocus).not.toBeNull();
    }

    // Kartu detail sinyal: memuat ID, Tipe, Aspek, Alasan, Batas, Mode & Status.
    const blockStates = computePpkaBlockStates(input);
    const detail = describeSelection(input, { kind: 'signal', id: 'sig-blk-seg-a-fwd-0' }, blockStates);
    expect(detail).not.toBeNull();
    const labels = detail?.rows.map((row) => row.label) ?? [];
    expect(labels).toContain('ID');
    expect(labels).toContain('Tipe');
    expect(labels).toContain('Aspek');
    expect(labels).toContain('Alasan aspek');
    expect(labels).toContain('Batas kecepatan');
    expect(labels).toContain('Status');
    const typeRow = detail?.rows.find((row) => row.label === 'Tipe');
    expect(typeRow?.value).toBe('Sinyal blok');
    const modeRow = detail?.rows.find((row) => row.label === 'Mode blok');
    expect(modeRow?.value).toBe('Blok Otomatis 350 m');

    const blockDetail = describeSelection(input, { kind: 'block', id: 'blk-seg-a-fwd-0' }, blockStates);
    expect(blockDetail?.rows.some((row) => row.value === '350 m')).toBe(true);
    expect(blockDetail?.rows.some((row) => row.value === 'Bebas')).toBe(true);

    const stationDetail = describeSelection(input, { kind: 'station', id: 'st-1' }, blockStates);
    expect(stationDetail?.rows.some((row) => row.value === 'Stasiun')).toBe(true);

    // Layout station: wesel <> ada; layout corridor: span 350m hanya auto.
    const stationLayout = buildPpkaLayout(input, 'station', 'st-1');
    expect(stationLayout.turnouts.length).toBeGreaterThan(0);
    const corridorLayout = buildPpkaLayout(input, 'corridor');
    expect(corridorLayout.blocks.filter((b) => b.segmentId === 'seg-b').every((b) => b.label === null)).toBe(true);
  });
});
