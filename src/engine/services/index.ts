/**
 * services/index.ts — Command handler layanan kereta (Tahap 4B2).
 *
 * Murni & deterministik. Semua perubahan state melalui Command (Worker).
 */

import type { CommandErrorCode, Phase4B2Command } from '../commands';
import { allocId, createIdSeq } from '../network';
import type { ShuntingTask } from '../types';
import type {
  FleetUnit,
  GameState,
  ServiceLine,
  ServiceRun,
  ServiceState,
} from '../types';
import {
  findDepotToStationRoute,
  findMultiStopRoute,
  findRailRouteByNodes,
  stationNodeId,
} from './pathfinding';
import { createShuntingTask } from '../fleet/shunting';
import {
  SERVICE_COLORS,
  SERVICE_TIMING,
  buildApproachPath,
  buildServicePath,
  createInitialServiceState,
  prepareKajjDispatch,
  releaseRunUnits,
  routeToPath,
  selectIdleLocomotiveForKajj,
  stepServicesTick,
  isElectrifiedKrl,
} from './runtime';

export * from './pathfinding';
export * from './runtime';

export type ServiceApplyResult =
  | { readonly ok: true; readonly state: GameState }
  | { readonly ok: false; readonly state: GameState; readonly error: string; readonly code: CommandErrorCode };

function fail(state: GameState, error: string, code: CommandErrorCode): ServiceApplyResult {
  return { ok: false, state, error, code };
}

