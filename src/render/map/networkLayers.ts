/**
 * networkLayers.ts — Layer GeoJSON jaringan rel pemain (segmen, stasiun, depo, wesel,
 * pratinjau rencana rel, lapisan bantu) di atas peta dasar. Hanya mengimpor TIPE dari engine/types.ts.
 */

import type { GeoJSONSource, GeoJSONSourceSpecification, Map as MapLibreMap } from 'maplibre-gl';
import type {
  Coord,
  Depot,
  Gardu,
  PowerOutFault,
  SegLaa,
  Segment,
  SpatialSensor,
  Station,
  Switch,
  TerrainSample,
  TrackNode,
  TrackPlanPreview,
} from '../../engine/types';
import { MAP_COLORS } from './tokens';
import { polylineLengthM, slicePolylineM } from './stationDetailGeometry';

/** Data minimal yang dibutuhkan layer jaringan pada satu snapshot UI. */
export interface ChainPreviewSegment {
  readonly geometry: ReadonlyArray<Coord>;
  readonly valid: boolean;
}

export interface ChainPreviewWaypoint {
  readonly coord: Coord;
  readonly snapKind: 'node' | 'segment' | 'free';
}

export interface ChainPreviewData {
  readonly segments: ReadonlyArray<ChainPreviewSegment>;
  readonly waypoints: ReadonlyArray<ChainPreviewWaypoint>;
  readonly tracks: 1 | 2;
  readonly electrified: boolean;
  readonly totalLengthM: number | null;
  readonly curveRadiusM: number | null;
  readonly labelCoord: Coord | null;
}

export interface NetworkMapData {
  readonly segments: ReadonlyArray<Segment>;
  readonly stations: ReadonlyArray<Station>;
  readonly depots: ReadonlyArray<Depot>;
  readonly switches: ReadonlyArray<Switch>;
  readonly selectedEntityId?: string | null;
  readonly preview?: TrackPlanPreview | null;
  readonly previewElectrified?: boolean;
  /** Pratinjau rantai rel multi-titik (menggantikan preview untuk mode builder baru). */
  readonly chainPreview?: ChainPreviewData | null;
  readonly trackStart?: Coord | null;
  /** Lapisan bantu opsional (toggle di menu konstruksi). */
  readonly showTerrainGrid?: boolean;
  readonly showDistanceLabels?: boolean;
  readonly showCurveRadius?: boolean;
  readonly terrainSamples?: ReadonlyArray<TerrainSample>;
  /** Node graf (untuk snap piksel stasiun/depo/node di MapController). */
  readonly nodes?: ReadonlyArray<TrackNode>;
  /** Garis rubber-band dari titik terakhir draft ke kursor (hover), terpisah dari draft terkunci. */
  readonly hoverLine?: { readonly from: Coord; readonly to: Coord } | null;
  /** Lapisan Tahap 3A: LAA per segmen, gardu (dengan radius layanan), sensor, dan gangguan aktif. */
  readonly segLaa?: ReadonlyArray<SegLaa>;
  readonly gardus?: ReadonlyArray<Gardu>;
  readonly sensors?: ReadonlyArray<SpatialSensor>;
  readonly faults?: ReadonlyArray<PowerOutFault>;
  /** Potongan segmen di dalam footprint stasiun saat detail zoom-in aktif (masking mulus). */
  readonly cutBySegment?: Readonly<Record<string, { readonly startCutM: number; readonly endCutM: number }>>;
  /** Gardu yang sedang di-hover (radius 12 km hanya digambar untuk gardu ini). */
  readonly hoveredEntityId?: string | null;
  /** Toggle panel Elektrifikasi: tampilkan SEMUA poligon radius 12 km (default OFF). */
  readonly garduRadiusAll?: boolean;
  /**
   * Segmen aktif yang sudah dirender sebagai poliline detail meter-offset (zoom detail):
   * disembunyikan dari layer rel umum agar tidak tampil ganda / meleset dari rel stasiun.
   */
  readonly hiddenSegmentIds?: ReadonlyArray<string> | null;
  /** Sorotan koridor upgrade (seluruh segmen koridor terpilih). */
  readonly corridorHighlightSegmentIds?: ReadonlyArray<string> | null;
  /** Segmen yang diklik (aksen berbeda di dalam sorotan koridor). */
  readonly corridorSelectedSegmentId?: string | null;
  /** Ghost preview sisip stasiun: titik proyeksi di segmen aktif saat kursor di atas rel. */
  readonly stationInsertPreview?: StationInsertPreviewData | null;
}

export interface StationInsertPreviewData {
  readonly segmentId: string;
  readonly coord: Coord;
  readonly alongM: number;
}

