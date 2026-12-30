/**
 * validation.ts — Validasi rencana rel (8 aturan pemblokir + PRICE_MISMATCH) & estimasi.
 *
 * Dipakai UI (preview real-time) DAN Engine (validasi ulang saat Command dieksekusi).
 * Murni: tanpa DOM, tanpa acak, tanpa waktu.
 */

import {
  STATION_AREA_RADIUS_M,
  TRACK_ANGLE_STEP_DEG,
  TRACK_FILLET_MIN_DEFLECTION_DEG,
  TRACK_MAX_GRADE,
  TRACK_MAX_LENGTH_M,
  TRACK_MIN_CURVE_RADIUS_M,
  TRACK_MIN_LENGTH_M,
  TRACK_OVERLAP_ANGLE_TOLERANCE_DEG,
  TRACK_OVERLAP_TOLERANCE_M,
  TRACK_SAMPLE_INTERVAL_M,
  TRACK_SNAP_NODE_RADIUS_M,
} from '../balance';
import type { Difficulty, ProjectPace, TrackTerrainClass } from '../balance';
import type {
  Coord,
  EndpointSnapInfo,
  Segment,
  SnapNodeInfo,
  SnapSegmentInfo,
  Station,
  SwitchKind,
  TerrainShare,
  TrackNode,
  TrackPlanPreview,
  TrackStructureKind,
  TrackStructureSelection,
  TrackTracks,
  TrackValidationCode,
  TrackValidationIssue,
} from '../types';
import { estimateTrack } from './cost';
import {
  bearingDegLocal,
  buildFilletedChain,
  computeCornerFillet,
  countNodeAttachments,
  curveRadiusForBend,
  deflectionDegForJoin,
  distanceMeters,
  distancePointToSegmentMeters,
  findEndpointSnap,
  isIntersectionAngleValid,
  lineAngleDeg,
  polylineLength,
  projectCoord,
  projectPointOnSegment,
  snapCollinear,
  snapEndpointToAngleStep,
  speedLimitForRadius,
} from './geometry';
import type { TerrainProbe } from './probe';

const TERRAIN_ORDER: ReadonlyArray<TrackTerrainClass> = ['flat', 'hilly', 'mountain', 'swamp', 'dense'];

export interface TrackPlanRequest {
  readonly start: Coord;
  readonly end: Coord;
  readonly tracks: TrackTracks;
  readonly structure: TrackStructureSelection;
  readonly electrified?: boolean;
  /** Titik sebelumnya (untuk snap kelurusan terhadap segmen sebelumnya). */
  readonly prevPoint?: Coord | null;
  readonly expectedCost?: number;
  /** Default true (kompatibel). False = ujung bebas tidak dibulatkan ke kelipatan 5°. */
  readonly snapAngle?: boolean;
}

export interface TrackPlanContext {
  readonly nodes: ReadonlyArray<TrackNode>;
  readonly segments: ReadonlyArray<Segment>;
  readonly stations: ReadonlyArray<Station>;
  readonly probe: TerrainProbe;
  readonly difficulty: Difficulty;
  readonly instantConstruction: boolean;
  /** Tempo proyek aktif (default `fast` di `balance.ts`). */
  readonly projectPace?: ProjectPace;
  readonly cash: number;
  readonly unlimitedMoney: boolean;
  /** Default true. */
  readonly checkFunds?: boolean;
}

export interface TrackGeometryPlan {
  readonly preview: TrackPlanPreview;
  readonly request: TrackPlanRequest;
  readonly startSnap: EndpointSnapInfo;
  readonly endSnap: EndpointSnapInfo;
  readonly switchKinds: ReadonlyArray<SwitchKind>;
  readonly electrified: boolean;
  readonly issues: ReadonlyArray<TrackValidationIssue>;
  readonly valid: boolean;
}

export function issue(code: TrackValidationCode, message: string): TrackValidationIssue {
  return { code, message };
}

