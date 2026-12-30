import { describe, expect, it } from 'vitest';
import {
  AUTO_BLOCK_LENGTH_M,
  AUTO_TRACK_MILD_CURVE_KMH,
  AUTO_TRACK_MODERATE_CURVE_KMH,
  AUTO_TRACK_STRAIGHT_KMH,
  AUTO_TRACK_TIGHT_CURVE_KMH,
  AUTO_TRACK_TWISTY_KMH,
  DEGRADED_MAX_SPEED_KMH,
  DIESEL_POWER_OUT_MAX_KMH,
  RUNNING_HAND,
  STATION_PLATFORM_LOOP_MAX_KMH,
  STATION_SIDING_MAX_KMH,
  TRACK_UPGRADE_OPEN_SPEED_CAP_KMH,
} from '../../src/engine/balance';
import {
  applyEffectiveSpeedCapKmh,
  computeAutoSegmentSpeedKmh,
  computeSegmentMinCurveRadiusM,
  computeSegmentTurnMetrics,
  generateSpeedBoards,
  stationLoopSpeedKmh,
  stationSidingSpeedKmh,
} from '../../src/engine/signaling/speedLimits';
import type { Block, Coord, Segment, Station } from '../../src/engine/types';

function makeSegment(overrides: Partial<Segment> = {}): Segment {
  return {
    id: 'seg-1',
    fromNodeId: 'node-1',
    toNodeId: 'node-2',
    from: { lng: 106.8, lat: -6.2 },
    to: { lng: 106.9, lat: -6.2 },
    tracks: 2,
    structure: 'atGrade',
    status: 'active',
    speedClassKmh: 120,
    speedLimitKmh: 120,
    electrified: true,
    lengthM: 10_000,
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

/** Polyline siku-siku dengan `turns` titik belok interior (masing-masing defleksi 90°). */
function zigzag(turns: number, spacingDeg = 0.01): ReadonlyArray<Coord> {
  const points: Coord[] = [{ lng: 106.8, lat: -6.2 }];
  for (let i = 1; i <= turns; i += 1) {
    points.push({ lng: 106.8 + i * spacingDeg, lat: i % 2 === 1 ? -6.2 + spacingDeg : -6.2 });
  }
  const lastY = turns % 2 === 1 ? -6.2 + spacingDeg : -6.2;
  points.push({ lng: 106.8 + (turns + 1) * spacingDeg, lat: lastY });
  return points;
}

describe('P3B-1 Kecepatan otomatis berbasis geometri rel', () => {
  it('konstanta wajib: blok 350 m, peron/siding < 50 km/j, running hand valid', () => {
    expect(AUTO_BLOCK_LENGTH_M).toBe(350);
    expect(STATION_PLATFORM_LOOP_MAX_KMH).toBeLessThan(50);
    expect(STATION_SIDING_MAX_KMH).toBeLessThan(50);
    expect(RUNNING_HAND === 'right' || RUNNING_HAND === 'left').toBe(true);
    expect(stationLoopSpeedKmh()).toBe(40);
    expect(stationSidingSpeedKmh()).toBe(30);
  });

  it('lurus panjang tanpa belokan → 120 km/j', () => {
    expect(computeAutoSegmentSpeedKmh(makeSegment())).toBe(AUTO_TRACK_STRAIGHT_KMH);
    expect(computeSegmentMinCurveRadiusM(makeSegment())).toBe(Infinity);
  });

  it('radius ≥ 500 m → 120; 300–499 m → 100; 150–299 m → 60', () => {
    expect(computeAutoSegmentSpeedKmh(makeSegment({ curveRadiusM: 500 }))).toBe(AUTO_TRACK_STRAIGHT_KMH);
    expect(computeAutoSegmentSpeedKmh(makeSegment({ curveRadiusM: 499 }))).toBe(AUTO_TRACK_MODERATE_CURVE_KMH);
    expect(computeAutoSegmentSpeedKmh(makeSegment({ curveRadiusM: 300 }))).toBe(AUTO_TRACK_MODERATE_CURVE_KMH);
    expect(computeAutoSegmentSpeedKmh(makeSegment({ curveRadiusM: 299 }))).toBe(AUTO_TRACK_TIGHT_CURVE_KMH);
    expect(computeAutoSegmentSpeedKmh(makeSegment({ curveRadiusM: 150 }))).toBe(AUTO_TRACK_TIGHT_CURVE_KMH);
  });

  it('kepadatan belokan menentukan 110 / 100 / 80 km/j saat radius longgar', () => {
    // 1 belokan 90° pada segmen 5 km = 18°/km → 110.
    const mild = makeSegment({ lengthM: 5_000, geometry: zigzag(1, 0.01), curveRadiusM: 600 });
    expect(computeAutoSegmentSpeedKmh(mild)).toBe(AUTO_TRACK_MILD_CURVE_KMH);

    // 2 belokan 90° pada segmen 3 km = 60°/km → 100.
    const moderate = makeSegment({ lengthM: 3_000, geometry: zigzag(2, 0.01), curveRadiusM: 600 });
    expect(computeAutoSegmentSpeedKmh(moderate)).toBe(AUTO_TRACK_MODERATE_CURVE_KMH);

    // 2 belokan 90° pada segmen 1,5 km = 120°/km → 80 (twisty).
    const twisty = makeSegment({ lengthM: 1_500, geometry: zigzag(2, 0.01), curveRadiusM: 600 });
    expect(computeAutoSegmentSpeedKmh(twisty)).toBe(AUTO_TRACK_TWISTY_KMH);

    // Segmen lurus tanpa belokan → 120.
    expect(computeAutoSegmentSpeedKmh(makeSegment({ lengthM: 5_000 }))).toBe(AUTO_TRACK_STRAIGHT_KMH);
  });

  it('radius membatasi lebih ketat daripada kepadatan (min dari keduanya)', () => {
    const tight = makeSegment({ lengthM: 1_500, geometry: zigzag(2, 0.01), curveRadiusM: 200 });
    expect(computeAutoSegmentSpeedKmh(tight)).toBe(AUTO_TRACK_TIGHT_CURVE_KMH);
  });

  it('estimasi radius dari geometri fillet bila curveRadiusM null', () => {
    const points: Coord[] = [
      { lng: 106.8, lat: -6.2 },
      { lng: 106.801, lat: -6.2 },
      { lng: 106.801, lat: -6.199 },
    ];
    const seg = makeSegment({ geometry: points, curveRadiusM: null, lengthM: 2_500 });
    const radius = computeSegmentMinCurveRadiusM(seg);
    expect(Number.isFinite(radius)).toBe(true);
    expect(radius).toBeLessThan(100);
    expect(computeAutoSegmentSpeedKmh(seg)).toBe(AUTO_TRACK_TIGHT_CURVE_KMH);
  });

  it('metrik belokan menghitung defleksi > 10° dan kontribusi tetangga', () => {
    const seg = makeSegment({ lengthM: 3_000, geometry: zigzag(3, 0.01) });
    const own = computeSegmentTurnMetrics(seg);
    expect(own.turnCount).toBe(3);
    expect(own.totalDeflectionDeg).toBeGreaterThan(300);
    expect(own.totalDeflectionDeg).toBeLessThan(330);
    const withAdj = computeSegmentTurnMetrics(seg, { turnCount: 1, totalDeflectionDeg: 20 });
    expect(withAdj.turnCount).toBe(4);
    expect(withAdj.totalDeflectionDeg).toBeCloseTo(own.totalDeflectionDeg + 20, 5);
  });

  it('upgrade single→double tanpa tutup jalur → maks 40 km/j', () => {
    const seg = makeSegment({
      tracks: 1,
      upgrade: { projectId: 'prj-1', closeTrack: false, origSpeedLimitKmh: 120, origCapacityFactor: 1, origSatisfactionPenalty: 0 },
    });
    expect(computeAutoSegmentSpeedKmh(seg)).toBe(TRACK_UPGRADE_OPEN_SPEED_CAP_KMH);
    const closed = makeSegment({
      tracks: 1,
      upgrade: { projectId: 'prj-1', closeTrack: true, origSpeedLimitKmh: 120, origCapacityFactor: 1, origSatisfactionPenalty: 0 },
    });
    expect(computeAutoSegmentSpeedKmh(closed)).toBe(AUTO_TRACK_STRAIGHT_KMH);
  });

  it('batas efektif: signalDegraded & KAJJ saat powerOut → 40 km/j', () => {
    expect(applyEffectiveSpeedCapKmh(120, { signalDegraded: true })).toBe(DEGRADED_MAX_SPEED_KMH);
    expect(applyEffectiveSpeedCapKmh(120, { dieselPowerOut: true })).toBe(DIESEL_POWER_OUT_MAX_KMH);
    expect(applyEffectiveSpeedCapKmh(120)).toBe(120);
    expect(DEGRADED_MAX_SPEED_KMH).toBe(40);
    expect(DIESEL_POWER_OUT_MAX_KMH).toBe(40);
  });

  it('papan kecepatan: segmen + peron 40 + siding 30 + jalur lurus stasiun', () => {
    const seg = makeSegment({ id: 'seg-1' });
    const station: Station = {
      id: 'st-1',
      name: 'Stasiun Uji',
      coord: { lng: 106.85, lat: -6.2 },
      mode: 'KRL',
      status: 'active',
      platformTracks: 2,
      sidingTracks: 2,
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
      nodeId: 'node-1',
      connectedTrackCount: 1,
    };
    const blocks: Block[] = [];
    const boards = generateSpeedBoards({
      segments: [seg],
      stations: [station],
      blocks,
      autoSpeedBySegment: { 'seg-1': 120 },
      pointAt: () => ({ lng: 106.85, lat: -6.2 }),
    });
    const kinds = boards.map((b) => b.anchorKind).sort();
    expect(kinds).toEqual(['segment', 'siding', 'station-loop', 'station-through']);
    expect(boards.find((b) => b.anchorKind === 'segment')?.label).toBe('120km/j');
    expect(boards.find((b) => b.anchorKind === 'station-loop')?.speedKmh).toBe(40);
    expect(boards.find((b) => b.anchorKind === 'siding')?.speedKmh).toBe(30);
    expect(new Set(boards.map((b) => b.id)).size).toBe(boards.length);
  });
});
