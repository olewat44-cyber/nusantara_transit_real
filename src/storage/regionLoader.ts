/**
 * regionLoader.ts — Memuat dataset wilayah dari /data/regions/<id>/ (lokal, tanpa tile server publik).
 *
 * Berkas: meta.json, zones.json, terrain.json, inheritance.json, sources.json,
 * serta peta dasar base.geojson ATAU base.pmtiles (ditentukan meta.baseMap).
 */

import { STARTING_REGION_ID } from '../engine/balance';
import type { RegionId } from '../engine/balance';
import { getRegionDataPath, getRegionMetadata } from '../engine/regions';
import { buildRegionData } from '../engine/world/regionData';
import type { Coord, RegionData, RegionGeoData } from '../engine/types';

export interface BaseMapSource {
  readonly kind: 'geojson' | 'pmtiles';
  /** URL publik relatif terhadap root situs (mis. /data/regions/r0-jakarta/base.geojson). */
  readonly url: string;
}

export interface LoadedRegion {
  readonly region: RegionData;
  readonly baseMap: BaseMapSource;
}

export class RegionLoadError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'RegionLoadError';
  }
}

async function fetchJson(url: string): Promise<unknown> {
  let response: Response;
  try {
    response = await fetch(url, { cache: 'no-cache' });
  } catch {
    throw new RegionLoadError(`Tidak dapat menghubungi ${url}.`);
  }
  if (!response.ok) {
    throw new RegionLoadError(`Gagal memuat ${url} (HTTP ${response.status}).`);
  }
  try {
    return (await response.json()) as unknown;
  } catch {
    throw new RegionLoadError(`Berkas ${url} bukan JSON yang valid.`);
  }
}

function resolveBaseMap(basePath: string, baseMapFile: unknown): BaseMapSource {
  const fileName = typeof baseMapFile === 'string' && baseMapFile.length > 0 ? baseMapFile : 'base.geojson';
  if (fileName.endsWith('.pmtiles')) {
    return { kind: 'pmtiles', url: `${basePath}/${fileName}` };
  }
  return { kind: 'geojson', url: `${basePath}/${fileName}` };
}

function isCoordPair(value: unknown): value is readonly [number, number] {
  return (
    Array.isArray(value) &&
    value.length >= 2 &&
    typeof value[0] === 'number' &&
    typeof value[1] === 'number' &&
    Number.isFinite(value[0]) &&
    Number.isFinite(value[1])
  );
}

function outerRingsOf(geometry: unknown): ReadonlyArray<ReadonlyArray<Coord>> {
  if (typeof geometry !== 'object' || geometry === null) return [];
  const record = geometry as { type?: unknown; coordinates?: unknown };
  const rings: Array<ReadonlyArray<Coord>> = [];
  const pushRing = (rawRing: unknown): void => {
    if (!Array.isArray(rawRing)) return;
    const ring: Coord[] = [];
    for (const point of rawRing) {
      if (isCoordPair(point)) ring.push({ lng: point[0], lat: point[1] });
    }
    if (ring.length >= 3) rings.push(ring);
  };
  if (record.type === 'Polygon' && Array.isArray(record.coordinates)) {
    pushRing(record.coordinates[0]);
  } else if (record.type === 'MultiPolygon' && Array.isArray(record.coordinates)) {
    for (const polygon of record.coordinates) {
      if (Array.isArray(polygon)) pushRing(polygon[0]);
    }
  }
  return rings;
}

/**
 * Ekstrak cincin luar poligon daratan/perairan/kawasan padat dari peta dasar GeoJSON lokal.
 * Hanya fitur dengan `properties.layer` ∈ land/water/urban yang dipakai; urban → dense.
 */
export function extractRegionGeo(raw: unknown): RegionGeoData | undefined {
  if (typeof raw !== 'object' || raw === null) return undefined;
  const features = (raw as { features?: unknown }).features;
  if (!Array.isArray(features)) return undefined;
  const land: Array<ReadonlyArray<Coord>> = [];
  const water: Array<ReadonlyArray<Coord>> = [];
  const dense: Array<ReadonlyArray<Coord>> = [];
  for (const feature of features) {
    if (typeof feature !== 'object' || feature === null) continue;
    const record = feature as { properties?: unknown; geometry?: unknown };
    const props = record.properties;
    if (typeof props !== 'object' || props === null) continue;
    const layer = (props as { layer?: unknown }).layer;
    const rings = outerRingsOf(record.geometry);
    if (rings.length === 0) continue;
    if (layer === 'land') land.push(...rings);
    else if (layer === 'water') water.push(...rings);
    else if (layer === 'urban') dense.push(...rings);
  }
  if (land.length === 0 && water.length === 0 && dense.length === 0) return undefined;
  return { land, water, dense };
}

async function loadRegionGeo(url: string): Promise<RegionGeoData | undefined> {
  try {
    const response = await fetch(url, { cache: 'no-cache' });
    if (!response.ok) return undefined;
    const raw = (await response.json()) as unknown;
    return extractRegionGeo(raw);
  } catch {
    // Peta dasar gagal dimuat untuk ekstraksi geometri: wilayah tetap dimuat tanpa geo.
    return undefined;
  }
}

/** Muat & validasi seluruh dataset wilayah. Melempar RegionLoadError bila gagal. */
export async function loadRegion(regionId: RegionId = STARTING_REGION_ID): Promise<LoadedRegion> {
  if (!getRegionMetadata(regionId)) {
    throw new RegionLoadError(`Wilayah '${regionId}' tidak dikenal.`);
  }
  const basePath = getRegionDataPath(regionId);
  const [meta, zones, terrain, inheritance, sources] = await Promise.all([
    fetchJson(`${basePath}/meta.json`),
    fetchJson(`${basePath}/zones.json`),
    fetchJson(`${basePath}/terrain.json`),
    fetchJson(`${basePath}/inheritance.json`),
    fetchJson(`${basePath}/sources.json`),
  ]);

  const built = buildRegionData({ meta, zones, terrain, inheritance, sources });
  if (!built.ok) {
    throw new RegionLoadError(`Dataset wilayah ${regionId} tidak valid: ${built.errors.join(' ')}`);
  }

  const baseMap = resolveBaseMap(basePath, built.region.meta.baseMap);
  const geo = baseMap.kind === 'geojson' ? await loadRegionGeo(baseMap.url) : undefined;
  const region: RegionData = geo ? { ...built.region, geo } : built.region;

  return { region, baseMap };
}

/** URL PMTiles absolut untuk protokol pmtiles MapLibre. */
export function toPmtilesUrl(url: string): string {
  const absolute = new URL(url, window.location.href).href;
  return `pmtiles://${absolute}`;
}
