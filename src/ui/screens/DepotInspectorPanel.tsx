/**
 * DepotInspectorPanel.tsx — Panel inspeksi depo (dibuka dengan mengklik ikon/jalur hijau depo).
 *
 * Menampilkan status & progress depo, kapasitas jalur/slot (termasuk unit delivering),
 * daftar stasiun terhubung, sinyal & batas kecepatan (leher 40 km/j, jalur simpan 30 km/j),
 * daftar armada di depo, serta upgrade jalur 6 → 28 dengan estimasi dari kalkulator bersama
 * `balance.ts` (identik dengan validasi `upgradeDepot` di engine → PRICE_MISMATCH 0) dan
 * aksi jual/bongkar depo yang menghormati proteksi `DEPOT_NOT_EMPTY`.
 */

import { useState } from 'react';
import {
  DEPOT_LEAD_MAX_KMH,
  DEPOT_TRACK_MAX_KMH,
  MAX_DEPOT_TRACKS,
  MIN_DEPOT_TRACKS,
  depotUpgradeDays,
  depotUpgradePrice,
  projectPaceOf,
} from '../../engine/balance';
import type { Difficulty } from '../../engine/balance';
import type {
  DepotInspectorData,
  DepotInspectorProject,
  DepotInspectorSignal,
  GameState,
} from '../../engine/types';
import { Button } from '../components/Button';
import { ConfirmDialog } from '../components/ConfirmDialog';
import { formatNumber, formatRemainingDuration, formatRupiah } from '../format';
import { formatEstimateDays } from '../phase2Labels';
import { STR } from '../strings.id';
import { fleetStatusLabel } from './FleetPanel';

export interface DepotInspectorCostEstimate {
  readonly delta: number;
  readonly cost: number;
  readonly days: number;
}

/** Pilihan cepat tambahan jalur (+2/+4/+6) yang tidak melewati batas 28. */
export function depotInspectorQuickDeltas(currentTracks: number): ReadonlyArray<number> {
  const current = Math.min(MAX_DEPOT_TRACKS, Math.max(MIN_DEPOT_TRACKS, Math.round(currentTracks)));
  return [2, 4, 6].filter((delta) => current + delta <= MAX_DEPOT_TRACKS);
}

/** Estimasi biaya & waktu upgrade depo memakai kalkulator sumber tunggal `balance.ts`. */
export function depotInspectorUpgradeEstimateCost(
  currentTracks: number,
  targetTracks: number,
  difficulty: Difficulty,
): DepotInspectorCostEstimate {
  const current = Math.min(MAX_DEPOT_TRACKS, Math.max(MIN_DEPOT_TRACKS, Math.round(currentTracks)));
  const target = Math.min(MAX_DEPOT_TRACKS, Math.max(MIN_DEPOT_TRACKS, Math.round(targetTracks)));
  const delta = Math.max(0, target - current);
  return {
    delta,
    cost: depotUpgradePrice(delta, difficulty),
    days: depotUpgradeDays(delta),
  };
}

/** Daftar opsi target jalur current+1 .. 28. */
export function depotInspectorTargetOptions(currentTracks: number): ReadonlyArray<number> {
  const current = Math.min(MAX_DEPOT_TRACKS, Math.max(MIN_DEPOT_TRACKS, Math.round(currentTracks)));
  const options: number[] = [];
  for (let value = current + 1; value <= MAX_DEPOT_TRACKS; value += 1) options.push(value);
  return options;
}

function aspectText(signal: DepotInspectorSignal): string {
  if (signal.aspect === 'green') return STR.sigOverlayAspectGreen;
  if (signal.aspect === 'yellow') return STR.sigOverlayAspectYellow;
  return STR.sigOverlayAspectRed;
}

function ProgressBar({ value, label }: { readonly value: number; readonly label: string }): React.JSX.Element {
  const pct = Math.max(0, Math.min(100, Math.round(value * 100)));
  return (
    <div
      className="nt-budget-bar"
      role="progressbar"
      aria-valuemin={0}
      aria-valuemax={100}
      aria-valuenow={pct}
      aria-label={label}
    >
      <span className="nt-budget-bar__fill" style={{ width: `${pct}%` }} />
    </div>
  );
}

function sellBlockText(data: DepotInspectorData): string | null {
  if (data.sellBlock === 'fleet') return STR.depotInspectorSellBlockedFleet;
  if (data.sellBlock === 'attached') return STR.depotInspectorSellBlockedAttached;
  if (data.sellBlock === 'upgrading') return STR.depotInspectorUpgradeBusy;
  if (data.sellBlock === 'constructing') return STR.depotInspectorUpgradeConstructing;
  return null;
}

