/**
 * construction.ts — Penanganan Command Tahap 2 (rel, stasiun, depo, proyek).
 *
 * Semua perubahan state murni (tanpa mutasi state lama). Validasi dilakukan ulang di sini
 * dengan helper yang sama seperti preview UI; expectedCost ditoleransi ≤ Rp1.
 */

import {
  DEMOLISH_REFUND_RATE,
  DEPOT_MIN_DISTANCE_M,
  MIN_STATION_SPLIT_MARGIN_M,
  STATION_BASE_COMFORT,
  STATION_BASE_PLATFORM_TRACKS,
  STATION_BASE_SIDING_TRACKS,
  STATION_INITIAL_CONDITION,
  STATION_THROUGH_TRACK_MIN_PLATFORMS,
  STATION_UPGRADES,
} from './balance';
import type { CommandErrorCode, Phase2Command } from './commands';
import { projectPaceOf } from './defaults';
import { creditCash, debitCash } from './economy';
import { recomputeLaaPower, withFaults } from './electrification/power';
import {
  allocId,
  applySegmentSplit,
  cancelProjectRefund,
  createIdSeq,
  createRegionProbe,
  depotBookValue,
  depotBuildCost,
  depotBuildTicks,
  depotUpgradeCost,
  depotUpgradeTicks,
  demolishTrackCost,
  corridorAnchorPoint,
  corridorUpgradeTicks,
  distanceMeters,
  estimateUpgradeCorridor,
  estimateUpgradeTrack,
  alignFilletEndpoints,
  findCorridorFromSegment,
  hasAlternativePath,
  materializeTrackChainPayloads,
  materializeTrackPayload,
  pointAlongPolyline,
  polylineLength,
  projectCoversSegment,
  projectPointOnPolyline,
  projectPointOnSegmentPolyline,
  pruneOrphanNodes,
  pruneOrphanSwitches,
  recomputeFilletGeometry,
  recomputeSegmentConnectivity,
  segmentGeometryPoints,
  stationBuildCost,
  stationBuildTicks,
  stationRenovateCost,
  stationRenovateTicks,
  stationSellRefund,
  stationUpgradeCost,
  stationUpgradeTicks,
  validateTrackChain,
  validateTrackPlan,
} from './network';
import type { TrackPlanRequest } from './network';
import {
  STATION_PLATFORM_POLICIES,
  canApplyStationUpgrade,
  canUpgradeDepot,
  defaultDepotName,
  defaultDepotUpgradeTarget,
  defaultStationName,
  depotBaseSlots,
  depotTrackCount,
  stationPlatformUpgradeDelta,
  validateDepotName,
  validateDepotPlacement,
  validateDepotTracks,
  validateStationName,
  validateStationPlacement,
  validateStationTracks,
} from './stations';
import type {
  ConstructionProject,
  ConstructionProjectPayload,
  Coord,
  Depot,
  GameState,
  RegionData,
  Segment,
  Station,
  TrackChainRequest,
  TrackNode,
} from './types';

export type ConstructionApplyResult =
  | { readonly ok: true; readonly state: GameState }
  | { readonly ok: false; readonly state: GameState; readonly error: string; readonly code: CommandErrorCode };

