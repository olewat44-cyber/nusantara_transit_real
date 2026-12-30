/**
 * electrification/commands.ts — Penanganan 8 Command Tahap 3A:
 * buildLaa, removeLaa, buildGardu, demolishGardu, buildSensor, removeSensor,
 * repairPowerOut, resolvePowerOut (alias).
 *
 * Semua perubahan state murni; validasi memakai helper yang sama dengan UI.
 */

import {
  GARDU_CAPACITY_KVA,
  POWER_OUT_DURATION_MAX_HOURS,
  POWER_OUT_DURATION_MIN_HOURS,
  SENSOR_KINDS,
  SENSOR_RADIUS_M,
  TICKS_PER_HOUR,
} from '../balance';
import type { CommandErrorCode, Phase3ACommand } from '../commands';
import { projectPaceOf } from '../defaults';
import { creditCash, debitCash } from '../economy';
import {
  allocId,
  applySegmentSplit,
  createIdSeq,
  pointAlongPolyline,
  polylineLength,
} from '../network';
import type {
  ConstructionProject,
  ConstructionProjectPayload,
  Coord,
  GameState,
  Gardu,
  PowerOutFault,
  SegLaa,
  Segment,
  SpatialSensor,
} from '../types';
import {
  defaultGarduName,
  defaultSensorName,
  electrificationRemovalCost,
  estimateLaa,
  garduBuildCost,
  garduBuildTicks,
  sensorBuildCost,
  sensorBuildTicks,
  validateGarduName,
  validateSensorName,
} from './cost';
import { recomputeLaaPower, withFaults } from './power';
import { computeInstallLaaQuote } from './autoGardu';
import { resolveGarduPlacement } from './splitForGardu';

export type ElectrificationApplyResult =
  | { readonly ok: true; readonly state: GameState }
  | { readonly ok: false; readonly state: GameState; readonly error: string; readonly code: CommandErrorCode };

function fail(state: GameState, error: string, code: CommandErrorCode): ElectrificationApplyResult {
  return { ok: false, state, error, code };
}

function fundsOk(state: GameState, cost: number): boolean {
  if (state.meta.mode === 'Sandbox' && state.sandbox.unlimitedMoney) return true;
  return state.cash >= cost;
}

function priceMismatch(expected: number | undefined, actual: number): boolean {
  return expected !== undefined && Math.abs(expected - actual) > 1;
}

function projectPendingOn(state: GameState, predicate: (project: ConstructionProject) => boolean): boolean {
  return state.constructionProjects.some(
    (project) => (project.status === 'queued' || project.status === 'active') && predicate(project),
  );
}

function makeProject(
  id: string,
  kind: ConstructionProject['kind'],
  targetId: string | null,
  label: string,
  totalTicks: number,
  cost: number,
  payload: ConstructionProjectPayload,
  tick: number,
): ConstructionProject {
  return {
    id,
    kind,
    targetId,
    label,
    status: 'queued',
    startTick: tick,
    totalTicks,
    remainingTicks: totalTicks,
    cost,
    payload,
  };
}

export function segmentMidpoint(segment: Pick<Segment, 'from' | 'to' | 'geometry'>): Coord {
  const geometry =
    segment.geometry && segment.geometry.length >= 2 ? segment.geometry : [segment.from, segment.to];
  return pointAlongPolyline(geometry, polylineLength(geometry) / 2);
}

export function applyElectrificationCommand(
  state: GameState,
  command: Phase3ACommand,
): ElectrificationApplyResult {
  switch (command.type) {
    case 'buildLaa':
      return handleBuildLaa(state, command.segmentId, command.expectedCost, command.autoPlaceGardu === true);
    case 'removeLaa':
      return handleRemoveLaa(state, command.segmentId);
    case 'buildGardu':
      return handleBuildGardu(state, command);
    case 'demolishGardu':
      return handleDemolishGardu(state, command.garduId);
    case 'buildSensor':
      return handleBuildSensor(state, command);
    case 'removeSensor':
      return handleRemoveSensor(state, command.sensorId);
    case 'repairPowerOut':
    case 'resolvePowerOut':
      return handleRepairPowerOut(state, command.faultId);
    case 'triggerTestPowerOut':
      return handleTriggerTestPowerOut(state, command.segmentId, command.durationTicks);
    case 'clearTestPowerOut':
      return handleClearTestPowerOut(state, command.segmentId, command.faultId);
    default: {
      const exhaustive: never = command;
      return fail(
        state,
        `Command tidak dikenal: ${String((exhaustive as { type?: unknown }).type)}`,
        'invalid-command',
      );
    }
  }
}

// ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
// LAA
// ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━

function handleBuildLaa(
  state: GameState,
  segmentId: string,
  expectedCost: number | undefined,
  autoPlaceGardu: boolean,
): ElectrificationApplyResult {
  const segment = state.segments.find((seg) => seg.id === segmentId);
  if (!segment) return fail(state, 'Segmen rel tidak ditemukan.', 'not-found');
  if (segment.status !== 'active') return fail(state, 'Hanya segmen aktif yang dapat dipasangi LAA.', 'invalid-state');
  if (segment.upgrade !== null) {
    return fail(state, 'Segmen sedang di-upgrade; selesaikan upgrade sebelum memasang LAA.', 'invalid-state');
  }
  if (state.segLaa.some((laa) => laa.segmentId === segmentId && laa.status !== 'removed')) {
    return fail(state, 'Segmen ini sudah memiliki LAA atau proyek LAA.', 'invalid-state');
  }
  if (
    projectPendingOn(
      state,
      (p) => p.kind === 'laa' && p.targetId === segmentId,
    )
  ) {
    return fail(state, 'Sudah ada proyek LAA untuk segmen ini.', 'invalid-state');
  }

  // Kutipan yang sama dengan UI: biaya LAA + gardu otomatis (bila diaktifkan).
  const quote = computeInstallLaaQuote(state, segmentId, { autoPlaceGardu });
  if (priceMismatch(expectedCost, quote.totalCost)) {
    return fail(
      state,
      `Estimasi berubah: Rp${expectedCost ?? 0} → Rp${quote.totalCost}. Tinjau ulang rencana sebelum menyetujui.`,
      'price-mismatch',
    );
  }
  if (!fundsOk(state, quote.totalCost)) {
    return fail(state, 'Kas tidak cukup untuk membiayai pemasangan LAA.', 'insufficient-funds');
  }

  const seq = createIdSeq(state.nextEntitySeq);
  const placement = autoPlaceGardu ? quote.placements[0] : undefined;
  let next = state;
  let fragments: Array<{ readonly segment: Segment; readonly cost: number }>;
  let placementNodeId: string | null = null;
  let placementCoord: Coord | null = null;

  if (placement && placement.mode === 'split') {
    const splitResult = applySegmentSplit(state, segmentId, placement.alongM, {
      seq,
      nodeKind: 'junction',
    });
    if (!splitResult.ok) return fail(state, splitResult.error, 'validation-failed');
    next = splitResult.state;
    const first = next.segments.find((seg) => seg.id === segmentId);
    const second = next.segments.find((seg) => seg.id === splitResult.patch.secondSegmentId);
    if (!first || !second) {
      return fail(state, 'Segmen hasil pemecahan tidak ditemukan.', 'invalid-state');
    }
    // Biaya LAA induk dibagi proporsional ke dua pecahan; jumlahnya eksak.
    const totalLength = Math.max(0, first.lengthM) + Math.max(0, second.lengthM);
    const totalLaaCost = Math.max(0, Math.round(quote.laaCost));
    const firstCost =
      totalLength > 0
        ? Math.round(totalLaaCost * (Math.max(0, first.lengthM) / totalLength))
        : Math.round(totalLaaCost / 2);
    const secondCost = Math.max(0, totalLaaCost - firstCost);
    fragments = [
      { segment: first, cost: firstCost },
      { segment: second, cost: secondCost },
    ];
    placementNodeId = splitResult.patch.nodeId;
    placementCoord = splitResult.patch.splitCoord;
  } else {
    fragments = [{ segment, cost: quote.laaCost }];
    if (placement) {
      const node = state.nodes.find((candidate) => candidate.id === placement.nodeId);
      if (!node) return fail(state, 'Node rel untuk gardu otomatis tidak ditemukan.', 'not-found');
      placementNodeId = node.id;
      placementCoord = node.coord;
    }
  }

  const tick = state.time.totalTick;
  const difficulty = state.meta.difficulty;
  const instant = state.sandbox.instantConstruction;
  const pace = projectPaceOf(state);
  const segLaa: SegLaa[] = [...next.segLaa];
  const projects: ConstructionProject[] = [...next.constructionProjects];

  for (const fragment of fragments) {
    const fragmentSegment = fragment.segment;
    const estimate = estimateLaa(fragmentSegment, difficulty, instant, pace);
    const segLaaId = allocId(seq, 'laa');
    const projectId = allocId(seq, 'prj');
    const project = makeProject(
      projectId,
      'laa',
      fragmentSegment.id,
      `LAA ${Math.round(fragmentSegment.lengthM)} m`,
      estimate.totalTicks,
      fragment.cost,
      { kind: 'laa', segmentId: fragmentSegment.id, segLaaId },
      tick,
    );
    segLaa.push({
      id: segLaaId,
      segmentId: fragmentSegment.id,
      status: 'constructing',
      installedAtTick: null,
      constructionProjectId: projectId,
      powered: false,
      distanceToGarduM: null,
      poweredByGarduId: null,
      buildCost: fragment.cost,
    });
    projects.push(project);
  }

  const gardus: Gardu[] = [...next.gardus];
  if (placementNodeId !== null && placementCoord !== null) {
    const name = defaultGarduName(next.gardus);
    const garduId = allocId(seq, 'gardu');
    const projectId = allocId(seq, 'prj');
    const gardu: Gardu = {
      id: garduId,
      name,
      coord: placementCoord,
      status: 'constructing',
      capacityKva: GARDU_CAPACITY_KVA,
      builtAtTick: null,
      constructionProjectId: projectId,
      nodeId: placementNodeId,
      buildCost: quote.garduUnitCost,
    };
    const project = makeProject(
      projectId,
      'gardu',
      garduId,
      `Gardu ${name}`,
      garduBuildTicks(difficulty, instant, pace),
      quote.garduUnitCost,
      { kind: 'gardu', garduId, nodeId: placementNodeId },
      tick,
    );
    gardus.push(gardu);
    projects.push(project);
  }

  next = {
    ...next,
    nextEntitySeq: seq.next,
    segLaa,
    gardus,
    constructionProjects: projects,
    projectsVersion: next.projectsVersion + 1,
  };
  const debitLabel =
    quote.garduCount > 0
      ? `Pasang LAA ${Math.round(segment.lengthM)} m + ${quote.garduCount} gardu otomatis`
      : `Pasang LAA ${Math.round(segment.lengthM)} m`;
  next = debitCash(next, quote.totalCost, 'laa', debitLabel);
  return { ok: true, state: next };
}

