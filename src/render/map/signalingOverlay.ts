/**
 * signalingOverlay.ts — Overlay HTML/SVG presisi untuk zoom-in Tahap 3C:
 *  - Sinyal: kapsul hitam horizontal 3-slot (hijau kiri / kuning tengah / merah kanan).
 *  - Papan kecepatan: belah ketupat kuning dengan teks horizontal (tidak ikut miring).
 *  - Label span "350m", label status non-auto-350, dan titik indikator zoom menengah.
 *
 * Pembaruan 100% imperatif (tanpa React): posisi dihitung dari `map.project` yang
 * diberikan MapController pada event kamera. Viewport culling + batas elemen DOM.
 */

import type { Coord, SignalAspect, SignalKind } from '../../engine/types';
import type { SnapshotSignal } from '../../engine/snapshot';
import {
  DETAIL_ZOOM_THRESHOLD,
  MEDIUM_DETAIL_ZOOM_THRESHOLD,
  SIGNAL_LABEL_ZOOM_THRESHOLD,
  type DetailBoardAnchor,
  type DetailScene,
} from './stationDetailGeometry';

export type OverlayZoomMode = 'hidden' | 'compact' | 'full';

/** Mode overlay menurut zoom & toggle "Detail Sinyal & Kecepatan". */
export function overlayModeFor(zoom: number, detailEnabled: boolean): OverlayZoomMode {
  if (!detailEnabled || !Number.isFinite(zoom) || zoom < MEDIUM_DETAIL_ZOOM_THRESHOLD) return 'hidden';
  if (zoom < DETAIL_ZOOM_THRESHOLD) return 'compact';
  return 'full';
}

export const OVERLAY_MAX_ELEMENTS = 100;
export const OVERLAY_MAX_SIGNALS = 55;
export const OVERLAY_MAX_BOARDS = 24;
export const OVERLAY_MAX_LABELS = 24;
/** Radius layar zona eksklusi leher depo (px): sinyal blok & teks sekunder di dekatnya disembunyikan. */
export const DEPOT_EXCLUSION_RADIUS_PX = 48;
/** Radius layar zona eksklusi sinyal stasiun (px): sinyal blok koridor yang menumpuk disembunyikan. */
export const STATION_SIGNAL_EXCLUSION_RADIUS_PX = 46;
/** Setengah ukuran AABB elemen untuk anti-collision pass layar (px). */
export const OVERLAY_SIGNAL_HALF_W = 13;
export const OVERLAY_SIGNAL_HALF_H = 7;
export const OVERLAY_BOARD_HALF = 12;
export const OVERLAY_TEXT_HALF_H = 8;
/** Ambang skip tulis transform (px) agar tidak menulis ulang style tiap frame. */
export const OVERLAY_POSITION_EPSILON_PX = 0.5;
export const VIEWPORT_CULL_MARGIN_PX = 80;
export const BOARD_SCREEN_MIN_DISTANCE_PX = 26;
/** Zona penghindar ikon + badge nama stasiun (piksel layar) agar sinyal tidak menumpuk. */
export const STATION_AVOID_HALF_WIDTH_PX = 48;
export const STATION_AVOID_TOP_PX = 26;
export const STATION_AVOID_BOTTOM_PX = 42;

export interface ScreenAnchor {
  readonly id: string;
  readonly x: number;
  readonly y: number;
}

export interface OverlayViewport {
  readonly width: number;
  readonly height: number;
  readonly zoom: number;
  readonly bearing: number;
  readonly pitch: number;
}

/** Culling ketat: hanya anchor yang berada dalam viewport + margin piksel. */
export function cullScreenAnchors<T extends ScreenAnchor>(
  anchors: ReadonlyArray<T>,
  viewport: OverlayViewport,
  marginPx: number = VIEWPORT_CULL_MARGIN_PX,
): ReadonlyArray<T> {
  return anchors.filter(
    (anchor) =>
      Number.isFinite(anchor.x) &&
      Number.isFinite(anchor.y) &&
      anchor.x >= -marginPx &&
      anchor.x <= viewport.width + marginPx &&
      anchor.y >= -marginPx &&
      anchor.y <= viewport.height + marginPx,
  );
}

/** Urutkan anchor dari yang paling dekat pusat layar (deterministik: id sebagai tie-break). */
export function sortByCenterDistance<T extends ScreenAnchor>(
  anchors: ReadonlyArray<T>,
  viewport: OverlayViewport,
): ReadonlyArray<T> {
  const cx = viewport.width / 2;
  const cy = viewport.height / 2;
  return anchors
    .slice()
    .sort((a, b) => {
      const da = (a.x - cx) * (a.x - cx) + (a.y - cy) * (a.y - cy);
      const db = (b.x - cx) * (b.x - cx) + (b.y - cy) * (b.y - cy);
      if (da !== db) return da - db;
      return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
    });
}

