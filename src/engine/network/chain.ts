/**
 * chain.ts — Validasi, materialisasi & pratinjau rantai rel multi-titik (polyline) — murni.
 *
 * Dipakai UI (preview) dan Engine (buildTrackChain). Tiap leg menjadi satu segmen/proyek;
 * waypoint bersama menjadi node bersama; auto-split memecah leg > 20 km menjadi sub-leg ≤ 20 km.
 */

import {
  DEFAULT_TRACK_SPEED_CLASS_KMH,
  STATION_AREA_RADIUS_M,
  TRACK_MAX_GRADE,
  TRACK_MAX_LENGTH_M,
  TRACK_MIN_CURVE_RADIUS_M,
  TRACK_MIN_LENGTH_M,
  TRACK_OVERLAP_TOLERANCE_M,
  TRACK_SNAP_NODE_RADIUS_M,
} from '../balance';
import type {
  Coord,
  EndpointSnapInfo,
  Segment,
  SnapNodeInfo,
  SnapSegmentInfo,
  Station,
  SwitchKind,
  TrackChainPlan,
  TrackChainRequest,
  TrackChainResolvedNode,
  TrackChainSegmentPlan,
  TrackNode,
  TrackProjectPayload,
  TrackStructureKind,
  TrackValidationCode,
  TrackValidationIssue,
} from '../types';
import { estimateTrack } from './cost';
import {
  bearingDegLocal,
  buildFilletedChain,
  computeCornerFillet,
  countNodeAttachments,
  distanceMeters,
  distancePointToSegmentMeters,
  findNodeSnap,
  findSegmentSnap,
  isIntersectionAngleValid,
  lineAngleDeg,
  polylineLength,
  speedLimitForRadius,
  splitLongLegs,
} from './geometry';
import type { IdSeq } from './index';
import {
  collinearOverlapLengthM,
  distancePointToPolylineMeters,
  findBendNeighbor,
  issue,
  sampleTerrainAlongPolyline,
} from './validation';
import type { TrackPlanContext } from './validation';

function freeEndNearOther(
  coord: Coord,
  nodes: ReadonlyArray<TrackNode>,
  segments: ReadonlyArray<Segment>,
  excludeNodeIds: ReadonlyArray<string>,
): boolean {
  for (const node of nodes) {
    if (excludeNodeIds.includes(node.id)) continue;
    if (distanceMeters(coord, node.coord) <= TRACK_SNAP_NODE_RADIUS_M) return true;
  }
  for (const seg of segments) {
    if (distancePointToSegmentMeters(coord, seg.from, seg.to) <= TRACK_SNAP_NODE_RADIUS_M) return true;
  }
  return false;
}

