import { useState } from 'react';
import {
  GARDU_CAPACITY_KVA,
  GARDU_POWER_RADIUS_M,
  projectPaceOf,
} from '../../engine/balance';
import type { SpatialSensorKind } from '../../engine/types';
import type { Coord, GameState, Segment } from '../../engine/types';
import { Button } from '../components/Button';
import { ConfirmDialog } from '../components/ConfirmDialog';
import {
  SENSOR_KIND_OPTIONS,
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
import {
  formatEstimateDays,
  formatEstimateTicks,
  sensorKindLabel,
  stationStatusLabel,
  structureLabel,
} from '../phase2Labels';
import { STR } from '../strings.id';

export interface ElectrificationGarduPlacement {
  readonly nodeId?: string | null;
  readonly segmentId?: string | null;
  readonly alongM?: number;
}

export interface ElectrificationPanelProps {
  readonly state: GameState;
  readonly laaPoweredBySegment: Readonly<Record<string, boolean>>;
  readonly onBuildLaa: (segmentId: string, expectedCost: number, autoPlaceGardu?: boolean) => void;
  readonly onRemoveLaa: (segmentId: string) => void;
  readonly onBuildGardu: (
    coord: Coord,
    placement: ElectrificationGarduPlacement,
    expectedCost: number,
  ) => void;
  readonly onDemolishGardu: (garduId: string) => void;
  readonly onBuildSensor: (segmentId: string, kind: SpatialSensorKind, expectedCost: number) => void;
  readonly onRemoveSensor: (sensorId: string) => void;
  readonly onRepairPowerOut: (faultId: string) => void;
  readonly onClose: () => void;
  /** Toggle tampilan semua poligon radius layanan gardu 12 km (default OFF). */
  readonly showAllGarduRadius?: boolean;
  readonly onToggleGarduRadius?: (show: boolean) => void;
}

interface ConfirmTarget {
  readonly kind: 'laa' | 'gardu' | 'sensor';
  readonly id: string;
  readonly name: string;
  readonly cost: number;
}

function hasPendingProject(
  state: GameState,
  predicate: (project: GameState['constructionProjects'][number]) => boolean,
): boolean {
  return state.constructionProjects.some(
    (project) => (project.status === 'queued' || project.status === 'active') && predicate(project),
  );
}

function segmentLaaProjectPending(state: GameState, segmentId: string): boolean {
  return (
    state.segLaa.some((laa) => laa.segmentId === segmentId && laa.status === 'constructing') ||
    hasPendingProject(state, (p) => p.kind === 'laa' && p.targetId === segmentId)
  );
}

function segmentSplitBlocked(state: GameState, segment: Segment): boolean {
  return (
    segment.status !== 'active' ||
    segment.upgrade !== null ||
    segment.lengthM <= 2 ||
    segmentLaaProjectPending(state, segment.id)
  );
}

export function ElectrificationPanel({
  state,
  laaPoweredBySegment,
  onBuildLaa,
  onRemoveLaa,
  onBuildGardu,
  onDemolishGardu,
  onBuildSensor,
  onRemoveSensor,
  onRepairPowerOut,
  onClose,
  showAllGarduRadius = false,
  onToggleGarduRadius,
}: ElectrificationPanelProps): React.JSX.Element {
  const [confirmTarget, setConfirmTarget] = useState<ConfirmTarget | null>(null);
  const [sensorKind, setSensorKind] = useState<SpatialSensorKind>('floodAndLandslide');
  const [autoPlaceGardu, setAutoPlaceGardu] = useState(true);

  const difficulty = state.meta.difficulty;
  const instant = state.sandbox.instantConstruction;
  const pace = projectPaceOf(state);
  const tick = state.time.totalTick;

  const activeFaults = state.faults.filter((fault) => fault.status === 'active');
  const activeLaas = state.segLaa.filter((laa) => laa.status === 'active');
  const poweredLaas = activeLaas.filter((laa) => laaPoweredBySegment[laa.segmentId] === true);
  const activeGardus = state.gardus.filter((gardu) => gardu.status === 'active');
  const activeSensors = state.sensors.filter((sensor) => sensor.active);

  const garduCost = garduBuildCostUi(difficulty);
  const garduTicks = garduBuildTicksUi(difficulty, instant, pace);
  const garduDaysText = formatEstimateTicks(garduTicks, instant);
  const sensorCost = sensorBuildCostUi(difficulty);
  const sensorTicks = sensorBuildTicksUi(difficulty, instant, pace);
  const sensorDaysText = formatEstimateTicks(sensorTicks, instant);

  const nodeHasGardu = (nodeId: string): boolean =>
    state.gardus.some(
      (gardu) => (gardu.status === 'active' || gardu.status === 'constructing') && gardu.nodeId === nodeId,
    ) ||
    hasPendingProject(state, (p) => p.payload?.kind === 'gardu' && p.payload.nodeId === nodeId);

  const availableNodes = state.nodes.filter((node) => !nodeHasGardu(node.id));

  const confirmDialog = (() => {
    if (!confirmTarget) return null;
    const title =
      confirmTarget.kind === 'laa'
        ? STR.elecConfirmRemoveLaaTitle
        : confirmTarget.kind === 'gardu'
          ? STR.elecConfirmDemolishGarduTitle
          : STR.elecConfirmRemoveSensorTitle;
    const lead =
      confirmTarget.kind === 'laa'
        ? STR.elecConfirmRemoveLaaBody
        : confirmTarget.kind === 'gardu'
          ? STR.elecConfirmDemolishGarduBody
          : STR.elecConfirmRemoveSensorBody;
    const confirmLabel =
      confirmTarget.kind === 'laa'
        ? STR.elecSegRemoveLaa
        : confirmTarget.kind === 'gardu'
          ? STR.elecGarduDemolish
          : STR.elecSegRemoveSensor;
    return (
      <ConfirmDialog
        title={title}
        body={`${lead} ${confirmTarget.name}. ${STR.elecConfirmCostPrefix}: ${formatRupiah(confirmTarget.cost)} (${STR.elecConfirmNoRefund}).`}
        confirmLabel={confirmLabel}
        cancelLabel={STR.commonCancel}
        danger
        onConfirm={() => {
          if (confirmTarget.kind === 'laa') onRemoveLaa(confirmTarget.id);
          else if (confirmTarget.kind === 'gardu') onDemolishGardu(confirmTarget.id);
          else onRemoveSensor(confirmTarget.id);
          setConfirmTarget(null);
        }}
        onCancel={() => setConfirmTarget(null)}
      />
    );
  })();

  return (
    <aside
      className="nt-side-panel nt-electrification-panel"
      aria-label={STR.elecPanelTitle}
      data-testid="electrification-panel"
      onWheel={(event) => event.stopPropagation()}
      onTouchMove={(event) => event.stopPropagation()}
    >
      <header className="nt-side-panel__header">
        <h2 className="nt-side-panel__title">{STR.elecPanelTitle}</h2>
        <button
          type="button"
          className="nt-side-panel__close"
          aria-label={STR.elecPanelClose}
          onClick={onClose}
          data-testid="electrification-close"
        >
          ×
        </button>
      </header>

      {/* ── Ringkasan ── */}
      <section className="nt-side-panel__section" data-testid="electrification-summary">
        <h3 className="nt-section__title">{STR.elecSummaryTitle}</h3>
        <dl className="nt-kv">
          <dt>{STR.elecSummaryLaaActive}</dt>
          <dd>
            {activeLaas.length} ({poweredLaas.length} {STR.elecSummaryLaaPowered.toLowerCase()})
          </dd>
          <dt>{STR.elecSummaryGardu}</dt>
          <dd>{activeGardus.length}</dd>
          <dt>{STR.elecSummarySensor}</dt>
          <dd>{activeSensors.length}</dd>
          <dt>{STR.elecSummaryFaults}</dt>
          <dd>{activeFaults.length}</dd>
        </dl>
        <p className="nt-field__hint">{STR.constructionEstimateNote}</p>
      </section>

      {/* ── Gangguan aktif ── */}
      <section className="nt-side-panel__section" data-testid="electrification-faults">
        <div className="nt-section__row">
          <h3 className="nt-section__title">{STR.elecFaultsTitle}</h3>
          <span className={`nt-badge${activeFaults.length > 0 ? ' nt-badge--danger' : ' nt-badge--muted'}`}>
            {activeFaults.length}
          </span>
        </div>
        {activeFaults.length === 0 ? (
          <p className="nt-field__hint">{STR.elecFaultsEmpty}</p>
        ) : (
          <ul className="nt-entity-list">
            {activeFaults.map((fault) => (
              <li key={fault.id} className="nt-entity-card" data-testid={`fault-card-${fault.id}`}>
                <div className="nt-entity-card__head">
                  <strong>{fault.id}</strong>
                  <span className="nt-badge nt-badge--danger">powerOut</span>
                </div>
                <p className="nt-entity-card__meta">
                  {STR.elecFaultSegment}: {fault.segmentId}
                </p>
                <p className="nt-entity-card__meta">
                  {STR.elecFaultRemaining}: {formatRemainingDuration(Math.max(0, fault.endsTick - tick))} ·{' '}
                  {STR.elecFaultRepairCost}: {formatRupiah(fault.repairCost)}
                </p>
                {fault.sensorAssisted ? (
                  <p className="nt-entity-card__meta nt-text--ok">{STR.elecFaultSensorAssisted}</p>
                ) : null}
                <div className="nt-entity-card__actions">
                  <Button
                    variant="secondary"
                    onClick={() => onRepairPowerOut(fault.id)}
                    data-testid={`fault-repair-${fault.id}`}
                  >
                    {STR.elecFaultRepairButton} ({formatRupiah(fault.repairCost)})
                  </Button>
                </div>
              </li>
            ))}
          </ul>
        )}
      </section>

      {/* ── Segmen rel & LAA ── */}
      <section className="nt-side-panel__section" data-testid="electrification-segments">
        <div className="nt-section__row">
          <h3 className="nt-section__title">{STR.elecSegmentsTitle}</h3>
          <span className="nt-badge nt-badge--muted">
            {state.segments.filter((seg) => seg.status !== 'removed').length}
          </span>
        </div>
        {state.segments.filter((seg) => seg.status !== 'removed').length === 0 ? (
          <p className="nt-field__hint">{STR.elecSegmentsEmpty}</p>
        ) : (
          <ul className="nt-entity-list">
            {state.segments
              .filter((seg) => seg.status !== 'removed')
              .map((segment) => {
                const laa = state.segLaa.find(
                  (candidate) => candidate.segmentId === segment.id && candidate.status !== 'removed',
                );
                const laaEst = estimateLaaUi(segment, difficulty, instant, pace);
                const laaQuote = computeInstallLaaQuoteUi(state, segment.id, { autoPlaceGardu });
                const autoGarduPreview = autoGarduPreviewTextUi(laaQuote);
                const autoGarduPlacement = autoGarduPlacementTextUi(laaQuote);
                const laaActive = laa?.status === 'active';
                const laaPowered = laaActive && (laa?.powered === true || laaPoweredBySegment[segment.id] === true);
                const laaPending = segmentLaaProjectPending(state, segment.id);
                const laaRemovalCost = electrificationRemovalCostUi(laa?.buildCost ?? laaEst.cost);
                const laaBlockedReason = segmentLaaProjectPending(state, segment.id)
                  ? STR.elecSegLaaConstructing
                  : segment.upgrade !== null
                    ? STR.contextSegmentUpgradeRunning
                    : null;

                const sensor = state.sensors.find(
                  (candidate) =>
                    candidate.segmentId === segment.id &&
                    (candidate.active || candidate.constructionProjectId !== null),
                );
                const sensorActive = sensor?.active === true;
                const sensorInstalling = sensor !== undefined && !sensor.active;
                const sensorBlocked =
                  sensorActive ||
                  sensorInstalling ||
                  hasPendingProject(
                    state,
                    (p) =>
                      p.kind === 'sensor' &&
                      p.payload?.kind === 'sensor' &&
                      p.payload.segmentId === segment.id,
                  );
                const sensorRemovalCost = electrificationRemovalCostUi(sensor?.buildCost ?? sensorCost);

                const splitBlocked = segmentSplitBlocked(state, segment);
                const midpoint = segmentMidpointCoordUi(segment);

                return (
                  <li
                    key={segment.id}
                    className="nt-entity-card"
                    data-testid={`elec-segment-${segment.id}`}
                  >
                    <div className="nt-entity-card__head">
                      <strong>{segment.id}</strong>
                      <span className="nt-badge nt-badge--muted">{stationStatusLabel(segment.status)}</span>
                    </div>
                    <p className="nt-entity-card__meta">
                      {formatNumber(segment.lengthM, 0)} m · {structureLabel(segment.structure)} ·{' '}
                      {segment.tracks === 2 ? STR.contextDouble : STR.contextSingle}
                    </p>
                    <p className="nt-entity-card__meta">
                      {STR.elecSegLaaLabel}:{' '}
                      <strong>
                        {laaActive
                          ? laaPowered
                            ? STR.elecSegLaaActivePowered
                            : STR.elecSegLaaActiveUnpowered
                          : laa
                            ? STR.elecSegLaaConstructing
                            : STR.elecSegLaaNone}
                      </strong>
                    </p>
                    {laaActive && typeof laa?.distanceToGarduM === 'number' ? (
                      <p className="nt-entity-card__meta">
                        {STR.elecSegLaaDistance}: {formatNumber(laa.distanceToGarduM, 0)} m
                      </p>
                    ) : null}

                    <div className="nt-entity-card__actions">
                      {laaActive ? (
                        <Button
                          variant="danger"
                          onClick={() =>
                            setConfirmTarget({
                              kind: 'laa',
                              id: segment.id,
                              name: segment.id,
                              cost: laaRemovalCost,
                            })
                          }
                          data-testid={`elec-remove-laa-${segment.id}`}
                        >
                          {STR.elecSegRemoveLaa} ({formatRupiah(laaRemovalCost)})
                        </Button>
                      ) : laa ? (
                        <span className="nt-field__hint">{STR.elecSegLaaConstructing}</span>
                      ) : (
                        <>
                          <label className="nt-checkbox-row" title={STR.elecAutoGarduToggleHint}>
                            <input
                              type="checkbox"
                              checked={autoPlaceGardu}
                              onChange={(event) => setAutoPlaceGardu(event.currentTarget.checked)}
                              data-testid={`elec-auto-gardu-${segment.id}`}
                            />
                            <span>{STR.elecAutoGarduToggle}</span>
                          </label>
                          {autoPlaceGardu && autoGarduPreview ? (
                            <p
                              className="nt-field__hint"
                              data-testid={`elec-auto-gardu-preview-${segment.id}`}
                            >
                              {autoGarduPreview}
                            </p>
                          ) : null}
                          {autoPlaceGardu && autoGarduPlacement && autoGarduPreview && !laaQuote.alreadyCovered ? (
                            <p
                              className="nt-field__hint nt-text--muted"
                              data-testid={`elec-auto-gardu-placement-${segment.id}`}
                            >
                              {autoGarduPlacement}
                            </p>
                          ) : null}
                          <Button
                            variant="secondary"
                            disabled={laaBlockedReason !== null || segment.status !== 'active'}
                            title={laaBlockedReason ?? undefined}
                            onClick={() => onBuildLaa(segment.id, laaQuote.totalCost, autoPlaceGardu)}
                            data-testid={`elec-build-laa-${segment.id}`}
                          >
                            {STR.elecSegBuildLaa} · {formatRupiah(laaQuote.totalCost)} ·{' '}
                            {formatEstimateDays(laaQuote.laaDays, instant, pace)}
                          </Button>
                        </>
                      )}
                      {!laaActive && laaPending ? (
                        <span className="nt-field__hint">{STR.elecSegLaaConstructing}</span>
                      ) : null}
                    </div>

                    <p className="nt-entity-card__meta">
                      {STR.elecSegSensorLabel}:{' '}
                      <strong>
                        {sensorActive
                          ? `${sensor?.name ?? ''} (${sensor ? sensorKindLabel(sensor.kind) : ''})`
                          : sensorInstalling
                            ? STR.elecSegSensorConstructing
                            : STR.elecSegSensorNone}
                      </strong>
                    </p>

                    {sensorActive && sensor ? (
                      <div className="nt-entity-card__actions">
                        <Button
                          variant="danger"
                          onClick={() =>
                            setConfirmTarget({
                              kind: 'sensor',
                              id: sensor.id,
                              name: sensor.name,
                              cost: sensorRemovalCost,
                            })
                          }
                          data-testid={`elec-remove-sensor-${sensor.id}`}
                        >
                          {STR.elecSegRemoveSensor} ({formatRupiah(sensorRemovalCost)})
                        </Button>
                      </div>
                    ) : sensorInstalling ? null : (
                      <div className="nt-entity-card__actions">
                        <label className="nt-field nt-field--compact">
                          <span className="nt-field__label">{STR.elecSegSensorKind}</span>
                          <select
                            className="nt-input"
                            value={sensorKind}
                            onChange={(event) =>
                              setSensorKind(event.currentTarget.value as SpatialSensorKind)
                            }
                            data-testid={`elec-sensor-kind-${segment.id}`}
                          >
                            {SENSOR_KIND_OPTIONS.map((kind) => (
                              <option key={kind} value={kind}>
                                {sensorKindLabel(kind)}
                              </option>
                            ))}
                          </select>
                        </label>
                        <Button
                          variant="secondary"
                          disabled={sensorBlocked || segment.status !== 'active'}
                          onClick={() => onBuildSensor(segment.id, sensorKind, sensorCost)}
                          data-testid={`elec-build-sensor-${segment.id}`}
                        >
                          {STR.elecSegBuildSensor} · {formatRupiah(sensorCost)} · {sensorDaysText}
                        </Button>
                      </div>
                    )}

                    <Button
                      variant="ghost"
                      block
                      disabled={splitBlocked}
                      title={splitBlocked ? STR.elecSegBuildGarduUnavailable : undefined}
                      onClick={() =>
                        onBuildGardu(
                          midpoint,
                          { segmentId: segment.id, alongM: segment.lengthM / 2 },
                          garduCost,
                        )
                      }
                      data-testid={`elec-build-gardu-seg-${segment.id}`}
                    >
                      {STR.elecSegBuildGarduMid} · {formatRupiah(garduCost)} · {garduDaysText}
                    </Button>
                    {splitBlocked ? (
                      <p className="nt-field__hint nt-text--muted">{STR.elecSegBuildGarduUnavailable}</p>
                    ) : null}
                  </li>
                );
              })}
          </ul>
        )}
      </section>

      {/* ── Gardu listrik ── */}
      <section className="nt-side-panel__section" data-testid="electrification-gardus">
        <div className="nt-section__row">
          <h3 className="nt-section__title">{STR.elecGardusTitle}</h3>
          <span className="nt-badge nt-badge--muted">{state.gardus.length}</span>
        </div>
        <label className="nt-checkbox-row" title={STR.elecShowAllGarduRadiusHint}>
          <input
            type="checkbox"
            checked={showAllGarduRadius}
            disabled={!onToggleGarduRadius}
            onChange={(event) => onToggleGarduRadius?.(event.currentTarget.checked)}
            data-testid="elec-toggle-gardu-radius-all"
          />
          <span>{STR.elecShowAllGarduRadius}</span>
        </label>
        <p className="nt-field__hint">{STR.elecShowAllGarduRadiusHint}</p>
        {state.gardus.length === 0 ? (
          <p className="nt-field__hint">{STR.elecGardusEmpty}</p>
        ) : (
          <ul className="nt-entity-list">
            {state.gardus.map((gardu) => {
              const busy = hasPendingProject(state, (p) => p.targetId === gardu.id);
              const removalCost = electrificationRemovalCostUi(gardu.buildCost ?? garduCost);
              return (
                <li key={gardu.id} className="nt-entity-card" data-testid={`gardu-card-${gardu.id}`}>
                  <div className="nt-entity-card__head">
                    <strong>{gardu.name}</strong>
                    <span
                      className={`nt-badge${gardu.status === 'active' ? '' : ' nt-badge--warning'}`}
                    >
                      {stationStatusLabel(gardu.status)}
                    </span>
                  </div>
                  <p className="nt-entity-card__meta">
                    {STR.elecGarduCapacity}: {formatNumber(gardu.capacityKva || GARDU_CAPACITY_KVA, 0)} kVA ·{' '}
                    {STR.elecGarduRadius}: {formatNumber(GARDU_POWER_RADIUS_M, 0)} m
                  </p>
                  {gardu.nodeId ? (
                    <p className="nt-entity-card__meta">
                      {STR.contextGarduNode}: {gardu.nodeId}
                    </p>
                  ) : null}
                  <div className="nt-entity-card__actions">
                    <Button
                      variant="danger"
                      disabled={gardu.status !== 'active' || busy}
                      onClick={() =>
                        setConfirmTarget({
                          kind: 'gardu',
                          id: gardu.id,
                          name: gardu.name,
                          cost: removalCost,
                        })
                      }
                      data-testid={`elec-demolish-gardu-${gardu.id}`}
                    >
                      {STR.elecGarduDemolish} ({formatRupiah(removalCost)})
                    </Button>
                  </div>
                </li>
              );
            })}
          </ul>
        )}

        <details className="nt-mgmt-upgrades" data-testid="electrification-gardu-nodes">
          <summary>{STR.elecGarduBuildAtNodeTitle}</summary>
          {availableNodes.length === 0 ? (
            <p className="nt-field__hint">{STR.elecGarduBuildAtNodeEmpty}</p>
          ) : (
            <ul className="nt-upgrade-list">
              {availableNodes.map((node) => (
                <li key={node.id} className="nt-upgrade-row">
                  <div className="nt-upgrade-row__info">
                    <strong>{node.id}</strong>
                    <span className="nt-field__hint">
                      {node.coord.lng.toFixed(5)}, {node.coord.lat.toFixed(5)}
                    </span>
                  </div>
                  <Button
                    variant="secondary"
                    onClick={() => onBuildGardu(node.coord, { nodeId: node.id }, garduCost)}
                    data-testid={`elec-build-gardu-node-${node.id}`}
                  >
                    {STR.elecGarduBuildAtNode} · {formatRupiah(garduCost)} · {garduDaysText}
                  </Button>
                </li>
              ))}
            </ul>
          )}
        </details>
      </section>

      {/* ── Sensor spasial ── */}
      <section className="nt-side-panel__section" data-testid="electrification-sensors">
        <div className="nt-section__row">
          <h3 className="nt-section__title">{STR.elecSensorsTitle}</h3>
          <span className="nt-badge nt-badge--muted">{state.sensors.length}</span>
        </div>
        {state.sensors.length === 0 ? (
          <p className="nt-field__hint">{STR.elecSensorsEmpty}</p>
        ) : (
          <ul className="nt-entity-list">
            {state.sensors.map((sensor) => {
              const removalCost = electrificationRemovalCostUi(sensor.buildCost ?? sensorCost);
              return (
                <li key={sensor.id} className="nt-entity-card" data-testid={`sensor-card-${sensor.id}`}>
                  <div className="nt-entity-card__head">
                    <strong>{sensor.name}</strong>
                    <span
                      className={`nt-badge${sensor.active ? '' : ' nt-badge--warning'}`}
                    >
                      {sensor.active
                        ? STR.contextSensorStatusActive
                        : sensor.constructionProjectId
                          ? STR.contextSensorStatusInstalling
                          : STR.contextSensorStatusInactive}
                    </span>
                  </div>
                  <p className="nt-entity-card__meta">
                    {STR.elecSensorKindLabel}: {sensorKindLabel(sensor.kind)} · {STR.elecSensorSegment}:{' '}
                    {sensor.segmentId ?? '-'}
                  </p>
                  {sensor.active ? (
                    <div className="nt-entity-card__actions">
                      <Button
                        variant="danger"
                        onClick={() =>
                          setConfirmTarget({
                            kind: 'sensor',
                            id: sensor.id,
                            name: sensor.name,
                            cost: removalCost,
                          })
                        }
                        data-testid={`elec-remove-sensor-card-${sensor.id}`}
                      >
                        {STR.elecSegRemoveSensor} ({formatRupiah(removalCost)})
                      </Button>
                    </div>
                  ) : null}
                </li>
              );
            })}
          </ul>
        )}
      </section>

      {confirmDialog}
    </aside>
  );
}