export const NETWORK_SOURCE_IDS = [
  'nt-segments',
  'nt-stations',
  'nt-depots',
  'nt-switches',
  'nt-preview',
  'nt-preview-snap',
  'nt-track-start',
  'nt-hover-preview',
  'nt-helper-terrain',
  'nt-gardus',
  'nt-gardu-radius',
  'nt-corridor-highlight',
  'nt-sensors',
] as const;

/** Layer yang dapat di-pick (fitur pemain). */
export const NETWORK_PICK_LAYERS = [
  'nt-segments',
  'nt-segments-constructing',
  'nt-segments-upgrading',
  'nt-segments-disconnected',
  'nt-segments-double-center',
  'nt-segments-laa-powered',
  'nt-segments-laa-unpowered',
  'nt-segments-laa-constructing',
  'nt-segments-fault',
  'nt-stations',
  'nt-depots',
  'nt-switches',
  'nt-gardus',
  'nt-sensors',
] as const;

export const NETWORK_LAYER_IDS = [
  'nt-helper-terrain',
  'nt-segments-casing',
  'nt-segments',
  'nt-segments-double-center',
  'nt-segments-electrified',
  'nt-segments-constructing',
  'nt-segments-upgrading',
  'nt-segments-disconnected',
  'nt-segments-laa-powered',
  'nt-segments-laa-unpowered',
  'nt-segments-laa-constructing',
  'nt-segments-fault',
  'nt-gardu-radius-fill',
  'nt-gardu-radius-line',
  'nt-corridor-highlight',
  'nt-gardus',
  'nt-sensors',
  'nt-stations',
  'nt-depots',
  'nt-depots-selected',
  'nt-switches',
  'nt-preview-line',
  'nt-preview-snap-points',
  'nt-track-start-point',
] as const;

type PropValue = string | number | boolean | null;

interface NetworkFeature {
  readonly type: 'Feature';
  readonly properties: Record<string, PropValue>;
  readonly geometry:
    | { readonly type: 'LineString'; readonly coordinates: ReadonlyArray<readonly [number, number]> }
    | { readonly type: 'Point'; readonly coordinates: readonly [number, number] }
    | { readonly type: 'Polygon'; readonly coordinates: ReadonlyArray<ReadonlyArray<readonly [number, number]>> };
}

export interface NetworkFeatureCollection {
  readonly type: 'FeatureCollection';
  readonly features: ReadonlyArray<NetworkFeature>;
}

function emptyCollection(): NetworkFeatureCollection {
  return { type: 'FeatureCollection', features: [] };
}

function lineFeatureMulti(points: ReadonlyArray<Coord>, properties: Record<string, PropValue>): NetworkFeature {
  return {
    type: 'Feature',
    properties,
    geometry: {
      type: 'LineString',
      coordinates: points.map((p) => [p.lng, p.lat] as const),
    },
  };
}

function lineFeature(from: Coord, to: Coord, properties: Record<string, PropValue>): NetworkFeature {
  return lineFeatureMulti([from, to], properties);
}

function segmentPolyline(seg: Segment): ReadonlyArray<Coord> {
  if (seg.geometry && seg.geometry.length >= 2) return seg.geometry;
  return [seg.from, seg.to];
}

function pointFeature(coord: Coord, properties: Record<string, PropValue>): NetworkFeature {
  return {
    type: 'Feature',
    properties,
    geometry: { type: 'Point', coordinates: [coord.lng, coord.lat] },
  };
}

const EARTH_RADIUS_M = 6_371_000;
/** Cermin GARDU_POWER_RADIUS_M (engine/balance) untuk gambar radius layanan gardu. */
const GARDU_RADIUS_M = 12_000;

/** Titik tujuan pada bola bumi dari pusat, bearing (radian) dan jarak (meter). */
function destinationPoint(center: Coord, bearingRad: number, distanceM: number): readonly [number, number] {
  const lat1 = (center.lat * Math.PI) / 180;
  const lng1 = (center.lng * Math.PI) / 180;
  const angular = distanceM / EARTH_RADIUS_M;
  const sinLat1 = Math.sin(lat1);
  const cosLat1 = Math.cos(lat1);
  const sinAngular = Math.sin(angular);
  const cosAngular = Math.cos(angular);
  const lat2 = Math.asin(sinLat1 * cosAngular + cosLat1 * sinAngular * Math.cos(bearingRad));
  const lng2 =
    lng1 +
    Math.atan2(
      Math.sin(bearingRad) * sinAngular * cosLat1,
      cosAngular - sinLat1 * Math.sin(lat2),
    );
  return [(lng2 * 180) / Math.PI, (lat2 * 180) / Math.PI];
}

