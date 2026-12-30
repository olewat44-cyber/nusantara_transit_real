import { describe, expect, it } from 'vitest';
import { createNewGame } from '../../src/engine/engine';
import { computeLaaPower } from '../../src/engine/electrification/power';
import { buildSignalingSnapshot } from '../../src/engine/snapshot';
import { rebuildBlocks } from '../../src/engine/signaling/blocks';
import type {
  Coord,
  GameState,
  Gardu,
  SegLaa,
  Segment,
  Station,
  TrackNode,
} from '../../src/engine/types';
import {
  DETAIL_LANE_HALF_SPACING_M,
  M_PER_DEG_LAT,
  buildDetailScene,
  distanceMeters,
  metersPerDegLon,
  polylineLengthM,
  worldToLocal,
} from '../../src/render/map/stationDetailGeometry';

function offsetCoord(from: Coord, bearingDeg: number, distM: number): Coord {
  const rad = (bearingDeg * Math.PI) / 180;
  const mLon = M_PER_DEG_LAT * Math.cos((from.lat * Math.PI) / 180);
  return {
    lng: from.lng + (Math.sin(rad) * distM) / mLon,
    lat: from.lat + (Math.cos(rad) * distM) / M_PER_DEG_LAT,
  };
}

function bearingOf(a: Coord, b: Coord): number {
  const latRef = (a.lat + b.lat) / 2;
  const dx = (b.lng - a.lng) * metersPerDegLon(latRef);
  const dy = (b.lat - a.lat) * M_PER_DEG_LAT;
  return (Math.atan2(dx, dy) * 180) / Math.PI;
}

function angleDiffDeg(a: number, b: number): number {
  let d = Math.abs(a - b) % 360;
  if (d > 180) d = 360 - d;
  return d;
}

/** Sudut belok maksimum antar segmen berurutan pada sebuah polyline (derajat). */
function maxBendDeg(points: ReadonlyArray<Coord>): number {
  const bearings: number[] = [];
  for (let i = 1; i < points.length; i += 1) {
    const a = points[i - 1] as Coord;
    const b = points[i] as Coord;
    if (distanceMeters(a, b) < 0.02) continue;
    bearings.push(bearingOf(a, b));
  }
  let max = 0;
  for (let i = 1; i < bearings.length; i += 1) {
    max = Math.max(max, angleDiffDeg(bearings[i - 1] as number, bearings[i] as number));
  }
  return max;
}

function segmentIntersections(a: ReadonlyArray<Coord>, b: ReadonlyArray<Coord>): number {
  const orient = (p: Coord, q: Coord, r: Coord): number => {
    const latRef = (p.lat + q.lat + r.lat) / 3;
    const mLon = metersPerDegLon(latRef);
    const ax = p.lng * mLon;
    const ay = p.lat * M_PER_DEG_LAT;
    const bx = q.lng * mLon;
    const by = q.lat * M_PER_DEG_LAT;
    const cx = r.lng * mLon;
    const cy = r.lat * M_PER_DEG_LAT;
    return (bx - ax) * (cy - ay) - (by - ay) * (cx - ax);
  };
  let count = 0;
  for (let i = 0; i < a.length - 1; i += 1) {
    for (let j = 0; j < b.length - 1; j += 1) {
      const p1 = a[i] as Coord;
      const p2 = a[i + 1] as Coord;
      const p3 = b[j] as Coord;
      const p4 = b[j + 1] as Coord;
      // Abaikan titik bersama di ujung polyline.
      if (
        distanceMeters(p1, p3) < 0.05 ||
        distanceMeters(p1, p4) < 0.05 ||
        distanceMeters(p2, p3) < 0.05 ||
        distanceMeters(p2, p4) < 0.05
      ) {
        continue;
      }
      const d1 = orient(p3, p4, p1);
      const d2 = orient(p3, p4, p2);
      const d3 = orient(p1, p2, p3);
      const d4 = orient(p1, p2, p4);
      if (d1 * d2 < 0 && d3 * d4 < 0) count += 1;
    }
  }
  return count;
}

