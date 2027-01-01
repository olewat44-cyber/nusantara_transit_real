/**
 * tests/render/phase4b3-fix6-geometry.test.ts — 4B3-FIX6 poin 3.
 *
 * Sepanjang ±150 m di sekitar titik tengah stasiun (fwd & bwd, berhenti/lewat, mulai/akhir):
 *  - posisi tiap gerbong menempel rel yang DIGAMBAR (jarak tegak lurus < 0,35 m);
 *  - tidak ada patahan sudut |Δbearing| > 15° per 5 m di atas node stasiun.
 */

import { describe, expect, it } from 'vitest';
import { createNewGame } from '../../src/engine/engine';
import { recomputeSegmentConnectivity } from '../../src/engine/network';
import { rebuildBlocks } from '../../src/engine/signaling/blocks';
import { buildFleetSnapshot, buildSignalingSnapshot } from '../../src/engine/snapshot';
import { MapController } from '../../src/render/map/mapController';
import {
  M_PER_DEG_LAT,
  bearingRad,
  metersPerDegLon,
  type buildDetailScene,
} from '../../src/render/map/stationDetailGeometry';
import {
  bearingBetweenM,
  distancePointToPolylineM,
  pathArcTable,
  pointAtArcM,
  sampleConsistOnPath,
} from '../../src/render/trains/trainGeometry';
import type { SignalingDetailData } from '../../src/render/map/signalingDetailLayers';
import type { LngLat } from '../../src/render/trains/types';
import type { Coord, Depot, GameState, Segment, Station, TrackNode } from '../../src/engine/types';

const CENTER: Coord = { lng: 106.8, lat: -6.2 };

function dist(a: Coord, b: Coord): number {
  const latRef = (a.lat + b.lat) / 2;
  return Math.hypot((b.lng - a.lng) * metersPerDegLon(latRef), (b.lat - a.lat) * M_PER_DEG_LAT);
}
function polyLen(points: ReadonlyArray<Coord>): number {
  let total = 0;
  for (let i = 1; i < points.length; i += 1) total += dist(points[i - 1]!, points[i]!);
  return total;
}
function walk(start: Coord, bearingDeg: number, totalM: number, steps: number): { points: Coord[]; end: Coord } {
  const points: Coord[] = [];
  let cur = start;
  const stepM = totalM / steps;
  for (let i = 0; i < steps; i += 1) {
    const rad = (bearingDeg * Math.PI) / 180;
    cur = {
      lng: cur.lng + (Math.sin(rad) * stepM) / metersPerDegLon(cur.lat),
      lat: cur.lat + (Math.cos(rad) * stepM) / M_PER_DEG_LAT,
    };
    points.push(cur);
  }
  return { points, end: cur };
}
function makeSegment(
  id: string,
  fromNodeId: string,
  toNodeId: string,
  geometry: Coord[],
  tracks: Segment['tracks'],
): Segment {
  const first = geometry[0]!;
  const last = geometry[geometry.length - 1]!;
  return {
    id,
    fromNodeId,
    toNodeId,
    from: first,
    to: last,
    geometry: geometry.map((p) => ({ ...p })),
    tracks,
    structure: 'atGrade',
    status: 'active',
    speedClassKmh: 120,
    speedLimitKmh: 120,
    electrified: true,
    lengthM: polyLen(geometry),
    buildCost: 1,
    terrainMix: [],
    constructionProjectId: null,
    builtAtTick: 0,
    connectedToStation: false,
    usable: true,
    capacityFactor: 1,
    satisfactionPenaltyPerDay: 0,
    upgrade: null,
  };
}
function makeStation(id: string, name: string, coord: Coord, nodeId: string, platformTracks = 2): Station {
  return {
    id,
    name,
    coord,
    mode: 'KRL',
    status: 'active',
    platformTracks,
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
    nodeId,
    connectedTrackCount: 2,
  };
}

