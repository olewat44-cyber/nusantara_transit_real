import { useState } from 'react';
import {
  DIFFICULTY_BALANCE,
  GARDU_CAPACITY_KVA,
  MAX_DEPOT_TRACKS,
  MAX_STATION_TRACKS,
  MIN_DEPOT_TRACKS,
  GARDU_POWER_RADIUS_M,
  LAA_COST_PER_KM,
  TRACK_BASE_COST_PER_KM_DOUBLE,
  TRACK_BUILD_KM_PER_DAY,
  TRACK_CONSTRUCTION_COST_FACTOR,
  TRACK_CONSTRUCTION_TIME_FACTOR,
  TRACK_DEMOLISH_COST_RATE,
  TRACK_MIN_BUILD_DAYS,
  TRACK_MIN_PROJECT_COST,
  TRACK_TERRAIN_COST_FACTOR,
  TRACK_UPGRADE_CLOSED_TIME_RATE,
  TRACK_UPGRADE_COST_RATE,
  TRACK_UPGRADE_LAA_COST_RATE,
  TRACK_UPGRADE_TIME_RATE,
  depotUpgradeDays,
  depotUpgradePrice,
  projectPaceOf,
} from '../../engine/balance';
import type { Difficulty, ProjectPace } from '../../engine/balance';
import type { Coord, GameState, Segment, SpatialSensorKind } from '../../engine/types';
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
} from '../electrificationUi';
import { formatNumber, formatRupiah } from '../format';
import {
  envelopeLabel,
  formatEstimateDays,
  formatEstimateTicks,
  policyLabel,
  sensorKindLabel,
  stationStatusLabel,
  structureLabel,
} from '../phase2Labels';
import { STR } from '../strings.id';

export interface ContextGarduPlacement {
  readonly nodeId?: string | null;
  readonly segmentId?: string | null;
  readonly alongM?: number;
}

interface ContextElecConfirm {
  readonly kind: 'laa' | 'gardu' | 'sensor';
  readonly id: string;
  readonly name: string;
  readonly cost: number;
}

export interface ContextEnvelopeLine {
  readonly key: string;
  readonly budget: number;
  readonly spent: number;
  readonly remaining: number;
  readonly fraction: number;
  readonly overBudget: boolean;
}

export interface ContextDerived {
  readonly totalAssets: number;
  readonly totalDebt: number;
  readonly totalDepotSlots: number;
  readonly activeProjectCount: number;
  readonly stationConnectedToDepot: Readonly<Record<string, boolean>>;
  readonly depotConnectedToStation?: Readonly<Record<string, boolean>>;
  readonly budgetEnvelope: ReadonlyArray<ContextEnvelopeLine>;
  readonly upgradeCloseAllowed: Readonly<Record<string, boolean>>;
  readonly laaPoweredBySegment?: Readonly<Record<string, boolean>>;
}

export interface ContextSelectedEntity {
  readonly kind: 'segment' | 'station' | 'depot' | 'switch' | 'gardu' | 'sensor';
  readonly id: string;
}

export interface ContextPanelProps {
  readonly state: GameState;
  readonly derived: ContextDerived;
  readonly selectedEntity: ContextSelectedEntity | null;
  readonly onCloseSelection: () => void;
  readonly onUpgradeTrack: (segmentId: string, closeTrack: boolean, expectedCost: number) => void;
  readonly onDemolishTrack: (segmentId: string) => void;
  readonly onUpgradeDepot: (depotId: string, expectedCost: number, targetTracks?: number) => void;
  readonly onBuildLaa: (segmentId: string, expectedCost: number, autoPlaceGardu?: boolean) => void;
  readonly onRemoveLaa: (segmentId: string) => void;
  readonly onBuildGardu: (
    coord: Coord,
    placement: ContextGarduPlacement,
    expectedCost: number,
  ) => void;
  readonly onDemolishGardu: (garduId: string) => void;
  readonly onBuildSensor: (segmentId: string, kind: SpatialSensorKind, expectedCost: number) => void;
  readonly onRemoveSensor: (sensorId: string) => void;
  /** Uji ringan Sandbox: spawn kereta uji pada segmen terpilih. */
  readonly onSpawnProbe?: (segmentId: string, propulsion: 'electric' | 'diesel') => void;
  readonly onClearProbes?: () => void;
  readonly debugMode?: boolean;
}

