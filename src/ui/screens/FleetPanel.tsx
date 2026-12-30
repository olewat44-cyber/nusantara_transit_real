/**
 * FleetPanel.tsx — Panel Armada & Jadwal (Tahap 4A, shortcut F).
 *
 * 3 tab: Beli Armada (katalog 8 model dalam 3 kategori), Armada Saya (unit, gerbong,
 * formasi, perawatan, pindah depo, jual, tautan Kirow), Jadwal Otomatis (4B — pengantar).
 *
 * UI hanya mengimpor konstanta/tipe dari engine/balance & engine/types (batas modul ESLint);
 * seluruh estimasi biaya memakai kalkulator murni `balance.ts` yang sama dengan engine.
 */

import { useMemo, useState } from 'react';
import {
  COACH_BATCH_MAX,
  COACH_UNITS_PER_DEPOT_SLOT,
  FLEET_BASE_GAME_YEAR,
  FLEET_BUILD_YEAR_BATCHES,
  FLEET_TYPE_PREFIXES,
  TICKS_PER_YEAR,
  FLEET_CATEGORIES,
  FLEET_KUJR_MIN_CONDITION,
  FLEET_MODELS,
  FLEET_MODEL_IDS,
  MAX_DEPOT_TRACKS,
  MIN_DEPOT_TRACKS,
  DEFAULT_PROJECT_PACE,
  fleetDeliveryTicks,
  fleetMaintenancePrice,
  fleetNormalizeFormation,
  fleetPurchasePrice,
  fleetUnitSellValue,
  projectPaceOf,
} from '../../engine/balance';
import type { FleetCategory, FleetModelId, FleetModelSpec, ProjectPace } from '../../engine/balance';
import type { GameState, FleetUnit } from '../../engine/types';
import { Button } from '../components/Button';
import { ConfirmDialog } from '../components/ConfirmDialog';
import { formatNumber, formatRemainingDuration, formatRupiah } from '../format';
import { STR } from '../strings.id';

export interface ServiceDraftKrl {
  readonly depotId: string;
  readonly startStationId: string;
  readonly endStationId: string;
  readonly unitIds: ReadonlyArray<string>;
  readonly name: string;
}

export interface ServiceDraftKajj {
  readonly coachDepotId: string;
  readonly coachSetId?: string;
  readonly coachIds: ReadonlyArray<string>;
  readonly stopStationIds: ReadonlyArray<string>;
  readonly name: string;
}

export interface ServiceDraftState {
  readonly krl: ServiceDraftKrl;
  readonly kajj: ServiceDraftKajj;
}

export interface ServicePreviewInfo {
  readonly kind: 'krl' | 'kajj';
  readonly stops: ReadonlyArray<{
    readonly stationId: string;
    readonly name: string;
    readonly isStop: boolean;
  }>;
  readonly hasNonElectrified: boolean;
  readonly error: string | null;
  readonly autoLocoLabel: string | null;
  readonly waitingLoco: boolean;
}

export interface FleetPanelProps {
  readonly state: GameState;
  readonly onBuy: (
    modelId: FleetModelId,
    depotId: string,
    options: {
      readonly coachCount?: number;
      readonly formationCars?: number;
      readonly count?: number;
      readonly coachModelId?: FleetModelId;
      readonly autoCouple?: boolean;
      readonly expectedCost: number;
    },
  ) => void;
  readonly onSell: (unitId: string) => void;
  /** Tahap 4B1-FIX — rangkai gerbong penumpang terpisah ke lokomotif diesel. */
  readonly onCoupleCoaches: (locomotiveId: string, coachIds: ReadonlyArray<string>) => void;
  /** Tahap 4B1-FIX — lepas gerbong dari lokomotif (kosong = lepas semua). */
  readonly onDecoupleCoaches: (locomotiveId: string, coachIds?: ReadonlyArray<string>) => void;
  readonly onAssignDepot: (unitId: string, depotId: string) => void;
  readonly onMaintenance: (unitId: string, expectedCost: number) => void;
  readonly onCoupleKirow: (unitId: string) => void;
  readonly onDecoupleKirow: (unitId: string) => void;
  readonly onClose: () => void;
  /** Tahap 4B2 — layanan KRL & dinas KAJJ. */
  readonly initialTab?: FleetTab;
  readonly serviceDraft?: ServiceDraftState;
  readonly servicePreview?: ServicePreviewInfo | null;
  readonly onServiceDraftChange?: (next: ServiceDraftState) => void;
  readonly onStartStationPick?: (kind: 'krl' | 'kajj') => void;
  readonly onCreateKrlLine?: (input: ServiceDraftKrl) => void;
  readonly onCreateKajj?: (input: ServiceDraftKajj) => void;
  readonly onRecallService?: (runId: string) => void;
  readonly onDeleteService?: (lineId: string) => void;
  readonly onUpdateServiceName?: (lineId: string, name: string) => void;
  readonly onFocusService?: (runId: string) => void;
  readonly onCoupleCoachSet?: (coachSetId: string) => void;
  readonly onCancelShunting?: (taskId: string) => void;
  readonly onSplitCoachSet?: (coachSetId: string, splitAt: number) => void;
  readonly onMergeCoachSets?: (sourceSetId: string, targetSetId: string) => void;
}

export type FleetTab = 'buy' | 'mine' | 'schedule';

interface ConfirmState {
  readonly kind: 'sell' | 'maintenance';
  readonly unit: FleetUnit;
  readonly amount: number;
}

/** Kapasitas slot depo (6..28) — cermin `depotTrackCount` engine. */
export function fleetPanelDepotCapacity(slots: number): number {
  const raw = Number.isFinite(slots) && slots > 0 ? Math.round(slots) : MIN_DEPOT_TRACKS;
  return Math.min(MAX_DEPOT_TRACKS, Math.max(MIN_DEPOT_TRACKS, raw));
}

/** Ringkasan slot armada per depo (unit retired tidak menempati slot). */
export function fleetPanelSlotSummary(state: GameState): {
  readonly used: number;
  readonly total: number;
  readonly usedByDepot: Readonly<Record<string, number>>;
} {
  const usedByDepot: Record<string, number> = {};
  const looseByDepot: Record<string, number> = {};
  let used = 0;
  for (const unit of Object.values(state.fleet.units)) {
    if (unit.status === 'retired') continue;
    if (unit.category === 'coach' && unit.attachedLocomotiveId === null) {
      looseByDepot[unit.depotId] = (looseByDepot[unit.depotId] ?? 0) + 1;
      continue;
    }
    if (unit.category === 'coach') continue; // gerbong terangkai menumpang slot lokomotif
    usedByDepot[unit.depotId] = (usedByDepot[unit.depotId] ?? 0) + 1;
    used += 1;
  }
  for (const [depotId, loose] of Object.entries(looseByDepot)) {
    const coachSlots = Math.ceil(loose / COACH_UNITS_PER_DEPOT_SLOT);
    usedByDepot[depotId] = (usedByDepot[depotId] ?? 0) + coachSlots;
    used += coachSlots;
  }
  let total = 0;
  for (const depot of state.depots) {
    if (depot.status === 'removed') continue;
    total += fleetPanelDepotCapacity(depot.slots);
  }
  return { used, total, usedByDepot };
}

/** Label kategori armada (Bahasa Indonesia). */
export function fleetCategoryLabel(category: FleetCategory): string {
  if (category === 'diesel') return STR.fleetCategoryDiesel;
  if (category === 'krl') return STR.fleetCategoryKrl;
  if (category === 'coach') return STR.fleetCategoryCoach;
  return STR.fleetCategorySupport;
}

/** Arti kode nomor sarana untuk kartu UI: "Jenis CC 201 · Thn 1983 · No. 01". */
export function fleetNumberDescription(fleetNumber: string): string {
  const parts = fleetNumber.trim().split(/\s+/);
  if (parts.length < 3) return fleetNumber;
  const serial = parts[parts.length - 1] ?? '';
  const yearCode = parts[parts.length - 2] ?? '';
  const prefix = parts.slice(0, parts.length - 2).join(' ');
  const yy = Number.parseInt(yearCode, 10);
  if (!Number.isFinite(yy)) return fleetNumber;
  return `Jenis ${prefix} · Thn ${(yy >= 50 ? 1900 : 2000) + yy} · No. ${serial}`;
}