function buildNet(platformTracks: number): GameState {
  const base = createNewGame({
    mode: 'Sandbox',
    difficulty: 'Normal',
    company: 'Uji Geometri FIX6',
    seed: 777,
    sandbox: {
      unlimitedMoney: false,
      customCash: 50_000_000_000_000,
      instantConstruction: true,
      trackCostsInfoOnly: false,
    },
  });
  const st0Coord = walk(CENTER, 72, 400, 2).end;
  const seg1 = walk(st0Coord, 72, 1200, 6);
  const stACoord = seg1.end;
  const seg2 = walk(stACoord, 72, 1400, 8);
  const stBCoord = seg2.end;
  const nodes: TrackNode[] = [
    { id: 'nd-dp', coord: CENTER, kind: 'depot', stationId: null, depotId: 'dp-1' },
    { id: 'nd-0', coord: st0Coord, kind: 'station', stationId: 'st-0', depotId: null },
    { id: 'nd-a', coord: stACoord, kind: 'station', stationId: 'st-a', depotId: null },
    { id: 'nd-b', coord: stBCoord, kind: 'station', stationId: 'st-b', depotId: null },
  ];
  const segments: Segment[] = [
    makeSegment('seg-dp', 'nd-dp', 'nd-0', [CENTER, st0Coord], 1),
    makeSegment('seg-single', 'nd-0', 'nd-a', [st0Coord, ...seg1.points], 1),
    makeSegment('seg-double', 'nd-a', 'nd-b', [stACoord, ...seg2.points], 2),
  ];
  const stations: Station[] = [
    makeStation('st-0', 'St0', st0Coord, 'nd-0', platformTracks),
    makeStation('st-a', 'StA', stACoord, 'nd-a', platformTracks),
    makeStation('st-b', 'StB', stBCoord, 'nd-b', platformTracks),
  ];
  const depot: Depot = {
    id: 'dp-1',
    name: 'Depo',
    coord: CENTER,
    kind: 'small',
    slots: 6,
    status: 'active',
    buildCost: 1,
    builtAtTick: 0,
    constructionProjectId: null,
    upgradingProjectId: null,
    nodeId: 'nd-dp',
  };
  const conn = recomputeSegmentConnectivity(nodes, segments, stations);
  return rebuildBlocks({
    ...base,
    nodes,
    segments: conn.segments,
    stations: conn.stations,
    depots: [depot],
    segLaa: segments.map((sg, i) => ({
      id: `laa-${i}`,
      segmentId: sg.id,
      status: 'active' as const,
      installedAtTick: 0,
      constructionProjectId: null,
      powered: true,
      distanceToGarduM: 100,
      poweredByGarduId: 'g1',
    })),
    networkVersion: 1,
  });
}

interface ControllerStub {
  detailApplied: unknown;
  detailData: SignalingDetailData | null;
  detailScene: ReturnType<typeof buildDetailScene> | null;
  fleetSignature: string;
  loaded: boolean;
  destroyed: boolean;
  trainConsists: unknown[];
  trainCars: unknown[];
  trainVersion: number;
  serviceAnim: Map<string, unknown>;
  serviceDisplay: Map<string, unknown>;
  serviceRaf: number;
  simSpeed: number;
  simTrainFactor: number;
  simPaused: boolean;
  probeModelOverride: string | null;
  probeCoachOverride: number | null;
  applyTrainLayers: () => void;
}

type BuildPathFn = (
  segs: ReadonlyArray<{ segmentId: string; dir: 'fwd' | 'bwd'; startArcM: number; endArcM: number }>,
  reverse: boolean,
  hand: 'right' | 'left',
  map: ReadonlyMap<string, Segment>,
) => { path: LngLat[]; leadInM: number };

function makeController(state: GameState): { ctl: ControllerStub; buildPath: BuildPathFn } {
  const ctl = Object.create(MapController.prototype) as ControllerStub;
  ctl.detailApplied = null;
  ctl.detailData = null;
  ctl.detailScene = null;
  ctl.fleetSignature = '';
  ctl.loaded = false;
  ctl.destroyed = false;
  ctl.trainConsists = [];
  ctl.trainCars = [];
  ctl.trainVersion = 0;
  ctl.serviceAnim = new Map();
  ctl.serviceDisplay = new Map();
  ctl.serviceRaf = 0;
  ctl.simSpeed = 1;
  ctl.simTrainFactor = 1;
  ctl.simPaused = false;
  ctl.probeModelOverride = null;
  ctl.probeCoachOverride = null;
  ctl.applyTrainLayers = () => {};
  const detail: SignalingDetailData = {
    signaling: buildSignalingSnapshot(state),
    segments: state.segments,
    stations: state.stations,
    depots: state.depots,
    segLaa: state.segLaa,
    faults: state.faults,
    fleet: buildFleetSnapshot(state),
    services: state.services,
    shuntingTasks: state.shuntingTasks ?? null,
  };
  (MapController.prototype as unknown as { setSignalingDetailData: (d: SignalingDetailData) => void }).setSignalingDetailData.call(
    ctl,
    detail,
  );
  const buildPath = (
    MapController.prototype as unknown as { buildDetailServicePath: BuildPathFn }
  ).buildDetailServicePath.bind(ctl) as BuildPathFn;
  return { ctl, buildPath };
}

