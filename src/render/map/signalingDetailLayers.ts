/**
 * signalingDetailLayers.ts — Layer MapLibre GeoJSON untuk visual zoom-in Tahap 3C:
 * jalur rel detail stasiun (lurus, loop trapesium, siding, buffer, wesel), lajur koridor
 * auto-block-350, sorot okupansi blok, garis dimensi span 350 m, dan marker kereta uji.
 *
 * Hanya mengimpor TIPE dari engine; seluruh geometri berasal dari `stationDetailGeometry`.
 */

import type { GeoJSONSource, GeoJSONSourceSpecification, Map as MapLibreMap } from 'maplibre-gl';
import type { Depot, PowerOutFault, SegLaa, Segment, ServiceState, ShuntingTask, Station } from '../../engine/types';
import type { SnapshotFleet, SnapshotSignaling } from '../../engine/snapshot';
import type { DetailScene } from './stationDetailGeometry';

/** Data minimal untuk layer detail persinyalan (dibangun dari snapshot.signaling + state). */
export interface SignalingDetailData {
  readonly signaling: SnapshotSignaling;
  readonly segments: ReadonlyArray<Segment>;
  readonly stations: ReadonlyArray<Station>;
  readonly depots: ReadonlyArray<Depot>;
  readonly segLaa: ReadonlyArray<SegLaa>;
  readonly faults: ReadonlyArray<PowerOutFault>;
  /** Armada Tahap 4A (dipakai visual kereta 4B1: unit idle/maintenance terparkir di depo). */
  readonly fleet?: SnapshotFleet | null;
  /** Tahap 4B2 — line & dinas kereta berjalan (`source: 'service'`). */
  readonly services?: ServiceState | null;
  /** Tahap 4B2-FIX — tugas langsir aktif. */
  readonly shuntingTasks?: Readonly<Record<string, ShuntingTask>> | null;
}

export const SIGNALING_DETAIL_SOURCE_IDS = [
  'nt-sigdetail-lines',
  'nt-sigdetail-fills',
  'nt-sigdetail-probes',
  'nt-sigdetail-markers',
] as const;

export const SIGNALING_DETAIL_LAYER_IDS = [
  'nt-sigdetail-fills',
  'nt-sigdetail-station-casing',
  'nt-sigdetail-station-rail',
  'nt-sigdetail-buffer',
  'nt-sigdetail-corridor-rail',
  'nt-sigdetail-corridor-laa',
  'nt-sigdetail-block-span',
  'nt-sigdetail-block-tick',
  'nt-sigdetail-turnout',
  'nt-sigdetail-probes',
] as const;

type PropValue = string | number | boolean | null;

interface DetailFeature {
  readonly type: 'Feature';
  readonly geometry: {
    readonly type: 'LineString' | 'Point' | 'Polygon';
    readonly coordinates: unknown;
  };
  readonly properties: Record<string, PropValue>;
}

export interface DetailFeatureCollection {
  readonly type: 'FeatureCollection';
  readonly features: DetailFeature[];
}

function emptyCollection(): DetailFeatureCollection {
  return { type: 'FeatureCollection', features: [] };
}

function lineFeature(points: ReadonlyArray<{ readonly lng: number; readonly lat: number }>, properties: Record<string, PropValue>): DetailFeature {
  return {
    type: 'Feature',
    geometry: { type: 'LineString', coordinates: points.map((p) => [p.lng, p.lat]) },
    properties,
  };
}

function pointFeature(coord: { readonly lng: number; readonly lat: number }, properties: Record<string, PropValue>): DetailFeature {
  return {
    type: 'Feature',
    geometry: { type: 'Point', coordinates: [coord.lng, coord.lat] },
    properties,
  };
}

function polygonFeature(ring: ReadonlyArray<{ readonly lng: number; readonly lat: number }>, properties: Record<string, PropValue>): DetailFeature {
  return {
    type: 'Feature',
    geometry: { type: 'Polygon', coordinates: [ring.map((p) => [p.lng, p.lat])] },
    properties,
  };
}

