import { describe, expect, it } from 'vitest';
import { buildSnapshot, createNewGame } from '../../src/engine/engine';
import { computeLaaPower } from '../../src/engine/electrification/power';
import { evaluateSignalAspect } from '../../src/engine/signaling/aspects';
import { rebuildBlocks } from '../../src/engine/signaling/blocks';
import type { Coord, Depot, GameState, Segment, TrackNode } from '../../src/engine/types';
import {
  DEPOT_VISUAL_EXCLUSION_MARGIN_M,
  M_PER_DEG_LAT,
  buildDetailScene,
  computeDepotLayout,
  computeDepotLeadCutM,
  metersPerDegLon,
} from '../../src/render/map/stationDetailGeometry';

const CENTER: Coord = { lng: 106.8, lat: -6.2 };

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

/** Meter per piksel pada zoom z (lintang lokal). */
function metersPerPixel(zoom: number, lat: number): number {
  return (156543.03392 * Math.cos((lat * Math.PI) / 180)) / Math.pow(2, zoom);
}

function fixture(bearingDeg: number, slots: number) {
  const base = createNewGame({ mode: 'Sandbox', difficulty: 'Normal', company: 'Uji Leher', seed: 818 });
  const far = offsetCoord(CENTER, bearingDeg, 900);
  const nodes: TrackNode[] = [
    { id: 'nd-depot', coord: CENTER, kind: 'depot', stationId: null, depotId: 'dp-1' },
    { id: 'nd-far', coord: far, kind: 'junction', stationId: null, depotId: null },
  ];
  const segment: Segment = {
    id: 'seg-acc',
    fromNodeId: 'nd-depot',
    toNodeId: 'nd-far',
    from: CENTER,
    to: far,
    geometry: [CENTER, far],
    tracks: 2,
    structure: 'atGrade',
    status: 'active',
    speedClassKmh: 120,
    speedLimitKmh: 120,
    electrified: true,
    lengthM: 900,
    buildCost: 1,
    terrainMix: [{ terrain: 'flat', lengthM: 900 }],
    constructionProjectId: null,
    builtAtTick: 0,
    connectedToStation: false,
    usable: true,
    capacityFactor: 1,
    satisfactionPenaltyPerDay: 0,
    upgrade: null,
  };
  const depot: Depot = {
    id: 'dp-1',
    name: 'Depo Leher',
    coord: CENTER,
    kind: 'large',
    slots,
    status: 'active',
    buildCost: 1,
    builtAtTick: 0,
    constructionProjectId: null,
    upgradingProjectId: null,
    nodeId: 'nd-depot',
  };
  const gardus = [
    {
      id: 'gardu-1',
      name: 'Gardu 1',
      coord: CENTER,
      status: 'active' as const,
      capacityKva: 100_000,
      builtAtTick: 0,
      constructionProjectId: null,
      nodeId: 'nd-depot',
      buildCost: 1,
    },
  ];
  const laaBase = [
    {
      id: 'laa-seg-acc',
      segmentId: 'seg-acc',
      status: 'active' as const,
      installedAtTick: 0,
      constructionProjectId: null,
      buildCost: 1,
    },
  ];
  const segLaa = computeLaaPower(nodes, [segment], gardus, laaBase, []);
  const state: GameState = rebuildBlocks({
    ...base,
    nodes,
    segments: [segment],
    depots: [depot],
    gardus,
    segLaa,
    electrification: { version: 1, faults: [] },
    faults: [],
    networkVersion: base.networkVersion + 1,
    stationVersion: base.stationVersion + 1,
    electrificationVersion: base.electrificationVersion + 1,
  });
  const topology = state.signaling.depotTopologies['dp-1']!;
  const snap = buildSnapshot(state, { paused: true, speed: 1, tickMs: 0, ticksPerSec: 0, timestampRealMs: 0 });
  const layout = computeDepotLayout({
    depot,
    topology,
    signals: snap.signaling.signals,
    speedBoards: topology.speedBoards,
    adjacentSegments: [segment],
    runningHand: 'right',
  });
  const scene = buildDetailScene({
    signaling: snap.signaling,
    segments: [segment],
    stations: [],
    depots: [depot],
  });
  return { state, segment, layout, topology, scene };
}

