import { describe, expect, it } from 'vitest';
import { buildSnapshot, createNewGame } from '../../src/engine/engine';
import { rebuildBlocks } from '../../src/engine/signaling/blocks';
import {
  DEPOT_BOARD_LATERAL_M,
  DEPOT_LEAD_SPEED_KMH,
  DEPOT_TRACK_SPEED_KMH,
  M_PER_DEG_LAT,
  buildDetailScene,
  buildDepotGeometry,
  computeDepotLayout,
  computeDepotLeadCutM,
  depotWingPlan,
  metersPerDegLon,
  pointAlongPolylineM,
  worldToLocal,
} from '../../src/render/map/stationDetailGeometry';
import type { Coord, Depot, GameState, Segment, TrackNode } from '../../src/engine/types';

const CENTER: Coord = { lng: 106.8, lat: -6.2 };
const EPS = 1e-6;

function offsetCoord(from: Coord, bearingDeg: number, distanceM: number): Coord {
  const rad = (bearingDeg * Math.PI) / 180;
  const north = Math.cos(rad) * distanceM;
  const east = Math.sin(rad) * distanceM;
  return {
    lng: from.lng + east / metersPerDegLon(from.lat),
    lat: from.lat + north / M_PER_DEG_LAT,
  };
}

function distanceM(a: Coord, b: Coord): number {
  const latRef = (a.lat + b.lat) / 2;
  const dx = (b.lng - a.lng) * metersPerDegLon(latRef);
  const dy = (b.lat - a.lat) * M_PER_DEG_LAT;
  return Math.hypot(dx, dy);
}

function makeSegment(id: string, fromNodeId: string, toNodeId: string, from: Coord, to: Coord): Segment {
  return {
    id,
    fromNodeId,
    toNodeId,
    from,
    to,
    geometry: [from, to],
    tracks: 1,
    structure: 'atGrade',
    status: 'active',
    speedClassKmh: 120,
    speedLimitKmh: 120,
    electrified: false,
    lengthM: distanceM(from, to),
    buildCost: 1,
    terrainMix: [],
    constructionProjectId: null,
    builtAtTick: 0,
    connectedToStation: false,
    usable: true,
    capacityFactor: 1,
    satisfactionPenaltyPerDay: 0,
    upgrade: null,
  };
}

function activeDepot(id: string, nodeId: string, slots: number): Depot {
  return {
    id,
    name: `Depo ${id}`,
    coord: CENTER,
    kind: slots > 6 ? 'large' : 'small',
    slots,
    status: 'active',
    buildCost: 1,
    builtAtTick: 0,
    constructionProjectId: null,
    upgradingProjectId: null,
    nodeId,
  };
}

function depotFixture(bearingDeg: number, slots: number) {
  const base = createNewGame({ mode: 'Sandbox', difficulty: 'Normal', company: 'Uji Ladder', seed: 1201 });
  const far = offsetCoord(CENTER, bearingDeg, 900);
  const nodes: TrackNode[] = [
    { id: 'nd-depot', coord: CENTER, kind: 'depot', stationId: null, depotId: 'dp-1' },
    { id: 'nd-far', coord: far, kind: 'junction', stationId: null, depotId: null },
  ];
  const segments = [makeSegment('seg-acc', 'nd-depot', 'nd-far', CENTER, far)];
  const depot = activeDepot('dp-1', 'nd-depot', slots);
  const state: GameState = rebuildBlocks({
    ...base,
    nodes,
    segments,
    depots: [depot],
    networkVersion: base.networkVersion + 1,
    stationVersion: base.stationVersion + 1,
  });
  const topology = state.signaling.depotTopologies['dp-1'];
  const snap = buildSnapshot(state, { paused: true, speed: 1, tickMs: 0, ticksPerSec: 0, timestampRealMs: 0 });
  const layout = computeDepotLayout({
    depot,
    topology: topology!,
    signals: snap.signaling.signals,
    speedBoards: topology!.speedBoards,
    adjacentSegments: segments,
    runningHand: 'right',
  });
  const scene = buildDetailScene({
    signaling: snap.signaling,
    segments,
    stations: [],
    depots: [depot],
  });
  return { state, segments, depot, topology: topology!, layout, scene };
}

// ── Koordinat lokal (u, v) dari koordinat dunia (handSign = 1 untuk runningHand 'right') ──
function localUV(layout: ReturnType<typeof computeDepotLayout>, coord: Coord): { readonly u: number; readonly v: number } {
  const local = worldToLocal(layout.frame, coord);
  return { u: local.x, v: -local.y };
}

