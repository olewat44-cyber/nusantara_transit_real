/**
 * regions/index.ts — Daftar statis metadata wilayah R0–R12 (izin, nama, risiko, potensi).
 * Sumber angka tunggal: balance.ts. Tahap 1 hanya R0 yang dibuka untuk dimainkan.
 */

import { REGION_FOLDERS, REGION_METADATA, STARTING_REGION_ID } from '../balance';
import type { RegionId, RegionMetadata } from '../balance';

export interface RegionListEntry {
  readonly metadata: RegionMetadata;
  readonly folder: string;
  /** Hanya R0 yang tersedia pada Tahap 1. */
  readonly availableInPhase1: boolean;
}

export const REGIONS: ReadonlyArray<RegionListEntry> = REGION_METADATA.map((metadata) => ({
  metadata,
  folder: REGION_FOLDERS[metadata.id],
  availableInPhase1: metadata.id === STARTING_REGION_ID,
}));

export function getRegionMetadata(id: RegionId): RegionMetadata | null {
  return REGION_METADATA.find((region) => region.id === id) ?? null;
}

export function getRegionFolder(id: RegionId): string {
  return REGION_FOLDERS[id];
}

/** Path publik dataset wilayah (relatif terhadap root situs). */
export function getRegionDataPath(id: RegionId): string {
  return `/data/regions/${REGION_FOLDERS[id]}`;
}

export function isRegionId(value: unknown): value is RegionId {
  return typeof value === 'string' && REGION_METADATA.some((region) => region.id === value);
}

export { REGION_METADATA, REGION_FOLDERS, STARTING_REGION_ID };
