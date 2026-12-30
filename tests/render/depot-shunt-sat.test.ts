/**
 * tests/render/depot-shunt-sat.test.ts — Tahap 4B3-FIX3.
 *
 * Uji geometri nyata output renderer (PlacedCar) memakai SAT poligon 2D:
 *  - lokomotif langsir tidak PERNAH menembus / beririsan dengan kotak gerbong terparkir;
 *  - celah tepi terdekat >= 0.5 m selama shunting_* & coupling;
 *  - transisi coupling → hauling_out tanpa loncatan posisi (nol teleport).
 */

import { describe, expect, it } from 'vitest';
import {
  buildDepotParkedConsists,
  DEPOT_PARK_INSET_M,
  sampleConsistOnPath,
  type DepotSidingRail,
} from '../../src/render/trains/trainGeometry';
import {
  buildHaulOutRenderPath,
  buildShuntRenderPose,
  type ShuntTaskLike,
} from '../../src/render/trains/depotShuntRender';
import { SHUNT_TIMING, SHUNT_YARD } from '../../src/engine/fleet/shunting';
import type { LngLat, PlacedCar } from '../../src/render/trains/types';

const M_LAT = 111_320;
const M_LON = M_LAT * Math.cos((-6.2 * Math.PI) / 180);

function toLocal(p: LngLat, origin: LngLat): { x: number; y: number } {
  return { x: (p[0] - origin[0]) * M_LON, y: (p[1] - origin[1]) * M_LAT };
}

/** 4 sudut kotak gerbong dalam meter lokal. */
function carCorners(car: PlacedCar, origin: LngLat): Array<{ x: number; y: number }> {
  const rear = toLocal(car.rearLngLat, origin);
  const front = toLocal(car.frontLngLat, origin);
  const dx = front.x - rear.x;
  const dy = front.y - rear.y;
  const len = Math.hypot(dx, dy) || 1;
  const ux = dx / len;
  const uy = dy / len;
  const nx = -uy;
  const ny = ux;
  const half = car.widthM / 2;
  return [
    { x: rear.x + nx * half, y: rear.y + ny * half },
    { x: front.x + nx * half, y: front.y + ny * half },
    { x: front.x - nx * half, y: front.y - ny * half },
    { x: rear.x - nx * half, y: rear.y - ny * half },
  ];
}

type Pt = { x: number; y: number };

/** SAT: apakah dua poligon konveks beririsan (satuan meter lokal). */
function polygonsOverlap(a: ReadonlyArray<Pt>, b: ReadonlyArray<Pt>): boolean {
  for (const poly of [a, b]) {
    for (let i = 0; i < poly.length; i += 1) {
      const p1 = poly[i] as Pt;
      const p2 = poly[(i + 1) % poly.length] as Pt;
      const axis = { x: -(p2.y - p1.y), y: p2.x - p1.x };
      const len = Math.hypot(axis.x, axis.y) || 1;
      const nx = axis.x / len;
      const ny = axis.y / len;
      let minA = Infinity;
      let maxA = -Infinity;
      let minB = Infinity;
      let maxB = -Infinity;
      for (const p of a) {
        const d = p.x * nx + p.y * ny;
        minA = Math.min(minA, d);
        maxA = Math.max(maxA, d);
      }
      for (const p of b) {
        const d = p.x * nx + p.y * ny;
        minB = Math.min(minB, d);
        maxB = Math.max(maxB, d);
      }
      if (maxA <= minB || maxB <= minA) return false;
    }
  }
  return true;
}

function segPointDist(p: Pt, a: Pt, b: Pt): number {
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const len2 = dx * dx + dy * dy;
  const t = len2 > 1e-9 ? Math.max(0, Math.min(1, ((p.x - a.x) * dx + (p.y - a.y) * dy) / len2)) : 0;
  return Math.hypot(p.x - (a.x + t * dx), p.y - (a.y + t * dy));
}

