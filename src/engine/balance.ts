/**
 * balance.ts — Semua konstanta gameplay acuan untuk Nusantara Transit.
 *
 * SINGLE SOURCE OF TRUTH: Tidak boleh ada magic numbers gameplay di modul lain.
 * Modul ini DILARANG mengimpor modul engine lain.
 *
 * @remarks Semua uang bertipe integer rupiah aman (|x| < Number.MAX_SAFE_INTEGER).
 */

// ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
// IDENTITAS APLIKASI & SKEMA
// ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━

export const GAME_VERSION = '0.4.0-phase4a';
export const SAVE_SCHEMA_VERSION = 9;

/**
 * Tahap 4B3 — skala waktu gerak kereta terpisah dari `PACE` konstruksi.
 * 1 tick = 6 dtk permainan; gerak dinas memakai dt*skala ini sehingga 100 km/j menempuh
 * ~10 km dalam ~45–65 dtk nyata di 1× (bukan 2 dtk). Konstruksi tidak terpengaruh.
 */
export const TRAIN_SIM_TIME_SCALE = 1 / 150;
export type TrainTimeScale = 'realistic' | 'medium' | 'fast';
export const TRAIN_TIME_SCALE_FACTORS: Readonly<Record<TrainTimeScale, number>> = {
  realistic: 1,
  medium: 2,
  fast: 4,
};
export const DEFAULT_TRAIN_TIME_SCALE: TrainTimeScale = 'realistic';
export function trainTimeScaleFactor(scale?: string | null): number {
  if (scale === 'medium') return TRAIN_TIME_SCALE_FACTORS.medium;
  if (scale === 'fast') return TRAIN_TIME_SCALE_FACTORS.fast;
  return TRAIN_TIME_SCALE_FACTORS.realistic;
}
export const DB_NAME = 'nusantara-transit';
export const DB_VERSION = 1;
export const COMPANY_NAME_DEFAULT = 'Nusantara Transit';
export const COMPANY_NAME_MAX_LEN = 32;
export const DEFAULT_SEED = 0x4e545241;
export const COMPANY_NAME_MIN_LEN = 1;

/** Batas aman integer rupiah (|x| < Number.MAX_SAFE_INTEGER). */
export const MONEY_MAX_SAFE = Number.MAX_SAFE_INTEGER - 1;

// ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
// WAKTU (SYS-01)
// ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━

/** Satuan satu tick dalam detik permainan. */
export const TICK_GAME_SEC = 6;
/** Tick per menit permainan. */
export const TICKS_PER_MIN = 10;
/** Tick per jam permainan. */
export const TICKS_PER_HOUR = 600;
/** Tick per hari permainan. */
export const TICKS_PER_DAY = 14_400;
/** Hari per bulan permainan. */
export const DAYS_PER_MONTH = 30;
/** Bulan per tahun permainan. */
export const MONTHS_PER_YEAR = 12;
/** Tick per bulan permainan (30 hari × 14.400 tick). */
export const TICKS_PER_MONTH = DAYS_PER_MONTH * TICKS_PER_DAY;
/** Tick per tahun permainan (12 bulan × 432.000 tick). */
export const TICKS_PER_YEAR = MONTHS_PER_YEAR * TICKS_PER_MONTH;

export const SECONDS_PER_MINUTE = 60;
export const MINUTES_PER_HOUR = 60;
export const HOURS_PER_DAY = 24;
export const SECONDS_PER_HOUR = SECONDS_PER_MINUTE * MINUTES_PER_HOUR;
export const SECONDS_PER_DAY = SECONDS_PER_HOUR * HOURS_PER_DAY;
export const DAYS_PER_WEEK = 7;
/** Bulan yang termasuk musim hujan (inklusif). */
export const RAINY_MONTHS_START = 11;
export const RAINY_MONTHS_END = 3;

/** Kecepatan simulasi minimum (0,5×). */
export const MIN_SPEED = 0.5;
/** Kecepatan simulasi maksimum (8×). */
export const MAX_SPEED = 8;
/** Kecepatan default saat permainan dimulai. */
export const DEFAULT_SPEED = 1;
/** Preset kecepatan cepat. */
export const SPEED_PRESETS = [1, 2, 4, 8] as const;
/** Langkah slider kecepatan. */
export const SPEED_SLIDER_STEP = 0.5;

/** Interval timer loop Worker (ms). */
export const WORKER_TICK_INTERVAL_MS = 33;
/** Interval kirim snapshot ke UI (ms) = 10 Hz. */
export const SNAPSHOT_INTERVAL_MS = 100;
/** Batas tunggu UI untuk commandResult (ms). */
export const COMMAND_TIMEOUT_MS = 500;
/** Clamp delta waktu nyata maksimal (ms) untuk mencegah spiral mati saat tab kembali dari hidden. */
export const MAX_DT_MS = 250;
/** Batas waktu kejar (catch-up) maksimal dalam ms nyata setelah tab kembali terlihat. */
export const MAX_CATCHUP_REAL_MS = 2_000;
/** Batas pengaman: maksimal tick yang diproses dalam satu langkah loop. */
export const MAX_TICKS_PER_STEP = 64;

/**
 * Pengali laju jam dasar in-game (PC-1). 2,5× lebih cepat dari laju awal (10 tick/dtk nyata).
 * TIDAK mengubah arti satu tick: tetap `TICK_GAME_SEC = 6` dtk permainan & `TICKS_PER_DAY = 14.400`.
 */
export const BASE_CLOCK_RATE_MULT = 2.5;
/** Tick per detik nyata pada kecepatan 1× (= 25; 432.000 tick = 288 menit nyata). */
export const TICKS_PER_REAL_SEC_AT_1X = 10 * BASE_CLOCK_RATE_MULT;
/** Detik nyata per tick pada kecepatan 1× (1 tick tiap 0,04 dtk nyata). */
export const REAL_SEC_PER_TICK_AT_1X = 1 / TICKS_PER_REAL_SEC_AT_1X;
/**
 * Faktor konversi waktu permainan per detik nyata pada 1×.
 * 25 tick per detik nyata × 6 dtk permainan = 150 dtk permainan per dtk nyata.
 * 1 hari permainan (14.400 tick) = 576 dtk nyata = 9,6 menit @1× (72 dtk = 1,2 menit @8×).
 */
export const GAME_SEC_PER_REAL_SEC_AT_1X = TICK_GAME_SEC * TICKS_PER_REAL_SEC_AT_1X;

// ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
// TEMPO PROYEK & PENGIRIMAN (PC-2) — terpisah dari fisika kereta
// ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━

/** Pilihan tempo durasi proyek konstruksi, upgrade, LAA, gardu, sensor, armada & perawatan. */
export type ProjectPace = 'fast' | 'normal' | 'realistic';
export const PROJECT_PACES: ReadonlyArray<ProjectPace> = ['fast', 'normal', 'realistic'];
/** Default baru: `fast` (4× lebih singkat dari durasi penuh). */
export const DEFAULT_PROJECT_PACE: ProjectPace = 'fast';
/** Pengali durasi proyek menurut tempo (SINGLE SOURCE untuk engine & UI). */
export const PROJECT_PACE_MULTIPLIERS: Readonly<Record<ProjectPace, number>> = {
  fast: 0.25,
  normal: 0.5,
  realistic: 1,
};

/** Normalisasi nilai tempo apa pun (save lama tanpa field → default `fast`). */
export function normalizeProjectPace(value: unknown): ProjectPace {
  if (value === 'fast' || value === 'normal' || value === 'realistic') return value;
  return DEFAULT_PROJECT_PACE;
}

/**
 * Tempo proyek aktif sebuah state permainan (save lama tanpa `settings` → default `fast`).
 * Bertipe struktural agar `balance.ts` tetap tidak mengimpor modul lain.
 */
export function projectPaceOf(state: {
  readonly settings?: { readonly projectPace?: ProjectPace };
} | null | undefined): ProjectPace {
  return normalizeProjectPace(state?.settings?.projectPace);
}

/** Pengali tempo (1 bila tidak dikenal). */
export function projectPaceMultiplier(pace?: ProjectPace | null): number {
  return PROJECT_PACE_MULTIPLIERS[normalizeProjectPace(pace)];
}

/** Rentangkan durasi hari menurut tempo proyek aktif. */
export function applyProjectPace(days: number, pace?: ProjectPace | null): number {
  const base = Number.isFinite(days) ? Math.max(0, days) : 0;
  return base * projectPaceMultiplier(pace);
}

/**
 * Hari proyek → tick menurut tempo aktif.
 * `instantConstruction` → 0; selain itu minimal 1 tick (proyek tidak pernah selesai di tick yang sama).
 */
export function projectPaceTicks(
  days: number,
  instantConstruction: boolean,
  pace?: ProjectPace | null,
): number {
  if (instantConstruction) return 0;
  const ticks = Math.round(applyProjectPace(days, pace) * TICKS_PER_DAY);
  return Math.max(1, ticks);
}

/** Batas proyek konstruksi berjalan bersamaan pada mode Normal. */
export const MAX_CONCURRENT_PROJECTS_NORMAL = 6;
/** Batas proyek konstruksi berjalan bersamaan pada mode Sandbox. */
export const MAX_CONCURRENT_PROJECTS_SANDBOX = 12;

/** Batas proyek `active` bersamaan (mode Normal 6, Sandbox 12). */
export function maxConcurrentProjects(
  mode: 'Normal' | 'Sandbox',
  instantConstruction: boolean,
): number {
  if (instantConstruction) return Number.POSITIVE_INFINITY;
  return mode === 'Sandbox' ? MAX_CONCURRENT_PROJECTS_SANDBOX : MAX_CONCURRENT_PROJECTS_NORMAL;
}

export const WEEKDAY_NAMES = [
  'Senin',
  'Selasa',
  'Rabu',
  'Kamis',
  'Jumat',
  'Sabtu',
  'Minggu',
] as const;

export const MONTH_NAMES = [
  'Januari',
  'Februari',
  'Maret',
  'April',
  'Mei',
  'Juni',
  'Juli',
  'Agustus',
  'September',
  'Oktober',
  'November',
  'Desember',
] as const;

export const SEASON_NAMES = { rainy: 'Hujan', dry: 'Kering' } as const;

// ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
// KESULITAN (Easy | Normal | Hard)
// ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━

export type Difficulty = 'Easy' | 'Normal' | 'Hard';
export const DIFFICULTIES = ['Easy', 'Normal', 'Hard'] as const;
export const DEFAULT_DIFFICULTY: Difficulty = 'Normal';

export interface DifficultyBalance {
  /** Modal awal (rupiah). */
  readonly initialMoney: number;
  readonly constructionMult: number;
  readonly trainPriceMult: number;
  readonly maintenanceMult: number;
  readonly salaryMult: number;
  readonly disruptionMult: number;
  readonly subsidyMult: number;
  readonly paxGrowthMult: number;
  readonly minorFaultMult: number;
  readonly disasterMult: number;
  readonly constructionTimeMult: number;
  readonly annualInterestRate: number;
  readonly debtLimitRatio: number;
  readonly debtLimitMin: number;
  readonly expansionLicenseCostMult: number;
}