function handleRemoveLaa(state: GameState, segmentId: string): ElectrificationApplyResult {
  const segment = state.segments.find((seg) => seg.id === segmentId);
  if (!segment) return fail(state, 'Segmen rel tidak ditemukan.', 'not-found');
  const activeLaa = state.segLaa.find((laa) => laa.segmentId === segmentId && laa.status === 'active');
  if (!activeLaa) {
    const pending = state.segLaa.some((laa) => laa.segmentId === segmentId && laa.status === 'constructing');
    if (pending) return fail(state, 'LAA segmen ini masih dalam pemasangan.', 'invalid-state');
    return fail(state, 'Tidak ada LAA aktif pada segmen ini.', 'not-found');
  }
  if (projectPendingOn(state, (p) => p.targetId === segmentId)) {
    return fail(state, 'Segmen masih terkait proyek yang berjalan.', 'invalid-state');
  }
  const baseCost =
    activeLaa.buildCost ?? estimateLaa(segment, state.meta.difficulty, state.sandbox.instantConstruction).cost;
  const cost = electrificationRemovalCost(baseCost);
  if (!fundsOk(state, cost)) return fail(state, 'Kas tidak cukup untuk biaya pencabutan LAA.', 'insufficient-funds');

  const nowTick = state.time.totalTick;
  const segLaa = state.segLaa.filter((laa) => laa.id !== activeLaa.id);
  const segments = state.segments.map((seg) =>
    seg.id === segmentId ? { ...seg, electrified: false } : seg,
  );
  const faults = state.faults.map((fault) =>
    fault.status === 'active' && fault.segmentId === segmentId
      ? { ...fault, status: 'resolved' as const, resolvedTick: nowTick }
      : fault,
  );
  let next: GameState = {
    ...state,
    segLaa,
    segments,
    networkVersion: state.networkVersion + 1,
  };
  next = withFaults(next, faults);
  next = recomputeLaaPower(next);
  next = debitCash(next, cost, 'laaRemove', `Cabut LAA ${Math.round(segment.lengthM)} m`);
  return { ok: true, state: next };
}

// ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
// Gardu
// ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━