interface CurvatureFixtureOptions {
  readonly bearingDeg: number;
  readonly angleDeg: number;
  readonly tracks: 1 | 2;
  readonly offsetM?: number;
}

function outwardPolyline(
  origin: Coord,
  bearingDeg: number,
  angleDeg: number,
  lengthM: number,
  offsetM: number,
): Coord[] {
  // Offset lateral artifisial (Δv) = offsetM sejajar sumbu awal.
  const normalRad = ((bearingDeg + 90) * Math.PI) / 180;
  const start: Coord = {
    lng: origin.lng + (Math.sin(normalRad) * offsetM) / metersPerDegLon(origin.lat),
    lat: origin.lat + (Math.cos(normalRad) * offsetM) / M_PER_DEG_LAT,
  };
  const pts: Coord[] = [start];
  const straightLead = 120;
  const bendLen = 220;
  if (Math.abs(angleDeg) < 1e-6) {
    pts.push(offsetCoord(start, bearingDeg, lengthM));
    return pts;
  }
  pts.push(offsetCoord(start, bearingDeg, straightLead));
  const steps = 10;
  let cur = pts[pts.length - 1] as Coord;
  for (let i = 1; i <= steps; i += 1) {
    const frac = i / steps;
    const bearing = bearingDeg + angleDeg * frac;
    cur = offsetCoord(cur, bearing, bendLen / steps);
    pts.push(cur);
  }
  pts.push(offsetCoord(cur, bearingDeg + angleDeg, lengthM - straightLead - bendLen));
  return pts;
}