export const DIFFICULTY_BALANCE: Record<Difficulty, DifficultyBalance> = {
  Easy: {
    initialMoney: 200_000_000_000_000,
    constructionMult: 0.75,
    trainPriceMult: 0.9,
    maintenanceMult: 0.8,
    salaryMult: 0.8,
    disruptionMult: 0.7,
    subsidyMult: 1.1,
    paxGrowthMult: 1.1,
    minorFaultMult: 0.75,
    disasterMult: 0.6,
    constructionTimeMult: 0.85,
    annualInterestRate: 0.06,
    debtLimitRatio: 0.35,
    debtLimitMin: 5_000_000_000_000,
    expansionLicenseCostMult: 0.9,
  },
  Normal: {
    initialMoney: 160_000_000_000_000,
    constructionMult: 1.0,
    trainPriceMult: 1.0,
    maintenanceMult: 1.0,
    salaryMult: 1.0,
    disruptionMult: 1.0,
    subsidyMult: 1.0,
    paxGrowthMult: 1.0,
    minorFaultMult: 1.0,
    disasterMult: 1.0,
    constructionTimeMult: 1.0,
    annualInterestRate: 0.09,
    debtLimitRatio: 0.25,
    debtLimitMin: 5_000_000_000_000,
    expansionLicenseCostMult: 1.0,
  },
  Hard: {
    initialMoney: 140_000_000_000_000,
    constructionMult: 1.3,
    trainPriceMult: 1.15,
    maintenanceMult: 1.25,
    salaryMult: 1.2,
    disruptionMult: 1.3,
    subsidyMult: 0.9,
    paxGrowthMult: 0.9,
    minorFaultMult: 1.25,
    disasterMult: 1.4,
    constructionTimeMult: 1.2,
    annualInterestRate: 0.13,
    debtLimitRatio: 0.15,
    debtLimitMin: 5_000_000_000_000,
    expansionLicenseCostMult: 1.15,
  },
} as const;

// ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
// AMPLOP ANGGARAN AWAL — pecahan eksak dari 160 (total selalu 100,00%)
// ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━

export const BUDGET_ENVELOPE_DENOMINATOR = 160;

/** Bagian (pembilang) amplop anggaran awal. Total pembilang = 160 = 100,00%. */
export const BUDGET_ENVELOPE = {
  rel: 42,
  stasiun: 28,
  armada: 30,
  laa: 25,
  depo: 6,
  operasional: 17,
  cadangan: 12,
} as const;

export type BudgetEnvelopeKey = keyof typeof BUDGET_ENVELOPE;

/** Pecahan desimal eksak tiap pos anggaran (pembilang / 160). */
export const BUDGET_ENVELOPE_FRACTIONS: Record<BudgetEnvelopeKey, number> = {
  rel: BUDGET_ENVELOPE.rel / BUDGET_ENVELOPE_DENOMINATOR,
  stasiun: BUDGET_ENVELOPE.stasiun / BUDGET_ENVELOPE_DENOMINATOR,
  armada: BUDGET_ENVELOPE.armada / BUDGET_ENVELOPE_DENOMINATOR,
  laa: BUDGET_ENVELOPE.laa / BUDGET_ENVELOPE_DENOMINATOR,
  depo: BUDGET_ENVELOPE.depo / BUDGET_ENVELOPE_DENOMINATOR,
  operasional: BUDGET_ENVELOPE.operasional / BUDGET_ENVELOPE_DENOMINATOR,
  cadangan: BUDGET_ENVELOPE.cadangan / BUDGET_ENVELOPE_DENOMINATOR,
};

// ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
// KOREKSI PENTING (WAJIB TERTANAM SEJAK TAHAP 1)
// ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━

/** Kelas kecepatan rel default (km/jam): 120 (bukan 100) agar R ≥ 500 m mendukung KAJJ 120 km/jam. */
export const DEFAULT_TRACK_SPEED_CLASS_KMH = 120;

/** Faktor waktu jenis konstruksi rel (terpisah dari faktor biaya). */
export const TRACK_CONSTRUCTION_TIME_FACTOR = {
  atGrade: 1.0,
  embankment: 1.1,
  bridge: 1.6,
  elevated: 1.8,
  tunnel: 2.2,
} as const;

/** Faktor biaya jenis konstruksi rel. */
export const TRACK_CONSTRUCTION_COST_FACTOR = {
  atGrade: 1.0,
  embankment: 1.15,
  bridge: 2.2,
  elevated: 3.0,
  tunnel: 4.5,
} as const;

/** Biaya dasar rel single track per kilometer (rupiah, Tahap 2). */
export const TRACK_BASE_COST_PER_KM = 700_000_000_000;
/** Biaya dasar rel double track per kilometer (rupiah, Tahap 2). */
export const TRACK_BASE_COST_PER_KM_DOUBLE = 1_250_000_000_000;
/** Biaya minimum satu proyek konstruksi rel (rupiah). */
export const TRACK_MIN_PROJECT_COST = 1_000_000_000;
/** Faktor hari jadwal referensi per km rel pada 1× (0,25 hari per km = 4 km/hari). */
export const TRACK_BASE_DAYS_PER_KM = 0.25;
/** Kecepatan konstruksi dasar rel (km per hari permainan). */
export const TRACK_BUILD_KM_PER_DAY = 4;
/** Waktu konstruksi minimum satu proyek rel (hari). */
export const TRACK_MIN_BUILD_DAYS = 0.25;

// ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
// PROFIL JAM PERMINTAAN (total tepat 100%)
// ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━

export type HourBand =
  | '00-05'
  | '05-06'
  | '06-07'
  | '07-08'
  | '08-09'
  | '09-12'
  | '12-16'
  | '16-17'
  | '17-18'
  | '18-19'
  | '19-00';

export const HOUR_BANDS: ReadonlyArray<HourBand> = [
  '00-05',
  '05-06',
  '06-07',
  '07-08',
  '08-09',
  '09-12',
  '12-16',
  '16-17',
  '17-18',
  '18-19',
  '19-00',
];

/** Peta jam (0–23) ke band profil permintaan. */
export const HOUR_BAND_BY_HOUR: ReadonlyArray<HourBand> = [
  '00-05',
  '00-05',
  '00-05',
  '00-05',
  '00-05',
  '05-06',
  '06-07',
  '07-08',
  '08-09',
  '09-12',
  '09-12',
  '09-12',
  '12-16',
  '12-16',
  '12-16',
  '12-16',
  '16-17',
  '17-18',
  '18-19',
  '19-00',
  '19-00',
  '19-00',
  '19-00',
  '19-00',
];

export interface DemandProfile {
  readonly tripRate: number;
  readonly bands: Readonly<Record<HourBand, number>>;
}

export const DEMAND_PROFILE_WEEKDAY: DemandProfile = {
  tripRate: 2.2,
  bands: {
    '00-05': 0.04,
    '05-06': 0.06,
    '06-07': 0.07,
    '07-08': 0.09,
    '08-09': 0.07,
    '09-12': 0.16,
    '12-16': 0.19,
    '16-17': 0.08,
    '17-18': 0.09,
    '18-19': 0.07,
    '19-00': 0.08,
  },
};

/** Pengali tripRate akhir pekan (1,54 = 0,70 × 2,2; JANGAN dikali 0,7 dua kali). */
export const WEEKEND_TRIP_RATE_MULT = 0.7;

export const DEMAND_PROFILE_WEEKEND: DemandProfile = {
  tripRate: DEMAND_PROFILE_WEEKDAY.tripRate * WEEKEND_TRIP_RATE_MULT,
  bands: {
    '00-05': 0.03,
    '05-06': 0.04,
    '06-07': 0.03,
    '07-08': 0.04,
    '08-09': 0.03,
    '09-12': 0.21,
    '12-16': 0.33,
    '16-17': 0.04,
    '17-18': 0.04,
    '18-19': 0.04,
    '19-00': 0.17,
  },
};

// ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
// POTENSI PENUMPANG WILAYAH (R0–R12)
// ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━

export type PassengerPotentialClass =
  | 'rendah'
  | 'rendahSedang'
  | 'sedang'
  | 'sedangTinggi'
  | 'tinggi'
  | 'sangatTinggi'
  | 'jakartaAcuan';

export const PASSENGER_POTENTIAL_MULT: Readonly<Record<PassengerPotentialClass, number>> = {
  rendah: 0.7,
  rendahSedang: 0.8,
  sedang: 0.9,
  sedangTinggi: 1.0,
  tinggi: 1.1,
  sangatTinggi: 1.3,
  jakartaAcuan: 1.0,
};

// ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
// PRESET SKENARIO
// ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━

export type BalancePreset = 'spec-exact' | 'calibrated';

/** Tahap 1 default: 'spec-exact'. Slot kalibrasi diisi pada Tahap 4–6. */
export const BALANCE_PRESET: BalancePreset = 'spec-exact';

/** Slot konfigurasi kalibrasi kontrak/mogok/bencana (disiapkan untuk Tahap 4–6). */
export interface CalibrationConfig {
  readonly contractPenaltyMult: number;
  readonly strikeProbabilityMult: number;
  readonly disasterDamageMult: number;
}

export const CALIBRATION_SLOTS: Readonly<Record<BalancePreset, CalibrationConfig>> = {
  'spec-exact': {
    contractPenaltyMult: 1.0,
    strikeProbabilityMult: 1.0,
    disasterDamageMult: 1.0,
  },
  calibrated: {
    contractPenaltyMult: 1.0,
    strikeProbabilityMult: 1.0,
    disasterDamageMult: 1.0,
  },
};

// ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
// AMBANG ELEVASI MEDAN [PROPOSED]
// ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━

/**
 * [PROPOSED] Ambang elevasi kelas medan (meter).
 * Klasifikasi berbasis elevasi + catatan kemiringan: kemiringan lokal > 15% di atas
 * hillyMaxM dapat dinaikkan ke gunung pada pipeline DEM (lihat DATA_PIPELINE.md).
 */
export interface TerrainElevationThresholds {
  readonly swampMaxM: number;
  readonly flatMaxM: number;
  readonly hillyMaxM: number;
  readonly mountainMinM: number;
}

export const TERRAIN_ELEVATION_THRESHOLDS: TerrainElevationThresholds = {
  swampMaxM: 3,
  flatMaxM: 50,
  hillyMaxM: 300,
  mountainMinM: 300,
};

/** Klasifikasi kelas medan dari elevasi (meter). */
export function classifyElevation(elevationM: number): 'swamp' | 'flat' | 'hilly' | 'mountain' {
  if (elevationM <= TERRAIN_ELEVATION_THRESHOLDS.swampMaxM) return 'swamp';
  if (elevationM <= TERRAIN_ELEVATION_THRESHOLDS.flatMaxM) return 'flat';
  if (elevationM < TERRAIN_ELEVATION_THRESHOLDS.mountainMinM) return 'hilly';
  return 'mountain';
}

// ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
// DAFTAR 13 WILAYAH (R0–R12)
// ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━