function circlePolygonFeature(
  center: Coord,
  radiusM: number,
  properties: Record<string, PropValue>,
  steps = 48,
): NetworkFeature {
  const ring: Array<readonly [number, number]> = [];
  for (let i = 0; i < steps; i += 1) {
    ring.push(destinationPoint(center, (i / steps) * Math.PI * 2, radiusM));
  }
  const first = ring[0];
  if (first) ring.push(first);
  return {
    type: 'Feature',
    properties,
    geometry: { type: 'Polygon', coordinates: [ring] },
  };
}

export interface NetworkCollections {
  readonly segments: NetworkFeatureCollection;
  readonly stations: NetworkFeatureCollection;
  readonly depots: NetworkFeatureCollection;
  readonly switches: NetworkFeatureCollection;
  readonly preview: NetworkFeatureCollection;
  readonly previewSnap: NetworkFeatureCollection;
  readonly trackStart: NetworkFeatureCollection;
  readonly hoverPreview: NetworkFeatureCollection;
  readonly terrain: NetworkFeatureCollection;
  readonly gardus: NetworkFeatureCollection;
  readonly garduRadius: NetworkFeatureCollection;
  readonly corridorHighlight: NetworkFeatureCollection;
  readonly sensors: NetworkFeatureCollection;
}

