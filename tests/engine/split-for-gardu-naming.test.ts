import { describe, expect, it } from 'vitest';
import { createNewGame } from '../../src/engine/engine';
import { createIdSeq } from '../../src/engine/network';
import {
  nextSensorFragmentName,
  sensorBaseName,
  splitSegmentForGardu,
} from '../../src/engine/electrification/splitForGardu';
import type { GameState, Segment, SpatialSensor, TrackNode } from '../../src/engine/types';

function baseState(): GameState {
  const state = createNewGame({ mode: 'Sandbox', difficulty: 'Normal', company: 'Uji Split', seed: 31 });
  const nodes: TrackNode[] = [
    { id: 'n-a', coord: { lng: 106.8, lat: -6.2 }, kind: 'junction', stationId: null, depotId: null },
    { id: 'n-b', coord: { lng: 106.86, lat: -6.2 }, kind: 'junction', stationId: null, depotId: null },
  ];
  const segment: Segment = {
    id: 'seg-1',
    fromNodeId: 'n-a',
    toNodeId: 'n-b',
    from: { lng: 106.8, lat: -6.2 },
    to: { lng: 106.86, lat: -6.2 },
    geometry: [
      { lng: 106.8, lat: -6.2 },
      { lng: 106.86, lat: -6.2 },
    ],
    tracks: 1,
    structure: 'atGrade',
    status: 'active',
    speedClassKmh: 120,
    speedLimitKmh: 120,
    electrified: false,
    lengthM: 6000,
    buildCost: 1,
    terrainMix: [{ terrain: 'flat', lengthM: 6000 }],
    constructionProjectId: null,
    builtAtTick: 0,
    connectedToStation: false,
    usable: true,
    capacityFactor: 1,
    satisfactionPenaltyPerDay: 0,
    upgrade: null,
  };
  const sensor: SpatialSensor = {
    id: 'sen-1',
    name: 'Sensor 1',
    coord: { lng: 106.81, lat: -6.2 },
    radiusM: 1000,
    kind: 'flood',
    active: true,
    installedAtTick: 0,
    segmentId: 'seg-1',
    constructionProjectId: null,
    buildCost: 1,
  };
  return { ...state, nodes, segments: [segment], sensors: [sensor] };
}

describe('PD-5 — penamaan fragmen sensor saat segmen dipecah berulang oleh gardu', () => {
  it('split 1 segmen ber-sensor oleh 5 gardu beruntun: tidak pernah ada "(cabang) (cabang)"', () => {
    let state = baseState();
    let currentSegmentId = 'seg-1';
    for (let i = 0; i < 5; i += 1) {
      const seg = state.segments.find((candidate) => candidate.id === currentSegmentId);
      expect(seg).toBeDefined();
      if (!seg) return;
      const alongM = seg.lengthM / 2;
      const coord = {
        lng: seg.from.lng + ((seg.to.lng - seg.from.lng) * alongM) / seg.lengthM,
        lat: seg.from.lat + ((seg.to.lat - seg.from.lat) * alongM) / seg.lengthM,
      };
      const seq = createIdSeq(state.nextEntitySeq);
      const patch = splitSegmentForGardu(state, currentSegmentId, alongM, coord, seq);
      expect(patch).not.toBeNull();
      if (!patch) return;
      state = {
        ...state,
        nodes: patch.nodes,
        segments: patch.segments,
        switches: patch.switches,
        segLaa: patch.segLaa,
        sensors: patch.sensors,
        nextEntitySeq: patch.nextEntitySeq,
      };
      // Lanjutkan pemecahan pada fragmen kedua.
      const newSecond = patch.segments.find(
        (candidate) => candidate.fromNodeId === patch.nodeId && candidate.toNodeId === seg.toNodeId,
      );
      expect(newSecond).toBeDefined();
      currentSegmentId = newSecond?.id ?? currentSegmentId;
    }

    expect(state.sensors).toHaveLength(6);
    const names = state.sensors.map((sensor) => sensor.name);
    for (const name of names) {
      expect(name).not.toMatch(/\(cabang\)/i);
      expect(name).not.toMatch(/\(cabang\)\s*\(cabang\)/i);
      expect(name.length).toBeLessThanOrEqual(32);
    }
    expect(new Set(names).size).toBe(names.length);
    // Nama dasar dipertahankan + indeks fragmen bersih (2..6).
    expect(names).toEqual([
      'Sensor 1',
      'Sensor 1 (2)',
      'Sensor 1 (3)',
      'Sensor 1 (4)',
      'Sensor 1 (5)',
      'Sensor 1 (6)',
    ]);
  });

  it('helper pembersih nama: melepas akhiran legacy "(cabang)" berulang', () => {
    expect(sensorBaseName('Sensor 1 (cabang) (cabang)')).toBe('Sensor 1');
    expect(sensorBaseName('Sensor 1 (3)')).toBe('Sensor 1');
    expect(sensorBaseName('(cabang)')).toBe('Sensor');
    const legacy: SpatialSensor[] = [
      {
        id: 'a',
        name: 'Sensor 2 (cabang) (cabang)',
        coord: { lng: 106.8, lat: -6.2 },
        radiusM: 1000,
        kind: 'flood',
        active: true,
        installedAtTick: 0,
        segmentId: 'seg-x',
        constructionProjectId: null,
        buildCost: 0,
      },
      {
        id: 'b',
        name: 'Sensor 2 (2)',
        coord: { lng: 106.8, lat: -6.2 },
        radiusM: 1000,
        kind: 'flood',
        active: true,
        installedAtTick: 0,
        segmentId: 'seg-y',
        constructionProjectId: null,
        buildCost: 0,
      },
    ];
    const name = nextSensorFragmentName('Sensor 2 (cabang) (cabang)', legacy);
    expect(name).toBe('Sensor 2 (3)');
    expect(name).not.toMatch(/\(cabang\)/i);
  });
});
