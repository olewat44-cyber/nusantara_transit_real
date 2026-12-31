/**
 * mapController.ts — Pengendali peta MapLibre GL JS untuk Nusantara Transit (SYS-14).
 *
 * - Peta datar putih-hijau dari sumber lokal (GeoJSON atau PMTiles); tanpa tile publik.
 * - Kamera: pan, zoom, rotate, tilt, reset; maxBounds Indonesia; histeresis 2D/3D 5°/10°.
 * - Fallback 2D otomatis bila WebGL2 tidak tersedia atau konteks gagal (tanpa crash).
 */

import { Map as MapLibreMap, addProtocol, setWorkerUrl, type MapMouseEvent } from 'maplibre-gl';
import 'maplibre-gl/dist/maplibre-gl.css';
// Aset worker MapLibre dilayani lokal (bukan CDN) lewat impor Vite ?url.
import maplibreWorkerUrl from 'maplibre-gl/dist/maplibre-gl-worker.mjs?url';
import { Protocol } from 'pmtiles';
import {
  CAMERA_LIMITS,
  CAMERA_STEP,
  INDONESIA_MAX_BOUNDS,
  INITIAL_CAMERA,
  PAN_VECTORS,
  clampCamera,
  detectWebGL2,
  next3DMode,
  normalizeBearing,
  type CameraState,
  type PanDirection,
} from '../camera/camera';
import { addRegionLayers } from './regionLayers';
import {
  NETWORK_PICK_LAYERS,
  addNetworkLayers,
  updateGarduRadiusLayer,
  updateNetworkLayers,
  type NetworkMapData,
} from './networkLayers';
import { buildBaseStyle, type BaseSource } from './style';
import {
  buildDetailScene,
  computeProbeTrack,
  DETAIL_ZOOM_THRESHOLD,
  distanceMeters,
  segmentGeometryPoints,
  type DetailScene,
} from './stationDetailGeometry';
import {
  addTrain2DLayers,
  ringColorOfCategory,
  TrainCloseCanvasOverlay,
  TrainLabelOverlay,
  updateTrain2DLayers,
  type TrainBadgeInput,
  type TrainCarFeatureInput,
  type TrainLabelItem,
} from '../trains/train2dLayers';
import {
  buildDepotParkedConsists,
  buildProbeConsist,
  coachCountForLength,
  consistAnchorLngLat,
  lngLatDistanceM,
  metersPerDegLon,
  pathArcTable,
  pointAtArcM,
  resolveTrainRenderMode,
  sampleConsist,
  type DepotParkedUnit,
  type DepotSidingRail,
} from '../trains/trainGeometry';
import { TRAIN_CATEGORY_LABEL_COLOR, trainVisualOf } from '../trains/trainVisualCatalog';
import { buildServiceTrackPath } from '../trains/servicePath';
import {
  buildHaulOutRenderPath,
  buildShuntRenderPose,
  type DepotRailLike,
} from '../trains/depotShuntRender';
import type {
  LngLat,
  PlacedCar,
  TrainInfoCardData,
  TrainModelId,
  TrainRenderConsist,
  TrainRenderMode,
} from '../trains/types';
import type { Train3dHandle } from '../trains/train3dLayer';
import {
  addSignalingDetailLayers,
  updateSignalingDetailLayers,
  type SignalingDetailData,
} from './signalingDetailLayers';
import { SignalingOverlay, type SignalingOverlayLabels } from './signalingOverlay';
import {
  DEPOT_PICK_TOLERANCE_PX,
  DETAIL_DEPOT_PICK_LAYERS,
  NETWORK_PICK_TOLERANCE_PX,
  pickBoxAround,
  pickNetworkEntityWithDepot,
  type NetworkPick,
} from '../picking';
import type { RegionData, Segment as EngineSegment, ServiceRun } from '../../engine/types';

/** 4B3-FIX4: event peta berasal dari gesture pengguna (punya originalEvent), bukan programatik. */
export function isUserMapGesture(event: unknown): boolean {
  return Boolean((event as { originalEvent?: unknown } | null)?.originalEvent);
}

let pmtilesRegistered = false;

/** Toleransi ujung segmen masuk (fallback) — koridor double track bergeser 24 m dari as node. */
const STATION_LEADIN_SNAP_M = 40;

/** 4B3-FIX4 (b): rentang arc engine ↔ arc polyline render untuk satu langkah rute. */
export interface StepArcMap {
  readonly engineStart: number;
  readonly engineEnd: number;
  renderStartArc: number;
  renderEndArc: number;
}

/** Peta arc engine (meter) ke arc polyline render (meter) secara piecewise-linear per langkah. */
export function mapEngineArcToRender(
  stepArcs: ReadonlyArray<StepArcMap>,
  engineArc: number,
  fallback: number,
): number {
  if (stepArcs.length === 0) return fallback;
  for (const step of stepArcs) {
    const lo = Math.min(step.engineStart, step.engineEnd);
    const hi = Math.max(step.engineStart, step.engineEnd);
    if (engineArc >= lo - 1e-6 && engineArc <= hi + 1e-6) {
      const span = step.engineEnd - step.engineStart;
      const t = Math.abs(span) > 1e-9 ? (engineArc - step.engineStart) / span : 0;
      const clamped = Math.max(0, Math.min(1, t));
      return step.renderStartArc + clamped * (step.renderEndArc - step.renderStartArc);
    }
  }
  const first = stepArcs[0]!;
  const last = stepArcs[stepArcs.length - 1]!;
  const lo = Math.min(first.engineStart, last.engineStart, first.engineEnd, last.engineEnd);
  return engineArc <= lo ? first.renderStartArc : last.renderEndArc;
}

/** Panjang polyline (meter) untuk offset arc sisipan (mis. prefix siding hauling_out). */
function polylineLenM(points: ReadonlyArray<LngLat>): number {
  let total = 0;
  for (let i = 1; i < points.length; i += 1) {
    total += lngLatDistanceM(points[i - 1] as LngLat, points[i] as LngLat);
  }
  return total;
}

/**
 * 4B3-FIX5: tambah titik ke polyline tanpa duplikat berimpit (< 0.5 m).
 * Helper level modul agar bisa dipakai di dalam maupun di luar `class MapController`
 * tanpa menduplikasi logika dedup titik.
 */
function appendPathPoints(out: LngLat[], pts: ReadonlyArray<LngLat>): void {
  for (const p of pts) {
    const last = out[out.length - 1];
    if (last && lngLatDistanceM(last, p) < 0.5) continue;
    out.push(p);
  }
}

function ensurePmtilesProtocol(): void {
  if (pmtilesRegistered) return;
  const protocol = new Protocol();
  addProtocol('pmtiles', protocol.tile);
  pmtilesRegistered = true;
}

export interface MapFeatureInfo {
  readonly layerId: string;
  readonly layer: string;
  readonly name: string | null;
  readonly coord: { readonly lng: number; readonly lat: number };
  readonly properties: Record<string, unknown>;
}

/** Target snap piksel saat alat rel aktif (stasiun/depo/node graf atau segmen untuk sisip stasiun). */
export interface MapSnapInfo {
  readonly kind: 'station' | 'depot' | 'node' | 'segment';
  readonly id: string;
  readonly name: string | null;
  readonly coord: { readonly lng: number; readonly lat: number };
  /** Hanya kind='segment': jarak titik proyeksi dari ujung `from` sepanjang geometri (meter). */
  readonly alongM?: number;
}

export interface MapControllerCallbacks {
  readonly onCamera?: (
    state: CameraState,
    info: { readonly is3D: boolean; readonly detailZoomReached: boolean },
  ) => void;
  readonly onFeatureClick?: (info: MapFeatureInfo | null) => void;
  /** Selalu dipanggil saat peta diklik (dipakai alat konstruksi). `snap` terisi bila klik dekat node. */
  readonly onMapClick?: (
    coord: { readonly lng: number; readonly lat: number },
    snap?: MapSnapInfo | null,
  ) => void;
  readonly onMapMouseMove?: (
    coord: { readonly lng: number; readonly lat: number },
    snap?: MapSnapInfo | null,
  ) => void;
  readonly onMapDoubleClick?: () => void;
  readonly onMapContextMenu?: () => void;
  /** Dipanggil bila fitur jaringan pemain (rel/stasiun/depo/wesel) ter-pick. */
  readonly onNetworkClick?: (entity: NetworkPick) => void;
  /** Dipanggil bila badge/bodi kereta (Tahap 4B1) diklik → kartu info baca-saja. */
  readonly onTrainClick?: (info: TrainInfoCardData) => void;
  /** 4B3-FIX4: pengguna menggeser/memutar peta manual → lepas ikuti kamera. */
  readonly onUserMapMove?: () => void;
  /** 4B3-FIX4: consist yang dikuti sudah tidak ada / selesai → lepas ikuti kamera. */
  readonly onFollowLost?: () => void;
  /** Tahap 4B2 — klik stasiun saat mode pemilih stasiun layanan aktif. */
  readonly onStationPick?: (stationId: string) => void;
  readonly onFallback2D?: (reason: string) => void;
  readonly onReady?: () => void;
  readonly onError?: (message: string) => void;
}

export interface MapControllerOptions {
  readonly container: HTMLElement;
  readonly region: RegionData;
  readonly base: BaseSource;
  readonly pixelRatio: number;
  readonly callbacks: MapControllerCallbacks;
  /** Label Bahasa Indonesia untuk overlay sinyal & papan kecepatan (dari strings.id.ts). */
  readonly signalingLabels: SignalingOverlayLabels;
}

const EMPTY_DETAIL_SCENE: DetailScene = {
  stations: [],
  depots: [],
  segments: [],
  probes: [],
  cutBySegment: {},
  signalAnchors: [],
  boardAnchors: [],
  spanLabels: [],
  statusLabels: [],
  depotBadges: [],
};

const CLICKABLE_BASE_LAYERS = ['zones', 'roads', 'admin', 'rail_existing', 'urban', 'green', 'water', 'land'];

/** Layer kereta 2D yang boleh di-pick (badge 2D Jauh & poligon 2D Dekat). */
const TRAIN_PICK_LAYERS = ['nt-trains-far-dot', 'nt-trains-cars-fill'] as const;

/** Sidik ringkas armada & dinas berjalan untuk deteksi perubahan (tanpa rebuild detail scene). */
function fleetSignatureOf(data: SignalingDetailData | null): string {
  const units = data?.fleet?.units ?? [];
  const unitSig = units
    .map(
      (u) =>
        `${u.id}:${u.modelId}:${u.status}:${u.depotId}:${u.coachCount}:${u.formationCars}:${
          u.attachedLocomotiveId ?? '-'
        }`,
    )
    .join('|');
  const runs = data?.services ? Object.values(data.services.activeRuns) : [];
  const runSig = runs
    .map(
      (r) =>
        `${r.id}:${r.phase}:${r.directionArc}:${Math.round(r.pathArcM)}:${Math.round(r.speedKmh)}:${r.pathKind}:${r.locomotiveId ?? '-'}:${r.krlUnitId ?? '-'}:${r.coachIds.length}`,
    )
    .join('|');
  if (unitSig === '' && runSig === '') return '';
  return `${unitSig}#${runSig}`;
}

/**
 * 4B3-FIX4 — geometri rel stasiun untuk jalur render kereta.
 * Rel stasiun hanya punya verteks di ujung transisi & wesel (mis. x = ±372 m), tidak di
 * tengah peron (x = 0). Mencari "verteks terdekat" ke station.coord karena itu memotong rel
 * ratusan meter dari peron. Helper di bawah memproyeksikan titik terdekat ke segmen polyline.
 */
interface NearestOnPolyline {
  readonly index: number;
  readonly t: number;
  readonly point: LngLat;
  readonly distM: number;
}

function nearestPointOnPolyline(points: ReadonlyArray<LngLat>, target: LngLat): NearestOnPolyline {
  if (points.length === 0) return { index: 0, t: 0, point: target, distM: Number.POSITIVE_INFINITY };
  const kx = metersPerDegLon(target[1]);
  const ky = 111_320;
  const tx = target[0] * kx;
  const ty = target[1] * ky;
  if (points.length === 1) {
    const p = points[0] as LngLat;
    return { index: 0, t: 0, point: [p[0], p[1]], distM: lngLatDistanceM(p, target) };
  }
  let best: NearestOnPolyline = {
    index: 0,
    t: 0,
    point: [points[0]![0], points[0]![1]],
    distM: Number.POSITIVE_INFINITY,
  };
  for (let i = 1; i < points.length; i += 1) {
    const a = points[i - 1] as LngLat;
    const b = points[i] as LngLat;
    const ax = a[0] * kx - tx;
    const ay = a[1] * ky - ty;
    const dx = (b[0] - a[0]) * kx;
    const dy = (b[1] - a[1]) * ky;
    const len2 = dx * dx + dy * dy;
    let t = len2 > 1e-12 ? -(ax * dx + ay * dy) / len2 : 0;
    t = Math.max(0, Math.min(1, t));
    const d = Math.hypot(ax + dx * t, ay + dy * t);
    if (d < best.distM) {
      best = {
        index: i,
        t,
        distM: d,
        point: [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t],
      };
    }
  }
  return best;
}

/** Sub-polyline dari titik terdekat `fromTarget` sampai titik terdekat `toTarget` (urutan `points`). */
function slicePolylineBetweenNearest(
  points: ReadonlyArray<LngLat>,
  fromTarget: LngLat,
  toTarget: LngLat,
): LngLat[] {
  if (points.length < 2) return [];
  const a = nearestPointOnPolyline(points, fromTarget);
  const b = nearestPointOnPolyline(points, toTarget);
  const aArc = arcAtNearest(points, a);
  const bArc = arcAtNearest(points, b);
  const [lo, hi] = aArc <= bArc ? [a, b] : [b, a];
  const out: LngLat[] = [[lo.point[0], lo.point[1]]];
  const loIdx = aArc <= bArc ? a.index : b.index;
  const hiIdx = aArc <= bArc ? b.index : a.index;
  for (let i = loIdx; i < hiIdx; i += 1) {
    const p = points[i];
    if (p) out.push([p[0], p[1]]);
  }
  appendPathPoints(out, [[hi.point[0], hi.point[1]]]);
  return out;
}

/** Panjang arc kumulatif ke posisi proyeksi `hit` pada polyline. */
function arcAtNearest(points: ReadonlyArray<LngLat>, hit: NearestOnPolyline): number {
  let acc = 0;
  for (let i = 1; i <= hit.index && i < points.length; i += 1) {
    const a = points[i - 1] as LngLat;
    const b = points[i] as LngLat;
    acc += lngLatDistanceM(a, b) * (i === hit.index ? hit.t : 1);
  }
  if (hit.index === 0) {
    const p = points[0] as LngLat;
    return lngLatDistanceM(p, hit.point);
  }
  return acc;
}

/** Prefix polyline dari titik awal sampai titik terdekat ke `target`. */
function slicePolylinePrefixAtNearest(points: ReadonlyArray<LngLat>, target: LngLat): LngLat[] {
  if (points.length === 0) return [];
  const hit = nearestPointOnPolyline(points, target);
  const out: LngLat[] = [];
  for (let i = 0; i < hit.index; i += 1) {
    const p = points[i] as LngLat;
    out.push([p[0], p[1]]);
  }
  const last = out[out.length - 1];
  if (!last || lngLatDistanceM(last, hit.point) > 0.01) out.push(hit.point);
  return out;
}

