import { useState } from 'react';
import { DEFAULT_PROJECT_PACE, DPR_LIMITS, MAX_SPEED, PROJECT_PACES } from '../../engine/balance';
import type { ProjectPace, TrainTimeScale } from '../../engine/balance';
import type { SandboxOptions } from '../../engine/types';
import { Button } from '../components/Button';
import { Modal } from '../components/Modal';
import { SandboxEditor } from '../components/SandboxEditor';
import { Slider } from '../components/Slider';
import { Toggle } from '../components/Toggle';
import { formatRemainingDuration, formatSpeed } from '../format';
import { STR } from '../strings.id';

export interface SettingsValues {
  readonly graphicsQuality: 'Rendah' | 'Sedang' | 'Tinggi';
  readonly maxSpeedLimit: number;
  readonly autoSaveEnabled: boolean;
  readonly autoPauseOnHidden: boolean;
  readonly autoResumeOnVisible: boolean;
}

export interface SettingsPanelProps {
  readonly settings: SettingsValues;
  readonly inGame: boolean;
  readonly sandboxMode: boolean;
  readonly sandbox: SandboxOptions | null;
  readonly storageWarning: string | null;
  /** Tempo proyek aktif (dari state permainan; default `fast`). */
  readonly projectPace?: ProjectPace;
  /** Jumlah proyek queued/active & sisa tick terpanjang untuk info ringkas. */
  readonly activeProjectCount?: number;
  readonly longestRemainingTicks?: number | null;
  readonly onSetProjectPace?: (pace: ProjectPace, rescaleActive: boolean) => void;
  readonly trainTimeScale?: TrainTimeScale;
  readonly onSetTrainTimeScale?: (scale: TrainTimeScale) => void;
  readonly onUpdate: (patch: Partial<SettingsValues>) => void;
  readonly onUpdateSandbox: (patch: Partial<SandboxOptions>) => void;
  readonly onClose: () => void;
}

const QUALITIES: ReadonlyArray<'Rendah' | 'Sedang' | 'Tinggi'> = ['Rendah', 'Sedang', 'Tinggi'];

/** Label & catatan tiap pilihan tempo proyek. */
const PACE_OPTIONS: Readonly<Record<ProjectPace, { readonly label: string; readonly note: string }>> = {
  fast: { label: STR.settingsPaceFast, note: STR.settingsPaceFastNote },
  normal: { label: STR.settingsPaceNormal, note: STR.settingsPaceNormalNote },
  realistic: { label: STR.settingsPaceRealistic, note: STR.settingsPaceRealisticNote },
};

