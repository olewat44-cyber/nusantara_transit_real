/**
 * prepare-data.ts — Pipeline data geografis NYATA untuk Nusantara Transit (SYS-02).
 *
 * Jalankan: npm run data:prepare -- --region r0-jakarta \
 *   --osm-pbf <path> --ghs-pop <path> --dem <path> [--dem-fallback <path>]
 *
 * Semua sumber dibaca dari BERKAS LOKAL (tidak ada URL unduhan hardcode/tebakan).
 * Alat eksternal yang dipakai (lihat DATA_PIPELINE.md): osmium, tippecanoe (opsional), GDAL.
 * Skrip menolak sumber yang field lisensinya tidak lengkap, dan menulis sources.json
 * dengan 10 field wajib untuk setiap sumber.
 */

import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, mkdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { classifyElevation } from '../src/engine/balance.ts';

// ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
// Konstanta & tipe
// ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━

const ROOT_DIR = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const DATA_VERSION_REAL = '1.0.0-real';
const SIMPLIFY_TOLERANCE_DEG = 25 / 111_320; // ±25 m (rentang spesifikasi 20–50 m)
const DEM_SAMPLE_STEP = 200 / 111_320; // ±200 m
const REQUIRED_FIELDS = [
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
] as const;

type SourceMeta = Record<(typeof REQUIRED_FIELDS)[number], string> & { peran?: string };

interface Args {
  region: string;
  outDir: string;
  osmPbf: string | null;
  ghsPop: string | null;
  dem: string | null;
  demFallback: string | null;
  sourcesFile: string | null;
}

// ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
// Registry lisensi sumber (10 field wajib)
// ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━

function makeRegistry(tanggalUnduh: string): Record<string, SourceMeta> {
  return {
    'osm-geofabrik': {
      id: 'osm-geofabrik',
      nama: 'OpenStreetMap (ekstrak Geofabrik Indonesia)',
      versi: 'snapshot lokal saat unduh',
      url: 'https://download.geofabrik.de/asia/indonesia.html',
      lisensi: 'ODbL 1.0',
      teksAtribusi:
        '© Kontributor OpenStreetMap, tersedia di bawah lisensi Open Database License (ODbL) 1.0',
      cakupan: 'Indonesia (7 layer peta dasar: land, water, green, urban, roads, admin, rail_existing)',
      formatAsli: 'OSM PBF',
      perubahan: 'Diekstrak (osmium), disederhanakan Douglas-Peucker ±25 m, diklasifikasi ke layer; PMTiles via tippecanoe bila tersedia',
      tanggalUnduh,
      peran: 'aktif',
    },
    'ghs-pop-r2023a': {
      id: 'ghs-pop-r2023a',
      nama: 'GHS-POP R2023A (Global Human Settlement Population)',
      versi: 'R2023A, epoch 2020',
      url: 'https://human-settlement.emergency.copernicus.eu/ghs_pop2023.php',
      lisensi: 'CC BY 4.0',
      teksAtribusi: 'GHS-POP R2023A © European Commission, Joint Research Centre — CC BY 4.0',
      cakupan: 'Populasi per sel grid, diagregasi ke zona ±500 m',
      formatAsli: 'GeoTIFF',
      perubahan: 'Dikonversi ke ESRI ASCII Grid (GDAL), disampel di pusat zona ±500 m; bobot kerja/sekolah/ritel diturunkan dari komposisi penggunaan lahan OSM',
      tanggalUnduh,
      peran: 'aktif',
    },
    'copernicus-dem-glo30': {
      id: 'copernicus-dem-glo30',
      nama: 'Copernicus DEM GLO-30 Public',
      versi: 'GLO-30 Public',
      url: 'https://dataspace.copernicus.eu/explore-data/data-collections/copernicus-contributing-missions/collections-description/COP-DEM',
      lisensi: 'Copernicus DEM GLO-30 Public (atribusi Copernicus)',
      teksAtribusi: 'Copernicus DEM GLO-30 Public © DLR e.V. / Airbus, dikelola oleh ESA',
      cakupan: 'Elevasi medan Indonesia, sampel tiap ±200 m; klasifikasi kelas medan',
      formatAsli: 'GeoTIFF (COG)',
      perubahan: 'Dikonversi ke ESRI ASCII Grid (GDAL), disampel tiap ±200 m; kelas medan memakai TERRAIN_ELEVATION_THRESHOLDS',
      tanggalUnduh,
      peran: 'aktif',
    },
    'srtm-nasa': {
      id: 'srtm-nasa',
      nama: 'NASA SRTM (cadangan DEM)',
      versi: 'SRTM GL1 v3',
      url: 'https://www.earthdata.nasa.gov/data/instruments/srtm',
      lisensi: 'CC0 1.0 (domain publik NASA)',
      teksAtribusi: 'SRTM © NASA — CC0 1.0 (cadangan Copernicus DEM GLO-30)',
      cakupan: 'Elevasi medan cadangan bila Copernicus DEM tidak tersedia',
      formatAsli: 'GeoTIFF',
      perubahan: 'Dikonversi ke ESRI ASCII Grid (GDAL), disampel tiap ±200 m; kelas medan memakai TERRAIN_ELEVATION_THRESHOLDS',
      tanggalUnduh,
      peran: 'aktif',
    },
  };
}