/**
 * Dorong anchor (sinyal/papan) keluar dari zona ikon + label stasiun agar tidak menumpuk di pusat stasiun.
 * Murni & deterministik: arah dorongan mengikuti vektor relatif semula terhadap pusat stasiun.
 */
export function avoidStationOverlap<T extends ScreenAnchor>(
  anchors: ReadonlyArray<T>,
  stationAnchors: ReadonlyArray<ScreenAnchor>,
): ReadonlyArray<T> {
  if (stationAnchors.length === 0) return anchors;
  return anchors.map((anchor) => {
    let x = anchor.x;
    let y = anchor.y;
    for (const station of stationAnchors) {
      const dx = x - station.x;
      const dy = y - station.y;
      const insideX = Math.abs(dx) < STATION_AVOID_HALF_WIDTH_PX;
      const insideY = dy > -STATION_AVOID_TOP_PX && dy < STATION_AVOID_BOTTOM_PX;
      if (!insideX || !insideY) continue;
      const needX = Math.abs(dx) > 1e-6 ? (STATION_AVOID_HALF_WIDTH_PX + 1) / Math.abs(dx) : Infinity;
      const edgeY = dy >= 0 ? STATION_AVOID_BOTTOM_PX + 1 : STATION_AVOID_TOP_PX + 1;
      const needY = Math.abs(dy) > 1e-6 ? edgeY / Math.abs(dy) : Infinity;
      if (!Number.isFinite(needX) && !Number.isFinite(needY)) {
        y = station.y + STATION_AVOID_BOTTOM_PX + 1;
      } else {
        const scale = Math.min(needX, needY);
        x = station.x + dx * scale;
        y = station.y + dy * scale;
      }
    }
    return { ...anchor, x, y };
  });
}

/** Buang anchor yang layarnya terlalu rapat dengan anchor sebelumnya (anti-tumpang-tindih). */
export function dedupeScreenPositions<T extends ScreenAnchor>(
  anchors: ReadonlyArray<T>,
  minDistancePx: number = BOARD_SCREEN_MIN_DISTANCE_PX,
): ReadonlyArray<T> {
  const kept: T[] = [];
  for (const anchor of anchors) {
    let tooClose = false;
    for (const existing of kept) {
      if (Math.hypot(anchor.x - existing.x, anchor.y - existing.y) < minDistancePx) {
        tooClose = true;
        break;
      }
    }
    if (!tooClose) kept.push(anchor);
  }
  return kept;
}

/** Teks UI overlay yang dilempar dari `strings.id.ts` (render tidak mengimpor ui/**). */
export interface SignalingOverlayLabels {
  readonly signalTypeEntry: string;
  readonly signalTypeThrough: string;
  readonly signalTypeExit: string;
  readonly signalTypeBlock: string;
  readonly aspectLabel: string;
  readonly aspectGreen: string;
  readonly aspectYellow: string;
  readonly aspectRed: string;
  readonly limitLabel: string;
  readonly modeLabel: string;
  readonly modeAutoBlock: string;
  readonly modeSingleTrack: string;
  readonly modeConventional: string;
  readonly boardTitle: string;
  readonly boardKindSegment: string;
  readonly boardKindThrough: string;
  readonly boardKindLoop: string;
  readonly boardKindSiding: string;
  readonly boardKindDepotLead: string;
  readonly boardKindDepotTrack: string;
  readonly statusSingleTrack: string;
  readonly statusConventional: string;
  readonly statusPowerOut: string;
  readonly reasons: Readonly<Record<string, string>>;
}

export interface TooltipContent {
  readonly title: string;
  readonly lines: ReadonlyArray<string>;
}

export function signalKindLabel(labels: SignalingOverlayLabels, kind: SignalKind): string {
  if (kind === 'entry') return labels.signalTypeEntry;
  if (kind === 'through') return labels.signalTypeThrough;
  if (kind === 'exit') return labels.signalTypeExit;
  return labels.signalTypeBlock;
}

export function aspectLabel(labels: SignalingOverlayLabels, aspect: SignalAspect): string {
  if (aspect === 'green') return labels.aspectGreen;
  if (aspect === 'yellow') return labels.aspectYellow;
  return labels.aspectRed;
}

