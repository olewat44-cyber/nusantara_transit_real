/**
 * ppkaLayout.ts — Generator tata letak skematik SVG murni untuk Panel PPKA (Tahap 3D).
 *
 * Tanpa DOM, tanpa React, tanpa MapLibre. Hanya memakai TIPE dari `engine/types`
 * dan konstanta dari `engine/balance` (sesuai aturan batas impor ui/**).
 * Semua koordinat dalam satuan viewBox SVG (deterministik, bebas NaN).
 */

import { AUTO_MIN_HEADWAY_SEC, MAX_MIN_HEADWAY_SEC, TICK_GAME_SEC } from '../../engine/balance';
import type {
  Block,
  BlockMode,
  CrossingPolicy,
  Depot,
  DepotTopology,
  PowerOutFault,
  ProbeTrain,
  RunningHand,
  SegLaa,
  Segment,
  SignalAspect,
  SignalDegradedArea,
  SignalKind,
  SignalRoute,
  SignalingEventRecord,
  SignalingPolicies,
  SingleTrackSection,
  SpeedBoard,
  Station,
  StationTopology,
} from '../../engine/types';

export const PPKA_MIN_HEADWAY_SEC = AUTO_MIN_HEADWAY_SEC;
export const PPKA_MAX_HEADWAY_SEC = MAX_MIN_HEADWAY_SEC;

export type PpkaViewMode = 'corridor' | 'station' | 'single-track' | 'depot';
export type PpkaSelectKind = 'block' | 'signal' | 'station' | 'turnout' | 'section' | 'board';
export interface PpkaSelection {
  readonly kind: PpkaSelectKind;
  readonly id: string;
}

export interface PpkaSignalView {
  readonly id: string;
  readonly kind: SignalKind;
  readonly aspect: SignalAspect;
  readonly aspectReason: string;
  readonly aspectMaxSpeedKmh: number;
  readonly blockMode: BlockMode | null;
  readonly lane: string;
  readonly speedLimitKmh: number;
  readonly label: string;
  readonly segmentId: string | null;
  readonly stationId: string | null;
  /** Depo pemilik sinyal (khusus sinyal leher/jalur depo). */
  readonly depotId?: string | null;
  readonly governedBlockIds: ReadonlyArray<string>;
}

/** Data live yang dibutuhkan panel PPKA (struktural-compatible dengan Snapshot.signaling). */
export interface PpkaInput {
  readonly blocks: ReadonlyArray<Block>;
  readonly signals: ReadonlyArray<PpkaSignalView>;
  readonly stations: ReadonlyArray<Station>;
  readonly segments: ReadonlyArray<Segment>;
  readonly speedBoards: ReadonlyArray<SpeedBoard>;
  readonly stationTopologies: Readonly<Record<string, StationTopology>>;
  /** Depo & topologinya (untuk skematik tab Depo). */
  readonly depots?: ReadonlyArray<Depot>;
  readonly depotTopologies?: Readonly<Record<string, DepotTopology>>;
  readonly singleTrackSections: ReadonlyArray<SingleTrackSection>;
  readonly routes: ReadonlyArray<SignalRoute>;
  readonly testProbes: ReadonlyArray<ProbeTrain>;
  readonly signalDegradedAreas: ReadonlyArray<SignalDegradedArea>;
  readonly policies: SignalingPolicies;
  readonly runningHand: RunningHand;
  readonly segLaa: ReadonlyArray<SegLaa>;
  readonly faults: ReadonlyArray<PowerOutFault>;
  readonly recentEvents?: ReadonlyArray<SignalingEventRecord>;
}

export type PpkaBlockState = 'free' | 'occupied' | 'reserved' | 'degraded' | 'power-out';

export interface PpkaPoint {
  readonly x: number;
  readonly y: number;
}

export interface PpkaLine {
  readonly id: string;
  readonly points: ReadonlyArray<PpkaPoint>;
  readonly kind: 'rail' | 'loop' | 'siding' | 'buffer';
  readonly lane: 'fwd' | 'bwd' | 'both';
  readonly state: PpkaBlockState | 'normal';
}

export interface PpkaBlockRect {
  readonly blockId: string;
  readonly segmentId: string;
  readonly lane: 'fwd' | 'bwd' | 'both';
  readonly blockMode: BlockMode;
  readonly index: number;
  readonly lengthM: number;
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
  readonly label: string | null;
  readonly state: PpkaBlockState;
}

export interface PpkaSignalIcon {
  readonly id: string;
  readonly signalId: string;
  readonly kind: SignalKind;
  readonly aspect: SignalAspect;
  readonly x: number;
  readonly y: number;
  readonly lane: 'fwd' | 'bwd' | 'both';
}

export interface PpkaBoardIcon {
  readonly id: string;
  readonly boardId: string;
  readonly label: string;
  readonly speedKmh: number;
  readonly anchorKind: SpeedBoard['anchorKind'];
  readonly x: number;
  readonly y: number;
}

export interface PpkaProbeIcon {
  readonly probeId: string;
  readonly x: number;
  readonly y: number;
  readonly propulsion: 'electric' | 'diesel';
  readonly text: string;
}

export interface PpkaTurnout {
  readonly id: string;
  readonly x: number;
  readonly y: number;
  readonly stationId: string;
}

export interface PpkaText {
  readonly id: string;
  readonly x: number;
  readonly y: number;
  readonly text: string;
  readonly tone: 'title' | 'label' | 'muted' | 'danger' | 'warning' | 'ok';
  readonly select?: PpkaSelection;
  readonly anchor?: 'start' | 'middle' | 'end';
}

export interface PpkaLayout {
  readonly mode: PpkaViewMode;
  readonly width: number;
  readonly height: number;
  readonly lines: ReadonlyArray<PpkaLine>;
  readonly blocks: ReadonlyArray<PpkaBlockRect>;
  readonly signals: ReadonlyArray<PpkaSignalIcon>;
  readonly boards: ReadonlyArray<PpkaBoardIcon>;
  readonly probes: ReadonlyArray<PpkaProbeIcon>;
  readonly turnouts: ReadonlyArray<PpkaTurnout>;
  readonly texts: ReadonlyArray<PpkaText>;
  readonly stationId: string | null;
  readonly segmentId: string | null;
  /** Id depo untuk mode 'depot' (null untuk tampilan lain). */
  readonly depotId?: string | null;
}

function byId<T extends { readonly id: string }>(a: T, b: T): number {
  return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
}

function clampNum(value: number, min: number, max: number): number {
  if (!Number.isFinite(value)) return min;
  return Math.min(max, Math.max(min, value));
}

/** Apakah segmen ber-LAA aktif sedang kehilangan daya (powerOut) — dipakai panel PPKA. */
export function isSegmentPowerOutUi(segment: Segment, segLaa: ReadonlyArray<SegLaa>, faults: ReadonlyArray<PowerOutFault>): boolean {
  return isSegmentPowerOut(segment, segLaa, faults);
}

