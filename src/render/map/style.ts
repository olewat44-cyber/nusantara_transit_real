/**
 * style.ts — Gaya peta datar putih-hijau MapLibre (tanpa tile server publik).
 * Sumber peta dasar: GeoJSON lokal atau PMTiles lokal dari /data/regions/<id>/.
 */

import type { StyleSpecification } from 'maplibre-gl';
import { MAP_COLORS, MAP_OPACITY, MAP_WIDTHS } from './tokens';

export interface BaseSource {
  readonly kind: 'geojson' | 'pmtiles';
  /** URL relatif atau absolut berkas peta dasar. */
  readonly url: string;
  /** Wajib untuk pmtiles: URL absolut berawalan pmtiles://. */
  readonly pmtilesUrl?: string;
  /** URL peta makro seluruh Indonesia (Lapisan 1), opsional. */
  readonly indonesiaUrl?: string;
}

interface LayerLike {
  id: string;
  type: string;
  source: string;
  'source-layer'?: string;
  filter?: unknown[];
  paint?: Record<string, unknown>;
  layout?: Record<string, unknown>;
  minzoom?: number;
  maxzoom?: number;
}

function sourceRefs(base: BaseSource): { source: string; sourceLayer?: string } {
  if (base.kind === 'pmtiles') {
    return { source: 'base', sourceLayer: '' };
  }
  return { source: 'base' };
}

function layerFilter(base: BaseSource, layerName: string, extra?: unknown[]): unknown[] | undefined {
  if (base.kind === 'geojson') {
    const filter: unknown[] = ['==', ['get', 'layer'], layerName];
    if (extra && extra.length > 0) return ['all', filter, ...extra];
    return filter;
  }
  if (extra && extra.length > 0) return extra;
  return undefined;
}

function makeLayer(
  base: BaseSource,
  spec: Omit<LayerLike, 'source'>,
  extraFilter?: unknown[],
): LayerLike {
  const layer: LayerLike = { ...spec, source: 'base' };
  if (base.kind === 'pmtiles') {
    layer['source-layer'] = spec.id.split('-')[0] ?? spec.id;
    // Nama source-layer mengikuti layer asli peta dasar.
    layer['source-layer'] = layerNameById(spec.id);
  }
  const filter = layerFilter(base, layerNameById(spec.id), extraFilter);
  if (filter) layer.filter = filter;
  else delete layer.filter;
  return layer;
}

function layerNameById(id: string): string {
  if (id.startsWith('roads')) return 'roads';
  if (id.startsWith('admin')) return 'admin';
  if (id.startsWith('rail_existing')) return 'rail_existing';
  if (id.startsWith('water')) return 'water';
  if (id.startsWith('land')) return 'land';
  if (id.startsWith('urban')) return 'urban';
  if (id.startsWith('green')) return 'green';
  return id;
}

