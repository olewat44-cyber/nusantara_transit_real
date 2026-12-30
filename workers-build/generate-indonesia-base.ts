/**
 * generate-indonesia-base.ts — Bangun peta makro seluruh Indonesia (Lapisan 1) dari
 * data Natural Earth (Public Domain) yang sudah diunduh lokal.
 *
 * Jalankan (contoh):
 *   node workers-build/generate-indonesia-base.ts \
 *     --countries C:/.../ne_50m_admin_0_countries.geojson \
 *     --states    C:/.../ne_50m_admin_1_states_provinces.geojson \
 *     --out       public/data
 *
 * Keluaran:
 *   public/data/indonesia-base.geojson
 *   public/data/indonesia-base.sources.json
 */

import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

interface Args {
  countries: string;
  states: string;
  out: string;
}

function parseArgs(): Args {
  const args = process.argv.slice(2);
  const get = (flag: string, fallback: string): string => {
    const index = args.indexOf(flag);
    if (index >= 0 && args[index + 1]) return args[index + 1];
    return fallback;
  };
  return {
    countries: get('--countries', 'C:/Users/Admin/AppData/Local/Temp/geo/countries50m.geojson'),
    states: get('--states', 'C:/Users/Admin/AppData/Local/Temp/geo/states50m.geojson'),
    out: get('--out', join(dirname(fileURLToPath(import.meta.url)), '..', 'public', 'data')),
  };
}

type LngLat = [number, number];
type Geometry =
  | { type: 'Polygon'; coordinates: LngLat[][] }
  | { type: 'MultiPolygon'; coordinates: LngLat[][][] };

interface Feature {
  type: 'Feature';
  properties: Record<string, string | number>;
  geometry: Geometry;
}

interface FeatureCollection {
  type: 'FeatureCollection';
  features: Feature[];
}

// Pemetaan provinsi Natural Earth -> 13 wilayah Nusantara Transit.
const PROVINCE_TO_REGION: Record<string, string> = {
  'Jakarta Raya': 'R0',
  Banten: 'R0',
  'Jawa Barat': 'R1',
  'Jawa Tengah': 'R2',
  Yogyakarta: 'R3',
  'Jawa Timur': 'R4',
  'Sumatera Utara': 'R5',
  Aceh: 'R5',
  'Sumatera Barat': 'R6',
  Bengkulu: 'R6',
  Lampung: 'R6',
  Riau: 'R7',
  Jambi: 'R7',
  'Sumatera Selatan': 'R7',
  'Kepulauan Riau': 'R7',
  'Bangka-Belitung': 'R7',
  'Kalimantan Barat': 'R8',
  'Kalimantan Tengah': 'R8',
  'Kalimantan Selatan': 'R8',
  'Kalimantan Timur': 'R8',
  'Kalimantan Utara': 'R8',
  'Sulawesi Selatan': 'R9',
  'Sulawesi Barat': 'R9',
  'Sulawesi Tenggara': 'R9',
  'Sulawesi Tengah': 'R9',
  'Sulawesi Utara': 'R9',
  Gorontalo: 'R9',
  Bali: 'R10',
  'Nusa Tenggara Barat': 'R11',
  'Nusa Tenggara Timur': 'R11',
  Papua: 'R12',
  'Papua Barat': 'R12',
};

const REGION_NAMES: Record<string, string> = {
  R0: 'Jabodetabek',
  R1: 'Jawa Barat (Bandung Raya)',
  R2: 'Jawa Tengah (Semarang–Solo)',
  R3: 'DI Yogyakarta',
  R4: 'Jawa Timur (Surabaya)',
  R5: 'Sumatera Utara (Medan)',
  R6: 'Sumatera Barat (Padang)',
  R7: 'Riau (Pekanbaru)',
  R8: 'Kalimantan Selatan (Banjarmasin)',
  R9: 'Sulawesi Selatan (Makassar)',
  R10: 'Bali (Denpasar)',
  R11: 'Nusa Tenggara Timur (Kupang)',
  R12: 'Papua (Jayapura)',
};

function toMultiPolygon(geometry: Geometry): LngLat[][][] {
  if (geometry.type === 'Polygon') return [geometry.coordinates];
  return geometry.coordinates;
}