/** Estimasi biaya & waktu upgrade jalur ganda — cermin estimateUpgradeTrack di engine (UI tidak boleh impor runtime engine/network). */
export function estimateUpgradeTrackUi(
  segment: Pick<Segment, 'terrainMix' | 'structure' | 'electrified' | 'lengthM'>,
  difficulty: Difficulty,
  closeTrack: boolean,
): { readonly cost: number; readonly days: number } {
  const fCost = TRACK_CONSTRUCTION_COST_FACTOR[segment.structure];
  const fTime = TRACK_CONSTRUCTION_TIME_FACTOR[segment.structure];
  const costMult = DIFFICULTY_BALANCE[difficulty].constructionMult;
  const timeMult = DIFFICULTY_BALANCE[difficulty].constructionTimeMult;

  let rawCost = 0;
  let rawDays = 0;
  for (const share of segment.terrainMix) {
    const subKm = Math.max(0, share.lengthM) / 1000;
    const fMedan = TRACK_TERRAIN_COST_FACTOR[share.terrain];
    rawCost += TRACK_BASE_COST_PER_KM_DOUBLE * subKm * fCost * fMedan;
    rawDays += (subKm / TRACK_BUILD_KM_PER_DAY) * fTime * fMedan;
  }
  const doubleCost = Math.max(TRACK_MIN_PROJECT_COST, Math.round(rawCost * costMult));
  const doubleDays = Math.max(TRACK_MIN_BUILD_DAYS, rawDays * timeMult);
  const laaAdjustment = segment.electrified
    ? Math.round(
        Math.round(LAA_COST_PER_KM * (Math.max(0, segment.lengthM) / 1000) * fCost * costMult) *
          TRACK_UPGRADE_LAA_COST_RATE,
      )
    : 0;
  const cost = Math.round(doubleCost * TRACK_UPGRADE_COST_RATE) + laaAdjustment;
  const baseDays = doubleDays * TRACK_UPGRADE_TIME_RATE;
  const days = closeTrack ? baseDays * TRACK_UPGRADE_CLOSED_TIME_RATE : baseDays;
  return { cost, days };
}

function switchKindLabel(kind: string): string {
  return kind === 'crossover' ? STR.contextSwitchCrossover : STR.contextSwitchSingle;
}