/** Label status unit armada. */
export function fleetStatusLabel(unit: Pick<FleetUnit, 'status'>): string {
  if (unit.status === 'delivering') return STR.fleetStatusDelivering;
  if (unit.status === 'idle') return STR.fleetStatusIdle;
  if (unit.status === 'maintenance') return STR.fleetStatusMaintenance;
  if (unit.status === 'assigned') return STR.fleetStatusAssigned;
  return STR.fleetStatusRetired;
}

/** Format waktu kirim (tempo aktif, satu sumber dengan engine) — mis. "2 jam 30 mnt", atau Instan. */
export function fleetDeliveryText(
  modelId: FleetModelId,
  instant: boolean,
  projectPace: ProjectPace = DEFAULT_PROJECT_PACE,
): string {
  if (instant) return STR.fleetInstant;
  return formatRemainingDuration(fleetDeliveryTicks(modelId, false, projectPace));
}

/** Jumlah gerbong/formasi awal & batas untuk sebuah model. */
export function fleetCatalogModels(category: FleetCategory): ReadonlyArray<FleetModelSpec> {
  return FLEET_MODEL_IDS.map((id) => FLEET_MODELS[id]).filter((spec) => spec.category === category);
}

export type FleetBuyFilter = 'all' | FleetCategory;

export const FLEET_BUY_FILTERS: ReadonlyArray<FleetBuyFilter> = ['all', 'diesel', 'coach', 'krl', 'support'];

export function fleetBuyFilterLabel(filter: FleetBuyFilter): string {
  if (filter === 'all') return STR.fleetBuyFilterAll;
  if (filter === 'diesel') return STR.fleetBuyFilterDiesel;
  if (filter === 'coach') return STR.fleetBuyFilterCoach;
  if (filter === 'krl') return STR.fleetBuyFilterKrl;
  return STR.fleetBuyFilterSupport;
}

/** Selisih kekurangan/channel slot depo saat menambah `qty` gerbong lepas (kelompok 8/slot). */
export function fleetCoachSlotDelta(looseNow: number, qty: number): number {
  const now = Math.max(0, Math.round(Number.isFinite(looseNow) ? looseNow : 0));
  const add = Math.max(0, Math.round(Number.isFinite(qty) ? qty : 0));
  return Math.ceil((now + add) / COACH_UNITS_PER_DEPOT_SLOT) - Math.ceil(now / COACH_UNITS_PER_DEPOT_SLOT);
}

/** Nama tampilan tipe gerbong penumpang. */
export function fleetCoachTypeLabel(modelId: FleetModelId): string {
  return modelId === 'K1_COACH' ? STR.fleetCoachTypeK1 : STR.fleetCoachTypeK3;
}

/** Nomor seri contoh untuk `qty` gerbong berikutnya (memakai counter engine yang sama). */
export function fleetSampleCoachNumbers(
  modelId: FleetModelId,
  nextSerialByKey: Readonly<Record<string, number>>,
  gameYear: number,
  qty: number,
): ReadonlyArray<string> {
  const count = Math.max(0, Math.round(Number.isFinite(qty) ? qty : 0));
  const prefix = FLEET_TYPE_PREFIXES[modelId] ?? modelId.toUpperCase();
  const batch = FLEET_BUILD_YEAR_BATCHES[modelId];
  const buildYear = batch && batch.length > 0 ? (batch[0] ?? gameYear) : gameYear;
  const yearCode = String(Math.abs(Math.round(buildYear)) % 100).padStart(2, '0');
  const key = `${prefix}|${yearCode}`;
  const start = Math.max(0, Math.round(nextSerialByKey[key] ?? 0));
  const numbers: string[] = [];
  for (let i = 1; i <= count; i += 1) {
    numbers.push(`${prefix} ${yearCode} ${String(start + i).padStart(2, '0')}`);
  }
  return numbers;
}

/** Tahun in-game dari total tick (satu sumber konstanta balance). */
export function fleetGameYear(totalTick: number): number {
  const years = Number.isFinite(totalTick) ? Math.floor(Math.max(0, totalTick) / TICKS_PER_YEAR) : 0;
  return FLEET_BASE_GAME_YEAR + years;
}

function progressPct(remaining: number, total: number): number {
  if (total <= 0) return 100;
  return Math.max(0, Math.min(100, Math.round((1 - remaining / total) * 100)));
}

/** Toggle satu gerbong pada draf rangkai (deterministik, aman dari event null). */
export function toggleCoachDraft(
  prev: Readonly<Record<string, ReadonlyArray<string>>>,
  unitId: string,
  coachId: string,
  checked: boolean,
): Readonly<Record<string, ReadonlyArray<string>>> {
  const current = prev[unitId] ?? [];
  const next = checked ? current.includes(coachId) ? current : [...current, coachId] : current.filter((id) => id !== coachId);
  return { ...prev, [unitId]: next };
}

