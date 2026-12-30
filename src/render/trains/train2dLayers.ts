/**
 * trains/train2dLayers.ts — Layer MapLibre untuk kereta Mode 1 (2D Jauh) & Mode 2 (2D Dekat).
 *
 *  - 2D Jauh  : lingkaran putih + ring biru/amber + halo lembut + ikon muka kereta (badge).
 *  - 2D Dekat : satu poligon persegi panjang per gerbong (fill + outline), bukan 1 kotak panjang.
 *  - Label teks memakai overlay DOM ter-pool (`TrainLabelOverlay`) karena style peta repo
 *    tidak punya blok `glyphs` (symbol text-field tidak akan dirender).
 *
 * Zero alokasi per frame: seluruh isi GeoJSON hanya dibangun ulang saat data berubah.
 */

import type { GeoJSONSource, Map as MapLibreMap } from 'maplibre-gl';
import { metersPerDegLon, TRAIN_LABEL_MIN_ZOOM } from './trainGeometry';
import { TRAIN_CATEGORY_RING_COLOR } from './trainVisualCatalog';
import type { LngLat, PlacedCar, TrainCategory, TrainRenderMode } from './types';

const M_PER_DEG_LAT = 111_320;

export const TRAIN_2D_SOURCE_IDS = ['nt-trains-far', 'nt-trains-cars'] as const;

export const TRAIN_2D_LAYER_IDS = [
  'nt-trains-far-halo',
  'nt-trains-far-dot',
  'nt-trains-far-icon',
  'nt-trains-cars-fill',
  'nt-trains-cars-outline',
] as const;

const ICON_PREFIX = 'nt-train-glyph-';

export interface TrainBadgeInput {
  readonly consistId: string;
  readonly label: string;
  readonly category: TrainCategory;
  readonly lng: number;
  readonly lat: number;
}

export interface TrainCarFeatureInput {
  readonly consistId: string;
  readonly car: PlacedCar;
}

type GeoJsonGeometry =
  | { readonly type: 'Point'; readonly coordinates: [number, number] }
  | { readonly type: 'Polygon'; readonly coordinates: [number, number][][] };

interface TrainFeature {
  readonly type: 'Feature';
  readonly geometry: GeoJsonGeometry;
  readonly properties: Record<string, string | number | boolean | null>;
}

export interface TrainFeatureCollection {
  readonly type: 'FeatureCollection';
  readonly features: TrainFeature[];
}

function emptyCollection(): TrainFeatureCollection {
  return { type: 'FeatureCollection', features: [] };
}

/** Poligon kotak satu gerbong (mengikuti chord depan–belakang di atas rel). */
export function carFootprintPolygon(car: PlacedCar): [number, number][] {
  const front = car.frontLngLat;
  const rear = car.rearLngLat;
  const latRef = (front[1] + rear[1]) / 2;
  const mPerLon = metersPerDegLon(latRef);
  const dx = (front[0] - rear[0]) * mPerLon;
  const dy = (front[1] - rear[1]) * M_PER_DEG_LAT;
  const len = Math.hypot(dx, dy);
  const ux = len > 1e-9 ? dx / len : 0;
  const uy = len > 1e-9 ? dy / len : 1;
  const nx = -uy;
  const ny = ux;
  const half = car.widthM / 2;
  const corner = (base: LngLat, sign: 1 | -1): [number, number] => [
    base[0] + (sign * nx * half) / mPerLon,
    base[1] + (sign * ny * half) / M_PER_DEG_LAT,
  ];
  const fl = corner(front, 1);
  const fr = corner(front, -1);
  const rr = corner(rear, -1);
  const rl = corner(rear, 1);
  return [fl, fr, rr, rl, fl];
}

/** Koleksi titik badge untuk Mode 1 (2D Jauh). */
export function buildTrainBadgeCollection(badges: ReadonlyArray<TrainBadgeInput>): TrainFeatureCollection {
  if (badges.length === 0) return emptyCollection();
  const features: TrainFeature[] = badges.map((badge) => ({
    type: 'Feature',
    geometry: { type: 'Point', coordinates: [badge.lng, badge.lat] },
    properties: {
      kind: 'train',
      consistId: badge.consistId,
      label: badge.label,
      category: badge.category,
      ringColor: TRAIN_CATEGORY_RING_COLOR[badge.category],
      icon: `${ICON_PREFIX}${badge.category}`,
    },
  }));
  return { type: 'FeatureCollection', features };
}

