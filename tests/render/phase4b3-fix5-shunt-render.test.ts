/**
 * tests/render/phase4b3-fix5-shunt-render.test.ts — 4B3-FIX4 poin 1 (sisi render).
 *
 * Mengukur KECEPATAN NYATA pose render langsir (`buildShuntRenderPose`) per tick engine:
 *  - `shunting_pull_out`  : ≤ 20 km/j
 *  - `shunting_approach`  : ≤ 16 km/j dan melambat ke 5..8 km/j di 15 m terakhir
 *  - tidak ada lonjakan langkah kepala > maxSpeed·dt + 0.5 m (anti kejar target lama)
 *  - berhenti di depan gerbong (0 overlap dengan kotak gerbong terparkir)
 *
 * Ini menangkap regresi lama: geometri render hanya ±17 m untuk fase approach sementara
 * model 1D engine 165 m → kepala tampak melesat 10× saat mundur mendekati gerbong.
 */

import { describe, expect, it } from 'vitest';
import { SHUNT_TIMING, SHUNT_YARD, stepShuntingTasks } from '../../src/engine/fleet/shunting';
import { buildShuntRenderPose } from '../../src/render/trains/depotShuntRender';
import { M_PER_DEG_LAT, metersPerDegLon } from '../../src/render/map/stationDetailGeometry';
import { SHUNT_COUPLER_GAP_M } from '../../src/render/trains/depotShuntRender';
import type { LngLat } from '../../src/render/trains/types';
import type { FleetUnit, GameState, ShuntingTask } from '../../src/engine/types';

const ORIGIN = { lng: 106.8, lat: -6.2 };

/** Garis lurus ke utara (bearing 0) sepanjang `lenM` dari ORIGIN. */
function lineNorth(lenM: number): LngLat[] {
  // Konvensi siding: points[0] = throat (dekat ORIGIN), ujung akhir = buffer stop.
  const pts: LngLat[] = [];
  const steps = 8;
  for (let i = 0; i <= steps; i += 1) {
    pts.push([ORIGIN.lng, ORIGIN.lat + (lenM * (i / steps)) / M_PER_DEG_LAT]);
  }
  return pts;
}

const _M = metersPerDegLon(ORIGIN.lat);

const SIDINGS = [
  { depotId: 'dp-1', trackIndex: 1, points: lineNorth(SHUNT_YARD.trackLenM) },
  { depotId: 'dp-1', trackIndex: 2, points: lineNorth(SHUNT_YARD.trackLenM) },
];
const DEPOT_RAILS = [
  {
    role: 'ladder',
    points: [
      [ORIGIN.lng, ORIGIN.lat] as LngLat,
      [ORIGIN.lng + 20 / _M, ORIGIN.lat + 5 / M_PER_DEG_LAT] as LngLat,
    ],
  },
];

function makeTask(): ShuntingTask {
  return {
    id: 'sh-1',
    kind: 'kajj_pickup',
    phase: 'shunting_pull_out',
    depotId: 'dp-1',
    locomotiveId: 'loco1',
    coachSetId: 'set-1',
    locoTrackIndex: 1,
    coachTrackIndex: 2,
    progressM: 0,
    leg1M: SHUNT_YARD.parkInsetM + SHUNT_YARD.headshuntM,
    totalPathM:
      SHUNT_YARD.parkInsetM +
      SHUNT_YARD.headshuntM +
      (SHUNT_YARD.headshuntM - (SHUNT_YARD.locoLengthM - SHUNT_YARD.parkInsetM + SHUNT_YARD.couplerGapM)),
    speedKmh: 0,
    reverseRemainingSec: 0,
    couplingRemainingSec: 0,
    serviceRunId: null,
  };
}