function fail(state: GameState, error: string, code: CommandErrorCode): ConstructionApplyResult {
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

function refundCategoryFor(
  kind: ConstructionProject['kind'],
): 'trackRefund' | 'stationSell' | 'depotRefund' | 'laaRefund' {
  if (kind === 'station' || kind === 'upgradeStation' || kind === 'renovation') return 'stationSell';
  if (kind === 'depot' || kind === 'upgradeDepot') return 'depotRefund';
  if (kind === 'laa' || kind === 'gardu' || kind === 'sensor') return 'laaRefund';
  return 'trackRefund';
}

function nodeAttachmentCount(nodeId: string | null, segments: ReadonlyArray<Segment>): number {
  if (!nodeId) return 0;
  let count = 0;
  for (const seg of segments) {
    if (seg.status !== 'active' && seg.status !== 'constructing') continue;
    if (seg.fromNodeId === nodeId) count += 1;
    if (seg.toNodeId === nodeId) count += 1;
  }
  return count;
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

/** Terapkan satu Command Tahap 2. */
export function applyConstructionCommand(
  state: GameState,
  command: Phase2Command,
  regionData: RegionData | null,
): ConstructionApplyResult {
  switch (command.type) {
    case 'buildTrack':
      return handleBuildTrack(state, command.request, regionData);
    case 'buildTrackChain':
      return handleBuildTrackChain(state, command.request, regionData);
    case 'upgradeTrack':
      return handleUpgradeTrack(state, command.segmentId, command.closeTrack, command.expectedCost);
    case 'upgradeTrackCorridor':
      return handleUpgradeTrackCorridor(
        state,
        command.segmentId,
        command.closeTrack,
        command.keepOpen,
        command.expectedCost,
      );
    case 'demolishTrack':
      return handleDemolishTrack(state, command.segmentId);
    case 'cancelProject':
      return handleCancelProject(state, command.projectId);
    case 'buildStation':
      return handleBuildStation(
        state,
        command.coord,
        command.mode,
        command.name,
        command.expectedCost,
        regionData,
        command.tracks,
        command.splitSegmentId,
        command.alongM,
      );
    case 'buildDepot':
      return handleBuildDepot(
        state,
        command.coord,
        command.kind,
        command.name,
        command.expectedCost,
        regionData,
        command.tracks,
      );
    case 'upgradeStation':
      return handleUpgradeStation(
        state,
        command.stationId,
        command.upgradeId,
        command.expectedCost,
        command.targetTracks,
      );
    case 'renovateStation':
      return handleRenovateStation(state, command.stationId, command.expectedCost);
    case 'sellStation':
      return handleSellStation(state, command.stationId);
    case 'renameStation':
      return handleRenameStation(state, command.stationId, command.name);
    case 'setStationPolicy':
      return handleSetStationPolicy(state, command.stationId, command.policy);
    case 'upgradeDepot':
      return handleUpgradeDepot(state, command.depotId, command.expectedCost, command.targetTracks);
    case 'sellDepot':
      return handleSellDepot(state, command.depotId);
    default: {
      const exhaustive: never = command;
      return fail(state, `Command tidak dikenal: ${String((exhaustive as { type?: unknown }).type)}`, 'invalid-command');
    }
  }
}

// ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
// Rel
// ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━

function handleBuildTrack(
  state: GameState,
  request: TrackPlanRequest,
  regionData: RegionData | null,
): ConstructionApplyResult {
  const probe = createRegionProbe(regionData);
  const plan = validateTrackPlan(request, {
    nodes: state.nodes,
    segments: state.segments,
    stations: state.stations,
    probe,
    difficulty: state.meta.difficulty,
    instantConstruction: state.sandbox.instantConstruction,
    projectPace: projectPaceOf(state),
    cash: state.cash,
    unlimitedMoney: state.meta.mode === 'Sandbox' && state.sandbox.unlimitedMoney,
  });
  if (!plan.valid) {
    const first = plan.issues[0];
    const code: CommandErrorCode =
      first?.code === 'INSUFFICIENT_FUNDS'
        ? 'insufficient-funds'
        : first?.code === 'PRICE_MISMATCH'
          ? 'price-mismatch'
          : 'validation-failed';
    return fail(state, first?.message ?? 'Rencana rel tidak valid.', code);
  }
  const preview = plan.preview;
  const seq = createIdSeq(state.nextEntitySeq);
  const projectId = allocId(seq, 'prj');
  const payload = materializeTrackPayload(plan, seq);
  const project = makeProject(
    projectId,
    'track',
    payload.fromNodeId,
    `Rel ${Math.round(preview.lengthM)} m`,
    preview.totalTicks,
    preview.cost,
    payload,
    state.time.totalTick,
  );
  let next: GameState = {
    ...state,
    nextEntitySeq: seq.next,
    constructionProjects: [...state.constructionProjects, project],
    projectsVersion: state.projectsVersion + 1,
  };
  next = debitCash(next, preview.cost, 'track', `Bangun rel ${Math.round(preview.lengthM)} m`);
  return { ok: true, state: next };
}

function handleBuildTrackChain(
  state: GameState,
  request: TrackChainRequest,
  regionData: RegionData | null,
): ConstructionApplyResult {
  const probe = createRegionProbe(regionData);
  const plan = validateTrackChain(request, {
    nodes: state.nodes,
    segments: state.segments,
    stations: state.stations,
    probe,
    difficulty: state.meta.difficulty,
    instantConstruction: state.sandbox.instantConstruction,
    projectPace: projectPaceOf(state),
    cash: state.cash,
    unlimitedMoney: state.meta.mode === 'Sandbox' && state.sandbox.unlimitedMoney,
  });
  if (!plan.valid || plan.segments.length === 0) {
    const first = plan.issues[0];
    const code: CommandErrorCode =
      first?.code === 'INSUFFICIENT_FUNDS'
        ? 'insufficient-funds'
        : first?.code === 'PRICE_MISMATCH'
          ? 'price-mismatch'
          : 'validation-failed';
    return fail(state, first?.message ?? 'Rencana rel tidak valid.', code);
  }
  const seq = createIdSeq(state.nextEntitySeq);
  const material = materializeTrackChainPayloads(plan, seq);
  const tickNow = state.time.totalTick;
  const newProjects: ConstructionProject[] = [];
  let next = state;
  for (const seg of material.segments) {
    const projectId = allocId(seq, 'prj');
    newProjects.push(
      makeProject(
        projectId,
        'track',
        seg.payload.fromNodeId,
        `Rel ${Math.round(seg.lengthM)} m`,
        seg.totalTicks,
        seg.cost,
        seg.payload,
        tickNow,
      ),
    );
    next = debitCash(next, seg.cost, 'track', `Bangun rel ${Math.round(seg.lengthM)} m`);
  }
  return {
    ok: true,
    state: {
      ...next,
      nextEntitySeq: seq.next,
      constructionProjects: [...state.constructionProjects, ...newProjects],
      projectsVersion: state.projectsVersion + 1,
    },
  };
}

function handleUpgradeTrack(
  state: GameState,
  segmentId: string,
  closeTrack: boolean,
  expectedCost: number | undefined,
): ConstructionApplyResult {
  const segment = state.segments.find((seg) => seg.id === segmentId);
  if (!segment) return fail(state, 'Segmen rel tidak ditemukan.', 'not-found');
  if (segment.status !== 'active') return fail(state, 'Hanya segmen aktif yang dapat ditingkatkan.', 'invalid-state');
  if (segment.tracks !== 1) return fail(state, 'Segmen sudah jalur ganda.', 'invalid-state');
  if (segment.upgrade !== null) return fail(state, 'Upgrade segmen ini sedang berlangsung.', 'invalid-state');
  if (
    projectPendingOn(
      state,
      (p) => (p.kind === 'upgradeTrack' && projectCoversSegment(p, segmentId)) ||
        (p.kind === 'upgradeTrack' && p.targetId === segmentId),
    )
  ) {
    return fail(state, 'Sudah ada proyek upgrade untuk segmen ini.', 'invalid-state');
  }
  if (
    closeTrack &&
    !hasAlternativePath(state.nodes, state.segments, segment.fromNodeId, segment.toNodeId, segmentId)
  ) {
    return fail(
      state,
      'Jalur tidak dapat ditutup selama upgrade karena tidak ada jalur alternatif.',
      'invalid-state',
    );
  }
  const est = estimateUpgradeTrack({
    segment,
    difficulty: state.meta.difficulty,
    instantConstruction: state.sandbox.instantConstruction,
    closeTrack,
    projectPace: projectPaceOf(state),
  });
  if (priceMismatch(expectedCost, est.cost)) {
    return fail(state, `Estimasi berubah: Rp${expectedCost ?? 0} → Rp${est.cost}. Tinjau ulang rencana sebelum menyetujui.`, 'price-mismatch');
  }
  if (!fundsOk(state, est.cost)) return fail(state, 'Kas tidak cukup untuk membiayai upgrade ini.', 'insufficient-funds');

  const seq = createIdSeq(state.nextEntitySeq);
  const projectId = allocId(seq, 'prj');
  const project = makeProject(
    projectId,
    'upgradeTrack',
    segmentId,
    `Upgrade jalur ganda ${Math.round(segment.lengthM)} m`,
    est.totalTicks,
    est.cost,
    {
      kind: 'upgradeTrack',
      segmentId,
      closeTrack,
      origSpeedLimitKmh: segment.speedLimitKmh,
      origCapacityFactor: segment.capacityFactor,
      origSatisfactionPenalty: segment.satisfactionPenaltyPerDay,
    },
    state.time.totalTick,
  );
  let next: GameState = {
    ...state,
    nextEntitySeq: seq.next,
    // Tandai segmen sedang di-upgrade sejak proyek dibuat (queued) agar aktivasi & pembatalan konsisten.
    segments: state.segments.map((seg) =>
      seg.id === segmentId
        ? {
            ...seg,
            upgrade: {
              projectId,
              closeTrack,
              origSpeedLimitKmh: segment.speedLimitKmh,
              origCapacityFactor: segment.capacityFactor,
              origSatisfactionPenalty: segment.satisfactionPenaltyPerDay,
            },
          }
        : seg,
    ),
    constructionProjects: [...state.constructionProjects, project],
    networkVersion: state.networkVersion + 1,
    projectsVersion: state.projectsVersion + 1,
  };
  next = debitCash(next, est.cost, 'trackUpgrade', `Upgrade jalur ganda ${Math.round(segment.lengthM)} m`);
  return { ok: true, state: next };
}

/**
 * Upgrade atomik seluruh koridor single→double melewati gardu inline:
 * validasi seluruh target + dana dulu (0 mutasi bila gagal), biaya & waktu dari kalkulator
 * bersama, satu proyek (satu progress bar) dengan durasi berbasis total panjang koridor.
 */
function handleUpgradeTrackCorridor(
  state: GameState,
  segmentId: string,
  closeTrack: boolean | undefined,
  keepOpen: boolean | undefined,
  expectedCost: number | undefined,
): ConstructionApplyResult {
  const corridor = findCorridorFromSegment(state, segmentId);
  if (!corridor) return fail(state, 'Segmen rel tidak ditemukan.', 'not-found');
  const targetIds = corridor.singleSegmentIds;
  if (targetIds.length === 0) {
    return fail(
      state,
      'Seluruh koridor sudah berstatus jalur ganda atau sedang di-upgrade.',
      'invalid-state',
    );
  }
  const effectiveClose = keepOpen === true ? false : closeTrack === true;
  const targets = targetIds
    .map((id) => state.segments.find((seg) => seg.id === id))
    .filter((seg): seg is Segment => seg !== undefined);
  if (targets.length !== targetIds.length) {
    return fail(state, 'Sebagian segmen koridor tidak ditemukan.', 'not-found');
  }
  for (const seg of targets) {
    if (seg.status !== 'active') {
      return fail(state, 'Hanya segmen aktif yang dapat ditingkatkan.', 'invalid-state');
    }
    if (seg.tracks !== 1) return fail(state, 'Segmen sudah jalur ganda.', 'invalid-state');
    if (seg.upgrade !== null) {
      return fail(state, 'Upgrade segmen ini sedang berlangsung.', 'invalid-state');
    }
  }
  const estimate = estimateUpgradeCorridor(state, corridor);
  if (effectiveClose && !estimate.closeTrackAllowed) {
    return fail(
      state,
      'Jalur tidak dapat ditutup selama upgrade karena ada segmen tanpa jalur alternatif.',
      'invalid-state',
    );
  }
  if (priceMismatch(expectedCost, estimate.totalCost)) {
    return fail(
      state,
      `Estimasi berubah: Rp${expectedCost ?? 0} → Rp${estimate.totalCost}. Tinjau ulang rencana sebelum menyetujui.`,
      'price-mismatch',
    );
  }
  if (!fundsOk(state, estimate.totalCost)) {
    return fail(state, 'Kas tidak cukup untuk membiayai upgrade koridor ini.', 'insufficient-funds');
  }

  const seq = createIdSeq(state.nextEntitySeq);
  const projectId = allocId(seq, 'prj');
  const totalTicks = corridorUpgradeTicks(
    estimate,
    effectiveClose,
    state.sandbox.instantConstruction,
    projectPaceOf(state),
  );
  // Bagi biaya proyek proporsional ke tiap target (jumlah persis === totalCost).
  const rawCosts = targets.map(
    (seg) =>
      estimateUpgradeTrack({
        segment: seg,
        difficulty: state.meta.difficulty,
        instantConstruction: state.sandbox.instantConstruction,
        closeTrack: effectiveClose,
      }).cost,
  );
  const rawSum = rawCosts.reduce((sum, cost) => sum + cost, 0);
  const targetPayloads = targets.map((seg) => ({
    segmentId: seg.id,
    origSpeedLimitKmh: seg.speedLimitKmh,
    origCapacityFactor: seg.capacityFactor,
    origSatisfactionPenalty: seg.satisfactionPenaltyPerDay,
    cost: 0,
  }));
  let allocated = 0;
  for (let i = 0; i < targets.length; i += 1) {
    const isLast = i === targets.length - 1;
    const share = isLast
      ? Math.max(0, estimate.totalCost - allocated)
      : rawSum > 0
        ? Math.round((estimate.totalCost * (rawCosts[i] ?? 0)) / rawSum)
        : Math.round(estimate.totalCost / targets.length);
    targetPayloads[i] = { ...(targetPayloads[i] as (typeof targetPayloads)[number]), cost: share };
    allocated += share;
  }
  const primarySeg = targets[0] as Segment;
  const anchor = corridorAnchorPoint(state, corridor);
  const lengthKm = (estimate.totalUpgradeLengthM / 1000).toFixed(1);
  const label = `Upgrade koridor ${corridor.label} (${targets.length} segmen · ${lengthKm} km)`;
  const payload = {
    kind: 'upgradeTrack' as const,
    segmentId: primarySeg.id,
    closeTrack: effectiveClose,
    origSpeedLimitKmh: primarySeg.speedLimitKmh,
    origCapacityFactor: primarySeg.capacityFactor,
    origSatisfactionPenalty: primarySeg.satisfactionPenaltyPerDay,
    targets: targetPayloads,
    ...(anchor ? { anchor } : {}),
  };
  const project = makeProject(
    projectId,
    'upgradeTrack',
    primarySeg.id,
    label,
    totalTicks,
    estimate.totalCost,
    payload,
    state.time.totalTick,
  );
  const targetSet = new Set(targetIds);
  let next: GameState = {
    ...state,
    nextEntitySeq: seq.next,
    segments: state.segments.map((seg) =>
      targetSet.has(seg.id)
        ? {
            ...seg,
            upgrade: {
              projectId,
              closeTrack: effectiveClose,
              origSpeedLimitKmh: seg.speedLimitKmh,
              origCapacityFactor: seg.capacityFactor,
              origSatisfactionPenalty: seg.satisfactionPenaltyPerDay,
            },
          }
        : seg,
    ),
    constructionProjects: [...state.constructionProjects, project],
    networkVersion: state.networkVersion + 1,
    projectsVersion: state.projectsVersion + 1,
  };
  next = debitCash(next, estimate.totalCost, 'trackUpgrade', label);
  return { ok: true, state: next };
}

function segmentUsedByActiveService(state: GameState, segmentId: string): boolean {
  for (const run of Object.values(state.services.activeRuns)) {
    if (run.pathSegments.some((step) => step.segmentId === segmentId)) return true;
    if (run.pathKind === 'service' && run.pathSegments.some((step) => step.segmentId === segmentId)) return true;
  }
  for (const line of Object.values(state.services.lines)) {
    if (line.routeSegments.some((step) => step.segmentId === segmentId)) return true;
  }
  return false;
}

function stationUsedByActiveService(state: GameState, stationId: string): boolean {
  for (const line of Object.values(state.services.lines)) {
    if (line.stopStationIds.includes(stationId)) return true;
    if (line.passedStations.some((p) => p.stationId === stationId)) return true;
  }
  return false;
}

function handleDemolishTrack(state: GameState, segmentId: string): ConstructionApplyResult {
  const segment = state.segments.find((seg) => seg.id === segmentId);
  if (!segment) return fail(state, 'Segmen rel tidak ditemukan.', 'not-found');
  if (segment.status !== 'active') return fail(state, 'Hanya segmen aktif yang dapat dibongkar.', 'invalid-state');
  if (segmentUsedByActiveService(state, segmentId)) {
    return fail(state, 'Segmen sedang dipakai layanan kereta aktif. Tarik/hapus layanan terlebih dahulu.', 'segment-in-use');
  }
  if (segment.upgrade !== null) return fail(state, 'Segmen sedang di-upgrade; selesaikan upgrade terlebih dahulu.', 'invalid-state');
  if (
    projectPendingOn(
      state,
      (p) =>
        p.targetId === segmentId ||
        (p.kind === 'upgradeTrack' && projectCoversSegment(p, segmentId)) ||
        (p.payload !== null &&
          (p.payload.kind === 'laa' || p.payload.kind === 'sensor') &&
          p.payload.segmentId === segmentId),
    )
  ) {
    return fail(state, 'Segmen masih terkait proyek yang berjalan.', 'invalid-state');
  }
  if (
    state.gardus.some(
      (g) =>
        g.status === 'constructing' &&
        typeof g.nodeId === 'string' &&
        (segment.fromNodeId === g.nodeId || segment.toNodeId === g.nodeId),
    )
  ) {
    return fail(state, 'Segmen masih terkait proyek gardu yang berjalan.', 'invalid-state');
  }
  const cost = demolishTrackCost(segment);
  if (!fundsOk(state, cost)) return fail(state, 'Kas tidak cukup untuk biaya pembongkaran.', 'insufficient-funds');

  const remaining = state.segments.filter((seg) => seg.id !== segmentId);
  const switches = pruneOrphanSwitches(
    state.switches
      .map((sw) =>
        sw.segmentIds.includes(segmentId)
          ? { ...sw, segmentIds: sw.segmentIds.filter((id) => id !== segmentId) }
          : sw,
      )
      .filter((sw) => sw.segmentIds.length > 0),
    state.nodes,
  );
  let nodes = pruneOrphanNodes(state.nodes, remaining, [segment.fromNodeId, segment.toNodeId]);
  let filleted = recomputeFilletGeometry(nodes, remaining);
  // 4B3-FIX8: jaga ujung geometri tetap menempel ke node pasif derajat 2.
  const alignedAfterDemolish = alignFilletEndpoints(nodes, filleted);
  nodes = [...alignedAfterDemolish.nodes];
  filleted = [...alignedAfterDemolish.segments];
  const conn = recomputeSegmentConnectivity(nodes, filleted, state.stations);
  const nowTick = state.time.totalTick;
  const segLaa = state.segLaa.filter((laa) => laa.segmentId !== segmentId);
  const sensors = state.sensors.filter((sensor) => sensor.segmentId !== segmentId);
  const faults = state.faults.map((fault) =>
    fault.status === 'active' && fault.segmentId === segmentId
      ? { ...fault, status: 'resolved' as const, resolvedTick: nowTick }
      : fault,
  );
  let next: GameState = {
    ...state,
    segments: conn.segments,
    stations: conn.stations,
    switches,
    nodes,
    segLaa,
    sensors,
    networkVersion: state.networkVersion + 1,
    stationVersion: state.stationVersion + 1,
  };
  next = withFaults(next, faults);
  next = recomputeLaaPower(next);
  next = debitCash(next, cost, 'trackDemolish', `Bongkar rel ${Math.round(segment.lengthM)} m`);
  return { ok: true, state: next };
}

function handleCancelProject(state: GameState, projectId: string): ConstructionApplyResult {
  const project = state.constructionProjects.find((p) => p.id === projectId);
  if (!project) return fail(state, 'Proyek tidak ditemukan.', 'not-found');
  if (project.status === 'active') {
    return fail(state, 'Proyek yang sudah berjalan tidak dapat dibatalkan', 'invalid-state');
  }
  if (project.status !== 'queued') {
    return fail(state, 'Proyek ini sudah selesai atau dibatalkan.', 'invalid-state');
  }
  const refund = cancelProjectRefund(project);
  const payload = project.payload;

  let stations = state.stations;
  let depots = state.depots;
  let nodes = state.nodes;
  let switches = state.switches;
  let segments = state.segments;
  let segLaa = state.segLaa;
  let gardus = state.gardus;
  let sensors = state.sensors;
  let networkVersion = state.networkVersion;
  let stationVersion = state.stationVersion;

  if (payload) {
    if (payload.kind === 'station') {
      stations = stations.filter((s) => s.id !== payload.stationId);
      nodes = nodes.filter((n) => n.id !== payload.nodeId);
      networkVersion += 1;
      stationVersion += 1;
    } else if (payload.kind === 'depot') {
      depots = depots.filter((d) => d.id !== payload.depotId);
      nodes = nodes.filter((n) => n.id !== payload.nodeId);
      networkVersion += 1;
      stationVersion += 1;
    } else if (payload.kind === 'upgradeStation' || payload.kind === 'renovation') {
      stations = stations.map((s) =>
        s.id === payload.stationId ? { ...s, upgradingProjectId: null, isUpgrading: false } : s,
      );
      stationVersion += 1;
    } else if (payload.kind === 'upgradeDepot') {
      depots = depots.map((d) => (d.id === payload.depotId ? { ...d, upgradingProjectId: null } : d));
      stationVersion += 1;
    } else if (payload.kind === 'upgradeTrack') {
      // Proyek yang dibatalkan hanya yang masih queued: segmen belum diubah operasionalnya,
      // cukup lepaskan penanda upgrade (termasuk seluruh target koridor).
      segments = segments.map((seg) =>
        seg.upgrade?.projectId === projectId ? { ...seg, upgrade: null } : seg,
      );
      networkVersion += 1;
    } else if (payload.kind === 'laa') {
      segLaa = segLaa.filter((laa) => laa.id !== payload.segLaaId);
    } else if (payload.kind === 'gardu') {
      gardus = gardus.filter((g) => g.id !== payload.garduId);
    } else if (payload.kind === 'sensor') {
      sensors = sensors.filter((s) => s.id !== payload.sensorId);
    }
  }

  const projects = state.constructionProjects.map((p) =>
    p.id === projectId ? { ...p, status: 'cancelled' as const } : p,
  );
  let next: GameState = {
    ...state,
    constructionProjects: projects,
    projectsVersion: state.projectsVersion + 1,
    stations,
    depots,
    nodes,
    switches,
    segments,
    segLaa,
    gardus,
    sensors,
    networkVersion,
    stationVersion,
  };
  if (payload?.kind === 'laa' || payload?.kind === 'gardu' || payload?.kind === 'sensor') {
    next = recomputeLaaPower(next);
  }
  next = creditCash(next, refund, refundCategoryFor(project.kind), `Pembatalan proyek ${project.label}`);
  return { ok: true, state: next };
}

// ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
// Stasiun & Depo
// ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━

/** Apakah segmen sedang dipakai kereta uji non-arrived atau rute persinyalan aktif? */
function segmentInUseBySignaling(state: GameState, segmentId: string): boolean {
  const blockIds = state.signaling.blocksBySegment[segmentId] ?? [];
  if (blockIds.length === 0) return false;
  const blockSet = new Set(blockIds);
  type RouteLike = (typeof state.signaling.routes)[number];
  const routeUsesSegment = (route: RouteLike): boolean =>
    route.steps.some((step) => blockSet.has(step.blockId));
  const routeById = new Map(state.signaling.routes.map((route) => [route.id, route]));
  for (const probe of state.signaling.testProbes) {
    if (probe.status === 'arrived') continue;
    if (blockSet.has(probe.blockId)) return true;
    const route = routeById.get(probe.routeId);
    if (route && routeUsesSegment(route)) return true;
  }
  return state.signaling.routes.some(
    (route) => route.status === 'active' && routeUsesSegment(route),
  );
}

const AUTO_STATION_SPLIT_RADIUS_M = 60;

/**
 * 4B3-FIX8: cari segmen aktif yang dilalui koordinat stasiun (polyline, bukan tali busur)
 * agar penempatan "rel dulu → stasiun" selalu memotong segmen secara atomik meski UI tidak
 * mengirim `splitSegmentId`.
 */
function autoSegmentForStation(
  state: GameState,
  coord: Coord,
): { readonly segment: Segment; readonly alongM: number } | null {
  let best: { segment: Segment; alongM: number; distanceM: number } | null = null;
  for (const seg of state.segments) {
    if (seg.status !== 'active') continue;
    if (seg.upgrade !== null) continue;
    const proj = projectPointOnSegmentPolyline(coord, seg);
    if (proj.distanceM > AUTO_STATION_SPLIT_RADIUS_M) continue;
    if (
      proj.alongM < MIN_STATION_SPLIT_MARGIN_M - 1e-9 ||
      proj.alongM > proj.totalM - MIN_STATION_SPLIT_MARGIN_M + 1e-9
    ) {
      continue;
    }
    if (!best || proj.distanceM < best.distanceM || (proj.distanceM === best.distanceM && seg.id < best.segment.id)) {
      best = { segment: seg, alongM: proj.alongM, distanceM: proj.distanceM };
    }
  }
  return best ? { segment: best.segment, alongM: best.alongM } : null;
}

function handleBuildStation(
  state: GameState,
  coord: Coord,
  mode: Station['mode'],
  rawName: string | undefined,
  expectedCost: number | undefined,
  regionData: RegionData | null,
  requestedTracks?: number,
  splitSegmentId?: string,
  alongM?: number,
): ConstructionApplyResult {
  if (mode !== 'KRL' && mode !== 'KAJJ') return fail(state, 'Jenis stasiun tidak dikenal.', 'invalid-command');
  const tracks = requestedTracks === undefined ? STATION_BASE_PLATFORM_TRACKS : requestedTracks;
  const tracksCheck = validateStationTracks(tracks);
  if (!tracksCheck.ok) return fail(state, tracksCheck.reason ?? 'Jumlah jalur peron tidak valid.', 'validation-failed');

  const insertSegmentId =
    typeof splitSegmentId === 'string' && splitSegmentId.length > 0 ? splitSegmentId : null;
  let insertSegment: Segment | null = null;
  let insertAlongM = 0;
  let placementCoord = coord;
  if (insertSegmentId !== null) {
    const segment = state.segments.find((candidate) => candidate.id === insertSegmentId);
    if (!segment) return fail(state, 'Segmen rel yang akan disisipi stasiun tidak ditemukan.', 'not-found');
    if (segment.status !== 'active') {
      return fail(state, 'Hanya segmen rel aktif yang dapat disisipi stasiun.', 'invalid-state');
    }
    if (segment.upgrade !== null) {
      return fail(
        state,
        'Segmen sedang di-upgrade; selesaikan upgrade sebelum menyisipkan stasiun.',
        'invalid-state',
      );
    }
    if (
      state.segLaa.some(
        (laa) => laa.segmentId === segment.id && laa.status === 'constructing',
      ) ||
      projectPendingOn(
        state,
        (project) =>
          project.kind === 'laa' &&
          (project.targetId === segment.id ||
            (project.payload?.kind === 'laa' && project.payload.segmentId === segment.id)),
      )
    ) {
      return fail(
        state,
        'Segmen masih memiliki proyek LAA berjalan; selesaikan terlebih dahulu sebelum menyisipkan stasiun.',
        'invalid-state',
      );
    }
    if (segmentInUseBySignaling(state, segment.id)) {
      return fail(
        state,
        'Segmen masih dipakai kereta uji atau rute aktif; tunggu selesai sebelum menyisipkan stasiun.',
        'invalid-state',
      );
    }
    const geometry = segmentGeometryPoints(segment);
    const totalLength = polylineLength(geometry);
    const rawAlong =
      typeof alongM === 'number' && Number.isFinite(alongM)
        ? alongM
        : projectPointOnPolyline(coord, geometry).alongM;
    if (
      !Number.isFinite(rawAlong) ||
      rawAlong < MIN_STATION_SPLIT_MARGIN_M - 1e-9 ||
      rawAlong > totalLength - MIN_STATION_SPLIT_MARGIN_M + 1e-9
    ) {
      return fail(
        state,
        `Stasiun harus berjarak minimal ${MIN_STATION_SPLIT_MARGIN_M} m dari ujung segmen.`,
        'validation-failed',
      );
    }
    insertSegment = segment;
    insertAlongM = rawAlong;
    placementCoord = pointAlongPolyline(geometry, rawAlong);
  } else {
    // 4B3-FIX8 (F8-2): penempatan stasiun di atas rel eksisting tanpa splitSegmentId tetap
    // memotong segmen secara atomik di titik proyeksi terdekat.
    const auto = autoSegmentForStation(state, placementCoord);
    if (auto) {
      insertSegment = auto.segment;
      insertAlongM = auto.alongM;
      placementCoord = pointAlongPolyline(segmentGeometryPoints(auto.segment), auto.alongM);
    }
  }

  const probe = createRegionProbe(regionData);
  const placement = validateStationPlacement(placementCoord, probe, state.stations);
  if (placement.length > 0) {
    const first = placement[0];
    return fail(state, first?.message ?? 'Lokasi stasiun tidak valid.', 'validation-failed');
  }
  const tooCloseDepot = state.depots.find(
    (depot) =>
      depot.status !== 'removed' &&
      distanceMeters(placementCoord, depot.coord) < DEPOT_MIN_DISTANCE_M,
  );
  if (tooCloseDepot) {
    return fail(
      state,
      `Jarak minimum ke depo ${DEPOT_MIN_DISTANCE_M} m (terlalu dekat dengan ${tooCloseDepot.name}).`,
      'validation-failed',
    );
  }
  const nameCheck = validateStationName(rawName, state.stations);
  if (!nameCheck.ok) return fail(state, nameCheck.issue.message, 'validation-failed');
  const cost = stationBuildCost(state.meta.difficulty, tracks);
  if (priceMismatch(expectedCost, cost)) {
    return fail(state, `Estimasi berubah: Rp${expectedCost ?? 0} → Rp${cost}. Tinjau ulang rencana sebelum menyetujui.`, 'price-mismatch');
  }
  if (!fundsOk(state, cost)) return fail(state, 'Kas tidak cukup untuk membangun stasiun.', 'insufficient-funds');

  const name = nameCheck.name.length > 0 ? nameCheck.name : defaultStationName(regionData, placementCoord, state.stations);
  const seq = createIdSeq(state.nextEntitySeq);
  const stationId = allocId(seq, 'st');
  const nodeId = allocId(seq, 'node');
  const projectId = allocId(seq, 'prj');
  let next: GameState = state;
  let finalCoord = placementCoord;
  let insertedNode = false;
  if (insertSegment) {
    const splitResult = applySegmentSplit(state, insertSegment.id, insertAlongM, {
      seq,
      nodeKind: 'station',
      stationId,
      nodeId,
    });
    if (!splitResult.ok) return fail(state, splitResult.error, 'validation-failed');
    next = splitResult.state;
    finalCoord = splitResult.patch.splitCoord;
    insertedNode = true;
  }
  const station: Station = {
    id: stationId,
    name,
    coord: finalCoord,
    mode,
    status: 'constructing',
    platformTracks: tracks,
    sidingTracks: STATION_BASE_SIDING_TRACKS,
    hasThroughTrack: tracks >= STATION_THROUGH_TRACK_MIN_PLATFORMS,
    platformPolicy: 'auto',
    upgrades: [],
    condition: STATION_INITIAL_CONDITION,
    atClosureRisk: false,
    comfort: STATION_BASE_COMFORT,
    buildCost: cost,
    builtAtTick: null,
    constructionProjectId: projectId,
    upgradingProjectId: null,
    isUpgrading: false,
    nodeId,
    connectedTrackCount: 0,
  };
  const node: TrackNode = { id: nodeId, coord: finalCoord, kind: 'station', stationId, depotId: null };
  const project = makeProject(
    projectId,
    'station',
    stationId,
    `Stasiun ${name}`,
    stationBuildTicks(state.meta.difficulty, state.sandbox.instantConstruction, tracks, projectPaceOf(state)),
    cost,
    { kind: 'station', stationId, nodeId },
    state.time.totalTick,
  );
  const stations = [...next.stations, station];
  const nodes = insertedNode ? next.nodes : [...next.nodes, node];
  const connectivity = recomputeSegmentConnectivity(nodes, next.segments, stations);
  next = {
    ...next,
    nextEntitySeq: seq.next,
    stations: connectivity.stations,
    nodes,
    segments: connectivity.segments,
    constructionProjects: [...next.constructionProjects, project],
    stationVersion: next.stationVersion + 1,
    projectsVersion: next.projectsVersion + 1,
  };
  next = debitCash(next, cost, 'station', `Bangun stasiun ${name}`);
  return { ok: true, state: next };
}

function handleBuildDepot(
  state: GameState,
  coord: Coord,
  kind: Depot['kind'],
  rawName: string | undefined,
  expectedCost: number | undefined,
  regionData: RegionData | null,
  requestedTracks?: number,
): ConstructionApplyResult {
  if (kind !== 'small' && kind !== 'large') return fail(state, 'Jenis depo tidak dikenal.', 'invalid-command');
  const tracks = requestedTracks === undefined ? depotBaseSlots(kind) : requestedTracks;
  const tracksCheck = validateDepotTracks(tracks);
  if (!tracksCheck.ok) return fail(state, tracksCheck.reason ?? 'Jumlah jalur depo tidak valid.', 'validation-failed');
  const probe = createRegionProbe(regionData);
  const placement = validateDepotPlacement(coord, probe, state.depots);
  if (placement.length > 0) {
    const first = placement[0];
    return fail(state, first?.message ?? 'Lokasi depo tidak valid.', 'validation-failed');
  }
  const nameCheck = validateDepotName(rawName, state.depots);
  if (!nameCheck.ok) return fail(state, nameCheck.issue.message, 'validation-failed');
  const cost = depotBuildCost(kind, state.meta.difficulty, tracks);
  if (priceMismatch(expectedCost, cost)) {
    return fail(state, `Estimasi berubah: Rp${expectedCost ?? 0} → Rp${cost}. Tinjau ulang rencana sebelum menyetujui.`, 'price-mismatch');
  }
  if (!fundsOk(state, cost)) return fail(state, 'Kas tidak cukup untuk membangun depo.', 'insufficient-funds');

  const name = nameCheck.name.length > 0 ? nameCheck.name : defaultDepotName(state.depots);
  const seq = createIdSeq(state.nextEntitySeq);
  const depotId = allocId(seq, 'dp');
  const nodeId = allocId(seq, 'node');
  const projectId = allocId(seq, 'prj');
  // 4B3-FIX8 (F8-2): depo yang ditempatkan di atas rel eksisting juga memotong segmen atomik.
  let baseState: GameState = state;
  let finalCoord = coord;
  let insertedNode = false;
  const autoSeg = autoSegmentForStation(state, coord);
  if (autoSeg) {
    const splitResult = applySegmentSplit(state, autoSeg.segment.id, autoSeg.alongM, {
      seq,
      nodeKind: 'depot',
      depotId,
      nodeId,
    });
    if (splitResult.ok) {
      baseState = splitResult.state;
      finalCoord = splitResult.patch.splitCoord;
      insertedNode = true;
    }
  }
  const depot: Depot = {
    id: depotId,
    name,
    coord: finalCoord,
    kind,
    slots: tracks,
    status: 'constructing',
    buildCost: cost,
    builtAtTick: null,
    constructionProjectId: projectId,
    upgradingProjectId: null,
    nodeId,
  };
  const node: TrackNode = { id: nodeId, coord: finalCoord, kind: 'depot', stationId: null, depotId };
  const project = makeProject(
    projectId,
    'depot',
    depotId,
    `Depo ${name}`,
    depotBuildTicks(kind, state.meta.difficulty, state.sandbox.instantConstruction, tracks, projectPaceOf(state)),
    cost,
    { kind: 'depot', depotId, nodeId },
    state.time.totalTick,
  );
  let next: GameState = {
    ...baseState,
    nextEntitySeq: seq.next,
    depots: [...baseState.depots, depot],
    nodes: insertedNode ? baseState.nodes : [...baseState.nodes, node],
    constructionProjects: [...baseState.constructionProjects, project],
    stationVersion: baseState.stationVersion + 1,
    projectsVersion: baseState.projectsVersion + 1,
  };
  next = debitCash(next, cost, 'depot', `Bangun depo ${name}`);
  return { ok: true, state: next };
}

function handleUpgradeStation(
  state: GameState,
  stationId: string,
  upgradeId: Station['upgrades'][number],
  expectedCost: number | undefined,
  targetTracks?: number,
): ConstructionApplyResult {
  const station = state.stations.find((s) => s.id === stationId);
  if (!station) return fail(state, 'Stasiun tidak ditemukan.', 'not-found');
  const check = canApplyStationUpgrade(station, upgradeId, targetTracks);
  if (!check.ok) return fail(state, check.reason ?? 'Upgrade tidak dapat dilakukan.', 'invalid-state');
  const deltaTracks = upgradeId === 'addPlatform' ? stationPlatformUpgradeDelta(station, targetTracks) : 1;
  const cost = stationUpgradeCost(upgradeId, state.meta.difficulty, deltaTracks);
  if (priceMismatch(expectedCost, cost)) {
    return fail(state, `Estimasi berubah: Rp${expectedCost ?? 0} → Rp${cost}. Tinjau ulang rencana sebelum menyetujui.`, 'price-mismatch');
  }
  if (!fundsOk(state, cost)) return fail(state, 'Kas tidak cukup untuk membiayai upgrade stasiun.', 'insufficient-funds');

  const seq = createIdSeq(state.nextEntitySeq);
  const projectId = allocId(seq, 'prj');
  const spec = STATION_UPGRADES[upgradeId];
  const resolvedTargetTracks = upgradeId === 'addPlatform' ? station.platformTracks + deltaTracks : undefined;
  const label =
    upgradeId === 'addPlatform' && deltaTracks > 1
      ? `${spec.nama} (+${deltaTracks} jalur) — ${station.name}`
      : `${spec.nama} — ${station.name}`;
  const project = makeProject(
    projectId,
    'upgradeStation',
    stationId,
    label,
    stationUpgradeTicks(
      upgradeId,
      state.meta.difficulty,
      state.sandbox.instantConstruction,
      deltaTracks,
      projectPaceOf(state),
    ),
    cost,
    resolvedTargetTracks === undefined
      ? { kind: 'upgradeStation', stationId, upgradeId }
      : { kind: 'upgradeStation', stationId, upgradeId, targetTracks: resolvedTargetTracks },
    state.time.totalTick,
  );
  let next: GameState = {
    ...state,
    nextEntitySeq: seq.next,
    stations: state.stations.map((s) =>
      s.id === stationId ? { ...s, upgradingProjectId: projectId, isUpgrading: true } : s,
    ),
    constructionProjects: [...state.constructionProjects, project],
    stationVersion: state.stationVersion + 1,
    projectsVersion: state.projectsVersion + 1,
  };
  next = debitCash(next, cost, 'stationUpgrade', label);
  return { ok: true, state: next };
}

function handleRenovateStation(
  state: GameState,
  stationId: string,
  expectedCost: number | undefined,
): ConstructionApplyResult {
  const station = state.stations.find((s) => s.id === stationId);
  if (!station) return fail(state, 'Stasiun tidak ditemukan.', 'not-found');
  if (station.status !== 'active') return fail(state, 'Stasiun belum beroperasi.', 'invalid-state');
  if (station.upgradingProjectId !== null) {
    return fail(state, 'Masih ada pekerjaan yang berjalan di stasiun ini.', 'invalid-state');
  }
  const cost = stationRenovateCost(station.buildCost);
  if (priceMismatch(expectedCost, cost)) {
    return fail(state, `Estimasi berubah: Rp${expectedCost ?? 0} → Rp${cost}. Tinjau ulang rencana sebelum menyetujui.`, 'price-mismatch');
  }
  if (!fundsOk(state, cost)) return fail(state, 'Kas tidak cukup untuk membiayai renovasi stasiun.', 'insufficient-funds');

  const seq = createIdSeq(state.nextEntitySeq);
  const projectId = allocId(seq, 'prj');
  const project = makeProject(
    projectId,
    'renovation',
    stationId,
    `Renovasi ${station.name}`,
    stationRenovateTicks(state.meta.difficulty, state.sandbox.instantConstruction, projectPaceOf(state)),
    cost,
    { kind: 'renovation', stationId },
    state.time.totalTick,
  );
  let next: GameState = {
    ...state,
    nextEntitySeq: seq.next,
    stations: state.stations.map((s) =>
      s.id === stationId ? { ...s, upgradingProjectId: projectId, isUpgrading: true } : s,
    ),
    constructionProjects: [...state.constructionProjects, project],
    stationVersion: state.stationVersion + 1,
    projectsVersion: state.projectsVersion + 1,
  };
  next = debitCash(next, cost, 'stationRenovate', `Renovasi ${station.name}`);
  return { ok: true, state: next };
}

function handleSellStation(state: GameState, stationId: string): ConstructionApplyResult {
  const station = state.stations.find((s) => s.id === stationId);
  if (!station) return fail(state, 'Stasiun tidak ditemukan.', 'not-found');
  if (station.status !== 'active') return fail(state, 'Hanya stasiun aktif yang dapat dijual.', 'invalid-state');
  if (stationUsedByActiveService(state, stationId)) {
    return fail(state, 'Stasiun sedang menjadi pemberhentian layanan aktif. Hapus layanan terlebih dahulu.', 'station-in-use');
  }
  if (station.upgradingProjectId !== null) {
    return fail(state, 'Stasiun sedang di-upgrade/direnovasi.', 'invalid-state');
  }
  if (nodeAttachmentCount(station.nodeId, state.segments) > 0) {
    return fail(state, 'Stasiun masih terhubung rel. Bongkar rel terlebih dahulu.', 'invalid-state');
  }
  if (projectPendingOn(state, (p) => p.targetId === stationId)) {
    return fail(state, 'Stasiun masih terkait proyek yang berjalan.', 'invalid-state');
  }
  const refund = stationSellRefund(station, state.time.totalTick);
  const nodes = pruneOrphanNodes(
    state.nodes.filter((n) => n.id !== station.nodeId),
    state.segments,
    [],
  );
  const switches = pruneOrphanSwitches(state.switches, nodes);
  const stations = state.stations.filter((s) => s.id !== stationId);
  const conn = recomputeSegmentConnectivity(nodes, state.segments, stations);
  let next: GameState = {
    ...state,
    stations: conn.stations,
    segments: conn.segments,
    nodes,
    switches,
    networkVersion: state.networkVersion + 1,
    stationVersion: state.stationVersion + 1,
  };
  next = creditCash(next, refund, 'stationSell', `Jual stasiun ${station.name}`);
  return { ok: true, state: next };
}

function handleRenameStation(state: GameState, stationId: string, rawName: string): ConstructionApplyResult {
  const station = state.stations.find((s) => s.id === stationId);
  if (!station) return fail(state, 'Stasiun tidak ditemukan.', 'not-found');
  const check = validateStationName(rawName, state.stations, stationId);
  if (!check.ok) return fail(state, check.issue.message, 'validation-failed');
  if (check.name.length === 0) return fail(state, 'Nama stasiun tidak boleh kosong.', 'validation-failed');
  if (station.name === check.name) return { ok: true, state };
  return {
    ok: true,
    state: {
      ...state,
      stations: state.stations.map((s) => (s.id === stationId ? { ...s, name: check.name } : s)),
      stationVersion: state.stationVersion + 1,
      projectsVersion: state.projectsVersion,
    },
  };
}

function handleSetStationPolicy(
  state: GameState,
  stationId: string,
  policy: Station['platformPolicy'],
): ConstructionApplyResult {
  const station = state.stations.find((s) => s.id === stationId);
  if (!station) return fail(state, 'Stasiun tidak ditemukan.', 'not-found');
  if (!STATION_PLATFORM_POLICIES.includes(policy)) {
    return fail(state, 'Kebijakan platform tidak dikenal.', 'invalid-command');
  }
  if (policy !== 'auto') {
    const preferred = Number(policy.slice('prefer-'.length));
    if (preferred > station.platformTracks) {
      return fail(state, `Jalur platform ${preferred} belum tersedia (saat ini ${station.platformTracks}).`, 'invalid-state');
    }
  }
  if (station.platformPolicy === policy) return { ok: true, state };
  return {
    ok: true,
    state: {
      ...state,
      stations: state.stations.map((s) => (s.id === stationId ? { ...s, platformPolicy: policy } : s)),
      stationVersion: state.stationVersion + 1,
    },
  };
}

function handleUpgradeDepot(
  state: GameState,
  depotId: string,
  expectedCost: number | undefined,
  targetTracks?: number,
): ConstructionApplyResult {
  const depot = state.depots.find((d) => d.id === depotId);
  if (!depot) return fail(state, 'Depo tidak ditemukan.', 'not-found');
  const target = targetTracks === undefined ? defaultDepotUpgradeTarget(depot) : targetTracks;
  const check = canUpgradeDepot(depot, target);
  if (!check.ok) return fail(state, check.reason ?? 'Upgrade depo tidak dapat dilakukan.', 'invalid-state');
  const deltaTracks = target - depotTrackCount(depot);
  const cost = depotUpgradeCost(state.meta.difficulty, deltaTracks);
  if (priceMismatch(expectedCost, cost)) {
    return fail(state, `Estimasi berubah: Rp${expectedCost ?? 0} → Rp${cost}. Tinjau ulang rencana sebelum menyetujui.`, 'price-mismatch');
  }
  if (!fundsOk(state, cost)) return fail(state, 'Kas tidak cukup untuk membiayai upgrade depo.', 'insufficient-funds');
  const seq = createIdSeq(state.nextEntitySeq);
  const projectId = allocId(seq, 'prj');
  const label = `Upgrade depo ${depot.name} (+${deltaTracks} jalur → ${target})`;
  const project = makeProject(
    projectId,
    'upgradeDepot',
    depotId,
    label,
    depotUpgradeTicks(
      state.meta.difficulty,
      state.sandbox.instantConstruction,
      deltaTracks,
      projectPaceOf(state),
    ),
    cost,
    { kind: 'upgradeDepot', depotId, targetTracks: target },
    state.time.totalTick,
  );
  let next: GameState = {
    ...state,
    nextEntitySeq: seq.next,
    depots: state.depots.map((d) => (d.id === depotId ? { ...d, upgradingProjectId: projectId } : d)),
    constructionProjects: [...state.constructionProjects, project],
    stationVersion: state.stationVersion + 1,
    projectsVersion: state.projectsVersion + 1,
  };
  next = debitCash(next, cost, 'depotUpgrade', label);
  return { ok: true, state: next };
}

function handleSellDepot(state: GameState, depotId: string): ConstructionApplyResult {
  const depot = state.depots.find((d) => d.id === depotId);
  if (!depot) return fail(state, 'Depo tidak ditemukan.', 'not-found');
  if (depot.status !== 'active') return fail(state, 'Hanya depo aktif yang dapat dijual.', 'invalid-state');
  if (depot.upgradingProjectId !== null) return fail(state, 'Depo sedang di-upgrade.', 'invalid-state');
  if (
    Object.values(state.fleet.units).some((unit) => unit.depotId === depotId && unit.status !== 'retired')
  ) {
    return fail(
      state,
      'Depo masih berisi unit armada (DEPOT_NOT_EMPTY). Jual atau pindahkan unit terlebih dahulu.',
      'depot-not-empty',
    );
  }
  if (nodeAttachmentCount(depot.nodeId, state.segments) > 0) {
    return fail(state, 'Depo masih terhubung rel. Bongkar rel terlebih dahulu.', 'invalid-state');
  }
  if (projectPendingOn(state, (p) => p.targetId === depotId)) {
    return fail(state, 'Depo masih terkait proyek yang berjalan.', 'invalid-state');
  }
  const refund = Math.round(depotBookValue(depot, state.time.totalTick) * DEMOLISH_REFUND_RATE);
  const nodes = state.nodes.filter((n) => n.id !== depot.nodeId);
  const switches = pruneOrphanSwitches(state.switches, nodes);
  let next: GameState = {
    ...state,
    depots: state.depots.filter((d) => d.id !== depotId),
    nodes,
    switches,
    networkVersion: state.networkVersion + 1,
    stationVersion: state.stationVersion + 1,
  };
  next = creditCash(next, refund, 'depotRefund', `Jual depo ${depot.name}`);
  return { ok: true, state: next };
}