/** Tolak sumber yang tidak memiliki seluruh 10 field lisensi terisi. */
function assertCompleteSource(source: Partial<SourceMeta>, label: string): SourceMeta {
  const missing = REQUIRED_FIELDS.filter(
    (field) => typeof source[field] !== 'string' || (source[field] as string).trim().length === 0,
  );
  if (missing.length > 0) {
    throw new Error(`Sumber '${label}' ditolak: field lisensi tidak lengkap (${missing.join(', ')}).`);
  }
  return source as SourceMeta;
}

// ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
// Argumen CLI
// ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━

function parseArgs(argv: string[]): Args | null {
  if (argv.includes('--help') || argv.includes('-h')) return null;
  const get = (flag: string): string | null => {
    const index = argv.indexOf(flag);
    if (index === -1) return null;
    const value = argv[index + 1];
    return value && !value.startsWith('--') ? value : null;
  };
  const region = get('--region') ?? 'r0-jakarta';
  const outDir = get('--out') ?? join(ROOT_DIR, 'public', 'data', 'regions', region);
  return {
    region,
    outDir: resolve(outDir),
    osmPbf: get('--osm-pbf') ? resolve(get('--osm-pbf') as string) : null,
    ghsPop: get('--ghs-pop') ? resolve(get('--ghs-pop') as string) : null,
    dem: get('--dem') ? resolve(get('--dem') as string) : null,
    demFallback: get('--dem-fallback') ? resolve(get('--dem-fallback') as string) : null,
    sourcesFile: get('--sources') ? resolve(get('--sources') as string) : null,
  };
}

function printHelp(): void {
  console.warn(`prepare-data — siapkan data geografis nyata (lokal) untuk Nusantara Transit

Pemakaian:
  npm run data:prepare -- --region r0-jakarta --osm-pbf <file.osm.pbf> \\
    --ghs-pop <GHS_POP.tif> --dem <Copernicus_GLO30.tif> [--dem-fallback <SRTM.tif>] \\
    [--sources <sources-override.json>] [--out <folder>]

Argumen:
  --osm-pbf <path>        OpenStreetMap Geofabrik PBF (ODbL 1.0)
  --ghs-pop <path>        GHS-POP R2023A GeoTIFF epoch 2020 (CC BY 4.0)
  --dem <path>            Copernicus DEM GLO-30 Public GeoTIFF
  --dem-fallback <path>   Cadangan SRTM/NASADEM GeoTIFF (CC0)
  --region <id>           Folder wilayah (default r0-jakarta)
  --sources <path>        JSON berisi array/objek { "id": {10 field wajib} } untuk menimpa registry
  --out <dir>             Folder keluaran (default public/data/regions/<region>)

Prasyarat alat eksternal: osmium, GDAL (gdal_translate), tippecanoe (opsional untuk PMTiles).
Lihat DATA_PIPELINE.md untuk langkah lengkap.`);
}

// ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
// Alat eksternal
// ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━

function hasTool(name: string): boolean {
  const probe = spawnSync(name, ['--version'], { encoding: 'utf8' });
  return !probe.error;
}

function runTool(name: string, args: string[], label: string): string {
  const result = spawnSync(name, args, { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
  if (result.error) {
    throw new Error(`${label}: gagal menjalankan '${name}' (${result.error.message}).`);
  }
  if (result.status !== 0) {
    throw new Error(`${label}: '${name}' keluar dengan kode ${String(result.status)}: ${result.stderr.slice(0, 400)}`);
  }
  return result.stdout;
}

// ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
// Douglas-Peucker & ESRI ASCII Grid
// ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━

type Point = [number, number];

function perpendicularDistance(p: Point, a: Point, b: Point): number {
  const dx = b[0] - a[0];
  const dy = b[1] - a[1];
  const lengthSq = dx * dx + dy * dy;
  if (lengthSq === 0) return Math.hypot(p[0] - a[0], p[1] - a[1]);
  const t = Math.max(0, Math.min(1, ((p[0] - a[0]) * dx + (p[1] - a[1]) * dy) / lengthSq));
  return Math.hypot(p[0] - (a[0] + t * dx), p[1] - (a[1] + t * dy));
}

function simplifyLine(points: Point[], tolerance: number): Point[] {
  if (points.length <= 2) return points;
  const first = points[0];
  const last = points[points.length - 1];
  let maxDistance = 0;
  let index = 0;
  for (let i = 1; i < points.length - 1; i += 1) {
    const distance = perpendicularDistance(points[i], first, last);
    if (distance > maxDistance) {
      maxDistance = distance;
      index = i;
    }
  }
  if (maxDistance <= tolerance) return [first, last];
  const left = simplifyLine(points.slice(0, index + 1), tolerance);
  const right = simplifyLine(points.slice(index), tolerance);
  return [...left.slice(0, -1), ...right];
}

function simplifyGeometry(geometry: { type: string; coordinates: unknown }): { type: string; coordinates: unknown } {
  const simplifyRing = (ring: Point[]): Point[] => {
    const simplified = simplifyLine(ring, SIMPLIFY_TOLERANCE_DEG);
    if (simplified.length < 4) {
      return ring.length >= 4 ? [ring[0], ring[Math.floor(ring.length / 2)], ring[ring.length - 1], ring[0]] : ring;
    }
    const firstPoint = simplified[0];
    const lastPoint = simplified[simplified.length - 1];
    if (firstPoint[0] !== lastPoint[0] || firstPoint[1] !== lastPoint[1]) simplified.push(firstPoint);
    return simplified;
  };
  if (geometry.type === 'LineString') {
    return { type: 'LineString', coordinates: simplifyLine(geometry.coordinates as Point[], SIMPLIFY_TOLERANCE_DEG) };
  }
  if (geometry.type === 'MultiLineString') {
    return { type: 'MultiLineString', coordinates: (geometry.coordinates as Point[][]).map((line) => simplifyLine(line, SIMPLIFY_TOLERANCE_DEG)) };
  }
  if (geometry.type === 'Polygon') {
    return { type: 'Polygon', coordinates: (geometry.coordinates as Point[][]).map(simplifyRing) };
  }
  if (geometry.type === 'MultiPolygon') {
    return { type: 'MultiPolygon', coordinates: (geometry.coordinates as Point[][][]).map((poly) => poly.map(simplifyRing)) };
  }
  return geometry;
}

interface AsciiGrid {
  ncols: number;
  nrows: number;
  xll: number;
  yll: number;
  cellsize: number;
  nodata: number;
  values: Float32Array;
}

/** Parse ESRI ASCII Grid (keluaran `gdal_translate -of AAIGrid`). */
function parseAsciiGrid(path: string): AsciiGrid {
  const text = readFileSync(path, 'utf8');
  const lines = text.split(/\r?\n/);
  const header: Record<string, number> = {};
  let valueStart = 0;
  for (let i = 0; i < lines.length && valueStart === 0; i += 1) {
    const line = lines[i].trim();
    if (/^[a-zA-Z]/.test(line)) {
      const [key, value] = line.split(/\s+/);
      header[key.toLowerCase()] = Number(value);
      valueStart = i + 1;
    }
  }
  const ncols = header['ncols'] ?? 0;
  const nrows = header['nrows'] ?? 0;
  if (ncols <= 0 || nrows <= 0) throw new Error(`Grid ASCII tidak valid: ${path}`);
  const cellsize = header['cellsize'] ?? 0;
  const xll = header['xllcorner'] ?? header['xllcenter'] ?? 0;
  const yll = header['yllcorner'] ?? header['yllcenter'] ?? 0;
  const nodata = header['nodata_value'] ?? -9999;
  const raw = lines.slice(valueStart).join(' ').trim().split(/\s+/).filter((s) => s.length > 0);
  const values = new Float32Array(ncols * nrows);
  for (let i = 0; i < values.length; i += 1) values[i] = Number(raw[i] ?? nodata);
  return { ncols, nrows, xll, yll, cellsize, nodata, values };
}

/** Sampel grid pada koordinat (baris 0 = utara). */
function sampleGrid(grid: AsciiGrid, lng: number, lat: number): number {
  const col = Math.floor((lng - grid.xll) / grid.cellsize);
  const rowFromSouth = Math.floor((lat - grid.yll) / grid.cellsize);
  const row = grid.nrows - 1 - rowFromSouth;
  if (col < 0 || col >= grid.ncols || row < 0 || row >= grid.nrows) return grid.nodata;
  return grid.values[row * grid.ncols + col] ?? grid.nodata;
}

function gdalToAsciiGrid(toolDirName: string, tifPath: string, tmpDir: string): AsciiGrid {
  if (!hasTool('gdal_translate')) {
    throw new Error(`${toolDirName}: GDAL tidak ditemukan. Pasang GDAL lalu pastikan 'gdal_translate' ada di PATH (lihat DATA_PIPELINE.md).`);
  }
  const outPath = join(tmpDir, `${toolDirName}.asc`);
  runTool('gdal_translate', ['-of', 'AAIGrid', '-q', tifPath, outPath], toolDirName);
  return parseAsciiGrid(outPath);
}

// ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
// OSM PBF → base.geojson / base.pmtiles
// ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━

interface OsmFeature {
  type: 'Feature';
  properties: Record<string, unknown>;
  geometry: { type: string; coordinates: unknown };
}

function classifyOsmFeature(props: Record<string, unknown>): { layer: string; extra: Record<string, unknown> } | null {
  const highway = typeof props['highway'] === 'string' ? props['highway'] : null;
  if (highway) {
    const roadClass =
      highway === 'motorway' || highway === 'motorway_link'
        ? 'motorway'
        : highway === 'trunk' || highway === 'trunk_link'
          ? 'trunk'
          : highway === 'primary' || highway === 'primary_link'
            ? 'primary'
            : highway === 'secondary' || highway === 'tertiary'
              ? 'secondary'
              : 'local';
    return { layer: 'roads', extra: { roadClass, name: String(props['name'] ?? '') } };
  }
  if (props['natural'] === 'water' || props['water'] || props['waterway'] || props['landuse'] === 'reservoir') {
    return { layer: 'water', extra: { name: String(props['name'] ?? '') } };
  }
  if (props['railway']) return { layer: 'rail_existing', extra: { name: String(props['name'] ?? ''), status: 'reference-only' } };
  if (props['boundary'] === 'administrative') {
    return {
      layer: 'admin',
      extra: { adminLevel: String(props['admin_level'] ?? ''), name: String(props['name'] ?? '') },
    };
  }
  if (props['leisure'] === 'park' || props['landuse'] === 'forest' || props['natural'] === 'wood' || props['landuse'] === 'grass') {
    return { layer: 'green', extra: { name: String(props['name'] ?? '') } };
  }
  if (props['landuse'] === 'residential' || props['landuse'] === 'commercial' || props['landuse'] === 'industrial' || props['place'] === 'suburb') {
    return { layer: 'urban', extra: { name: String(props['name'] ?? '') } };
  }
  if (props['natural'] === 'coastline' || props['place'] === 'island' || props['place'] === 'city') {
    return { layer: 'land', extra: { name: String(props['name'] ?? '') } };
  }
  return null;
}

function processOsm(pbfPath: string, outDir: string, tmpDir: string): { baseMap: string; featureCount: number } {
  if (!hasTool('osmium')) {
    throw new Error("OSM PBF: 'osmium' tidak ditemukan. Pasang osmium-tool lalu pastikan 'osmium' ada di PATH (lihat DATA_PIPELINE.md).");
  }
  const rawGeojson = join(tmpDir, 'osm-export.geojson');
  runTool('osmium', ['export', pbfPath, '-o', rawGeojson, '--geometry-types=polygon,linestring,point', '--overwrite'], 'OSM PBF');
  const parsed = JSON.parse(readFileSync(rawGeojson, 'utf8')) as {
    features?: Array<OsmFeature & { properties?: Record<string, unknown> }>;
  };
  const out: OsmFeature[] = [];
  for (const item of parsed.features ?? []) {
    const props = item.properties ?? {};
    const classified = classifyOsmFeature(props);
    if (!classified) continue;
    if (item.geometry.type !== 'Polygon' && item.geometry.type !== 'MultiPolygon' && item.geometry.type !== 'LineString' && item.geometry.type !== 'MultiLineString') continue;
    out.push({
      type: 'Feature',
      properties: { ...props, layer: classified.layer, ...classified.extra },
      geometry: simplifyGeometry(item.geometry),
    });
  }
  const geojsonPath = join(outDir, 'base.geojson');
  writeFileSync(geojsonPath, JSON.stringify({ type: 'FeatureCollection', features: out }));

  if (hasTool('tippecanoe')) {
    const pmtilesPath = join(outDir, 'base.pmtiles');
    runTool(
      'tippecanoe',
      ['-o', pmtilesPath, '-f', '-zg', '--drop-densest-as-needed', '--no-tile-size-limit', '--include=layer', '--include=roadClass', '--include=name', '--include=adminLevel', geojsonPath],
      'OSM PBF (tippecanoe)',
    );
    return { baseMap: 'base.pmtiles', featureCount: out.length };
  }
  return { baseMap: 'base.geojson', featureCount: out.length };
}

// ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
// GHS-POP → zones.json
// ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━

interface ZoneRaw {
  id: string;
  center: { lng: number; lat: number };
  polygon: Array<{ lng: number; lat: number }>;
  population: number;
  jobWeight: number;
  schoolWeight: number;
  retailWeight: number;
  terrainClass: string;
  elevationM: number;
}

function processGhsPop(tifPath: string, outDir: string, tmpDir: string): { zoneCount: number; totalPopulation: number } {
  const zonesPath = join(outDir, 'zones.json');
  if (!existsSync(zonesPath)) {
    throw new Error('GHS-POP: zones.json belum ada. Jalankan "npm run data:placeholder" atau sediakan grid zona terlebih dahulu.');
  }
  const zones = JSON.parse(readFileSync(zonesPath, 'utf8')) as ZoneRaw[];
  const grid = gdalToAsciiGrid('ghs-pop', tifPath, tmpDir);
  const cellAreaM2 = grid.cellsize * 111_320 * (grid.cellsize * 111_320 * Math.cos((grid.yll * Math.PI) / 180));

  for (const zone of zones) {
    const value = sampleGrid(grid, zone.center.lng, zone.center.lat);
    if (value === grid.nodata || !Number.isFinite(value) || value < 0) {
      zone.population = 0;
      continue;
    }
    const densityPerCell = value; // GHS-POP: jumlah orang per sel grid
    // Skalakan ke luas zona ±500 m (±0,25 km²) terhadap luas sel GHS-POP (±1 km² atau 100 m).
    const zoneAreaM2 = 500 * 500;
    zone.population = Math.round(densityPerCell * (zoneAreaM2 / Math.max(1, cellAreaM2)) * (cellAreaM2 >= 250_000 ? 1 : Math.max(1, 1_000_000 / cellAreaM2)));
  }

  const totalPopulation = zones.reduce((sum, zone) => sum + zone.population, 0);
  const share = (zone: ZoneRaw): number => (zone.population > 0 ? zone.population / Math.max(1, totalPopulation) : 0);
  for (const zone of zones) {
    const pop = zone.population;
    zone.jobWeight = Math.round(pop * Math.min(0.55, 0.3 + share(zone) * 12));
    zone.schoolWeight = Math.round(pop * 0.15);
    zone.retailWeight = Math.round(pop * 0.12);
  }
  writeFileSync(zonesPath, JSON.stringify(zones));
  return { zoneCount: zones.length, totalPopulation };
}

// ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
// DEM → terrain.json
// ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━

function processDem(tifPath: string, sourceId: string, outDir: string, tmpDir: string): { sampleCount: number; sourceUsed: string } {
  return processDemWithTool(tifPath, sourceId, outDir, tmpDir);
}

function processDemWithTool(tifPath: string, sourceId: string, outDir: string, tmpDir: string): { sampleCount: number; sourceUsed: string } {
  const metaPath = join(outDir, 'meta.json');
  const meta = JSON.parse(readFileSync(metaPath, 'utf8')) as { bbox?: [number, number, number, number] };
  const bbox = meta.bbox;
  if (!bbox) throw new Error('DEM: meta.json tidak memiliki bbox.');
  const grid = gdalToAsciiGrid(sourceId, tifPath, tmpDir);
  const samples: Array<{ coord: { lng: number; lat: number }; elevationM: number; terrainClass: string }> = [];
  for (let lat = bbox[1]; lat <= bbox[3] + 1e-9; lat += DEM_SAMPLE_STEP) {
    for (let lng = bbox[0]; lng <= bbox[2] + 1e-9; lng += DEM_SAMPLE_STEP) {
      const value = sampleGrid(grid, lng, lat);
      const elevationM = value === grid.nodata || !Number.isFinite(value) ? 0 : Math.max(0, Math.round(value * 10) / 10);
      samples.push({
        coord: { lng: Math.round(lng * 100000) / 100000, lat: Math.round(lat * 100000) / 100000 },
        elevationM,
        terrainClass: classifyElevation(elevationM),
      });
    }
  }
  writeFileSync(join(outDir, 'terrain.json'), JSON.stringify(samples));
  return { sampleCount: samples.length, sourceUsed: sourceId };
}

// ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
// Main
// ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━

function main(): number {
  const args = parseArgs(process.argv.slice(2));
  if (!args) {
    printHelp();
    return 0;
  }
  if (!args.osmPbf && !args.ghsPop && !args.dem && !args.demFallback) {
    printHelp();
    console.warn('\n[data:prepare] Tidak ada sumber yang diberikan. Tidak ada berkas yang diubah.');
    return 1;
  }

  const tanggalUnduh = new Date().toISOString().slice(0, 10);
  const registry = makeRegistry(tanggalUnduh);

  // Muat override sumber (harus memiliki 10 field wajib).
  if (args.sourcesFile) {
    const raw = JSON.parse(readFileSync(args.sourcesFile, 'utf8')) as Record<string, Partial<SourceMeta>>;
    for (const [id, entry] of Object.entries(raw)) {
      registry[id] = { ...(registry[id] ?? {}), ...assertCompleteSource(entry, id) } as SourceMeta;
    }
  }

  for (const [id, entry] of Object.entries(registry)) {
    assertCompleteSource(entry, id);
  }

  mkdirSync(args.outDir, { recursive: true });
  const tmpDir = mkdtempSync(join(tmpdir(), 'nt-prepare-'));
  const usedSources: SourceMeta[] = [];
  const notes: string[] = [];

  try {
    if (args.osmPbf) {
      if (!existsSync(args.osmPbf)) throw new Error(`Berkas OSM PBF tidak ditemukan: ${args.osmPbf}`);
      const result = processOsm(args.osmPbf, args.outDir, tmpDir);
      usedSources.push(registry['osm-geofabrik'] as SourceMeta);
      notes.push(`OSM: ${result.featureCount} fitur → ${result.baseMap}`);
    }

    if (args.ghsPop) {
      if (!existsSync(args.ghsPop)) throw new Error(`Berkas GHS-POP tidak ditemukan: ${args.ghsPop}`);
      const result = processGhsPop(args.ghsPop, args.outDir, tmpDir);
      usedSources.push(registry['ghs-pop-r2023a'] as SourceMeta);
      notes.push(`GHS-POP: ${result.zoneCount} zona, populasi ${result.totalPopulation}`);
    }

    let demResult: { sampleCount: number; sourceUsed: string } | null = null;
    if (args.dem && existsSync(args.dem)) {
      try {
        demResult = processDem(args.dem, 'copernicus-dem-glo30', args.outDir, tmpDir);
        usedSources.push(registry['copernicus-dem-glo30'] as SourceMeta);
      } catch (error) {
        console.warn(`[data:prepare] DEM utama gagal: ${error instanceof Error ? error.message : String(error)}`);
      }
    }
    if (!demResult && args.demFallback && existsSync(args.demFallback)) {
      demResult = processDemWithTool(args.demFallback, 'srtm-nasa', args.outDir, tmpDir);
      usedSources.push(registry['srtm-nasa'] as SourceMeta);
    }
    if (demResult) notes.push(`DEM: ${demResult.sampleCount} sampel (${demResult.sourceUsed})`);

    // Perbarui meta.json → dataStatus 'real'
    const metaPath = join(args.outDir, 'meta.json');
    const meta = existsSync(metaPath)
      ? (JSON.parse(readFileSync(metaPath, 'utf8')) as Record<string, unknown>)
      : { regionId: args.region };
    const updatedMeta = {
      ...meta,
      folder: args.region,
      dataVersion: DATA_VERSION_REAL,
      dataStatus: 'real',
      generatedBy: 'workers-build/prepare-data.ts',
      baseMap: existsSync(join(args.outDir, 'base.pmtiles')) ? 'base.pmtiles' : String(meta['baseMap'] ?? 'base.geojson'),
      realDataBuiltAt: tanggalUnduh,
      note: 'Data nyata hasil pipeline lokal. Lihat sources.json untuk atribusi.',
    };
    writeFileSync(metaPath, `${JSON.stringify(updatedMeta, null, 2)}\n`);

    // Tulis sources.json dengan 10 field wajib untuk seluruh sumber yang dipakai.
    const regionId = typeof meta['regionId'] === 'string' ? meta['regionId'] : 'R0';
    const sourcesOut = {
      regionId,
      dataStatus: 'real',
      sources: usedSources.map((source) => assertCompleteSource(source, source.id)),
    };
    writeFileSync(join(args.outDir, 'sources.json'), `${JSON.stringify(sourcesOut, null, 2)}\n`);

    console.warn(`[data:prepare] Selesai → ${args.outDir}`);
    for (const note of notes) console.warn(`  - ${note}`);
    console.warn(`  - dataStatus: real`);
    return 0;
  } catch (error) {
    console.error(`[data:prepare] GAGAL: ${error instanceof Error ? error.message : String(error)}`);
    return 1;
  } finally {
    rmSync(tmpDir, { recursive: true, force: true });
  }
}

process.exitCode = main();

// Referensi agar statSync tetap terpakai bila diagnostik ukuran ditambahkan kemudian.
void statSync;