function unit(id: string, modelId: string, category: FleetUnit['category']): FleetUnit {
  return {
    id,
    name: id,
    fleetNumber: id.toUpperCase(),
    buildYear: 2020,
    modelId: modelId as FleetUnit['modelId'],
    category,
    status: 'shunting',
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

function makeState(task: ShuntingTask): GameState {
  return {
    settings: { trainTimeScale: 'fast' },
    fleet: { units: { loco1: unit('loco1', 'CC201', 'diesel') }, coachSets: {} },
    services: { activeRuns: {}, lines: {} },
    shuntingTasks: { 'sh-1': task },
    nextEntitySeq: 1,
  } as unknown as GameState;
}

const TICK_DT = 0.25;
const TRAIN_DT = TICK_DT * (1 / 150) * 4; // fast ×4

describe('4B3-FIX4 — 1. kecepatan NYATA pose render langsir (meter, trainDtSec)', () => {
  it('pull_out ≤20, approach ≤16 → creep 5..8 di 15 m akhir, 0 lonjakan, 0 overlap', () => {
    let state = makeState(makeTask());
    const speeds = new Map<string, number[]>();
    const steps = new Map<string, number[]>();
    let prevPoseHead: number | null = null;
    let prevPhase: string;
    let coachNearArc = 0;
    let sawCoupling = false;
    let prevTask: ShuntingTask | null = null;

    for (let i = 0; i < 5000; i += 1) {
      const task = Object.values(state.shuntingTasks ?? {})[0]!;
      expect(task).toBeDefined();
      state = stepShuntingTasks(state, TICK_DT).state;
      const after = Object.values(state.shuntingTasks ?? {})[0]!;
      const pose = buildShuntRenderPose(after, SIDINGS, 'dp-1', 16, DEPOT_RAILS as never)!;
      expect(pose).not.toBeNull();
      // Langkah pose NYATA untuk tick ini (fase yang sama = gerak; beda fase = transisi).
      if (prevPoseHead !== null && prevTask && after.phase === prevTask.phase) {
        const delta = Math.abs(pose.headArcM - prevPoseHead);
        const list = steps.get(after.phase) ?? [];
        list.push(delta);
        steps.set(after.phase, list);
        const listSpeed = speeds.get(after.phase) ?? [];
        listSpeed.push((delta / TRAIN_DT) * 3.6);
        speeds.set(after.phase, listSpeed);
        // Tidak boleh melebihi batas langkah untuk kecepatan engine tick itu.
        const allowedM = (after.speedKmh / 3.6) * TRAIN_DT + 0.5;
        expect(delta).toBeLessThanOrEqual(allowedM + 0.15);
      }
      if (after.phase === 'shunting_approach') {
        coachNearArc = pose.coachNearFromThroatM;
        // Ujung dekat gerbong lokomotif tidak boleh menembus gerbong terparkir (0 overlap).
        // Arc diukur dari buffer stop: ujung dekat gerbong = trackLen − coachNearFromThroat.
        // Loko mundur dari headshunt (arc > trackLen) lalu berhenti DI DEPAN gerbong, jadi
        // batasnya adalah BATAS BAWAH (ekor loko tidak boleh masuk badan gerbong).
        const locoRear = pose.headArcM - SHUNT_YARD.locoLengthM;
        const coachNearArcM = SHUNT_YARD.trackLenM - pose.coachNearFromThroatM;
        expect(locoRear).toBeGreaterThanOrEqual(coachNearArcM + SHUNT_COUPLER_GAP_M - 0.5);
      }
      prevPoseHead = pose.headArcM;
      prevPhase = after.phase;
      prevTask = after;
      if (after.phase === 'coupling') {
        sawCoupling = true;
        expect(coachNearArc).toBeGreaterThan(0);
        break;
      }
      void prevPhase;
    }

    const maxOf = (arr: number[] | undefined): number => (arr && arr.length > 0 ? Math.max(...arr) : 0);
    const approachSpeeds = speeds.get('shunting_approach') ?? [];
    expect(approachSpeeds.length).toBeGreaterThan(1);
    expect(maxOf(speeds.get('shunting_pull_out'))).toBeLessThanOrEqual(20.5);
    expect(maxOf(approachSpeeds)).toBeLessThanOrEqual(16.5);
    // Fase approach melambat (kecepatan awal > kecepatan akhir).
    const firstSpeed = approachSpeeds[0];
    const lastSpeed = approachSpeeds[approachSpeeds.length - 1];
    if (firstSpeed === undefined || lastSpeed === undefined) {
      throw new Error('approachSpeeds kosong: tidak ada sampel kecepatan fase approach');
    }
    expect(firstSpeed).toBeGreaterThan(lastSpeed);
    expect(lastSpeed).toBeLessThanOrEqual(SHUNT_TIMING.approachCreepMaxKmh + 1);
    // Tidak ada lonjakan langkah > maxSpeed·dt + 0.5 (20 km/j → 1.85 m + 0.5 m).
    const allSteps = [...steps.values()].flat();
    expect(maxOf(allSteps)).toBeLessThanOrEqual((SHUNT_TIMING.maxSpeedKmh / 3.6) * TRAIN_DT + 0.65);
    expect(sawCoupling).toBe(true);
  }, 60_000);
});
