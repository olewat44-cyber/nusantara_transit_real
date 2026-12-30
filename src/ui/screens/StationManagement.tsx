import { useState } from 'react';
import {
  ASSET_DESIGN_LIFE_YEARS,
  DEMOLISH_REFUND_RATE,
  DEPOT_BOOK_VALUE_RATE,
  MAX_DEPOT_TRACKS,
  MAX_STATION_TRACKS,
  STATION_BOOK_VALUE_RATE,
  STATION_DESIGN_LIFE_YEARS,
  STATION_MAX_PLATFORM_TRACKS,
  STATION_MAX_SIDING_TRACKS,
  STATION_RENOVATE_COST_RATE,
  STATION_SELL_REFUND_RATE,
  STATION_UPGRADES,
  STATION_UPGRADE_IDS,
  TICKS_PER_YEAR,
  depotUpgradeDays,
  depotUpgradePrice,
  stationUpgradeDays,
  stationUpgradePrice,
  projectPaceOf,
} from '../../engine/balance';
import type { StationUpgradeId } from '../../engine/balance';
import type {
  Depot,
  GameState,
  Station,
  StationPlatformPolicy,
} from '../../engine/types';
import { Button } from '../components/Button';
import { ConfirmDialog } from '../components/ConfirmDialog';
import { formatNumber, formatRupiah } from '../format';
import { formatEstimateDays, policyLabel, stationStatusLabel } from '../phase2Labels';
import { STR } from '../strings.id';

export interface StationDerivedStatsView {
  readonly capacityPerHour: number;
  readonly queueCapacity: number;
  readonly dwellSec: number;
  readonly throughputPerHour: number;
}

export interface StationManagementProps {
  readonly state: GameState;
  readonly stationConnectedToDepot: Readonly<Record<string, boolean>>;
  readonly stationStats: Readonly<Record<string, StationDerivedStatsView>>;
  readonly totalDepotSlots: number;
  readonly onRenameStation: (stationId: string, name: string) => void;
  readonly onUpgradeStation: (
    stationId: string,
    upgradeId: StationUpgradeId,
    expectedCost: number,
    targetTracks?: number,
  ) => void;
  readonly onRenovateStation: (stationId: string, expectedCost: number) => void;
  readonly onSellStation: (stationId: string) => void;
  readonly onSetPolicy: (stationId: string, policy: StationPlatformPolicy) => void;
  readonly onUpgradeDepot: (depotId: string, expectedCost: number, targetTracks?: number) => void;
  readonly onSellDepot: (depotId: string) => void;
  readonly onClose: () => void;
}

interface ConfirmTarget {
  readonly kind: 'station' | 'depot';
  readonly id: string;
  readonly name: string;
  readonly refund: number;
}

const POLICIES: ReadonlyArray<StationPlatformPolicy> = [
  'auto',
  'prefer-1',
  'prefer-2',
  'prefer-3',
  'prefer-4',
  'prefer-5',
  'prefer-6',
];

function bookValue(
  buildCost: number,
  builtAtTick: number | null,
  currentTick: number,
  rate: number,
  lifeYears: number,
): number {
  if (builtAtTick === null) return 0;
  const ageYears = Math.max(0, (currentTick - builtAtTick) / TICKS_PER_YEAR);
  return Math.round(rate * buildCost * Math.max(0, 1 - ageYears / lifeYears));
}

function upgradeAvailability(
  station: Station,
  upgradeId: StationUpgradeId,
): { readonly disabled: boolean; readonly reason: string | null } {
  if (station.status !== 'active') {
    return { disabled: true, reason: STR.stationMgmtStatusConstructing };
  }
  if (station.upgradingProjectId !== null) {
    return { disabled: true, reason: STR.stationMgmtUpgradeBusy };
  }
  if (upgradeId === 'addPlatform') {
    if (station.platformTracks >= STATION_MAX_PLATFORM_TRACKS) {
      return { disabled: true, reason: STR.stationMgmtUpgradeMax };
    }
    return { disabled: false, reason: null };
  }
  if (upgradeId === 'addSiding') {
    if (station.sidingTracks >= STATION_MAX_SIDING_TRACKS) {
      return { disabled: true, reason: STR.stationMgmtUpgradeMax };
    }
    return { disabled: false, reason: null };
  }
  if (station.upgrades.includes(upgradeId)) {
    return { disabled: true, reason: STR.stationMgmtUpgradeInstalled };
  }
  return { disabled: false, reason: null };
}

