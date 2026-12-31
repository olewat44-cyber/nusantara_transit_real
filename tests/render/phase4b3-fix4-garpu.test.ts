// @vitest-environment jsdom
/**
 * tests/render/phase4b3-fix4-garpu.test.ts — 4B3-FIX4 poin 2.
 *
 * Garpu single→double (stasiun 2/4/6 jalur peron), arah fwd + bwd, berhenti / lewat
 * di stasiun tengah (isStop true/false):
 *  - 0 diam salah tempat (speedKmh≈0 saat running di tengah jalur),
 *  - 0 teleport (step kepala tiap tick ≤ maxSpeed·dt + 0.5 m),
 *  - lintasan = 1 polyline kontinu (titik valid; tiap segmen panjang harus segmen rel nyata,
 *    bukan lompatan antar-rel).
 */

import { describe, expect, it } from 'vitest';
import { fleetPurchasePrice, FLEET_MODELS } from '../../src/engine/balance';
import { applyCommand, createNewGame } from '../../src/engine/engine';
import { recomputeSegmentConnectivity } from '../../src/engine/network';
import { rebuildBlocks } from '../../src/engine/signaling/blocks';
import { stepServicesTick } from '../../src/engine/services/runtime';
import { buildFleetSnapshot, buildSignalingSnapshot } from '../../src/engine/snapshot';
import { runTrainLengthM } from '../../src/engine/signaling/aspects';
import { MapController } from '../../src/render/map/mapController';
import { offsetPolyline } from '../../src/render/trains/servicePath';
import {
  DETAIL_LANE_HALF_SPACING_M,
  M_PER_DEG_LAT,
  metersPerDegLon,
  type buildDetailScene,
} from '../../src/render/map/stationDetailGeometry';
import type { Command } from '../../src/engine/commands';
import type { Coord, Depot, GameState, Segment, Station, TrackNode } from '../../src/engine/types';
import type { SignalingDetailData } from '../../src/render/map/signalingDetailLayers';
import type { LngLat, PlacedCar, TrainRenderConsist } from '../../src/render/trains/types';

const CENTER: Coord = { lng: 106.8, lat: -6.2 };
const TRAIN_DT_SEC = 6 * (1 / 150) * 4; // tick 6 dtk game × fast ×4

