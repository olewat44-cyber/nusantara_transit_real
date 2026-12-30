import { describe, expect, it } from 'vitest';
import {
  BALANCE_PRESET,
  BUDGET_ENVELOPE,
  BUDGET_ENVELOPE_DENOMINATOR,
  BUDGET_ENVELOPE_FRACTIONS,
  DEFAULT_TRACK_SPEED_CLASS_KMH,
  DEMAND_PROFILE_WEEKDAY,
  DEMAND_PROFILE_WEEKEND,
  DIFFICULTIES,
  DIFFICULTY_BALANCE,
  HOUR_BAND_BY_HOUR,
  HOUR_BANDS,
  REGION_METADATA,
  TRACK_CONSTRUCTION_COST_FACTOR,
  TRACK_CONSTRUCTION_TIME_FACTOR,
  WEEKEND_TRIP_RATE_MULT,
  type BudgetEnvelopeKey,
  type RegionId,
} from '../../src/engine/balance';
import { createNewGame, tick } from '../../src/engine/engine';
import { nextFloat, nextInt, nextUint32, seedRng } from '../../src/engine/time/prng';
import type { RNGState } from '../../src/engine/types';

function runTicks(seed: number, ticks: number): ReturnType<typeof createNewGame> {
  let state = createNewGame({ mode: 'Normal', difficulty: 'Normal', company: 'Uji', seed });
  for (let i = 0; i < ticks; i += 1) state = tick(state).state;
  return state;
}

function drawFloats(rng: RNGState, count: number): number[] {
  const out: number[] = [];
  let state = rng;
  for (let i = 0; i < count; i += 1) {
    const step = nextFloat(state);
    state = step.rng;
    out.push(step.value);
  }
  return out;
}

describe('Determinisme PRNG & Engine', () => {
  it('dua run terpisah dari seed sama selama 10.000 tick identik 100%', () => {
    const a = runTicks(123_456, 10_000);
    const b = runTicks(123_456, 10_000);
    expect(a.time.totalTick).toBe(10_000);
    expect(a.time.totalGameSec).toBe(60_000);
    expect(JSON.stringify(a)).toBe(JSON.stringify(b));
    expect(a.rng).toEqual(b.rng);
    expect(a.cash).toBe(b.cash);
  });

  it('urutan angka acak 100% identik untuk seed sama (10.000 undian)', () => {
    const a = drawFloats(seedRng(42), 10_000);
    const b = drawFloats(seedRng(42), 10_000);
    expect(a).toEqual(b);
    expect(a).toHaveLength(10_000);
    for (const value of a.slice(0, 200)) {
      expect(value).toBeGreaterThanOrEqual(0);
      expect(value).toBeLessThan(1);
    }
  });

  it('seed berbeda menghasilkan state dan angka acak berbeda', () => {
    const a = runTicks(1, 100);
    const b = runTicks(2, 100);
    expect(a.seed).not.toBe(b.seed);
    expect(a.rng).not.toEqual(b.rng);
    expect(JSON.stringify(a)).not.toBe(JSON.stringify(b));
    expect(drawFloats(seedRng(1), 20)).not.toEqual(drawFloats(seedRng(2), 20));
  });

  it('state PRNG tetap 2 word uint32 dan tidak pernah nol', () => {
    let rng = seedRng(0);
    expect(rng).toEqual({ s0: expect.any(Number), s1: expect.any(Number) });
    for (let i = 0; i < 1000; i += 1) {
      const step = nextUint32(rng);
      rng = step.rng;
      expect(rng.s0).toBeGreaterThanOrEqual(0);
      expect(rng.s0).toBeLessThanOrEqual(0xffff_ffff);
      expect(rng.s1).toBeGreaterThanOrEqual(0);
      expect(rng.s1).toBeLessThanOrEqual(0xffff_ffff);
      expect(rng.s0 | rng.s1).not.toBe(0);
      expect(Number.isInteger(step.value)).toBe(true);
    }
    const zero = seedRng(0);
    expect(zero.s0 === 0 && zero.s1 === 0).toBe(false);
  });

  it('nextInt inklusif dan menghormati batas', () => {
    let rng = seedRng(777);
    const seen = new Set<number>();
    for (let i = 0; i < 500; i += 1) {
      const step = nextInt(rng, 1, 6);
      rng = step.rng;
      expect(step.value).toBeGreaterThanOrEqual(1);
      expect(step.value).toBeLessThanOrEqual(6);
      seen.add(step.value);
    }
    expect([...seen].sort()).toEqual([1, 2, 3, 4, 5, 6]);
  });
});

