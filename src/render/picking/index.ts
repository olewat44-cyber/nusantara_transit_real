/**
 * picking/index.ts — Picking fitur jaringan pemain (rel, stasiun, depo, wesel).
 * Menerima hasil queryRenderedFeatures MapLibre secara struktural (tanpa impor runtime MapLibre).
 */

export type NetworkPickKind = 'segment' | 'station' | 'depot' | 'switch' | 'gardu' | 'sensor';

export interface NetworkPick {
  readonly kind: NetworkPickKind;
  readonly id: string;
}

export interface PickableFeature {
  readonly layer: { readonly id: string };
  readonly properties?: Readonly<Record<string, unknown>> | null;
}

const LAYER_KIND: Readonly<Record<string, NetworkPickKind>> = {
  'nt-segments': 'segment',
  'nt-segments-constructing': 'segment',
  'nt-segments-upgrading': 'segment',
  'nt-segments-disconnected': 'segment',
  'nt-segments-double-center': 'segment',
  'nt-segments-laa-powered': 'segment',
  'nt-segments-laa-unpowered': 'segment',
  'nt-segments-laa-constructing': 'segment',
  'nt-segments-fault': 'segment',
  'nt-stations': 'station',
  'nt-depots': 'depot',
  'nt-switches': 'switch',
  'nt-gardus': 'gardu',
  'nt-sensors': 'sensor',
};

/** Ambil fitur jaringan teratas dari daftar fitur ter-render (urutan teratas dulu). */
export function pickNetworkEntity(features: ReadonlyArray<PickableFeature>): NetworkPick | null {
  for (const feature of features) {
    const kind = LAYER_KIND[feature.layer.id];
    if (!kind) continue;
    const id = feature.properties?.['id'];
    if (typeof id === 'string' && id.length > 0) return { kind, id };
  }
  return null;
}

/** Toleransi klik (piksel) di sekitar titik klik agar rel tipis tetap mudah dipilih (zoom 9–18). */
export const NETWORK_PICK_TOLERANCE_PX = 11;

/** Toleransi klik ikon/node depo (lebih longgar agar mudah dipilih di zoom 9–18). */
export const DEPOT_PICK_TOLERANCE_PX = 14;

/** Layer detail persinyalan yang memuat geometri depo (leher, jalur simpan hijau, buffer, wesel). */
export const DETAIL_DEPOT_PICK_LAYERS: ReadonlyArray<string> = [
  'nt-sigdetail-fills',
  'nt-sigdetail-station-casing',
  'nt-sigdetail-station-rail',
  'nt-sigdetail-buffer',
  'nt-sigdetail-turnout',
];

/** Ambil pick depo dari fitur layer detail (properti `depotId`). */
export function pickDepotFromDetail(features: ReadonlyArray<PickableFeature>): NetworkPick | null {
  for (const feature of features) {
    if (!DETAIL_DEPOT_PICK_LAYERS.includes(feature.layer.id)) continue;
    const depotId = feature.properties?.['depotId'];
    if (typeof depotId === 'string' && depotId.length > 0) return { kind: 'depot', id: depotId };
  }
  return null;
}

/**
 * Picking gabungan dengan prioritas depo:
 * 1. Point station/depo (ikon & node) → station dulu, lalu depot.
 * 2. Geometri detail depo (jalur simpan hijau/leher/buffer/wesel) → depot.
 * 3. Fitur jaringan lain (segmen, wesel, gardu, sensor) → pickNetworkEntity.
 */
export function pickNetworkEntityWithDepot(
  pointFeatures: ReadonlyArray<PickableFeature>,
  networkFeatures: ReadonlyArray<PickableFeature> = [],
  detailFeatures: ReadonlyArray<PickableFeature> = [],
): NetworkPick | null {
  for (const feature of pointFeatures) {
    if (feature.layer.id !== 'nt-stations') continue;
    const id = feature.properties?.['id'];
    if (typeof id === 'string' && id.length > 0) return { kind: 'station', id };
  }
  for (const feature of pointFeatures) {
    if (feature.layer.id !== 'nt-depots') continue;
    const id = feature.properties?.['id'];
    if (typeof id === 'string' && id.length > 0) return { kind: 'depot', id };
  }
  const detailDepot = pickDepotFromDetail(detailFeatures);
  if (detailDepot) return detailDepot;
  return pickNetworkEntity(networkFeatures);
}

/** Kotak query (bbox piksel) di sekitar titik klik untuk queryRenderedFeatures. */
export function pickBoxAround(
  x: number,
  y: number,
  tolerancePx: number = NETWORK_PICK_TOLERANCE_PX,
): [[number, number], [number, number]] {
  const tol = Number.isFinite(tolerancePx) ? Math.max(0, tolerancePx) : NETWORK_PICK_TOLERANCE_PX;
  return [
    [x - tol, y - tol],
    [x + tol, y + tol],
  ];
}