export type RegionId =
  | 'R0'
  | 'R1'
  | 'R2'
  | 'R3'
  | 'R4'
  | 'R5'
  | 'R6'
  | 'R7'
  | 'R8'
  | 'R9'
  | 'R10'
  | 'R11'
  | 'R12';

export interface RegionMetadata {
  readonly id: RegionId;
  readonly nama: string;
  /** Harga izin ekspansi pada kesulitan Normal (rupiah). R0 = 0 (wilayah awal). */
  readonly izinHargaNormal: number;
  readonly pendudukJuta: number;
  readonly kelasRisiko: 'rendah' | 'sedang' | 'tinggi';
  readonly potensiPenumpang: PassengerPotentialClass;
}

export const REGION_METADATA: ReadonlyArray<RegionMetadata> = [
  { id: 'R0', nama: 'Jabodetabek', izinHargaNormal: 0, pendudukJuta: 32.0, kelasRisiko: 'tinggi', potensiPenumpang: 'jakartaAcuan' },
  { id: 'R1', nama: 'Jawa Barat (Bandung Raya)', izinHargaNormal: 15_000_000_000_000, pendudukJuta: 8.0, kelasRisiko: 'sedang', potensiPenumpang: 'tinggi' },
  { id: 'R2', nama: 'Jawa Tengah (Semarang–Solo)', izinHargaNormal: 18_000_000_000_000, pendudukJuta: 7.5, kelasRisiko: 'sedang', potensiPenumpang: 'sedangTinggi' },
  { id: 'R3', nama: 'DI Yogyakarta', izinHargaNormal: 12_000_000_000_000, pendudukJuta: 3.7, kelasRisiko: 'rendah', potensiPenumpang: 'sedang' },
  { id: 'R4', nama: 'Jawa Timur (Surabaya)', izinHargaNormal: 20_000_000_000_000, pendudukJuta: 9.0, kelasRisiko: 'tinggi', potensiPenumpang: 'tinggi' },
  { id: 'R5', nama: 'Sumatera Utara (Medan)', izinHargaNormal: 22_000_000_000_000, pendudukJuta: 4.8, kelasRisiko: 'tinggi', potensiPenumpang: 'sedangTinggi' },
  { id: 'R6', nama: 'Sumatera Barat (Padang)', izinHargaNormal: 18_000_000_000_000, pendudukJuta: 4.0, kelasRisiko: 'sedang', potensiPenumpang: 'sedang' },
  { id: 'R7', nama: 'Riau (Pekanbaru)', izinHargaNormal: 20_000_000_000_000, pendudukJuta: 3.5, kelasRisiko: 'tinggi', potensiPenumpang: 'sedang' },
  { id: 'R8', nama: 'Kalimantan Selatan (Banjarmasin)', izinHargaNormal: 25_000_000_000_000, pendudukJuta: 4.2, kelasRisiko: 'tinggi', potensiPenumpang: 'sedangTinggi' },
  { id: 'R9', nama: 'Sulawesi Selatan (Makassar)', izinHargaNormal: 24_000_000_000_000, pendudukJuta: 4.5, kelasRisiko: 'tinggi', potensiPenumpang: 'sedangTinggi' },
  { id: 'R10', nama: 'Bali (Denpasar)', izinHargaNormal: 28_000_000_000_000, pendudukJuta: 4.3, kelasRisiko: 'tinggi', potensiPenumpang: 'tinggi' },
  { id: 'R11', nama: 'Nusa Tenggara Timur (Kupang)', izinHargaNormal: 30_000_000_000_000, pendudukJuta: 2.5, kelasRisiko: 'tinggi', potensiPenumpang: 'rendahSedang' },
  { id: 'R12', nama: 'Papua (Jayapura)', izinHargaNormal: 35_000_000_000_000, pendudukJuta: 2.1, kelasRisiko: 'tinggi', potensiPenumpang: 'rendah' },
] as const;

/** Folder dataset tiap wilayah di public/data/regions/. */
export const REGION_FOLDERS: Readonly<Record<RegionId, string>> = {
  R0: 'r0-jakarta',
  R1: 'r1-bandung',
  R2: 'r2-semarang-solo',
  R3: 'r3-yogyakarta',
  R4: 'r4-surabaya',
  R5: 'r5-medan',
  R6: 'r6-padang',
  R7: 'r7-pekanbaru',
  R8: 'r8-banjarmasin',
  R9: 'r9-makassar',
  R10: 'r10-denpasar',
  R11: 'r11-kupang',
  R12: 'r12-jayapura',
};

export const STARTING_REGION_ID: RegionId = 'R0';

// ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
// ARMADA, TARIF, SUBSIDI, INFRASTRUKTUR & RISIKO
// ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━

export type TrainTypeId = 'KRL_BJ' | 'KRL_LOKAL' | 'KAJJ';

export interface TrainTypeSpec {
  readonly id: TrainTypeId;
  readonly nama: string;
  /** Kapasitas penumpang per rangkaian. */
  readonly capacity: number;
  readonly maxSpeedKmh: number;
  /** Harga beli dasar (rupiah, sebelum pengali kesulitan). */
  readonly price: number;
  /** Biaya perawatan per hari permainan (rupiah). */
  readonly maintenancePerDay: number;
  /** Jumlah pegawai per rangkaian (untuk gaji). */
  readonly staffPerTrain: number;
  /** Waktu pengiriman (hari permainan). */
  readonly deliveryDays: number;
}

export const TRAIN_TYPE_KRL_BJ: TrainTypeId = 'KRL_BJ';
export const TRAIN_TYPE_KRL_LOKAL: TrainTypeId = 'KRL_LOKAL';
export const TRAIN_TYPE_KAJJ: TrainTypeId = 'KAJJ';

export const TRAIN_STATS: Readonly<Record<TrainTypeId, TrainTypeSpec>> = {
  KRL_BJ: {
    id: 'KRL_BJ',
    nama: 'KRL Commuter (Baby Jumbo)',
    capacity: 1000,
    maxSpeedKmh: 100,
    price: 120_000_000_000,
    maintenancePerDay: 180_000_000,
    staffPerTrain: 8,
    deliveryDays: 14,
  },
  KRL_LOKAL: {
    id: 'KRL_LOKAL',
    nama: 'KRL Lokal',
    capacity: 500,
    maxSpeedKmh: 80,
    price: 60_000_000_000,
    maintenancePerDay: 90_000_000,
    staffPerTrain: 5,
    deliveryDays: 10,
  },
  KAJJ: {
    id: 'KAJJ',
    nama: 'KA Jarak Jauh',
    capacity: 600,
    maxSpeedKmh: 120,
    price: 180_000_000_000,
    maintenancePerDay: 260_000_000,
    staffPerTrain: 10,
    deliveryDays: 21,
  },
};

export const SALARY_PER_STAFF_PER_DAY = 450_000;
export const BASE_FARE_PER_KM = 1_500;
export const KAJJ_FARE_PER_KM = 2_500;
export const SUBSIDY_BASE_RATE = 0.3;
export const TARIFF_MIN_MULTIPLIER = 0.5;
export const TARIFF_MAX_MULTIPLIER = 2.5;

export const STATION_BASE_COST = 3_000_000_000_000;
export const DEPOT_BASE_COST = 2_000_000_000_000;
export const LAA_BASE_COST = 600_000_000_000;
export const MITIGATION_BASE_COST = 1_000_000_000_000;
export const GARDU_BASE_COST = 1_200_000_000_000;
export const GARDU_CAPACITY_KVA = 5_000;

export const DEMOLISH_REFUND_RATE = 0.25;

/** Laju bencana dasar per tick (sebelum pengali kesulitan & opsi sandbox). */
export const DISASTER_BASE_FREQ = 1 / 12_000;
/** Laju gangguan ringan dasar per tick. */
export const MINOR_FAULT_BASE_FREQ = 1 / 2_000;

/** Batas DPR & kualitas grafis default. */
export const DPR_LIMITS = { Rendah: 1, Sedang: 1.5, Tinggi: 2 } as const;
export type GraphicsQuality = keyof typeof DPR_LIMITS;

// ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
// TAHAP 2 — INFRASTRUKTUR REL, STASIUN & DEPO (SYS-03, SYS-05, SYS-10 min)
// ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━

/** Kelas medan untuk faktor biaya/waktu rel (termasuk kawasan padat). */
export type TrackTerrainClass = 'flat' | 'hilly' | 'mountain' | 'swamp' | 'dense';

/** Faktor biaya & waktu medan rel. */
export const TRACK_TERRAIN_COST_FACTOR: Readonly<Record<TrackTerrainClass, number>> = {
  flat: 1.0,
  hilly: 1.25,
  mountain: 1.6,
  swamp: 1.4,
  dense: 1.3,
};

/** Biaya wesel tunggal (single) & persilangan (crossover) — rupiah. */
export const SWITCH_COST_SINGLE = 500_000_000_000;
export const SWITCH_COST_CROSSOVER = 900_000_000_000;

/** Geometri & snapping rel. */
export const TRACK_SNAP_NODE_RADIUS_M = 120;
export const TRACK_ANGLE_STEP_DEG = 5;
export const TRACK_SNAP_ANGLE_MIN_DEG = 20;
export const TRACK_SNAP_ANGLE_MAX_DEG = 160;
export const TRACK_MIN_LENGTH_M = 50;
export const TRACK_MAX_LENGTH_M = 20_000;
export const TRACK_MIN_CURVE_RADIUS_M = 150;
export const TRACK_OVERLAP_TOLERANCE_M = 5;
export const TRACK_OVERLAP_ANGLE_TOLERANCE_DEG = 10;
/** [PROPOSED] Jarak antar-sampel elevasi untuk cek kemiringan & medan. */
export const TRACK_SAMPLE_INTERVAL_M = 100;
/** [PROPOSED] Kemiringan maksimum antar-sampel elevasi (3%). */
export const TRACK_MAX_GRADE = 0.03;
/** [PROPOSED] Kolinier: sudut toleransi untuk mempertahankan garis lurus segmen sebelumnya. */
export const TRACK_COLLINEAR_TOLERANCE_DEG = 3;

/** Ambang radius lengkung → batas kecepatan (km/jam). */
export const TRACK_CURVE_RADIUS_SPEED = {
  /** R ≥ 500 m → 120 km/jam. */
  r120: 500,
  /** R ≥ 300 m → 100 km/jam. */
  r100: 300,
  /** R ≥ 150 m → 60 km/jam (hanya diizinkan untuk ujung jalur buntu). */
  r60: 150,
} as const;

/** Radius fillet default, batas tangen (≤ 40% kaki segmen) & langkah sampel busur. */
export const TRACK_DEFAULT_FILLET_RADIUS_M = 500;
export const TRACK_FILLET_MAX_TANGENT_RATIO = 0.4;
export const TRACK_FILLET_MIN_DEFLECTION_DEG = 1;
export const TRACK_FILLET_ARC_STEP_DEG = 5;