export function buildNetworkCollections(data: NetworkMapData): NetworkCollections {
  const selectedId = data.selectedEntityId ?? null;
  const hiddenSegmentIds = new Set(data.hiddenSegmentIds ?? []);
  const segments: NetworkFeature[] = [];
  for (const seg of data.segments) {
    if (seg.status === 'removed') continue;
    if (hiddenSegmentIds.has(seg.id)) continue;
    const laa = data.segLaa?.find((candidate) => candidate.segmentId === seg.id && candidate.status !== 'removed');
    const faulted = data.faults?.some((fault) => fault.status === 'active' && fault.segmentId === seg.id) ?? false;
    const rawPolyline = segmentPolyline(seg);
    let polyline: ReadonlyArray<Coord> = rawPolyline;
    const cut = data.cutBySegment?.[seg.id];
    if (cut && (cut.startCutM > 0 || cut.endCutM > 0)) {
      const total = polylineLengthM(rawPolyline);
      const start = Math.max(0, cut.startCutM);
      const end = total - Math.max(0, cut.endCutM);
      if (end - start > 1) {
        polyline = slicePolylineM(rawPolyline, start, end);
      } else {
        continue;
      }
    }
    segments.push(
      lineFeatureMulti(polyline, {
        kind: 'segment',
        id: seg.id,
        tracks: seg.tracks,
        status: seg.status,
        electrified: seg.electrified,
        usable: seg.usable,
        connectedToStation: seg.connectedToStation,
        upgrading: seg.upgrade !== null,
        structure: seg.structure,
        selected: selectedId === seg.id,
        laaStatus: laa ? laa.status : 'none',
        laaPowered: laa?.powered === true,
        laaFaulted: faulted,
        laaDistanceM: laa?.distanceToGarduM ?? null,
      }),
    );
  }

  const stations: NetworkFeature[] = [];
  for (const station of data.stations) {
    if (station.status === 'removed') continue;
    stations.push(
      pointFeature(station.coord, {
        kind: 'station',
        id: station.id,
        name: station.name,
        mode: station.mode,
        status: station.status,
        selected: selectedId === station.id,
      }),
    );
  }

  const depots: NetworkFeature[] = [];
  for (const depot of data.depots) {
    if (depot.status === 'removed') continue;
    depots.push(
      pointFeature(depot.coord, {
        kind: 'depot',
        id: depot.id,
        name: depot.name,
        depotKind: depot.kind,
        status: depot.status,
        selected: selectedId === depot.id,
      }),
    );
  }

  const switches: NetworkFeature[] = [];
  for (const sw of data.switches) {
    const seg = data.segments.find((candidate) => candidate.id === sw.segmentIds[0]);
    const nodeCoord = seg ? (seg.fromNodeId === sw.nodeId ? seg.from : seg.to) : null;
    if (!nodeCoord) continue;
    switches.push(
      pointFeature(nodeCoord, {
        kind: 'switch',
        id: sw.id,
        nodeId: sw.nodeId,
        switchKind: sw.kind,
        status: sw.status,
        selected: selectedId === sw.id,
      }),
    );
  }

  const previewFeatures: NetworkFeature[] = [];
  const previewSnapFeatures: NetworkFeature[] = [];
  const chainPreview = data.chainPreview ?? null;
  if (chainPreview) {
    for (const seg of chainPreview.segments) {
      if (seg.geometry.length < 2) continue;
      previewFeatures.push(
        lineFeatureMulti(seg.geometry, {
          kind: 'preview',
          valid: seg.valid,
          tracks: chainPreview.tracks,
          electrified: chainPreview.electrified,
        }),
      );
    }
    for (const wp of chainPreview.waypoints) {
      previewSnapFeatures.push(
        pointFeature(wp.coord, {
          kind: 'snap',
          endpoint: 'waypoint',
          snapKind: wp.snapKind,
          valid: true,
        }),
      );
    }
  }
  const stationInsert = data.stationInsertPreview ?? null;
  if (stationInsert) {
    const seg = data.segments.find((candidate) => candidate.id === stationInsert.segmentId);
    if (seg && seg.status !== 'removed') {
      previewFeatures.push(
        lineFeatureMulti(segmentPolyline(seg), {
          kind: 'station-insert',
          valid: true,
          tracks: seg.tracks,
        }),
      );
    }
    previewSnapFeatures.push(
      pointFeature(stationInsert.coord, {
        kind: 'snap',
        endpoint: 'station-insert',
        snapKind: 'segment',
        valid: true,
      }),
    );
  }
  const preview = chainPreview ? null : (data.preview ?? null);
  if (preview) {
    previewFeatures.push(
      lineFeature(preview.from, preview.to, {
        kind: 'preview',
        valid: preview.valid,
        tracks: preview.tracks,
        structure: preview.structure,
        electrified: data.previewElectrified === true,
      }),
    );
    previewSnapFeatures.push(
      pointFeature(preview.start.coord, {
        kind: 'snap',
        endpoint: 'start',
        snapKind: preview.start.kind,
        valid: preview.valid,
      }),
      pointFeature(preview.end.coord, {
        kind: 'snap',
        endpoint: 'end',
        snapKind: preview.end.kind,
        valid: preview.valid,
      }),
    );
  }

  const trackStartFeatures: NetworkFeature[] = [];
  if (data.trackStart) {
    trackStartFeatures.push(pointFeature(data.trackStart, { kind: 'trackStart' }));
  }

  const hoverFeatures: NetworkFeature[] = [];
  if (data.hoverLine) {
    hoverFeatures.push(
      lineFeature(data.hoverLine.from, data.hoverLine.to, {
        kind: 'hover-preview',
        valid: true,
      }),
    );
  }

  const terrainFeatures: NetworkFeature[] = [];
  if (data.showTerrainGrid && data.terrainSamples) {
    for (const sample of data.terrainSamples) {
      terrainFeatures.push(
        pointFeature(sample.coord, {
          terrain: sample.terrainClass ?? 'flat',
          elevationM: Math.round(sample.elevationM),
        }),
      );
    }
  }

  // Gardu, radius layanan 12 km (cermin GARDU_POWER_RADIUS_M), dan sensor spasial.
  const gardus: NetworkFeature[] = [];
  const garduRadius: NetworkFeature[] = [];
  for (const gardu of data.gardus ?? []) {
    if (gardu.status === 'removed') continue;
    const selected = selectedId === gardu.id;
    gardus.push(
      pointFeature(gardu.coord, {
        kind: 'gardu',
        id: gardu.id,
        name: gardu.name,
        status: gardu.status,
        selected,
      }),
    );
    // Radius 12 km TIDAK digambar massal: hanya gardu terpilih / di-hover / toggle panel ON.
    const showRadius =
      gardu.status === 'active' &&
      (selected || data.hoveredEntityId === gardu.id || data.garduRadiusAll === true);
    if (showRadius) {
      garduRadius.push(
        circlePolygonFeature(gardu.coord, GARDU_RADIUS_M, {
          kind: 'garduRadius',
          id: gardu.id,
          selected,
        }),
      );
    }
  }

  const sensors: NetworkFeature[] = [];
  for (const sensor of data.sensors ?? []) {
    if (!sensor.active && sensor.installedAtTick === null && !sensor.constructionProjectId) continue;
    sensors.push(
      pointFeature(sensor.coord, {
        kind: 'sensor',
        id: sensor.id,
        name: sensor.name,
        sensorKind: sensor.kind,
        active: sensor.active,
        selected: selectedId === sensor.id,
      }),
    );
  }

  const corridorHighlightFeatures: NetworkFeature[] = [];
  const corridorHighlightSet = new Set(data.corridorHighlightSegmentIds ?? []);
  if (corridorHighlightSet.size > 0) {
    for (const seg of data.segments) {
      if (seg.status === 'removed' || !corridorHighlightSet.has(seg.id)) continue;
      corridorHighlightFeatures.push(
        lineFeatureMulti(segmentPolyline(seg), {
          kind: 'corridor-highlight',
          id: seg.id,
          selected: data.corridorSelectedSegmentId === seg.id,
        }),
      );
    }
  }

  return {
    segments: { type: 'FeatureCollection', features: segments },
    stations: { type: 'FeatureCollection', features: stations },
    depots: { type: 'FeatureCollection', features: depots },
    switches: { type: 'FeatureCollection', features: switches },
    preview: { type: 'FeatureCollection', features: previewFeatures },
    previewSnap: { type: 'FeatureCollection', features: previewSnapFeatures },
    trackStart: { type: 'FeatureCollection', features: trackStartFeatures },
    hoverPreview: { type: 'FeatureCollection', features: hoverFeatures },
    terrain: { type: 'FeatureCollection', features: terrainFeatures },
    corridorHighlight: { type: 'FeatureCollection', features: corridorHighlightFeatures },
    gardus: { type: 'FeatureCollection', features: gardus },
    garduRadius: { type: 'FeatureCollection', features: garduRadius },
    sensors: { type: 'FeatureCollection', features: sensors },
  };
}

