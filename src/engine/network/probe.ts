/**
 * probe.ts — Sampling medan, perairan & kawasan padat dari RegionData (murni).
 *
 * Sumber:
 *  - elevasi & kelas medan : sampel terdekat di region.terrain
 *  - perairan              : poligon `water`/`land` dari region.geo (peta dasar GeoJSON lokal)
 *                            fallback heuristik transparan: elevasi ≤ 0 m dianggap perairan
 *  - kawasan padat         : poligon `urban` dari region.geo; fallback: zona dengan populasi
 *                            ≥ DENSE_ZONE_POPULATION_THRESHOLD yang memuat titik
 */

import { DENSE_ZONE_POPULATION_THRESHOLD } from '../balance';
import type { TrackTerrainClass } from '../balance';
import type { BBox, Coord, RegionData, TerrainClass, TerrainSample } from '../types';
import { distanceMeters, pointInAnyRing, pointInRing } from './geometry';

export interface ProbeSample {
  /** Kelas medan untuk faktor biaya/waktu rel (termasuk 'dense'). */
  readonly terrain: TrackTerrainClass;
  /** Kelas medan dasar dari terrain.json. */
  readonly terrainClass: TerrainClass;
  readonly elevationM: number;
  readonly isWater: boolean;
  readonly isDense: boolean;
  readonly inRegion: boolean;
}

export interface TerrainProbe {
  readonly regionId: string | null;
  readonly bbox: BBox | null;
  sample(coord: Coord): ProbeSample;
  isInsideRegion(coord: Coord): boolean;
  isOnLand(coord: Coord): boolean;
  isInWater(coord: Coord): boolean;
  isDense(coord: Coord): boolean;
  elevationAt(coord: Coord): number;
  terrainAt(coord: Coord): TerrainClass;
}

function clampNumber(value: number, min: number, max: number): number {
  if (!Number.isFinite(value)) return min;
  return Math.min(max, Math.max(min, value));
}

interface TerrainGrid {
  readonly lngs: ReadonlyArray<number>;
  readonly lats: ReadonlyArray<number>;
  readonly byKey: ReadonlyMap<string, TerrainSample>;
}

function buildTerrainGrid(region: RegionData | null): TerrainGrid | null {
  if (!region || region.terrain.length === 0) return null;
  const lngs = [...new Set(region.terrain.map((sample) => sample.coord.lng))].sort((a, b) => a - b);
  const lats = [...new Set(region.terrain.map((sample) => sample.coord.lat))].sort((a, b) => a - b);
  const byKey = new Map(region.terrain.map((sample) => [`${sample.coord.lng},${sample.coord.lat}`, sample]));
  return { lngs, lats, byKey };
}

function nearestAxisIndex(values: ReadonlyArray<number>, value: number): number {
  let low = 0;
  let high = values.length - 1;
  while (low < high) {
    const mid = (low + high) >> 1;
    if ((values[mid] as number) < value) low = mid + 1;
    else high = mid;
  }
  if (low > 0 && Math.abs((values[low - 1] as number) - value) <= Math.abs((values[low] as number) - value)) {
    return low - 1;
  }
  return Math.min(low, values.length - 1);
}

function nearestTerrainSample(region: RegionData | null, coord: Coord, grid: TerrainGrid | null): TerrainSample | null {
  if (!region || region.terrain.length === 0) return null;
  if (!grid) return region.terrain[0] ?? null;
  const ix = nearestAxisIndex(grid.lngs, coord.lng);
  const iy = nearestAxisIndex(grid.lats, coord.lat);
  const candidates: TerrainSample[] = [];
  for (const lng of [grid.lngs[ix], grid.lngs[Math.min(ix + 1, grid.lngs.length - 1)]]) {
    for (const lat of [grid.lats[iy], grid.lats[Math.min(iy + 1, grid.lats.length - 1)]]) {
      const sample = grid.byKey.get(`${lng},${lat}`);
      if (sample) candidates.push(sample);
    }
  }
  if (candidates.length === 0) return region.terrain[0] ?? null;
  let best = candidates[0] as TerrainSample;
  let bestDist = Number.POSITIVE_INFINITY;
  for (const sample of candidates) {
    const dl = coord.lng - sample.coord.lng;
    const da = coord.lat - sample.coord.lat;
    const d = dl * dl + da * da;
    if (d < bestDist) {
      bestDist = d;
      best = sample;
    }
  }
  return best;
}