/** Koleksi poligon per-gerbong untuk Mode 2 (2D Dekat). */
export function buildTrainCarCollection(cars: ReadonlyArray<TrainCarFeatureInput>): TrainFeatureCollection {
  if (cars.length === 0) return emptyCollection();
  const features: TrainFeature[] = cars.map(({ consistId, car }) => ({
    type: 'Feature',
    geometry: { type: 'Polygon', coordinates: [carFootprintPolygon(car)] },
    properties: {
      kind: 'train-car',
      consistId,
      modelId: car.modelId,
      role: car.role,
      isLead: car.isLead,
      color: car.color,
      accentColor: car.accentColor,
    },
  }));
  return { type: 'FeatureCollection', features };
}

// ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━ Ikon badge ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━

/**
 * Gambar ikon siluet muka kereta (vektor 2D via canvas) sekali saja per kategori.
 * Bila canvas tidak tersedia (mis. lingkungan uji), fungsi diam-diam tidak melakukan apa pun.
 */
function ensureTrainGlyphImages(map: MapLibreMap): void {
  if (typeof document === 'undefined') return;
  try {
    type AddImage = (
      id: string,
      image: { width: number; height: number; data: Uint8ClampedArray },
      options?: { pixelRatio?: number },
    ) => void;
    const addImage = (map as unknown as { addImage?: AddImage }).addImage?.bind(map);
    if (!addImage) return;
    for (const category of Object.keys(TRAIN_CATEGORY_RING_COLOR) as TrainCategory[]) {
      const id = `${ICON_PREFIX}${category}`;
      if (map.hasImage?.(id)) continue;
      const size = 44;
      const canvas = document.createElement('canvas');
      canvas.width = size;
      canvas.height = size;
      const ctx = canvas.getContext('2d');
      if (!ctx) continue;
      const color = TRAIN_CATEGORY_RING_COLOR[category];
      ctx.clearRect(0, 0, size, size);
      ctx.fillStyle = color;
      // Badan kereta (tampak depan) — membulat di atas, datar di bawah.
      ctx.beginPath();
      ctx.moveTo(size * 0.3, size * 0.84);
      ctx.lineTo(size * 0.3, size * 0.34);
      ctx.quadraticCurveTo(size * 0.3, size * 0.2, size * 0.44, size * 0.2);
      ctx.lineTo(size * 0.56, size * 0.2);
      ctx.quadraticCurveTo(size * 0.7, size * 0.2, size * 0.7, size * 0.34);
      ctx.lineTo(size * 0.7, size * 0.84);
      ctx.closePath();
      ctx.fill();
      // Kaca depan (lubang putih).
      ctx.fillStyle = '#FFFFFF';
      ctx.beginPath();
      ctx.roundRect(size * 0.36, size * 0.28, size * 0.28, size * 0.22, size * 0.05);
      ctx.fill();
      // Lampu depan.
      ctx.beginPath();
      ctx.arc(size * 0.4, size * 0.66, size * 0.045, 0, Math.PI * 2);
      ctx.arc(size * 0.6, size * 0.66, size * 0.045, 0, Math.PI * 2);
      ctx.fill();
      // Rel bawah.
      ctx.fillRect(size * 0.26, size * 0.84, size * 0.48, size * 0.05);
      const data = ctx.getImageData(0, 0, size, size);
      addImage(id, { width: size, height: size, data: data.data }, { pixelRatio: 2 });
    }
  } catch {
    // Ikon opsional: badge lingkaran tetap tampil tanpa ikon.
  }
}

// ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━ Tambah / perbarui ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━

