/**
 * regionLayers.ts — Overlay zona wilayah (GeoJSON) di atas peta dasar.
 * Hanya mengimpor TIPE dari engine/types.ts.
 */

import type { GeoJSONSourceSpecification, Map as MapLibreMap } from 'maplibre-gl';
import type { RegionData, ZoneData } from '../../engine/types';
import { zonesLayerSpec } from './style';

export interface ZonesGeoJson {
  readonly type: 'FeatureCollection';
  readonly features: ReadonlyArray<{
    readonly type: 'Feature';
    readonly properties: {
      readonly id: string;
      readonly population: number;
      readonly jobWeight: number;
      readonly schoolWeight: number;
      readonly retailWeight: number;
      readonly terrainClass: string;
      readonly elevationM: number;
    };
    readonly geometry: { readonly type: 'Polygon'; readonly coordinates: ReadonlyArray<ReadonlyArray<readonly [number, number]>> };
  }>;
}

function zoneFeature(zone: ZoneData): ZonesGeoJson['features'][number] {
  return {
    type: 'Feature',
    properties: {
      id: zone.id,
      population: zone.population,
      jobWeight: zone.jobWeight,
      schoolWeight: zone.schoolWeight,
      retailWeight: zone.retailWeight,
      terrainClass: zone.terrainClass,
      elevationM: zone.elevationM,
    },
    geometry: {
      type: 'Polygon',
      coordinates: [zone.polygon.map((point) => [point.lng, point.lat] as const)],
    },
  };
}

export function zonesToGeoJson(region: RegionData): ZonesGeoJson {
  return { type: 'FeatureCollection', features: region.zones.map(zoneFeature) };
}

/** Tambahkan source & layer zona ke peta (idempotan). */
export function addRegionLayers(map: MapLibreMap, region: RegionData): void {
  if (map.getSource('zones')) return;
  map.addSource('zones', {
    type: 'geojson',
    data: zonesToGeoJson(region) as unknown as GeoJSONSourceSpecification['data'],
  });
  // Grid zona disembunyikan secara default; hanya tampil lewat toggle debug/layer.
  map.addLayer({ ...zonesLayerSpec(), layout: { visibility: 'none' } } as never);
}