function isNodeSnap(snap: EndpointSnapInfo): snap is SnapNodeInfo {
  return snap.kind === 'node';
}

function isSegmentSnap(snap: EndpointSnapInfo): snap is SnapSegmentInfo {
  return snap.kind === 'segment';
}

/** Panjang tumpang tindih (meter) dua segmen yang kolinear dalam toleransi. */
export function collinearOverlapLengthM(
  a: Coord,
  b: Coord,
  c: Coord,
  d: Coord,
  toleranceM: number = TRACK_OVERLAP_TOLERANCE_M,
  angleToleranceDeg: number = TRACK_OVERLAP_ANGLE_TOLERANCE_DEG,
): number {
  const lenAB = distanceMeters(a, b);
  if (lenAB <= 1e-6) return 0;
  const angle = lineAngleDeg(bearingDegLocal(a, b), bearingDegLocal(c, d));
  if (angle > angleToleranceDeg) return 0;
  const refLat = (a.lat + b.lat + c.lat + d.lat) / 4;
  const pa = projectCoord(a, refLat);
  const pb = projectCoord(b, refLat);
  const pc = projectCoord(c, refLat);
  const pd = projectCoord(d, refLat);
  const ux = (pb.x - pa.x) / lenAB;
  const uy = (pb.y - pa.y) / lenAB;
  const perp = (p: { x: number; y: number }): number => Math.abs((p.x - pa.x) * uy - (p.y - pa.y) * ux);
  if (perp(pc) > toleranceM && perp(pd) > toleranceM) return 0;
  const tc = (pc.x - pa.x) * ux + (pc.y - pa.y) * uy;
  const td = (pd.x - pa.x) * ux + (pd.y - pa.y) * uy;
  const lo = Math.min(tc, td);
  const hi = Math.max(tc, td);
  return Math.max(0, Math.min(lenAB, hi) - Math.max(0, lo));
}

/** Apakah ujung bebas berada dalam radius snap dari node/segmen lain (menggantung tanpa node/wesel). */
function freeEndDangles(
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
    const proj = projectPointOnSegment(coord, seg.from, seg.to);
    if (proj.distanceM <= TRACK_SNAP_NODE_RADIUS_M) return true;
  }
  return false;
}

/** Titik pada polyline sejauh `distanceM` dari titik pertama. */
export function pointAlongPolyline(points: ReadonlyArray<Coord>, distanceM: number): Coord {
  if (points.length === 0) return { lng: 0, lat: 0 };
  const first = points[0] as Coord;
  if (points.length === 1 || distanceM <= 0) return first;
  let remaining = distanceM;
  for (let i = 0; i < points.length - 1; i += 1) {
    const a = points[i];
    const b = points[i + 1];
    if (!a || !b) continue;
    const leg = distanceMeters(a, b);
    if (leg <= 1e-9) continue;
    if (remaining <= leg || i === points.length - 2) {
      const t = Math.min(1, Math.max(0, remaining / leg));
      return { lng: a.lng + (b.lng - a.lng) * t, lat: a.lat + (b.lat - a.lat) * t };
    }
    remaining -= leg;
  }
  return points[points.length - 1] as Coord;
}

export interface PolylineTerrainSummary {
  readonly terrainMix: ReadonlyArray<TerrainShare>;
  readonly anyWater: boolean;
  readonly anyDense: boolean;
  readonly anyOutside: boolean;
  readonly maxGrade: number;
  readonly endToEndGrade: number;
}