function blockModeLabel(labels: SignalingOverlayLabels, mode: string | null): string | null {
  if (mode === 'auto-block-350') return labels.modeAutoBlock;
  if (mode === 'single-track-token') return labels.modeSingleTrack;
  if (mode === 'conventional') return labels.modeConventional;
  return null;
}

/** Susun isi tooltip sinyal (judul + baris info ringkas Bahasa Indonesia). */
export function buildSignalTooltip(labels: SignalingOverlayLabels, signal: SnapshotSignal): TooltipContent {
  const title = signalKindLabel(labels, signal.kind);
  const reasonText = labels.reasons[signal.aspectReason] ?? '';
  const aspectText =
    signal.aspect === 'red'
      ? `Aspek: ${aspectLabel(labels, signal.aspect)}${reasonText ? ` (${reasonText})` : ''}`
      : `Aspek: ${aspectLabel(labels, signal.aspect)}${reasonText ? ` (${reasonText})` : ''}`;
  const lines: string[] = [aspectText, `${labels.limitLabel}: ${signal.aspectMaxSpeedKmh} km/j`];
  const mode = blockModeLabel(labels, signal.blockMode);
  if (mode) lines.push(`${labels.modeLabel}: ${mode}`);
  return { title, lines };
}

export function boardKindLabel(labels: SignalingOverlayLabels, anchorKind: string): string {
  if (anchorKind === 'station-through') return labels.boardKindThrough;
  if (anchorKind === 'station-loop') return labels.boardKindLoop;
  if (anchorKind === 'siding') return labels.boardKindSiding;
  if (anchorKind === 'depot-lead') return labels.boardKindDepotLead;
  if (anchorKind === 'depot-track') return labels.boardKindDepotTrack;
  return labels.boardKindSegment;
}

/** Susun isi tooltip papan kecepatan. */
export function buildBoardTooltip(labels: SignalingOverlayLabels, anchor: DetailBoardAnchor): TooltipContent {
  const lines: string[] = [
    boardKindLabel(labels, anchor.anchorKind),
    `${labels.limitLabel}: ${Math.round(anchor.speedKmh)} km/j`,
  ];
  const mode = blockModeLabel(labels, anchor.blockMode);
  if (mode) lines.push(`${labels.modeLabel}: ${mode}`);
  return { title: labels.boardTitle, lines };
}

export interface SignalingOverlayOptions {
  readonly labels: SignalingOverlayLabels;
  readonly onSelect?: (info: { readonly kind: 'signal' | 'board'; readonly id: string }) => void;
}

export interface SignalingOverlayUpdateInput {
  readonly scene: DetailScene;
  readonly signals: ReadonlyArray<SnapshotSignal>;
  readonly project: (coord: Coord) => { readonly x: number; readonly y: number } | null;
  readonly viewport: OverlayViewport;
  readonly detailEnabled: boolean;
  readonly interactive: boolean;
  /** Titik pusat ikon stasiun di layar (untuk penghindar tumpang-tindih sinyal/papan). */
  readonly stationAnchors?: ReadonlyArray<ScreenAnchor>;
}

type ElementKind = 'signal' | 'board' | 'span' | 'status' | 'dot-signal' | 'dot-board' | 'badge';

interface DesiredElement extends ScreenAnchor {
  readonly key: string;
  readonly kind: ElementKind;
  readonly signal?: SnapshotSignal;
  readonly board?: DetailBoardAnchor;
  readonly text?: string;
  readonly tone?: string;
}

const ASPECT_ORDER: Readonly<Record<SignalAspect, number>> = { green: 0, yellow: 1, red: 2 };

export interface OverlayPlannedElement extends ScreenAnchor {
  readonly key: string;
  readonly kind: ElementKind;
  readonly id: string;
  readonly signal?: SnapshotSignal;
  readonly board?: DetailBoardAnchor;
  readonly text?: string;
  readonly tone?: string;
}

interface Box {
  readonly x0: number;
  readonly y0: number;
  readonly x1: number;
  readonly y1: number;
}

function boxOverlaps(a: Box, b: Box): boolean {
  return a.x0 < b.x1 && a.x1 > b.x0 && a.y0 < b.y1 && a.y1 > b.y0;
}

function screenBox(x: number, y: number, halfW: number, halfH: number): Box {
  return { x0: x - halfW, y0: y - halfH, x1: x + halfW, y1: y + halfH };
}

function withinRadius(ax: number, ay: number, points: ReadonlyArray<{ x: number; y: number }>, radius: number): boolean {
  for (const point of points) {
    if (Math.hypot(ax - point.x, ay - point.y) < radius) return true;
  }
  return false;
}

