/**
 * PpkaPanel.tsx — Panel Diagram PPKA Tahap 3D (Sinyal & Interlocking).
 *
 * Murni UI: membaca `PpkaInput` (struktural-compatible dengan snapshot.signaling),
 * merender diagram SVG horizontal interaktif + kartu detail + kebijakan PPKA +
 * alat uji Sandbox/?debug + log kejadian. Semua mutasi lewat callback → Worker Command.
 */

import { useEffect, useMemo, useState } from 'react';
import type {
  Coord,
  CrossingPolicy,
  ProbeTrain,
  Segment,
  SignalAspect,
  SignalKind,
  Station,
  StationPlatformPolicy,
  TrainClass,
} from '../../engine/types';
import { Button } from '../components/Button';
import {
  PPKA_LOG_FILTERS,
  PPKA_MAX_HEADWAY_SEC,
  PPKA_MIN_HEADWAY_SEC,
  buildPpkaLayout,
  computePpkaBlockStates,
  crossingPolicyLabel,
  filterLogEntries,
  formatLogTick,
  isDebugToolsVisible,
  isSegmentPowerOutUi,
  sortLogEntries,
  validateHeadwayUi,
  type PpkaBlockState,
  type PpkaInput,
  type PpkaLogEntry,
  type PpkaLogFilter,
  type PpkaSelection,
  type PpkaSignalIcon,
  type PpkaViewMode,
} from '../components/ppkaLayout';
import { STR } from '../strings.id';

export interface PpkaPanelProps {
  readonly input: PpkaInput;
  readonly mode: string;
  readonly debugMode: boolean;
  readonly onClose: () => void;
  readonly onFocusCoord: (coord: Coord) => void;
  readonly onSetSignalPriority: (priorityOrder: ReadonlyArray<TrainClass>) => void;
  readonly onSetCrossingPolicy: (policy: CrossingPolicy) => void;
  readonly onSetMinHeadway: (minHeadwaySec: number) => void;
  readonly onSpawnProbe: (segmentId: string, direction: 'fwd' | 'bwd', propulsion: 'electric' | 'diesel') => void;
  /** Tahap 4B1 — model visual kereta uji ('auto' = ikut propulsi probe). */
  readonly probeModel?: string;
  readonly onProbeModelChange?: (model: string) => void;
  /** Tahap 4B1 — jumlah gerbong kereta uji (0 = otomatis). */
  readonly probeCoaches?: number;
  readonly onProbeCoachesChange?: (count: number) => void;
  readonly onRemoveProbe: (probeId: string) => void;
  readonly onClearProbes: () => void;
  readonly onTriggerTestPowerOut: (segmentId: string) => void;
  readonly onClearTestPowerOut: (segmentId?: string) => void;
  readonly onTriggerTestSignalDegraded: (segmentId: string) => void;
  readonly onClearTestSignalDegraded: () => void;
  readonly onSetStationPolicy?: (stationId: string, policy: StationPlatformPolicy) => void;
  /** Pilihan awal (mis. dari tombol "Buka di PPKA" pada Panel Inspeksi Rel). */
  readonly initialSelection?: PpkaSelection | null;
  /** Depo awal yang diminta dibuka di tab Depo (mis. dari Panel Info Depo). */
  readonly initialDepotId?: string | null;
}

// ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
// Helper teks & geometri kecil (murni)
// ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━

function signalKindText(kind: SignalKind): string {
  if (kind === 'entry') return STR.sigOverlaySignalEntry;
  if (kind === 'through') return STR.sigOverlaySignalThrough;
  if (kind === 'exit') return STR.sigOverlaySignalExit;
  return STR.sigOverlaySignalBlock;
}

function aspectText(aspect: SignalAspect): string {
  if (aspect === 'green') return STR.sigOverlayAspectGreen;
  if (aspect === 'yellow') return STR.sigOverlayAspectYellow;
  return STR.sigOverlayAspectRed;
}

function modeText(mode: string | null): string {
  if (mode === 'auto-block-350') return STR.sigOverlayModeAutoBlock;
  if (mode === 'single-track-token') return STR.sigOverlayModeSingleTrack;
  if (mode === 'conventional') return STR.sigOverlayModeConventional;
  return '-';
}

const REASON_TEXT: Readonly<Record<string, string>> = {
  clear: STR.sigOverlayReasonClear,
  'next-red': STR.sigOverlayReasonNextRed,
  'block-occupied': STR.sigOverlayReasonBlockOccupied,
  buffer: STR.sigOverlayReasonBuffer,
  'buffer-ahead': STR.sigOverlayReasonBufferAhead,
  'exit-red': STR.sigOverlayReasonExitRed,
  'no-exit-signal': STR.sigOverlayReasonNoExitSignal,
  'branch-caution': STR.sigOverlayReasonBranchCaution,
  'power-out-krl': STR.sigOverlayReasonPowerOut,
  'signal-degraded': STR.sigOverlayReasonDegraded,
  'not-on-route': STR.sigOverlayReasonNotOnRoute,
  'missing-route': STR.sigOverlayReasonMissingRoute,
  'no-branch': STR.sigOverlayReasonBranchCaution,
  'next-block-occupied': STR.sigOverlayReasonNextBlockOccupied,
  'missing-signal': STR.sigOverlayReasonMissingSignal,
  'cascade-cycle': STR.sigOverlayReasonCascadeCycle,
  'next-caution': STR.sigOverlayReasonNextRed,
};

function reasonText(reason: string): string {
  return REASON_TEXT[reason] ?? reason;
}

function blockStateText(state: PpkaBlockState | undefined): string {
  if (state === 'occupied') return STR.ppkaStatusOccupied;
  if (state === 'reserved') return STR.ppkaStatusReserved;
  if (state === 'degraded') return STR.ppkaStatusDegraded;
  if (state === 'power-out') return STR.ppkaStatusPowerOut;
  return STR.ppkaStatusFree;
}

/** Tahap 4B1 — daftar model kereta uji Sandbox (pilihan visual, tanpa ubah save). */
const PROBE_MODEL_OPTIONS: ReadonlyArray<{ readonly id: string; readonly label: string }> = [
  { id: 'CC201', label: 'CC201' },
  { id: 'CC203', label: 'CC203' },
  { id: 'CC206', label: 'CC206' },
  { id: 'JR205', label: 'JR205' },
  { id: 'CLI125', label: 'CLI-125' },
  { id: 'KRD_NR', label: 'KRD NR' },
  { id: 'KUJR', label: 'KUJR' },
  { id: 'KIROW', label: 'Gerbong Kirow' },
];

