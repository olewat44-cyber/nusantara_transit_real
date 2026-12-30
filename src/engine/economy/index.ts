/**
 * economy/index.ts — Ekonomi minimal Tahap 2 (SYS-10): kas, buku besar bulan berjalan,
 * realisasi amplop anggaran, dan nilai aset bersih. Murni & deterministik.
 */

import {
  BUDGET_ENVELOPE_FRACTIONS,
  DIFFICULTY_BALANCE,
  LEDGER_CATEGORY_TO_ENVELOPE,
  LEDGER_MONTH_MAX_ENTRIES,
  MONEY_MAX_SAFE,
} from '../balance';
import type { BudgetEnvelopeKey, LedgerCategory } from '../balance';
import type {
  BudgetEnvelopeState,
  GameState,
  LedgerEntry,
  LedgerMonth,
} from '../types';
import { depotBookValue, safeMoney, segmentBookValue, stationBookValue } from '../network/cost';

/** Kategori yang merupakan pengembalian dana (mengurangi realisasi amplop). */
export const REFUND_CATEGORIES: ReadonlyArray<LedgerCategory> = [
  'trackRefund',
  'stationSell',
  'depotRefund',
  'laaRefund',
  'fleetSale',
];

export function isRefundCategory(category: LedgerCategory): boolean {
  return REFUND_CATEGORIES.includes(category);
}

export function isUnlimitedMoney(state: Pick<GameState, 'meta' | 'sandbox'>): boolean {
  return state.meta.mode === 'Sandbox' && state.sandbox.unlimitedMoney;
}

/** Apakah transaksi dicatat ke buku besar (Sandbox tanpa info biaya = tidak dicatat). */
function shouldRecord(state: Pick<GameState, 'meta' | 'sandbox'>): boolean {
  if (!isUnlimitedMoney(state)) return true;
  return state.sandbox.trackCostsInfoOnly === true;
}

export function emptyLedgerMonth(monthIndex: number): LedgerMonth {
  return {
    monthIndex,
    entries: [],
    spentByCategory: {},
    incomeByCategory: {},
    totalSpent: 0,
    totalIncome: 0,
  };
}

export function initialBudgetEnvelope(difficulty: GameState['meta']['difficulty']): BudgetEnvelopeState {
  return {
    baseBudget: Math.round(DIFFICULTY_BALANCE[difficulty].initialMoney),
    spent: {},
  };
}

/** Reset buku besar bulan berjalan bila state.time.monthIndex sudah berganti bulan. */
export function ensureLedgerMonth(state: GameState): GameState {
  if (state.ledgerMonth.monthIndex === state.time.monthIndex) return state;
  return { ...state, ledgerMonth: emptyLedgerMonth(state.time.monthIndex) };
}

export function envelopeBudget(baseBudget: number, key: BudgetEnvelopeKey): number {
  return Math.round(baseBudget * BUDGET_ENVELOPE_FRACTIONS[key]);
}

function appendEntry(
  month: LedgerMonth,
  entry: LedgerEntry,
  spentByCategory: Record<string, number>,
  incomeByCategory: Record<string, number>,
  totalSpent: number,
  totalIncome: number,
): LedgerMonth {
  const entries = [...month.entries, entry];
  if (entries.length > LEDGER_MONTH_MAX_ENTRIES) {
    entries.splice(0, entries.length - LEDGER_MONTH_MAX_ENTRIES);
  }
  return {
    monthIndex: month.monthIndex,
    entries,
    spentByCategory,
    incomeByCategory,
    totalSpent,
    totalIncome,
  };
}

/**
 * Catat pengeluaran. Mode uang tak terbatas: kas tidak berubah; buku besar & amplop
 * hanya dicatat bila sandbox.trackCostsInfoOnly === true.
 */