/** Upgrade single → double. */
export const TRACK_UPGRADE_COST_RATE = 0.8;
export const TRACK_UPGRADE_TIME_RATE = 0.7;
export const TRACK_UPGRADE_CLOSED_TIME_RATE = 0.5;
/** Selama upgrade tanpa tutup jalur: operasi terbatas. */
export const TRACK_UPGRADE_OPEN_SPEED_CAP_KMH = 40;
export const TRACK_UPGRADE_OPEN_CAPACITY_FACTOR = 0.6;
export const TRACK_UPGRADE_OPEN_SATISFACTION_PENALTY_PER_DAY = -1;
/** [PROPOSED] Porsi biaya LAA segmen yang ditambahkan bila segmen terlistriki (hook Tahap 3). */
export const TRACK_UPGRADE_LAA_COST_RATE = 0.25;
/** Biaya LAA per km rel (hook Tahap 3). */
export const LAA_COST_PER_KM = LAA_BASE_COST;

/** Pembongkaran & pembatalan proyek. */
export const TRACK_DEMOLISH_COST_RATE = 0.1;
export const TRACK_CANCEL_REFUND_RATE = 0.5;

/** Nilai buku aset jaringan (rel/depo) — [PROPOSED], mengikuti umur desain stasiun. */
export const TRACK_BOOK_VALUE_RATE = 0.7;
export const DEPOT_BOOK_VALUE_RATE = 0.7;
export const ASSET_DESIGN_LIFE_YEARS = 30;

// ── Stasiun (SYS-05) ──────────────────────────────────────────────────────────
export const STATION_BASE_DAYS = 3;
export const STATION_MIN_DISTANCE_M = 300;
/** [PROPOSED] Jarak minimum titik sisip stasiun dari ujung segmen (meter). */
export const MIN_STATION_SPLIT_MARGIN_M = 350;
/** Kapasitas jalur peron stasiun (SYS-05): minimal 2 jalur saat dibangun, maksimal 6 jalur. */
export const MIN_STATION_TRACKS = 2;
export const MAX_STATION_TRACKS = 6;
export const STATION_BASE_PLATFORM_TRACKS = MIN_STATION_TRACKS;
export const STATION_MIN_PLATFORM_TRACKS = MIN_STATION_TRACKS;
export const STATION_MAX_PLATFORM_TRACKS = MAX_STATION_TRACKS;
export const STATION_BASE_SIDING_TRACKS = 0;
export const STATION_MAX_SIDING_TRACKS = 4;
export const STATION_THROUGH_TRACK_MIN_PLATFORMS = 4;
export const STATION_PAX_PER_TRACK_PER_HOUR = 4_000;
export const STATION_QUEUE_PER_TRACK = 1_000;
export const STATION_BASE_COMFORT = 60;
export const STATION_INITIAL_CONDITION = 100;
export const STATION_UPGRADE_CAPACITY_FACTOR = 0.8;
export const STATION_UPGRADE_DWELL_FACTOR = 1.1;
export const STATION_GATE_CAPACITY_MULT = 1.05;
export const STATION_PLATFORM_UPGRADE_QUEUE_MULT = 1.5;
export const STATION_PLATFORM_UPGRADE_COMFORT = 5;
export const STATION_ACCESSIBILITY_COMFORT = 6;
export const STATION_ACCESSIBILITY_DWELL_MULT = 0.9;
export const STATION_GATE_DWELL_MULT = 0.85;
export const STATION_CONDITION_LOW_THRESHOLD = 50;
export const STATION_CONDITION_LOW_DWELL_MULT = 1.2;
export const STATION_BASE_DWELL_SEC: Readonly<Record<'KRL' | 'KAJJ', number>> = { KRL: 30, KAJJ: 90 };
export const STATION_DWELL_BOARDING_STEP = 500;
export const STATION_DWELL_BOARDING_SEC = 10;
export const STATION_ENTRY_EXIT_SEC_DEFAULT = 90;
export const STATION_ENTRY_EXIT_SEC_MIN = 60;
export const STATION_ENTRY_EXIT_SEC_MAX = 120;
export const STATION_CONDITION_DECAY_PER_DAY = 0.05;
/** [PROPOSED] Laju degradasi saat flag maintenanceCrisis aktif. */
export const STATION_CONDITION_DECAY_CRISIS_PER_DAY = 0.15;
export const STATION_CLOSURE_RISK_THRESHOLD = 25;
/** Perbaikan besar (major repair) saat kondisi berisiko tutup — [PROPOSED]. */
export const STATION_MAJOR_REPAIR_COST = 1_500_000_000_000;
export const STATION_MAJOR_REPAIR_DAYS = 5;
export const STATION_RENOVATE_COST_RATE = 0.3;
export const STATION_RENOVATE_DAYS = 3;
export const STATION_SELL_REFUND_RATE = 0.4;
export const STATION_BOOK_VALUE_RATE = 0.7;
/** [PROPOSED] Umur desain stasiun (tahun) untuk nilai buku. */
export const STATION_DESIGN_LIFE_YEARS = 30;
export const STATION_NAME_MIN_LEN = 1;
export const STATION_NAME_MAX_LEN = 32;
/** [PROPOSED] Radius area stasiun untuk validasi CROSSES_STATION (meter). */
export const STATION_AREA_RADIUS_M = 150;
/** [PROPOSED] Ambang populasi zona (grid ±500 m) agar tergolong kawasan padat (faktor medan 'dense'). */
export const DENSE_ZONE_POPULATION_THRESHOLD = 30_000;

/** ID 9 upgrade & fasilitas stasiun. */
export const STATION_UPGRADE_IDS = [
  'addPlatform',
  'addSiding',
  'platformUpgrade',
  'accessibility',
  'automatedGate',
  'ads',
  'retail',
  'drainage',
  'structuralReinforce',
] as const;
export type StationUpgradeId = (typeof STATION_UPGRADE_IDS)[number];

export interface StationUpgradeSpec {
  readonly id: StationUpgradeId;
  readonly nama: string;
  readonly cost: number;
  readonly days: number;
  readonly description: string;
}

/** 9 upgrade & fasilitas stasiun (biaya dasar sebelum pengali kesulitan). */
export const STATION_UPGRADES: Readonly<Record<StationUpgradeId, StationUpgradeSpec>> = {
  addPlatform: {
    id: 'addPlatform',
    nama: 'Tambah jalur platform',
    cost: 1_000_000_000_000,
    days: 2,
    description: '+4.000 pnp/jam, +1.000 antrean (maks 6 jalur)',
  },
  addSiding: {
    id: 'addSiding',
    nama: 'Tambah jalur simpan (siding)',
    cost: 400_000_000_000,
    days: 1,
    description: 'Tempat tunggu/persilangan/simpan (maks 4)',
  },
  platformUpgrade: {
    id: 'platformUpgrade',
    nama: 'Peron & ruang tunggu',
    cost: 600_000_000_000,
    days: 1,
    description: 'Antrean ×1,5, kenyamanan +5',
  },
  accessibility: {
    id: 'accessibility',
    nama: 'Aksesibilitas (lift/eskalator)',
    cost: 800_000_000_000,
    days: 2,
    description: 'Kenyamanan +6, waktu naik-turun -10%',
  },
  automatedGate: {
    id: 'automatedGate',
    nama: 'Gerbang tiket otomatis',
    cost: 500_000_000_000,
    days: 1,
    description: 'Kapasitas peron ×1,05, dwell -15%',
  },
  ads: {
    id: 'ads',
    nama: 'Ruang iklan',
    cost: 400_000_000_000,
    days: 1,
    description: 'Rp1.500/pnp naik (Tahap 5)',
  },
  retail: {
    id: 'retail',
    nama: 'Ritel/penyewaan',
    cost: 700_000_000_000,
    days: 2,
    description: 'Rp2.500/pnp naik (Tahap 5)',
  },
  drainage: {
    id: 'drainage',
    nama: 'Drainase & pompa',
    cost: 500_000_000_000,
    days: 1,
    description: 'Banjir -50%, kerusakan -40%, kepuasan -8→-4 (Tahap 6)',
  },
  structuralReinforce: {
    id: 'structuralReinforce',
    nama: 'Perkuatan struktural',
    cost: 600_000_000_000,
    days: 2,
    description: 'Kerusakan gempa -50% (Tahap 6)',
  },
};

/** Jenis pengali untuk biaya tambahan Tahap 5/6 (disimpan agar tidak ada magic number). */
export const STATION_ADS_REVENUE_PER_PAX = 1_500;
export const STATION_RETAIL_REVENUE_PER_PAX = 2_500;

/** Nama stasiun default. */
export const STATION_DEFAULT_NAME_PREFIX = 'Stasiun';

// ── Depo (SYS-05) ─────────────────────────────────────────────────────────────
export type DepotKind = 'small' | 'large';
export const DEPOT_SMALL_COST = 2_000_000_000_000;
export const DEPOT_LARGE_COST = 5_000_000_000_000;
export const DEPOT_UPGRADE_COST = 3_500_000_000_000;
export const DEPOT_SMALL_SLOTS = 6;
export const DEPOT_LARGE_SLOTS = 18;
export const DEPOT_UPGRADE_ADDED_SLOTS = 12;
export const DEPOT_SMALL_DAYS = 3;
export const DEPOT_LARGE_DAYS = 5;
export const DEPOT_UPGRADE_DAYS = 3;
/** Kapasitas jalur/slot depo (SYS-05): minimal 6 jalur saat dibangun, maksimal 28 jalur. */
export const MIN_DEPOT_TRACKS = 6;
export const MAX_DEPOT_TRACKS = 28;
export const DEPOT_BASE_TRACKS = MIN_DEPOT_TRACKS;
/** [PROPOSED] Biaya upgrade depo per tambahan jalur (proporsional dari DEPOT_UPGRADE_COST / 12 jalur). */
export const DEPOT_UPGRADE_COST_PER_TRACK = Math.round(DEPOT_UPGRADE_COST / DEPOT_UPGRADE_ADDED_SLOTS);
/** [PROPOSED] Durasi upgrade depo per tambahan jalur (hari). */
export const DEPOT_UPGRADE_DAYS_PER_TRACK = DEPOT_UPGRADE_DAYS / DEPOT_UPGRADE_ADDED_SLOTS;
/** Kecepatan maksimum jalur leher/akses depo (wajib < 50 km/j). */
export const DEPOT_LEAD_MAX_KMH = 40;
/** Kecepatan maksimum jalur simpan/perawatan depo (wajib < 50 km/j). */
export const DEPOT_TRACK_MAX_KMH = 30;
/** [PROPOSED] Panjang blok virtual leher & jalur simpan depo (meter). */
export const DEPOT_LEAD_BLOCK_LENGTH_M = 500;
export const DEPOT_TRACK_BLOCK_LENGTH_M = 400;
export const DEPOT_NAME_MAX_LEN = 32;
export const DEPOT_DEFAULT_NAME_PREFIX = 'Depo';

// ── Kalkulator biaya & waktu stasiun/depo — SATU SUMBER untuk UI & engine ─────

/** Pengali biaya konstruksi kesulitan. */
export function constructionCostMult(difficulty: Difficulty): number {
  return DIFFICULTY_BALANCE[difficulty].constructionMult;
}

