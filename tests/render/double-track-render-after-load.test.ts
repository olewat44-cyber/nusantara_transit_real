import { describe, expect, it } from 'vitest';
import type { Command } from '../../src/engine/commands';
import { estimateLaa } from '../../src/engine/electrification/cost';
import { garduBuildCost } from '../../src/engine/electrification/cost';
import { applyCommand, createNewGame, tick } from '../../src/engine/engine';
import {
  estimateUpgradeTrack,
  previewTrackChain,
  stationBuildCost,
} from '../../src/engine/network';
import { deserializeState } from '../../src/engine/save/deserialize';
import { serializeState } from '../../src/engine/save/serialize';
import { buildSignalingSnapshot } from '../../src/engine/snapshot';
import type { Coord, GameState } from '../../src/engine/types';
import { buildNetworkCollections } from '../../src/render/map/networkLayers';
import { buildDetailScene } from '../../src/render/map/stationDetailGeometry';

const A: Coord = { lng: 106.8, lat: -6.2 };
const B: Coord = { lng: 106.82, lat: -6.2 };

let cmdSeq = 0;
function cmd(payload: Record<string, unknown>): Command {
  cmdSeq += 1;
  return { ...payload, cmdId: `dtr-${cmdSeq}` } as Command;
}

function run(state: GameState, payload: Record<string, unknown>): GameState {
  const result = applyCommand(state, cmd(payload));
  if (!result.result.ok) throw new Error(String(result.result.error));
  return result.state;
}

function tickN(state: GameState, count: number): GameState {
  let current = state;
  for (let i = 0; i < count; i += 1) current = tick(current).state;
  return current;
}

function upgradedDoubleState(): GameState {
  let s = createNewGame({
    mode: 'Sandbox',
    difficulty: 'Normal',
    company: 'Uji Render Double',
    seed: 321,
    sandbox: {
      unlimitedMoney: false,
      customCash: 1_000_000_000_000_000,
      instantConstruction: true,
      trackCostsInfoOnly: false,
    },
  });
  s = run(s, {
    type: 'buildStation',
    coord: A,
    mode: 'KRL',
    name: 'Stasiun A',
    tracks: 2,
    expectedCost: stationBuildCost('Normal', 2),
  });
  s = run(s, {
    type: 'buildStation',
    coord: B,
    mode: 'KRL',
    name: 'Stasiun B',
    tracks: 2,
    expectedCost: stationBuildCost('Normal', 2),
  });
  s = tickN(s, 2);
  const plan = previewTrackChain(s, null, { waypoints: [A, B], tracks: 1, structure: 'auto' });
  s = tickN(
    run(s, {
      type: 'buildTrackChain',
      request: { waypoints: [A, B], tracks: 1, structure: 'auto', expectedCost: plan.totalCost },
    }),
    2,
  );
  const seg = s.segments[0]!;
  s = tickN(
    run(s, {
      type: 'buildLaa',
      segmentId: seg.id,
      expectedCost: estimateLaa(seg, s.meta.difficulty, s.sandbox.instantConstruction).cost,
    }),
    2,
  );
  const mid = { lng: (seg.from.lng + seg.to.lng) / 2, lat: (seg.from.lat + seg.to.lat) / 2 };
  s = tickN(
    run(s, {
      type: 'buildGardu',
      coord: mid,
      segmentId: seg.id,
      alongM: seg.lengthM / 2,
      expectedCost: garduBuildCost(s.meta.difficulty),
    }),
    2,
  );
  for (const candidate of [...s.segments]) {
    const current = s.segments.find((x) => x.id === candidate.id)!;
    const est = estimateUpgradeTrack({
      segment: current,
      difficulty: s.meta.difficulty,
      instantConstruction: s.sandbox.instantConstruction,
      closeTrack: false,
    });
    s = run(s, {
      type: 'upgradeTrack',
      segmentId: current.id,
      closeTrack: false,
      expectedCost: est.cost,
    });
  }
  return tickN(s, 2);
}

describe('FX-1 — render double track & blok 350 m konsisten setelah save/load', () => {
  it('GeoJSON layer rel setelah load memuat tracks=2 untuk semua segmen', () => {
    const saved = upgradedDoubleState();
    const result = deserializeState(JSON.stringify(JSON.parse(serializeState(saved)) as unknown));
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    const loaded = result.state;
    expect(loaded.segments.length).toBeGreaterThanOrEqual(2);
    const collections = buildNetworkCollections({
      segments: loaded.segments,
      stations: loaded.stations,
      depots: loaded.depots,
      switches: loaded.switches,
      segLaa: loaded.segLaa,
      gardus: loaded.gardus,
      faults: loaded.faults,
    });
    const segmentFeatures = collections.segments.features.filter(
      (feature) => feature.properties['kind'] === 'segment',
    );
    expect(segmentFeatures.length).toBe(loaded.segments.length);
    for (const feature of segmentFeatures) {
      expect(feature.properties['tracks']).toBe(2);
      expect(feature.properties['laaPowered']).toBe(true);
    }
  });

  it('DetailScene setelah load menggambar 2 lane rail & mode auto-block-350 tanpa label single-track', () => {
    const saved = upgradedDoubleState();
    const result = deserializeState(JSON.stringify(JSON.parse(serializeState(saved)) as unknown));
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    const loaded = result.state;
    const scene = buildDetailScene({
      signaling: buildSignalingSnapshot(loaded),
      segments: loaded.segments,
      stations: loaded.stations,
      depots: loaded.depots,
      segLaa: loaded.segLaa,
      faults: loaded.faults,
    });
    expect(scene.segments.length).toBe(loaded.segments.length);
    for (const segScene of scene.segments) {
      expect(segScene.autoBlock).toBe(true);
      expect(segScene.mode).toBe('auto-block-350');
      expect(segScene.laneRails).toHaveLength(2);
      expect(segScene.statusLabel).toBeNull();
    }
    // Setiap segmen punya blok 350 m di kedua lajur.
    const blocks = loaded.signaling.blocks.filter((block) => block.segmentId !== null);
    for (const segment of loaded.segments) {
      const segBlocks = blocks.filter((block) => block.segmentId === segment.id);
      expect(segBlocks.length).toBeGreaterThanOrEqual(2);
      expect(new Set(segBlocks.map((block) => block.lane))).toEqual(new Set(['fwd', 'bwd']));
      expect(segBlocks.every((block) => block.blockMode === 'auto-block-350')).toBe(true);
    }
  });
});
