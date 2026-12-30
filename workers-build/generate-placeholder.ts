/**
 * generate-placeholder.ts — Generator data placeholder wilayah R0 (Jabodetabek).
 *
 * Jalankan: npm run data:placeholder   (node workers-build/generate-placeholder.ts)
 *
 * Menghasilkan data SINTETIS (bukan data OSM/nyata) yang diberi tanda
 * dataStatus: 'placeholder-until-build' di meta.json dan sources.json:
 *   public/data/regions/r0-jakarta/{base.geojson,zones.json,terrain.json,inheritance.json,meta.json,sources.json}
 *
 * Deterministik: memakai PRNG ber-seed tetap; tidak ada ketergantungan eksternal.
 */

import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

// ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
// Konstanta wilayah
// ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━

const REGION_ID = 'R0';
const FOLDER = 'r0-jakarta';
const DATA_VERSION = '0.1.0-placeholder';
const DATA_STATUS = 'placeholder-until-build';
const GENERATED_DATE = '2026-12-20';
const SEED = 0x4e545230;
const BBOX: [number, number, number, number] = [106.55, -6.7, 107.15, -5.95];
const CENTER = { lng: 106.85, lat: -6.25 };
const MAX_ZONES = 1200;
const ZONE_LAT_STEP = 0.0045; // ±500 m
const ZONE_LNG_STEP = 0.0049; // ±506 m pada lintang 6,25° LS
const TERRAIN_STEP = 0.015;
const SWAMP_MAX_M = 3;
const FLAT_MAX_M = 50;
const HILLY_MAX_M = 300;

const OUT_DIR = join(dirname(fileURLToPath(import.meta.url)), '..', 'public', 'data', 'regions', FOLDER);

type LngLat = [number, number];
type Geom =
  | { type: 'Polygon'; coordinates: LngLat[][] }
  | { type: 'LineString'; coordinates: LngLat[] };

interface Feature {
  type: 'Feature';
  properties: Record<string, string | number>;
  geometry: Geom;
}

// ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
// PRNG lokal deterministik (mulberry32)
// ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━