export function ContextPanel({
  state,
  derived,
  selectedEntity,
  onCloseSelection,
  onUpgradeTrack,
  onDemolishTrack,
  onUpgradeDepot,
  onBuildLaa,
  onRemoveLaa,
  onBuildGardu,
  onDemolishGardu,
  onBuildSensor,
  onRemoveSensor,
  onSpawnProbe,
  onClearProbes,
  debugMode = false,
}: ContextPanelProps): React.JSX.Element {
  const [confirmDemolish, setConfirmDemolish] = useState<string | null>(null);
  const [confirmElec, setConfirmElec] = useState<ContextElecConfirm | null>(null);
  const [closeTrackOption, setCloseTrackOption] = useState(false);
  const [autoPlaceGardu, setAutoPlaceGardu] = useState(true);

  const difficulty = state.meta.difficulty;
  const instant = state.sandbox.instantConstruction;
  const pace: ProjectPace = projectPaceOf(state);

  const segment = selectedEntity?.kind === 'segment'
    ? state.segments.find((candidate) => candidate.id === selectedEntity.id) ?? null
    : null;
  const station = selectedEntity?.kind === 'station'
    ? state.stations.find((candidate) => candidate.id === selectedEntity.id) ?? null
    : null;
  const depot = selectedEntity?.kind === 'depot'
    ? state.depots.find((candidate) => candidate.id === selectedEntity.id) ?? null
    : null;
  const trackSwitch = selectedEntity?.kind === 'switch'
    ? state.switches.find((candidate) => candidate.id === selectedEntity.id) ?? null
    : null;
  const gardu = selectedEntity?.kind === 'gardu'
    ? state.gardus.find((candidate) => candidate.id === selectedEntity.id) ?? null
    : null;
  const sensor = selectedEntity?.kind === 'sensor'
    ? state.sensors.find((candidate) => candidate.id === selectedEntity.id) ?? null
    : null;
  const depotFleetUnits = depot
    ? Object.values(state.fleet.units).filter(
        (unit) => unit.depotId === depot.id && unit.status !== 'retired',
      )
    : [];
  const depotFleetCapacity = depot
    ? Math.min(MAX_DEPOT_TRACKS, Math.max(MIN_DEPOT_TRACKS, Math.round(depot.slots)))
    : 0;
  const selectedFound =
    selectedEntity === null
      ? true
      : segment !== null ||
        station !== null ||
        depot !== null ||
        trackSwitch !== null ||
        gardu !== null ||
        sensor !== null;

  const closeAllowed = segment ? derived.upgradeCloseAllowed[segment.id] === true : false;
  const effectiveClose = closeTrackOption && closeAllowed;
  const upgradeEstimate = segment ? estimateUpgradeTrackUi(segment, difficulty, effectiveClose) : null;
  // Upgrade cepat depo dari panel konteks: +2 jalur (target dijepit ke maksimum 28).
  const depotContextDelta = (slots: number): number => Math.max(0, Math.min(2, MAX_DEPOT_TRACKS - slots));
  const depotContextTarget = (slots: number): number => Math.min(MAX_DEPOT_TRACKS, slots + 2);
  const demolishCost = segment ? Math.round(segment.buildCost * TRACK_DEMOLISH_COST_RATE) : 0;
  const demolishTarget = confirmDemolish
    ? state.segments.find((candidate) => candidate.id === confirmDemolish) ?? null
    : null;

  const hasPending = (predicate: (project: GameState['constructionProjects'][number]) => boolean): boolean =>
    state.constructionProjects.some(
      (project) => (project.status === 'queued' || project.status === 'active') && predicate(project),
    );

  // ── Tahap 3A: LAA, gardu, sensor pada konteks terpilih ──
  const segLaa = segment
    ? state.segLaa.find((candidate) => candidate.segmentId === segment.id && candidate.status !== 'removed') ?? null
    : null;
  const segSensor = segment
    ? state.sensors.find(
        (candidate) =>
          candidate.segmentId === segment.id &&
          (candidate.active || candidate.constructionProjectId !== null),
      ) ?? null
    : null;
  const laaEstimate = segment ? estimateLaaUi(segment, difficulty, instant, pace) : null;
  const laaQuote = segment ? computeInstallLaaQuoteUi(state, segment.id, { autoPlaceGardu }) : null;
  const autoGarduPreview = laaQuote ? autoGarduPreviewTextUi(laaQuote) : null;
  const autoGarduPlacement = laaQuote ? autoGarduPlacementTextUi(laaQuote) : null;
  const laaActive = segLaa?.status === 'active';
  const laaPowered =
    laaActive &&
    (segLaa?.powered === true || (segment ? derived.laaPoweredBySegment?.[segment.id] === true : false));
  const laaPending =
    segment !== null &&
    (state.segLaa.some((laa) => laa.segmentId === segment.id && laa.status === 'constructing') ||
      hasPending((p) => p.kind === 'laa' && p.targetId === segment.id));
  const laaRemovalCost = electrificationRemovalCostUi(segLaa?.buildCost ?? laaEstimate?.cost ?? 0);
  const sensorActive = segSensor?.active === true;
  const sensorInstalling = segSensor !== null && !segSensor.active;
  const sensorBlocked =
    sensorActive ||
    sensorInstalling ||
    (segment !== null &&
      hasPending(
        (p) => p.kind === 'sensor' && p.payload?.kind === 'sensor' && p.payload.segmentId === segment.id,
      ));
  const sensorCost = sensorBuildCostUi(difficulty);
  const sensorRemovalCost = electrificationRemovalCostUi(segSensor?.buildCost ?? sensorCost);
  const garduCost = garduBuildCostUi(difficulty);
  const garduTicks = garduBuildTicksUi(difficulty, instant, pace);
  const garduDaysText = formatEstimateTicks(garduTicks, instant);
  const segmentSplitBlocked =
    segment !== null &&
    (segment.status !== 'active' || segment.upgrade !== null || segment.lengthM <= 2 || laaPending);
  const garduDemolishCost = gardu
    ? electrificationRemovalCostUi(gardu.buildCost ?? garduCost)
    : 0;
  const garduBusy = gardu ? hasPending((p) => p.targetId === gardu.id) : false;
  const sensorRemovalCostEntity = sensor
    ? electrificationRemovalCostUi(sensor.buildCost ?? sensorCost)
    : 0;

  return (
    <section className="nt-hud-card nt-context-panel" aria-label={STR.contextSelectedTitle} data-testid="context-panel">
      <h2 className="nt-hud-card__title">{STR.contextPanelTitle}</h2>

      <div className="nt-context-summary">
        <p className="nt-hud-card__line">
          {STR.contextProjects}: <strong>{derived.activeProjectCount}</strong>
        </p>
        <p className="nt-hud-card__line">
          {STR.contextAssets}: <strong>{formatRupiah(derived.totalAssets)}</strong>
        </p>
        <p className="nt-hud-card__line">
          {STR.contextDebt}: <strong>{formatRupiah(derived.totalDebt)}</strong>
        </p>
        <p className="nt-hud-card__line">
          {STR.stationMgmtDepotTotalSlots}: <strong>{derived.totalDepotSlots}</strong>
        </p>
      </div>

      <div className="nt-context-budget" data-testid="context-budget">
        <h3 className="nt-context-subtitle">{STR.contextBudgetTitle}</h3>
        <ul className="nt-budget-list">
          {derived.budgetEnvelope.map((line) => {
            const pct = Math.max(0, Math.min(100, Math.round(line.fraction * 100)));
            return (
              <li key={line.key} className={`nt-budget-row${line.overBudget ? ' is-over' : ''}`}>
                <div className="nt-budget-row__head">
                  <span>{envelopeLabel(line.key)}</span>
                  <span className="nt-budget-row__pct">{pct}%</span>
                </div>
                <div
                  className="nt-budget-bar"
                  role="progressbar"
                  aria-valuemin={0}
                  aria-valuemax={100}
                  aria-valuenow={pct}
                  aria-label={envelopeLabel(line.key)}
                >
                  <span className="nt-budget-bar__fill" style={{ width: `${pct}%` }} />
                </div>
                <p className="nt-field__hint">
                  {STR.contextBudgetSpent} {formatRupiah(line.spent)} {STR.contextBudgetOf}{' '}
                  {formatRupiah(line.budget)}
                </p>
                {line.overBudget ? (
                  <p className="nt-field__hint is-error">
                    {STR.contextBudgetOver} ({formatRupiah(line.spent - line.budget)})
                  </p>
                ) : null}
              </li>
            );
          })}
        </ul>
      </div>

      <div className="nt-context-selected">
        <div className="nt-section__row">
          <h3 className="nt-context-subtitle">{STR.contextSelectedTitle}</h3>
          {selectedEntity ? (
            <button
              type="button"
              className="nt-side-panel__close"
              aria-label={STR.contextClose}
              title={STR.contextClose}
              onClick={onCloseSelection}
            >
              ×
            </button>
          ) : null}
        </div>

        {selectedEntity === null ? (
          <p className="nt-field__hint">{STR.contextNoSelection}</p>
        ) : !selectedFound ? (
          <p className="nt-field__hint is-error">{STR.contextNotFound}</p>
        ) : segment ? (
          <div className="nt-context-entity" data-testid="context-entity">
            <p className="nt-hud-card__line">
              <strong>{STR.contextEntitySegment}</strong> · {segment.id}
            </p>
            <dl className="nt-kv">
              <dt>{STR.contextSegmentLength}</dt>
              <dd>{formatNumber(segment.lengthM, 0)} m</dd>
              <dt>{STR.contextSegmentTracks}</dt>
              <dd>{segment.tracks === 2 ? STR.contextDouble : STR.contextSingle}</dd>
              <dt>{STR.contextSegmentStructure}</dt>
              <dd>{structureLabel(segment.structure)}</dd>
              <dt>{STR.contextSegmentStatus}</dt>
              <dd>{stationStatusLabel(segment.status)}</dd>
              <dt>{STR.contextSegmentSpeed}</dt>
              <dd>{formatNumber(segment.speedLimitKmh, 0)} km/jam</dd>
              <dt>{STR.contextSegmentElectrified}</dt>
              <dd>{segment.electrified ? STR.contextYes : STR.contextNo}</dd>
              <dt>{STR.contextSegmentConnected}</dt>
              <dd>{segment.connectedToStation ? STR.contextYes : STR.contextNo}</dd>
              <dt>{STR.contextLaaLabel}</dt>
              <dd>
                {laaActive
                  ? laaPowered
                    ? STR.elecSegLaaActivePowered
                    : STR.elecSegLaaActiveUnpowered
                  : segLaa
                    ? STR.elecSegLaaConstructing
                    : STR.elecSegLaaNone}
              </dd>
              {laaActive && typeof segLaa?.distanceToGarduM === 'number' ? (
                <>
                  <dt>{STR.contextLaaDistance}</dt>
                  <dd>{formatNumber(segLaa.distanceToGarduM, 0)} m</dd>
                </>
              ) : null}
              <dt>{STR.contextSensorOnSegment}</dt>
              <dd>
                {sensorActive
                  ? `${segSensor?.name ?? ''} (${segSensor ? sensorKindLabel(segSensor.kind) : ''})`
                  : sensorInstalling
                    ? STR.contextSensorStatusInstalling
                    : STR.elecSegSensorNone}
              </dd>
              <dt>{STR.contextSegmentCost}</dt>
              <dd>{formatRupiah(segment.buildCost)}</dd>
            </dl>

            {segment.upgrade ? (
              <p className="nt-field__hint nt-text--warning">{STR.contextSegmentUpgradeRunning}</p>
            ) : segment.tracks === 1 && segment.status === 'active' ? (
              <div className="nt-context-actions">
                <label
                  className="nt-checkbox-row"
                  title={closeAllowed ? undefined : STR.contextUpgradeCloseUnavailable}
                >
                  <input
                    type="checkbox"
                    checked={effectiveClose}
                    disabled={!closeAllowed}
                    onChange={(event) => setCloseTrackOption(event.currentTarget.checked)}
                    data-testid="context-upgrade-close-checkbox"
                  />
                  <span>{STR.contextUpgradeCloseOption}</span>
                </label>
                {!closeAllowed ? (
                  <p className="nt-field__hint nt-text--muted">{STR.contextUpgradeCloseUnavailable}</p>
                ) : null}
                <Button
                  variant="secondary"
                  disabled={!segment.usable}
                  onClick={() => {
                    if (upgradeEstimate) onUpgradeTrack(segment.id, effectiveClose, upgradeEstimate.cost);
                  }}
                  data-testid="context-upgrade-confirm"
                >
                  {STR.contextUpgradeButton} · {formatRupiah(upgradeEstimate?.cost ?? 0)} ·{' '}
                  {formatEstimateDays(upgradeEstimate?.days ?? 0, instant, pace)}
                </Button>
                <p className="nt-field__hint">{STR.constructionEstimateNote}</p>
              </div>
            ) : null}

            <div className="nt-context-actions" data-testid="context-elec-actions">
              {laaActive ? (
                <Button
                  variant="danger"
                  onClick={() =>
                    setConfirmElec({
                      kind: 'laa',
                      id: segment.id,
                      name: segment.id,
                      cost: laaRemovalCost,
                    })
                  }
                  data-testid="context-remove-laa"
                >
                  {STR.contextRemoveLaa} ({formatRupiah(laaRemovalCost)})
                </Button>
              ) : segLaa || laaPending ? (
                <p className="nt-field__hint nt-text--warning">{STR.contextLaaStatusConstructing}</p>
              ) : laaQuote ? (
                <>
                  <label className="nt-checkbox-row" title={STR.elecAutoGarduToggleHint}>
                    <input
                      type="checkbox"
                      checked={autoPlaceGardu}
                      onChange={(event) => setAutoPlaceGardu(event.currentTarget.checked)}
                      data-testid="context-auto-gardu"
                    />
                    <span>{STR.elecAutoGarduToggle}</span>
                  </label>
                  {autoPlaceGardu && autoGarduPreview ? (
                    <p className="nt-field__hint" data-testid="context-auto-gardu-preview">
                      {autoGarduPreview}
                    </p>
                  ) : null}
                  {autoPlaceGardu && autoGarduPlacement && autoGarduPreview && !laaQuote.alreadyCovered ? (
                    <p
                      className="nt-field__hint nt-text--muted"
                      data-testid="context-auto-gardu-placement"
                    >
                      {autoGarduPlacement}
                    </p>
                  ) : null}
                  <Button
                    variant="secondary"
                    disabled={segment.status !== 'active' || segment.upgrade !== null}
                    title={segment.upgrade !== null ? STR.contextSegmentUpgradeRunning : undefined}
                    onClick={() => onBuildLaa(segment.id, laaQuote.totalCost, autoPlaceGardu)}
                    data-testid="context-build-laa"
                  >
                    {STR.contextBuildLaa} · {formatRupiah(laaQuote.totalCost)} ·{' '}
                    {formatEstimateDays(laaQuote.laaDays, instant, pace)}
                  </Button>
                </>
              ) : null}

              {sensorActive && segSensor ? (
                <Button
                  variant="danger"
                  onClick={() =>
                    setConfirmElec({
                      kind: 'sensor',
                      id: segSensor.id,
                      name: segSensor.name,
                      cost: sensorRemovalCost,
                    })
                  }
                  data-testid="context-remove-sensor"
                >
                  {STR.contextRemoveSensor} ({formatRupiah(sensorRemovalCost)})
                </Button>
              ) : sensorInstalling ? (
                <p className="nt-field__hint nt-text--warning">{STR.contextSensorStatusInstalling}</p>
              ) : (
                <Button
                  variant="secondary"
                  disabled={sensorBlocked || segment.status !== 'active'}
                  onClick={() => onBuildSensor(segment.id, 'floodAndLandslide', sensorCost)}
                  data-testid="context-build-sensor"
                >
                  {STR.contextBuildSensor} · {formatRupiah(sensorCost)}
                </Button>
              )}

              <Button
                variant="ghost"
                disabled={segmentSplitBlocked}
                title={segmentSplitBlocked ? STR.elecSegBuildGarduUnavailable : undefined}
                onClick={() =>
                  onBuildGardu(
                    segmentMidpointCoordUi(segment),
                    { segmentId: segment.id, alongM: segment.lengthM / 2 },
                    garduCost,
                  )
                }
                data-testid="context-build-gardu-mid"
              >
                {STR.contextBuildGarduMid} · {formatRupiah(garduCost)} · {garduDaysText}
              </Button>
              <p className="nt-field__hint">{STR.constructionEstimateNote}</p>
            </div>

            {state.meta.mode === 'Sandbox' || debugMode ? (
              <div className="nt-context-probes" data-testid="context-probe-test">
                <h4 className="nt-context-subtitle">{STR.contextProbeTitle}</h4>
                <p className="nt-field__hint">
                  {STR.contextProbeCount}: {state.signaling.testProbes.length}
                </p>
                <Button
                  variant="secondary"
                  block
                  onClick={() => onSpawnProbe?.(segment.id, 'electric')}
                  data-testid="context-spawn-probe-krl"
                >
                  {STR.contextProbeSpawnKrl}
                </Button>
                <Button
                  variant="secondary"
                  block
                  onClick={() => onSpawnProbe?.(segment.id, 'diesel')}
                  data-testid="context-spawn-probe-kajj"
                >
                  {STR.contextProbeSpawnKajj}
                </Button>
                <Button variant="ghost" block onClick={() => onClearProbes?.()} data-testid="context-clear-probes">
                  {STR.contextProbeClear}
                </Button>
              </div>
            ) : null}

            <Button
              variant="danger"
              block
              onClick={() => setConfirmDemolish(segment.id)}
              data-testid="context-demolish-track"
            >
              {STR.contextSegmentDemolish} ({formatRupiah(demolishCost)})
            </Button>
          </div>
        ) : station ? (
          <div className="nt-context-entity" data-testid="context-entity">
            <p className="nt-hud-card__line">
              <strong>{station.name}</strong> · {station.id}
            </p>
            <dl className="nt-kv">
              <dt>{STR.contextSegmentStatus}</dt>
              <dd>{stationStatusLabel(station.status)}</dd>
              <dt>{STR.contextStationMode}</dt>
              <dd>{station.mode === 'KAJJ' ? STR.stationModeKajj : STR.stationModeKrl}</dd>
              <dt>{STR.contextStationPlatforms}</dt>
              <dd>
                {station.platformTracks} / {MAX_STATION_TRACKS}
              </dd>
              <dt>{STR.contextStationSidings}</dt>
              <dd>{station.sidingTracks}</dd>
              <dt>{STR.contextStationCondition}</dt>
              <dd>{formatNumber(station.condition, 1)}%</dd>
              <dt>{STR.contextStationComfort}</dt>
              <dd>{station.comfort}</dd>
              <dt>{STR.contextStationPolicy}</dt>
              <dd>{policyLabel(station.platformPolicy)}</dd>
              <dt>{STR.contextStationConnectedDepot}</dt>
              <dd>{derived.stationConnectedToDepot[station.id] === true ? STR.contextYes : STR.contextNo}</dd>
              <dt>{STR.contextSegmentCost}</dt>
              <dd>{formatRupiah(station.buildCost)}</dd>
            </dl>
            <p className="nt-field__hint">{STR.contextSelectedMuted}</p>
          </div>
        ) : depot ? (
          <div className="nt-context-entity" data-testid="context-entity">
            <p className="nt-hud-card__line">
              <strong>{depot.name}</strong> · {depot.id}
            </p>
            <dl className="nt-kv">
              <dt>{STR.contextSegmentStatus}</dt>
              <dd>{stationStatusLabel(depot.status)}</dd>
              <dt>{STR.contextDepotKind}</dt>
              <dd>{depot.kind === 'large' ? STR.stationMgmtDepotKindLarge : STR.stationMgmtDepotKindSmall}</dd>
              <dt>{STR.contextDepotSlots}</dt>
              <dd>
                {depot.slots} / {MAX_DEPOT_TRACKS} {STR.stationMgmtDepotTracksOf}
                {depot.slots >= MAX_DEPOT_TRACKS ? ` (${STR.stationMgmtDepotMaxLabel})` : ''}
              </dd>
              <dt>{STR.contextDepotFleetSlots}</dt>
              <dd data-testid="context-depot-fleet-slots">
                {depotFleetUnits.length} / {depotFleetCapacity} {STR.fleetSlotUnit}
              </dd>
              <dt>{STR.contextDepotConnectedStation}</dt>
              <dd>
                {derived.depotConnectedToStation?.[depot.id] === true ? STR.contextYes : STR.contextNo}
              </dd>
              <dt>{STR.contextSegmentCost}</dt>
              <dd>{formatRupiah(depot.buildCost)}</dd>
            </dl>
            <p className="nt-field__hint" data-testid="context-depot-fleet">
              {STR.contextDepotFleetTitle}:{" "}
              {depotFleetUnits.length === 0
                ? STR.contextDepotFleetEmpty
                : depotFleetUnits.map((unit) => `${unit.name} (${unit.status})`).join(", ")}
            </p>
            {depot.slots < MAX_DEPOT_TRACKS ? (
              <div className="nt-context-actions">
                <Button
                  variant="secondary"
                  disabled={depot.status !== 'active' || depot.upgradingProjectId !== null}
                  onClick={() =>
                    onUpgradeDepot(
                      depot.id,
                      depotUpgradePrice(depotContextDelta(depot.slots), difficulty),
                      depotContextTarget(depot.slots),
                    )
                  }
                  data-testid="context-upgrade-depot"
                >
                  {STR.contextDepotUpgrade} (+{depotContextDelta(depot.slots)} →{' '}
                  {depotContextTarget(depot.slots)} {STR.stationMgmtDepotTracksOf}) ·{' '}
                  {formatRupiah(depotUpgradePrice(depotContextDelta(depot.slots), difficulty))} ·{' '}
                  {formatEstimateDays(depotUpgradeDays(depotContextDelta(depot.slots)), instant, pace)}
                </Button>
                <p className="nt-field__hint">{STR.constructionEstimateNote}</p>
              </div>
            ) : (
              <p className="nt-field__hint">{STR.stationMgmtDepotMaxLabel}</p>
            )}
          </div>
        ) : trackSwitch ? (
          <div className="nt-context-entity" data-testid="context-entity">
            <p className="nt-hud-card__line">
              <strong>{STR.contextEntitySwitch}</strong> · {trackSwitch.id}
            </p>
            <dl className="nt-kv">
              <dt>{STR.contextSwitchKind}</dt>
              <dd>{switchKindLabel(trackSwitch.kind)}</dd>
              <dt>{STR.contextSegmentStatus}</dt>
              <dd>{stationStatusLabel(trackSwitch.status)}</dd>
              <dt>{STR.contextSwitchSegments}</dt>
              <dd>{trackSwitch.segmentIds.length > 0 ? trackSwitch.segmentIds.join(', ') : '-'}</dd>
            </dl>
          </div>
        ) : gardu ? (
          <div className="nt-context-entity" data-testid="context-entity">
            <p className="nt-hud-card__line">
              <strong>{STR.contextEntityGardu}</strong> · {gardu.id}
            </p>
            <dl className="nt-kv">
              <dt>{STR.contextSegmentStatus}</dt>
              <dd>{stationStatusLabel(gardu.status)}</dd>
              <dt>{STR.contextGarduNode}</dt>
              <dd>{gardu.nodeId ?? '-'}</dd>
              <dt>{STR.contextGarduCapacity}</dt>
              <dd>{formatNumber(gardu.capacityKva || GARDU_CAPACITY_KVA, 0)} kVA</dd>
              <dt>{STR.contextGarduRadius}</dt>
              <dd>{formatNumber(GARDU_POWER_RADIUS_M, 0)} m</dd>
              <dt>{STR.contextSegmentCost}</dt>
              <dd>{formatRupiah(gardu.buildCost ?? 0)}</dd>
            </dl>
            <div className="nt-context-actions">
              <Button
                variant="danger"
                disabled={gardu.status !== 'active' || garduBusy}
                onClick={() =>
                  setConfirmElec({
                    kind: 'gardu',
                    id: gardu.id,
                    name: gardu.name,
                    cost: garduDemolishCost,
                  })
                }
                data-testid="context-demolish-gardu"
              >
                {STR.contextGarduDemolish} ({formatRupiah(garduDemolishCost)})
              </Button>
            </div>
          </div>
        ) : sensor ? (
          <div className="nt-context-entity" data-testid="context-entity">
            <p className="nt-hud-card__line">
              <strong>{STR.contextEntitySensor}</strong> · {sensor.id}
            </p>
            <dl className="nt-kv">
              <dt>{STR.contextSegmentStatus}</dt>
              <dd>
                {sensor.active
                  ? STR.contextSensorStatusActive
                  : sensor.constructionProjectId
                    ? STR.contextSensorStatusInstalling
                    : STR.contextSensorStatusInactive}
              </dd>
              <dt>{STR.elecSensorKindLabel}</dt>
              <dd>{sensorKindLabel(sensor.kind)}</dd>
              <dt>{STR.elecSensorSegment}</dt>
              <dd>{sensor.segmentId ?? '-'}</dd>
              <dt>{STR.contextGarduRadius}</dt>
              <dd>{formatNumber(sensor.radiusM, 0)} m</dd>
              <dt>{STR.contextSegmentCost}</dt>
              <dd>{formatRupiah(sensor.buildCost ?? 0)}</dd>
            </dl>
            {sensor.active ? (
              <div className="nt-context-actions">
                <Button
                  variant="danger"
                  onClick={() =>
                    setConfirmElec({
                      kind: 'sensor',
                      id: sensor.id,
                      name: sensor.name,
                      cost: sensorRemovalCostEntity,
                    })
                  }
                  data-testid="context-remove-sensor-entity"
                >
                  {STR.contextRemoveSensor} ({formatRupiah(sensorRemovalCostEntity)})
                </Button>
              </div>
            ) : (
              <p className="nt-field__hint">{STR.contextSelectedMuted}</p>
            )}
          </div>
        ) : null}
      </div>

      {demolishTarget ? (
        <ConfirmDialog
          title={STR.contextSegmentDemolishTitle}
          body={`${STR.contextSegmentDemolishBody} ${STR.contextSegmentDemolishCost}: ${formatRupiah(Math.round(demolishTarget.buildCost * TRACK_DEMOLISH_COST_RATE))}.`}
          confirmLabel={STR.contextSegmentDemolish}
          cancelLabel={STR.commonCancel}
          danger
          onConfirm={() => {
            onDemolishTrack(demolishTarget.id);
            setConfirmDemolish(null);
          }}
          onCancel={() => setConfirmDemolish(null)}
        />
      ) : null}

      {confirmElec ? (
        <ConfirmDialog
          title={
            confirmElec.kind === 'laa'
              ? STR.elecConfirmRemoveLaaTitle
              : confirmElec.kind === 'gardu'
                ? STR.elecConfirmDemolishGarduTitle
                : STR.elecConfirmRemoveSensorTitle
          }
          body={`${
            confirmElec.kind === 'laa'
              ? STR.elecConfirmRemoveLaaBody
              : confirmElec.kind === 'gardu'
                ? STR.elecConfirmDemolishGarduBody
                : STR.elecConfirmRemoveSensorBody
          } ${confirmElec.name}. ${STR.elecConfirmCostPrefix}: ${formatRupiah(confirmElec.cost)} (${STR.elecConfirmNoRefund}).`}
          confirmLabel={
            confirmElec.kind === 'laa'
              ? STR.contextRemoveLaa
              : confirmElec.kind === 'gardu'
                ? STR.contextGarduDemolish
                : STR.contextRemoveSensor
          }
          cancelLabel={STR.commonCancel}
          danger
          onConfirm={() => {
            if (confirmElec.kind === 'laa') onRemoveLaa(confirmElec.id);
            else if (confirmElec.kind === 'gardu') onDemolishGardu(confirmElec.id);
            else onRemoveSensor(confirmElec.id);
            setConfirmElec(null);
          }}
          onCancel={() => setConfirmElec(null)}
        />
      ) : null}
    </section>
  );
}