/** Sufiks polyline dari titik terdekat ke `target` sampai titik akhir. */
function slicePolylineSuffixAtNearest(points: ReadonlyArray<LngLat>, target: LngLat): LngLat[] {
  if (points.length === 0) return [];
  const hit = nearestPointOnPolyline(points, target);
  const out: LngLat[] = [hit.point];
  for (let i = hit.index; i < points.length; i += 1) {
    const p = points[i] as LngLat;
    if (lngLatDistanceM(out[out.length - 1] as LngLat, p) > 0.01) out.push([p[0], p[1]]);
  }
  return out;
}

/** Salinan polyline yang ujung akhirnya lebih dekat ke `near`. */
function orientPolylineEndingNear(points: ReadonlyArray<LngLat>, near: LngLat): LngLat[] {
  const base = points.map((p) => [p[0], p[1]] as LngLat);
  if (base.length < 2) return base;
  const first = base[0] as LngLat;
  const last = base[base.length - 1] as LngLat;
  return lngLatDistanceM(last, near) <= lngLatDistanceM(first, near) ? base : base.reverse();
}

/** Titik label di sisi kiri kepala kereta (offset tegak lurus agar tidak menimpa kotak). */
function trainLabelAnchor(head: PlacedCar): { readonly lng: number; readonly lat: number } {
  const center = head.centerLngLat;
  const offset = head.widthM / 2 + 4;
  const nx = -Math.cos(head.bearingRad);
  const ny = Math.sin(head.bearingRad);
  return {
    lng: center[0] + (nx * offset) / metersPerDegLon(center[1]),
    lat: center[1] + (ny * offset) / 111_320,
  };
}

function toPmtilesAbsolute(url: string): string {
  try {
    return `pmtiles://${new URL(url, window.location.href).href}`;
  } catch {
    return url;
  }
}

export class MapController {
  private readonly map: MapLibreMap;
  private readonly callbacks: MapControllerCallbacks;
  private readonly canvas: HTMLCanvasElement;
  private fallback2D: boolean;
  private is3D = false;
  private cameraState: CameraState = INITIAL_CAMERA;
  private destroyed = false;
  private loaded = false;
  private networkData: NetworkMapData | null = null;
  private readonly labelLayer: HTMLDivElement;
  private readonly progressLayer: HTMLDivElement;
  private readonly overlay: SignalingOverlay;
  private detailData: SignalingDetailData | null = null;
  private detailScene: DetailScene | null = null;
  private detailEnabled = true;
  private inspectionMode = true;
  /** Snap ke segmen aktif (untuk sisip stasiun di tengah rel); hanya aktif saat alat stasiun. */
  private stationInsertSnapEnabled = false;
  private detailActive = false;
  private detailRaf = 0;
  private lastDetailScene: DetailScene | null = null;
  private lastDetailVisible: boolean | null = null;
  private lastCutKey: string | null = null;
  /** Pool DOM label peta (key -> elemen) — tanpa replaceChildren tiap frame. */
  private readonly labelEls = new Map<string, HTMLElement>();
  /** Pool DOM progress konstruksi (id -> elemen + state tulis terakhir). */
  private readonly progressEls = new Map<
    string,
    {
      readonly el: HTMLElement;
      readonly fill: HTMLElement;
      readonly text: HTMLElement;
      lastX: number;
      lastY: number;
      lastPct: number;
      lastText: string;
      lastVariant: string;
    }
  >();
  /** Kunci identitas input layer jaringan terakhir (skip rebuild GeoJSON saat tidak berubah). */
  private networkAppliedKey: ReadonlyArray<unknown> | null = null;
  /** Gardu yang sedang di-hover (internal, tidak memicu render React). */
  private hoveredGarduId: string | null = null;
  private lastHoverPickMs = -Infinity;
  /** Sidik data detail persinyalan terakhir (skip buildDetailScene saat tidak berubah). */
  private detailApplied: { readonly sig: string; readonly refs: ReadonlyArray<unknown> } | null = null;
  /** ── Tahap 4B1: visual kereta (2D Jauh / 2D Dekat / 3D Dekat) ── */
  private fleetSignature = '';
  private trainConsists: ReadonlyArray<TrainRenderConsist> = [];
  private simPaused = false;
  private simSpeed = 1;
  private simTrainFactor = 1;
  private serviceDisplay = new Map<string, { arc: number; dir: number; phase: string }>();
  private serviceAnim = new Map<
    string,
    {
      arcM: number;
      dirArc: 1 | -1;
      speedMps: number;
      atMs: number;
      lengthM: number;
      reverse: boolean;
      /** 4B3-FIX5: sidik path render — hanya interpolasi bila path belum berubah. */
      pathKey: string;
    }
  >();
  private serviceRaf = 0;
  private shuntAnimAtMs = 0;
  /** 4B3-FIX4: consist id yang diikuti kamera (UI only). */
  private followConsistId: string | null = null;
  /** 4B3-FIX4: interpolator visual langsir (cap kecepatan nyata, reset mulus saat transisi fase). */
  private shuntAnim = new Map<
    string,
    {
      phase: string;
      path: LngLat[];
      table: number[];
      lenM: number;
      displayArc: number;
      targetArc: number;
      /** 4B3-FIX4: kecepatan langsir nyata (m/s) dari engine — dasar cap interpolator rAF. */
      speedMps: number;
      pending: {
        phase: string;
        path: LngLat[];
        table: number[];
        lenM: number;
        targetArc: number;
        /** 4B3-FIX4: kecepatan fase baru — wajib diterapkan saat pindah pending. */
        speedMps: number;
      } | null;
    }
  >();
  private stationPickMode = false;
  private servicePreviewKey = '';
  private servicePreviewSourceReady = false;
  private trainCars: ReadonlyArray<{ readonly consistId: string; readonly car: PlacedCar }> = [];
  private trainVersion = 0;
  private trainAppliedVersion = -1;
  private trainMode: TrainRenderMode | null = null;
  private trainAppliedMode: TrainRenderMode | null = null;
  private trainLabelOverlay: TrainLabelOverlay | null = null;
  private trainCloseCanvas: TrainCloseCanvasOverlay | null = null;
  private train3d: Train3dHandle | null = null;
  private train3dInitStarted = false;
  /** Model kereta uji pilihan Sandbox (null = otomatis dari propulsi probe). */
  private probeModelOverride: TrainModelId | null = null;
  private probeCoachOverride: number | null = null;
  private progressItems: ReadonlyArray<{
    readonly id: string;
    readonly kind: string;
    readonly anchor: { readonly lng: number; readonly lat: number };
    readonly progress: number;
    readonly status: string;
    readonly remainingText: string;
  }> = [];

  private tiltDrag: {
    active: boolean;
    pointerId: number;
    lastX: number;
    lastY: number;
  } = { active: false, pointerId: -1, lastX: 0, lastY: 0 };

  private readonly onPointerDown = (event: PointerEvent): void => {
    if (this.fallback2D) return;
    if (event.button === 1 || (event.button === 0 && event.ctrlKey)) {
      event.preventDefault();
      event.stopPropagation();
      this.tiltDrag = { active: true, pointerId: event.pointerId, lastX: event.clientX, lastY: event.clientY };
      try {
        this.canvas.setPointerCapture(event.pointerId);
      } catch {
        // pointer capture opsional
      }
    }
  };

  private readonly onPointerMove = (event: PointerEvent): void => {
    if (!this.tiltDrag.active || event.pointerId !== this.tiltDrag.pointerId) return;
    event.preventDefault();
    event.stopPropagation();
    const dy = event.clientY - this.tiltDrag.lastY;
    this.tiltDrag.lastX = event.clientX;
    this.tiltDrag.lastY = event.clientY;
    // Tarik ke bawah = pitch naik (0–60°).
    this.tiltBy(-dy * 0.3);
  };

  private readonly onPointerUp = (event: PointerEvent): void => {
    if (event.pointerId !== this.tiltDrag.pointerId) return;
    this.tiltDrag.active = false;
    this.tiltDrag.pointerId = -1;
  };

  constructor(options: MapControllerOptions) {
    this.callbacks = options.callbacks;
    // Setel URL worker MapLibre agar bundler (Vite) memakai aset lokal, bukan path runtime yang tidak ter-emit.
    setWorkerUrl(maplibreWorkerUrl);
    const webgl2 = detectWebGL2();
    this.fallback2D = !webgl2;

    if (options.base.kind === 'pmtiles') {
      ensurePmtilesProtocol();
    }

    const style = buildBaseStyle({
      kind: options.base.kind,
      url: options.base.url,
      pmtilesUrl: options.base.kind === 'pmtiles' ? toPmtilesAbsolute(options.base.url) : undefined,
      indonesiaUrl: '/data/indonesia-base.geojson',
    });

    this.map = new MapLibreMap({
      container: options.container,
      style,
      center: INITIAL_CAMERA.center,
      zoom: INITIAL_CAMERA.zoom,
      pitch: 0,
      bearing: 0,
      minZoom: CAMERA_LIMITS.minZoom,
      maxZoom: CAMERA_LIMITS.maxZoom,
      maxPitch: this.fallback2D ? 0 : CAMERA_LIMITS.maxPitch,
      maxBounds: INDONESIA_MAX_BOUNDS,
      attributionControl: false,
      dragRotate: !this.fallback2D,
      touchPitch: !this.fallback2D,
      pitchWithRotate: !this.fallback2D,
      renderWorldCopies: false,
      pixelRatio: Math.max(1, options.pixelRatio),
      // Antialias WebGL agar garis miring halus (tanpa tangga/bergerigi).
      canvasContextAttributes: { antialias: true },
      fadeDuration: 0,
      refreshExpiredTiles: false,
    });
    this.canvas = this.map.getCanvas();
    this.labelLayer = document.createElement('div');
    this.labelLayer.className = 'nt-map-labels';
    this.labelLayer.setAttribute('aria-hidden', 'true');
    options.container.appendChild(this.labelLayer);
    this.progressLayer = document.createElement('div');
    this.progressLayer.className = 'nt-map-progress-layer';
    this.progressLayer.setAttribute('aria-hidden', 'true');
    options.container.appendChild(this.progressLayer);
    this.overlay = new SignalingOverlay(options.container, { labels: options.signalingLabels });
    this.trainLabelOverlay = new TrainLabelOverlay(options.container);
    this.trainCloseCanvas = new TrainCloseCanvasOverlay(options.container);

    this.map.on('load', () => {
      if (this.destroyed) return;
      try {
        addRegionLayers(this.map, options.region);
        addNetworkLayers(this.map);
        addSignalingDetailLayers(this.map);
        addTrain2DLayers(this.map);
        this.loaded = true;
        if (this.networkData) updateNetworkLayers(this.map, this.networkData);
        this.refreshNetworkForDetail(true);
        this.syncDetailLayers();
        this.renderSignalingDetailOverlay();
      } catch (error) {
        this.callbacks.onError?.(
          `Gagal menambah layer wilayah: ${error instanceof Error ? error.message : String(error)}`,
        );
      }
      this.emitCamera();
      this.renderLabels();
      this.renderProgress();
      this.rebuildTrainConsists();
      this.applyTrainLayers(true);
      this.startTrain3d();
      this.callbacks.onReady?.();
    });

    this.map.on('style.load', () => {
      this.map.setMaxBounds(INDONESIA_MAX_BOUNDS);
    });

    this.map.on('move', () => {
      this.emitCamera();
      this.renderLabels();
      this.renderProgress();
      this.scheduleDetailRender();
    });
    this.map.on('moveend', () => this.emitCamera());
    this.map.on('movestart', (event: unknown) => {
      // Hanya gesture pengguna (punya originalEvent), bukan jumpTo() programatik.
      if (isUserMapGesture(event)) this.callbacks.onUserMapMove?.();
    });
    this.map.on('click', (event: MapMouseEvent) => this.handleClick(event));
    this.map.on('dblclick', () => {
      this.callbacks.onMapDoubleClick?.();
    });
    this.map.on('contextmenu', (event: MapMouseEvent) => {
      event.preventDefault();
      this.callbacks.onMapContextMenu?.();
    });
    this.map.on('mousemove', (event: MapMouseEvent) => {
      // Hover gardu (throttled ~90 ms): radius 12 km hanya tampil untuk gardu yang di-hover.
      const hoverNow = typeof globalThis.performance !== 'undefined' ? globalThis.performance.now() : 0;
      if (hoverNow - this.lastHoverPickMs >= 90 && this.loaded && this.networkData) {
        this.lastHoverPickMs = hoverNow;
        try {
          if (this.map.getLayer('nt-gardus')) {
            const features = this.map.queryRenderedFeatures(pickBoxAround(event.point.x, event.point.y, 8), {
              layers: ['nt-gardus'],
            });
            let foundId: string | null = null;
            for (const feature of features) {
              const props = (feature.properties ?? {}) as Record<string, unknown>;
              if (props['kind'] === 'gardu' && typeof props['id'] === 'string') {
                foundId = props['id'];
                break;
              }
            }
            this.setHoveredGardu(foundId);
          }
        } catch {
          // abaikan kegagalan picking hover
        }
      }
      const raw = { lng: event.lngLat.lng, lat: event.lngLat.lat };
      const snap = this.snapAtPoint(event.point);
      this.callbacks.onMapMouseMove?.(snap ? { ...snap.coord } : raw, snap);
    });

    this.map.on('error', (event: unknown) => {
      const record = event as { error?: { message?: string } } | null;
      const message = record?.error?.message ?? 'Kesalahan peta tidak diketahui.';
      if (import.meta.env.DEV) console.error('[map] error:', message, event);
      const lowered = message.toLowerCase();
      if (!this.fallback2D && (lowered.includes('webgl') || lowered.includes('context lost'))) {
        this.enableFallback2D('Konteks WebGL2 hilang atau gagal dibuat.');
        return;
      }
      this.callbacks.onError?.(message);
    });

    this.canvas.addEventListener('pointerdown', this.onPointerDown, { capture: true });
    this.canvas.addEventListener('pointermove', this.onPointerMove, { capture: true });
    this.canvas.addEventListener('pointerup', this.onPointerUp, { capture: true });
    this.canvas.addEventListener('pointercancel', this.onPointerUp, { capture: true });

    if (this.fallback2D) {
      this.callbacks.onFallback2D?.('WebGL2 tidak tersedia di browser ini.');
    }
  }

  // ━━━━━━━━━━━━━━━━━━━━━━━━ Kamera ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━

  getCamera(): CameraState {
    return this.cameraState;
  }

  isFallback2D(): boolean {
    return this.fallback2D;
  }

  is3DMode(): boolean {
    return this.is3D;
  }

  getMap(): MapLibreMap {
    return this.map;
  }

  /** Aktif/nonaktif zoom ganda (dimatikan saat alat Rel aktif agar dblclick = konfirmasi). */
  setDoubleClickZoom(enabled: boolean): void {
    try {
      if (enabled) this.map.doubleClickZoom.enable();
      else this.map.doubleClickZoom.disable();
    } catch {
      // abaikan bila map belum siap
    }
  }

  /** Data progress bar konstruksi yang dirender mengambang di peta. */
  setConstructionProgress(
    items: ReadonlyArray<{
      readonly id: string;
      readonly kind: string;
      readonly anchor: { readonly lng: number; readonly lat: number };
      readonly progress: number;
      readonly status: string;
      readonly remainingText: string;
    }>,
  ): void {
    this.progressItems = items;
    this.renderProgress();
  }