/**
 * Rencanakan elemen overlay (murni, tanpa DOM):
 * 1) proyeksi + culling viewport + sort pusat layar;
 * 2) zona eksklusi leher depo: sinyal blok / teks sekunder < 48 px dari sinyal leher depo disembunyikan;
 * 3) kapsul sinyal & papan kecepatan berprioritas; teks ("350m", status, badge) disembunyikan bila
 *    AABB-nya beririsan dengan kapsul/papan/teks lain.
 */
export function planOverlayElements(
  input: SignalingOverlayUpdateInput,
  labels?: SignalingOverlayLabels,
): {
  readonly mode: OverlayZoomMode;
  readonly elements: ReadonlyArray<OverlayPlannedElement>;
} {
  const mode = overlayModeFor(input.viewport.zoom, input.detailEnabled);
  if (mode === 'hidden') return { mode, elements: [] };
  const signalById = new Map(input.signals.map((s) => [s.id, s]));
  const stationAnchors = input.stationAnchors ?? [];
  // Teks status memakai label dari strings.id.ts bila diberikan (planner murni tetap bisa dipakai tes).
  const statusPowerOut = labels?.statusPowerOut ?? 'LAA Putus — Blok Otomatis Nonaktif';
  const statusSingleTrack = labels?.statusSingleTrack ?? 'Single track — Token Blok';
  const statusConventional = labels?.statusConventional ?? 'Blok konvensional (non-LAA)';
  // Titik terlindungi: sinyal leher depo (entry/exit ber-depotId) & papan leher depo 40 km/j.
  const protectedPoints: Array<{ x: number; y: number }> = [];
  for (const anchor of input.scene.signalAnchors) {
    const sig = signalById.get(anchor.signalId);
    if (!sig || !sig.depotId) continue;
    const projected = input.project(anchor.coord);
    if (projected) protectedPoints.push({ x: projected.x, y: projected.y });
  }
  for (const board of input.scene.boardAnchors) {
    if (board.anchorKind !== 'depot-lead') continue;
    const projected = input.project(board.coord);
    if (projected) protectedPoints.push({ x: projected.x, y: projected.y });
  }
  // Titik sinyal stasiun (stationId terisi): sinyal blok koridor yang terlalu dekat disembunyikan.
  const stationSignalPoints: Array<{ x: number; y: number }> = [];
  for (const anchor of input.scene.signalAnchors) {
    const sig = signalById.get(anchor.signalId);
    if (!sig || sig.stationId == null) continue;
    const projected = input.project(anchor.coord);
    if (projected) stationSignalPoints.push({ x: projected.x, y: projected.y });
  }
  if (mode === 'compact') {
    const dots: OverlayPlannedElement[] = [];
    for (const anchor of input.scene.signalAnchors) {
      const signal = signalById.get(anchor.signalId);
      if (!signal) continue;
      const projected = input.project(anchor.coord);
      if (!projected) continue;
      if (
        signal.kind === 'block' &&
        !signal.depotId &&
        protectedPoints.length > 0 &&
        withinRadius(projected.x, projected.y, protectedPoints, DEPOT_EXCLUSION_RADIUS_PX)
      ) {
        continue;
      }
      if (
        signal.kind === 'block' &&
        signal.stationId == null &&
        stationSignalPoints.length > 0 &&
        withinRadius(projected.x, projected.y, stationSignalPoints, STATION_SIGNAL_EXCLUSION_RADIUS_PX)
      ) {
        continue;
      }
      dots.push({ key: 'dotsig-' + anchor.signalId, kind: 'dot-signal', id: anchor.signalId, x: projected.x, y: projected.y, signal });
    }
    for (const board of input.scene.boardAnchors) {
      const projected = input.project(board.coord);
      if (!projected) continue;
      dots.push({ key: 'dotboard-' + board.boardId, kind: 'dot-board', id: board.boardId, x: projected.x, y: projected.y, board });
    }
    const adjusted = avoidStationOverlap(dots, stationAnchors);
    const visible = cullScreenAnchors(adjusted, input.viewport);
    return { mode, elements: sortByCenterDistance(visible, input.viewport).slice(0, OVERLAY_MAX_ELEMENTS) };
  }
  // ── Mode penuh ──
  const signalCandidates: OverlayPlannedElement[] = [];
  for (const anchor of input.scene.signalAnchors) {
    const signal = signalById.get(anchor.signalId);
    if (!signal) continue;
    const projected = input.project(anchor.coord);
    if (!projected) continue;
    if (
      signal.kind === 'block' &&
      !signal.depotId &&
      protectedPoints.length > 0 &&
      withinRadius(projected.x, projected.y, protectedPoints, DEPOT_EXCLUSION_RADIUS_PX)
    ) {
      continue;
    }
    if (
      signal.kind === 'block' &&
      signal.stationId == null &&
      stationSignalPoints.length > 0 &&
      withinRadius(projected.x, projected.y, stationSignalPoints, STATION_SIGNAL_EXCLUSION_RADIUS_PX)
    ) {
      continue;
    }
    signalCandidates.push({ key: 'sig-' + anchor.signalId, kind: 'signal', id: anchor.signalId, x: projected.x, y: projected.y, signal });
  }
  const adjustedSignals = sortByCenterDistance(cullScreenAnchors(avoidStationOverlap(signalCandidates, stationAnchors), input.viewport), input.viewport);
  const placedBoxes: Box[] = [];
  const placedPoints: Array<{ x: number; y: number }> = [];
  const signals: OverlayPlannedElement[] = [];
  // Sinyal leher depo selalu ditempatkan lebih dulu agar tidak tersingkir collision pass.
  const orderedSignals = [
    ...adjustedSignals.filter((item) => item.signal?.depotId != null),
    ...adjustedSignals.filter((item) => item.signal?.depotId == null),
  ];
  for (const item of orderedSignals) {
    if (signals.length >= OVERLAY_MAX_SIGNALS) break;
    const box = screenBox(item.x, item.y, OVERLAY_SIGNAL_HALF_W, OVERLAY_SIGNAL_HALF_H);
    if (placedBoxes.some((b) => boxOverlaps(box, b))) continue;
    placedBoxes.push(box);
    placedPoints.push({ x: item.x, y: item.y });
    signals.push(item);
  }
  const boardCandidates: OverlayPlannedElement[] = [];
  for (const board of input.scene.boardAnchors) {
    const projected = input.project(board.coord);
    if (!projected) continue;
    boardCandidates.push({ key: 'board-' + board.boardId, kind: 'board', id: board.boardId, x: projected.x, y: projected.y, board });
  }
  const adjustedBoards = avoidStationOverlap(boardCandidates, stationAnchors);
  const boardOrdered = sortByCenterDistance(cullScreenAnchors(adjustedBoards, input.viewport), input.viewport);
  const boards: OverlayPlannedElement[] = [];
  const boardPoints: Array<{ x: number; y: number }> = [];
  for (const item of boardOrdered) {
    if (boards.length >= OVERLAY_MAX_BOARDS) break;
    // Dedupe antar-papan saja (jarak layar minimum); papan tetap diprioritaskan di atas teks.
    if (boardPoints.some((p) => Math.hypot(item.x - p.x, item.y - p.y) < BOARD_SCREEN_MIN_DISTANCE_PX)) continue;
    boardPoints.push({ x: item.x, y: item.y });
    placedBoxes.push(screenBox(item.x, item.y, OVERLAY_BOARD_HALF, OVERLAY_BOARD_HALF));
    placedPoints.push({ x: item.x, y: item.y });
    boards.push(item);
  }
  // Label teks (prioritas rendah): sembunyikan bila AABB beririsan dengan kapsul/papan/teks lain.
  const labelCandidates: Array<OverlayPlannedElement & { readonly sortOrder: number }> = [];
  let order = 0;
  for (const span of input.scene.spanLabels) {
    const projected = input.project(span.coord);
    if (!projected) continue;
    if (protectedPoints.length > 0 && withinRadius(projected.x, projected.y, protectedPoints, DEPOT_EXCLUSION_RADIUS_PX)) continue;
    labelCandidates.push({ key: 'span-' + span.blockId, kind: 'span', id: span.blockId, x: projected.x, y: projected.y, text: span.label, sortOrder: order++ });
  }
  for (const status of input.scene.statusLabels) {
    const projected = input.project(status.coord);
    if (!projected) continue;
    if (protectedPoints.length > 0 && withinRadius(projected.x, projected.y, protectedPoints, DEPOT_EXCLUSION_RADIUS_PX)) continue;
    labelCandidates.push({
      key: 'status-' + status.id,
      kind: 'status',
      id: status.id,
      x: projected.x,
      y: projected.y,
      text:
        status.kind === 'power-out'
          ? statusPowerOut
          : status.kind === 'single-track'
            ? statusSingleTrack
            : statusConventional,
      tone: status.kind,
      sortOrder: order++,
    });
  }
  for (const badge of input.scene.depotBadges ?? []) {
    const projected = input.project(badge.coord);
    if (!projected) continue;
    labelCandidates.push({ key: 'badge-' + badge.id, kind: 'badge', id: badge.id, x: projected.x, y: projected.y, text: badge.text, sortOrder: order++ });
  }
  const visibleLabels = sortByCenterDistance(cullScreenAnchors(labelCandidates, input.viewport), input.viewport);
  const labelItems: OverlayPlannedElement[] = [];
  for (const item of visibleLabels) {
    if (labelItems.length >= OVERLAY_MAX_LABELS) break;
    const textLength = item.text?.length ?? 0;
    const halfW = Math.min(64, 8 + textLength * 3.1);
    const box = screenBox(item.x, item.y, halfW, OVERLAY_TEXT_HALF_H);
    if (placedBoxes.some((b) => boxOverlaps(box, b))) continue;
    placedBoxes.push(box);
    placedPoints.push({ x: item.x, y: item.y });
    labelItems.push(item);
  }
  return { mode, elements: [...signals, ...boards, ...labelItems].slice(0, OVERLAY_MAX_ELEMENTS) };
}

