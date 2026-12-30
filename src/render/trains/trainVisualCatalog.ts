/**
 * trains/trainVisualCatalog.ts — SATU-SATUNYA sumber warna & dimensi visual kereta (Tahap 4B1).
 *
 * Dipakai bersama oleh 2D Dekat dan 3D Dekat agar toggle 2D ↔ 3D tidak membuat posisi/warna
 * melompat. Tidak ada impor engine runtime: seluruh angka visual hidup di sini.
 *
 * Aturan wajib: `leadColor` (lokomotif/kabin penggerak) HARUS kontras jelas terhadap
 * `carColor` (gerbong penumpang / kereta tengah) — dicek tes otomatis.
 */

import type { TrainCarRole, TrainCategory, TrainModelId } from './types';

export interface TrainCarSpec {
  readonly role: TrainCarRole;
  readonly lengthM: number;
  readonly widthM: number;
  readonly heightM: number;
  readonly color: string;
  readonly accentColor: string;
}

export interface TrainModelVisual {
  readonly modelId: TrainModelId;
  readonly category: TrainCategory;
  /** Nama pendek untuk kartu info / legenda. */
  readonly label: string;
  readonly leadColor: string;
  readonly carColor: string;
  readonly accentColor: string;
  /** Celah sambungan kopler antar kereta (meter). */
  readonly couplerGapM: number;
  readonly lead: TrainCarSpec;
  readonly car: TrainCarSpec;
  /**
   * `coaches`: 1 lokomotif + N gerbong; `formation`: N kereta (kabin di kedua ujung);
   * `single`: 1 unit; `coach_only`: N gerbong penumpang lepas tanpa lokomotif.
   */
  readonly carCountMode: 'coaches' | 'formation' | 'single' | 'coach_only';
  readonly minCars: number;
  readonly maxCars: number;
  readonly defaultCars: number;
}

/** Warna aksen ring/badge 2D Jauh per kategori. */
export const TRAIN_CATEGORY_RING_COLOR: Readonly<Record<TrainCategory, string>> = {
  diesel: '#2563EB',
  krl: '#0EA5E9',
  coach: '#65A30D',
  support: '#D97706',
};

/** Warna teks label per kategori (dipakai di 2D Jauh & 2D Dekat). */
export const TRAIN_CATEGORY_LABEL_COLOR: Readonly<Record<TrainCategory, string>> = {
  diesel: '#1D4ED8',
  krl: '#0369A1',
  coach: '#3F6212',
  support: '#B45309',
};

/** Subtle outline gelap agar kotak 2D terang (putih) tetap terbaca di atas peta putih. */
export const TRAIN_OUTLINE_COLOR = '#0F172A';

function car(
  role: TrainCarRole,
  lengthM: number,
  widthM: number,
  heightM: number,
  color: string,
  accentColor: string,
): TrainCarSpec {
  return { role, lengthM, widthM, heightM, color, accentColor };
}

/**
 * Katalog 8 model armada. Lebar dijaga jauh di bawah `DETAIL_LANE_HALF_SPACING_M * 1.45`
 * (24 × 1.45 = 34.8 m) sehingga tidak pernah menyenggol lajur sebelah di jalur ganda.
 */