function handleBuildGardu(
  state: GameState,
  command: Extract<Phase3ACommand, { type: 'buildGardu' }>,
): ElectrificationApplyResult {
  const placement = resolveGarduPlacement(state, {
    coord: command.coord,
    nodeId: command.nodeId,
    segmentId: command.segmentId,
    alongM: command.alongM,
  });
  if (!placement.ok) return fail(state, placement.error, placement.code);

  const nameCheck = validateGarduName(command.name, state.gardus);
  if (!nameCheck.ok) return fail(state, nameCheck.message, 'validation-failed');

  const cost = garduBuildCost(state.meta.difficulty);
  if (priceMismatch(command.expectedCost, cost)) {
    return fail(
      state,
      `Estimasi berubah: Rp${command.expectedCost ?? 0} → Rp${cost}. Tinjau ulang rencana sebelum menyetujui.`,
      'price-mismatch',
    );
  }
  if (!fundsOk(state, cost)) return fail(state, 'Kas tidak cukup untuk membangun gardu.', 'insufficient-funds');

  const seq = createIdSeq(state.nextEntitySeq);
  let next = state;
  let nodeId = placement.nodeId;
  let coord = placement.coord;
  if (placement.split) {
    const splitResult = applySegmentSplit(state, placement.split.segmentId, placement.split.alongM, {
      seq,
      nodeKind: 'junction',
    });
    if (!splitResult.ok) return fail(state, splitResult.error, 'validation-failed');
    next = splitResult.state;
    nodeId = splitResult.patch.nodeId;
    coord = splitResult.patch.splitCoord;
  }

  const name = nameCheck.name.length > 0 ? nameCheck.name : defaultGarduName(next.gardus);
  const garduId = allocId(seq, 'gardu');
  const projectId = allocId(seq, 'prj');
  const gardu: Gardu = {
    id: garduId,
    name,
    coord,
    status: 'constructing',
    capacityKva: GARDU_CAPACITY_KVA,
    builtAtTick: null,
    constructionProjectId: projectId,
    nodeId,
    buildCost: cost,
  };
  const project = makeProject(
    projectId,
    'gardu',
    garduId,
    `Gardu ${name}`,
    garduBuildTicks(state.meta.difficulty, state.sandbox.instantConstruction, projectPaceOf(state)),
    cost,
    { kind: 'gardu', garduId, nodeId },
    state.time.totalTick,
  );
  next = {
    ...next,
    nextEntitySeq: seq.next,
    gardus: [...next.gardus, gardu],
    constructionProjects: [...next.constructionProjects, project],
    projectsVersion: next.projectsVersion + 1,
  };
  next = debitCash(next, cost, 'gardu', `Bangun gardu ${name}`);
  return { ok: true, state: next };
}

function handleDemolishGardu(state: GameState, garduId: string): ElectrificationApplyResult {
  const gardu = state.gardus.find((g) => g.id === garduId);
  if (!gardu) return fail(state, 'Gardu tidak ditemukan.', 'not-found');
  if (gardu.status !== 'active') return fail(state, 'Hanya gardu aktif yang dapat dibongkar.', 'invalid-state');
  if (projectPendingOn(state, (p) => p.targetId === garduId)) {
    return fail(state, 'Gardu masih terkait proyek yang berjalan.', 'invalid-state');
  }
  const baseCost = gardu.buildCost ?? garduBuildCost(state.meta.difficulty);
  const cost = electrificationRemovalCost(baseCost);
  if (!fundsOk(state, cost)) return fail(state, 'Kas tidak cukup untuk biaya pembongkaran gardu.', 'insufficient-funds');

  const nowTick = state.time.totalTick;
  const faults = state.faults.map((fault) =>
    fault.status === 'active' && fault.garduId === garduId
      ? { ...fault, status: 'resolved' as const, resolvedTick: nowTick }
      : fault,
  );
  let next: GameState = {
    ...state,
    gardus: state.gardus.filter((g) => g.id !== garduId),
  };
  next = withFaults(next, faults);
  next = recomputeLaaPower(next);
  next = debitCash(next, cost, 'garduDemolish', `Bongkar gardu ${gardu.name}`);
  return { ok: true, state: next };
}

// ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
// Sensor
// ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━