describe('4B3-FIX6 — 3. geometri mulus di atas ikon stasiun (2/4/6 jalur)', () => {
  it('fwd & bwd, berhenti/lewat, mulai/akhir: off-rail < 0,35 m & Δbearing <= 15° per 5 m', () => {
    for (const platformTracks of [2, 4, 6]) {
      const state = buildNet(platformTracks);
      const { ctl, buildPath } = makeController(state);
      const scene = ctl.detailScene!;
      const stA = state.stations.find((s) => s.id === 'st-a')!.coord;
      const layoutA = scene.stations.find((s) => s.stationId === 'st-a')!;
      const mainRails = layoutA.rails
        .filter((r) => r.role === 'main')
        .map((r) => r.points.map((p) => [p.lng, p.lat] as LngLat));
      const segById = new Map(state.segments.map((s) => [s.id, s]));
      const singleLen = state.segments.find((s) => s.id === 'seg-single')!.lengthM;
      const doubleLen = state.segments.find((s) => s.id === 'seg-double')!.lengthM;
      const cases = [
        {
          name: 'through fwd',
          segs: [
            { segmentId: 'seg-single', dir: 'fwd' as const, startArcM: 0, endArcM: singleLen },
            { segmentId: 'seg-double', dir: 'fwd' as const, startArcM: singleLen, endArcM: singleLen + doubleLen },
          ],
          reverse: false,
        },
        {
          name: 'through bwd',
          segs: [
            { segmentId: 'seg-single', dir: 'fwd' as const, startArcM: 0, endArcM: singleLen },
            { segmentId: 'seg-double', dir: 'fwd' as const, startArcM: singleLen, endArcM: singleLen + doubleLen },
          ],
          reverse: true,
        },
        {
          name: 'end fwd (berhenti)',
          segs: [{ segmentId: 'seg-single', dir: 'fwd' as const, startArcM: 0, endArcM: singleLen }],
          reverse: false,
        },
        {
          name: 'start fwd',
          segs: [{ segmentId: 'seg-double', dir: 'fwd' as const, startArcM: singleLen, endArcM: singleLen + doubleLen }],
          reverse: false,
        },
        {
          name: 'start bwd',
          segs: [{ segmentId: 'seg-single', dir: 'fwd' as const, startArcM: 0, endArcM: singleLen }],
          reverse: true,
        },
      ];
      for (const c of cases) {
        const built = buildPath(c.segs, c.reverse, 'right', segById) as { path: LngLat[]; leadInM: number };
        const path = built.path;
        const table = pathArcTable(path);
        const total = table[table.length - 1] ?? 0;
        expect(total, `${c.name} tracks=${platformTracks}`).toBeGreaterThan(200);

        const offRail = (p: LngLat): number => {
          let best = Number.POSITIVE_INFINITY;
          for (const rail of mainRails) best = Math.min(best, distancePointToPolylineM(rail, p));
          return best;
        };
        // Sampel rapat tiap 1 m: tidak ada gerbong/posisi yang memotong ikon stasiun.
        for (let arc = 0; arc <= total; arc += 1) {
          const p = pointAtArcM(path, table, arc);
          if (dist({ lng: p[0], lat: p[1] }, stA) > 150) continue;
          expect(offRail(p), `${c.name} tracks=${platformTracks} arc=${arc.toFixed(0)}`).toBeLessThan(0.35);
        }
        // Patahan sudut per 5 m di atas node stasiun.
        for (let arc = 5; arc <= total; arc += 5) {
          const p0 = pointAtArcM(path, table, arc - 5);
          const p1 = pointAtArcM(path, table, arc);
          const mid = { lng: (p0[0] + p1[0]) / 2, lat: (p0[1] + p1[1]) / 2 };
          if (dist(mid, stA) > 170) continue;
          const pPrev = pointAtArcM(path, table, Math.max(0, arc - 10));
          const b1 = bearingBetweenM(pPrev, p0);
          const b2 = bearingBetweenM(p0, p1);
          const delta =
            (Math.abs(((b2 - b1 + Math.PI * 3) % (Math.PI * 2)) - Math.PI) * 180) / Math.PI;
          expect(delta, `${c.name} tracks=${platformTracks} arc=${arc}`).toBeLessThanOrEqual(15);
        }
        // Tiap gerbong (KRL/KAJJ) yang berada di area ±150 m juga harus menempel rel.
        for (let headArc = 0; headArc <= total; headArc += 10) {
          const cars = sampleConsistOnPath(path, headArc, {
            modelId: 'CC201',
            coachCount: 4,
          });
          for (const car of cars) {
            if (dist({ lng: car.centerLngLat[0], lat: car.centerLngLat[1] }, stA) > 150) continue;
            expect(
              offRail(car.centerLngLat),
              `${c.name} tracks=${platformTracks} head=${headArc} car=${car.index}`,
            ).toBeLessThan(0.35);
          }
        }
        void bearingRad;
      }
    }
  }, 60_000);
});
