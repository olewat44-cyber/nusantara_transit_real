/**
 * fleet/shunting.ts — Tugas langsir nyata (tanpa teleport) Tahap 4B2-FIX.
 *
 * Lokomotif bergerak dari jalur parkirnya → leher depo (pull_out) → berhenti balik arah
 * (shunting_reverse) → masuk jalur gerbong (shunting_approach) → coupling → baru terangkai.
 * Murni & deterministik; tanpa DOM/acak/waktu.
 */

import { TRAIN_SIM_TIME_SCALE, trainTimeScaleFactor } from '../balance';
import { createIdSeq, allocId } from '../network';
import { depotTrackCount } from '../stations';
import type {
  FleetUnit,
  GameState,
  ServiceRun,
  ShuntingTask,
} from '../types';
import { buildApproachPath, applyCoupling } from '../services/runtime';

export const SHUNT_YARD = {
  trackLenM: 200,
  coachLenM: 25,
  rearMarginM: 8,
  couplerGapM: 1.4,
  locoParkS: 150,
  /** 4B3-FIX4 (b): jarak ujung gerbong/loko dari leher jalur — sama dengan DEPOT_PARK_INSET_M render. */
  parkInsetM: 8,
  /** Panjang loko standar jalur simpan (m) — dipakai model 1D langsir. */
  locoLengthM: 16,
  /** Jarak ujung headshunt internal dari leher depo (m) = locoLength + 10 (sama dengan render). */
  headshuntM: 26,
  /** 4B3-FIX4: geometri ladder depo (sama dengan `buildDepotGeometry` di render). */
  ladderAngleDeg: 26,
  singleWingLateralM: 150,
  twoWingLateralM: 180,
  trackSpacingMinM: 12,
  trackSpacingMaxM: 26,
  singleWingMaxTracks: 8,
} as const;

export function coachFrontS(coachCount: number): number {
  return SHUNT_YARD.rearMarginM + Math.max(1, coachCount) * SHUNT_YARD.coachLenM;
}

export const SHUNT_TIMING = {
  /** Batas atas seluruh fase langsir (pull-out). */
  maxSpeedKmh: 20,
  /** Fase tarik keluar jalur simpan → headshunt internal. */
  pullOutMaxSpeedKmh: 20,
  /** Fase mundur mendekati gerbong. */
  approachMaxSpeedKmh: 16,
  /** Batas lambat 5–8 km/j pada 15 m terakhir sebelum kopler. */
  approachCreepMinKmh: 5,
  approachCreepMaxKmh: 8,
  approachCreepZoneM: 15,
  accelMps2: 0.6,
  reverseSec: 3,
  couplingSec: 6,
  sedingLengthM: 150,
} as const;

/** Kecepatan halus: 16 km/j → 5..8 km/j dalam 15 m terakhir. */
export function shuntApproachSpeedKmh(remainingM: number): number {
  const rem = Math.max(0, remainingM);
  if (rem <= SHUNT_TIMING.approachCreepZoneM) {
    const t = rem / SHUNT_TIMING.approachCreepZoneM;
    return (
      SHUNT_TIMING.approachCreepMinKmh +
      t * (SHUNT_TIMING.approachCreepMaxKmh - SHUNT_TIMING.approachCreepMinKmh)
    );
  }
  return SHUNT_TIMING.approachMaxSpeedKmh;
}

function locoTrackIndexOf(state: GameState, loco: FleetUnit, depotId: string): number {
  // Tahap 4B3-FIX4: jalur simpan lokomotif = depotTrackIndex nyata (sama dengan yang digambar
  // `buildDepotParkedConsists`); urutan diesel hanya fallback untuk data lama tanpa indeks.
  if (typeof loco.depotTrackIndex === 'number' && loco.depotTrackIndex > 0) {
    return Math.round(loco.depotTrackIndex);
  }
  const locos = Object.values(state.fleet.units)
    .filter((u) => u.category === 'diesel' && u.depotId === depotId)
    .sort((a, b) => (a.fleetNumber < b.fleetNumber ? -1 : a.fleetNumber > b.fleetNumber ? 1 : 0));
  const idx = locos.findIndex((u) => u.id === loco.id);
  return Math.max(1, idx + 1);
}