function main(): void {
  const args = parseArgs();
  let countries: FeatureCollection;
  let states: FeatureCollection;
  try {
    countries = JSON.parse(readFileSync(args.countries, 'utf8')) as FeatureCollection;
    states = JSON.parse(readFileSync(args.states, 'utf8')) as FeatureCollection;
  } catch (error) {
    console.error('Gagal membaca berkas geodata. Pastikan --countries dan --states menunjuk ke file GeoJSON yang ada.');
    console.error(error instanceof Error ? error.message : String(error));
    process.exit(1);
  }

  const features: Feature[] = [];

  // 1. Daratan Indonesia (layer 'land').
  const indonesia = countries.features.filter((f) => f.properties.ADMIN === 'Indonesia');
  for (const f of indonesia) {
    features.push({ type: 'Feature', properties: { layer: 'land', name: 'Indonesia' }, geometry: f.geometry });
  }

  // 2. Negara tetangga (layer 'land-neighbor') — hanya yang berbatasan/berdekatan.
  const neighbors = ['Malaysia', 'Papua New Guinea', 'Timor-Leste', 'Australia', 'Philippines', 'Brunei'];
  const neighborFeatures = countries.features.filter((f) => neighbors.includes(String(f.properties.ADMIN)));
  for (const f of neighborFeatures) {
    features.push({
      type: 'Feature',
      properties: { layer: 'land-neighbor', name: String(f.properties.ADMIN) },
      geometry: f.geometry,
    });
  }

  // 3. 13 wilayah (R1–R12 terkunci) sebagai overlay MultiPolygon.
  const regionPolygons: Record<string, LngLat[][][]> = {};
  for (const state of states.features) {
    const province = String(state.properties.name ?? state.properties.name_en ?? '');
    const regionId = PROVINCE_TO_REGION[province];
    if (!regionId || regionId === 'R0') continue;
    if (!regionPolygons[regionId]) regionPolygons[regionId] = [];
    regionPolygons[regionId].push(...toMultiPolygon(state.geometry));
  }
  for (const [regionId, polygons] of Object.entries(regionPolygons)) {
    features.push({
      type: 'Feature',
      properties: { layer: 'region', regionId, name: REGION_NAMES[regionId], locked: 1 },
      geometry: { type: 'MultiPolygon', coordinates: polygons },
    });
  }

  // R0 juga ditandai sebagai region aktif (untuk konsistensi), tapi tanpa overlay terkunci.
  const r0Polygons: LngLat[][][] = [];
  for (const state of states.features) {
    const province = String(state.properties.name ?? state.properties.name_en ?? '');
    if (PROVINCE_TO_REGION[province] !== 'R0') continue;
    r0Polygons.push(...toMultiPolygon(state.geometry));
  }
  if (r0Polygons.length > 0) {
    features.push({
      type: 'Feature',
      properties: { layer: 'region', regionId: 'R0', name: REGION_NAMES.R0, locked: 0 },
      geometry: { type: 'MultiPolygon', coordinates: r0Polygons },
    });
  }

  const collection: FeatureCollection = { type: 'FeatureCollection', features };
  mkdirSync(args.out, { recursive: true });
  const outGeo = join(args.out, 'indonesia-base.geojson');
  writeFileSync(outGeo, JSON.stringify(collection));

  const sources = {
    dataset: 'indonesia-base',
    dataStatus: 'real-macro-natural-earth',
    sources: [
      {
        id: 'natural-earth-countries',
        nama: 'Natural Earth 50m Admin 0 Countries',
        versi: '5.1.2 (ne_50m_admin_0_countries)',
        url: 'https://www.naturalearthdata.com/downloads/50m-cultural-vectors/50m-admin-0-countries/',
        lisensi: 'Public Domain (Natural Earth)',
        teksAtribusi: 'Natural Earth — Public Domain',
        cakupan: 'Garis pantai & batas negara seluruh dunia (termasuk Indonesia & tetangga)',
        formatAsli: 'GeoJSON',
        perubahan: 'Difilter ke Indonesia + negara tetangga; disimpan lokal',
        tanggalUnduh: new Date().toISOString().slice(0, 10),
        peran: 'aktif',
      },
      {
        id: 'natural-earth-states',
        nama: 'Natural Earth 50m Admin 1 States/Provinces',
        versi: '5.1.2 (ne_50m_admin_1_states_provinces)',
        url: 'https://www.naturalearthdata.com/downloads/50m-cultural-vectors/50m-admin-1-states-provinces/',
        lisensi: 'Public Domain (Natural Earth)',
        teksAtribusi: 'Natural Earth — Public Domain',
        cakupan: '33 provinsi Indonesia diagregasi ke 13 wilayah R0–R12',
        formatAsli: 'GeoJSON',
        perubahan: 'Provinsi diagregasi per wilayah; disimpan lokal',
        tanggalUnduh: new Date().toISOString().slice(0, 10),
        peran: 'aktif',
      },
    ],
  };
  writeFileSync(join(args.out, 'indonesia-base.sources.json'), `${JSON.stringify(sources, null, 2)}\n`);

  console.warn(`[data:indonesia-base] ${outGeo}`);
  console.warn(`  fitur: ${features.length} (Indonesia, tetangga, 13 wilayah)`);
  console.warn(`  ukuran: ${(JSON.stringify(collection).length / 1024).toFixed(1)} KB`);
}

main();