  private clearProgressEls(): void {
    for (const entry of this.progressEls.values()) entry.el.remove();
    this.progressEls.clear();
  }

  /**
   * Progress konstruksi di peta: pool DOM per id (tanpa replaceChildren tiap frame);
   * hanya menulis posisi/teks saat nilai berubah.
   */
  private renderProgress(): void {
    if (this.destroyed) return;
    const root = this.progressLayer;
    if (!root) return;
    if (!this.loaded) {
      this.clearProgressEls();
      return;
    }
    const zoom = this.map.getZoom();
    if (zoom < 7) {
      this.clearProgressEls();
      return;
    }
    const width = this.canvas.clientWidth || this.canvas.width;
    const height = this.canvas.clientHeight || this.canvas.height;
    const showText = zoom >= 9;
    const keep = new Set<string>();
    for (const item of this.progressItems) {
      let point: { x: number; y: number };
      try {
        point = this.map.project([item.anchor.lng, item.anchor.lat]);
      } catch {
        continue;
      }
      if (!Number.isFinite(point.x) || !Number.isFinite(point.y)) continue;
      if (point.x < -60 || point.x > width + 60 || point.y < -60 || point.y > height + 60) continue;
      keep.add(item.id);
      const x = Math.round(point.x);
      const y = Math.round(point.y);
      const isTrack = item.kind === 'track' || item.kind === 'upgradeTrack';
      const isStation =
        item.kind === 'station' ||
        item.kind === 'upgradeStation' ||
        item.kind === 'renovation' ||
        item.kind === 'renovateStation';
      const color = isTrack
        ? '#0F4C81'
        : item.kind === 'laa'
          ? '#F2A900'
          : item.kind === 'gardu'
            ? '#B45309'
            : item.kind === 'sensor'
              ? '#1E9E5A'
              : isStation
                ? '#1B5E20'
                : item.kind === 'depot' || item.kind === 'upgradeDepot'
                  ? '#5D4037'
                  : '#B45309';
      const pct = Math.round(Math.max(0, Math.min(1, item.progress)) * 100);
      const textValue = showText
        ? item.status === 'queued'
          ? 'Antre · ' + item.remainingText
          : String(pct) + '% · ' + item.remainingText
        : '';
      const variant = showText ? 'full' : 'mini';
      let entry = this.progressEls.get(item.id);
      if (!entry) {
        const el = document.createElement('div');
        el.style.transform = isTrack ? 'translate(-50%, -120%)' : 'translate(-50%, -100%) translateY(-30px)';
        el.style.setProperty('--progress-color', color);
        const bar = document.createElement('div');
        bar.className = 'nt-map-progress__bar';
        const fill = document.createElement('div');
        fill.className = 'nt-map-progress__fill';
        bar.appendChild(fill);
        const text = document.createElement('div');
        text.className = 'nt-map-progress__text';
        el.appendChild(bar);
        el.appendChild(text);
        root.appendChild(el);
        entry = { el, fill, text, lastX: -1, lastY: -1, lastPct: -1, lastText: '', lastVariant: '' };
        this.progressEls.set(item.id, entry);
      }
      if (entry.lastX !== x || entry.lastY !== y) {
        entry.lastX = x;
        entry.lastY = y;
        entry.el.style.left = String(x) + 'px';
        entry.el.style.top = String(y) + 'px';
      }
      if (entry.lastVariant !== variant) {
        entry.lastVariant = variant;
        entry.el.className = variant === 'full' ? 'nt-map-progress' : 'nt-map-progress nt-map-progress--mini';
      }
      if (entry.lastPct !== pct) {
        entry.lastPct = pct;
        entry.fill.style.width = String(pct) + '%';
      }
      if (entry.lastText !== textValue) {
        entry.lastText = textValue;
        entry.text.textContent = textValue;
        entry.text.style.display = textValue.length > 0 ? '' : 'none';
      }
    }
    for (const [id, entry] of [...this.progressEls]) {
      if (keep.has(id)) continue;
      entry.el.remove();
      this.progressEls.delete(id);
    }
  }

  /** Kembali ke pandangan awal 2D Jabodetabek. */
  resetView(): void {
    this.map.easeTo({
      center: INITIAL_CAMERA.center,
      zoom: INITIAL_CAMERA.zoom,
      pitch: 0,
      bearing: 0,
      duration: 300,
    });
  }

  resize(): void {
    this.map.resize();
    this.renderLabels();
    this.renderProgress();
    this.scheduleDetailRender();
  }

  /** Geser kamera sejauh langkah tetap ke arah tertentu. */
  panDirection(direction: PanDirection): void {
    const vector = PAN_VECTORS[direction];
    this.map.panBy([vector[0] * CAMERA_STEP.panPx, vector[1] * CAMERA_STEP.panPx], { duration: 150 });
  }

  zoomBy(delta: number): void {
    const current = this.map.getZoom();
    const target = Math.min(CAMERA_LIMITS.maxZoom, Math.max(CAMERA_LIMITS.minZoom, current + delta));
    this.map.easeTo({ zoom: target, duration: 150 });
  }

  rotateBy(deg: number): void {
    this.map.easeTo({ bearing: normalizeBearing(this.map.getBearing() + deg), duration: 150 });
  }

  tiltBy(deg: number): void {
    if (this.fallback2D) return;
    const current = this.map.getPitch();
    const target = Math.min(CAMERA_LIMITS.maxPitch, Math.max(CAMERA_LIMITS.minPitch, current + deg));
    this.map.easeTo({ pitch: target, duration: 150 });
  }

  /** Arahkan kamera ke koordinat tertentu (minimal pada ambang zoom detail). */
  focusCoord(coord: { readonly lng: number; readonly lat: number }): void {
    const zoom = Math.min(CAMERA_LIMITS.maxZoom, Math.max(this.map.getZoom(), DETAIL_ZOOM_THRESHOLD));
    this.map.easeTo({ center: [coord.lng, coord.lat], zoom, duration: 350 });
  }

  /** Sidik ringan perubahan data detail (aspek, rute, probe, gangguan + referensi array statis). */
  private detailSignatureOf(data: SignalingDetailData | null): { readonly sig: string; readonly refs: ReadonlyArray<unknown> } {
    if (!data) return { sig: 'null', refs: [] };
    const sig = [
      data.signaling.signals.length,
      data.signaling.signals.map((sig2) => sig2.aspect.charAt(0) + ':' + sig2.aspectReason).join('|'),
      data.signaling.routes
        .map((r) => r.id + ':' + r.status + ':' + String(r.firstReservedIndex) + ':' + String(r.reservedUpToIndex))
        .join(';'),
      data.signaling.testProbes
        .map(
          (pr) =>
            pr.id +
            ':' +
            pr.blockId +
            ':' +
            String(Math.round(pr.offsetM)) +
            ':' +
            String(Math.round(pr.speedMs * 10)) +
            ':' +
            pr.status,
        )
        .join(';'),
      data.signaling.signalDegradedAreas.map((a) => a.id + ':' + a.status).join(','),
    ].join('#');
    const refs: ReadonlyArray<unknown> = [
      data.segments,
      data.stations,
      data.depots,
      data.segLaa,
      data.faults,
      data.signaling.blocks,
      data.signaling.signals,
      data.signaling.speedBoards,
      data.signaling.stationTopologies,
      data.signaling.depotTopologies,
      data.signaling.singleTrackSections,
    ];
    return { sig, refs };
  }

  /** Perbarui data persinyalan dari snapshot (dipanggil App tiap snapshot berubah). */
  setSignalingDetailData(data: SignalingDetailData | null): void {
    const next = this.detailSignatureOf(data);
    const prev = this.detailApplied;
    if (prev !== null && prev.sig === next.sig && prev.refs.length === next.refs.length) {
      const staticSame =
        prev.refs[0] === next.refs[0] &&
        prev.refs[1] === next.refs[1] &&
        prev.refs[2] === next.refs[2] &&
        prev.refs[4] === next.refs[4] &&
        prev.refs[5] === next.refs[5] &&
        prev.refs[7] === next.refs[7] &&
        prev.refs[8] === next.refs[8] &&
        prev.refs[9] === next.refs[9] &&
        prev.refs[10] === next.refs[10];
      if (staticSame) {
        this.detailData = data;
        // Armada berubah (unit baru tiba / status berubah) → cukup perbarui rangkaian.
        const fleetKey = fleetSignatureOf(data);
        if (fleetKey !== this.fleetSignature) {
          this.fleetSignature = fleetKey;
          if (this.loaded && !this.destroyed) {
            this.rebuildTrainConsists();
            this.applyTrainLayers(true);
          }
        }
        return;
      }
    }
    this.fleetSignature = fleetSignatureOf(data);
    this.detailApplied = next;
    this.detailData = data;
    this.detailScene = data
      ? buildDetailScene({
          signaling: data.signaling,
          segments: data.segments,
          stations: data.stations,
          depots: data.depots,
          segLaa: data.segLaa,
          faults: data.faults,
        })
      : null;
    if (!this.loaded || this.destroyed) return;
    this.refreshNetworkForDetail(false);
    this.syncDetailLayers();
    this.renderSignalingDetailOverlay();
    this.rebuildTrainConsists();
    this.applyTrainLayers(true);
  }

  /** Toggle "Detail Sinyal & Kecepatan" dari HUD. */
  setSignalingDetailEnabled(enabled: boolean): void {
    if (this.detailEnabled === enabled) return;
    this.detailEnabled = enabled;
    if (this.loaded && !this.destroyed) this.renderSignalingDetail();
  }

  /** Mode inspeksi (activeTool === null): hanya saat ini kapsul & papan boleh menangkap pointer. */
  setInspectionMode(enabled: boolean): void {
    if (this.inspectionMode === enabled) return;
    this.inspectionMode = enabled;
    this.scheduleDetailRender();
  }

  getSignalingOverlayElementCount(): number {
    return this.overlay.getActiveElementCount();
  }

  private scheduleDetailRender(): void {
    if (this.destroyed) return;
    if (this.detailRaf !== 0) return;
    if (typeof globalThis.requestAnimationFrame !== 'function') {
      this.renderSignalingDetail();
      return;
    }
    this.detailRaf = globalThis.requestAnimationFrame(() => {
      this.detailRaf = 0;
      this.renderSignalingDetail();
    });
  }

  private renderSignalingDetail(): void {
    if (this.destroyed || !this.loaded) return;
    const active = this.detailEnabled && this.map.getZoom() >= DETAIL_ZOOM_THRESHOLD;
    if (active !== this.detailActive) {
      this.detailActive = active;
      this.refreshNetworkForDetail(true);
    }
    this.syncDetailLayers();
    this.renderSignalingDetailOverlay();
    this.applyTrainLayers();
  }

  // ━━━━━━━━━━━━━━━━━━━━━━━━ Tahap 4B1: visual kereta ━━━━━━━━━━━━━━━━━━━━━━━━━━━

  /** Pasang layer 3D kereta (lazy import supaya three tidak membebani bundle awal). */
  private startTrain3d(): void {
    if (this.train3dInitStarted || this.destroyed || this.fallback2D) return;
    this.train3dInitStarted = true;
    void (async () => {
      try {
        const module = await import('../trains/train3dLayer');
        if (this.destroyed || !this.loaded) return;
        const handle = module.mountTrain3dLayer(this.map);
        this.train3d = handle;
        if (handle.ok) this.applyTrainLayers(true);
      } catch {
        // WebGL gagal / three tidak tersedia → tetap di Mode 2D Dekat (tanpa crash).
        this.train3d = null;
      }
    })();
  }

  /** Pilih model visual kereta uji Sandbox (null = otomatis dari propulsi probe). */
  setTrainProbeModel(modelId: string | null): void {
    const next = modelId && modelId !== 'auto' ? (modelId as TrainModelId) : null;
    if (this.probeModelOverride === next) return;
    this.probeModelOverride = next;
    this.rebuildTrainConsists();
    this.applyTrainLayers(true);
  }

  /** Jumlah gerbong kereta uji pilihan pemain (0 / null = otomatis dari panjang kereta). */
  setTrainProbeCoaches(count: number | null): void {
    const next = typeof count === 'number' && Number.isFinite(count) && count > 0 ? Math.round(count) : null;
    if (this.probeCoachOverride === next) return;
    this.probeCoachOverride = next;
    this.rebuildTrainConsists();
    this.applyTrainLayers(true);
  }

  /** Susun ulang seluruh rangkaian (armada terparkir di depo + kereta uji Sandbox). */
  private rebuildTrainConsists(): void {
    const scene = this.detailScene;
    const data = this.detailData;
    if (!scene || !data) {
      this.trainConsists = [];
      this.trainCars = [];
      this.trainVersion += 1;
      return;
    }

    // ── 1. Armada idle/maintenance terparkir di jalur simpan hijau depo ──
    const sidings: DepotSidingRail[] = [];
    for (const depot of scene.depots) {
      for (const rail of depot.rails) {
        if (rail.role !== 'track' || rail.trackIndex === null) continue;
        if (rail.points.length < 2) continue;
        sidings.push({
          depotId: depot.depotId,
          trackIndex: rail.trackIndex,
          points: rail.points.map((p) => [p.lng, p.lat] as LngLat),
        });
      }
    }
    // Rel depo yang digambar (lead + ladder) per depo — sumber rantai keluar depo (CL-3).
    const depotRails = new Map<string, DepotRailLike[]>();
    for (const depot of scene.depots) {
      const list: DepotRailLike[] = [];
      for (const rail of depot.rails) {
        if (rail.points.length < 2) continue;
        list.push({ role: rail.role, points: rail.points.map((p) => [p.lng, p.lat] as LngLat) });
      }
      depotRails.set(depot.depotId, list);
    }

    // ── 2. Kereta uji Sandbox (testProbes) memakai renderer yang sama ──
    const probeConsists: TrainRenderConsist[] = [];
    for (const probe of data.signaling.testProbes) {
      if (probe.status === 'arrived') continue;
      const track = computeProbeTrack(
        probe,
        data.signaling.blocks,
        data.signaling.routes,
        data.segments,
        data.signaling.runningHand,
      );
      if (!track) continue;
      const modelId = this.probeModelOverride ?? (probe.propulsion === 'electric' ? 'CLI125' : 'CC201');
      const coachCount =
        this.probeCoachOverride ?? coachCountForLength(modelId, probe.trainLengthM);
      probeConsists.push(
        buildProbeConsist({
          probeId: probe.id,
          name: probe.name,
          modelId,
          coachCount,
          path: track.path.map((p) => [p.lng, p.lat] as LngLat),
          headArcM: track.headArcM,
        }),
      );
    }

    // ── 3. SATU emitter eksklusif (CL-1): nol duplikat, nol ghost ──
    this.trainConsists = this.buildAllRenderConsists(sidings, depotRails, probeConsists);
    this.pruneServiceCaches();
    this.rebuildTrainCars();
    this.trainVersion += 1;
    this.scheduleServiceFrame();
  }

