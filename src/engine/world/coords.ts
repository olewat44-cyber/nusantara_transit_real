/**
 * coords.ts — Geodesi dasar & proyeksi lokal (murni, tanpa DOM).
 * Dipakai SYS-02: haversine, bearing, proyeksi meter lokal, cek bbox.
 */

import type { BBox, Coord } from '../types';

/** Radius rata-rata bumi (meter, IUGG). */
export const EARTH_RADIUS_M = 6_371_008.8;
const DEG_TO_RAD = Math.PI / 180;
const RAD_TO_DEG = 180 / Math.PI;

function toRad(deg: number): number {
  return deg * DEG_TO_RAD;
}

/** Jarak lingkaran besar (haversine) dalam meter. */
export function haversineMeters(a: Coord, b: Coord): number {
  const dLat = toRad(b.lat - a.lat);
  const dLng = toRad(b.lng - a.lng);
  const lat1 = toRad(a.lat);
  const lat2 = toRad(b.lat);
  const sinDLat = Math.sin(dLat / 2);
  const sinDLng = Math.sin(dLng / 2);
  const h = sinDLat * sinDLat + Math.cos(lat1) * Math.cos(lat2) * sinDLng * sinDLng;
  return 2 * EARTH_RADIUS_M * Math.asin(Math.min(1, Math.sqrt(h)));
}

/** Jarak haversine dalam kilometer. */
export function haversineKm(a: Coord, b: Coord): number {
  return haversineMeters(a, b) / 1000;
}

/** Bearing awal dari a ke b dalam derajat [0, 360). */
export function bearingDeg(a: Coord, b: Coord): number {
  const lat1 = toRad(a.lat);
  const lat2 = toRad(b.lat);
  const dLng = toRad(b.lng - a.lng);
  const y = Math.sin(dLng) * Math.cos(lat2);
  const x = Math.cos(lat1) * Math.sin(lat2) - Math.sin(lat1) * Math.cos(lat2) * Math.cos(dLng);
  return (Math.atan2(y, x) * RAD_TO_DEG + 360) % 360;
}

export interface LocalPoint {
  /** Meter ke timur dari origin. */
  readonly x: number;
  /** Meter ke utara dari origin. */
  readonly y: number;
}

/** Proyeksi lokal equirectangular (meter) terhadap origin; akurat untuk skala kota. */
export function projectLocalMeters(origin: Coord, point: Coord): LocalPoint {
  const latRad = toRad(origin.lat);
  const metersPerDegLat = EARTH_RADIUS_M * DEG_TO_RAD;
  const metersPerDegLng = EARTH_RADIUS_M * DEG_TO_RAD * Math.cos(latRad);
  return {
    x: (point.lng - origin.lng) * metersPerDegLng,
    y: (point.lat - origin.lat) * metersPerDegLat,
  };
}

/** Kebalikan proyeksi lokal: meter relatif origin → koordinat. */
export function unprojectLocalMeters(origin: Coord, local: LocalPoint): Coord {
  const latRad = toRad(origin.lat);
  const metersPerDegLat = EARTH_RADIUS_M * DEG_TO_RAD;
  const metersPerDegLng = EARTH_RADIUS_M * DEG_TO_RAD * Math.cos(latRad);
  return {
    lng: origin.lng + local.x / metersPerDegLng,
    lat: origin.lat + local.y / metersPerDegLat,
  };
}

export function isCoordInBbox(coord: Coord, bbox: BBox): boolean {
  const [minLng, minLat, maxLng, maxLat] = bbox;
  return coord.lng >= minLng && coord.lng <= maxLng && coord.lat >= minLat && coord.lat <= maxLat;
}

export function bboxCenter(bbox: BBox): Coord {
  const [minLng, minLat, maxLng, maxLat] = bbox;
  return { lng: (minLng + maxLng) / 2, lat: (minLat + maxLat) / 2 };
}

/** Luas bounding box dalam km² (aproksimasi equirectangular). */
export function bboxAreaKm2(bbox: BBox): number {
  const [minLng, minLat, maxLng, maxLat] = bbox;
  const midLat = toRad((minLat + maxLat) / 2);
  const widthKm = ((maxLng - minLng) * DEG_TO_RAD * EARTH_RADIUS_M * Math.cos(midLat)) / 1000;
  const heightKm = ((maxLat - minLat) * DEG_TO_RAD * EARTH_RADIUS_M) / 1000;
  return Math.abs(widthKm * heightKm);
}