/** Pengali waktu konstruksi kesulitan. */
export function constructionTimeMult(difficulty: Difficulty): number {
  return DIFFICULTY_BALANCE[difficulty].constructionTimeMult;
}

function stationTracksRatio(tracks?: number): number {
  const t =
    typeof tracks === 'number' && Number.isFinite(tracks) && tracks > 0
      ? Math.round(tracks)
      : STATION_BASE_PLATFORM_TRACKS;
  return t / STATION_BASE_PLATFORM_TRACKS;
}

/** Biaya bangun stasiun (rupiah) = STATION_BASE_COST × (jalur peron / 2) × pengali kesulitan. */
export function stationBuildPrice(difficulty: Difficulty, tracks?: number): number {
  return Math.round(STATION_BASE_COST * stationTracksRatio(tracks) * constructionCostMult(difficulty));
}

/** Lama bangun stasiun (hari, sebelum pengali kesulitan). */
export function stationBuildDays(tracks?: number): number {
  return STATION_BASE_DAYS * stationTracksRatio(tracks);
}

/** Jumlah langkah upgrade stasiun (hanya `addPlatform` yang mendukung > 1 jalur). */
export function stationUpgradeSteps(upgradeId: StationUpgradeId, steps?: number): number {
  if (upgradeId !== 'addPlatform') return 1;
  const s = typeof steps === 'number' && Number.isFinite(steps) ? Math.round(steps) : 1;
  return Math.max(1, s);
}

/** Biaya upgrade stasiun (rupiah) untuk sejumlah langkah jalur. */
export function stationUpgradePrice(upgradeId: StationUpgradeId, difficulty: Difficulty, steps?: number): number {
  return Math.round(
    STATION_UPGRADES[upgradeId].cost * stationUpgradeSteps(upgradeId, steps) * constructionCostMult(difficulty),
  );
}

/** Lama upgrade stasiun (hari, sebelum pengali kesulitan). */
export function stationUpgradeDays(upgradeId: StationUpgradeId, steps?: number): number {
  return STATION_UPGRADES[upgradeId].days * stationUpgradeSteps(upgradeId, steps);
}

/** Jumlah jalur bawaan menurut jenis depo (kompatibel save lama: small 6, large 18). */
export function depotDefaultTracks(kind: DepotKind): number {
  return kind === 'large' ? DEPOT_LARGE_SLOTS : DEPOT_SMALL_SLOTS;
}

function depotTracksValue(tracks: number | undefined, fallback: number): number {
  return typeof tracks === 'number' && Number.isFinite(tracks) && tracks > 0 ? Math.round(tracks) : fallback;
}

/** Biaya bangun depo (rupiah) proporsional jalur: DEPOT_SMALL_COST × (jalur / 6) × pengali kesulitan. */
export function depotBuildPrice(tracks: number, difficulty: Difficulty): number {
  const t = depotTracksValue(tracks, DEPOT_SMALL_SLOTS);
  return Math.round(((DEPOT_SMALL_COST * t) / DEPOT_SMALL_SLOTS) * constructionCostMult(difficulty));
}

/** Lama bangun depo (hari) = 3 hari untuk 6 jalur + 0,25 hari per jalur tambahan. */
export function depotBuildDays(tracks: number): number {
  const t = depotTracksValue(tracks, DEPOT_SMALL_SLOTS);
  return DEPOT_SMALL_DAYS + Math.max(0, t - DEPOT_SMALL_SLOTS) * DEPOT_UPGRADE_DAYS_PER_TRACK;
}

/** Biaya upgrade depo (rupiah) proporsional per tambahan jalur (default +12 jalur = DEPOT_UPGRADE_COST). */
export function depotUpgradePrice(deltaTracks: number, difficulty: Difficulty): number {
  const delta = Number.isFinite(deltaTracks) ? Math.max(0, Math.round(deltaTracks)) : DEPOT_UPGRADE_ADDED_SLOTS;
  return Math.round(delta * DEPOT_UPGRADE_COST_PER_TRACK * constructionCostMult(difficulty));
}

/** Lama upgrade depo (hari) per tambahan jalur. */
export function depotUpgradeDays(deltaTracks: number): number {
  const delta = Number.isFinite(deltaTracks) ? Math.max(0, Math.round(deltaTracks)) : DEPOT_UPGRADE_ADDED_SLOTS;
  return delta * DEPOT_UPGRADE_DAYS_PER_TRACK;
}
/** [PROPOSED] Jarak minimum antar-depo (meter). */
export const DEPOT_MIN_DISTANCE_M = 300;

// ── Ekonomi Tahap 2 (SYS-10 minimal) ──────────────────────────────────────────
/** Kategori buku besar Tahap 2. */
export const LEDGER_CATEGORIES = [
  'track',
  'trackUpgrade',
  'trackDemolish',
  'trackRefund',
  'station',
  'stationUpgrade',
  'stationRenovate',
  'stationSell',
  'depot',
  'depotUpgrade',
  'depotRefund',
  'laa',
  'laaRemove',
  'laaRefund',
  'gardu',
  'garduDemolish',
  'sensor',
  'sensorRemove',
  'powerOutRepair',
  'signalDegradedRepair',
  'fleetPurchase',
  'fleetSale',
  'fleetMaintenance',
  'fleetCoaches',
] as const;
export type LedgerCategory = (typeof LEDGER_CATEGORIES)[number];

/** Pemetaan kategori buku besar → pos amplop anggaran. */
export const LEDGER_CATEGORY_TO_ENVELOPE: Readonly<Record<LedgerCategory, BudgetEnvelopeKey>> = {
  track: 'rel',
  trackUpgrade: 'rel',
  trackDemolish: 'rel',
  trackRefund: 'rel',
  station: 'stasiun',
  stationUpgrade: 'stasiun',
  stationRenovate: 'stasiun',
  stationSell: 'stasiun',
  depot: 'depo',
  depotUpgrade: 'depo',
  depotRefund: 'depo',
  laa: 'laa',
  laaRemove: 'laa',
  laaRefund: 'laa',
  gardu: 'laa',
  garduDemolish: 'laa',
  sensor: 'laa',
  sensorRemove: 'laa',
  powerOutRepair: 'laa',
  signalDegradedRepair: 'operasional',
  fleetPurchase: 'armada',
  fleetSale: 'armada',
  fleetMaintenance: 'armada',
  fleetCoaches: 'armada',
};

/** Batas entri buku besar per bulan yang disimpan di state (entri tertua dibuang). */
export const LEDGER_MONTH_MAX_ENTRIES = 500;

// ── Batas wilayah R0 (cermin meta.json; dipakai INV-03 saat validasi save) ────
/**
 * [PROPOSED] Bounding box wilayah R0 (Jabodetabek) — cermin public/data/regions/r0-jakarta/meta.json.
 * Dipakai validator save (INV-03) yang tidak memiliki akses RegionData.
 */
export const REGION_BBOX_R0: readonly [number, number, number, number] = [106.55, -6.7, 107.15, -5.95];

// ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
// TAHAP 3A — ELEKTRIFIKASI (LAA), GARDU, SENSOR & POWER OUT (SYS-04, SYS-11 hook)
// ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━

/** Biaya dasar LAA per km rel (Rp0,60 T/km). Tanpa faktor medan. */
export const LAA_COST_PER_KM_BASE = LAA_BASE_COST;
/** Jenis sensor spasial (dipakai SYS-04/11 Tahap 3A & mitigasi Tahap 6). */
export type SpatialSensorKind = 'flood' | 'landslide' | 'seismic' | 'wind' | 'floodAndLandslide';

/** Kelas struktur rel untuk faktor LAA (cermin TrackStructureKind di types.ts). */
export type LaaStructureKind = 'atGrade' | 'embankment' | 'bridge' | 'elevated' | 'tunnel';

/** Faktor biaya & waktu LAA menurut struktur rel (tanpa faktor medan). */
export const LAA_STRUCTURE_FACTOR: Readonly<Record<LaaStructureKind, number>> = {
  atGrade: 1.0,
  embankment: 1.0,
  bridge: 1.3,
  elevated: 1.3,
  tunnel: 1.5,
};
export const LAA_STRUCTURE_TIME_FACTOR: Readonly<Record<LaaStructureKind, number>> = LAA_STRUCTURE_FACTOR;
/** Kecepatan pemasangan LAA: 6 km/hari/proyek. */
export const LAA_BUILD_KM_PER_DAY = 6;
/** [PROPOSED] Durasi minimum proyek LAA (hari). */
export const LAA_MIN_BUILD_DAYS = 0.25;
/** Lantai minimum biaya proyek LAA (Rp1 juta). */
export const LAA_MIN_PROJECT_COST = 1_000_000;

/** Gardu listrik: biaya per unit (sebelum pengali kesulitan), waktu, kapasitas & radius layanan. */
export const GARDU_UNIT_COST = GARDU_BASE_COST;
/** [PROPOSED] Durasi pembangunan gardu (hari). */
export const GARDU_BUILD_DAYS = 2;
/** Radius layanan gardu di sepanjang lintasan LAA aktif (meter). */
export const GARDU_POWER_RADIUS_M = 12_000;
/** [PROPOSED] Radius snap penempatan gardu ke node/segmen aktif (meter). */
export const GARDU_SNAP_RADIUS_M = 250;
/** [PROPOSED] Jarak minimum gardu otomatis baru dari sumber/penempatan gardu lain (meter). */
export const AUTO_GARDU_MIN_DISTANCE_M = 100;
export const GARDU_NAME_MAX_LEN = 32;
export const GARDU_DEFAULT_NAME_PREFIX = 'Gardu';

/** Sensor spasial: biaya per segmen (sebelum pengali kesulitan), waktu & radius cakupan. */
export const SENSOR_BASE_COST = 250_000_000_000;
/** [PROPOSED] Durasi pemasangan sensor (hari). */
export const SENSOR_BUILD_DAYS = 0.5;
/** [PROPOSED] Radius cakupan sensor (meter) untuk tampilan & mitigasi Tahap 6. */
export const SENSOR_RADIUS_M = 1_000;
export const SENSOR_NAME_MAX_LEN = 32;
export const SENSOR_DEFAULT_NAME_PREFIX = 'Sensor';
export const SENSOR_KINDS: ReadonlyArray<SpatialSensorKind> = [
  'flood',
  'landslide',
  'seismic',
  'wind',
  'floodAndLandslide',
];

/** Biaya pembongkaran/pencabutan LAA, gardu, sensor = 10% biaya bangun; tanpa refund. */
export const ELECTRIFICATION_REMOVE_COST_RATE = 0.1;