function coachTrackIndexOf(state: GameState, coachSetId: string | null, coachIds: ReadonlyArray<string>): number {
  const set = coachSetId ? state.fleet.coachSets?.[coachSetId] : undefined;
  if (set && typeof set.depotTrackIndex === 'number' && set.depotTrackIndex > 0) {
    return Math.round(set.depotTrackIndex);
  }
  // Data migrasi: CoachSet tanpa depotTrackIndex → pakai indeks gerbong pertama.
  for (const id of coachIds) {
    const unit = state.fleet.units[id];
    if (unit && typeof unit.depotTrackIndex === 'number' && unit.depotTrackIndex > 0) {
      return Math.round(unit.depotTrackIndex);
    }
  }
  return Math.max(1, 1 + (coachIds.length % 4));
}

function clampNum(value: number, lo: number, hi: number): number {
  return Math.min(hi, Math.max(lo, value));
}

/**
 * 4B3-FIX4: panjang jalur ladder (wesel → leher) untuk satu jalur simpan, dalam meter.
 * Dipakai agar durasi fase `pull_out`/`approach` engine SAMA dengan jarak tempuh
 * `buildShuntRenderPose`. Tanpa ini, loko di jalur buntu lurus berjalan normal (34 m)
 * tetapi pendekatan dari headshunt ke gerbong di jalur bercabang menempuh ladder ±60 m
 * dalam waktu 16,6 m → kecepatan visual melesat 3–4× ("approach tiba-tiba cepat").
 * Rumus identik dengan `buildDepotGeometry`:
 * - satu sayap: jarak lateral = spacing, uTurn = spacing / tan(26°) → ladder = j·spacing/sin(26°)
 * - dua sayap: j = indeks dalam sayapnya (1..ceil/floor)
 */
export function depotLadderLengthM(state: GameState, depotId: string, trackIndex: number): number {
  const depot = state.depots.find((d) => d.id === depotId);
  if (!depot) return 0;
  const tracks = depotTrackCount(depot);
  const k = clampNum(Math.round(trackIndex), 1, tracks);
  let j: number;
  let spacing: number;
  if (tracks > SHUNT_YARD.singleWingMaxTracks) {
    const upper = Math.ceil(tracks / 2);
    const lower = Math.floor(tracks / 2);
    const maxPerWing = Math.max(1, Math.max(upper, lower));
    spacing = clampNum(
      SHUNT_YARD.twoWingLateralM / maxPerWing,
      SHUNT_YARD.trackSpacingMinM,
      SHUNT_YARD.trackSpacingMaxM,
    );
    j = k <= upper ? k : k - upper;
  } else {
    const incidentActive = depot.nodeId
      ? state.segments.filter((seg) => seg.status === 'active' && (seg.fromNodeId === depot.nodeId || seg.toNodeId === depot.nodeId)).length
      : 0;
    // Depo buntu (0–1 sambungan) → jalur 1 lurus; selain itu jalur 1 ikut bercabang dari ladder.
    const straightFirst = incidentActive <= 1;
    spacing = clampNum(
      SHUNT_YARD.singleWingLateralM / Math.max(1, tracks - 1),
      SHUNT_YARD.trackSpacingMinM,
      SHUNT_YARD.trackSpacingMaxM,
    );
    j = straightFirst ? k - 1 : k;
  }
  const sinA = Math.sin((SHUNT_YARD.ladderAngleDeg * Math.PI) / 180);
  return (Math.max(0, j) * spacing) / Math.max(1e-6, sinA);
}