export function StationManagement({
  state,
  stationConnectedToDepot,
  stationStats,
  totalDepotSlots,
  onRenameStation,
  onUpgradeStation,
  onRenovateStation,
  onSellStation,
  onSetPolicy,
  onUpgradeDepot,
  onSellDepot,
  onClose,
}: StationManagementProps): React.JSX.Element {
  const [confirmTarget, setConfirmTarget] = useState<ConfirmTarget | null>(null);
  const [renameId, setRenameId] = useState<string | null>(null);
  const [renameValue, setRenameValue] = useState('');
  /** Target jalur peron per stasiun (current+1..6) & target jalur per depo (current+1..28). */
  const [stationTargets, setStationTargets] = useState<Readonly<Record<string, number>>>({});
  const [depotTargets, setDepotTargets] = useState<Readonly<Record<string, number>>>({});
  const difficulty = state.meta.difficulty;
  const instant = state.sandbox.instantConstruction;
  const pace = projectPaceOf(state);
  const tick = state.time.totalTick;

  const stationUpgradeTarget = (station: Station): number => {
    const raw = stationTargets[station.id] ?? station.platformTracks + 1;
    return Math.min(MAX_STATION_TRACKS, Math.max(station.platformTracks + 1, Math.round(raw)));
  };
  const depotUpgradeTarget = (depot: Depot): number => {
    const raw = depotTargets[depot.id] ?? Math.min(MAX_DEPOT_TRACKS, depot.slots + 2);
    return Math.min(MAX_DEPOT_TRACKS, Math.max(Math.min(MAX_DEPOT_TRACKS, depot.slots + 1), Math.round(raw)));
  };

  const stationSellRefund = (station: Station): number =>
    Math.round(
      bookValue(
        station.buildCost,
        station.builtAtTick,
        tick,
        STATION_BOOK_VALUE_RATE,
        STATION_DESIGN_LIFE_YEARS,
      ) * STATION_SELL_REFUND_RATE,
    );

  const depotSellRefund = (depot: Depot): number =>
    Math.round(
      bookValue(
        depot.buildCost,
        depot.builtAtTick,
        tick,
        DEPOT_BOOK_VALUE_RATE,
        ASSET_DESIGN_LIFE_YEARS,
      ) * DEMOLISH_REFUND_RATE,
    );

  const depotAttached = (depot: Depot): boolean =>
    state.segments.some((seg) => seg.fromNodeId === depot.nodeId || seg.toNodeId === depot.nodeId);

  return (
    <aside
      className="nt-side-panel nt-station-panel"
      aria-label={STR.stationMgmtTitle}
      data-testid="station-management"
      onWheel={(event) => event.stopPropagation()}
      onTouchMove={(event) => event.stopPropagation()}
    >
      <header className="nt-side-panel__header">
        <h2 className="nt-side-panel__title">{STR.stationMgmtTitle}</h2>
        <button type="button" className="nt-side-panel__close" aria-label={STR.stationMgmtClose} onClick={onClose}>
          ×
        </button>
      </header>

      <section className="nt-side-panel__section">
        <div className="nt-section__row">
          <h3 className="nt-section__title">{STR.stationMgmtStations}</h3>
          <span className="nt-badge nt-badge--muted">{state.stations.length}</span>
        </div>
        {state.stations.length === 0 ? (
          <p className="nt-field__hint">{STR.stationMgmtEmptyStations}</p>
        ) : (
          <ul className="nt-entity-list">
            {state.stations.map((station) => {
              const busy = station.upgradingProjectId !== null;
              const sellBlocked =
                station.status !== 'active' || busy || station.connectedTrackCount > 0;
              const renovateCost = Math.round(station.buildCost * STATION_RENOVATE_COST_RATE);
              const connectedDepot = stationConnectedToDepot[station.id] === true;
              const stats = stationStats[station.id];
              const editing = renameId === station.id;
              return (
                <li key={station.id} className="nt-entity-card" data-testid={`station-card-${station.id}`}>
                  <div className="nt-entity-card__head">
                    <strong>{station.name}</strong>
                    <span
                      className={`nt-badge${station.status === 'active' ? '' : ' nt-badge--warning'}`}
                    >
                      {stationStatusLabel(station.status)}
                    </span>
                  </div>
                  <p className="nt-entity-card__meta">
                    {station.mode === 'KAJJ' ? STR.stationModeKajj : STR.stationModeKrl} ·{' '}
                    {STR.stationMgmtPlatforms}: {station.platformTracks} / {MAX_STATION_TRACKS}{' '}
                    {STR.stationMgmtPlatformTracksOf} · {STR.stationMgmtSidings}: {station.sidingTracks}
                  </p>
                  <p className="nt-entity-card__meta">
                    {STR.stationMgmtCondition}: {formatNumber(station.condition, 1)}% · {STR.stationMgmtComfort}:{' '}
                    {station.comfort} · {STR.stationMgmtConnectedTracks}: {station.connectedTrackCount}
                  </p>
                  <p className="nt-entity-card__meta">
                    {STR.stationMgmtThrough}: {station.hasThroughTrack ? STR.stationMgmtYes : STR.stationMgmtNo} ·{' '}
                    {STR.stationMgmtCapacity}: {formatNumber(stats?.capacityPerHour ?? 0)} pnp/jam ·{' '}
                    {STR.stationMgmtQueue}: {formatNumber(stats?.queueCapacity ?? 0)}
                  </p>
                  <p className="nt-entity-card__meta">
                    {STR.stationMgmtThroughput}: {formatNumber(stats?.throughputPerHour ?? 0)} ·{' '}
                    {STR.stationMgmtDwell}: {formatNumber(stats?.dwellSec ?? 0)} dtk
                  </p>

                  {editing ? (
                    <div className="nt-rename-row">
                      <input
                        className="nt-input"
                        type="text"
                        maxLength={32}
                        value={renameValue}
                        placeholder={STR.stationMgmtRenamePlaceholder}
                        onChange={(event) => setRenameValue(event.currentTarget.value)}
                        data-testid={`station-rename-input-${station.id}`}
                      />
                      <Button
                        variant="primary"
                        disabled={renameValue.trim().length === 0}
                        onClick={() => {
                          onRenameStation(station.id, renameValue);
                          setRenameId(null);
                        }}
                      >
                        {STR.stationMgmtRenameSave}
                      </Button>
                      <Button variant="ghost" onClick={() => setRenameId(null)}>
                        {STR.commonCancel}
                      </Button>
                    </div>
                  ) : (
                    <div className="nt-entity-card__actions">
                      <Button
                        variant="ghost"
                        onClick={() => {
                          setRenameId(station.id);
                          setRenameValue(station.name);
                        }}
                        data-testid={`station-rename-${station.id}`}
                      >
                        {STR.stationMgmtRename}
                      </Button>
                    </div>
                  )}
                  <p className="nt-entity-card__meta">
                    {STR.stationMgmtConnectedDepot}:{' '}
                    <strong>{connectedDepot ? STR.stationMgmtYes : STR.stationMgmtNo}</strong>
                    {station.atClosureRisk ? (
                      <span className="nt-badge nt-badge--danger">{STR.hudWarnings}</span>
                    ) : null}
                  </p>

                  <label className="nt-field nt-field--compact">
                    <span className="nt-field__label">{STR.stationMgmtPolicy}</span>
                    <select
                      className="nt-input"
                      value={station.platformPolicy}
                      onChange={(event) =>
                        onSetPolicy(station.id, event.currentTarget.value as StationPlatformPolicy)
                      }
                    >
                      {POLICIES.map((policy) => {
                        const preferred = policy === 'auto' ? 0 : Number(policy.slice('prefer-'.length));
                        const unavailable = preferred > station.platformTracks;
                        return (
                          <option key={policy} value={policy} disabled={unavailable}>
                            {policyLabel(policy)}
                          </option>
                        );
                      })}
                    </select>
                  </label>

                  <div className="nt-entity-card__actions">
                    <Button
                      variant="secondary"
                      disabled={station.status !== 'active' || busy}
                      onClick={() => onRenovateStation(station.id, renovateCost)}
                      title={`${STR.stationMgmtRenovateHint} ${formatRupiah(renovateCost)}`}
                    >
                      {STR.stationMgmtRenovate} ({formatRupiah(renovateCost)})
                    </Button>
                    <Button
                      variant="danger"
                      disabled={sellBlocked}
                      onClick={() =>
                        setConfirmTarget({
                          kind: 'station',
                          id: station.id,
                          name: station.name,
                          refund: stationSellRefund(station),
                        })
                      }
                    >
                      {STR.stationMgmtSell}
                    </Button>
                  </div>

                  <details className="nt-mgmt-upgrades">
                    <summary>{STR.stationMgmtUpgrades}</summary>
                    <ul className="nt-upgrade-list">
                      {STATION_UPGRADE_IDS.map((upgradeId) => {
                        const spec = STATION_UPGRADES[upgradeId];
                        const availability = upgradeAvailability(station, upgradeId);
                        if (upgradeId === 'addPlatform') {
                          const target = stationUpgradeTarget(station);
                          const delta = target - station.platformTracks;
                          const cost = stationUpgradePrice(upgradeId, difficulty, delta);
                          const days = stationUpgradeDays(upgradeId, delta);
                          const atMax = station.platformTracks >= MAX_STATION_TRACKS;
                          const options: number[] = [];
                          for (let t = station.platformTracks + 1; t <= MAX_STATION_TRACKS; t += 1) options.push(t);
                          return (
                            <li key={upgradeId} className="nt-upgrade-row" data-testid={`station-platform-upgrade-${station.id}`}>
                              <div className="nt-upgrade-row__info">
                                <strong>{spec.nama}</strong>
                                <span className="nt-field__hint">
                                  {station.platformTracks} / {MAX_STATION_TRACKS} {STR.stationMgmtPlatformTracksOf}
                                  {atMax ? ` (${STR.stationMgmtDepotMaxLabel})` : ''}
                                </span>
                                <span className="nt-field__hint">
                                  {STR.stationMgmtUpgradeCost}: {formatRupiah(cost)} · {STR.stationMgmtTimeLabel}:{' '}
                                  {formatEstimateDays(days, instant, pace)}
                                </span>
                              </div>
                              {atMax ? (
                                <Button variant="ghost" disabled>
                                  {STR.stationMgmtUpgradeMax}
                                </Button>
                              ) : (
                                <div className="nt-entity-card__actions">
                                  <label className="nt-field nt-field--compact">
                                    <span className="nt-field__label">{STR.stationMgmtStationUpgradeTarget}</span>
                                    <select
                                      className="nt-input"
                                      value={target}
                                      disabled={availability.disabled}
                                      onChange={(event) => {
                                        const nextTarget = Number(event.currentTarget.value);
                                        setStationTargets((prev) => ({
                                          ...prev,
                                          [station.id]: nextTarget,
                                        }));
                                      }}
                                      data-testid={`station-platform-target-${station.id}`}
                                    >
                                      {options.map((option) => (
                                        <option key={option} value={option}>
                                          {option} {STR.stationMgmtPlatformTracksOf}
                                        </option>
                                      ))}
                                    </select>
                                  </label>
                                  <Button
                                    variant="ghost"
                                    disabled={availability.disabled}
                                    title={availability.reason ?? undefined}
                                    onClick={() => {
                                      if (availability.disabled) return;
                                      onUpgradeStation(station.id, upgradeId, cost, target);
                                    }}
                                    data-testid={`station-platform-upgrade-btn-${station.id}`}
                                  >
                                    {availability.reason ?? `${STR.stationMgmtUpgrade} (+${delta})`}
                                  </Button>
                                </div>
                              )}
                            </li>
                          );
                        }
                        const cost = stationUpgradePrice(upgradeId, difficulty);
                        const days = stationUpgradeDays(upgradeId);
                        return (
                          <li key={upgradeId} className="nt-upgrade-row">
                            <div className="nt-upgrade-row__info">
                              <strong>{spec.nama}</strong>
                              <span className="nt-field__hint">{spec.description}</span>
                              <span className="nt-field__hint">
                                {STR.stationMgmtUpgradeCost}: {formatRupiah(cost)} · {STR.stationMgmtTimeLabel}:{' '}
                                {formatEstimateDays(days, instant, pace)}
                              </span>
                            </div>
                            <Button
                              variant="ghost"
                              disabled={availability.disabled}
                              title={availability.reason ?? undefined}
                              onClick={() => onUpgradeStation(station.id, upgradeId, cost)}
                            >
                              {availability.reason ?? STR.stationMgmtUpgrade}
                            </Button>
                          </li>
                        );
                      })}
                    </ul>
                  </details>
                </li>
              );
            })}
          </ul>
        )}
      </section>

      <section className="nt-side-panel__section">
        <div className="nt-section__row">
          <h3 className="nt-section__title">{STR.stationMgmtDepots}</h3>
          <span className="nt-badge nt-badge--muted">{state.depots.length}</span>
        </div>
        <p className="nt-field__hint">
          {STR.stationMgmtDepotTotalSlots}: {totalDepotSlots}
        </p>
        {state.depots.length === 0 ? (
          <p className="nt-field__hint">{STR.stationMgmtEmptyDepots}</p>
        ) : (
          <ul className="nt-entity-list">
            {state.depots.map((depot) => {
              const busy = depot.upgradingProjectId !== null;
              const sellBlocked = depot.status !== 'active' || busy || depotAttached(depot);
              const atMax = depot.slots >= MAX_DEPOT_TRACKS;
              const upgradeBlocked = depot.status !== 'active' || busy || atMax;
              const blockedReason =
                depot.status === 'constructing'
                  ? STR.stationMgmtDepotUpgradeConstructing
                  : busy
                    ? STR.stationMgmtDepotUpgradeBusy
                    : undefined;
              const target = depotUpgradeTarget(depot);
              const delta = target - depot.slots;
              const targetCost = depotUpgradePrice(delta, difficulty);
              const targetDays = depotUpgradeDays(delta);
              const targetOptions: number[] = [];
              for (let t = depot.slots + 1; t <= MAX_DEPOT_TRACKS; t += 1) targetOptions.push(t);
              const quickDeltas = [2, 4, 6].filter((d) => depot.slots + d <= MAX_DEPOT_TRACKS);
              return (
                <li key={depot.id} className="nt-entity-card" data-testid={`depot-card-${depot.id}`}>
                  <div className="nt-entity-card__head">
                    <strong>{depot.name}</strong>
                    <span className={`nt-badge${depot.status === 'active' ? '' : ' nt-badge--warning'}`}>
                      {stationStatusLabel(depot.status)}
                    </span>
                  </div>
                  <p className="nt-entity-card__meta">
                    {depot.kind === 'large' ? STR.stationMgmtDepotKindLarge : STR.stationMgmtDepotKindSmall} ·{' '}
                    {STR.stationMgmtDepotSlots}: {depot.slots} / {MAX_DEPOT_TRACKS} {STR.stationMgmtDepotTracksOf}
                    {atMax ? ` (${STR.stationMgmtDepotMaxLabel})` : ''}
                  </p>
                  {!atMax ? (
                    <div className="nt-depot-upgrade" data-testid={`depot-upgrade-${depot.id}`}>
                      <span className="nt-field__label">{STR.stationMgmtDepotUpgradeTitle}</span>
                      <div className="nt-choice-row">
                        {quickDeltas.map((d) => (
                          <Button
                            key={d}
                            variant="ghost"
                            disabled={upgradeBlocked}
                            title={blockedReason}
                            onClick={() =>
                              setDepotTargets((prev) => ({
                                ...prev,
                                [depot.id]: Math.min(MAX_DEPOT_TRACKS, depot.slots + d),
                              }))
                            }
                            data-testid={`depot-upgrade-add-${depot.id}-${d}`}
                          >
                            +{d} {STR.stationMgmtDepotTracksOf}
                          </Button>
                        ))}
                        <Button
                          variant="ghost"
                          disabled={upgradeBlocked}
                          title={blockedReason}
                          onClick={() =>
                            setDepotTargets((prev) => ({ ...prev, [depot.id]: MAX_DEPOT_TRACKS }))
                          }
                          data-testid={`depot-upgrade-max-${depot.id}`}
                        >
                          {STR.stationMgmtDepotUpgradeToMax}
                        </Button>
                      </div>
                      <label className="nt-field nt-field--compact">
                        <span className="nt-field__label">{STR.stationMgmtDepotUpgradeTarget}</span>
                        <select
                          className="nt-input"
                          value={target}
                          disabled={upgradeBlocked}
                          onChange={(event) => {
                            const nextTarget = Number(event.currentTarget.value);
                            setDepotTargets((prev) => ({ ...prev, [depot.id]: nextTarget }));
                          }}
                          data-testid={`depot-upgrade-target-${depot.id}`}
                        >
                          {targetOptions.map((option) => (
                            <option key={option} value={option}>
                              {option} {STR.stationMgmtDepotTracksOf}
                            </option>
                          ))}
                        </select>
                      </label>
                      <p className="nt-field__hint">
                        {STR.stationMgmtUpgradeCost}: {formatRupiah(targetCost)} · {STR.stationMgmtTimeLabel}:{' '}
                        {formatEstimateDays(targetDays, instant, pace)}
                      </p>
                      <Button
                        variant="secondary"
                        disabled={upgradeBlocked}
                        title={blockedReason}
                        onClick={() => {
                          if (upgradeBlocked) return;
                          onUpgradeDepot(depot.id, targetCost, target);
                        }}
                        data-testid={`depot-upgrade-btn-${depot.id}`}
                      >
                        {blockedReason ??
                          `${STR.stationMgmtUpgrade} (+${delta} → ${target} ${STR.stationMgmtDepotTracksOf})`}
                      </Button>
                    </div>
                  ) : null}
                  {atMax ? <p className="nt-field__hint">{STR.stationMgmtDepotMaxLabel}</p> : null}
                  <div className="nt-entity-card__actions">
                    <Button
                      variant="danger"
                      disabled={sellBlocked}
                      onClick={() =>
                        setConfirmTarget({
                          kind: 'depot',
                          id: depot.id,
                          name: depot.name,
                          refund: depotSellRefund(depot),
                        })
                      }
                    >
                      {STR.stationMgmtSellDepot}
                    </Button>
                  </div>
                </li>
              );
            })}
          </ul>
        )}
      </section>

      {confirmTarget ? (
        <ConfirmDialog
          title={confirmTarget.kind === 'station' ? STR.stationMgmtSellTitle : STR.stationMgmtSellDepotTitle}
          body={`${confirmTarget.kind === 'station' ? STR.stationMgmtSellBody : STR.stationMgmtSellDepotBody} ${confirmTarget.name} · ${STR.stationMgmtRefund}: ${formatRupiah(confirmTarget.refund)}.`}
          confirmLabel={confirmTarget.kind === 'station' ? STR.stationMgmtSell : STR.stationMgmtSellDepot}
          cancelLabel={STR.commonCancel}
          danger
          onConfirm={() => {
            if (confirmTarget.kind === 'station') onSellStation(confirmTarget.id);
            else onSellDepot(confirmTarget.id);
            setConfirmTarget(null);
          }}
          onCancel={() => setConfirmTarget(null)}
        />
      ) : null}
    </aside>
  );
}