/** Peluang gangguan listrik (powerOut) per segmen teraliri per bulan. */
export const POWER_OUT_RATE_PER_SEGMENT_PER_MONTH = 0.02;
/** Konversi satuan bulan: 30 hari × 86.400 dtk = 2.592.000 dtk (dipakai dokumentasi laju). */
export const POWER_OUT_SECONDS_PER_MONTH = DAYS_PER_MONTH * SECONDS_PER_DAY;
export const POWER_OUT_DURATION_MIN_HOURS = 1;
export const POWER_OUT_DURATION_MAX_HOURS = 8;
export const POWER_OUT_REPAIR_COST_MIN = 100_000_000_000;
export const POWER_OUT_REPAIR_COST_MAX = 500_000_000_000;
/** [PROPOSED] Kelipatan biaya perbaikan powerOut (Rp0,01 T). */
export const POWER_OUT_REPAIR_COST_STEP = 10_000_000_000;
/** Sensor aktif pada segmen: durasi ×0,50 dan biaya perbaikan ×0,70. */
export const POWER_OUT_SENSOR_DURATION_MULT = 0.5;
export const POWER_OUT_SENSOR_COST_MULT = 0.7;

// ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
// TAHAP 3B — SINYAL, BLOK 350 M, KECEPATAN OTOMATIS & INTERLOCKING (SYS-06, SYS-11)
// ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━

/** Sisi berjalan default (mengikuti tata letak diagram referensi; mudah dibalik). */
export const RUNNING_HAND: 'right' | 'left' = 'right';

/** Panjang blok otomatis 350 m. */
export const AUTO_BLOCK_LENGTH_M = 350;
/** [PROPOSED] Sisa potongan blok terakhir < 100 m digabung ke blok sebelumnya. */
export const AUTO_BLOCK_MIN_TAIL_M = 100;
/** [PROPOSED] Blok konvensional cadangan (dipakai hanya untuk non-auto-350). */
export const FALLBACK_BLOCK_DENSE_M = 600;
export const FALLBACK_BLOCK_STANDARD_M = 800;
export const FALLBACK_BLOCK_MOUNTAIN_M = 1200;

/** Kecepatan maksimum jalur belok/peron stasiun (wajib < 50 km/j). */
export const STATION_PLATFORM_LOOP_MAX_KMH = 40;
/** 4B3-FIX7 — batas kecepatan wesel belok & jalur belok stasiun (30–40 km/j sesuai aturan). */
export const STATION_LOOP_TURNOUT_MAX_KMH = 40;
/** Kecepatan maksimum jalur simpan/siding (wajib < 50 km/j). */
export const STATION_SIDING_MAX_KMH = 30;
/** [PROPOSED] Panjang blok virtual peron & siding stasiun (meter). */
export const STATION_LOOP_BLOCK_LENGTH_M = 500;
/** 4B3-FIX7 — setengah panjang blok peron (meter) di sekitar tengah peron (node stasiun). */
export const STATION_PLATFORM_HALF_ARC_M = STATION_LOOP_BLOCK_LENGTH_M / 2;
/** 4B3-FIX7 — clearance pelepasan ekor setelah ujung keluar blok peron (meter). */
export const STATION_BLOCK_CLEARANCE_M = 8;
/** 4B3-FIX7 — setengah panjang zona belok/wesel stasiun di sekitar arc node (meter). */
export const STATION_LOOP_HALF_ZONE_M = STATION_PLATFORM_HALF_ARC_M + 60;
export const STATION_SIDING_BLOCK_LENGTH_M = 300;

/** Kecepatan otomatis jalur utama (km/j) menurut radius & kepadatan belokan. */
export const AUTO_TRACK_STRAIGHT_KMH = 120;
export const AUTO_TRACK_MILD_CURVE_KMH = 110;
export const AUTO_TRACK_MODERATE_CURVE_KMH = 100;
export const AUTO_TRACK_TWISTY_KMH = 80;
export const AUTO_TRACK_TIGHT_CURVE_KMH = 60;

/** Ambang radius lengkung (meter) untuk kecepatan otomatis. */
export const AUTO_TRACK_MILD_RADIUS_MIN_M = 500;
export const AUTO_TRACK_MODERATE_RADIUS_MIN_M = 300;
export const AUTO_TRACK_TIGHT_RADIUS_MIN_M = 150;
/** Sudut defleksi minimum yang dihitung sebagai belokan (derajat). */
export const AUTO_TURN_MIN_ANGLE_DEG = 10;
/** Ambang kepadatan belokan (total defleksi absolut per km, derajat/km) [PROPOSED]. */
export const AUTO_DEFLECTION_STRAIGHT_MAX_DEG_PER_KM = 15;
export const AUTO_DEFLECTION_MILD_MAX_DEG_PER_KM = 45;
export const AUTO_DEFLECTION_MODERATE_MAX_DEG_PER_KM = 90;

/** Batas kecepatan efektif saat gangguan sinyal / KAJJ diesel melintasi powerOut. */
export const DEGRADED_MAX_SPEED_KMH = 40;
export const DIESEL_POWER_OUT_MAX_KMH = 40;

/** Perlambatan pengereman (m/s²): KRL/listrik 0,8; KAJJ/diesel 0,6. */
export const TRAIN_DECEL_ELECTRIC_MS2 = 0.8;
export const TRAIN_DECEL_DIESEL_MS2 = 0.6;
/** [PROPOSED] Perlambatan akselerasi normal (m/s²) — simetris dengan pengereman servis. */
export const TRAIN_ACCEL_ELECTRIC_MS2 = 0.8;
export const TRAIN_ACCEL_DIESEL_MS2 = 0.6;

/** Headway minimum double track (detik) — tidak boleh < 180 dtk. */
export const AUTO_MIN_HEADWAY_SEC = 180;
export const DEFAULT_MIN_HEADWAY_SEC = AUTO_MIN_HEADWAY_SEC;
export const MAX_MIN_HEADWAY_SEC = 3600;

/** [PROPOSED] Margin berhenti sebelum batas blok (meter) & panjang kereta uji default. */
export const SPAD_STOP_MARGIN_M = 1;
/** 4B3-FIX7 — jarak pengereman target SEBELUM tiang sinyal merah (meter). */
export const SIGNAL_STOP_TARGET_MARGIN_M = 8;
/** 4B3-FIX7 — clamp keras anti-SPAD SEBELUM tiang (meter); wajib > SPAD_STOP_MARGIN_M. */
export const SIGNAL_HARD_STOP_MARGIN_M = 2;
/** [PROPOSED] Toleransi deteksi SPAD (meter): kelebihan jarak henti di atas ini dianggap SPAD. */
export const SPAD_DETECT_TOLERANCE_M = 0.5;
export const PROBE_TRAIN_DEFAULT_LENGTH_M = 100;
export const PROBE_TRAIN_DEFAULT_MAX_SPEED_KMH = 120;
/** [PROPOSED] Batas blok yang dipesan di depan kereta per jendela reservasi parsial. */
export const ROUTE_RESERVE_LOOKAHEAD_BLOCKS = 8;
/** [PROPOSED] Batas jumlah kereta uji per perintah/state. */
export const TEST_PROBE_MAX_COUNT = 32;
/** [PROPOSED] Batas riwayat event sinyal yang disimpan di state. */
export const SIGNALING_RECENT_EVENTS_MAX = 50;

/** Parameter gangguan signalDegraded (SYS-11). */
export const SIGNAL_DEGRADED_RATE_PER_AREA_PER_MONTH = 0.01;
export const SIGNAL_DEGRADED_DURATION_MIN_HOURS = 2;
export const SIGNAL_DEGRADED_DURATION_MAX_HOURS = 12;
export const SIGNAL_DEGRADED_REPAIR_COST_MIN = 50_000_000_000;
export const SIGNAL_DEGRADED_REPAIR_COST_MAX = 200_000_000_000;
export const SIGNAL_DEGRADED_REPAIR_COST_STEP = 10_000_000_000;
export const SIGNAL_DEGRADED_MAX_SPEED_KMH = 40;
export const SIGNAL_DEGRADED_HEADWAY_SEC = 600;
export const SIGNAL_DEGRADED_MAX_TRAINS_PER_AREA = 1;
/** [PROPOSED] Durasi default gangguan uji sandbox (2 jam). */
export const SIGNAL_DEGRADED_TEST_DEFAULT_TICKS = SIGNAL_DEGRADED_DURATION_MIN_HOURS * TICKS_PER_HOUR;

/** 4B3-FIX7 — durasi `departing_prepare` (Sinyal keluar kuning, kereta masih diam). */
export const SERVICE_DEPART_PREPARE_SEC = 2.5;
/** 4B3-FIX7 — radius tahan merah Sinyal masuk/keluar saat kereta mendekat untuk berhenti (meter). */
export const STATION_APPROACH_HOLD_M = 600;


// ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
// TAHAP 4A — ARMADA & BALANCING (SYS-07) [PROPOSED]
// ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━

export const FLEET_CATEGORIES = ['diesel', 'krl', 'coach', 'support'] as const;
export type FleetCategory = (typeof FLEET_CATEGORIES)[number];

export const FLEET_MODEL_IDS = [
  'CC201',
  'CC203',
  'CC206',
  'JR205',
  'CLI125',
  'K3_COACH',
  'K1_COACH',
  'KRD_NR',
  'KUJR',
  'KIROW',
] as const;
export type FleetModelId = (typeof FLEET_MODEL_IDS)[number];

/**
 * [PROPOSED] Tahap 4B1-FIX — gerbong penumpang adalah unit TERPISAH dari lokomotif.
 * Satu jalur simpan depo menampung maksimal sekian gerbong lepas (slot bersama).
 */
export const COACH_UNITS_PER_DEPOT_SLOT = 8;

/** Banyak gerbong terpisah yang boleh dibeli dalam satu klik (batch). Tahap 4B1-FIX2: 1..16. */
export const COACH_BATCH_MAX = 16;

/**
 * [PROPOSED] Tahap 4B1-FIX — banner tahun pembuatan/pengiriman per model untuk penomoran
 * realistis (`{JENIS} {YY} {SERI}`, mis. `CC 201 83 01`). Daftar kosong = pakai tahun in-game.
 * Ubah satu tempat ini bila ingin menyesuaikan batch tahun.
 */
export const FLEET_BUILD_YEAR_BATCHES: Readonly<Record<string, ReadonlyArray<number>>> = {
  CC201: [1977, 1978, 1983, 1989, 1992, 2004],
  CC203: [1995, 1998, 2001],
  CC206: [2013, 2015],
  JR205: [2014, 2015, 2018, 2020],
};

/** [PROPOSED] Awalan jenis mesin/sarana untuk penomoran resmi (lihat `fleet/numbering.ts`). */
export const FLEET_TYPE_PREFIXES: Readonly<Record<string, string>> = {
  CC201: 'CC 201',
  CC203: 'CC 203',
  CC206: 'CC 206',
  JR205: 'JR 205',
  CLI125: 'CLI 125',
  K3_COACH: 'K3 0',
  K1_COACH: 'K1 0',
  KRD_NR: 'KRD NR',
  KUJR: 'KUJR',
  KIROW: 'KRW',
};

/** Tahun awal kalender permainan untuk kode tahun 2 digit sarana rakitan baru. */
export const FLEET_BASE_GAME_YEAR = 2026;

export type FleetSupportRole = 'rescue_breakdown' | 'laa_maintenance' | 'rescue_heavy';

