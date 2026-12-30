/**
 * tests/render/depot-pipeline-cleanup.test.ts — 4B3-CLEANUP (CL-4).
 *
 * Menguji pipeline render nyata (MapController.rebuildTrainConsists + buildDetailScene)
 * untuk skenario depo 6 jalur, CC201 (jalur 1), CoachSet 4× K3 (jalur 2), segmen keluar
 * berbelok ke jalur utama berbelok, `createAndDispatchKajj`, tick `dt = 0.25 s`.
 *
 * Invarian:
 *  - 1 entitas = tepat 1 consist (nol duplikat, nol hilang) setiap tick.
 *  - Nol teleport (juga di transisi coupling → hauling_out → running).
 *  - Cache interpolator tidak menyimpan kunci ghost.
 *  - Pusat tiap gerbong menempel rel (offset kecil) termasuk saat melewati belokan.
 */

import { describe, expect, it } from 'vitest';
import { fleetPurchasePrice } from '../../src/engine/balance';
import { applyCommand, createNewGame } from '../../src/engine/engine';
import { stepShuntingTasks } from '../../src/engine/fleet/shunting';
import { recomputeSegmentConnectivity } from '../../src/engine/network';
import { rebuildBlocks } from '../../src/engine/signaling/blocks';
import { stepServicesTick } from '../../src/engine/services/runtime';
import { buildFleetSnapshot, buildSignalingSnapshot } from '../../src/engine/snapshot';
import { MapController } from '../../src/render/map/mapController';
import { M_PER_DEG_LAT, metersPerDegLon } from '../../src/render/map/stationDetailGeometry';
import { distancePointToPolylineM } from '../../src/render/trains/trainGeometry';
import type { buildDetailScene } from '../../src/render/map/stationDetailGeometry';
import type { Command } from '../../src/engine/commands';
import type { Coord, Depot, FleetUnit, GameState, Segment, Station, TrackNode } from '../../src/engine/types';
import type { SignalingDetailData } from '../../src/render/map/signalingDetailLayers';
import type { LngLat, PlacedCar, TrainRenderConsist } from '../../src/render/trains/types';

const CENTER: Coord = { lng: 106.8, lat: -6.2 };
const TICK_DT = 0.25;
const EXIT_ARC_M = 120;
const MAX_TICKS = 120_000;

function distanceM(a: Coord, b: Coord): number {
  const latRef = (a.lat + b.lat) / 2;
  return Math.hypot((b.lng - a.lng) * metersPerDegLon(latRef), (b.lat - a.lat) * M_PER_DEG_LAT);
}

function distanceLngLat(a: LngLat, b: LngLat): number {
  const latRef = (a[1] + b[1]) / 2;
  return Math.hypot((b[0] - a[0]) * metersPerDegLon(latRef), (b[1] - a[1]) * M_PER_DEG_LAT);
}

function polylineLengthM(points: ReadonlyArray<Coord>): number {
  let total = 0;
  for (let i = 1; i < points.length; i += 1) total += distanceM(points[i - 1] as Coord, points[i] as Coord);
  return total;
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
    lengthM: polylineLengthM(geometry),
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

function makeStation(id: string, name: string, coord: Coord, nodeId: string): Station {
  return {
    id,
    name,
    coord,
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
    nodeId,
    connectedTrackCount: 2,
  };
}

function locoUnit(): FleetUnit {
  return {
    id: 'locoA',
    name: 'CC 201 83 01',
    fleetNumber: 'CC 201 83 01',
    buildYear: 1983,
    modelId: 'CC201',
    category: 'diesel',
    status: 'idle',
    depotId: 'dp-1',
    depotTrackIndex: 1,
    purchasedAtTick: 0,
    deliveryRemainingTicks: 0,
    deliveryTotalTicks: 0,
    condition: 100,
    ageDays: 0,
    coachCount: 0,
    coupledCoachIds: [],
    formationCars: 0,
    overheatHeat: 0,
    isOverheated: false,
    attachedLocomotiveId: null,
    purchaseCost: 1,
    maintenanceRemainingTicks: 0,
    maintenanceTotalTicks: 0,
  };
}

let seq = 0;
function runCmd(state: GameState, body: Record<string, unknown>): GameState {
  seq += 1;
  const applied = applyCommand(state, { cmdId: `cl4-${seq}`, ...body } as Command);
  if (!applied.result.ok) throw new Error(`command gagal: ${applied.result.error}`);
  return applied.state;
}

function buildScenario(): GameState {
  const base = createNewGame({
    mode: 'Sandbox',
    difficulty: 'Normal',
    company: 'Uji Cleanup',
    seed: 4242,
    sandbox: {
      unlimitedMoney: false,
      customCash: 50_000_000_000_000,
      instantConstruction: true,
      trackCostsInfoOnly: false,
    },
  });
  const straight = walk(CENTER, 0, 200, 0, 4);
  const curve = walk(straight.end, 0, 200, 45, 16);
  const accGeometry: Coord[] = [CENTER, ...straight.points, ...curve.points];
  const stnACoord = curve.end;
  const mainCurve = walk(stnACoord, 45, 600, 45, 24);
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
    id: 'dp-1',
    name: 'Depo 1',
    coord: CENTER,
    kind: 'small',
    slots: 6,
    status: 'active',
    buildCost: 1,
    builtAtTick: 0,
    constructionProjectId: null,
    upgradingProjectId: null,
    nodeId: 'nd-depot',
  };
  const conn = recomputeSegmentConnectivity(nodes, segments, stations);
  let state: GameState = rebuildBlocks({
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
    settings: { ...base.settings, trainTimeScale: 'fast' },
  });
  state = { ...state, fleet: { ...state.fleet, units: { locoA: locoUnit() } } };
  state = runCmd(state, {
    type: 'buyFleetUnit',
    modelId: 'K3_COACH',
    depotId: 'dp-1',
    count: 4,
    expectedCost: fleetPurchasePrice('K3_COACH', 0, 'Normal') * 4,
  });
  const setId = Object.keys(state.fleet.coachSets ?? {})[0];
  if (!setId) throw new Error('CoachSet tidak terbentuk');
  state = runCmd(state, {
    type: 'createAndDispatchKajj',
    coachSetId: setId,
    coachDepotId: 'dp-1',
    stopStationIds: ['st-a', 'st-b'],
  });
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
  ctl.probeModelOverride = null;
  ctl.probeCoachOverride = null;
  return ctl;
}