export function createShuntingTask(
  state: GameState,
  input: {
    readonly kind: ShuntingTask['kind'];
    readonly locomotive: FleetUnit;
    readonly depotId: string;
    readonly coachSetId: string | null;
    readonly coachIds: ReadonlyArray<string>;
    readonly serviceRunId: string | null;
  },
): { readonly task: ShuntingTask; readonly nextSeq: number } {
  const seq = createIdSeq(state.nextEntitySeq);
  const id = allocId(seq, 'sh');
  const coachTrack = coachTrackIndexOf(state, input.coachSetId, input.coachIds);
  let locoTrack = locoTrackIndexOf(state, input.locomotive, input.depotId);
  if (locoTrack === coachTrack) {
    // Save lama / tabrakan indeks: pisahkan secara deterministik ke jalur bebas lain.
    const depot = state.depots.find((d) => d.id === input.depotId);
    const maxTracks = Math.max(2, depot ? depotTrackCount(depot) : 6);
    const taken = new Set<number>([coachTrack]);
    for (const cs of Object.values(state.fleet.coachSets ?? {})) {
      if (cs.depotId === input.depotId && typeof cs.depotTrackIndex === 'number' && cs.depotTrackIndex > 0) {
        taken.add(Math.round(cs.depotTrackIndex));
      }
    }
    for (const u of Object.values(state.fleet.units)) {
      if (u.id !== input.locomotive.id && u.depotId === input.depotId && typeof u.depotTrackIndex === 'number' && u.depotTrackIndex > 0) {
        taken.add(Math.round(u.depotTrackIndex));
      }
    }
    let picked: number | null = null;
    for (let t = 1; t <= maxTracks; t += 1) {
      if (!taken.has(t)) {
        picked = t;
        break;
      }
    }
    locoTrack = picked ?? (coachTrack === 1 ? 2 : 1);
  }
  // Model 1D: s=0 buffer stop, s=trackLenM leher depo. Lokomotif menarik keluar dari
  // jalurnya ke leher, lalu mendekat sampai berhenti di coachFrontS + COUPLER_GAP (anti tembus).
  // 4B3-FIX4 (b): panjang fase = jarak NYATA yang sama dengan geometri render
  // (`buildShuntRenderPose`), bukan model 1D trackLen 200 m yang membuat fase approach
  // 165 m padahal di layar hanya ±17 m → kecepatan visual melesat 10×.
  //  - pull_out: leher (parkInset) → ujung headshunt internal = inset + headshunt.
  //  - approach: ujung headshunt → kepala loko berhenti di (locoLen − inset + gap) dari leher.
  // 4B3-FIX4: + panjang ladder masing-masing jalur. Jalur 1 depo buntu = ladder 0, sehingga
  // pull_out tetap 34 m; gerbong di jalur 2..N menempuh ladder nyata (mis. 27–137 m) dan
  // phase approach engine kini berdurasi sama dengan jarak render (kecepatan nyata 16 km/j).
  const leg1M = Math.max(
    5,
    SHUNT_YARD.parkInsetM +
      SHUNT_YARD.headshuntM +
      depotLadderLengthM(state, input.depotId, locoTrack),
  );
  const leg2M = Math.max(
    5,
    SHUNT_YARD.headshuntM -
      (SHUNT_YARD.locoLengthM - SHUNT_YARD.parkInsetM + SHUNT_YARD.couplerGapM) +
      depotLadderLengthM(state, input.depotId, coachTrack),
  );
  const totalPathM = leg1M + leg2M;
  return {
    task: {
      id,
      kind: input.kind,
      phase: 'shunting_pull_out',
      depotId: input.depotId,
      locomotiveId: input.locomotive.id,
      coachSetId: input.coachSetId ?? '',
      locoTrackIndex: locoTrack,
      coachTrackIndex: coachTrack,
      progressM: 0,
      leg1M,
      totalPathM,
      speedKmh: 0,
      reverseRemainingSec: 0,
      couplingRemainingSec: 0,
      serviceRunId: input.serviceRunId,
    },
    nextSeq: seq.next,
  };
}

export interface ShuntingTickEvent {
  readonly type: 'shuntingDone' | 'couplingDone';
  readonly taskId: string;
}