/** Validasi & estimasi rantai rel multi-titik. Selalu mengembalikan plan (valid atau tidak). */
export function validateTrackChain(request: TrackChainRequest, ctx: TrackPlanContext): TrackChainPlan {
  const { nodes, segments, stations, probe } = ctx;
  const globalIssues: TrackValidationIssue[] = [];
  const autoSplit = request.autoSplit !== false;
  const rawWaypoints = request.waypoints;
  let waypoints: ReadonlyArray<Coord> = rawWaypoints;
  let autoSplitCount = 0;
  if (autoSplit && rawWaypoints.length >= 2) {
    const split = splitLongLegs(rawWaypoints, TRACK_MAX_LENGTH_M);
    waypoints = split.waypoints;
    autoSplitCount = split.added;
  }

  if (waypoints.length < 2) {
    globalIssues.push(issue('TOO_SHORT', 'Rantai rel membutuhkan minimal 2 titik.'));
    return {
      waypoints,
      resolvedNodes: [],
      segments: [],
      totalCost: 0,
      totalDays: 0,
      totalTicks: 0,
      lengthM: 0,
      curveRadiusM: null,
      speedLimitKmh: 120,
      issues: globalIssues,
      valid: false,
      tracks: request.tracks,
      requestedStructure: request.structure,
      electrified: request.electrified === true,
      autoSplit,
      autoSplitCount,
    };
  }

  // 1. Resolusi tiap waypoint: node (stasiun/depo/junction/buffer) → snap segmen interior → titik bebas.
  const resolvedNodes: TrackChainResolvedNode[] = waypoints.map((wp, index) => {
    const nodeSnap = findNodeSnap(wp, nodes, TRACK_SNAP_NODE_RADIUS_M);
    if (nodeSnap) {
      return {
        index,
        coord: nodeSnap.coord,
        kind: nodeSnap.nodeKind,
        existingNodeId: nodeSnap.nodeId,
        stationId: nodeSnap.stationId,
        depotId: nodeSnap.depotId,
        snapSegmentId: null,
        snapAlongM: null,
      };
    }
    const segSnap = findSegmentSnap(wp, segments, TRACK_SNAP_NODE_RADIUS_M);
    if (segSnap) {
      return {
        index,
        coord: segSnap.coord,
        kind: 'junction',
        existingNodeId: null,
        stationId: null,
        depotId: null,
        snapSegmentId: segSnap.segmentId,
        snapAlongM: segSnap.alongM,
      };
    }
    return {
      index,
      coord: wp,
      kind: 'buffer',
      existingNodeId: null,
      stationId: null,
      depotId: null,
      snapSegmentId: null,
      snapAlongM: null,
    };
  });
  const coords = resolvedNodes.map((node) => node.coord);
  const firstNode = resolvedNodes[0] as TrackChainResolvedNode;
  const lastNode = resolvedNodes[resolvedNodes.length - 1] as TrackChainResolvedNode;
  const firstCoord = coords[0] as Coord;
  const secondCoord = coords[1] as Coord;
  const lastCoord = coords[coords.length - 1] as Coord;
  const secondLastCoord = coords[coords.length - 2] as Coord;

  // 2. Geometri ber-fillet (termasuk tetangga segmen lama di node ujung).
  const startNeighbor =
    firstNode.existingNodeId !== null
      ? findBendNeighbor(firstNode.existingNodeId, firstCoord, secondCoord, nodes, segments)
      : null;
  const endNeighbor =
    lastNode.existingNodeId !== null
      ? findBendNeighbor(lastNode.existingNodeId, lastCoord, secondLastCoord, nodes, segments)
      : null;
  const chain = buildFilletedChain(coords, {
    startNeighbor: startNeighbor ? startNeighbor.coord : null,
    endNeighbor: endNeighbor ? endNeighbor.coord : null,
  });

  const stationById = new Map<string, Station>();
  for (const station of stations) stationById.set(station.id, station);
  const plannedNodeUsage = new Map<string, number>();
  const segmentPlans: TrackChainSegmentPlan[] = [];
  const allIssues: TrackValidationIssue[] = [];

  const snapForNode = (resolved: TrackChainResolvedNode, seg: Segment | undefined): EndpointSnapInfo => {
    if (resolved.existingNodeId !== null) {
      const snap: SnapNodeInfo = {
        kind: 'node',
        nodeId: resolved.existingNodeId,
        nodeKind: resolved.kind,
        coord: resolved.coord,
        distanceM: 0,
        stationId: resolved.stationId,
        depotId: resolved.depotId,
      };
      return snap;
    }
    if (resolved.snapSegmentId !== null && resolved.snapAlongM !== null && seg) {
      const snap: SnapSegmentInfo = {
        kind: 'segment',
        segmentId: resolved.snapSegmentId,
        coord: resolved.coord,
        alongM: resolved.snapAlongM,
        distanceM: 0,
        bearingDeg: bearingDegLocal(seg.from, seg.to),
      };
      return snap;
    }
    return { kind: 'free', coord: resolved.coord };
  };

  for (let i = 0; i < resolvedNodes.length - 1; i += 1) {
    const a = resolvedNodes[i] as TrackChainResolvedNode;
    const b = resolvedNodes[i + 1] as TrackChainResolvedNode;
    const geom = chain.segments[i];
    const points: ReadonlyArray<Coord> = geom ? geom.points : [a.coord, b.coord];
    const lengthM = geom ? geom.lengthM : distanceMeters(a.coord, b.coord);
    const localIssues: TrackValidationIssue[] = [];
    const add = (code: TrackValidationCode, message: string): void => {
      if (!localIssues.some((existing) => existing.code === code)) localIssues.push(issue(code, message));
    };

    // Ujung sama.
    if (
      distanceMeters(a.coord, b.coord) < 1 ||
      (a.existingNodeId !== null && a.existingNodeId === b.existingNodeId)
    ) {
      add('SAME_ENDPOINT', 'Titik awal dan akhir rel tidak boleh sama.');
    }

    // Panjang.
    if (lengthM > 0 && lengthM < TRACK_MIN_LENGTH_M) {
      add('TOO_SHORT', `Panjang rel minimum ${TRACK_MIN_LENGTH_M} m (saat ini ${Math.round(lengthM)} m).`);
    }
    if (lengthM > TRACK_MAX_LENGTH_M) {
      add('TOO_LONG', `Panjang rel maksimum ${TRACK_MAX_LENGTH_M} m per segmen (saat ini ${Math.round(lengthM)} m).`);
    }

    // Radius lengkung: fillet rantai + belokan terhadap segmen lama di node ujung.
    let minRadius = Number.POSITIVE_INFINITY;
    if (geom?.startRadiusM != null) minRadius = Math.min(minRadius, geom.startRadiusM);
    if (geom?.endRadiusM != null) minRadius = Math.min(minRadius, geom.endRadiusM);
    const bendAgainstExisting = (resolved: TrackChainResolvedNode, selfOther: Coord): void => {
      if (resolved.existingNodeId === null) return;
      for (const seg of segments) {
        if (seg.status !== 'active' && seg.status !== 'constructing') continue;
        if (seg.fromNodeId !== resolved.existingNodeId && seg.toNodeId !== resolved.existingNodeId) continue;
        const otherNodeId = seg.fromNodeId === resolved.existingNodeId ? seg.toNodeId : seg.fromNodeId;
        const otherNode = nodes.find((n) => n.id === otherNodeId);
        const neighborCoord: Coord = otherNode
          ? otherNode.coord
          : seg.fromNodeId === resolved.existingNodeId
            ? seg.to
            : seg.from;
        const fillet = computeCornerFillet(neighborCoord, resolved.coord, selfOther);
        if (fillet && fillet.radiusM < minRadius) minRadius = fillet.radiusM;
      }
    };
    bendAgainstExisting(a, b.coord);
    bendAgainstExisting(b, a.coord);

    if (minRadius < TRACK_MIN_CURVE_RADIUS_M) {
      add(
        'CURVE_TOO_TIGHT',
        `Radius lengkung ${Math.round(minRadius)} m kurang dari minimum ${TRACK_MIN_CURVE_RADIUS_M} m.`,
      );
    }
    const curveRadiusM = Number.isFinite(minRadius) ? minRadius : null;
    const speedLimitKmh =
      curveRadiusM === null
        ? 120
        : minRadius < TRACK_MIN_CURVE_RADIUS_M
          ? 60
          : speedLimitForRadius(curveRadiusM);

    // Sudut perpotongan snap segmen.
    for (const resolved of [a, b]) {
      if (resolved.snapSegmentId === null || resolved.snapAlongM === null) continue;
      const snapped = segments.find((seg) => seg.id === resolved.snapSegmentId);
      if (!snapped) continue;
      const segBearing = bearingDegLocal(snapped.from, snapped.to);
      const legBearing = resolved === a ? bearingDegLocal(a.coord, b.coord) : bearingDegLocal(b.coord, a.coord);
      if (!isIntersectionAngleValid(lineAngleDeg(legBearing, segBearing))) {
        add(
          'SNAP_ANGLE_INVALID',
          'Sudut perpotongan dengan rel yang ada harus 20°–160° (tidak boleh sejajar).',
        );
      }
    }

    // Kapasitas platform stasiun (termasuk pemakaian dari segmen rantai sebelumnya).
    const consumeStation = (resolved: TrackChainResolvedNode): void => {
      if (resolved.existingNodeId === null || resolved.kind !== 'station' || !resolved.stationId) return;
      const station = stationById.get(resolved.stationId);
      if (!station) return;
      const used = countNodeAttachments(resolved.existingNodeId, segments) + (plannedNodeUsage.get(resolved.existingNodeId) ?? 0);
      if (used >= station.platformTracks) {
        add(
          'STATION_PLATFORM_FULL',
          `Jalur platform ${station.name} penuh (${used}/${station.platformTracks}). Tambah jalur platform terlebih dahulu.`,
        );
      }
      plannedNodeUsage.set(resolved.existingNodeId, (plannedNodeUsage.get(resolved.existingNodeId) ?? 0) + 1);
    };
    if (i === 0 || a.existingNodeId !== (resolvedNodes[i - 1] as TrackChainResolvedNode).existingNodeId) {
      consumeStation(a);
    }
    if (b.existingNodeId !== a.existingNodeId) consumeStation(b);

    // Sampling medan sepanjang geometri.
    const terrain = sampleTerrainAlongPolyline(points, probe);
    const steepMicroGrade = terrain.maxGrade > TRACK_MAX_GRADE;
    const gentleEndToEnd = terrain.endToEndGrade <= TRACK_MAX_GRADE;
    const autoStructure: TrackStructureKind = terrain.anyWater
      ? 'bridge'
      : terrain.anyDense
        ? 'elevated'
        : steepMicroGrade && gentleEndToEnd
          ? 'embankment'
          : 'atGrade';
    const structure: TrackStructureKind = request.structure === 'auto' ? autoStructure : request.structure;

    if (terrain.anyOutside) add('OUTSIDE_UNLOCKED_REGION', 'Rel berada di luar wilayah terbuka (R0).');
    const gradeForValidation =
      structure === 'atGrade' ? terrain.maxGrade : terrain.endToEndGrade;
    if (gradeForValidation > TRACK_MAX_GRADE) {
      add(
        'GRADE_TOO_STEEP',
        `Kemiringan rel ${(gradeForValidation * 100).toFixed(1).replace('.', ',')}% melebihi batas ${(TRACK_MAX_GRADE * 100).toFixed(0)}%.`,
      );
    }

    // CROSSES_STATION (stasiun yang bukan ujung segmen).
    const snappedStationNodes = new Set<string>();
    if (a.existingNodeId !== null) snappedStationNodes.add(a.existingNodeId);
    if (b.existingNodeId !== null) snappedStationNodes.add(b.existingNodeId);
    for (const station of stations) {
      if (station.status !== 'active' && station.status !== 'constructing') continue;
      if (station.nodeId && snappedStationNodes.has(station.nodeId)) continue;
      if (distancePointToPolylineMeters(station.coord, points) < STATION_AREA_RADIUS_M) {
        add(
          'CROSSES_STATION',
          `Rel memotong area ${station.name} tanpa menyambung ke stasiun. Sambungkan ke node stasiun atau geser rute.`,
        );
        break;
      }
    }

    // OVERLAPS_SEGMENT (kecuali segmen yang memang di-snap sebagai junction).
    for (const seg of segments) {
      if (seg.status !== 'active' && seg.status !== 'constructing') continue;
      if (a.snapSegmentId === seg.id || b.snapSegmentId === seg.id) continue;
      const overlap = collinearOverlapLengthM(a.coord, b.coord, seg.from, seg.to);
      if (overlap > TRACK_OVERLAP_TOLERANCE_M) {
        add(
          'OVERLAPS_SEGMENT',
          `Rel tumpang tindih ${Math.round(overlap)} m dengan segmen lain (maksimum ${TRACK_OVERLAP_TOLERANCE_M} m tanpa node bersama).`,
        );
        break;
      }
    }

    // DANGLING_END hanya untuk ujung bebas keseluruhan rantai.
    if (i === 0 && a.existingNodeId === null && a.snapSegmentId === null) {
      if (freeEndNearOther(a.coord, nodes, segments, [])) {
        add(
          'DANGLING_END',
          'Ujung rel menggantung di lintasan lain tanpa node/wesel. Sambungkan ke segmen aktif atau pindahkan ujungnya.',
        );
      }
    }
    if (i === resolvedNodes.length - 2 && b.existingNodeId === null && b.snapSegmentId === null) {
      if (freeEndNearOther(b.coord, nodes, segments, [])) {
        add(
          'DANGLING_END',
          'Ujung rel menggantung di lintasan lain tanpa node/wesel. Sambungkan ke segmen aktif atau pindahkan ujungnya.',
        );
      }
    }

    // Portal jembatan/terowongan.
    const startWater = probe.isInWater(a.coord);
    const endWater = probe.isInWater(b.coord);
    if (structure === 'bridge') {
      if (startWater || endWater) {
        add('INVALID_PORTAL', 'Jembatan tidak boleh berakhir di tengah perairan; portal harus di daratan.');
      }
    } else if (structure === 'tunnel') {
      const lowPortal = probe.elevationAt(a.coord) <= 0 || probe.elevationAt(b.coord) <= 0;
      if (startWater || endWater || lowPortal) {
        add('INVALID_PORTAL', 'Portal terowongan harus berada di daratan/elevasi permukaan yang valid.');
      }
    } else if (structure !== 'elevated' && terrain.anyWater) {
      add('INVALID_PORTAL', 'Rel sebidang/timbunan tidak boleh melintasi perairan; gunakan jembatan atau layang.');
    }

    // Biaya & waktu per segmen.
    const switchKinds: SwitchKind[] = [];
    if (a.snapSegmentId !== null) switchKinds.push(b.snapSegmentId !== null ? 'crossover' : 'single');
    else if (b.snapSegmentId !== null) switchKinds.push('single');
    const estimate = estimateTrack({
      shares: terrain.terrainMix,
      tracks: request.tracks,
      structure,
      switchKinds,
      difficulty: ctx.difficulty,
      instantConstruction: ctx.instantConstruction,
      projectPace: ctx.projectPace,
    });

    const startSnap = snapForNode(a, a.snapSegmentId ? segments.find((seg) => seg.id === a.snapSegmentId) : undefined);
    const endSnap = snapForNode(b, b.snapSegmentId ? segments.find((seg) => seg.id === b.snapSegmentId) : undefined);

    for (const local of localIssues) {
      allIssues.push({
        code: local.code,
        message: resolvedNodes.length > 2 ? `[Segmen ${i + 1}] ${local.message}` : local.message,
      });
    }

    segmentPlans.push({
      index: i,
      from: a.coord,
      to: b.coord,
      geometry: points,
      lengthM,
      cost: estimate.cost,
      days: estimate.days,
      totalTicks: estimate.totalTicks,
      speedLimitKmh,
      curveRadiusM,
      structure,
      terrainMix: terrain.terrainMix,
      issues: localIssues,
      valid: localIssues.length === 0,
      startSnap,
      endSnap,
    });
  }

  let totalCost = 0;
  let totalDays = 0;
  let totalTicks = 0;
  let totalLength = 0;
  let minCurve: number | null = null;
  let minSpeed = 120;
  for (const seg of segmentPlans) {
    totalCost += seg.cost;
    totalDays += seg.days;
    totalTicks += seg.totalTicks;
    totalLength += seg.lengthM;
    if (seg.curveRadiusM !== null && (minCurve === null || seg.curveRadiusM < minCurve)) minCurve = seg.curveRadiusM;
    if (seg.speedLimitKmh < minSpeed) minSpeed = seg.speedLimitKmh;
  }
  if (request.expectedCost !== undefined && Math.abs(totalCost - request.expectedCost) > 1) {
    globalIssues.push(
      issue('PRICE_MISMATCH', `Estimasi berubah: Rp${request.expectedCost} → Rp${totalCost}. Tinjau ulang rencana sebelum menyetujui.`),
    );
  }
  if (ctx.checkFunds !== false && !ctx.unlimitedMoney && ctx.cash < totalCost) {
    globalIssues.push(issue('INSUFFICIENT_FUNDS', 'Kas tidak cukup untuk membiayai proyek ini.'));
  }
  const issues: ReadonlyArray<TrackValidationIssue> = [...allIssues, ...globalIssues];
  const valid = issues.length === 0 && segmentPlans.every((seg) => seg.valid);

  return {
    waypoints,
    resolvedNodes,
    segments: segmentPlans,
    totalCost,
    totalDays,
    totalTicks,
    lengthM: totalLength,
    curveRadiusM: minCurve,
    speedLimitKmh: minSpeed,
    issues,
    valid,
    tracks: request.tracks,
    requestedStructure: request.structure,
    electrified: request.electrified === true,
    autoSplit,
    autoSplitCount,
  };
}

