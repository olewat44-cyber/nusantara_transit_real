/**
 * inspector.ts — Pembangun data baca-saja Panel Inspeksi Rel (murni & deterministik).
 *
 * Menurunkan seluruh informasi satu segmen rel dari GameState: spesifikasi & mode blok,
 * konektivitas ujung, status LAA/gardu/powerOut, sensor, daftar kereta yang mengisi blok /
 * memesan rute / memegang token / mengantre, ringkasan aspek sinyal, serta proyek aktif.
 * Tidak menyentuh DOM/random/waktu nyata; tidak mengubah state.
 */

import { MAX_DEPOT_TRACKS } from './balance';
import {
  bfsReachable,
  estimateUpgradeCorridor,
  findCorridorFromSegment,
  hasAlternativePath,
  projectCoversSegment,
} from './network';
import { computeAllSignalAspects, evaluateSignalAspect } from './signaling/aspects';
import { canUpgradeDepot, depotSlotCapacity, depotTrackCount } from './stations';
import { blockModeForSegment } from './signaling/blocks';
import type {
  Block,
  BlockMode,
  ConstructionProject,
  Coord,
  DepotInspectorData,
  DepotInspectorProject,
  DepotInspectorSignal,
  GameState,
  ProbeTrain,
  Segment,
  SignalRoute,
  TrackInspectorCorridorInfo,
  TrackInspectorData,
  TrackInspectorEndpoint,
  TrackInspectorLaaState,
  TrackInspectorPowerOut,
  TrackInspectorProject,
  TrackInspectorSensorState,
  TrackInspectorSignalSummary,
  TrackTrafficItem,
  TrackTrafficRole,
} from './types';

const DEFAULT_BLOCK_MODE_CONVENTIONAL: BlockMode = 'conventional';

function progressOf(project: Pick<ConstructionProject, 'remainingTicks' | 'totalTicks'>): number {
  if (project.totalTicks <= 0) return 1;
  const done = 1 - project.remainingTicks / project.totalTicks;
  return Math.min(1, Math.max(0, done));
}

function projectOf(project: ConstructionProject, kind: TrackInspectorProject['kind']): TrackInspectorProject {
  return {
    projectId: project.id,
    kind,
    status: project.status === 'active' ? 'active' : 'queued',
    label: project.label,
    progress: progressOf(project),
    remainingTicks: Math.max(0, project.remainingTicks),
    totalTicks: Math.max(0, project.totalTicks),
    cost: project.cost,
  };
}

function isPending(project: ConstructionProject): boolean {
  return project.status === 'queued' || project.status === 'active';
}

function endpointOf(state: GameState, nodeId: string, fallbackCoord: Coord): TrackInspectorEndpoint {
  const node = state.nodes.find((n) => n.id === nodeId) ?? null;
  let name: string | null = null;
  if (node?.stationId) {
    name = state.stations.find((st) => st.id === node.stationId)?.name ?? null;
  } else if (node?.depotId) {
    name = state.depots.find((dp) => dp.id === node.depotId)?.name ?? null;
  }
  return {
    nodeId,
    kind: node ? node.kind : null,
    name,
    coord: node ? node.coord : fallbackCoord,
  };
}

function blockModeOf(state: GameState, segment: Segment, blocks: ReadonlyArray<Block>): BlockMode | null {
  const first = blocks[0];
  if (first) return first.blockMode;
  if (segment.status !== 'active') {
    return segment.tracks === 1 ? 'single-track-token' : DEFAULT_BLOCK_MODE_CONVENTIONAL;
  }
  return blockModeForSegment(state, segment);
}

function trafficItem(
  probe: ProbeTrain | undefined,
  trainId: string,
  role: TrackTrafficRole,
  blockId: string,
  blockMode: BlockMode | null,
  routeStatus: 'active' | 'pending' | null,
  fallbackClass: ProbeTrain['serviceClass'],
  direction: 1 | -1,
): TrackTrafficItem {
  return {
    trainId,
    name: probe?.name ?? trainId,
    trainClass: probe?.serviceClass ?? fallbackClass,
    propulsion: probe?.propulsion ?? (fallbackClass === 'KAJJ' ? 'diesel' : 'electric'),
    role,
    speedKmh: probe ? Math.round(probe.speedMs * 3.6) : 0,
    direction: (probe ? probe.direction : direction) === 1 ? 'forward' : 'backward',
    blockId: role === 'occupied' ? (probe?.blockId ?? blockId) : blockId,
    routeStatus,
    blockMode,
  };
}

