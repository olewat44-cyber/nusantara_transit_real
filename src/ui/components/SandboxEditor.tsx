import type { SandboxOptions } from '../../engine/types';
import { formatNumber, formatRupiah } from '../format';
import { STR } from '../strings.id';
import { Slider } from './Slider';
import { Toggle } from './Toggle';

export interface SandboxEditorProps {
  readonly sandbox: SandboxOptions;
  readonly onChange: (patch: Partial<SandboxOptions>) => void;
}

/** Editor 15 opsi Sandbox (GDD §4.2). Dipakai di New Game dan Pengaturan. */
export function SandboxEditor({ sandbox, onChange }: SandboxEditorProps): React.JSX.Element {
  return (
    <div className="nt-sandbox-grid">
      <Toggle
        label={STR.sandboxUnlimitedMoney}
        checked={sandbox.unlimitedMoney}
        onChange={(value) => onChange({ unlimitedMoney: value })}
      />
      <label className="nt-field">
        <span className="nt-field__row">
          <span className="nt-field__label">{STR.sandboxCustomCash}</span>
          <span className="nt-field__value">{formatRupiah(sandbox.customCash)}</span>
        </span>
        <input
          className="nt-input"
          type="number"
          min={0}
          step={10}
          value={Math.round((sandbox.customCash / 1_000_000_000_000) * 10) / 10}
          aria-label={STR.sandboxCustomCash}
          onChange={(event) => {
            const triliun = Number(event.currentTarget.value);
            const safe = Number.isFinite(triliun) ? Math.max(0, triliun) * 1_000_000_000_000 : 0;
            onChange({ customCash: Math.round(safe) });
          }}
        />
        <span className="nt-field__hint">Triliun rupiah (T)</span>
      </label>
      <Toggle
        label={STR.sandboxOperationalRisks}
        checked={sandbox.operationalRisks}
        onChange={(value) => onChange({ operationalRisks: value })}
      />
      <Toggle
        label={STR.sandboxNaturalDisasters}
        checked={sandbox.naturalDisasters}
        onChange={(value) => onChange({ naturalDisasters: value })}
      />
      <Slider
        label={STR.sandboxDisasterFreqMult}
        value={sandbox.disasterFreqMult}
        min={0}
        max={3}
        step={0.1}
        displayValue={`${formatNumber(sandbox.disasterFreqMult, 1)}×`}
        onChange={(value) => onChange({ disasterFreqMult: value })}
      />
      <Slider
        label={STR.sandboxMinorFaultFreqMult}
        value={sandbox.minorFaultFreqMult}
        min={0}
        max={3}
        step={0.1}
        displayValue={`${formatNumber(sandbox.minorFaultFreqMult, 1)}×`}
        onChange={(value) => onChange({ minorFaultFreqMult: value })}
      />
      <Slider
        label={STR.sandboxDemandMult}
        value={sandbox.demandMult}
        min={0.5}
        max={3}
        step={0.1}
        displayValue={`${formatNumber(sandbox.demandMult, 1)}×`}
        onChange={(value) => onChange({ demandMult: value })}
      />
      <Toggle
        label={STR.sandboxDemandAlwaysFull}
        checked={sandbox.demandAlwaysFull}
        onChange={(value) => onChange({ demandAlwaysFull: value })}
      />
      <Toggle
        label={STR.sandboxSubsidies}
        checked={sandbox.subsidies}
        onChange={(value) => onChange({ subsidies: value })}
      />
      <Toggle
        label={STR.sandboxAllRegionsUnlocked}
        checked={sandbox.allRegionsUnlocked}
        onChange={(value) => onChange({ allRegionsUnlocked: value })}
      />
      <Toggle
        label={STR.sandboxFreeExpansion}
        checked={sandbox.freeExpansion}
        onChange={(value) => onChange({ freeExpansion: value })}
      />
      <Toggle
        label={STR.sandboxAutoResumeOnVisible}
        checked={sandbox.autoResumeOnVisible}
        onChange={(value) => onChange({ autoResumeOnVisible: value })}
      />
      <Toggle
        label={STR.sandboxInstantConstruction}
        checked={sandbox.instantConstruction}
        onChange={(value) => onChange({ instantConstruction: value })}
      />
      <Toggle
        label={STR.sandboxTrackCostsInfoOnly}
        checked={sandbox.trackCostsInfoOnly}
        onChange={(value) => onChange({ trackCostsInfoOnly: value })}
      />
      <Slider
        label={STR.sandboxMaxSpeed}
        value={sandbox.maxSpeed}
        min={0.5}
        max={8}
        step={0.5}
        displayValue={`${formatNumber(sandbox.maxSpeed, 1)}×`}
        onChange={(value) => onChange({ maxSpeed: value })}
      />
    </div>
  );
}