/**
 * Overlay persinyalan imperatif: satu root DOM berisi elemen ber-key (pool).
 * Tidak pernah memanggil setState React; hanya mengubah transform/kelas saat update.
 */
export class SignalingOverlay {
  private readonly root: HTMLDivElement;
  private readonly tooltip: HTMLDivElement;
  private readonly labels: SignalingOverlayLabels;
  private readonly onSelect: SignalingOverlayOptions['onSelect'];
  private readonly elements = new Map<string, HTMLElement>();
  private readonly tooltips = new Map<string, TooltipContent>();
  private readonly keyByElement = new WeakMap<HTMLElement, string>();
  private interactive = false;
  private pinnedKey: string | null = null;
  private hoveredKey: string | null = null;
  private destroyed = false;
  private lastViewport: OverlayViewport = { width: 0, height: 0, zoom: 0, bearing: 0, pitch: 0 };
  /** Posisi tulis terakhir per key (px terbulatkan) untuk skip update < 0.5 px. */
  private readonly lastPositions = new Map<string, { readonly x: number; readonly y: number }>();

  constructor(container: HTMLElement, options: SignalingOverlayOptions) {
    this.labels = options.labels;
    this.onSelect = options.onSelect;
    this.root = document.createElement('div');
    this.root.className = 'nt-sig-overlay';
    this.root.setAttribute('aria-hidden', 'true');
    container.appendChild(this.root);
    this.tooltip = document.createElement('div');
    this.tooltip.className = 'nt-sig-tooltip';
    this.tooltip.hidden = true;
    container.appendChild(this.tooltip);
  }