/** Sampling medan, elevasi, perairan, kawasan padat sepanjang polyline geometri rel. */
export function sampleTerrainAlongPolyline(
  points: ReadonlyArray<Coord>,
  probe: TerrainProbe,
): PolylineTerrainSummary {
  const lengthM = polylineLength(points);
  const sampleCount = Math.max(1, Math.ceil(Math.max(lengthM, 1) / TRACK_SAMPLE_INTERVAL_M));
  const subLen = lengthM / sampleCount;
  const samples: ReturnType<TerrainProbe['sample']>[] = [];
  for (let i = 0; i <= sampleCount; i += 1) {
    samples.push(probe.sample(pointAlongPolyline(points, (lengthM * i) / sampleCount)));
  }
  const midSamples: ReturnType<TerrainProbe['sample']>[] = [];
  for (let i = 0; i < sampleCount; i += 1) {
    midSamples.push(probe.sample(pointAlongPolyline(points, (lengthM * (i + 0.5)) / sampleCount)));
  }
  let anyWater = false;
  let anyDense = false;
  let anyOutside = false;
  let maxGrade = 0;
  const startElev = samples.length > 0 ? (samples[0] as ReturnType<TerrainProbe['sample']>).elevationM : 0;
  const endElev = samples.length > 0 ? (samples[samples.length - 1] as ReturnType<TerrainProbe['sample']>).elevationM : 0;
  for (const s of samples) {
    if (s.isWater) anyWater = true;
    if (s.isDense) anyDense = true;
    if (!s.inRegion) anyOutside = true;
  }
  for (const s of midSamples) {
    if (s.isWater) anyWater = true;
    if (s.isDense) anyDense = true;
  }
  for (let i = 0; i < samples.length - 1; i += 1) {
    const a = samples[i];
    const b = samples[i + 1];
    if (!a || !b || subLen <= 0) continue;
    const grade = Math.abs(b.elevationM - a.elevationM) / subLen;
    if (grade > maxGrade) maxGrade = grade;
  }
  const shareMap = new Map<TrackTerrainClass, number>();
  for (const s of midSamples) {
    shareMap.set(s.terrain, (shareMap.get(s.terrain) ?? 0) + subLen);
  }
  const terrainMix: TerrainShare[] = [];
  for (const terrain of TERRAIN_ORDER) {
    const len = shareMap.get(terrain);
    if (len !== undefined && len > 0) terrainMix.push({ terrain, lengthM: len });
  }
  const endToEndGrade = lengthM > 0 ? Math.abs(endElev - startElev) / lengthM : 0;
  return { terrainMix, anyWater, anyDense, anyOutside, maxGrade, endToEndGrade };
}

/** Jarak minimum titik ke polyline (meter). */
export function distancePointToPolylineMeters(point: Coord, points: ReadonlyArray<Coord>): number {
  if (points.length === 0) return Number.POSITIVE_INFINITY;
  if (points.length === 1) return distanceMeters(point, points[0] as Coord);
  let best = Number.POSITIVE_INFINITY;
  for (let i = 0; i < points.length - 1; i += 1) {
    const a = points[i];
    const b = points[i + 1];
    if (!a || !b) continue;
    const d = distancePointToSegmentMeters(point, a, b);
    if (d < best) best = d;
  }
  return best;
}

/**
 * Cari kaki tetangga (segmen hidup yang menempel di node) yang membentuk belokan paling landai
 * terhadap arah node → otherCoord. Dipakai bersama oleh preview dan recompute geometri.
 */
export function findBendNeighbor(
  nodeId: string,
  nodeCoord: Coord,
  otherCoord: Coord,
  nodes: ReadonlyArray<TrackNode>,
  segments: ReadonlyArray<Segment>,
  excludeSegmentIds?: ReadonlyArray<string>,
): { readonly coord: Coord; readonly segmentId: string } | null {
  let best: { coord: Coord; deflection: number; segmentId: string } | null = null;
  const newOutward = bearingDegLocal(nodeCoord, otherCoord);
  for (const seg of segments) {
    if (seg.status !== 'active' && seg.status !== 'constructing') continue;
    if (excludeSegmentIds && excludeSegmentIds.includes(seg.id)) continue;
    if (seg.fromNodeId !== nodeId && seg.toNodeId !== nodeId) continue;
    const otherNodeId = seg.fromNodeId === nodeId ? seg.toNodeId : seg.fromNodeId;
    const otherNode = nodes.find((n) => n.id === otherNodeId);
    const other = otherNode ? otherNode.coord : seg.fromNodeId === nodeId ? seg.to : seg.from;
    const deflection = deflectionDegForJoin(bearingDegLocal(nodeCoord, other), newOutward);
    if (deflection <= TRACK_FILLET_MIN_DEFLECTION_DEG) continue;
    if (!best || deflection < best.deflection || (deflection === best.deflection && seg.id < best.segmentId)) {
      best = { coord: other, deflection, segmentId: seg.id };
    }
  }
  return best ? { coord: best.coord, segmentId: best.segmentId } : null;
}