  /** Hapus total kunci interpolator yang tidak lagi ada di rangkaian frame ini. */
  private pruneServiceCaches(): void {
    const alive = new Set(this.trainConsists.map((c) => c.id));
    for (const key of [...this.serviceAnim.keys()]) {
      if (!alive.has(key)) this.serviceAnim.delete(key);
    }
    for (const key of [...this.serviceDisplay.keys()]) {
      if (!alive.has(key)) this.serviceDisplay.delete(key);
    }
    if (this.shuntAnim) {
      for (const key of [...this.shuntAnim.keys()]) {
        if (!alive.has('shunt-' + key)) this.shuntAnim.delete(key);
      }
    }
  }

  /**
   * Emitter tunggal dengan kepemilikan ketat (1 entitas = tepat 1 consist):
   * prioritas 1 = services.activeRuns, prioritas 2 = shuntingTasks manual,
   * prioritas 3 = armada terparkir di depo.
   */
  private buildAllRenderConsists(
    sidings: ReadonlyArray<DepotSidingRail>,
    depotRails: ReadonlyMap<string, ReadonlyArray<DepotRailLike>>,
    probeConsists: ReadonlyArray<TrainRenderConsist>,
  ): TrainRenderConsist[] {
    const data = this.detailData;
    if (!data) return [];
    const units = data.fleet?.units ?? [];
    const fleetUnits = data.fleet?.units ?? [];
    const claimedUnits = new Set<string>();
    const claimedSets = new Set<string>();
    const emittedRunIds = new Set<string>();
    const out: TrainRenderConsist[] = [];

    // Prioritas 1 — dinas berjalan.
    const serviceConsists = this.buildServiceConsists(sidings, depotRails);
    for (const consist of serviceConsists) {
      out.push(consist);
      const runId = consist.serviceRunId ?? consist.id.replace(/^service-/, '');
      emittedRunIds.add(runId);
      const run = data.services?.activeRuns[runId];
      if (!run) continue;
      if (run.locomotiveId) claimedUnits.add(run.locomotiveId);
      if (run.krlUnitId) claimedUnits.add(run.krlUnitId);
      if (consist.coachCount > 0) {
        for (const coachId of run.coachIds) claimedUnits.add(coachId);
        if (run.coachSetId) claimedSets.add(run.coachSetId);
      }
    }

    // Prioritas 2 — tugas langsir (tanpa run yang sudah dipancarkan).
    const shuntingConsists = this.buildShuntingConsists(sidings, depotRails, emittedRunIds);
    for (const consist of shuntingConsists) {
      out.push(consist);
      const taskId = consist.id.replace(/^shunt-/, '');
      const task = data.shuntingTasks?.[taskId];
      if (task) claimedUnits.add(task.locomotiveId);
    }

    // Kereta uji Sandbox (bukan armada).
    out.push(...probeConsists);

    // Prioritas 3 — armada terparkir yang belum diklaim.
    const parked = buildDepotParkedConsists({
      units: fleetUnits
        .filter((unit) => {
          if (claimedUnits.has(unit.id)) return false;
          if (unit.coachSetId && claimedSets.has(unit.coachSetId)) return false;
          return true;
        })
        .map((unit) => {
          const attached = unit.attachedLocomotiveId
            ? units.find((other) => other.id === unit.attachedLocomotiveId)
            : undefined;
          const isTrain = unit.modelId === 'JR205' || unit.modelId === 'CLI125';
          const coupledCount = unit.coupledCoachIds ? unit.coupledCoachIds.length : unit.coachCount;
          return {
            id: unit.id,
            name: unit.name,
            modelId: unit.modelId,
            category: unit.category,
            coachCount: isTrain ? unit.formationCars : coupledCount,
            depotId: unit.depotId,
            status: unit.status,
            attachedLocomotiveModelId: attached?.modelId ?? null,
            attachedLocomotiveId: unit.attachedLocomotiveId,
            coachSetId: unit.coachSetId ?? null,
            coachSetName: null,
            depotTrackIndex: typeof unit.depotTrackIndex === 'number' ? unit.depotTrackIndex : null,
          } satisfies DepotParkedUnit;
        }),
      sidings,
    });
    out.push(...parked);
    return out;
  }

  private rebuildTrainCars(): void {
    const cars: Array<{ readonly consistId: string; readonly car: PlacedCar }> = [];
    const withCars: TrainRenderConsist[] = [];
    for (const consist of this.trainConsists) {
      const placed = sampleConsist(consist);
      // 2D Dekat & 3D Dekat memakai array PlacedCar yang PERSIS sama.
      withCars.push({ ...consist, placedCars: placed });
      for (const car of placed) cars.push({ consistId: consist.id, car });
    }
    this.trainConsists = withCars;
    this.trainCars = cars;
  }

  /** Bangun rangkaian untuk seluruh dinas berjalan (`source: 'service'`). */
  private buildServiceConsists(
    sidings: ReadonlyArray<DepotSidingRail> = [],
    depotRails: ReadonlyMap<string, ReadonlyArray<DepotRailLike>> = new Map(),
  ): TrainRenderConsist[] {
    const data = this.detailData;
    const services = data?.services;
    if (!data || !services) return [];
    const segById = new Map(data.segments.map((seg) => [seg.id, seg]));
    const units = data.fleet?.units ?? [];
    const stationName = new Map(data.stations.map((st) => [st.id, st.name]));
    const runningHand = data.signaling.runningHand;
    const out: TrainRenderConsist[] = [];
    for (const run of Object.values(services.activeRuns) as ServiceRun[]) {
      // Fase langsir digambar oleh emitter shuntingTasks (1 pemilik).
      if (
        run.phase === 'fetching_coaches' ||
        run.phase === 'shunting_pull_out' ||
        run.phase === 'shunting_reverse' ||
        run.phase === 'shunting_approach' ||
        run.phase === 'coupling'
      ) {
        continue;
      }
      let modelId: TrainModelId;
      let coachCount: number;
      let fleetLabel: string;
      let coachesLabel: string;
      if (run.kind === 'krl' && run.krlUnitId) {
        const u = units.find((x) => x.id === run.krlUnitId);
        if (!u) continue;
        modelId = u.modelId as TrainModelId;
        coachCount = u.formationCars > 0 ? u.formationCars : 4;
        fleetLabel = u.fleetNumber;
        coachesLabel = String(coachCount) + ' kereta';
      } else if (run.kind === 'kajj' && run.locomotiveId) {
        const loco = units.find((x) => x.id === run.locomotiveId);
        if (!loco) continue;
        modelId = loco.modelId as TrainModelId;
        const coupled = loco.coupledCoachIds?.length ?? 0;
        const single = run.phase === 'waiting_loco';
        coachCount = single ? 0 : coupled;
        fleetLabel = loco.fleetNumber;
        coachesLabel = String(coupled) + '× gerbong';
      } else {
        continue;
      }
      if (run.pathSegments.length === 0 || run.pathLengthM <= 0) continue;
      const reverse = run.directionArc === -1;
      let built = this.buildDetailServicePath(
        run.pathSegments,
        reverse,
        runningHand,
        segById,
        run.pathKind === 'to_origin' && !reverse ? 'opposite' : 'same',
      );
      // Tahap 4B3-FIX2: hauling_out mulai dari posisi gerbong di jalur simpan (bukan teleport ke leher).
      let prefixM = 0;
      if (
        run.pathKind === 'to_origin' &&
        !reverse &&
        typeof run.coachTrackIndex === 'number' &&
        run.coachDepotId
      ) {
        const depotSidings = sidings.filter((sd) => sd.depotId === run.coachDepotId);
        const siding = depotSidings.find((sd) => sd.trackIndex === run.coachTrackIndex);
        if (siding && siding.points.length >= 2) {
          const locoLen = trainVisualOf(modelId).lead.lengthM;
          const rails = depotRails.get(run.coachDepotId) ?? [];
          const builtLenBefore = polylineLenM(built.path);
          const hauled = buildHaulOutRenderPath(siding, built.path, locoLen, rails);
          const appended = Math.max(0, polylineLenM(hauled.path) - builtLenBefore);
          const prevArcs = built.stepArcs;
          built = {
            path: hauled.path,
            leadInM: 0,
            // Geser peta arc langkah sebesar sisipan siding+rantai; awal hauling_out = kepala
            // lokomotif di gerbong terparkir (prefixM) agar 0 loncatan saat coupling → jalan.
            stepArcs: prevArcs.map((sa, index) => ({
              ...sa,
              renderStartArc: index === 0 ? hauled.prefixM : sa.renderStartArc + appended,
              renderEndArc: sa.renderEndArc + appended,
            })),
          };
          prefixM = hauled.prefixM;
        }
      }
      if (built.path.length < 2) continue;
      const lengthM = polylineLenM(built.path);
      // 4B3-FIX4 (b): arc kepala = peta piecewise-linear arc engine → arc render PER LANGKAH.
      // Tidak ada lagi regangan fraksi panjang total (penyebab melesat di garpu / teleport
      // mendadak ke tengah peron saat mesin & geometri render punya panjang berbeda).
      const baseArc = Math.max(prefixM, built.leadInM);
      const mappedHeadArc = mapEngineArcToRender(built.stepArcs, run.pathArcM, baseArc);
      const headArcTarget = Math.max(0, Math.min(lengthM, mappedHeadArc));
      const pathKey = [
        run.id,
        run.pathKind,
        String(run.directionArc),
        run.coachDepotId ?? '',
        String(run.coachTrackIndex ?? ''),
        run.pathSegments
          .map((s) => `${s.segmentId}:${s.dir}:${s.startArcM.toFixed(2)}:${s.endArcM.toFixed(2)}`)
          .join('|'),
        lengthM.toFixed(2),
        (built.path[0] as LngLat | undefined)?.join(',') ?? '',
        (built.path[built.path.length - 1] as LngLat | undefined)?.join(',') ?? '',
      ].join('~');
      const animKey = 'service-' + run.id;
      const previousAnim = this.serviceAnim.get(animKey);
      const previousConsist = this.trainConsists.find((c) => c.id === animKey);
      let displayArc = headArcTarget;
      if (previousAnim && previousAnim.pathKey === pathKey) {
        // Path sama: pertahankan posisi yang sedang digambar, target snapshot diperbarui.
        displayArc = Math.max(0, Math.min(lengthM, previousAnim.arcM));
      } else if (previousConsist && previousConsist.trackPath.length >= 2) {
        // Ganti path (balik arah / hauling_out): proyeksikan kepala yang terlihat ke path baru
        // agar tidak ada lompatan posisi di sambungan path.
        try {
          const oldTable = pathArcTable(previousConsist.trackPath);
          const oldPose = pointAtArcM(
            previousConsist.trackPath,
            oldTable,
            previousConsist.headArcM,
          );
          const hit = nearestPointOnPolyline(built.path, oldPose);
          displayArc = Math.max(0, Math.min(lengthM, arcAtNearest(built.path, hit)));
        } catch {
          displayArc = headArcTarget;
        }
      }
      // Lingkungan tanpa map/rAF (test harness, SSR): ikuti target persis pada snapshot.
      const headless = !this.loaded || typeof globalThis.requestAnimationFrame !== 'function';
      const headArc = headless ? headArcTarget : displayArc;
      const nextStopName = run.nextStopStationId
        ? (stationName.get(run.nextStopStationId) ?? null)
        : null;
      out.push({
        id: 'service-' + run.id,
        label: run.name,
        modelId,
        category: trainVisualOf(modelId).category,
        coachCount,
        attachedLocomotiveModelId: null,
        isReversed: false,
        source: 'service',
        trackPath: built.path,
        headArcM: headArc,
        compactScale: 1,
        serviceRunId: run.id,
        servicePhase: run.phase,
        serviceSpeedKmh: run.speedKmh,
        serviceNextStopName: nextStopName,
        serviceFleetLabel: fleetLabel,
        serviceCoachesLabel: coachesLabel,
        serviceLimitKmh: run.activeSpeedLimitKmh ?? null,
        serviceAspect: run.aheadSignalAspect ?? null,
        serviceBlockReason: run.blockingReason ?? null,
      });
      // 4B3-FIX4: interpolator rAF memakai koordinat path RENDER (bukan arc engine), supaya
      // posisi antar-snapshot tidak melompat ke pangkal siding/rel (flicker & pose kembar).
      this.serviceAnim.set(animKey, {
        arcM: headArc,
        dirArc: run.directionArc,
        speedMps: run.speedKmh / 3.6,
        atMs: Date.now(),
        lengthM,
        reverse,
        pathKey,
      });
    }
    return out;
  }

  /** Tahap 4B2-FIX — gambar lokomotif yang sedang langsir di jalur depo (mengikuti jalur hijau). */
  private buildShuntingConsists(
    sidings: ReadonlyArray<DepotSidingRail>,
    depotRails: ReadonlyMap<string, ReadonlyArray<DepotRailLike>> = new Map(),
    emittedRunIds: ReadonlySet<string> = new Set(),
  ): TrainRenderConsist[] {
    const data = this.detailData;
    const tasks = data?.shuntingTasks;
    if (!data || !tasks) return [];
    const units = data.fleet?.units ?? [];
    const out: TrainRenderConsist[] = [];
    for (const task of Object.values(tasks)) {
      if (task.serviceRunId && emittedRunIds.has(task.serviceRunId)) continue;
      const loco = units.find((u) => u.id === task.locomotiveId);
      if (!loco) continue;
      const pose = buildShuntRenderPose(
        task,
        sidings,
        task.depotId,
        undefined,
        depotRails.get(task.depotId) ?? [],
      );
      if (!pose) continue;
      const posePath = pose.path;
      const poseTable = pathArcTable(posePath);
      const poseLen = poseTable[poseTable.length - 1] ?? 0;
      const poseTarget = Math.max(0, Math.min(poseLen, pose.headArcM));
      // 4B3-FIX4: cap kecepatan visual langsir; target pose engine dipetakan ke path render,
      // sedangkan display arc dikejar di rAF dengan kecepatan nyata (bukan lompat instan).
      const animMap = (this.shuntAnim ??= new Map());
      const nowMs = Date.now();
      // Rebuild beruntun tanpa waktu nyata (mis. harness/paused) → ikuti target langsung.
      const lastShuntMs = this.shuntAnimAtMs ?? 0;
      const fastSync = lastShuntMs === 0 || nowMs - lastShuntMs < 4;
      let st = animMap.get(task.id);
      if (!st) {
        st = {
          phase: task.phase,
          path: posePath,
          table: poseTable,
          lenM: poseLen,
          displayArc: poseTarget,
          targetArc: poseTarget,
          speedMps: task.speedKmh / 3.6,
          pending: null,
        };
        animMap.set(task.id, st);
      } else if (st.phase === task.phase && Math.abs(st.lenM - poseLen) < 0.75) {
        st.path = posePath;
        st.table = poseTable;
        st.lenM = poseLen;
        st.targetArc = poseTarget;
        st.speedMps = task.speedKmh / 3.6;
        // 4B3-FIX4 (c): hanya snap saat target benar-benar dekat/statis. Snap 0,75 m tiap
        // snapshot membuat kepala langsir melompat 0,5–0,75 m per 100 ms (tidak 60 fps mulus);
        // saat bergerak, rAF mengejar target dengan cap kecepatan nyata.
        if (
          fastSync ||
          Math.abs(poseTarget - st.displayArc) <= 0.05 ||
          (task.speedKmh <= 0.01 && Math.abs(poseTarget - st.displayArc) <= 0.75)
        ) {
          st.displayArc = poseTarget;
        }
      } else {
        const pending = {
          phase: task.phase,
          path: posePath,
          table: poseTable,
          lenM: poseLen,
          targetArc: poseTarget,
          speedMps: task.speedKmh / 3.6,
        };
        if (fastSync) {
          // Rebuild tanpa waktu nyata (harness/paused): ikuti TARGET di path baru langsung
          // (arc index lama tidak boleh dibawa ke path yang titik nolnya berbeda).
          st.phase = pending.phase;
          st.path = pending.path;
          st.table = pending.table;
          st.lenM = pending.lenM;
          st.displayArc = pending.targetArc;
          st.targetArc = pending.targetArc;
          st.speedMps = task.speedKmh / 3.6;
          st.pending = null;
        } else if (Math.abs(st.displayArc - st.targetArc) < 0.75) {
          // 4B3-FIX4: pindah path saat sudah hampir tiba → proyeksikan posisi dunia lama ke
          // path baru agar posisi visual kontinu (0 lompatan), lalu kejar target.
          const world = pointAtArcM(st.path, st.table, st.displayArc);
          const projected = this.nearestArcOnPath(pending.path, pending.table, world);
          st.phase = pending.phase;
          st.path = pending.path;
          st.table = pending.table;
          st.lenM = pending.lenM;
          st.displayArc = Math.max(0, Math.min(pending.lenM, projected));
          st.targetArc = pending.targetArc;
          st.speedMps = task.speedKmh / 3.6;
          st.pending = null;
        } else {
          // Selesaikan fase lama dulu (tanpa snap); pindah path dilakukan setelah tiba.
          if (st.phase === 'shunting_pull_out') st.targetArc = st.lenM;
          st.pending = pending;
        }
      }
      const path = st.path;
      const headArcM = Math.max(0, Math.min(st.lenM, st.displayArc));
      const modelId = loco.modelId as TrainModelId;
      out.push({
        id: 'shunt-' + task.id,
        label: loco.fleetNumber,
        modelId,
        category: trainVisualOf(modelId).category,
        coachCount: 0,
        attachedLocomotiveModelId: null,
        isReversed: false,
        source: 'service',
        trackPath: path,
        headArcM,
        compactScale: 1,
        servicePhase: st.phase,
        serviceSpeedKmh: st.speedMps * 3.6,
        serviceFleetLabel: loco.fleetNumber,
      });
    }
    return out;
  }

