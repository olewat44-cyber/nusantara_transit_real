/**
 * services/runtime.ts — Fisika gerak ringan & state machine dinas kereta (Tahap 4B2).
 *
 * Murni & deterministik. Tidak ada kepatuhan sinyal (itu Tahap 4B3); kecepatan jelajah
 * dibatasi `min(maxSpeed model, speedLimit segmen)` dengan akselerasi/perlambatan halus.
 */

import { FLEET_MODELS, TRAIN_SIM_TIME_SCALE, trainTimeScaleFactor } from '../balance';
import type {
  FleetUnit,
  GameState,
  ServiceLine,
  ServicePassedStation,
  ServicePathStop,
  ServiceRouteSegment,
  ServiceRun,
  ServiceState,
} from '../types';
import {
  computeOccupiedBlocks,
  evaluateSignalAspect,
  runTrainLengthM,
  type SignalAspectContext,
} from '../signaling/aspects';
import { findDepotToDepotRoute, findDepotToStationRoute, type RailRoute } from './pathfinding';

/** Angka tempo dinas [PROPOSED] — satu sumber untuk engine, UI & tes. */
export const SERVICE_TIMING = {
  krlDwellSec: 18,
  kajjDwellSec: 35,
  krlTurnaroundSec: 40,
  kajjTurnaroundSec: 45,
  couplingSec: 15,
  accelMps2: 0.8,
  decelMps2: 0.6,
  krlHeadwaySec: 60,
  maxCoachesPerKajj: 16,
} as const;

export const SERVICE_COLORS: ReadonlyArray<string> = [
  '#2563EB',
  '#DC2626',
  '#059669',
  '#D97706',
  '#7C3AED',
  '#0891B2',
];

export function createInitialServiceState(): ServiceState {
  return { lines: {}, activeRuns: {}, nextServiceSeq: 1, serviceVersion: 0 };
}

export interface ServiceTickEvent {
  readonly type: 'serviceDeparted' | 'serviceArrivedDepot' | 'serviceWaitingLoco';
  readonly runId: string;
  readonly label: string;
}

function bumpServices(state: GameState, services: ServiceState): GameState {
  return { ...state, services: { ...services, serviceVersion: services.serviceVersion + 1 } };
}

export function routeToPath(route: { readonly segments: ReadonlyArray<ServiceRouteSegment> }): ServiceRouteSegment[] {
  return route.segments.map((step) => ({
    segmentId: step.segmentId,
    dir: step.dir,
    startArcM: step.startArcM,
    endArcM: step.endArcM,
  }));
}

/** Susun pemberhentian (arc) sepanjang rute layanan dari daftar passedStations. */
export function buildServicePathStops(
  state: GameState,
  routeSegments: ReadonlyArray<ServiceRouteSegment>,
  passedStations: ReadonlyArray<ServicePassedStation>,
): ServicePathStop[] {
  const nodeToStation = new Map<string, string>();
  for (const station of state.stations) {
    if (station.nodeId) nodeToStation.set(station.nodeId, station.id);
  }
  const segById = new Map(state.segments.map((seg) => [seg.id, seg]));
  const arcByStation = new Map<string, number>();
  const firstSeg = routeSegments[0];
  if (firstSeg) {
    const seg = segById.get(firstSeg.segmentId);
    if (seg) {
      const startNode = firstSeg.dir === 'fwd' ? seg.fromNodeId : seg.toNodeId;
      const stationId = nodeToStation.get(startNode);
      if (stationId) arcByStation.set(stationId, 0);
    }
  }
  for (const step of routeSegments) {
    const seg = segById.get(step.segmentId);
    if (!seg) continue;
    const arrivalNode = step.dir === 'fwd' ? seg.toNodeId : seg.fromNodeId;
    const stationId = nodeToStation.get(arrivalNode);
    if (stationId && !arcByStation.has(stationId)) arcByStation.set(stationId, step.endArcM);
  }
  const stops: ServicePathStop[] = [];
  for (const passed of passedStations) {
    const arcM = arcByStation.get(passed.stationId);
    if (arcM === undefined) continue;
    stops.push({ stationId: passed.stationId, arcM, isStop: passed.isStop });
  }
  stops.sort((a, b) => a.arcM - b.arcM);
  return stops;
}

/** Bangun path menuju stasiun tujuan (depo → stasiun) dengan pemberhentian akhir. */
export function buildApproachPath(
  state: GameState,
  depotId: string,
  stationId: string,
): { segments: ServiceRouteSegment[]; lengthM: number; stops: ServicePathStop[] } | null {
  const route = findDepotToStationRoute(state, depotId, stationId);
  if (!route.ok) return null;
  const segments = routeToPath(route);
  const stops: ServicePathStop[] = route.lengthM > 0
    ? [{ stationId, arcM: route.lengthM, isStop: true }]
    : [];
  return { segments, lengthM: route.lengthM, stops };
}

export function isElectrifiedKrl(_state: GameState, modelId: string): boolean {
  return modelId === 'JR205' || modelId === 'CLI125';
}

function modelMaxSpeedKmh(state: GameState, run: ServiceRun): number {
  if (run.kind === 'krl' && run.krlUnitId) {
    const unit = state.fleet.units[run.krlUnitId];
    if (unit) return FLEET_MODELS[unit.modelId]?.maxSpeedKmh ?? 100;
    return 100;
  }
  if (run.locomotiveId) {
    const loco = state.fleet.units[run.locomotiveId];
    if (loco) return FLEET_MODELS[loco.modelId]?.maxSpeedKmh ?? 90;
  }
  return 90;
}

function segmentAt(state: GameState, run: ServiceRun): { id: string | null; limitKmh: number } {
  const segById = new Map(state.segments.map((seg) => [seg.id, seg]));
  for (const step of run.pathSegments) {
    if (run.pathArcM >= step.startArcM - 0.01 && run.pathArcM <= step.endArcM + 0.01) {
      const seg = segById.get(step.segmentId);
      return { id: step.segmentId, limitKmh: seg?.speedLimitKmh ?? 120 };
    }
  }
  return { id: null, limitKmh: 120 };
}

function nextStopAhead(
  stops: ReadonlyArray<ServicePathStop>,
  arcM: number,
  dir: 1 | -1,
): ServicePathStop | null {
  const sorted = [...stops].sort((a, b) => a.arcM - b.arcM);
  if (dir === 1) {
    for (const stop of sorted) {
      if (stop.arcM > arcM + 0.5) return stop;
    }
  } else {
    for (let i = sorted.length - 1; i >= 0; i -= 1) {
      const stop = sorted[i];
      if (stop && stop.arcM < arcM - 0.5) return stop;
    }
  }
  return null;
}

