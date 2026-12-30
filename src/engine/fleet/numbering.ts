/**
 * fleet/numbering.ts — Penomoran sarana realistis gaya perkeretaapian Indonesia (Tahap 4B1-FIX).
 *
 * Format resmi: `{JENIS_MESIN} {YY} {SERI}` — contoh `CC 201 83 01`, `K3 0 26 01`,
 * `JR 205 14 01`, `CLI 125 26 01`, `KRD NR 26 01`, `KUJR 26 01`, `KRW 26 01`.
 *
 *  - JENIS_MESIN : awalan jenis sarana (`FLEET_TYPE_PREFIXES` di balance.ts).
 *  - YY          : 2 digit tahun pembuatan/pengiriman. Model klasik memakai batch tahun
 *                  (FLEET_BUILD_YEAR_BATCHES); sarana rakitan baru memakai tahun in-game.
 *  - SERI        : nomor urut 2+ digit (01, 02, ..., 99, 100) yang naik monoton per
 *                  `${JENIS}|${YY}` dan TIDAK pernah direset saat unit dijual.
 *
 * Murni & deterministik: tanpa DOM, tanpa Math.random, tanpa Date.now.
 */

import {
  FLEET_BASE_GAME_YEAR,
  FLEET_BUILD_YEAR_BATCHES,
  FLEET_TYPE_PREFIXES,
  TICKS_PER_YEAR,
} from '../balance';

/** Awalan jenis mesin/sarana untuk sebuah model (fallback: id model). */
export function fleetTypePrefix(modelId: string): string {
  return FLEET_TYPE_PREFIXES[modelId] ?? modelId.toUpperCase();
}

/** Tahun in-game 4 digit dari total tick permainan. */
export function gameYearOf(totalTick: number): number {
  const years = Number.isFinite(totalTick) ? Math.floor(Math.max(0, totalTick) / TICKS_PER_YEAR) : 0;
  return FLEET_BASE_GAME_YEAR + years;
}

/** Kode tahun 2 digit (mis. 1983 → 83). */
export function yearCodeOf(buildYear: number): string {
  const value = Number.isFinite(buildYear) ? Math.abs(Math.round(buildYear)) % 100 : 0;
  return String(value).padStart(2, '0');
}

/** Kunci counter nomor seri per jenis sarana & batch tahun. */
export function fleetSerialKey(typePrefix: string, buildYear: number): string {
  return `${typePrefix}|${yearCodeOf(buildYear)}`;
}

/** Format penomoran resmi: `CC 201 83 01`. */
export function formatFleetNumber(typePrefix: string, buildYear: number, serial: number): string {
  const serialText = String(Math.max(1, Math.round(serial))).padStart(2, '0');
  return `${typePrefix} ${yearCodeOf(buildYear)} ${serialText}`;
}

export interface FleetNumberAllocation {
  /** Nomor sarana final, mis. `CC 201 83 01`. */
  readonly fleetNumber: string;
  /** Tahun pembuatan 4 digit (mis. 1983). */
  readonly buildYear: number;
  /** Nomor urut seri (1, 2, 3, ...). */
  readonly serial: number;
  /** Kunci counter yang dipakai. */
  readonly key: string;
  /** Counter terbaru yang harus disimpan di `state.fleet.nextSerialByKey`. */
  readonly nextSerialByKey: Readonly<Record<string, number>>;
}

export interface AllocateFleetNumberInput {
  readonly modelId: string;
  /** Jumlah unit model ini yang sudah pernah dimiliki (menentukan giliran batch tahun). */
  readonly modelCount: number;
  /** Tahun in-game (untuk sarana tanpa batch tahun klasik). */
  readonly gameYear: number;
  readonly nextSerialByKey: Readonly<Record<string, number>>;
}

/**
 * Alokasikan nomor sarana berikutnya. Counter naik monoton per `${JENIS}|${YY}` sehingga
 * nomor unit yang pernah keluar TIDAK pernah dipakai ulang walau unit dijual.
 */
export function allocateFleetNumber(input: AllocateFleetNumberInput): FleetNumberAllocation {
  const prefix = fleetTypePrefix(input.modelId);
  const batch = FLEET_BUILD_YEAR_BATCHES[input.modelId];
  let buildYear: number;
  if (batch && batch.length > 0) {
    // Tahun batch kanonik (indeks 0) dipakai agar nomor urut per tahun tetap berurutan.
    buildYear = batch[0] ?? input.gameYear;
  } else {
    buildYear = input.gameYear;
  }
  const key = fleetSerialKey(prefix, buildYear);
  const prev = input.nextSerialByKey[key] ?? 0;
  const serial = (Number.isFinite(prev) ? Math.max(0, Math.round(prev)) : 0) + 1;
  const nextSerialByKey = { ...input.nextSerialByKey, [key]: serial };
  return {
    fleetNumber: formatFleetNumber(prefix, buildYear, serial),
    buildYear,
    serial,
    key,
    nextSerialByKey,
  };
}

export interface ParsedFleetNumber {
  readonly prefix: string;
  readonly yearCode: string;
  readonly serial: string;
  readonly buildYear: number | null;
}

/** Uraikan kembali nomor sarana menjadi bagian-bagiannya (untuk keterangan UI). */
export function parseFleetNumber(fleetNumber: string): ParsedFleetNumber | null {
  const parts = fleetNumber.trim().split(/\s+/);
  if (parts.length < 3) return null;
  const serial = parts[parts.length - 1] ?? '';
  const yearCode = parts[parts.length - 2] ?? '';
  const prefix = parts.slice(0, parts.length - 2).join(' ');
  if (!isDigits(yearCode, 2) || !isDigits(serial, 2)) return null;
  const yy = Number.parseInt(yearCode, 10);
  // Kode 2 digit >= 50 dianggap abad ke-20 (1977..1999), sisanya abad ke-21.
  return { prefix, yearCode, serial, buildYear: Number.isFinite(yy) ? (yy >= 50 ? 1900 : 2000) + yy : null };
}

function isDigits(value: string, minLength: number): boolean {
  if (value.length < minLength) return false;
  for (const ch of value) {
    if (ch < '0' || ch > '9') return false;
  }
  return true;
}

/** Keterangan arti kode untuk kartu UI: "Jenis CC 201 · Thn 1983 · No. 01". */
export function describeFleetNumber(fleetNumber: string): string {
  const parsed = parseFleetNumber(fleetNumber);
  if (!parsed) return fleetNumber;
  const year = parsed.buildYear ?? 2000;
  return `Jenis ${parsed.prefix} · Thn ${year} · No. ${parsed.serial}`;
}
