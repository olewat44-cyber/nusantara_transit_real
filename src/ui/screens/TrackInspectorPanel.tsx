/**
 * TrackInspectorPanel.tsx — Panel inspeksi segmen rel (dibuka dengan mengklik rel di peta).
 *
 * Menampilkan spesifikasi & mode blok, status LAA/gardu/powerOut + sensor (dengan aksi cepat),
 * daftar kereta yang mengisi blok / memesan rute / memegang token / mengantre, ringkasan aspek
 * sinyal, tombol Upgrade ke Jalur Ganda (estimasi = kalkulator murni yang sama dengan engine),
 * Buka di PPKA, Fokus di Peta, dan Bongkar Segmen.
 *
 * Semua data berasal dari `TrackInspectorData` (engine/inspector.ts) + snapshot state nyata.
 */

import { useState } from 'react';
import { GARDU_POWER_RADIUS_M, projectPaceOf } from '../../engine/balance';
import type { Difficulty } from '../../engine/balance';
import type {
  BlockMode,
  GameState,
  Segment,
  SpatialSensorKind,
  TrackInspectorData,
  TrackTrafficItem,
  TrackTrafficRole,
} from '../../engine/types';
import { Button } from '../components/Button';
import { ConfirmDialog } from '../components/ConfirmDialog';
import {
  autoGarduPlacementTextUi,
  autoGarduPreviewTextUi,
  computeInstallLaaQuoteUi,
  electrificationRemovalCostUi,
  estimateLaaUi,
  garduBuildCostUi,
  garduBuildTicksUi,
  segmentMidpointCoordUi,
  sensorBuildCostUi,
  sensorBuildTicksUi,
} from '../electrificationUi';
import { formatNumber, formatRemainingDuration, formatRupiah } from '../format';
import { formatEstimateDays, formatEstimateTicks, sensorKindLabel, structureLabel } from '../phase2Labels';
import { STR } from '../strings.id';
import { estimateUpgradeTrackUi } from './ContextPanel';

export interface TrackGarduPlacementUi {
  readonly segmentId?: string | null;
  readonly alongM?: number;
}

export interface TrackInspectorPanelProps {
  readonly state: GameState;
  readonly data: TrackInspectorData;
  readonly onClose: () => void;
  readonly onFocus: (segmentId: string) => void;
  readonly onOpenPpka: (segmentId: string) => void;
  readonly onUpgradeTrack: (segmentId: string, closeTrack: boolean, expectedCost: number) => void;
  readonly onUpgradeTrackCorridor?: (
    segmentId: string,
    closeTrack: boolean,
    expectedCost: number,
  ) => void;
  readonly onDemolishTrack: (segmentId: string) => void;
  readonly onBuildLaa: (segmentId: string, expectedCost: number, autoPlaceGardu?: boolean) => void;
  readonly onRemoveLaa: (segmentId: string) => void;
  readonly onBuildSensor: (segmentId: string, kind: SpatialSensorKind, expectedCost: number) => void;
  readonly onRemoveSensor: (sensorId: string) => void;
  readonly onBuildGardu?: (coord: { readonly lng: number; readonly lat: number }, placement: TrackGarduPlacementUi, expectedCost: number) => void;
  readonly onSpawnProbe?: (segmentId: string, propulsion: 'electric' | 'diesel') => void;
  readonly onClearProbes?: () => void;
  readonly onTriggerPowerOut?: (segmentId: string) => void;
  readonly onClearPowerOut?: (segmentId: string) => void;
  readonly debugMode?: boolean;
}

/** Label mode blok yang ditampilkan di panel (Bahasa Indonesia). */
export function trackInspectorBlockModeLabel(mode: BlockMode | null): string {
  if (mode === 'auto-block-350') return STR.trackInspectorModeAuto;
  if (mode === 'single-track-token') return STR.trackInspectorModeToken;
  return STR.trackInspectorModeConventional;
}

/** Label peran kereta di segmen. */
export function trackInspectorRoleLabel(role: TrackTrafficRole): string {
  if (role === 'occupied') return STR.trackInspectorRoleOccupied;
  if (role === 'reserved') return STR.trackInspectorRoleReserved;
  if (role === 'token-owner') return STR.trackInspectorRoleTokenOwner;
  return STR.trackInspectorRoleQueued;
}

export type TrackInspectorLaaBadge = 'none' | 'power-out' | 'installing' | 'powered' | 'unpowered';

/** Badge status LAA yang ditampilkan (urutan prioritas: powerOut → konstruksi → berdaya → belum terhubung). */
export function trackInspectorLaaBadge(data: TrackInspectorData): TrackInspectorLaaBadge {
  if (data.laa.status === 'none') return 'none';
  if (data.laa.status === 'constructing') return 'installing';
  if (data.powerOut.active) return 'power-out';
  return data.laa.powered ? 'powered' : 'unpowered';
}