export function isLocoEligibleForKajj(
  state: GameState,
  loco: FleetUnit,
  coachCount: number,
): boolean {
  if (loco.category !== 'diesel' || loco.status !== 'idle' || loco.isOverheated) return false;
  if (!Number.isFinite(loco.condition) || loco.condition < 20) return false;
  const spec = FLEET_MODELS[loco.modelId];
  if (!spec || spec.maxCoaches < coachCount) return false;
  // Tidak sedang dipakai dinas lain.
  for (const run of Object.values(state.services.activeRuns)) {
    if (run.locomotiveId === loco.id || run.krlUnitId === loco.id) return false;
  }
  // Tidak sedang menarik Kirow.
  for (const other of Object.values(state.fleet.units)) {
    if (other.modelId === 'KIROW' && other.attachedLocomotiveId === loco.id) return false;
  }
  // Bila sedang menggandeng gerbong lain yang bukan bagian dinas ini → tidak eligible.
  if (loco.coupledCoachIds.length > 0) return false;
  return true;
}

export interface LocoPick {
  readonly loco: FleetUnit | null;
  readonly sameDepot: boolean;
  readonly route: RailRoute | null;
}

/** Pilih lokomotif diesel menganggur untuk KAJJ (depo sama dulu → lintas depo terdekat). */
export function selectIdleLocomotiveForKajj(
  state: GameState,
  coachIds: ReadonlyArray<string>,
  coachDepotId: string,
): LocoPick {
  const coachCount = coachIds.length;
  const directAttachedId = (() => {
    for (const id of coachIds) {
      const coach = state.fleet.units[id];
      if (coach?.attachedLocomotiveId) return coach.attachedLocomotiveId;
    }
    return null;
  })();
  const candidates = Object.values(state.fleet.units).filter(
    (unit) => unit.category === 'diesel' && isLocoEligibleForKajj(state, unit, coachCount),
  );
  candidates.sort((a, b) => {
    const specA = FLEET_MODELS[a.modelId];
    const specB = FLEET_MODELS[b.modelId];
    const capA = specA?.maxCoaches ?? 0;
    const capB = specB?.maxCoaches ?? 0;
    if (capA !== capB) return capA - capB;
    if (a.fleetNumber !== b.fleetNumber) return a.fleetNumber < b.fleetNumber ? -1 : 1;
    return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
  });
  const same = candidates.filter((loco) => loco.depotId === coachDepotId);
  if (same.length > 0) {
    // Prioritas lokomotif yang memang sudah menggandeng gerbong ini.
    const attached = same.find((loco) => loco.id === directAttachedId);
    return { loco: attached ?? same[0] ?? null, sameDepot: true, route: null };
  }
  const routes: Array<{ loco: FleetUnit; route: RailRoute }> = [];
  for (const loco of candidates) {
    const route = findDepotToDepotRoute(state, loco.depotId, coachDepotId);
    if (route.ok) routes.push({ loco, route });
  }
  routes.sort((a, b) => {
    if (a.route.lengthM !== b.route.lengthM) return a.route.lengthM - b.route.lengthM;
    const capA = FLEET_MODELS[a.loco.modelId]?.maxCoaches ?? 0;
    const capB = FLEET_MODELS[b.loco.modelId]?.maxCoaches ?? 0;
    if (capA !== capB) return capA - capB;
    return a.loco.id < b.loco.id ? -1 : a.loco.id > b.loco.id ? 1 : 0;
  });
  const best = routes[0];
  if (!best) return { loco: null, sameDepot: false, route: null };
  return { loco: best.loco, sameDepot: false, route: best.route };
}

function clampSpeed(value: number, max: number): number {
  if (!Number.isFinite(value)) return 0;
  return Math.max(0, Math.min(max, value));
}

export function dwellSecFor(kind: ServiceRun['kind']): number {
  return kind === 'krl' ? SERVICE_TIMING.krlDwellSec : SERVICE_TIMING.kajjDwellSec;
}

export function turnaroundSecFor(kind: ServiceRun['kind']): number {
  return kind === 'krl' ? SERVICE_TIMING.krlTurnaroundSec : SERVICE_TIMING.kajjTurnaroundSec;
}

/** Terapkan penggandengan gerbong ke lokomotif (relasi dua arah konsisten). */
export function applyCoupling(units: Record<string, FleetUnit>, run: ServiceRun): void {
  const loco = run.locomotiveId ? units[run.locomotiveId] : undefined;
  if (!loco) return;
  const ids = [...run.coachIds];
  const firstId = ids[0];
  const firstCoach = firstId ? units[firstId] : undefined;
  units[loco.id] = {
    ...loco,
    depotId: firstCoach ? firstCoach.depotId : loco.depotId,
    coupledCoachIds: ids,
    coachCount: ids.length,
  };
  for (const coachId of ids) {
    const coach = units[coachId];
    if (coach) units[coachId] = { ...coach, attachedLocomotiveId: loco.id };
  }
}

/** Lepas semua gerbong & kembalikan unit ke idle. */
export function releaseRunUnits(units: Record<string, FleetUnit>, run: ServiceRun): void {
  if (run.krlUnitId) {
    const unit = units[run.krlUnitId];
    if (unit) units[unit.id] = { ...unit, status: 'idle' };
  }
  if (run.locomotiveId) {
    const loco = units[run.locomotiveId];
    if (loco) {
      for (const coachId of loco.coupledCoachIds) {
        const coach = units[coachId];
        if (coach && coach.attachedLocomotiveId === loco.id) {
          units[coachId] = { ...coach, attachedLocomotiveId: null };
        }
      }
      units[loco.id] = {
        ...loco,
        depotId: run.locoDepotId ?? loco.depotId,
        coupledCoachIds: [],
        coachCount: 0,
        status: 'idle',
      };
    }
  }
  for (const coachId of run.coachIds) {
    const coach = units[coachId];
    if (coach) units[coachId] = { ...coach, status: 'idle', attachedLocomotiveId: null };
  }
}

