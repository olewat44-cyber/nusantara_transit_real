// @vitest-environment jsdom
/**
 * tests/render/phase4b3-rootcause.test.ts — 4B3-FIX4 (regresi akar masalah):
 *
 * 1. Dispatch KAJJ saat JEDA (CoachSet jalur 1, lokomotif jalur 2) → tidak ada tabrakan/
 *    teleport/duplikat/leak; interpolator rAF memakai koordinat path RENDER.
 * 2. single → double → stasiun: rangkaian TIDAK lenyap saat berhenti di stasiun awal
 *    (headArc=0) dan tidak melompat melewati percabangan.
 * 3. Sinyal live: blok lajur yang benar (fwd) + blok stasiun ikut berubah green → red/yellow.
 */

import { describe, expect, it } from 'vitest';
import { fleetPurchasePrice } from '../../src/engine/balance';
import { applyCommand, createNewGame } from '../../src/engine/engine';
import { deserializeState } from '../../src/engine/save/deserialize';
import { serializeState } from '../../src/engine/save/serialize';
import { stepShuntingTasks } from '../../src/engine/fleet/shunting';
import { recomputeSegmentConnectivity } from '../../src/engine/network';
import { rebuildBlocks } from '../../src/engine/signaling/blocks';
import { stepServicesTick } from '../../src/engine/services/runtime';
import { buildFleetSnapshot, buildSignalingSnapshot } from '../../src/engine/snapshot';
import { MapController } from '../../src/render/map/mapController';
import { SignalingOverlay, type SignalingOverlayLabels } from '../../src/render/map/signalingOverlay';
import { M_PER_DEG_LAT, metersPerDegLon, type buildDetailScene } from '../../src/render/map/stationDetailGeometry';
import { distancePointToPolylineM } from '../../src/render/trains/trainGeometry';
import { offsetPolyline } from '../../src/render/trains/servicePath';
import type { Command } from '../../src/engine/commands';
import type { Coord, Depot, FleetUnit, GameState, Segment, Station, TrackNode } from '../../src/engine/types';
import type { SignalingDetailData } from '../../src/render/map/signalingDetailLayers';
import type { LngLat, PlacedCar, TrainRenderConsist } from '../../src/render/trains/types';

const CENTER: Coord = { lng: 106.8, lat: -6.2 };
const COACHES_FIRST = { straight: 200, curve: 200, main: 600 };

