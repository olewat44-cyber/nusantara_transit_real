import { useState } from 'react';
import {
  MAX_DEPOT_TRACKS,
  MAX_STATION_TRACKS,
  MIN_DEPOT_TRACKS,
  MIN_STATION_TRACKS,
  constructionTimeMult,
  depotBuildDays,
  depotBuildPrice,
  stationBuildDays,
  stationBuildPrice,
  projectPaceTicks,
  projectPaceOf,
} from '../../engine/balance';
import type { ProjectPace } from '../../engine/balance';
import type {
  Coord,
  DepotKind,
  GameState,
  RegionData,
  StationMode,
  TrackChainPlan,
  TrackStructureSelection,
  TrackTracks,
} from '../../engine/types';
import { Button } from '../components/Button';
import { ConfirmDialog } from '../components/ConfirmDialog';
import { Toggle } from '../components/Toggle';
import { formatCoord, formatNumber, formatRemainingDuration, formatRupiah } from '../format';
import { estimateUpgradeTrackUi } from './ContextPanel';
import {
  STRUCTURE_OPTIONS,
  formatEstimateDays,
  formatEstimateTicks,
  projectStatusLabel,
  structureLabel,
} from '../phase2Labels';
import { STR } from '../strings.id';

export type ConstructionBuildTool = 'none' | 'track' | 'station' | 'depot';

export interface ConstructionMenuProps {
  readonly state: GameState;
  readonly region: RegionData;
  readonly buildTool: ConstructionBuildTool;
  readonly buildStructure: TrackStructureSelection;
  readonly buildTracks: TrackTracks;
  readonly buildElectrified: boolean;
  readonly buildStationMode: StationMode;
  readonly buildDepotKind: DepotKind;
  readonly buildStationTracks: number;
  readonly buildDepotTracks: number;
  readonly trackWaypoints: ReadonlyArray<Coord>;
  readonly trackChainPlan: TrackChainPlan | null;
  readonly trackAutoSplit: boolean;
  readonly trackAngleSnap: boolean;
  readonly trackSnapHint: string | null;
  readonly onSelectTool: (tool: ConstructionBuildTool) => void;
  readonly onStructure: (structure: TrackStructureSelection) => void;
  readonly onTracks: (tracks: TrackTracks) => void;
  readonly onElectrified: (electrified: boolean) => void;
  readonly onStationMode: (mode: StationMode) => void;
  readonly onDepotKind: (kind: DepotKind) => void;
  readonly onStationTracks: (tracks: number) => void;
  readonly onDepotTracks: (tracks: number) => void;
  readonly onUndoTrackPoint: () => void;
  readonly onClearTrackDraft: () => void;
  readonly onConfirmTrack: () => void;
  readonly onTrackAutoSplit: (on: boolean) => void;
  readonly onTrackAngleSnap: (on: boolean) => void;
  readonly onCancelProject: (projectId: string) => void;
  readonly onUpgradeTrack: (segmentId: string, closeTrack: boolean, expectedCost: number) => void;
  readonly onDemolishTrack: (segmentId: string) => void;
  readonly showTerrainGrid: boolean;
  readonly showDistanceLabels: boolean;
  readonly showCurveRadius: boolean;
  readonly onShowTerrainGrid: (show: boolean) => void;
  readonly onShowDistanceLabels: (show: boolean) => void;
  readonly onShowCurveRadius: (show: boolean) => void;
  readonly onClose: () => void;
}

type ConstructionTab = 'track' | 'station' | 'depot' | 'upgrade';

const TOOLS: ReadonlyArray<{ readonly id: ConstructionTab; readonly label: string }> = [
  { id: 'track', label: STR.constructionTabTrack },
  { id: 'station', label: STR.constructionTabStation },
  { id: 'depot', label: STR.constructionTabDepot },
  { id: 'upgrade', label: STR.constructionTabUpgrade },
];