/** Siapkan run KAJJ setelah lokomotif didapat (same depot → coupling, beda depo → fetching). */
export function prepareKajjDispatch(
  state: GameState,
  run: ServiceRun,
  loco: FleetUnit,
  sameDepot: boolean,
  fetchRoute: RailRoute | null,
  units: Record<string, FleetUnit>,
): ServiceRun {
  const line = state.services.lines[run.lineId];
  const originStationId = line?.stopStationIds[0] ?? null;
  const locoDepotId = loco.depotId;
  // Tahap 4B3: gerbong TETAP 'idle' (tetap tampak terparkir di depo) sampai coupling selesai.
  units[loco.id] = { ...loco, status: 'shunting', coupledCoachIds: [], coachCount: 0 };
  if (sameDepot) {
    // Bila gerbong sudah terangkai ke lokomotif ini, langsung coupling selesai → hauling_out.
    const already = run.coachIds.every(
      (id) => state.fleet.units[id]?.attachedLocomotiveId === loco.id,
    );
    if (already && originStationId) {
      const approach = buildApproachPath(state, run.coachDepotId, originStationId);
      if (approach) {
        return {
          ...run,
          locomotiveId: loco.id,
          locoDepotId,
          phase: 'hauling_out',
          phaseRemainingSec: 0,
          pathKind: 'to_origin',
          pathSegments: approach.segments,
          pathStops: approach.stops,
          pathLengthM: approach.lengthM,
          pathArcM: 0,
          directionArc: 1,
          speedKmh: 0,
          targetSpeedKmh: 0,
          awaitingLocoReason: null,
        };
      }
    }
    return {
      ...run,
      locomotiveId: loco.id,
      locoDepotId,
      phase: 'shunting_pull_out',
      phaseRemainingSec: 0,
      speedKmh: 0,
      targetSpeedKmh: 0,
      awaitingLocoReason: null,
    };
  }
  if (!fetchRoute || !fetchRoute.ok) {
    return { ...run, awaitingLocoReason: 'Lokomotif tidak dapat menjangkau depo gerbong.' };
  }
  const segments = routeToPath(fetchRoute);
  return {
    ...run,
    locomotiveId: loco.id,
    locoDepotId,
    phase: 'fetching_coaches',
    phaseRemainingSec: 0,
    pathKind: 'to_coach_depot',
    pathSegments: segments,
    pathStops: [],
    pathLengthM: fetchRoute.lengthM,
    pathArcM: 0,
    directionArc: 1,
    speedKmh: 0,
    targetSpeedKmh: 0,
    awaitingLocoReason: null,
  };
}

/** Bangun path layanan (origin→terminus) untuk sebuah line. */
export function buildServicePath(
  state: GameState,
  line: ServiceLine,
): { segments: ReadonlyArray<ServiceRouteSegment>; stops: ServicePathStop[]; lengthM: number } {
  return {
    segments: line.routeSegments,
    stops: buildServicePathStops(state, line.routeSegments, line.passedStations),
    lengthM: line.routeLengthM,
  };
}

/** State machine gerak satu run selama `dtSec`. Mengembalikan run baru (atau null bila selesai). */
interface ComplianceResult {
  readonly limitKmh: number;
  readonly capMps: number;
  /** Target rem (8–12 m sebelum tiang/blok) untuk kurva pengereman halus. */
  readonly stopAtArc: number | null;
  /** Batas keras anti-SPAD: kepala tidak boleh melewati tiang/blok (~0,5 m sebelum). */
  readonly hardStopAtArc: number | null;
  readonly reason: ServiceRun['blockingReason'];
  readonly aspect: 'green' | 'yellow' | 'red' | null;
  readonly signalId: string | null;
}