function curvatureFixture(options: CurvatureFixtureOptions): GameState {
  const origin: Coord = { lng: 106.8, lat: -6.2 };
  const bearing = options.bearingDeg;
  const base = createNewGame({
    mode: 'Sandbox',
    difficulty: 'Normal',
    company: 'Uji Lengkung Seam',
    seed: 808,
  });
  const totalLen = 2600;
  const headOutward = outwardPolyline(origin, bearing, options.angleDeg, totalLen, options.offsetM ?? 0);
  const tailOutward = outwardPolyline(origin, bearing + 180, options.angleDeg, totalLen, options.offsetM ?? 0);
  const headEnd = headOutward[headOutward.length - 1] as Coord;
  const tailEnd = tailOutward[tailOutward.length - 1] as Coord;
  const nodes: TrackNode[] = [
    { id: 'n-tail', coord: tailEnd, kind: 'buffer', stationId: null, depotId: null },
    { id: 'n-st', coord: origin, kind: 'station', stationId: 'st-1', depotId: null },
    { id: 'n-head', coord: headEnd, kind: 'buffer', stationId: null, depotId: null },
  ];
  const makeSeg = (
    id: string,
    fromNodeId: string,
    toNodeId: string,
    geometry: ReadonlyArray<Coord>,
    overrides: Partial<Segment> = {},
  ): Segment => ({
    id,
    fromNodeId,
    toNodeId,
    from: geometry[0] as Coord,
    to: geometry[geometry.length - 1] as Coord,
    geometry,
    tracks: options.tracks,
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
  });
  // Head: stasiun → timur. Tail: timur → stasiun (geometri dibalik dari jalur keluar barat).
  const segments: Segment[] = [
    makeSeg('seg-head', 'n-st', 'n-head', headOutward),
    makeSeg('seg-tail', 'n-tail', 'n-st', [...tailOutward].reverse()),
  ];
  const station: Station = {
    id: 'st-1',
    name: 'Stasiun Lengkung',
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
    nodeId: 'n-st',
    connectedTrackCount: 2,
  };
  const gardus: Gardu[] = [
    {
      id: 'g-1',
      name: 'Gardu 1',
      coord: origin,
      status: 'active',
      capacityKva: 100_000,
      builtAtTick: 0,
      constructionProjectId: null,
      nodeId: 'n-st',
      buildCost: 1,
    },
  ];
  const laaBase: SegLaa[] = segments.map((seg) => ({
    id: `laa-${seg.id}`,
    segmentId: seg.id,
    status: 'active' as const,
    installedAtTick: 0,
    constructionProjectId: null,
  }));
  const segLaa = computeLaaPower(nodes, segments, gardus, laaBase, []);
  const state: GameState = {
    ...base,
    nodes,
    segments,
    stations: [station],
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

interface CaseResult {
  readonly maxBendSingleBodyTransitionCorridor: number;
  readonly maxBendLaa: number;
  readonly maxStartAngleFromOutward: number;
  readonly minZone2ArcM: number;
  readonly maxGap: number;
  readonly crossings: number;
}

function analyzeCase(options: CurvatureFixtureOptions): CaseResult {
  const state = curvatureFixture(options);
  const scene = buildDetailScene({
    signaling: buildSignalingSnapshot(state),
    segments: state.segments,
    stations: state.stations,
    depots: state.depots,
    segLaa: state.segLaa,
    faults: state.faults,
  });
  const layout = scene.stations[0]!;
  const L = layout.halfLengthM;
  const frame = layout.frame;
  const stationMainRails = layout.rails.filter((rail) => rail.role === 'main');
  let maxBend = 0;
  let maxLaaBend = 0;
  let maxStartAngle = 0;
  let maxGap = 0;
  let crossings = 0;
  const zoneArcs: number[] = [];
  for (const transition of layout.seamTransitions) {
    zoneArcs.push(polylineLengthM(transition.centerPoints));
  }
  const minZone2Arc = zoneArcs.length > 0 ? Math.min(...zoneArcs) : 0;

  for (const segId of ['seg-head', 'seg-tail']) {
    const seg = state.segments.find((candidate) => candidate.id === segId)!;
    const segScene = scene.segments.find((candidate) => candidate.segmentId === segId)!;
    const isHead = seg.fromNodeId === 'n-st';
    // corridor outward chain
    const corridorChain: ReadonlyArray<Coord>[] =
      options.tracks === 2
        ? segScene.laneRails.map((lane) => lane.points)
        : segScene.centerRail
          ? [segScene.centerRail]
          : [];
    expect(corridorChain.length).toBeGreaterThan(0);

    // Gap ujung rel utama stasiun (P1) terhadap ujung koridor ter-trim.
    for (const rail of stationMainRails) {
      const stationEnd = isHead
        ? (rail.points[rail.points.length - 1] as Coord)
        : (rail.points[0] as Coord);
      const corridorEnds = corridorChain.map((chain) =>
        isHead ? (chain[0] as Coord) : (chain[chain.length - 1] as Coord),
      );
      const nearest = Math.min(...corridorEnds.map((coord) => distanceMeters(stationEnd, coord)));
      maxGap = Math.max(maxGap, nearest);
    }
    if (options.tracks === 2) {
      expect(corridorChain).toHaveLength(2);
      crossings += segmentIntersections(corridorChain[0]!, corridorChain[1]!);
    }
    // Rangkaian rel terpilih: station rail + corridor lane/center keluar dari stasiun.
    for (const rail of stationMainRails) {
      const corridor = corridorChain
        .slice()
        .sort((a, b) => {
          const endA = isHead ? (a[0] as Coord) : (a[a.length - 1] as Coord);
          const endB = isHead ? (b[0] as Coord) : (b[b.length - 1] as Coord);
          const stationEnd = isHead
            ? (rail.points[rail.points.length - 1] as Coord)
            : (rail.points[0] as Coord);
          return distanceMeters(endA, stationEnd) - distanceMeters(endB, stationEnd);
        })[0]!;
      const stationPoints = rail.points;
      let combined: Coord[];
      if (isHead) {
        combined = [...stationPoints, ...corridor.slice(1)];
      } else {
        combined = [
          ...[...stationPoints].reverse(),
          ...[...corridor].reverse().slice(1),
        ];
      }
      maxBend = Math.max(maxBend, maxBendDeg(combined));

      // Sudut segmen pertama yang keluar dari P0 terhadap arah keluar stasiun (anti-dinding '[').
      const p0Local = worldToLocal(frame, isHead
        ? (stationPoints[stationPoints.length - 1] as Coord)
        : (stationPoints[0] as Coord));
      void p0Local;
      // Cari titik P0 badan stasiun (sebelum transisi): koordinat lokal x = ±L pada y = ±halfSpacing.
      const bodyEndLocal = isHead ? { x: L, y: rail.lane === 'fwd' ? -DETAIL_LANE_HALF_SPACING_M : DETAIL_LANE_HALF_SPACING_M }
        : { x: -L, y: rail.lane === 'fwd' ? -DETAIL_LANE_HALF_SPACING_M : DETAIL_LANE_HALF_SPACING_M };
      const bodyEndWorld =
        (() => {
          const sin = Math.sin(frame.headingRad);
          const cos = Math.cos(frame.headingRad);
          const y = bodyEndLocal.y;
          const east = bodyEndLocal.x * sin - y * cos;
          const north = bodyEndLocal.x * cos + y * sin;
          return {
            lng: frame.origin.lng + east / metersPerDegLon(frame.origin.lat),
            lat: frame.origin.lat + north / M_PER_DEG_LAT,
          };
        })();
      const ordered = isHead ? stationPoints : [...stationPoints].reverse();
      let idx = 0;
      let bestDist = Infinity;
      for (let i = 0; i < ordered.length; i += 1) {
        const d = distanceMeters(ordered[i] as Coord, bodyEndWorld);
        if (d < bestDist) {
          bestDist = d;
          idx = i;
        }
      }
      const next = ordered[idx + 1] ?? ordered[idx - 1];
      if (next && distanceMeters(ordered[idx] as Coord, next) > 0.5) {
        const segBearing = bearingOf(ordered[idx] as Coord, next);
        const outwardBearing = isHead
          ? (frame.headingRad * 180) / Math.PI
          : ((frame.headingRad * 180) / Math.PI + 180) % 360;
        maxStartAngle = Math.max(maxStartAngle, angleDiffDeg(segBearing, outwardBearing));
      }
    }
    // LAA continuity: ujung LAA dekat stasiun = P0_mid (< 0.01 m) dan sudut belok ≤ 15°.
    if (segScene.laaLine && segScene.laaLine.length >= 2) {
      const laa = segScene.laaLine;
      const endNearStation = isHead ? (laa[0] as Coord) : (laa[laa.length - 1] as Coord);
      const p0midLocal = isHead
        ? { x: L, y: 0 }
        : { x: -L, y: 0 };
      const sin = Math.sin(frame.headingRad);
      const cos = Math.cos(frame.headingRad);
      const east = p0midLocal.x * sin - p0midLocal.y * cos;
      const north = p0midLocal.x * cos + p0midLocal.y * sin;
      const p0mid = {
        lng: frame.origin.lng + east / metersPerDegLon(frame.origin.lat),
        lat: frame.origin.lat + north / M_PER_DEG_LAT,
      };
      maxGap = Math.max(maxGap, distanceMeters(endNearStation, p0mid));
      maxLaaBend = Math.max(maxLaaBend, maxBendDeg(laa));
    }
  }
  if (options.tracks === 2) {
    const fwd = stationMainRails.find((rail) => rail.lane === 'fwd');
    const bwd = stationMainRails.find((rail) => rail.lane === 'bwd');
    if (fwd && bwd) crossings += segmentIntersections(fwd.points, bwd.points);
  }
  return {
    maxBendSingleBodyTransitionCorridor: maxBend,
    maxBendLaa: maxLaaBend,
    maxStartAngleFromOutward: maxStartAngle,
    minZone2ArcM: minZone2Arc,
    maxGap,
    crossings,
  };
}

const BEARINGS = [0, 45, 90, 180, 270] as const;

describe('SM-6 — kelengkungan sambungan stasiun: C¹, anti-dinding [, anti-silang & LAA kontinu', () => {
  it('single track 0°/5°/10°/15°/25° & offset Δv=10 m di semua bearing: sudut belok ≤ 15° (0–10° ≤ 8°), busur Zona 2 ≥ 80 m, anti-dinding [ < 3°', () => {
    const angles = [0, 5, 10, 15, 25];
    for (const bearingDeg of BEARINGS) {
      for (const angleDeg of angles) {
        for (const offsetM of [0, 10]) {
          for (const tracks of [1, 2] as const) {
            const options: CurvatureFixtureOptions = { bearingDeg, angleDeg, tracks, offsetM };
            const result = analyzeCase(options);
            const label = JSON.stringify({ bearingDeg, angleDeg, offsetM, tracks });
            expect(result.maxGap, `gap ${label}`).toBeLessThan(0.01);
            expect(result.maxBendSingleBodyTransitionCorridor, `bend ${label}`).toBeLessThanOrEqual(15);
            if (angleDeg <= 10) {
              expect(result.maxBendSingleBodyTransitionCorridor, `bend<=8 ${label}`).toBeLessThanOrEqual(8);
            }
            expect(result.maxBendLaa, `laa bend ${label}`).toBeLessThanOrEqual(15);
            if (angleDeg > 0 || offsetM > 0) {
              expect(result.minZone2ArcM, `zone2 arc ${label}`).toBeGreaterThanOrEqual(80);
            }
            if (tracks === 1) {
              expect(result.maxStartAngleFromOutward, `anti-wall ${label}`).toBeLessThan(3);
            } else {
              expect(result.crossings, `crossing ${label}`).toBe(0);
            }
          }
        }
      }
    }
  });

  it('kontinuitas LAA: ujung dekat stasiun tepat di P0_mid (< 0,01 m) & LAA double track tepat di tengah dua lajur transisi', () => {
    const state = curvatureFixture({ bearingDeg: 90, angleDeg: 15, tracks: 2, offsetM: 0 });
    const scene = buildDetailScene({
      signaling: buildSignalingSnapshot(state),
      segments: state.segments,
      stations: state.stations,
      depots: state.depots,
      segLaa: state.segLaa,
      faults: state.faults,
    });
    const layout = scene.stations[0]!;
    expect(layout.seamTransitions.length).toBe(2);
    for (const transition of layout.seamTransitions) {
      expect(transition.transitionLenM).toBeGreaterThanOrEqual(85);
      expect(polylineLengthM(transition.centerPoints)).toBeGreaterThanOrEqual(80);
    }
    for (const segId of ['seg-head', 'seg-tail']) {
      const segScene = scene.segments.find((item) => item.segmentId === segId)!;
      const laa = segScene.laaLine;
      expect(laa && laa.length).toBeGreaterThan(2);
      const stationRails = layout.rails.filter((rail) => rail.role === 'main');
      const fwd = stationRails.find((rail) => rail.lane === 'fwd')!;
      const bwd = stationRails.find((rail) => rail.lane === 'bwd')!;
      // Titik tengah LAA di Zona 2 berjarak sama ke kedua rel transisi stasiun.
      for (const point of laa ?? []) {
        const dFwd = Math.min(...fwd.points.map((p) => distanceMeters(p, point)));
        const dBwd = Math.min(...bwd.points.map((p) => distanceMeters(p, point)));
        if (dFwd < 40 && dBwd < 40) {
          expect(Math.abs(dFwd - dBwd)).toBeLessThan(1.5);
        }
      }
    }
  });
});