/** Validasi & estimasi rencana rel. Selalu mengembalikan preview (valid atau tidak). */
export function validateTrackPlan(request: TrackPlanRequest, ctx: TrackPlanContext): TrackGeometryPlan {
  const { nodes, segments, stations, probe } = ctx;
  const issues: TrackValidationIssue[] = [];
  const add = (code: TrackValidationCode, message: string): void => {
    if (!issues.some((existing) => existing.code === code)) issues.push(issue(code, message));
  };
  const useAngleSnap = request.snapAngle !== false;

  // 1. Snapping ujung (node dulu, lalu segmen aktif interior).
  const startSnapRaw = findEndpointSnap(request.start, nodes, segments, TRACK_SNAP_NODE_RADIUS_M);
  const endSnapRaw = findEndpointSnap(request.end, nodes, segments, TRACK_SNAP_NODE_RADIUS_M);

  let startCoord: Coord = startSnapRaw ? startSnapRaw.coord : request.start;
  let endCoord: Coord = endSnapRaw ? endSnapRaw.coord : request.end;

  // 2. Snap kelurusan & pembulatan sudut 5° hanya untuk ujung bebas (bila snapAngle aktif).
  if (useAngleSnap) {
    if (!startSnapRaw && !endSnapRaw) {
      endCoord = snapCollinear(request.prevPoint ?? null, startCoord, endCoord);
      endCoord = snapEndpointToAngleStep(startCoord, endCoord, TRACK_ANGLE_STEP_DEG);
    } else if (!endSnapRaw) {
      endCoord = snapEndpointToAngleStep(startCoord, endCoord, TRACK_ANGLE_STEP_DEG);
    } else if (!startSnapRaw) {
      startCoord = snapEndpointToAngleStep(endCoord, startCoord, TRACK_ANGLE_STEP_DEG);
    }
  }

  const startSnap: EndpointSnapInfo = startSnapRaw
    ? { ...startSnapRaw, coord: startCoord }
    : { kind: 'free', coord: startCoord };
  const endSnap: EndpointSnapInfo = endSnapRaw
    ? { ...endSnapRaw, coord: endCoord }
    : { kind: 'free', coord: endCoord };

  // 2b. Geometri ber-fillet: tetangga yang menempel di node ujung ikut dihitung.
  const startNeighbor = isNodeSnap(startSnap)
    ? findBendNeighbor(startSnap.nodeId, startCoord, endCoord, nodes, segments)
    : null;
  const endNeighbor = isNodeSnap(endSnap)
    ? findBendNeighbor(endSnap.nodeId, endCoord, startCoord, nodes, segments)
    : null;
  const chain = buildFilletedChain([startCoord, endCoord], {
    startNeighbor: startNeighbor ? startNeighbor.coord : null,
    endNeighbor: endNeighbor ? endNeighbor.coord : null,
  });
  const segmentGeometry = chain.segments[0];
  const geometry: ReadonlyArray<Coord> = segmentGeometry ? segmentGeometry.points : [startCoord, endCoord];
  const lengthM = segmentGeometry ? segmentGeometry.lengthM : distanceMeters(startCoord, endCoord);
  const bearing = lengthM > 0 ? bearingDegLocal(startCoord, endCoord) : 0;

  // 3. Ujung sama.
  if (distanceMeters(startCoord, endCoord) < 1) {
    add('SAME_ENDPOINT', 'Titik awal dan akhir rel tidak boleh sama.');
  }

  // 4. Sudut perpotongan snap segmen wajib 20°–160° (paralel < 20° ditolak).
  if (isSegmentSnap(startSnap)) {
    if (!isIntersectionAngleValid(lineAngleDeg(bearing, startSnap.bearingDeg))) {
      add('SNAP_ANGLE_INVALID', 'Sudut perpotongan dengan rel yang ada harus 20°–160° (tidak boleh sejajar).');
    }
  }
  if (isSegmentSnap(endSnap)) {
    if (!isIntersectionAngleValid(lineAngleDeg(bearing, endSnap.bearingDeg))) {
      add('SNAP_ANGLE_INVALID', 'Sudut perpotongan dengan rel yang ada harus 20°–160° (tidak boleh sejajar).');
    }
  }

  // 5. Kapasitas jalur platform stasiun.
  const stationById = new Map<string, Station>();
  for (const station of stations) stationById.set(station.id, station);
  for (const snap of [startSnap, endSnap]) {
    if (!isNodeSnap(snap) || snap.nodeKind !== 'station' || !snap.stationId) continue;
    const station = stationById.get(snap.stationId);
    if (!station) continue;
    const used = countNodeAttachments(snap.nodeId, segments);
    if (used >= station.platformTracks) {
      add(
        'STATION_PLATFORM_FULL',
        `Jalur platform ${station.name} penuh (${used}/${station.platformTracks}). Tambah jalur platform terlebih dahulu.`,
      );
    }
  }

  // 6. Panjang (dari geometri ber-curve).
  if (lengthM > 0 && lengthM < TRACK_MIN_LENGTH_M) {
    add('TOO_SHORT', `Panjang rel minimum ${TRACK_MIN_LENGTH_M} m (saat ini ${Math.round(lengthM)} m).`);
  }
  if (lengthM > TRACK_MAX_LENGTH_M) {
    add('TOO_LONG', `Panjang rel maksimum ${TRACK_MAX_LENGTH_M} m per tarikan (saat ini ${Math.round(lengthM)} m).`);
  }

  // 7. Sampling medan, elevasi, perairan, kawasan padat sepanjang geometri.
  const terrain = sampleTerrainAlongPolyline(geometry, probe);
  const { terrainMix, anyWater, anyDense, anyOutside, maxGrade } = terrain;

  // 8. Auto-default jenis konstruksi.
  const steepMicroGrade = maxGrade > TRACK_MAX_GRADE;
  const gentleEndToEnd = terrain.endToEndGrade <= TRACK_MAX_GRADE;
  const autoStructure: TrackStructureKind = anyWater
    ? 'bridge'
    : anyDense
      ? 'elevated'
      : steepMicroGrade && gentleEndToEnd
        ? 'embankment'
        : 'atGrade';
  const structure: TrackStructureKind = request.structure === 'auto' ? autoStructure : request.structure;

  // 9. OUTSIDE_UNLOCKED_REGION.
  if (anyOutside) {
    add('OUTSIDE_UNLOCKED_REGION', 'Rel berada di luar wilayah terbuka (R0).');
  }

  // 10. GRADE_TOO_STEEP.
  // Jembatan/layang/timbunan/terowongan tidak mengikuti tiap gundukan kecil: pakai gradien ujung-ke-ujung.
  const gradeForValidation =
    structure === 'atGrade' ? maxGrade : terrain.endToEndGrade;
  if (gradeForValidation > TRACK_MAX_GRADE) {
    add(
      'GRADE_TOO_STEEP',
      `Kemiringan rel ${(gradeForValidation * 100).toFixed(1).replace('.', ',')}% melebihi batas ${(TRACK_MAX_GRADE * 100).toFixed(0)}%.`,
    );
  }

  // 11. Radius lengkung & batas kecepatan (geometri fillet + sambungan node).
  let minRadius = Number.POSITIVE_INFINITY;
  if (segmentGeometry?.startRadiusM != null) minRadius = Math.min(minRadius, segmentGeometry.startRadiusM);
  if (segmentGeometry?.endRadiusM != null) minRadius = Math.min(minRadius, segmentGeometry.endRadiusM);
  const bendAt = (nodeSnap: SnapNodeInfo, otherCoord: Coord): void => {
    const attached = segments.filter(
      (seg) =>
        (seg.status === 'active' || seg.status === 'constructing') &&
        (seg.fromNodeId === nodeSnap.nodeId || seg.toNodeId === nodeSnap.nodeId),
    );
    if (attached.length === 0) return;
    for (const seg of attached) {
      const otherNodeId = seg.fromNodeId === nodeSnap.nodeId ? seg.toNodeId : seg.fromNodeId;
      const otherNode = nodes.find((n) => n.id === otherNodeId);
      const otherCoord2: Coord = otherNode
        ? otherNode.coord
        : seg.fromNodeId === nodeSnap.nodeId
          ? seg.to
          : seg.from;
      const fillet = computeCornerFillet(otherCoord2, nodeSnap.coord, otherCoord);
      if (fillet) {
        if (fillet.radiusM < minRadius) minRadius = fillet.radiusM;
      } else {
        // Belokan sangat kecil/0°: radius datar (tak terbatas) — namun arah hampir berlawanan tanpa fillet tetap dicek.
        const existingOutward = bearingDegLocal(nodeSnap.coord, otherCoord2);
        const newOutward = bearingDegLocal(nodeSnap.coord, otherCoord);
        const deflection = deflectionDegForJoin(existingOutward, newOutward);
        if (deflection > 1) {
          const tangent = Math.min(lengthM, seg.lengthM) / 2;
          const radius = curveRadiusForBend(deflection, tangent);
          if (radius < minRadius) minRadius = radius;
        }
      }
    }
  };
  if (isNodeSnap(startSnap)) bendAt(startSnap, endCoord);
  if (isNodeSnap(endSnap)) bendAt(endSnap, startCoord);

  let speedLimitKmh = speedLimitForRadius(minRadius);
  if (minRadius < TRACK_MIN_CURVE_RADIUS_M) {
    add(
      'CURVE_TOO_TIGHT',
      `Radius lengkung ${Math.round(minRadius)} m kurang dari minimum ${TRACK_MIN_CURVE_RADIUS_M} m.`,
    );
    speedLimitKmh = 60;
  }
  if (minRadius === Number.POSITIVE_INFINITY) speedLimitKmh = 120;

  // 12. CROSSES_STATION.
  const snappedStationNodeIds = new Set<string>();
  if (isNodeSnap(startSnap)) snappedStationNodeIds.add(startSnap.nodeId);
  if (isNodeSnap(endSnap)) snappedStationNodeIds.add(endSnap.nodeId);
  for (const station of stations) {
    if (station.status !== 'active' && station.status !== 'constructing') continue;
    if (station.nodeId && snappedStationNodeIds.has(station.nodeId)) continue;
    const dist = distancePointToPolylineMeters(station.coord, geometry);
    if (dist < STATION_AREA_RADIUS_M) {
      add(
        'CROSSES_STATION',
        `Rel memotong area ${station.name} tanpa menyambung ke stasiun. Sambungkan ke node stasiun atau geser rute.`,
      );
      break;
    }
  }

  // 13. OVERLAPS_SEGMENT.
  for (const seg of segments) {
    if (seg.status !== 'active' && seg.status !== 'constructing') continue;
    const overlap = collinearOverlapLengthM(startCoord, endCoord, seg.from, seg.to);
    if (overlap > TRACK_OVERLAP_TOLERANCE_M) {
      add(
        'OVERLAPS_SEGMENT',
        `Rel tumpang tindih ${Math.round(overlap)} m dengan segmen lain (maksimum ${TRACK_OVERLAP_TOLERANCE_M} m tanpa node bersama).`,
      );
      break;
    }
  }

  // 14. DANGLING_END: ujung bebas yang menggantung di dekat/di tengah jalur lain tanpa node/wesel.
  const excludeIds: string[] = [];
  if (isNodeSnap(startSnap)) excludeIds.push(startSnap.nodeId);
  if (isNodeSnap(endSnap)) excludeIds.push(endSnap.nodeId);
  if (startSnap.kind === 'free' && freeEndDangles(startCoord, nodes, segments, excludeIds)) {
    add(
      'DANGLING_END',
      'Ujung rel menggantung di lintasan lain tanpa node/wesel. Sambungkan ke segmen aktif atau pindahkan ujungnya.',
    );
  }
  if (endSnap.kind === 'free' && freeEndDangles(endCoord, nodes, segments, excludeIds)) {
    add(
      'DANGLING_END',
      'Ujung rel menggantung di lintasan lain tanpa node/wesel. Sambungkan ke segmen aktif atau pindahkan ujungnya.',
    );
  }

  // 15. INVALID_PORTAL.
  const startWater = probe.isInWater(startCoord);
  const endWater = probe.isInWater(endCoord);
  if (structure === 'bridge') {
    if (startWater || endWater) {
      add('INVALID_PORTAL', 'Jembatan tidak boleh berakhir di tengah perairan; portal harus di daratan.');
    }
  } else if (structure === 'tunnel') {
    const lowPortal = probe.elevationAt(startCoord) <= 0 || probe.elevationAt(endCoord) <= 0;
    if (startWater || endWater || lowPortal) {
      add('INVALID_PORTAL', 'Portal terowongan harus berada di daratan/elevasi permukaan yang valid.');
    }
  } else if (structure !== 'elevated' && anyWater) {
    add('INVALID_PORTAL', 'Rel sebidang/timbunan tidak boleh melintasi perairan; gunakan jembatan atau layang.');
  }

  // 16. Biaya & waktu.
  const switchKinds: SwitchKind[] = [];
  if (isSegmentSnap(startSnap)) switchKinds.push(isSegmentSnap(endSnap) ? 'crossover' : 'single');
  else if (isSegmentSnap(endSnap)) switchKinds.push('single');
  const estimate = estimateTrack({
    shares: terrainMix,
    tracks: request.tracks,
    structure,
    switchKinds,
    difficulty: ctx.difficulty,
    instantConstruction: ctx.instantConstruction,
    projectPace: ctx.projectPace,
  });

  // 17. PRICE_MISMATCH (toleransi ≤ Rp1).
  if (request.expectedCost !== undefined && Math.abs(estimate.cost - request.expectedCost) > 1) {
    add(
      'PRICE_MISMATCH',
      `Estimasi berubah: Rp${request.expectedCost} → Rp${estimate.cost}. Tinjau ulang rencana sebelum menyetujui.`,
    );
  }

  // 18. Dana.
  if (ctx.checkFunds !== false && !ctx.unlimitedMoney && ctx.cash < estimate.cost) {
    add('INSUFFICIENT_FUNDS', 'Kas tidak cukup untuk membiayai proyek ini.');
  }

  const preview: TrackPlanPreview = {
    start: startSnap,
    end: endSnap,
    from: startCoord,
    to: endCoord,
    tracks: request.tracks,
    structure,
    requestedStructure: request.structure,
    autoStructure,
    lengthM,
    cost: estimate.cost,
    days: estimate.days,
    totalTicks: estimate.totalTicks,
    speedLimitKmh,
    curveRadiusM: Number.isFinite(minRadius) ? minRadius : null,
    terrainMix,
    valid: issues.length === 0,
    issues,
    snapRadiusM: TRACK_SNAP_NODE_RADIUS_M,
    instant: ctx.instantConstruction,
    geometry,
  };

  return {
    preview,
    request,
    startSnap,
    endSnap,
    switchKinds,
    electrified: request.electrified === true,
    issues,
    valid: issues.length === 0,
  };
}
