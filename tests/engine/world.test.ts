import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  haversineKm,
  haversineMeters,
  projectLocalMeters,
  unprojectLocalMeters,
  bboxAreaKm2,
} from '../../src/engine/world/coords';
import {
  buildRegionData,
  missingSourceFields,
  validateSourcesMetadata,
  REQUIRED_SOURCE_FIELDS,
} from '../../src/engine/world/regionData';
import { classifyElevation, TERRAIN_ELEVATION_THRESHOLDS } from '../../src/engine/balance';
import type { Coord, RegionData } from '../../src/engine/types';

const R0_DIR = join(process.cwd(), 'public', 'data', 'regions', 'r0-jakarta');
const INDONESIA_BASE_PATH = join(process.cwd(), 'public', 'data', 'indonesia-base.geojson');

function readJson(name: string): unknown {
  return JSON.parse(readFileSync(join(R0_DIR, name), 'utf8')) as unknown;
}

const MONAS: Coord = { lng: 106.8272, lat: -6.1754 };
const BOGOR: Coord = { lng: 106.7972, lat: -6.5971 };

describe('Geodata & Koordinat (SYS-02)', () => {
  it('haversine akurat: Monas–Bogor ~40–48 km, jarak titik sendiri 0', () => {
    const km = haversineKm(MONAS, BOGOR);
    expect(km).toBeGreaterThan(40);
    expect(km).toBeLessThan(48);
    expect(haversineMeters(MONAS, BOGOR)).toBeCloseTo(km * 1000, 6);
    expect(haversineMeters(MONAS, MONAS)).toBe(0);
    // 1 derajat lintang ≈ 111,2 km.
    const oneDegree = haversineKm({ lng: 106.8, lat: 0 }, { lng: 106.8, lat: 1 });
    expect(oneDegree).toBeGreaterThan(111);
    expect(oneDegree).toBeLessThan(111.5);
  });

  it('proyeksi lokal bolak-balik konsisten', () => {
    const origin: Coord = { lng: 106.85, lat: -6.25 };
    const local = projectLocalMeters(origin, MONAS);
    const back = unprojectLocalMeters(origin, local);
    expect(back.lng).toBeCloseTo(MONAS.lng, 8);
    expect(back.lat).toBeCloseTo(MONAS.lat, 8);
    expect(Math.hypot(local.x, local.y)).toBeCloseTo(haversineMeters(origin, MONAS), -1);
  });

  it('kelas medan mengikuti TERRAIN_ELEVATION_THRESHOLDS [PROPOSED]', () => {
    expect(TERRAIN_ELEVATION_THRESHOLDS).toMatchObject({
      swampMaxM: 3,
      flatMaxM: 50,
      hillyMaxM: 300,
      mountainMinM: 300,
    });
    expect(classifyElevation(0)).toBe('swamp');
    expect(classifyElevation(3)).toBe('swamp');
    expect(classifyElevation(10)).toBe('flat');
    expect(classifyElevation(50)).toBe('flat');
    expect(classifyElevation(120)).toBe('hilly');
    expect(classifyElevation(300)).toBe('mountain');
    expect(classifyElevation(1200)).toBe('mountain');
  });

  it('zones.json R0 ≤ 1.200 zona, tiap zona grid ±500 m dengan data populasi realistis', () => {
    const zones = readJson('zones.json') as Array<{
      id: string;
      center: Coord;
      polygon: Coord[];
      population: number;
      jobWeight: number;
      schoolWeight: number;
      retailWeight: number;
      terrainClass: string;
      elevationM: number;
    }>;
    expect(Array.isArray(zones)).toBe(true);
    expect(zones.length).toBeGreaterThan(0);
    expect(zones.length).toBeLessThanOrEqual(1200);

    let totalPop = 0;
    const ids = new Set<string>();
    for (const zone of zones) {
      expect(ids.has(zone.id)).toBe(false);
      ids.add(zone.id);
      expect(zone.polygon.length).toBeGreaterThanOrEqual(4);
      expect(zone.population).toBeGreaterThan(0);
      totalPop += zone.population;
      // Ukuran sel ±500 m (0,0045° × 0,0049°).
      const lngs = zone.polygon.map((p) => p.lng);
      const lats = zone.polygon.map((p) => p.lat);
      const widthM = haversineMeters(
        { lng: Math.min(...lngs), lat: zone.center.lat },
        { lng: Math.max(...lngs), lat: zone.center.lat },
      );
      const heightM = haversineMeters(
        { lng: zone.center.lng, lat: Math.min(...lats) },
        { lng: zone.center.lng, lat: Math.max(...lats) },
      );
      expect(widthM).toBeGreaterThan(400);
      expect(widthM).toBeLessThan(650);
      expect(heightM).toBeGreaterThan(400);
      expect(heightM).toBeLessThan(650);
      expect(['swamp', 'flat', 'hilly', 'mountain']).toContain(zone.terrainClass);
    }
    // Populasi total Jabodetabek ~35 juta (skala data placeholder).
    expect(totalPop).toBeGreaterThan(30_000_000);
    expect(totalPop).toBeLessThan(40_000_000);
  });

  it('sources.json memuat seluruh 10 field wajib dan ditandai placeholder', () => {
    const raw = readJson('sources.json') as { dataStatus: string; sources: Array<Record<string, unknown>> };
    expect(REQUIRED_SOURCE_FIELDS).toHaveLength(10);
    const result = validateSourcesMetadata(raw);
    expect(result.ok).toBe(true);
    expect(raw.dataStatus).toBe('placeholder-until-build');
    expect(raw.sources.length).toBeGreaterThanOrEqual(4);
    for (const source of raw.sources) {
      expect(missingSourceFields(source)).toEqual([]);
      for (const field of REQUIRED_SOURCE_FIELDS) {
        expect(typeof source[field]).toBe('string');
        expect((source[field] as string).trim().length).toBeGreaterThan(0);
      }
    }
    // Atribusi wajib untuk data nyata harus tersedia sebagai referensi.
    const licenses = raw.sources.map((s) => String(s['lisensi']));
    expect(licenses.some((l) => l.includes('ODbL'))).toBe(true);
    expect(licenses.some((l) => l.includes('CC BY 4.0'))).toBe(true);
    expect(licenses.some((l) => l.includes('Copernicus DEM'))).toBe(true);
    expect(licenses.some((l) => l.includes('CC0'))).toBe(true);
    // Sumber aktif adalah placeholder sintetis, bukan klaim OSM nyata.
    const active = raw.sources.filter((s) => s['peran'] === 'aktif');
    expect(active).toHaveLength(1);
    expect(String(active[0]?.id)).toContain('placeholder');
    expect(String(active[0]?.teksAtribusi)).toContain('bukan data');
  });

  it('validateSourcesMetadata menolak sumber dengan field lisensi tidak lengkap', () => {
    const bad = validateSourcesMetadata({
      regionId: 'R0',
      dataStatus: 'real',
      sources: [{ id: 'osm', nama: 'OSM', lisensi: 'ODbL 1.0' }],
    });
    expect(bad.ok).toBe(false);
    if (!bad.ok) {
      expect(bad.errors.length).toBeGreaterThan(0);
      expect(bad.errors.join(' ')).toContain('tidak lengkap');
    }
  });

  it('berkas R0 merakit RegionData lengkap (meta, terrain, inheritance, baseMap)', () => {
    const built = buildRegionData({
      meta: readJson('meta.json'),
      zones: readJson('zones.json'),
      terrain: readJson('terrain.json'),
      inheritance: readJson('inheritance.json'),
      sources: readJson('sources.json'),
    });
    expect(built.ok).toBe(true);
    if (built.ok) {
      const region: RegionData = built.region;
      expect(region.id).toBe('R0');
      expect(region.metadata.nama).toBe('Jabodetabek');
      expect(region.meta.dataStatus).toBe('placeholder-until-build');
      expect(region.meta.dataVersion).toBe('0.1.0-placeholder');
      expect(region.meta.baseMap).toBe('base.geojson');
      expect(region.inheritance).toEqual([]);
      expect(region.terrain.length).toBeGreaterThan(500);
      expect(region.zones.length).toBeLessThanOrEqual(1200);
      expect(region.zones[0]?.center.lng).toBeGreaterThan(106.5);
      expect(region.zones[0]?.center.lng).toBeLessThan(107.2);
      expect(region.meta.center).toEqual({ lng: 106.85, lat: -6.25 });
      expect(bboxAreaKm2(region.meta.bbox)).toBeGreaterThan(4000);
    }
  });

  it('base.geojson memuat seluruh layer wajib dan roadClass yang sah', () => {
    const base = readJson('base.geojson') as {
      type: string;
      features: Array<{ properties: { layer: string; roadClass?: string }; geometry: { type: string } }>;
    };
    expect(base.type).toBe('FeatureCollection');
    const layers = new Set(base.features.map((f) => f.properties.layer));
    for (const layer of ['land', 'water', 'green', 'urban', 'roads', 'admin', 'rail_existing']) {
      expect(layers.has(layer)).toBe(true);
    }
    const roadClasses = new Set(
      base.features.filter((f) => f.properties.layer === 'roads').map((f) => f.properties.roadClass),
    );
    for (const roadClass of ['motorway', 'trunk', 'primary', 'secondary', 'local']) {
      expect(roadClasses.has(roadClass)).toBe(true);
    }
    // Rel eksisting hanya referensi visual.
    const rails = base.features.filter((f) => f.properties.layer === 'rail_existing');
    expect(rails.length).toBeGreaterThan(0);
  });

  it('indonesia-base mencakup rentang kepulauan Indonesia (R0–R12)', () => {
    const base = JSON.parse(readFileSync(INDONESIA_BASE_PATH, 'utf8')) as {
      type: string;
      features: Array<{ properties: { layer?: string; regionId?: string; locked?: number }; geometry: { type: string; coordinates: unknown } }>;
    };
    expect(base.type).toBe('FeatureCollection');
    let minLng = 180;
    let maxLng = -180;
    let minLat = 90;
    let maxLat = -90;
    function walk(coords: unknown): void {
      if (typeof coords === 'number') return;
      if (Array.isArray(coords) && coords.length === 2 && typeof coords[0] === 'number' && typeof coords[1] === 'number') {
        const [lng, lat] = coords as [number, number];
        minLng = Math.min(minLng, lng);
        maxLng = Math.max(maxLng, lng);
        minLat = Math.min(minLat, lat);
        maxLat = Math.max(maxLat, lat);
        return;
      }
      if (Array.isArray(coords)) {
        for (const item of coords) walk(item);
      }
    }
    for (const feature of base.features) walk(feature.geometry.coordinates);
    // Rentang kepulauan Indonesia: ~95°BT s.d. ~141°BT, ~11°LS s.d. ~6°LU.
    expect(minLng).toBeLessThan(96);
    expect(maxLng).toBeGreaterThan(140);
    expect(minLat).toBeLessThan(-10);
    expect(maxLat).toBeGreaterThan(5);
    const regionIds = new Set(
      base.features
        .filter((f) => f.properties.layer === 'region')
        .map((f) => f.properties.regionId)
        .filter((v): v is string => typeof v === 'string'),
    );
    for (let i = 0; i <= 12; i += 1) {
      expect(regionIds.has(`R${i}`)).toBe(true);
    }
    // Wilayah terkunci R1–R12 diberi penanda locked=1.
    const locked = base.features.filter((f) => f.properties.layer === 'region' && f.properties.locked === 1);
    expect(locked.length).toBe(12);
  });
});