function polygonGap(a: ReadonlyArray<Pt>, b: ReadonlyArray<Pt>): number {
  let best = Infinity;
  for (let i = 0; i < a.length; i += 1) {
    const a0 = a[i] as Pt;
    const a1 = a[(i + 1) % a.length] as Pt;
    for (const pb of b) best = Math.min(best, segPointDist(pb, a0, a1));
  }
  for (let i = 0; i < b.length; i += 1) {
    const b0 = b[i] as Pt;
    const b1 = b[(i + 1) % b.length] as Pt;
    for (const pa of a) best = Math.min(best, segPointDist(pa, b0, b1));
  }
  return best;
}

function makeSidings(count: number, trackLenM: number): { sidings: DepotSidingRail[]; origin: LngLat } {
  const origin: LngLat = [106.8, -6.2];
  const railLenM = 150; // jalur simpan hijau aktual
  const sidings: DepotSidingRail[] = [];
  for (let i = 1; i <= count; i += 1) {
    const lng = origin[0] + ((i - 1) * 26) / M_LON;
    sidings.push({
      depotId: 'depA',
      trackIndex: i,
      points: [
        [lng, origin[1]], // throat
        [lng, origin[1] + railLenM / M_LAT], // buffer stop
      ],
    });
  }
  void trackLenM;
  return { sidings, origin };
}

