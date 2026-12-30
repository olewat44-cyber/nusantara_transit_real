export interface SliderProps {
  readonly label: string;
  readonly value: number;
  readonly min: number;
  readonly max: number;
  readonly step: number;
  readonly displayValue?: string;
  readonly disabled?: boolean;
  readonly hint?: string;
  readonly onChange: (value: number) => void;
}

export function Slider({
  label,
  value,
  min,
  max,
  step,
  displayValue,
  disabled = false,
  hint,
  onChange,
}: SliderProps): React.JSX.Element {
  return (
    <label className={`nt-field${disabled ? ' is-disabled' : ''}`}>
      <span className="nt-field__row">
        <span className="nt-field__label">{label}</span>
        <span className="nt-field__value">{displayValue ?? String(value)}</span>
      </span>
      <input
        className="nt-slider"
        type="range"
        min={min}
        max={max}
        step={step}
        value={value}
        disabled={disabled}
        onChange={(event) => onChange(Number(event.currentTarget.value))}
      />
      {hint ? <span className="nt-field__hint">{hint}</span> : null}
    </label>
  );
}
