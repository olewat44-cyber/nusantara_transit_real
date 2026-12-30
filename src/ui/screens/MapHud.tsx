import { useEffect, useRef, useState } from 'react';
import type { ReactNode } from 'react';
import {
  DIFFICULTY_BALANCE,
  MAX_SPEED,
  MIN_SPEED,
  SPEED_PRESETS,
  SPEED_SLIDER_STEP,
} from '../../engine/balance';
import type { GameState, RegionData } from '../../engine/types';
import { Button } from '../components/Button';
import { Toggle } from '../components/Toggle';
import { formatCoord, formatGameDate, formatNumber, formatRupiah, formatSpeed } from '../format';
import { STR } from '../strings.id';

export interface HudBudgetEnvelopeLine {
  readonly key: string;
  readonly budget: number;
  readonly spent: number;
  readonly remaining: number;
  readonly fraction: number;
  readonly overBudget: boolean;
}

export interface HudDerived {
  readonly netWorth: number | null;
  readonly totalAssets: number;
  readonly totalDebt: number;
  readonly totalDepotSlots: number;
  readonly activeProjectCount: number;
  readonly stationConnectedToDepot: Readonly<Record<string, boolean>>;
  readonly budgetEnvelope: ReadonlyArray<HudBudgetEnvelopeLine>;
}

export interface HudSnapshot {
  readonly state: GameState;
  readonly paused: boolean;
  readonly speed: number;
  readonly derived: HudDerived;
}

export interface HudSettings {
  readonly maxSpeedLimit: number;
  readonly graphicsQuality: 'Rendah' | 'Sedang' | 'Tinggi';
}

export interface HudCamera {
  readonly zoom: number;
  readonly pitch: number;
  readonly bearing: number;
  readonly is3D: boolean;
  readonly isFallback2D: boolean;
  readonly detailZoomReached: boolean;
}

export interface HudSelection {
  readonly layer: string;
  readonly name: string | null;
  readonly lng: number;
  readonly lat: number;
  readonly properties: Record<string, unknown>;
}

export interface HudDebugStats {
  readonly tickMs: number;
  readonly ticksPerSec: number;
  readonly snapshotHz: number;
  readonly fps: number;
}

export interface MapHudProps {
  readonly snapshot: HudSnapshot;
  readonly region: RegionData;
  readonly camera: HudCamera;
  readonly selection: HudSelection | null;
  readonly settings: HudSettings;
  readonly debugMode: boolean;
  readonly spikeEnabled: boolean;
  readonly debugStats: HudDebugStats | null;
  readonly constructionOpen: boolean;
  readonly stationMgmtOpen: boolean;
  readonly electrificationOpen: boolean;
  readonly ppkaOpen: boolean;
  readonly onTogglePpka: () => void;
  readonly fleetOpen: boolean;
  readonly onToggleFleet: () => void;
  readonly showSignalingDetail: boolean;
  readonly onToggleSignalingDetail: (show: boolean) => void;
  readonly onToggleConstruction: () => void;
  readonly onToggleStationMgmt: () => void;
  readonly onToggleElectrification: () => void;
  readonly contextPanel?: ReactNode;
  /** Tahap 4B1-FIX: kartu info kereta tampil di slot kolom kanan yang sama (menggantikan panel konteks). */
  readonly trainInfoCard?: ReactNode;
  /** Saat panel inspeksi (rel/depo) terbuka: sembunyikan kartu KONTEKS PETA agar tinggi penuh. */
  readonly inspectorActive?: boolean;
  readonly onTogglePause: () => void;
  readonly onSpeed: (speed: number) => void;
  readonly onOpenPanel: (panel: 'settings' | 'saveload' | 'credits' | 'pause') => void;
  readonly onResetCamera: () => void;
  readonly onZoom: (delta: number) => void;
  readonly onRotate: (deg: number) => void;
  readonly onTilt: (deg: number) => void;
  readonly onToggleSpike: () => void;
}

const LOCKED_MENU: ReadonlyArray<{ readonly id: string; readonly label: string }> = [
  { id: 'passengers', label: STR.stagePassengers },
  { id: 'economy', label: STR.stageEconomy },
  { id: 'regions', label: STR.stageRegions },
];