/** Pratinjau rantai rel (dipakai UI; validasi sama dengan command buildTrackChain). */
export function previewTrackChainPlan(
  state: {
    readonly nodes: ReadonlyArray<TrackNode>;
    readonly segments: ReadonlyArray<Segment>;
    readonly stations: ReadonlyArray<Station>;
  },
  ctx: Omit<TrackPlanContext, 'nodes' | 'segments' | 'stations'>,
  request: TrackChainRequest,
): TrackChainPlan {
  return validateTrackChain(request, {
    nodes: state.nodes,
    segments: state.segments,
    stations: state.stations,
    probe: ctx.probe,
    difficulty: ctx.difficulty,
    instantConstruction: ctx.instantConstruction,
    ...(ctx.projectPace !== undefined ? { projectPace: ctx.projectPace } : {}),
    cash: ctx.cash,
    unlimitedMoney: ctx.unlimitedMoney,
    ...(ctx.checkFunds !== undefined ? { checkFunds: ctx.checkFunds } : {}),
  });
}

export interface TrackChainMaterializedSegment {
  readonly payload: TrackProjectPayload;
  readonly cost: number;
  readonly totalTicks: number;
  readonly lengthM: number;
}

export interface TrackChainMaterialization {
  readonly segments: ReadonlyArray<TrackChainMaterializedSegment>;
  readonly startSnap: EndpointSnapInfo;
}

