import { useState } from 'react';
import { Button } from '../components/Button';
import { ConfirmDialog } from '../components/ConfirmDialog';
import { Modal } from '../components/Modal';
import {
  formatBytes,
  formatChecksumShort,
  formatPlayTime,
  formatRealTimestamp,
} from '../format';
import { STR } from '../strings.id';

export interface SaveRowInfo {
  readonly slot: string;
  readonly kind: 'auto' | 'manual' | 'quick';
  readonly name: string;
  readonly updatedAt: number;
  readonly gameDate: string;
  readonly mode: string;
  readonly difficulty: string;
  readonly playTimeSec: number;
  readonly checksum: string;
  readonly sizeBytes: number;
  readonly compressed: boolean;
}

export interface SaveLoadResult {
  readonly ok: boolean;
  /** true bila slot berisi save tetapi gagal dimuat/validasi (save TIDAK dihapus). */
  readonly corrupt: boolean;
  readonly message: string;
}

export interface SaveLoadPanelProps {
  readonly saves: ReadonlyArray<SaveRowInfo>;
  readonly manualSlots: ReadonlyArray<string>;
  readonly autoSlots: ReadonlyArray<string>;
  readonly quickSlot: string;
  readonly inGame: boolean;
  readonly onSave: (slot: string) => Promise<{ ok: boolean; message?: string }>;
  readonly onLoad: (slot: string) => Promise<SaveLoadResult>;
  readonly onDelete: (slot: string) => Promise<void>;
  readonly onRecoverAutosave: () => Promise<boolean>;
  readonly onClose: () => void;
}

function slotLabel(slot: string): string {
  if (slot === 'quick') return 'Quick Save';
  if (slot.startsWith('auto-')) return `Autosave ${slot.slice(-1)}`;
  const num = slot.replace('slot-', '');
  return `Slot ${num}`;
}