interface LocalSeg {
  readonly railId: string;
  readonly role: string;
  readonly u1: number;
  readonly v1: number;
  readonly u2: number;
  readonly v2: number;
}

function railSegments(layout: ReturnType<typeof computeDepotLayout>): LocalSeg[] {
  const out: LocalSeg[] = [];
  for (const rail of layout.rails) {
    const pts = rail.points.map((p) => localUV(layout, p));
    for (let i = 1; i < pts.length; i += 1) {
      const a = pts[i - 1]!;
      const b = pts[i]!;
      out.push({ railId: rail.id, role: rail.role, u1: a.u, v1: a.v, u2: b.u, v2: b.v });
    }
  }
  return out;
}

type IntersectionKind = 'none' | 'at-node' | 'proper' | 'collinear-overlap';

/** Uji persilangan dua segmen pada bidang (u, v). */
function classifyIntersection(a: LocalSeg, b: LocalSeg): IntersectionKind {
  const rx = a.u2 - a.u1;
  const ry = a.v2 - a.v1;
  const sx = b.u2 - b.u1;
  const sy = b.v2 - b.v1;
  const qpx = b.u1 - a.u1;
  const qpy = b.v1 - a.v1;
  const rxs = rx * sy - ry * sx;
  const qpxr = qpx * ry - qpy * rx;
  const lenR = Math.hypot(rx, ry);
  if (lenR < EPS) return 'none';
  if (Math.abs(rxs) < 1e-9) {
    // Paralel / kolinear.
    if (Math.abs(qpxr) > 1e-6) return 'none';
    const r2 = rx * rx + ry * ry;
    const t0 = (qpx * rx + qpy * ry) / r2;
    const t1 = ((b.u2 - a.u1) * rx + (b.v2 - a.v1) * ry) / r2;
    const lo = Math.min(0, t0, t1);
    const hi = Math.max(1, t0, t1);
    const overlap = Math.min(1, Math.max(t0, t1)) - Math.max(0, Math.min(t0, t1));
    void lo;
    void hi;
    if (overlap > 1e-4) return 'collinear-overlap';
    return 'none';
  }
  const t = (qpx * sy - qpy * sx) / rxs;
  const u = qpxr / rxs;
  const tol = 1e-4;
  if (t < -tol || t > 1 + tol || u < -tol || u > 1 + tol) return 'none';
  const atEndA = Math.abs(t) <= tol || Math.abs(t - 1) <= tol;
  const atEndB = Math.abs(u) <= tol || Math.abs(u - 1) <= tol;
  // Persilangan di titik wesel bersama (ujung segmen cabang bertemu tulang ladder) sah.
  if (atEndA || atEndB) return 'at-node';
  return 'proper';
}