function handleBuildSensor(
  state: GameState,
  command: Extract<Phase3ACommand, { type: 'buildSensor' }>,
): ElectrificationApplyResult {
  const segment = state.segments.find((seg) => seg.id === command.segmentId);
  if (!segment) return fail(state, 'Segmen rel tidak ditemukan.', 'not-found');
  if (segment.status !== 'active') return fail(state, 'Hanya segmen aktif yang dapat dipasangi sensor.', 'invalid-state');
  const kind = command.kind ?? 'floodAndLandslide';
  if (!SENSOR_KINDS.includes(kind)) return fail(state, 'Jenis sensor tidak dikenal.', 'invalid-command');
  if (
    state.sensors.some(
      (sensor) =>
        sensor.segmentId === command.segmentId && (sensor.active || sensor.installedAtTick === null),
    ) ||
    projectPendingOn(state, (p) => p.kind === 'sensor' && p.payload?.kind === 'sensor' && p.payload.segmentId === command.segmentId)
  ) {
    return fail(state, 'Segmen ini sudah memiliki sensor aktif atau dalam pemasangan.', 'invalid-state');
  }
  const nameCheck = validateSensorName(command.name, state.sensors);
  if (!nameCheck.ok) return fail(state, nameCheck.message, 'validation-failed');

  const cost = sensorBuildCost(state.meta.difficulty);
  if (priceMismatch(command.expectedCost, cost)) {
    return fail(
      state,
      `Estimasi berubah: Rp${command.expectedCost ?? 0} → Rp${cost}. Tinjau ulang rencana sebelum menyetujui.`,
      'price-mismatch',
    );
  }
  if (!fundsOk(state, cost)) return fail(state, 'Kas tidak cukup untuk memasang sensor.', 'insufficient-funds');

  const name = nameCheck.name.length > 0 ? nameCheck.name : defaultSensorName(state.sensors);
  const seq = createIdSeq(state.nextEntitySeq);
  const sensorId = allocId(seq, 'sensor');
  const projectId = allocId(seq, 'prj');
  const coord = command.coord ?? segmentMidpoint(segment);
  const sensor: SpatialSensor = {
    id: sensorId,
    name,
    coord,
    radiusM: SENSOR_RADIUS_M,
    kind,
    active: false,
    installedAtTick: null,
    segmentId: segment.id,
    constructionProjectId: projectId,
    buildCost: cost,
  };
  const project = makeProject(
    projectId,
    'sensor',
    sensorId,
    `Sensor ${name}`,
    sensorBuildTicks(state.meta.difficulty, state.sandbox.instantConstruction, projectPaceOf(state)),
    cost,
    { kind: 'sensor', sensorId, segmentId: segment.id },
    state.time.totalTick,
  );
  let next: GameState = {
    ...state,
    nextEntitySeq: seq.next,
    sensors: [...state.sensors, sensor],
    constructionProjects: [...state.constructionProjects, project],
    projectsVersion: state.projectsVersion + 1,
  };
  next = debitCash(next, cost, 'sensor', `Pasang sensor ${name}`);
  return { ok: true, state: next };
}

function handleRemoveSensor(state: GameState, sensorId: string): ElectrificationApplyResult {
  const sensor = state.sensors.find((s) => s.id === sensorId);
  if (!sensor) return fail(state, 'Sensor tidak ditemukan.', 'not-found');
  if (!sensor.active) return fail(state, 'Hanya sensor aktif yang dapat dicabut.', 'invalid-state');
  if (projectPendingOn(state, (p) => p.targetId === sensorId)) {
    return fail(state, 'Sensor masih terkait proyek yang berjalan.', 'invalid-state');
  }
  const baseCost = sensor.buildCost ?? sensorBuildCost(state.meta.difficulty);
  const cost = electrificationRemovalCost(baseCost);
  if (!fundsOk(state, cost)) return fail(state, 'Kas tidak cukup untuk biaya pencabutan sensor.', 'insufficient-funds');

  let next: GameState = {
    ...state,
    sensors: state.sensors.filter((s) => s.id !== sensorId),
  };
  next = debitCash(next, cost, 'sensorRemove', `Cabut sensor ${sensor.name}`);
  return { ok: true, state: next };
}

// ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
// PowerOut
// ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━