function probeStatusText(status: ProbeTrain['status']): string {
  if (status === 'running') return STR.ppkaProbeStatusRunning;
  if (status === 'holding') return STR.ppkaProbeStatusHolding;
  if (status === 'stopped') return STR.ppkaProbeStatusStopped;
  return STR.ppkaProbeStatusArrived;
}

function logFilterText(filter: PpkaLogFilter): string {
  switch (filter) {
    case 'conflict':
      return STR.ppkaLogFilterConflict;
    case 'brake':
      return STR.ppkaLogFilterBrake;
    case 'power':
      return STR.ppkaLogFilterPower;
    case 'degraded':
      return STR.ppkaLogFilterDegraded;
    case 'token':
      return STR.ppkaLogFilterToken;
    case 'route':
      return STR.ppkaLogFilterRoute;
    default:
      return STR.ppkaLogFilterAll;
  }
}

function segmentGeometry(seg: Segment): ReadonlyArray<Coord> {
  return seg.geometry && seg.geometry.length >= 2 ? seg.geometry : [seg.from, seg.to];
}

/** Titik pada polyline segmen menurut rasio panjang (0..1). */
function segmentPointAtRatio(seg: Segment, ratio: number): Coord {
  const points = segmentGeometry(seg);
  if (points.length === 0) return seg.from;
  if (points.length === 1) return points[0] as Coord;
  const clamped = Math.max(0, Math.min(1, ratio));
  let total = 0;
  const lens: number[] = [];
  for (let i = 1; i < points.length; i += 1) {
    const a = points[i - 1] as Coord;
    const b = points[i] as Coord;
    const latRef = (a.lat + b.lat) / 2;
    const dx = (b.lng - a.lng) * 111_320 * Math.cos((latRef * Math.PI) / 180);
    const dy = (b.lat - a.lat) * 111_320;
    const len = Math.hypot(dx, dy);
    lens.push(len);
    total += len;
  }
  if (total <= 1e-9) return points[0] as Coord;
  let target = total * clamped;
  for (let i = 1; i < points.length; i += 1) {
    const len = lens[i - 1] ?? 0;
    if (target <= len || i === points.length - 1) {
      const a = points[i - 1] as Coord;
      const b = points[i] as Coord;
      const t = len > 1e-9 ? Math.max(0, Math.min(1, target / len)) : 0;
      return { lng: a.lng + (b.lng - a.lng) * t, lat: a.lat + (b.lat - a.lat) * t };
    }
    target -= len;
  }
  return points[points.length - 1] as Coord;
}

function segmentMidpoint(seg: Segment): Coord {
  return segmentPointAtRatio(seg, 0.5);
}

/** Ambil id depo dari id blok/sinyal/wesel depo (`blk-<dp>-lead-*`, `blk-<dp>-track-*`). */
function depotIdFromId(id: string): string | null {
  const match = /^blk-(.+?)-(?:lead|track)-/.exec(id);
  return match ? (match[1] ?? null) : null;
}

function depotCoordFor(input: PpkaInput, depotId: string | null): Coord | null {
  if (!depotId) return null;
  const depot = (input.depots ?? []).find((dp) => dp.id === depotId);
  return depot ? depot.coord : null;
}

function focusCoordFor(input: PpkaInput, selection: PpkaSelection | null): Coord | null {
  if (!selection) return null;
  if (selection.kind === 'station') {
    const station = input.stations.find((st) => st.id === selection.id);
    if (station) return station.coord;
    return depotCoordFor(input, selection.id);
  }
  if (selection.kind === 'section') {
    const section = input.singleTrackSections.find((s) => s.id === selection.id);
    const seg = section ? input.segments.find((s) => s.id === section.segmentId) : undefined;
    return seg ? segmentMidpoint(seg) : null;
  }
  if (selection.kind === 'block') {
    const block = input.blocks.find((b) => b.id === selection.id);
    if (!block) return null;
    if (block.stationId) {
      const station = input.stations.find((st) => st.id === block.stationId);
      if (station) return station.coord;
    }
    if (block.segmentId) {
      const seg = input.segments.find((s) => s.id === block.segmentId);
      if (seg) {
        const localRatio = seg.lengthM > 0 ? (block.startOffsetM + block.lengthM / 2) / seg.lengthM : 0.5;
        const ratio = block.lane === 'bwd' ? 1 - localRatio : localRatio;
        return segmentPointAtRatio(seg, ratio);
      }
    }
    if (block.kind === 'depot-lead' || block.kind === 'depot-track') {
      return depotCoordFor(input, depotIdFromId(block.id));
    }
    return null;
  }
  if (selection.kind === 'signal') {
    const sig = input.signals.find((s) => s.id === selection.id);
    if (!sig) return null;
    if (sig.stationId) {
      const station = input.stations.find((st) => st.id === sig.stationId);
      if (station) return station.coord;
    }
    if (sig.depotId) {
      const depot = depotCoordFor(input, sig.depotId);
      if (depot) return depot;
    }
    const governed = sig.governedBlockIds[0];
    if (governed) {
      const block = input.blocks.find((b) => b.id === governed);
      if (block) return focusCoordFor(input, { kind: 'block', id: block.id });
      const depotFromBlock = depotCoordFor(input, depotIdFromId(governed));
      if (depotFromBlock) return depotFromBlock;
    }
    return depotCoordFor(input, depotIdFromId(sig.id.replace(/^sig-(?:entry|exit)-/, 'blk-')));
  }
  if (selection.kind === 'board') {
    const board = input.speedBoards.find((b) => b.id === selection.id);
    if (!board) return null;
    const station = input.stations.find((st) => st.id === board.refId);
    if (station) return station.coord;
    const depot = depotCoordFor(input, board.refId);
    if (depot) return depot;
    const seg = input.segments.find((s) => s.id === board.refId);
    return seg ? segmentMidpoint(seg) : null;
  }
  if (selection.kind === 'turnout') {
    const st = input.stations.find((s) => selection.id.includes(s.id));
    if (st) return st.coord;
    const depot = (input.depots ?? []).find((dp) => selection.id.includes(dp.id));
    return depot ? depot.coord : null;
  }
  return null;
}