export interface DepotInspectorPanelProps {
  readonly state: GameState;
  readonly data: DepotInspectorData;
  readonly onClose: () => void;
  readonly onFocus: (depotId: string) => void;
  readonly onOpenPpka: (depotId: string) => void;
  readonly onOpenFleet: () => void;
  readonly onUpgradeDepot: (depotId: string, expectedCost: number, targetTracks?: number) => void;
  readonly onSellDepot: (depotId: string) => void;
}

type DepotConfirm =
  | { readonly kind: 'upgrade'; readonly target: number; readonly cost: number }
  | { readonly kind: 'sell' };

export function DepotInspectorPanel({
  state,
  data,
  onClose,
  onFocus,
  onOpenPpka,
  onOpenFleet,
  onUpgradeDepot,
  onSellDepot,
}: DepotInspectorPanelProps): React.JSX.Element {
  const depot = state.depots.find((candidate) => candidate.id === data.depotId) ?? null;
  const [targetDraft, setTargetDraft] = useState<number | null>(null);
  const [confirm, setConfirm] = useState<DepotConfirm | null>(null);

  const difficulty = state.meta.difficulty;
  const instant = state.sandbox.instantConstruction;
  const pace = projectPaceOf(state);

  if (!depot) {
    return (
      <section className="nt-hud-card nt-depot-inspector" data-testid="depot-inspector-panel">
        <header className="nt-depot-inspector__head">
          <h2 className="nt-hud-card__title">{STR.depotInspectorTitle}</h2>
          <button
            type="button"
            className="nt-side-panel__close"
            aria-label={STR.depotInspectorClose}
            onClick={onClose}
            data-testid="depot-inspector-close"
          >
            ×
          </button>
        </header>
        <p className="nt-field__hint">{STR.stationMgmtEmptyDepots}</p>
      </section>
    );
  }

  const tracks = data.tracks;
  const atMax = tracks >= MAX_DEPOT_TRACKS;
  const upgrading = data.upgrading;
  const constructing = data.constructing;
  const units = data.fleetUnitIds
    .map((id) => state.fleet.units[id])
    .filter((unit): unit is NonNullable<typeof unit> => unit !== undefined);
  const connectedNames = data.connectedStationIds
    .map((id) => state.stations.find((station) => station.id === id)?.name ?? id)
    .filter((name) => name.length > 0);

  const rawTarget = targetDraft ?? Math.min(MAX_DEPOT_TRACKS, tracks + 2);
  const target = Math.min(
    MAX_DEPOT_TRACKS,
    Math.max(Math.min(MAX_DEPOT_TRACKS, tracks + 1), Math.round(rawTarget)),
  );
  const estimate = depotInspectorUpgradeEstimateCost(tracks, target, difficulty);
  const quickDeltas = depotInspectorQuickDeltas(tracks);
  const targetOptions = depotInspectorTargetOptions(tracks);
  const upgradeBlocked = constructing || upgrading || atMax || !data.upgradeCheck.ok;
  const upgradeBlockedText = constructing
    ? STR.depotInspectorUpgradeConstructing
    : upgrading
      ? STR.depotInspectorUpgradeBusy
      : atMax
        ? STR.depotInspectorUpgradeMaxHint
        : !data.upgradeCheck.ok
          ? (data.upgradeCheck.reason ?? undefined)
          : undefined;

  const sellMessage = sellBlockText(data);
  const statusText = constructing
    ? STR.depotInspectorStatusConstructing
    : upgrading
      ? STR.depotInspectorStatusUpgrading
      : STR.depotInspectorStatusActive;
  const statusBadgeClass =
    constructing || upgrading ? 'nt-badge nt-badge--warning' : 'nt-badge nt-badge--ok';
  const progressProject: DepotInspectorProject | null = data.upgradeProject ?? data.constructingProject;
  const progressValue = progressProject ? progressProject.progress : null;

  const handleConfirm = (): void => {
    if (!confirm) return;
    if (confirm.kind === 'upgrade') onUpgradeDepot(data.depotId, confirm.cost, confirm.target);
    else onSellDepot(data.depotId);
    setConfirm(null);
  };

  return (
    <section
      className="nt-hud-card nt-depot-inspector"
      aria-label={STR.depotInspectorAria}
      data-testid="depot-inspector-panel"
      onWheel={(event) => event.stopPropagation()}
      onTouchMove={(event) => event.stopPropagation()}
    >
      <header className="nt-depot-inspector__head">
        <div>
          <h2 className="nt-hud-card__title">{STR.depotInspectorTitle}</h2>
          <p className="nt-hud-card__line" data-testid="depot-inspector-name">
            <strong>{depot.name}</strong> · {depot.id}
          </p>
          <p className="nt-hud-card__line">
            <span className={statusBadgeClass} data-testid="depot-inspector-status">
              {statusText}
            </span>
          </p>
        </div>
        <button
          type="button"
          className="nt-side-panel__close"
          aria-label={STR.depotInspectorClose}
          title={STR.depotInspectorClose}
          onClick={onClose}
          data-testid="depot-inspector-close"
        >
          ×
        </button>
      </header>

      {progressValue !== null && progressProject ? (
        <div data-testid="depot-inspector-progress">
          <ProgressBar value={progressValue} label={statusText} />
          <span className="nt-field__hint">
            {Math.round(progressValue * 100)}% · {STR.depotInspectorProgressRemaining}{' '}
            {formatRemainingDuration(progressProject.remainingTicks)}
          </span>
        </div>
      ) : null}

      <div className="nt-entity-card__actions">
        <Button variant="ghost" onClick={() => onFocus(data.depotId)} data-testid="depot-inspector-focus">
          {STR.depotInspectorFocus}
        </Button>
        <Button variant="ghost" onClick={() => onOpenPpka(data.depotId)} data-testid="depot-inspector-open-ppka">
          {STR.depotInspectorOpenPpka}
        </Button>
      </div>

      <div className="nt-depot-inspector__body" data-testid="depot-inspector-body">
        <section className="nt-track-inspector__section" data-testid="depot-inspector-capacity">
          <h3 className="nt-context-subtitle">{STR.depotInspectorSectionCapacity}</h3>
          <dl className="nt-kv">
            <dt>{STR.depotInspectorTracksLabel}</dt>
            <dd data-testid="depot-inspector-tracks">
              {tracks} / {MAX_DEPOT_TRACKS} {STR.stationMgmtDepotTracksOf}
            </dd>
            <dt>{STR.depotInspectorFleetSlots}</dt>
            <dd data-testid="depot-inspector-slots">
              {STR.depotInspectorUsedLabel}: {data.usedSlots} / {data.capacity} {STR.depotInspectorSlotUnit} ·{' '}
              {STR.depotInspectorAvailableLabel}: {data.availableSlots} {STR.depotInspectorSlotUnit}
            </dd>
            <dt>{STR.depotInspectorDeliveringLabel}</dt>
            <dd data-testid="depot-inspector-delivering">
              {data.deliveringCount} {STR.depotInspectorSlotUnit}
            </dd>
            <dt>{STR.depotInspectorConnectedLabel}</dt>
            <dd data-testid="depot-inspector-connected">
              {connectedNames.length > 0 ? STR.depotInspectorConnectedYes : STR.depotInspectorConnectedNo}
            </dd>
            <dt>{STR.depotInspectorConnectedStations}</dt>
            <dd data-testid="depot-inspector-connected-list">
              {connectedNames.length > 0 ? connectedNames.join(', ') : STR.depotInspectorConnectedNone}
            </dd>
          </dl>
        </section>

        <section className="nt-track-inspector__section" data-testid="depot-inspector-signals">
          <h3 className="nt-context-subtitle">{STR.depotInspectorSignalsLabel}</h3>
          <dl className="nt-kv">
            <dt>{STR.depotInspectorLeadSpeed}</dt>
            <dd>{DEPOT_LEAD_MAX_KMH} km/j</dd>
            <dt>{STR.depotInspectorTrackSpeed}</dt>
            <dd>
              {DEPOT_TRACK_MAX_KMH} km/j · {tracks} {STR.stationMgmtDepotTracksOf}
            </dd>
            <dt>{STR.depotInspectorSignalEntry}</dt>
            <dd data-testid="depot-inspector-entry-signal">
              {data.entrySignal ? aspectText(data.entrySignal) : '-'}
            </dd>
            <dt>{STR.depotInspectorSignalExit}</dt>
            <dd data-testid="depot-inspector-exit-signal">
              {data.exitSignals.length > 0 ? data.exitSignals.map(aspectText).join(', ') : '-'}
            </dd>
          </dl>
        </section>

        <section className="nt-track-inspector__section" data-testid="depot-inspector-fleet">
          <div className="nt-entity-card__head">
            <h3 className="nt-context-subtitle">{STR.depotInspectorSectionFleet}</h3>
            <span className="nt-badge nt-badge--muted">{units.length}</span>
          </div>
          {units.length === 0 ? (
            <p className="nt-field__hint" data-testid="depot-inspector-fleet-empty">
              {STR.depotInspectorFleetEmpty}
            </p>
          ) : (
            <ul className="nt-depot-fleet-list">
              {units.map((unit) => (
                <li key={unit.id} data-testid={`depot-inspector-unit-${unit.id}`}>
                  <strong>{unit.name}</strong> · {fleetStatusLabel(unit)} · {STR.depotInspectorCondition}{' '}
                  {formatNumber(unit.condition, 0)}%
                </li>
              ))}
            </ul>
          )}
          <Button variant="ghost" block onClick={onOpenFleet} data-testid="depot-inspector-open-fleet">
            {STR.depotInspectorOpenFleet}
          </Button>
        </section>

        <section className="nt-track-inspector__section" data-testid="depot-inspector-upgrade">
          <h3 className="nt-context-subtitle">{STR.depotInspectorSectionUpgrade}</h3>
          {atMax ? (
            <p className="nt-badge nt-badge--ok" data-testid="depot-inspector-max-badge">
              {STR.depotInspectorMaxBadge}
            </p>
          ) : (
            <>
              {constructing ? (
                <p className="nt-field__hint nt-text--warning" data-testid="depot-inspector-upgrade-constructing">
                  {STR.depotInspectorUpgradeConstructing}
                </p>
              ) : upgrading ? (
                <p className="nt-field__hint nt-text--warning" data-testid="depot-inspector-upgrade-busy">
                  {STR.depotInspectorUpgradeBusy}
                </p>
              ) : null}
              <div className="nt-choice-row">
                {quickDeltas.map((delta) => (
                  <Button
                    key={delta}
                    variant="ghost"
                    disabled={upgradeBlocked}
                    title={upgradeBlockedText}
                    onClick={() =>
                      setTargetDraft(Math.min(MAX_DEPOT_TRACKS, Math.max(tracks + 1, tracks + delta)))
                    }
                    data-testid={`depot-inspector-quick-${delta}`}
                  >
                    +{delta} {STR.stationMgmtDepotTracksOf}
                  </Button>
                ))}
              </div>
              <label className="nt-field nt-field--compact">
                <span className="nt-field__label">{STR.depotInspectorUpgradeTarget}</span>
                <select
                  className="nt-input"
                  value={target}
                  disabled={upgradeBlocked}
                  onChange={(event) => setTargetDraft(Number(event.currentTarget.value))}
                  data-testid="depot-inspector-target"
                >
                  {targetOptions.map((option) => (
                    <option key={option} value={option}>
                      {option} {STR.stationMgmtDepotTracksOf}
                    </option>
                  ))}
                </select>
              </label>
              <dl className="nt-kv" data-testid="depot-inspector-upgrade-estimate">
                <dt>{STR.depotInspectorUpgradeEstimate}</dt>
                <dd>
                  +{estimate.delta} → {target} {STR.stationMgmtDepotTracksOf}
                </dd>
                <dt>{STR.depotInspectorUpgradeCost}</dt>
                <dd data-testid="depot-inspector-upgrade-cost">{formatRupiah(estimate.cost)}</dd>
                <dt>{STR.depotInspectorUpgradeTime}</dt>
                <dd data-testid="depot-inspector-upgrade-time">
                  {formatEstimateDays(estimate.days, instant, pace)}
                </dd>
              </dl>
              <Button
                variant="primary"
                block
                disabled={upgradeBlocked}
                title={upgradeBlockedText}
                onClick={() => setConfirm({ kind: 'upgrade', target, cost: estimate.cost })}
                data-testid="depot-inspector-upgrade-btn"
              >
                {STR.depotInspectorUpgradeButton} · {formatRupiah(estimate.cost)}
              </Button>
            </>
          )}
        </section>

        <section className="nt-track-inspector__section" data-testid="depot-inspector-danger">
          <h3 className="nt-context-subtitle">{STR.depotInspectorSectionDanger}</h3>
          {sellMessage ? (
            <p className="nt-field__hint nt-text--warning" data-testid="depot-inspector-sell-blocked">
              {sellMessage}
            </p>
          ) : null}
          <Button
            variant="secondary"
            block
            disabled={data.sellBlock !== null}
            title={sellMessage ?? undefined}
            onClick={() => setConfirm({ kind: 'sell' })}
            data-testid="depot-inspector-sell-btn"
          >
            {STR.depotInspectorSell}
          </Button>
        </section>
      </div>

      {confirm?.kind === 'upgrade' ? (
        <ConfirmDialog
          title={STR.depotInspectorConfirmUpgradeTitle}
          body={`${STR.depotInspectorConfirmUpgradeBody} (+${confirm.target - tracks} → ${confirm.target} ${STR.stationMgmtDepotTracksOf} · ${formatRupiah(confirm.cost)})`}
          confirmLabel={STR.depotInspectorConfirmUpgradeYes}
          cancelLabel={STR.commonCancel}
          onConfirm={handleConfirm}
          onCancel={() => setConfirm(null)}
        />
      ) : null}

      {confirm?.kind === 'sell' ? (
        <ConfirmDialog
          title={STR.depotInspectorSellConfirmTitle}
          body={STR.depotInspectorSellConfirmBody}
          confirmLabel={STR.depotInspectorSellConfirmYes}
          cancelLabel={STR.commonCancel}
          danger
          onConfirm={handleConfirm}
          onCancel={() => setConfirm(null)}
        />
      ) : null}
    </section>
  );
}
