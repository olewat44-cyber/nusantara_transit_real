import { describe, expect, it } from 'vitest';
import {
  DAYS_PER_MONTH,
  GAME_SEC_PER_REAL_SEC_AT_1X,
  TICKS_PER_REAL_SEC_AT_1X,
  MAX_CATCHUP_REAL_MS,
  MAX_DT_MS,
  MAX_SPEED,
  MAX_TICKS_PER_STEP,
  MONTHS_PER_YEAR,
  TICKS_PER_DAY,
  TICKS_PER_HOUR,
  TICKS_PER_MIN,
  TICKS_PER_MONTH,
  TICKS_PER_YEAR,
  TICK_GAME_SEC,
} from '../../src/engine/balance';
import { computeTimeState, isWeekendDay, seasonOfMonth } from '../../src/engine/time/calendar';
import {
  applyCatchUp,
  catchUpMs,
  clampDtMs,
  createLoopState,
  stepLoop,
} from '../../src/engine/time/clock';

describe('U-06 Waktu & Kalender', () => {
  it('1 tick = 6 dtk, 10 tick = 1 mnt, 600 tick = 1 jam', () => {
    expect(TICK_GAME_SEC).toBe(6);
    expect(TICKS_PER_MIN).toBe(10);
    expect(TICKS_PER_HOUR).toBe(600);
    const t0 = computeTimeState(0);
    expect(t0.secondOfDay).toBe(0);
    const t1 = computeTimeState(1);
    expect(t1.totalGameSec).toBe(6);
    expect(t1.second).toBe(6);
    const t10 = computeTimeState(10);
    expect(t10.minute).toBe(1);
    expect(t10.second).toBe(0);
    expect(computeTimeState(600).hour).toBe(1);
  });

  it('14.400 tick = 1 hari; 432.000 tick = 1 bulan (288 menit nyata @1×); 5.184.000 tick = 1 tahun', () => {
    expect(TICKS_PER_DAY).toBe(14_400);
    expect(TICKS_PER_MONTH).toBe(432_000);
    expect(TICKS_PER_YEAR).toBe(5_184_000);
    // @1×: 25 tick per detik nyata (2,5× laju awal) → 432.000 / 25 = 17.280 dtk = 288 menit.
    const realMinutesPerMonthAt1x = (TICKS_PER_MONTH * TICK_GAME_SEC) / GAME_SEC_PER_REAL_SEC_AT_1X / 60;
    expect(TICKS_PER_REAL_SEC_AT_1X).toBe(25);
    expect(realMinutesPerMonthAt1x).toBe(288);
    // 1 hari permainan = 576 dtk nyata @1× (9,6 menit) → 72 dtk @8× (1,2 menit).
    expect(TICKS_PER_DAY / TICKS_PER_REAL_SEC_AT_1X).toBe(576);
    expect(TICKS_PER_DAY / (TICKS_PER_REAL_SEC_AT_1X * 8)).toBe(72);

    const day1End = computeTimeState(TICKS_PER_DAY - 1);
    expect(day1End.dayIndex).toBe(0);
    expect(day1End.hour).toBe(23);
    expect(day1End.minute).toBe(59);
    const day2 = computeTimeState(TICKS_PER_DAY);
    expect(day2.dayIndex).toBe(1);
    expect(day2.dayOfMonth).toBe(2);
    expect(day2.hour).toBe(0);

    const month1 = computeTimeState(TICKS_PER_MONTH);
    expect(month1.dayIndex).toBe(DAYS_PER_MONTH);
    expect(month1.dayOfMonth).toBe(1);
    expect(month1.month).toBe(2);
    expect(month1.monthIndex).toBe(1);

    const year1 = computeTimeState(TICKS_PER_YEAR);
    expect(year1.year).toBe(2);
    expect(year1.month).toBe(1);
    expect(year1.dayOfMonth).toBe(1);
    expect(year1.monthIndex).toBe(MONTHS_PER_YEAR);
    expect(computeTimeState(TICKS_PER_YEAR - 1).year).toBe(1);
  });

  it('tanggal 1 = Senin, Hari 1, Bln 1, Thn 1 pukul 00:00', () => {
    const t = computeTimeState(0);
    expect(t.weekdayName).toBe('Senin');
    expect(t.dayOfMonth).toBe(1);
    expect(t.month).toBe(1);
    expect(t.year).toBe(1);
    expect(t.hour).toBe(0);
    expect(t.minute).toBe(0);
    expect(t.weekdayName).toBe('Senin');
  });

  it('akhir pekan tepat hari 6,7,13,14,20,21,27,28; hari 29–30 hari kerja', () => {
    const weekendDays: number[] = [];
    for (let day = 1; day <= 30; day += 1) {
      if (isWeekendDay(day)) weekendDays.push(day);
    }
    expect(weekendDays).toEqual([6, 7, 13, 14, 20, 21, 27, 28]);
    expect(isWeekendDay(29)).toBe(false);
    expect(isWeekendDay(30)).toBe(false);
    // Turunan dari time state: dayOfMonth 29, 30 bukan akhir pekan.
    for (const dayOfMonth of [29, 30]) {
      const tick = (dayOfMonth - 1) * TICKS_PER_DAY;
      expect(computeTimeState(tick).isWeekend).toBe(false);
    }
    for (const dayOfMonth of [6, 7, 13, 14, 20, 21, 27, 28]) {
      const tick = (dayOfMonth - 1) * TICKS_PER_DAY;
      expect(computeTimeState(tick).isWeekend).toBe(true);
    }
  });

  it('musim hujan bulan 11–3, musim kering bulan 4–10', () => {
    const rainy = [11, 12, 1, 2, 3];
    const dry = [4, 5, 6, 7, 8, 9, 10];
    for (let month = 1; month <= 12; month += 1) {
      expect(seasonOfMonth(month)).toBe(rainy.includes(month) ? 'rainy' : 'dry');
    }
    for (const month of dry) expect(seasonOfMonth(month)).toBe('dry');
    for (const month of [11, 12, 1, 2, 3]) {
      const tick = (month - 1) * TICKS_PER_MONTH;
      expect(computeTimeState(tick).season).toBe('rainy');
    }
    for (const month of [4, 7, 10]) {
      const tick = (month - 1) * TICKS_PER_MONTH;
      expect(computeTimeState(tick).season).toBe('dry');
    }
  });

  it('isMonthClose tepat sekali saat totalTick % 432_000 === 0 && totalTick > 0', () => {
    expect(computeTimeState(0).isMonthClose).toBe(false);
    expect(computeTimeState(TICKS_PER_MONTH - 1).isMonthClose).toBe(false);
    expect(computeTimeState(TICKS_PER_MONTH).isMonthClose).toBe(true);
    expect(computeTimeState(TICKS_PER_MONTH + 1).isMonthClose).toBe(false);
    expect(computeTimeState(TICKS_PER_MONTH * 3).isMonthClose).toBe(true);
    let count = 0;
    for (let tick = 1; tick <= TICKS_PER_MONTH * 2; tick += 1) {
      if (tick % TICKS_PER_MONTH === 0) count += 1;
    }
    expect(count).toBe(2);
  });

  it('isNewDay dan isAutosaveDue sesuai definisi', () => {
    expect(computeTimeState(0).isNewDay).toBe(false);
    expect(computeTimeState(TICKS_PER_DAY).isNewDay).toBe(true);
    expect(computeTimeState(TICKS_PER_DAY + 1).isNewDay).toBe(false);
    // Hari baru dengan dayIndex genap → autosave; dayIndex ganjil → tidak.
    expect(computeTimeState(TICKS_PER_DAY * 2).isAutosaveDue).toBe(true);
    expect(computeTimeState(TICKS_PER_DAY * 3).isAutosaveDue).toBe(false);
    expect(computeTimeState(TICKS_PER_MONTH * 15).isMonthClose).toBe(true);
  });
});