/** Bangun style MapLibre lengkap dari sumber peta dasar lokal. */
export function buildBaseStyle(base: BaseSource): StyleSpecification {
  void sourceRefs;
  const source =
    base.kind === 'pmtiles'
      ? { type: 'vector', url: base.pmtilesUrl ?? base.url }
      : { type: 'geojson', data: base.url, tolerance: 0.3 };

  const sources: Record<string, unknown> = { base: source };
  if (base.indonesiaUrl) {
    sources['indonesia'] = { type: 'geojson', data: base.indonesiaUrl };
  }

  const layers: LayerLike[] = [
    {
      id: 'background',
      type: 'background',
      source: 'base',
      paint: { 'background-color': MAP_COLORS.water },
    },
  ];

  if (base.indonesiaUrl) {
    sources['r0-cities'] = {
      type: 'geojson',
      data: {
        type: 'FeatureCollection',
        features: [
          { type: 'Feature', properties: { name: 'Jakarta' }, geometry: { type: 'Point', coordinates: [106.8272, -6.1754] } },
          { type: 'Feature', properties: { name: 'Bogor' }, geometry: { type: 'Point', coordinates: [106.7972, -6.5971] } },
          { type: 'Feature', properties: { name: 'Depok' }, geometry: { type: 'Point', coordinates: [106.8186, -6.4025] } },
          { type: 'Feature', properties: { name: 'Tangerang' }, geometry: { type: 'Point', coordinates: [106.6319, -6.1783] } },
          { type: 'Feature', properties: { name: 'Bekasi' }, geometry: { type: 'Point', coordinates: [106.9896, -6.2349] } },
        ],
      },
    };
    layers.push(
      {
        id: 'r0-city-points',
        type: 'circle',
        source: 'r0-cities',
        paint: {
          'circle-radius': 4,
          'circle-color': '#1f6f5f',
          'circle-stroke-color': '#ffffff',
          'circle-stroke-width': 1.2,
        },
      },
    );
    layers.push(
      {
        id: 'indonesia-neighbor',
        type: 'fill',
        source: 'indonesia',
        filter: ['==', ['get', 'layer'], 'land-neighbor'],
        paint: { 'fill-color': '#ECEFED' },
      },
      {
        id: 'indonesia-land',
        type: 'fill',
        source: 'indonesia',
        filter: ['==', ['get', 'layer'], 'land'],
        paint: { 'fill-color': MAP_COLORS.landBase },
      },
      {
        id: 'indonesia-coastline',
        type: 'line',
        source: 'indonesia',
        filter: ['==', ['get', 'layer'], 'land'],
        paint: { 'line-color': '#BFD1D8', 'line-width': 0.6 },
      },
      {
        id: 'indonesia-region-locked-fill',
        type: 'fill',
        source: 'indonesia',
        filter: ['all', ['==', ['get', 'layer'], 'region'], ['==', ['get', 'locked'], 1]],
        paint: { 'fill-color': '#9AA3A0', 'fill-opacity': 0.07 },
      },
      {
        id: 'indonesia-region-locked-line',
        type: 'line',
        source: 'indonesia',
        filter: ['all', ['==', ['get', 'layer'], 'region'], ['==', ['get', 'locked'], 1]],
        paint: { 'line-color': '#9AA3A0', 'line-width': 1, 'line-dasharray': [3, 2], 'line-opacity': 0.7 },
      },
    );
  }

  layers.push(
    makeLayer(base, {
      id: 'land',
      type: 'fill',
      paint: { 'fill-color': MAP_COLORS.landAlt, 'fill-opacity': MAP_OPACITY.land },
    }),
    makeLayer(base, {
      id: 'urban',
      type: 'fill',
      paint: { 'fill-color': MAP_COLORS.urban, 'fill-opacity': MAP_OPACITY.urban },
    }),
    makeLayer(base, {
      id: 'green',
      type: 'fill',
      paint: {
        'fill-color': MAP_COLORS.vegetationLight,
        'fill-opacity': MAP_OPACITY.green,
      },
    }),
    makeLayer(base, {
      id: 'water',
      type: 'fill',
      paint: { 'fill-color': MAP_COLORS.water, 'fill-opacity': MAP_OPACITY.water },
    }),
    makeLayer(base, {
      id: 'water-outline',
      type: 'line',
      paint: { 'line-color': MAP_COLORS.waterOutline, 'line-width': MAP_WIDTHS.waterOutline },
    }),
    // Jalan: casing putih tipis lalu isi abu-abu; motorway lebih tebal.
    makeLayer(base, {
      id: 'roads-casing',
      type: 'line',
      layout: { 'line-cap': 'round', 'line-join': 'round' },
      paint: {
        'line-color': MAP_COLORS.roadCasing,
        'line-width': ['match', ['get', 'roadClass'], 'motorway', 4.2, 'trunk', 3.2, 'primary', 2.4, 'secondary', 1.8, 1.4],
        'line-opacity': 0.9,
      },
    }),
    makeLayer(base, {
      id: 'roads',
      type: 'line',
      layout: { 'line-cap': 'round', 'line-join': 'round' },
      paint: {
        'line-color': MAP_COLORS.road,
        'line-width': [
          'match',
          ['get', 'roadClass'],
          'motorway',
          MAP_WIDTHS.motorway,
          'trunk',
          MAP_WIDTHS.trunk,
          'primary',
          MAP_WIDTHS.primary,
          'secondary',
          MAP_WIDTHS.secondary,
          MAP_WIDTHS.local,
        ],
      },
    }),
    makeLayer(base, {
      id: 'admin',
      type: 'line',
      paint: {
        'line-color': [
          'match',
          ['get', 'adminLevel'],
          'province',
          MAP_COLORS.adminProvince,
          MAP_COLORS.adminCity,
        ],
        'line-width': ['match', ['get', 'adminLevel'], 'province', MAP_WIDTHS.adminProvince, MAP_WIDTHS.adminCity],
        'line-dasharray': [3, 2],
      },
    }),
    // Rel eksisting hanya referensi visual (bukan milik pemain).
    makeLayer(base, {
      id: 'rail_existing',
      type: 'line',
      layout: { 'line-cap': 'butt', 'line-join': 'round' },
      paint: {
        'line-color': MAP_COLORS.railExisting,
        'line-width': MAP_WIDTHS.railExisting,
        'line-dasharray': [2, 1.5],
        'line-opacity': MAP_OPACITY.railExisting,
      },
    }),
  );

  // Detail R0 (jalan, sungai, kawasan) hanya tampil saat zoom >= 9 agar tidak menutupi peta makro.
  for (const layer of layers) {
    if (layer.id !== 'background' && !layer.id.startsWith('indonesia-')) {
      (layer as { minzoom?: number }).minzoom = 9;
    }
  }

  // Peta makro Indonesia (nyata) menjadi satu-satunya sumber land/water.
  // Layer land & water sintetis r0-jakarta dihapus agar tidak menimpa garis pantai.
  if (base.indonesiaUrl) {
    for (let i = layers.length - 1; i >= 0; i -= 1) {
      const layer = layers[i];
      if (!layer) continue;
      const id = layer.id;
      if (id === 'land' || id === 'water') layers.splice(i, 1);
    }
    // Kotak persegi hijau/abu-abu sintetis dan garis lurus disembunyikan default (toggle debug).
    const hiddenByDefault = new Set(['green', 'urban', 'roads', 'rail_existing']);
    for (const layer of layers) {
      if (hiddenByDefault.has(layer.id)) {
        const existing = (layer as { layout?: Record<string, unknown> }).layout ?? {};
        (layer as { layout?: Record<string, unknown> }).layout = { ...existing, visibility: 'none' };
      }
    }
  }

  // Buang properti undefined agar style bersih.
  const cleanLayers = layers.map((layer) => {
    const copy: Record<string, unknown> = { ...layer };
    delete copy['filter'];
    if (layer.filter !== undefined) copy['filter'] = layer.filter;
    return copy;
  });

  return {
    version: 8,
    name: 'Nusantara Transit — Peta Datar Putih-Hijau',
    sources: sources as Record<string, unknown>,
    layers: cleanLayers,
  } as unknown as StyleSpecification;
}

/** Style untuk overlay zona (ditambahkan setelah peta siap). */
export function zonesLayerSpec(): {
  id: string;
  type: 'fill';
  source: string;
  paint: Record<string, unknown>;
} {
  return {
    id: 'zones',
    type: 'fill',
    source: 'zones',
    paint: {
      'fill-color': [
        'interpolate',
        ['linear'],
        ['get', 'population'],
        0,
        MAP_COLORS.zoneFill,
        120000,
        MAP_COLORS.zoneFillCore,
      ],
      'fill-opacity': MAP_OPACITY.zones,
      'fill-outline-color': 'rgba(0,0,0,0)',
    },
  };
}