  getActiveElementCount(): number {
    return this.elements.size;
  }

  hideTooltip(): void {
    this.pinnedKey = null;
    this.hoveredKey = null;
    this.tooltip.hidden = true;
  }

  update(input: SignalingOverlayUpdateInput): void {
    if (this.destroyed) return;
    this.lastViewport = input.viewport;
    this.interactive = input.interactive;
    this.root.classList.toggle('is-interactive', input.interactive);
    const plan = planOverlayElements(input, this.labels);
    const mode = plan.mode;
    if (mode === 'hidden') {
      this.clearElements();
      this.hideTooltip();
      return;
    }
    const desired = plan.elements as DesiredElement[];
    const desiredKeys = new Set<string>();
    for (const item of desired) desiredKeys.add(item.key);

    // Buang elemen yang tak lagi terlihat (pool DOM dipertahankan untuk sisanya).
    for (const [key, el] of [...this.elements]) {
      if (!desiredKeys.has(key)) {
        el.remove();
        this.elements.delete(key);
        this.tooltips.delete(key);
        this.lastPositions.delete(key);
        if (this.hoveredKey === key) this.hoveredKey = null;
        if (this.pinnedKey === key) this.pinnedKey = null;
      }
    }

    // Sub-pill teks ("Sinyal blok" dsb.) hanya tampil pada zoom >= 16.5; tooltip tetap lengkap.
    let labelVisible = input.viewport.zoom >= SIGNAL_LABEL_ZOOM_THRESHOLD;
    if (mode === 'compact') labelVisible = false;
    for (const item of desired) {
      const element = this.ensureElement(item);
      const x = Math.round(item.x);
      const y = Math.round(item.y);
      const last = this.lastPositions.get(item.key);
      if (
        !last ||
        Math.abs(last.x - x) >= OVERLAY_POSITION_EPSILON_PX ||
        Math.abs(last.y - y) >= OVERLAY_POSITION_EPSILON_PX
      ) {
        this.lastPositions.set(item.key, { x, y });
        element.style.transform = `translate3d(${x}px, ${y}px, 0) translate(-50%, -50%)`;
      }
      this.applyElementState(element, item, labelVisible);
    }
    // Tooltip yang dipin/di-hover ikut bergerak bersama elemennya.
    const activeKey = this.pinnedKey ?? this.hoveredKey;
    if (activeKey) {
      const anchor = desired.find((d) => d.key === activeKey);
      if (anchor && (anchor.kind === 'signal' || anchor.kind === 'board')) {
        this.positionTooltip(anchor.x, anchor.y);
      } else {
        this.tooltip.hidden = true;
      }
    }
  }