/** Alokasikan node, split, wesel & payload proyek untuk seluruh segmen rantai (ID deterministik). */
export function materializeTrackChainPayloads(plan: TrackChainPlan, seq: IdSeq): TrackChainMaterialization {
  const newNodesByIndex = new Map<number, TrackNode>();
  const nodeIdByIndex = new Map<number, string>();
  const allNewNodes: TrackNode[] = [];
  for (const resolved of plan.resolvedNodes) {
    if (resolved.existingNodeId !== null) {
      nodeIdByIndex.set(resolved.index, resolved.existingNodeId);
      continue;
    }
    const nodeId = `node-${String(seq.next)}`;
    seq.next += 1;
    const node: TrackNode = {
      id: nodeId,
      coord: resolved.coord,
      kind: resolved.kind,
      stationId: resolved.stationId,
      depotId: resolved.depotId,
    };
    newNodesByIndex.set(resolved.index, node);
    nodeIdByIndex.set(resolved.index, nodeId);
    allNewNodes.push(node);
  }
  const nodeIdAt = (index: number): string => nodeIdByIndex.get(index) as string;

  const splits = new Map<number, { nodeId: string; segmentId: string; alongM: number; coord: Coord }>();
  for (const resolved of plan.resolvedNodes) {
    if (resolved.snapSegmentId !== null && resolved.snapAlongM !== null) {
      splits.set(resolved.index, {
        nodeId: nodeIdAt(resolved.index),
        segmentId: resolved.snapSegmentId,
        alongM: resolved.snapAlongM,
        coord: resolved.coord,
      });
    }
  }
  const switches = new Map<number, { kind: SwitchKind; nodeId: string }>();
  const materialized: TrackChainMaterializedSegment[] = [];
  for (const seg of plan.segments) {
    const fromIdx = seg.index;
    const toIdx = seg.index + 1;
    const fromNode = plan.resolvedNodes[fromIdx];
    const toNode = plan.resolvedNodes[toIdx];
    if (!fromNode || !toNode) continue;
    const payloadNewNodes: TrackNode[] = [];
    for (const idx of [fromIdx, toIdx]) {
      const node = newNodesByIndex.get(idx);
      if (node && !payloadNewNodes.some((existing) => existing.id === node.id)) payloadNewNodes.push(node);
    }
    const payloadSplits: Array<{ nodeId: string; segmentId: string; alongM: number; coord: Coord }> = [];
    for (const idx of [fromIdx, toIdx]) {
      const split = splits.get(idx);
      if (split) {
        payloadSplits.push(split);
        splits.delete(idx);
      }
    }
    const payloadSwitches: Array<{ kind: SwitchKind; nodeId: string }> = [];
    const pushSwitch = (idx: number, kind: SwitchKind): void => {
      if (switches.has(idx)) return;
      const entry = { kind, nodeId: nodeIdAt(idx) };
      switches.set(idx, entry);
      payloadSwitches.push(entry);
    };
    if (fromNode.snapSegmentId !== null) pushSwitch(fromIdx, toNode.snapSegmentId !== null ? 'crossover' : 'single');
    if (toNode.snapSegmentId !== null) pushSwitch(toIdx, 'single');

    const payload: TrackProjectPayload = {
      kind: 'track',
      from: seg.from,
      to: seg.to,
      tracks: plan.tracks,
      structure: seg.structure,
      speedClassKmh: DEFAULT_TRACK_SPEED_CLASS_KMH,
      speedLimitKmh: seg.speedLimitKmh,
      lengthM: seg.lengthM,
      terrainMix: seg.terrainMix,
      electrified: plan.electrified,
      startSnap: seg.startSnap,
      endSnap: seg.endSnap,
      fromNodeId: nodeIdAt(fromIdx),
      toNodeId: nodeIdAt(toIdx),
      newNodes: payloadNewNodes,
      splits: payloadSplits,
      newSwitches: payloadSwitches,
      geometry: seg.geometry,
      curveRadiusM: seg.curveRadiusM,
    };
    materialized.push({ payload, cost: seg.cost, totalTicks: seg.totalTicks, lengthM: seg.lengthM });
  }
  const first = plan.segments[0];
  return {
    segments: materialized,
    startSnap: first ? first.startSnap : { kind: 'free', coord: plan.waypoints[0] ?? { lng: 0, lat: 0 } },
  };
}

/** Ringkasan jumlah segmen untuk tooltip (dipakai UI helper; deterministik). */
export function countChainSegments(waypoints: ReadonlyArray<Coord>, autoSplit: boolean): number {
  if (waypoints.length < 2) return 0;
  if (!autoSplit) return waypoints.length - 1;
  return splitLongLegs(waypoints, TRACK_MAX_LENGTH_M).waypoints.length - 1;
}

/** Operator bantu: titik tengah polyline untuk label jarak. */
export function polylineMidpoint(points: ReadonlyArray<Coord>): Coord {
  if (points.length === 0) return { lng: 0, lat: 0 };
  const total = polylineLength(points);
  if (total <= 0) return points[0] as Coord;
  let remaining = total / 2;
  for (let i = 0; i < points.length - 1; i += 1) {
    const a = points[i] as Coord;
    const b = points[i + 1] as Coord;
    const leg = distanceMeters(a, b);
    if (remaining <= leg) {
      const t = leg > 0 ? remaining / leg : 0;
      return { lng: a.lng + (b.lng - a.lng) * t, lat: a.lat + (b.lat - a.lat) * t };
    }
    remaining -= leg;
  }
  return points[points.length - 1] as Coord;
}