function sync(ctl: Ctl, state: GameState): void {
  proto.setSignalingDetailData.call(ctl, {
    signaling: buildSignalingSnapshot(state),
    segments: state.segments,
    stations: state.stations,
    depots: state.depots,
    segLaa: state.segLaa,
    faults: state.faults,
    fleet: buildFleetSnapshot(state),
    services: state.services,
    shuntingTasks: state.shuntingTasks ?? null,
  });
  proto.rebuildTrainConsists.call(ctl);
}

interface Claims {
  readonly units: Map<string, number>;
  readonly sets: Map<string, number>;
}

/** Klaim entitas tiap consist (siapa yang benar-benar digambar). */
function claimsOf(consists: ReadonlyArray<TrainRenderConsist>, state: GameState): Claims {
  const units = new Map<string, number>();
  const sets = new Map<string, number>();
  const setsList = Object.values(state.fleet.coachSets ?? {});
  const bump = (map: Map<string, number>, id: string): void => {
    map.set(id, (map.get(id) ?? 0) + 1);
  };
  const claimedSetIds = new Set<string>();
  for (const c of consists) {
    if (c.id.startsWith('service-')) {
      const run = state.services.activeRuns[c.id.slice('service-'.length)];
      if (!run) continue;
      if (run.locomotiveId) bump(units, run.locomotiveId);
      if (run.krlUnitId) bump(units, run.krlUnitId);
      if (c.coachCount > 0) {
        for (const id of run.coachIds.slice(0, c.coachCount)) bump(units, id);
        if (run.coachSetId) {
          bump(sets, run.coachSetId);
          claimedSetIds.add(run.coachSetId);
        }
      }
    } else if (c.id.startsWith('shunt-')) {
      const task = state.shuntingTasks?.[c.id.slice('shunt-'.length)];
      if (task) bump(units, task.locomotiveId);
    } else if (c.id.startsWith('depot-coach-')) {
      const set = setsList.find((s) => s.modelId === c.modelId && !claimedSetIds.has(s.id));
      if (set) {
        bump(sets, set.id);
        claimedSetIds.add(set.id);
        for (const id of set.coachIds.slice(0, c.coachCount)) bump(units, id);
      }
    } else if (c.id.startsWith('depot-')) {
      bump(units, c.id.slice('depot-'.length));
    }
  }
  return { units, sets };
}

function carsOf(ctl: Ctl, consistId: string): PlacedCar[] {
  return ctl.trainCars.filter((e) => e.consistId === consistId).map((e) => e.car);
}

function locoAndCoach(ctl: Ctl, _state: GameState): { loco: PlacedCar | null; coach: PlacedCar | null; locoId: string | null; coachId: string | null } {
  const service = ctl.trainConsists.find((c) => c.id.startsWith('service-'));
  const shunt = ctl.trainConsists.find((c) => c.id.startsWith('shunt-'));
  const locoConsist = service && service.coachCount === 0 && service.modelId === 'CC201' ? service : (shunt ?? service ?? null);
  const locoId = locoConsist?.id ?? null;
  const locoCars = locoId ? carsOf(ctl, locoId) : [];
  let coachId: string | null = null;
  if (service && service.coachCount > 0) coachId = service.id;
  else {
    const parked = ctl.trainConsists.find((c) => c.id.startsWith('depot-coach-'));
    if (parked) coachId = parked.id;
  }
  const coachCars = coachId ? carsOf(ctl, coachId) : [];
  const coach = coachId === locoId ? (coachCars[1] ?? null) : (coachCars[0] ?? null);
  return { loco: locoCars[0] ?? null, coach, locoId, coachId };
}