/** Evaluasi batas kecepatan & sinyal di depan kereta (Tahap 4B3). */
function evaluateCompliance(
  state: GameState,
  run: ServiceRun,
  runId: string,
  maxSpeedKmh: number,
  segLimitKmh: number,
  nextStop: ServicePathStop | null,
): ComplianceResult {
  let limitKmh = Math.min(maxSpeedKmh, segLimitKmh);
  let capMps = limitKmh / 3.6;
  let stopAtArc: number | null = null;
  let hardStopAtArc: number | null = null;
  let reason: ServiceRun['blockingReason'] = 'none';
  let aspect: 'green' | 'yellow' | 'red' | null = 'green';
  let signalId: string | null = null;
  const dirSign = run.directionArc;
  const aheadDist = (arc: number): number => Math.abs(arc - run.pathArcM);
  const isAhead = (arc: number): boolean =>
    dirSign === 1 ? arc > run.pathArcM + 0.5 : arc < run.pathArcM - 0.5;

  // Batas area stasiun / peron.
  if (nextStop && nextStop.isStop) {
    const d = Math.abs(nextStop.arcM - run.pathArcM);
    if (d < 140) {
      limitKmh = Math.min(limitKmh, 40);
      capMps = Math.min(capMps, 40 / 3.6);
      if (reason === 'none') reason = 'station_approach';
    }
  }

  // Gangguan signalDegraded → maks 25 km/j.
  for (const area of state.signaling?.signalDegradedAreas ?? []) {
    if (area.status !== 'active') continue;
    const hit = run.pathSegments.some((step) => area.affectedSegmentIds.includes(step.segmentId));
    if (hit) {
      limitKmh = Math.min(limitKmh, 25);
      capMps = Math.min(capMps, 25 / 3.6);
      if (reason === 'none') reason = 'signal_degraded';
    }
  }

  // powerOut: KRL berhenti, diesel tetap melaju.
  if (run.kind === 'krl') {
    const activeFaultSegs = new Set(
      (state.faults ?? []).filter((f) => f.status === 'active').map((f) => f.segmentId),
    );
    if (activeFaultSegs.size > 0) {
      for (const step of run.pathSegments) {
        if (!activeFaultSegs.has(step.segmentId)) continue;
        const a = Math.min(step.startArcM, step.endArcM);
        const b = Math.max(step.startArcM, step.endArcM);
        if (run.pathArcM >= a - 0.5 && run.pathArcM <= b + 0.5) {
          stopAtArc = run.pathArcM;
          reason = 'power_out';
          aspect = 'red';
          limitKmh = 0;
          capMps = 0;
        } else if (isAhead(dirSign === 1 ? a : b)) {
          const boundary = dirSign === 1 ? a - 9 : b + 9;
          const hardArc = dirSign === 1 ? a - 0.5 : b + 0.5;
          if (stopAtArc === null || aheadDist(boundary) < aheadDist(stopAtArc)) {
            stopAtArc = boundary;
            reason = 'power_out';
            aspect = 'red';
          }
          if (hardStopAtArc === null || aheadDist(hardArc) < aheadDist(hardStopAtArc)) {
            hardStopAtArc = hardArc;
          }
        }
      }
    }
  }

  // Jalur tunggal: tahan sebelum masuk bila ada kereta lain di segmen yang sama.
  for (const step of run.pathSegments) {
    const seg = state.segments.find((s) => s.id === step.segmentId);
    if (!seg || seg.tracks !== 1) continue;
    const entryArc = dirSign === 1 ? step.startArcM : step.endArcM;
    if (!isAhead(entryArc) && Math.abs(entryArc - run.pathArcM) > 2) continue;
    const occupiedByOther = Object.entries(state.services.activeRuns).some(([otherId, other]) => {
      if (otherId === runId) return false;
      return other.currentSegmentId === step.segmentId;
    });
    if (occupiedByOther) {
      const boundary = dirSign === 1 ? entryArc - 10 : entryArc + 10;
      const hardArc = dirSign === 1 ? entryArc - 0.5 : entryArc + 0.5;
      if (stopAtArc === null || aheadDist(boundary) < aheadDist(stopAtArc)) {
        stopAtArc = boundary;
        reason = 'single_track_wait';
        aspect = 'red';
        signalId = step.segmentId;
      }
      if (hardStopAtArc === null || aheadDist(hardArc) < aheadDist(hardStopAtArc)) {
        hardStopAtArc = hardArc;
      }
      break;
    }
  }

  // Blok di depan (SEMUA tipe sinyal: blok segmen, blok stasiun masuk/langsung/keluar):
  // occupancy head→tail milik kereta LAIN/probe; kereta sendiri tidak memblokir dirinya.
  const blocks = state.signaling?.blocks ?? [];
  if (blocks.length > 0 && run.pathKind === 'service') {
    const occupiedByOthers = computeOccupiedBlocks(state, runId);
    // 4B3-FIX4: blok yang dikunci rute aktif kereta/probe LAIN juga membuat sinyal merah
    // (entry/through/exit/block) → wajib masuk lookahead pengereman yang sama.
    const lockedByOthers = new Set<string>();
    for (const route of state.signaling?.routes ?? []) {
      if (route.status !== 'active' || route.trainId === runId) continue;
      const lo = Math.max(0, route.firstReservedIndex);
      const hi = Math.min(route.steps.length - 1, route.reservedUpToIndex);
      for (let i = lo; i <= hi; i += 1) {
        const blockId = route.steps[i]?.blockId;
        if (blockId) lockedByOthers.add(blockId);
      }
    }
    const occupiedAll = computeOccupiedBlocks(state);
    const lockedMap = new Map<string, string>();
    for (const id of lockedByOthers) lockedMap.set(id, 'other');
    // Blok yang ditempati/terkunci oleh kereta lain SAAT INI tidak boleh ikut
    // memerahkan sinyal kaskade di depan kereta ini (bila kunci rute sudah dilepas).
    // Sinyal merah aktif tetap dicek lewat evaluateSignalAspect pada tiangnya.
    const blockedForRun = (blockId: string): boolean =>
      occupiedByOthers.has(blockId) || lockedByOthers.has(blockId);
    const stationByNodeId = new Map<string, (typeof state.stations)[number]>();
    for (const st of state.stations) if (st.nodeId) stationByNodeId.set(st.nodeId, st);
    const consider = (boundaryArc: number, hardArc: number, sigId: string): void => {
      const d = aheadDist(boundaryArc);
      if (stopAtArc === null || d < aheadDist(stopAtArc)) {
        stopAtArc = boundaryArc;
        signalId = sigId;
        reason = d <= 90 ? 'red_signal' : 'yellow_caution';
        aspect = d <= 90 ? 'red' : 'yellow';
      }
      if (hardStopAtArc === null || aheadDist(hardArc) < aheadDist(hardStopAtArc)) {
        hardStopAtArc = hardArc;
      }
    };
    for (const step of run.pathSegments) {
      const seg = state.segments.find((sg) => sg.id === step.segmentId);
      if (!seg) continue;
      const segLenRaw = Math.max(1, seg.lengthM);
      const span = step.endArcM - step.startArcM;
      if (!(span > 1e-9)) continue;
      const travelLane: 'fwd' | 'bwd' =
        dirSign === 1 ? step.dir : step.dir === 'fwd' ? 'bwd' : 'fwd';
      // Blok segmen pada lajur jelajah.
      const segBlocks = blocks
        .filter(
          (b) =>
            b.segmentId === step.segmentId && (b.lane === travelLane || b.lane === 'both'),
        )
        .sort((a, b) => a.startOffsetM - b.startOffsetM);
      for (const block of segBlocks) {
        // 4B3-FIX4 (d): sinyal blok berada di batas MASUK blok menurut lajur. Blok lajur
        // `bwd` diukur dari toNode (offset 0 = ujung datang), jadi batas masuknya adalah
        // endOffsetM, bukan startOffsetM. Memakai startOffsetM membuat pengereman terlambat
        // satu blok penuh (SPAD pada lajur bwd). Pemetaan ke pathArc mengikuti arah lintasan
        // step (fwd/bwd), bukan sekadar directionArc.
        const entryOffset = travelLane === 'fwd' ? block.startOffsetM : block.endOffsetM;
        const ratio = Math.max(0, Math.min(1, entryOffset / segLenRaw));
        const entryArc =
          step.dir === 'fwd'
            ? step.startArcM + ratio * span
            : step.startArcM + (1 - ratio) * span;
        if (!isAhead(entryArc)) continue;
        if (aheadDist(entryArc) > 1500) continue;
        if (!blockedForRun(block.id)) continue;
        const boundary = dirSign === 1 ? entryArc - 10 : entryArc + 10;
        const hardArc = dirSign === 1 ? entryArc - 0.5 : entryArc + 0.5;
        consider(boundary, hardArc, block.id);
      }
      // Blok stasiun (through/platform) di node tujuan langkah — Sinyal masuk/langsung.
      const destNode =
        dirSign === 1
          ? step.dir === 'fwd'
            ? seg.toNodeId
            : seg.fromNodeId
          : step.dir === 'fwd'
            ? seg.fromNodeId
            : seg.toNodeId;
      const station = stationByNodeId.get(destNode);
      if (station) {
        const entryArc = dirSign === 1 ? step.endArcM : step.startArcM;
        if (isAhead(entryArc) && aheadDist(entryArc) <= 1500) {
          const stationBlocks = blocks.filter(
            (b) =>
              b.stationId === station.id &&
              (b.kind === 'through' || b.kind === 'platform') &&
              (b.lane === travelLane || b.lane === 'both'),
          );
          const blocked = stationBlocks.find((b) => blockedForRun(b.id));
          if (blocked) {
            const boundary = dirSign === 1 ? entryArc - 10 : entryArc + 10;
            const hardArc = dirSign === 1 ? entryArc - 0.5 : entryArc + 0.5;
            consider(boundary, hardArc, 'sig-entry-' + station.id + '-' + travelLane);
          }
        }
      }
    }
    // 4B3-FIX4 (d): pengereman untuk SEMUA sinyal merah di depan — entry, through, exit,
    // dan block — memakai posisi TIANG sinyal (bukan hanya blok yang kebetulan terisi).
    // Ini menutup sinyal yang merah karena kaskade/ujung jalur/powerOut/degraded dan
    // memastikan target 0 km/j 10 m sebelum tiang, bukan 1 blok penuh terlalu lambat.
    const routeForRun = state.signaling.routes.find(
      (r) =>
        r.trainId === runId &&
        (r.status === 'active' || r.status === 'pending' || r.status === 'released'),
    );
    const routeSignalIds =
      routeForRun === undefined
        ? null
        : new Set(routeForRun.steps.map((s) => s.signalId).filter((id) => id.length > 0));
    const routeBlockIds =
      routeForRun === undefined ? null : new Set(routeForRun.steps.map((s) => s.blockId));
    const routeStationIds =
      routeBlockIds === null
        ? null
        : new Set(
            blocks
              .filter((b) => routeBlockIds.has(b.id) && b.stationId !== null)
              .map((b) => b.stationId as string),
          );
    const signalOnRunRoute = (sig: (typeof state.signaling.signals)[number]): boolean => {
      if (routeForRun === undefined) return true;
      if (routeSignalIds?.has(sig.id)) return true;
      if (routeBlockIds && sig.governedBlockIds.some((id) => routeBlockIds.has(id))) return true;
      if (routeBlockIds && sig.branchBlockIds.some((id) => routeBlockIds.has(id))) return true;
      if (sig.stationId && routeStationIds?.has(sig.stationId)) return true;
      return false;
    };
    const nodeOnPath = (
      nodeId: string | null | undefined,
    ): { arc: number; travelLane: 'fwd' | 'bwd' } | null => {
      if (!nodeId) return null;
      let originHit: { arc: number; travelLane: 'fwd' | 'bwd' } | null = null;
      for (const step of run.pathSegments) {
        const seg = state.segments.find((sg) => sg.id === step.segmentId);
        if (!seg) continue;
        const travelLane: 'fwd' | 'bwd' =
          dirSign === 1 ? step.dir : step.dir === 'fwd' ? 'bwd' : 'fwd';
        const originNode =
          dirSign === 1
            ? step.dir === 'fwd'
              ? seg.fromNodeId
              : seg.toNodeId
            : step.dir === 'fwd'
              ? seg.toNodeId
              : seg.fromNodeId;
        const destNode =
          dirSign === 1
            ? step.dir === 'fwd'
              ? seg.toNodeId
              : seg.fromNodeId
            : step.dir === 'fwd'
              ? seg.fromNodeId
              : seg.toNodeId;
        const originArc = dirSign === 1 ? step.startArcM : step.endArcM;
        const destArc = dirSign === 1 ? step.endArcM : step.startArcM;
        // Utamakan node sebagai TUJUAN langkah (sisi datang) untuk sinyal masuk.
        if (destNode === nodeId) return { arc: destArc, travelLane };
        if (originNode === nodeId && originHit === null) originHit = { arc: originArc, travelLane };
      }
      return originHit;
    };
    interface AheadSignalCandidate {
      readonly id: string;
      readonly mastArc: number;
    }
    const signalCandidates: AheadSignalCandidate[] = [];
    for (const sig of state.signaling.signals) {
      if (!signalOnRunRoute(sig)) continue;
      if (sig.stationId) {
        const st = state.stations.find((s) => s.id === sig.stationId);
        const info = nodeOnPath(st?.nodeId);
        if (!info) continue;
        if (sig.lane !== 'both' && sig.lane !== info.travelLane) continue;
        signalCandidates.push({ id: sig.id, mastArc: info.arc });
        continue;
      }
      if (sig.depotId) {
        const dp = state.depots.find((d) => d.id === sig.depotId);
        const info = nodeOnPath(dp?.nodeId);
        if (!info) continue;
        if (sig.lane !== 'both' && sig.lane !== info.travelLane) continue;
        signalCandidates.push({ id: sig.id, mastArc: info.arc });
        continue;
      }
      if (!sig.segmentId) continue;
      for (const step of run.pathSegments) {
        if (step.segmentId !== sig.segmentId) continue;
        const seg = state.segments.find((sg) => sg.id === sig.segmentId);
        if (!seg || seg.lengthM <= 0) continue;
        const travelLane: 'fwd' | 'bwd' =
          dirSign === 1 ? step.dir : step.dir === 'fwd' ? 'bwd' : 'fwd';
        if (sig.lane !== 'both' && sig.lane !== travelLane) continue;
        if (sig.lane === 'both') {
          // Single-track token: blok memuat sinyal fwd & bwd; hanya sinyal di sisi MASUK
          // lajur jelajah yang boleh menghentikan kereta.
          const block = blocks.find((b) => b.id === sig.blockId);
          if (block) {
            const entryOffset = travelLane === 'fwd' ? block.startOffsetM : block.endOffsetM;
            if (Math.abs(sig.offsetM - entryOffset) > 0.75) continue;
          }
        }
        const segLen = Math.max(1, seg.lengthM);
        const physicalOffsetM = sig.lane === 'bwd' ? segLen - sig.offsetM : sig.offsetM;
        const ratio = Math.max(0, Math.min(1, physicalOffsetM / segLen));
        const span = step.endArcM - step.startArcM;
        const mastArc =
          step.dir === 'fwd'
            ? step.startArcM + ratio * span
            : step.startArcM + (1 - ratio) * span;
        signalCandidates.push({ id: sig.id, mastArc });
      }
    }
    if (signalCandidates.length > 0) {
      // 4B3-FIX4 (e): evaluasi HANYA sinyal kandidat di rute kereta (bukan seluruh sinyal
      // di jaringan tiap tick), dengan kelas propulsi nyata — KAJJ diesel tidak boleh
      // dihentikan oleh aspek powerOut khusus KRL. Kunci rute sendiri diabaikan (anti
      // self-block), sedangkan okupansi kepala sendiri memerahkan sinyal setelah lewat.
      const trainClass = run.kind === 'krl' ? 'KRL' : 'KAJJ';
      const propulsion = run.kind === 'krl' ? 'electric' : 'diesel';
      const ctx: SignalAspectContext = {
        trainId: runId,
        trainClass,
        propulsion,
        precomputed: { occupied: occupiedAll, locked: lockedMap },
      };
      const cache = new Map();
      let nearestRed: { id: string; boundary: number; hardArc: number; dist: number } | null = null;
      for (const candidate of signalCandidates) {
        if (!isAhead(candidate.mastArc)) continue;
        const distToMast = aheadDist(candidate.mastArc);
        if (distToMast > 1500) continue;
        // Sinyal stasiun/depo dengan blok keluar pertama (exit/through) memerintah
        // blok keluar itu. Bila blok itu ditempati KEPALA kereta ini sendiri, sinyal
        // itu sudah dilewati (head-pass) — bukan penghalang di depan.
        if (
          occupiedAll.get(candidate.id.replace(/^sig-(?:exit|through)-/, 'blk-')) === runId &&
          distToMast < 1
        ) {
          continue;
        }
        const aspectDetail = evaluateSignalAspect(state, candidate.id, ctx, cache);
        if (aspectDetail.aspect !== 'red') continue;
        // Target berhenti 10 m SEBELUM tiang (8–12 m sesuai aturan operasi).
        // Sinyal exit/through di ujung lintasan berdiri di titik akhir peron: jangan
        // memerintah berhenti 10 m sebelum ujung peron karena kereta takkan pernah
        // mencapai pemberhentian stasiun (dwelling/turnaround).
        const isEndOfPath =
          candidate.mastArc >= run.pathLengthM - 0.5 ||
          candidate.mastArc <= 0.5;
        const boundary = isEndOfPath
          ? candidate.mastArc
          : dirSign === 1
            ? candidate.mastArc - 10
            : candidate.mastArc + 10;
        const hardArc = dirSign === 1 ? candidate.mastArc - 0.5 : candidate.mastArc + 0.5;
        const distToBoundary = aheadDist(boundary);
        if (nearestRed === null || distToBoundary < nearestRed.dist) {
          nearestRed = { id: candidate.id, boundary, hardArc, dist: distToBoundary };
        }
      }
      if (
        nearestRed !== null &&
        (stopAtArc === null || nearestRed.dist <= aheadDist(stopAtArc) + 0.01)
      ) {
        stopAtArc = nearestRed.boundary;
        signalId = nearestRed.id;
        reason = nearestRed.dist <= 90 ? 'red_signal' : 'yellow_caution';
        aspect = nearestRed.dist <= 90 ? 'red' : 'yellow';
      }
      if (
        nearestRed !== null &&
        (hardStopAtArc === null || aheadDist(nearestRed.hardArc) < aheadDist(hardStopAtArc))
      ) {
        hardStopAtArc = nearestRed.hardArc;
      }
    }
    const reasonNow: string = reason ?? 'none';
    const aspectNow: string = aspect ?? 'green';
    if (
      stopAtArc !== null &&
      reasonNow !== 'red_signal' &&
      reasonNow !== 'single_track_wait' &&
      reasonNow !== 'power_out' &&
      aspectNow === 'yellow'
    ) {
      limitKmh = Math.min(limitKmh, 40);
      capMps = Math.min(capMps, 40 / 3.6);
    }
  }

  return { limitKmh, capMps, stopAtArc, hardStopAtArc, reason, aspect, signalId };
}

