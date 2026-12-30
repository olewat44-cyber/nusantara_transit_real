/**
 * useGameStore.ts — State UI (Zustand): snapshot terbaru, uiState, settings, saveMeta, notifikasi.
 *
 * UI tidak pernah memodifikasi GameState. Store hanya menyimpan salinan Snapshot dari Worker.
 */

import { create } from 'zustand';
import {
  MAX_DEPOT_TRACKS,
  MAX_STATION_TRACKS,
  MIN_DEPOT_TRACKS,
  MIN_STATION_TRACKS,
} from '../engine/balance';
import type { Snapshot } from '../engine/snapshot';
import type {
  Coord,
  DepotKind,
  RegionData,
  StationMode,
  TrackChainPlan,
  TrackStructureSelection,
  TrackTracks,
} from '../engine/types';

export type BuildTool = 'none' | 'track' | 'station' | 'depot';

export interface SelectedEntity {
  readonly kind: 'segment' | 'station' | 'depot' | 'switch' | 'gardu' | 'sensor';
  readonly id: string;
}

export type ScreenName = 'main-menu' | 'new-game' | 'game';

export type PanelName = 'none' | 'settings' | 'saveload' | 'credits' | 'pause' | 'confirm-exit';

export interface AppSettings {
  readonly graphicsQuality: 'Rendah' | 'Sedang' | 'Tinggi';
  readonly maxSpeedLimit: number;
  readonly autoSaveEnabled: boolean;
  readonly autoPauseOnHidden: boolean;
  readonly autoResumeOnVisible: boolean;
  readonly language: 'id-ID';
}

export interface SaveSlotInfo {
  readonly slot: string;
  readonly kind: 'auto' | 'manual' | 'quick';
  readonly name: string;
  readonly createdAt: number;
  readonly updatedAt: number;
  readonly gameDate: string;
  readonly mode: string;
  readonly difficulty: string;
  readonly playTimeSec: number;
  readonly schemaVersion: number;
  readonly checksum: string;
  readonly sizeBytes: number;
  readonly compressed: boolean;
}

export type ToastKind = 'info' | 'success' | 'warning' | 'error';

export interface Toast {
  readonly id: number;
  readonly kind: ToastKind;
  readonly text: string;
  readonly count: number;
}

export interface HudSelection {
  readonly layer: string;
  readonly name: string | null;
  readonly lng: number;
  readonly lat: number;
  readonly properties: Record<string, unknown>;
}

export interface HudCameraInfo {
  readonly zoom: number;
  readonly pitch: number;
  readonly bearing: number;
  readonly is3D: boolean;
  readonly isFallback2D: boolean;
  /** true bila zoom ≥ ambang detail Tahap 3C (stasiun & blok 350 m terlihat). */
  readonly detailZoomReached: boolean;
}

export interface DebugStats {
  readonly tickMs: number;
  readonly ticksPerSec: number;
  readonly snapshotHz: number;
  readonly fps: number;
}

export interface CrashRecoveryInfo {
  readonly slot: string;
  readonly gameDate: string;
}

export interface BaseMapInfo {
  readonly kind: 'geojson' | 'pmtiles';
  readonly url: string;
}

export interface GameStoreState {
  screen: ScreenName;
  panel: PanelName;
  panelReturn: PanelName;

  snapshot: Snapshot | null;
  /** 4B3-FIX4: consist kereta yang dikuti kamera (UI saja, bukan state engine). */
  followTrainId: string | null;
  setFollowTrainId: (id: string | null) => void;
  region: RegionData | null;
  baseMap: BaseMapInfo | null;
  regionStatus: 'idle' | 'loading' | 'ready' | 'error';
  regionError: string | null;
  loadingMessage: string | null;

  settings: AppSettings;
  saves: SaveSlotInfo[];
  storageWarning: string | null;
  dbAvailable: boolean;

  toasts: Toast[];
  selection: HudSelection | null;
  camera: HudCameraInfo;
  debugMode: boolean;
  spikeEnabled: boolean;
  debugStats: DebugStats | null;
  crashRecovery: CrashRecoveryInfo | null;
  lastSavedAt: number | null;