  private ensureElement(item: DesiredElement): HTMLElement {
    const existing = this.elements.get(item.key);
    if (existing) return existing;
    const el = document.createElement('div');
    el.dataset['key'] = item.key;
    this.keyByElement.set(el, item.key);
    if (item.kind === 'signal') {
      el.className = 'nt-sigmark nt-sigmark--signal';
      const capsule = document.createElement('div');
      capsule.className = 'nt-sigmark__capsule';
      capsule.setAttribute('role', 'img');
      for (let i = 0; i < 3; i += 1) {
        const slot = document.createElement('span');
        slot.className = 'nt-sigcapsule__slot';
        capsule.appendChild(slot);
      }
      const dir = document.createElement('div');
      dir.className = 'nt-sigmark__dir';
      dir.setAttribute('aria-hidden', 'true');
      const caption = document.createElement('div');
      caption.className = 'nt-sigmark__caption';
      el.appendChild(capsule);
      el.appendChild(dir);
      el.appendChild(caption);
      this.attachInteractivity(el, item.key, 'signal', item.id);
    } else if (item.kind === 'board') {
      el.className = 'nt-sigmark nt-sigmark--board';
      const diamond = document.createElement('div');
      diamond.className = 'nt-speedboard';
      const text = document.createElement('span');
      text.className = 'nt-speedboard__text';
      diamond.appendChild(text);
      el.appendChild(diamond);
      this.attachInteractivity(el, item.key, 'board', item.id);
    } else if (item.kind === 'span') {
      el.className = 'nt-spanlabel';
    } else if (item.kind === 'status') {
      el.className = 'nt-statuslabel';
    } else if (item.kind === 'badge') {
      el.className = 'nt-depotbadge';
    } else if (item.kind === 'dot-signal') {
      el.className = 'nt-sigdot';
    } else {
      el.className = 'nt-sigdot nt-sigdot--board';
    }
    this.root.appendChild(el);
    this.elements.set(item.key, el);
    return el;
  }

  private attachInteractivity(el: HTMLElement, key: string, kind: 'signal' | 'board', id: string): void {
    el.addEventListener('pointerdown', (event) => {
      if (!this.interactive) return;
      event.stopPropagation();
    });
    el.addEventListener('pointerenter', () => {
      if (!this.interactive || this.pinnedKey) return;
      this.hoveredKey = key;
      this.showTooltip(key, el);
    });
    el.addEventListener('pointerleave', () => {
      if (this.hoveredKey === key) this.hoveredKey = null;
      if (!this.pinnedKey) this.tooltip.hidden = true;
      else if (this.hoveredKey === null) this.showTooltip(this.pinnedKey, this.elements.get(this.pinnedKey));
    });
    el.addEventListener('click', (event) => {
      if (!this.interactive) return;
      event.stopPropagation();
      event.preventDefault();
      this.pinnedKey = this.pinnedKey === key ? null : key;
      if (this.pinnedKey) this.showTooltip(key, el);
      else this.tooltip.hidden = true;
      this.onSelect?.({ kind, id });
    });
  }