describe('DP-1 — wesel sisir depo bebas persilangan (6..28 jalur)', () => {
  it('rencana geometri: jalur sejajar, titik wesel kolinear di tulang ladder, buffer sejajar', () => {
    for (const tracks of [6, 8, 12, 18, 28]) {
      const plan = depotWingPlan(tracks);
      const straight = !plan.twoWings;
      const geometry = buildDepotGeometry({ trackCount: tracks, straightFirstTrack: straight, bodyLengthM: 200 });
      expect(geometry.tracks).toBe(tracks);
      expect(geometry.plannedTracks).toHaveLength(tracks);
      // u_turn & v_turn berurutan naik sepanjang tulang ladder.
      for (const spine of geometry.spines) {
        const group = geometry.plannedTracks.filter((t) => t.wingSign === spine.sign);
        expect(group.length).toBeGreaterThan(0);
        for (const track of group) {
          // Titik wesel harus tepat di garis tulang ladder (u/endU === v/endV untuk sayap dua arah,
          // atau (u, v) kolinear dengan (0,0)-(endU,endV) untuk semua kasus).
          const cross = track.uTurn * spine.endV - track.v * spine.endU;
          expect(Math.abs(cross)).toBeLessThan(1e-6 * Math.max(1, spine.endU * Math.abs(spine.endV)));
        }
      }
      // Semua jalur berakhir di u_end yang sama (buffer sejajar).
      const expectedEnd = Math.max(...geometry.plannedTracks.map((t) => t.uTurn)) + 200;
      expect(geometry.uEnd).toBeCloseTo(expectedEnd, 6);
    }
  });

  it('6/8/12/18/28 jalur pada bearing 0/45/90/180/270°: 0 persilangan segmen ilegal', () => {
    for (const slots of [6, 8, 12, 18, 28]) {
      for (const bearing of [0, 45, 90, 180, 270]) {
        const { layout, topology } = depotFixture(bearing, slots);
        expect(layout.trackCount).toBe(slots);
        expect(topology.trackBlockIds).toHaveLength(slots);

        const segs = railSegments(layout);
        expect(segs.length).toBeGreaterThan(slots);
        const illegal: Array<{ readonly a: string; readonly b: string; readonly kind: IntersectionKind }> = [];
        for (let i = 0; i < segs.length; i += 1) {
          for (let j = i + 1; j < segs.length; j += 1) {
            const a = segs[i]!;
            const b = segs[j]!;
            if (a.railId === b.railId) continue;
            const kind = classifyIntersection(a, b);
            if (kind === 'proper' || kind === 'collinear-overlap') {
              illegal.push({ a: a.railId, b: b.railId, kind });
            }
          }
        }
        expect(illegal).toEqual([]);

        // Jalur simpan: sejajar sumbu u, v berbeda satu sama lain, ujung u sama (buffer sejajar).
        const trackRails = layout.rails.filter((r) => r.role === 'track');
        expect(trackRails).toHaveLength(slots);
        const vs = new Set<string>();
        const endUs: number[] = [];
        for (const rail of trackRails) {
          const pts = rail.points.map((p) => localUV(layout, p));
          expect(pts).toHaveLength(2);
          const [p0, p1] = [pts[0]!, pts[1]!];
          expect(Math.abs(p1.v - p0.v)).toBeLessThan(1e-6);
          expect(p1.u).toBeGreaterThan(p0.u + 10);
          vs.add((p0.v * 100).toFixed(0));
          endUs.push(p1.u);
        }
        expect(vs.size).toBe(slots);
        const uEnd = endUs[0]!;
        for (const u of endUs) expect(Math.abs(u - uEnd)).toBeLessThan(0.01);

        // Leher berhenti tepat di u = 0 (tidak ada batang menerus melewati percabangan depo).
        const lead = layout.rails.find((r) => r.role === 'lead');
        expect(lead).toBeDefined();
        const leadPts = lead!.points.map((p) => localUV(layout, p));
        const leadMaxU = Math.max(...leadPts.map((p) => p.u));
        expect(leadMaxU).toBeLessThanOrEqual(0.01);
        expect(lead!.speedKmh).toBe(DEPOT_LEAD_SPEED_KMH);
        for (const rail of trackRails) expect(rail.speedKmh).toBe(DEPOT_TRACK_SPEED_KMH);
      }
    }
  });

  it('papan 30km/j berada di dalam area jalur simpan hijau; 40km/j di leher; badge di luar halaman', () => {
    for (const slots of [6, 12, 18, 28]) {
      for (const bearing of [0, 45, 90, 180, 270]) {
        const { layout } = depotFixture(bearing, slots);
        const trackRails = layout.rails.filter((r) => r.role === 'track');
        const trackUV = trackRails.map((rail) => {
          const pts = rail.points.map((p) => localUV(layout, p));
          return { u0: pts[0]!.u, u1: pts[1]!.u, v: pts[0]!.v };
        });
        const minU = Math.min(...trackUV.map((t) => t.u0));
        const maxU = Math.max(...trackUV.map((t) => t.u1));
        const minV = Math.min(...trackUV.map((t) => t.v));
        const maxV = Math.max(...trackUV.map((t) => t.v));

        const trackBoards = layout.boardAnchors.filter((b) => b.anchorKind === 'depot-track');
        expect(trackBoards.length).toBeGreaterThanOrEqual(1);
        expect(trackBoards.length).toBeLessThanOrEqual(2);
        for (const board of trackBoards) {
          const uv = localUV(layout, board.coord);
          // Papan harus berada di dalam (atau tepat di tepi) area hijau jalur simpan, bukan di sisi kosong.
          expect(uv.u).toBeGreaterThan(minU);
          expect(uv.u).toBeLessThan(maxU);
          expect(uv.v).toBeGreaterThanOrEqual(minV - 1e-6);
          expect(uv.v).toBeLessThanOrEqual(maxV + 1e-6);
          expect(board.speedKmh).toBe(DEPOT_TRACK_SPEED_KMH);
        }

        const leadBlocks = layout.rails.find((r) => r.role === 'lead')!.points.map((p) => localUV(layout, p));
        const leadMinU = Math.min(...leadBlocks.map((p) => p.u));
        const leadBoards = layout.boardAnchors.filter((b) => b.anchorKind === 'depot-lead');
        expect(leadBoards).toHaveLength(1);
        const leadBoardUV = localUV(layout, leadBoards[0]!.coord);
        expect(leadBoardUV.u).toBeGreaterThan(leadMinU);
        expect(leadBoardUV.u).toBeLessThan(0);
        expect(Math.abs(leadBoardUV.v)).toBeLessThanOrEqual(DEPOT_BOARD_LATERAL_M + 1e-6);

        // Badge berada di luar batas terluar jalur simpan & tidak menumpuk ikon/sinyal.
        expect(layout.badge).not.toBeNull();
        const badgeUV = localUV(layout, layout.badge!.coord);
        const badgeOutsideV = badgeUV.v > maxV + layout.spacingM * 0.5 || badgeUV.v < minV - layout.spacingM * 0.5;
        expect(badgeOutsideV).toBe(true);
        expect(Math.abs(badgeUV.u)).toBeGreaterThan(20); // jauh dari ikon depo di origin (0,0)
        for (const signal of layout.signalAnchors) {
          expect(distanceM(layout.badge!.coord, signal.coord)).toBeGreaterThan(20);
        }
      }
    }
  });

  it('sinyal entry/exit tidak menumpuk satu sama lain maupun badge; tersambung tanpa celah ke rel akses', () => {
    for (const bearing of [0, 45, 90, 180, 270]) {
      const { layout, segments } = depotFixture(bearing, 12);
      for (let i = 0; i < layout.signalAnchors.length; i += 1) {
        for (let j = i + 1; j < layout.signalAnchors.length; j += 1) {
          const a = layout.signalAnchors[i]!.coord;
          const b = layout.signalAnchors[j]!.coord;
          expect(distanceM(a, b)).toBeGreaterThan(18);
        }
      }
      const seg = segments[0]!;
      const cutM = computeDepotLeadCutM(seg.lengthM);
      const cutPoint = pointAlongPolylineM(seg.geometry!, cutM);
      const lead = layout.rails.find((r) => r.role === 'lead')!;
      expect(distanceM(lead.points[0]!, cutPoint)).toBeLessThan(0.01);
    }
  });

  it('scene detail: sinyal depo, papan & badge terbawa; jalur akses di-masking sampai u = 0', () => {
    const { scene } = depotFixture(90, 28);
    expect(scene.depots).toHaveLength(1);
    expect(scene.depotBadges).toHaveLength(1);
    expect(scene.depotBadges[0]!.text).toBe('Depo: 28 jalur · 30km/j');
    expect(scene.cutBySegment['seg-acc']).toBeDefined();
    // Depo buntu satu sumbu akses: tepat 1 entry + 1 exit (tanpa Sinyal keluar ganda).
    const depotSignals = scene.signalAnchors.filter((a) => a.source === 'depot');
    expect(depotSignals).toHaveLength(2);
    expect(depotSignals.filter((a) => a.signalId === 'sig-entry-dp-1')).toHaveLength(1);
    expect(depotSignals.filter((a) => a.signalId.startsWith('sig-exit-dp-1'))).toHaveLength(1);
    // Zona eksklusi leher depo: sinyal blok segmen akses tidak muncul di dalam footprint leher.
    expect(scene.signalAnchors.filter((a) => a.source === 'block' && a.signalId.startsWith('sig-blk-seg-acc'))).toHaveLength(0);
    const depotBoards = scene.boardAnchors.filter(
      (b) => b.anchorKind === 'depot-lead' || b.anchorKind === 'depot-track',
    );
    expect(depotBoards.filter((b) => b.speedKmh === 40)).toHaveLength(1);
    expect(depotBoards.filter((b) => b.speedKmh === 30)).toHaveLength(2);
    // Label status segmen akses tidak lagi berada di dalam footprint depo (terpotong oleh masking).
    const statusLabel = scene.statusLabels.find((s) => s.segmentId === 'seg-acc');
    if (statusLabel) {
      const uv = localUV(scene.depots[0]!, statusLabel.coord);
      // Titik tengah segmen tersisa harus di luar area halaman depo (u < 0 atau > u_end).
      const hasDepotGeometry = scene.depots[0]!.rails.length > 0;
      expect(hasDepotGeometry).toBe(true);
      expect(uv.u).toBeLessThan(0);
    }
  });
});