const LAYER_LABELS: Readonly<Record<string, string>> = {
  land: 'Daratan',
  water: 'Perairan',
  green: 'Kawasan hijau',
  urban: 'Kawasan perkotaan',
  roads: 'Jalan raya',
  admin: 'Batas administrasi',
  rail_existing: 'Rel eksisting (referensi)',
  zones: 'Zona wilayah',
};

function useFps(enabled: boolean): number {
  const [fps, setFps] = useState(0);
  useEffect(() => {
    if (!enabled) {
      setFps(0);
      return undefined;
    }
    let raf = 0;
    let frames = 0;
    let windowStart = performance.now();
    const loop = (now: number): void => {
      frames += 1;
      const elapsed = now - windowStart;
      if (elapsed >= 500) {
        setFps(Math.round((frames / elapsed) * 1000));
        frames = 0;
        windowStart = now;
      }
      raf = requestAnimationFrame(loop);
    };
    raf = requestAnimationFrame(loop);
    return () => cancelAnimationFrame(raf);
  }, [enabled]);
  return fps;
}

function selectionValue(selection: HudSelection): string {
  const { properties } = selection;
  if (selection.layer === 'zones') {
    return `${STR.hudContextPopulation}: ${formatNumber(Number(properties['population'] ?? 0))} · ${STR.hudContextElevation}: ${formatNumber(Number(properties['elevationM'] ?? 0), 1)} m`;
  }
  if (selection.layer === 'roads') {
    return `${STR.hudContextLayer}: ${LAYER_LABELS['roads'] ?? 'roads'} · ${String(properties['roadClass'] ?? '-')}`;
  }
  if (selection.layer === 'rail_existing') return 'Referensi visual saja (bukan milik pemain)';
  if (selection.layer === 'admin') return `${String(properties['adminLevel'] ?? '')} · ${selection.name ?? '-'}`;
  return selection.name ?? '-';
}