/** Interpolasi bilinear elevasi dari grid sampel terdekat (menghindari lompatan nearest-neighbor). */
function interpolatedElevationM(region: RegionData | null, coord: Coord, grid: TerrainGrid | null): number | null {
  if (!region || region.terrain.length === 0) return null;
  const lngs = grid?.lngs ?? [...new Set(region.terrain.map((sample) => sample.coord.lng))].sort((a, b) => a - b);
  const lats = grid?.lats ?? [...new Set(region.terrain.map((sample) => sample.coord.lat))].sort((a, b) => a - b);
  if (lngs.length < 2 || lats.length < 2) {
    const nearest = nearestTerrainSample(region, coord, grid);
    return nearest ? nearest.elevationM : null;
  }
  const byCoord = grid?.byKey
    ? new Map([...grid.byKey.entries()].map(([key, sample]) => [key, sample.elevationM]))
    : new Map(region.terrain.map((sample) => [`${sample.coord.lng},${sample.coord.lat}`, sample.elevationM]));
  const lng = clampNumber(coord.lng, lngs[0] as number, lngs[lngs.length - 1] as number);
  const lat = clampNumber(coord.lat, lats[0] as number, lats[lats.length - 1] as number);
  let ix = lngs.length - 2;
  while (ix > 0 && (lngs[ix] as number) > lng) ix -= 1;
  let iy = lats.length - 2;
  while (iy > 0 && (lats[iy] as number) > lat) iy -= 1;
  const x0 = lngs[ix] as number;
  const x1 = lngs[ix + 1] as number;
  const y0 = lats[iy] as number;
  const y1 = lats[iy + 1] as number;
  const q00 = byCoord.get(`${x0},${y0}`) ?? nearestTerrainSample(region, coord, grid)?.elevationM ?? 0;
  const q10 = byCoord.get(`${x1},${y0}`) ?? q00;
  const q01 = byCoord.get(`${x0},${y1}`) ?? q00;
  const q11 = byCoord.get(`${x1},${y1}`) ?? q00;
  const dx = x1 - x0 || 1;
  const dy = y1 - y0 || 1;
  const tx = (lng - x0) / dx;
  const ty = (lat - y0) / dy;
  return q00 * (1 - tx) * (1 - ty) + q10 * tx * (1 - ty) + q01 * (1 - tx) * ty + q11 * tx * ty;
}

function nearestZoneIsDense(region: RegionData | null, coord: Coord): boolean {
  if (!region) return false;
  for (const zone of region.zones) {
    if (zone.population < DENSE_ZONE_POPULATION_THRESHOLD) continue;
    if (pointInRing(coord, zone.polygon)) return true;
  }
  return false;
}

export function createRegionProbe(region: RegionData | null): TerrainProbe {
  const grid = buildTerrainGrid(region);
  const geo = region?.geo;
  const landRings = geo?.land ?? [];
  const waterRings = geo?.water ?? [];
  const denseRings = geo?.dense ?? [];
  const bbox: BBox | null = region?.meta.bbox ?? null;

  const isInsideRegion = (coord: Coord): boolean => {
    if (!bbox) return true;
    return coord.lng >= bbox[0] && coord.lng <= bbox[2] && coord.lat >= bbox[1] && coord.lat <= bbox[3];
  };

  const isInWater = (coord: Coord): boolean => {
    if (waterRings.length > 0) {
      if (!pointInAnyRing(coord, waterRings)) return false;
      if (landRings.length > 0 && pointInAnyRing(coord, landRings)) return false;
      return true;
    }
    if (landRings.length > 0) return !pointInAnyRing(coord, landRings);
    const t = nearestTerrainSample(region, coord, grid);
    if (t === null) return false;
    const elev = interpolatedElevationM(region, coord, grid) ?? t.elevationM;
    return elev <= 0;
  };

  const isDense = (coord: Coord): boolean => {
    if (denseRings.length > 0) return pointInAnyRing(coord, denseRings);
    return nearestZoneIsDense(region, coord);
  };

  const elevationAt = (coord: Coord): number => {
    const interpolated = interpolatedElevationM(region, coord, grid);
    if (interpolated !== null) return interpolated;
    return nearestTerrainSample(region, coord, grid)?.elevationM ?? 0;
  };
  const terrainAt = (coord: Coord): TerrainClass => nearestTerrainSample(region, coord, grid)?.terrainClass ?? 'flat';

  const isOnLand = (coord: Coord): boolean => {
    if (landRings.length > 0) return pointInAnyRing(coord, landRings) && !isInWater(coord);
    if (!isInsideRegion(coord)) return false;
    return !isInWater(coord);
  };

  return {
    regionId: region?.id ?? null,
    bbox,
    isInsideRegion,
    isOnLand,
    isInWater,
    isDense,
    elevationAt,
    terrainAt,
    sample(coord: Coord): ProbeSample {
      const terrainClass = terrainAt(coord);
      const water = isInWater(coord);
      const dense = !water && isDense(coord);
      const terrain: TrackTerrainClass = dense ? 'dense' : terrainClass;
      return {
        terrain,
        terrainClass,
        elevationM: elevationAt(coord),
        isWater: water,
        isDense: dense,
        inRegion: isInsideRegion(coord),
      };
    },
  };
}

/** Jarak terdekat (meter) titik ke ring poligon (0 bila di dalam). */
export function distanceToRingsMeters(coord: Coord, rings: ReadonlyArray<ReadonlyArray<Coord>>): number {
  let best = Number.POSITIVE_INFINITY;
  for (const ring of rings) {
    if (pointInRing(coord, ring)) return 0;
    for (const point of ring) {
      const d = distanceMeters(coord, point);
      if (d < best) best = d;
    }
  }
  return best;
}