describe('Akumulator waktu (fixed timestep)', () => {
  it('dt nyata di-clamp 250 ms', () => {
    expect(clampDtMs(100)).toBe(100);
    expect(clampDtMs(250)).toBe(250);
    expect(clampDtMs(10_000)).toBe(MAX_DT_MS);
    expect(clampDtMs(-5)).toBe(0);
    expect(clampDtMs(Number.NaN)).toBe(0);

    // 250 ms @1× = 37,5 dtk permainan = 6 tick (sisa 1,5 dtk), bukan 1500 tick dari 10 dtk nyata.
    const result = stepLoop(createLoopState(), 10_000, 1);
    expect(result.ticks).toBe(6);
    expect(result.loop.accumulatorGameSec).toBeCloseTo(1.5, 9);
  });

  it('akumulator 1×: 100 ms nyata = 2 tick; sisa akumulator dipertahankan', () => {
    let loop = createLoopState();
    const first = stepLoop(loop, 50, 1); // 50 ms → 7,5 dtk → 1 tick (sisa 1,5 dtk)
    loop = first.loop;
    expect(first.ticks).toBe(1);
    expect(loop.accumulatorGameSec).toBeCloseTo(1.5, 9);
    const second = stepLoop(loop, 50, 1); // +7,5 dtk = 9 dtk → 1 tick (sisa 3 dtk)
    expect(second.ticks).toBe(1);
    expect(second.loop.accumulatorGameSec).toBeCloseTo(3, 9);
  });

  it('catch-up setelah hidden dibatasi 2 dtk nyata', () => {
    expect(catchUpMs(60_000)).toBe(MAX_CATCHUP_REAL_MS);
    expect(catchUpMs(500)).toBe(500);
    const loop = applyCatchUp(createLoopState(), 60_000, 1);
    // 2 dtk nyata @1× = 300 dtk permainan = 50 tick.
    expect(loop.accumulatorGameSec).toBeCloseTo(300, 9);
    const step = stepLoop(loop, 1, 1);
    expect(step.ticks).toBe(50);
  });

  it('perubahan kecepatan hanya berlaku di awal langkah (di antara tick)', () => {
    // 100 ms @2× = 30 dtk = 5 tick.
    const at2x = stepLoop(createLoopState(), 100, 2);
    expect(at2x.ticks).toBe(5);
    // 100 ms @8× = 120 dtk = 20 tick.
    const at8x = stepLoop(createLoopState(), 100, 8);
    expect(at8x.ticks).toBe(20);
    // Kecepatan di luar rentang di-clamp ke [0,5×, 8×].
    const over = stepLoop(createLoopState(), 100, 100);
    expect(over.ticks).toBe(20);
  });

  it('batas pengaman 64 tick per langkah', () => {
    expect(MAX_TICKS_PER_STEP).toBe(64);
    const huge = applyCatchUp(createLoopState(), MAX_CATCHUP_REAL_MS, MAX_SPEED); // 960 dtk
    const step = stepLoop(huge, 1, MAX_SPEED);
    expect(step.ticks).toBe(MAX_TICKS_PER_STEP);
    // Sisa tidak menumpuk tanpa batas: < 1 tick.
    expect(step.loop.accumulatorGameSec).toBeLessThan(TICK_GAME_SEC);
  });
});