/** Daftarkan source + layer kereta 2D (dipanggil sekali setelah style peta siap). */
export function addTrain2DLayers(map: MapLibreMap): void {
  if (!map.getSource('nt-trains-far')) {
    map.addSource('nt-trains-far', { type: 'geojson', data: emptyCollection() as never });
  }
  if (!map.getSource('nt-trains-cars')) {
    map.addSource('nt-trains-cars', { type: 'geojson', data: emptyCollection() as never });
  }
  ensureTrainGlyphImages(map);
  const layers: unknown[] = [
    {
      id: 'nt-trains-far-halo',
      type: 'circle',
      source: 'nt-trains-far',
      filter: ['==', ['get', 'kind'], 'train'],
      paint: {
        'circle-radius': 18,
        'circle-color': ['get', 'ringColor'],
        'circle-opacity': 0,
        'circle-pitch-alignment': 'viewport',
      },
      layout: { visibility: 'none' },
    },
    {
      id: 'nt-trains-far-dot',
      type: 'circle',
      source: 'nt-trains-far',
      filter: ['==', ['get', 'kind'], 'train'],
      paint: {
        'circle-radius': 12,
        'circle-color': '#FFFFFF',
        'circle-opacity': 0,
        'circle-stroke-color': ['get', 'ringColor'],
        'circle-stroke-opacity': 0,
        'circle-stroke-width': 3,
        'circle-pitch-alignment': 'viewport',
      },
      layout: { visibility: 'none' },
    },
    {
      id: 'nt-trains-far-icon',
      type: 'symbol',
      source: 'nt-trains-far',
      filter: ['==', ['get', 'kind'], 'train'],
      layout: {
        'icon-image': ['get', 'icon'],
        'icon-size': 0.01,
        'icon-opacity': 0,
        'icon-allow-overlap': true,
        'icon-ignore-placement': true,
        'icon-anchor': 'center',
        visibility: 'none',
      },
    },
    {
      id: 'nt-trains-cars-fill',
      type: 'fill',
      source: 'nt-trains-cars',
      filter: ['==', ['get', 'kind'], 'train-car'],
      paint: {
        'fill-color': ['get', 'color'],
        'fill-opacity': 0.96,
        'fill-antialias': true,
      },
      layout: { visibility: 'none' },
    },
    {
      id: 'nt-trains-cars-outline',
      type: 'line',
      source: 'nt-trains-cars',
      filter: ['==', ['get', 'kind'], 'train-car'],
      paint: {
        'line-color': '#0F172A',
        'line-width': 1,
        'line-opacity': 0.75,
      },
      layout: { visibility: 'none' },
    },
  ];
  for (const layer of layers) {
    try {
      map.addLayer(layer as never);
    } catch {
      // Layer ganda / belum siap: abaikan.
    }
  }
}

export interface Train2dUpdate {
  readonly badges: ReadonlyArray<TrainBadgeInput>;
  readonly cars: ReadonlyArray<TrainCarFeatureInput>;
  readonly mode: TrainRenderMode;
}

/** Perbarui isi GeoJSON + visibilitas layer sesuai mode visual aktif. */
export function updateTrain2DLayers(map: MapLibreMap, update: Train2dUpdate): void {
  const farVisible = update.mode === '2d-far';
  const closeVisible = update.mode === '2d-close';
  try {
    const farSource = map.getSource('nt-trains-far') as GeoJSONSource | undefined;
    farSource?.setData(buildTrainBadgeCollection(farVisible ? update.badges : []) as never);
    const carSource = map.getSource('nt-trains-cars') as GeoJSONSource | undefined;
    carSource?.setData(buildTrainCarCollection(closeVisible ? update.cars : []) as never);
  } catch {
    // Sumber belum siap.
  }
  for (const layerId of TRAIN_2D_LAYER_IDS) {
    try {
      if (!map.getLayer(layerId)) continue;
      const isCarLayer = layerId.startsWith('nt-trains-cars');
      const visible = isCarLayer ? closeVisible : farVisible;
      map.setLayoutProperty(layerId, 'visibility', visible ? 'visible' : 'none');
    } catch {
      // Layer belum siap.
    }
  }
}

/** Sembunyikan seluruh layer kereta 2D (dipakai saat Mode 3D aktif). */
export function hideTrain2DLayers(map: MapLibreMap): void {
  for (const layerId of TRAIN_2D_LAYER_IDS) {
    try {
      if (!map.getLayer(layerId)) continue;
      map.setLayoutProperty(layerId, 'visibility', 'none');
    } catch {
      // abaikan
    }
  }
}

// ━━━━━━━━━━━━━━━━━━━━━━━━━━ Overlay label DOM (text halo) ━━━━━━━━━━━━━━━━━━━━━━━━━

export interface TrainLabelItem {
  readonly id: string;
  readonly text: string;
  readonly lng: number;
  readonly lat: number;
  readonly color: string;
  /** Tahap 4B2-FIX — ikon badge & teks berada di SATU elemen (nol drift). */
  readonly ringColor?: string;
  readonly showBadge?: boolean;
}

interface LabelEntry {
  readonly el: HTMLElement;
  lastText: string;
  lastX: number;
  lastY: number;
  lastColor: string;
}

export interface TrainLabelViewport {
  readonly width: number;
  readonly height: number;
  readonly zoom: number;
  readonly mode: TrainRenderMode;
}

/**
 * Overlay DOM label nama kereta — pool per consistId, tanpa rebuild `innerHTML`,
 * `pointer-events: none`, halo putih tebal agar terbaca di atas tile peta putih.
 */
export class TrainLabelOverlay {
  private readonly root: HTMLDivElement;
  private readonly entries = new Map<string, LabelEntry>();

