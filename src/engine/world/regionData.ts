/**
 * regionData.ts — Validasi & perakitan RegionData dari berkas data wilayah (murni).
 */

import { REGION_METADATA } from '../balance';
import type { RegionId } from '../balance';
import type {
  Coord,
  RegionData,
  RegionMetaFile,
  RegionSourceEntry,
  SourceMetadata,
  SourcesMetadata,
  TerrainSample,
  ZoneData,
} from '../types';

/** 10 field wajib setiap sumber data. */
export const REQUIRED_SOURCE_FIELDS: ReadonlyArray<keyof SourceMetadata> = [
  'id',
  'nama',
  'versi',
  'url',
  'lisensi',
  'teksAtribusi',
  'cakupan',
  'formatAsli',
  'perubahan',
  'tanggalUnduh',
];

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

export function isCoord(value: unknown): value is Coord {
  if (!isRecord(value)) return false;
  const lng = value['lng'];
  const lat = value['lat'];
  return (
    typeof lng === 'number' &&
    typeof lat === 'number' &&
    Number.isFinite(lng) &&
    Number.isFinite(lat) &&
    lng >= -180 &&
    lng <= 180 &&
    lat >= -90 &&
    lat <= 90
  );
}

/** Daftar field wajib yang hilang/kosong pada satu entri sumber. */
export function missingSourceFields(source: unknown): string[] {
  if (!isRecord(source)) return [...REQUIRED_SOURCE_FIELDS];
  const missing: string[] = [];
  for (const field of REQUIRED_SOURCE_FIELDS) {
    const value = source[field];
    if (typeof value !== 'string' || value.trim().length === 0) {
      missing.push(field);
    }
  }
  return missing;
}

/** Validasi sources.json: minimal satu sumber & semua 10 field wajib terisi. */
export function validateSourcesMetadata(raw: unknown): { ok: true; value: SourcesMetadata } | { ok: false; errors: string[] } {
  const errors: string[] = [];
  if (!isRecord(raw)) return { ok: false, errors: ['sources.json bukan objek.'] };

  const regionId = raw['regionId'];
  const dataStatus = raw['dataStatus'];
  const sources = raw['sources'];

  if (typeof regionId !== 'string') errors.push('sources.json: regionId wajib ada.');
  if (dataStatus !== 'real' && dataStatus !== 'placeholder-until-build') {
    errors.push('sources.json: dataStatus tidak valid.');
  }
  if (!Array.isArray(sources) || sources.length === 0) {
    errors.push('sources.json: daftar sources kosong.');
    return { ok: false, errors };
  }

  const seenIds = new Set<string>();
  sources.forEach((entry, index) => {
    const missing = missingSourceFields(entry);
    if (missing.length > 0) {
      errors.push(`sources[${index}]: field lisensi tidak lengkap (${missing.join(', ')}).`);
      return;
    }
    const id = (entry as RegionSourceEntry).id;
    if (seenIds.has(id)) errors.push(`sources[${index}]: id ganda '${id}'.`);
    seenIds.add(id);
  });

  if (errors.length > 0) return { ok: false, errors };
  return { ok: true, value: raw as unknown as SourcesMetadata };
}

/** Validasi meta.json wilayah. */
export function validateRegionMeta(raw: unknown): { ok: true; value: RegionMetaFile } | { ok: false; errors: string[] } {
  const errors: string[] = [];
  if (!isRecord(raw)) return { ok: false, errors: ['meta.json bukan objek.'] };
  const bbox = raw['bbox'];
  const center = raw['center'];
  if (typeof raw['regionId'] !== 'string') errors.push('meta.json: regionId wajib ada.');
  if (typeof raw['dataVersion'] !== 'string') errors.push('meta.json: dataVersion wajib ada.');
  if (raw['dataStatus'] !== 'real' && raw['dataStatus'] !== 'placeholder-until-build') {
    errors.push('meta.json: dataStatus tidak valid.');
  }
  if (
    !Array.isArray(bbox) ||
    bbox.length !== 4 ||
    !bbox.every((n) => typeof n === 'number' && Number.isFinite(n))
  ) {
    errors.push('meta.json: bbox harus [minLng, minLat, maxLng, maxLat].');
  }
  if (!isCoord(center)) errors.push('meta.json: center tidak valid.');
  if (errors.length > 0) return { ok: false, errors };
  return { ok: true, value: raw as unknown as RegionMetaFile };
}

export function isZoneData(value: unknown): value is ZoneData {
  if (!isRecord(value)) return false;
  return (
    typeof value['id'] === 'string' &&
    isCoord(value['center']) &&
    Array.isArray(value['polygon']) &&
    value['polygon'].length >= 3 &&
    typeof value['population'] === 'number' &&
    typeof value['jobWeight'] === 'number' &&
    typeof value['schoolWeight'] === 'number' &&
    typeof value['retailWeight'] === 'number'
  );
}

export function isTerrainSample(value: unknown): value is TerrainSample {
  if (!isRecord(value)) return false;
  return isCoord(value['coord']) && typeof value['elevationM'] === 'number';
}

export interface RegionBundleInput {
  readonly meta: unknown;
  readonly zones: unknown;
  readonly terrain: unknown;
  readonly inheritance: unknown;
  readonly sources: unknown;
}

export type RegionBundleResult =
  | { readonly ok: true; readonly region: RegionData }
  | { readonly ok: false; readonly errors: ReadonlyArray<string> };

/** Rakit & validasi RegionData lengkap dari isi berkas wilayah. */
export function buildRegionData(input: RegionBundleInput): RegionBundleResult {
  const errors: string[] = [];
  const metaResult = validateRegionMeta(input.meta);
  if (!metaResult.ok) errors.push(...metaResult.errors);
  const sourcesResult = validateSourcesMetadata(input.sources);
  if (!sourcesResult.ok) errors.push(...sourcesResult.errors);

  if (!Array.isArray(input.zones)) {
    errors.push('zones.json harus berupa array.');
  } else if (!input.zones.every(isZoneData)) {
    errors.push('zones.json memuat entri zona yang tidak valid.');
  }

  if (!Array.isArray(input.terrain)) {
    errors.push('terrain.json harus berupa array.');
  } else if (!input.terrain.every(isTerrainSample)) {
    errors.push('terrain.json memuat sampel medan yang tidak valid.');
  }

  if (!Array.isArray(input.inheritance)) {
    errors.push('inheritance.json harus berupa array.');
  }

  if (errors.length > 0 || !metaResult.ok || !sourcesResult.ok) {
    return { ok: false, errors };
  }

  const meta = metaResult.value;
  const metadata = REGION_METADATA.find((region) => region.id === meta.regionId);
  if (!metadata) {
    return { ok: false, errors: [`Wilayah '${String(meta.regionId)}' tidak dikenal.`] };
  }

  const zones = (input.zones as ReadonlyArray<ZoneData>).map((zone) => ({
    ...zone,
    terrainClass: zone.terrainClass ?? 'flat',
    elevationM: zone.elevationM ?? 0,
  }));
  const terrain = (input.terrain as ReadonlyArray<TerrainSample>).map((sample) => ({
    ...sample,
    terrainClass: sample.terrainClass ?? 'flat',
  }));

  return {
    ok: true,
    region: {
      id: metadata.id as RegionId,
      metadata,
      zones,
      terrain,
      inheritance: input.inheritance as ReadonlyArray<unknown>,
      meta,
      sources: sourcesResult.value,
    },
  };
}