/** Majukan seluruh tugas langsir satu tick (dtSec). */
export function stepShuntingTasks(
  state: GameState,
  dtSec: number,
): { readonly state: GameState; readonly events: ReadonlyArray<ShuntingTickEvent> } {
  const existing = state.shuntingTasks ?? {};
  const runs = state.services.activeRuns;
  let working: GameState = state;
  const events: ShuntingTickEvent[] = [];

  // 1. Buat tugas langsir untuk run KAJJ yang baru masuk fase shunting_pull_out.
  let tasks: Record<string, ShuntingTask> = { ...existing };
  let nextEntitySeq = working.nextEntitySeq;
  for (const run of Object.values(runs).sort((a, b) => (a.id < b.id ? -1 : 1))) {
    if (run.kind !== 'kajj') continue;
    if (run.phase !== 'shunting_pull_out' && run.phase !== 'shunting_approach') continue;
    if (Object.values(tasks).some((t) => t.serviceRunId === run.id)) continue;
    const loco = run.locomotiveId ? working.fleet.units[run.locomotiveId] : undefined;
    if (!loco) continue;
    const created = createShuntingTask(working, {
      kind: 'kajj_pickup',
      locomotive: loco,
      depotId: run.coachDepotId,
      coachSetId: run.coachSetId ?? null,
      coachIds: run.coachIds,
      serviceRunId: run.id,
    });
    tasks[created.task.id] = { ...created.task, phase: run.phase === 'shunting_approach' ? 'shunting_approach' : 'shunting_pull_out' };
    nextEntitySeq = created.nextSeq;
  }

  if (Object.keys(tasks).length === 0 && working.nextEntitySeq === state.nextEntitySeq) {
    return { state, events };
  }

  const units: Record<string, FleetUnit> = { ...working.fleet.units };
  const activeRuns: Record<string, ServiceRun> = { ...working.services.activeRuns };
  const coachSets = { ...(working.fleet.coachSets ?? {}) };
  const nextTasks: Record<string, ShuntingTask> = {};
  let changed = working.nextEntitySeq !== nextEntitySeq;

  for (const taskId of Object.keys(tasks).sort()) {
    let task = tasks[taskId];
    if (!task) continue;
    const loco = units[task.locomotiveId];
    if (!loco) continue;
    const trainDt = dtSec * TRAIN_SIM_TIME_SCALE * trainTimeScaleFactor(working.settings?.trainTimeScale);

    if (task.phase === 'shunting_pull_out') {
      const roamStep = (SHUNT_TIMING.pullOutMaxSpeedKmh / 3.6) * trainDt;
      const progress = Math.min(task.leg1M, task.progressM + roamStep);
      if (progress >= task.leg1M) {
        task = { ...task, progressM: task.leg1M, phase: 'shunting_reverse', reverseRemainingSec: SHUNT_TIMING.reverseSec, speedKmh: 0 };
      } else {
        task = { ...task, progressM: progress, speedKmh: SHUNT_TIMING.pullOutMaxSpeedKmh };
      }
    } else if (task.phase === 'shunting_reverse') {
      const remaining = task.reverseRemainingSec - trainDt;
      if (remaining <= 0) {
        task = { ...task, phase: 'shunting_approach', reverseRemainingSec: 0, speedKmh: 0 };
      } else {
        task = { ...task, reverseRemainingSec: remaining, speedKmh: 0 };
      }
    } else if (task.phase === 'shunting_approach') {
      // 4B3-FIX4: kecepatan nyata (m/s) dari trainDtSec + perlambatan halus 15 m terakhir.
      const remainingM = Math.max(0, task.totalPathM - task.progressM);
      const approachKmh = shuntApproachSpeedKmh(remainingM);
      const approachStep = (approachKmh / 3.6) * trainDt;
      const progress = Math.min(task.totalPathM, task.progressM + Math.max(approachStep, 0));
      if (progress >= task.totalPathM) {
        task = { ...task, progressM: task.totalPathM, phase: 'coupling', couplingRemainingSec: SHUNT_TIMING.couplingSec, speedKmh: 0 };
      } else {
        // Tick yang melintasi ambang 15 m sudah dihitung berkecepatan creep (≤8 km/j)
        // agar kecepatan yang dilaporkan konsisten dengan posisi sisa di zona lambat.
        const nextRemainingM = Math.max(0, task.totalPathM - progress);
        const effectiveKmh =
          nextRemainingM <= SHUNT_TIMING.approachCreepZoneM
            ? Math.min(approachKmh, shuntApproachSpeedKmh(nextRemainingM))
            : approachKmh;
        task = { ...task, progressM: progress, speedKmh: effectiveKmh };
      }
    } else if (task.phase === 'coupling') {
      const remaining = task.couplingRemainingSec - trainDt;
      if (remaining > 0) {
        task = { ...task, couplingRemainingSec: remaining };
        nextTasks[taskId] = task;
        changed = true;
        continue;
      }
      // Selesai coupling: tautkan gerbong ke lokomotif.
      if (task.serviceRunId) {
        const run = activeRuns[task.serviceRunId];
        if (run) {
          applyCoupling(units, run);
          const frontSForExit = coachFrontS(run.coachIds.length);
      if (task.coachSetId && coachSets[task.coachSetId]) {
            coachSets[task.coachSetId] = {
              ...coachSets[task.coachSetId]!,
              attachedLocomotiveId: loco.id,
              status: 'assigned',
            };
          }
          for (const coachId of run.coachIds) {
            const coach = units[coachId];
            if (coach) units[coachId] = { ...coach, status: 'assigned', attachedLocomotiveId: loco.id };
          }
          const updatedLoco = units[loco.id];
          if (updatedLoco) units[loco.id] = { ...updatedLoco, status: 'assigned' };
          const line = working.services.lines[run.lineId];
          const originStationId = line?.stopStationIds[0] ?? null;
          const approach = originStationId
            ? buildApproachPath(working, run.coachDepotId, originStationId)
            : null;
          if (approach) {
            activeRuns[run.id] = {
              ...run,
              coachTrackIndex: task.coachTrackIndex,
              coachFrontS: frontSForExit,
              locomotiveId: loco.id,
              locoDepotId: run.locoDepotId ?? run.coachDepotId,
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
          } else {
            activeRuns[run.id] = { ...run, phase: 'waiting_loco' };
          }
        }
      } else {
        // coupling manual (coupleCoachSet)
        const set = task.coachSetId ? coachSets[task.coachSetId] : undefined;
        const coachIds = set ? set.coachIds : [];
        const fakeRun: ServiceRun = {
          ...({} as ServiceRun),
          locomotiveId: loco.id,
          coachIds,
        };
        applyCoupling(units, fakeRun);
        for (const coachId of coachIds) {
          const coach = units[coachId];
          if (coach) units[coachId] = { ...coach, status: 'idle', attachedLocomotiveId: loco.id };
        }
        if (set) {
          coachSets[set.id] = { ...set, attachedLocomotiveId: loco.id, status: 'idle' };
        }
        const updatedLoco = units[loco.id];
        if (updatedLoco) units[loco.id] = { ...updatedLoco, status: 'idle' };
      }
      events.push({ type: 'couplingDone', taskId });
      changed = true;
      continue;
    }

    // Sinkronkan fase ServiceRun dengan fase tugas langsir.
    if (task.serviceRunId) {
      const run = activeRuns[task.serviceRunId];
      if (run && run.phase !== task.phase) {
        activeRuns[run.id] = { ...run, phase: task.phase, speedKmh: task.speedKmh };
      }
    }
    nextTasks[taskId] = task;
    changed = true;
  }

  if (!changed) return { state, events };
  const next: GameState = {
    ...working,
    nextEntitySeq,
    fleet: {
      ...working.fleet,
      units,
      coachSets,
      fleetVersion: working.fleet.fleetVersion + 1,
    },
    services: { ...working.services, activeRuns, serviceVersion: working.services.serviceVersion + 1 },
    shuntingTasks: nextTasks,
  };
  return { state: next, events };
}