function isSegmentPowerOut(segment: Segment, segLaa: ReadonlyArray<SegLaa>, faults: ReadonlyArray<PowerOutFault>): boolean {
  if (segment.electrified !== true) return false;
  if (faults.some((f) => f.status === 'active' && f.segmentId === segment.id)) return true;
  const laa = segLaa.find((l) => l.segmentId === segment.id && l.status !== 'removed');
  return laa !== undefined && laa.status === 'active' && laa.powered !== true;
}

/** Peta status sorot blok (occupied > reserved > degraded > power-out > free). */
export function computePpkaBlockStates(input: PpkaInput): ReadonlyMap<string, PpkaBlockState> {
  const occupied = new Set<string>();
  for (const probe of input.testProbes) {
    if (probe.status !== 'arrived') occupied.add(probe.blockId);
  }
  const reserved = new Set<string>();
  for (const route of input.routes) {
    if (route.status !== 'active') continue;
    const lo = Math.max(0, route.firstReservedIndex);
    const hi = Math.min(route.steps.length - 1, route.reservedUpToIndex);
    for (let i = lo; i <= hi; i += 1) {
      const step = route.steps[i];
      if (step) reserved.add(step.blockId);
    }
  }
  const degradedSegments = new Set<string>();
  for (const area of input.signalDegradedAreas) {
    if (area.status !== 'active') continue;
    for (const id of area.affectedSegmentIds) degradedSegments.add(id);
  }
  const segmentById = new Map(input.segments.map((seg) => [seg.id, seg]));
  const states = new Map<string, PpkaBlockState>();
  for (const block of input.blocks) {
    if (occupied.has(block.id)) {
      states.set(block.id, 'occupied');
      continue;
    }
    if (reserved.has(block.id)) {
      states.set(block.id, 'reserved');
      continue;
    }
    if (block.segmentId && degradedSegments.has(block.segmentId)) {
      states.set(block.id, 'degraded');
      continue;
    }
    const segment = block.segmentId ? segmentById.get(block.segmentId) : undefined;
    if (segment && isSegmentPowerOut(segment, input.segLaa, input.faults)) {
      states.set(block.id, 'power-out');
      continue;
    }
    states.set(block.id, 'free');
  }
  return states;
}

export function blockStateTone(state: PpkaBlockState): 'ok' | 'label' | 'muted' | 'danger' | 'warning' {
  if (state === 'occupied') return 'danger';
  if (state === 'reserved') return 'label';
  if (state === 'degraded') return 'warning';
  if (state === 'power-out') return 'danger';
  return 'ok';
}

export function crossingPolicyLabel(policy: CrossingPolicy | null): string {
  if (policy === 'prefer-fwd') return 'Prefer Fwd';
  if (policy === 'prefer-bwd') return 'Prefer Bwd';
  return 'Auto';
}

// ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
// Helper guard UI & log (dipakai PpkaPanel & diuji P3D-4)
// ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━

export interface HeadwayUiValidation {
  readonly ok: boolean;
  readonly error: 'too-low' | 'too-high' | 'invalid' | null;
  readonly rounded: number | null;
}

/** Validasi input headway minimum di UI (batas keras ≥ 180 dtk, sama dengan engine). */
export function validateHeadwayUi(value: number): HeadwayUiValidation {
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    return { ok: false, error: 'invalid', rounded: null };
  }
  if (value < PPKA_MIN_HEADWAY_SEC) return { ok: false, error: 'too-low', rounded: null };
  if (value > PPKA_MAX_HEADWAY_SEC) return { ok: false, error: 'too-high', rounded: null };
  return { ok: true, error: null, rounded: Math.round(value) };
}

/** Alat uji destruktif (spawn probe, picu gangguan) hanya tampil di Sandbox atau mode ?debug. */
export function isDebugToolsVisible(mode: string, debugMode: boolean): boolean {
  return mode === 'Sandbox' || debugMode;
}

export interface PpkaLogEntry {
  readonly id: string;
  readonly tick: number;
  readonly type: string;
  readonly message: string;
}

/** Format waktu singkat log PPKA: H<hari> HH:MM (1 tick = TICK_GAME_SEC dtk permainan). */
export function formatLogTick(tick: number): string {
  const safe = Number.isFinite(tick) ? Math.max(0, Math.floor(tick)) : 0;
  const ticksPerDay = Math.max(1, Math.round(86_400 / TICK_GAME_SEC));
  const day = Math.floor(safe / ticksPerDay) + 1;
  const secInDay = (safe % ticksPerDay) * TICK_GAME_SEC;
  const hh = String(Math.floor(secInDay / 3600)).padStart(2, '0');
  const mm = String(Math.floor((secInDay % 3600) / 60)).padStart(2, '0');
  return `H${String(day)} ${hh}:${mm}`;
}

export type PpkaLogFilter = 'all' | 'conflict' | 'brake' | 'power' | 'degraded' | 'token' | 'route';

export const PPKA_LOG_FILTERS: ReadonlyArray<PpkaLogFilter> = [
  'all',
  'conflict',
  'brake',
  'power',
  'degraded',
  'token',
  'route',
];

/** Urutkan log kejadian terbaru di atas (tick turun, lalu id turun agar deterministik). */
export function sortLogEntries(entries: ReadonlyArray<PpkaLogEntry>): ReadonlyArray<PpkaLogEntry> {
  return entries.slice().sort((a, b) => {
    if (a.tick !== b.tick) return b.tick - a.tick;
    return a.id < b.id ? 1 : a.id > b.id ? -1 : 0;
  });
}

const LOG_FILTER_TYPES: Readonly<Record<Exclude<PpkaLogFilter, 'all'>, ReadonlyArray<string>>> = {
  conflict: ['routeConflictResolved'],
  brake: ['emergencyBrake'],
  power: ['powerOutStarted', 'powerOutResolved'],
  degraded: ['signalDegradedStarted', 'signalDegradedResolved'],
  token: ['tokenAcquired', 'tokenReleased'],
  route: ['routeGranted', 'probeSpawned', 'probeRemoved', 'probeArrived', 'policyChanged'],
};

/** Filter cepat log kejadian persinyalan menurut kategori. */
export function filterLogEntries(
  entries: ReadonlyArray<PpkaLogEntry>,
  filter: PpkaLogFilter,
): ReadonlyArray<PpkaLogEntry> {
  if (filter === 'all') return entries;
  const allowed = LOG_FILTER_TYPES[filter];
  return entries.filter((entry) => allowed.includes(entry.type));
}

// ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
// Tampilan 1 — Koridor & Blok
// ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━

const CORRIDOR_WIDTH = 1040;
const CORRIDOR_LEFT = 148;
const CORRIDOR_RIGHT_PAD = 30;
const CORRIDOR_ROW_HEIGHT = 152;
const CORRIDOR_TOP_PAD = 44;
const LANE_BLOCK_HEIGHT = 28;
const LANE_GAP = 40;