interface DetailRow {
  readonly label: string;
  readonly value: string;
}

function describeSelection(
  input: PpkaInput,
  selection: PpkaSelection | null,
  blockStates: ReadonlyMap<string, PpkaBlockState>,
): { readonly title: string; readonly rows: ReadonlyArray<DetailRow> } | null {
  if (!selection) return null;
  if (selection.kind === 'block') {
    const block = input.blocks.find((b) => b.id === selection.id);
    if (!block) return null;
    const rows: DetailRow[] = [
      { label: STR.ppkaDetailId, value: block.id },
      { label: STR.ppkaDetailType, value: `${STR.ppkaDetailBlock} ${block.lane}` },
      { label: STR.ppkaDetailMode, value: modeText(block.blockMode) },
      { label: STR.contextSegmentLength, value: `${Math.round(block.lengthM)} m` },
      { label: STR.ppkaDetailLimit, value: `${block.speedLimitKmh} km/j` },
      { label: STR.ppkaDetailStatus, value: blockStateText(blockStates.get(block.id)) },
    ];
    return { title: `${STR.ppkaDetailBlock} ${block.id}`, rows };
  }
  if (selection.kind === 'signal') {
    const sig = input.signals.find((s) => s.id === selection.id);
    if (!sig) return null;
    const governed = sig.governedBlockIds[0];
    let status: string = STR.ppkaDetailSignalStatusFree;
    if (governed) {
      const st = blockStates.get(governed);
      if (st === 'occupied') status = STR.ppkaStatusOccupied;
      else if (st === 'reserved') status = STR.ppkaStatusReserved;
      else if (st === 'power-out') status = STR.ppkaStatusPowerOut;
      else if (st === 'degraded') status = STR.ppkaStatusDegraded;
    }
    const rows: DetailRow[] = [
      { label: STR.ppkaDetailId, value: sig.id },
      { label: STR.ppkaDetailType, value: signalKindText(sig.kind) },
      { label: STR.ppkaDetailAspect, value: aspectText(sig.aspect) },
      { label: STR.ppkaDetailReason, value: reasonText(sig.aspectReason) },
      { label: STR.ppkaDetailLimit, value: `${sig.aspectMaxSpeedKmh} km/j` },
      { label: STR.ppkaDetailMode, value: modeText(sig.blockMode) },
      { label: STR.ppkaDetailStatus, value: status },
    ];
    return { title: `${STR.ppkaDetailSignal} ${sig.id}`, rows };
  }
  if (selection.kind === 'station') {
    const station = input.stations.find((st) => st.id === selection.id);
    if (!station) {
      const depot = (input.depots ?? []).find((dp) => dp.id === selection.id);
      if (!depot) return null;
      const depotRows: DetailRow[] = [
        { label: STR.ppkaDetailId, value: depot.id },
        { label: STR.ppkaDetailType, value: STR.ppkaDepotDetail },
        { label: STR.contextDepotSlots, value: `${depot.slots} ${STR.stationMgmtDepotTracksOf}` },
      ];
      return { title: `${STR.ppkaDepotDetail} ${depot.name}`, rows: depotRows };
    }
    const rows: DetailRow[] = [
      { label: STR.ppkaDetailId, value: station.id },
      { label: STR.ppkaDetailType, value: STR.ppkaDetailStation },
      { label: STR.contextStationMode, value: station.mode === 'KAJJ' ? STR.stationModeKajj : STR.stationModeKrl },
      { label: STR.contextStationPlatforms, value: String(station.platformTracks) },
      { label: STR.contextStationSidings, value: String(station.sidingTracks) },
      {
        label: STR.ppkaStationPolicyLabel,
        value: station.platformPolicy === 'auto' ? STR.stationMgmtPolicyAuto : STR.stationMgmtPolicyPrefer,
      },
    ];
    return { title: `${STR.ppkaDetailStation} ${station.name}`, rows };
  }
  if (selection.kind === 'section') {
    const section = input.singleTrackSections.find((s) => s.id === selection.id);
    if (!section) return null;
    const owner = section.tokenOwnerTrainId
      ? input.testProbes.find((p) => p.id === section.tokenOwnerTrainId)
      : undefined;
    const waiting = input.routes.filter(
      (route) =>
        (route.status === 'pending' || route.status === 'active') &&
        route.trainId !== section.tokenOwnerTrainId &&
        route.steps.some((step) => step.blockId === section.blockId),
    );
    const rows: DetailRow[] = [
      { label: STR.ppkaDetailId, value: section.id },
      { label: STR.ppkaDetailSection, value: section.segmentId },
      {
        label: STR.ppkaDetailTokenOwner,
        value: owner ? `${owner.name} (${owner.id})` : section.tokenOwnerTrainId ?? '-',
      },
      {
        label: STR.ppkaDetailPolicy,
        value: crossingPolicyLabel(section.policy ?? input.policies.crossingPolicy),
      },
      { label: STR.ppkaDetailQueue, value: waiting.length > 0 ? waiting.map((r) => r.trainId).join(', ') : '-' },
    ];
    return { title: `${STR.ppkaDetailSection} ${section.id}`, rows };
  }
  if (selection.kind === 'board') {
    const board = input.speedBoards.find((b) => b.id === selection.id);
    if (!board) return null;
    const rows: DetailRow[] = [
      { label: STR.ppkaDetailId, value: board.id },
      { label: STR.ppkaDetailType, value: board.anchorKind },
      { label: STR.ppkaDetailLimit, value: `${board.speedKmh} km/j` },
    ];
    return { title: `${STR.ppkaDetailBoard} ${board.label}`, rows };
  }
  const station = input.stations.find((st) => selection.id.includes(st.id));
  const rows: DetailRow[] = [
    { label: STR.ppkaDetailId, value: selection.id },
    { label: STR.ppkaDetailType, value: STR.ppkaDetailWesel },
    { label: STR.ppkaDetailStation, value: station ? station.name : '-' },
  ];
  return { title: `${STR.ppkaDetailWesel} ${selection.id}`, rows };
}

// ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
// Sub-komponen SVG
// ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━