function pickColor(seq: number, requested?: string): string {
  if (requested && /^#[0-9A-Fa-f]{6}$/.test(requested)) return requested;
  const palette = SERVICE_COLORS;
  return palette[(Math.max(1, seq) - 1) % palette.length] ?? '#2563EB';
}

function withServices(state: GameState, services: ServiceState): GameState {
  return {
    ...state,
    services: { ...services, serviceVersion: services.serviceVersion + 1 },
    fleet: { ...state.fleet, fleetVersion: state.fleet.fleetVersion + 1 },
  };
}

function unitBusyInService(services: ServiceState, unitId: string): boolean {
  for (const run of Object.values(services.activeRuns)) {
    if (run.krlUnitId === unitId) return true;
    if (run.locomotiveId === unitId) return true;
    if (run.coachIds.includes(unitId)) return true;
  }
  return false;
}

export function applyServiceCommand(state: GameState, command: Phase4B2Command): ServiceApplyResult {
  switch (command.type) {
    case 'createKrlLine':
      return handleCreateKrlLine(state, command);
    case 'assignKrlToLine':
      return handleAssignKrlToLine(state, command);
    case 'createAndDispatchKajj':
      return handleCreateAndDispatchKajj(state, command);
    case 'recallService':
    case 'stopService':
      return handleRecall(state, command.runId);
    case 'deleteService':
      return handleDeleteService(state, command.lineId);
    case 'updateServiceName':
      return handleUpdateServiceName(state, command.lineId, command.name);
    default: {
      const exhaustive: never = command;
      return fail(
        state,
        `Command layanan tidak dikenal: ${String((exhaustive as { type?: unknown }).type)}`,
        'invalid-command',
      );
    }
  }
}

function handleCreateKrlLine(
  state: GameState,
  command: Extract<Phase4B2Command, { type: 'createKrlLine' }>,
): ServiceApplyResult {
  const depot = state.depots.find((d) => d.id === command.depotId);
  if (!depot || depot.status !== 'active' || !depot.nodeId) {
    return fail(state, 'Depo KRL tidak ditemukan atau belum aktif.', 'not-found');
  }
  const start = state.stations.find((s) => s.id === command.startStationId);
  const end = state.stations.find((s) => s.id === command.endStationId);
  if (!start || !end) return fail(state, 'Stasiun awal/akhir tidak ditemukan.', 'not-found');
  if (start.id === end.id) return fail(state, 'Stasiun awal dan akhir harus berbeda.', 'validation-failed');
  if (command.krlUnitIds.length === 0) {
    return fail(state, 'Pilih minimal 1 unit KRL (JR205/CLI125) yang menganggur.', 'validation-failed');
  }
  const route = findMultiStopRoute(state, [start.id, end.id], {
    stopMode: 'all_passed',
    requireElectrified: true,
  });
  if (!route.ok) return fail(state, route.error ?? 'Rute KRL tidak valid.', 'validation-failed');

  const depotRoute = findDepotToStationRoute(state, depot.id, start.id);
  if (!depotRoute.ok) {
    return fail(state, 'Depo tidak terhubung dengan jaringan jalur ke stasiun tujuan.', 'invalid-state');
  }

  const seq = createIdSeq(state.nextEntitySeq);
  const lineId = allocId(seq, 'ln');
  const serviceSeq = state.services.nextServiceSeq;
  const name = (command.name ?? '').trim() || `KRL ${start.name} – ${end.name}`;
  const color = pickColor(serviceSeq, command.color);
  const line: ServiceLine = {
    id: lineId,
    name,
    kind: 'krl',
    color,
    stopMode: 'all_passed',
    depotId: depot.id,
    stopStationIds: [start.id, end.id],
    passedStations: route.passedStations,
    routeSegments: routeToPath(route),
    routeLengthM: route.lengthM,
    createdTick: state.time.totalTick,
  };

  const units: Record<string, FleetUnit> = { ...state.fleet.units };
  const activeRuns: Record<string, ServiceRun> = { ...state.services.activeRuns };
  const seen = new Set<string>();
  let index = 0;
  for (const unitId of command.krlUnitIds) {
    if (seen.has(unitId)) return fail(state, 'Unit KRL ganda dalam daftar.', 'validation-failed');
    seen.add(unitId);
    const unit = units[unitId];
    if (!unit) return fail(state, 'Unit KRL tidak ditemukan.', 'not-found');
    if (unit.category !== 'krl' || !isElectrifiedKrl(state, unit.modelId)) {
      return fail(state, 'Hanya KRL listrik (JR205/CLI125) yang dapat membuat line KRL.', 'invalid-state');
    }
    if (unit.status !== 'idle') {
      return fail(state, `${unit.name} belum menganggur (idle).`, 'invalid-state');
    }
    if (unitBusyInService(state.services, unitId)) {
      return fail(state, `${unit.name} sudah ditugaskan ke layanan lain.`, 'invalid-state');
    }
    const unitDepotRoute = findDepotToStationRoute(state, unit.depotId, start.id);
    if (!unitDepotRoute.ok) {
      return fail(state, 'Depo tidak terhubung dengan jaringan jalur ke stasiun tujuan.', 'invalid-state');
    }
    const pathSegments = routeToPath(unitDepotRoute);
    const pathStops =
      unitDepotRoute.lengthM > 0 ? [{ stationId: start.id, arcM: unitDepotRoute.lengthM, isStop: true }] : [];
    const runId = allocId(seq, 'sv');
    activeRuns[runId] = {
      id: runId,
      lineId,
      name,
      kind: 'krl',
      color,
      krlUnitId: unitId,
      locomotiveId: null,
      coachIds: [],
      coachDepotId: unit.depotId,
      locoDepotId: null,
      phase: 'hauling_out',
      phaseRemainingSec: 0,
      direction: 1,
      pathKind: 'to_origin',
      pathSegments,
      pathStops,
      pathLengthM: unitDepotRoute.lengthM,
      pathArcM: 0,
      directionArc: 1,
      speedKmh: 0,
      targetSpeedKmh: 0,
      routeIndex: 0,
      currentSegmentId: pathSegments[0]?.segmentId ?? null,
      currentArcM: 0,
      nextStopStationId: start.id,
      lastPassedStationId: null,
      blockingReason: null,
      awaitingLocoReason: null,
      departureDelaySec: index * SERVICE_TIMING.krlHeadwaySec,
    };
    units[unitId] = { ...unit, status: 'assigned' };
    index += 1;
  }

  const next: GameState = {
    ...state,
    nextEntitySeq: seq.next,
    fleet: { ...state.fleet, units },
    services: {
      lines: { ...state.services.lines, [lineId]: line },
      activeRuns,
      nextServiceSeq: serviceSeq + 1,
      serviceVersion: state.services.serviceVersion + 1,
    },
  };
  return { ok: true, state: next };
}

function handleAssignKrlToLine(
  state: GameState,
  command: Extract<Phase4B2Command, { type: 'assignKrlToLine' }>,
): ServiceApplyResult {
  const line = state.services.lines[command.lineId];
  if (!line) return fail(state, 'Line KRL tidak ditemukan.', 'not-found');
  if (line.kind !== 'krl') return fail(state, 'Line ini bukan line KRL.', 'invalid-state');
  if (command.krlUnitIds.length === 0) return fail(state, 'Pilih minimal 1 unit KRL.', 'validation-failed');
  const originStationId = line.stopStationIds[0];
  if (!originStationId) return fail(state, 'Line tidak memiliki stasiun awal.', 'invalid-state');
  const seq = createIdSeq(state.nextEntitySeq);
  const units: Record<string, FleetUnit> = { ...state.fleet.units };
  const activeRuns: Record<string, ServiceRun> = { ...state.services.activeRuns };
  const existingRuns = Object.values(activeRuns).filter((r) => r.lineId === line.id).length;
  let index = existingRuns;
  for (const unitId of command.krlUnitIds) {
    const unit = units[unitId];
    if (!unit) return fail(state, 'Unit KRL tidak ditemukan.', 'not-found');
    if (unit.category !== 'krl') return fail(state, 'Hanya KRL listrik yang dapat ditugaskan ke line KRL.', 'invalid-state');
    if (unit.status !== 'idle') return fail(state, `${unit.name} belum menganggur (idle).`, 'invalid-state');
    if (unitBusyInService(state.services, unitId)) {
      return fail(state, `${unit.name} sudah ditugaskan ke layanan lain.`, 'invalid-state');
    }
    const depotRoute = findDepotToStationRoute(state, unit.depotId, originStationId);
    if (!depotRoute.ok) {
      return fail(state, 'Depo tidak terhubung dengan jaringan jalur ke stasiun tujuan.', 'invalid-state');
    }
    const runId = allocId(seq, 'sv');
    const pathSegments = routeToPath(depotRoute);
    activeRuns[runId] = {
      id: runId,
      lineId: line.id,
      name: line.name,
      kind: 'krl',
      color: line.color,
      krlUnitId: unitId,
      locomotiveId: null,
      coachIds: [],
      coachDepotId: unit.depotId,
      locoDepotId: null,
      phase: 'hauling_out',
      phaseRemainingSec: 0,
      direction: 1,
      pathKind: 'to_origin',
      pathSegments,
      pathStops: depotRoute.lengthM > 0 ? [{ stationId: originStationId, arcM: depotRoute.lengthM, isStop: true }] : [],
      pathLengthM: depotRoute.lengthM,
      pathArcM: 0,
      directionArc: 1,
      speedKmh: 0,
      targetSpeedKmh: 0,
      routeIndex: 0,
      currentSegmentId: pathSegments[0]?.segmentId ?? null,
      currentArcM: 0,
      nextStopStationId: originStationId,
      lastPassedStationId: null,
      blockingReason: null,
      awaitingLocoReason: null,
      departureDelaySec: index * SERVICE_TIMING.krlHeadwaySec,
    };
    units[unitId] = { ...unit, status: 'assigned' };
    index += 1;
  }
  return {
    ok: true,
    state: {
      ...state,
      nextEntitySeq: seq.next,
      fleet: { ...state.fleet, units },
      services: { ...state.services, activeRuns, serviceVersion: state.services.serviceVersion + 1 },
    },
  };
}

function handleCreateAndDispatchKajj(
  state: GameState,
  command: Extract<Phase4B2Command, { type: 'createAndDispatchKajj' }>,
): ServiceApplyResult {
  const coachSetId = command.coachSetId ?? null;
  const rawCoachIds: ReadonlyArray<string> = coachSetId
    ? (state.fleet.coachSets?.[coachSetId]?.coachIds ?? [])
    : (command.coachIds ?? []);
  const coachIds = [...new Set(rawCoachIds)];
  if (coachSetId && !state.fleet.coachSets?.[coachSetId]) {
    return fail(state, 'Rangkaian gerbong tidak ditemukan.', 'not-found');
  }
  if (coachIds.length < 1 || coachIds.length > SERVICE_TIMING.maxCoachesPerKajj) {
    return fail(state, `Jumlah gerbong dinas KAJJ harus 1..${SERVICE_TIMING.maxCoachesPerKajj}.`, 'validation-failed');
  }
  if (coachIds.length !== rawCoachIds.length) {
    return fail(state, 'Daftar gerbong berisi id ganda.', 'validation-failed');
  }
  let coachDepotId: string | null = coachSetId
    ? (state.fleet.coachSets?.[coachSetId]?.depotId ?? null)
    : null;
  for (const coachId of coachIds) {
    const coach = state.fleet.units[coachId];
    if (!coach) return fail(state, 'Gerbong tidak ditemukan.', 'not-found');
    if (coach.category !== 'coach') return fail(state, `${coach.name} bukan gerbong penumpang.`, 'invalid-state');
    if (coach.status !== 'idle' && coach.status !== 'shunting') {
      if (coach.status !== 'assigned') return fail(state, `${coach.name} belum menganggur (idle).`, 'invalid-state');
    }
    if (unitBusyInService(state.services, coachId)) {
      return fail(state, `${coach.name} sudah dipakai layanan lain.`, 'invalid-state');
    }
    if (coachDepotId === null) coachDepotId = coach.depotId;
    else if (coachDepotId !== coach.depotId) {
      return fail(state, 'Semua gerbong harus berada di depo yang sama.', 'validation-failed');
    }
  }
  if (!coachDepotId) return fail(state, 'Gerbong tidak ditemukan.', 'not-found');
  const depot = state.depots.find((d) => d.id === coachDepotId);
  if (!depot || !depot.nodeId) return fail(state, 'Depo gerbong tidak terhubung ke rel.', 'invalid-state');

  const stopStationIds: string[] = [];
  for (const id of command.stopStationIds) {
    if (stopStationIds[stopStationIds.length - 1] !== id) stopStationIds.push(id);
  }
  if (stopStationIds.length < 2) {
    return fail(state, 'Minimal 2 stasiun pemberhentian diperlukan.', 'validation-failed');
  }
  const uniqueStops = new Set(stopStationIds);
  if (uniqueStops.size < 2) {
    return fail(state, 'Minimal 2 stasiun pemberhentian berbeda diperlukan.', 'validation-failed');
  }
  for (const stationId of stopStationIds) {
    if (!state.stations.some((s) => s.id === stationId)) {
      return fail(state, 'Stasiun pemberhentian tidak ditemukan.', 'not-found');
    }
  }
  const route = findMultiStopRoute(state, stopStationIds, { stopMode: 'manual' });
  if (!route.ok) return fail(state, route.error ?? 'Rute dinas KAJJ tidak valid.', 'validation-failed');
  const originStationId = stopStationIds[0] as string;
  const depotRoute = findDepotToStationRoute(state, coachDepotId, originStationId);
  if (!depotRoute.ok) {
    return fail(state, 'Depo tidak terhubung dengan jaringan jalur ke stasiun tujuan.', 'invalid-state');
  }

  const seq = createIdSeq(state.nextEntitySeq);
  const lineId = allocId(seq, 'ln');
  const runId = allocId(seq, 'sv');
  const serviceSeq = state.services.nextServiceSeq;
  const name = (command.name ?? '').trim() || `KA ${100 + serviceSeq}`;
  const color = pickColor(serviceSeq, command.color);
  const line: ServiceLine = {
    id: lineId,
    name,
    kind: 'kajj',
    color,
    stopMode: 'manual',
    depotId: coachDepotId,
    stopStationIds,
    passedStations: route.passedStations,
    routeSegments: routeToPath(route),
    routeLengthM: route.lengthM,
    createdTick: state.time.totalTick,
  };

  // Reservasi gerbong: lewat run (coachIds); unit TETAP 'idle' agar tetap terlihat terparkir.
  const units: Record<string, FleetUnit> = { ...state.fleet.units };
  for (const coachId of coachIds) {
    const coach = units[coachId];
    if (coach && coach.attachedLocomotiveId !== null) {
      units[coachId] = { ...coach, attachedLocomotiveId: null };
    }
  }

  const baseRun: ServiceRun = {
    id: runId,
    lineId,
    name,
    kind: 'kajj',
    color,
    krlUnitId: null,
    locomotiveId: null,
    coachIds,
    coachSetId,
    coachDepotId,
    locoDepotId: null,
    phase: 'waiting_loco',
    phaseRemainingSec: 0,
    direction: 1,
    pathKind: 'to_origin',
    pathSegments: [],
    pathStops: [],
    pathLengthM: 0,
    pathArcM: 0,
    directionArc: 1,
    speedKmh: 0,
    targetSpeedKmh: 0,
    routeIndex: 0,
    currentSegmentId: null,
    currentArcM: 0,
    nextStopStationId: originStationId,
    lastPassedStationId: null,
    blockingReason: null,
    awaitingLocoReason: `Menunggu lokomotif diesel menganggur (kapasitas ≥ ${coachIds.length} gerbong)`,
    departureDelaySec: 0,
  };

  const pick = selectIdleLocomotiveForKajj(state, coachIds, coachDepotId);
  let run = baseRun;
  if (pick.loco) {
    const tempState: GameState = { ...state, fleet: { ...state.fleet, units } };
    run = prepareKajjDispatch(tempState, baseRun, pick.loco, pick.sameDepot, pick.route, units);
  }

  const coachSets = { ...(state.fleet.coachSets ?? {}) };
  if (coachSetId && coachSets[coachSetId]) {
    coachSets[coachSetId] = {
      ...coachSets[coachSetId]!,
      status: run.phase === 'waiting_loco' ? 'awaiting_pickup' : 'awaiting_pickup',
      attachedLocomotiveId: null,
    };
  }
  if (run.locomotiveId && run.phase === 'shunting_pull_out') {
    const loco = units[run.locomotiveId];
    if (loco) units[loco.id] = { ...loco, status: 'shunting' };
  }
  let nextEntitySeq = seq.next;
  const shuntingTasks: Record<string, ShuntingTask> = {
    ...(state.shuntingTasks ?? {}),
  };
  if (run.kind === 'kajj' && run.locomotiveId && run.phase === 'shunting_pull_out') {
    const loco = units[run.locomotiveId];
    if (loco) {
      units[loco.id] = { ...loco, status: 'shunting' };
      const createdTask = createShuntingTask(
        { ...state, nextEntitySeq },
        {
          kind: 'kajj_pickup',
          locomotive: loco,
          depotId: run.coachDepotId,
          coachSetId: run.coachSetId ?? null,
          coachIds: run.coachIds,
          serviceRunId: run.id,
        },
      );
      shuntingTasks[createdTask.task.id] = createdTask.task;
      nextEntitySeq = createdTask.nextSeq;
    }
  }
  const next: GameState = {
    ...state,
    nextEntitySeq,
    fleet: { ...state.fleet, units, coachSets },
    services: {
      lines: { ...state.services.lines, [lineId]: line },
      activeRuns: { ...state.services.activeRuns, [runId]: run },
      nextServiceSeq: serviceSeq + 1,
      serviceVersion: state.services.serviceVersion + 1,
    },
    shuntingTasks,
  };
  return { ok: true, state: next };
}

function handleRecall(state: GameState, runId: string): ServiceApplyResult {
  const run = state.services.activeRuns[runId];
  if (!run) return fail(state, 'Dinas kereta tidak ditemukan.', 'not-found');
  const units: Record<string, FleetUnit> = { ...state.fleet.units };
  const activeRuns: Record<string, ServiceRun> = { ...state.services.activeRuns };
  if (
    run.phase === 'waiting_loco' ||
    run.phase === 'shunting_pull_out' ||
    run.phase === 'shunting_reverse' ||
    run.phase === 'shunting_approach'
  ) {
    releaseRunUnits(units, run);
    delete activeRuns[runId];
    const tasks = { ...(state.shuntingTasks ?? {}) };
    for (const [tid, task] of Object.entries(tasks)) {
      if (task.serviceRunId === runId) delete tasks[tid];
    }
    const coachSets = { ...(state.fleet.coachSets ?? {}) };
    if (run.coachSetId && coachSets[run.coachSetId]) {
      coachSets[run.coachSetId] = { ...coachSets[run.coachSetId]!, status: 'idle', attachedLocomotiveId: null };
    }
    return {
      ok: true,
      state: withServices(
        { ...state, fleet: { ...state.fleet, units, coachSets }, shuntingTasks: tasks },
        { ...state.services, activeRuns },
      ),
    };
  }
  if (run.phase === 'returning_to_depot') return { ok: true, state };
  const line = state.services.lines[run.lineId];
  const fallbackStation = line?.stopStationIds[0] ?? null;
  const targetStationId =
    run.nextStopStationId ??
    fallbackStation ??
    line?.stopStationIds[line.stopStationIds.length - 1] ??
    null;
  const stationNode = targetStationId ? stationNodeId(state, targetStationId) : null;
  const depotNode =
    state.depots.find((d) => d.id === run.coachDepotId)?.nodeId ?? null;
  let route = stationNode && depotNode ? findRailRouteByNodes(state, stationNode, depotNode) : null;
  if (!route || !route.ok) {
    const fallback = line?.stopStationIds[line.stopStationIds.length - 1];
    const node = fallback ? stationNodeId(state, fallback) : null;
    route = node && depotNode ? findRailRouteByNodes(state, node, depotNode) : null;
  }
  if (!route || !route.ok) {
    return fail(state, 'Rute kembali ke depo tidak ditemukan.', 'invalid-state');
  }
  const segments = routeToPath(route);
  activeRuns[runId] = {
    ...run,
    phase: 'returning_to_depot',
    phaseRemainingSec: 0,
    pathKind: 'to_depot',
    pathSegments: segments,
    pathStops: [],
    pathLengthM: route.lengthM,
    pathArcM: 0,
    directionArc: 1,
    speedKmh: 0,
    targetSpeedKmh: 0,
    blockingReason: null,
  };
  return { ok: true, state: withServices({ ...state, fleet: { ...state.fleet, units } }, { ...state.services, activeRuns }) };
}

function handleDeleteService(state: GameState, lineId: string): ServiceApplyResult {
  const line = state.services.lines[lineId];
  if (!line) return fail(state, 'Layanan tidak ditemukan.', 'not-found');
  const units: Record<string, FleetUnit> = { ...state.fleet.units };
  const activeRuns: Record<string, ServiceRun> = { ...state.services.activeRuns };
  for (const [runId, run] of Object.entries(activeRuns)) {
    if (run.lineId !== lineId) continue;
    releaseRunUnits(units, run);
    delete activeRuns[runId];
  }
  const lines = { ...state.services.lines };
  delete lines[lineId];
  return {
    ok: true,
    state: withServices(
      { ...state, fleet: { ...state.fleet, units } },
      { ...state.services, lines, activeRuns },
    ),
  };
}

function handleUpdateServiceName(state: GameState, lineId: string, rawName: string): ServiceApplyResult {
  const line = state.services.lines[lineId];
  if (!line) return fail(state, 'Layanan tidak ditemukan.', 'not-found');
  const name = rawName.trim().slice(0, 48);
  if (name.length === 0) return fail(state, 'Nama layanan tidak boleh kosong.', 'validation-failed');
  const lines = { ...state.services.lines, [lineId]: { ...line, name } };
  const activeRuns: Record<string, ServiceRun> = {};
  for (const [runId, run] of Object.entries(state.services.activeRuns)) {
    activeRuns[runId] = run.lineId === lineId ? { ...run, name } : run;
  }
  return {
    ok: true,
    state: withServices(state, { ...state.services, lines, activeRuns }),
  };
}

export { createInitialServiceState, stepServicesTick };
export { buildServicePath, buildApproachPath };