/** Rincian estimasi upgrade single→double (termasuk penyesuaian LAA +25%) — cermin engine. */
export function trackInspectorUpgradeBreakdown(
  segment: Pick<Segment, 'terrainMix' | 'structure' | 'electrified' | 'lengthM'>,
  difficulty: Difficulty,
  closeTrack: boolean,
): { readonly baseCost: number; readonly laaAdjustment: number; readonly totalCost: number; readonly days: number } {
  const full = estimateUpgradeTrackUi(segment, difficulty, closeTrack);
  const withoutLaa = estimateUpgradeTrackUi({ ...segment, electrified: false }, difficulty, closeTrack);
  const laaAdjustment = segment.electrified ? Math.max(0, full.cost - withoutLaa.cost) : 0;
  return {
    baseCost: withoutLaa.cost,
    laaAdjustment,
    totalCost: full.cost,
    days: full.days,
  };
}

function endpointLabel(kind: string | null): string {
  if (kind === 'station') return STR.trackInspectorEndpointStation;
  if (kind === 'depot') return STR.trackInspectorEndpointDepot;
  if (kind === 'junction') return STR.trackInspectorEndpointJunction;
  if (kind === 'buffer') return STR.trackInspectorEndpointBuffer;
  return STR.trackInspectorEndpointUnknown;
}

function endpointText(endpoint: TrackInspectorData['endpoints']['from']): string {
  if (!endpoint) return '-';
  const kindText = endpointLabel(endpoint.kind);
  return endpoint.name ? `${endpoint.name} (${kindText})` : `${kindText} · ${endpoint.nodeId}`;
}

function trainTypeLabel(item: TrackTrafficItem): string {
  return item.trainClass === 'KAJJ' ? STR.trackInspectorTrainClassKajj : STR.trackInspectorTrainClassKrl;
}