export const TRAIN_VISUAL_CATALOG: Readonly<Record<TrainModelId, TrainModelVisual>> = {
  CC201: {
    modelId: 'CC201',
    category: 'diesel',
    label: 'CC201',
    leadColor: '#16A34A',
    carColor: '#A3E635',
    accentColor: '#065F46',
    couplerGapM: 1.4,
    lead: car('locomotive', 16.0, 4.2, 4.0, '#16A34A', '#065F46'),
    car: car('coach', 24.0, 4.4, 4.2, '#A3E635', '#3F6212'),
    carCountMode: 'coaches',
    minCars: 0,
    maxCars: 8,
    defaultCars: 4,
  },
  CC203: {
    modelId: 'CC203',
    category: 'diesel',
    label: 'CC203',
    leadColor: '#0D9488',
    carColor: '#99F6E4',
    accentColor: '#115E59',
    couplerGapM: 1.4,
    lead: car('locomotive', 16.5, 4.2, 4.0, '#0D9488', '#115E59'),
    car: car('coach', 24.0, 4.4, 4.2, '#99F6E4', '#0F766E'),
    carCountMode: 'coaches',
    minCars: 0,
    maxCars: 12,
    defaultCars: 6,
  },
  CC206: {
    modelId: 'CC206',
    category: 'diesel',
    label: 'CC206',
    leadColor: '#15803D',
    carColor: '#BEF264',
    accentColor: '#166534',
    couplerGapM: 1.4,
    lead: car('locomotive', 19.0, 4.4, 4.2, '#15803D', '#166534'),
    car: car('coach', 24.0, 4.4, 4.2, '#BEF264', '#4D7C0F'),
    carCountMode: 'coaches',
    minCars: 0,
    maxCars: 16,
    defaultCars: 8,
  },
  JR205: {
    modelId: 'JR205',
    category: 'krl',
    label: 'JR205',
    leadColor: '#1D4ED8',
    carColor: '#E2E8F0',
    accentColor: '#FBBF24',
    couplerGapM: 1.5,
    lead: car('cab', 20.0, 4.2, 4.0, '#1D4ED8', '#FBBF24'),
    car: car('middle', 20.0, 4.2, 4.0, '#E2E8F0', '#FBBF24'),
    carCountMode: 'formation',
    minCars: 4,
    maxCars: 12,
    defaultCars: 8,
  },
  CLI125: {
    modelId: 'CLI125',
    category: 'krl',
    label: 'CLI-125',
    leadColor: '#0284C7',
    carColor: '#F8FAFC',
    accentColor: '#DC2626',
    couplerGapM: 1.5,
    lead: car('cab', 22.5, 4.2, 4.0, '#0284C7', '#DC2626'),
    car: car('middle', 22.0, 4.2, 4.0, '#F8FAFC', '#DC2626'),
    carCountMode: 'formation',
    minCars: 8,
    maxCars: 12,
    defaultCars: 8,
  },
  K3_COACH: {
    modelId: 'K3_COACH',
    category: 'coach',
    label: 'K3 (Ekonomi)',
    leadColor: '#A3E635',
    carColor: '#A3E635',
    accentColor: '#3F6212',
    couplerGapM: 1.4,
    lead: car('coach', 24.0, 4.4, 4.2, '#A3E635', '#3F6212'),
    car: car('coach', 24.0, 4.4, 4.2, '#A3E635', '#3F6212'),
    carCountMode: 'coach_only',
    minCars: 1,
    maxCars: 8,
    defaultCars: 1,
  },
  K1_COACH: {
    modelId: 'K1_COACH',
    category: 'coach',
    label: 'K1 (Eksekutif)',
    leadColor: '#FDE68A',
    carColor: '#FDE68A',
    accentColor: '#92400E',
    couplerGapM: 1.4,
    lead: car('coach', 24.0, 4.4, 4.2, '#FDE68A', '#92400E'),
    car: car('coach', 24.0, 4.4, 4.2, '#FDE68A', '#92400E'),
    carCountMode: 'coach_only',
    minCars: 1,
    maxCars: 8,
    defaultCars: 1,
  },
  KRD_NR: {
    modelId: 'KRD_NR',
    category: 'support',
    label: 'KRD NR',
    leadColor: '#EA580C',
    carColor: '#FDBA74',
    accentColor: '#FACC15',
    couplerGapM: 1.4,
    lead: car('railcar', 20.0, 4.0, 4.2, '#EA580C', '#FACC15'),
    car: car('railcar', 20.0, 4.0, 4.2, '#EA580C', '#FACC15'),
    carCountMode: 'single',
    minCars: 1,
    maxCars: 1,
    defaultCars: 1,
  },
  KUJR: {
    modelId: 'KUJR',
    category: 'support',
    label: 'KUJR',
    leadColor: '#EAB308',
    carColor: '#FDE68A',
    accentColor: '#1E293B',
    couplerGapM: 1.4,
    lead: car('railcar', 17.0, 4.0, 4.4, '#EAB308', '#1E293B'),
    car: car('railcar', 17.0, 4.0, 4.4, '#EAB308', '#1E293B'),
    carCountMode: 'single',
    minCars: 1,
    maxCars: 1,
    defaultCars: 1,
  },
  KIROW: {
    modelId: 'KIROW',
    category: 'support',
    label: 'Gerbong Kirow',
    leadColor: '#CA8A04',
    carColor: '#A16207',
    accentColor: '#1E293B',
    couplerGapM: 1.6,
    lead: car('crane', 22.0, 4.6, 4.2, '#CA8A04', '#1E293B'),
    car: car('crane', 22.0, 4.6, 4.2, '#CA8A04', '#1E293B'),
    carCountMode: 'single',
    minCars: 1,
    maxCars: 1,
    defaultCars: 1,
  },
};

/** Urutan katalog resmi (8 model) untuk dropdown Sandbox. */
export const TRAIN_VISUAL_MODEL_IDS: ReadonlyArray<TrainModelId> = [
  'CC201',
  'CC203',
  'CC206',
  'JR205',
  'CLI125',
  'KRD_NR',
  'KUJR',
  'KIROW',
];

export function trainVisualOf(modelId: string): TrainModelVisual {
  const found = (TRAIN_VISUAL_CATALOG as Record<string, TrainModelVisual | undefined>)[modelId];
  return found ?? TRAIN_VISUAL_CATALOG.CC201;
}

export function isTrainModelId(value: string): value is TrainModelId {
  return Object.prototype.hasOwnProperty.call(TRAIN_VISUAL_CATALOG, value);
}