  // Tahap 2 — alat konstruksi, pilihan entitas jaringan, panel kontekstual
  buildTool: BuildTool;
  buildStructure: TrackStructureSelection;
  buildTracks: TrackTracks;
  buildElectrified: boolean;
  buildStationMode: StationMode;
  buildDepotKind: DepotKind;
  /** Jumlah jalur peron stasiun yang akan dibangun (2..6). */
  buildStationTracks: number;
  /** Jumlah jalur/slot depo yang akan dibangun (6..28). */
  buildDepotTracks: number;
  /** Draft rantai rel multi-titik (klik 1 = P1, klik 2 = P2, klik 3 = P3, ...). */
  trackWaypoints: ReadonlyArray<Coord>;
  trackHover: Coord | null;
  trackChainPlan: TrackChainPlan | null;
  trackAutoSplit: boolean;
  trackAngleSnap: boolean;
  trackSnapHint: string | null;
  constructionOpen: boolean;
  stationMgmtOpen: boolean;
  electrificationOpen: boolean;
  /** Panel diagram PPKA (Sinyal & Interlocking) — shortcut P. */
  ppkaOpen: boolean;
  /** Panel Armada & Jadwal (Tahap 4A; shortcut F). */
  fleetOpen: boolean;
  /** Segmen rel yang diminta dibuka di panel PPKA (tab Koridor) — dikonsumsi sekali pakai. */
  ppkaFocusSegmentId: string | null;
  /** Depo yang diminta dibuka di panel PPKA (tab Depo) — dikonsumsi sekali pakai. */
  ppkaFocusDepotId: string | null;
  selectedEntity: SelectedEntity | null;
  showTerrainGrid: boolean;
  showDistanceLabels: boolean;
  showCurveRadius: boolean;
  /** Toggle "Detail Sinyal & Kecepatan" (default ON; detail muncul saat zoom dekat). */
  showSignalingDetail: boolean;
  /**
   * Tahap 4B1 — model visual kereta uji Sandbox ('auto' = ikut propulsi probe).
   * Murni pilihan tampilan: TIDAK disimpan ke save/IndexedDB.
   */
  trainProbeModel: string;
  /** Jumlah gerbong kereta uji (0 = otomatis dari panjang kereta uji). */
  trainProbeCoaches: number;
  setTrainProbeModel: (model: string) => void;
  setTrainProbeCoaches: (count: number) => void;

  // Aksi
  setScreen: (screen: ScreenName) => void;
  openPanel: (panel: PanelName) => void;
  setPanel: (panel: PanelName) => void;
  closePanel: () => void;
  pushToast: (kind: ToastKind, text: string) => void;
  dismissToast: (id: number) => void;
  setSnapshot: (snapshot: Snapshot | null) => void;
  setRegion: (region: RegionData | null, baseMap: BaseMapInfo | null) => void;
  setRegionStatus: (status: GameStoreState['regionStatus'], error?: string | null) => void;
  setLoadingMessage: (message: string | null) => void;
  setSettings: (settings: AppSettings) => void;
  setSaves: (saves: SaveSlotInfo[]) => void;
  setStorageWarning: (warning: string | null) => void;
  setDbAvailable: (available: boolean) => void;
  setSelection: (selection: HudSelection | null) => void;
  setCamera: (camera: HudCameraInfo) => void;
  setDebugMode: (enabled: boolean) => void;
  setSpikeEnabled: (enabled: boolean) => void;
  setDebugStats: (stats: DebugStats | null) => void;
  setCrashRecovery: (info: CrashRecoveryInfo | null) => void;
  setLastSavedAt: (ms: number | null) => void;
  setBuildTool: (tool: BuildTool) => void;
  setBuildStructure: (structure: TrackStructureSelection) => void;
  setBuildTracks: (tracks: TrackTracks) => void;
  setBuildElectrified: (electrified: boolean) => void;
  setBuildStationMode: (mode: StationMode) => void;
  setBuildDepotKind: (kind: DepotKind) => void;
  setBuildStationTracks: (tracks: number) => void;
  setBuildDepotTracks: (tracks: number) => void;
  addTrackWaypoint: (coord: Coord) => void;
  undoTrackWaypoint: () => void;
  clearTrackDraft: () => void;
  setTrackHover: (coord: Coord | null) => void;
  setTrackChainPlan: (plan: TrackChainPlan | null) => void;
  setTrackAutoSplit: (on: boolean) => void;
  setTrackAngleSnap: (on: boolean) => void;
  setTrackSnapHint: (hint: string | null) => void;
  setSelectedEntity: (entity: SelectedEntity | null) => void;
  setShowTerrainGrid: (show: boolean) => void;
  setShowDistanceLabels: (show: boolean) => void;
  setShowCurveRadius: (show: boolean) => void;
  setShowSignalingDetail: (show: boolean) => void;
  /** Toggle panel Elektrifikasi: tampilkan semua poligon radius layanan gardu 12 km (default OFF). */
  showAllGarduRadius: boolean;
  setShowAllGarduRadius: (show: boolean) => void;
  openStationManagement: (entity: SelectedEntity | null) => void;
  toggleConstructionOpen: () => void;
  toggleStationMgmtOpen: () => void;
  toggleElectrificationOpen: () => void;
  togglePpkaOpen: () => void;
  toggleFleetOpen: () => void;
  openPpkaAtSegment: (segmentId: string) => void;
  openPpkaAtDepot: (depotId: string) => void;
  closeBuildPanels: () => void;
  resetGameUi: () => void;
}