function directionLabel(item: TrackTrafficItem): string {
  return item.direction === 'forward' ? STR.trackInspectorDirectionForward : STR.trackInspectorDirectionBackward;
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

type ConfirmKind = 'upgrade' | 'upgrade-corridor' | 'demolish' | 'remove-laa' | 'remove-sensor';

interface ConfirmState {
  readonly kind: ConfirmKind;
  readonly expectedCost?: number;
  readonly closeTrack?: boolean;
  readonly sensorId?: string;
}

export function TrackInspectorPanel({
  state,
  data,
  onClose,
  onFocus,
  onOpenPpka,
  onUpgradeTrack,
  onUpgradeTrackCorridor,
  onDemolishTrack,
  onBuildLaa,
  onRemoveLaa,
  onBuildSensor,
  onRemoveSensor,
  onBuildGardu,
  onSpawnProbe,
  onClearProbes,
  onTriggerPowerOut,
  onClearPowerOut,
  debugMode = false,
}: TrackInspectorPanelProps): React.JSX.Element {
  const [confirm, setConfirm] = useState<ConfirmState | null>(null);
  const [closeTrackOption, setCloseTrackOption] = useState(false);
  const [autoPlaceGardu, setAutoPlaceGardu] = useState(true);

  const segment = state.segments.find((candidate) => candidate.id === data.segmentId) ?? null;
  const difficulty = state.meta.difficulty;
  const instant = state.sandbox.instantConstruction;
  const pace = projectPaceOf(state);

  if (!segment) {
    return (
      <section className="nt-hud-card nt-track-inspector" aria-label={STR.trackInspectorAria} data-testid="track-inspector-panel">
        <h2 className="nt-hud-card__title">{STR.trackInspectorTitle}</h2>
        <p className="nt-field__hint is-error">{STR.trackInspectorMissing}</p>
      </section>
    );
  }

  const upgrading = data.upgradeProject !== null;
  const constructingProject =
    state.constructionProjects.find(
      (project) =>
        project.id === segment.constructionProjectId &&
        (project.status === 'queued' || project.status === 'active'),
    ) ?? null;
  const isConstructing = segment.status === 'constructing';
  const statusText = upgrading
    ? STR.trackInspectorUpgrading
    : isConstructing
      ? STR.trackInspectorStatusConstructing
      : STR.trackInspectorStatusActive;
  const statusBadgeClass = `nt-badge${upgrading || isConstructing ? ' nt-badge--warning' : ''}`;
  const statusProgress =
    data.upgradeProject?.progress ?? (constructingProject ? 1 - constructingProject.remainingTicks / Math.max(1, constructingProject.totalTicks) : null);
  const statusRemainingTicks = data.upgradeProject?.remainingTicks ?? constructingProject?.remainingTicks ?? null;

  // ── LAA / sensor / estimasi ──
  const laaBadge = trackInspectorLaaBadge(data);
  const laaEstimate = estimateLaaUi(segment, difficulty, instant, pace);
  const laaQuote = computeInstallLaaQuoteUi(state, segment.id, { autoPlaceGardu });
  const autoGarduPreview = autoGarduPreviewTextUi(laaQuote);
  const autoGarduPlacement = autoGarduPlacementTextUi(laaQuote);
  const laaRemovalCost = electrificationRemovalCostUi(data.laa.buildCost || laaEstimate.cost);
  const sensorCost = sensorBuildCostUi(difficulty);
  const sensorTicks = sensorBuildTicksUi(difficulty, instant, pace);
  const sensorRemovalCost = electrificationRemovalCostUi(data.sensor.buildCost || sensorCost);
  const garduCost = garduBuildCostUi(difficulty);
  const garduTicks = garduBuildTicksUi(difficulty, instant, pace);
  const garduDaysText = formatEstimateTicks(garduTicks, instant);
  const laaBlocked = data.laaProject !== null || data.laa.status !== 'none';
  const sensorBlocked = data.sensorProject !== null || data.sensor.status !== 'none';

  // ── Upgrade single → double ──
  const closeAllowed = data.closeUpgradeAllowed;
  const effectiveClose = closeTrackOption && closeAllowed;
  const upgrade = trackInspectorUpgradeBreakdown(segment, difficulty, effectiveClose);
  const canUpgrade = segment.tracks === 1 && segment.status === 'active' && !upgrading;
  const upgradeBlockedConstructing = segment.tracks === 1 && segment.status !== 'active';
  // ── Koridor (melewati gardu inline) ──
  const corridor = data.corridor ?? null;
  const corridorMulti = corridor !== null && corridor.segmentCount > 1;
  const corridorUpgradeable = corridorMulti && corridor.singleCount > 0;
  const corridorLengthKm = corridor ? corridor.totalUpgradeLengthM / 1000 : 0;

  const sandboxDebug = state.meta.mode === 'Sandbox' || debugMode;

  return (
    <section
      className="nt-hud-card nt-track-inspector"
      aria-label={STR.trackInspectorAria}
      data-testid="track-inspector-panel"
      onWheel={(event) => event.stopPropagation()}
      onTouchMove={(event) => event.stopPropagation()}
    >
      <header className="nt-track-inspector__head">
        <div>
          <h2 className="nt-hud-card__title">
            {corridorMulti && corridor
              ? `${STR.trackInspectorCorridorSummaryPrefix} ${corridor.label}`
              : STR.trackInspectorTitle}
          </h2>
          <p className="nt-hud-card__line" data-testid="track-inspector-subtitle">
            {corridorMulti && corridor ? (
              <>
                <strong>
                  {STR.trackInspectorCorridorSubtitleClicked}: #{segment.id}
                </strong>{' '}
                · {corridor.segmentCount} {STR.trackInspectorCorridorSegmenUnit} ·{' '}
                {corridor.inlineGarduCount} {STR.trackInspectorCorridorGarduUnit} ·{' '}
                {STR.trackInspectorCorridorTotalLabel} {formatNumber(corridor.totalLengthM / 1000, 1)} km
              </>
            ) : (
              <strong>
                {STR.trackInspectorSegment} #{segment.id}
              </strong>
            )}
          </p>
        </div>
        <button
          type="button"
          className="nt-side-panel__close"
          aria-label={STR.trackInspectorClose}
          title={STR.trackInspectorClose}
          onClick={onClose}
          data-testid="track-inspector-close"
        >
          ×
        </button>
      </header>

      <div className="nt-track-inspector__body" data-testid="track-inspector-body">
      <div className="nt-entity-card__actions">
        <Button variant="ghost" onClick={() => onFocus(segment.id)} data-testid="track-inspector-focus">
          {STR.trackInspectorFocus}
        </Button>
        <Button variant="ghost" onClick={() => onOpenPpka(segment.id)} data-testid="track-inspector-open-ppka">
          {STR.trackInspectorOpenPpka}
        </Button>
      </div>

      {corridorMulti && corridor ? (
        <section className="nt-track-inspector__section" data-testid="track-inspector-corridor">
          <h3 className="nt-context-subtitle">{STR.trackInspectorCorridorSection}</h3>
          <p className="nt-hud-card__line" data-testid="track-inspector-corridor-summary">
            {STR.trackInspectorCorridorSummaryPrefix}: {corridor.label} ({corridor.segmentCount}{' '}
            {STR.trackInspectorCorridorSegmenUnit} · {corridor.inlineGarduCount}{' '}
            {STR.trackInspectorCorridorGarduUnit} · {STR.trackInspectorCorridorTotalLabel}{' '}
            {formatNumber(corridor.totalLengthM / 1000, 1)} km)
          </p>
          <p className="nt-field__hint" data-testid="track-inspector-corridor-counts">
            {corridor.singleCount > 0 && corridor.doubleCount > 0
              ? `${corridor.singleCount} ${STR.trackInspectorCorridorSingleRemaining} · ${corridor.doubleCount} ${STR.trackInspectorCorridorDoubleRemaining}`
              : `${corridor.singleCount} ${STR.trackInspectorCorridorSingleLabel} · ${corridor.doubleCount} ${STR.trackInspectorCorridorDoubleLabel}`}
            {corridor.upgradingCount > 0
              ? ` · ${corridor.upgradingCount} ${STR.trackInspectorCorridorUpgradingLabel}`
              : ''}
          </p>
        </section>
      ) : null}

      {/* ── 4. Upgrade ke jalur ganda & bongkar ── */}
      <section className="nt-track-inspector__section" data-testid="track-inspector-upgrade">
        <h3 className="nt-context-subtitle">{STR.trackInspectorSectionUpgrade}</h3>
        {corridorMulti && corridor && corridorUpgradeable ? (
          <div data-testid="track-inspector-corridor-upgrade">
            <p className="nt-field__label" data-testid="track-inspector-corridor-upgrade-scope">
              {STR.trackInspectorUpgradeScopeCorridor} ({corridor.singleCount}{' '}
              {STR.trackInspectorCorridorSegmenUnit} · {formatNumber(corridorLengthKm, 1)} km)
            </p>
            <dl className="nt-kv" data-testid="track-inspector-corridor-estimate">
              <dt>{STR.trackInspectorUpgradeBase}</dt>
              <dd>{formatRupiah(corridor.upgradeBaseCost)}</dd>
              {corridor.upgradeLaaAdjustment > 0 ? (
                <>
                  <dt>{STR.trackInspectorUpgradeLaaAdj}</dt>
                  <dd data-testid="track-inspector-corridor-laa-adjustment">
                    {formatRupiah(corridor.upgradeLaaAdjustment)}
                  </dd>
                </>
              ) : null}
              <dt>{STR.trackInspectorUpgradeTotal}</dt>
              <dd>
                <strong data-testid="track-inspector-corridor-total">{formatRupiah(corridor.upgradeTotalCost)}</strong>
              </dd>
              <dt>{STR.trackInspectorUpgradeTime}</dt>
              <dd>{formatEstimateDays(corridor.upgradeDaysOpen, instant, pace)}</dd>
            </dl>
            <Button
              variant="primary"
              block
              disabled={upgrading}
              onClick={() =>
                setConfirm({
                  kind: 'upgrade-corridor',
                  expectedCost: corridor.upgradeTotalCost,
                  closeTrack: false,
                })
              }
              data-testid="track-inspector-upgrade-corridor-btn"
            >
              {STR.trackInspectorUpgradeCorridorBtn} ({corridor.singleCount}{' '}
              {STR.trackInspectorCorridorSegmenUnit} · {formatNumber(corridorLengthKm, 1)} km ·{' '}
              {formatRupiah(corridor.upgradeTotalCost)})
            </Button>
          </div>
        ) : corridorMulti && corridor && corridor.upgradingCount > 0 ? (
          <p className="nt-field__hint nt-text--warning" data-testid="track-inspector-corridor-upgrading">
            {corridor.upgradingCount} {STR.trackInspectorCorridorSegmenUnit}{' '}
            {STR.trackInspectorCorridorUpgradingLabel}
          </p>
        ) : corridorMulti ? (
          <p className="nt-hud-card__line">
            <span className="nt-badge nt-badge--ok" data-testid="track-inspector-corridor-all-double">
              {STR.trackInspectorCorridorAllDouble}
            </span>
          </p>
        ) : null}

        {corridorMulti && corridorUpgradeable && segment.tracks === 2 ? (
          <p className="nt-field__hint" data-testid="track-inspector-corridor-remaining-hint">
            {STR.trackInspectorCorridorRemainingHint}
          </p>
        ) : null}

        {segment.tracks === 2 ? (
          <p className="nt-hud-card__line">
            <span className="nt-badge nt-badge--ok" data-testid="track-inspector-already-double">
              {STR.trackInspectorAlreadyDouble}
            </span>
          </p>
        ) : upgrading && data.upgradeProject ? (
          <div data-testid="track-inspector-upgrade-progress">
            <p className="nt-field__hint nt-text--warning">
              {STR.trackInspectorUpgradeRunning} ({Math.round(data.upgradeProject.progress * 100)}% ·{' '}
              {STR.trackInspectorRemaining} {formatRemainingDuration(data.upgradeProject.remainingTicks)})
            </p>
            <ProgressBar value={data.upgradeProject.progress} label={STR.trackInspectorUpgradeRunning} />
          </div>
        ) : (
          <>
            {corridorMulti ? (
              <p className="nt-field__label" data-testid="track-inspector-single-upgrade-scope">
                {STR.trackInspectorUpgradeScopeSingle} ({formatNumber(segment.lengthM / 1000, 1)} km)
              </p>
            ) : null}
            <dl className="nt-kv" data-testid="track-inspector-upgrade-estimate">
              <dt>{STR.trackInspectorUpgradeBase}</dt>
              <dd>{formatRupiah(upgrade.baseCost)}</dd>
              {upgrade.laaAdjustment > 0 ? (
                <>
                  <dt>{STR.trackInspectorUpgradeLaaAdj}</dt>
                  <dd data-testid="track-inspector-laa-adjustment">{formatRupiah(upgrade.laaAdjustment)}</dd>
                </>
              ) : null}
              <dt>{STR.trackInspectorUpgradeTotal}</dt>
              <dd>
                <strong>{formatRupiah(upgrade.totalCost)}</strong>
              </dd>
              <dt>{STR.trackInspectorUpgradeTime}</dt>
              <dd>{formatEstimateDays(upgrade.days, instant, pace)}</dd>
            </dl>
            {canUpgrade ? (
              <>
                <label
                  className="nt-checkbox-row"
                  title={closeAllowed ? undefined : STR.contextUpgradeCloseUnavailable}
                >
                  <input
                    type="checkbox"
                    checked={effectiveClose}
                    disabled={!closeAllowed}
                    onChange={(event) => setCloseTrackOption(event.currentTarget.checked)}
                    data-testid="track-inspector-close-checkbox"
                  />
                  <span>{STR.contextUpgradeCloseOption}</span>
                </label>
                {!closeAllowed ? (
                  <p className="nt-field__hint nt-text--muted">{STR.contextUpgradeCloseUnavailable}</p>
                ) : null}
                <Button
                  variant={corridorMulti ? 'ghost' : 'primary'}
                  block
                  onClick={() =>
                    setConfirm({
                      kind: 'upgrade',
                      expectedCost: upgrade.totalCost,
                      closeTrack: effectiveClose,
                    })
                  }
                  data-testid={corridorMulti ? 'track-inspector-upgrade-single-btn' : 'track-inspector-upgrade-btn'}
                >
                  {corridorMulti ? STR.trackInspectorUpgradeSingleOnlyBtn : STR.trackInspectorUpgradeButton} ·{' '}
                  {formatNumber(segment.lengthM / 1000, 1)} km · {formatRupiah(upgrade.totalCost)} ·{' '}
                  {formatEstimateDays(upgrade.days, instant, pace)}
                </Button>
              </>
            ) : (
              <>
                <Button variant="secondary" block disabled data-testid="track-inspector-upgrade-btn">
                  {STR.trackInspectorUpgradeButton}
                </Button>
                {upgradeBlockedConstructing ? (
                  <p className="nt-field__hint nt-text--warning" data-testid="track-inspector-upgrade-blocked">
                    {STR.trackInspectorUpgradeNeedActive}
                  </p>
                ) : null}
              </>
            )}
          </>
        )}

        <div className="nt-context-actions">
          <Button
            variant="danger"
            disabled={segment.status !== 'active' || upgrading}
            onClick={() => setConfirm({ kind: 'demolish' })}
            data-testid="track-inspector-demolish-btn"
          >
            {STR.trackInspectorDemolish}
          </Button>
        </div>
      </section>


      {/* ── 1. Spesifikasi & status jalur ── */}
      <section className="nt-track-inspector__section" data-testid="track-inspector-spec">
        <h3 className="nt-context-subtitle">{STR.trackInspectorSectionSpec}</h3>
        <dl className="nt-kv">
          <dt>{STR.trackInspectorStatus}</dt>
          <dd>
            <span className={statusBadgeClass} data-testid="track-inspector-status">
              {statusText}
            </span>
          </dd>
          {statusProgress !== null ? (
            <>
              <dt>{STR.trackInspectorProgress}</dt>
              <dd>
                <ProgressBar value={statusProgress} label={STR.trackInspectorProgress} />
                <span className="nt-field__hint">
                  {Math.round(statusProgress * 100)}%
                  {statusRemainingTicks !== null
                    ? ` · ${STR.trackInspectorRemaining} ${formatRemainingDuration(statusRemainingTicks)}`
                    : ''}
                </span>
              </dd>
            </>
          ) : null}
          <dt>{STR.trackInspectorTrackType}</dt>
          <dd>{segment.tracks === 2 ? STR.trackInspectorTracksDouble : STR.trackInspectorTracksSingle}</dd>
          <dt>{STR.trackInspectorStructure}</dt>
          <dd>{structureLabel(segment.structure)}</dd>
          <dt>{STR.trackInspectorLength}</dt>
          <dd>
            {formatNumber(segment.lengthM, 0)} m
            {segment.lengthM >= 1000 ? ` (${formatNumber(segment.lengthM / 1000, 2)} km)` : ''}
          </dd>
          <dt>{STR.trackInspectorSpeed}</dt>
          <dd>{formatNumber(segment.speedLimitKmh, 0)} km/j</dd>
          <dt>{STR.trackInspectorBlockMode}</dt>
          <dd data-testid="track-inspector-blockmode">{trackInspectorBlockModeLabel(data.blockMode)}</dd>
          <dt>{STR.trackInspectorEndpointA}</dt>
          <dd>{endpointText(data.endpoints.from)}</dd>
          <dt>{STR.trackInspectorEndpointB}</dt>
          <dd>{endpointText(data.endpoints.to)}</dd>
        </dl>
      </section>

      {/* ── 2. Elektrifikasi (LAA) & sensor ── */}
      <section className="nt-track-inspector__section" data-testid="track-inspector-elec">
        <h3 className="nt-context-subtitle">{STR.trackInspectorSectionElec}</h3>
        <p className="nt-hud-card__line">
          <span
            className={`nt-badge ${
              laaBadge === 'powered'
                ? 'nt-badge--ok'
                : laaBadge === 'power-out'
                  ? 'nt-badge--danger'
                  : laaBadge === 'unpowered' || laaBadge === 'installing'
                    ? 'nt-badge--warning'
                    : 'nt-badge--muted'
            }`}
            data-testid="track-inspector-laa-badge"
            data-laa={laaBadge}
          >
            {laaBadge === 'powered'
              ? STR.trackInspectorLaaPowered
              : laaBadge === 'power-out'
                ? STR.trackInspectorLaaPowerOut
                : laaBadge === 'installing'
                  ? STR.trackInspectorLaaInstalling
                  : laaBadge === 'unpowered'
                    ? STR.trackInspectorLaaUnpowered
                    : STR.trackInspectorLaaNone}
          </span>
        </p>
        {laaBadge === 'unpowered' ? (
          <p className="nt-field__hint nt-text--warning">
            {STR.trackInspectorLaaUnpoweredHint} ({formatNumber(GARDU_POWER_RADIUS_M / 1000, 0)} km).
          </p>
        ) : null}
        {laaBadge === 'powered' && data.laa.garduId ? (
          <p className="nt-field__hint">
            {STR.trackInspectorLaaGardu}: <strong>{data.laa.garduId}</strong>
            {typeof data.laa.distanceToGarduM === 'number'
              ? ` · ${STR.trackInspectorLaaDistance}: ${formatNumber(data.laa.distanceToGarduM / 1000, 2)} km`
              : ''}
          </p>
        ) : null}
        {data.powerOut.active && data.powerOut.remainingTicks !== null ? (
          <p className="nt-field__hint nt-text--danger" data-testid="track-inspector-powerout">
            {STR.trackInspectorLaaRemaining}: {formatRemainingDuration(data.powerOut.remainingTicks)}
          </p>
        ) : null}
        {laaBadge === 'installing' && data.laa.progress !== null ? (
          <div>
            <ProgressBar value={data.laa.progress} label={STR.trackInspectorLaaInstalling} />
            <p className="nt-field__hint">
              {Math.round(data.laa.progress * 100)}%
              {data.laa.remainingTicks !== null ? ` · ${STR.trackInspectorRemaining} ${formatRemainingDuration(data.laa.remainingTicks)}` : ''}
            </p>
          </div>
        ) : null}
        <p className="nt-hud-card__line">
          {STR.trackInspectorSensorLabel}:{' '}
          <strong data-testid="track-inspector-sensor-status">
            {data.sensor.status === 'active'
              ? `${STR.trackInspectorSensorInstalled}${data.sensor.name ? ` — ${data.sensor.name}` : ''}${
                  data.sensor.kind ? ` (${sensorKindLabel(data.sensor.kind)})` : ''
                }`
              : data.sensor.status === 'constructing'
                ? STR.trackInspectorSensorInstalling
                : STR.trackInspectorSensorNone}
          </strong>
        </p>
        {data.sensor.status === 'constructing' && data.sensor.progress !== null ? (
          <ProgressBar value={data.sensor.progress} label={STR.trackInspectorSensorInstalling} />
        ) : null}

        <div className="nt-context-actions" data-testid="track-inspector-elec-actions">
          {data.laa.status === 'active' ? (
            <Button
              variant="danger"
              onClick={() => setConfirm({ kind: 'remove-laa', expectedCost: laaRemovalCost })}
              data-testid="track-inspector-remove-laa"
            >
              {STR.trackInspectorRemoveLaa} ({formatRupiah(laaRemovalCost)})
            </Button>
          ) : data.laa.status === 'constructing' ? (
            <p className="nt-field__hint nt-text--warning">{STR.trackInspectorLaaInstalling}</p>
          ) : (
            <>
              <label className="nt-checkbox-row" title={STR.elecAutoGarduToggleHint}>
                <input
                  type="checkbox"
                  checked={autoPlaceGardu}
                  onChange={(event) => setAutoPlaceGardu(event.currentTarget.checked)}
                  data-testid="track-inspector-auto-gardu"
                />
                <span>{STR.elecAutoGarduToggle}</span>
              </label>
              {autoPlaceGardu && autoGarduPreview ? (
                <p className="nt-field__hint" data-testid="track-inspector-auto-gardu-preview">
                  {autoGarduPreview}
                </p>
              ) : null}
              {autoPlaceGardu && autoGarduPlacement && autoGarduPreview && !laaQuote.alreadyCovered ? (
                <p
                  className="nt-field__hint nt-text--muted"
                  data-testid="track-inspector-auto-gardu-placement"
                >
                  {autoGarduPlacement}
                </p>
              ) : null}
              <Button
                variant="secondary"
                disabled={laaBlocked || segment.status !== 'active' || upgrading}
                onClick={() => onBuildLaa(segment.id, laaQuote.totalCost, autoPlaceGardu)}
                data-testid="track-inspector-build-laa"
              >
                {STR.trackInspectorInstallLaa} · {formatRupiah(laaQuote.totalCost)} ·{' '}
                {formatEstimateDays(laaEstimate.days, instant, pace)}
              </Button>
            </>
          )}

          {data.sensor.status === 'active' && data.sensor.sensorId ? (
            <Button
              variant="danger"
              onClick={() =>
                setConfirm({
                  kind: 'remove-sensor',
                  expectedCost: sensorRemovalCost,
                  sensorId: data.sensor.sensorId ?? undefined,
                })
              }
              data-testid="track-inspector-remove-sensor"
            >
              {STR.trackInspectorRemoveSensor} ({formatRupiah(sensorRemovalCost)})
            </Button>
          ) : data.sensor.status === 'constructing' ? (
            <p className="nt-field__hint nt-text--warning">{STR.trackInspectorSensorInstalling}</p>
          ) : (
            <Button
              variant="secondary"
              disabled={sensorBlocked || segment.status !== 'active'}
              onClick={() => onBuildSensor(segment.id, 'floodAndLandslide', sensorCost)}
              data-testid="track-inspector-build-sensor"
            >
              {STR.trackInspectorInstallSensor} · {formatRupiah(sensorCost)} ·{' '}
              {formatEstimateTicks(sensorTicks, instant)}
            </Button>
          )}

          {onBuildGardu ? (
            <Button
              variant="ghost"
              disabled={segment.status !== 'active' || upgrading || segment.lengthM <= 2}
              onClick={() =>
                onBuildGardu(
                  segmentMidpointCoordUi(segment),
                  { segmentId: segment.id, alongM: segment.lengthM / 2 },
                  garduCost,
                )
              }
              data-testid="track-inspector-build-gardu"
            >
              {STR.contextBuildGarduMid} · {formatRupiah(garduCost)} · {garduDaysText}
            </Button>
          ) : null}

          {sandboxDebug ? (
            <div className="nt-context-probes">
              {data.powerOut.active ? (
                <Button
                  variant="ghost"
                  onClick={() => onClearPowerOut?.(segment.id)}
                  data-testid="track-inspector-clear-powerout"
                >
                  {STR.trackInspectorPowerOutClear}
                </Button>
              ) : (
                <Button
                  variant="ghost"
                  disabled={data.laa.status !== 'active'}
                  onClick={() => onTriggerPowerOut?.(segment.id)}
                  data-testid="track-inspector-trigger-powerout"
                >
                  {STR.trackInspectorPowerOutTest}
                </Button>
              )}
            </div>
          ) : null}
          <p className="nt-field__hint">{STR.constructionEstimateNote}</p>
        </div>
      </section>

      {/* ── 3. Kereta yang memesan / melintasi jalur ── */}
      <section className="nt-track-inspector__section" data-testid="track-inspector-traffic">
        <h3 className="nt-context-subtitle">{STR.trackInspectorSectionTraffic}</h3>
        {data.traffic.length === 0 ? (
          <p className="nt-field__hint" data-testid="track-inspector-traffic-empty">
            {STR.trackInspectorTrafficEmpty}
          </p>
        ) : (
          <ul className="nt-traffic-list">
            {data.traffic.map((item, index) => (
              <li
                key={`${item.role}-${item.trainId}-${item.blockId}-${String(index)}`}
                className="nt-traffic-row"
                data-testid={`track-inspector-traffic-${item.role}`}
                data-role={item.role}
              >
                <div className="nt-traffic-row__head">
                  <strong>{item.name}</strong>
                  <span
                    className={`nt-badge ${
                      item.role === 'occupied'
                        ? 'nt-badge--warning'
                        : item.role === 'reserved'
                          ? 'nt-badge--mode'
                          : item.role === 'token-owner'
                            ? 'nt-badge--ok'
                            : 'nt-badge--muted'
                    }`}
                  >
                    {trackInspectorRoleLabel(item.role)}
                  </span>
                </div>
                <p className="nt-traffic-row__meta">
                  {STR.trackInspectorColTrain}: {item.trainId} · {trainTypeLabel(item)}
                </p>
                <p className="nt-traffic-row__meta">
                  {STR.trackInspectorColSpeed}: {formatNumber(item.speedKmh, 0)} km/j · {STR.trackInspectorColDirection}:{' '}
                  {directionLabel(item)} · {STR.trackInspectorColBlock}: {item.blockId}
                </p>
              </li>
            ))}
          </ul>
        )}
        <p className="nt-field__hint" data-testid="track-inspector-signal-summary">
          {STR.trackInspectorSignalSummary}: {STR.trackInspectorSignalGreen} {data.signalSummary.green} ·{' '}
          {STR.trackInspectorSignalYellow} {data.signalSummary.yellow} · {STR.trackInspectorSignalRed}{' '}
          {data.signalSummary.red}
        </p>
        {data.signalSummary.signalDegraded ? (
          <p className="nt-field__hint nt-text--warning">{STR.trackInspectorSignalDegraded}</p>
        ) : null}
        {sandboxDebug && (onSpawnProbe || onClearProbes) ? (
          <div className="nt-context-probes" data-testid="track-inspector-probes">
            <h4 className="nt-context-subtitle">{STR.trackInspectorProbeSection}</h4>
            <p className="nt-field__hint">
              {STR.contextProbeCount}: {state.signaling.testProbes.length}
            </p>
            <Button
              variant="secondary"
              block
              onClick={() => onSpawnProbe?.(segment.id, 'electric')}
              data-testid="track-inspector-spawn-krl"
            >
              {STR.contextProbeSpawnKrl}
            </Button>
            <Button
              variant="secondary"
              block
              onClick={() => onSpawnProbe?.(segment.id, 'diesel')}
              data-testid="track-inspector-spawn-kajj"
            >
              {STR.contextProbeSpawnKajj}
            </Button>
            <Button variant="ghost" block onClick={() => onClearProbes?.()} data-testid="track-inspector-clear-probes">
              {STR.contextProbeClear}
            </Button>
          </div>
        ) : null}
      </section>

      </div>

      {confirm?.kind === 'upgrade-corridor' && confirm.expectedCost !== undefined ? (
        <ConfirmDialog
          title={STR.trackInspectorCorridorConfirmTitle}
          body={`${STR.trackInspectorCorridorConfirmBody} (${STR.trackInspectorUpgradeTotal}: ${formatRupiah(confirm.expectedCost)})`}
          confirmLabel={STR.trackInspectorCorridorConfirmYes}
          cancelLabel={STR.commonCancel}
          onConfirm={() => {
            onUpgradeTrackCorridor?.(segment.id, confirm.closeTrack === true, confirm.expectedCost as number);
            setConfirm(null);
          }}
          onCancel={() => setConfirm(null)}
        />
      ) : null}

      {confirm?.kind === 'upgrade' && confirm.expectedCost !== undefined ? (
        <ConfirmDialog
          title={STR.trackInspectorConfirmUpgradeTitle}
          body={`${STR.trackInspectorConfirmUpgradeBody} (${STR.trackInspectorUpgradeTotal}: ${formatRupiah(confirm.expectedCost)})`}
          confirmLabel={STR.trackInspectorConfirmUpgradeYes}
          cancelLabel={STR.commonCancel}
          onConfirm={() => {
            onUpgradeTrack(segment.id, confirm.closeTrack === true, confirm.expectedCost as number);
            setConfirm(null);
          }}
          onCancel={() => setConfirm(null)}
        />
      ) : null}

      {confirm?.kind === 'demolish' ? (
        <ConfirmDialog
          title={STR.contextSegmentDemolishTitle}
          body={STR.contextSegmentDemolishBody}
          confirmLabel={STR.trackInspectorDemolish}
          cancelLabel={STR.commonCancel}
          danger
          onConfirm={() => {
            onDemolishTrack(segment.id);
            setConfirm(null);
          }}
          onCancel={() => setConfirm(null)}
        />
      ) : null}

      {confirm?.kind === 'remove-laa' ? (
        <ConfirmDialog
          title={STR.trackInspectorConfirmRemoveLaaTitle}
          body={`${STR.trackInspectorConfirmRemoveLaaBody} (${STR.trackInspectorActionCost}: ${formatRupiah(confirm.expectedCost ?? 0)})`}
          confirmLabel={STR.trackInspectorRemoveLaa}
          cancelLabel={STR.commonCancel}
          danger
          onConfirm={() => {
            onRemoveLaa(segment.id);
            setConfirm(null);
          }}
          onCancel={() => setConfirm(null)}
        />
      ) : null}

      {confirm?.kind === 'remove-sensor' ? (
        <ConfirmDialog
          title={STR.trackInspectorConfirmRemoveSensorTitle}
          body={`${STR.trackInspectorConfirmRemoveSensorBody} (${STR.trackInspectorActionCost}: ${formatRupiah(confirm.expectedCost ?? 0)})`}
          confirmLabel={STR.trackInspectorRemoveSensor}
          cancelLabel={STR.commonCancel}
          danger
          onConfirm={() => {
            if (confirm.sensorId) onRemoveSensor(confirm.sensorId);
            setConfirm(null);
          }}
          onCancel={() => setConfirm(null)}
        />
      ) : null}
    </section>
  );
}
