/**
 * calendar.ts — Turunan dari totalTick untuk kalender permainan 24 jam / 30 hari / 12 bulan.
 *
 * Semua fungsi murni. Tidak ada Date.now(), performance.now(), atau Math.random().
 */

import {
  DAYS_PER_MONTH,
  DAYS_PER_WEEK,
  HOURS_PER_DAY,
  MINUTES_PER_HOUR,
  MONTHS_PER_YEAR,
  RAINY_MONTHS_END,
  RAINY_MONTHS_START,
  SECONDS_PER_DAY,
  SECONDS_PER_HOUR,
  SECONDS_PER_MINUTE,
  TICKS_PER_DAY,
  TICKS_PER_MONTH,
  TICK_GAME_SEC,
  WEEKDAY_NAMES,
} from '../balance';
import type { TimeState } from '../types';

/** Hari ke berapa dalam minggu (0 = Senin) untuk indeks hari tertentu. */
export function weekdayIndexOf(dayIndex: number): number {
  return ((dayIndex % DAYS_PER_WEEK) + DAYS_PER_WEEK) % DAYS_PER_WEEK;
}

/**
 * Akhir pekan = hari ke-6,7,13,14,20,21,27,28 tiap bulan (dayOfMonth % 7 === 6 atau 0).
 * Hari 29–30 adalah hari kerja.
 */
export function isWeekendDay(dayOfMonth: number): boolean {
  const mod = dayOfMonth % DAYS_PER_WEEK;
  return mod === 6 || mod === 0;
}

/** Musim hujan bulan 11–3; musim kering bulan 4–10. */
export function seasonOfMonth(month: number): 'rainy' | 'dry' {
  return month >= RAINY_MONTHS_START || month <= RAINY_MONTHS_END ? 'rainy' : 'dry';
}

/** Hitung semua turunan kalender dari totalTick. */
export function computeTimeState(totalTick: number): TimeState {
  const totalGameSec = totalTick * TICK_GAME_SEC;
  const secondOfDay = totalGameSec % SECONDS_PER_DAY;
  const hour = Math.floor(secondOfDay / SECONDS_PER_HOUR);
  const minute = Math.floor(secondOfDay / SECONDS_PER_MINUTE) % MINUTES_PER_HOUR;
  const second = secondOfDay % SECONDS_PER_MINUTE;

  const dayIndex = Math.floor(totalGameSec / SECONDS_PER_DAY);
  const dayOfMonth = (dayIndex % DAYS_PER_MONTH) + 1;
  const monthIndex = Math.floor(dayIndex / DAYS_PER_MONTH);
  const month = (monthIndex % MONTHS_PER_YEAR) + 1;
  const year = Math.floor(monthIndex / MONTHS_PER_YEAR) + 1;

  const weekdayName = WEEKDAY_NAMES[weekdayIndexOf(dayIndex)] ?? WEEKDAY_NAMES[0];
  const isWeekend = isWeekendDay(dayOfMonth);
  const season = seasonOfMonth(month);
  const isNewDay = totalTick > 0 && totalTick % TICKS_PER_DAY === 0;
  const isMonthClose = totalTick > 0 && totalTick % TICKS_PER_MONTH === 0;
  const isAutosaveDue = isMonthClose || (isNewDay && dayIndex % 2 === 0);

  return {
    totalTick,
    totalGameSec,
    secondOfDay,
    hour: hour % HOURS_PER_DAY,
    minute,
    second,
    dayIndex,
    dayOfMonth,
    monthIndex,
    month,
    year,
    weekdayName,
    isWeekend,
    season,
    isNewDay,
    isMonthClose,
    isAutosaveDue,
  };
}

/** Jam permainan (0–23) pada band profil permintaan. */
export function hourBandIndex(hour: number): number {
  return Math.max(0, Math.min(23, Math.floor(hour)));
}