export const DEFAULT_APP_SETTINGS: AppSettings = {
  graphicsQuality: 'Rendah',
  maxSpeedLimit: 8,
  autoSaveEnabled: true,
  autoPauseOnHidden: true,
  autoResumeOnVisible: false,
  language: 'id-ID',
};

let toastSeq = 0;

export const useGameStore = create<GameStoreState>((set) => ({
  screen: 'main-menu',
  panel: 'none',
  panelReturn: 'none',

  snapshot: null,
  followTrainId: null,
  region: null,
  baseMap: null,
  regionStatus: 'idle',
  regionError: null,
  loadingMessage: null,

  settings: DEFAULT_APP_SETTINGS,
  saves: [],
  storageWarning: null,
  dbAvailable: true,

  toasts: [],
  selection: null,
  camera: { zoom: 11, pitch: 0, bearing: 0, is3D: false, isFallback2D: false, detailZoomReached: false },
  debugMode: false,
  spikeEnabled: false,
  debugStats: null,
  crashRecovery: null,
  lastSavedAt: null,

  buildTool: 'none',
  buildStructure: 'auto',
  buildTracks: 1,
  buildElectrified: false,
  buildStationMode: 'KRL',
  buildDepotKind: 'small',
  buildStationTracks: MIN_STATION_TRACKS,
  buildDepotTracks: MIN_DEPOT_TRACKS,
  trackWaypoints: [],
  trackHover: null,
  trackChainPlan: null,
  trackAutoSplit: true,
  trackAngleSnap: false,
  trackSnapHint: null,
  constructionOpen: false,
  stationMgmtOpen: false,
  electrificationOpen: false,
  ppkaOpen: false,
  fleetOpen: false,
  ppkaFocusSegmentId: null,
  ppkaFocusDepotId: null,
  selectedEntity: null,
  showTerrainGrid: false,
  showDistanceLabels: true,
  showCurveRadius: true,
  showSignalingDetail: true,
  trainProbeModel: 'auto',
  trainProbeCoaches: 0,

  setScreen: (screen) => set({ screen }),
  openPanel: (panel) =>
    set((state) => {
      if (panel === 'none' || state.panel === panel) return { panel };
      return { panelReturn: state.panel === 'none' ? 'none' : state.panel, panel };
    }),
  setPanel: (panel) => set({ panel, panelReturn: 'none' }),
  closePanel: () =>
    set((state) => ({ panel: state.panelReturn, panelReturn: 'none' })),
  pushToast: (kind, text) =>
    set((state) => {
      const existingIndex = state.toasts.findIndex((toast) => toast.kind === kind && toast.text === text);
      if (existingIndex >= 0) {
        const existing = state.toasts[existingIndex] as Toast;
        const updated: Toast = { ...existing, count: existing.count + 1, id: ++toastSeq };
        const next = state.toasts.map((toast, index) => (index === existingIndex ? updated : toast));
        return { toasts: next.slice(-3) };
      }
      toastSeq += 1;
      const toast: Toast = { id: toastSeq, kind, text, count: 1 };
      const next = [...state.toasts, toast].slice(-3);
      return { toasts: next };
    }),
  dismissToast: (id) => set((state) => ({ toasts: state.toasts.filter((toast) => toast.id !== id) })),
  setSnapshot: (snapshot) => set({ snapshot }),
  setFollowTrainId: (followTrainId) => set({ followTrainId }),
  setRegion: (region, baseMap) => set({ region, baseMap }),
  setRegionStatus: (regionStatus, regionError = null) => set({ regionStatus, regionError }),
  setLoadingMessage: (loadingMessage) => set({ loadingMessage }),
  setSettings: (settings) => set({ settings }),
  setSaves: (saves) => set({ saves }),
  setStorageWarning: (storageWarning) => set({ storageWarning }),
  setDbAvailable: (dbAvailable) => set({ dbAvailable }),
  setSelection: (selection) => set({ selection }),
  setCamera: (camera) => set({ camera }),
  setDebugMode: (debugMode) => set({ debugMode }),
  setSpikeEnabled: (spikeEnabled) => set({ spikeEnabled }),
  setDebugStats: (debugStats) => set({ debugStats }),
  setCrashRecovery: (crashRecovery) => set({ crashRecovery }),
  setLastSavedAt: (lastSavedAt) => set({ lastSavedAt }),
  setBuildTool: (buildTool) =>
    set((state) => {
      if (state.buildTool === buildTool) return {};
      // Jangan hapus draft rel secara diam-diam saat ganti alat; pengguna tetap bisa
      // menyetujui/membuang draft lewat bar aksi mengambang.
      return { buildTool };
    }),
  setBuildStructure: (buildStructure) => set({ buildStructure }),
  setBuildTracks: (buildTracks) => set({ buildTracks }),
  setBuildElectrified: (buildElectrified) => set({ buildElectrified }),
  setBuildStationMode: (buildStationMode) => set({ buildStationMode }),
  setBuildDepotKind: (buildDepotKind) => set({ buildDepotKind }),
  setBuildStationTracks: (tracks) =>
    set({
      buildStationTracks: Math.min(MAX_STATION_TRACKS, Math.max(MIN_STATION_TRACKS, Math.round(tracks))),
    }),
  setBuildDepotTracks: (tracks) =>
    set({
      buildDepotTracks: Math.min(MAX_DEPOT_TRACKS, Math.max(MIN_DEPOT_TRACKS, Math.round(tracks))),
    }),
  addTrackWaypoint: (coord) =>
    set((state) => {
      const last = state.trackWaypoints[state.trackWaypoints.length - 1];
      if (last) {
        const dl = (last.lng - coord.lng) * 111_320 * Math.cos((last.lat * Math.PI) / 180);
        const da = (last.lat - coord.lat) * 111_320;
        if (Math.hypot(dl, da) < 1) return {};
      }
      return { trackWaypoints: [...state.trackWaypoints, coord] };
    }),
  undoTrackWaypoint: () =>
    set((state) => ({ trackWaypoints: state.trackWaypoints.slice(0, -1), trackChainPlan: null })),
  clearTrackDraft: () =>
    set({ trackWaypoints: [], trackHover: null, trackChainPlan: null, trackSnapHint: null }),
  setTrackHover: (trackHover) => set({ trackHover }),
  setTrackChainPlan: (trackChainPlan) => set({ trackChainPlan }),
  setTrackAutoSplit: (trackAutoSplit) => set({ trackAutoSplit }),
  setTrackAngleSnap: (trackAngleSnap) => set({ trackAngleSnap }),
  setTrackSnapHint: (trackSnapHint) => set({ trackSnapHint }),
  setSelectedEntity: (selectedEntity) => set({ selectedEntity }),
  setShowTerrainGrid: (showTerrainGrid) => set({ showTerrainGrid }),
  setShowDistanceLabels: (showDistanceLabels) => set({ showDistanceLabels }),
  setShowCurveRadius: (showCurveRadius) => set({ showCurveRadius }),
  setShowSignalingDetail: (showSignalingDetail) => set({ showSignalingDetail }),
  setTrainProbeModel: (trainProbeModel) => set({ trainProbeModel }),
  setTrainProbeCoaches: (trainProbeCoaches) =>
    set({ trainProbeCoaches: Number.isFinite(trainProbeCoaches) ? Math.max(0, Math.round(trainProbeCoaches)) : 0 }),
  showAllGarduRadius: false,
  setShowAllGarduRadius: (showAllGarduRadius) => set({ showAllGarduRadius }),
  openStationManagement: (selectedEntity) =>
    set({
      selectedEntity,
      stationMgmtOpen: true,
      constructionOpen: false,
      electrificationOpen: false,
      ppkaOpen: false,
      buildTool: 'none',
      trackWaypoints: [],
      trackHover: null,
      trackChainPlan: null,
      trackSnapHint: null,
      selection: null,
    }),
  toggleConstructionOpen: () =>
    set((state) => {
      if (state.constructionOpen) {
        return {
          constructionOpen: false,
          buildTool: 'none',
          trackWaypoints: [],
          trackHover: null,
          trackChainPlan: null,
          trackSnapHint: null,
        };
      }
      return {
        constructionOpen: true,
        stationMgmtOpen: false,
        electrificationOpen: false,
        ppkaOpen: false,
        fleetOpen: false,
        buildTool: 'none',
        trackWaypoints: [],
        trackHover: null,
        trackChainPlan: null,
        trackSnapHint: null,
      };
    }),
  toggleStationMgmtOpen: () =>
    set((state) => {
      if (state.stationMgmtOpen) return { stationMgmtOpen: false };
      return {
        stationMgmtOpen: true,
        constructionOpen: false,
        electrificationOpen: false,
        ppkaOpen: false,
        fleetOpen: false,
        buildTool: 'none',
        trackWaypoints: [],
        trackHover: null,
        trackChainPlan: null,
        trackSnapHint: null,
      };
    }),
  toggleElectrificationOpen: () =>
    set((state) => {
      if (state.electrificationOpen) return { electrificationOpen: false };
      return {
        electrificationOpen: true,
        constructionOpen: false,
        stationMgmtOpen: false,
        ppkaOpen: false,
        fleetOpen: false,
        buildTool: 'none',
        trackWaypoints: [],
        trackHover: null,
        trackChainPlan: null,
        trackSnapHint: null,
      };
    }),
  openPpkaAtSegment: (segmentId) =>
    set({
      ppkaOpen: true,
      fleetOpen: false,
      ppkaFocusSegmentId: segmentId,
      ppkaFocusDepotId: null,
      constructionOpen: false,
      stationMgmtOpen: false,
      electrificationOpen: false,
      buildTool: 'none',
      trackWaypoints: [],
      trackHover: null,
      trackChainPlan: null,
      trackSnapHint: null,
    }),
  openPpkaAtDepot: (depotId) =>
    set({
      ppkaOpen: true,
      fleetOpen: false,
      ppkaFocusSegmentId: null,
      ppkaFocusDepotId: depotId,
      constructionOpen: false,
      stationMgmtOpen: false,
      electrificationOpen: false,
      buildTool: 'none',
      trackWaypoints: [],
      trackHover: null,
      trackChainPlan: null,
      trackSnapHint: null,
    }),
  togglePpkaOpen: () =>
    set((state) => {
      if (state.ppkaOpen) return { ppkaOpen: false, ppkaFocusSegmentId: null, ppkaFocusDepotId: null };
      return {
        ppkaOpen: true,
        fleetOpen: false,
        ppkaFocusSegmentId: null,
        ppkaFocusDepotId: null,
        constructionOpen: false,
        stationMgmtOpen: false,
        electrificationOpen: false,
        buildTool: 'none',
        trackWaypoints: [],
        trackHover: null,
        trackChainPlan: null,
        trackSnapHint: null,
      };
    }),
  toggleFleetOpen: () =>
    set((state) => {
      if (state.fleetOpen) return { fleetOpen: false };
      return {
        fleetOpen: true,
        constructionOpen: false,
        stationMgmtOpen: false,
        electrificationOpen: false,
        ppkaOpen: false,
        buildTool: 'none',
        trackWaypoints: [],
        trackHover: null,
        trackChainPlan: null,
        trackSnapHint: null,
      };
    }),
  closeBuildPanels: () =>
    set({
      constructionOpen: false,
      stationMgmtOpen: false,
      electrificationOpen: false,
      ppkaOpen: false,
      fleetOpen: false,
      ppkaFocusSegmentId: null,
      ppkaFocusDepotId: null,
      buildTool: 'none',
      trackWaypoints: [],
      trackHover: null,
      trackChainPlan: null,
      trackSnapHint: null,
    }),
  resetGameUi: () =>
    set({
      constructionOpen: false,
      stationMgmtOpen: false,
      electrificationOpen: false,
      ppkaOpen: false,
      fleetOpen: false,
      ppkaFocusSegmentId: null,
      ppkaFocusDepotId: null,
      buildTool: 'none',
      trackWaypoints: [],
      trackHover: null,
      trackChainPlan: null,
      trackSnapHint: null,
      selectedEntity: null,
      selection: null,
      showTerrainGrid: false,
    }),
}));

/** Baca state terbaru di luar React (untuk controller). */
export function getStoreState(): GameStoreState {
  return useGameStore.getState();
}