function makeRng(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const rng = makeRng(SEED);

function round5(value: number): number {
  return Math.round(value * 100000) / 100000;
}

function round1(value: number): number {
  return Math.round(value * 10) / 10;
}

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

// ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
// Geografi indikatif: garis pantai, elevasi, pusat kota
// ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━

/** Garis pantai indikatif (barat → timur). Daratan di selatan, laut di utara. */
const COASTLINE: LngLat[] = [
  [106.55, -6.07],
  [106.62, -6.085],
  [106.7, -6.1],
  [106.76, -6.105],
  [106.805, -6.115],
  [106.845, -6.108],
  [106.88, -6.112],
  [106.93, -6.104],
  [106.975, -6.078],
  [107.02, -6.04],
  [107.075, -6.012],
  [107.12, -5.998],
  [107.15, -5.995],
];

function coastLatAt(lng: number): number {
  if (lng <= COASTLINE[0][0]) return COASTLINE[0][1];
  for (let i = 1; i < COASTLINE.length; i += 1) {
    const prev = COASTLINE[i - 1];
    const curr = COASTLINE[i];
    if (lng <= curr[0]) {
      const t = (lng - prev[0]) / (curr[0] - prev[0]);
      return prev[1] + (curr[1] - prev[1]) * t;
    }
  }
  return COASTLINE[COASTLINE.length - 1][1];
}

function isLand(lng: number, lat: number): boolean {
  return lat < coastLatAt(lng) - 0.002;
}

/** Elevasi indikatif (meter): dataran rendah pesisir, naik ke selatan (Bogor). */
function elevationAt(lng: number, lat: number): number {
  const south = clamp((-6.08 - lat) / 0.55, 0, 1); // 0 di pesisir, 1 di selatan Bogor
  // Elevasi halus & monoton ke selatan: pesisir 1–5 m, dataran Jakarta 5–35 m,
  // Depok/Cibinong 40–100 m, Bogor 180–280 m, lereng tinggi hanya jauh di selatan.
  const coastal = 2 + south * 3;
  const hills = Math.pow(south, 2.4) * 360;
  const elev = coastal + hills;
  return round1(Math.max(0.5, elev));
}

function terrainClassAt(elevationM: number): string {
  if (elevationM <= SWAMP_MAX_M) return 'swamp';
  if (elevationM <= FLAT_MAX_M) return 'flat';
  if (elevationM < HILLY_MAX_M) return 'hilly';
  return 'mountain';
}

interface CityCenter {
  name: string;
  lng: number;
  lat: number;
  /** Kekuatan tarikan populasi relatif. */
  strength: number;
  /** Radius pengaruh (derajat). */
  radius: number;
}

const CITY_CENTERS: CityCenter[] = [
  { name: 'Jakarta Pusat', lng: 106.845, lat: -6.185, strength: 1.0, radius: 0.16 },
  { name: 'Jakarta Selatan', lng: 106.81, lat: -6.26, strength: 0.9, radius: 0.14 },
  { name: 'Jakarta Barat', lng: 106.75, lat: -6.17, strength: 0.85, radius: 0.13 },
  { name: 'Jakarta Timur', lng: 106.92, lat: -6.22, strength: 0.8, radius: 0.14 },
  { name: 'Jakarta Utara', lng: 106.88, lat: -6.13, strength: 0.7, radius: 0.1 },
  { name: 'Bekasi', lng: 107.0, lat: -6.24, strength: 0.75, radius: 0.16 },
  { name: 'Depok', lng: 106.83, lat: -6.4, strength: 0.65, radius: 0.12 },
  { name: 'Tangerang', lng: 106.63, lat: -6.18, strength: 0.7, radius: 0.14 },
  { name: 'Tangerang Selatan', lng: 106.7, lat: -6.32, strength: 0.6, radius: 0.11 },
  { name: 'Bogor', lng: 106.8, lat: -6.57, strength: 0.6, radius: 0.16 },
];

function cityInfluence(lng: number, lat: number): { density: number; primary: CityCenter } {
  let density = 0.02;
  let primary = CITY_CENTERS[0];
  let best = -1;
  for (const city of CITY_CENTERS) {
    const distance = Math.hypot(lng - city.lng, lat - city.lat);
    const value = city.strength * Math.exp(-(distance * distance) / (2 * city.radius * city.radius));
    density += value;
    if (value > best) {
      best = value;
      primary = city;
    }
  }
  return { density, primary };
}

// ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
// Layer peta dasar
// ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━

function feature(layer: string, geom: Geom, properties: Record<string, string | number> = {}): Feature {
  return { type: 'Feature', properties: { layer, ...properties }, geometry: geom };
}

function rectPolygon(minLng: number, minLat: number, maxLng: number, maxLat: number): LngLat[] {
  return [
    [minLng, minLat],
    [maxLng, minLat],
    [maxLng, maxLat],
    [minLng, maxLat],
    [minLng, minLat],
  ];
}

function lineThrough(points: LngLat[], offsetLng: number, offsetLat: number, segments: number): LngLat[] {
  const result: LngLat[] = [];
  for (let i = 0; i < points.length - 1; i += 1) {
    const a = points[i];
    const b = points[i + 1];
    for (let s = 0; s < segments; s += 1) {
      const t = s / segments;
      const wobble = Math.sin((i * 7 + s) * 1.7) * 0.0015;
      result.push([
        round5(a[0] + (b[0] - a[0]) * t + offsetLng * t + wobble),
        round5(a[1] + (b[1] - a[1]) * t + offsetLat * t + wobble),
      ]);
    }
  }
  const last = points[points.length - 1];
  result.push([round5(last[0] + offsetLng), round5(last[1] + offsetLat)]);
  return result;
}

function buildBaseFeatures(): Feature[] {
  const features: Feature[] = [];

  // ── Air: Laut Jawa & Teluk Jakarta ──
  const waterRing: LngLat[] = [...COASTLINE.map((p) => [p[0], p[1]] as LngLat), [107.15, -5.95], [106.55, -5.95], [106.55, COASTLINE[0][1]]];
  features.push(feature('water', { type: 'Polygon', coordinates: [waterRing] }, { name: 'Laut Jawa / Teluk Jakarta' }));

  // ── Daratan Jabodetabek ──
  const landRing: LngLat[] = [...COASTLINE.map((p) => [p[0], p[1]] as LngLat), [107.15, -6.7], [106.55, -6.7], [106.55, COASTLINE[0][1]]];
  features.push(feature('land', { type: 'Polygon', coordinates: [landRing] }, { name: 'Daratan Jabodetabek' }));

  // ── Kawasan hijau (indikatif) ──
  const greenAreas: Array<{ name: string; ring: LngLat[] }> = [
    { name: 'Kawasan Hijau Selatan (Bogor–Puncak)', ring: rectPolygon(106.72, -6.7, 106.95, -6.52) },
    { name: 'Hutan Kota Srengseng', ring: rectPolygon(106.735, -6.215, 106.76, -6.195) },
    { name: 'Taman Monas', ring: rectPolygon(106.822, -6.182, 106.833, -6.17) },
    { name: 'GBK Senayan', ring: rectPolygon(106.795, -6.225, 106.81, -6.205) },
    { name: 'Taman Mini', ring: rectPolygon(106.885, -6.305, 106.905, -6.285) },
    { name: 'RTH Bekasi Utara', ring: rectPolygon(106.975, -6.19, 107.0, -6.17) },
  ];
  for (const area of greenAreas) {
    features.push(feature('green', { type: 'Polygon', coordinates: [area.ring] }, { name: area.name }));
  }

  // ── Kawasan perkotaan padat (indikatif) ──
  const urbanAreas: Array<{ name: string; ring: LngLat[] }> = [
    { name: 'Jakarta Pusat–Selatan', ring: rectPolygon(106.79, -6.28, 106.88, -6.16) },
    { name: 'Jakarta Utara–Timur', ring: rectPolygon(106.88, -6.2, 106.98, -6.1) },
    { name: 'Jakarta Barat', ring: rectPolygon(106.7, -6.22, 106.79, -6.13) },
    { name: 'Tangerang', ring: rectPolygon(106.58, -6.24, 106.69, -6.13) },
    { name: 'Tangerang Selatan–Depok', ring: rectPolygon(106.66, -6.42, 106.86, -6.28) },
    { name: 'Bekasi', ring: rectPolygon(106.94, -6.32, 107.08, -6.16) },
    { name: 'Bogor', ring: rectPolygon(106.75, -6.62, 106.86, -6.51) },
  ];
  for (const area of urbanAreas) {
    features.push(feature('urban', { type: 'Polygon', coordinates: [area.ring] }, { name: area.name }));
  }

  // ── Jalan raya skematik ──
  const motorways: Array<{ name: string; points: LngLat[] }> = [
    { name: 'Tol Jakarta–Cikampek', points: [[106.88, -6.16], [106.97, -6.22], [107.06, -6.26], [107.15, -6.3]] },
    { name: 'Tol Jakarta–Merak', points: [[106.78, -6.16], [106.68, -6.15], [106.6, -6.13], [106.55, -6.14]] },
    { name: 'Tol Jagorawi', points: [[106.87, -6.24], [106.86, -6.36], [106.82, -6.5], [106.8, -6.6]] },
    { name: 'Tol Jakarta–Serpong', points: [[106.77, -6.21], [106.72, -6.29], [106.66, -6.35]] },
    { name: 'JORR', points: [[106.7, -6.2], [106.74, -6.29], [106.86, -6.32], [106.96, -6.27], [107.0, -6.18]] },
    { name: 'Tol Dalam Kota', points: [[106.81, -6.15], [106.86, -6.19], [106.9, -6.22]] },
  ];
  for (const road of motorways) {
    features.push(feature('roads', { type: 'LineString', coordinates: lineThrough(road.points, 0, 0, 3) }, { roadClass: 'motorway', name: road.name }));
  }

  const trunks: Array<{ name: string; points: LngLat[] }> = [
    { name: 'Jl. Sudirman–Thamrin', points: [[106.82, -6.21], [106.825, -6.19], [106.83, -6.17]] },
    { name: 'Jl. Gatot Subroto', points: [[106.8, -6.23], [106.86, -6.235], [106.91, -6.24]] },
    { name: 'Jl. Tol Cikampek Raya', points: [[106.96, -6.25], [107.04, -6.27], [107.1, -6.3]] },
    { name: 'Jl. Raya Bogor', points: [[106.86, -6.3], [106.85, -6.42], [106.82, -6.55]] },
    { name: 'Jl. Daan Mogot', points: [[106.72, -6.17], [106.65, -6.16], [106.58, -6.14]] },
    { name: 'Jl. Raya Bekasi', points: [[106.9, -6.2], [106.97, -6.22], [107.05, -6.24]] },
    { name: 'Jl. TB Simatupang', points: [[106.78, -6.29], [106.85, -6.3], [106.9, -6.28]] },
    { name: 'Jl. Margonda', points: [[106.83, -6.36], [106.83, -6.42], [106.82, -6.48]] },
  ];
  for (const road of trunks) {
    features.push(feature('roads', { type: 'LineString', coordinates: lineThrough(road.points, 0, 0, 3) }, { roadClass: 'trunk', name: road.name }));
  }

  // Arteri, sekunder, lokal: grid skematik deterministik.
  const roadClasses: Array<{ cls: string; count: number; span: number; thicknessSeed: number }> = [
    { cls: 'primary', count: 10, span: 0.5, thicknessSeed: 11 },
    { cls: 'secondary', count: 14, span: 0.45, thicknessSeed: 23 },
    { cls: 'local', count: 26, span: 0.3, thicknessSeed: 37 },
  ];
  for (const group of roadClasses) {
    for (let i = 0; i < group.count; i += 1) {
      const horizontal = (i + group.thicknessSeed) % 2 === 0;
      const baseLng = BBOX[0] + 0.05 + rng() * (BBOX[2] - BBOX[0] - 0.1);
      const baseLat = BBOX[1] + 0.35 + rng() * 0.3;
      const length = group.span * (0.5 + rng() * 0.6);
      const points: LngLat[] = horizontal
        ? [
            [round5(baseLng - length / 2), round5(baseLat)],
            [round5(baseLng - length / 4), round5(baseLat + (rng() - 0.5) * 0.01)],
            [round5(baseLng + length / 4), round5(baseLat + (rng() - 0.5) * 0.01)],
            [round5(baseLng + length / 2), round5(baseLat + (rng() - 0.5) * 0.008)],
          ]
        : [
            [round5(baseLng), round5(baseLat - length / 2)],
            [round5(baseLng + (rng() - 0.5) * 0.01), round5(baseLat - length / 4)],
            [round5(baseLng + (rng() - 0.5) * 0.01), round5(baseLat + length / 4)],
            [round5(baseLng + (rng() - 0.5) * 0.008), round5(baseLat + length / 2)],
          ];
      features.push(
        feature('roads', { type: 'LineString', coordinates: points }, { roadClass: group.cls, name: `Jalan ${group.cls} ${i + 1}` }),
      );
    }
  }

  // ── Batas administrasi (provinsi & kota/kabupaten, indikatif) ──
  features.push(
    feature('admin', { type: 'LineString', coordinates: [[106.735, -6.13], [106.745, -6.26], [106.76, -6.4], [106.78, -6.6], [106.79, -6.7]] }, { adminLevel: 'province', name: 'DKI Jakarta – Banten' }),
  );
  features.push(
    feature('admin', { type: 'LineString', coordinates: [[106.95, -6.1], [106.945, -6.24], [106.94, -6.4], [106.95, -6.6], [106.96, -6.7]] }, { adminLevel: 'province', name: 'DKI Jakarta – Jawa Barat' }),
  );
  const cityBoundaries: Array<{ name: string; ring: LngLat[] }> = [
    { name: 'DKI Jakarta', ring: rectPolygon(106.74, -6.32, 106.95, -6.1) },
    { name: 'Kota Bekasi', ring: rectPolygon(106.95, -6.3, 107.06, -6.15) },
    { name: 'Kota Depok', ring: rectPolygon(106.78, -6.45, 106.9, -6.34) },
    { name: 'Kota Tangerang', ring: rectPolygon(106.59, -6.22, 106.73, -6.12) },
    { name: 'Kota Tangerang Selatan', ring: rectPolygon(106.64, -6.37, 106.77, -6.25) },
    { name: 'Kota Bogor', ring: rectPolygon(106.76, -6.63, 106.86, -6.52) },
  ];
  for (const city of cityBoundaries) {
    features.push(
      feature('admin', { type: 'LineString', coordinates: [...city.ring] }, { adminLevel: 'city', name: city.name }),
    );
  }

  // ── Rel eksisting (REFERENSI VISUAL SAJA, bukan milik pemain) ──
  const railLines: Array<{ name: string; points: LngLat[] }> = [
    { name: 'Lin Bogor (Jakarta Kota–Manggarai–Depok–Bogor)', points: [[106.83, -6.14], [106.85, -6.21], [106.84, -6.32], [106.83, -6.44], [106.8, -6.58]] },
    { name: 'Lin Bekasi/Cikarang', points: [[106.83, -6.14], [106.9, -6.2], [106.98, -6.24], [107.1, -6.28]] },
    { name: 'Lin Rangkasbitung (Tanah Abang–Serpong)', points: [[106.81, -6.19], [106.75, -6.24], [106.67, -6.32], [106.6, -6.42]] },
    { name: 'Lin Tangerang', points: [[106.79, -6.17], [106.72, -6.18], [106.64, -6.17]] },
    { name: 'Lin Tanjung Priok', points: [[106.83, -6.14], [106.88, -6.11], [106.9, -6.1]] },
  ];
  for (const rail of railLines) {
    features.push(
      feature('rail_existing', { type: 'LineString', coordinates: lineThrough(rail.points, 0, 0, 4) }, { name: rail.name, status: 'reference-only' }),
    );
  }

  return features;
}

// ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
// Zona grid ±500 m (≤ 1.200)
// ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━

interface ZoneCandidate {
  id: string;
  center: { lng: number; lat: number };
  polygon: Array<{ lng: number; lat: number }>;
  population: number;
  jobWeight: number;
  schoolWeight: number;
  retailWeight: number;
  terrainClass: string;
  elevationM: number;
  score: number;
}

function buildZones(): { zones: ZoneCandidate[]; totalPopulation: number } {
  const candidates: ZoneCandidate[] = [];
  const minLng = BBOX[0];
  const maxLng = BBOX[2];
  const minLat = BBOX[1];
  const maxLat = BBOX[3];
  const cols = Math.floor((maxLng - minLng) / ZONE_LNG_STEP);
  const rows = Math.floor((maxLat - minLat) / ZONE_LAT_STEP);
  let seq = 0;

  for (let row = 0; row < rows; row += 1) {
    for (let col = 0; col < cols; col += 1) {
      const lng0 = minLng + col * ZONE_LNG_STEP;
      const lat0 = minLat + row * ZONE_LAT_STEP;
      const lng1 = lng0 + ZONE_LNG_STEP;
      const lat1 = lat0 + ZONE_LAT_STEP;
      const centerLng = (lng0 + lng1) / 2;
      const centerLat = (lat0 + lat1) / 2;
      if (!isLand(centerLng, centerLat)) continue;

      const influence = cityInfluence(centerLng, centerLat);
      // Ambil zona yang cukup dekat pusat kota (skor tinggi) agar total ≤ 1.200.
      const score = influence.density * (0.75 + rng() * 0.5);
      if (score < 0.055) continue;

      const elevationM = elevationAt(centerLng, centerLat);
      const terrainClass = terrainClassAt(elevationM);
      const basePop = 9000 + score * 52000;
      const population = Math.round(basePop * (0.75 + rng() * 0.5));
      const jobShare = 0.32 + rng() * 0.18;
      const schoolShare = 0.12 + rng() * 0.08;
      const retailShare = 0.1 + rng() * 0.1;

      seq += 1;
      candidates.push({
        id: `R0-Z${String(seq).padStart(4, '0')}`,
        center: { lng: round5(centerLng), lat: round5(centerLat) },
        polygon: [
          { lng: round5(lng0), lat: round5(lat0) },
          { lng: round5(lng1), lat: round5(lat0) },
          { lng: round5(lng1), lat: round5(lat1) },
          { lng: round5(lng0), lat: round5(lat1) },
          { lng: round5(lng0), lat: round5(lat0) },
        ],
        population,
        jobWeight: Math.round(population * jobShare),
        schoolWeight: Math.round(population * schoolShare),
        retailWeight: Math.round(population * retailShare),
        terrainClass,
        elevationM,
        score,
      });
    }
  }

  candidates.sort((a, b) => b.score - a.score || a.id.localeCompare(b.id));
  const selected = candidates.slice(0, MAX_ZONES);
  selected.sort((a, b) => a.id.localeCompare(b.id));

  // Skala populasi agar total mendekati 32 juta jiwa (GDD §15.2 & BAL §10).
  const rawTotal = selected.reduce((sum, zone) => sum + zone.population, 0);
  const targetTotal = 32_000_000;
  const scale = rawTotal > 0 ? targetTotal / rawTotal : 1;
  for (const zone of selected) {
    zone.population = Math.round(zone.population * scale);
    zone.jobWeight = Math.round(zone.jobWeight * scale);
    zone.schoolWeight = Math.round(zone.schoolWeight * scale);
    zone.retailWeight = Math.round(zone.retailWeight * scale);
  }
  const totalPopulation = selected.reduce((sum, zone) => sum + zone.population, 0);

  return {
    zones: selected.map(({ score: _score, ...zone }) => zone),
    totalPopulation,
  };
}

// ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
// Sampel medan
// ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━

function buildTerrain(): Array<{ coord: { lng: number; lat: number }; elevationM: number; terrainClass: string }> {
  const samples: Array<{ coord: { lng: number; lat: number }; elevationM: number; terrainClass: string }> = [];
  for (let lat = BBOX[1]; lat <= BBOX[3] + 1e-9; lat += TERRAIN_STEP) {
    for (let lng = BBOX[0]; lng <= BBOX[2] + 1e-9; lng += TERRAIN_STEP) {
      const elevationM = elevationAt(lng, lat);
      samples.push({
        coord: { lng: round5(lng), lat: round5(lat) },
        elevationM,
        terrainClass: terrainClassAt(elevationM),
      });
    }
  }
  return samples;
}

// ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
// Sumber data (10 field wajib per entri)
// ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━

const PLACEHOLDER_SOURCE = {
  id: 'placeholder-r0-synthetic',
  nama: 'Data placeholder sintetis Jabodetabek (generate-placeholder.ts)',
  versi: DATA_VERSION,
  url: 'https://localhost/data/regions/r0-jakarta/',
  lisensi: 'Sintetis — bukan data geografis nyata; hanya untuk pengujian lokal',
  teksAtribusi: 'PETA PLACEHOLDER SINTETIS — bukan data OSM/GHS-POP/DEM nyata',
  cakupan: 'Jabodetabek (R0): DKI Jakarta, Bekasi, Depok, Tangerang, Tangerang Selatan, Bogor',
  formatAsli: 'GeoJSON + JSON (dihasilkan prosedural)',
  perubahan: 'Dibuat oleh workers-build/generate-placeholder.ts; deterministik seed 0x4e545230',
  tanggalUnduh: GENERATED_DATE,
  peran: 'aktif',
  catatan:
    'Build ini TIDAK memuat data OSM, GHS-POP, atau DEM. Atribusi di bawah berlaku untuk build data nyata (npm run data:prepare).',
};

/** Atribusi wajib untuk build data nyata (belum aktif pada build placeholder). */
const REFERENCE_SOURCES = [
  {
    id: 'osm-geofabrik',
    nama: 'OpenStreetMap (ekstrak Geofabrik Indonesia)',
    versi: 'snapshot lokal saat unduh',
    url: 'https://download.geofabrik.de/asia/indonesia.html',
    lisensi: 'ODbL 1.0',
    teksAtribusi: '© Kontributor OpenStreetMap, tersedia di bawah lisensi Open Database License (ODbL) 1.0',
    cakupan: 'Indonesia (7 layer peta dasar: land, water, green, urban, roads, admin, rail_existing)',
    formatAsli: 'OSM PBF',
    perubahan: 'Diekstrak, disederhanakan Douglas-Peucker ±20–50 m, dikonversi ke PMTiles/GeoJSON',
    tanggalUnduh: 'belum diunduh (build placeholder)',
    peran: 'referensi',
  },
  {
    id: 'ghs-pop-r2023a',
    nama: 'GHS-POP R2023A (Global Human Settlement Population)',
    versi: 'R2023A, epoch 2020',
    url: 'https://human-settlement.emergency.copernicus.eu/ghs_pop2023.php',
    lisensi: 'CC BY 4.0',
    teksAtribusi: 'GHS-POP R2023A © European Commission, Joint Research Centre — CC BY 4.0',
    cakupan: 'Populasi per sel grid, diagregasi ke zona ±500 m',
    formatAsli: 'GeoTIFF',
    perubahan: 'Diagregasi ke zona grid ±500 m (populasi, bobot kerja/sekolah/ritel)',
    tanggalUnduh: 'belum diunduh (build placeholder)',
    peran: 'referensi',
  },
  {
    id: 'copernicus-dem-glo30',
    nama: 'Copernicus DEM GLO-30 Public',
    versi: 'GLO-30 Public',
    url: 'https://dataspace.copernicus.eu/explore-data/data-collections/copernicus-contributing-missions/collections-description/COP-DEM',
    lisensi: 'Copernicus DEM GLO-30 Public (atribusi Copernicus)',
    teksAtribusi: 'Copernicus DEM GLO-30 Public © DLR e.V. / Airbus, dikelola oleh ESA',
    cakupan: 'Elevasi medan Indonesia, sampel tiap ±200 m; klasifikasi kelas medan',
    formatAsli: 'GeoTIFF (COG)',
    perubahan: 'Disampel tiap ±200 m; kelas medan memakai TERRAIN_ELEVATION_THRESHOLDS',
    tanggalUnduh: 'belum diunduh (build placeholder)',
    peran: 'referensi',
  },
  {
    id: 'srtm-nasa',
    nama: 'NASA SRTM (cadangan DEM)',
    versi: 'SRTM GL1 v3',
    url: 'https://www.earthdata.nasa.gov/data/instruments/srtm',
    lisensi: 'CC0 1.0 (domain publik NASA)',
    teksAtribusi: 'SRTM © NASA — CC0 1.0 (cadangan Copernicus DEM GLO-30)',
    cakupan: 'Elevasi medan cadangan bila Copernicus DEM tidak tersedia',
    formatAsli: 'GeoTIFF',
    perubahan: 'Disampel tiap ±200 m; kelas medan memakai TERRAIN_ELEVATION_THRESHOLDS',
    tanggalUnduh: 'belum diunduh (build placeholder)',
    peran: 'referensi',
  },
];

// ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
// Tulis berkas
// ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━

function main(): void {
  mkdirSync(OUT_DIR, { recursive: true });

  const baseFeatures = buildBaseFeatures();
  const baseGeojson = { type: 'FeatureCollection', features: baseFeatures };
  const { zones, totalPopulation } = buildZones();
  const terrain = buildTerrain();

  const layers = ['land', 'water', 'green', 'urban', 'roads', 'admin', 'rail_existing'];

  const meta = {
    regionId: REGION_ID,
    folder: FOLDER,
    nama: 'Jabodetabek',
    dataVersion: DATA_VERSION,
    dataStatus: DATA_STATUS,
    bbox: BBOX,
    center: CENTER,
    zoneCount: zones.length,
    populationTotal: totalPopulation,
    generatedBy: 'workers-build/generate-placeholder.ts',
    layers,
    baseMap: 'base.geojson',
    note: 'Data placeholder sintetis (bukan data OSM/GHS-POP/DEM nyata). Ganti dengan npm run data:prepare untuk data nyata.',
  };

  const sources = {
    regionId: REGION_ID,
    dataStatus: DATA_STATUS,
    sources: [PLACEHOLDER_SOURCE, ...REFERENCE_SOURCES],
  };

  writeFileSync(join(OUT_DIR, 'base.geojson'), JSON.stringify(baseGeojson));
  writeFileSync(join(OUT_DIR, 'zones.json'), JSON.stringify(zones));
  writeFileSync(join(OUT_DIR, 'terrain.json'), JSON.stringify(terrain));
  writeFileSync(join(OUT_DIR, 'inheritance.json'), JSON.stringify([]));
  writeFileSync(join(OUT_DIR, 'meta.json'), `${JSON.stringify(meta, null, 2)}\n`);
  writeFileSync(join(OUT_DIR, 'sources.json'), `${JSON.stringify(sources, null, 2)}\n`);

  console.warn(`[data:placeholder] ${OUT_DIR}`);
  console.warn(`  base.geojson   : ${baseFeatures.length} fitur (${layers.join(', ')})`);
  console.warn(`  zones.json     : ${zones.length} zona, populasi total ${totalPopulation.toLocaleString('id-ID')}`);
  console.warn(`  terrain.json   : ${terrain.length} sampel`);
  console.warn(`  dataStatus     : ${DATA_STATUS}`);
}

main();