/** Spesifikasi rangkaian: model + jumlah gerbong + opsi penarik KIROW & pengecil skala. */
export interface ConsistLayoutSpec {
  readonly modelId: TrainModelId;
  readonly coachCount: number;
  readonly attachedLocomotiveModelId?: TrainModelId | null;
  readonly isReversed?: boolean;
  readonly compactScale?: number;
}

function scaleCar(spec: TrainCarSpec, scale: number): TrainCarSpec {
  if (!Number.isFinite(scale) || scale <= 0 || scale === 1) return spec;
  return {
    ...spec,
    lengthM: spec.lengthM * scale,
    widthM: spec.widthM * scale,
  };
}

/** Celah kopler efektif (ikut mengecil saat `compactScale` < 1). */
export function consistCouplerGapM(spec: ConsistLayoutSpec): number {
  const visual = trainVisualOf(spec.modelId);
  const scale = spec.compactScale ?? 1;
  return visual.couplerGapM * (Number.isFinite(scale) && scale > 0 ? Math.min(1, scale) : 1);
}

/**
 * Susun daftar unit kereta (kepala → ekor) untuk sebuah rangkaian.
 * KIROW yang ditarik lokomotif: lokomotif di depan dengan warna aslinya, gerbong Kirow di belakang.
 */
export function buildConsistLayout(spec: ConsistLayoutSpec): ReadonlyArray<TrainCarSpec> {
  const visual = trainVisualOf(spec.modelId);
  const scale = Number.isFinite(spec.compactScale ?? 1) ? Math.max(0.2, spec.compactScale ?? 1) : 1;
  const lead = scaleCar(visual.lead, scale);
  const body = scaleCar(visual.car, scale);
  const rawCount = Number.isFinite(spec.coachCount) ? Math.round(spec.coachCount) : visual.defaultCars;
  const clamped = Math.max(visual.minCars, Math.min(visual.maxCars, rawCount));

  let cars: TrainCarSpec[];
  if (spec.modelId === 'KIROW') {
    const crane = { ...lead, role: 'crane' as const };
    const puller = spec.attachedLocomotiveModelId ? trainVisualOf(spec.attachedLocomotiveModelId) : null;
    cars = puller ? [scaleCar(puller.lead, scale), crane] : [crane];
  } else if (visual.carCountMode === 'coach_only') {
    // Gerbong penumpang lepas: N kotak gerbong tanpa lokomotif di depannya.
    cars = [];
    for (let i = 0; i < Math.max(1, clamped); i += 1) cars.push({ ...body, role: 'coach' });
  } else if (visual.carCountMode === 'coaches') {
    cars = [lead];
    for (let i = 0; i < clamped; i += 1) cars.push({ ...body, role: 'coach' });
  } else if (visual.carCountMode === 'formation') {
    const total = Math.max(2, clamped);
    cars = [{ ...lead, role: 'cab' }];
    for (let i = 0; i < total - 2; i += 1) cars.push({ ...body, role: 'middle' });
    cars.push({ ...lead, role: 'cab' });
  } else {
    cars = [{ ...lead, role: lead.role }];
  }
  if (spec.isReversed === true) cars = [...cars].reverse();
  return cars;
}

/** Panjang total rangkaian termasuk celah kopler (meter). */
export function consistTotalLengthM(spec: ConsistLayoutSpec): number {
  const cars = buildConsistLayout(spec);
  if (cars.length === 0) return 0;
  const gap = consistCouplerGapM(spec);
  return cars.reduce((sum, c) => sum + c.lengthM, 0) + gap * (cars.length - 1);
}

// ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━ Kontras warna ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━

function hexToRgb(hex: string): { readonly r: number; readonly g: number; readonly b: number } | null {
  const cleaned = hex.trim().replace('#', '');
  const value =
    cleaned.length === 3
      ? cleaned
          .split('')
          .map((c) => c + c)
          .join('')
      : cleaned;
  if (value.length !== 6) return null;
  const num = Number.parseInt(value, 16);
  if (!Number.isFinite(num)) return null;
  return { r: (num >> 16) & 255, g: (num >> 8) & 255, b: num & 255 };
}

function channelToLinear(channel: number): number {
  const c = channel / 255;
  return c <= 0.03928 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4);
}

/** Luminansi relatif (WCAG) sebuah warna hex — untuk uji kontras otomatis. */
export function relativeLuminance(hex: string): number {
  const rgb = hexToRgb(hex);
  if (!rgb) return 0;
  return 0.2126 * channelToLinear(rgb.r) + 0.7152 * channelToLinear(rgb.g) + 0.0722 * channelToLinear(rgb.b);
}

/** Selisih luminansi mutlak antara dua warna hex (0..1). */
export function luminanceDelta(a: string, b: string): number {
  return Math.abs(relativeLuminance(a) - relativeLuminance(b));
}