export interface SignalingDetailCollections {
  readonly lines: DetailFeatureCollection;
  readonly fills: DetailFeatureCollection;
  readonly probes: DetailFeatureCollection;
  readonly markers: DetailFeatureCollection;
}

/** Turunkan fitur GeoJSON murni dari scene detail (mudah diuji tanpa MapLibre). */
export function buildSignalingDetailCollections(scene: DetailScene): SignalingDetailCollections {
  const lines: DetailFeature[] = [];
  const fills: DetailFeature[] = [];
  const probes: DetailFeature[] = [];
  const markers: DetailFeature[] = [];

  // ── Rel stasiun, buffer stop, wesel ──
  for (const station of scene.stations) {
    for (const rail of station.rails) {
      if (rail.points.length < 2) continue;
      lines.push(
        lineFeature(rail.points, {
          kind: rail.role === 'main' ? 'station-main' : rail.role === 'loop' ? 'station-loop' : 'station-siding',
          id: rail.id,
          stationId: station.stationId,
          lane: rail.lane,
          speedKmh: rail.speedKmh,
        }),
      );
    }
    for (const buffer of station.bufferStops) {
      if (buffer.points.length < 2) continue;
      lines.push(
        lineFeature(buffer.points, {
          kind: 'station-buffer',
          id: buffer.id,
          stationId: station.stationId,
        }),
      );
    }
    for (const turnout of station.turnouts) {
      markers.push(pointFeature(turnout, { kind: 'turnout', stationId: station.stationId }));
    }
  }

  // ── Depo: leher akses (40 km/j), jalur simpan (30 km/j), buffer stop, wesel ladder ──
  for (const depot of scene.depots) {
    for (const rail of depot.rails) {
      if (rail.points.length < 2) continue;
      lines.push(
        lineFeature(rail.points, {
          kind: rail.role === 'lead' ? 'depot-lead' : 'depot-track',
          id: rail.id,
          depotId: depot.depotId,
          speedKmh: rail.speedKmh,
          trackIndex: rail.trackIndex ?? 0,
        }),
      );
    }
    for (const buffer of depot.bufferStops) {
      if (buffer.points.length < 2) continue;
      lines.push(
        lineFeature(buffer.points, {
          kind: 'depot-buffer',
          id: buffer.id,
          depotId: depot.depotId,
        }),
      );
    }
    for (const turnout of depot.turnouts) {
      markers.push(pointFeature(turnout, { kind: 'turnout', depotId: depot.depotId }));
    }
  }

  // ── Koridor: lajur meter-offset, rel tengah single, garis LAA tengah, span blok, tick ──
  for (const segment of scene.segments) {
    for (const laneRail of segment.laneRails) {
      if (laneRail.points.length < 2) continue;
      lines.push(
        lineFeature(laneRail.points, {
          kind: 'corridor-rail',
          segmentId: segment.segmentId,
          lane: laneRail.lane,
        }),
      );
    }
    if (segment.centerRail && segment.centerRail.length >= 2) {
      lines.push(
        lineFeature(segment.centerRail, {
          kind: 'corridor-rail',
          segmentId: segment.segmentId,
          lane: 'both',
        }),
      );
    }
    if (segment.laaLine && segment.laaLine.length >= 2) {
      lines.push(
        lineFeature(segment.laaLine, {
          kind: 'corridor-laa',
          segmentId: segment.segmentId,
          lane: 'both',
        }),
      );
    }
    for (const block of segment.blocks) {
      if (block.highlight !== 'free' && block.fillPolygon.length >= 4) {
        fills.push(
          polygonFeature(block.fillPolygon, {
            kind: 'block-fill',
            blockId: block.blockId,
            segmentId: segment.segmentId,
            lane: block.lane,
            state: block.highlight,
          }),
        );
      }
      if (block.span) {
        if (block.span.points.length >= 2) {
          lines.push(
            lineFeature(block.span.points, {
              kind: 'block-span',
              blockId: block.blockId,
              segmentId: segment.segmentId,
              lane: block.lane,
            }),
          );
        }
        for (const tick of block.span.ticks) {
          lines.push(
            lineFeature([tick.from, tick.to], {
              kind: 'block-span-tick',
              blockId: block.blockId,
              segmentId: segment.segmentId,
            }),
          );
        }
      }
    }
  }

  // ── Marker kereta uji ──
  for (const probe of scene.probes) {
    probes.push(
      pointFeature(probe.coord, {
        kind: 'probe',
        probeId: probe.probeId,
        propulsion: probe.propulsion,
      }),
    );
  }

  return {
    lines: { type: 'FeatureCollection', features: lines },
    fills: { type: 'FeatureCollection', features: fills },
    probes: { type: 'FeatureCollection', features: probes },
    markers: { type: 'FeatureCollection', features: markers },
  };
}