describe('Invarian balance.ts', () => {
  it('pecahan amplop anggaran total tepat 100% (eksak dari 160)', () => {
    expect(BUDGET_ENVELOPE.rel).toBe(42);
    expect(BUDGET_ENVELOPE.stasiun).toBe(28);
    expect(BUDGET_ENVELOPE.armada).toBe(30);
    expect(BUDGET_ENVELOPE.laa).toBe(25);
    expect(BUDGET_ENVELOPE.depo).toBe(6);
    expect(BUDGET_ENVELOPE.operasional).toBe(17);
    expect(BUDGET_ENVELOPE.cadangan).toBe(12);
    expect(BUDGET_ENVELOPE_DENOMINATOR).toBe(160);
    const keys = Object.keys(BUDGET_ENVELOPE) as BudgetEnvelopeKey[];
    const numeratorSum = keys.reduce((sum, key) => sum + BUDGET_ENVELOPE[key], 0);
    expect(numeratorSum).toBe(160);
    const fractionSum = keys.reduce((sum, key) => sum + BUDGET_ENVELOPE_FRACTIONS[key], 0);
    expect(fractionSum).toBeCloseTo(1, 12);
    for (const key of keys) {
      expect(BUDGET_ENVELOPE_FRACTIONS[key]).toBe(BUDGET_ENVELOPE[key] / 160);
    }
    // Modal awal Easy/Normal/Hard memakai amplop yang sama (semua 100%).
    for (const difficulty of DIFFICULTIES) {
      expect(DIFFICULTY_BALANCE[difficulty].initialMoney).toBeGreaterThan(0);
      expect(DIFFICULTY_BALANCE[difficulty].initialMoney % 160).toBe(0);
    }
    expect(DIFFICULTY_BALANCE.Easy.initialMoney).toBe(200_000_000_000_000);
    expect(DIFFICULTY_BALANCE.Normal.initialMoney).toBe(160_000_000_000_000);
    expect(DIFFICULTY_BALANCE.Hard.initialMoney).toBe(140_000_000_000_000);
    expect(DIFFICULTY_BALANCE.Easy.annualInterestRate).toBe(0.06);
    expect(DIFFICULTY_BALANCE.Normal.annualInterestRate).toBe(0.09);
    expect(DIFFICULTY_BALANCE.Hard.annualInterestRate).toBe(0.13);
    expect(DIFFICULTY_BALANCE.Easy.debtLimitRatio).toBe(0.35);
    expect(DIFFICULTY_BALANCE.Normal.debtLimitRatio).toBe(0.25);
    expect(DIFFICULTY_BALANCE.Hard.debtLimitRatio).toBe(0.15);
  });

  it('profil jam hari kerja total 100%', () => {
    const sum = HOUR_BANDS.reduce((acc, band) => acc + DEMAND_PROFILE_WEEKDAY.bands[band], 0);
    expect(sum).toBeCloseTo(1, 12);
    expect(DEMAND_PROFILE_WEEKDAY.tripRate).toBe(2.2);
    // Setiap jam 0–23 memetakan ke band yang ada.
    expect(HOUR_BAND_BY_HOUR).toHaveLength(24);
    for (const band of HOUR_BAND_BY_HOUR) expect(HOUR_BANDS).toContain(band);
    const counted = HOUR_BAND_BY_HOUR.reduce<Record<string, number>>((acc, band) => {
      acc[band] = (acc[band] ?? 0) + 1;
      return acc;
    }, {});
    expect(counted['00-05']).toBe(5);
    expect(counted['09-12']).toBe(3);
    expect(counted['12-16']).toBe(4);
    expect(counted['19-00']).toBe(5);
  });

  it('profil jam akhir pekan total 100% dan tripRate 1,54 (tidak dikali 0,7 dua kali)', () => {
    const sum = HOUR_BANDS.reduce((acc, band) => acc + DEMAND_PROFILE_WEEKEND.bands[band], 0);
    expect(sum).toBeCloseTo(1, 12);
    expect(DEMAND_PROFILE_WEEKEND.tripRate).toBeCloseTo(1.54, 12);
    expect(WEEKEND_TRIP_RATE_MULT).toBe(0.7);
    expect(DEMAND_PROFILE_WEEKEND.tripRate).toBeCloseTo(0.7 * 2.2, 12);
  });

  it('koreksi wajib: DEFAULT_TRACK_SPEED_CLASS_KMH = 120, faktor waktu & biaya rel terpisah', () => {
    expect(DEFAULT_TRACK_SPEED_CLASS_KMH).toBe(120);
    expect(TRACK_CONSTRUCTION_TIME_FACTOR).toEqual({
      atGrade: 1.0,
      embankment: 1.1,
      bridge: 1.6,
      elevated: 1.8,
      tunnel: 2.2,
    });
    expect(TRACK_CONSTRUCTION_COST_FACTOR).toEqual({
      atGrade: 1.0,
      embankment: 1.15,
      bridge: 2.2,
      elevated: 3.0,
      tunnel: 4.5,
    });
    expect(BALANCE_PRESET).toBe('spec-exact');
  });

  it('13 wilayah R0–R12 terdaftar dengan potensi penumpang valid', () => {
    expect(REGION_METADATA).toHaveLength(13);
    const ids = REGION_METADATA.map((region) => region.id);
    expect(ids).toEqual(Array.from({ length: 13 }, (_, i) => `R${i}` as RegionId));
    expect(REGION_METADATA[0]?.izinHargaNormal).toBe(0);
    for (const region of REGION_METADATA) {
      expect(region.pendudukJuta).toBeGreaterThan(0);
      expect(region.nama.length).toBeGreaterThan(0);
    }
  });
});