  constructor(container: HTMLElement) {
    this.root = document.createElement('div');
    this.root.className = 'nt-train-labels';
    this.root.setAttribute('aria-hidden', 'true');
    container.appendChild(this.root);
  }

  update(
    items: ReadonlyArray<TrainLabelItem>,
    project: (lng: number, lat: number) => { readonly x: number; readonly y: number } | null,
    viewport: TrainLabelViewport,
  ): void {
    if (viewport.zoom < TRAIN_LABEL_MIN_ZOOM) {
      this.clear();
      return;
    }
    const margin = 70;
    const placedBoxes: Array<{ x0: number; y0: number; x1: number; y1: number }> = [];
    const keep = new Set<string>();
    for (const item of items) {
      const point = project(item.lng, item.lat);
      if (!point || !Number.isFinite(point.x) || !Number.isFinite(point.y)) continue;
      if (
        point.x < -margin ||
        point.x > viewport.width + margin ||
        point.y < -margin ||
        point.y > viewport.height + margin
      ) {
        continue;
      }
      const x = Math.round(point.x);
      const y = Math.round(point.y);
      const halfW = Math.min(110, 12 + item.text.length * 3.2);
      const box = { x0: x - halfW, y0: y - 9, x1: x + halfW, y1: y + 9 };
      // Collision culling: label yang bertumpuk disembunyikan (badge lingkaran tetap tampil).
      if (placedBoxes.some((b) => box.x0 < b.x1 + 2 && box.x1 > b.x0 - 2 && box.y0 < b.y1 + 2 && box.y1 > b.y0 - 2)) {
        continue;
      }
      placedBoxes.push(box);
      keep.add(item.id);
      let entry = this.entries.get(item.id);
      if (!entry) {
        const el = document.createElement('div');
        el.className = 'nt-train-marker';
        const badge = document.createElement('span');
        badge.className = 'nt-train-badge';
        const glyph = document.createElement('span');
        glyph.className = 'nt-train-badge__glyph';
        badge.appendChild(glyph);
        const text = document.createElement('span');
        text.className = 'nt-train-label';
        el.appendChild(badge);
        el.appendChild(text);
        this.root.appendChild(el);
        entry = { el, lastText: '', lastX: Number.NaN, lastY: Number.NaN, lastColor: '' };
        this.entries.set(item.id, entry);
      }
      const badgeEl = entry.el.querySelector('.nt-train-badge') as HTMLElement | null;
      const textEl = entry.el.querySelector('.nt-train-label') as HTMLElement | null;
      if (badgeEl) {
        const ring = item.ringColor ?? item.color;
        if (badgeEl.dataset['ring'] !== ring) {
          badgeEl.dataset['ring'] = ring;
          badgeEl.style.borderColor = ring;
          badgeEl.style.setProperty('--nt-ring', ring);
        }
        const show = item.showBadge !== false;
        badgeEl.style.display = show ? 'inline-flex' : 'none';
      }
      if (textEl && entry.lastText !== item.text) {
        entry.lastText = item.text;
        textEl.textContent = item.text;
      }
      if (textEl && entry.lastColor !== item.color) {
        entry.lastColor = item.color;
        textEl.style.color = item.color;
      }
      if (entry.lastX !== x || entry.lastY !== y) {
        entry.lastX = x;
        entry.lastY = y;
        entry.el.style.left = `${x}px`;
        entry.el.style.top = `${y}px`;
      }
    }
    for (const [id, entry] of [...this.entries]) {
      if (keep.has(id)) continue;
      entry.el.remove();
      this.entries.delete(id);
    }
  }

  clear(): void {
    for (const entry of this.entries.values()) entry.el.remove();
    this.entries.clear();
  }

  destroy(): void {
    this.clear();
    try {
      this.root.remove();
    } catch {
      // abaikan
    }
  }
}

/** Warna ring badge 2D Jauh untuk sebuah kategori armada. */
export function ringColorOfCategory(category: TrainCategory): string {
  return TRAIN_CATEGORY_RING_COLOR[category];
}

// ━━━━━━━━━━━━━━━━━━━━━ 4B3-FIX4 — Kanvas 2D Dekat sinkron ━━━━━━━━━━━━━━━━━━━━━
// Kotak gerbong + label nama kereta digambar pada SATU kanvas 2D di frame rAF yang
// sama lewat `map.project()` → 0 lag antara kotak dan teks, 0 stutter worker MapLibre.

export interface TrainCloseLabelInput {
  readonly id: string;
  readonly text: string;
  readonly lng: number;
  readonly lat: number;
  readonly color: string;
}