export function SettingsPanel({
  settings,
  inGame,
  sandboxMode,
  sandbox,
  storageWarning,
  projectPace = DEFAULT_PROJECT_PACE,
  activeProjectCount = 0,
  longestRemainingTicks = null,
  onSetProjectPace,
  trainTimeScale = 'realistic',
  onSetTrainTimeScale,
  onUpdate,
  onUpdateSandbox,
  onClose,
}: SettingsPanelProps): React.JSX.Element {
  const [rescaleActive, setRescaleActive] = useState(true);
  return (
    <Modal title={STR.settingsTitle} onClose={onClose} testId="settings-panel">
      <section className="nt-section">
        <h3 className="nt-section__title">{STR.settingsGraphics}</h3>
        <div className="nt-choice-row nt-choice-row--three">
          {QUALITIES.map((quality) => (
            <button
              key={quality}
              type="button"
              className={`nt-choice${settings.graphicsQuality === quality ? ' is-active' : ''}`}
              aria-pressed={settings.graphicsQuality === quality}
              onClick={() => onUpdate({ graphicsQuality: quality })}
            >
              <strong>{quality}</strong>
              <span>DPR maks {DPR_LIMITS[quality]}×</span>
            </button>
          ))}
        </div>
        <p className="nt-field__hint">{STR.settingsGraphicsHint}</p>
      </section>

      <section className="nt-section">
        <Slider
          label={STR.settingsMaxSpeed}
          value={settings.maxSpeedLimit}
          min={1}
          max={MAX_SPEED}
          step={1}
          displayValue={formatSpeed(settings.maxSpeedLimit)}
          onChange={(value) => onUpdate({ maxSpeedLimit: value })}
        />
        <Toggle
          label={STR.settingsAutosave}
          checked={settings.autoSaveEnabled}
          disabled={storageWarning !== null && storageWarning.includes('IndexedDB')}
          onChange={(value) => onUpdate({ autoSaveEnabled: value })}
        />
        <Toggle
          label={STR.settingsAutoPause}
          checked={settings.autoPauseOnHidden}
          onChange={(value) => onUpdate({ autoPauseOnHidden: value })}
        />
        <Toggle
          label={STR.settingsAutoResume}
          checked={settings.autoResumeOnVisible}
          onChange={(value) => onUpdate({ autoResumeOnVisible: value })}
        />
      </section>

      {inGame ? (
        <section className="nt-section" data-testid="settings-train-scale">
          <h3 className="nt-section__title">{STR.settingsTrainScaleTitle}</h3>
          <div className="nt-choice-row nt-choice-row--three">
            {(['realistic', 'medium', 'fast'] as const).map((scale) => (
              <button
                key={scale}
                type="button"
                className={'nt-choice' + (trainTimeScale === scale ? ' is-active' : '')}
                aria-pressed={trainTimeScale === scale}
                onClick={() => onSetTrainTimeScale?.(scale)}
                data-testid={'settings-train-scale-' + scale}
              >
                <strong>
                  {scale === 'realistic'
                    ? STR.settingsTrainScaleRealistic
                    : scale === 'medium'
                      ? STR.settingsTrainScaleMedium
                      : STR.settingsTrainScaleFast}
                </strong>
                <span>
                  {scale === 'realistic'
                    ? STR.settingsTrainScaleRealisticNote
                    : scale === 'medium'
                      ? STR.settingsTrainScaleMediumNote
                      : STR.settingsTrainScaleFastNote}
                </span>
              </button>
            ))}
          </div>
          <p className="nt-field__hint">{STR.settingsTrainScaleHint}</p>
        </section>
      ) : null}

      {inGame ? (
        <section className="nt-section" data-testid="settings-project-pace">
          <h3 className="nt-section__title">{STR.settingsPaceTitle}</h3>
          <div className="nt-choice-row nt-choice-row--three">
            {PROJECT_PACES.map((pace) => (
              <button
                key={pace}
                type="button"
                className={`nt-choice${projectPace === pace ? ' is-active' : ''}`}
                aria-pressed={projectPace === pace}
                onClick={() => onSetProjectPace?.(pace, rescaleActive)}
                data-testid={`settings-pace-${pace}`}
              >
                <strong>{PACE_OPTIONS[pace].label}</strong>
                <span>{PACE_OPTIONS[pace].note}</span>
              </button>
            ))}
          </div>
          <Toggle
            label={STR.settingsPaceRescale}
            checked={rescaleActive}
            onChange={setRescaleActive}
          />
          <p className="nt-field__hint">{STR.settingsPaceRescaleHint}</p>
          <p className="nt-field__hint">{STR.settingsPaceHint}</p>
          {activeProjectCount > 0 && longestRemainingTicks !== null ? (
            <p className="nt-field__hint" data-testid="settings-pace-active-summary">
              {STR.constructionProjectsTitle}: {activeProjectCount} · {STR.constructionProjectRemaining}:{' '}
              {formatRemainingDuration(longestRemainingTicks)}
            </p>
          ) : null}
        </section>
      ) : null}

      {storageWarning ? <p className="nt-notice nt-notice--warning">{STR.settingsStorageWarning}</p> : null}

      {inGame && sandboxMode && sandbox ? (
        <section className="nt-section">
          <h3 className="nt-section__title">{STR.settingsSandboxTitle}</h3>
          <p className="nt-field__hint">{STR.settingsSandboxHint}</p>
          <SandboxEditor sandbox={sandbox} onChange={onUpdateSandbox} />
        </section>
      ) : null}

      <footer className="nt-card__footer">
        <Button variant="primary" onClick={onClose}>
          {STR.settingsClose}
        </Button>
      </footer>
    </Modal>
  );
}