  /** Rel utama lajur stasiun (badan + transisi seam) untuk menutup celah potong koridor. */
  private stationLaneRail(stationNodeId: string, lane: 'fwd' | 'bwd'): LngLat[] | null {
    const data = this.detailData;
    const scene = this.detailScene;
    if (!data || !scene) return null;
    const station = data.stations.find((st) => st.nodeId === stationNodeId);
    if (!station) return null;
    const layout = scene.stations.find((l) => l.stationId === station.id);
    if (!layout) return null;
    const rail =
      layout.rails.find((r) => r.role === 'main' && r.lane === lane) ??
      layout.rails.find((r) => r.role === 'main');
    if (!rail || rail.points.length < 2) return null;
    return rail.points.map((p) => [p.lng, p.lat] as LngLat);
  }

/** Jembatani dua ujung rel koridor di node stasiun memakai rel utama stasiun (tanpa batas 15 m). */
  private bridgeStationRail(
    stationNodeId: string,
    last: LngLat,
    nextStart: LngLat,
    preferredLane: 'fwd' | 'bwd',
  ): LngLat[] | null {
    const data = this.detailData;
    const scene = this.detailScene;
    if (!data || !scene) return null;
    const station = data.stations.find((st) => st.nodeId === stationNodeId);
    if (!station) return null;
    const layout = scene.stations.find((l) => l.stationId === station.id);
    if (!layout) return null;
    const mainRails = layout.rails.filter((r) => r.role === 'main' && r.points.length >= 2);
    if (mainRails.length === 0) return null;
    // Prioritaskan lajur pilihan, tapi periksa seluruh rel utama agar arah/bearing apapun cocok.
    const ordered = [
      ...mainRails.filter((r) => r.lane === preferredLane),
      ...mainRails.filter((r) => r.lane !== preferredLane),
    ];
    let bestSlice: LngLat[] | null = null;
    let bestScore = Number.POSITIVE_INFINITY;
    for (const rail of ordered) {
      const raw = rail.points.map((p) => [p.lng, p.lat] as LngLat);
      const first = raw[0] as LngLat;
      const lastRail = raw[raw.length - 1] as LngLat;
      const oriented =
        lngLatDistanceM(lastRail, last) < lngLatDistanceM(first, last) ? [...raw].reverse() : raw;
      let startIdx = 0;
      let startD = Number.POSITIVE_INFINITY;
      for (let i = 0; i < oriented.length; i += 1) {
        const d = lngLatDistanceM(oriented[i] as LngLat, last);
        if (d < startD) {
          startD = d;
          startIdx = i;
        }
      }
      let endIdx = oriented.length - 1;
      let endD = Number.POSITIVE_INFINITY;
      for (let i = startIdx; i < oriented.length; i += 1) {
        const d = lngLatDistanceM(oriented[i] as LngLat, nextStart);
        if (d < endD) {
          endD = d;
          endIdx = i;
        }
      }
      const score = startD + endD;
      if (score < bestScore) {
        bestScore = score;
        bestSlice = oriented.slice(startIdx, endIdx + 1);
      }
    }
    return bestSlice && bestSlice.length >= 2 ? bestSlice : null;
  }

  /** Rel segmen masuk menuju node (untuk lead-in belakang kepala kereta di stasiun awal). */
  private incomingSegmentLeadIn(
    nodeId: string,
    dir: 'fwd' | 'bwd',
    excludeSegmentId: string,
  ): LngLat[] | null {
    const data = this.detailData;
    if (!data) return null;
    const candidates = data.segments
      .filter((seg) => {
        if (seg.id === excludeSegmentId) return false;
        if (seg.status !== 'active' || seg.usable === false) return false;
        return dir === 'fwd' ? seg.toNodeId === nodeId : seg.fromNodeId === nodeId;
      })
      .sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
    const seg = candidates[0];
    if (!seg) return null;
    const geo = seg.geometry && seg.geometry.length >= 2 ? seg.geometry : [seg.from, seg.to];
    const pts = geo.map((p) => [p.lng, p.lat] as LngLat);
    // Pastikan polyline berakhir di node (arah jelajah masuk ke node).
    return dir === 'bwd' ? pts.reverse() : pts;
  }

  /** Tahap 4B3 — jalur kereta memakai polyline rel detail (laneRails) yang sama dengan peta. */
  private buildDetailServicePath(
    routeSegments: ReadonlyArray<{
      readonly segmentId: string;
      readonly dir: 'fwd' | 'bwd';
      readonly startArcM: number;
      readonly endArcM: number;
    }>,
    reverse: boolean,
    runningHand: 'right' | 'left',
    segById: ReadonlyMap<string, EngineSegment>,
    endAnchorLane: 'same' | 'opposite' = 'same',
  ): { path: LngLat[]; leadInM: number; stepArcs: StepArcMap[] } {
    const scene = this.detailScene;
    const steps = reverse ? [...routeSegments].reverse() : [...routeSegments];
    const out: LngLat[] = [];
    let outLenM = 0;
    let leadInM = 0;
    let prevArrivalNodeId: string | null = null;
    let lastStepDir: 'fwd' | 'bwd' | null = null;
    // 4B3-FIX4 (b): peta arc-engine → arc-render per langkah (bukan fraksi panjang total).
    // Geometri render (rel lajur + peron + jembatan) panjangnya beda dari `pathLengthM` engine;
    // memetakan per langkah menjaga kecepatan & posisi kereta nyata di percabangan/stasiun.
    const stepArcs: StepArcMap[] = [];
    const appendPts = (pts: ReadonlyArray<LngLat>): void => {
      for (const p of pts) {
        const last = out[out.length - 1];
        if (last && lngLatDistanceM(last, p) < 0.5) continue;
        if (last) outLenM += lngLatDistanceM(last, p);
        out.push(p);
      }
    };
    for (const step of steps) {
      const dir = reverse ? (step.dir === 'fwd' ? 'bwd' : 'fwd') : step.dir;
      // 4B3-FIX4: lajur FISIK yang dipakai satu langkah = lajur arah asli langkah itu.
      // Saat rangkaian balik arah di ujung rute ia berdiri di rel yang sama dengan saat
      // datang (bukan pindah ke lajur ±48 m) → 0 lompatan lateral saat `turning_around`.
      const laneDir = step.dir;
      const seg = segById.get(step.segmentId);
      const sceneSeg = scene?.segments.find((sg) => sg.segmentId === step.segmentId);
      const engineStartArc = reverse ? step.endArcM : step.startArcM;
      const engineEndArc = reverse ? step.startArcM : step.endArcM;
      const engineSpanM = Math.abs(engineEndArc - engineStartArc);
      let pts: LngLat[] | null = null;
      if (sceneSeg) {
        const lane = sceneSeg.laneRails.find((lr) => lr.lane === laneDir);
        // 4B3-FIX4: rel detail hanya mencakup JENDELA sekitar stasiun — untuk langkah panjang
        // rel itu terpotong, lalu jembatan lurus pengganti menambah ratusan meter sehingga
        // rasio render/engine melonjak ~1,7× (kereta tampak melesat/melompat di garpu).
        // Pakai rel detail hanya bila panjangnya sepadan dengan rentang langkah engine.
        const usable = (candidate: ReadonlyArray<LngLat>): boolean => {
          if (candidate.length < 2) return false;
          if (engineSpanM <= 1e-6) return true;
          return polylineLenM(candidate) >= engineSpanM * 0.6;
        };
        if (lane && lane.points.length >= 2) {
          // 4B3-FIX4: laneRail selalu tersimpan dari fromNode→toNode; saat arah jelajah bwd
          // (termasuk rangkaian balik arah) urutannya WAJIB dibalik agar tidak melompat.
          const base = lane.points.map((c) => [c.lng, c.lat] as LngLat);
          const candidate = dir === 'bwd' ? [...base].reverse() : base;
          if (usable(candidate)) pts = candidate;
        }
        if (!pts && sceneSeg.centerRail && sceneSeg.centerRail.length >= 2) {
          const base = sceneSeg.centerRail.map((c) => [c.lng, c.lat] as LngLat);
          const candidate = dir === 'bwd' ? [...base].reverse() : base;
          if (usable(candidate)) pts = candidate;
        }
      }
      if (!pts) {
        const built = buildServiceTrackPath(
          segById,
          [{ ...step, dir: laneDir }],
          false,
          runningHand,
        );
        pts = dir === laneDir ? built.path : [...built.path].reverse();
      }
      if (pts.length < 2) continue;
      let renderStartArc = outLenM;
      if (out.length === 0) {
        // 4B3-FIX4: rel stasiun di sisi belakang kepala kereta agar rangkaian tidak lenyap
        // saat berhenti di stasiun awal (headArc = 0) — memakai rel stasiun nyata.
        // Jangkar arc 0 = titik terdekat rel lajur KEDATANGAN (lajur berlawanan arah berangkat)
        // ke `station.coord`. Badan kereta berdiri di rel kedatangan; setelah berangkat kepala
        // menyeberang pendek ke rel lajur keberangkatan → transisi fwd↔bwd di ujung rute
        // kontinu (tanpa lompatan lateral 2×24 m antar lajur). Titik jangkar diproyeksikan ke
        // segmen rel (bukan verteks terdekat) agar benar-benar di tengah peron x = 0.
        const departureNodeId = seg ? (dir === 'fwd' ? seg.fromNodeId : seg.toNodeId) : null;
        const nextStart = pts[0] as LngLat;
        const stationCoord = departureNodeId
          ? (this.detailData?.stations.find((st) => st.nodeId === departureNodeId)?.coord ?? null)
          : null;
        const anchorPoint: LngLat | null = stationCoord
          ? [stationCoord.lng, stationCoord.lat]
          : null;
        const ownRail = departureNodeId ? this.stationLaneRail(departureNodeId, dir) : null;
        const arrivalRail = departureNodeId
          ? this.stationLaneRail(departureNodeId, dir === 'fwd' ? 'bwd' : 'fwd')
          : null;
        let leadInPts: LngLat[] | null = null;
        let afterLeadIn: LngLat[] | null = null;
        if (
          anchorPoint &&
          arrivalRail &&
          arrivalRail.length >= 2 &&
          arrivalRail.some((p) => lngLatDistanceM(p, nextStart) <= 80)
        ) {
          // Badan kereta berdiri di rel lajur kedatangan; kepala menempuh sisa rel kedatangan
          // sampai ujung trim, lalu menyeberang pendek (persilangan) ke lajur keberangkatan
          // di ujung throat stasiun.
          const arrivalOriented = orientPolylineEndingNear(arrivalRail, nextStart);
          const tailLead = slicePolylinePrefixAtNearest(arrivalOriented, anchorPoint);
          const arrivalDepart = slicePolylineSuffixAtNearest(arrivalOriented, anchorPoint);
          if (tailLead.length >= 1 && arrivalDepart.length >= 2) {
            leadInPts = tailLead;
            afterLeadIn = arrivalDepart;
          }
        } else if (ownRail && ownRail.length >= 2) {
          const ownOriented = orientPolylineEndingNear(ownRail, nextStart);
          if (lngLatDistanceM(ownOriented[ownOriented.length - 1] as LngLat, nextStart) <= 30) {
            leadInPts = anchorPoint
              ? slicePolylinePrefixAtNearest(ownOriented, anchorPoint)
              : ownOriented;
          }
        }
        if (!leadInPts && departureNodeId) {
          // Fallback: segmen masuk nyata (mis. jalur single dari depo) bila rel koridor terpotong.
          const incoming = this.incomingSegmentLeadIn(departureNodeId, dir, step.segmentId);
          if (incoming && incoming.length >= 2 && lngLatDistanceM(incoming[incoming.length - 1] as LngLat, nextStart) <= STATION_LEADIN_SNAP_M) {
            leadInPts = incoming;
          }
        }
        if (leadInPts) {
          appendPts(leadInPts);
          // Jangkar arc 0 = titik node stasiun (tengah badan stasiun), bukan ujung trim koridor.
          let anchorIdx = out.length - 1;
          if (!afterLeadIn && anchorPoint) {
            let bestD = Number.POSITIVE_INFINITY;
            for (let i = 0; i < out.length; i += 1) {
              const d = lngLatDistanceM(out[i] as LngLat, anchorPoint);
              if (d < bestD) {
                bestD = d;
                anchorIdx = i;
              }
            }
          }
          for (let i = 1; i <= anchorIdx; i += 1) {
            leadInM += lngLatDistanceM(out[i - 1] as LngLat, out[i] as LngLat);
          }
          // Rel lajur keberangkatan + persilangan pendek dari titik jangkar (setelah leadInM).
          if (afterLeadIn) appendPts(afterLeadIn);
        }
        // Arc engine 0 = titik jangkar stasiun (ujung lead-in). Jembatan/persilangan setelah
        // jangkar masuk ke rentang langkah pertama supaya peta tetap kontinu.
        renderStartArc = leadInM;
      } else if (prevArrivalNodeId) {
        // Jembatani rel koridor yang dipotong footprint stasiun memakai rel utama stasiun
        // (berlaku untuk semua ukuran stasiun 2..6 jalur, sudut miring, fwd & bwd).
        const last = out[out.length - 1] as LngLat;
        const nextStart = pts[0] as LngLat;
        if (lngLatDistanceM(last, nextStart) > 2) {
          const bridge = this.bridgeStationRail(prevArrivalNodeId, last, nextStart, dir);
          if (bridge) {
            appendPts(bridge);
          }
        }
      }
      appendPts(pts);
      stepArcs.push({ engineStart: engineStartArc, engineEnd: engineEndArc, renderStartArc, renderEndArc: 0 });
      prevArrivalNodeId = seg ? (dir === 'fwd' ? seg.toNodeId : seg.fromNodeId) : null;
      lastStepDir = dir;
    }
    // 4B3-FIX4: stasiun tujuan (ujung rute) juga dijembatani dari ujung koridor ke titik
    // tengah peron (proyeksi ke segmen rel, bukan verteks terdekat), sehingga kereta berhenti
    // di peron dan titik balik arah (fwd→bwd) kontinu tanpa teleport.
    if (prevArrivalNodeId && out.length >= 2 && lastStepDir) {
      const data = this.detailData;
      const station = data?.stations.find((st) => st.nodeId === prevArrivalNodeId);
      const rail = this.stationLaneRail(prevArrivalNodeId, lastStepDir);
      if (station && rail && rail.length >= 2) {
        const last = out[out.length - 1] as LngLat;
        const coord: LngLat = [station.coord.lng, station.coord.lat];
        // 4B3-FIX4 (b): potong rel stasiun HANYA antara ujung koridor (`last`) dan tengah
        // peron (`coord`) — bukan dari ujung rel stasiun (bisa ratusan meter sebelum koridor,
        // yang membuat panjang path render ~2.5× path engine → kereta melesat/teleport).
        // Dan bila ujung koridor SUDAH di tengah peron (rel koridor tidak dipotong), jangan
        // tambah tail stasiun lagi — itu menggandakan jarak & membuat langkah kepala melonjak.
        const tail =
          lngLatDistanceM(last, coord) > 20 ? slicePolylineBetweenNearest(rail, last, coord) : [];
        if (tail.length >= 1) {
          if (tail.length === 1) appendPts([out[out.length - 1] as LngLat, tail[0] as LngLat]);
          else appendPts(tail);
        }
        // Jalur dari depo (to_origin) berakhir di stasiun awal lalu layanan berangkat searah
        // (tanpa balik arah): ujung rel harus di lajur kedatangan layanan (lajur berlawanan),
        // sama dengan jangkar awal buildDetailServicePath untuk arah berangkat.
        if (endAnchorLane === 'opposite') {
          const oppRail = this.stationLaneRail(
            prevArrivalNodeId,
            lastStepDir === 'fwd' ? 'bwd' : 'fwd',
          );
          if (oppRail && oppRail.length >= 2) {
            const centerOpp = nearestPointOnPolyline(oppRail, coord).point;
            appendPts([centerOpp]);
          }
        }
      }
    }
    // Tutup rentang render tiap langkah secara kontinu: ujung langkah i = awal langkah i+1
    // (jembatan/rel peron ikut rentang langkah sebelumnya), ujung terakhir = panjang path.
    for (let i = 0; i < stepArcs.length; i += 1) {
      const next = stepArcs[i + 1];
      stepArcs[i]!.renderEndArc = next ? next.renderStartArc : outLenM;
    }
    return { path: out, leadInM, stepArcs };
  }