export function SaveLoadPanel({
  saves,
  manualSlots,
  autoSlots,
  quickSlot,
  inGame,
  onSave,
  onLoad,
  onDelete,
  onRecoverAutosave,
  onClose,
}: SaveLoadPanelProps): React.JSX.Element {
  const [busySlot, setBusySlot] = useState<string | null>(null);
  const [confirmDelete, setConfirmDelete] = useState<string | null>(null);
  const [corrupt, setCorrupt] = useState<{ readonly slot: string; readonly message: string } | null>(null);
  const [saveError, setSaveError] = useState<string | null>(null);

  const bySlot = new Map(saves.map((save) => [save.slot, save] as const));
  const hasAnyAutosave = autoSlots.some((slot) => bySlot.has(slot));

  const doSave = async (slot: string): Promise<void> => {
    setBusySlot(slot);
    setSaveError(null);
    try {
      const result = await onSave(slot);
      if (!result.ok) {
        setSaveError(result.message ?? STR.toastSaveFailed);
      }
    } catch (error) {
      setSaveError(error instanceof Error ? `${error.name}: ${error.message}` : String(error));
    } finally {
      setBusySlot(null);
    }
  };

  const doLoad = async (slot: string): Promise<void> => {
    setBusySlot(slot);
    try {
      const result = await onLoad(slot);
      if (!result.ok && result.corrupt) {
        setCorrupt({ slot, message: result.message });
      }
    } finally {
      setBusySlot(null);
    }
  };

  const doDelete = async (slot: string): Promise<void> => {
    setBusySlot(slot);
    try {
      await onDelete(slot);
    } finally {
      setBusySlot(null);
      setConfirmDelete(null);
    }
  };

  const doRecover = async (): Promise<void> => {
    setBusySlot('recover');
    try {
      const ok = await onRecoverAutosave();
      if (ok) onClose();
      else setCorrupt(null);
    } finally {
      setBusySlot(null);
    }
  };

  const renderSlot = (slot: string, allowSave: boolean): React.JSX.Element => {
    const save = bySlot.get(slot);
    const busy = busySlot === slot;
    return (
      <li key={slot} className={`nt-slot${save ? '' : ' is-empty'}`} data-testid={`slot-${slot}`}>
        <div className="nt-slot__head">
          <strong className="nt-slot__name">{slotLabel(slot)}</strong>
          {save ? (
            <span className="nt-badge nt-badge--muted">
              {save.mode}
              {save.mode === 'Normal' ? ` · ${save.difficulty}` : ''}
            </span>
          ) : (
            <span className="nt-badge nt-badge--muted">{STR.saveLoadEmpty}</span>
          )}
        </div>
        {save ? (
          <dl className="nt-slot__meta">
            <div>
              <dt>{STR.saveLoadDate}</dt>
              <dd>{save.gameDate}</dd>
            </div>
            <div>
              <dt>{STR.saveLoadSize}</dt>
              <dd>
                {formatBytes(save.sizeBytes)} {save.compressed ? '(gzip)' : '(mentah)'}
              </dd>
            </div>
            <div>
              <dt>{STR.saveLoadChecksum}</dt>
              <dd title={save.checksum}>{formatChecksumShort(save.checksum)}</dd>
            </div>
            <div>
              <dt>{STR.saveLoadPlayTime}</dt>
              <dd>{formatPlayTime(save.playTimeSec)}</dd>
            </div>
            <div>
              <dt>Diperbarui</dt>
              <dd>{formatRealTimestamp(save.updatedAt)}</dd>
            </div>
          </dl>
        ) : null}
        <div className="nt-slot__actions">
          {allowSave ? (
            <Button variant="primary" disabled={!inGame || busy} onClick={() => void doSave(slot)} title={!inGame ? STR.saveLoadNotInGame : undefined}>
              {STR.saveLoadSave}
            </Button>
          ) : null}
          <Button disabled={!save || busy} onClick={() => void doLoad(slot)}>
            {STR.saveLoadLoad}
          </Button>
          <Button variant="ghost" disabled={!save || busy} onClick={() => setConfirmDelete(slot)}>
            {STR.saveLoadDelete}
          </Button>
        </div>
      </li>
    );
  };

  return (
    <>
      <Modal title={STR.saveLoadTitle} size="lg" onClose={onClose} testId="saveload-panel">
        {!inGame ? <p className="nt-notice">{STR.saveLoadNotInGame}</p> : null}
        {saveError ? (
          <p className="nt-notice nt-notice--error">
            {STR.toastSaveFailed} {saveError}
          </p>
        ) : null}

        <section className="nt-section">
          <h3 className="nt-section__title">{STR.saveLoadManual}</h3>
          <ul className="nt-slot-list">{manualSlots.map((slot) => renderSlot(slot, true))}</ul>
        </section>

        <section className="nt-section">
          <h3 className="nt-section__title">{STR.saveLoadQuick}</h3>
          <ul className="nt-slot-list">{renderSlot(quickSlot, true)}</ul>
        </section>

        <section className="nt-section">
          <h3 className="nt-section__title">{STR.saveLoadAuto}</h3>
          <ul className="nt-slot-list nt-slot-list--auto">{autoSlots.map((slot) => renderSlot(slot, false))}</ul>
        </section>

        <footer className="nt-card__footer">
          {hasAnyAutosave ? (
            <Button variant="ghost" disabled={busySlot !== null} onClick={() => void doRecover()}>
              {STR.saveLoadCorruptRecover}
            </Button>
          ) : null}
          <Button onClick={onClose}>{STR.saveLoadClose}</Button>
        </footer>
      </Modal>

      {confirmDelete ? (
        <ConfirmDialog
          title={STR.saveLoadDeleteTitle}
          body={`${STR.saveLoadDeleteBody} (${slotLabel(confirmDelete)})`}
          confirmLabel={STR.saveLoadDeleteYes}
          cancelLabel={STR.saveLoadDeleteNo}
          danger
          onConfirm={() => void doDelete(confirmDelete)}
          onCancel={() => setConfirmDelete(null)}
        />
      ) : null}

      {corrupt ? (
        <Modal
          title={STR.saveLoadCorruptTitle}
          size="sm"
          testId="corrupt-save-dialog"
          footer={
            <>
              <Button variant="ghost" onClick={() => setCorrupt(null)}>
                {STR.saveLoadCorruptClose}
              </Button>
              <Button variant="primary" disabled={!hasAnyAutosave || busySlot !== null} onClick={() => void doRecover()}>
                {STR.saveLoadCorruptRecover}
              </Button>
            </>
          }
        >
          <p className="nt-text">{STR.saveLoadCorruptBody}</p>
          <p className="nt-text nt-text--muted">
            {slotLabel(corrupt.slot)}: {corrupt.message}
          </p>
          {!hasAnyAutosave ? <p className="nt-notice nt-notice--warning">{STR.saveLoadNoAutosave}</p> : null}
        </Modal>
      ) : null}
    </>
  );
}