function SignalCapsuleSvg({
  icon,
  selected,
  onSelect,
}: {
  readonly icon: PpkaSignalIcon;
  readonly selected: boolean;
  readonly onSelect: (selection: PpkaSelection) => void;
}): React.JSX.Element {
  const slots: ReadonlyArray<{ readonly dx: number; readonly key: 'green' | 'yellow' | 'red' }> = [
    { dx: -14, key: 'green' },
    { dx: 0, key: 'yellow' },
    { dx: 14, key: 'red' },
  ];
  return (
    <g
      className={`nt-ppka-signal${selected ? ' is-selected' : ''}`}
      data-testid={`ppka-signal-${icon.signalId}`}
      data-aspect={icon.aspect}
      role="button"
      tabIndex={0}
      aria-label={`${signalKindText(icon.kind)}: ${aspectText(icon.aspect)}`}
      onClick={(event) => {
        event.stopPropagation();
        onSelect({ kind: 'signal', id: icon.signalId });
      }}
      onKeyDown={(event) => {
        if (event.key === 'Enter' || event.key === ' ') {
          event.preventDefault();
          onSelect({ kind: 'signal', id: icon.signalId });
        }
      }}
    >
      <rect x={icon.x - 23} y={icon.y - 9} width={46} height={18} rx={9} className="nt-ppka-signal__body" />
      {slots.map((slot) => (
        <circle
          key={slot.key}
          cx={icon.x + slot.dx}
          cy={icon.y}
          r={4.6}
          className={`nt-ppka-signal__slot${icon.aspect === slot.key ? ` is-on is-${slot.key}` : ''}`}
        />
      ))}
    </g>
  );
}

// ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
// Panel utama
// ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━

const VIEW_TABS: ReadonlyArray<{ readonly id: PpkaViewMode; readonly label: string }> = [
  { id: 'corridor', label: STR.ppkaTabCorridor },
  { id: 'station', label: STR.ppkaTabStation },
  { id: 'single-track', label: STR.ppkaTabSingleTrack },
  { id: 'depot', label: STR.ppkaTabDepot },
];