function routeBlockIds(route: SignalRoute, probe: ProbeTrain | undefined): ReadonlyArray<string> {
  const steps = route.steps;
  if (steps.length === 0) return [];
  if (route.status === 'active') {
    const lo = Math.max(0, route.firstReservedIndex);
    const hi = Math.min(steps.length - 1, route.reservedUpToIndex);
    const ids: string[] = [];
    for (let i = lo; i <= hi; i += 1) {
      const step = steps[i];
      if (step) ids.push(step.blockId);
    }
    return ids;
  }
  void probe;
  return steps.map((step) => step.blockId);
}

/** Bangun data Panel Inspeksi Rel untuk satu segmen (null bila segmen tidak ditemukan). */
export function buildTrackInspectorData(state: GameState, segmentId: string): TrackInspectorData | null {
  const segment = state.segments.find((seg) => seg.id === segmentId);
  if (!segment) return null;

  const blocks = state.signaling.blocks.filter((block) => block.segmentId === segmentId);
  const blockIds = new Set(blocks.map((block) => block.id));
  const blockById = new Map(state.signaling.blocks.map((block) => [block.id, block]));
  const blockMode = blockModeOf(state, segment, blocks);

  // ── Proyek aktif terkait segmen ─────────────────────────────────────────────
  const projects = state.constructionProjects;
  const upgradeProjectRaw = projects.find(
    (p) =>
      isPending(p) &&
      p.kind === 'upgradeTrack' &&
      (p.targetId === segmentId || projectCoversSegment(p, segmentId)),
  );
  const laaProjectRaw = projects.find(
    (p) =>
      isPending(p) && p.kind === 'laa' && p.payload?.kind === 'laa' && p.payload.segmentId === segmentId,
  );
  const sensorProjectRaw = projects.find(
    (p) =>
      isPending(p) && p.kind === 'sensor' && p.payload?.kind === 'sensor' && p.payload.segmentId === segmentId,
  );

  // ── LAA & powerOut ──────────────────────────────────────────────────────────
  const segLaa = state.segLaa.find((laa) => laa.segmentId === segmentId && laa.status !== 'removed') ?? null;
  const activeFault =
    state.faults.find((fault) => fault.status === 'active' && fault.segmentId === segmentId) ?? null;
  const powerOut: TrackInspectorPowerOut = {
    active: activeFault !== null,
    faultId: activeFault?.id ?? null,
    remainingTicks: activeFault ? Math.max(0, activeFault.endsTick - state.time.totalTick) : null,
    repairCost: activeFault?.repairCost ?? null,
  };
  const laaStatus: TrackInspectorLaaState['status'] = segLaa
    ? segLaa.status === 'active'
      ? 'active'
      : 'constructing'
    : 'none';
  const laa: TrackInspectorLaaState = {
    status: laaStatus,
    powered: laaStatus === 'active' && segLaa?.powered === true && !powerOut.active,
    garduId: segLaa?.poweredByGarduId ?? null,
    distanceToGarduM: segLaa?.distanceToGarduM ?? null,
    buildCost: segLaa?.buildCost ?? 0,
    progress: laaProjectRaw ? progressOf(laaProjectRaw) : laaStatus === 'active' ? 1 : null,
    remainingTicks: laaProjectRaw ? Math.max(0, laaProjectRaw.remainingTicks) : null,
    totalTicks: laaProjectRaw ? Math.max(0, laaProjectRaw.totalTicks) : null,
  };

  // ── Sensor ──────────────────────────────────────────────────────────────────
  const segSensor =
    state.sensors.find((sensor) => sensor.segmentId === segmentId && (sensor.active || sensor.constructionProjectId !== null)) ??
    null;
  const sensorStatus: TrackInspectorSensorState['status'] = segSensor
    ? segSensor.active
      ? 'active'
      : 'constructing'
    : sensorProjectRaw
      ? 'constructing'
      : 'none';
  const sensor: TrackInspectorSensorState = {
    status: sensorStatus,
    sensorId: segSensor?.id ?? null,
    name: segSensor?.name ?? null,
    kind: segSensor?.kind ?? null,
    buildCost: segSensor?.buildCost ?? 0,
    progress: sensorProjectRaw
      ? progressOf(sensorProjectRaw)
      : sensorStatus === 'active'
        ? 1
        : null,
    remainingTicks: sensorProjectRaw ? Math.max(0, sensorProjectRaw.remainingTicks) : null,
    totalTicks: sensorProjectRaw ? Math.max(0, sensorProjectRaw.totalTicks) : null,
  };

  // ── Kereta: occupied / reserved / token-owner / queued ─────────────────────
  const probeById = new Map(state.signaling.testProbes.map((probe) => [probe.id, probe]));
  const traffic: TrackTrafficItem[] = [];
  const seen = new Set<string>();
  const pushItem = (item: TrackTrafficItem): void => {
    const key = `${item.role}:${item.trainId}:${item.blockId}`;
    if (seen.has(key)) return;
    seen.add(key);
    traffic.push(item);
  };

  // 1) Sedang mengisi blok segmen ini.
  for (const probe of state.signaling.testProbes) {
    if (probe.status === 'arrived') continue;
    if (!blockIds.has(probe.blockId)) continue;
    pushItem(
      trafficItem(
        probe,
        probe.id,
        'occupied',
        probe.blockId,
        blockById.get(probe.blockId)?.blockMode ?? blockMode,
        null,
        probe.serviceClass,
        probe.direction,
      ),
    );
  }

  // 2) Sudah memesan rute interlocking aktif/menunggu yang melewati blok segmen ini.
  for (const route of state.signaling.routes) {
    if (route.status !== 'active' && route.status !== 'pending') continue;
    const probe = probeById.get(route.trainId);
    const reserved = routeBlockIds(route, probe);
    const inSegment = reserved.filter((id) => blockIds.has(id));
    if (inSegment.length === 0) continue;
    const firstBlockId = inSegment[0] as string;
    pushItem(
      trafficItem(
        probe,
        route.trainId,
        'reserved',
        firstBlockId,
        blockById.get(firstBlockId)?.blockMode ?? blockMode,
        route.status,
        route.priorityClass,
        probe?.direction ?? 1,
      ),
    );
  }

  // 3) Token single track: pemegang token & antrean.
  const section = state.signaling.singleTrackSections.find((s) => s.segmentId === segmentId) ?? null;
  if (section) {
    const ownerId = section.tokenOwnerTrainId;
    if (ownerId) {
      const owner = probeById.get(ownerId);
      pushItem(
        trafficItem(
          owner,
          ownerId,
          'token-owner',
          section.blockId,
          blockById.get(section.blockId)?.blockMode ?? blockMode,
          null,
          'KRL',
          owner?.direction ?? 1,
        ),
      );
    }
    for (const route of state.signaling.routes) {
      if (route.status !== 'active' && route.status !== 'pending') continue;
      if (route.trainId === ownerId) continue;
      if (!route.steps.some((step) => step.blockId === section.blockId)) continue;
      const probe = probeById.get(route.trainId);
      pushItem(
        trafficItem(
          probe,
          route.trainId,
          'queued',
          section.blockId,
          blockById.get(section.blockId)?.blockMode ?? blockMode,
          route.status,
          route.priorityClass,
          probe?.direction ?? 1,
        ),
      );
    }
  }

  // ── Ringkasan aspek sinyal segmen ───────────────────────────────────────────
  let green = 0;
  let yellow = 0;
  let red = 0;
  for (const signal of state.signaling.signals) {
    const governs = signal.governedBlockIds.some((id) => blockIds.has(id));
    const branches = signal.branchBlockIds.some((id) => blockIds.has(id));
    if (signal.segmentId !== segmentId && !governs && !branches) continue;
    const detail = evaluateSignalAspect(state, signal.id);
    if (detail.aspect === 'green') green += 1;
    else if (detail.aspect === 'yellow') yellow += 1;
    else red += 1;
  }
  const degradedArea =
    state.signaling.signalDegradedAreas.find(
      (area) => area.status === 'active' && area.affectedSegmentIds.includes(segmentId),
    ) ?? null;
  const signalSummary: TrackInspectorSignalSummary = {
    green,
    yellow,
    red,
    signalDegraded: degradedArea !== null,
    degradedAreaId: degradedArea?.id ?? null,
  };

  // ── Koridor upgrade (melewati gardu inline) ──────────────────────────────────
  const corridorRaw = findCorridorFromSegment(state, segmentId);
  let corridor: TrackInspectorCorridorInfo | null = null;
  if (corridorRaw) {
    const corridorEst = estimateUpgradeCorridor(state, corridorRaw);
    corridor = {
      ...corridorRaw,
      totalUpgradeLengthM: corridorEst.totalUpgradeLengthM,
      upgradeBaseCost: corridorEst.baseCost,
      upgradeLaaAdjustment: corridorEst.laaAdjustment,
      upgradeTotalCost: corridorEst.totalCost,
      upgradeDaysOpen: corridorEst.daysOpen,
      upgradeDaysClosed: corridorEst.daysClosed,
      closeTrackAllowed: corridorEst.closeTrackAllowed,
    };
  }

  return {
    segmentId,
    blockMode,
    endpoints: {
      from: endpointOf(state, segment.fromNodeId, segment.from),
      to: endpointOf(state, segment.toNodeId, segment.to),
    },
    laa,
    sensor,
    powerOut,
    traffic,
    signalSummary,
    upgradeProject: upgradeProjectRaw ? projectOf(upgradeProjectRaw, 'upgradeTrack') : null,
    laaProject: laaProjectRaw ? projectOf(laaProjectRaw, 'laa') : null,
    sensorProject: sensorProjectRaw ? projectOf(sensorProjectRaw, 'sensor') : null,
    closeUpgradeAllowed: hasAlternativePath(
      state.nodes,
      state.segments,
      segment.fromNodeId,
      segment.toNodeId,
      segment.id,
    ),
    singleTrackSectionId: section?.id ?? null,
    corridor,
  };
}

// ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
// Panel Inspeksi Depo (FX-2)
// ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━

function depotProjectOf(
  project: ConstructionProject,
  targetTracks: number | null,
): DepotInspectorProject {
  return {
    targetTracks,
    progress: progressOf(project),
    remainingTicks: project.remainingTicks,
    totalTicks: project.totalTicks,
  };
}

/** Bangun data baca-saja Panel Info Depo dari GameState (murni & deterministik). */
export function buildDepotInspectorData(state: GameState, depotId: string): DepotInspectorData | null {
  const depot = state.depots.find((candidate) => candidate.id === depotId);
  if (!depot) return null;
  const tracks = depotTrackCount(depot);
  const capacity = depotSlotCapacity(depot);
  const units = Object.values(state.fleet.units)
    .filter((unit) => unit.depotId === depotId && unit.status !== 'retired')
    .slice()
    .sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  const deliveringCount = units.filter((unit) => unit.status === 'delivering').length;
  const usedSlots = units.length;

  const connectedStationIds: string[] = [];
  if (depot.nodeId) {
    const reached = bfsReachable(state.nodes, state.segments, depot.nodeId);
    for (const station of state.stations) {
      if (station.nodeId && reached.has(station.nodeId)) connectedStationIds.push(station.id);
    }
  }
  connectedStationIds.sort();

  const upgradeProjectRaw =
    state.constructionProjects.find(
      (project) =>
        (project.status === 'queued' || project.status === 'active') &&
        project.payload?.kind === 'upgradeDepot' &&
        project.targetId === depotId,
    ) ?? null;
  const constructingProjectRaw =
    state.constructionProjects.find(
      (project) =>
        (project.status === 'queued' || project.status === 'active') &&
        project.payload?.kind === 'depot' &&
        project.targetId === depotId,
    ) ?? null;
  const upgradeProject = upgradeProjectRaw
    ? depotProjectOf(
        upgradeProjectRaw,
        upgradeProjectRaw.payload?.kind === 'upgradeDepot'
          ? (upgradeProjectRaw.payload.targetTracks ?? null)
          : null,
      )
    : null;
  const constructingProject = constructingProjectRaw
    ? depotProjectOf(constructingProjectRaw, null)
    : null;
  const upgrading = upgradeProject !== null || depot.upgradingProjectId !== null;
  const constructing = depot.status === 'constructing' || constructingProject !== null;

  const aspects = computeAllSignalAspects(state, { inferOwnRoute: true });
  const depotSignals = state.signaling.signals.filter((signal) => signal.depotId === depotId);
  const toSummary = (signal: (typeof depotSignals)[number]): DepotInspectorSignal => ({
    id: signal.id,
    kind: signal.kind,
    aspect: aspects[signal.id]?.aspect ?? 'red',
    label: signal.label,
  });
  const entrySignalRaw = depotSignals.find((signal) => signal.kind === 'entry') ?? null;
  const entrySignal = entrySignalRaw ? toSummary(entrySignalRaw) : null;
  const exitSignals = depotSignals
    .filter((signal) => signal.kind === 'exit')
    .map(toSummary)
    .sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));

  const hasConnectedRail = state.segments.some(
    (seg) => seg.fromNodeId === depot.nodeId || seg.toNodeId === depot.nodeId,
  );
  const checkTarget = Math.min(MAX_DEPOT_TRACKS, tracks + 1);
  const upgradeCheck = canUpgradeDepot(depot, checkTarget);
  const sellBlock: DepotInspectorData['sellBlock'] = constructing
    ? 'constructing'
    : upgrading
      ? 'upgrading'
      : usedSlots > 0
        ? 'fleet'
        : hasConnectedRail
          ? 'attached'
          : null;

  return {
    depotId,
    tracks,
    capacity,
    usedSlots,
    deliveringCount,
    availableSlots: Math.max(0, capacity - usedSlots),
    connectedStationIds,
    entrySignal,
    exitSignals,
    fleetUnitIds: units.map((unit) => unit.id),
    upgradeProject,
    constructingProject,
    upgrading,
    constructing,
    upgradeCheck: { ok: upgradeCheck.ok, reason: upgradeCheck.reason ?? null },
    sellBlock,
    hasConnectedRail,
  };
}