export function FleetPanel({
  state,
  onBuy,
  onSell,
  onAssignDepot,
  onCoupleCoaches,
  onDecoupleCoaches,
  onMaintenance,
  onCoupleKirow,
  onDecoupleKirow,
  onClose,
  initialTab,
  serviceDraft,
  servicePreview,
  onServiceDraftChange,
  onStartStationPick,
  onCreateKrlLine,
  onCreateKajj,
  onRecallService,
  onDeleteService,
  onUpdateServiceName,
  onFocusService,
  onCoupleCoachSet,
  onCancelShunting,
  onSplitCoachSet,
  onMergeCoachSets,
}: FleetPanelProps): React.JSX.Element {
  const [tab, setTab] = useState<FleetTab>(initialTab ?? 'buy');
  const [confirm, setConfirm] = useState<ConfirmState | null>(null);
  const [depotId, setDepotId] = useState<string>(
    () => state.depots.find((depot) => depot.status === 'active')?.id ?? '',
  );
  const [batchDraft, setBatchDraft] = useState<Readonly<Record<string, number>>>({});
  const [coupleDraft, setCoupleDraft] = useState<Readonly<Record<string, ReadonlyArray<string>>>>({});
  const [formationDraft, setFormationDraft] = useState<Readonly<Record<string, number>>>({});
  const [moveTarget, setMoveTarget] = useState<Readonly<Record<string, string>>>({});
  const [buyFilter, setBuyFilter] = useState<FleetBuyFilter>('all');
  const [deleteLineId, setDeleteLineId] = useState<string | null>(null);
  const [editNameLineId, setEditNameLineId] = useState<string | null>(null);
  const [editNameDraft, setEditNameDraft] = useState('');

  const difficulty = state.meta.difficulty;
  const instant = state.sandbox.instantConstruction;
  const pace = projectPaceOf(state);
  const activeDepots = useMemo(
    () =>
      state.depots
        .filter((depot) => depot.status === 'active')
        .slice()
        .sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0)),
    [state.depots],
  );
  const slotSummary = fleetPanelSlotSummary(state);
  const units = useMemo(
    () =>
      Object.values(state.fleet.units)
        .slice()
        .sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0)),
    [state.fleet],
  );
  const selectedDepotId = activeDepots.some((depot) => depot.id === depotId) ? depotId : (activeDepots[0]?.id ?? '');
  const selectedDepot = activeDepots.find((depot) => depot.id === selectedDepotId) ?? null;
  const depotUsed = selectedDepotId ? (slotSummary.usedByDepot[selectedDepotId] ?? 0) : 0;
  const depotCapacity = selectedDepot ? fleetPanelDepotCapacity(selectedDepot.slots) : 0;
  const depotFull = selectedDepot !== null && depotUsed >= depotCapacity;
  const unitById = state.fleet.units;
  const coachSets = Object.values(state.fleet.coachSets ?? {}).sort((a, b) =>
    a.name < b.name ? -1 : a.name > b.name ? 1 : 0,
  );
  const listedUnits = units.filter((u) => u.category !== 'coach');
  const looseCoachesInDepot = selectedDepotId
    ? units.filter(
        (unit) =>
          unit.status !== 'retired' &&
          unit.category === 'coach' &&
          unit.attachedLocomotiveId === null &&
          unit.depotId === selectedDepotId,
      ).length
    : 0;
  const gameYear = fleetGameYear(state.time.totalTick);

  const batchFor = (modelId: FleetModelId): number => {
    const raw = batchDraft[modelId] ?? 1;
    return Math.max(1, Math.min(COACH_BATCH_MAX, Number.isFinite(raw) ? Math.round(raw) : 1));
  };
  const formationFor = (modelId: FleetModelId): number =>
    fleetNormalizeFormation(modelId, formationDraft[modelId] ?? FLEET_MODELS[modelId].defaultFormation);

  return (
    <aside
      className="nt-side-panel nt-fleet-panel"
      aria-label={STR.fleetPanelAria}
      data-testid="fleet-panel"
      onWheel={(event) => event.stopPropagation()}
      onTouchMove={(event) => event.stopPropagation()}
    >
      <header className="nt-side-panel__header">
        <h2 className="nt-side-panel__title">{STR.fleetPanelTitle}</h2>
        <button type="button" className="nt-side-panel__close" aria-label={STR.fleetClose} onClick={onClose} data-testid="fleet-close">
          ×
        </button>
      </header>

      <div className="nt-fleet-summary" data-testid="fleet-summary">
        <span className="nt-badge nt-badge--mode">
          {STR.fleetSlotSummary}: {slotSummary.used} / {slotSummary.total}
        </span>
        <span className="nt-badge nt-badge--muted">
          {STR.fleetTotalUnits}: {units.length}
        </span>
      </div>

      <div className="nt-choice-row nt-choice-row--tabs" role="tablist" aria-label={STR.fleetPanelTitle}>
        {(
          [
            { id: 'buy', label: STR.fleetTabBuy },
            { id: 'mine', label: STR.fleetTabMine },
            { id: 'schedule', label: STR.fleetTabSchedule },
          ] as const
        ).map((item) => (
          <button
            key={item.id}
            type="button"
            role="tab"
            aria-selected={tab === item.id}
            className={`nt-choice nt-choice--compact${tab === item.id ? ' is-active' : ''}`}
            onClick={() => setTab(item.id)}
            data-testid={`fleet-tab-${item.id}`}
          >
            <strong>{item.label}</strong>
          </button>
        ))}
      </div>

      <div className="nt-fleet-panel__body">
        {tab === 'buy' ? (
          <section className="nt-side-panel__section" data-testid="fleet-buy">
            {activeDepots.length === 0 ? (
              <p className="nt-field__hint is-error">{STR.fleetNoDepots}</p>
            ) : (
              <label className="nt-field">
                <span className="nt-field__label">{STR.fleetDepotTarget}</span>
                <select
                  className="nt-input"
                  value={selectedDepotId}
                  onChange={(event) => setDepotId(event.currentTarget.value)}
                  data-testid="fleet-depot-select"
                >
                  {activeDepots.map((depot) => (
                    <option key={depot.id} value={depot.id}>
                      {depot.name} ({slotSummary.usedByDepot[depot.id] ?? 0}/{fleetPanelDepotCapacity(depot.slots)})
                    </option>
                  ))}
                </select>
                <p className="nt-field__hint">
                  {STR.fleetSlotDepotHint}: {depotUsed} / {depotCapacity} {STR.fleetSlotUnit}
                  {depotFull ? ` — ${STR.fleetDepotFull}` : ''}
                </p>
              </label>
            )}

            <div
              className="nt-choice-row nt-choice-row--tabs nt-fleet-filters"
              role="tablist"
              aria-label={STR.fleetTabBuy}
              data-testid="fleet-buy-filters"
            >
              {FLEET_BUY_FILTERS.map((filter) => (
                <button
                  key={filter}
                  type="button"
                  role="tab"
                  aria-selected={buyFilter === filter}
                  className={`nt-choice nt-choice--compact${buyFilter === filter ? ' is-active' : ''}`}
                  onClick={() => setBuyFilter(filter)}
                  data-testid={`fleet-filter-${filter}`}
                >
                  <strong>{fleetBuyFilterLabel(filter)}</strong>
                </button>
              ))}
            </div>
            {FLEET_CATEGORIES.filter((category) => buyFilter === 'all' || buyFilter === category).map(
              (category) => (
                <div key={category} className="nt-fleet-category" data-testid={`fleet-category-${category}`}>
                  <h3 className="nt-section__title">
                    {fleetCategoryLabel(category)}{' '}
                    <span className="nt-badge nt-badge--muted">{fleetCatalogModels(category).length}</span>
                  </h3>
                  <ul className="nt-fleet-cards">
                    {fleetCatalogModels(category).map((spec) => {

                      const batchQty = spec.category === 'coach' ? batchFor(spec.id) : 1;
                      const formation = spec.formations.length > 0 ? formationFor(spec.id) : 0;
                      const stockLeft =
                        spec.stockLimit === null
                          ? null
                          : Math.max(0, spec.stockLimit - (state.fleet.usedStockByModel[spec.id] ?? 0));
                      const soldOut = stockLeft !== null && stockLeft <= 0;

                      // ── Kartu gerbong: qty 1..16, preview total/kirim/nomor seri/slot ──
                      const coachUnitPrice = fleetPurchasePrice(spec.id, 0, difficulty);
                      const coachPrice = coachUnitPrice * batchQty;
                      const coachSlotExtra = fleetCoachSlotDelta(looseCoachesInDepot, batchQty);
                      const coachSlotOk =
                        selectedDepot !== null && depotUsed + coachSlotExtra <= depotCapacity;
                      const coachNumbers =
                        spec.category === 'coach'
                          ? fleetSampleCoachNumbers(spec.id, state.fleet.nextSerialByKey, gameYear, batchQty)
                          : [];
                      const coachSerialFirst = coachNumbers[0] ?? '';
                      const coachSerialLast = coachNumbers[coachNumbers.length - 1] ?? '';

                      const locoBasePrice = fleetPurchasePrice(spec.id, 0, difficulty);
                      const dieselSlotOk =
                        selectedDepot !== null && depotUsed + 1 <= depotCapacity;
                      const price = spec.category === 'coach' ? coachPrice : locoBasePrice;
                      const disabled =
                        selectedDepot === null ||
                        soldOut ||
                        (spec.category === 'coach' ? !coachSlotOk : !dieselSlotOk);
                      return (
                        <li key={spec.id} className="nt-fleet-card" data-testid={`fleet-model-${spec.id}`}>
                          <div className="nt-entity-card__head">
                            <strong>{spec.nama}</strong>
                            <span className="nt-badge nt-badge--muted">{fleetCategoryLabel(spec.category)}</span>
                          </div>
                          <p className="nt-entity-card__meta">
                            {STR.fleetSpeedLabel}: {spec.maxSpeedKmh} km/j · {STR.fleetDeliveryLabel}:{' '}
                            {fleetDeliveryText(spec.id, instant, pace)}
                          </p>
                          {stockLeft !== null ? (
                            <p className="nt-entity-card__meta" data-testid={`fleet-stock-${spec.id}`}>
                              {STR.fleetStockLeft}: {stockLeft}/{spec.stockLimit}
                            </p>
                          ) : null}
                          {spec.category === 'coach' ? (
                            <div className="nt-fleet-stepper" data-testid={`fleet-coach-qty-${spec.id}`}>
                              <span className="nt-field__label">
                                {STR.fleetCoachQtyTitle}: {batchQty} {STR.fleetCoachUnit}
                              </span>
                              <div className="nt-entity-card__actions">
                                <Button
                                  variant="ghost"
                                  disabled={batchQty <= 1}
                                  onClick={() =>
                                    setBatchDraft((prev) => ({
                                      ...prev,
                                      [spec.id]: Math.max(1, batchQty - 1),
                                    }))
                                  }
                                  data-testid={`fleet-coach-minus-${spec.id}`}
                                >
                                  −
                                </Button>
                                <span className="nt-badge nt-badge--mode" data-testid={`fleet-coach-value-${spec.id}`}>
                                  {batchQty}
                                </span>
                                <Button
                                  variant="ghost"
                                  disabled={batchQty >= COACH_BATCH_MAX}
                                  onClick={() =>
                                    setBatchDraft((prev) => ({
                                      ...prev,
                                      [spec.id]: Math.min(COACH_BATCH_MAX, batchQty + 1),
                                    }))
                                  }
                                  data-testid={`fleet-coach-plus-${spec.id}`}
                                >
                                  +
                                </Button>
                                {[1, 4, 6, 8, 12].map((quick) => (
                                  <Button
                                    key={quick}
                                    variant="ghost"
                                    disabled={quick > COACH_BATCH_MAX}
                                    onClick={() => setBatchDraft((prev) => ({ ...prev, [spec.id]: quick }))}
                                    data-testid={`fleet-coach-quick-${spec.id}-${quick}`}
                                  >
                                    {quick}
                                  </Button>
                                ))}
                              </div>
                              <p className="nt-field__hint">
                                {formatRupiah(coachUnitPrice)}/{STR.fleetCoachUnit}
                              </p>
                              <div className="nt-fleet-preview" data-testid={`fleet-coach-preview-${spec.id}`}>
                                <p className="nt-entity-card__meta">
                                  <strong>{STR.fleetCoachTotalLabel}</strong>: {formatRupiah(coachPrice)}
                                </p>
                                <p className="nt-entity-card__meta">
                                  <strong>{STR.fleetCoachDeliveryLabel}</strong>:{' '}
                                  {fleetDeliveryText(spec.id, instant, pace)}
                                </p>
                                <p className="nt-entity-card__meta">
                                  <strong>{STR.fleetCoachSerialsLabel}</strong>:{' '}
                                  {batchQty > 1
                                    ? `${coachSerialFirst} … ${coachSerialLast}`
                                    : coachSerialFirst}
                                </p>
                                <p className="nt-entity-card__meta">
                                  <strong>{STR.fleetCoachSlotLabel}</strong>: +{coachSlotExtra} {STR.fleetCoachSlotExtra}{' '}
                                  {coachSlotOk
                                    ? `(${STR.fleetCoachSlotNone})`
                                    : `— ${STR.fleetCoachSlotOver}`}
                                </p>
                              </div>
                            </div>
                          ) : null}
                          {spec.maxCoaches > 0 ? (
                            <p className="nt-field__hint" data-testid={`fleet-diesel-alone-${spec.id}`}>
                              {STR.fleetDieselAloneNote} ({STR.fleetMax} {spec.maxCoaches} {STR.fleetCoachUnit})
                            </p>
                          ) : null}
                          {spec.formations.length > 0 ? (
                            <label className="nt-field nt-field--compact">
                              <span className="nt-field__label">{STR.fleetFormationLabel}</span>
                              <select
                                className="nt-input"
                                value={formation}
                                onChange={(event) => {
                                  const nextFormation = Number(event.currentTarget.value);
                                  setFormationDraft((prev) => ({
                                    ...prev,
                                    [spec.id]: nextFormation,
                                  }));
                                }}
                                data-testid={`fleet-formation-${spec.id}`}
                              >
                                {spec.formations.map((option) => (
                                  <option key={option} value={option}>
                                    {option} {STR.fleetFormationCars}
                                  </option>
                                ))}
                              </select>
                            </label>
                          ) : null}
                          {spec.requiresLocomotive ? (
                            <p className="nt-field__hint nt-text--warning">{STR.fleetKirowNote}</p>
                          ) : null}
                          <ul className="nt-fleet-traits nt-fleet-traits--pros">
                            {spec.pros.map((line) => (
                              <li key={line}>+ {line}</li>
                            ))}
                          </ul>
                          <ul className="nt-fleet-traits nt-fleet-traits--cons">
                            {spec.cons.map((line) => (
                              <li key={line}>− {line}</li>
                            ))}
                          </ul>
                          <div className="nt-entity-card__actions">
                            <Button
                              variant="primary"
                              block
                              disabled={disabled}
                              onClick={() => {
                                if (disabled || !selectedDepot) return;
                                onBuy(spec.id, selectedDepot.id, {
                                  ...(spec.category === 'coach' ? { count: batchQty } : {}),
                                  ...(spec.formations.length > 0 ? { formationCars: formation } : {}),
                                  expectedCost: price,
                                });
                              }}
                              title={
                                soldOut
                                  ? STR.fleetStockEmpty
                                  : depotFull
                                    ? STR.fleetDepotFull
                                    : undefined
                              }
                              data-testid={`fleet-buy-${spec.id}`}
                            >
                              {spec.category === 'coach'
                                ? `${STR.fleetBuyCoachButton} ${batchQty} ${STR.fleetBuyCoachUnitSuffix} ${
                                    spec.id === 'K1_COACH' ? 'K1' : 'K3'
                                  }`
                                : STR.fleetBuyButton}{' '}
                              · {formatRupiah(price)}
                            </Button>
                          </div>
                        </li>
                      );
                    })}
                  </ul>
                </div>
              ),
            )}
          </section>
        ) : null}

        {tab === 'mine' ? (
          <section className="nt-side-panel__section" data-testid="fleet-mine">
            {coachSets.length > 0 ? (
              <>
                <h3 className="nt-section__title">{STR.fleetCoachSetTitle}</h3>
                <ul className="nt-entity-list" data-testid="fleet-coach-sets">
                  {coachSets.map((set) => {
                    const setUnits = set.coachIds
                      .map((id) => unitById[id])
                      .filter((u): u is FleetUnit => u !== undefined);
                    const first = setUnits[0]?.fleetNumber ?? '';
                    const last = setUnits[setUnits.length - 1]?.fleetNumber ?? '';
                    const otherSets = coachSets.filter(
                      (other) =>
                        other.id !== set.id &&
                        other.depotId === set.depotId &&
                        other.attachedLocomotiveId === null &&
                        set.attachedLocomotiveId === null &&
                        other.coachIds.length + set.coachIds.length <= COACH_BATCH_MAX,
                    );
                    const shuntingActive = Object.values(state.shuntingTasks ?? {}).some(
                      (t) => t.coachSetId === set.id,
                    );
                    return (
                      <li key={set.id} className="nt-entity-card" data-testid={`coach-set-${set.id}`}>
                        <div className="nt-entity-card__head">
                          <strong>{set.name}</strong>
                          <span
                            className={`nt-badge${set.status === 'awaiting_pickup' ? ' nt-badge--warning' : ' nt-badge--muted'}`}
                            data-testid={`coach-set-status-${set.id}`}
                          >
                            {set.status === 'awaiting_pickup'
                              ? 'Menunggu lokomotif'
                              : set.attachedLocomotiveId
                                ? STR.svcKajjStopLabel
                                : STR.fleetStatusIdle}
                          </span>
                        </div>
                        <p className="nt-entity-card__meta">
                          {set.coachIds.length} {STR.svcCoachesShort} · {first}
                          {set.coachIds.length > 1 ? `–${last}` : ''}
                        </p>
                        <details>
                          <summary className="nt-field__hint">{STR.svcKajjSelected}</summary>
                          <ul className="nt-field__hint">
                            {setUnits.map((u) => (
                              <li key={u.id}>{u.fleetNumber}</li>
                            ))}
                          </ul>
                        </details>
                        {set.attachedLocomotiveId === null && !shuntingActive ? (
                          <div className="nt-entity-card__actions">
                            <Button
                              variant="primary"
                              onClick={() => onCoupleCoachSet?.(set.id)}
                              data-testid={`coach-set-attach-${set.id}`}
                            >
                              {STR.fleetCoachSetAttach}
                            </Button>
                            {set.coachIds.length >= 2 ? (
                              <Button
                                variant="ghost"
                                onClick={() =>
                                  onSplitCoachSet?.(set.id, Math.ceil(set.coachIds.length / 2))
                                }
                                data-testid={`coach-set-split-${set.id}`}
                              >
                                {STR.fleetCoachSetSplit}
                              </Button>
                            ) : null}
                            {otherSets[0] ? (
                              <Button
                                variant="ghost"
                                onClick={() => onMergeCoachSets?.(otherSets[0]!.id, set.id)}
                                data-testid={`coach-set-merge-${set.id}`}
                              >
                                {STR.fleetCoachSetMerge}
                              </Button>
                            ) : null}
                          </div>
                        ) : null}
                      </li>
                    );
                  })}
                </ul>
              </>
            ) : null}
            {listedUnits.length === 0 ? (
              <p className="nt-field__hint">{STR.fleetEmptyMine}</p>
            ) : (
              <ul className="nt-entity-list">
                {listedUnits.map((unit) => {
                  const spec = FLEET_MODELS[unit.modelId];
                  const attachedLoco =
                    unit.attachedLocomotiveId !== null ? (unitById[unit.attachedLocomotiveId] ?? null) : null;
                  const towing = units.find((other) => other.attachedLocomotiveId === unit.id) ?? null;
                  const sellValue = fleetUnitSellValue(unit);
                  const maintCost = fleetMaintenancePrice(unit.modelId, difficulty);
                  const moveOptions = activeDepots.filter(
                    (depot) =>
                      depot.id !== unit.depotId &&
                      (slotSummary.usedByDepot[depot.id] ?? 0) < fleetPanelDepotCapacity(depot.slots),
                  );
                  const chosenMoveDepot = moveTarget[unit.id] ?? moveOptions[0]?.id ?? '';
                  return (
                    <li key={unit.id} className="nt-entity-card" data-testid={`fleet-unit-${unit.id}`}>
                      <div className="nt-entity-card__head">
                        <strong data-testid={`fleet-unit-name-${unit.id}`}>{unit.name}</strong>
                        <span
                          className={`nt-badge${
                            unit.status === "idle"
                              ? " nt-badge--ok"
                              : unit.status === "delivering" || unit.status === "maintenance"
                                ? " nt-badge--warning"
                                : " nt-badge--muted"
                          }`}
                          data-testid={`fleet-unit-status-${unit.id}`}
                        >
                          {fleetStatusLabel(unit)}
                        </span>
                      </div>
                      <p className="nt-field__hint" data-testid={`fleet-unit-number-${unit.id}`}>
                        {fleetNumberDescription(unit.fleetNumber)}
                      </p>
                      <p className="nt-entity-card__meta">
                        {spec.nama} · {STR.fleetCondition}: {formatNumber(unit.condition, 1)}% · {STR.fleetAgeLabel}:{' '}
                        {formatNumber(unit.ageDays / 365, 2)} {STR.fleetYearsUnit} / {spec.maxAgeYears}{' '}
                        {STR.fleetYearsUnit}
                      </p>
                      {unit.status === 'delivering' ? (
                        <div>
                          <p className="nt-field__hint">
                            {STR.fleetDelivering}:{' '}
                            {progressPct(unit.deliveryRemainingTicks, unit.deliveryTotalTicks)}% ·{' '}
                            {STR.fleetRemainingDays} {formatRemainingDuration(unit.deliveryRemainingTicks)}
                          </p>
                          <div className="nt-budget-bar" role="progressbar" aria-valuemin={0} aria-valuemax={100} aria-valuenow={progressPct(unit.deliveryRemainingTicks, unit.deliveryTotalTicks)}>
                            <span
                              className="nt-budget-bar__fill"
                              style={{ width: `${progressPct(unit.deliveryRemainingTicks, unit.deliveryTotalTicks)}%` }}
                            />
                          </div>
                        </div>
                      ) : null}
                      {unit.status === 'maintenance' ? (
                        <div>
                          <p className="nt-field__hint">
                            {STR.fleetStatusMaintenance}:{' '}
                            {progressPct(unit.maintenanceRemainingTicks, unit.maintenanceTotalTicks)}% ·{' '}
                            {STR.fleetRemainingDays} {formatRemainingDuration(unit.maintenanceRemainingTicks)}
                          </p>
                          <div className="nt-budget-bar" role="progressbar" aria-valuemin={0} aria-valuemax={100} aria-valuenow={progressPct(unit.maintenanceRemainingTicks, unit.maintenanceTotalTicks)}>
                            <span
                              className="nt-budget-bar__fill"
                              style={{ width: `${progressPct(unit.maintenanceRemainingTicks, unit.maintenanceTotalTicks)}%` }}
                            />
                          </div>
                        </div>
                      ) : null}
                      {spec.category === 'diesel' ? (
                        <p className="nt-entity-card__meta">
                          {STR.fleetCoachesLabel}: {unit.coachCount} / {spec.maxCoaches} · {STR.fleetHeatLabel}:{' '}
                          {formatNumber(unit.overheatHeat, 0)}%{' '}
                          {unit.isOverheated ? (
                            <span className="nt-badge nt-badge--danger">{STR.fleetOverheated}</span>
                          ) : null}
                        </p>
                      ) : null}
                      {spec.formations.length > 0 ? (
                        <p className="nt-entity-card__meta">
                          {STR.fleetFormationLabel}: {unit.formationCars} {STR.fleetFormationCars}
                        </p>
                      ) : null}
                      {unit.modelId === 'KUJR' ? (
                        <p className="nt-field__hint nt-text--ok" data-testid={`fleet-kujr-${unit.id}`}>
                          {unit.status === 'idle' || unit.status === 'assigned'
                            ? unit.condition >= FLEET_KUJR_MIN_CONDITION
                              ? STR.fleetKujrActive
                              : STR.fleetKujrInactive
                            : STR.fleetKujrInactive}
                        </p>
                      ) : null}
                      {unit.modelId === 'KIROW' ? (
                        <div className="nt-fleet-kirow">
                          <p className="nt-field__hint" data-testid={`fleet-kirow-status-${unit.id}`}>
                            {attachedLoco
                              ? `${STR.fleetTowedBy} ${attachedLoco.name}`
                              : STR.fleetWaitingLoco}
                          </p>
                          <div className="nt-entity-card__actions">
                            {attachedLoco ? (
                              <Button
                                variant="ghost"
                                onClick={() => onDecoupleKirow(unit.id)}
                                data-testid={`fleet-decouple-${unit.id}`}
                              >
                                {STR.fleetDecoupleButton}
                              </Button>
                            ) : (
                              <Button
                                variant="secondary"
                                disabled={unit.status === 'delivering' || unit.status === 'maintenance'}
                                onClick={() => onCoupleKirow(unit.id)}
                                data-testid={`fleet-couple-${unit.id}`}
                              >
                                {STR.fleetCoupleButton}
                              </Button>
                            )}
                          </div>
                        </div>
                      ) : null}
                      {spec.category === 'diesel' ? (
                        <div className="nt-fleet-consist" data-testid={`fleet-consist-${unit.id}`}>
                          <p className="nt-entity-card__meta">
                            {STR.fleetConsistLabel}: {unit.coupledCoachIds.length} / {spec.maxCoaches}{" "}
                            {STR.fleetCoachUnit}
                            {unit.coupledCoachIds.length === 0 ? ` (${STR.fleetLocoAlone})` : ""}
                          </p>
                          {unit.coupledCoachIds.length > 0 ? (
                            <ul className="nt-fleet-coupled">
                              {unit.coupledCoachIds.map((coachId) => {
                                const coach = unitById[coachId];
                                if (!coach) return null;
                                return (
                                  <li key={coachId} data-testid={`fleet-coupled-${coachId}`}>
                                    <span>{coach.name}</span>
                                    <Button
                                      variant="ghost"
                                      disabled={unit.status !== "idle"}
                                      onClick={() => onDecoupleCoaches(unit.id, [coachId])}
                                      data-testid={`fleet-uncouple-${coachId}`}
                                    >
                                      {STR.fleetDecoupleCoach}
                                    </Button>
                                  </li>
                                );
                              })}
                            </ul>
                          ) : null}
                          {unit.coupledCoachIds.length > 0 ? (
                            <div className="nt-entity-card__actions">
                              <Button
                                variant="ghost"
                                disabled={unit.status !== "idle"}
                                onClick={() => onDecoupleCoaches(unit.id)}
                                data-testid={`fleet-uncouple-all-${unit.id}`}
                              >
                                {STR.fleetDecoupleAll}
                              </Button>
                            </div>
                          ) : null}
                          {(() => {
                            const loose = units
                              .filter(
                                (other) =>
                                  other.category === "coach" &&
                                  other.status === "idle" &&
                                  other.attachedLocomotiveId === null &&
                                  other.depotId === unit.depotId,
                              )
                              .sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
                            const picked = (coupleDraft[unit.id] ?? []).filter((id) =>
                              loose.some((other) => other.id === id),
                            );
                            const room = spec.maxCoaches - unit.coupledCoachIds.length;
                            if (loose.length === 0) {
                              return (
                                <p className="nt-field__hint" data-testid={`fleet-loosepool-empty-${unit.id}`}>
                                  {STR.fleetNoLooseCoaches}
                                </p>
                              );
                            }
                            return (
                              <div className="nt-fleet-couple-picker" data-testid={`fleet-pool-${unit.id}`}>
                                <span className="nt-field__label">{STR.fleetLoosePoolLabel}</span>
                                <ul className="nt-fleet-pool">
                                  {loose.map((coach) => {
                                    const checked = picked.includes(coach.id);
                                    const atLimit = !checked && picked.length >= room;
                                    return (
                                      <li key={coach.id}>
                                        <label>
                                          <input
                                            type="checkbox"
                                            checked={checked}
                                            disabled={unit.status !== "idle" || atLimit}
                                            onChange={(event) => {
                                              const isChecked = event.currentTarget.checked;
                                              setCoupleDraft((prev) =>
                                                toggleCoachDraft(prev, unit.id, coach.id, isChecked),
                                              );
                                            }}
                                            data-testid={`fleet-pool-check-${coach.id}`}
                                          />
                                          <span>{coach.name}</span>
                                        </label>
                                      </li>
                                    );
                                  })}
                                </ul>
                                <div className="nt-entity-card__actions">
                                  <Button
                                    variant="secondary"
                                    disabled={unit.status !== "idle" || picked.length === 0}
                                    onClick={() => {
                                      onCoupleCoaches(unit.id, picked);
                                      setCoupleDraft((prev) => ({ ...prev, [unit.id]: [] }));
                                    }}
                                    data-testid={`fleet-couple-coaches-${unit.id}`}
                                  >
                                    {STR.fleetCoupleCoaches}
                                    {picked.length > 0 ? ` (${picked.length})` : ""}
                                  </Button>
                                </div>
                              </div>
                            );
                          })()}
                        </div>
                      ) : null}
                      {spec.category === "coach" ? (
                        <p className="nt-field__hint" data-testid={`fleet-coach-state-${unit.id}`}>
                          {attachedLoco
                            ? `${STR.fleetCoachCoupledTo} ${attachedLoco.name}`
                            : `${STR.fleetCoachLooseAt} ${(state.depots.find((d) => d.id === unit.depotId)?.name ?? unit.depotId)}`}
                        </p>
                      ) : null}
                      {moveOptions.length > 0 && (unit.status === 'idle' || unit.status === 'maintenance') ? (
                        <div className="nt-fleet-move">
                          <label className="nt-field nt-field--compact">
                            <span className="nt-field__label">{STR.fleetMoveButton}</span>
                            <select
                              className="nt-input"
                              value={chosenMoveDepot}
                              onChange={(event) => {
                                const nextDepotId = event.currentTarget.value;
                                setMoveTarget((prev) => ({ ...prev, [unit.id]: nextDepotId }));
                              }}
                              data-testid={`fleet-move-select-${unit.id}`}
                            >
                              {moveOptions.map((depot) => (
                                <option key={depot.id} value={depot.id}>
                                  {depot.name}
                                </option>
                              ))}
                            </select>
                          </label>
                          <Button
                            variant="ghost"
                            disabled={!chosenMoveDepot}
                            onClick={() => {
                              if (chosenMoveDepot) onAssignDepot(unit.id, chosenMoveDepot);
                            }}
                            data-testid={`fleet-move-btn-${unit.id}`}
                          >
                            {STR.fleetMoveCta}
                          </Button>
                        </div>
                      ) : null}
                      <div className="nt-entity-card__actions">
                        <Button
                          variant="secondary"
                          disabled={unit.status !== 'idle'}
                          onClick={() => setConfirm({ kind: 'maintenance', unit, amount: maintCost })}
                          title={`${formatRupiah(maintCost)} · ${STR.fleetMaintenanceLabel}`}
                          data-testid={`fleet-maintenance-${unit.id}`}
                        >
                          {STR.fleetMaintenanceButton} · {formatRupiah(maintCost)}
                        </Button>
                        <Button
                          variant="danger"
                          disabled={
                            unit.status === 'delivering' ||
                            towing !== null ||
                            (unit.category === 'coach' && unit.attachedLocomotiveId !== null)
                          }
                          title={towing ? `${STR.fleetTowingBlocked} ${towing.name}` : undefined}
                          onClick={() => setConfirm({ kind: 'sell', unit, amount: sellValue })}
                          data-testid={`fleet-sell-${unit.id}`}
                        >
                          {STR.fleetSellButton} · {formatRupiah(sellValue)}
                        </Button>
                      </div>
                    </li>
                  );
                })}
              </ul>
            )}
          </section>
        ) : null}

        {tab === 'schedule' ? (
          <section className="nt-side-panel__section" data-testid="fleet-schedule">
            <h3 className="nt-section__title">{STR.svcListTitle}</h3>
            {Object.values(state.shuntingTasks ?? {}).length > 0 ? (
              <ul className="nt-entity-list" data-testid="svc-shunting-tasks">
                {Object.values(state.shuntingTasks ?? {}).map((task) => (
                  <li key={task.id} className="nt-entity-card" data-testid={`shunt-${task.id}`}>
                    <div className="nt-entity-card__head">
                      <strong>{state.fleet.units[task.locomotiveId]?.fleetNumber ?? task.locomotiveId}</strong>
                      <span className="nt-badge nt-badge--warning">{task.phase}</span>
                    </div>
                    <Button
                      variant="ghost"
                      onClick={() => onCancelShunting?.(task.id)}
                      data-testid={`shunt-cancel-${task.id}`}
                    >
                      Batalkan Langsir
                    </Button>
                  </li>
                ))}
              </ul>
            ) : null}
            {(() => {
              const lines = Object.values(state.services.lines).sort((a, b) => (a.id < b.id ? -1 : 1));
              const runs = Object.values(state.services.activeRuns).sort((a, b) => (a.id < b.id ? -1 : 1));
              const stationName = (id: string): string =>
                state.stations.find((st) => st.id === id)?.name ?? id;
              const idleKrls = units.filter(
                (u) =>
                  u.category === 'krl' &&
                  u.status === 'idle' &&
                  !runs.some((r) => r.krlUnitId === u.id),
              );
              const activeLines = new Set(runs.map((r) => r.lineId));
              const krlDraft: ServiceDraftKrl = serviceDraft?.krl ?? {
                depotId: activeDepots[0]?.id ?? '',
                startStationId: '',
                endStationId: '',
                unitIds: [],
                name: '',
              };
              const kajjDraft: ServiceDraftKajj = serviceDraft?.kajj ?? {
                coachDepotId: activeDepots[0]?.id ?? '',
                coachIds: [],
                stopStationIds: [],
                name: '',
              };
              const updateDraft = (next: ServiceDraftState): void => onServiceDraftChange?.(next);
              const setKrl = (patch: Partial<ServiceDraftKrl>): void =>
                updateDraft({ krl: { ...krlDraft, ...patch }, kajj: kajjDraft });
              const setKajj = (patch: Partial<ServiceDraftKajj>): void =>
                updateDraft({ krl: krlDraft, kajj: { ...kajjDraft, ...patch } });
              const availableSets = Object.values(state.fleet.coachSets ?? {}).filter(
                (set) =>
                  set.attachedLocomotiveId === null &&
                  set.status !== 'assigned' &&
                  set.coachIds.every((id) => state.fleet.units[id]?.status === 'idle'),
              );
              const selectedCoaches = kajjDraft.coachIds;
              const capacityHint =
                selectedCoaches.length > 12
                  ? STR.svcKajjCapacityHint2
                  : selectedCoaches.length > 8
                    ? STR.svcKajjCapacityHint
                    : null;
              const activeStations = state.stations.filter((st) => st.status === 'active');
              return (
                <>
                  {lines.length === 0 ? (
                    <p className="nt-field__hint">{STR.svcEmpty}</p>
                  ) : (
                    <ul className="nt-entity-list">
                      {lines.map((line) => {
                        const lineRuns = runs.filter((r) => r.lineId === line.id);
                        const stops = line.passedStations.filter((p) => p.isStop).length;
                        const passed = line.passedStations.length - stops;
                        return (
                          <li key={line.id} className="nt-entity-card" data-testid={`svc-line-${line.id}`}>
                            <div className="nt-entity-card__head">
                              <strong>
                                <span className="nt-badge nt-badge--mode">{line.kind === 'krl' ? STR.svcKrlBadge : STR.svcKajjBadge}</span>{' '}
                                {line.name}
                              </strong>
                              <span className="nt-badge nt-badge--muted">
                                {line.kind === 'krl'
                                  ? `${line.passedStations.length} ${STR.svcStopCount}`
                                  : `${stops} ${STR.svcStopCount} · ${passed} ${STR.svcPassedCount}`}
                              </span>
                            </div>
                            <p className="nt-field__hint">
                              {line.passedStations
                                .map((p) =>
                                  p.isStop
                                    ? stationName(p.stationId)
                                    : `${stationName(p.stationId)} (${STR.svcKajjPassedLabel})`,
                                )
                                .join(' → ')}
                            </p>
                            {lineRuns.length === 0 ? (
                              <p className="nt-field__hint nt-text--muted">{STR.svcStatusReturning}</p>
                            ) : (
                              <ul className="nt-entity-list">
                                {lineRuns.map((run) => {
                                  const unit = run.locomotiveId
                                    ? state.fleet.units[run.locomotiveId]
                                    : run.krlUnitId
                                      ? state.fleet.units[run.krlUnitId]
                                      : null;
                                  const phaseLabel =
                                    run.phase === 'waiting_loco'
                                      ? STR.svcStatusWaiting
                                      : run.phase === 'fetching_coaches'
                                        ? STR.svcStatusFetching
                                        : run.phase === 'returning_to_depot'
                                          ? STR.svcStatusReturning
                                          : run.phase === 'coupling'
                                            ? STR.svcPhaseCoupling
                                            : run.phase === 'hauling_out'
                                              ? STR.svcPhaseHauling
                                              : run.phase === 'dwelling'
                                                ? STR.svcPhaseDwelling
                                                : run.phase === 'turning_around'
                                                  ? STR.svcPhaseTurning
                                                  : STR.svcStatusRunning;
                                  return (
                                    <li key={run.id} className="nt-entity-card" data-testid={`svc-run-${run.id}`}>
                                      <div className="nt-entity-card__head">
                                        <strong>{unit?.fleetNumber ?? run.name}</strong>
                                        <span
                                          className={`nt-badge${run.phase === 'waiting_loco' ? ' nt-badge--warning' : ' nt-badge--ok'}`}
                                          data-testid={`svc-run-phase-${run.id}`}
                                        >
                                          {phaseLabel}
                                        </span>
                                      </div>
                                      {run.kind === 'kajj' ? (
                                        <p className="nt-entity-card__meta">
                                          {run.coachIds.length} {STR.svcCoachesShort}
                                        </p>
                                      ) : null}
                                      {run.phase === 'waiting_loco' ? (
                                        <p className="nt-field__hint nt-text--warning">
                                          {run.awaitingLocoReason ?? STR.svcStatusWaiting}
                                        </p>
                                      ) : null}
                                      <div className="nt-entity-card__actions">
                                        <Button
                                          variant="secondary"
                                          onClick={() => onFocusService?.(run.id)}
                                          data-testid={`svc-focus-${run.id}`}
                                        >
                                          {STR.svcFocusTrain}
                                        </Button>
                                        <Button
                                          variant="ghost"
                                          onClick={() => onFocusService?.(run.id)}
                                          data-testid={`svc-route-${run.id}`}
                                        >
                                          {STR.svcShowRoute}
                                        </Button>
                                        <Button
                                          variant="ghost"
                                          onClick={() => onRecallService?.(run.id)}
                                          data-testid={`svc-recall-${run.id}`}
                                        >
                                          {STR.svcRecall}
                                        </Button>
                                      </div>
                                    </li>
                                  );
                                })}
                              </ul>
                            )}
                            <div className="nt-entity-card__actions">
                              {editNameLineId === line.id ? (
                                <>
                                  <input
                                    className="nt-input"
                                    value={editNameDraft}
                                    onChange={(e) => setEditNameDraft(e.currentTarget.value)}
                                    data-testid={`svc-name-input-${line.id}`}
                                  />
                                  <Button
                                    variant="secondary"
                                    onClick={() => {
                                      if (editNameDraft.trim()) onUpdateServiceName?.(line.id, editNameDraft.trim());
                                      setEditNameLineId(null);
                                    }}
                                  >
                                    {STR.svcSaveName}
                                  </Button>
                                </>
                              ) : (
                                <Button
                                  variant="ghost"
                                  onClick={() => {
                                    setEditNameLineId(line.id);
                                    setEditNameDraft(line.name);
                                  }}
                                >
                                  {STR.svcNameEdit}
                                </Button>
                              )}
                              {!activeLines.has(line.id) ? (
                                <Button
                                  variant="ghost"
                                  onClick={() => setDeleteLineId(line.id)}
                                  data-testid={`svc-delete-${line.id}`}
                                >
                                  {STR.svcDelete}
                                </Button>
                              ) : null}
                            </div>
                          </li>
                        );
                      })}
                    </ul>
                  )}

                  <div className="nt-entity-card" data-testid="svc-create-krl">
                    <h4 className="nt-section__title">{STR.svcCreateKrl}</h4>
                    <label className="nt-field nt-field--compact">
                      <span className="nt-field__label">{STR.fleetDepotTarget}</span>
                      <select
                        className="nt-input"
                        value={krlDraft.depotId}
                        onChange={(e) => setKrl({ depotId: e.currentTarget.value })}
                        data-testid="svc-krl-depot"
                      >
                        {activeDepots.map((d) => (
                          <option key={d.id} value={d.id}>
                            {d.name}
                          </option>
                        ))}
                      </select>
                    </label>
                    <label className="nt-field nt-field--compact">
                      <span className="nt-field__label">{STR.svcStartStation}</span>
                      <select
                        className="nt-input"
                        value={krlDraft.startStationId}
                        onChange={(e) => setKrl({ startStationId: e.currentTarget.value })}
                        data-testid="svc-krl-start"
                      >
                        <option value="">—</option>
                        {activeStations.map((st) => (
                          <option key={st.id} value={st.id}>
                            {st.name}
                          </option>
                        ))}
                      </select>
                    </label>
                    <label className="nt-field nt-field--compact">
                      <span className="nt-field__label">{STR.svcEndStation}</span>
                      <select
                        className="nt-input"
                        value={krlDraft.endStationId}
                        onChange={(e) => setKrl({ endStationId: e.currentTarget.value })}
                        data-testid="svc-krl-end"
                      >
                        <option value="">—</option>
                        {activeStations.map((st) => (
                          <option key={st.id} value={st.id}>
                            {st.name}
                          </option>
                        ))}
                      </select>
                    </label>
                    <div className="nt-entity-card__actions">
                      <Button
                        variant="secondary"
                        onClick={() => onStartStationPick?.('krl')}
                        data-testid="svc-krl-pick-map"
                      >
                        {STR.svcPickOnMap}
                      </Button>
                    </div>
                    {servicePreview && servicePreview.kind === 'krl' && krlDraft.startStationId && krlDraft.endStationId ? (
                      <div className="nt-field__hint" data-testid="svc-krl-preview">
                        <p>
                          <strong>{STR.svcKrlAllStops}</strong>:{' '}
                          {servicePreview.stops.map((st, i) => `${i + 1}. ${st.name}`).join(' → ')}
                        </p>
                        {servicePreview.error ? (
                          <p className="is-error">{servicePreview.error}</p>
                        ) : servicePreview.hasNonElectrified ? (
                          <p className="nt-text--warning">{STR.svcKrlElectrifiedWarn}</p>
                        ) : (
                          <p className="nt-text--ok">{STR.svcKrlElectrifiedOk}</p>
                        )}
                      </div>
                    ) : null}
                    <div className="nt-field">
                      <span className="nt-field__label">{STR.svcKrlUnits}</span>
                      {idleKrls.length === 0 ? (
                        <p className="nt-field__hint">{STR.svcKrlNoUnits}</p>
                      ) : (
                        <ul className="nt-field__hint">
                          {idleKrls.map((u) => (
                            <li key={u.id}>
                              <label>
                                <input
                                  type="checkbox"
                                  checked={krlDraft.unitIds.includes(u.id)}
                                  onChange={(e) => {
                                    const checked = e.currentTarget.checked;
                                    const next = checked
                                      ? [...krlDraft.unitIds, u.id]
                                      : krlDraft.unitIds.filter((id) => id !== u.id);
                                    setKrl({ unitIds: next });
                                  }}
                                  data-testid={`svc-krl-unit-${u.id}`}
                                />{' '}
                                {u.fleetNumber}
                              </label>
                            </li>
                          ))}
                        </ul>
                      )}
                    </div>
                    {!krlDraft.startStationId || !krlDraft.endStationId || krlDraft.startStationId === krlDraft.endStationId ? (
                      <p className="nt-field__hint is-error" data-testid="svc-krl-need-stations">
                        {STR.svcKrlNeedStations}
                      </p>
                    ) : null}
                    {krlDraft.unitIds.length === 0 ? (
                      <p className="nt-field__hint is-error" data-testid="svc-krl-need-units">
                        {STR.svcKrlNeedUnits}
                      </p>
                    ) : null}
                    <Button
                      variant="primary"
                      block
                      disabled={
                        !krlDraft.depotId ||
                        !krlDraft.startStationId ||
                        !krlDraft.endStationId ||
                        krlDraft.startStationId === krlDraft.endStationId ||
                        krlDraft.unitIds.length === 0
                      }
                      onClick={() => onCreateKrlLine?.(krlDraft)}
                      data-testid="svc-krl-activate"
                    >
                      {STR.svcActivateKrl}
                    </Button>
                  </div>

                  <div className="nt-entity-card" data-testid="svc-create-kajj">
                    <h4 className="nt-section__title">{STR.svcCreateKajj}</h4>
                    <p className="nt-field__label">{STR.svcKajjStep1}</p>
                    <label className="nt-field nt-field--compact">
                      <span className="nt-field__label">{STR.fleetDepotTarget}</span>
                      <select
                        className="nt-input"
                        value={kajjDraft.coachDepotId}
                        onChange={(e) => setKajj({ coachDepotId: e.currentTarget.value, coachIds: [] })}
                        data-testid="svc-kajj-depot"
                      >
                        {activeDepots.map((d) => (
                          <option key={d.id} value={d.id}>
                            {d.name}
                          </option>
                        ))}
                      </select>
                    </label>
                    <label className="nt-field nt-field--compact">
                      <span className="nt-field__label">{STR.svcKajjPickSet}</span>
                      <select
                        className="nt-input"
                        value={kajjDraft.coachSetId ?? ''}
                        onChange={(e) => {
                          const setValue = e.currentTarget.value;
                          const chosen = availableSets.find((x) => x.id === setValue);
                          setKajj({
                            coachSetId: setValue || undefined,
                            coachIds: chosen ? chosen.coachIds : [],
                            coachDepotId: chosen ? chosen.depotId : kajjDraft.coachDepotId,
                          });
                        }}
                        data-testid="svc-kajj-coacheset"
                      >
                        <option value="">—</option>
                        {availableSets.map((set) => (
                          <option key={set.id} value={set.id}>
                            {set.name} ({set.coachIds.length} {STR.svcCoachesShort})
                          </option>
                        ))}
                      </select>
                    </label>
                    {availableSets.length === 0 ? (
                      <p className="nt-field__hint">{STR.fleetNoLooseCoaches}</p>
                    ) : null}
                    <p className="nt-field__hint" data-testid="svc-kajj-selected">
                      {STR.svcKajjSelected}: {selectedCoaches.length} {STR.svcCoachesShort}
                    </p>
                    {capacityHint ? (
                      <p className="nt-field__hint nt-text--warning" data-testid="svc-kajj-capacity-hint">
                        {capacityHint}
                      </p>
                    ) : null}

                    <p className="nt-field__label">{STR.svcKajjStep2}</p>
                    <div className="nt-entity-card__actions">
                      <Button
                        variant="secondary"
                        disabled={selectedCoaches.length === 0}
                        onClick={() => onStartStationPick?.('kajj')}
                        data-testid="svc-kajj-pick-stops"
                      >
                        {STR.svcPickOnMap}
                      </Button>
                      <Button
                        variant="ghost"
                        disabled={kajjDraft.stopStationIds.length === 0}
                        onClick={() => setKajj({ stopStationIds: kajjDraft.stopStationIds.slice(0, -1) })}
                        data-testid="svc-kajj-undo"
                      >
                        {STR.svcUndoStop}
                      </Button>
                      <Button
                        variant="ghost"
                        disabled={kajjDraft.stopStationIds.length === 0}
                        onClick={() => setKajj({ stopStationIds: [] })}
                        data-testid="svc-kajj-reset"
                      >
                        {STR.svcResetStops}
                      </Button>
                    </div>
                    <label className="nt-field nt-field--compact">
                      <span className="nt-field__label">{STR.svcKajjAddStop}</span>
                      <select
                        className="nt-input"
                        value=""
                        onChange={(e) => {
                          const pickedStation = e.currentTarget.value;
                          if (!pickedStation) return;
                          if (kajjDraft.stopStationIds[kajjDraft.stopStationIds.length - 1] === pickedStation) return;
                          setKajj({ stopStationIds: [...kajjDraft.stopStationIds, pickedStation] });
                        }}
                        data-testid="svc-kajj-add-stop"
                      >
                        <option value="">—</option>
                        {activeStations.map((st) => (
                          <option key={st.id} value={st.id}>
                            {st.name}
                          </option>
                        ))}
                      </select>
                    </label>
                    {kajjDraft.stopStationIds.length > 0 ? (
                      <ul className="nt-field__hint" data-testid="svc-kajj-stops">
                        {kajjDraft.stopStationIds.map((id) => (
                          <li key={id}>{stationName(id)}</li>
                        ))}
                      </ul>
                    ) : null}
                    {servicePreview && servicePreview.kind === 'kajj' && servicePreview.stops.length > 0 ? (
                      <div className="nt-field__hint" data-testid="svc-kajj-preview">
                        {servicePreview.stops.map((st) => (
                          <span key={st.stationId} className="nt-badge nt-badge--muted">
                            {st.name}: {st.isStop ? STR.svcKajjStopLabel : STR.svcKajjPassedLabel}
                          </span>
                        ))}
                      </div>
                    ) : null}

                    <p className="nt-field__label">{STR.svcKajjStep3}</p>
                    <label className="nt-field nt-field--compact">
                      <span className="nt-field__label">{STR.svcKajjNameLabel}</span>
                      <input
                        className="nt-input"
                        value={kajjDraft.name}
                        placeholder="KA 192 Bogowonto"
                        onChange={(e) => setKajj({ name: e.currentTarget.value })}
                        data-testid="svc-kajj-name"
                      />
                    </label>
                    {servicePreview && servicePreview.kind === 'kajj' && selectedCoaches.length > 0 ? (
                      <p className="nt-field__hint" data-testid="svc-kajj-loco-preview">
                        {servicePreview.autoLocoLabel
                          ? `${STR.svcKajjAutoLoco}: ${servicePreview.autoLocoLabel}`
                          : STR.svcKajjWaitingLoco}
                      </p>
                    ) : null}
                    {selectedCoaches.length === 0 ? (
                      <p className="nt-field__hint is-error" data-testid="svc-kajj-need-coaches">
                        {STR.svcKajjNeedCoaches}
                      </p>
                    ) : null}
                    {kajjDraft.stopStationIds.length < 2 ? (
                      <p className="nt-field__hint is-error" data-testid="svc-kajj-need-stops">
                        {STR.svcKajjNeedStops}
                      </p>
                    ) : null}
                    <Button
                      variant="primary"
                      block
                      disabled={selectedCoaches.length === 0 || kajjDraft.stopStationIds.length < 2}
                      onClick={() => onCreateKajj?.(kajjDraft)}
                      data-testid="svc-kajj-dispatch"
                    >
                      {STR.svcKajjDispatch}
                    </Button>
                  </div>
                </>
              );
            })()}
          </section>
        ) : null}
      </div>

      {confirm?.kind === 'sell' ? (
        <ConfirmDialog
          title={STR.fleetConfirmSellTitle}
          body={`${STR.fleetConfirmSellBody} ${confirm.unit.name} · ${STR.fleetSellValue}: ${formatRupiah(confirm.amount)}.`}
          confirmLabel={STR.fleetConfirmSellYes}
          cancelLabel={STR.commonCancel}
          danger
          onConfirm={() => {
            onSell(confirm.unit.id);
            setConfirm(null);
          }}
          onCancel={() => setConfirm(null)}
        />
      ) : null}

      {deleteLineId ? (
        <ConfirmDialog
          title={STR.svcDelete}
          body={STR.svcEmpty}
          confirmLabel={STR.svcDelete}
          cancelLabel={STR.commonCancel}
          danger
          onConfirm={() => {
            onDeleteService?.(deleteLineId);
            setDeleteLineId(null);
          }}
          onCancel={() => setDeleteLineId(null)}
        />
      ) : null}

      {confirm?.kind === 'maintenance' ? (
        <ConfirmDialog
          title={STR.fleetConfirmMaintTitle}
          body={`${STR.fleetConfirmMaintBody} ${confirm.unit.name} · ${STR.fleetMaintenanceLabel}: ${formatRupiah(confirm.amount)}.`}
          confirmLabel={STR.fleetConfirmMaintYes}
          cancelLabel={STR.commonCancel}
          onConfirm={() => {
            onMaintenance(confirm.unit.id, confirm.amount);
            setConfirm(null);
          }}
          onCancel={() => setConfirm(null)}
        />
      ) : null}
    </aside>
  );
}