export function PpkaPanel({
  input,
  mode,
  debugMode,
  onClose,
  onFocusCoord,
  onSetSignalPriority,
  onSetCrossingPolicy,
  onSetMinHeadway,
  onSpawnProbe,
  probeModel = 'auto',
  onProbeModelChange,
  probeCoaches = 0,
  onProbeCoachesChange,
  onRemoveProbe,
  onClearProbes,
  onTriggerTestPowerOut,
  onClearTestPowerOut,
  onTriggerTestSignalDegraded,
  onClearTestSignalDegraded,
  onSetStationPolicy,
  initialSelection = null,
  initialDepotId = null,
}: PpkaPanelProps): React.JSX.Element {
  const [view, setView] = useState<PpkaViewMode>('corridor');
  const [stationId, setStationId] = useState<string | null>(null);
  const [depotId, setDepotId] = useState<string | null>(null);
  const [selection, setSelection] = useState<PpkaSelection | null>(null);
  const [logFilter, setLogFilter] = useState<PpkaLogFilter>('all');
  const [headwayText, setHeadwayText] = useState<string>(String(input.policies.minHeadwaySec));
  const [headwayError, setHeadwayError] = useState<string | null>(null);
  const [probeSegment, setProbeSegment] = useState<string>('');
  const [probeDir, setProbeDir] = useState<'fwd' | 'bwd'>('fwd');
  const [probePropulsion, setProbePropulsion] = useState<'electric' | 'diesel'>('electric');
  const [faultSegment, setFaultSegment] = useState<string>('');
  const [degradedSegment, setDegradedSegment] = useState<string>('');

  useEffect(() => {
    setHeadwayText(String(input.policies.minHeadwaySec));
  }, [input.policies.minHeadwaySec]);

  // Terapkan pilihan awal dari luar (mis. "Buka di PPKA" pada Panel Inspeksi Rel).
  const initialSelectionKind = initialSelection?.kind ?? null;
  const initialSelectionId = initialSelection?.id ?? null;
  useEffect(() => {
    if (initialSelectionKind === null || initialSelectionId === null) return;
    setView('corridor');
    setSelection({ kind: initialSelectionKind, id: initialSelectionId });
  }, [initialSelectionKind, initialSelectionId]);

  // Terapkan permintaan buka tab Depo dari Panel Info Depo.
  useEffect(() => {
    if (initialDepotId === null) return;
    setView('depot');
    setDepotId(initialDepotId);
    setSelection(null);
  }, [initialDepotId]);

  const activeStations = useMemo(
    () => input.stations.filter((st) => st.status === 'active').slice().sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0)),
    [input.stations],
  );
  const activeSegments = useMemo(
    () => input.segments.filter((seg) => seg.status === 'active').slice().sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0)),
    [input.segments],
  );
  const laaSegments = useMemo(() => {
    const ids = new Set(
      input.segLaa.filter((laa) => laa.status === 'active').map((laa) => laa.segmentId),
    );
    return activeSegments.filter((seg) => ids.has(seg.id));
  }, [activeSegments, input.segLaa]);

  const activeDepots = useMemo(
    () =>
      (input.depots ?? [])
        .filter((dp) => dp.status === 'active' && dp.nodeId !== null)
        .slice()
        .sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0)),
    [input.depots],
  );
  const selectedDepotId = depotId ?? activeDepots[0]?.id ?? null;
  const selectedStationId = stationId ?? activeStations[0]?.id ?? null;
  const effectiveProbeSegment = probeSegment !== '' ? probeSegment : (activeSegments[0]?.id ?? '');
  const effectiveFaultSegment = faultSegment !== '' ? faultSegment : (laaSegments[0]?.id ?? '');
  const effectiveDegradedSegment = degradedSegment !== '' ? degradedSegment : (activeSegments[0]?.id ?? '');

  const layout = useMemo(
    () => buildPpkaLayout(input, view, view === 'depot' ? selectedDepotId : selectedStationId),
    [input, view, selectedStationId, selectedDepotId],
  );
  const blockStates = useMemo(() => computePpkaBlockStates(input), [input]);
  const detail = useMemo(() => describeSelection(input, selection, blockStates), [input, selection, blockStates]);
  const focusCoord = useMemo(() => focusCoordFor(input, selection), [input, selection]);

  const logEntries = useMemo(() => {
    const entries: PpkaLogEntry[] = [];
    for (const event of input.recentEvents ?? []) {
      entries.push({ id: event.id, tick: event.tick, type: event.type, message: event.message });
    }
    for (const fault of input.faults) {
      entries.push({
        id: `fault-start-${fault.id}`,
        tick: fault.startedTick,
        type: 'powerOutStarted',
        message: `${STR.ppkaLogPowerOutStart} · ${fault.segmentId} (${fault.id})`,
      });
      if (fault.status === 'resolved' && fault.resolvedTick !== null) {
        entries.push({
          id: `fault-end-${fault.id}`,
          tick: fault.resolvedTick,
          type: 'powerOutResolved',
          message: `${STR.ppkaLogPowerOutResolved} · ${fault.segmentId} (${fault.id})`,
        });
      }
    }
    return filterLogEntries(sortLogEntries(entries), logFilter).slice(0, 24);
  }, [input.recentEvents, input.faults, logFilter]);

  const priorityKajjFirst = input.policies.priorityOrder[0] === 'KAJJ';
  const activeFaults = input.faults.filter((fault) => fault.status === 'active');
  const activeDegraded = input.signalDegradedAreas.filter((area) => area.status === 'active');
  const selectedStationForPolicy: Station | undefined =
    selectedStationId !== null ? input.stations.find((st) => st.id === selectedStationId) : undefined;
  const debugVisible = isDebugToolsVisible(mode, debugMode);

  const submitHeadway = (): void => {
    const parsed = Number(headwayText);
    const validation = validateHeadwayUi(parsed);
    if (!validation.ok || validation.rounded === null) {
      setHeadwayError(
        validation.error === 'too-low'
          ? STR.ppkaHeadwayErrorTooLow
          : validation.error === 'too-high'
            ? STR.ppkaHeadwayErrorTooHigh
            : STR.ppkaHeadwayErrorInvalid,
      );
      return;
    }
    setHeadwayError(null);
    onSetMinHeadway(validation.rounded);
  };

  const selectStation = (id: string): void => {
    setStationId(id);
    setSelection({ kind: 'station', id });
  };

  return (
    <section
      className="nt-ppka-panel"
      role="dialog"
      aria-label={STR.ppkaPanelTitle}
      data-testid="ppka-panel"
      onWheel={(event) => event.stopPropagation()}
      onTouchMove={(event) => event.stopPropagation()}
    >
      <header className="nt-ppka__header">
        <div className="nt-ppka__heading">
          <h2>{STR.ppkaPanelTitle}</h2>
          <span className="nt-ppka__shortcut">{STR.ppkaShortcutHint}</span>
        </div>
        <Button variant="ghost" onClick={onClose} title={STR.ppkaClose} data-testid="ppka-close">
          {STR.ppkaClose} ×
        </Button>
      </header>

      <div className="nt-ppka__tabs" role="tablist" aria-label={STR.ppkaPanelTitle}>
        {VIEW_TABS.map((tab) => (
          <Button
            key={tab.id}
            variant={view === tab.id ? 'primary' : 'secondary'}
            active={view === tab.id}
            aria-pressed={view === tab.id}
            onClick={() => setView(tab.id)}
            data-testid={`ppka-tab-${tab.id}`}
          >
            {tab.label}
          </Button>
        ))}
        {view === 'station' ? (
          <label className="nt-ppka__select">
            {STR.ppkaStationSelectLabel}
            <select
              value={selectedStationId ?? ''}
              onChange={(event) => selectStation(event.target.value)}
              data-testid="ppka-station-select"
            >
              {activeStations.length === 0 ? <option value="">-</option> : null}
              {activeStations.map((st) => (
                <option key={st.id} value={st.id}>
                  {st.name} ({st.id})
                </option>
              ))}
            </select>
          </label>
        ) : null}
        {view === 'depot' ? (
          <label className="nt-ppka__select">
            {STR.ppkaDepotSelectLabel}
            <select
              value={selectedDepotId ?? ''}
              onChange={(event) => {
                const nextDepotId = event.target.value;
                setDepotId(nextDepotId);
                setSelection({ kind: 'station', id: nextDepotId });
              }}
              data-testid="ppka-depot-select"
            >
              {activeDepots.length === 0 ? <option value="">-</option> : null}
              {activeDepots.map((dp) => (
                <option key={dp.id} value={dp.id}>
                  {dp.name} ({dp.id}) · {dp.slots} jalur
                </option>
              ))}
            </select>
          </label>
        ) : null}
      </div>

      <div className="nt-ppka__diagram-wrap">
        <div className="nt-ppka__diagram-scroll" data-testid="ppka-diagram">
          <svg
            viewBox={`0 0 ${String(layout.width)} ${String(layout.height)}`}
            width={layout.width}
            height={layout.height}
            role="img"
            aria-label={STR.ppkaDiagramAria}
          >
            {layout.lines.map((line) => (
              <polyline
                key={line.id}
                points={line.points.map((p) => `${p.x.toFixed(1)},${p.y.toFixed(1)}`).join(' ')}
                className={`nt-ppka-line nt-ppka-line--${line.kind} nt-ppka-line--${line.state}`}
              />
            ))}
            {layout.blocks.map((block) => {
              const selected = selection?.kind === 'block' && selection.id === block.blockId;
              return (
                <g
                  key={block.blockId}
                  data-testid={`ppka-block-${block.blockId}`}
                  className={selected ? 'is-selected' : undefined}
                  role="button"
                  tabIndex={0}
                  aria-label={`${STR.ppkaDetailBlock} ${block.blockId}`}
                  onClick={() => setSelection({ kind: 'block', id: block.blockId })}
                  onKeyDown={(event) => {
                    if (event.key === 'Enter' || event.key === ' ') {
                      event.preventDefault();
                      setSelection({ kind: 'block', id: block.blockId });
                    }
                  }}
                >
                  <rect
                    x={block.x}
                    y={block.y}
                    width={block.width}
                    height={block.height}
                    rx={5}
                    className={`nt-ppka-block nt-ppka-block--${block.blockMode} nt-ppka-block--${block.state}${selected ? ' is-selected' : ''}`}
                  />
                  {block.label ? (
                    <text
                      x={block.x + block.width / 2}
                      y={block.y + block.height / 2 + 4}
                      textAnchor="middle"
                      className="nt-ppka-block__label"
                    >
                      {block.label}
                    </text>
                  ) : null}
                </g>
              );
            })}
            {layout.turnouts.map((turnout) => {
              const selected = selection?.kind === 'turnout' && selection.id === turnout.id;
              return (
                <g
                  key={turnout.id}
                  data-testid={`ppka-turnout-${turnout.id}`}
                  className={`nt-ppka-turnout${selected ? ' is-selected' : ''}`}
                  role="button"
                  tabIndex={0}
                  aria-label={`${STR.ppkaDetailWesel} ${turnout.id}`}
                  onClick={() => setSelection({ kind: 'turnout', id: turnout.id })}
                  onKeyDown={(event) => {
                    if (event.key === 'Enter' || event.key === ' ') {
                      event.preventDefault();
                      setSelection({ kind: 'turnout', id: turnout.id });
                    }
                  }}
                >
                  <path
                    d={`M ${String(turnout.x - 8)} ${String(turnout.y)} L ${String(turnout.x)} ${String(turnout.y - 6)} L ${String(turnout.x + 8)} ${String(turnout.y)} L ${String(turnout.x)} ${String(turnout.y + 6)} Z`}
                    className="nt-ppka-wesel"
                  />
                </g>
              );
            })}
            {layout.boards.map((board) => {
              const selected = selection?.kind === 'board' && selection.id === board.boardId;
              return (
                <g
                  key={board.id}
                  data-testid={`ppka-board-${board.id}`}
                  className={`nt-ppka-boardmark${selected ? ' is-selected' : ''}`}
                  role="button"
                  tabIndex={0}
                  aria-label={`${STR.ppkaDetailBoard}: ${board.label}`}
                  onClick={() => setSelection({ kind: 'board', id: board.boardId })}
                  onKeyDown={(event) => {
                    if (event.key === 'Enter' || event.key === ' ') {
                      event.preventDefault();
                      setSelection({ kind: 'board', id: board.boardId });
                    }
                  }}
                >
                  <rect
                    x={board.x - 19}
                    y={board.y - 19}
                    width={38}
                    height={38}
                    rx={4}
                    transform={`rotate(45 ${String(board.x)} ${String(board.y)})`}
                    className="nt-ppka-board"
                  />
                  <text x={board.x} y={board.y + 3.5} textAnchor="middle" className="nt-ppka-board__text">
                    {board.label}
                  </text>
                </g>
              );
            })}
            {layout.signals.map((icon) => (
              <SignalCapsuleSvg
                key={icon.id}
                icon={icon}
                selected={selection?.kind === 'signal' && selection.id === icon.signalId}
                onSelect={setSelection}
              />
            ))}
            {layout.probes.map((probe) => (
              <g key={probe.probeId} data-testid={`ppka-probe-${probe.probeId}`}>
                <circle
                  cx={probe.x}
                  cy={probe.y}
                  r={8}
                  className={`nt-ppka-probe nt-ppka-probe--${probe.propulsion}`}
                />
                <text x={probe.x} y={probe.y + 22} textAnchor="middle" className="nt-ppka-probe__text">
                  {probe.text}
                </text>
              </g>
            ))}
            {layout.texts.map((text) => {
              const selected =
                text.select !== undefined &&
                selection !== null &&
                text.select.kind === selection.kind &&
                text.select.id === selection.id;
              return (
                <text
                  key={text.id}
                  x={text.x}
                  y={text.y}
                  textAnchor={text.anchor ?? 'start'}
                  className={`nt-ppka-text nt-ppka-text--${text.tone}${text.select ? ' is-clickable' : ''}${selected ? ' is-selected' : ''}`}
                  onClick={text.select ? () => setSelection(text.select as PpkaSelection) : undefined}
                >
                  {text.text}
                </text>
              );
            })}
          </svg>
        </div>
        <p className="nt-ppka__legend">{STR.ppkaLegend}</p>
      </div>

      <div className="nt-ppka__grid">
        {/* ── Kartu detail pilihan ── */}
        <section className="nt-ppka-card" data-testid="ppka-detail" aria-label={STR.ppkaDetailTitle}>
          <h3>{STR.ppkaDetailTitle}</h3>
          {detail === null ? (
            <p className="nt-field__hint">{STR.ppkaDetailEmpty}</p>
          ) : (
            <>
              <p className="nt-ppka-detail__title">{detail.title}</p>
              <dl className="nt-ppka__kv">
                {detail.rows.map((row) => (
                  <div key={row.label} className="nt-ppka__kvrow">
                    <dt>{row.label}</dt>
                    <dd>{row.value}</dd>
                  </div>
                ))}
              </dl>
              {focusCoord ? (
                <Button variant="secondary" onClick={() => onFocusCoord(focusCoord)} data-testid="ppka-focus-map">
                  {STR.ppkaDetailFocus}
                </Button>
              ) : null}
            </>
          )}
        </section>

        {/* ── Kartu kebijakan PPKA ── */}
        <section className="nt-ppka-card" data-testid="ppka-policy" aria-label={STR.ppkaPolicyTitle}>
          <h3>{STR.ppkaPolicyTitle}</h3>
          <div className="nt-ppka__field">
            <span className="nt-ppka__label">{STR.ppkaPriorityLabel}</span>
            <div className="nt-ppka__row">
              <Button
                variant={priorityKajjFirst ? 'primary' : 'secondary'}
                active={priorityKajjFirst}
                onClick={() => onSetSignalPriority(['KAJJ', 'KRL'])}
                data-testid="ppka-priority-kajj-first"
              >
                {STR.ppkaPriorityKajjFirst}
              </Button>
              <Button
                variant={!priorityKajjFirst ? 'primary' : 'secondary'}
                active={!priorityKajjFirst}
                onClick={() => onSetSignalPriority(['KRL', 'KAJJ'])}
                data-testid="ppka-priority-krl-first"
              >
                {STR.ppkaPriorityKrlFirst}
              </Button>
            </div>
          </div>
          <label className="nt-ppka__field">
            <span className="nt-ppka__label">{STR.ppkaCrossingLabel}</span>
            <select
              value={input.policies.crossingPolicy}
              onChange={(event) => onSetCrossingPolicy(event.target.value as CrossingPolicy)}
              data-testid="ppka-crossing-policy"
            >
              <option value="auto">{STR.ppkaCrossingAuto}</option>
              <option value="prefer-fwd">{STR.ppkaCrossingFwd}</option>
              <option value="prefer-bwd">{STR.ppkaCrossingBwd}</option>
            </select>
          </label>
          <form
            className="nt-ppka__field"
            onSubmit={(event) => {
              event.preventDefault();
              submitHeadway();
            }}
          >
            <label className="nt-ppka__label" htmlFor="ppka-headway-input">
              {STR.ppkaHeadwayLabel}
            </label>
            <div className="nt-ppka__row">
              <input
                id="ppka-headway-input"
                type="number"
                min={PPKA_MIN_HEADWAY_SEC}
                max={PPKA_MAX_HEADWAY_SEC}
                step={1}
                value={headwayText}
                onChange={(event) => setHeadwayText(event.target.value)}
                data-testid="ppka-headway-input"
              />
              <Button type="submit" variant="secondary" data-testid="ppka-headway-apply">
                {STR.ppkaHeadwayApply}
              </Button>
            </div>
            <span className="nt-field__hint">{STR.ppkaHeadwayMinHint}</span>
            {headwayError ? (
              <p className="nt-field__hint is-error" data-testid="ppka-headway-error">
                {headwayError}
              </p>
            ) : null}
          </form>
          {selectedStationForPolicy ? (
            <div className="nt-ppka__field" data-testid="ppka-station-policy">
              <span className="nt-ppka__label">{STR.ppkaStationPolicyLabel}</span>
              <div className="nt-ppka__row">
                <Button
                  variant={selectedStationForPolicy.platformPolicy === 'auto' ? 'primary' : 'secondary'}
                  active={selectedStationForPolicy.platformPolicy === 'auto'}
                  disabled={onSetStationPolicy === undefined}
                  onClick={() => onSetStationPolicy?.(selectedStationForPolicy.id, 'auto')}
                >
                  {STR.stationMgmtPolicyAuto}
                </Button>
                <Button
                  variant={selectedStationForPolicy.platformPolicy === 'prefer-1' ? 'primary' : 'secondary'}
                  active={selectedStationForPolicy.platformPolicy === 'prefer-1'}
                  disabled={onSetStationPolicy === undefined}
                  onClick={() => onSetStationPolicy?.(selectedStationForPolicy.id, 'prefer-1')}
                >
                  {STR.stationMgmtPolicyPrefer}
                </Button>
              </div>
            </div>
          ) : null}
        </section>

        {/* ── Kartu uji Sandbox / ?debug ── */}
        <section className="nt-ppka-card" data-testid="ppka-test" aria-label={STR.ppkaTestTitle}>
          <h3>{STR.ppkaTestTitle}</h3>
          {!debugVisible ? (
            <p className="nt-field__hint" data-testid="ppka-debug-hidden">
              {STR.ppkaDebugHidden}
            </p>
          ) : (
            <>
              <div className="nt-ppka__field">
                <span className="nt-ppka__label">{STR.ppkaProbeList}</span>
                <div className="nt-ppka__row">
                  <select
                    value={effectiveProbeSegment}
                    onChange={(event) => setProbeSegment(event.target.value)}
                    aria-label={STR.ppkaProbeSegment}
                    data-testid="ppka-probe-segment"
                  >
                    {activeSegments.length === 0 ? <option value="">-</option> : null}
                    {activeSegments.map((seg) => (
                      <option key={seg.id} value={seg.id}>
                        {seg.id}
                      </option>
                    ))}
                  </select>
                  <select
                    value={probeDir}
                    onChange={(event) => setProbeDir(event.target.value === 'bwd' ? 'bwd' : 'fwd')}
                    aria-label={STR.ppkaProbeDirection}
                    data-testid="ppka-probe-direction"
                  >
                    <option value="fwd">{STR.ppkaProbeDirFwd}</option>
                    <option value="bwd">{STR.ppkaProbeDirBwd}</option>
                  </select>
                  <select
                    value={probePropulsion}
                    onChange={(event) => setProbePropulsion(event.target.value === 'diesel' ? 'diesel' : 'electric')}
                    aria-label={STR.ppkaProbePropulsion}
                    data-testid="ppka-probe-propulsion"
                  >
                    <option value="electric">{STR.ppkaProbeKrl}</option>
                    <option value="diesel">{STR.ppkaProbeKajj}</option>
                  </select>
                </div>
                <div className="nt-ppka__row">
                  <select
                    value={probeModel}
                    onChange={(event) => onProbeModelChange?.(event.target.value)}
                    aria-label={STR.ppkaProbeModel}
                    data-testid="ppka-probe-model"
                  >
                    <option value="auto">{STR.ppkaProbeModelAuto}</option>
                    {PROBE_MODEL_OPTIONS.map((option) => (
                      <option key={option.id} value={option.id}>
                        {option.label}
                      </option>
                    ))}
                  </select>
                  <input
                    type="number"
                    min={0}
                    max={16}
                    step={1}
                    value={String(probeCoaches)}
                    onChange={(event) => onProbeCoachesChange?.(Number(event.target.value))}
                    aria-label={STR.ppkaProbeCoaches}
                    title={STR.ppkaProbeCoaches}
                    data-testid="ppka-probe-coaches"
                  />
                </div>
                <div className="nt-ppka__row">
                  <Button
                    variant="secondary"
                    disabled={effectiveProbeSegment === ''}
                    onClick={() => onSpawnProbe(effectiveProbeSegment, probeDir, probePropulsion)}
                    data-testid="ppka-probe-spawn"
                  >
                    {STR.ppkaProbeSpawn}
                  </Button>
                  <Button
                    variant="ghost"
                    disabled={input.testProbes.length === 0}
                    onClick={onClearProbes}
                    data-testid="ppka-probe-clear"
                  >
                    {STR.ppkaProbeClear}
                  </Button>
                </div>
              </div>
              {input.testProbes.length === 0 ? (
                <p className="nt-field__hint">{STR.ppkaProbeNone}</p>
              ) : (
                <ul className="nt-ppka__list" data-testid="ppka-probe-list">
                  {input.testProbes.map((probe) => {
                    const block = input.blocks.find((b) => b.id === probe.blockId);
                    const seg = block?.segmentId ? input.segments.find((s) => s.id === block.segmentId) : undefined;
                    const heldByPower =
                      probe.propulsion === 'electric' &&
                      seg !== undefined &&
                      isSegmentPowerOutUi(seg, input.segLaa, input.faults);
                    return (
                      <li key={probe.id} className="nt-ppka__probe-row">
                        <span>
                          <strong>{probe.name}</strong> ({probe.propulsion === 'diesel' ? 'KAJJ' : 'KRL'}) ·{' '}
                          {probeStatusText(probe.status)} · {Math.round(probe.speedMs * 3.6)} km/j · {probe.blockId}
                          {probe.spadCount > 0 ? ` · ${STR.ppkaProbeSpad} ${probe.spadCount}` : ''}
                          {heldByPower ? ` · ${STR.ppkaProbePowerOut}` : ''}
                        </span>
                        <button
                          type="button"
                          className="nt-ppka__mini-btn"
                          aria-label={`${STR.ppkaProbeRemoveAria} ${probe.name}`}
                          onClick={() => onRemoveProbe(probe.id)}
                          data-testid={`ppka-probe-remove-${probe.id}`}
                        >
                          {STR.ppkaProbeRemove}
                        </button>
                      </li>
                    );
                  })}
                </ul>
              )}

              <div className="nt-ppka__field">
                <span className="nt-ppka__label">{STR.ppkaFaultPowerTitle}</span>
                <div className="nt-ppka__row">
                  <select
                    value={effectiveFaultSegment}
                    onChange={(event) => setFaultSegment(event.target.value)}
                    aria-label={STR.ppkaFaultSegment}
                    data-testid="ppka-fault-segment"
                  >
                    {laaSegments.length === 0 ? <option value="">-</option> : null}
                    {laaSegments.map((seg) => (
                      <option key={seg.id} value={seg.id}>
                        {seg.id}
                      </option>
                    ))}
                  </select>
                  <Button
                    variant="secondary"
                    disabled={effectiveFaultSegment === ''}
                    onClick={() => onTriggerTestPowerOut(effectiveFaultSegment)}
                    data-testid="ppka-trigger-powerout"
                  >
                    {STR.ppkaTriggerPowerOut}
                  </Button>
                  <Button
                    variant="ghost"
                    disabled={activeFaults.length === 0}
                    onClick={() => onClearTestPowerOut(undefined)}
                    data-testid="ppka-clear-powerout"
                  >
                    {STR.ppkaClearPowerOut}
                  </Button>
                </div>
                {activeFaults.length === 0 ? (
                  <span className="nt-field__hint">{STR.ppkaNoFaults}</span>
                ) : (
                  <ul className="nt-ppka__list" data-testid="ppka-active-faults">
                    {activeFaults.map((fault) => (
                      <li key={fault.id} className="nt-ppka__probe-row">
                        <span>
                          {STR.ppkaActiveFaults}: {fault.segmentId} ({fault.id})
                        </span>
                        <button
                          type="button"
                          className="nt-ppka__mini-btn"
                          onClick={() => onClearTestPowerOut(fault.segmentId)}
                        >
                          {STR.ppkaFaultClear}
                        </button>
                      </li>
                    ))}
                  </ul>
                )}
              </div>

              <div className="nt-ppka__field">
                <span className="nt-ppka__label">{STR.ppkaActiveDegraded}</span>
                <div className="nt-ppka__row">
                  <select
                    value={effectiveDegradedSegment}
                    onChange={(event) => setDegradedSegment(event.target.value)}
                    aria-label={STR.ppkaFaultSegment}
                    data-testid="ppka-degraded-segment"
                  >
                    {activeSegments.length === 0 ? <option value="">-</option> : null}
                    {activeSegments.map((seg) => (
                      <option key={seg.id} value={seg.id}>
                        {seg.id}
                      </option>
                    ))}
                  </select>
                  <Button
                    variant="secondary"
                    disabled={effectiveDegradedSegment === ''}
                    onClick={() => onTriggerTestSignalDegraded(effectiveDegradedSegment)}
                    data-testid="ppka-trigger-degraded"
                  >
                    {STR.ppkaTriggerDegraded}
                  </Button>
                  <Button
                    variant="ghost"
                    disabled={activeDegraded.length === 0}
                    onClick={onClearTestSignalDegraded}
                    data-testid="ppka-clear-degraded"
                  >
                    {STR.ppkaClearDegraded}
                  </Button>
                </div>
                {activeDegraded.length === 0 ? (
                  <span className="nt-field__hint">{STR.ppkaNoFaults}</span>
                ) : (
                  <ul className="nt-ppka__list" data-testid="ppka-active-degraded">
                    {activeDegraded.map((area) => (
                      <li key={area.id} className="nt-ppka__probe-row">
                        <span>
                          {area.areaId} · {area.affectedSegmentIds.join(', ')}
                        </span>
                      </li>
                    ))}
                  </ul>
                )}
              </div>
            </>
          )}
        </section>
      </div>

      {/* ── Log kejadian persinyalan ── */}
      <section className="nt-ppka-logs" data-testid="ppka-log" aria-label={STR.ppkaLogTitle}>
        <div className="nt-ppka-logs__head">
          <h3>{STR.ppkaLogTitle}</h3>
          <label className="nt-ppka__select">
            <select
              value={logFilter}
              onChange={(event) => setLogFilter(event.target.value as PpkaLogFilter)}
              data-testid="ppka-log-filter"
              aria-label={STR.ppkaLogTitle}
            >
              {PPKA_LOG_FILTERS.map((filter) => (
                <option key={filter} value={filter}>
                  {logFilterText(filter)}
                </option>
              ))}
            </select>
          </label>
        </div>
        {logEntries.length === 0 ? (
          <p className="nt-field__hint">{STR.ppkaLogEmpty}</p>
        ) : (
          <ul data-testid="ppka-log-list">
            {logEntries.map((entry) => (
              <li key={entry.id}>
                <span className="nt-ppka-log__time">{formatLogTick(entry.tick)}</span> · {entry.message}
              </li>
            ))}
          </ul>
        )}
      </section>
    </section>
  );
}

/** Ekspor helper untuk pengujian unit (tanpa DOM). */
export { aspectText, describeSelection, focusCoordFor, reasonText, segmentPointAtRatio };