function setSourceData(map: MapLibreMap, sourceId: string, collection: DetailFeatureCollection): void {
  const source = map.getSource(sourceId) as GeoJSONSource | undefined;
  if (source && typeof source.setData === 'function') {
    source.setData(collection as unknown as GeoJSONSourceSpecification['data']);
  }
}

/** Tambah source & layer detail persinyalan (dipanggil setelah layer jaringan pemain). */
export function addSignalingDetailLayers(map: MapLibreMap): void {
  if (map.getSource('nt-sigdetail-lines')) return;
  for (const id of SIGNALING_DETAIL_SOURCE_IDS) {
    map.addSource(id, {
      type: 'geojson',
      data: emptyCollection() as unknown as GeoJSONSourceSpecification['data'],
    });
  }
  const layers: Array<Record<string, unknown>> = [
    {
      id: 'nt-sigdetail-fills',
      type: 'fill',
      source: 'nt-sigdetail-fills',
      paint: {
        'fill-color': [
          'match',
          ['get', 'state'],
          'occupied',
          '#EF4444',
          'reserved',
          '#3B82F6',
          'degraded',
          '#FACC15',
          'power-out',
          '#DC2626',
          '#94A3B8',
        ],
        'fill-opacity': [
          'match',
          ['get', 'state'],
          'occupied',
          0.32,
          'reserved',
          0.16,
          'degraded',
          0.24,
          0.14,
        ],
      },
    },
    {
      id: 'nt-sigdetail-station-casing',
      type: 'line',
      source: 'nt-sigdetail-lines',
      filter: [
        'match',
        ['get', 'kind'],
        ['station-main', 'station-loop', 'station-siding', 'depot-lead', 'depot-track'],
        true,
        false,
      ],
      layout: { 'line-cap': 'round', 'line-join': 'round' },
      paint: {
        'line-color': '#FFFFFF',
        'line-width': [
          'match',
          ['get', 'kind'],
          'station-main',
          7.2,
          'station-loop',
          6,
          'depot-lead',
          6.4,
          'depot-track',
          5.2,
          5,
        ],
        'line-opacity': 0.95,
      },
    },
    {
      id: 'nt-sigdetail-station-rail',
      type: 'line',
      source: 'nt-sigdetail-lines',
      filter: [
        'match',
        ['get', 'kind'],
        ['station-main', 'station-loop', 'station-siding', 'depot-lead', 'depot-track'],
        true,
        false,
      ],
      layout: { 'line-cap': 'round', 'line-join': 'round' },
      paint: {
        'line-color': [
          'match',
          ['get', 'kind'],
          'station-main',
          '#0B3D66',
          'station-loop',
          '#1F6F9E',
          'depot-lead',
          '#0B3D66',
          'depot-track',
          '#2F7D5B',
          '#6B7C8A',
        ],
        'line-width': [
          'match',
          ['get', 'kind'],
          'station-main',
          4.2,
          'station-loop',
          3.2,
          'depot-lead',
          3.8,
          'depot-track',
          2.8,
          2.4,
        ],
        'line-opacity': 0.98,
      },
    },
    {
      id: 'nt-sigdetail-buffer',
      type: 'line',
      source: 'nt-sigdetail-lines',
      filter: ['match', ['get', 'kind'], ['station-buffer', 'depot-buffer'], true, false],
      layout: { 'line-cap': 'butt' },
      paint: {
        'line-color': '#B91C1C',
        'line-width': 3,
      },
    },
    {
      id: 'nt-sigdetail-corridor-rail',
      type: 'line',
      source: 'nt-sigdetail-lines',
      filter: ['==', ['get', 'kind'], 'corridor-rail'],
      layout: { 'line-cap': 'butt', 'line-join': 'round' },
      paint: {
        'line-color': '#0F4C81',
        'line-width': 2.4,
        'line-opacity': 0.95,
      },
    },
    {
      id: 'nt-sigdetail-corridor-laa',
      type: 'line',
      source: 'nt-sigdetail-lines',
      filter: ['==', ['get', 'kind'], 'corridor-laa'],
      layout: { 'line-cap': 'butt', 'line-join': 'round' },
      paint: {
        'line-color': '#F59E0B',
        'line-width': 1.6,
        'line-dasharray': [2, 2],
        'line-opacity': 0.95,
      },
    },
    {
      id: 'nt-sigdetail-block-span',
      type: 'line',
      source: 'nt-sigdetail-lines',
      filter: ['==', ['get', 'kind'], 'block-span'],
      layout: { 'line-cap': 'butt', 'line-join': 'round' },
      paint: {
        'line-color': '#475569',
        'line-width': 1.3,
        'line-opacity': 0.9,
      },
    },
    {
      id: 'nt-sigdetail-block-tick',
      type: 'line',
      source: 'nt-sigdetail-lines',
      filter: ['==', ['get', 'kind'], 'block-span-tick'],
      layout: { 'line-cap': 'butt' },
      paint: {
        'line-color': '#334155',
        'line-width': 1.6,
      },
    },
    {
      id: 'nt-sigdetail-turnout',
      type: 'circle',
      source: 'nt-sigdetail-markers',
      filter: ['==', ['get', 'kind'], 'turnout'],
      paint: {
        'circle-radius': 2.8,
        'circle-color': '#14352A',
        'circle-stroke-color': '#FFFFFF',
        'circle-stroke-width': 1,
      },
    },
    {
      id: 'nt-sigdetail-probes',
      type: 'circle',
      source: 'nt-sigdetail-probes',
      filter: ['==', ['get', 'kind'], 'probe'],
      paint: {
        'circle-radius': 7,
        'circle-color': ['match', ['get', 'propulsion'], 'diesel', '#166534', '#2563EB'],
        'circle-stroke-color': '#FFFFFF',
        'circle-stroke-width': 2,
      },
    },
  ];
  for (const layer of layers) {
    map.addLayer(layer as never);
  }
}

/** Perbarui isi layer detail & visibilitasnya sesuai zoom/toggle. */
export function updateSignalingDetailLayers(
  map: MapLibreMap,
  scene: DetailScene,
  visible: boolean,
): void {
  const collections = buildSignalingDetailCollections(scene);
  setSourceData(map, 'nt-sigdetail-lines', collections.lines);
  setSourceData(map, 'nt-sigdetail-fills', collections.fills);
  setSourceData(map, 'nt-sigdetail-probes', collections.probes);
  setSourceData(map, 'nt-sigdetail-markers', collections.markers);
  for (const layerId of SIGNALING_DETAIL_LAYER_IDS) {
    try {
      if (!map.getLayer(layerId)) continue;
      map.setLayoutProperty(layerId, 'visibility', visible ? 'visible' : 'none');
    } catch {
      // Layer belum siap; visibility default tetap aman.
    }
  }
}