interface ScreenPolygon {
  readonly consistId: string;
  readonly pts: Array<{ readonly x: number; readonly y: number }>;
}

function pointInPolygon(x: number, y: number, pts: ReadonlyArray<{ x: number; y: number }>): boolean {
  let inside = false;
  for (let i = 0, j = pts.length - 1; i < pts.length; j = i, i += 1) {
    const a = pts[i] as { x: number; y: number };
    const b = pts[j] as { x: number; y: number };
    const hit = a.y > y !== b.y > y && x < ((b.x - a.x) * (y - a.y)) / (b.y - a.y) + a.x;
    if (hit) inside = !inside;
  }
  return inside;
}

export class TrainCloseCanvasOverlay {
  private readonly canvas: HTMLCanvasElement;
  private readonly ctx: CanvasRenderingContext2D | null;
  private polygons: ScreenPolygon[] = [];
  private destroyed = false;

  constructor(container: HTMLElement) {
    this.canvas = document.createElement('canvas');
    this.canvas.className = 'nt-train-close-canvas';
    this.canvas.setAttribute('aria-hidden', 'true');
    container.appendChild(this.canvas);
    this.ctx = this.canvas.getContext('2d');
  }

  /** Gambar semua kotak gerbong + label secara sinkron (satu frame, satu kanvas). */
  draw(
    cars: ReadonlyArray<TrainCarFeatureInput>,
    labels: ReadonlyArray<TrainCloseLabelInput>,
    project: (lng: number, lat: number) => { readonly x: number; readonly y: number } | null,
    width: number,
    height: number,
  ): void {
    if (this.destroyed) return;
    const w = Math.max(1, Math.floor(width));
    const h = Math.max(1, Math.floor(height));
    const dpr = Math.min(2, typeof globalThis.devicePixelRatio === 'number' ? globalThis.devicePixelRatio : 1);
    if (this.canvas.width !== Math.floor(w * dpr) || this.canvas.height !== Math.floor(h * dpr)) {
      this.canvas.width = Math.floor(w * dpr);
      this.canvas.height = Math.floor(h * dpr);
      this.canvas.style.width = `${w}px`;
      this.canvas.style.height = `${h}px`;
    }
    this.canvas.style.display = 'block';
    const ctx = this.ctx;
    if (!ctx) return;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, w, h);
    const polygons: ScreenPolygon[] = [];
    // 1) Kotak tiap gerbong.
    for (const { consistId, car } of cars) {
      const ring = carFootprintPolygon(car);
      const pts: Array<{ x: number; y: number }> = [];
      for (const coord of ring) {
        const p = project(coord[0], coord[1]);
        if (p) pts.push(p);
      }
      if (pts.length < 3) continue;
      polygons.push({ consistId, pts });
      ctx.beginPath();
      ctx.moveTo(pts[0]!.x, pts[0]!.y);
      for (let i = 1; i < pts.length; i += 1) ctx.lineTo(pts[i]!.x, pts[i]!.y);
      ctx.closePath();
      ctx.fillStyle = car.color;
      ctx.fill();
      ctx.lineWidth = 1;
      ctx.strokeStyle = 'rgba(15,23,42,0.78)';
      ctx.stroke();
    }
    this.polygons = polygons;
    // 2) Label nama kereta — frame & koordinat yang sama persis (0 drift).
    for (const label of labels) {
      const p = project(label.lng, label.lat);
      if (!p) continue;
      ctx.font = '700 12px system-ui, -apple-system, "Segoe UI", sans-serif';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.lineJoin = 'round';
      ctx.lineWidth = 4;
      ctx.strokeStyle = 'rgba(255,255,255,0.96)';
      ctx.strokeText(label.text, p.x, p.y);
      ctx.fillStyle = label.color;
      ctx.fillText(label.text, p.x, p.y);
    }
  }

  clear(): void {
    this.polygons = [];
    if (this.destroyed) return;
    this.canvas.style.display = 'none';
    if (this.ctx) {
      this.ctx.setTransform(1, 0, 0, 1, 0, 0);
      this.ctx.clearRect(0, 0, this.canvas.width, this.canvas.height);
    }
  }

  /** Hit-test klik pada kotak gerbong yang terlihat (2D Dekat). */
  hitTest(x: number, y: number): string | null {
    for (const poly of this.polygons) {
      if (pointInPolygon(x, y, poly.pts)) return poly.consistId;
    }
    return null;
  }

  destroy(): void {
    if (this.destroyed) return;
    this.destroyed = true;
    this.polygons = [];
    try {
      this.canvas.remove();
    } catch {
      // abaikan
    }
  }
}