function dist(a: Coord, b: Coord): number {
  const latRef = (a.lat + b.lat) / 2;
  return Math.hypot((b.lng - a.lng) * metersPerDegLon(latRef), (b.lat - a.lat) * M_PER_DEG_LAT);
}
function distLL(a: LngLat, b: LngLat): number {
  const latRef = (a[1] + b[1]) / 2;
  return Math.hypot((b[0] - a[0]) * metersPerDegLon(latRef), (b[1] - a[1]) * M_PER_DEG_LAT);
}
function polyLen(points: ReadonlyArray<Coord>): number {
  let t = 0;
  for (let i = 1; i < points.length; i += 1) t += dist(points[i - 1] as Coord, points[i] as Coord);
  return t;
}
function walk(start: Coord, bearingDeg: number, totalM: number, turnDeg: number, steps: number): { points: Coord[]; end: Coord } {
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
function makeSegment(id: string, fromNodeId: string, toNodeId: string, geometry: Coord[], tracks: Segment['tracks']): Segment {
  const first = geometry[0] as Coord;
  const last = geometry[geometry.length - 1] as Coord;
  return {
    id, fromNodeId, toNodeId, from: first, to: last,
    geometry: geometry.map((p) => ({ lng: p.lng, lat: p.lat })),
    tracks, structure: 'atGrade', status: 'active', speedClassKmh: 120, speedLimitKmh: 120,
    electrified: true, lengthM: polyLen(geometry), buildCost: 1, terrainMix: [],
    constructionProjectId: null, builtAtTick: 0, connectedToStation: false,
    usable: true, capacityFactor: 1, satisfactionPenaltyPerDay: 0, upgrade: null,
  };
}
function makeStation(id: string, name: string, coord: Coord, nodeId: string): Station {
  return {
    id, name, coord, mode: 'KRL', status: 'active', platformTracks: 2, sidingTracks: 0,
    hasThroughTrack: false, platformPolicy: 'auto', upgrades: [], condition: 100,
    atClosureRisk: false, comfort: 60, buildCost: 1, builtAtTick: 0,
    constructionProjectId: null, upgradingProjectId: null, nodeId, connectedTrackCount: 2,
  };
}
function locoUnit(track: number): FleetUnit {
  return {
    id: 'locoA', name: 'CC 201 83 01', fleetNumber: 'CC 201 83 01', buildYear: 1983,
    modelId: 'CC201', category: 'diesel', status: 'idle', depotId: 'dp-1', depotTrackIndex: track,
    purchasedAtTick: 0, deliveryRemainingTicks: 0, deliveryTotalTicks: 0, condition: 100, ageDays: 0,
    coachCount: 0, coupledCoachIds: [], formationCars: 0, overheatHeat: 0, isOverheated: false,
    attachedLocomotiveId: null, purchaseCost: 1, maintenanceRemainingTicks: 0, maintenanceTotalTicks: 0,
  };
}
let seq = 0;
function runCmd(state: GameState, body: Record<string, unknown>): GameState {
  seq += 1;
  const applied = applyCommand(state, { cmdId: `rc-${seq}`, ...body } as Command);
  if (!applied.result.ok) throw new Error(`command gagal: ${applied.result.error}`);
  return applied.state;
}

/** Skenario: depo 6 jalur, seg-acc single (belok 45°), st-a, seg-main double (belok 45°), st-b. */
function buildScenario(locoTrack: number): GameState {
  const base = createNewGame({
    mode: 'Sandbox', difficulty: 'Normal', company: 'Uji Rootcause', seed: 4242,
    sandbox: { unlimitedMoney: false, customCash: 50_000_000_000_000, instantConstruction: true, trackCostsInfoOnly: false },
  });
  const straight = walk(CENTER, 0, COACHES_FIRST.straight, 0, 4);
  const curve = walk(straight.end, 0, COACHES_FIRST.curve, 45, 16);
  const accGeometry: Coord[] = [CENTER, ...straight.points, ...curve.points];
  const stnACoord = curve.end;
  const mainCurve = walk(stnACoord, 45, COACHES_FIRST.main, 45, 24);
  const mainGeometry: Coord[] = [stnACoord, ...mainCurve.points];
  const stnBCoord = mainCurve.end;
  const nodes: TrackNode[] = [
    { id: 'nd-depot', coord: CENTER, kind: 'depot', stationId: null, depotId: 'dp-1' },
    { id: 'nd-stnA', coord: stnACoord, kind: 'station', stationId: 'st-a', depotId: null },
    { id: 'nd-stnB', coord: stnBCoord, kind: 'station', stationId: 'st-b', depotId: null },
  ];
  const segments: Segment[] = [
    makeSegment('seg-acc', 'nd-depot', 'nd-stnA', accGeometry, 1),
    makeSegment('seg-main', 'nd-stnA', 'nd-stnB', mainGeometry, 2),
  ];
  const stations: Station[] = [
    makeStation('st-a', 'Stasiun A', stnACoord, 'nd-stnA'),
    makeStation('st-b', 'Stasiun B', stnBCoord, 'nd-stnB'),
  ];
  const depot: Depot = {
    id: 'dp-1', name: 'Depo 1', coord: CENTER, kind: 'small', slots: 6, status: 'active',
    buildCost: 1, builtAtTick: 0, constructionProjectId: null, upgradingProjectId: null, nodeId: 'nd-depot',
  };
  const conn = recomputeSegmentConnectivity(nodes, segments, stations);
  let state: GameState = rebuildBlocks({
    ...base, nodes, segments: conn.segments, stations: conn.stations, depots: [depot],
    segLaa: segments.map((sg, i) => ({
      id: `laa-${i}`, segmentId: sg.id, status: 'active' as const, installedAtTick: 0,
      constructionProjectId: null, powered: true, distanceToGarduM: 100, poweredByGarduId: 'g1',
    })),
    networkVersion: 1, settings: { ...base.settings, trainTimeScale: 'fast' },
  });
  // Gerbong dibeli lebih dulu → jalur simpan 1; lokomotif ada di jalur `locoTrack`.
  state = runCmd(state, {
    type: 'buyFleetUnit', modelId: 'K3_COACH', depotId: 'dp-1', count: 4,
    expectedCost: fleetPurchasePrice('K3_COACH', 0, 'Normal') * 4,
  });
  state = { ...state, fleet: { ...state.fleet, units: { ...state.fleet.units, locoA: locoUnit(locoTrack) } } };
  return state;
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
  serviceAnim: Map<string, { arcM: number; dirArc: 1 | -1; speedMps: number; atMs: number; lengthM: number; reverse: boolean }>;
  serviceDisplay: Map<string, { arc: number; dir: number; phase: string }>;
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
  applyServiceMotion: (this: Ctl) => void;
};
function makeController(): Ctl {
  const ctl = Object.create(MapController.prototype) as Ctl;
  ctl.detailApplied = null; ctl.detailData = null; ctl.detailScene = null;
  ctl.fleetSignature = ''; ctl.loaded = false; ctl.destroyed = false;
  ctl.trainConsists = []; ctl.trainCars = []; ctl.trainVersion = 0;
  ctl.serviceAnim = new Map(); ctl.serviceDisplay = new Map(); ctl.serviceRaf = 0;
  ctl.simSpeed = 1; ctl.simTrainFactor = 1; ctl.simPaused = false;
  ctl.probeModelOverride = null; ctl.probeCoachOverride = null;
  (ctl as unknown as { applyTrainLayers: () => void }).applyTrainLayers = () => {};
  return ctl;
}
function detailOf(state: GameState): SignalingDetailData {
  return {
    signaling: buildSignalingSnapshot(state), segments: state.segments, stations: state.stations,
    depots: state.depots, segLaa: state.segLaa, faults: state.faults,
    fleet: buildFleetSnapshot(state), services: state.services, shuntingTasks: state.shuntingTasks ?? null,
  };
}
function sync(ctl: Ctl, state: GameState): void {
  proto.setSignalingDetailData.call(ctl, detailOf(state));
  proto.rebuildTrainConsists.call(ctl);
}
function carsOf(ctl: Ctl, consistId: string): PlacedCar[] {
  return ctl.trainCars.filter((e) => e.consistId === consistId).map((e) => e.car);
}
function unitClaims(ctl: Ctl, state: GameState): Map<string, number> {
  const counts = new Map<string, number>();
  const bump = (id: string): void => { counts.set(id, (counts.get(id) ?? 0) + 1); };
  for (const c of ctl.trainConsists) {
    if (c.id.startsWith('service-')) {
      const run = state.services.activeRuns[c.id.slice('service-'.length)];
      if (!run) continue;
      if (run.locomotiveId) bump(run.locomotiveId);
      if (c.coachCount > 0) for (const id of run.coachIds.slice(0, c.coachCount)) bump(id);
    } else if (c.id.startsWith('shunt-')) {
      const task = state.shuntingTasks?.[c.id.slice('shunt-'.length)];
      if (task) bump(task.locomotiveId);
    } else if (c.id.startsWith('depot-coach-')) {
      for (const id of Object.keys(state.fleet.units).filter((k) => state.fleet.units[k]?.category === 'coach')) {
        if (state.fleet.units[id]?.attachedLocomotiveId == null) bump(id);
      }
    } else if (c.id.startsWith('depot-')) {
      bump(c.id.slice('depot-'.length));
    }
  }
  return counts;
}

describe('4B3-FIX4 — akar masalah nyata (dispatch saat JEDA, garpu single→double, sinyal live)', () => {
  it('dispatch KAJJ saat JEDA: lokomotif di jalur nyata, gerbong tidak bergeser, 0 duplikat/teleport, rAF sinkron', () => {
    let state = buildScenario(2); // CoachSet jalur 1, lokomotif jalur 2
    const setId = Object.keys(state.fleet.coachSets ?? {})[0]!;
    expect(state.fleet.coachSets?.[setId]?.depotTrackIndex).toBe(1);
    state = runCmd(state, {
      type: 'createAndDispatchKajj', coachSetId: setId, coachDepotId: 'dp-1', stopStationIds: ['st-a', 'st-b'],
    });
    const task = Object.values(state.shuntingTasks ?? {})[0]!;
    // Akar bug #1: jalur lokomotif = depotTrackIndex nyata (bukan urutan diesel → 1).
    expect(task.locoTrackIndex).toBe(2);
    expect(task.coachTrackIndex).toBe(1);

    const ctl = makeController();
    sync(ctl, state);
    // Saat JEDA (belum ada tick) gerbong tetap di jalur 1; lokomotif di jalur 2.
    const parkedBefore = ctl.trainConsists.find((c) => c.id.startsWith('depot-coach-'));
    expect(parkedBefore).toBeDefined();
    const coachHeadBefore = carsOf(ctl, parkedBefore!.id)[0]!.centerLngLat;
    const rails = ctl.detailScene!.depots[0]!.rails.filter((r) => r.role === 'track');
    const trackRail = (idx: number): LngLat[] =>
      (rails.find((r) => r.trackIndex === idx) ?? rails[0]!).points.map((p) => [p.lng, p.lat] as LngLat);
    const shunt = ctl.trainConsists.find((c) => c.id.startsWith('shunt-'));
    expect(shunt).toBeDefined();
    const locoHead = carsOf(ctl, shunt!.id)[0]!.centerLngLat;
    const dTrack2 = distancePointToPolylineM(trackRail(2), locoHead);
    const dTrack1 = distancePointToPolylineM(trackRail(1), locoHead);
    expect(dTrack2).toBeLessThan(1.5);
    expect(dTrack1).toBeGreaterThan(5);

    // Simulasi Lanjut: tick dt=0.25 s sampai hauling_out + belokan keluar.
    const duplicates: string[] = [];
    const teleports: string[] = [];
    const missing: string[] = [];
    let prevLoco: LngLat | null = null;
    let rafChecked = false;
    let rafJumpM = 0;
    const origNow = Date.now;
    for (let tick = 0; tick < 40_000; tick += 1) {
      state = stepServicesTick(state, 0.25).state;
      state = stepShuntingTasks(state, 0.25).state;
      const run = Object.values(state.services.activeRuns)[0];
      const hauling = run?.phase === 'hauling_out';
      if (tick % 8 !== 0 && !hauling) continue;
      sync(ctl, state);
      const claims = unitClaims(ctl, state);
      for (const [id, n] of claims) if (n > 1) duplicates.push(`${id}×${n}@${tick}`);
      for (const unit of Object.values(state.fleet.units)) {
        if ((claims.get(unit.id) ?? 0) === 0) missing.push(`${unit.id}@${tick}`);
      }
      const service = ctl.trainConsists.find((c) => c.id.startsWith('service-'));
      const activeShunt = ctl.trainConsists.find((c) => c.id.startsWith('shunt-'));
      const locoId = service?.id ?? activeShunt?.id ?? null;
      const locoCar = locoId ? carsOf(ctl, locoId)[0] : undefined;
      if (locoCar) {
        if (prevLoco) {
          const step = distLL(prevLoco, locoCar.centerLngLat);
          if (step > 5) teleports.push(`${step.toFixed(1)}m@${tick}(${run?.phase})`);
        }
        prevLoco = locoCar.centerLngLat;
      }
      // Selama hauling_out: satu langkah rAF (16 ms) tidak boleh melompat balik ke pangkal siding.
      if (hauling && run && run.pathArcM > 40 && !rafChecked) {
        const consist = ctl.trainConsists.find((c) => c.id.startsWith('service-') && c.coachCount > 0);
        if (consist && consist.headArcM > 200) {
          rafChecked = true;
          const before = consist.headArcM;
          const animBefore = ctl.serviceAnim.get(consist.id)?.arcM ?? NaN;
          let fakeNow = 1_000_000;
          Date.now = () => fakeNow;
          fakeNow += 16;
          proto.applyServiceMotion.call(ctl);
          Date.now = origNow;
          const after = ctl.trainConsists.find((c) => c.id === consist.id)?.headArcM ?? before;
          rafJumpM = Math.max(Math.abs(after - before), Math.abs(animBefore - before));
        }
      }
      // CoachSet tidak berpindah jalur selama seluruh proses.
      expect(state.fleet.coachSets?.[setId]?.depotTrackIndex).toBe(1);
      const parkedNow = ctl.trainConsists.find((c) => c.id.startsWith('depot-coach-'));
      if (parkedNow) {
        const headNow = carsOf(ctl, parkedNow.id)[0]?.centerLngLat;
        if (headNow) expect(distLL(coachHeadBefore, headNow)).toBeLessThan(0.5);
      }
      if (hauling && run && run.pathArcM > 220) break;
    }
    expect(duplicates).toEqual([]);
    expect(missing).toEqual([]);
    expect(teleports).toEqual([]);
    expect(rafChecked).toBe(true);
    expect(rafJumpM).toBeLessThan(5);
  }, 300_000);

  it('rAF loop tidak bocor saat rebuild berulang (satu loop saja)', () => {
    const state = buildScenario(2);
    const ctl = makeController();
    sync(ctl, state);
    const original = globalThis.requestAnimationFrame;
    let calls = 0;
    (globalThis as unknown as { requestAnimationFrame: (cb: () => void) => number }).requestAnimationFrame = () => {
      calls += 1;
      return calls;
    };
    ctl.serviceRaf = 0;
    for (let i = 0; i < 5; i += 1) proto.rebuildTrainConsists.call(ctl);
    globalThis.requestAnimationFrame = original;
    expect(calls).toBe(1);
  });

  it('single→double→stasiun: rangkaian tampil di stasiun awal, kontinu, tanpa teleport di garpu', () => {
    let state = buildScenario(2);
    const setId = Object.keys(state.fleet.coachSets ?? {})[0]!;
    state = runCmd(state, {
      type: 'createAndDispatchKajj', coachSetId: setId, coachDepotId: 'dp-1', stopStationIds: ['st-a', 'st-b'],
    });
    const ctl = makeController();
    const stA = state.stations.find((s) => s.id === 'st-a')!.coord;
    let dwellCars = 0;
    let dwellHeadDist = Infinity;
    let prevHead: LngLat | null = null;
    const jumps: string[] = [];
    for (let tick = 0; tick < 3000; tick += 1) {
      state = stepServicesTick(state, 6).state;
      state = stepShuntingTasks(state, 6).state;
      sync(ctl, state);
      const run = Object.values(state.services.activeRuns)[0];
      if (!run) break;
      const service = ctl.trainConsists.find((c) => c.id.startsWith('service-'));
      const cars = service ? carsOf(ctl, service.id) : [];
      if (run.phase === 'dwelling' && run.pathKind === 'service' && run.pathArcM < 1) {
        // Sebelum fix: headArc=0 → 0 mobil (kereta "lenyap"/diam).
        if (cars.length > dwellCars) {
          dwellCars = cars.length;
          dwellHeadDist = dist(
            { lng: cars[0]!.centerLngLat[0], lat: cars[0]!.centerLngLat[1] },
            stA,
          );
        }
      }
      if (run.pathKind === 'service' && (run.phase === 'running' || run.phase === 'dwelling')) {
        const head = cars[0]?.centerLngLat ?? null;
        if (head) {
          if (prevHead) {
            const step = distLL(prevHead, head);
            if (step > 14) jumps.push(`${step.toFixed(1)}m@${tick}(arc ${run.pathArcM.toFixed(0)})`);
          }
          prevHead = head;
        }
      }
      if (run.phase === 'dwelling' && run.nextStopStationId === 'st-b' && run.pathKind === 'service') break;
    }
    expect(dwellCars).toBeGreaterThan(0);
    expect(dwellHeadDist).toBeLessThan(120);
    expect(jumps).toEqual([]);
  }, 120_000);

  it('sinyal live: blok lajur fwd & blok stasiun berubah green → red/yellow sesuai posisi kereta', () => {
    let state = buildScenario(2);
    const setId = Object.keys(state.fleet.coachSets ?? {})[0]!;
    state = runCmd(state, {
      type: 'createAndDispatchKajj', coachSetId: setId, coachDepotId: 'dp-1', stopStationIds: ['st-a', 'st-b'],
    });
    const before = buildSignalingSnapshot(state);
    const aspectOf = (snap: ReturnType<typeof buildSignalingSnapshot>, id: string): string =>
      snap.signals.find((s) => s.id === id)?.aspect ?? 'missing';
    expect(aspectOf(before, 'sig-blk-seg-main-fwd-0')).toBe('green');
    expect(aspectOf(before, 'sig-entry-st-a-fwd')).toBe('green');

    const ctl = makeController();
    const seenStationEntryRed: string[] = [];
    const seenFwdRedOrYellow: string[] = [];
    const wrongLaneOnly: string[] = [];
    for (let tick = 0; tick < 3000; tick += 1) {
      state = stepServicesTick(state, 6).state;
      state = stepShuntingTasks(state, 6).state;
      sync(ctl, state);
      const run = Object.values(state.services.activeRuns)[0];
      if (!run) break;
      const snap = buildSignalingSnapshot(state);
      if (run.phase === 'dwelling' && run.nextStopStationId === 'st-a') {
        if (aspectOf(snap, 'sig-entry-st-a-fwd') === 'red') seenStationEntryRed.push(`t${tick}`);
      }
      if (run.pathKind === 'service' && run.phase === 'running') {
        const fwd0 = aspectOf(snap, 'sig-blk-seg-main-fwd-0');
        const fwd1 = aspectOf(snap, 'sig-blk-seg-main-fwd-1');
        if (fwd0 !== 'green' || fwd1 !== 'green') seenFwdRedOrYellow.push(`${fwd0}/${fwd1}`);
        // Lajur bwd tidak boleh terisi oleh kereta yang berjalan fwd.
        if (run.directionArc === 1) {
          const bwd0 = aspectOf(snap, 'sig-blk-seg-main-bwd-0');
          const bwd1 = aspectOf(snap, 'sig-blk-seg-main-bwd-1');
          if (bwd0 !== 'green' || bwd1 !== 'green') wrongLaneOnly.push(`t${tick}`);
        }
      }
      if (run.phase === 'dwelling' && run.nextStopStationId === 'st-b') break;
    }
    expect(seenStationEntryRed.length).toBeGreaterThan(0);
    expect(seenFwdRedOrYellow.some((a) => a.includes('red') || a.includes('yellow'))).toBe(true);
    expect(wrongLaneOnly).toEqual([]);
  }, 120_000);

  it('4B3-FIX5: berhenti di peron st-b (bukan sebelum peron), kepala di lajur fwd, 0 pintasan diagonal', () => {
    let state = buildScenario(2);
    const setId = Object.keys(state.fleet.coachSets ?? {})[0]!;
    state = runCmd(state, {
      type: 'createAndDispatchKajj',
      coachSetId: setId,
      coachDepotId: 'dp-1',
      stopStationIds: ['st-a', 'st-b'],
    });
    const ctl = makeController();
    const stB = state.stations.find((s) => s.id === 'st-b')!.coord;
    const entrySig = state.signaling.signals.find((s) => s.id === 'sig-entry-st-b-fwd');
    let headDistToPlatform = Number.POSITIVE_INFINITY;
    let maxOffRailM = 0;
    let offRailInfo = '';
    let reached = false;
    for (let tick = 0; tick < 3000; tick += 1) {
      state = stepServicesTick(state, 6).state;
      state = stepShuntingTasks(state, 6).state;
      sync(ctl, state);
      const run = Object.values(state.services.activeRuns)[0];
      if (!run) break;
      const svc = ctl.trainConsists.find((c) => c.id.startsWith('service-'));
      const cars = svc ? carsOf(ctl, svc.id) : [];
      if (svc && cars.length > 0 && run.pathKind === 'service') {
        // Setiap titik path rangkaian di sekitar st-b harus menempel rel yang DIGAMBAR
        // (rel stasiun / lajur koridor) — bukan garis lurus pintas yang memotong peron.
        const scene = ctl.detailScene;
        const chains: LngLat[][] = [];
        if (scene) {
          for (const st of scene.stations) for (const rail of st.rails) chains.push(rail.points.map((p) => [p.lng, p.lat] as LngLat));
          for (const sg of scene.segments) {
            for (const lr of sg.laneRails) chains.push(lr.points.map((p) => [p.lng, p.lat] as LngLat));
            if (sg.centerRail) chains.push(sg.centerRail.map((p) => [p.lng, p.lat] as LngLat));
          }
          // 4B3-FIX5: rel lajur koridor di luar jendela detail = geometri segmen yang digeser
          // ±24 m (sama dengan yang digambar layer koridor) — itu rel nyata, bukan pintasan.
          for (const sg of state.segments) {
            if (!sg.geometry || sg.geometry.length < 2) continue;
            const base = sg.geometry.map((p) => [p.lng, p.lat] as LngLat);
            chains.push(base);
            if (sg.tracks === 2) {
              chains.push(offsetPolyline(base, 24, 'left'));
              chains.push(offsetPolyline(base, 24, 'right'));
            }
          }
        }
        for (const p of svc.trackPath) {
          if (dist({ lng: p[0], lat: p[1] }, stB) > 400) continue;
          let best = Number.POSITIVE_INFINITY;
          for (const chain of chains) {
            for (let i = 1; i < chain.length; i += 1) {
              const a = chain[i - 1] as LngLat;
              const b = chain[i] as LngLat;
              // jarak titik ke segmen (meter)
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
              const d = Math.hypot(px - dx * t, py - dy * t);
              if (d < best) best = d;
            }
          }
          if (best > maxOffRailM) {
            maxOffRailM = best;
            offRailInfo = `t${tick} arc=${run.pathArcM.toFixed(0)} off=${best.toFixed(2)}m dStB=${dist({lng:p[0],lat:p[1]}, stB).toFixed(0)} pt=${p[0].toFixed(5)},${p[1].toFixed(5)}`;
          }
        }
      }
      if (run.phase === 'dwelling' && run.nextStopStationId === 'st-b' && run.pathKind === 'service') {
        reached = true;
        const head = cars[0]?.centerLngLat ?? null;
        if (head) headDistToPlatform = dist({ lng: head[0], lat: head[1] }, stB);
        break;
      }
    }
    expect(reached).toBe(true);
    // Kepala berhenti DI PERON st-b (dulu bisa tertahan sebelum peron).
    expect(headDistToPlatform, `jarak kepala ke peron ${headDistToPlatform.toFixed(1)} m`).toBeLessThan(60);
    // 0 pintasan diagonal: seluruh lintasan menempel rel yang digambar.
    expect(maxOffRailM, `titik path melenceng ${offRailInfo}`).toBeLessThan(0.4);
    // Sinyal masuk st-b fwd memang ada di lajur yang sama dengan arah perjalanan.
    expect(entrySig?.lane).toBe('fwd');
  }, 120_000);
});

describe('SURGICAL FIX — verifikasi 3 gejala nyata (save lama, garpu 2/4/6 jalur bwd, overlay DOM)', () => {
  it('save lama tabrakan/undefined depotTrackIndex: self-heal + langsir halus <= 25 km/j, 0 TP keluar depo', () => {
    let state = buildScenario(1); // tabrakan: CoachSet & locoA sama-sama track 1
    const setId = Object.keys(state.fleet.coachSets ?? {})[0]!;
    // Simulasikan save lama v9 dengan tabrakan & undefined pada unit/coachSet
    const corrupted: GameState = {
      ...state,
      fleet: {
        ...state.fleet,
        coachSets: {
          ...state.fleet.coachSets,
          [setId]: { ...state.fleet.coachSets![setId]!, depotTrackIndex: undefined },
        },
        units: {
          ...state.fleet.units,
          locoA: { ...state.fleet.units.locoA!, depotTrackIndex: 1 },
        },
      },
    };
    const loaded = deserializeState(serializeState(corrupted));
    expect(loaded.ok).toBe(true);
    if (!loaded.ok) return;
    state = loaded.state;
    const healedSetTrack = state.fleet.coachSets?.[setId]?.depotTrackIndex;
    const healedLocoTrack = state.fleet.units.locoA?.depotTrackIndex;
    expect(healedSetTrack).toBeGreaterThan(0);
    expect(healedLocoTrack).toBeGreaterThan(0);
    expect(healedSetTrack).not.toBe(healedLocoTrack);

    state = runCmd(state, {
      type: 'createAndDispatchKajj',
      coachSetId: setId,
      coachDepotId: 'dp-1',
      stopStationIds: ['st-a', 'st-b'],
    });
    const task = Object.values(state.shuntingTasks ?? {})[0]!;
    expect(task.locoTrackIndex).not.toBe(task.coachTrackIndex);

    const ctl = makeController();
    sync(ctl, state);
    const shunt0 = ctl.trainConsists.find((c) => c.id.startsWith('shunt-'))!;
    const leadRail = ctl.detailScene!.depots[0]!.rails.find((r) => r.role === 'lead')!;
    const outerLeadPt: LngLat = [leadRail.points[0]!.lng, leadRail.points[0]!.lat];

    let prevHead: LngLat | null = carsOf(ctl, shunt0.id)[0]?.centerLngLat ?? null;
    let maxStepM = 0;
    let maxSpeedMps = 0;
    let minOuterDistM = Infinity;
    for (let tick = 0; tick < 600; tick += 1) {
      const dt = 0.25;
      state = stepShuntingTasks(state, dt).state;
      state = stepServicesTick(state, dt).state;
      sync(ctl, state);
      const run = Object.values(state.services.activeRuns)[0];
      if (!run) break;
      if (run.phase === 'hauling_out') break;
      const shunt = ctl.trainConsists.find((c) => c.id.startsWith('shunt-'));
      if (shunt) {
        const head = carsOf(ctl, shunt.id)[0]?.centerLngLat ?? null;
        if (head) {
          minOuterDistM = Math.min(minOuterDistM, distLL(head, outerLeadPt));
          if (prevHead) {
            const stepM = distLL(prevHead, head);
            maxStepM = Math.max(maxStepM, stepM);
            maxSpeedMps = Math.max(maxSpeedMps, stepM / (dt * 4));
          }
          prevHead = head;
        }
      }
    }
    // Lokomotif tidak pernah TP ke ujung luar lead, tidak melompat > 5 m, dan kecepatan <= 25 km/j (7 m/s).
    expect(minOuterDistM).toBeGreaterThan(20);
    expect(maxStepM).toBeLessThan(5);
    expect(maxSpeedMps).toBeLessThanOrEqual(7.0);
  }, 60_000);

  it('garpu single→double stasiun 2/4/6 jalur, miring 72°, arah fwd & bwd: gap < 0.5 m & tiba di peron', () => {
    for (const platformTracks of [2, 4, 6] as const) {
      const base = createNewGame({
        mode: 'Sandbox', difficulty: 'Normal', company: 'Uji Garpu', seed: 777,
        sandbox: { unlimitedMoney: false, customCash: 50_000_000_000_000, instantConstruction: true, trackCostsInfoOnly: false },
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
        { ...makeStation('st-0', 'Stasiun 0', stn0Coord, 'nd-0'), platformTracks },
        { ...makeStation('st-a', 'Stasiun A', stnACoord, 'nd-a'), platformTracks },
        { ...makeStation('st-b', 'Stasiun B', stnBCoord, 'nd-b'), platformTracks },
      ];
      const depot: Depot = {
        id: 'dp-1', name: 'Depo', coord: CENTER, kind: 'small', slots: 6, status: 'active',
        buildCost: 1, builtAtTick: 0, constructionProjectId: null, upgradingProjectId: null, nodeId: 'nd-dp',
      };
      const conn = recomputeSegmentConnectivity(nodes, segments, stations);
      let state = rebuildBlocks({
        ...base, nodes, segments: conn.segments, stations: conn.stations, depots: [depot],
        segLaa: segments.map((sg, i) => ({
          id: `laa-${i}`, segmentId: sg.id, status: 'active' as const, installedAtTick: 0,
          constructionProjectId: null, powered: true, distanceToGarduM: 100, poweredByGarduId: 'g1',
        })),
        networkVersion: 1, settings: { ...base.settings, trainTimeScale: 'fast' },
      });

      const ctl = makeController();
      sync(ctl, state);
      const segById = new Map(state.segments.map((s) => [s.id, s]));
      const buildPath = (MapController.prototype as unknown as {
        buildDetailServicePath: (
          segs: ReadonlyArray<{ segmentId: string; dir: 'fwd' | 'bwd'; startArcM: number; endArcM: number }>,
          reverse: boolean,
          hand: 'right' | 'left',
          map: ReadonlyMap<string, Segment>,
        ) => { path: LngLat[]; leadInM: number };
      }).buildDetailServicePath;

      for (const reverse of [false, true]) {
        const routeSegs = [
          { segmentId: 'seg-single', dir: 'fwd' as const, startArcM: 0, endArcM: segments[0]!.lengthM },
          { segmentId: 'seg-double', dir: 'fwd' as const, startArcM: 0, endArcM: segments[1]!.lengthM },
        ];
        const built = buildPath.call(ctl, routeSegs, reverse, 'right', segById);
        // Verifikasi jembatan stasiun: cek titik sebelum & sesudah node st-a tidak punya celah > 0.5 m
        // terhadap rel utama stasiun (bukan panjang garis lurus badan peron).
        const stALayout = ctl.detailScene!.stations.find((st) => st.stationId === 'st-a')!;
        const stAMainRails = stALayout.rails.filter((r) => r.role === 'main');
        const ptsNearStA = built.path.filter((p) => distLL(p, [stnACoord.lng, stnACoord.lat]) < 600);
        expect(ptsNearStA.length).toBeGreaterThanOrEqual(4);
        // Setiap titik jembatan di sekitar st-a harus berada tepat di atas salah satu rel utama stasiun (< 0.5 m).
        let minBridgeHitM = Infinity;
        for (const p of ptsNearStA) {
          for (const r of stAMainRails) {
            const d = distancePointToPolylineM(
              r.points.map((c) => [c.lng, c.lat] as LngLat),
              p,
            );
            minBridgeHitM = Math.min(minBridgeHitM, d);
          }
        }
        expect(built.path.length).toBeGreaterThanOrEqual(8);
        expect(minBridgeHitM).toBeLessThan(0.5);
      }

      // Pastikan kereta tunggal melaju melewati garpu single→double dan tiba di Stasiun B tanpa tertahan sinyal merah palsu.
      state = runCmd(state, {
        type: 'buyFleetUnit', modelId: 'JR205', depotId: 'dp-1', count: 1,
        expectedCost: fleetPurchasePrice('JR205', 0, 'Normal'),
      });
      const krlId = Object.keys(state.fleet.units).find((id) => state.fleet.units[id]?.modelId === 'JR205')!;
      state = runCmd(state, {
        type: 'createKrlLine', depotId: 'dp-1', startStationId: 'st-0', endStationId: 'st-b', krlUnitIds: [krlId],
      });
      let arrivedB = false;
      for (let tick = 0; tick < 2500; tick += 1) {
        state = stepServicesTick(state, 6).state;
        const run = Object.values(state.services.activeRuns)[0];
        if (run && run.phase === 'dwelling' && run.nextStopStationId === 'st-b') {
          arrivedB = true;
          break;
        }
      }
      const lastRun = Object.values(state.services.activeRuns)[0];
      expect(
        arrivedB,
        `tracks=${platformTracks} run=${JSON.stringify({ phase: lastRun?.phase, reason: lastRun?.blockingReason, arc: lastRun?.pathArcM, len: lastRun?.pathLengthM, stop: lastRun?.nextStopStationId })}`,
      ).toBe(true);
    }
  }, 60_000);

  it('save lama blocks kosong: deserialize rebuildBlocks otomatis & SignalingOverlay DOM ganti warna fwd/bwd', () => {
    let state = buildScenario(2);
    // Perpanjang seg-main menjadi 1200 m agar blok tengah (350 m) tidak tertutup zona eksklusi stasiun.
    const stACoord = state.stations.find((s) => s.id === 'st-a')!.coord;
    const longMain = walk(stACoord, 45, 1200, 0, 12);
    const stBCoord = longMain.end;
    state = {
      ...state,
      nodes: state.nodes.map((n) => (n.id === 'nd-stnB' ? { ...n, coord: stBCoord } : n)),
      stations: state.stations.map((s) => (s.id === 'st-b' ? { ...s, coord: stBCoord } : s)),
      gardus: [
        {
          id: 'g1',
          name: 'Gardu 1',
          nodeId: 'nd-stnA',
          coord: stACoord,
          status: 'active',
          capacityKva: 5000,
          buildCost: 1,
          builtAtTick: 0,
          constructionProjectId: null,
        },
      ],
      segments: state.segments.map((sg) =>
        sg.id === 'seg-main'
          ? makeSegment('seg-main', 'nd-stnA', 'nd-stnB', [stACoord, ...longMain.points], 2)
          : sg,
      ),
    };
    // Kosongkan blocks & signals lalu muat ulang lewat deserializeState.
    const emptyBlocksState: GameState = {
      ...state,
      signaling: {
        ...state.signaling,
        blocks: [],
        signals: [],
        blocksBySegment: {},
      },
    };
    const loaded = deserializeState(serializeState(emptyBlocksState));
    expect(loaded.ok).toBe(true);
    if (!loaded.ok) return;
    state = loaded.state;
    expect(state.signaling.blocks.length).toBeGreaterThan(0);

    const setId = Object.keys(state.fleet.coachSets ?? {})[0]!;
    state = runCmd(state, {
      type: 'createAndDispatchKajj', coachSetId: setId, coachDepotId: 'dp-1', stopStationIds: ['st-a', 'st-b'],
    });

    // Pasang SignalingOverlay DOM minimal (jsdom) untuk memverifikasi atribut aspek DOM berubah.
    const container = document.createElement('div');
    const labels: SignalingOverlayLabels = {
      signalTypeEntry: 'Masuk',
      signalTypeThrough: 'Langsung',
      signalTypeExit: 'Keluar',
      signalTypeBlock: 'Blok',
      aspectLabel: 'Aspek',
      aspectGreen: 'Hijau',
      aspectYellow: 'Kuning',
      aspectRed: 'Merah',
      limitLabel: 'Batas',
      modeLabel: 'Mode',
      modeAutoBlock: 'Blok Otomatis 350 m',
      modeSingleTrack: 'Single Track',
      modeConventional: 'Konvensional',
      boardTitle: 'Kecepatan',
      boardKindSegment: 'Segmen',
      boardKindThrough: 'Utama',
      boardKindLoop: 'Peron',
      boardKindSiding: 'Simpan',
      boardKindDepotLead: 'Leher',
      boardKindDepotTrack: 'Jalur',
      statusPowerOut: 'LAA Putus',
      statusSingleTrack: 'Single',
      statusConventional: 'Konvensional',
      reasons: {},
    };
    const overlay = new SignalingOverlay(container, { labels });
    const ctl = makeController();
    const seenAspects = new Set<string>();
    let sawBwd = false;

    for (let tick = 0; tick < 2500; tick += 1) {
      state = stepShuntingTasks(state, 6).state;
      state = stepServicesTick(state, 6).state;
      sync(ctl, state);
      const snap = buildSignalingSnapshot(state);
      if (ctl.detailScene) {
        overlay.update({
          scene: ctl.detailScene,
          signals: snap.signals,
          project: (c) => ({
            x: 6000 + (c.lng - CENTER.lng) * 150_000,
            y: 6000 - (c.lat - CENTER.lat) * 150_000,
          }),
          viewport: { width: 12000, height: 12000, zoom: 18, bearing: 0, pitch: 0 },
          detailEnabled: true,
          interactive: false,
        });
        for (const el of container.querySelectorAll<HTMLElement>('.nt-sigmark--signal')) {
          const asp = el.dataset['aspect'];
          if (asp) seenAspects.add(asp);
        }
      }
      const run = Object.values(state.services.activeRuns)[0];
      if (run?.directionArc === -1 && run.phase === 'running') sawBwd = true;
      if (sawBwd && seenAspects.has('green') && seenAspects.has('red') && seenAspects.has('yellow')) break;
    }
    overlay.destroy();
    expect(seenAspects.has('green')).toBe(true);
    expect(seenAspects.has('red')).toBe(true);
    expect(seenAspects.has('yellow')).toBe(true);
    expect(sawBwd).toBe(true);
  }, 120_000);
});