/** [PROPOSED] Spesifikasi satu model armada (harga, kinerja, perawatan & sifat khas). */
export interface FleetModelSpec {
  readonly id: FleetModelId;
  readonly nama: string;
  readonly category: FleetCategory;
  /** Harga beli dasar (rupiah, sebelum pengali kesulitan). */
  readonly price: number;
  /** Waktu kirim (hari permainan). */
  readonly deliveryDays: number;
  readonly maxSpeedKmh: number;
  /** Maksimum gerbong penumpang (khusus diesel; 0 = tidak memakai gerbong). */
  readonly maxCoaches: number;
  /** Jumlah gerbong awal saat dibeli (khusus diesel). */
  readonly defaultCoaches: number;
  /** Pilihan formasi rangkaian (khusus KRL). */
  readonly formations: ReadonlyArray<number>;
  readonly defaultFormation: number;
  /** Batas stok impor (JR205: 40 set); null = tak terbatas. */
  readonly stockLimit: number | null;
  /** Pengali biaya operasi/solar [PROPOSED]. */
  readonly fuelCostMult: number;
  /** Pengali biaya perawatan [PROPOSED]. */
  readonly maintenanceCostMult: number;
  /** Pengali frekuensi perawatan [PROPOSED]. */
  readonly maintenanceFreqMult: number;
  /** Pengali laju degradasi kondisi harian [PROPOSED]. */
  readonly degradationMult: number;
  /** Umur desain (tahun). */
  readonly maxAgeYears: number;
  readonly selfPropelled: boolean;
  readonly requiresElectricPower: boolean;
  readonly requiresLocomotive: boolean;
  readonly supportRole: FleetSupportRole | null;
  /** Ambang tanjakan ringan (%) sebelum penalti kecepatan berlaku [PROPOSED]. */
  readonly gradeSoftThresholdPct: number;
  /** Faktor kecepatan di tanjakan curam [PROPOSED]. */
  readonly gradeSpeedFactor: number;
  /** Pengali risiko panas berlebih mesin (overheat) [PROPOSED]. */
  readonly overheatRiskMult: number;
  /** Ambang tanjakan (%) yang memperparah panas mesin [PROPOSED]. */
  readonly overheatThresholdPct: number;
  /** Pengali laju kerusakan LAA bila unit aktif (KUJR: 0,50 = −50%). */
  readonly laaDamageReductionMult: number;
  /** Label kelebihan (Bahasa Indonesia) untuk kartu katalog UI. */
  readonly pros: ReadonlyArray<string>;
  /** Label kekurangan (Bahasa Indonesia) untuk kartu katalog UI. */
  readonly cons: ReadonlyArray<string>;
}

/** [PROPOSED] Kedelapan model armada resmi Tahap 4A (3 kategori: diesel, krl, support). */
export const FLEET_MODELS: Readonly<Record<FleetModelId, FleetModelSpec>> = {
  CC201: {
    id: 'CC201',
    nama: 'CC201',
    category: 'diesel',
    price: 180_000_000_000,
    deliveryDays: 1,
    maxSpeedKmh: 100,
    maxCoaches: 8,
    defaultCoaches: 4,
    formations: [],
    defaultFormation: 0,
    stockLimit: null,
    fuelCostMult: 1.0,
    maintenanceCostMult: 1.0,
    maintenanceFreqMult: 1.0,
    degradationMult: 0.8,
    maxAgeYears: 30,
    selfPropelled: true,
    requiresElectricPower: false,
    requiresLocomotive: false,
    supportRole: null,
    gradeSoftThresholdPct: 1.0,
    gradeSpeedFactor: 0.6,
    overheatRiskMult: 1.0,
    overheatThresholdPct: 2.0,
    laaDamageReductionMult: 1.0,
    pros: ['Ringan & murah', 'Solar dan perawatan rendah', 'Maksimum 8 gerbong'],
    cons: ['Kurang kuat di tanjakan di atas 1% (faktor 0,60)', 'Tidak cocok menarik rangkaian panjang'],
  },
  CC203: {
    id: 'CC203',
    nama: 'CC203',
    category: 'diesel',
    price: 350_000_000_000,
    deliveryDays: 2,
    maxSpeedKmh: 120,
    maxCoaches: 12,
    defaultCoaches: 6,
    formations: [],
    defaultFormation: 0,
    stockLimit: null,
    fuelCostMult: 1.25,
    maintenanceCostMult: 1.25,
    maintenanceFreqMult: 1.0,
    degradationMult: 1.0,
    maxAgeYears: 25,
    selfPropelled: true,
    requiresElectricPower: false,
    requiresLocomotive: false,
    supportRole: null,
    gradeSoftThresholdPct: 1.0,
    gradeSpeedFactor: 0.9,
    overheatRiskMult: 2.2,
    overheatThresholdPct: 1.5,
    laaDamageReductionMult: 1.0,
    pros: ['Kuat di tanjakan (faktor 0,90)', 'Maksimum 12 gerbong', 'Kecepatan 120 km/j'],
    cons: ['Mesin sering overheat di tanjakan > 1,5%', 'Solar & perawatan menengah'],
  },
  CC206: {
    id: 'CC206',
    nama: 'CC206',
    category: 'diesel',
    price: 550_000_000_000,
    deliveryDays: 3,
    maxSpeedKmh: 120,
    maxCoaches: 16,
    defaultCoaches: 8,
    formations: [],
    defaultFormation: 0,
    stockLimit: null,
    fuelCostMult: 1.9,
    maintenanceCostMult: 1.8,
    maintenanceFreqMult: 1.0,
    degradationMult: 0.9,
    maxAgeYears: 30,
    selfPropelled: true,
    requiresElectricPower: false,
    requiresLocomotive: false,
    supportRole: null,
    gradeSoftThresholdPct: 1.0,
    gradeSpeedFactor: 1.0,
    overheatRiskMult: 0.35,
    overheatThresholdPct: 1.5,
    laaDamageReductionMult: 1.0,
    pros: ['Bisa segalanya: kuat di tanjakan (faktor 1,00)', 'Tahan overheat', 'Maksimum 16 gerbong & Kirow berat'],
    cons: ['Solar mahal (1,9×)', 'Perawatan mahal (1,8×)', 'Harga beli tertinggi di kelas diesel'],
  },
  JR205: {
    id: 'JR205',
    nama: 'JR205 (Eks Jepang)',
    category: 'krl',
    price: 400_000_000_000,
    deliveryDays: 0.5,
    maxSpeedKmh: 100,
    maxCoaches: 0,
    defaultCoaches: 0,
    formations: [4, 6, 8, 10, 12],
    defaultFormation: 8,
    stockLimit: 40,
    fuelCostMult: 1.0,
    maintenanceCostMult: 1.0,
    maintenanceFreqMult: 1.8,
    degradationMult: 1.8,
    maxAgeYears: 15,
    selfPropelled: true,
    requiresElectricPower: true,
    requiresLocomotive: false,
    supportRole: null,
    gradeSoftThresholdPct: 1.0,
    gradeSpeedFactor: 1.0,
    overheatRiskMult: 1.0,
    overheatThresholdPct: 2.0,
    laaDamageReductionMult: 1.0,
    pros: ['Murah & fleksibel (formasi 4/6/8/10/12)', 'Kirim cepat 0,5 hari'],
    cons: ['Umur pendek (15 tahun)', 'Perawatan lebih sering (1,8×)', 'Stok impor terbatas 40 set'],
  },
  CLI125: {
    id: 'CLI125',
    nama: 'CLI-125 (China)',
    category: 'krl',
    price: 1_200_000_000_000,
    deliveryDays: 10,
    maxSpeedKmh: 120,
    maxCoaches: 0,
    defaultCoaches: 0,
    formations: [8, 12],
    defaultFormation: 8,
    stockLimit: null,
    fuelCostMult: 0.9,
    maintenanceCostMult: 1.0,
    maintenanceFreqMult: 0.6,
    degradationMult: 0.55,
    maxAgeYears: 30,
    selfPropelled: true,
    requiresElectricPower: true,
    requiresLocomotive: false,
    supportRole: null,
    gradeSoftThresholdPct: 1.0,
    gradeSpeedFactor: 1.0,
    overheatRiskMult: 1.0,
    overheatThresholdPct: 2.0,
    laaDamageReductionMult: 1.0,
    pros: ['Bodi & mesin bagus, keandalan tinggi', 'Awet 30 tahun, perawatan jarang (0,6×)'],
    cons: ['Investasi mahal (3× JR205)', 'Waktu kirim lama 10 hari'],
  },
  K3_COACH: {
    id: 'K3_COACH',
    nama: 'Kereta Penumpang Ekonomi (K3)',
    category: 'coach',
    price: 30_000_000_000,
    deliveryDays: 0.5,
    maxSpeedKmh: 90,
    maxCoaches: 0,
    defaultCoaches: 0,
    formations: [],
    defaultFormation: 0,
    stockLimit: null,
    fuelCostMult: 0.5,
    maintenanceCostMult: 0.5,
    maintenanceFreqMult: 1.0,
    degradationMult: 0.8,
    maxAgeYears: 30,
    selfPropelled: false,
    requiresElectricPower: false,
    requiresLocomotive: true,
    supportRole: null,
    gradeSoftThresholdPct: 1.0,
    gradeSpeedFactor: 1.0,
    overheatRiskMult: 0.0,
    overheatThresholdPct: 99.0,
    laaDamageReductionMult: 1.0,
    pros: ['Murah & ringan, cocok untuk CC201', 'Dibeli terpisah dan dirangkai ke lokomotif mana pun'],
    cons: ['Wajib ditarik lokomotif diesel', 'Perlu dirangkai dulu (tidak jalan sendiri)'],
  },
  K1_COACH: {
    id: 'K1_COACH',
    nama: 'Kereta Penumpang Eksekutif (K1)',
    category: 'coach',
    price: 55_000_000_000,
    deliveryDays: 1,
    maxSpeedKmh: 100,
    maxCoaches: 0,
    defaultCoaches: 0,
    formations: [],
    defaultFormation: 0,
    stockLimit: null,
    fuelCostMult: 0.7,
    maintenanceCostMult: 0.8,
    maintenanceFreqMult: 1.0,
    degradationMult: 0.7,
    maxAgeYears: 30,
    selfPropelled: false,
    requiresElectricPower: false,
    requiresLocomotive: true,
    supportRole: null,
    gradeSoftThresholdPct: 1.0,
    gradeSpeedFactor: 1.0,
    overheatRiskMult: 0.0,
    overheatThresholdPct: 99.0,
    laaDamageReductionMult: 1.0,
    pros: ['Kenyamanan eksekutif, umur panjang', 'Dibeli terpisah dan dirangkai ke lokomotif mana pun'],
    cons: ['Lebih mahal dari K3', 'Wajib ditarik lokomotif diesel'],
  },
  KRD_NR: {
    id: 'KRD_NR',
    nama: 'KRD NR',
    category: 'support',
    price: 280_000_000_000,
    deliveryDays: 2,
    maxSpeedKmh: 90,
    maxCoaches: 0,
    defaultCoaches: 0,
    formations: [],
    defaultFormation: 0,
    stockLimit: null,
    fuelCostMult: 1.0,
    maintenanceCostMult: 1.0,
    maintenanceFreqMult: 1.0,
    degradationMult: 1.0,
    maxAgeYears: 25,
    selfPropelled: true,
    requiresElectricPower: false,
    requiresLocomotive: false,
    supportRole: 'rescue_breakdown',
    gradeSoftThresholdPct: 1.0,
    gradeSpeedFactor: 1.0,
    overheatRiskMult: 1.0,
    overheatThresholdPct: 2.0,
    laaDamageReductionMult: 1.0,
    pros: ['Mandiri (diesel, tanpa gerbong)', 'Menolong kereta gangguan/mogok'],
    cons: ['Kecepatan 90 km/j', 'Khusus peran penolong, bukan angkutan penumpang'],
  },
  KUJR: {
    id: 'KUJR',
    nama: 'KUJR',
    category: 'support',
    price: 320_000_000_000,
    deliveryDays: 2,
    maxSpeedKmh: 80,
    maxCoaches: 0,
    defaultCoaches: 0,
    formations: [],
    defaultFormation: 0,
    stockLimit: null,
    fuelCostMult: 1.0,
    maintenanceCostMult: 1.1,
    maintenanceFreqMult: 1.0,
    degradationMult: 1.0,
    maxAgeYears: 25,
    selfPropelled: true,
    requiresElectricPower: false,
    requiresLocomotive: false,
    supportRole: 'laa_maintenance',
    gradeSoftThresholdPct: 1.0,
    gradeSpeedFactor: 1.0,
    overheatRiskMult: 1.0,
    overheatThresholdPct: 2.0,
    laaDamageReductionMult: 0.5,
    pros: ['Mengurangi laju kerusakan LAA −50% saat aktif (kondisi ≥ 25)', 'Mandiri untuk ukur & inspeksi LAA'],
    cons: ['Kecepatan 80 km/j', 'Perawatan sedikit lebih tinggi (1,1×)'],
  },
  KIROW: {
    id: 'KIROW',
    nama: 'Gerbong Kereta Kirow',
    category: 'support',
    price: 450_000_000_000,
    deliveryDays: 5,
    maxSpeedKmh: 80,
    maxCoaches: 0,
    defaultCoaches: 0,
    formations: [],
    defaultFormation: 0,
    stockLimit: null,
    fuelCostMult: 1.0,
    maintenanceCostMult: 1.3,
    maintenanceFreqMult: 1.0,
    degradationMult: 1.0,
    maxAgeYears: 30,
    selfPropelled: false,
    requiresElectricPower: false,
    requiresLocomotive: true,
    supportRole: 'rescue_heavy',
    gradeSoftThresholdPct: 1.0,
    gradeSpeedFactor: 1.0,
    overheatRiskMult: 1.0,
    overheatThresholdPct: 2.0,
    laaDamageReductionMult: 1.0,
    pros: ['Gerbong penolong lengkap (alat berat, medis, crane)', 'Perawatan 1,3×'],
    cons: ['Wajib ditarik lokomotif diesel menganggur/terdekat', 'Tidak bisa bergerak sendiri'],
  },
};