function stepRunMotion(
  state: GameState,
  run: ServiceRun,
  dtSec: number,
  units: Record<string, FleetUnit>,
  events: ServiceTickEvent[],
  runId: string,
  line: ServiceLine | undefined,
): ServiceRun | null {
  const maxSpeed = modelMaxSpeedKmh(state, run);
  const accel = SERVICE_TIMING.accelMps2;
  const decel = SERVICE_TIMING.decelMps2;
  let next: ServiceRun = run;

  // Fase langsir (digerakkan stepShuntingTasks) & tunggu.
  if (
    next.phase === 'waiting_loco' ||
    next.phase === 'shunting_pull_out' ||
    next.phase === 'shunting_reverse' ||
    next.phase === 'shunting_approach'
  ) {
    return next;
  }
  if (next.departureDelaySec > 0) {
    return { ...next, departureDelaySec: Math.max(0, next.departureDelaySec - dtSec) };
  }
  if (next.phase === 'coupling' || next.phase === 'dwelling' || next.phase === 'turning_around') {
    // Kopling KAJJ dikendalikan shuntingTasks (1 pemilik); dinas tidak boleh menyelesaikannya lebih awal.
    if (
      next.phase === 'coupling' &&
      Object.values(state.shuntingTasks ?? {}).some((t) => t.serviceRunId === runId)
    ) {
      return next;
    }
    const remaining = next.phaseRemainingSec - dtSec;
    if (remaining > 0) {
      return { ...next, phaseRemainingSec: remaining, speedKmh: 0, targetSpeedKmh: 0 };
    }
    // Transisi keluar fase diam.
    if (next.phase === 'coupling') {
      applyCoupling(units, next);
      const originStationId = line?.stopStationIds[0] ?? null;
      const approach = originStationId
        ? buildApproachPath(state, next.coachDepotId, originStationId)
        : null;
      if (!approach) return { ...next, phase: 'waiting_loco', awaitingLocoReason: 'Rute menuju stasiun awal tidak ditemukan.' };
      return {
        ...next,
        phase: 'hauling_out',
        phaseRemainingSec: 0,
        pathKind: 'to_origin',
        pathSegments: approach.segments,
        pathStops: approach.stops,
        pathLengthM: approach.lengthM,
        pathArcM: 0,
        directionArc: 1,
        speedKmh: 0,
        targetSpeedKmh: 0,
      };
    }
    if (next.phase === 'dwelling') {
      const atEnd =
        (next.directionArc === 1 && next.pathArcM >= next.pathLengthM - 1) ||
        (next.directionArc === -1 && next.pathArcM <= 1);
      if (atEnd && next.pathKind === 'service') {
        return {
          ...next,
          phase: 'turning_around',
          phaseRemainingSec: turnaroundSecFor(next.kind),
          speedKmh: 0,
          targetSpeedKmh: 0,
        };
      }
      return { ...next, phase: 'running', phaseRemainingSec: 0, speedKmh: 0, targetSpeedKmh: 0 };
    }
    if (next.phase === 'turning_around') {
      const direction: 1 | -1 = next.direction === 1 ? -1 : 1;
      const directionArc: 1 | -1 = direction === 1 ? 1 : -1;
      // 4B3-FIX4: titik acuan gerak = KEPALA (muka depan) rangkaian. Saat balik arah, kepala
      // baru adalah ekor lama, jadi pathArcM digeser sepanjang rangkaian (fwd→bwd: L−len,
      // bwd→fwd: len) agar badan kereta tetap di rel yang sama & posisi visual kontinu
      // (tanpa lompatan satu panjang rangkaian di stasiun ujung).
      const lenM = runTrainLengthM(state, next);
      const turnaroundArc =
        directionArc === 1
          ? Math.min(next.pathLengthM, Math.max(0, lenM))
          : Math.max(0, next.pathLengthM - lenM);
      return {
        ...next,
        phase: 'running',
        phaseRemainingSec: 0,
        direction,
        directionArc,
        pathArcM: turnaroundArc,
        speedKmh: 0,
        targetSpeedKmh: 0,
      };
    }
  }

  // Fase bergerak.
  const segInfo = segmentAt(state, next);
  const cruiseKmh = Math.min(maxSpeed, segInfo.limitKmh);
  const cruiseMps = cruiseKmh / 3.6;
  const speedMps = next.speedKmh / 3.6;

  // Cari pemberhentian berikutnya yang relevan untuk perlambatan/penanganan.
  let nextStop: ServicePathStop | null = null;
  if (next.pathKind === 'service') {
    nextStop = nextStopAhead(next.pathStops, next.pathArcM, next.directionArc);
  }
  const pathEndReached =
    (next.directionArc === 1 && next.pathArcM >= next.pathLengthM - 0.5) ||
    (next.directionArc === -1 && next.pathArcM <= 0.5);

  if (pathEndReached) {
    return handlePathEnd(state, next, units, events, runId, line);
  }

  // Target kecepatan: kepatuhan sinyal, batas kecepatan & perlambatan stasiun.
  const compliance = evaluateCompliance(state, next, runId, maxSpeed, segInfo.limitKmh, nextStop);
  let desiredMps = Math.min(cruiseMps, compliance.capMps);
  const distanceToStop = nextStop
    ? Math.abs(nextStop.arcM - next.pathArcM)
    : Math.abs(next.pathLengthM - next.pathArcM);
  const shouldStopAtNext = nextStop ? nextStop.isStop : true;
  if (shouldStopAtNext) {
    const stopDist = (speedMps * speedMps) / (2 * decel) + 4;
    if (distanceToStop <= stopDist) {
      desiredMps = Math.min(
        desiredMps,
        Math.max(0, Math.sqrt(2 * decel * Math.max(0, distanceToStop - 1))),
      );
    }
  }
  const stopAtArcPreview: number | null = compliance.stopAtArc;
  if (stopAtArcPreview !== null) {
    const dStop = Math.abs(stopAtArcPreview - next.pathArcM);
    desiredMps = Math.min(
      desiredMps,
      dStop <= 0.5 ? 0 : Math.sqrt(2 * decel * Math.max(0, dStop - 0.5)),
    );
  }
  let newMps: number;
  if (desiredMps > speedMps) newMps = Math.min(desiredMps, speedMps + accel * dtSec);
  else newMps = Math.max(desiredMps, speedMps - decel * dtSec);
  newMps = clampSpeed(newMps, cruiseMps);
  // Hard anti-SPAD: batas keras adalah TIANG/blok (≈0,5 m sebelum), bukan titik rem
  // 10 m sebelum tiang. Bila titik rem terlewati karena dt besar, kereta tetap boleh
  // merayap mendekati tiang lalu berhenti — tidak boleh membeku selamanya di belakang
  // titik rem maupun melewati tiang merah.
  const hardStopAtArcPreview: number | null = compliance.hardStopAtArc;
  if (
    hardStopAtArcPreview !== null &&
    (next.directionArc === 1
      ? hardStopAtArcPreview <= next.pathArcM + 1e-6
      : hardStopAtArcPreview >= next.pathArcM - 1e-6)
  ) {
    newMps = 0;
  }

  let travelled = newMps * dtSec;
  let newArc = next.pathArcM + next.directionArc * travelled;
  const hardStopAtArc: number | null = compliance.hardStopAtArc;
  if (hardStopAtArc !== null) {
    if (next.directionArc === 1 && newArc > hardStopAtArc) newArc = Math.max(next.pathArcM, hardStopAtArc);
    if (next.directionArc === -1 && newArc < hardStopAtArc) newArc = Math.min(next.pathArcM, hardStopAtArc);
  }
  let arrivedStop: ServicePathStop | null = null;

  if (next.pathKind === 'service') {
    // Lewati / berhenti pada stasiun yang dilewati.
    let guard = 0;
    while (nextStop && guard < 8) {
      guard += 1;
      const crossing =
        next.directionArc === 1
          ? newArc >= nextStop.arcM
          : newArc <= nextStop.arcM;
      if (!crossing) break;
      if (nextStop.isStop) {
        newArc = nextStop.arcM;
        arrivedStop = nextStop;
        break;
      }
      // Stasiun "Lewat": catat sebagai lastPassed, lanjut ke berikutnya.
      const passedArc = nextStop.arcM;
      next = { ...next, lastPassedStationId: nextStop.stationId };
      nextStop = nextStopAhead(next.pathStops, passedArc, next.directionArc);
    }
  }
  // Clamp ke batas path.
  newArc = Math.max(0, Math.min(next.pathLengthM, newArc));
  if (nextStop && nextStop.isStop && !arrivedStop && Math.abs(newArc - nextStop.arcM) <= 1.2) {
    arrivedStop = nextStop;
    newArc = nextStop.arcM;
  }
  const reachedEnd =
    (next.directionArc === 1 && newArc >= next.pathLengthM - 1.2) ||
    (next.directionArc === -1 && newArc <= 1.2);

  // 4B3-FIX5: `hauling_out` hanya selama rangkaian masih keluar dari leher depo. Begitu
  // EKOR gerbong terakhir melewati segmen leher depo, fase menjadi `running` — kereta sudah
  // berjalan normal di jalur utama menuju stasiun awal (dulu tertahan `hauling_out` sampai
  // tiba di stasiun, sehingga kartu menampilkan "hauling_out" sepanjang perjalanan).
  let phaseAfterMove: ServiceRun['phase'] = next.phase;
  if (next.phase === 'hauling_out' && next.pathKind === 'to_origin') {
    // 4B3-FIX6: bila node depo tidak ada di path (depo tanpa nodeId / rute lintas depo),
    // pakai ujung langkah pertama sebagai batas keluar depo — jangan pernah membiarkan
    // fase `hauling_out` terkunci selamanya (dulu kartu menulis "Keluar depo" 8 jam).
    const firstStep = next.pathSegments[0];
    const secondStep = next.pathSegments[1];
    const throatArc = depotThroatArcM(state, next) ?? (firstStep ? firstStep.endArcM : null);
    if (throatArc !== null) {
      const lenM = runTrainLengthM(state, next);
      const tailArc = newArc - lenM;
      // Pengaman ganda: begitu kepala sudah masuk langkah ke-3 (jelas jauh di luar area
      // depo), fase wajib sudah `running` walau ekor belum terhitung keluar.
      const headWellOut = secondStep !== undefined && newArc >= secondStep.endArcM - 1e-6;
      if (tailArc >= throatArc || headWellOut) phaseAfterMove = 'running';
    }
  }

  // 3 desimal: dt sub-tick kecil (mis. trace 0,25 s) tidak boleh membulatkan akselerasi ke 0.
  const speedKmh = Math.round(newMps * 3.6 * 1000) / 1000;
  const updated: ServiceRun = {
    ...next,
    phase: phaseAfterMove,
    pathArcM: newArc,
    speedKmh,
    targetSpeedKmh: Math.round(desiredMps * 3.6),
    currentSegmentId: segInfo.id,
    currentArcM: newArc,
    routeIndex: routeIndexAt(next.pathSegments, newArc),
    nextStopStationId: arrivedStop?.stationId ?? nextStop?.stationId ?? next.nextStopStationId,
    blockingReason: compliance.reason,
    activeSpeedLimitKmh: compliance.limitKmh,
    aheadSignalAspect: compliance.aspect,
    aheadSignalId: compliance.signalId,
  };

  if (arrivedStop) {
    return {
      ...updated,
      phase: 'dwelling',
      phaseRemainingSec: dwellSecFor(next.kind),
      pathArcM: arrivedStop.arcM,
      speedKmh: 0,
      targetSpeedKmh: 0,
      nextStopStationId: arrivedStop.stationId,
      lastPassedStationId: arrivedStop.stationId,
    };
  }
  if (reachedEnd) {
    const arcFixed = next.directionArc === 1 ? next.pathLengthM : 0;
    return handlePathEnd(state, { ...updated, pathArcM: arcFixed }, units, events, runId, line);
  }
  return updated;
}