  /** Interpolasi halus posisi kereta dinas di antara snapshot (berhenti saat dijeda). */
  private scheduleServiceFrame(): void {
    if (this.serviceRaf !== 0 || this.destroyed) return;
    if (typeof globalThis.requestAnimationFrame !== 'function') return;
    this.serviceRaf = globalThis.requestAnimationFrame(() => {
      this.serviceRaf = 0;
      if (this.destroyed) return;
      const hasAnim = (this.serviceAnim?.size ?? 0) > 0 || (this.shuntAnim?.size ?? 0) > 0;
      const followActive = this.followConsistId !== null && this.loaded;
      // 4B3-FIX4 (e): ikuti kereta SETIAP render frame selama aktif — juga saat kereta
      // diam atau simulasi dijeda — tetapi jangan majukan animasi saat dijeda.
      if (!followActive && (this.simPaused || !hasAnim)) return;
      if (!this.simPaused) this.applyServiceMotion();
      this.followCurrentConsist();
      this.scheduleServiceFrame();
    });
  }

  private nearestArcOnPath(path: ReadonlyArray<LngLat>, table: ReadonlyArray<number>, point: LngLat): number {
    let bestArc = 0;
    let bestD = Number.POSITIVE_INFINITY;
    for (let i = 0; i < path.length; i += 1) {
      const p = path[i] as LngLat;
      const d = lngLatDistanceM(p, point);
      if (d < bestD) {
        bestD = d;
        bestArc = table[i] ?? 0;
      }
    }
    return bestArc;
  }

  private applyServiceMotion(): void {
    const now = Date.now();
    let changed = false;
    this.pruneServiceCaches();
    // Tahap 4B3-FIX4: majukan interpolator visual langsir dengan cap kecepatan nyata (≤ 22 km/j).
    {
      const lastMs = this.shuntAnimAtMs ?? 0;
      const rawDt = lastMs > 0 ? (now - lastMs) / 1000 : 0;
      const dtSec = Math.max(0, Math.min(0.12, rawDt));
      this.shuntAnimAtMs = now;
      for (const st of this.shuntAnim?.values() ?? []) {
        // 4B3-FIX4: cap = kecepatan langsir NYATA yang dilaporkan engine (bukan 22 km/j buta).
        // Saat fase diam (reverse/coupling) kecepatan 0 → tidak ada lonjakan mengejar target;
        // hanya saat ada pergantian path tertunda kita izinkan 22 km/j untuk menyelesaikannya.
        const effSpeed = Math.max(st.speedMps, st.pending?.speedMps ?? 0);
        // Fase diam (reverse/coupling) tetap boleh merayap ≤8 km/j hanya untuk menutup sisa
        // target kopler (anti berhenti 1–2 m sebelum gerbong), tidak untuk melompat.
        const capKmh =
          effSpeed > 0.05
            ? Math.min(25, effSpeed * 3.6 + 0.5)
            : Math.abs(st.targetArc - st.displayArc) > 0.01
              ? 8
              : 0;
        const capMps = (capKmh / 3.6) * Math.max(0.5, this.simSpeed) * (this.simTrainFactor ?? 1);
        const delta = st.targetArc - st.displayArc;
        if (Math.abs(delta) > 1e-4 && dtSec > 0 && capMps > 0) {
          const move = Math.min(Math.abs(delta), capMps * dtSec);
          st.displayArc += Math.sign(delta) * move;
          changed = true;
        }
        if (st.pending && Math.abs(st.displayArc - st.targetArc) < 0.75) {
          const pending = st.pending;
          const world = pointAtArcM(st.path, st.table, st.displayArc);
          const proj = this.nearestArcOnPath(pending.path, pending.table, world);
          st.phase = pending.phase;
          st.path = pending.path;
          st.table = pending.table;
          st.lenM = pending.lenM;
          st.displayArc = proj;
          st.targetArc = pending.targetArc;
          st.speedMps = pending.speedMps;
          st.pending = null;
          changed = true;
        }
      }
    }
    const next = this.trainConsists.map((consist) => {
      if (consist.id.startsWith('shunt-')) {
        const st = this.shuntAnim?.get(consist.id.slice('shunt-'.length));
        if (!st) return consist;
        const headArc = Math.max(0, Math.min(st.lenM, st.displayArc));
        if (st.path !== consist.trackPath || Math.abs(headArc - consist.headArcM) > 0.01) {
          changed = true;
          return { ...consist, trackPath: st.path, headArcM: headArc };
        }
        return consist;
      }
      if (consist.source !== 'service') return consist;
      const anim = this.serviceAnim.get(consist.id);
      if (!anim) return consist;
      // `atMs` dimajukan tiap frame → dt nyata benar (bukan saturasi 0,12 s).
      const dtRealSec = Math.max(0, (now - anim.atMs) / 1000);
      anim.atMs = now;
      if (anim.speedMps <= 0.05) return consist;
      const moved =
        anim.speedMps * dtRealSec * Math.max(0.5, this.simSpeed) * this.simTrainFactor;
      let arc = Math.max(0, Math.min(anim.lengthM, anim.arcM + anim.dirArc * moved));
      // Anti-flicker: posisi tidak boleh mundur selama arah & fase sama.
      const key = consist.id;
      const prev = this.serviceDisplay.get(key);
      const phase = consist.servicePhase ?? '';
      const reversible = phase === 'turning_around' || phase === 'shunting_reverse';
      if (prev && prev.dir === anim.dirArc && prev.phase === phase && !reversible) {
        if (anim.dirArc === 1 && arc < prev.arc) arc = prev.arc;
        if (anim.dirArc === -1 && arc > prev.arc) arc = prev.arc;
      }
      this.serviceDisplay.set(key, { arc, dir: anim.dirArc, phase });
      anim.arcM = arc;
      const headArc = anim.reverse ? anim.lengthM - arc : arc;
      if (Math.abs(headArc - consist.headArcM) < 0.01) return consist;
      changed = true;
      return { ...consist, headArcM: headArc };
    });
    if (!changed) return;
    this.trainConsists = next;
    this.rebuildTrainCars();
    this.trainVersion += 1;
    this.applyTrainLayers();
  }

  /** Tahap 4B2 — status jeda & tempo untuk interpolasi kereta. */
  setSimRuntime(paused: boolean, speed: number, trainFactor = 1): void {
    this.simPaused = paused;
    this.simSpeed = Number.isFinite(speed) && speed > 0 ? speed : 1;
    this.simTrainFactor = Number.isFinite(trainFactor) && trainFactor > 0 ? trainFactor : 1;
    if (!paused) this.scheduleServiceFrame();
  }

  /** Tahap 4B2 — mode pemilih stasiun layanan (klik peta memilih stasiun). */
  setStationPickMode(enabled: boolean): void {
    this.stationPickMode = enabled;
  }

  /** Tahap 4B2 — preview rute layanan (polyline berwarna + pin stasiun berhenti). */
  setServicePreview(
    preview: {
      readonly points: ReadonlyArray<LngLat>;
      readonly color: string;
      readonly stops: ReadonlyArray<{
        readonly lng: number;
        readonly lat: number;
        readonly label: string;
        readonly passed: boolean;
      }>;
    } | null,
  ): void {
    if (!this.loaded || this.destroyed) return;
    const key = preview
      ? JSON.stringify({ c: preview.color, p: preview.points.length, s: preview.stops.map((x) => x.label) })
      : 'null';
    if (key === this.servicePreviewKey && this.servicePreviewSourceReady) return;
    this.servicePreviewKey = key;
    try {
      const lineData = {
        type: 'Feature' as const,
        properties: { color: preview?.color ?? '#2563EB' },
        geometry: {
          type: 'LineString' as const,
          coordinates: preview ? preview.points.map((p) => [p[0], p[1]]) : [],
        },
      };
      const stopFeatures = (preview?.stops ?? []).map((stop) => ({
        type: 'Feature' as const,
        properties: { label: stop.label, passed: stop.passed },
        geometry: { type: 'Point' as const, coordinates: [stop.lng, stop.lat] },
      }));
      if (!this.servicePreviewSourceReady) {
        this.map.addSource('nt-service-preview-line', { type: 'geojson', data: lineData as never });
        this.map.addSource('nt-service-preview-stops', {
          type: 'geojson',
          data: { type: 'FeatureCollection', features: stopFeatures } as never,
        });
        this.map.addLayer({
          id: 'nt-service-preview-line-layer',
          type: 'line',
          source: 'nt-service-preview-line',
          paint: { 'line-color': ['get', 'color'], 'line-width': 4, 'line-opacity': 0.85 },
        });
        this.map.addLayer({
          id: 'nt-service-preview-stops-layer',
          type: 'circle',
          source: 'nt-service-preview-stops',
          paint: {
            'circle-radius': 7,
            'circle-color': ['case', ['get', 'passed'], '#94A3B8', '#2563EB'],
            'circle-stroke-color': '#FFFFFF',
            'circle-stroke-width': 2,
          },
        });
        this.servicePreviewSourceReady = true;
      } else {
        (
          this.map.getSource('nt-service-preview-line') as { setData?: (d: unknown) => void } | undefined
        )?.setData?.(lineData);
        (
          this.map.getSource('nt-service-preview-stops') as { setData?: (d: unknown) => void } | undefined
        )?.setData?.({ type: 'FeatureCollection', features: stopFeatures });
      }
    } catch {
      // preview opsional
    }
  }

  /** Terapkan mode visual aktif (2D Jauh / 2D Dekat / 3D Dekat) ke seluruh kereta. */
  private applyTrainLayers(force = false): void {
    if (!this.loaded || this.destroyed) return;
    const zoom = this.map.getZoom();
    const resolved = resolveTrainRenderMode(zoom, this.is3D, this.trainMode);
    const can3d = this.train3d !== null && this.train3d.ok;
    const mode: TrainRenderMode = resolved === '3d-close' && !can3d ? '2d-close' : resolved;
    this.trainMode = mode;

    const badges: TrainBadgeInput[] = [];
    const labels: TrainLabelItem[] = [];
    for (const consist of this.trainConsists) {
      const cars = this.trainCars.filter((entry) => entry.consistId === consist.id).map((entry) => entry.car);
      const anchor = consistAnchorLngLat(cars, consist.trackPath, consist.headArcM);
      badges.push({
        consistId: consist.id,
        label: consist.label,
        category: consist.category,
        lng: anchor[0],
        lat: anchor[1],
      });
      const head = cars[0];
      // 4B3-FIX4: 3D Dekat memakai anchor kepala kereta yang sama dengan 2D Dekat.
      const closeLike = mode === '2d-close' || mode === '3d-close';
      const labelPoint =
        closeLike && head ? trainLabelAnchor(head) : { lng: anchor[0], lat: anchor[1] };
      labels.push({
        id: consist.id,
        text: consist.label,
        lng: labelPoint.lng,
        lat: labelPoint.lat,
        color:
          closeLike
            ? (head?.color ?? TRAIN_CATEGORY_LABEL_COLOR[consist.category])
            : ringColorOfCategory(consist.category),
        ringColor: ringColorOfCategory(consist.category),
        showBadge: mode === '2d-far',
      });
    }

    const dataChanged = force || this.trainAppliedVersion !== this.trainVersion;
    const modeChanged = this.trainAppliedMode !== mode;
    const carFeatures: TrainCarFeatureInput[] = this.trainCars.map((entry) => ({
      consistId: entry.consistId,
      car: entry.car,
    }));
    if (dataChanged || modeChanged) {
      this.trainAppliedVersion = this.trainVersion;
      this.trainAppliedMode = mode;
      try {
        // 4B3-FIX4: pada 2D Dekat kotak gerbong digambar kanvas sinkron (bukan GeoJSON worker).
        updateTrain2DLayers(this.map, {
          badges,
          cars: mode === '2d-close' ? [] : carFeatures,
          mode,
        });
      } catch (error) {
        if (import.meta.env.DEV) console.warn('[map] updateTrain2DLayers gagal:', error);
      }
    }

    // 4B3-FIX4: satu kanvas 2D sinkron untuk kotak gerbong + teks nama (0 lag).
    const projectPx = (lng: number, lat: number): { readonly x: number; readonly y: number } | null => {
      try {
        const point = this.map.project([lng, lat]);
        return Number.isFinite(point.x) && Number.isFinite(point.y) ? { x: point.x, y: point.y } : null;
      } catch {
        return null;
      }
    };
    const viewWidth = this.canvas.clientWidth || this.canvas.width;
    const viewHeight = this.canvas.clientHeight || this.canvas.height;
    if (mode === '2d-close' && this.trainCloseCanvas) {
      this.trainCloseCanvas.draw(carFeatures, labels, projectPx, viewWidth, viewHeight);
    } else {
      this.trainCloseCanvas?.clear();
    }

    if (this.train3d && this.train3d.ok) {
      try {
        this.train3d.setVisible(mode === '3d-close');
        // Handle 3D punya sidik data sendiri: scene hanya dibangun ulang bila posisi berubah.
        if (mode === '3d-close') this.train3d.setConsists(this.trainConsists);
      } catch {
        // 3D gagal saat runtime → tetap 2D Dekat.
      }
    }

    this.trainLabelOverlay?.update(
      mode === '2d-close' ? [] : labels,
      projectPx,
      {
        width: viewWidth,
        height: viewHeight,
        zoom,
        mode,
      },
    );
    this.followCurrentConsist();
  }