/** [PROPOSED] Biaya tambahan satu gerbong penumpang diesel (rupiah). */
export const DIESEL_COACH_COST = 30_000_000_000;
/** [PROPOSED] Durasi perawatan manual (hari). */
export const FLEET_MAINTENANCE_DAYS = 2;
/** [PROPOSED] Biaya perawatan manual = hargaBeli × 3% × maintenanceCostMult. */
export const FLEET_MAINTENANCE_COST_RATE = 0.03;
/** [PROPOSED] Pemulihan kondisi perawatan manual (+25 s.d. +30, maks 100). */
export const FLEET_MAINTENANCE_CONDITION_GAIN_MIN = 25;
export const FLEET_MAINTENANCE_CONDITION_GAIN_MAX = 30;
/** [PROPOSED] Nilai jual: 50% × faktor kondisi × faktor umur, minimum 10%. */
export const FLEET_SELL_BASE_RATE = 0.5;
export const FLEET_SELL_MIN_RATE = 0.1;
/** [PROPOSED] Refund pengurangan gerbong = nilai jual unit × harga gerbong. */
export const FLEET_COACH_REFUND_RATE = 0.5;
/** [PROPOSED] Syarat minimum kondisi lokomotif untuk menautkan Kirow. */
export const FLEET_KIROW_LOCO_MIN_CONDITION = 20;
/** [PROPOSED] Syarat minimum kondisi KUJR agar efek pengurangan kerusakan LAA aktif. */
export const FLEET_KUJR_MIN_CONDITION = 25;
/** [PROPOSED] Laju degradasi kondisi harian dasar (poin/hari) sebelum pengali model. */
export const FLEET_CONDITION_DECAY_PER_DAY = 0.05;
/** [PROPOSED] Pengali percepatan penuaan saat umur melewati umur desain. */
export const FLEET_AGING_DECAY_MULT = 2.0;
/** [PROPOSED] Panas mesin diesel: laju dasar (poin/detik) & pendinginan. */
export const FLEET_THERMAL_GAIN_PER_SEC = 0.3;
export const FLEET_THERMAL_PASSIVE_COOL_PER_SEC = 0.05;
export const FLEET_THERMAL_COOL_PER_SEC = 0.4;
/** [PROPOSED] Ambang panas untuk status overheat (0..100). */
export const FLEET_OVERHEAT_THRESHOLD = 100;

/** [PROPOSED] Faktor nilai jual unit: 50% × kondisi × umur, minimum 10%. */
export function fleetSellValueFactor(condition: number, ageDays: number, maxAgeYears: number): number {
  const cond = Math.max(0, Math.min(100, Number.isFinite(condition) ? condition : 0)) / 100;
  const lifeDays = Math.max(1, maxAgeYears * 365);
  const ageFactor = Math.max(0, 1 - Math.max(0, Number.isFinite(ageDays) ? ageDays : 0) / lifeDays);
  return Math.max(FLEET_SELL_MIN_RATE, FLEET_SELL_BASE_RATE * cond * ageFactor);
}

/** [PROPOSED] Nilai jual unit (rupiah) — satu sumber untuk UI & engine. */
export function fleetUnitSellValue(input: {
  readonly modelId: FleetModelId;
  readonly purchaseCost: number;
  readonly condition: number;
  readonly ageDays: number;
}): number {
  const spec = FLEET_MODELS[input.modelId];
  const factor = fleetSellValueFactor(input.condition, input.ageDays, spec?.maxAgeYears ?? 25);
  return Math.max(0, Math.round(input.purchaseCost * factor));
}

/** [PROPOSED] Jumlah gerbong valid untuk sebuah diesel (0..maxCoaches). */
export function fleetClampCoaches(modelId: FleetModelId, raw: number | undefined): number {
  const spec = FLEET_MODELS[modelId];
  if (!spec || spec.maxCoaches <= 0) return 0;
  if (typeof raw !== 'number' || !Number.isFinite(raw)) return spec.defaultCoaches;
  return Math.max(0, Math.min(spec.maxCoaches, Math.round(raw)));
}

/** [PROPOSED] Formasi KRL valid (fallback default bila tidak valid). */
export function fleetNormalizeFormation(modelId: FleetModelId, raw: number | undefined): number {
  const spec = FLEET_MODELS[modelId];
  if (!spec || spec.formations.length === 0) return 0;
  if (typeof raw === 'number' && spec.formations.includes(Math.round(raw))) return Math.round(raw);
  return spec.defaultFormation;
}

/** [PROPOSED] Biaya beli unit (rupiah): (harga model + gerbong × Rp30 M) × pengali harga kesulitan. */
export function fleetPurchasePrice(
  modelId: FleetModelId,
  coachCount: number | undefined,
  difficulty: Difficulty,
): number {
  const spec = FLEET_MODELS[modelId];
  if (!spec) return 0;
  const coaches = spec.maxCoaches > 0 ? fleetClampCoaches(modelId, coachCount) : 0;
  const base = spec.price + coaches * DIESEL_COACH_COST;
  return Math.round(base * DIFFICULTY_BALANCE[difficulty].trainPriceMult);
}

/** [PROPOSED] Biaya beli satu gerbong tambahan (rupiah). */
export function fleetCoachPrice(difficulty: Difficulty): number {
  return Math.round(DIESEL_COACH_COST * DIFFICULTY_BALANCE[difficulty].trainPriceMult);
}

/**
 * [PROPOSED] Biaya/perubahan gerbong (signed): positif = biaya tambah, negatif = refund kurang.
 * Dipakai bersama UI & engine (expectedCost).
 */
export function fleetCoachChangeDelta(input: {
  readonly modelId: FleetModelId;
  readonly currentCoaches: number;
  readonly newCoaches: number;
  readonly condition: number;
  readonly ageDays: number;
  readonly difficulty: Difficulty;
}): number {
  const spec = FLEET_MODELS[input.modelId];
  if (!spec || spec.maxCoaches <= 0) return 0;
  const delta = Math.round(input.newCoaches) - Math.round(input.currentCoaches);
  if (delta === 0) return 0;
  if (delta > 0) return Math.round(delta * fleetCoachPrice(input.difficulty));
  const factor = fleetSellValueFactor(input.condition, input.ageDays, spec.maxAgeYears);
  return -Math.round(
    Math.abs(delta) * DIESEL_COACH_COST * DIFFICULTY_BALANCE[input.difficulty].trainPriceMult * factor,
  );
}

/** [PROPOSED] Biaya perawatan manual unit (rupiah). */
export function fleetMaintenancePrice(modelId: FleetModelId, difficulty: Difficulty): number {
  const spec = FLEET_MODELS[modelId];
  if (!spec) return 0;
  return Math.round(
    spec.price *
      FLEET_MAINTENANCE_COST_RATE *
      spec.maintenanceCostMult *
      DIFFICULTY_BALANCE[difficulty].maintenanceMult,
  );
}

/** [PROPOSED] Lama pengiriman unit (hari, tempo terapan). */
export function fleetDeliveryDays(modelId: FleetModelId, pace?: ProjectPace | null): number {
  return applyProjectPace(FLEET_MODELS[modelId]?.deliveryDays ?? 0, pace);
}

/** [PROPOSED] Lama pengiriman unit (tick); 0 bila konstruksi instan. */
export function fleetDeliveryTicks(
  modelId: FleetModelId,
  instantConstruction: boolean,
  pace?: ProjectPace | null,
): number {
  return projectPaceTicks(FLEET_MODELS[modelId]?.deliveryDays ?? 0, instantConstruction, pace);
}

/** [PROPOSED] Lama perawatan manual (tick); 0 bila konstruksi instan. */
export function fleetMaintenanceTicks(
  instantConstruction: boolean,
  pace?: ProjectPace | null,
): number {
  return projectPaceTicks(FLEET_MAINTENANCE_DAYS, instantConstruction, pace);
}

/** [PROPOSED] Lama perawatan manual (hari, tempo terapan). */
export function fleetMaintenanceDays(pace?: ProjectPace | null): number {
  return applyProjectPace(FLEET_MAINTENANCE_DAYS, pace);
}