/**
 * Arc ujung jauh segmen leher depo pada path `to_origin` (batas keluar depo → jaringan).
 * Dipakai untuk memindahkan fase `hauling_out` → `running` begitu ekor rangkaian lewat.
 */
function depotThroatArcM(state: GameState, run: ServiceRun): number | null {
  const depot = run.coachDepotId ? state.depots.find((d) => d.id === run.coachDepotId) : undefined;
  const nodeId = depot?.nodeId ?? null;
  if (!nodeId) return null;
  const segById = new Map(state.segments.map((seg) => [seg.id, seg]));
  let throat: number | null = null;
  for (const step of run.pathSegments) {
    const seg = segById.get(step.segmentId);
    if (!seg) continue;
    if (seg.fromNodeId === nodeId || seg.toNodeId === nodeId) throat = step.endArcM;
  }
  return throat;
}

function routeIndexAt(segments: ReadonlyArray<ServiceRouteSegment>, arcM: number): number {
  for (let i = 0; i < segments.length; i += 1) {
    const step = segments[i];
    if (step && arcM >= step.startArcM - 0.01 && arcM <= step.endArcM + 0.01) return i;
  }
  return Math.max(0, segments.length - 1);
}

function handlePathEnd(
  state: GameState,
  run: ServiceRun,
  units: Record<string, FleetUnit>,
  events: ServiceTickEvent[],
  runId: string,
  line: ServiceLine | undefined,
): ServiceRun | null {
  if (run.phase === 'fetching_coaches') {
    return {
      ...run,
      phase: 'shunting_pull_out',
      phaseRemainingSec: 0,
      pathArcM: run.pathLengthM,
      speedKmh: 0,
      targetSpeedKmh: 0,
      currentSegmentId: null,
    };
  }
  // 4B3-FIX5: `hauling_out` bisa sudah berubah menjadi `running` saat ekor keluar depo —
  // keduanya berbagi path `to_origin` yang berakhir di stasiun awal.
  if (run.phase === 'hauling_out' || (run.phase === 'running' && run.pathKind === 'to_origin')) {
    const originStationId = line?.stopStationIds[0] ?? null;
    if (!line || !originStationId) return run;
    const path = buildServicePath(state, line);
    return {
      ...run,
      phase: 'dwelling',
      phaseRemainingSec: dwellSecFor(run.kind),
      pathKind: 'service',
      pathSegments: path.segments,
      pathStops: path.stops,
      pathLengthM: path.lengthM,
      pathArcM: 0,
      direction: 1,
      directionArc: 1,
      speedKmh: 0,
      targetSpeedKmh: 0,
      nextStopStationId: originStationId,
      lastPassedStationId: originStationId,
    };
  }
  if (run.phase === 'returning_to_depot') {
    releaseRunUnits(units, run);
    events.push({ type: 'serviceArrivedDepot', runId, label: run.name });
    return null;
  }
  if (run.phase === 'running' && line && run.pathKind === 'service') {
    const endpoint = run.directionArc === 1 ? line.stopStationIds[line.stopStationIds.length - 1] : line.stopStationIds[0];
    return {
      ...run,
      phase: 'dwelling',
      phaseRemainingSec: dwellSecFor(run.kind),
      speedKmh: 0,
      targetSpeedKmh: 0,
      nextStopStationId: endpoint ?? run.nextStopStationId,
      lastPassedStationId: endpoint ?? run.lastPassedStationId,
    };
  }
  // running/other reaching end (seharusnya sudah ditangani lewat pemberhentian).
  return { ...run, speedKmh: 0, targetSpeedKmh: 0 };
}