// ━━━━━━━━━━━━━━━━━━━━━━━━ Ikon SVG (ukuran layar konstan) ━━━━━━━━━━━━━━━━━━━━━━━━

function stationSvg(ring: string): string {
  return `<svg xmlns="http://www.w3.org/2000/svg" width="32" height="32" viewBox="0 0 32 32">
    <circle cx="16" cy="16" r="15" fill="${ring}"/>
    <rect x="5" y="5" width="22" height="22" rx="4" fill="#FFFFFF" stroke="#0F4C81" stroke-width="2"/>
    <rect x="10" y="9" width="12" height="10" rx="2.5" fill="#0F4C81"/>
    <rect x="12" y="11" width="3" height="3" fill="#FFFFFF"/>
    <rect x="17" y="11" width="3" height="3" fill="#FFFFFF"/>
    <circle cx="12.5" cy="22" r="1.6" fill="#0F4C81"/>
    <circle cx="19.5" cy="22" r="1.6" fill="#0F4C81"/>
  </svg>`;
}

function depotSvg(): string {
  return `<svg xmlns="http://www.w3.org/2000/svg" width="32" height="32" viewBox="0 0 32 32">
    <rect x="3" y="5" width="26" height="22" rx="4" fill="#FFFFFF" stroke="#1F6F5F" stroke-width="2.4"/>
    <path d="M6 15 L16 8 L26 15" fill="none" stroke="#1F6F5F" stroke-width="2.4" stroke-linejoin="round"/>
    <rect x="9" y="16" width="14" height="8" fill="#1F6F5F" opacity="0.18"/>
    <rect x="11" y="17" width="4" height="7" fill="#1F6F5F"/>
    <rect x="17" y="17" width="4" height="7" fill="#1F6F5F"/>
  </svg>`;
}

function svgToDataUrl(svg: string): string {
  return `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`;
}

function addSvgIcon(map: MapLibreMap, name: string, svg: string, size = 32): void {
  if (typeof document === 'undefined' || typeof Image === 'undefined') return;
  try {
    if (map.hasImage(name)) return;
  } catch {
    return;
  }
  const image = new Image(size, size);
  image.onload = () => {
    try {
      if (map.hasImage(name)) return;
      const canvas = document.createElement('canvas');
      canvas.width = size;
      canvas.height = size;
      const ctx = canvas.getContext('2d');
      if (!ctx) return;
      ctx.drawImage(image, 0, 0, size, size);
      const data = ctx.getImageData(0, 0, size, size);
      map.addImage(name, data, { pixelRatio: 2 });
    } catch {
      // Gagal membuat ikon: layer simbol tetap kosong tanpa crash.
    }
  };
  image.src = svgToDataUrl(svg);
}

function addNetworkIcons(map: MapLibreMap): void {
  addSvgIcon(map, 'nt-station-krl', stationSvg('#0F4C81'));
  addSvgIcon(map, 'nt-station-kajj', stationSvg('#D35400'));
  addSvgIcon(map, 'nt-depot', depotSvg());
}

function setSourceData(map: MapLibreMap, sourceId: string, collection: NetworkFeatureCollection): void {
  const source = map.getSource(sourceId) as GeoJSONSource | undefined;
  if (!source) return;
  source.setData(collection as unknown as GeoJSONSourceSpecification['data']);
}