function dist(a: Coord, b: Coord): number {
  const latRef = (a.lat + b.lat) / 2;
  return Math.hypot((b.lng - a.lng) * metersPerDegLon(latRef), (b.lat - a.lat) * M_PER_DEG_LAT);
}
function distLL(a: LngLat, b: LngLat): number {
  const latRef = (a[1] + b[1]) / 2;
  return Math.hypot((b[0] - a[0]) * metersPerDegLon(latRef), (b[1] - a[1]) * M_PER_DEG_LAT);
}
function polyLen(points: ReadonlyArray<Coord>): number {
  let total = 0;
  for (let i = 1; i < points.length; i += 1) total += dist(points[i - 1] as Coord, points[i] as Coord);
  return total;
}
function walk(
  start: Coord,
  bearingDeg: number,
  totalM: number,
  turnDeg: number,
  steps: number,
): { points: Coord[]; end: Coord } {
  const points: Coord[] = [];
  let cur = start;
  const stepM = totalM / steps;
  for (let i = 0; i < steps; i += 1) {
    const rad = ((bearingDeg + (turnDeg * (i + 0.5)) / steps) * Math.PI) / 180;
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
  const first = geometry[0] as Coord;
  const last = geometry[geometry.length - 1] as Coord;
  return {
    id,
    fromNodeId,
    toNodeId,
    from: first,
    to: last,
    geometry: geometry.map((p) => ({ lng: p.lng, lat: p.lat })),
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
function makeStation(
  id: string,
  name: string,
  coord: Coord,
  nodeId: string,
  platformTracks: 2 | 4 | 6,
): Station {
  return {
    id,
    name,
    coord,
    mode: 'KRL',
    status: 'active',
    platformTracks,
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
    nodeId,
    connectedTrackCount: 2,
  };
}

let cmdSeq = 0;
function runCmd(state: GameState, body: Record<string, unknown>): GameState {
  cmdSeq += 1;
  const applied = applyCommand(state, { cmdId: `garpu-${cmdSeq}`, ...body } as Command);
  if (!applied.result.ok) throw new Error(`command gagal: ${applied.result.error}`);
  return applied.state;
}

/** Depo → st-0 (single) → st-a (single, garpu) → st-b (double). Miring 72°. */
function buildGarpuNet(platformTracks: 2 | 4 | 6): GameState {
  const base = createNewGame({
    mode: 'Sandbox',
    difficulty: 'Normal',
    company: 'Uji Garpu FIX4',
    seed: 777,
    sandbox: {
      unlimitedMoney: false,
      customCash: 50_000_000_000_000,
      instantConstruction: true,
      trackCostsInfoOnly: false,
    },
  });
  const stn0Coord = walk(CENTER, 72, 400, 0, 2).end;
  const seg1 = walk(stn0Coord, 72, 1200, 0, 6);
  const stnACoord = seg1.end;
  const seg2 = walk(stnACoord, 72, 1400, 15, 8);
  const stnBCoord = seg2.end;
  const nodes: TrackNode[] = [
    { id: 'nd-dp', coord: CENTER, kind: 'depot', stationId: null, depotId: 'dp-1' },
    { id: 'nd-0', coord: stn0Coord, kind: 'station', stationId: 'st-0', depotId: null },
    { id: 'nd-a', coord: stnACoord, kind: 'station', stationId: 'st-a', depotId: null },
    { id: 'nd-b', coord: stnBCoord, kind: 'station', stationId: 'st-b', depotId: null },
  ];
  const segments: Segment[] = [
    makeSegment('seg-dp', 'nd-dp', 'nd-0', [CENTER, stn0Coord], 1),
    makeSegment('seg-single', 'nd-0', 'nd-a', [stn0Coord, ...seg1.points], 1),
    makeSegment('seg-double', 'nd-a', 'nd-b', [stnACoord, ...seg2.points], 2),
  ];
  const stations: Station[] = [
    makeStation('st-0', 'Stasiun 0', stn0Coord, 'nd-0', platformTracks),
    makeStation('st-a', 'Stasiun A', stnACoord, 'nd-a', platformTracks),
    makeStation('st-b', 'Stasiun B', stnBCoord, 'nd-b', platformTracks),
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
    segLaa: segments.map((sg, index) => ({
      id: `laa-${index}`,
      segmentId: sg.id,
      status: 'active' as const,
      installedAtTick: 0,
      constructionProjectId: null,
      powered: true,
      distanceToGarduM: 100,
      poweredByGarduId: 'g1',
    })),
    networkVersion: 1,
    settings: { ...base.settings, trainTimeScale: 'fast' },
  });
}

interface Ctl {
  detailApplied: { readonly sig: string; readonly refs: ReadonlyArray<unknown> } | null;
  detailData: SignalingDetailData | null;
  detailScene: ReturnType<typeof buildDetailScene> | null;
  fleetSignature: string;
  loaded: boolean;
  destroyed: boolean;
  trainConsists: ReadonlyArray<TrainRenderConsist>;
  trainCars: ReadonlyArray<{ readonly consistId: string; readonly car: PlacedCar }>;
  trainVersion: number;
  serviceAnim: Map<string, unknown>;
  serviceDisplay: Map<string, unknown>;
  serviceRaf: number;
  simSpeed: number;
  simTrainFactor: number;
  simPaused: boolean;
  probeModelOverride: string | null;
  probeCoachOverride: number | null;
}
const proto = MapController.prototype as unknown as {
  setSignalingDetailData: (this: Ctl, data: SignalingDetailData | null) => void;
  rebuildTrainConsists: (this: Ctl) => void;
};
function makeController(): Ctl {
  const ctl = Object.create(MapController.prototype) as Ctl;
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
  (ctl as unknown as { applyTrainLayers: () => void }).applyTrainLayers = () => {};
  return ctl;
}
function detailOf(state: GameState): SignalingDetailData {
  return {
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
}
function sync(ctl: Ctl, state: GameState): void {
  proto.setSignalingDetailData.call(ctl, detailOf(state));
  proto.rebuildTrainConsists.call(ctl);
}
function carsOf(ctl: Ctl, consistId: string): PlacedCar[] {
  return ctl.trainCars.filter((entry) => entry.consistId === consistId).map((entry) => entry.car);
}

/** Jarak titik ke segmen garis (meter lokal). */
function distPointSegmentLL(p: LngLat, a: LngLat, b: LngLat): number {
  const latRef = (a[1] + b[1]) / 2;
  const kx = metersPerDegLon(latRef);
  const ky = M_PER_DEG_LAT;
  const ax = a[0] * kx;
  const ay = a[1] * ky;
  const dx = (b[0] - a[0]) * kx;
  const dy = (b[1] - a[1]) * ky;
  const px = p[0] * kx - ax;
  const py = p[1] * ky - ay;
  const len2 = dx * dx + dy * dy;
  const t = len2 > 1e-12 ? Math.max(0, Math.min(1, (px * dx + py * dy) / len2)) : 0;
  return Math.hypot(px - dx * t, py - dy * t);
}

/**
 * Apakah chord a→b adalah bagian lurus rel nyata (boleh panjang tanpa verteks tengah,
 * mis. badan rel stasiun atau sub-potongan hasil proyeksi ke tengah peron)?
 */
function isRailChord(
  scene: ReturnType<typeof buildDetailScene> | null,
  state: GameState,
  a: LngLat,
  b: LngLat,
): boolean {
  if (!scene) return false;
  const chains: Array<ReadonlyArray<{ readonly lng: number; readonly lat: number }>> = [];
  for (const st of scene.stations) {
    for (const rail of st.rails) chains.push(rail.points);
  }
  for (const sg of scene.segments) {
    for (const lr of sg.laneRails) chains.push(lr.points);
    if (sg.centerRail) chains.push(sg.centerRail);
  }
  for (const sg of state.segments) {
    if (!sg.geometry) continue;
    chains.push(sg.geometry);
    if (sg.tracks === 2) {
      // Rel lajur jalur ganda digambar 24 m kiri/kanan as segmen (sama dengan jendela
      // detail stasiun). Chord yang menempel lajur nyata itu BUKAN lompatan antar-rel.
      const base = sg.geometry.map((p) => [p.lng, p.lat] as LngLat);
      for (const side of ['left', 'right'] as const) {
        chains.push(
          offsetPolyline(base, DETAIL_LANE_HALF_SPACING_M, side).map(([lng, lat]) => ({ lng, lat })),
        );
      }
    }
  }
  for (const chain of chains) {
    for (let i = 1; i < chain.length; i += 1) {
      const c0 = chain[i - 1]!;
      const c1 = chain[i]!;
      const p0: LngLat = [c0.lng, c0.lat];
      const p1: LngLat = [c1.lng, c1.lat];
      if (distPointSegmentLL(a, p0, p1) <= 1.5 && distPointSegmentLL(b, p0, p1) <= 1.5) {
        return true;
      }
    }
  }
  return false;
}

describe('4B3-FIX4 — 2. garpu single→double 2/4/6 jalur, fwd+bwd, berhenti/lewat', () => {
  it('6 kombinasi: lintasan 1 polyline kontinu, 0 stall, max step ≤ maxSpeed·dt + 0.5 m', () => {
    const maxSpeedKmh = FLEET_MODELS.JR205.maxSpeedKmh;
    const maxStepM = (maxSpeedKmh / 3.6) * TRAIN_DT_SEC + 0.5;
    const cases: Array<{
      tracks: 2 | 4 | 6;
      stopAtA: boolean;
      maxStep: number;
      stalls: number;
      fwd: boolean;
      bwd: boolean;
      arrivedB: boolean;
      returned: boolean;
      polylineValid: boolean;
      maxGapM: number;
      ticks: number;
    }> = [];

    for (const platformTracks of [2, 4, 6] as const) {
      for (const stopAtA of [true, false]) {
        let state = buildGarpuNet(platformTracks);
        const basePrice = fleetPurchasePrice('JR205', 0, 'Normal');
        state = runCmd(state, {
          type: 'buyFleetUnit',
          modelId: 'JR205',
          depotId: 'dp-1',
          count: 1,
          expectedCost: basePrice,
        });
        const krlId = Object.keys(state.fleet.units).find(
          (id) => state.fleet.units[id]?.modelId === 'JR205',
        )!;
        state = runCmd(state, {
          type: 'createKrlLine',
          depotId: 'dp-1',
          startStationId: 'st-0',
          endStationId: 'st-b',
          krlUnitIds: [krlId],
        });
        // Atur st-a sebagai berhenti / dilewati.
        const lineId = Object.keys(state.services.lines)[0]!;
        const line = state.services.lines[lineId]!;
        state = {
          ...state,
          services: {
            ...state.services,
            lines: {
              ...state.services.lines,
              [lineId]: {
                ...line,
                passedStations: line.passedStations.map((passed) =>
                  passed.stationId === 'st-a' ? { ...passed, isStop: stopAtA } : passed,
                ),
              },
            },
          },
        };

        const ctl = makeController();
        let stalls = 0;
        let fwd = false;
        let bwd = false;
        let arrivedB = false;
        let returned = false;
        let maxStep = 0;
        let maxStepInfo = '';
        let maxReversalShift = 0;
        let reversalInfo = '';
        let reversals = 0;
        let prevHead: LngLat | null = null;
        let prevDir = 0;
        let prevCarsLL: LngLat[] = [];
        let polylineValid = false;
        let maxGapM = 0;
        const firstStall: string[] = [];

        for (let tick = 0; tick < 6000; tick += 1) {
          state = stepServicesTick(state, 6).state;
          sync(ctl, state);
          const run = Object.values(state.services.activeRuns)[0];
          if (!run) break;
          if (run.phase === 'hauling_out') {
            prevHead = null;
            prevDir = 0;
            prevCarsLL = [];
            continue;
          }
          if (run.pathKind !== 'service') continue;
          const svc = ctl.trainConsists.find((consist) => consist.id === 'service-' + run.id);
          const cars = svc ? carsOf(ctl, svc.id) : [];
          const head = cars[0] ?? null;

          if (!polylineValid && svc && run.phase === 'running') {
            let allFinite = svc.trackPath.length >= 2;
            const scene = ctl.detailScene;
            for (let i = 0; i < svc.trackPath.length; i += 1) {
              const p = svc.trackPath[i] as LngLat;
              if (!Number.isFinite(p[0]) || !Number.isFinite(p[1])) allFinite = false;
              if (i > 0) {
                const prev = svc.trackPath[i - 1] as LngLat;
                const gap = distLL(prev, p);
                // Segmen lurus rel sah (mis. badan rel stasiun tanpa verteks tengah) boleh
                // panjang; yang dicari adalah lompatan antar-titik yang BUKAN segmen rel.
                if (gap > maxGapM && !isRailChord(scene, state, prev, p)) maxGapM = gap;
              }
            }
            polylineValid = allFinite;
          }

          if (run.phase === 'running') {
            if (run.directionArc === 1) fwd = true;
            else bwd = true;
            // Diam 0 km/j di stasiun pemberhentian (sesaat sebelum berangkat) sah;
            // yang dilarang adalah diam di tengah jalur / di garpu.
            // Saat balik arah di ujung rute, titik acuan engine bergeser sepanjang rangkaian
            // (kepala baru = ekor lama), jadi jarak ke stop bisa hingga 1× panjang rangkaian.
            const atLegitStop = run.pathStops.some(
              (stop) =>
                stop.isStop &&
                Math.abs(stop.arcM - run.pathArcM) <= runTrainLengthM(state, run) + 2,
            );
            if (
              run.speedKmh < 0.01 &&
              !atLegitStop &&
              run.pathArcM > 1 &&
              run.pathArcM < run.pathLengthM - 1
            ) {
              stalls += 1;
              if (firstStall.length < 3) {
                firstStall.push(`t${tick}@arc ${run.pathArcM.toFixed(1)}/${run.pathLengthM.toFixed(0)}`);
              }
            }
            if (head) {
              const cur = head.centerLngLat;
              const carsLL = cars.map((car) => car.centerLngLat);
              if (prevCarsLL.length > 0 && prevDir !== run.directionArc) {
                // Balik arah: kepala baru = ekor lama (kendaraan yang sama, ditinjau dari ujung
                // lain). Uji 0 teleport: setiap posisi gerbong baru harus berdekatan dengan
                // posisi gerbong lama (rangkaian tidak melompat tempat).
                reversals += 1;
                let shift = 0;
                for (const p of carsLL) {
                  let nearest = Number.POSITIVE_INFINITY;
                  for (const q of prevCarsLL) nearest = Math.min(nearest, distLL(p, q));
                  shift = Math.max(shift, nearest);
                }
                if (shift > maxReversalShift) {
                  maxReversalShift = shift;
                  reversalInfo = `t${tick} arc=${run.pathArcM.toFixed(1)} dir=${run.directionArc} shift=${shift.toFixed(2)} headArc=${svc?.headArcM.toFixed(1)}`;
                }
              } else if (prevHead && prevDir === run.directionArc) {
                const step = distLL(prevHead, cur);
                if (step > maxStep) {
                  maxStep = step;
                  maxStepInfo = `t${tick} arc=${run.pathArcM.toFixed(1)} dir=${run.directionArc} speed=${run.speedKmh.toFixed(1)} headArc=${svc?.headArcM.toFixed(1)}`;
                }
              }
              prevHead = cur;
              prevDir = run.directionArc;
              prevCarsLL = carsLL;
            }
          } else if (run.phase === 'dwelling' || run.phase === 'turning_around') {
            // Diam di stasiun / putar arah: posisi tetap; jadikan titik awal langkah berikut.
            if (head) {
              prevHead = head.centerLngLat;
              prevDir = run.directionArc;
              prevCarsLL = cars.map((car) => car.centerLngLat);
            }
          }

          if (
            run.phase === 'dwelling' &&
            run.directionArc === 1 &&
            run.nextStopStationId === 'st-b'
          ) {
            arrivedB = true;
          }
          if (
            arrivedB &&
            run.phase === 'dwelling' &&
            run.directionArc === -1 &&
            run.nextStopStationId === 'st-0'
          ) {
            returned = true;
            break;
          }
        }

        expect(
          stalls,
          `tracks=${platformTracks} stop=${stopAtA} stall=${firstStall.join(',')}`,
        ).toBe(0);
        // step diukur antar-tick running searah; toleransi 1e-6 untuk floating point.
        expect(
          maxStep,
          `tracks=${platformTracks} stop=${stopAtA} maxStep=${maxStep.toFixed(2)} > ${maxStepM.toFixed(2)} @ ${maxStepInfo}`,
        ).toBeLessThanOrEqual(maxStepM + 1e-6);
        // Saat balik arah, tiap gerbong harus tetap di tempat (kepala baru = ekor lama).
        expect(reversals, `tracks=${platformTracks} stop=${stopAtA}`).toBeGreaterThan(0);
        expect(
          maxReversalShift,
          `tracks=${platformTracks} stop=${stopAtA} reversalShift=${maxReversalShift.toFixed(2)} > ${maxStepM.toFixed(2)} @ ${reversalInfo}`,
        ).toBeLessThanOrEqual(maxStepM + 1e-6);
        expect(polylineValid, `tracks=${platformTracks} stop=${stopAtA}`).toBe(true);
        expect(maxGapM, `tracks=${platformTracks} stop=${stopAtA}`).toBeLessThan(80);
        expect(arrivedB, `tracks=${platformTracks} stop=${stopAtA}`).toBe(true);
        expect(fwd, `tracks=${platformTracks} stop=${stopAtA}`).toBe(true);
        expect(bwd, `tracks=${platformTracks} stop=${stopAtA}`).toBe(true);
        expect(returned, `tracks=${platformTracks} stop=${stopAtA}`).toBe(true);
        cases.push({
          tracks: platformTracks,
          stopAtA,
          maxStep,
          stalls,
          fwd,
          bwd,
          arrivedB,
          returned,
          polylineValid,
          maxGapM,
          ticks: 0,
        });
      }
    }
    expect(cases).toHaveLength(6);
  }, 240_000);
});