  /** 4B3-FIX4: ikuti consist kereta dengan memusatkan kamera (zoom/pitch/bearing tetap). */
  setFollowTrainId(consistId: string | null): void {
    this.followConsistId = consistId;
    if (consistId) {
      this.followCurrentConsist();
      // Pastikan loop rAF ikut berjalan saat follow aktif meskipun simulasi jeda.
      this.scheduleServiceFrame();
    }
  }

  private followCurrentConsist(): void {
    if (!this.followConsistId || !this.loaded || this.destroyed) return;
    const consist = this.trainConsists.find((c) => c.id === this.followConsistId);
    if (!consist) {
      this.followConsistId = null;
      this.callbacks.onFollowLost?.();
      return;
    }
    const cars = this.trainCars
      .filter((entry) => entry.consistId === consist.id)
      .map((entry) => entry.car);
    const anchor = consistAnchorLngLat(cars, consist.trackPath, consist.headArcM);
    try {
      const center = this.map.getCenter();
      const needMove =
        Math.abs(center.lng - anchor[0]) > 1e-7 || Math.abs(center.lat - anchor[1]) > 1e-7;
      if (needMove) this.map.jumpTo({ center: [anchor[0], anchor[1]] });
    } catch {
      // peta belum siap
    }
  }

  /** Susun data kartu info untuk sebuah consist kereta. */
  private trainInfoForConsist(consistId: string): TrainInfoCardData | null {
    const consist = this.trainConsists.find((c) => c.id === consistId);
    if (!consist) return null;
    const cars = this.trainCars.filter((entry) => entry.consistId === consistId).map((entry) => entry.car);
    const anchor = consistAnchorLngLat(cars, consist.trackPath, consist.headArcM);
    return {
      consistId: consist.id,
      label: consist.label,
      modelId: consist.modelId,
      modelName: consist.modelId,
      category: consist.category,
      carCount: cars.length,
      source: consist.source,
      lng: anchor[0],
      lat: anchor[1],
      ...(consist.serviceRunId ? { serviceRunId: consist.serviceRunId } : {}),
      ...(consist.servicePhase ? { servicePhase: consist.servicePhase } : {}),
      ...(consist.serviceSpeedKmh !== undefined ? { serviceSpeedKmh: consist.serviceSpeedKmh } : {}),
      ...(consist.serviceNextStopName !== undefined ? { serviceNextStopName: consist.serviceNextStopName } : {}),
      ...(consist.serviceFleetLabel ? { serviceFleetLabel: consist.serviceFleetLabel } : {}),
      ...(consist.serviceCoachesLabel ? { serviceCoachesLabel: consist.serviceCoachesLabel } : {}),
      ...(consist.serviceLimitKmh !== undefined ? { serviceLimitKmh: consist.serviceLimitKmh } : {}),
      ...(consist.serviceAspect !== undefined ? { serviceAspect: consist.serviceAspect } : {}),
      ...(consist.serviceBlockReason !== undefined ? { serviceBlockReason: consist.serviceBlockReason } : {}),
    };
  }

  /** Pick kereta di bawah kursor (badge 2D Jauh atau kotak kanvas 2D Dekat). */
  private pickTrainAt(point: { readonly x: number; readonly y: number }): TrainInfoCardData | null {
    try {
      // 4B3-FIX4: 2D Dekat digambar di kanvas → hit-test manual sesuai kotak yang terlihat.
      if (this.trainMode === '2d-close' && this.trainCloseCanvas) {
        const hit = this.trainCloseCanvas.hitTest(point.x, point.y);
        if (hit) {
          const info = this.trainInfoForConsist(hit);
          if (info) return info;
        }
      }
      // 4B3-FIX4: mesh 3D tidak punya layer MapLibre → pick proyeksi kotak gerbong (toleran tinggi 3D).
      if (this.trainMode === '3d-close') {
        let bestId: string | null = null;
        let bestDist = 28;
        for (const entry of this.trainCars) {
          const car = entry.car;
          const a = this.map.project([car.frontLngLat[0], car.frontLngLat[1]]);
          const b = this.map.project([car.rearLngLat[0], car.rearLngLat[1]]);
          const dx = b.x - a.x;
          const dy = b.y - a.y;
          const len2 = dx * dx + dy * dy;
          const t =
            len2 > 1e-6
              ? Math.max(0, Math.min(1, ((point.x - a.x) * dx + (point.y - a.y) * dy) / len2))
              : 0;
          const d = Math.hypot(point.x - (a.x + dx * t), point.y - (a.y + dy * t));
          if (Number.isFinite(d) && d < bestDist) {
            bestDist = d;
            bestId = entry.consistId;
          }
        }
        if (bestId) {
          const info = this.trainInfoForConsist(bestId);
          if (info) return info;
        }
      }
      const layers = TRAIN_PICK_LAYERS.filter((id) => {
        try {
          return this.map.getLayer(id) !== undefined;
        } catch {
          return false;
        }
      });
      if (layers.length === 0) return null;
      const features = this.map.queryRenderedFeatures(pickBoxAround(point.x, point.y, 14), {
        layers: layers as unknown as string[],
      });
      for (const feature of features) {
        const props = (feature.properties ?? {}) as Record<string, unknown>;
        const consistId = typeof props['consistId'] === 'string' ? props['consistId'] : null;
        if (!consistId) continue;
        const info = this.trainInfoForConsist(consistId);
        if (info) return info;
      }
    } catch {
      // picking kereta opsional
    }
    return null;
  }

  private syncDetailLayers(): void {
    if (!this.loaded || this.destroyed) return;
    const scene = this.detailScene;
    const visible = scene !== null && this.detailEnabled && this.map.getZoom() >= DETAIL_ZOOM_THRESHOLD;
    if (this.lastDetailScene === scene && this.lastDetailVisible === visible) return;
    this.lastDetailScene = scene;
    this.lastDetailVisible = visible;
    try {
      updateSignalingDetailLayers(this.map, scene ?? EMPTY_DETAIL_SCENE, visible);
    } catch (error) {
      if (import.meta.env.DEV) console.warn('[map] updateSignalingDetailLayers gagal:', error);
    }
  }

  /**
   * Masking mulus saat detail aktif: segmen aktif yang sudah dirender ulang sebagai poliline
   * meter-offset (rel lajur, rel tengah, garis LAA) disembunyikan dari layer jaringan umum
   * agar tidak pernah tampil ganda/meleset; cutBySegment tetap diteruskan untuk label & helper.
   */
  private refreshNetworkForDetail(force = false): void {
    if (!this.loaded || this.destroyed || !this.networkData) return;
    const active = this.detailEnabled && this.map.getZoom() >= DETAIL_ZOOM_THRESHOLD && this.detailScene !== null;
    const cut = active && this.detailScene ? this.detailScene.cutBySegment : undefined;
    const hidden =
      active && this.detailScene
        ? this.detailScene.segments.map((segment) => segment.segmentId).sort()
        : null;
    const key = JSON.stringify({ cut: cut ?? null, hidden });
    if (!force && key === this.lastCutKey) return;
    this.lastCutKey = key;
    try {
      updateNetworkLayers(
        this.map,
        cut
          ? { ...this.networkData, cutBySegment: cut, hiddenSegmentIds: hidden }
          : { ...this.networkData, hiddenSegmentIds: null },
      );
    } catch (error) {
      if (import.meta.env.DEV) console.warn('[map] masking segmen gagal:', error);
    }
  }

  private renderSignalingDetailOverlay(): void {
    if (this.destroyed) return;
    const scene = this.detailScene ?? EMPTY_DETAIL_SCENE;
    const signals = this.detailData?.signaling.signals ?? [];
    const width = this.canvas.clientWidth || this.canvas.width;
    const height = this.canvas.clientHeight || this.canvas.height;
    const projectCoord = (coord: { readonly lng: number; readonly lat: number }): { x: number; y: number } | null => {
      try {
        const projected = this.map.project([coord.lng, coord.lat]);
        return { x: projected.x, y: projected.y };
      } catch {
        return null;
      }
    };
    const stationAnchors: Array<{ id: string; x: number; y: number }> = [];
    for (const layout of scene.stations) {
      const projected = projectCoord(layout.origin);
      if (projected) stationAnchors.push({ id: layout.stationId, x: projected.x, y: projected.y });
    }
    for (const layout of scene.depots) {
      const projected = projectCoord(layout.origin);
      if (projected) stationAnchors.push({ id: layout.depotId, x: projected.x, y: projected.y });
    }
    this.overlay.update({
      scene,
      signals,
      project: projectCoord,
      viewport: {
        width,
        height,
        zoom: this.map.getZoom(),
        bearing: this.map.getBearing(),
        pitch: this.map.getPitch(),
      },
      detailEnabled: this.detailEnabled,
      interactive: this.inspectionMode,
      stationAnchors,
    });
  }

  /** Kunci identitas shallow untuk data jaringan (referensi array + flag skalar). */
  private networkKeyOf(data: NetworkMapData): ReadonlyArray<unknown> {
    const nonEmpty = <T,>(value: ReadonlyArray<T> | undefined): ReadonlyArray<T> | null =>
      value && value.length > 0 ? value : null;
    return [
      data.segments,
      data.stations,
      data.depots,
      data.switches,
      nonEmpty(data.nodes),
      nonEmpty(data.segLaa),
      nonEmpty(data.gardus),
      nonEmpty(data.sensors),
      nonEmpty(data.faults),
      data.selectedEntityId ?? null,
      data.garduRadiusAll === true,
      data.hiddenSegmentIds ?? null,
      data.corridorHighlightSegmentIds ?? null,
      data.corridorSelectedSegmentId ?? null,
      data.showTerrainGrid === true,
      data.showDistanceLabels !== false,
      data.showCurveRadius !== false,
      data.preview ?? null,
      data.previewElectrified === true,
      data.chainPreview ?? null,
      data.trackStart ?? null,
      data.hoverLine ?? null,
      nonEmpty(data.terrainSamples),
      data.cutBySegment ?? null,
      data.stationInsertPreview ?? null,
    ];
  }

  /** Hover gardu (internal): hanya source gardu & radius yang diperbarui. */
  private setHoveredGardu(id: string | null): void {
    if (this.hoveredGarduId === id) return;
    this.hoveredGarduId = id;
    if (!this.loaded || this.destroyed || !this.networkData) return;
    try {
      updateGarduRadiusLayer(this.map, { ...this.networkData, hoveredEntityId: id });
    } catch (error) {
      if (import.meta.env.DEV) console.warn('[map] updateGarduRadiusLayer gagal:', error);
    }
  }

  /**
   * Paksa rebuild penuh GeoJSON jaringan + detail scene pada data terkini.
   * Dipanggil setelah load game / game baru agar cache identitas versi lama tidak dipakai.
   */
  resetDerivedCache(): void {
    this.networkAppliedKey = null;
    this.detailApplied = null;
    this.hoveredGarduId = null;
    this.trainAppliedVersion = -1;
    this.trainAppliedMode = null;
    if (!this.loaded || this.destroyed || !this.networkData) return;
    try {
      updateNetworkLayers(this.map, this.networkData);
      this.networkAppliedKey = this.networkKeyOf(this.networkData);
    } catch (error) {
      if (import.meta.env.DEV) console.warn('[map] resetDerivedCache gagal:', error);
    }
    if (this.detailActive) this.refreshNetworkForDetail(true);
    this.renderLabels();
    this.scheduleDetailRender();
  }

  /** Perbarui data layer jaringan rel pemain (aman dipanggil sebelum map siap). */
  setNetworkData(data: NetworkMapData): void {
    const merged: NetworkMapData =
      this.hoveredGarduId !== null && data.hoveredEntityId == null
        ? { ...data, hoveredEntityId: this.hoveredGarduId }
        : data;
    const key = this.networkKeyOf(merged);
    const prev = this.networkAppliedKey;
    this.networkData = merged;
    const same =
      prev !== null && prev.length === key.length && prev.every((value, index) => value === key[index]);
    if (same) return;
    this.networkAppliedKey = key;
    if (!this.loaded || this.destroyed) return;
    try {
      updateNetworkLayers(this.map, merged);
    } catch (error) {
      if (import.meta.env.DEV) console.warn('[map] updateNetworkLayers gagal:', error);
    }
    if (this.detailActive) this.refreshNetworkForDetail(true);
    this.renderLabels();
    this.scheduleDetailRender();
  }

  private clearLabelEls(): void {
    for (const el of this.labelEls.values()) el.remove();
    this.labelEls.clear();
  }

