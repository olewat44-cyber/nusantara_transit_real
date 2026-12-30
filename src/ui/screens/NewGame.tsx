import { useMemo, useState } from 'react';
import {
  COMPANY_NAME_DEFAULT,
  COMPANY_NAME_MAX_LEN,
  DIFFICULTY_BALANCE,
  DIFFICULTIES,
  type Difficulty,
} from '../../engine/balance';
import type { GameMode, SandboxOptions } from '../../engine/types';
import { Button } from '../components/Button';
import { SandboxEditor } from '../components/SandboxEditor';
import { formatRupiah } from '../format';
import { STR } from '../strings.id';

export interface NewGameValues {
  readonly mode: GameMode;
  readonly difficulty: Difficulty;
  readonly company: string;
  readonly seed: number | null;
  readonly sandbox: SandboxOptions;
}

export interface NewGameProps {
  readonly defaultSandbox: SandboxOptions;
  readonly starting: boolean;
  readonly onStart: (values: NewGameValues) => void;
  readonly onBack: () => void;
}

const DIFFICULTY_LABEL: Record<Difficulty, string> = {
  Easy: STR.newGameDifficultyEasy,
  Normal: STR.newGameDifficultyNormal,
  Hard: STR.newGameDifficultyHard,
};

export function NewGame({ defaultSandbox, starting, onStart, onBack }: NewGameProps): React.JSX.Element {
  const [mode, setMode] = useState<GameMode>('Normal');
  const [difficulty, setDifficulty] = useState<Difficulty>('Normal');
  const [company, setCompany] = useState<string>(COMPANY_NAME_DEFAULT);
  const [seedText, setSeedText] = useState<string>('');
  const [showSandbox, setShowSandbox] = useState<boolean>(false);
  const [sandbox, setSandbox] = useState<SandboxOptions>(defaultSandbox);

  const seedParse = useMemo((): { readonly valid: boolean; readonly value: number | null } => {
    const trimmed = seedText.trim();
    if (trimmed.length === 0) return { valid: true, value: null };
    if (!/^\d+$/.test(trimmed)) return { valid: false, value: null };
    const parsed = Number(trimmed);
    if (!Number.isSafeInteger(parsed)) return { valid: false, value: null };
    return { valid: true, value: parsed >>> 0 };
  }, [seedText]);

  const companyClean = company.trim().slice(0, COMPANY_NAME_MAX_LEN);
  const canStart = !starting && seedParse.valid;
  const initialMoney = mode === 'Sandbox' ? (sandbox.unlimitedMoney ? sandbox.customCash : DIFFICULTY_BALANCE[difficulty].initialMoney) : DIFFICULTY_BALANCE[difficulty].initialMoney;

  const handleStart = (): void => {
    if (!canStart) return;
    onStart({
      mode,
      difficulty: mode === 'Normal' ? difficulty : 'Normal',
      company: companyClean.length > 0 ? companyClean : COMPANY_NAME_DEFAULT,
      seed: seedParse.value,
      sandbox,
    });
  };

  return (
    <main className="nt-screen" data-testid="new-game-screen">
      <div className="nt-card nt-card--wide">
        <header className="nt-card__header">
          <h1 className="nt-card__title">{STR.newGameTitle}</h1>
        </header>

        <section className="nt-section" aria-label={STR.newGameMode}>
          <h2 className="nt-section__title">{STR.newGameMode}</h2>
          <div className="nt-choice-row">
            <button
              type="button"
              className={`nt-choice${mode === 'Normal' ? ' is-active' : ''}`}
              aria-pressed={mode === 'Normal'}
              onClick={() => setMode('Normal')}
            >
              <strong>{STR.newGameModeNormal}</strong>
              <span>{STR.newGameModeNormalDesc}</span>
            </button>
            <button
              type="button"
              className={`nt-choice${mode === 'Sandbox' ? ' is-active' : ''}`}
              aria-pressed={mode === 'Sandbox'}
              onClick={() => setMode('Sandbox')}
            >
              <strong>{STR.newGameModeSandbox}</strong>
              <span>{STR.newGameModeSandboxDesc}</span>
            </button>
          </div>
        </section>

        <section className="nt-section" aria-label={STR.newGameDifficulty}>
          <h2 className="nt-section__title">{STR.newGameDifficulty}</h2>
          <div className="nt-choice-row nt-choice-row--three">
            {DIFFICULTIES.map((item) => (
              <button
                key={item}
                type="button"
                className={`nt-choice${difficulty === item ? ' is-active' : ''}`}
                aria-pressed={difficulty === item}
                disabled={mode !== 'Normal'}
                onClick={() => setDifficulty(item)}
              >
                <strong>{DIFFICULTY_LABEL[item]}</strong>
                <span>{formatRupiah(DIFFICULTY_BALANCE[item].initialMoney)}</span>
              </button>
            ))}
          </div>
          {mode !== 'Normal' ? <p className="nt-field__hint">{STR.newGameDifficultyHint}</p> : null}
        </section>

        <section className="nt-section nt-grid-2" aria-label={STR.newGameCompany}>
          <label className="nt-field">
            <span className="nt-field__label">{STR.newGameCompany}</span>
            <input
              className="nt-input"
              type="text"
              value={company}
              maxLength={COMPANY_NAME_MAX_LEN}
              placeholder={STR.newGameCompanyPlaceholder}
              onChange={(event) => setCompany(event.currentTarget.value)}
            />
            <span className="nt-field__hint">{STR.newGameCompanyHint}</span>
          </label>
          <label className="nt-field">
            <span className="nt-field__label">{STR.newGameSeed}</span>
            <input
              className="nt-input"
              type="text"
              inputMode="numeric"
              value={seedText}
              placeholder={STR.newGameSeedPlaceholder}
              onChange={(event) => setSeedText(event.currentTarget.value.replace(/[^\d]/g, ''))}
            />
            <span className={`nt-field__hint${seedParse.valid ? '' : ' is-error'}`}>
              {seedParse.valid ? STR.newGameSeedHint : 'Seed harus berupa bilangan bulat 0–4294967295.'}
            </span>
          </label>
        </section>

        {mode === 'Sandbox' ? (
          <section className="nt-section" aria-label={STR.newGameSandboxTitle}>
            <div className="nt-section__row">
              <h2 className="nt-section__title">{STR.newGameSandboxTitle}</h2>
              <Button variant="ghost" onClick={() => setShowSandbox((value) => !value)} aria-expanded={showSandbox}>
                {showSandbox ? 'Sembunyikan' : 'Tampilkan'}
              </Button>
            </div>
            {showSandbox ? (
              <SandboxEditor sandbox={sandbox} onChange={(patch) => setSandbox((prev) => ({ ...prev, ...patch }))} />
            ) : null}
          </section>
        ) : null}

        <p className="nt-text nt-text--muted">
          Modal awal: <strong>{mode === 'Sandbox' && sandbox.unlimitedMoney ? '∞ (uang tak terbatas)' : formatRupiah(initialMoney)}</strong>
        </p>

        <footer className="nt-card__footer">
          <Button variant="ghost" onClick={onBack} disabled={starting}>
            {STR.newGameBack}
          </Button>
          <Button variant="primary" onClick={handleStart} disabled={!canStart}>
            {starting ? STR.newGameStarting : STR.newGameStart}
          </Button>
        </footer>
      </div>
    </main>
  );
}
