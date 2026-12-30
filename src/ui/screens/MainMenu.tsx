import { Button } from '../components/Button';
import { Modal } from '../components/Modal';
import { STR } from '../strings.id';

export interface MainMenuProps {
  readonly version: string;
  readonly dataStatus: 'placeholder-until-build' | 'real' | 'unknown';
  readonly attributionLines: ReadonlyArray<string>;
  readonly crashRecovery: { readonly slot: string; readonly gameDate: string } | null;
  readonly onNewGame: () => void;
  readonly onLoadGame: () => void;
  readonly onSettings: () => void;
  readonly onCredits: () => void;
  readonly onRecoverAutosave: () => void;
  readonly onDismissRecovery: () => void;
}

export function MainMenu({
  version,
  dataStatus,
  attributionLines,
  crashRecovery,
  onNewGame,
  onLoadGame,
  onSettings,
  onCredits,
  onRecoverAutosave,
  onDismissRecovery,
}: MainMenuProps): React.JSX.Element {
  return (
    <main className="nt-menu" data-testid="main-menu">
      <div className="nt-menu__panel">
        <p className="nt-menu__eyebrow">{STR.phaseLabel}</p>
        <h1 className="nt-menu__title">{STR.appTitle}</h1>
        <p className="nt-menu__subtitle">{STR.appSubtitle}</p>
        <p className="nt-menu__tagline">{STR.menuTagline}</p>

        <nav className="nt-menu__actions" aria-label="Menu utama">
          <Button variant="primary" block onClick={onNewGame}>
            {STR.menuNewGame}
          </Button>
          <Button block onClick={onLoadGame}>
            {STR.menuLoadGame}
          </Button>
          <Button block onClick={onSettings}>
            {STR.menuSettings}
          </Button>
          <Button block onClick={onCredits}>
            {STR.menuCredits}
          </Button>
        </nav>

        <footer className="nt-menu__footer">
          <div className="nt-menu__meta">
            <span>
              {STR.versionLabel} {version}
            </span>
            {dataStatus === 'placeholder-until-build' ? (
              <span className="nt-badge nt-badge--warning" title={STR.creditsPlaceholderNote}>
                {STR.hudPlaceholderBadge}
              </span>
            ) : null}
          </div>
          <ul className="nt-menu__attribution">
            {attributionLines.map((line) => (
              <li key={line}>{line}</li>
            ))}
          </ul>
        </footer>
      </div>

      {crashRecovery ? (
        <Modal
          title={STR.menuCrashTitle}
          size="sm"
          testId="crash-recovery-dialog"
          footer={
            <>
              <Button variant="ghost" onClick={onDismissRecovery}>
                {STR.menuCrashDismiss}
              </Button>
              <Button variant="primary" onClick={onRecoverAutosave}>
                {STR.menuCrashRecover}
              </Button>
            </>
          }
        >
          <p className="nt-text">{STR.menuCrashBody}</p>
          <p className="nt-text nt-text--muted">
            {STR.menuCrashAutosave}: <strong>{crashRecovery.slot}</strong> · {crashRecovery.gameDate}
          </p>
        </Modal>
      ) : null}
    </main>
  );
}
