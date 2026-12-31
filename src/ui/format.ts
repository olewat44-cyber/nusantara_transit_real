/**
 * format.ts — Pemformat angka, rupiah, tanggal, dan waktu (id-ID).
 * Boleh diimpor oleh ui/** dan app/**.
 */

import type { TimeState } from '../engine/types';
import { TICKS_PER_DAY, TICKS_PER_HOUR, TICKS_PER_MIN } from '../engine/balance';

const idNumber = new Intl.NumberFormat('id-ID');

function oneDecimal(value: number): string {
  return new Intl.NumberFormat('id-ID', { minimumFractionDigits: 1, maximumFractionDigits: 1 }).format(value);
}

/**
 * Format rupiah ringkas: Rp160,0 T (triliun) / Rp12,4 M (miliar) / Rp850 jt (juta).
 * Nilai di bawah 1 juta ditampilkan penuh, mis. Rp750.000.
 */
export function formatRupiah(value: number): string {
  if (!Number.isFinite(value)) return 'Rp0';
  const sign = value < 0 ? '-' : '';
  const abs = Math.abs(Math.round(value));
  if (abs >= 1_000_000_000_000) return `${sign}Rp${oneDecimal(abs / 1_000_000_000_000)} T`;
  if (abs >= 1_000_000_000) return `${sign}Rp${oneDecimal(abs / 1_000_000_000)} M`;
  if (abs >= 1_000_000) return `${sign}Rp${Math.round(abs / 1_000_000)} jt`;
  return `${sign}Rp${idNumber.format(abs)}`;
}

/** Format angka dengan pemisah ribuan Indonesia. */
export function formatNumber(value: number, maxFractionDigits = 0): string {
  if (!Number.isFinite(value)) return '0';
  return new Intl.NumberFormat('id-ID', { maximumFractionDigits: maxFractionDigits }).format(value);
}

/** Format kecepatan, mis. "1×" atau "0,5×". */
export function formatSpeed(speed: number): string {
  const rounded = Math.round(speed * 10) / 10;
  const text = Number.isInteger(rounded) ? String(rounded) : oneDecimal(rounded);
  return `${text}×`;
}

function pad2(value: number): string {
  return String(Math.floor(value)).padStart(2, '0');
}

/** "Senin, Hari 1, Bln 1, Thn 1 · 05:00 WIB" */
export function formatGameDate(time: TimeState): string {
  return `${time.weekdayName}, Hari ${time.dayOfMonth}, Bln ${time.month}, Thn ${time.year} · ${pad2(time.hour)}:${pad2(time.minute)} WIB`;
}

/** Tanggal singkat: "Hari 1, Bln 1, Thn 1". */
export function formatGameDateShort(time: TimeState): string {
  return `Hari ${time.dayOfMonth}, Bln ${time.month}, Thn ${time.year}`;
}

/** Format ukuran byte: "12,4 KB" / "1,2 MB". */
export function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes < 0) return '0 B';
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${oneDecimal(bytes / 1024)} KB`;
  return `${oneDecimal(bytes / (1024 * 1024))} MB`;
}

/** Potong checksum agar ringkas di daftar slot, mis. "sha256:ab12…9f3c". */
export function formatChecksumShort(checksum: string): string {
  const separator = checksum.indexOf(':');
  if (separator <= 0) return checksum.slice(0, 16);
  const algo = checksum.slice(0, separator);
  const hex = checksum.slice(separator + 1);
  if (hex.length <= 12) return checksum;
  return `${algo}:${hex.slice(0, 6)}…${hex.slice(-4)}`;
}

/** Waktu bermain nyata: "1j 02m 03d". */
export function formatPlayTime(seconds: number): string {
  const safe = Math.max(0, Math.floor(seconds));
  const hours = Math.floor(safe / 3600);
  const minutes = Math.floor((safe % 3600) / 60);
  const secs = safe % 60;
  if (hours > 0) return `${hours}j ${pad2(minutes)}m ${pad2(secs)}d`;
  return `${minutes}m ${pad2(secs)}d`;
}

/** Koordinat: "106,8272°, -6,1754°". */
export function formatCoord(lng: number, lat: number): string {
  return `${new Intl.NumberFormat('id-ID', { maximumFractionDigits: 4 }).format(lng)}°, ${new Intl.NumberFormat('id-ID', { maximumFractionDigits: 4 }).format(lat)}°`;
}

/** Jam nyata lokal untuk metadata tampilan: "20/12/2026 19.05". */
export function formatRealTimestamp(ms: number): string {
  try {
    return new Intl.DateTimeFormat('id-ID', {
      day: '2-digit',
      month: '2-digit',
      year: 'numeric',
      hour: '2-digit',
      minute: '2-digit',
    }).format(new Date(ms));
  } catch {
    return '-';
  }
}

/** Sisa durasi proyek konstruksi (tick → teks id-ID). */
export function formatRemainingDuration(remainingTicks: number): string {
  const safe = Math.max(0, Math.floor(remainingTicks));
  if (safe < TICKS_PER_MIN) return '< 1 mnt';
  if (safe >= TICKS_PER_DAY) {
    // id-ID memakai koma desimal ("2,5 hari"); ICU Node modern memakai titik, jadi format eksplisit.
    const days = safe / TICKS_PER_DAY;
    const tenths = Math.round(days * 10);
    const whole = Math.floor(tenths / 10);
    const frac = tenths % 10;
    const wholeText = new Intl.NumberFormat('id-ID').format(whole);
    return `${wholeText},${frac} hari`;
  }
  if (safe >= TICKS_PER_HOUR) {
    const hours = Math.floor(safe / TICKS_PER_HOUR);
    const minutes = Math.floor((safe % TICKS_PER_HOUR) / TICKS_PER_MIN);
    if (minutes > 0) return `${hours} jam ${minutes} mnt`;
    return `${hours} jam`;
  }
  const minutes = Math.floor(safe / TICKS_PER_MIN);
  return `${minutes} mnt`;
}