function handleRepairPowerOut(state: GameState, faultId: string): ElectrificationApplyResult {
  const fault = state.faults.find((f) => f.id === faultId);
  if (!fault) return fail(state, 'Gangguan listrik tidak ditemukan.', 'not-found');
  if (fault.status !== 'active') return fail(state, 'Gangguan listrik ini sudah selesai.', 'invalid-state');
  if (!fundsOk(state, fault.repairCost)) {
    return fail(state, 'Kas tidak cukup untuk memperbaiki gangguan listrik.', 'insufficient-funds');
  }
  const nowTick = state.time.totalTick;
  const faults: PowerOutFault[] = state.faults.map((f) =>
    f.id === faultId ? { ...f, status: 'resolved', resolvedTick: nowTick } : f,
  );
  let next = withFaults(state, faults);
  next = recomputeLaaPower(next);
  next = debitCash(next, fault.repairCost, 'powerOutRepair', `Perbaikan gangguan listrik ${fault.id}`);
  return { ok: true, state: next };
}

/** Uji Sandbox/debug: picu powerOut deterministik pada segmen ber-LAA aktif (biaya perbaikan 0). */
function handleTriggerTestPowerOut(
  state: GameState,
  segmentId: string,
  durationTicks: number | undefined,
): ElectrificationApplyResult {
  const segment = state.segments.find((seg) => seg.id === segmentId);
  if (!segment) return fail(state, 'Segmen rel tidak ditemukan.', 'not-found');
  if (segment.status !== 'active') {
    return fail(state, 'Hanya segmen aktif yang dapat diuji powerOut.', 'invalid-state');
  }
  const laa = state.segLaa.find((candidate) => candidate.segmentId === segmentId && candidate.status === 'active');
  if (!laa) return fail(state, 'Segmen belum memiliki LAA aktif untuk diuji powerOut.', 'invalid-state');
  if (state.faults.some((fault) => fault.status === 'active' && fault.segmentId === segmentId)) {
    return fail(state, 'Gangguan listrik sudah aktif di segmen ini.', 'invalid-state');
  }
  const minTicks = POWER_OUT_DURATION_MIN_HOURS * TICKS_PER_HOUR;
  const maxTicks = POWER_OUT_DURATION_MAX_HOURS * TICKS_PER_HOUR;
  const requested =
    typeof durationTicks === 'number' && Number.isFinite(durationTicks) ? Math.round(durationTicks) : minTicks;
  const duration = Math.min(maxTicks, Math.max(minTicks, requested));
  const tick = state.time.totalTick;
  const faultId = `fault-${state.nextEntitySeq}`;
  const fault: PowerOutFault = {
    id: faultId,
    segmentId,
    garduId: laa.poweredByGarduId ?? null,
    startedTick: tick,
    endsTick: tick + duration,
    durationTicks: duration,
    repairCost: 0,
    sensorAssisted: false,
    status: 'active',
    resolvedTick: null,
  };
  let next: GameState = { ...state, nextEntitySeq: state.nextEntitySeq + 1 };
  next = withFaults(next, [...next.faults, fault]);
  next = recomputeLaaPower(next);
  return { ok: true, state: next };
}

/** Uji Sandbox/debug: pulihkan gangguan listrik aktif (per segmen / fault / semua). */
function handleClearTestPowerOut(
  state: GameState,
  segmentId: string | undefined,
  faultId: string | undefined,
): ElectrificationApplyResult {
  const matches = (fault: PowerOutFault): boolean =>
    fault.status === 'active' &&
    (faultId !== undefined ? fault.id === faultId : segmentId !== undefined ? fault.segmentId === segmentId : true);
  const targets = state.faults.filter(matches);
  if (targets.length === 0) {
    return fail(state, 'Tidak ada gangguan listrik aktif untuk dipulihkan.', 'not-found');
  }
  const repairTotal = targets.reduce((sum, fault) => sum + Math.max(0, fault.repairCost), 0);
  if (!fundsOk(state, repairTotal)) {
    return fail(state, 'Kas tidak cukup untuk memulihkan gangguan listrik.', 'insufficient-funds');
  }
  const tick = state.time.totalTick;
  const faults: PowerOutFault[] = state.faults.map((fault) =>
    matches(fault) ? { ...fault, status: 'resolved', resolvedTick: tick } : fault,
  );
  let next = withFaults(state, faults);
  next = recomputeLaaPower(next);
  if (repairTotal > 0) {
    next = debitCash(next, repairTotal, 'powerOutRepair', 'Perbaikan gangguan listrik (uji)');
  }
  return { ok: true, state: next };
}

/** Refund pembatalan proyek Tahap 3A (50% biaya proyek) — dipakai handleCancelProject. */
export function electrificationRefundCategory(): 'laaRefund' {
  return 'laaRefund';
}

/** Ekspor helper untuk pengujian/UI. */
export { creditCash };