/** Tambahkan source & layer jaringan ke peta (idempoten; dipanggil setelah style siap). */
export function addNetworkLayers(map: MapLibreMap): void {
  if (map.getSource('nt-segments')) return;
  for (const id of NETWORK_SOURCE_IDS) {
    map.addSource(id, {
      type: 'geojson',
      data: emptyCollection() as unknown as GeoJSONSourceSpecification['data'],
    });
  }
  addNetworkIcons(map);

  const layers: Array<Record<string, unknown>> = [
    {
      id: 'nt-helper-terrain',
      type: 'circle',
      source: 'nt-helper-terrain',
      layout: { visibility: 'none' },
      paint: {
        'circle-radius': 2,
        'circle-color': [
          'match',
          ['get', 'terrain'],
          'hilly',
          '#C99A4A',
          'mountain',
          '#8A5A2B',
          'swamp',
          '#4E7F8C',
          '#7FAF6E',
        ],
        'circle-opacity': 0.55,
      },
    },
    {
      id: 'nt-gardu-radius-fill',
      type: 'fill',
      source: 'nt-gardu-radius',
      paint: {
        'fill-color': MAP_COLORS.laaYellow,
        'fill-opacity': ['case', ['==', ['get', 'selected'], true], 0.1, 0.06],
      },
    },
    {
      id: 'nt-gardu-radius-line',
      type: 'line',
      source: 'nt-gardu-radius',
      paint: {
        'line-color': MAP_COLORS.laaYellow,
        'line-width': ['case', ['==', ['get', 'selected'], true], 2, 1.2],
        'line-opacity': 0.6,
        'line-dasharray': [2, 2],
      },
    },
    {
      id: 'nt-corridor-highlight',
      type: 'line',
      source: 'nt-corridor-highlight',
      layout: { 'line-cap': 'round', 'line-join': 'round' },
      paint: {
        'line-color': ['case', ['==', ['get', 'selected'], true], '#22D3EE', '#14B8A6'],
        'line-width': ['case', ['==', ['get', 'selected'], true], 20, 15],
        'line-opacity': ['case', ['==', ['get', 'selected'], true], 0.58, 0.45],
      },
    },
    {
      id: 'nt-segments-casing',
      type: 'line',
      source: 'nt-segments',
      layout: { 'line-cap': 'round', 'line-join': 'round' },
      paint: {
        'line-color': MAP_COLORS.playerTrackCasing,
        'line-width': ['case', ['==', ['get', 'selected'], true], 9, ['==', ['get', 'tracks'], 2], 7.5, 5.5],
        'line-opacity': 0.95,
      },
    },
    {
      id: 'nt-segments',
      type: 'line',
      source: 'nt-segments',
      filter: ['!=', ['get', 'status'], 'constructing'],
      layout: { 'line-cap': 'round', 'line-join': 'round' },
      paint: {
        'line-color': [
          'case',
          ['==', ['get', 'tracks'], 2],
          MAP_COLORS.playerTrackDouble,
          MAP_COLORS.playerTrackSingle,
        ],
        'line-width': ['case', ['==', ['get', 'selected'], true], 6, ['==', ['get', 'tracks'], 2], 4.8, 3.2],
        'line-opacity': 0.95,
      },
    },
    {
      id: 'nt-segments-double-center',
      type: 'line',
      source: 'nt-segments',
      filter: ['all', ['==', ['get', 'tracks'], 2], ['!=', ['get', 'status'], 'constructing']],
      layout: { 'line-cap': 'butt', 'line-join': 'round' },
      paint: {
        'line-color': '#FFFFFF',
        'line-width': 1.2,
        'line-opacity': 0.9,
      },
    },
    {
      id: 'nt-segments-electrified',
      type: 'line',
      source: 'nt-segments',
      filter: ['all', ['==', ['get', 'electrified'], true], ['!=', ['get', 'status'], 'constructing']],
      layout: { 'line-cap': 'butt', 'line-join': 'round' },
      paint: {
        'line-color': MAP_COLORS.laaYellow,
        'line-width': 1.4,
        'line-dasharray': [1.5, 1.5],
        'line-opacity': 0.95,
      },
    },
    {
      id: 'nt-segments-constructing-casing',
      type: 'line',
      source: 'nt-segments',
      filter: ['==', ['get', 'status'], 'constructing'],
      layout: { 'line-cap': 'round', 'line-join': 'round' },
      paint: {
        'line-color': '#FFFFFF',
        'line-width': ['case', ['==', ['get', 'selected'], true], 7, 5.2],
        'line-opacity': 0.85,
      },
    },
    {
      id: 'nt-segments-constructing',
      type: 'line',
      source: 'nt-segments',
      filter: ['==', ['get', 'status'], 'constructing'],
      layout: { 'line-cap': 'butt', 'line-join': 'round' },
      paint: {
        'line-color': MAP_COLORS.playerTrackConstructing,
        'line-width': ['case', ['==', ['get', 'selected'], true], 5, 3.5],
        'line-dasharray': [2, 2],
        'line-opacity': 0.95,
      },
    },
    {
      id: 'nt-segments-upgrading',
      type: 'line',
      source: 'nt-segments',
      filter: ['any', ['==', ['get', 'upgrading'], true], ['==', ['get', 'usable'], false]],
      layout: { 'line-cap': 'butt', 'line-join': 'round' },
      paint: {
        'line-color': MAP_COLORS.playerTrackUpgrading,
        'line-width': 2.6,
        'line-dasharray': [1.6, 1.4],
        'line-opacity': 0.95,
      },
    },
    {
      id: 'nt-segments-disconnected',
      type: 'line',
      source: 'nt-segments',
      filter: ['all', ['==', ['get', 'status'], 'active'], ['==', ['get', 'connectedToStation'], false]],
      layout: { 'line-cap': 'butt', 'line-join': 'round' },
      paint: {
        'line-color': MAP_COLORS.playerTrackDisconnected,
        'line-width': 2.2,
        'line-dasharray': [0.6, 1.8],
        'line-opacity': 0.95,
      },
    },
    {
      id: 'nt-segments-laa-powered',
      type: 'line',
      source: 'nt-segments',
      filter: ['all', ['==', ['get', 'laaStatus'], 'active'], ['==', ['get', 'laaPowered'], true]],
      layout: { 'line-cap': 'butt', 'line-join': 'round' },
      paint: {
        'line-color': MAP_COLORS.laaYellow,
        'line-width': 2.6,
        'line-dasharray': [1.6, 1],
        'line-opacity': 0.95,
      },
    },
    {
      id: 'nt-segments-laa-unpowered',
      type: 'line',
      source: 'nt-segments',
      filter: ['all', ['==', ['get', 'laaStatus'], 'active'], ['!=', ['get', 'laaPowered'], true]],
      layout: { 'line-cap': 'butt', 'line-join': 'round' },
      paint: {
        'line-color': '#8A97A0',
        'line-width': 2.2,
        'line-dasharray': [1, 2],
        'line-opacity': 0.9,
      },
    },
    {
      id: 'nt-segments-laa-constructing',
      type: 'line',
      source: 'nt-segments',
      filter: ['==', ['get', 'laaStatus'], 'constructing'],
      layout: { 'line-cap': 'butt', 'line-join': 'round' },
      paint: {
        'line-color': MAP_COLORS.laaOrange,
        'line-width': 2.2,
        'line-dasharray': [2, 1.4],
        'line-opacity': 0.95,
      },
    },
    {
      id: 'nt-segments-fault',
      type: 'line',
      source: 'nt-segments',
      filter: ['==', ['get', 'laaFaulted'], true],
      layout: { 'line-cap': 'butt', 'line-join': 'round' },
      paint: {
        'line-color': '#C0392B',
        'line-width': 3.2,
        'line-dasharray': [0.6, 1.6],
        'line-opacity': 0.95,
      },
    },
    {
      id: 'nt-gardus',
      type: 'circle',
      source: 'nt-gardus',
      paint: {
        'circle-radius': ['case', ['==', ['get', 'selected'], true], 9, 6.5],
        'circle-color': [
          'match',
          ['get', 'status'],
          'constructing',
          MAP_COLORS.playerTrackConstructing,
          MAP_COLORS.laaYellow,
        ],
        'circle-stroke-color': '#14352A',
        'circle-stroke-width': 2,
      },
    },
    {
      id: 'nt-sensors',
      type: 'circle',
      source: 'nt-sensors',
      paint: {
        'circle-radius': ['case', ['==', ['get', 'selected'], true], 7.5, 5.5],
        'circle-color': ['case', ['==', ['get', 'active'], true], '#1E9E5A', MAP_COLORS.playerTrackConstructing],
        'circle-stroke-color': '#FFFFFF',
        'circle-stroke-width': 1.6,
      },
    },
    {
      id: 'nt-stations',
      type: 'symbol',
      source: 'nt-stations',
      layout: {
        'icon-image': ['match', ['get', 'mode'], 'KAJJ', 'nt-station-kajj', 'nt-station-krl'],
        'icon-size': ['case', ['==', ['get', 'selected'], true], 1.35, 1],
        'icon-allow-overlap': true,
        'icon-ignore-placement': true,
      },
    },
    {
      id: 'nt-depots',
      type: 'symbol',
      source: 'nt-depots',
      layout: {
        'icon-image': 'nt-depot',
        'icon-size': ['case', ['==', ['get', 'selected'], true], 1.35, 1],
        'icon-allow-overlap': true,
        'icon-ignore-placement': true,
      },
    },
    {
      id: 'nt-depots-selected',
      type: 'circle',
      source: 'nt-depots',
      filter: ['==', ['get', 'selected'], true],
      paint: {
        'circle-radius': 14,
        'circle-color': 'rgba(22, 101, 52, 0)',
        'circle-stroke-color': '#166534',
        'circle-stroke-width': 2,
        'circle-opacity': 0.9,
      },
    },
    {
      id: 'nt-switches',
      type: 'circle',
      source: 'nt-switches',
      paint: {
        'circle-radius': 3.5,
        'circle-color': '#14352A',
        'circle-stroke-color': '#FFFFFF',
        'circle-stroke-width': 1,
      },
    },
    {
      id: 'nt-preview-line',
      type: 'line',
      source: 'nt-preview',
      layout: { 'line-cap': 'round', 'line-join': 'round' },
      paint: {
        'line-color': ['case', ['==', ['get', 'valid'], true], MAP_COLORS.previewValid, MAP_COLORS.previewInvalid],
        'line-width': 5,
        'line-dasharray': [1.6, 1],
        'line-opacity': 0.9,
      },
    },
    {
      id: 'nt-preview-snap-points',
      type: 'circle',
      source: 'nt-preview-snap',
      paint: {
        'circle-radius': 6,
        'circle-color': [
          'case',
          ['==', ['get', 'valid'], false],
          MAP_COLORS.previewInvalid,
          ['==', ['get', 'snapKind'], 'node'],
          '#0F4C81',
          ['==', ['get', 'snapKind'], 'segment'],
          '#E07B00',
          '#2F7256',
        ],
        'circle-stroke-color': '#FFFFFF',
        'circle-stroke-width': 2,
      },
    },
    {
      id: 'nt-track-start-point',
      type: 'circle',
      source: 'nt-track-start',
      paint: {
        'circle-radius': 6,
        'circle-color': MAP_COLORS.laaYellow,
        'circle-stroke-color': '#14352A',
        'circle-stroke-width': 2,
      },
    },
    {
      id: 'nt-hover-preview-line',
      type: 'line',
      source: 'nt-hover-preview',
      layout: { 'line-cap': 'round', 'line-join': 'round' },
      paint: {
        'line-color': '#64748B',
        'line-width': 2,
        'line-dasharray': [1, 1.5],
        'line-opacity': 0.7,
      },
    },
  ];

  for (const layer of layers) {
    map.addLayer(layer as never);
  }
}

