import { STR } from '../strings.id';

export interface ToggleProps {
  readonly label: string;
  readonly checked: boolean;
  readonly disabled?: boolean;
  readonly hint?: string;
  readonly onChange: (checked: boolean) => void;
}

export function Toggle({ label, checked, disabled = false, hint, onChange }: ToggleProps): React.JSX.Element {
  return (
    <label className={`nt-field nt-field--toggle${disabled ? ' is-disabled' : ''}`}>
      <span className="nt-field__row">
        <span className="nt-field__label">{label}</span>
        <button
          type="button"
          role="switch"
          aria-checked={checked}
          aria-label={label}
          disabled={disabled}
          className={`nt-toggle${checked ? ' is-on' : ''}`}
          onClick={() => onChange(!checked)}
        >
          <span className="nt-toggle__knob" />
        </button>
      </span>
      <span className="nt-field__state">{checked ? STR.commonOn : STR.commonOff}</span>
      {hint ? <span className="nt-field__hint">{hint}</span> : null}
    </label>
  );
}