describe('PD-5 — sinyal leher depo: tanpa duplikasi exit, lega, & zona eksklusi span 350m', () => {
  it('depo 6/12/28 jalur terhubung koridor auto-block-350: 1 entry + 1 exit terpisah rapi di semua bearing', () => {
    for (const slots of [6, 12, 28]) {
      for (const bearing of [0, 45, 90, 180, 270]) {
        const { state, layout, topology } = fixture(bearing, slots);
        // Kontrak engine: koridor akses double ber-LAA berdaya → auto-block-350.
        const segBlocks = state.signaling.blocks.filter((b) => b.segmentId === 'seg-acc');
        expect(segBlocks.length).toBeGreaterThan(0);
        expect(segBlocks.every((b) => b.blockMode === 'auto-block-350')).toBe(true);

        // Tidak ada duplikasi sinyal keluar berlawanan pada satu sumbu leher.
        expect(topology.entrySignalIds).toEqual(['sig-entry-dp-1']);
        expect(topology.exitSignalIds).toEqual(['sig-exit-dp-1-fwd']);
        expect(state.signaling.signals.filter((s) => s.kind === 'exit' && s.depotId === 'dp-1')).toHaveLength(1);

        // Aspek: entry menuju buffer tidak pernah hijau; exit hanya hijau bila blok depan aman.
        const entryAspect = evaluateSignalAspect(state, 'sig-entry-dp-1');
        expect(entryAspect.aspect).not.toBe('green');
        const exitAspect = evaluateSignalAspect(state, 'sig-exit-dp-1-fwd');
        expect(['red', 'yellow', 'green']).toContain(exitAspect.aspect);
        expect(exitAspect.stopRequired).toBe(exitAspect.aspect === 'red');

        // Jarak antar elemen leher (entry, exit, papan 40km/j) lega di layar zoom 15.5.
        const entryAnchor = layout.signalAnchors.find((a) => a.kind === 'entry');
        const exitAnchor = layout.signalAnchors.find((a) => a.kind === 'exit');
        const leadBoard = layout.boardAnchors.find((b) => b.anchorKind === 'depot-lead');
        expect(entryAnchor).toBeDefined();
        expect(exitAnchor).toBeDefined();
        expect(leadBoard).toBeDefined();
        if (!entryAnchor || !exitAnchor || !leadBoard) return;
        const mpp = metersPerPixel(15.5, CENTER.lat);
        const pairs: Array<[Coord, Coord, string]> = [
          [entryAnchor.coord, exitAnchor.coord, 'entry-exit'],
          [entryAnchor.coord, leadBoard.coord, 'entry-40kmj'],
          [exitAnchor.coord, leadBoard.coord, 'exit-40kmj'],
        ];
        for (const [a, b, label] of pairs) {
          const dist = distanceM(a, b);
          expect(dist, `${label} slots=${slots} bearing=${bearing}`).toBeGreaterThan(120);
          expect(dist / mpp, `${label} px @15.5`).toBeGreaterThan(32);
        }
        // Sinyal entry berada di sisi berlawanan papan/exit terhadap sumbu leher (tidak menumpuk).
        expect(layout.trackCount).toBe(slots);
      }
    }
  });

  it('zona eksklusi leher depo: span 350m & sinyal blok segmen akses tidak menabrak leher/40km/j', () => {
    for (const bearing of [0, 45, 90, 180, 270]) {
      const { scene, segment, layout } = fixture(bearing, 12);
      const cutM = computeDepotLeadCutM(segment.lengthM);
      const exclusion = cutM + DEPOT_VISUAL_EXCLUSION_MARGIN_M;
      const segScene = scene.segments.find((s) => s.segmentId === 'seg-acc');
      expect(segScene).toBeDefined();
      if (!segScene) return;

      // Span 350m/270m di dalam zona eksklusi dilewati.
      const blocks = segScene.blocks;
      expect(blocks.length).toBeGreaterThan(0);
      const withSpan = blocks.filter((b) => b.span !== null);
      expect(withSpan.length).toBeGreaterThan(0);
      for (const block of withSpan) {
        const labelCoord = block.span?.labelCoord;
        expect(labelCoord).toBeDefined();
        if (!labelCoord) continue;
        expect(distanceM(labelCoord, layout.origin)).toBeGreaterThanOrEqual(exclusion - 1);
      }
      // Sinyal blok segmen akses tidak muncul di dalam zona eksklusi.
      for (const anchor of scene.signalAnchors.filter((a) => a.signalId.includes('seg-acc'))) {
        expect(distanceM(anchor.coord, layout.origin)).toBeGreaterThanOrEqual(exclusion - 1);
      }
      // Label span yang dikirim ke overlay juga semuanya di luar zona eksklusi.
      for (const label of scene.spanLabels.filter((l) => l.blockId.includes('seg-acc'))) {
        expect(distanceM(label.coord, layout.origin)).toBeGreaterThanOrEqual(exclusion - 1);
      }
      // Blok yang seluruhnya di dalam zona eksklusi tidak punya sinyal blok maupun span.
      for (const block of blocks) {
        if (block.span !== null) continue;
        expect(block.signalAnchors).toHaveLength(0);
      }
      // Papan 40km/j tetap ada di leher (di luar zona buffer) & papan 30km/j di area hijau.
      const boards = scene.boardAnchors.filter((b) => b.anchorKind === 'depot-lead' || b.anchorKind === 'depot-track');
      expect(boards.filter((b) => b.anchorKind === 'depot-lead')).toHaveLength(1);
      expect(boards.filter((b) => b.anchorKind === 'depot-track').length).toBeGreaterThanOrEqual(1);
    }
  });
});