export function buildCorridorLayout(input: PpkaInput): PpkaLayout {
  const states = computePpkaBlockStates(input);
  const segments = input.segments
    .filter((seg) => seg.status === 'active')
    .slice()
    .sort(byId);
  const blocksBySeg = new Map<string, Block[]>();
  for (const block of input.blocks) {
    if (!block.segmentId) continue;
    const list = blocksBySeg.get(block.segmentId);
    if (list) list.push(block);
    else blocksBySeg.set(block.segmentId, [block]);
  }
  const lines: PpkaLine[] = [];
  const blocks: PpkaBlockRect[] = [];
  const signals: PpkaSignalIcon[] = [];
  const boards: PpkaBoardIcon[] = [];
  const probes: PpkaProbeIcon[] = [];
  const texts: PpkaText[] = [];

  if (segments.length === 0) {
    return {
      mode: 'corridor',
      width: CORRIDOR_WIDTH,
      height: 220,
      lines,
      blocks,
      signals,
      boards,
      probes,
      turnouts: [],
      texts: [{ id: 'corridor-empty', x: CORRIDOR_WIDTH / 2, y: 110, text: 'Belum ada segmen rel aktif.', tone: 'muted', anchor: 'middle' }],
      stationId: null,
      segmentId: null,
    };
  }

  const trackWidth = CORRIDOR_WIDTH - CORRIDOR_LEFT - CORRIDOR_RIGHT_PAD;
  const height = CORRIDOR_TOP_PAD + segments.length * CORRIDOR_ROW_HEIGHT + 24;

  segments.forEach((segment, segIndex) => {
    const rowTop = CORRIDOR_TOP_PAD + segIndex * CORRIDOR_ROW_HEIGHT;
    const segBlocks = (blocksBySeg.get(segment.id) ?? []).slice().sort((a, b) => {
      if (a.lane !== b.lane) return a.lane < b.lane ? -1 : 1;
      return a.index - b.index;
    });
    const mode: BlockMode = segBlocks[0]?.blockMode ?? (segment.tracks === 1 ? 'single-track-token' : 'conventional');
    const powerOut = isSegmentPowerOut(segment, input.segLaa, input.faults);
    const degraded = input.signalDegradedAreas.some(
      (area) => area.status === 'active' && area.affectedSegmentIds.includes(segment.id),
    );
    const modeLabel =
      mode === 'auto-block-350'
        ? 'Blok Otomatis 350 m'
        : mode === 'single-track-token'
          ? 'Token Single Track'
          : 'Blok Konvensional';
    texts.push({
      id: `seg-title-${segment.id}`,
      x: 16,
      y: rowTop + 14,
      text: `${segment.id} · ${modeLabel}`,
      tone: 'title',
      select: { kind: 'block', id: segBlocks[0]?.id ?? segment.id },
    });
    if (powerOut) {
      texts.push({
        id: `seg-badge-power-${segment.id}`,
        x: 16,
        y: rowTop + 32,
        text: 'LAA Putus — Blok Otomatis Nonaktif',
        tone: 'danger',
      });
    } else if (degraded) {
      texts.push({
        id: `seg-badge-degraded-${segment.id}`,
        x: 16,
        y: rowTop + 32,
        text: 'Gangguan Sinyal — 40 km/j',
        tone: 'warning',
      });
    } else if (mode === 'single-track-token') {
      texts.push({
        id: `seg-badge-token-${segment.id}`,
        x: 16,
        y: rowTop + 32,
        text: 'Single Track — Token Blok',
        tone: 'label',
      });
    } else if (mode === 'conventional') {
      texts.push({
        id: `seg-badge-conv-${segment.id}`,
        x: 16,
        y: rowTop + 32,
        text: 'Blok Konvensional (non-LAA)',
        tone: 'muted',
      });
    }

    const lanes: Array<'fwd' | 'bwd' | 'both'> = [];
    for (const block of segBlocks) {
      if (!lanes.includes(block.lane)) lanes.push(block.lane);
    }
    lanes.sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
    const segBoard = input.speedBoards.find(
      (board) => board.anchorKind === 'segment' && board.refId === segment.id,
    );

    lanes.forEach((lane, laneIndex) => {
      const laneY = rowTop + 36 + laneIndex * (LANE_BLOCK_HEIGHT + LANE_GAP);
      const railState: PpkaLine['state'] = powerOut ? 'power-out' : degraded ? 'degraded' : 'normal';
      lines.push({
        id: `corridor-rail-${segment.id}-${lane}`,
        points: [
          { x: CORRIDOR_LEFT, y: laneY + LANE_BLOCK_HEIGHT / 2 },
          { x: CORRIDOR_LEFT + trackWidth, y: laneY + LANE_BLOCK_HEIGHT / 2 },
        ],
        kind: 'rail',
        lane,
        state: railState,
      });
      if (laneIndex === 0 && segBoard) {
        boards.push({
          id: `corridor-board-${segBoard.id}`,
          boardId: segBoard.id,
          label: segBoard.label,
          speedKmh: segBoard.speedKmh,
          anchorKind: segBoard.anchorKind,
          x: CORRIDOR_LEFT - 46,
          y: laneY + LANE_BLOCK_HEIGHT / 2,
        });
      }
      const laneBlocks = segBlocks.filter((b) => b.lane === lane);
      for (const block of laneBlocks) {
        const widthRatio = segment.lengthM > 0 ? block.lengthM / segment.lengthM : 0;
        const startRatio = segment.lengthM > 0 ? block.startOffsetM / segment.lengthM : 0;
        const x = CORRIDOR_LEFT + clampNum(startRatio, 0, 1) * trackWidth;
        const width = Math.max(16, clampNum(widthRatio, 0, 1) * trackWidth);
        const state = states.get(block.id) ?? 'free';
        const label = block.blockMode === 'auto-block-350' ? `${Math.round(block.lengthM)}m` : null;
        blocks.push({
          blockId: block.id,
          segmentId: segment.id,
          lane,
          blockMode: block.blockMode,
          index: block.index,
          lengthM: block.lengthM,
          x,
          y: laneY,
          width,
          height: LANE_BLOCK_HEIGHT,
          label,
          state,
        });
        if (label) {
          texts.push({
            id: `block-label-${block.id}`,
            x: x + width / 2,
            y: laneY + LANE_BLOCK_HEIGHT + 14,
            text: label,
            tone: 'muted',
            anchor: 'middle',
            select: { kind: 'block', id: block.id },
          });
        }
        const blockSignals = input.signals
          .filter(
            (sig) =>
              sig.kind === 'block' &&
              sig.segmentId === segment.id &&
              sig.governedBlockIds.includes(block.id),
          )
          .slice()
          .sort(byId);
        blockSignals.forEach((sig, sigIndex) => {
          let sx: number;
          let sy: number;
          let sigLane: 'fwd' | 'bwd' | 'both';
          if (lane === 'both') {
            const isBwd = sig.id.endsWith('-bwd');
            sx = isBwd ? x + width - 16 : x + 16;
            sy = isBwd ? laneY + LANE_BLOCK_HEIGHT + 16 : laneY - 16;
            sigLane = isBwd ? 'bwd' : 'fwd';
          } else {
            sx = clampNum(sigIndex === 0 ? x + 16 : x + width - 16, x + 14, x + width - 14);
            sy = laneY - 16;
            sigLane = lane;
          }
          signals.push({
            id: `icon-${sig.id}`,
            signalId: sig.id,
            kind: sig.kind,
            aspect: sig.aspect,
            x: sx,
            y: sy,
            lane: sigLane,
          });
        });
      }

      // Posisi kereta uji pada lajur ini.
      const blockById = new Map(laneBlocks.map((b) => [b.id, b]));
      for (const probe of input.testProbes) {
        const block = blockById.get(probe.blockId);
        if (!block || probe.status === 'arrived') continue;
        const blockRatioStart = segment.lengthM > 0 ? block.startOffsetM / segment.lengthM : 0;
        const blockWidthPx = clampNum(segment.lengthM > 0 ? block.lengthM / segment.lengthM : 0, 0, 1) * trackWidth;
        const frac = clampNum(block.lengthM > 0 ? probe.offsetM / block.lengthM : 0, 0, 1);
        const direction = probe.direction === -1 ? 1 - frac : frac;
        const x = CORRIDOR_LEFT + blockRatioStart * trackWidth + direction * blockWidthPx;
        const speedKmh = Math.round(probe.speedMs * 3.6);
        probes.push({
          probeId: probe.id,
          x,
          y: laneY + LANE_BLOCK_HEIGHT / 2,
          propulsion: probe.propulsion,
          text: `${probe.name} · ${speedKmh} km/j${probe.status === 'holding' ? ' · tertahan' : ''}`,
        });
      }
    });
  });

  return {
    mode: 'corridor',
    width: CORRIDOR_WIDTH,
    height,
    lines,
    blocks,
    signals,
    boards,
    probes,
    turnouts: [],
    texts,
    stationId: null,
    segmentId: null,
  };
}

// ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
// Tampilan 2 — Stasiun (lurus + loop trapesium + siding + wesel <> + kaskade)
// ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━

const STATION_VIEW_WIDTH = 880;
const STATION_VIEW_HEIGHT = 330;

export function buildStationLayout(input: PpkaInput, stationId: string | null): PpkaLayout {
  const stations = input.stations
    .filter((st) => st.status === 'active')
    .slice()
    .sort(byId);
  const station = stations.find((st) => st.id === stationId) ?? stations[0] ?? null;
  const lines: PpkaLine[] = [];
  const blocks: PpkaBlockRect[] = [];
  const signals: PpkaSignalIcon[] = [];
  const boards: PpkaBoardIcon[] = [];
  const probes: PpkaProbeIcon[] = [];
  const turnouts: PpkaTurnout[] = [];
  const texts: PpkaText[] = [];

  if (!station || !station.nodeId) {
    return {
      mode: 'station',
      width: STATION_VIEW_WIDTH,
      height: 220,
      lines,
      blocks,
      signals,
      boards,
      probes,
      turnouts,
      texts: [{ id: 'station-empty', x: STATION_VIEW_WIDTH / 2, y: 110, text: 'Belum ada stasiun aktif.', tone: 'muted', anchor: 'middle' }],
      stationId: station ? station.id : null,
      segmentId: null,
    };
  }

  const topo = input.stationTopologies[station.id];
  const W = STATION_VIEW_WIDTH;
  const L = 60;
  const R = W - 60;
  const sidingCount = Math.max(0, Math.min(4, station.sidingTracks));
  // Kapasitas patch: jalur peron 2..6 → jumlah loop per lajur mengikuti blok peron (ceil/floor).
  const platformIds = topo?.platformBlockIds ?? [];
  const laneLoopCount = (lane: 'fwd' | 'bwd'): number => {
    let maxIndex = -1;
    for (const id of platformIds) {
      const match = /-(fwd|bwd)(?:-(\d+))?$/.exec(id);
      if (!match || match[1] !== lane) continue;
      const idx = match[2] === undefined ? 0 : Number(match[2]);
      if (Number.isFinite(idx) && idx > maxIndex) maxIndex = idx;
    }
    return Math.max(1, maxIndex + 1);
  };
  const bwdLoops = laneLoopCount('bwd');
  const fwdLoops = laneLoopCount('fwd');
  const extraRows = Math.max(0, Math.max(bwdLoops, fwdLoops) - 1);
  const LOOP_ROW_GAP = 26;
  const topShift = extraRows * LOOP_ROW_GAP;
  const sidingYs: number[] = [];
  for (let i = 0; i < sidingCount; i += 1) sidingYs.push(38 + i * 14);
  const loopTopY = 116 + topShift;
  const trackTopY = 164 + topShift;
  const trackBottomY = 218 + topShift;
  const loopBottomY = 266 + topShift;
  const viewHeight = STATION_VIEW_HEIGHT + extraRows * LOOP_ROW_GAP * 2;
  const loopYFor = (lane: 'fwd' | 'bwd', index: number): number =>
    lane === 'bwd'
      ? loopTopY - Math.min(index, bwdLoops - 1) * LOOP_ROW_GAP
      : loopBottomY + Math.min(index, fwdLoops - 1) * LOOP_ROW_GAP;
  const hasThrough = topo?.hasThroughTrack === true || station.hasThroughTrack === true;
  const adjacentSegments = input.segments.filter(
    (seg) => seg.status === 'active' && (seg.fromNodeId === station.nodeId || seg.toNodeId === station.nodeId),
  );
  const powerOutAdj = adjacentSegments.some((seg) => isSegmentPowerOut(seg, input.segLaa, input.faults));
  const degradedAdj = input.signalDegradedAreas.some((area) =>
    area.status === 'active' && area.affectedSegmentIds.some((id) => adjacentSegments.some((seg) => seg.id === id)),
  );

  texts.push({
    id: `station-title-${station.id}`,
    x: 16,
    y: 20,
    text: `${station.name} · ${station.id}`,
    tone: 'title',
    select: { kind: 'station', id: station.id },
  });
  if (powerOutAdj) {
    texts.push({ id: `station-badge-power-${station.id}`, x: W - 16, y: 20, text: 'LAA Putus', tone: 'danger', anchor: 'end' });
  }
  if (degradedAdj) {
    texts.push({ id: `station-badge-deg-${station.id}`, x: W - 16, y: 20, text: 'Gangguan Sinyal', tone: 'warning', anchor: 'end' });
  }

  // Jalur lurus (atas = bwd/←, bawah = fwd/→)
  lines.push({
    id: `st-main-bwd-${station.id}`,
    points: [
      { x: L, y: trackTopY },
      { x: R, y: trackTopY },
    ],
    kind: 'rail',
    lane: 'bwd',
    state: powerOutAdj ? 'power-out' : 'normal',
  });
  lines.push({
    id: `st-main-fwd-${station.id}`,
    points: [
      { x: L, y: trackBottomY },
      { x: R, y: trackBottomY },
    ],
    kind: 'rail',
    lane: 'fwd',
    state: powerOutAdj ? 'power-out' : 'normal',
  });
  // Trapesium jalur belok/peron (satu loop per jalur peron 1..6).
  for (const lane of ['bwd', 'fwd'] as const) {
    const loops = lane === 'bwd' ? bwdLoops : fwdLoops;
    const trackY = lane === 'bwd' ? trackTopY : trackBottomY;
    for (let k = 0; k < loops; k += 1) {
      const y = loopYFor(lane, k);
      lines.push({
        id: `st-loop-${lane}-${station.id}-${k}`,
        points: [
          { x: L + 24, y: trackY },
          { x: L + 132, y },
          { x: R - 132, y },
          { x: R - 24, y: trackY },
        ],
        kind: 'loop',
        lane,
        state: 'normal',
      });
    }
  }
  // Wesel belah ketupat <> di titik percabangan.
  const pushTurnout = (id: string, x: number, y: number): void => {
    turnouts.push({ id: `wesel-${station.id}-${id}`, x, y, stationId: station.id });
  };
  pushTurnout('top-entry', L + 24, trackTopY);
  pushTurnout('top-exit', R - 24, trackTopY);
  pushTurnout('bottom-entry', L + 24, trackBottomY);
  pushTurnout('bottom-exit', R - 24, trackBottomY);
  for (let k = 0; k < bwdLoops; k += 1) {
    const y = loopYFor('bwd', k);
    pushTurnout(`loop-top-${k}-a`, L + 132, y);
    pushTurnout(`loop-top-${k}-b`, R - 132, y);
  }
  for (let k = 0; k < fwdLoops; k += 1) {
    const y = loopYFor('fwd', k);
    pushTurnout(`loop-bottom-${k}-a`, L + 132, y);
    pushTurnout(`loop-bottom-${k}-b`, R - 132, y);
  }

  // Siding: cabang pendek buntu dari sisi luar jalur belok atas.
  for (let i = 0; i < sidingCount; i += 1) {
    const y = sidingYs[i] as number;
    lines.push({
      id: `st-siding-${station.id}-${i}`,
      points: [
        { x: L + 170, y: loopTopY },
        { x: L + 232, y },
        { x: R - 240, y },
      ],
      kind: 'siding',
      lane: 'bwd',
      state: 'normal',
    });
    lines.push({
      id: `st-siding-buffer-${station.id}-${i}`,
      points: [
        { x: R - 240, y: y - 7 },
        { x: R - 240, y: y + 7 },
      ],
      kind: 'buffer',
      lane: 'both',
      state: 'normal',
    });
    pushTurnout(`siding-${i}`, L + 170, loopTopY);
  }

  // Arah lajur.
  texts.push({ id: `st-arrow-bwd-${station.id}`, x: R - 6, y: trackTopY - 8, text: '← bwd', tone: 'muted', anchor: 'end' });
  texts.push({ id: `st-arrow-fwd-${station.id}`, x: R - 6, y: trackBottomY + 16, text: '→ fwd', tone: 'muted', anchor: 'end' });

  // Sinyal stasiun: entry/through/exit + sinyal blok siding.
  const signalById = new Map(input.signals.map((s) => [s.id, s]));
  const pushSignalIcon = (signalId: string, x: number, y: number, fallbackKind: SignalKind, fallbackLane: 'fwd' | 'bwd'): void => {
    const sig = signalById.get(signalId);
    const lane: 'fwd' | 'bwd' = signalId.endsWith('-bwd') ? 'bwd' : signalId.endsWith('-fwd') ? 'fwd' : fallbackLane;
    signals.push({
      id: `icon-${signalId}`,
      signalId,
      kind: sig?.kind ?? fallbackKind,
      aspect: sig?.aspect ?? 'red',
      x: clampNum(x, 26, W - 26),
      y: clampNum(y, 30, viewHeight - 16),
      lane,
    });
  };
  const entryIds = topo?.entrySignalIds ?? [];
  const throughIds = hasThrough ? (topo?.throughSignalIds ?? []) : [];
  const exitIds = topo?.exitSignalIds ?? [];
  for (const id of entryIds) {
    const lane: 'fwd' | 'bwd' = id.endsWith('-bwd') ? 'bwd' : 'fwd';
    if (lane === 'fwd') pushSignalIcon(id, L + 18, trackBottomY + 30, 'entry', 'fwd');
    else pushSignalIcon(id, R - 18, trackTopY - 30, 'entry', 'bwd');
  }
  for (const id of throughIds) {
    const lane: 'fwd' | 'bwd' = id.endsWith('-bwd') ? 'bwd' : 'fwd';
    if (lane === 'fwd') pushSignalIcon(id, R - 22, trackBottomY + 30, 'through', 'fwd');
    else pushSignalIcon(id, L + 22, trackTopY - 30, 'through', 'bwd');
  }
  for (const id of exitIds) {
    const parsed = /-(fwd|bwd)(?:-(\d+))?$/.exec(id);
    const lane: 'fwd' | 'bwd' = parsed?.[1] === 'bwd' ? 'bwd' : 'fwd';
    const idx = parsed?.[2] === undefined ? 0 : Number(parsed[2]);
    const loopY = loopYFor(lane, Number.isFinite(idx) ? idx : 0);
    if (lane === 'fwd') pushSignalIcon(id, R - 118, loopY + 24, 'exit', 'fwd');
    else pushSignalIcon(id, L + 118, loopY - 24, 'exit', 'bwd');
  }
  const sidingBlockIds = topo?.sidingBlockIds ?? [];
  sidingBlockIds.forEach((blockId, i) => {
    const sig = input.signals.find(
      (candidate) => candidate.kind === 'block' && candidate.governedBlockIds.includes(blockId),
    );
    if (!sig) return;
    pushSignalIcon(sig.id, L + 206 + i * 84, (sidingYs[i] ?? 38) + 13, 'block', 'bwd');
  });

  // Papan kecepatan (belah ketupat kuning).
  const stationBoards = input.speedBoards.filter((board) => board.refId === station.id);
  const throughBoard = stationBoards.find((b) => b.anchorKind === 'station-through');
  const loopBoard = stationBoards.find((b) => b.anchorKind === 'station-loop');
  const sidingBoard = stationBoards.find((b) => b.anchorKind === 'siding');
  if (throughBoard) {
    boards.push({
      id: `st-board-through-${station.id}`,
      boardId: throughBoard.id,
      label: throughBoard.label,
      speedKmh: throughBoard.speedKmh,
      anchorKind: throughBoard.anchorKind,
      x: W / 2,
      y: (trackTopY + trackBottomY) / 2,
    });
  }
  if (loopBoard) {
    boards.push({
      id: `st-board-loop-bwd-${station.id}`,
      boardId: loopBoard.id,
      label: loopBoard.label,
      speedKmh: loopBoard.speedKmh,
      anchorKind: loopBoard.anchorKind,
      x: W / 2 - 128,
      y: loopYFor('bwd', bwdLoops - 1) - 16,
    });
    boards.push({
      id: `st-board-loop-fwd-${station.id}`,
      boardId: loopBoard.id,
      label: loopBoard.label,
      speedKmh: loopBoard.speedKmh,
      anchorKind: loopBoard.anchorKind,
      x: W / 2 + 128,
      y: loopYFor('fwd', fwdLoops - 1) + 18,
    });
  }
  if (sidingBoard && sidingCount > 0) {
    boards.push({
      id: `st-board-siding-${station.id}`,
      boardId: sidingBoard.id,
      label: sidingBoard.label,
      speedKmh: sidingBoard.speedKmh,
      anchorKind: sidingBoard.anchorKind,
      x: W / 2 + 60,
      y: (sidingYs[0] as number) - 2,
    });
  }

  // Probe pada blok stasiun (platform/through/siding).
  const stationBlockById = new Map(
    input.blocks.filter((b) => b.stationId === station.id).map((b) => [b.id, b]),
  );
  for (const probe of input.testProbes) {
    const block = stationBlockById.get(probe.blockId);
    if (!block || probe.status === 'arrived') continue;
    let y = trackBottomY;
    if (block.kind === 'platform') y = loopYFor(block.lane === 'bwd' ? 'bwd' : 'fwd', block.index);
    else if (block.kind === 'through') y = block.lane === 'bwd' ? trackTopY : trackBottomY;
    else if (block.kind === 'siding') y = sidingYs[block.index] ?? 38;
    const frac = clampNum(block.lengthM > 0 ? probe.offsetM / block.lengthM : 0, 0, 1);
    const x = W / 2 + (frac - 0.5) * 190;
    const speedKmh = Math.round(probe.speedMs * 3.6);
    probes.push({
      probeId: probe.id,
      x,
      y,
      propulsion: probe.propulsion,
      text: `${probe.name} · ${speedKmh} km/j`,
    });
  }

  return {
    mode: 'station',
    width: W,
    height: viewHeight,
    lines,
    blocks,
    signals,
    boards,
    probes,
    turnouts,
    texts,
    stationId: station.id,
    segmentId: null,
  };
}

// ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
// Tampilan 4 — Skematik Depo 6..28 jalur (parallel ladder yard)
// ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━

const DEPOT_VIEW_WIDTH = 960;
/** Jarak lateral antar jalur simpan & panjang badan jalur pada skematik PPKA (px viewBox). */
const DEPOT_VIEW_TRACK_SPACING_PX = 18;

/** Skematik depo: leher 40 km/j, jalur simpan 1..N 30 km/j, wesel `<>`, buffer, entry/exit. */
export function buildDepotLayout(input: PpkaInput, depotId: string | null): PpkaLayout {
  const depots = (input.depots ?? [])
    .filter((dp) => dp.status === 'active' && dp.nodeId !== null)
    .slice()
    .sort(byId);
  const depot = depots.find((dp) => dp.id === depotId) ?? depots[0] ?? null;
  const lines: PpkaLine[] = [];
  const blocks: PpkaBlockRect[] = [];
  const signals: PpkaSignalIcon[] = [];
  const boards: PpkaBoardIcon[] = [];
  const turnouts: PpkaTurnout[] = [];
  const texts: PpkaText[] = [];
  if (!depot) {
    return {
      mode: 'depot',
      width: DEPOT_VIEW_WIDTH,
      height: 220,
      lines,
      blocks,
      signals,
      boards,
      probes: [],
      turnouts,
      texts: [{ id: 'depot-empty', x: DEPOT_VIEW_WIDTH / 2, y: 110, text: 'Belum ada depo aktif.', tone: 'muted', anchor: 'middle' }],
      stationId: null,
      segmentId: null,
      depotId: null,
    };
  }
  const topo = input.depotTopologies?.[depot.id];
  const trackCount = topo?.trackCount ?? Math.min(28, Math.max(6, Math.round(depot.slots)));
  const twoWings = trackCount > 8;
  const rightCount = twoWings ? Math.ceil(trackCount / 2) : trackCount;
  const leftCount = twoWings ? Math.floor(trackCount / 2) : 0;
  const SPACING = DEPOT_VIEW_TRACK_SPACING_PX;
  const STEP_U = SPACING / Math.tan((26 * Math.PI) / 180);
  const BODY = 190;
  const LEAD_X = 20;
  const LADDER_X = 150;
  const headerH = 44;
  const maxTurnU = Math.max(rightCount, leftCount) * STEP_U;
  const xEnd = LADDER_X + maxTurnU + BODY;
  const W = Math.max(DEPOT_VIEW_WIDTH, Math.ceil(xEnd + 40));
  const leadY = headerH + 26 + leftCount * SPACING;
  const height = Math.max(220, Math.ceil(leadY + rightCount * SPACING + 44));

  texts.push({
    id: `depot-title-${depot.id}`,
    x: 16,
    y: 20,
    text: `${depot.name} · ${depot.id}`,
    tone: 'title',
  });
  texts.push({
    id: `depot-badge-${depot.id}`,
    x: 16,
    y: 36,
    text: `Depo: ${trackCount} jalur · 30km/j`,
    tone: 'label',
  });

  // ── Leher masuk 40 km/j: berhenti di LADDER_X (titik wesel leher; tanpa batang menerus) ──
  lines.push({
    id: `depot-lead-${depot.id}`,
    points: [
      { x: LEAD_X, y: leadY },
      { x: LADDER_X, y: leadY },
    ],
    kind: 'rail',
    lane: 'both',
    state: 'normal',
  });

  // ── Rencana jalur (wesel sisir bebas silangan — algoritma sama dengan peta zoom-in) ──
  interface PpkaDepotTrack {
    readonly index: number;
    readonly sign: 1 | -1;
    readonly uTurn: number;
    readonly v: number;
  }
  const planned: PpkaDepotTrack[] = [];
  let nextIndex = 1;
  if (!twoWings) {
    for (let j = 0; j < rightCount; j += 1) {
      planned.push({ index: nextIndex, sign: 1, uTurn: j * STEP_U, v: j * SPACING });
      nextIndex += 1;
    }
  } else {
    for (let j = 1; j <= rightCount; j += 1) {
      planned.push({ index: nextIndex, sign: 1, uTurn: j * STEP_U, v: j * SPACING });
      nextIndex += 1;
    }
    for (let j = 1; j <= leftCount; j += 1) {
      planned.push({ index: nextIndex, sign: -1, uTurn: j * STEP_U, v: -j * SPACING });
      nextIndex += 1;
    }
  }
  const spines: Array<{ sign: 1 | -1; endU: number; endV: number }> = twoWings
    ? [
        { sign: 1, endU: rightCount * STEP_U, endV: rightCount * SPACING },
        { sign: -1, endU: leftCount * STEP_U, endV: -leftCount * SPACING },
      ]
    : [
        {
          sign: 1,
          endU: Math.max(0, rightCount - 1) * STEP_U,
          endV: Math.max(0, rightCount - 1) * SPACING,
        },
      ];
  for (const spine of spines) {
    lines.push({
      id: `depot-ladder-${depot.id}-${spine.sign > 0 ? 'right' : 'left'}`,
      points: [
        { x: LADDER_X, y: leadY },
        { x: LADDER_X + spine.endU, y: leadY + spine.endV },
      ],
      kind: 'siding',
      lane: 'both',
      state: 'normal',
    });
  }

  // ── Sinyal kapsul: entry di mulut ladder, exit di ujung keluar leher menghadap jaringan ──
  const signalById = new Map(input.signals.map((s) => [s.id, s]));
  const pushSig = (signalId: string, x: number, y: number, fallback: SignalKind): void => {
    const sig = signalById.get(signalId);
    signals.push({
      id: `icon-${signalId}`,
      signalId,
      kind: sig?.kind ?? fallback,
      aspect: sig?.aspect ?? 'red',
      x: clampNum(x, 26, W - 26),
      y: clampNum(y, 26, height - 16),
      lane: 'both',
    });
  };
  for (const id of topo?.entrySignalIds ?? [`sig-entry-${depot.id}`]) {
    pushSig(id, LADDER_X - 34, leadY - 26, 'entry');
  }
  (topo?.exitSignalIds ?? [`sig-exit-${depot.id}-fwd`]).forEach((id, i) => {
    pushSig(id, LEAD_X + 40 + i * 42, leadY + (i % 2 === 0 ? 26 : -26), 'exit');
  });

  // ── Papan kecepatan: 40 km/j di leher; 30 km/j di tengah area jalur simpan hijau ──
  const depotBoards = input.speedBoards.filter((b) => b.refId === depot.id);
  const leadBoard = depotBoards.find((b) => b.anchorKind === 'depot-lead');
  const trackBoard = depotBoards.find((b) => b.anchorKind === 'depot-track');
  if (leadBoard) {
    boards.push({
      id: `depot-board-lead-${depot.id}`,
      boardId: leadBoard.id,
      label: leadBoard.label,
      speedKmh: leadBoard.speedKmh,
      anchorKind: leadBoard.anchorKind,
      x: (LEAD_X + LADDER_X) / 2,
      y: leadY + 22,
    });
  }

  const blockStates = computePpkaBlockStates(input);
  for (const track of planned) {
    const xTurn = LADDER_X + track.uTurn;
    const y = leadY + track.v;
    lines.push({
      id: `depot-track-${depot.id}-${track.index}`,
      points: [
        { x: xTurn, y },
        { x: xEnd, y },
      ],
      kind: 'siding',
      lane: 'both',
      state: 'normal',
    });
    lines.push({
      id: `depot-track-buffer-${depot.id}-${track.index}`,
      points: [
        { x: xEnd, y: y - 6 },
        { x: xEnd, y: y + 6 },
      ],
      kind: 'buffer',
      lane: 'both',
      state: 'normal',
    });
    turnouts.push({ id: `wesel-${depot.id}-${track.index}`, x: xTurn, y, stationId: depot.id });
    texts.push({
      id: `depot-label-${depot.id}-${track.index}`,
      x: xTurn + 4,
      y: y - 4,
      text: `J${track.index}`,
      tone: 'muted',
    });
    const blockId = topo?.trackBlockIds[track.index - 1];
    const block = blockId ? input.blocks.find((b) => b.id === blockId) : undefined;
    blocks.push({
      blockId: blockId ?? `blk-${depot.id}-track-${track.index}`,
      segmentId: `depot:${depot.id}`,
      lane: 'both',
      blockMode: 'conventional',
      index: track.index,
      lengthM: block?.lengthM ?? 400,
      x: xTurn + 6,
      y: y - 9,
      width: Math.max(20, xEnd - xTurn - 6),
      height: 18,
      label: null,
      state: blockId ? blockStates.get(blockId) ?? 'free' : 'free',
    });
  }

  if (trackBoard) {
    const uEndRel = maxTurnU + BODY;
    if (twoWings) {
      for (const sign of [1, -1] as const) {
        const group = planned.filter((t) => t.sign === sign);
        if (group.length === 0) continue;
        const vCenter = group.reduce((sum, t) => sum + t.v, 0) / group.length;
        const uTurnMid = group.reduce((sum, t) => sum + t.uTurn, 0) / group.length;
        boards.push({
          id: `depot-board-track-${depot.id}-${sign > 0 ? 'right' : 'left'}`,
          boardId: trackBoard.id,
          label: trackBoard.label,
          speedKmh: trackBoard.speedKmh,
          anchorKind: trackBoard.anchorKind,
          x: LADDER_X + (uTurnMid + uEndRel) / 2,
          y: leadY + vCenter,
        });
      }
    } else {
      const group = planned;
      const vCenter = group.reduce((sum, t) => sum + t.v, 0) / Math.max(1, group.length);
      const uTurnMid = group.reduce((sum, t) => sum + t.uTurn, 0) / Math.max(1, group.length);
      boards.push({
        id: `depot-board-track-${depot.id}`,
        boardId: trackBoard.id,
        label: trackBoard.label,
        speedKmh: trackBoard.speedKmh,
        anchorKind: trackBoard.anchorKind,
        x: LADDER_X + (uTurnMid + uEndRel) / 2,
        y: leadY + vCenter,
      });
    }
  }

  // Probe pada blok jalur simpan.
  const probes: PpkaProbeIcon[] = [];
  for (const probe of input.testProbes) {
    if (probe.status === 'arrived') continue;
    const blockId = probe.blockId;
    if (!topo?.trackBlockIds.includes(blockId)) continue;
    const trackIndex = topo.trackBlockIds.indexOf(blockId) + 1;
    const track = planned.find((t) => t.index === trackIndex);
    if (!track) continue;
    const xTurn = LADDER_X + track.uTurn;
    const speedKmh = Math.round(probe.speedMs * 3.6);
    probes.push({
      probeId: probe.id,
      x: xTurn + Math.min(70, Math.max(10, (xEnd - xTurn) * 0.3)),
      y: leadY + track.v,
      propulsion: probe.propulsion,
      text: `${probe.name} · ${speedKmh} km/j`,
    });
  }

  return {
    mode: 'depot',
    width: W,
    height,
    lines,
    blocks,
    signals,
    boards,
    probes,
    turnouts,
    texts,
    stationId: null,
    segmentId: null,
    depotId: depot.id,
  };
}

// ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
// Tampilan 3 — Seksi Single Track & Token
// ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━

const SINGLE_WIDTH = 960;
const SINGLE_ROW_HEIGHT = 122;
const SINGLE_TOP_PAD = 40;

export function buildSingleTrackLayout(input: PpkaInput): PpkaLayout {
  const states = computePpkaBlockStates(input);
  const sections = input.singleTrackSections.slice().sort(byId);
  const lines: PpkaLine[] = [];
  const signals: PpkaSignalIcon[] = [];
  const probes: PpkaProbeIcon[] = [];
  const texts: PpkaText[] = [];
  const blocks: PpkaBlockRect[] = [];

  if (sections.length === 0) {
    return {
      mode: 'single-track',
      width: SINGLE_WIDTH,
      height: 200,
      lines,
      blocks,
      signals,
      boards: [],
      probes,
      turnouts: [],
      texts: [
        { id: 'single-empty', x: SINGLE_WIDTH / 2, y: 100, text: 'Belum ada seksi single track aktif.', tone: 'muted', anchor: 'middle' },
      ],
      stationId: null,
      segmentId: null,
    };
  }

  const probeById = new Map(input.testProbes.map((p) => [p.id, p]));
  const segmentById = new Map(input.segments.map((seg) => [seg.id, seg]));
  const height = SINGLE_TOP_PAD + sections.length * SINGLE_ROW_HEIGHT + 16;

  sections.forEach((section, index) => {
    const rowTop = SINGLE_TOP_PAD + index * SINGLE_ROW_HEIGHT;
    const lineY = rowTop + 56;
    const segment = segmentById.get(section.segmentId);
    const state = states.get(section.blockId) ?? 'free';
    const powerOut = segment ? isSegmentPowerOut(segment, input.segLaa, input.faults) : false;
    const degraded = input.signalDegradedAreas.some(
      (area) => area.status === 'active' && area.affectedSegmentIds.includes(section.segmentId),
    );
    texts.push({
      id: `sec-title-${section.id}`,
      x: 16,
      y: rowTop + 16,
      text: `Seksi ${section.id} · ${section.segmentId}`,
      tone: 'title',
      select: { kind: 'section', id: section.id },
    });
    texts.push({
      id: `sec-policy-${section.id}`,
      x: 16,
      y: rowTop + 34,
      text: `Kebijakan persilangan: ${crossingPolicyLabel(section.policy ?? input.policies.crossingPolicy)}`,
      tone: 'muted',
    });
    lines.push({
      id: `sec-rail-${section.id}`,
      points: [
        { x: 70, y: lineY },
        { x: SINGLE_WIDTH - 70, y: lineY },
      ],
      kind: 'rail',
      lane: 'both',
      state: powerOut ? 'power-out' : degraded ? 'degraded' : state === 'free' ? 'normal' : state,
    });
    const owner = section.tokenOwnerTrainId ? probeById.get(section.tokenOwnerTrainId) : undefined;
    texts.push({
      id: `sec-owner-${section.id}`,
      x: SINGLE_WIDTH / 2,
      y: rowTop + 42,
      text: `Token: ${owner ? `${owner.name} (${owner.id})` : section.tokenOwnerTrainId ?? 'kosong'}`,
      tone: section.tokenOwnerTrainId ? 'ok' : 'muted',
      anchor: 'middle',
      select: { kind: 'section', id: section.id },
    });
    texts.push({ id: `sec-dir-fwd-${section.id}`, x: SINGLE_WIDTH / 2 - 70, y: lineY - 12, text: '→ fwd', tone: 'muted', anchor: 'end' });
    texts.push({ id: `sec-dir-bwd-${section.id}`, x: SINGLE_WIDTH / 2 + 70, y: lineY - 12, text: '← bwd', tone: 'muted', anchor: 'start' });
    // Antrean rute yang menunggu seksi ini (bukan pemilik token).
    const waiting = input.routes
      .filter(
        (route) =>
          (route.status === 'pending' || route.status === 'active') &&
          route.trainId !== section.tokenOwnerTrainId &&
          route.steps.some((step) => step.blockId === section.blockId),
      )
      .slice()
      .sort((a, b) => {
        if (a.requestedAtTick !== b.requestedAtTick) return a.requestedAtTick - b.requestedAtTick;
        return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
      });
    const queueNames = waiting.map((route) => {
      const probe = probeById.get(route.trainId);
      return probe ? probe.name : route.trainId;
    });
    texts.push({
      id: `sec-queue-${section.id}`,
      x: 70,
      y: rowTop + 94,
      text: `Antrean: ${queueNames.length > 0 ? queueNames.join(', ') : '-'}`,
      tone: 'label',
    });
    if (powerOut) {
      texts.push({ id: `sec-badge-power-${section.id}`, x: SINGLE_WIDTH - 16, y: rowTop + 16, text: 'LAA Putus', tone: 'danger', anchor: 'end' });
    }
    if (degraded) {
      texts.push({ id: `sec-badge-deg-${section.id}`, x: SINGLE_WIDTH - 16, y: rowTop + 34, text: 'Gangguan Sinyal — 40 km/j', tone: 'warning', anchor: 'end' });
    }

    // Sinyal blok pada seksi (fwd di kiri, bwd di kanan).
    const secSignals = input.signals
      .filter(
        (sig) =>
          sig.kind === 'block' &&
          sig.segmentId === section.segmentId &&
          sig.governedBlockIds.includes(section.blockId),
      )
      .slice()
      .sort(byId);
    for (const sig of secSignals) {
      const isBwd = sig.id.endsWith('-bwd');
      signals.push({
        id: `icon-${sig.id}`,
        signalId: sig.id,
        kind: sig.kind,
        aspect: sig.aspect,
        x: isBwd ? SINGLE_WIDTH - 96 : 96,
        y: isBwd ? lineY + 16 : lineY - 16,
        lane: isBwd ? 'bwd' : 'fwd',
      });
    }

    // Probe di seksi single track.
    for (const probe of input.testProbes) {
      if (probe.blockId !== section.blockId || probe.status === 'arrived') continue;
      const block = input.blocks.find((b) => b.id === section.blockId);
      const frac = clampNum(block && block.lengthM > 0 ? probe.offsetM / block.lengthM : 0, 0, 1);
      const x = SINGLE_WIDTH / 2 + (frac - 0.5) * 240;
      const speedKmh = Math.round(probe.speedMs * 3.6);
      probes.push({
        probeId: probe.id,
        x,
        y: lineY,
        propulsion: probe.propulsion,
        text: `${probe.name} · ${speedKmh} km/j`,
      });
    }
  });

  return {
    mode: 'single-track',
    width: SINGLE_WIDTH,
    height,
    lines,
    blocks,
    signals,
    boards: [],
    probes,
    turnouts: [],
    texts,
    stationId: null,
    segmentId: null,
  };
}

/** Dispatcher layout skematik PPKA menurut tab tampilan. */
export function buildPpkaLayout(
  input: PpkaInput,
  mode: PpkaViewMode,
  stationId: string | null = null,
): PpkaLayout {
  if (mode === 'station') return buildStationLayout(input, stationId);
  if (mode === 'single-track') return buildSingleTrackLayout(input);
  if (mode === 'depot') return buildDepotLayout(input, stationId);
  return buildCorridorLayout(input);
}