describe('4B3-FIX3 — SAT poligon: lokomotif langsir tidak menembus gerbong', () => {
  const coachCount = 4;
  const frontS = 8 + coachCount * 25;

  for (const [locoTrack, coachTrack] of [
    [1, 2],
    [2, 1],
    [1, 1],
  ] as const) {
    it(`track loco=${locoTrack} coach=${coachTrack}: 0 overlap & gap >= 0.5 m sepanjang shunting`, () => {
      const { sidings, origin } = makeSidings(4, 150);
      // CoachSet terparkir di jalur coachTrack (4 K3, depotTrackIndex eksplisit).
      const coaches = Array.from({ length: coachCount }, (_, i) => ({
        id: `c${i}`,
        name: `K3 0 26 0${i + 1}`,
        modelId: 'K3_COACH' as const,
        category: 'coach' as const,
        coachCount: 0,
        depotId: 'depA',
        status: 'idle',
        attachedLocomotiveId: null,
        coachSetId: 'set-1',
        depotTrackIndex: coachTrack,
      }));
      const parked = buildDepotParkedConsists({ units: coaches, sidings });
      expect(parked).toHaveLength(1);
      const parkedCars = sampleConsistOnPath(parked[0]!.trackPath, parked[0]!.headArcM, {
        modelId: 'K3_COACH',
        coachCount,
      });
      expect(parkedCars).toHaveLength(coachCount);

      const task: ShuntTaskLike = {
        phase: 'shunting_pull_out',
        progressM: 0,
        leg1M: Math.max(5, SHUNT_YARD.trackLenM - SHUNT_YARD.locoParkS),
        leg2M: Math.max(5, SHUNT_YARD.trackLenM - (frontS + SHUNT_YARD.couplerGapM)),
        totalPathM:
          Math.max(5, SHUNT_YARD.trackLenM - SHUNT_YARD.locoParkS) +
          Math.max(5, SHUNT_YARD.trackLenM - (frontS + SHUNT_YARD.couplerGapM)),
        locoTrackIndex: locoTrack,
        coachTrackIndex: coachTrack,
      };
      const maxSpeed = SHUNT_TIMING.maxSpeedKmh / 3.6;
      const dt = 0.25;
      const step = maxSpeed * dt;
      let prevLocoCenter: Pt | null = null;
      let overlapFound = false;
      let minGap = Infinity;

      const run = (phase: string, progressM: number): { lo: Pt; carsGap: number } => {
        const pose = buildShuntRenderPose({ ...task, phase, progressM }, sidings, 'depA')!;
        expect(pose).not.toBeNull();
        const locoCars = sampleConsistOnPath(pose.path, pose.headArcM, {
          modelId: 'CC201',
          coachCount: 0,
        });
        expect(locoCars).toHaveLength(1);
        const loco = locoCars[0]!;
        const locoPoly = carCorners(loco, origin);
        let gap = Infinity;
        for (const coach of parkedCars) {
          const cPoly = carCorners(coach, origin);
          if (polygonsOverlap(locoPoly, cPoly)) overlapFound = true;
          gap = Math.min(gap, polygonGap(locoPoly, cPoly));
        }
        return { lo: toLocal(loco.centerLngLat, origin), carsGap: gap };
      };

      // Fase 1: pull_out (progress 0 → leg1M).
      for (let p = 0; p <= task.leg1M; p += step) {
        const r = run('shunting_pull_out', p);
        minGap = Math.min(minGap, r.carsGap);
        void r.lo;
      }
      // Fase 2: shunting_reverse (diam di throat).
      const rev = run('shunting_reverse', task.leg1M);
      minGap = Math.min(minGap, rev.carsGap);
      // Fase 3: shunting_approach → coupling (delta diukur di dalam fase yang sama).
      for (let p = task.leg1M; p <= task.totalPathM; p += step) {
        const r = run('shunting_approach', p);
        minGap = Math.min(minGap, r.carsGap);
        if (prevLocoCenter) {
          const moved = Math.hypot(r.lo.x - prevLocoCenter.x, r.lo.y - prevLocoCenter.y);
          expect(moved).toBeLessThanOrEqual(maxSpeed * dt + 0.1);
        }
        prevLocoCenter = r.lo;
      }
      const coupl = run('coupling', task.totalPathM);
      minGap = Math.min(minGap, coupl.carsGap);

      expect(overlapFound).toBe(false);
      expect(minGap).toBeGreaterThanOrEqual(0.5);

      // Transisi coupling → hauling_out: nol teleport.
      const couplPose = buildShuntRenderPose(
        { ...task, phase: 'coupling', progressM: task.totalPathM },
        sidings,
        'depA',
      )!;
      const throatPt = sidings[coachTrack - 1]!.points[0]!;
      const mainPath: LngLat[] = [
        [throatPt[0], throatPt[1]],
        [throatPt[0], throatPt[1] - 100 / M_LAT],
      ];
      const haul = buildHaulOutRenderPath(sidings[coachTrack - 1]!, mainPath, 16);
      const couplLoco = sampleConsistOnPath(couplPose.path, couplPose.headArcM, {
        modelId: 'CC201',
        coachCount: 0,
      })[0]!;
      const haulCars = sampleConsistOnPath(haul.path, haul.prefixM, {
        modelId: 'CC201',
        coachCount,
      });
      const haulLoco = haulCars[0]!;
      const c0 = toLocal(couplLoco.centerLngLat, origin);
      const c1 = toLocal(haulLoco.centerLngLat, origin);
      const jump = Math.hypot(c1.x - c0.x, c1.y - c0.y);
      expect(jump).toBeLessThanOrEqual(maxSpeed * dt + 0.1);
      // Selama hauling_out, lokomotif & coaches tidak saling menembus.
      const locoPoly = carCorners(haulLoco, origin);
      for (let i = 1; i < haulCars.length; i += 1) {
        expect(polygonsOverlap(locoPoly, carCorners(haulCars[i]!, origin))).toBe(false);
      }
    });
  }

  it('depotTrackIndex eksplisit: CoachSet tidak bergeser walau lokomotif keluar dari parkir', () => {
    const { sidings } = makeSidings(4, 150);
    const coachUnits = Array.from({ length: 4 }, (_, i) => ({
      id: `c${i}`,
      name: `K3 0 26 0${i + 1}`,
      modelId: 'K3_COACH' as const,
      category: 'coach' as const,
      coachCount: 0,
      depotId: 'depA',
      status: 'idle',
      attachedLocomotiveId: null,
      coachSetId: 'set-1',
      depotTrackIndex: 2,
    }));
    const parked = buildDepotParkedConsists({ units: coachUnits, sidings });
    expect(parked).toHaveLength(1);
    const p = parked[0]!;
    const mid = p.trackPath[Math.floor(p.trackPath.length / 2)]!;
    // Jalur 2 berada di offset +26 m dari jalur 1.
    const expectLng = 106.8 + 26 / M_LON;
    expect(Math.abs(mid[0] - expectLng)).toBeLessThan(1e-4);
    void DEPOT_PARK_INSET_M;
  });
});