  private applyElementState(el: HTMLElement, item: DesiredElement, labelVisible: boolean): void {
    if (item.kind === 'signal' && item.signal) {
      const signal = item.signal;
      const cacheKey =
        signal.aspect +
        ':' +
        signal.aspectReason +
        ':' +
        labelVisible +
        ':' +
        String(this.interactive) +
        ':' +
        String(this.lastViewport.zoom < 15.8);
      if (el.dataset['draw'] === cacheKey) return;
      el.dataset['draw'] = cacheKey;
      el.dataset['aspect'] = signal.aspect;
      const dirSign: 1 | -1 =
        signal.dirSign === -1 || (signal.dirSign === undefined && signal.lane === 'bwd') ? -1 : 1;
      el.dataset['dir'] = dirSign === -1 ? 'bwd' : 'fwd';
      el.dataset['direction'] = dirSign === -1 ? 'bwd' : 'fwd';
      el.dataset['lane'] = signal.lane;
      const dirEl = el.children[1] as HTMLElement | undefined;
      if (dirEl && dirEl.classList.contains('nt-sigmark__dir')) {
        const glyph = dirSign === -1 ? '\u25C0' : '\u25B6';
        if (dirEl.textContent !== glyph) dirEl.textContent = glyph;
      }
      const capsule = el.firstElementChild as HTMLElement | null;
      if (capsule) {
        capsule.classList.toggle('is-compact', !labelVisible && this.lastViewport.zoom < 15.8);
        const activeIndex = ASPECT_ORDER[signal.aspect];
        const slots = capsule.children;
        for (let i = 0; i < slots.length; i += 1) {
          const slot = slots[i] as HTMLElement;
          slot.classList.toggle('is-on', i === activeIndex);
          slot.classList.toggle('is-green', i === 0 && i === activeIndex);
          slot.classList.toggle('is-yellow', i === 1 && i === activeIndex);
          slot.classList.toggle('is-red', i === 2 && i === activeIndex);
          slot.classList.toggle('is-off', i !== activeIndex);
        }
        capsule.setAttribute('aria-label', `${signalKindLabel(this.labels, signal.kind)}: ${aspectLabel(this.labels, signal.aspect)}`);
      }
      const caption = el.lastElementChild as HTMLElement | null;
      if (caption) {
        const text = signalKindLabel(this.labels, signal.kind);
        if (caption.textContent !== text) caption.textContent = text;
        caption.classList.toggle('is-visible', labelVisible);
      }
      this.tooltips.set(item.key, buildSignalTooltip(this.labels, signal));
      el.classList.toggle('is-interactive', this.interactive);
    } else if (item.kind === 'board' && item.board) {
      const board = item.board;
      el.dataset['anchorKind'] = board.anchorKind;
      el.dataset['blockMode'] = board.blockMode ?? '';
      const diamond = el.firstElementChild as HTMLElement | null;
      const text = diamond?.firstElementChild as HTMLElement | null;
      if (text && text.textContent !== board.label) text.textContent = board.label;
      if (diamond) diamond.classList.toggle('is-compact', this.lastViewport.zoom < 15.4);
      this.tooltips.set(item.key, buildBoardTooltip(this.labels, board));
      el.classList.toggle('is-interactive', this.interactive);
    } else if (item.kind === 'span') {
      const text = item.text ?? '';
      if (el.textContent !== text) el.textContent = text;
    } else if (item.kind === 'status') {
      const text = item.text ?? '';
      if (el.textContent !== text) el.textContent = text;
      el.dataset['tone'] = item.tone ?? 'conventional';
    } else if (item.kind === 'badge') {
      const text = item.text ?? '';
      if (el.textContent !== text) el.textContent = text;
    } else if (item.kind === 'dot-signal' && item.signal) {
      el.dataset['aspect'] = item.signal.aspect;
    }
  }

  private showTooltip(key: string, el: HTMLElement | undefined): void {
    const content = this.tooltips.get(key);
    if (!content || !el) {
      this.tooltip.hidden = true;
      return;
    }
    this.tooltip.replaceChildren();
    const title = document.createElement('div');
    title.className = 'nt-sig-tooltip__title';
    title.textContent = content.title;
    this.tooltip.appendChild(title);
    for (const line of content.lines) {
      const row = document.createElement('div');
      row.className = 'nt-sig-tooltip__row';
      row.textContent = line;
      this.tooltip.appendChild(row);
    }
    const transform = el.style.transform;
    const match = /translate3d\((-?[\d.]+)px,\s*(-?[\d.]+)px/.exec(transform);
    if (match) {
      this.positionTooltip(Number(match[1]), Number(match[2]));
    }
    this.tooltip.hidden = false;
  }

  private positionTooltip(x: number, y: number): void {
    if (this.tooltip.hidden) return;
    const clampedX = Math.max(90, Math.min(Math.max(90, this.lastViewport.width - 90), x));
    const clampedY = Math.max(60, y - 16);
    this.tooltip.style.left = `${clampedX.toFixed(1)}px`;
    this.tooltip.style.top = `${clampedY.toFixed(1)}px`;
  }

  private clearElements(): void {
    for (const el of this.elements.values()) el.remove();
    this.elements.clear();
    this.tooltips.clear();
    this.lastPositions.clear();
  }

  destroy(): void {
    if (this.destroyed) return;
    this.destroyed = true;
    this.clearElements();
    this.root.remove();
    this.tooltip.remove();
  }
}
