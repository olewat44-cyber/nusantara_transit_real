/**
 * fleet/catalog.ts — Katalog armada Tahap 4A (3 kategori, 8 model) — murni.
 *
 * Seluruh angka berasal dari `balance.ts` (`FLEET_MODELS`); modul ini hanya menyusun
 * tampilan katalog + helper pencarian deterministik.
 */

import { FLEET_CATEGORIES, FLEET_MODELS, FLEET_MODEL_IDS } from '../balance';
import type { FleetCategory, FleetModelId, FleetModelSpec } from '../balance';

/** Urutan katalog resmi (8 model). */
export const FLEET_CATALOG: ReadonlyArray<FleetModelSpec> = FLEET_MODEL_IDS.map((id) => FLEET_MODELS[id]);

export interface FleetCategoryInfo {
  readonly id: FleetCategory;
  readonly label: string;
  readonly description: string;
}

export const FLEET_CATEGORY_INFO: Readonly<Record<FleetCategory, FleetCategoryInfo>> = {
  diesel: {
    id: 'diesel',
    label: 'Diesel',
    description: 'Lokomotif diesel — non-LAA, perlu gerbong penumpang atau menarik Gerbong Kereta Kirow.',
  },
  krl: {
    id: 'krl',
    label: 'KRL Listrik',
    description: 'KRL listrik — wajib LAA aktif & berdaya saat dioperasikan.',
  },
  coach: {
    id: 'coach',
    label: 'Gerbong Penumpang',
    description:
      'Gerbong terpisah dari lokomotif — dibeli & dirawat sendiri, lalu dirangkai (Rangkai Gerbong) ke lokomotif diesel.',
  },
  support: {
    id: 'support',
    label: 'Penolong & Perawatan',
    description: 'Unit penolong & perawatan: KRD NR, KUJR, dan Gerbong Kereta Kirow.',
  },
};

export const FLEET_CATEGORY_ORDER: ReadonlyArray<FleetCategory> = FLEET_CATEGORIES;

export function isFleetModelId(value: string): value is FleetModelId {
  return (FLEET_MODEL_IDS as ReadonlyArray<string>).includes(value);
}

export function getFleetModel(modelId: string): FleetModelSpec | null {
  return isFleetModelId(modelId) ? FLEET_MODELS[modelId] : null;
}

export function fleetModelsByCategory(category: FleetCategory): ReadonlyArray<FleetModelSpec> {
  return FLEET_CATALOG.filter((spec) => spec.category === category);
}

/** Nama tampilan model (fallback id bila tidak dikenal). */
export function fleetModelDisplayName(modelId: string): string {
  return getFleetModel(modelId)?.nama ?? modelId;
}

/** Stok impor tersisa untuk model berbatas stok (mis. JR205: 40 set). */
export function fleetRemainingStock(
  modelId: FleetModelId,
  usedStockByModel: Readonly<Record<string, number>>,
): number | null {
  const spec = FLEET_MODELS[modelId];
  if (!spec || spec.stockLimit === null) return null;
  const used = usedStockByModel[modelId] ?? 0;
  return Math.max(0, spec.stockLimit - used);
}