/** Langkah tick layanan (dminta engine setiap tick 6 dtk permainan). */
export function stepServicesTick(
  state: GameState,
  dtSec: number,
): { readonly state: GameState; readonly events: ReadonlyArray<ServiceTickEvent> } {
  const services = state.services;
  const runIds = Object.keys(services.activeRuns).sort();
  if (runIds.length === 0) return { state, events: [] };

  const trainDtSec = dtSec * TRAIN_SIM_TIME_SCALE * trainTimeScaleFactor(state.settings?.trainTimeScale);
  const units: Record<string, FleetUnit> = { ...state.fleet.units };
  const events: ServiceTickEvent[] = [];
  const nextRuns: Record<string, ServiceRun> = {};
  let changed = false;

  for (const runId of runIds) {
    const run = services.activeRuns[runId];
    if (!run) continue;
    const line = services.lines[run.lineId];
    let working = run;

    // Auto-dispatch untuk run yang menunggu lokomotif.
    if (working.phase === 'waiting_loco' && working.kind === 'kajj') {
      const pick = selectIdleLocomotiveForKajj(state, working.coachIds, working.coachDepotId);
      if (pick.loco) {
        const tempState: GameState = { ...state, fleet: { ...state.fleet, units } };
        working = prepareKajjDispatch(tempState, working, pick.loco, pick.sameDepot, pick.route, units);
        changed = true;
        events.push({ type: 'serviceDeparted', runId, label: working.name });
      }
    }

    const stepped = stepRunMotion(state, working, trainDtSec, units, events, runId, line);
    if (stepped === null) {
      changed = true;
      continue;
    }
    if (stepped !== run) changed = true;
    nextRuns[runId] = stepped;
  }

  if (!changed) return { state, events };
  const nextState = bumpServices(
    { ...state, fleet: { ...state.fleet, units, fleetVersion: state.fleet.fleetVersion + 1 } },
    { ...services, activeRuns: nextRuns },
  );
  return { state: nextState, events };
}