  /**
   * Label HTML di atas peta: nama stasiun (zoom ≥ 11), gardu & sensor (dengan collision-skip
   * layar agar tidak bertumpuk di zoom jauh), jarak & radius pratinjau rel.
   * Pool DOM per key — hanya posisi/teks yang berubah yang ditulis ulang.
   */
  private renderLabels(): void {
    if (this.destroyed) return;
    const root = this.labelLayer;
    const data = this.networkData;
    if (!root) return;
    if (!this.loaded || !data) {
      this.clearLabelEls();
      return;
    }
    const zoom = this.map.getZoom();
    const width = this.canvas.clientWidth || this.canvas.width;
    const height = this.canvas.clientHeight || this.canvas.height;
    interface LabelSpec {
      readonly key: string;
      readonly text: string;
      readonly className: string;
      readonly lng: number;
      readonly lat: number;
      readonly offsetY: number;
      readonly priority: number;
    }
    const desired: LabelSpec[] = [];
    if (zoom >= 11) {
      for (const station of data.stations) {
        if (station.status === 'removed') continue;
        desired.push({ key: 'st-' + station.id, text: station.name, className: 'nt-map-label--station', lng: station.coord.lng, lat: station.coord.lat, offsetY: 20, priority: 0 });
      }
    }
    if (zoom >= 10.5) {
      for (const gardu of data.gardus ?? []) {
        if (gardu.status === 'removed') continue;
        desired.push({ key: 'gd-' + gardu.id, text: gardu.name, className: 'nt-map-label--gardu', lng: gardu.coord.lng, lat: gardu.coord.lat, offsetY: -16, priority: 1 });
      }
    }
    if (zoom >= 11) {
      for (const sensor of data.sensors ?? []) {
        if (!sensor.active && sensor.installedAtTick === null && !sensor.constructionProjectId) continue;
        desired.push({ key: 'sn-' + sensor.id, text: sensor.name, className: 'nt-map-label--sensor', lng: sensor.coord.lng, lat: sensor.coord.lat, offsetY: 16, priority: 2 });
      }
    }
    const chain = data.chainPreview ?? null;
    if (chain && chain.labelCoord) {
      if (data.showDistanceLabels !== false && chain.totalLengthM !== null) {
        desired.push({ key: 'chain-dist', text: String(Math.round(chain.totalLengthM)) + ' m', className: 'nt-map-label--distance', lng: chain.labelCoord.lng, lat: chain.labelCoord.lat, offsetY: -16, priority: 0 });
      }
      if (data.showCurveRadius !== false && chain.curveRadiusM !== null) {
        desired.push({ key: 'chain-curve', text: 'R ' + String(Math.round(chain.curveRadiusM)) + ' m', className: 'nt-map-label--curve', lng: chain.labelCoord.lng, lat: chain.labelCoord.lat, offsetY: 16, priority: 0 });
      }
    }
    const preview = chain ? null : (data.preview ?? null);
    if (preview) {
      const lng = (preview.from.lng + preview.to.lng) / 2;
      const lat = (preview.from.lat + preview.to.lat) / 2;
      if (data.showDistanceLabels !== false) {
        desired.push({ key: 'preview-dist', text: String(Math.round(preview.lengthM)) + ' m', className: 'nt-map-label--distance', lng, lat, offsetY: -16, priority: 0 });
      }
      if (data.showCurveRadius !== false && preview.curveRadiusM !== null) {
        desired.push({ key: 'preview-curve', text: 'R ' + String(Math.round(preview.curveRadiusM)) + ' m', className: 'nt-map-label--curve', lng, lat, offsetY: 16, priority: 0 });
      }
    }
    desired.sort((a, b) => a.priority - b.priority);
    const placedBoxes: Array<{ x0: number; y0: number; x1: number; y1: number }> = [];
    const keep = new Set<string>();
    const margin = 60;
    for (const item of desired) {
      let point: { x: number; y: number };
      try {
        point = this.map.project([item.lng, item.lat]);
      } catch {
        continue;
      }
      if (!Number.isFinite(point.x) || !Number.isFinite(point.y)) continue;
      if (point.x < -margin || point.x > width + margin || point.y < -margin || point.y > height + margin) continue;
      const x = Math.round(point.x);
      const y = Math.round(point.y + item.offsetY);
      const halfW = Math.min(96, 10 + item.text.length * 3.4);
      const box = { x0: x - halfW, y0: y - 9, x1: x + halfW, y1: y + 9 };
      // Collision-skip: label sekunder (gardu/sensor) disembunyikan bila menumpuk label lain.
      if (
        item.priority > 0 &&
        placedBoxes.some((b) => box.x0 < b.x1 + 2 && box.x1 > b.x0 - 2 && box.y0 < b.y1 + 2 && box.y1 > b.y0 - 2)
      ) {
        continue;
      }
      placedBoxes.push(box);
      keep.add(item.key);
      let el = this.labelEls.get(item.key);
      if (!el) {
        el = document.createElement('div');
        el.className = 'nt-map-label ' + item.className;
        el.textContent = item.text;
        el.dataset['text'] = item.text;
        el.dataset['x'] = String(x);
        el.dataset['y'] = String(y);
        el.style.left = String(x) + 'px';
        el.style.top = String(y) + 'px';
        root.appendChild(el);
        this.labelEls.set(item.key, el);
        continue;
      }
      if (el.dataset['text'] !== item.text) {
        el.dataset['text'] = item.text;
        el.textContent = item.text;
      }
      if (el.dataset['x'] !== String(x) || el.dataset['y'] !== String(y)) {
        el.dataset['x'] = String(x);
        el.dataset['y'] = String(y);
        el.style.left = String(x) + 'px';
        el.style.top = String(y) + 'px';
      }
    }
    for (const [key, el] of [...this.labelEls]) {
      if (keep.has(key)) continue;
      el.remove();
      this.labelEls.delete(key);
    }
  }

  /** Aktif/nonaktifkan snap proyeksi ke segmen aktif (dipakai alat sisip stasiun). */
  setStationInsertSnapEnabled(enabled: boolean): void {
    this.stationInsertSnapEnabled = enabled;
  }

  /** Snap piksel (≥ 20 px) ke stasiun/depo/node graf terdekat; opsional ke segmen aktif terdekat. */
  private snapAtPoint(point: { readonly x: number; readonly y: number }): MapSnapInfo | null {
    const data = this.networkData;
    if (!data || !this.loaded) return null;
    const pxRadius = 21;
    let best: { snap: MapSnapInfo; dist: number; priority: number } | null = null;
    const consider = (
      coord: { readonly lng: number; readonly lat: number },
      kind: MapSnapInfo['kind'],
      id: string,
      name: string | null,
      priority: number,
    ): void => {
      try {
        const projected = this.map.project([coord.lng, coord.lat]);
        const dist = Math.hypot(projected.x - point.x, projected.y - point.y);
        if (dist > pxRadius) return;
        if (
          !best ||
          dist < best.dist - 0.5 ||
          (Math.abs(dist - best.dist) <= 0.5 && priority < best.priority)
        ) {
          best = { snap: { kind, id, name, coord: { lng: coord.lng, lat: coord.lat } }, dist, priority };
        }
      } catch {
        // Peta belum siap diproyeksikan.
      }
    };
    for (const station of data.stations) {
      if (station.status === 'removed') continue;
      consider(station.coord, 'station', station.id, station.name, 0);
    }
    for (const depot of data.depots) {
      if (depot.status === 'removed') continue;
      consider(depot.coord, 'depot', depot.id, depot.name, 1);
    }
    for (const node of data.nodes ?? []) {
      consider(node.coord, 'node', node.id, null, 2);
    }
    const found = best as { snap: MapSnapInfo; dist: number; priority: number } | null;
    if (found) return found.snap;
    if (!this.stationInsertSnapEnabled) return null;
    // Snap proyeksi ke segmen aktif terdekat (khusus sisip stasiun di tengah rel).
    const segRadiusPx = 16;
    let bestSegment: { snap: MapSnapInfo; dist: number } | null = null;
    for (const seg of data.segments) {
      if (seg.status !== 'active') continue;
      const geometry = segmentGeometryPoints(seg);
      if (geometry.length < 2) continue;
      let accM = 0;
      for (let i = 1; i < geometry.length; i += 1) {
        const a = geometry[i - 1];
        const b = geometry[i];
        if (!a || !b) continue;
        const legM = distanceMeters(a, b);
        if (legM <= 1e-9) continue;
        try {
          const pa = this.map.project([a.lng, a.lat]);
          const pb = this.map.project([b.lng, b.lat]);
          const dx = pb.x - pa.x;
          const dy = pb.y - pa.y;
          const len2 = dx * dx + dy * dy;
          const t = len2 > 1e-9 ? Math.max(0, Math.min(1, ((point.x - pa.x) * dx + (point.y - pa.y) * dy) / len2)) : 0;
          const cx = pa.x + dx * t;
          const cy = pa.y + dy * t;
          const dist = Math.hypot(point.x - cx, point.y - cy);
          if (dist > segRadiusPx) continue;
          if (!bestSegment || dist < bestSegment.dist - 0.5) {
            bestSegment = {
              dist,
              snap: {
                kind: 'segment',
                id: seg.id,
                name: null,
                coord: { lng: a.lng + (b.lng - a.lng) * t, lat: a.lat + (b.lat - a.lat) * t },
                alongM: accM + legM * t,
              },
            };
          }
        } catch {
          // Peta belum siap diproyeksikan.
        }
        accM += legM;
      }
    }
    return bestSegment ? (bestSegment as { snap: MapSnapInfo; dist: number }).snap : null;
  }

  /** Paksa mode fallback 2D (dipakai bila WebGL2 gagal saat runtime). */
  enableFallback2D(reason: string): void {
    if (this.fallback2D) return;
    this.fallback2D = true;
    this.is3D = false;
    try {
      this.map.setMaxPitch(0);
      this.map.setPitch(0);
      this.map.dragRotate.disable();
      this.map.touchPitch.disable();
    } catch {
      // map mungkin belum siap; status fallback tetap tercatat.
    }
    this.cameraState = { ...this.cameraState, pitch: 0 };
    this.callbacks.onFallback2D?.(reason);
  }

  private emitCamera(): void {
    if (this.destroyed) return;
    const center = this.map.getCenter();
    const camera = clampCamera(
      {
        center: { lng: center.lng, lat: center.lat },
        zoom: this.map.getZoom(),
        pitch: this.map.getPitch(),
        bearing: normalizeBearing(this.map.getBearing()),
      },
      { force2D: this.fallback2D },
    );
    this.cameraState = camera;
    const next3D = this.fallback2D ? false : next3DMode(camera.pitch, this.is3D);
    this.is3D = next3D;
    this.callbacks.onCamera?.(camera, {
      is3D: next3D,
      detailZoomReached: camera.zoom >= DETAIL_ZOOM_THRESHOLD,
    });
  }

  private handleClick(event: MapMouseEvent): void {
    this.overlay.hideTooltip();
    // Tahap 4B2 — mode pemilih stasiun layanan: klik langsung memilih stasiun.
    if (this.stationPickMode) {
      try {
        const stationLayers = ['nt-stations'].filter((id) => {
          try {
            return this.map.getLayer(id) !== undefined;
          } catch {
            return false;
          }
        });
        if (stationLayers.length > 0) {
          const picked = this.map.queryRenderedFeatures(
            pickBoxAround(event.point.x, event.point.y, 30),
            { layers: stationLayers },
          );
          for (const feature of picked) {
            const id = (feature.properties as Record<string, unknown> | null)?.['id'];
            if (typeof id === 'string' && id.length > 0) {
              this.callbacks.onStationPick?.(id);
              return;
            }
          }
        }
        // Fallback: stasiun terdekat secara koordinat (toleransi 32 px layar).
        let bestId: string | null = null;
        let bestDist = 32;
        for (const st of this.detailData?.stations ?? []) {
          if (st.status !== 'active') continue;
          try {
            const pt = this.map.project([st.coord.lng, st.coord.lat]);
            const dist = Math.hypot(pt.x - event.point.x, pt.y - event.point.y);
            if (dist <= bestDist) {
              bestDist = dist;
              bestId = st.id;
            }
          } catch {
            // abaikan
          }
        }
        if (bestId) {
          this.callbacks.onStationPick?.(bestId);
          return;
        }
      } catch {
        // lanjut
      }
      return;
    }
    const raw = { lng: event.lngLat.lng, lat: event.lngLat.lat };
    const snap = this.snapAtPoint(event.point);
    const coord = snap ? { ...snap.coord } : raw;
    this.callbacks.onMapClick?.(coord, snap);

    // Kereta (badge 2D Jauh / bodi 2D Dekat) diprioritaskan paling atas (Tahap 4B1).
    const trainInfo = this.pickTrainAt(event.point);
    if (trainInfo) {
      this.callbacks.onTrainClick?.(trainInfo);
      return;
    }

    // Fitur jaringan pemain diprioritaskan di atas fitur peta dasar.
    try {
      const networkLayers = NETWORK_PICK_LAYERS.filter((id) => {
        try {
          return this.map.getLayer(id) !== undefined;
        } catch {
          return false;
        }
      });
      // 1. Ikon/node station & depo dengan toleransi lebih longgar (±14 px).
      const pointLayers = ['nt-stations', 'nt-depots'].filter((id) => {
        try {
          return this.map.getLayer(id) !== undefined;
        } catch {
          return false;
        }
      });
      const pointFeatures =
        pointLayers.length > 0
          ? this.map.queryRenderedFeatures(
              pickBoxAround(event.point.x, event.point.y, DEPOT_PICK_TOLERANCE_PX),
              { layers: pointLayers },
            )
          : [];
      // 2. Fitur jaringan lain (rel, wesel, gardu, sensor) toleransi ±11 px.
      const networkFeatures =
        networkLayers.length > 0
          ? this.map.queryRenderedFeatures(
              pickBoxAround(event.point.x, event.point.y, NETWORK_PICK_TOLERANCE_PX),
              { layers: networkLayers },
            )
          : [];
      // 3. Geometri detail depo (jalur simpan hijau, leher, buffer, wesel) → selalu depo.
      const detailLayers = DETAIL_DEPOT_PICK_LAYERS.filter((id) => {
        try {
          return this.map.getLayer(id) !== undefined;
        } catch {
          return false;
        }
      });
      const detailFeatures =
        detailLayers.length > 0
          ? this.map.queryRenderedFeatures(
              pickBoxAround(event.point.x, event.point.y, NETWORK_PICK_TOLERANCE_PX),
              { layers: detailLayers },
            )
          : [];
      const pick = pickNetworkEntityWithDepot(pointFeatures, networkFeatures, detailFeatures);
      if (pick) {
        this.callbacks.onNetworkClick?.(pick);
        return;
      }
    } catch {
      // Abaikan kegagalan picking jaringan; lanjut ke picking peta dasar.
    }

    let info: MapFeatureInfo | null = null;
    try {
      const layers = CLICKABLE_BASE_LAYERS.filter((id) => {
        try {
          return this.map.getLayer(id) !== undefined;
        } catch {
          return false;
        }
      });
      const features = this.map.queryRenderedFeatures(event.point, { layers });
      const top = features[0];
      if (top) {
        const props = (top.properties ?? {}) as Record<string, unknown>;
        const layer = typeof props['layer'] === 'string' ? props['layer'] : top.layer.id;
        const name = typeof props['name'] === 'string' ? props['name'] : null;
        info = {
          layerId: top.layer.id,
          layer,
          name,
          coord,
          properties: props,
        };
      }
    } catch {
      info = null;
    }
    this.callbacks.onFeatureClick?.(info);
  }

  destroy(): void {
    if (this.destroyed) return;
    this.destroyed = true;
    if (this.serviceRaf !== 0 && typeof globalThis.cancelAnimationFrame === 'function') {
      globalThis.cancelAnimationFrame(this.serviceRaf);
      this.serviceRaf = 0;
    }
    if (this.detailRaf !== 0 && typeof globalThis.cancelAnimationFrame === 'function') {
      globalThis.cancelAnimationFrame(this.detailRaf);
      this.detailRaf = 0;
    }
    this.overlay.destroy();
    this.train3d?.destroy();
    this.train3d = null;
    this.trainLabelOverlay?.destroy();
    this.trainCloseCanvas?.destroy();
    this.trainLabelOverlay = null;
    this.clearLabelEls();
    this.clearProgressEls();
    this.canvas.removeEventListener('pointerdown', this.onPointerDown, { capture: true });
    this.canvas.removeEventListener('pointermove', this.onPointerMove, { capture: true });
    this.canvas.removeEventListener('pointerup', this.onPointerUp, { capture: true });
    this.canvas.removeEventListener('pointercancel', this.onPointerUp, { capture: true });
    try {
      this.labelLayer.remove();
    } catch {
      // abaikan
    }
    try {
      this.progressLayer.remove();
    } catch {
      // abaikan
    }
    try {
      this.map.remove();
    } catch {
      // abaikan error saat pembongkaran
    }
  }
}
