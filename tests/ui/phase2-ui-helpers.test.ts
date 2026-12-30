import { describe, expect, it } from 'vitest';
import { estimateUpgradeTrack, estimateTrack } from '../../src/engine/network/cost';
import type { Segment } from '../../src/engine/types';
import { buildNetworkCollections } from '../../src/render/map/networkLayers';
import { pickNetworkEntity } from '../../src/render/picking';
import { extractRegionGeo } from '../../src/storage/regionLoader';
import { estimateUpgradeTrackUi } from '../../src/ui/screens/ContextPanel';

function square(lng: number, lat: number, d = 0.01): number[][] {
  return [
    [lng, lat],
    [lng + d, lat],
    [lng + d, lat + d],
    [lng, lat + d],
    [lng, lat],
  ];
}

describe('extractRegionGeo', () => {
  it('mengambil cincin luar land/water/urban dan mengabaikan layer lain', () => {
    const raw = {
      type: 'FeatureCollection',
      features: [
        { properties: { layer: 'land' }, geometry: { type: 'Polygon', coordinates: [square(106, -6)] } },
        {
          properties: { layer: 'water' },
          geometry: {
            type: 'MultiPolygon',
            coordinates: [[square(106.2, -6.2, 0.005)], [square(106.3, -6.3, 0.005)]],
          },
        },
        { properties: { layer: 'urban' }, geometry: { type: 'Polygon', coordinates: [square(106.1, -6.1, 0.002)] } },
        { properties: { layer: 'roads' }, geometry: { type: 'LineString', coordinates: [[106, -6], [106.1, -6.1]] } },
        { properties: { layer: 'land' }, geometry: { type: 'Polygon', coordinates: [[[106, -6], [106.1, -6]]] } },
      ],
    };
    const geo = extractRegionGeo(raw);
    expect(geo).toBeDefined();
    expect(geo?.land).toHaveLength(1);
    expect(geo?.water).toHaveLength(2);
    expect(geo?.dense).toHaveLength(1);
    expect(geo?.land[0]?.[0]).toEqual({ lng: 106, lat: -6 });
  });

  it('mengembalikan undefined untuk input tidak valid atau tanpa layer relevan', () => {
    expect(extractRegionGeo(null)).toBeUndefined();
    expect(extractRegionGeo({ features: 'x' })).toBeUndefined();
    expect(extractRegionGeo({ features: [{ properties: { layer: 'roads' }, geometry: null }] })).toBeUndefined();
  });
});

describe('pickNetworkEntity', () => {
  it('memilih fitur jaringan teratas yang punya id string', () => {
    expect(
      pickNetworkEntity([
        { layer: { id: 'zones' }, properties: { id: 'z1' } },
        { layer: { id: 'nt-stations' }, properties: { id: 'st-1' } },
        { layer: { id: 'nt-segments' }, properties: { id: 'seg-1' } },
      ]),
    ).toEqual({ kind: 'station', id: 'st-1' });
  });

  it('mengabaikan fitur tanpa id valid dan mengembalikan null bila tidak ada yang cocok', () => {
    expect(pickNetworkEntity([{ layer: { id: 'nt-depots' }, properties: { id: 42 } }])).toBeNull();
    expect(pickNetworkEntity([{ layer: { id: 'nt-switches' }, properties: null }])).toBeNull();
    expect(pickNetworkEntity([])).toBeNull();
  });
});

describe('buildNetworkCollections', () => {
  const baseSegment: Segment = {
    id: 'seg-1',
    fromNodeId: 'n-1',
    toNodeId: 'n-2',
    from: { lng: 106.8, lat: -6.2 },
    to: { lng: 106.85, lat: -6.25 },
    tracks: 1,
    structure: 'atGrade',
    status: 'active',
    speedClassKmh: 120,
    speedLimitKmh: 120,
    electrified: false,
    lengthM: 7000,
    buildCost: 5_000_000_000_000,
    terrainMix: [{ terrain: 'flat', lengthM: 7000 }],
    constructionProjectId: null,
    builtAtTick: 0,
    connectedToStation: false,
    usable: true,
    capacityFactor: 1,
    satisfactionPenaltyPerDay: 0,
    upgrade: null,
  };

  it('menyusun fitur segmen, stasiun, depo, dan wesel dengan properti seleksi', () => {
    const collections = buildNetworkCollections({
      segments: [baseSegment],
      stations: [
        {
          id: 'st-1',
          name: 'Stasiun A',
          coord: { lng: 106.8, lat: -6.2 },
          mode: 'KRL',
          status: 'active',
          platformTracks: 2,
          sidingTracks: 0,
          hasThroughTrack: false,
          platformPolicy: 'auto',
          upgrades: [],
          condition: 100,
          atClosureRisk: false,
          comfort: 60,
          buildCost: 3_000_000_000_000,
          builtAtTick: 0,
          constructionProjectId: null,
          upgradingProjectId: null,
          nodeId: 'n-1',
          connectedTrackCount: 1,
        },
      ],
      depots: [],
      switches: [
        {
          id: 'sw-1',
          nodeId: 'n-1',
          kind: 'single',
          segmentIds: ['seg-1'],
          status: 'active',
          constructionProjectId: null,
          buildCost: 500_000_000_000,
          builtAtTick: 0,
        },
      ],
      selectedEntityId: 'seg-1',
    });
    expect(collections.segments.features).toHaveLength(1);
    expect(collections.segments.features[0]?.properties['selected']).toBe(true);
    expect(collections.stations.features[0]?.properties['selected']).toBe(false);
    expect(collections.switches.features).toHaveLength(1);
    expect(collections.switches.features[0]?.geometry).toEqual({ type: 'Point', coordinates: [106.8, -6.2] });
    expect(collections.preview.features).toHaveLength(0);
  });
});

describe('estimasi upgrade jalur ganda UI = engine', () => {
  const segment = {
    terrainMix: [
      { terrain: 'flat' as const, lengthM: 2400 },
      { terrain: 'dense' as const, lengthM: 1600 },
    ],
    structure: 'embankment' as const,
    electrified: true,
    lengthM: 4000,
  };

  it('biaya & waktu cocok untuk semua kesulitan dan opsi tutup jalur', () => {
    for (const difficulty of ['Easy', 'Normal', 'Hard'] as const) {
      for (const closeTrack of [false, true]) {
        const engine = estimateUpgradeTrack({ segment, difficulty, instantConstruction: false, closeTrack });
        const ui = estimateUpgradeTrackUi(segment, difficulty, closeTrack);
        expect(ui.cost).toBe(engine.cost);
        expect(ui.days).toBe(engine.days);
      }
    }
  });

  it('estimasi track engine tetap memakai lantai biaya minimum', () => {
    const est = estimateTrack({
      shares: [{ terrain: 'flat', lengthM: 1 }],
      tracks: 1,
      structure: 'atGrade',
      difficulty: 'Normal',
      instantConstruction: false,
    });
    expect(est.cost).toBe(1_000_000_000);
  });
});