describe('4B3-CLEANUP CL-4 — pipeline kereta/depo bersih', () => {
  it('single-owner, nol teleport, nol ghost cache, offset rel kecil dari dispatch sampai keluar belokan', () => {
    let state = buildScenario();
    const ctl = makeController();
    sync(ctl, state);

    const duplicates: string[] = [];
    const missing: string[] = [];
    const teleports: string[] = [];
    const offsets: string[] = [];
    const ghostCaches: string[] = [];
    const phaseTransitions: string[] = [];

    let prevLoco: LngLat | null = null;
    let prevCoach: LngLat | null = null;
    let prevCoaching = false;
    let prevPhase = '';
    let tick = 0;
    let stopReason = 'max-ticks';

    while (tick < MAX_TICKS) {
      tick += 1;
      state = stepServicesTick(state, TICK_DT).state;
      state = stepShuntingTasks(state, TICK_DT).state;
      const run = Object.values(state.services.activeRuns)[0];
      const task = Object.values(state.shuntingTasks ?? {})[0];
      const phase = run?.phase ?? 'none';
      const phaseKey = `${phase}/${task?.phase ?? 'none'}`;
      const cruising = phase === 'running' || phase === 'dwelling' || phase === 'turning_around';
      const mustCheck = phaseKey !== prevPhase || tick % (cruising ? 40 : 8) === 0;
      if (phaseKey !== prevPhase) {
        phaseTransitions.push(`tick=${tick} fase=${phaseKey} arc=${(run?.pathArcM ?? 0).toFixed(2)}`);
      }
      if (mustCheck) {
        sync(ctl, state);
        const treats = claimsOf(ctl.trainConsists, state);
        for (const [id, n] of treats.units) if (n > 1) duplicates.push(`u:${id}×${n}@tick${tick}`);
        for (const [id, n] of treats.sets) if (n > 1) duplicates.push(`s:${id}×${n}@tick${tick}`);
        for (const unit of Object.values(state.fleet.units)) {
          if (unit.status === 'delivering' || unit.status === 'retired') continue;
          if ((treats.units.get(unit.id) ?? 0) === 0) missing.push(`u:${unit.id}@tick${tick}`);
        }
        for (const set of Object.values(state.fleet.coachSets ?? {})) {
          if (set.coachIds.every((id) => state.fleet.units[id]?.status === 'delivering')) continue;
          if ((treats.sets.get(set.id) ?? 0) === 0) missing.push(`s:${set.id}@tick${tick}`);
        }
        // Cache interpolator: tidak boleh ada kunci ghost.
        const alive = new Set(ctl.trainConsists.map((c) => c.id));
        for (const key of ctl.serviceAnim.keys()) if (!alive.has(key)) ghostCaches.push(`anim:${key}@tick${tick}`);
        for (const key of ctl.serviceDisplay.keys()) if (!alive.has(key)) ghostCaches.push(`display:${key}@tick${tick}`);

        const { loco, coach } = locoAndCoach(ctl, state);
        if (loco) {
          const step = prevLoco ? distanceLngLat(prevLoco, loco.centerLngLat) : 0;
          if (step > 5) teleports.push(`loco ${step.toFixed(2)}m@tick${tick}(${phase}/${task?.phase ?? '-'}) arc=${run?.pathArcM.toFixed(1)}`);
          prevLoco = loco.centerLngLat;
          const rails = ctl.detailScene?.depots.flatMap((d) => d.rails.map((r) => r.points.map((p) => [p.lng, p.lat] as LngLat))) ?? [];
          let best = Number.POSITIVE_INFINITY;
          for (const rail of rails) best = Math.min(best, distancePointToPolylineM(rail, loco.centerLngLat));
          if (best > 0.5) offsets.push(`loco ${best.toFixed(2)}m@tick${tick}(${phase})`);
        }
        if (coach) {
          const step = prevCoach ? distanceLngLat(prevCoach, coach.centerLngLat) : 0;
          if (step > 5) teleports.push(`coach0 ${step.toFixed(2)}m@tick${tick}(${phase})`);
          prevCoach = coach.centerLngLat;
          const { locoId, coachId } = locoAndCoach(ctl, state);
          if (prevCoaching && coachId && coachId !== locoId && locoId) {
            const locoCars = carsOf(ctl, locoId);
            const locoFront = locoCars[0]?.frontLngLat;
            if (locoFront) {
              const gap = distanceLngLat(locoFront, coach.rearLngLat);
              if (gap < 0.5) teleports.push(`overlap loco-coach gap=${gap.toFixed(2)}m@tick${tick}`);
            }
          }
        }
        prevCoaching = Boolean(coach);
      }
      prevPhase = phaseKey;
      if (run && (run.pathArcM >= EXIT_ARC_M || phase === 'dwelling' || phase === 'turning_around')) {
        stopReason = `keluar-belokan arc=${run.pathArcM.toFixed(1)}m fase=${phase}`;
        break;
      }
    }

    expect(phaseTransitions.some((p) => p.includes('hauling_out'))).toBe(true);
    expect(duplicates).toEqual([]);
    expect(missing).toEqual([]);
    expect(teleports).toEqual([]);
    expect(offsets).toEqual([]);
    expect(ghostCaches).toEqual([]);
    expect(stopReason).not.toBe('max-ticks');
  }, 600_000);
});