export function debitCash(state: GameState, amountRaw: number, category: LedgerCategory, note: string): GameState {
  const amount = Math.max(0, Math.round(amountRaw));
  if (amount === 0) return state;
  const unlimited = isUnlimitedMoney(state);
  if (!shouldRecord(state)) return state;

  const base = ensureLedgerMonth(state);
  const month = base.ledgerMonth;
  const envelopeKey = LEDGER_CATEGORY_TO_ENVELOPE[category];
  const spentByCategory: Record<string, number> = {
    ...month.spentByCategory,
    [category]: (month.spentByCategory[category] ?? 0) + amount,
  };
  const ledgerMonth = appendEntry(
    month,
    { tick: base.time.totalTick, category, amount: -amount, note },
    spentByCategory,
    { ...month.incomeByCategory },
    month.totalSpent + amount,
    month.totalIncome,
  );
  const budgetEnvelope: BudgetEnvelopeState = {
    ...base.budgetEnvelope,
    spent: {
      ...base.budgetEnvelope.spent,
      [envelopeKey]: (base.budgetEnvelope.spent[envelopeKey] ?? 0) + amount,
    },
  };
  const cash = unlimited ? base.cash : Math.max(0, safeMoney(base.cash - amount));
  return { ...base, cash, ledgerMonth, budgetEnvelope };
}

/**
 * Catat pemasukan / pengembalian dana. Kategori refund mengurangi realisasi amplop
 * (clamp ≥ 0). Mode uang tak terbatas mengikuti aturan pencatatan yang sama dengan debitCash.
 */
export function creditCash(state: GameState, amountRaw: number, category: LedgerCategory, note: string): GameState {
  const amount = Math.max(0, Math.round(amountRaw));
  if (amount === 0) return state;
  const unlimited = isUnlimitedMoney(state);
  if (!shouldRecord(state)) return state;

  const base = ensureLedgerMonth(state);
  const month = base.ledgerMonth;
  const refund = isRefundCategory(category);
  const incomeByCategory: Record<string, number> = {
    ...month.incomeByCategory,
    [category]: (month.incomeByCategory[category] ?? 0) + amount,
  };
  const ledgerMonth = appendEntry(
    month,
    { tick: base.time.totalTick, category, amount, note },
    { ...month.spentByCategory },
    incomeByCategory,
    month.totalSpent,
    month.totalIncome + amount,
  );

  let budgetEnvelope = base.budgetEnvelope;
  if (refund) {
    const envelopeKey = LEDGER_CATEGORY_TO_ENVELOPE[category];
    const previous = base.budgetEnvelope.spent[envelopeKey] ?? 0;
    budgetEnvelope = {
      ...base.budgetEnvelope,
      spent: { ...base.budgetEnvelope.spent, [envelopeKey]: Math.max(0, previous - amount) },
    };
  }
  const cash = unlimited ? base.cash : Math.min(MONEY_MAX_SAFE, safeMoney(base.cash + amount));
  return { ...base, cash, ledgerMonth, budgetEnvelope };
}

/** Total nilai buku aset jaringan (rel + stasiun + depo) pada tick saat ini. */
export function computeTotalAssets(state: GameState): number {
  const tick = state.time.totalTick;
  let total = 0;
  for (const seg of state.segments) {
    if (seg.status === 'active') {
      total += segmentBookValue(seg, tick);
    }
  }
  for (const station of state.stations) {
    if (station.status === 'active') total += stationBookValue(station, tick);
  }
  for (const depot of state.depots) {
    if (depot.status === 'active') total += depotBookValue(depot, tick);
  }
  return total;
}

/** Aset bersih = kas + nilai buku aset − utang; null (∞) bila uang tak terbatas. */
export function computeNetWorth(state: GameState): number | null {
  if (isUnlimitedMoney(state)) return null;
  return safeMoney(state.cash + computeTotalAssets(state) - state.debt);
}

export interface BudgetEnvelopeLine {
  readonly key: BudgetEnvelopeKey;
  readonly budget: number;
  readonly spent: number;
  readonly remaining: number;
  readonly fraction: number;
  readonly overBudget: boolean;
}

const ENVELOPE_KEYS: ReadonlyArray<BudgetEnvelopeKey> = [
  'rel',
  'stasiun',
  'armada',
  'laa',
  'depo',
  'operasional',
  'cadangan',
];

/** Rincian realisasi amplop anggaran awal untuk snapshot/UI. */
export function budgetEnvelopeLines(state: Pick<GameState, 'budgetEnvelope'>): ReadonlyArray<BudgetEnvelopeLine> {
  const { baseBudget, spent } = state.budgetEnvelope;
  return ENVELOPE_KEYS.map((key) => {
    const budget = envelopeBudget(baseBudget, key);
    const used = spent[key] ?? 0;
    return {
      key,
      budget,
      spent: used,
      remaining: budget - used,
      fraction: budget > 0 ? used / budget : 0,
      overBudget: used > budget,
    };
  });
}