/**
 * Fast-path hover gardu: hanya membangun ulang koleksi gardu & poligon radius (2 source),
 * tanpa menyentuh source rel/stasiun/depo/sensor. Dipakai saat hover gardu berubah.
 */
export function updateGarduRadiusLayer(map: MapLibreMap, data: NetworkMapData): void {
  const collections = buildNetworkCollections(data);
  setSourceData(map, 'nt-gardus', collections.gardus);
  setSourceData(map, 'nt-gardu-radius', collections.garduRadius);
  setSourceData(map, 'nt-corridor-highlight', collections.corridorHighlight);
}

/** Perbarui seluruh data layer jaringan dari snapshot UI terbaru. */
export function updateNetworkLayers(map: MapLibreMap, data: NetworkMapData): void {
  const collections = buildNetworkCollections(data);
  setSourceData(map, 'nt-segments', collections.segments);
  setSourceData(map, 'nt-stations', collections.stations);
  setSourceData(map, 'nt-depots', collections.depots);
  setSourceData(map, 'nt-switches', collections.switches);
  setSourceData(map, 'nt-preview', collections.preview);
  setSourceData(map, 'nt-preview-snap', collections.previewSnap);
  setSourceData(map, 'nt-track-start', collections.trackStart);
  setSourceData(map, 'nt-hover-preview', collections.hoverPreview);
  setSourceData(map, 'nt-helper-terrain', collections.terrain);
  setSourceData(map, 'nt-gardus', collections.gardus);
  setSourceData(map, 'nt-gardu-radius', collections.garduRadius);
  setSourceData(map, 'nt-sensors', collections.sensors);
  try {
    if (map.getLayer('nt-helper-terrain')) {
      map.setLayoutProperty(
        'nt-helper-terrain',
        'visibility',
        data.showTerrainGrid ? 'visible' : 'none',
      );
    }
  } catch {
    // Layer belum siap; visibility default none tetap aman.
  }
}