export function MapHud({
  snapshot,
  region,
  camera,
  selection,
  settings,
  debugMode,
  spikeEnabled,
  debugStats,
  constructionOpen,
  stationMgmtOpen,
  electrificationOpen,
  ppkaOpen,
  onTogglePpka,
  fleetOpen,
  onToggleFleet,
  showSignalingDetail,
  onToggleSignalingDetail,
  onToggleConstruction,
  onToggleStationMgmt,
  onToggleElectrification,
  contextPanel,
  trainInfoCard,
  inspectorActive = false,
  onTogglePause,
  onSpeed,
  onOpenPanel,
  onResetCamera,
  onZoom,
  onRotate,
  onTilt,
  onToggleSpike,
}: MapHudProps): React.JSX.Element {
  const fps = useFps(debugMode);
  const state = snapshot.state;
  const unlimited = state.meta.mode === 'Sandbox' && state.sandbox.unlimitedMoney;
  const cashText = unlimited ? STR.hudInfinity : formatRupiah(state.cash);
  const netWorthText =
    snapshot.derived.netWorth === null ? STR.hudInfinity : formatRupiah(snapshot.derived.netWorth);
  const speedLimit = Math.min(MAX_SPEED, Math.max(1, settings.maxSpeedLimit));
  const warningCount = state.activeEvents.filter((event) => !event.resolved).length;
  const sources = region.sources.sources;
  const activeSources = sources.filter((source) => source.peran === 'aktif');
  const referenceSources = sources.filter((source) => source.peran !== 'aktif');
  const isPlaceholder = region.meta.dataStatus === 'placeholder-until-build';

  const sliderRef = useRef<HTMLInputElement | null>(null);
  void sliderRef;

  return (
    <>
      {/* ── Bilah atas ── */}
      <header className="nt-hud-top" data-testid="hud-top">
        <div className="nt-hud-top__group nt-hud-top__brand">
          <strong className="nt-hud-company">{state.meta.company}</strong>
          <span className="nt-badge">{state.meta.mode}</span>
          {state.meta.mode === 'Normal' ? (
            <span className="nt-badge nt-badge--muted">{state.meta.difficulty}</span>
          ) : null}
        </div>

        <div className="nt-hud-top__group nt-hud-top__stats">
          <div className="nt-stat">
            <span className="nt-stat__label">{STR.hudCash}</span>
            <span className="nt-stat__value" data-testid="hud-cash">
              {cashText}
            </span>
          </div>
          <div className="nt-stat">
            <span className="nt-stat__label">{STR.hudNetWorth}</span>
            <span className="nt-stat__value">{netWorthText}</span>
          </div>
          {state.meta.mode === 'Normal' && !unlimited ? (
            <div className="nt-stat nt-stat--hint">
              <span className="nt-stat__label">Modal awal</span>
              <span className="nt-stat__value nt-stat__value--muted">
                {formatRupiah(DIFFICULTY_BALANCE[state.meta.difficulty].initialMoney)}
              </span>
            </div>
          ) : null}
        </div>

        <div className="nt-hud-top__group nt-hud-top__date" data-testid="hud-date">
          {formatGameDate(state.time)}
        </div>

        <div className="nt-hud-top__group nt-hud-speed" aria-label={STR.hudSpeed}>
          <Button
            variant={snapshot.paused ? 'primary' : 'secondary'}
            onClick={onTogglePause}
            title="Space"
            data-testid="hud-pause"
          >
            {snapshot.paused ? STR.hudResume : STR.hudPause}
          </Button>
          {SPEED_PRESETS.filter((preset) => preset <= speedLimit).map((preset) => (
            <Button
              key={preset}
              variant="ghost"
              active={!snapshot.paused && Math.abs(snapshot.speed - preset) < 0.01}
              onClick={() => onSpeed(preset)}
              disabled={snapshot.paused}
              title={`${formatSpeed(preset)}`}
            >
              {formatSpeed(preset)}
            </Button>
          ))}
          <input
            className="nt-slider nt-slider--speed"
            type="range"
            aria-label={STR.hudSpeed}
            min={MIN_SPEED}
            max={speedLimit}
            step={SPEED_SLIDER_STEP}
            value={Math.min(speedLimit, Math.max(MIN_SPEED, snapshot.speed))}
            onChange={(event) => onSpeed(Number(event.currentTarget.value))}
          />
          <span className="nt-hud-speed__value">{formatSpeed(snapshot.speed)}</span>
        </div>

        <div className="nt-hud-top__group nt-hud-top__badges">
          <span
            className={`nt-badge${warningCount > 0 ? ' nt-badge--danger' : ''}`}
            title={STR.hudWarnings}
            data-testid="hud-warnings"
          >
            {STR.hudWarnings}: {warningCount}
          </span>
          <span className="nt-badge nt-badge--mode" data-testid="hud-mode-badge" title={camera.isFallback2D ? STR.hudFallback2D : undefined}>
            {camera.is3D && !camera.isFallback2D ? STR.hudMode3D : STR.hudMode2D}
          </span>
        </div>
      </header>

      {/* ── Bilah kiri ── */}
      <nav className="nt-hud-left" aria-label="Menu permainan" data-testid="hud-left">
        <Button block onClick={() => onOpenPanel('saveload')}>
          {STR.hudSaveLoad}
        </Button>
        <Button block onClick={() => onOpenPanel('settings')}>
          {STR.hudSettings}
        </Button>
        <Button block onClick={onResetCamera} title={STR.hudResetCamera}>
          {STR.hudResetCamera}
        </Button>

        <div className="nt-hud-left__divider" />

        <div className="nt-hud-camera" role="group" aria-label="Kontrol kamera">
          <Button variant="ghost" onClick={() => onZoom(0.75)} title={STR.hudZoomIn}>
            +
          </Button>
          <Button variant="ghost" onClick={() => onZoom(-0.75)} title={STR.hudZoomOut}>
            −
          </Button>
          <Button variant="ghost" onClick={() => onRotate(-15)} title={STR.hudRotateLeft}>
            ⟲
          </Button>
          <Button variant="ghost" onClick={() => onRotate(15)} title={STR.hudRotateRight}>
            ⟳
          </Button>
          <Button
            variant="ghost"
            onClick={() => onTilt(10)}
            title={camera.isFallback2D ? STR.hudFallback2D : STR.hudTiltDown}
            disabled={camera.isFallback2D}
          >
            ⤒
          </Button>
          <Button
            variant="ghost"
            onClick={() => onTilt(-10)}
            title={camera.isFallback2D ? STR.hudFallback2D : STR.hudTiltUp}
            disabled={camera.isFallback2D}
          >
            ⤓
          </Button>
        </div>

        <div className="nt-hud-left__divider" />

        <div className="nt-hud-left__phase2">
          <Button
            block
            variant={constructionOpen ? 'primary' : 'secondary'}
            active={constructionOpen}
            aria-pressed={constructionOpen}
            title={STR.hudBuildTrackTitle}
            onClick={onToggleConstruction}
            data-testid="hud-menu-construction"
          >
            {STR.stageBuildTrack}
          </Button>
          <Button
            block
            variant={stationMgmtOpen ? 'primary' : 'secondary'}
            active={stationMgmtOpen}
            aria-pressed={stationMgmtOpen}
            title={STR.hudStationsTitle}
            onClick={onToggleStationMgmt}
            data-testid="hud-menu-stations"
          >
            {STR.stageStations}
          </Button>
          <Button
            block
            variant={electrificationOpen ? 'primary' : 'secondary'}
            active={electrificationOpen}
            aria-pressed={electrificationOpen}
            title={STR.hudElectrificationTitle}
            onClick={onToggleElectrification}
            data-testid="hud-menu-electrification"
          >
            {STR.stageElectrification}
          </Button>
          <Button
            block
            variant={ppkaOpen ? 'primary' : 'secondary'}
            active={ppkaOpen}
            aria-pressed={ppkaOpen}
            title={STR.hudPpkaTitle}
            onClick={onTogglePpka}
            data-testid="hud-menu-signaling"
          >
            {STR.stageSignaling}
          </Button>
          <Button
            block
            variant={fleetOpen ? 'primary' : 'secondary'}
            active={fleetOpen}
            aria-pressed={fleetOpen}
            title={STR.hudFleetTitle}
            onClick={onToggleFleet}
            data-testid="hud-menu-fleet"
          >
            {STR.stageFleet}
          </Button>
        </div>

        <div className="nt-hud-left__divider" />

        <div className="nt-hud-left__locked" data-testid="hud-locked-menu">
          {LOCKED_MENU.map((item) => (
            <button
              key={item.id}
              type="button"
              className="nt-btn nt-btn--ghost is-block nt-btn--locked"
              disabled
              title={STR.hudPhaseLocked}
              aria-label={`${item.label} — ${STR.hudPhaseLockedShort}`}
            >
              {item.label}
            </button>
          ))}
        </div>

        {debugMode ? (
          <>
            <div className="nt-hud-left__divider" />
            <Button
              variant="ghost"
              block
              active={spikeEnabled}
              onClick={onToggleSpike}
              title="Spike T-01: kubus Three.js di Monas"
              data-testid="hud-spike-toggle"
            >
              {STR.hudSpikeButton}
            </Button>
          </>
        ) : null}
      </nav>

      {/* ── Bilah kanan: konteks & debug ── */}
      <aside
        className={`nt-hud-right${inspectorActive ? ' nt-hud-right--inspector' : ''}`}
        aria-label={STR.hudContextTitle}
        data-testid="hud-right"
      >
        {inspectorActive || trainInfoCard ? null : (
        <section className="nt-hud-card">
          <h2 className="nt-hud-card__title">{STR.hudContextTitle}</h2>
          <p className="nt-hud-card__line">
            {STR.hudContextRegion}: <strong>{region.metadata.nama}</strong> ({region.metadata.id})
          </p>
          <p className="nt-hud-card__line nt-text--muted">
            Populasi wilayah: {formatNumber(region.zones.reduce((sum, zone) => sum + zone.population, 0) / 1_000_000, 1)} jt · {region.zones.length} zona
          </p>
          {selection ? (
            <div className="nt-hud-card__selection" data-testid="hud-selection">
              <p className="nt-hud-card__line">
                {STR.hudContextLayer}: <strong>{LAYER_LABELS[selection.layer] ?? selection.layer}</strong>
              </p>
              {selection.name ? (
                <p className="nt-hud-card__line">
                  {STR.hudContextName}: <strong>{selection.name}</strong>
                </p>
              ) : null}
              <p className="nt-hud-card__line">{selectionValue(selection)}</p>
              <p className="nt-hud-card__line">
                {STR.hudContextCoord}: {formatCoord(selection.lng, selection.lat)}
              </p>
              <p className="nt-hud-card__line nt-text--muted">
                {STR.hudContextStatus}: wilayah {region.metadata.id} · {region.meta.dataStatus === 'real' ? STR.creditsDataStatusReal : 'placeholder'}
              </p>
            </div>
          ) : (
            <p className="nt-hud-card__line nt-text--muted">{STR.hudContextEmpty}</p>
          )}
          <p className="nt-hud-card__line nt-text--muted">
            Kamera: zoom {formatNumber(camera.zoom, 2)} · pitch {formatNumber(camera.pitch, 0)}° · bearing {formatNumber(camera.bearing, 0)}°
          </p>
          {camera.isFallback2D ? <p className="nt-hud-card__line nt-text--warning">{STR.hudFallback2D}</p> : null}
          <div className="nt-hud-card__layers" data-testid="hud-signaling-detail-toggle">
            <Toggle
              label={STR.hudSignalingDetailToggle}
              checked={showSignalingDetail}
              onChange={onToggleSignalingDetail}
            />
            {showSignalingDetail && !camera.detailZoomReached ? (
              <p className="nt-hud-card__line nt-text--muted" data-testid="hud-signaling-zoom-hint">
                {STR.hudSignalingDetailHint}
              </p>
            ) : null}
          </div>
        </section>
        )}

        {trainInfoCard ?? contextPanel}

        {debugMode && !inspectorActive ? (
          <section className="nt-hud-card" data-testid="hud-debug">
            <h2 className="nt-hud-card__title">{STR.hudDebugTitle}</h2>
            <p className="nt-hud-card__line">
              {STR.hudDebugFps}: {fps}
            </p>
            <p className="nt-hud-card__line">
              {STR.hudDebugTick}: {debugStats ? formatNumber(debugStats.tickMs, 3) : '-'}
            </p>
            <p className="nt-hud-card__line">
              {STR.hudDebugTps}: {debugStats ? formatNumber(debugStats.ticksPerSec, 2) : '-'}
            </p>
            <p className="nt-hud-card__line">
              {STR.hudDebugSnap}: {debugStats ? formatNumber(debugStats.snapshotHz, 2) : '-'}
            </p>
            <p className="nt-hud-card__line nt-text--muted">
              {STR.hudContextLayer} dasar: {region.meta.baseMap ?? 'base.geojson'} ({region.meta.dataVersion})
            </p>
            <p className="nt-hud-card__line nt-text--muted">Tick: {formatNumber(state.time.totalTick)}</p>
          </section>
        ) : null}
      </aside>

      {/* ── Pojok peta: atribusi dinamis + badge placeholder ── */}
      <footer className="nt-hud-attribution" data-testid="hud-attribution">
        {isPlaceholder ? (
          <div className="nt-hud-attribution__placeholder" title={STR.creditsPlaceholderNote}>
            <span className="nt-badge nt-badge--warning">{STR.hudPlaceholderBadge}</span>
          </div>
        ) : null}
        <div className="nt-hud-attribution__sources">
          {isPlaceholder
            ? referenceSources.map((source) => (
                <span key={source.id} className="nt-hud-attribution__item">
                  {source.teksAtribusi}
                </span>
              ))
            : activeSources.map((source) => (
                <span key={source.id} className="nt-hud-attribution__item">
                  {source.teksAtribusi}
                </span>
              ))}
        </div>
        <button type="button" className="nt-link-button" onClick={() => onOpenPanel('credits')}>
          {STR.menuCredits}
        </button>
      </footer>
    </>
  );
}