export function ConstructionMenu({
  state,
  region,
  buildTool,
  buildStructure,
  buildTracks,
  buildElectrified,
  buildStationMode,
  buildStationTracks,
  buildDepotTracks,
  trackWaypoints,
  trackChainPlan,
  trackAutoSplit,
  trackAngleSnap,
  trackSnapHint,
  onSelectTool,
  onStructure,
  onTracks,
  onElectrified,
  onStationMode,
  onStationTracks,
  onDepotTracks,
  onUndoTrackPoint,
  onClearTrackDraft,
  onConfirmTrack,
  onTrackAutoSplit,
  onTrackAngleSnap,
  onCancelProject,
  onUpgradeTrack,
  onDemolishTrack,
  showTerrainGrid,
  showDistanceLabels,
  showCurveRadius,
  onShowTerrainGrid,
  onShowDistanceLabels,
  onShowCurveRadius,
  onClose,
}: ConstructionMenuProps): React.JSX.Element {
  const [cancelTarget, setCancelTarget] = useState<string | null>(null);
  const [demolishTarget, setDemolishTarget] = useState<string | null>(null);
  const [tab, setTab] = useState<ConstructionTab>('track');
  const instant = state.sandbox.instantConstruction;
  const timeMult = constructionTimeMult(state.meta.difficulty);
  // Tempo proyek aktif (satu sumber dengan engine; save lama → default 'fast').
  const pace: ProjectPace = projectPaceOf(state);

  // Satu sumber biaya/waktu: kalkulator murni `balance.ts` (sama persis dengan engine).
  const stationTracks = Math.min(MAX_STATION_TRACKS, Math.max(MIN_STATION_TRACKS, buildStationTracks));
  const stationCost = stationBuildPrice(state.meta.difficulty, stationTracks);
  const stationDays = stationBuildDays(stationTracks) * timeMult;
  const depotTracks = Math.min(MAX_DEPOT_TRACKS, Math.max(MIN_DEPOT_TRACKS, buildDepotTracks));
  const depotCost = depotBuildPrice(depotTracks, state.meta.difficulty);
  const depotDays = depotBuildDays(depotTracks) * timeMult;
  const stationTrackChoices: number[] = [];
  for (let t = MIN_STATION_TRACKS; t <= MAX_STATION_TRACKS; t += 1) stationTrackChoices.push(t);
  const depotTrackChoices: number[] = [
    ...new Set([MIN_DEPOT_TRACKS, 8, 12, 18, MAX_DEPOT_TRACKS].filter((t) => t >= MIN_DEPOT_TRACKS && t <= MAX_DEPOT_TRACKS)),
  ].sort((a, b) => a - b);

  const activeSegments = state.segments.filter(
    (segment) => segment.status === 'active' || segment.status === 'constructing',
  );
  const running = state.constructionProjects.filter(
    (project) => project.status === 'queued' || project.status === 'active',
  );
  const finished = state.constructionProjects.filter(
    (project) => project.status === 'done' || project.status === 'cancelled',
  );
  const cancelProject = cancelTarget
    ? state.constructionProjects.find((project) => project.id === cancelTarget) ?? null
    : null;

  let hint: string = STR.constructionHintIdle;
  if (buildTool === 'track') {
    hint =
      trackWaypoints.length === 0
        ? STR.constructionHintTrack
        : trackWaypoints.length === 1
          ? STR.constructionHintTrackStart
          : STR.constructionHintTrackNext;
  } else if (buildTool === 'station') {
    hint = STR.constructionHintStation;
  } else if (buildTool === 'depot') {
    hint = STR.constructionHintDepot;
  }

  const lastWaypoint = trackWaypoints[trackWaypoints.length - 1] ?? null;
  const canConfirm = trackWaypoints.length >= 2 && trackChainPlan !== null && trackChainPlan.valid;

  return (
    <aside
      className="nt-side-panel nt-construction-panel"
      aria-label={STR.constructionTitle}
      data-testid="construction-menu"
      onWheel={(event) => event.stopPropagation()}
      onTouchMove={(event) => event.stopPropagation()}
    >
      <header className="nt-side-panel__header">
        <h2 className="nt-side-panel__title">{STR.constructionTitle}</h2>
        <button type="button" className="nt-side-panel__close" aria-label={STR.constructionClose} onClick={onClose}>
          ×
        </button>
      </header>

      <div className="nt-construction-panel__body">
      <section className="nt-side-panel__section">
        <h3 className="nt-section__title">{STR.constructionToolSection}</h3>
        <div className="nt-choice-row nt-choice-row--tabs" role="tablist">
          {TOOLS.map((tool) => (
            <button
              key={tool.id}
              type="button"
              role="tab"
              className={`nt-choice nt-choice--compact${tab === tool.id ? ' is-active' : ''}`}
              aria-selected={tab === tool.id}
              onClick={() => {
                setTab(tool.id);
                if (tool.id === 'upgrade') {
                  if (buildTool !== 'none') onSelectTool('none');
                  return;
                }
                onSelectTool(tool.id);
              }}
            >
              <strong>{tool.label}</strong>
            </button>
          ))}
        </div>
        {buildTool !== 'none' ? (
          <Button variant="ghost" block onClick={() => onSelectTool('none')} className="nt-side-panel__disable-tool">
            {STR.constructionToolNone}
          </Button>
        ) : null}
        <p className="nt-field__hint">{hint}</p>
      </section>

      {tab === 'track' ? (
        <section className="nt-side-panel__section" data-testid="construction-track-options">
          <h3 className="nt-section__title">{STR.constructionTrackOptions}</h3>

          <div className="nt-field">
            <span className="nt-field__label">{STR.constructionTracks}</span>
            <div className="nt-choice-row">
              <button
                type="button"
                className={`nt-choice nt-choice--compact${buildTracks === 1 ? ' is-active' : ''}`}
                aria-pressed={buildTracks === 1}
                onClick={() => onTracks(1)}
              >
                <strong>{STR.constructionSingleTrack}</strong>
              </button>
              <button
                type="button"
                className={`nt-choice nt-choice--compact${buildTracks === 2 ? ' is-active' : ''}`}
                aria-pressed={buildTracks === 2}
                onClick={() => onTracks(2)}
              >
                <strong>{STR.constructionDoubleTrack}</strong>
              </button>
            </div>
          </div>

          <label className="nt-field">
            <span className="nt-field__label">{STR.constructionStructure}</span>
            <select
              className="nt-input"
              value={buildStructure}
              onChange={(event) => onStructure(event.currentTarget.value as TrackStructureSelection)}
            >
              {STRUCTURE_OPTIONS.map((option) => (
                <option key={option} value={option}>
                  {structureLabel(option)}
                </option>
              ))}
            </select>
          </label>

          <Toggle
            label={`${STR.constructionElectrified} (${STR.constructionStage3Note})`}
            checked={buildElectrified}
            disabled
            onChange={onElectrified}
          />

          <Toggle
            label={STR.constructionAutoSplit}
            checked={trackAutoSplit}
            onChange={onTrackAutoSplit}
            hint={STR.constructionAutoSplitHint}
          />
          <Toggle
            label={STR.constructionAngleSnap}
            checked={trackAngleSnap}
            onChange={onTrackAngleSnap}
            hint={STR.constructionAngleSnapHint}
          />

          {trackWaypoints.length > 0 ? (
            <div className="nt-construction-start" data-testid="construction-waypoints">
              <p className="nt-field__hint">
                {STR.constructionWaypointCount}: {trackWaypoints.length}
                {lastWaypoint
                  ? ` · ${STR.constructionLastPoint}: ${formatCoord(lastWaypoint.lng, lastWaypoint.lat)}`
                  : ''}
              </p>
              {trackSnapHint ? <p className="nt-text--ok">{trackSnapHint}</p> : null}
              <div className="nt-entity-card__actions">
                <Button variant="ghost" onClick={onUndoTrackPoint} data-testid="construction-undo-waypoint">
                  {STR.constructionUndoPoint}
                </Button>
                <Button variant="ghost" onClick={onClearTrackDraft} data-testid="construction-clear-draft">
                  {STR.constructionClearDraft}
                </Button>
              </div>
            </div>
          ) : null}

          <div className="nt-preview-card" data-testid="construction-preview">
            <h4 className="nt-preview-card__title">{STR.constructionPreviewTitle}</h4>
            {trackChainPlan && trackChainPlan.segments.length > 0 ? (
              <>
                <dl className="nt-kv">
                  <dt>{STR.constructionPreviewLength}</dt>
                  <dd>
                    {formatNumber(trackChainPlan.lengthM, 0)} m
                    {trackChainPlan.segments.length > 1
                      ? ` (${String(trackChainPlan.segments.length)} ${STR.constructionChainSegments})`
                      : ''}
                  </dd>
                  {trackChainPlan.autoSplitCount > 0 ? (
                    <>
                      <dt>{STR.constructionAutoSplitShort}</dt>
                      <dd>
                        {STR.constructionAutoSplitResult} {String(trackChainPlan.segments.length)}{' '}
                        {STR.constructionChainSegments}
                      </dd>
                    </>
                  ) : null}
                  <dt>{STR.constructionTracks}</dt>
                  <dd>{trackChainPlan.tracks === 2 ? STR.contextDouble : STR.contextSingle}</dd>
                  <dt>{STR.constructionPreviewStructure}</dt>
                  <dd>
                    {trackChainPlan.segments.every((seg) => seg.structure === trackChainPlan.segments[0]?.structure)
                      ? structureLabel(trackChainPlan.segments[0]?.structure ?? 'atGrade')
                      : STR.structureAuto}
                  </dd>
                  <dt>{STR.constructionPreviewCost}</dt>
                  <dd>{formatRupiah(trackChainPlan.totalCost)}</dd>
                  <dt>{STR.constructionPreviewTime}</dt>
                  <dd>{formatEstimateTicks(
                    projectPaceTicks(trackChainPlan.totalDays, instant, pace),
                    instant,
                  )}</dd>
                  <dt>{STR.constructionPreviewSpeed}</dt>
                  <dd>{formatNumber(trackChainPlan.speedLimitKmh, 0)} km/jam</dd>
                  <dt>{STR.constructionPreviewCurve}</dt>
                  <dd>
                    {trackChainPlan.curveRadiusM === null
                      ? '-'
                      : `${formatNumber(trackChainPlan.curveRadiusM, 0)} m`}
                  </dd>
                </dl>
                {trackChainPlan.valid ? (
                  <p className="nt-text--ok" data-testid="construction-preview-valid">
                    {STR.constructionPreviewValid}
                  </p>
                ) : (
                  <div className="nt-issues" data-testid="construction-preview-issues">
                    <p className="nt-field__hint is-error">{STR.constructionPreviewIssues}</p>
                    <ul>
                      {trackChainPlan.issues.slice(0, 4).map((issue, index) => (
                        <li key={`${issue.code}-${String(index)}`}>{issue.message}</li>
                      ))}
                    </ul>
                  </div>
                )}
                <p className="nt-field__hint">{STR.constructionEstimateNote}</p>
                <Button
                  variant="primary"
                  block
                  disabled={!canConfirm}
                  onClick={onConfirmTrack}
                  data-testid="construction-confirm-track"
                >
                  {STR.constructionConfirmTrack}
                  {trackChainPlan.segments.length > 1 ? ` (${String(trackChainPlan.segments.length)})` : ''}
                </Button>
              </>
            ) : (
              <p className="nt-field__hint">
                {trackWaypoints.length > 0 ? STR.constructionPreviewNext : STR.constructionPreviewEmpty}
              </p>
            )}
          </div>
        </section>
      ) : null}

      {tab === 'station' ? (
        <section className="nt-side-panel__section" data-testid="construction-station-options">
          <h3 className="nt-section__title">{STR.constructionStationMode}</h3>
          <div className="nt-choice-row">
            <button
              type="button"
              className={`nt-choice nt-choice--compact${buildStationMode === 'KRL' ? ' is-active' : ''}`}
              aria-pressed={buildStationMode === 'KRL'}
              onClick={() => onStationMode('KRL')}
            >
              <strong>{STR.stationModeKrl}</strong>
            </button>
            <button
              type="button"
              className={`nt-choice nt-choice--compact${buildStationMode === 'KAJJ' ? ' is-active' : ''}`}
              aria-pressed={buildStationMode === 'KAJJ'}
              onClick={() => onStationMode('KAJJ')}
            >
              <strong>{STR.stationModeKajj}</strong>
            </button>
          </div>
          <div className="nt-field">
            <span className="nt-field__label">{STR.constructionStationTracks}</span>
            <div className="nt-choice-row" data-testid="construction-station-tracks">
              {stationTrackChoices.map((tracks) => (
                <button
                  key={tracks}
                  type="button"
                  className={`nt-choice nt-choice--compact${stationTracks === tracks ? ' is-active' : ''}`}
                  aria-pressed={stationTracks === tracks}
                  onClick={() => onStationTracks(tracks)}
                  data-testid={`construction-station-tracks-${tracks}`}
                >
                  <strong>{tracks}</strong>
                </button>
              ))}
            </div>
            <p className="nt-field__hint">{STR.constructionStationTracksHint}</p>
          </div>
          <p className="nt-field__hint" data-testid="construction-station-estimate">
            {STR.constructionCostLabel}: {formatRupiah(stationCost)} · {STR.constructionTimeLabel}:{' '}
            {formatEstimateDays(stationDays, instant, pace)}
          </p>
          <p className="nt-field__hint">{STR.constructionEstimateNote}</p>
          <p className="nt-field__hint nt-text--muted">
            {STR.hudContextRegion}: {region.metadata.nama}
          </p>
        </section>
      ) : null}

      {tab === 'depot' ? (
        <section className="nt-side-panel__section" data-testid="construction-depot-options">
          <h3 className="nt-section__title">{STR.constructionDepotTracks}</h3>
          <div className="nt-choice-row" data-testid="construction-depot-tracks">
            {depotTrackChoices.map((tracks) => (
              <button
                key={tracks}
                type="button"
                className={`nt-choice nt-choice--compact${depotTracks === tracks ? ' is-active' : ''}`}
                aria-pressed={depotTracks === tracks}
                onClick={() => onDepotTracks(tracks)}
                data-testid={`construction-depot-tracks-${tracks}`}
              >
                <strong>{tracks}</strong>
              </button>
            ))}
          </div>
          <label className="nt-field">
            <span className="nt-field__label">
              {STR.constructionDepotTracks} ({MIN_DEPOT_TRACKS}–{MAX_DEPOT_TRACKS})
            </span>
            <input
              className="nt-input"
              type="number"
              min={MIN_DEPOT_TRACKS}
              max={MAX_DEPOT_TRACKS}
              step={1}
              value={depotTracks}
              onChange={(event) => {
                const parsed = Number(event.currentTarget.value);
                if (Number.isFinite(parsed)) {
                  onDepotTracks(Math.min(MAX_DEPOT_TRACKS, Math.max(MIN_DEPOT_TRACKS, Math.round(parsed))));
                }
              }}
              data-testid="construction-depot-tracks-input"
            />
          </label>
          <p className="nt-field__hint">{STR.constructionDepotTracksHint}</p>
          <p className="nt-field__hint" data-testid="construction-depot-estimate">
            {STR.constructionCostLabel}: {formatRupiah(depotCost)} · {STR.constructionTimeLabel}:{' '}
            {formatEstimateDays(depotDays, instant, pace)} · {depotTracks} {STR.stationMgmtDepotTracksOf}
          </p>
          <p className="nt-field__hint">{STR.constructionEstimateNote}</p>
        </section>
      ) : null}

      {tab === 'upgrade' ? (
        <section className="nt-side-panel__section" data-testid="construction-upgrade-list">
          <h3 className="nt-section__title">{STR.constructionUpgradeListTitle}</h3>
          {activeSegments.length === 0 ? (
            <p className="nt-field__hint">{STR.constructionUpgradeListEmpty}</p>
          ) : (
            <ul className="nt-project-list">
              {activeSegments.map((segment) => {
                const est = estimateUpgradeTrackUi(segment, state.meta.difficulty, false);
                const demolishCost = Math.round(segment.buildCost * 0.1);
                const canUpgrade = segment.tracks === 1 && segment.upgrade === null && segment.usable;
                return (
                  <li key={segment.id} className="nt-project">
                    <div className="nt-project__head">
                      <strong className="nt-project__label">{segment.id}</strong>
                      <span className="nt-badge nt-badge--muted">
                        {segment.tracks === 2 ? STR.contextDouble : STR.contextSingle} ·{' '}
                        {structureLabel(segment.structure)}
                      </span>
                    </div>
                    <p className="nt-project__meta">
                      {formatNumber(segment.lengthM, 0)} m · {formatNumber(segment.speedLimitKmh, 0)} km/jam ·{' '}
                      {segment.connectedToStation ? STR.contextYes : STR.contextDisconnectedBadge}
                    </p>
                    <div className="nt-entity-card__actions">
                      {canUpgrade ? (
                        <Button
                          variant="secondary"
                          onClick={() => onUpgradeTrack(segment.id, false, est.cost)}
                          data-testid={`construction-upgrade-${segment.id}`}
                        >
                          {STR.constructionUpgradeOpen} · {formatRupiah(est.cost)} ·{' '}
                          {formatEstimateDays(est.days, instant, pace)}
                        </Button>
                      ) : null}
                      {segment.upgrade === null ? (
                        <Button
                          variant="danger"
                          onClick={() => setDemolishTarget(segment.id)}
                          data-testid={`construction-demolish-${segment.id}`}
                        >
                          {STR.contextSegmentDemolish} ({formatRupiah(demolishCost)})
                        </Button>
                      ) : null}
                    </div>
                  </li>
                );
              })}
            </ul>
          )}
        </section>
      ) : null}

      <section className="nt-side-panel__section" data-testid="construction-helper-layers">
        <h3 className="nt-section__title">{STR.constructionHelperLayers}</h3>
        <Toggle label={STR.constructionHelperGrid} checked={showTerrainGrid} onChange={onShowTerrainGrid} />
        <Toggle label={STR.constructionHelperDistance} checked={showDistanceLabels} onChange={onShowDistanceLabels} />
        <Toggle label={STR.constructionHelperRadius} checked={showCurveRadius} onChange={onShowCurveRadius} />
      </section>

      <section className="nt-side-panel__section" data-testid="construction-projects">
        <h3 className="nt-section__title">{STR.constructionProjectsTitle}</h3>
        {running.length === 0 ? (
          <p className="nt-field__hint">{STR.constructionProjectsEmpty}</p>
        ) : (
          <ul className="nt-project-list">
            {running.map((project) => (
              <li key={project.id} className="nt-project">
                <div className="nt-project__head">
                  <strong className="nt-project__label">{project.label}</strong>
                  <span
                    className={`nt-badge${project.status === 'queued' ? ' nt-badge--warning' : ' nt-badge--muted'}`}
                  >
                    {projectStatusLabel(project.status)}
                  </span>
                </div>
                <p className="nt-project__meta">
                  {STR.constructionProjectRemaining}: {formatRemainingDuration(project.remainingTicks)} ·{' '}
                  {formatRupiah(project.cost)}
                </p>
                {project.status === 'queued' ? (
                  <Button variant="ghost" onClick={() => setCancelTarget(project.id)}>
                    {STR.constructionProjectCancel}
                  </Button>
                ) : null}
              </li>
            ))}
          </ul>
        )}
        {finished.length > 0 ? (
          <p className="nt-field__hint">
            {STR.constructionProjectFinished}: {finished.length}
          </p>
        ) : null}
      </section>

      {demolishTarget ? (
        <ConfirmDialog
          title={STR.contextSegmentDemolishTitle}
          body={STR.contextSegmentDemolishBody}
          confirmLabel={STR.contextSegmentDemolish}
          cancelLabel={STR.commonCancel}
          danger
          onConfirm={() => {
            onDemolishTrack(demolishTarget);
            setDemolishTarget(null);
          }}
          onCancel={() => setDemolishTarget(null)}
        />
      ) : null}

      </div>

      {trackWaypoints.length >= 2 ? (
        <div className="nt-construction-sticky-actions" data-testid="construction-sticky-actions">
          <Button
            variant="primary"
            disabled={!canConfirm}
            onClick={onConfirmTrack}
            data-testid="construction-sticky-confirm"
          >
            {STR.constructionConfirmTrack}
          </Button>
          <div className="nt-construction-sticky-actions__row">
            <Button variant="ghost" onClick={onUndoTrackPoint} data-testid="construction-sticky-undo">
              {STR.constructionUndoPoint}
            </Button>
            <Button variant="ghost" onClick={onClearTrackDraft} data-testid="construction-sticky-cancel">
              {STR.constructionClearDraft}
            </Button>
          </div>
        </div>
      ) : null}

      {cancelProject ? (
        <ConfirmDialog
          title={STR.constructionProjectCancelTitle}
          body={`${STR.constructionProjectCancelBody} (${cancelProject.label})`}
          confirmLabel={STR.constructionProjectCancelYes}
          cancelLabel={STR.constructionProjectCancelNo}
          danger
          onConfirm={() => {
            onCancelProject(cancelProject.id);
            setCancelTarget(null);
          }}
          onCancel={() => setCancelTarget(null)}
        />
      ) : null}
    </aside>
  );
}
