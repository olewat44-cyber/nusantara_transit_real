import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  DPR_LIMITS,
  GAME_VERSION,
  depotBuildPrice,
  stationBuildPrice,
  type Difficulty,
} from '../engine/balance';
import { DEFAULT_SANDBOX_OPTIONS, projectPaceOf } from '../engine/defaults';
import { longestActiveProjectTicks } from '../engine/pace';
import { normalizeNewGameOptions } from '../engine/engine';
import { buildDepotInspectorData, buildTrackInspectorData } from '../engine/inspector';
import type { FleetModelId, ProjectPace, StationUpgradeId } from '../engine/balance';
import type {
  Coord,
  CrossingPolicy,
  RegionData,
  SandboxOptions,
  SpatialSensorKind,
  StationPlatformPolicy,
  TrackChainRequest,
  TrainClass,
} from '../engine/types';
import { CAMERA_STEP } from '../render/camera/camera';
import { MapController, type MapFeatureInfo, type MapSnapInfo } from '../render/map/mapController';
import type { NetworkMapData } from '../render/map/networkLayers';
import { DETAIL_ZOOM_THRESHOLD } from '../render/map/stationDetailGeometry';
import type { SignalingDetailData } from '../render/map/signalingDetailLayers';
import type { TrainInfoCardData } from '../render/trains/types';
import { trainTimeScaleFactor } from '../engine/balance';
import { fleetNumberDescription } from '../ui/screens/FleetPanel';
import type { ServiceDraftKajj, ServiceDraftKrl, ServiceDraftState, ServicePreviewInfo } from '../ui/screens/FleetPanel';
import { findMultiStopRoute, selectIdleLocomotiveForKajj } from '../engine/services';
import type { SignalingOverlayLabels } from '../render/map/signalingOverlay';
import type { NetworkPick } from '../render/picking';
import { isSpikeRequested, mountThreeSpike, type ThreeSpikeHandle } from '../render/three/spike';
import { AUTO_SLOTS, MANUAL_SLOTS, QUICK_SLOT, clearSessionActive } from '../storage/db';
import type { SaveSlot } from '../storage/db';
import { useGameStore, getStoreState } from '../store/useGameStore';
import type { AppSettings } from '../store/useGameStore';
import { Button } from '../ui/components/Button';
import { ConfirmDialog } from '../ui/components/ConfirmDialog';
import type { PpkaInput, PpkaSelection } from '../ui/components/ppkaLayout';
import { formatNumber, formatRemainingDuration, formatRupiah } from '../ui/format';
import { Modal } from '../ui/components/Modal';
import { ToastArea } from '../ui/components/Toast';
import { ConstructionMenu } from '../ui/screens/ConstructionMenu';
import { ContextPanel } from '../ui/screens/ContextPanel';
import { DepotInspectorPanel } from '../ui/screens/DepotInspectorPanel';
import { CreditsModal } from '../ui/screens/CreditsModal';
import { ElectrificationPanel } from '../ui/screens/ElectrificationPanel';
import { MainMenu } from '../ui/screens/MainMenu';
import { MapHud } from '../ui/screens/MapHud';
import { NewGame } from '../ui/screens/NewGame';
import { PpkaPanel } from '../ui/screens/PpkaPanel';
import type { NewGameValues } from '../ui/screens/NewGame';
import { SaveLoadPanel } from '../ui/screens/SaveLoadPanel';
import { SettingsPanel } from '../ui/screens/SettingsPanel';
import { FleetPanel } from '../ui/screens/FleetPanel';
import { StationManagement } from '../ui/screens/StationManagement';
import { TrackInspectorPanel } from '../ui/screens/TrackInspectorPanel';
import { STR, servicePhaseLabel } from '../ui/strings.id';
import { GameController } from './GameController';
import { ErrorBoundary } from './ErrorBoundary';
import { computeDraftAnchorPosition, shouldShowTrackConfirm } from './trackConfirm';

const FALLBACK_ATTRIBUTION = [
  'Peta placeholder sintetis — bukan data OSM/GHS-POP/DEM nyata',
  'Atribusi build data nyata: © Kontributor OpenStreetMap (ODbL 1.0) · GHS-POP R2023A (CC BY 4.0) · Copernicus DEM GLO-30 Public · SRTM © NASA (CC0 1.0)',
];

function isEditableTarget(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  const tag = target.tagName;
  return tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || target.isContentEditable;
}

function attributionLinesFor(region: RegionData | null): string[] {
  if (!region) return FALLBACK_ATTRIBUTION;
  const active = region.sources.sources.filter((source) => source.peran === 'aktif');
  const references = region.sources.sources.filter((source) => source.peran !== 'aktif');
  if (region.meta.dataStatus === 'real') {
    return active.map((source) => source.teksAtribusi);
  }
  return [
    ...active.map((source) => source.teksAtribusi),
    ...references.map((source) => source.teksAtribusi),
  ];
}

export function App(): React.JSX.Element {
  const controllerRef = useRef<GameController | null>(null);
  if (!controllerRef.current) controllerRef.current = new GameController();
  const controller = controllerRef.current;

  const mapContainerRef = useRef<HTMLDivElement | null>(null);
  const mapRef = useRef<MapController | null>(null);
  const spikeRef = useRef<ThreeSpikeHandle | null>(null);
  const [mapReady, setMapReady] = useState(false);
  const [starting, setStarting] = useState(false);

  const screen = useGameStore((store) => store.screen);
  const panel = useGameStore((store) => store.panel);
  const snapshot = useGameStore((store) => store.snapshot);
  const region = useGameStore((store) => store.region);
  const baseMap = useGameStore((store) => store.baseMap);
  const regionError = useGameStore((store) => store.regionError);
  const settings = useGameStore((store) => store.settings);
  const saves = useGameStore((store) => store.saves);
  const storageWarning = useGameStore((store) => store.storageWarning);
  const toasts = useGameStore((store) => store.toasts);
  const selection = useGameStore((store) => store.selection);
  const camera = useGameStore((store) => store.camera);
  const debugMode = useGameStore((store) => store.debugMode);
  const spikeEnabled = useGameStore((store) => store.spikeEnabled);
  const debugStats = useGameStore((store) => store.debugStats);
  const crashRecovery = useGameStore((store) => store.crashRecovery);
  const loadingMessage = useGameStore((store) => store.loadingMessage);

  // Tahap 2 — alat konstruksi, pilihan entitas jaringan, panel
  const buildTool = useGameStore((store) => store.buildTool);
  const buildStructure = useGameStore((store) => store.buildStructure);
  const buildTracks = useGameStore((store) => store.buildTracks);
  const buildElectrified = useGameStore((store) => store.buildElectrified);
  const buildStationMode = useGameStore((store) => store.buildStationMode);
  const buildDepotKind = useGameStore((store) => store.buildDepotKind);
  const buildStationTracks = useGameStore((store) => store.buildStationTracks);
  const buildDepotTracks = useGameStore((store) => store.buildDepotTracks);
  const trackWaypoints = useGameStore((store) => store.trackWaypoints);
  const trackHover = useGameStore((store) => store.trackHover);
  const trackChainPlan = useGameStore((store) => store.trackChainPlan);
  const trackAutoSplit = useGameStore((store) => store.trackAutoSplit);
  const trackAngleSnap = useGameStore((store) => store.trackAngleSnap);
  const trackSnapHint = useGameStore((store) => store.trackSnapHint);
  const constructionOpen = useGameStore((store) => store.constructionOpen);
  const stationMgmtOpen = useGameStore((store) => store.stationMgmtOpen);
  const fleetOpen = useGameStore((store) => store.fleetOpen);
  const electrificationOpen = useGameStore((store) => store.electrificationOpen);
  const ppkaOpen = useGameStore((store) => store.ppkaOpen);
  const ppkaFocusSegmentId = useGameStore((store) => store.ppkaFocusSegmentId);
  const ppkaFocusDepotId = useGameStore((store) => store.ppkaFocusDepotId);
  const selectedEntity = useGameStore((store) => store.selectedEntity);
  const showTerrainGrid = useGameStore((store) => store.showTerrainGrid);
  const showDistanceLabels = useGameStore((store) => store.showDistanceLabels);
  const showCurveRadius = useGameStore((store) => store.showCurveRadius);
  const showSignalingDetail = useGameStore((store) => store.showSignalingDetail);
  const trainProbeModel = useGameStore((store) => store.trainProbeModel);
  const trainProbeCoaches = useGameStore((store) => store.trainProbeCoaches);
  const followTrainId = useGameStore((store) => store.followTrainId);
  const [trainInfo, setTrainInfo] = useState<TrainInfoCardData | null>(null);
  const [serviceDraft, setServiceDraft] = useState<ServiceDraftState>({
    krl: { depotId: '', startStationId: '', endStationId: '', unitIds: [], name: '' },
    kajj: { coachDepotId: '', coachIds: [], stopStationIds: [], name: '' },
  });
  const [stationPickKind, setStationPickKind] = useState<'krl' | 'kajj' | null>(null);
  const stationPickHandlerRef = useRef<(stationId: string) => void>(() => undefined);
  const [fleetInitialTab, setFleetInitialTab] = useState<'buy' | 'mine' | 'schedule' | undefined>(undefined);
  const showAllGarduRadius = useGameStore((store) => store.showAllGarduRadius);
  const [cursorPos, setCursorPos] = useState<{ readonly x: number; readonly y: number } | null>(null);
  const [confirmPopoverPos, setConfirmPopoverPos] = useState<{ readonly x: number; readonly y: number } | null>(null);
  const [stationInsertSnap, setStationInsertSnap] = useState<MapSnapInfo | null>(null);
  const lastHoverMsRef = useRef(0);
  const confirmTrackRef = useRef<(() => void) | null>(null);

  const dismissToast = useGameStore((store) => store.dismissToast);

  // Data live panel PPKA (struktural dari snapshot.signaling + state).
  const ppkaInput = useMemo<PpkaInput | null>(() => {
    if (!snapshot) return null;
    const sig = snapshot.signaling;
    return {
      blocks: sig.blocks,
      signals: sig.signals,
      stations: snapshot.state.stations,
      depots: snapshot.state.depots,
      segments: snapshot.state.segments,
      speedBoards: sig.speedBoards,
      stationTopologies: sig.stationTopologies,
      depotTopologies: sig.depotTopologies,
      singleTrackSections: sig.singleTrackSections,
      routes: sig.routes,
      testProbes: sig.testProbes,
      signalDegradedAreas: sig.signalDegradedAreas,
      policies: sig.policies,
      runningHand: sig.runningHand,
      segLaa: snapshot.state.segLaa,
      faults: snapshot.state.faults,
      recentEvents: sig.recentEvents,
    };
  }, [snapshot]);

  // Data Panel Inspeksi Rel (dihitung murni dari snapshot state setiap snapshot berubah).
  const depotInspectorData = useMemo(
    () =>
      snapshot && selectedEntity?.kind === 'depot'
        ? buildDepotInspectorData(snapshot.state, selectedEntity.id)
        : null,
    [snapshot, selectedEntity],
  );
  const inspectorData = useMemo(
    () =>
      snapshot && selectedEntity?.kind === 'segment'
        ? buildTrackInspectorData(snapshot.state, selectedEntity.id)
        : null,
    [snapshot, selectedEntity],
  );

  // Pilihan awal PPKA dari tombol "Buka di PPKA" (blok pertama segmen terpilih).
  const ppkaInitialSelection = useMemo<PpkaSelection | null>(() => {
    if (!ppkaOpen || !ppkaFocusSegmentId || !ppkaInput) return null;
    const block = ppkaInput.blocks.find((candidate) => candidate.segmentId === ppkaFocusSegmentId);
    return block ? { kind: 'block', id: block.id } : null;
  }, [ppkaOpen, ppkaFocusSegmentId, ppkaInput]);

  const ppkaInitialDepotId = ppkaOpen ? ppkaFocusDepotId : null;

  // Label overlay sinyal & papan kecepatan (teks Bahasa Indonesia dari strings.id.ts).
  const signalingOverlayLabels = useMemo<SignalingOverlayLabels>(
    () => ({
      signalTypeEntry: STR.sigOverlaySignalEntry,
      signalTypeThrough: STR.sigOverlaySignalThrough,
      signalTypeExit: STR.sigOverlaySignalExit,
      signalTypeBlock: STR.sigOverlaySignalBlock,
      aspectLabel: STR.sigOverlayAspect,
      aspectGreen: STR.sigOverlayAspectGreen,
      aspectYellow: STR.sigOverlayAspectYellow,
      aspectRed: STR.sigOverlayAspectRed,
      limitLabel: STR.sigOverlayLimit,
      modeLabel: STR.sigOverlayMode,
      modeAutoBlock: STR.sigOverlayModeAutoBlock,
      modeSingleTrack: STR.sigOverlayModeSingleTrack,
      modeConventional: STR.sigOverlayModeConventional,
      boardTitle: STR.sigOverlayBoardTitle,
      boardKindSegment: STR.sigOverlayBoardSegment,
      boardKindThrough: STR.sigOverlayBoardThrough,
      boardKindLoop: STR.sigOverlayBoardLoop,
      boardKindSiding: STR.sigOverlayBoardSiding,
      boardKindDepotLead: STR.sigOverlayBoardDepotLead,
      boardKindDepotTrack: STR.sigOverlayBoardDepotTrack,
      statusSingleTrack: STR.sigOverlayStatusSingleTrack,
      statusConventional: STR.sigOverlayStatusConventional,
      statusPowerOut: STR.sigOverlayStatusPowerOut,
      reasons: {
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
        'no-branch': STR.sigOverlayReasonNoBranch,
        'lead-occupied': STR.sigOverlayReasonLeadOccupied,
        'next-block-occupied': STR.sigOverlayReasonNextBlockOccupied,
        'missing-signal': STR.sigOverlayReasonMissingSignal,
        'cascade-cycle': STR.sigOverlayReasonCascadeCycle,
        'next-caution': STR.sigOverlayReasonBranchCaution,
      },
    }),
    [],
  );

  // ━━━━━━━━━━━━━━━━━━━━━━━━ Init & listener global ━━━━━━━━━━━━━━━━━━━━━━━━━━━

  useEffect(() => {
    void controller.init();
    const params = new URLSearchParams(window.location.search);
    const debugParam = params.get('debug');
    if (debugParam !== null) {
      useGameStore.getState().setDebugMode(true);
    }
    if (isSpikeRequested(window.location.search)) {
      useGameStore.getState().setDebugMode(true);
      useGameStore.getState().setSpikeEnabled(true);
    }

    const onVisibility = (): void => controller.onVisibilityChanged(document.hidden);
    const onBeforeUnload = (): void => controller.onNormalUnload();
    const onKeyDown = (event: KeyboardEvent): void => handleGlobalKeyDown(event);
    const clearHover = (): void => getStoreState().setTrackHover(null);
    const onWindowBlur = (): void => clearHover();
    const onDocumentMouseLeave = (): void => clearHover();

    document.addEventListener('visibilitychange', onVisibility);
    window.addEventListener('beforeunload', onBeforeUnload);
    window.addEventListener('keydown', onKeyDown);
    window.addEventListener('blur', onWindowBlur);
    document.addEventListener('mouseleave', onDocumentMouseLeave);

    return () => {
      document.removeEventListener('visibilitychange', onVisibility);
      window.removeEventListener('beforeunload', onBeforeUnload);
      window.removeEventListener('keydown', onKeyDown);
      window.removeEventListener('blur', onWindowBlur);
      document.removeEventListener('mouseleave', onDocumentMouseLeave);
      spikeRef.current?.remove();
      spikeRef.current = null;
      mapRef.current?.destroy();
      mapRef.current = null;
      controller.onNormalUnload();
    };
    // Listener global dipasang sekali; controller stabil dan handleGlobalKeyDown memakai ref.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // ━━━━━━━━━━━━━━━━━━━━━━━━ Peta MapLibre ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━

  const snapHintFor = (snap: MapSnapInfo | null | undefined, coord: Coord, stateForLabel: ReturnType<typeof getStoreState>): string | null => {
    if (snap) {
      const prefix = snap.kind === 'station' ? STR.constructionSnapStation : snap.kind === 'depot' ? STR.constructionSnapDepot : STR.constructionSnapNode;
      return `${prefix}: ${snap.name ?? snap.id}`;
    }
    // Fallback: cari nama stasiun/depo yang koordinatnya sama persis (snap engine 120 m).
    const st = stateForLabel.snapshot?.state;
    if (st) {
      const station = st.stations.find(
        (s) => Math.abs(s.coord.lng - coord.lng) < 1e-6 && Math.abs(s.coord.lat - coord.lat) < 1e-6,
      );
      if (station) return `${STR.constructionSnapStation}: ${station.name}`;
      const depot = st.depots.find(
        (d) => Math.abs(d.coord.lng - coord.lng) < 1e-6 && Math.abs(d.coord.lat - coord.lat) < 1e-6,
      );
      if (depot) return `${STR.constructionSnapDepot}: ${depot.name}`;
    }
    return null;
  };

  const handleMapClick = useCallback(
    (coord: Coord, snap?: MapSnapInfo | null): void => {
      const store = getStoreState();
      if (store.buildTool === 'none') return;
      if (store.buildTool === 'track') {
        // Multi-point chain: tiap klik menambah waypoint baru (P1, P2, P3, ...); titik lama tidak bergeser.
        const lastWp = store.trackWaypoints[store.trackWaypoints.length - 1];
        const finalCoord =
          lastWp && store.trackAngleSnap && !snap
            ? controller.snapTrackCoord(lastWp, coord, true)
            : coord;
        store.addTrackWaypoint(finalCoord);
        store.setTrackSnapHint(snapHintFor(snap, finalCoord, store));
        return;
      }
      const activeMeta = store.snapshot?.state.meta.difficulty ?? 'Normal';
      if (store.buildTool === 'station') {
        const tracks = store.buildStationTracks;
        const insertSnap = snap?.kind === 'segment' ? snap : null;
        setStationInsertSnap(null);
        void controller
          .buildStation(
            insertSnap ? insertSnap.coord : coord,
            store.buildStationMode,
            undefined,
            stationBuildPrice(activeMeta, tracks),
            tracks,
            insertSnap && typeof insertSnap.alongM === 'number'
              ? { splitSegmentId: insertSnap.id, alongM: insertSnap.alongM }
              : undefined,
          )
          .then((result) => {
            if (result.ok) getStoreState().pushToast('success', STR.toastStationQueued);
          });
        return;
      }
      if (store.buildTool === 'depot') {
        const tracks = store.buildDepotTracks;
        const kind = tracks > 6 ? 'large' : 'small';
        void controller
          .buildDepot(coord, kind, undefined, depotBuildPrice(tracks, activeMeta), tracks)
          .then((result) => {
            if (result.ok) getStoreState().pushToast('success', STR.toastDepotQueued);
          });
      }
    },
    [controller],
  );

  const handleMapMouseMove = useCallback((coord: Coord, snap?: MapSnapInfo | null): void => {
    const store = getStoreState();
    if (store.buildTool === 'station') {
      setStationInsertSnap(snap && snap.kind === 'segment' ? snap : null);
      return;
    }
    if (store.buildTool !== 'track' || store.trackWaypoints.length === 0) return;
    const now = performance.now();
    if (now - lastHoverMsRef.current < 40) return;
    lastHoverMsRef.current = now;
    const lastWp = store.trackWaypoints[store.trackWaypoints.length - 1];
    const finalCoord =
      lastWp && store.trackAngleSnap && !snap ? controller.snapTrackCoord(lastWp, coord, true) : coord;
    store.setTrackHover(finalCoord);
    store.setTrackSnapHint(snapHintFor(snap, finalCoord, store));
  }, [controller]);

  const handleNetworkClick = useCallback((pick: NetworkPick): void => {
    const store = getStoreState();
    if (store.buildTool !== 'none') return;
    if (pick.kind === 'station') {
      // Klik stasiun → Station Management dengan stasiun terpilih.
      store.openStationManagement({ kind: 'station', id: pick.id });
      return;
    }
    store.setSelectedEntity({ kind: pick.kind, id: pick.id });
    store.setSelection(null);
  }, []);

  const handleBaseFeatureClick = useCallback((info: MapFeatureInfo | null): void => {
    const store = getStoreState();
    if (store.buildTool !== 'none') return;
    store.setSelectedEntity(null);
    store.setSelection(
      info
        ? {
            layer: info.layer,
            name: info.name,
            lng: info.coord.lng,
            lat: info.coord.lat,
            properties: info.properties,
          }
        : null,
    );
  }, []);

  useEffect(() => {
    if (screen !== 'game' || !region || !baseMap || !mapContainerRef.current) return undefined;
    const store = useGameStore.getState();
    setMapReady(false);
    const pixelRatio = DPR_LIMITS[settings.graphicsQuality];
    let controllerInstance: MapController | null = null;
    try {
      controllerInstance = new MapController({
        container: mapContainerRef.current,
        region,
        base: baseMap,
        pixelRatio,
        signalingLabels: signalingOverlayLabels,
        callbacks: {
          onCamera: (cam, info) => {
            useGameStore.getState().setCamera({
              zoom: cam.zoom,
              pitch: cam.pitch,
              bearing: cam.bearing,
              is3D: info.is3D,
              isFallback2D: controllerInstance?.isFallback2D() ?? false,
              detailZoomReached: info.detailZoomReached,
            });
          },
          onMapClick: (coord, snap) => {
            setTrainInfo(null);
            useGameStore.getState().setFollowTrainId(null);
            handleMapClick(coord, snap);
          },
          onMapMouseMove: (coord, snap) => handleMapMouseMove(coord, snap),
          onMapDoubleClick: () => {
            // Auto-submit lewat double-click dimatikan agar tidak terpicu tidak sengaja.
          },
          onMapContextMenu: () => {
            const st = getStoreState();
            if (st.buildTool === 'track' && st.trackWaypoints.length > 0) st.undoTrackWaypoint();
          },
          onNetworkClick: (pick) => handleNetworkClick(pick),
          onTrainClick: (info) => {
            setTrainInfo(info);
            // Klik kereta → kamera mengikuti gerakannya (4B3-FIX4).
            useGameStore.getState().setFollowTrainId(info.consistId);
          },
          onUserMapMove: () => useGameStore.getState().setFollowTrainId(null),
          onFollowLost: () => useGameStore.getState().setFollowTrainId(null),
          onStationPick: (stationId) => stationPickHandlerRef.current(stationId),
          onFeatureClick: (info) => handleBaseFeatureClick(info),
          onFallback2D: (reason) => {
            if (import.meta.env.DEV) console.warn('[map] fallback 2D:', reason);
            const cam = controllerInstance?.getCamera();
            useGameStore.getState().setCamera({
              zoom: cam?.zoom ?? 11,
              pitch: 0,
              bearing: cam?.bearing ?? 0,
              is3D: false,
              isFallback2D: true,
              detailZoomReached: (cam?.zoom ?? 11) >= DETAIL_ZOOM_THRESHOLD,
            });
            useGameStore.getState().pushToast('info', STR.toastFallback2D);
          },
          onReady: () => setMapReady(true),
          onError: (message) => {
            if (import.meta.env.DEV) console.warn('[map] error:', message);
            useGameStore.getState().pushToast('error', `${STR.toastMapError}${message}`);
          },
        },
      });
      mapRef.current = controllerInstance;
    } catch (error) {
      store.pushToast(
        'error',
        `${STR.toastMapError}${error instanceof Error ? error.message : String(error)}`,
      );
    }

    const observer = new ResizeObserver(() => {
      mapRef.current?.resize();
    });
    observer.observe(mapContainerRef.current);

    return () => {
      observer.disconnect();
      setMapReady(false);
      if (mapRef.current) {
        mapRef.current.destroy();
        mapRef.current = null;
      }
    };
  }, [
    screen,
    region,
    baseMap,
    settings.graphicsQuality,
    signalingOverlayLabels,
    handleMapClick,
    handleMapMouseMove,
    handleNetworkClick,
    handleBaseFeatureClick,
  ]);

  // Pratinjau rantai rel multi-titik — dihitung ulang dari state engine terbaru (validasi sama dengan command).
  useEffect(() => {
    if (buildTool !== 'track' || trackWaypoints.length === 0) {
      if (getStoreState().trackChainPlan !== null) getStoreState().setTrackChainPlan(null);
      return;
    }
    // Pratinjau terkunci hanya dari titik yang sudah diklik; hoverPoint tidak boleh masuk kalkulasi/validasi/biaya.
    const previewPoints: Coord[] = [...trackWaypoints];
    if (previewPoints.length < 2) {
      if (getStoreState().trackChainPlan !== null) getStoreState().setTrackChainPlan(null);
      return;
    }
    const request: TrackChainRequest = {
      waypoints: previewPoints,
      tracks: buildTracks,
      structure: buildStructure,
      electrified: false,
      autoSplit: trackAutoSplit,
    };
    const plan = controller.previewTrackChain(request);
    getStoreState().setTrackChainPlan(plan);
  }, [
    buildTool,
    trackWaypoints,
    trackHover,
    buildTracks,
    buildStructure,
    buildElectrified,
    trackAutoSplit,
    trackAngleSnap,
    snapshot?.state,
    mapReady,
    controller,
  ]);

  // Sinkronkan layer jaringan pemain (segmen, stasiun, depo, wesel, pratinjau, lapisan bantu) ke peta.
  useEffect(() => {
    const map = mapRef.current;
    if (!map) return;
    const lastSeg = trackChainPlan?.segments[trackChainPlan.segments.length - 1];
    const labelPoint = lastSeg && lastSeg.geometry.length > 0
      ? lastSeg.geometry[Math.floor(lastSeg.geometry.length / 2)] ?? null
      : null;
    const chainPreview = trackChainPlan
      ? {
          segments: trackChainPlan.segments.map((seg) => ({ geometry: seg.geometry, valid: seg.valid })),
          waypoints: trackChainPlan.resolvedNodes.map((node) => ({
            coord: node.coord,
            snapKind: (node.existingNodeId !== null
              ? 'node'
              : node.snapSegmentId !== null
                ? 'segment'
                : 'free') as 'node' | 'segment' | 'free',
          })),
          tracks: trackChainPlan.tracks,
          electrified: false,
          totalLengthM: trackChainPlan.lengthM,
          curveRadiusM: trackChainPlan.curveRadiusM,
          labelCoord: labelPoint,
        }
      : null;
    const data: NetworkMapData = snapshot
      ? {
          segments: snapshot.state.segments,
          stations: snapshot.state.stations,
          depots: snapshot.state.depots,
          switches: snapshot.state.switches,
          nodes: snapshot.state.nodes,
          segLaa: snapshot.state.segLaa,
          gardus: snapshot.state.gardus,
          sensors: snapshot.state.sensors,
          faults: snapshot.state.faults,
          selectedEntityId: selectedEntity?.id ?? null,
          garduRadiusAll: showAllGarduRadius,
          preview: null,
          previewElectrified: false,
          chainPreview,
          trackStart: null,
          hoverLine:
            buildTool === 'track' && trackWaypoints.length > 0 && trackHover
              ? { from: trackWaypoints[trackWaypoints.length - 1] as Coord, to: trackHover }
              : null,
          stationInsertPreview:
            buildTool === 'station' && stationInsertSnap?.kind === 'segment'
              ? {
                  segmentId: stationInsertSnap.id,
                  coord: stationInsertSnap.coord,
                  alongM: stationInsertSnap.alongM ?? 0,
                }
              : null,
          showTerrainGrid,
          showDistanceLabels,
          showCurveRadius,
          terrainSamples: region?.terrain ?? [],
          corridorHighlightSegmentIds:
            selectedEntity?.kind === 'segment' &&
            inspectorData?.corridor &&
            inspectorData.corridor.segmentCount > 1
              ? inspectorData.corridor.segmentIds
              : null,
          corridorSelectedSegmentId:
            selectedEntity?.kind === 'segment' &&
            inspectorData?.corridor &&
            inspectorData.corridor.segmentCount > 1
              ? selectedEntity.id
              : null,
        }
      : {
          segments: [],
          stations: [],
          depots: [],
          switches: [],
          nodes: [],
          segLaa: [],
          gardus: [],
          sensors: [],
          faults: [],
          selectedEntityId: null,
          garduRadiusAll: showAllGarduRadius,
          preview: null,
          previewElectrified: false,
          chainPreview,
          trackStart: null,
          hoverLine:
            buildTool === 'track' && trackWaypoints.length > 0 && trackHover
              ? { from: trackWaypoints[trackWaypoints.length - 1] as Coord, to: trackHover }
              : null,
          stationInsertPreview: null,
          showTerrainGrid,
          showDistanceLabels,
          showCurveRadius,
          terrainSamples: region?.terrain ?? [],
          corridorHighlightSegmentIds: null,
          corridorSelectedSegmentId: null,
        };
    map.setNetworkData(data);
    const detailData: SignalingDetailData | null = snapshot
      ? {
          signaling: snapshot.signaling,
          segments: snapshot.state.segments,
          stations: snapshot.state.stations,
          depots: snapshot.state.depots,
          segLaa: snapshot.state.segLaa,
          faults: snapshot.state.faults,
          fleet: snapshot.fleet,
          services: snapshot.state.services,
          shuntingTasks: snapshot.state.shuntingTasks ?? null,
        }
      : null;
    map.setSignalingDetailData(detailData);
    map.setConstructionProgress(
      snapshot
        ? snapshot.constructionProgress.map((p) => ({
            id: p.id,
            kind: p.kind,
            anchor: { lng: p.anchor[0], lat: p.anchor[1] },
            progress: p.progress,
            status: p.status,
            remainingText: formatRemainingDuration(p.remainingTicks),
          }))
        : [],
    );
  }, [
    mapReady,
    snapshot,
    selectedEntity,
    trackChainPlan,
    stationInsertSnap,
    buildTool,
    trackHover,
    trackWaypoints,
    screen,
    region,
    baseMap,
    showTerrainGrid,
    showDistanceLabels,
    showCurveRadius,
    showAllGarduRadius,
    inspectorData,
  ]);

  // Toggle "Detail Sinyal & Kecepatan" + mode inspeksi overlay (tidak menangkap pointer saat alat aktif).
  useEffect(() => {
    if (!mapReady || !mapRef.current) return;
    mapRef.current.setSignalingDetailEnabled(showSignalingDetail);
  }, [mapReady, showSignalingDetail, screen]);

  // Tahap 4B1 — model & jumlah gerbong kereta uji Sandbox (pilihan visual, bukan bagian save).
  useEffect(() => {
    if (!mapReady || !mapRef.current) return;
    mapRef.current.setTrainProbeModel(trainProbeModel);
  }, [mapReady, trainProbeModel, screen]);

  useEffect(() => {
    if (!mapReady || !mapRef.current) return;
    mapRef.current.setTrainProbeCoaches(trainProbeCoaches > 0 ? trainProbeCoaches : null);
  }, [mapReady, trainProbeCoaches, screen]);

  useEffect(() => {
    if (!mapReady || !mapRef.current) return;
    mapRef.current.setInspectionMode(buildTool === 'none');
    mapRef.current.setStationInsertSnapEnabled(buildTool === 'station');
    if (buildTool !== 'station') setStationInsertSnap(null);
  }, [mapReady, buildTool, screen]);

  // Tahap 4B2 — runtime jeda/tempo & mode pemilih stasiun layanan.
  useEffect(() => {
    if (!mapReady || !mapRef.current || !snapshot) return;
    mapRef.current.setSimRuntime(
      snapshot.paused,
      snapshot.speed,
      trainTimeScaleFactor(snapshot.state.settings?.trainTimeScale),
    );
  }, [mapReady, snapshot]);

  useEffect(() => {
    if (!mapReady || !mapRef.current) return;
    mapRef.current.setStationPickMode(stationPickKind !== null);
  }, [mapReady, stationPickKind]);

  // 4B3-FIX4 — ikuti kereta: sinkronkan state store ke controller (UI saja).
  useEffect(() => {
    if (!mapReady || !mapRef.current) return;
    mapRef.current.setFollowTrainId(followTrainId);
  }, [mapReady, followTrainId]);

  useEffect(() => {
    if (trainInfo === null) return undefined;
    const onKeyTrain = (event: KeyboardEvent): void => {
      if (event.key === 'Escape') {
        setTrainInfo(null);
        useGameStore.getState().setFollowTrainId(null);
      }
    };
    window.addEventListener('keydown', onKeyTrain);
    return () => window.removeEventListener('keydown', onKeyTrain);
  }, [trainInfo]);

  useEffect(() => {
    if (stationPickKind === null) return undefined;
    const onKey = (event: KeyboardEvent): void => {
      if (event.key === 'Escape') setStationPickKind(null);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [stationPickKind]);

  // ━━━━━━━━━━━━━━━━━━━━━━━━ Spike T-01 (lazy) ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━

  useEffect(() => {
    if (!spikeEnabled || !mapReady || !mapRef.current) return undefined;
    let cancelled = false;
    const map = mapRef.current.getMap();
    void mountThreeSpike(map).then((handle) => {
      if (cancelled) {
        handle.remove();
        return;
      }
      spikeRef.current = handle;
      if (handle.ok) {
        useGameStore.getState().pushToast('info', STR.hudSpikeActive);
      } else {
        useGameStore.getState().pushToast('error', `${STR.hudSpikeFailed} ${handle.reason ?? ''}`);
        useGameStore.getState().setSpikeEnabled(false);
      }
    });
    return () => {
      cancelled = true;
      spikeRef.current?.remove();
      spikeRef.current = null;
    };
  }, [spikeEnabled, mapReady]);

  // ━━━━━━━━━━━━━━━━━━━━━━━━ Shortcut global ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━

  const handleGlobalKeyDown = useCallback(
    (event: KeyboardEvent): void => {
      const store = getStoreState();
      const editable = isEditableTarget(event.target);

      // Ctrl+S — quick save (juga saat fokus di input, tanpa mengetik 's').
      if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 's') {
        event.preventDefault();
        if (store.screen === 'game' && store.snapshot) {
          void controller.quickSave();
        }
        return;
      }

      // Esc — tutup panel aktif, atau buka menu jeda, atau kembali dari New Game.
      if (event.key === 'Escape') {
        event.preventDefault();
        if (store.panel !== 'none') {
          if (store.panel === 'confirm-exit') store.setPanel('pause');
          else store.closePanel();
          return;
        }
        if (store.screen === 'game') {
          // Prioritas: kosongkan draft waypoint rel → matikan alat → tutup panel bangun → hapus pilihan → jeda.
          if (store.trackWaypoints.length > 0) {
            store.clearTrackDraft();
            return;
          }
          if (store.buildTool !== 'none') {
            store.setBuildTool('none');
            return;
          }
          if (store.constructionOpen || store.stationMgmtOpen || store.electrificationOpen || store.ppkaOpen || store.fleetOpen) {
            store.closeBuildPanels();
            return;
          }
          if (store.selectedEntity) {
            store.setSelectedEntity(null);
            return;
          }
          store.openPanel('pause');
          return;
        }
        if (store.screen === 'new-game') {
          store.setScreen('main-menu');
        }
        return;
      }

      if (editable) return;

      // P — buka/tutup panel PPKA (Sinyal & Interlocking).
      if ((event.key === 'p' || event.key === 'P') && !event.ctrlKey && !event.metaKey && !event.altKey) {
        if (store.screen === 'game' && store.panel === 'none') {
          event.preventDefault();
          store.togglePpkaOpen();
        }
        return;
      }

      // F — buka/tutup panel Armada & Jadwal (Tahap 4A).
      if ((event.key === 'f' || event.key === 'F') && !event.ctrlKey && !event.metaKey && !event.altKey) {
        if (store.screen === 'game' && store.panel === 'none') {
          event.preventDefault();
          store.toggleFleetOpen();
        }
        return;
      }

      // Space — pause/resume.
      if (event.code === 'Space') {
        if (store.screen === 'game' && store.panel === 'none') {
          event.preventDefault();
          void controller.togglePaused();
        }
        return;
      }

      if (store.screen !== 'game' || store.panel !== 'none') return;

      // Backspace / Ctrl+Z — hapus waypoint terakhir; Enter — setujui bangun rangkaian rel.
      if (store.buildTool === 'track' && store.trackWaypoints.length > 0) {
        if (event.key === 'Backspace' || ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'z')) {
          event.preventDefault();
          store.undoTrackWaypoint();
          return;
        }
        if (event.key === 'Enter') {
          event.preventDefault();
          confirmTrackRef.current?.();
          return;
        }
      }

      // B — buka/tutup Menu Konstruksi (menutup Manajemen Stasiun bila terbuka).
      if (
        event.key.toLowerCase() === 'b' &&
        !event.ctrlKey &&
        !event.metaKey &&
        !event.altKey
      ) {
        event.preventDefault();
        store.toggleConstructionOpen();
        return;
      }

      const map = mapRef.current;
      if (!map) return;

      switch (event.key) {
        case 'ArrowUp':
          event.preventDefault();
          if (event.shiftKey) map.tiltBy(CAMERA_STEP.tiltDeg);
          else map.panDirection('up');
          break;
        case 'ArrowDown':
          event.preventDefault();
          if (event.shiftKey) map.tiltBy(-CAMERA_STEP.tiltDeg);
          else map.panDirection('down');
          break;
        case 'ArrowLeft':
          event.preventDefault();
          if (event.shiftKey) map.rotateBy(-CAMERA_STEP.rotateDeg);
          else map.panDirection('left');
          break;
        case 'ArrowRight':
          event.preventDefault();
          if (event.shiftKey) map.rotateBy(CAMERA_STEP.rotateDeg);
          else map.panDirection('right');
          break;
        case '+':
        case '=':
          event.preventDefault();
          map.zoomBy(CAMERA_STEP.zoom);
          break;
        case '-':
        case '_':
          event.preventDefault();
          map.zoomBy(-CAMERA_STEP.zoom);
          break;
        default:
          break;
      }
    },
    [controller],
  );

  // ━━━━━━━━━━━━━━━━━━━━━━━━ Handler UI ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━

  const handleStartNewGame = useCallback(
    (values: NewGameValues): void => {
      setStarting(true);
      const normalized = normalizeNewGameOptions({
        mode: values.mode,
        difficulty: values.difficulty as Difficulty,
        company: values.company,
        seed: values.seed,
        sandbox: values.sandbox,
      });
      void controller
        .startNewGame(normalized)
        .then(() => {
          mapRef.current?.resetDerivedCache();
        })
        .finally(() => setStarting(false));
    },
    [controller],
  );

  const handleLoadFromSlot = useCallback(
    async (slot: string): Promise<{ ok: boolean; corrupt: boolean; message: string }> => {
      const result = await controller.continueFromSlot(slot as SaveSlot);
      if (result.ok) {
        // Cache identitas layer jaringan/detail dibuang agar GeoJSON rel ganda & blok 350 m
        // langsung dirender ulang dari state hasil load.
        mapRef.current?.resetDerivedCache();
        return { ok: true, corrupt: false, message: '' };
      }
      return { ok: false, corrupt: result.record !== null, message: result.message };
    },
    [controller],
  );

  const handleUpdateSettings = useCallback(
    (patch: Partial<AppSettings>): void => {
      void controller.updateSettings(patch);
    },
    [controller],
  );

  const handleUpdateSandbox = useCallback(
    (patch: Partial<SandboxOptions>): void => {
      void controller.updateSandboxOptions(patch);
    },
    [controller],
  );

  const handleSetProjectPace = useCallback(
    (pace: ProjectPace, rescaleActive: boolean): void => {
      void controller.setProjectPace(pace, rescaleActive);
    },
    [controller],
  );

  const handleSetTrainTimeScale = useCallback(
    (scale: 'realistic' | 'medium' | 'fast'): void => {
      void controller.setTrainTimeScale(scale);
    },
    [controller],
  );

  const handleRecover = useCallback((): void => {
    void controller.recoverLatestAutosave().then((recovered) => {
      if (recovered) mapRef.current?.resetDerivedCache();
    });
  }, [controller]);

  const handleDismissRecovery = useCallback((): void => {
    useGameStore.getState().setCrashRecovery(null);
    clearSessionActive();
  }, []);

  const handleClosePanel = useCallback((): void => {
    useGameStore.getState().closePanel();
  }, []);

  const handleExitToMenu = useCallback((): void => {
    controller.exitToMenu(true);
  }, [controller]);

  // ━━━━━━━━━━━━━━━━━━━━━━━━ Handler Tahap 2 ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━

  const handleSelectTool = useCallback((tool: 'none' | 'track' | 'station' | 'depot'): void => {
    useGameStore.getState().setBuildTool(tool);
  }, []);

  const handleUndoTrackPoint = useCallback((): void => {
    useGameStore.getState().undoTrackWaypoint();
  }, []);

  const handleClearTrackDraft = useCallback((): void => {
    useGameStore.getState().clearTrackDraft();
  }, []);

  const handleConfirmTrack = useCallback((): void => {
    const store = getStoreState();
    const waypoints = store.trackWaypoints;
    if (store.buildTool !== 'track' || waypoints.length < 2) return;
    const request: TrackChainRequest = {
      waypoints,
      tracks: store.buildTracks,
      structure: store.buildStructure,
      electrified: false,
      autoSplit: store.trackAutoSplit,
    };
    const plan = controller.previewTrackChain(request);
    if (!plan || !plan.valid) return;
    const payload: TrackChainRequest = { ...request, expectedCost: plan.totalCost };
    void controller.buildTrackChain(payload).then((result) => {
      if (!result.ok) {
        getStoreState().pushToast('error', result.error);
        // Perbarui cache pratinjau agar klik konfirmasi kedua memakai biaya terbaru.
        if (result.code === 'price-mismatch') {
          const refreshed = controller.previewTrackChain(request);
          if (refreshed) getStoreState().setTrackChainPlan(refreshed);
        }
        return;
      }
      const next = getStoreState();
      const count = plan.segments.length;
      next.clearTrackDraft();
      next.pushToast(
        'success',
        count > 1 ? `${STR.toastTrackQueued} (${String(count)} ${STR.constructionChainSegments})` : STR.toastTrackQueued,
      );
    });
  }, [controller]);
  confirmTrackRef.current = handleConfirmTrack;

  // Posisi popover konfirmasi mengikuti titik terakhir draft (draftWaypoints[last]).
  useEffect(() => {
    const map = mapRef.current;
    if (!mapReady || !map || buildTool !== 'track' || trackWaypoints.length < 2) {
      setConfirmPopoverPos(null);
      return undefined;
    }
    const last = trackWaypoints[trackWaypoints.length - 1];
    if (!last) {
      setConfirmPopoverPos(null);
      return undefined;
    }
    const mapInstance = map.getMap();
    const update = (): void => {
      try {
        const point = mapInstance.project([last.lng, last.lat]);
        const canvas = map.getMap().getCanvas();
        const width = canvas.clientWidth || canvas.width || 1;
        const height = canvas.clientHeight || canvas.height || 1;
        const pos = computeDraftAnchorPosition(
          { x: point.x, y: point.y },
          { width, height },
        );
        setConfirmPopoverPos(pos);
      } catch {
        setConfirmPopoverPos(null);
      }
    };
    update();
    mapInstance.on('move', update);
    mapInstance.on('zoom', update);
    mapInstance.on('rotate', update);
    mapInstance.on('pitch', update);
    mapInstance.on('resize', update);
    return () => {
      mapInstance.off('move', update);
      mapInstance.off('zoom', update);
      mapInstance.off('rotate', update);
      mapInstance.off('pitch', update);
      mapInstance.off('resize', update);
    };
  }, [mapReady, buildTool, trackWaypoints]);

  // Zoom ganda tetap aktif; konfirmasi hanya lewat tombol/Enter eksplisit.
  useEffect(() => {
    mapRef.current?.setDoubleClickZoom(true);
  }, [mapReady]);

  const handleTrackAutoSplit = useCallback((on: boolean): void => {
    useGameStore.getState().setTrackAutoSplit(on);
  }, []);

  const handleTrackAngleSnap = useCallback((on: boolean): void => {
    useGameStore.getState().setTrackAngleSnap(on);
  }, []);

  const handleToggleSignalingDetail = useCallback((show: boolean): void => {
    useGameStore.getState().setShowSignalingDetail(show);
  }, []);

  const handleSpawnProbe = useCallback(
    (segmentId: string, propulsion: 'electric' | 'diesel'): void => {
      void controller.spawnProbeTrain({
        segmentId,
        direction: 'fwd',
        propulsion,
        name: propulsion === 'diesel' ? 'KAJJ Uji' : 'KRL Uji',
      });
    },
    [controller],
  );

  const handleClearProbes = useCallback((): void => {
    void controller.clearProbeTrains();
  }, [controller]);

  const handleTogglePpka = useCallback((): void => {
    useGameStore.getState().togglePpkaOpen();
  }, []);

  const handleFocusCoord = useCallback((coord: Coord): void => {
    mapRef.current?.focusCoord(coord);
  }, []);

  /** Fokus peta ke titik tengah segmen rel yang sedang diinspeksi. */
  const handleFocusSegment = useCallback((segmentId: string): void => {
    const segment = getStoreState().snapshot?.state.segments.find((candidate) => candidate.id === segmentId);
    if (!segment) return;
    mapRef.current?.focusCoord({
      lng: (segment.from.lng + segment.to.lng) / 2,
      lat: (segment.from.lat + segment.to.lat) / 2,
    });
  }, []);

  /** Buka panel PPKA pada tab Koridor dengan segmen ini terpilih. */
  const handleOpenPpkaAtSegment = useCallback((segmentId: string): void => {
    useGameStore.getState().openPpkaAtSegment(segmentId);
  }, []);

  /** Fokus peta ke koordinat depo. */
  const handleFocusDepot = useCallback((depotId: string): void => {
    const depot = getStoreState().snapshot?.state.depots.find((candidate) => candidate.id === depotId);
    if (!depot) return;
    mapRef.current?.focusCoord(depot.coord);
  }, []);

  /** Buka panel PPKA pada tab Depo dengan depo ini terpilih. */
  const handleOpenPpkaAtDepot = useCallback((depotId: string): void => {
    useGameStore.getState().openPpkaAtDepot(depotId);
  }, []);

  /** Buka Panel Armada (F) dari Panel Info Depo. */
  const handleOpenFleetPanel = useCallback((): void => {
    const store = getStoreState();
    if (!store.fleetOpen) store.toggleFleetOpen();
  }, []);

  const handleSetSignalPriority = useCallback(
    (priorityOrder: ReadonlyArray<TrainClass>): void => {
      void controller.setSignalPriority(priorityOrder);
    },
    [controller],
  );

  const handleSetCrossingPolicy = useCallback(
    (policy: CrossingPolicy): void => {
      void controller.setCrossingPolicy(policy);
    },
    [controller],
  );

  const handleSetMinHeadway = useCallback(
    (minHeadwaySec: number): void => {
      void controller.setMinHeadway(minHeadwaySec);
    },
    [controller],
  );

  const handlePpkaSpawnProbe = useCallback(
    (segmentId: string, direction: 'fwd' | 'bwd', propulsion: 'electric' | 'diesel'): void => {
      void controller.spawnProbeTrain({
        segmentId,
        direction,
        propulsion,
        name: propulsion === 'diesel' ? 'KAJJ Uji' : 'KRL Uji',
      });
    },
    [controller],
  );

  const handleRemoveProbe = useCallback(
    (probeId: string): void => {
      void controller.removeProbeTrain(probeId);
    },
    [controller],
  );

  const handleTriggerTestPowerOut = useCallback(
    (segmentId: string): void => {
      void controller.triggerTestPowerOut(segmentId);
    },
    [controller],
  );

  const handleClearTestPowerOut = useCallback(
    (segmentId?: string): void => {
      void controller.clearTestPowerOut(segmentId);
    },
    [controller],
  );

  const handleTriggerTestSignalDegraded = useCallback(
    (segmentId: string): void => {
      void controller.triggerTestSignalDegraded(segmentId);
    },
    [controller],
  );

  const handleClearTestSignalDegraded = useCallback((): void => {
    void controller.clearTestSignalDegraded();
  }, [controller]);

  const handleSetStationPolicy = useCallback(
    (stationId: string, policy: StationPlatformPolicy): void => {
      void controller.setStationPolicy(stationId, policy);
    },
    [controller],
  );

  const handleCancelProject = useCallback(
    (projectId: string): void => {
      void controller.cancelProject(projectId).then((result) => {
        if (result.ok) getStoreState().pushToast('success', STR.toastProjectCancelled);
      });
    },
    [controller],
  );

  const handleUpgradeTrack = useCallback(
    (segmentId: string, closeTrack: boolean, expectedCost: number): void => {
      void controller.upgradeTrack(segmentId, closeTrack, expectedCost).then((result) => {
        if (result.ok) getStoreState().pushToast('success', STR.toastUpgradeQueued);
      });
    },
    [controller],
  );

  const handleUpgradeTrackCorridor = useCallback(
    (segmentId: string, closeTrack: boolean, expectedCost: number): void => {
      void controller.upgradeTrackCorridor(segmentId, closeTrack, expectedCost).then((result) => {
        if (result.ok) getStoreState().pushToast('success', STR.toastUpgradeQueued);
      });
    },
    [controller],
  );

  const handleDemolishTrack = useCallback(
    (segmentId: string): void => {
      void controller.demolishTrack(segmentId).then((result) => {
        if (!result.ok) return;
        const store = getStoreState();
        if (store.selectedEntity?.kind === 'segment' && store.selectedEntity.id === segmentId) {
          store.setSelectedEntity(null);
        }
        store.pushToast('success', STR.toastDemolished);
      });
    },
    [controller],
  );

  const handleUpgradeStation = useCallback(
    (stationId: string, upgradeId: StationUpgradeId, expectedCost: number, targetTracks?: number): void => {
      void controller.upgradeStation(stationId, upgradeId, expectedCost, targetTracks).then((result) => {
        if (result.ok) getStoreState().pushToast('success', STR.toastUpgradeQueued);
      });
    },
    [controller],
  );

  const handleRenovateStation = useCallback(
    (stationId: string, expectedCost: number): void => {
      void controller.renovateStation(stationId, expectedCost).then((result) => {
        if (result.ok) getStoreState().pushToast('success', STR.toastRenovateQueued);
      });
    },
    [controller],
  );

  const handleSellStation = useCallback(
    (stationId: string): void => {
      void controller.sellStation(stationId).then((result) => {
        if (!result.ok) return;
        const store = getStoreState();
        if (store.selectedEntity?.kind === 'station' && store.selectedEntity.id === stationId) {
          store.setSelectedEntity(null);
        }
        store.pushToast('success', STR.toastStationSold);
      });
    },
    [controller],
  );

  const handleSetPolicy = useCallback(
    (stationId: string, policy: StationPlatformPolicy): void => {
      void controller.setStationPolicy(stationId, policy).then((result) => {
        if (result.ok) getStoreState().pushToast('success', STR.toastPolicySaved);
      });
    },
    [controller],
  );

  const handleRenameStation = useCallback(
    (stationId: string, name: string): void => {
      void controller.renameStation(stationId, name).then((result) => {
        if (result.ok) getStoreState().pushToast('success', STR.toastStationRenamed);
      });
    },
    [controller],
  );

  const handleUpgradeDepot = useCallback(
    (depotId: string, expectedCost: number, targetTracks?: number): void => {
      void controller.upgradeDepot(depotId, expectedCost, targetTracks).then((result) => {
        if (result.ok) getStoreState().pushToast('success', STR.toastUpgradeQueued);
      });
    },
    [controller],
  );

  const handleSellDepot = useCallback(
    (depotId: string): void => {
      void controller.sellDepot(depotId).then((result) => {
        if (!result.ok) return;
        const store = getStoreState();
        if (store.selectedEntity?.kind === 'depot' && store.selectedEntity.id === depotId) {
          store.setSelectedEntity(null);
        }
        store.pushToast('success', STR.toastDepotSold);
      });
    },
    [controller],
  );

  const handleToggleConstruction = useCallback((): void => {
    useGameStore.getState().toggleConstructionOpen();
  }, []);

  const handleToggleStationMgmt = useCallback((): void => {
    useGameStore.getState().toggleStationMgmtOpen();
  }, []);

  const handleToggleFleet = useCallback((): void => {
    useGameStore.getState().toggleFleetOpen();
  }, []);

  // ━━━━━━━━━━━━━━━━━━━━━━━━ Handler Tahap 4A (armada) ━━━━━━━━━━━━━━━━━━━━━━━━━━━

  const handleFleetBuy = useCallback(
    (
      modelId: FleetModelId,
      depotId: string,
      options: {
        readonly formationCars?: number;
        readonly count?: number;
        readonly expectedCost: number;
      },
    ): void => {
      void controller.buyFleetUnit(modelId, depotId, options).then((result) => {
        if (result.ok) getStoreState().pushToast('success', STR.toastFleetBought);
      });
    },
    [controller],
  );

  const handleFleetSell = useCallback(
    (unitId: string): void => {
      void controller.sellFleetUnit(unitId).then((result) => {
        if (result.ok) getStoreState().pushToast('success', STR.toastFleetSold);
      });
    },
    [controller],
  );

  const handleFleetAssignDepot = useCallback(
    (unitId: string, depotId: string): void => {
      void controller.assignFleetDepot(unitId, depotId).then((result) => {
        if (result.ok) getStoreState().pushToast('success', STR.toastFleetDepotMoved);
      });
    },
    [controller],
  );

  const handleFleetCoupleCoaches = useCallback(
    (locomotiveId: string, coachIds: ReadonlyArray<string>): void => {
      void controller.coupleCoaches(locomotiveId, coachIds).then((result) => {
        if (result.ok) getStoreState().pushToast('success', STR.toastFleetCoaches);
      });
    },
    [controller],
  );

  const handleFleetDecoupleCoaches = useCallback(
    (locomotiveId: string, coachIds?: ReadonlyArray<string>): void => {
      void controller.decoupleCoaches(locomotiveId, coachIds).then((result) => {
        if (result.ok) getStoreState().pushToast('success', STR.toastFleetCoaches);
      });
    },
    [controller],
  );

  const handleFleetMaintenance = useCallback(
    (unitId: string, expectedCost: number): void => {
      void controller.sendFleetToMaintenance(unitId, expectedCost).then((result) => {
        if (result.ok) getStoreState().pushToast('success', STR.toastFleetMaintenanceQueued);
      });
    },
    [controller],
  );

  const handleFleetCoupleKirow = useCallback(
    (unitId: string): void => {
      void controller.coupleKirowLocomotive(unitId).then((result) => {
        if (result.ok) getStoreState().pushToast('success', STR.toastFleetKirowCoupled);
      });
    },
    [controller],
  );

  const handleFleetDecoupleKirow = useCallback(
    (unitId: string): void => {
      void controller.decoupleKirowLocomotive(unitId).then((result) => {
        if (result.ok) getStoreState().pushToast('success', STR.toastFleetKirowDecoupled);
      });
    },
    [controller],
  );

  // ━━━━━━━━━━━━━━━━━━━━━━━━ Handler Tahap 4B2 (layanan KRL & KAJJ) ━━━━━━━━━━━━━━━

  const servicePreview = useMemo<ServicePreviewInfo | null>(() => {
    if (!snapshot) return null;
    const state = snapshot.state;
    const stationName = (id: string): string => state.stations.find((st) => st.id === id)?.name ?? id;
    const kajjStops = serviceDraft.kajj.stopStationIds;
    const usesKajj = kajjStops.length >= 2 && serviceDraft.kajj.coachIds.length > 0;
    if (usesKajj) {
      const route = findMultiStopRoute(state, kajjStops, { stopMode: 'manual' });
      const stops = route.passedStations.map((p) => ({
        stationId: p.stationId,
        name: stationName(p.stationId),
        isStop: p.isStop,
      }));
      const pick = selectIdleLocomotiveForKajj(
        state,
        serviceDraft.kajj.coachIds,
        serviceDraft.kajj.coachDepotId,
      );
      const depotName = pick.loco
        ? (state.depots.find((d) => d.id === pick.loco?.depotId)?.name ?? pick.loco.depotId)
        : '';
      return {
        stops,
        hasNonElectrified: route.hasNonElectrifiedSegments,
        error: route.ok ? null : route.error,
        autoLocoLabel: pick.loco ? `${pick.loco.fleetNumber} (${depotName})` : null,
        waitingLoco: pick.loco === null,
        kind: 'kajj',
      };
    }
    const { startStationId, endStationId } = serviceDraft.krl;
    if (startStationId && endStationId && startStationId !== endStationId) {
      const route = findMultiStopRoute(state, [startStationId, endStationId], {
        stopMode: 'all_passed',
        requireElectrified: true,
      });
      const stops = route.passedStations.map((p) => ({
        stationId: p.stationId,
        name: stationName(p.stationId),
        isStop: true,
      }));
      return {
        stops,
        hasNonElectrified: route.hasNonElectrifiedSegments,
        error: route.ok ? null : route.error,
        autoLocoLabel: null,
        waitingLoco: false,
        kind: 'krl',
      };
    }
    return null;
  }, [snapshot, serviceDraft]);

  const handleServiceDraftChange = useCallback((next: ServiceDraftState): void => {
    setServiceDraft(next);
  }, []);

  const handleStartStationPick = useCallback((kind: 'krl' | 'kajj'): void => {
    setFleetInitialTab('schedule');
    setStationPickKind(kind);
  }, []);

  const handleStationPick = useCallback(
    (stationId: string): void => {
      setServiceDraft((prev) => {
        if (stationPickKind === 'krl') {
          const krl: ServiceDraftKrl = prev.krl;
          if (!krl.startStationId || krl.endStationId) {
            return { ...prev, krl: { ...krl, startStationId: stationId, endStationId: '' } };
          }
          return { ...prev, krl: { ...krl, endStationId: stationId } };
        }
        const stops = prev.kajj.stopStationIds;
        if (stops[stops.length - 1] === stationId) return prev;
        const kajj: ServiceDraftKajj = { ...prev.kajj, stopStationIds: [...stops, stationId] };
        return { ...prev, kajj };
      });
    },
    [stationPickKind],
  );

  useEffect(() => {
    stationPickHandlerRef.current = handleStationPick;
  }, [handleStationPick]);

  const handleCreateKrlLine = useCallback(
    (draft: ServiceDraftKrl): void => {
      void controller
        .createKrlLine({
          depotId: draft.depotId,
          startStationId: draft.startStationId,
          endStationId: draft.endStationId,
          krlUnitIds: draft.unitIds,
        })
        .then((result) => {
          if (result.ok) getStoreState().pushToast('success', STR.toastServiceStarted);
        });
    },
    [controller],
  );

  const handleCreateKajj = useCallback(
    (draft: ServiceDraftKajj): void => {
      void controller
        .createAndDispatchKajj({
          ...(draft.coachSetId ? { coachSetId: draft.coachSetId } : {}),
          coachIds: draft.coachIds,
          stopStationIds: draft.stopStationIds,
          coachDepotId: draft.coachDepotId,
          ...(draft.name.trim() ? { name: draft.name.trim() } : {}),
        })
        .then((result) => {
          if (result.ok) {
            getStoreState().pushToast('success', STR.toastServiceStarted);
            setServiceDraft((prev) => ({ ...prev, kajj: { ...prev.kajj, stopStationIds: [], name: '' } }));
          }
        });
    },
    [controller],
  );

  const handleCoupleCoachSet = useCallback(
    (coachSetId: string): void => {
      void controller.coupleCoachSet(coachSetId).then((result) => {
        if (result.ok) getStoreState().pushToast('success', STR.toastShuntingStarted);
      });
    },
    [controller],
  );

  const handleCancelShunting = useCallback(
    (taskId: string): void => {
      void controller.cancelShunting(taskId);
    },
    [controller],
  );

  const handleSplitCoachSet = useCallback(
    (coachSetId: string, splitAt: number): void => {
      void controller.splitCoachSet(coachSetId, splitAt);
    },
    [controller],
  );

  const handleMergeCoachSets = useCallback(
    (sourceSetId: string, targetSetId: string): void => {
      void controller.mergeCoachSets(sourceSetId, targetSetId);
    },
    [controller],
  );

  const handleRecallService = useCallback(
    (runId: string): void => {
      void controller.recallService(runId).then((result) => {
        if (result.ok) getStoreState().pushToast('success', STR.toastServiceRecalled);
      });
    },
    [controller],
  );

  const handleDeleteService = useCallback(
    (lineId: string): void => {
      void controller.deleteService(lineId).then((result) => {
        if (result.ok) getStoreState().pushToast('success', STR.toastServiceDeleted);
      });
    },
    [controller],
  );

  const handleUpdateServiceName = useCallback(
    (lineId: string, name: string): void => {
      void controller.updateServiceName(lineId, name);
    },
    [controller],
  );

  const handleFocusService = useCallback(
    (runId: string): void => {
      if (!snapshot) return;
      const run = snapshot.state.services.activeRuns[runId];
      if (!run) return;
      const stop = run.nextStopStationId
        ? snapshot.state.stations.find((st) => st.id === run.nextStopStationId)
        : null;
      const depot = snapshot.state.depots.find((d) => d.id === run.coachDepotId);
      const coord = stop?.coord ?? depot?.coord;
      if (coord) mapRef.current?.focusCoord({ lng: coord.lng, lat: coord.lat });
    },
    [snapshot],
  );

  // ━━━━━━━━━━━━━━━━━━━━━━━━ Handler Tahap 3A ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━

  const handleToggleElectrification = useCallback((): void => {
    useGameStore.getState().toggleElectrificationOpen();
  }, []);

  const handleBuildLaa = useCallback(
    (segmentId: string, expectedCost: number, autoPlaceGardu = true): void => {
      void controller.buildLaa(segmentId, expectedCost, autoPlaceGardu).then((result) => {
        if (result.ok) getStoreState().pushToast('success', STR.toastLaaQueued);
      });
    },
    [controller],
  );

  const handleRemoveLaa = useCallback(
    (segmentId: string): void => {
      void controller.removeLaa(segmentId).then((result) => {
        if (result.ok) getStoreState().pushToast('success', STR.toastLaaRemoved);
      });
    },
    [controller],
  );

  const handleBuildGardu = useCallback(
    (
      coord: Coord,
      placement: {
        readonly nodeId?: string | null;
        readonly segmentId?: string | null;
        readonly alongM?: number;
      },
      expectedCost: number,
    ): void => {
      void controller.buildGardu(coord, placement, expectedCost).then((result) => {
        if (result.ok) getStoreState().pushToast('success', STR.toastGarduQueued);
      });
    },
    [controller],
  );

  const handleDemolishGardu = useCallback(
    (garduId: string): void => {
      void controller.demolishGardu(garduId).then((result) => {
        if (!result.ok) return;
        const store = getStoreState();
        if (store.selectedEntity?.kind === 'gardu' && store.selectedEntity.id === garduId) {
          store.setSelectedEntity(null);
        }
        store.pushToast('success', STR.toastGarduDemolished);
      });
    },
    [controller],
  );

  const handleBuildSensor = useCallback(
    (segmentId: string, kind: SpatialSensorKind, expectedCost: number): void => {
      void controller.buildSensor(segmentId, kind, expectedCost).then((result) => {
        if (result.ok) getStoreState().pushToast('success', STR.toastSensorQueued);
      });
    },
    [controller],
  );

  const handleRemoveSensor = useCallback(
    (sensorId: string): void => {
      void controller.removeSensor(sensorId).then((result) => {
        if (!result.ok) return;
        const store = getStoreState();
        if (store.selectedEntity?.kind === 'sensor' && store.selectedEntity.id === sensorId) {
          store.setSelectedEntity(null);
        }
        store.pushToast('success', STR.toastSensorRemoved);
      });
    },
    [controller],
  );

  const handleRepairPowerOut = useCallback(
    (faultId: string): void => {
      void controller.repairPowerOut(faultId).then((result) => {
        if (result.ok) getStoreState().pushToast('success', STR.toastPowerOutRepaired);
      });
    },
    [controller],
  );

  const attributionLines = useMemo(() => attributionLinesFor(region), [region]);
  const inGame = screen === 'game';
  const isSandboxMode = snapshot?.state.meta.mode === 'Sandbox';

  const pauseFooter = (
    <>
      <Button variant="primary" onClick={() => useGameStore.getState().setPanel('none')}>
        {STR.hudResumeGame}
      </Button>
      <Button onClick={() => useGameStore.getState().setPanel('saveload')}>{STR.hudSaveLoad}</Button>
      <Button onClick={() => useGameStore.getState().setPanel('settings')}>{STR.hudSettings}</Button>
      <Button variant="danger" onClick={() => useGameStore.getState().setPanel('confirm-exit')}>
        {STR.hudExitToMenu}
      </Button>
    </>
  );

  return (
    <div className="nt-app">
      {screen === 'main-menu' ? (
        <MainMenu
          version={GAME_VERSION}
          dataStatus={region?.meta.dataStatus ?? 'placeholder-until-build'}
          attributionLines={attributionLines}
          crashRecovery={crashRecovery}
          onNewGame={() => useGameStore.getState().setScreen('new-game')}
          onLoadGame={() => {
            void controller.reloadSaves();
            useGameStore.getState().openPanel('saveload');
          }}
          onSettings={() => useGameStore.getState().openPanel('settings')}
          onCredits={() => useGameStore.getState().openPanel('credits')}
          onRecoverAutosave={handleRecover}
          onDismissRecovery={handleDismissRecovery}
        />
      ) : null}

      {screen === 'new-game' ? (
        <NewGame
          defaultSandbox={DEFAULT_SANDBOX_OPTIONS}
          starting={starting}
          onStart={handleStartNewGame}
          onBack={() => useGameStore.getState().setScreen('main-menu')}
        />
      ) : null}

      {screen === 'game' && region && baseMap ? (
        <div
          className="nt-map-view"
          data-testid="map-view"
          onPointerMove={(event) => {
            if (!getStoreState().trackChainPlan) {
              if (cursorPos !== null) setCursorPos(null);
              return;
            }
            const rect = event.currentTarget.getBoundingClientRect();
            // Jepit tooltip agar tidak terpotong panel kanan (lebar panel + margin) & tepi bawah.
            const rawX = event.clientX - rect.left + 18;
            const rawY = event.clientY - rect.top + 18;
            const safeRight = rect.width - 262 - 24 - 300;
            const safeBottom = rect.height - 200;
            setCursorPos({
              x: Math.max(8, Math.min(rawX, Math.max(8, safeRight))),
              y: Math.max(8, Math.min(rawY, Math.max(8, safeBottom))),
            });
          }}
          onPointerLeave={() => {
            setCursorPos(null);
            getStoreState().setTrackHover(null);
          }}
          onMouseLeave={() => {
            setCursorPos(null);
            getStoreState().setTrackHover(null);
          }}
        >
          <ErrorBoundary
            label="Peta"
            onReset={() => {
              setMapReady(false);
            }}
          >
            <div ref={mapContainerRef} className="nt-map-canvas" data-testid="map-canvas" />
          </ErrorBoundary>
          {snapshot ? (
            <ErrorBoundary label="HUD">
              <MapHud
                snapshot={snapshot}
                region={region}
                camera={camera}
                selection={selection}
                settings={settings}
                debugMode={debugMode}
                spikeEnabled={spikeEnabled}
                debugStats={debugStats}
                constructionOpen={constructionOpen}
                stationMgmtOpen={stationMgmtOpen}
                electrificationOpen={electrificationOpen}
                ppkaOpen={ppkaOpen}
                onTogglePpka={handleTogglePpka}
                fleetOpen={fleetOpen}
                onToggleFleet={handleToggleFleet}
                showSignalingDetail={showSignalingDetail}
                onToggleSignalingDetail={handleToggleSignalingDetail}
                onToggleConstruction={handleToggleConstruction}
                onToggleStationMgmt={handleToggleStationMgmt}
                onToggleElectrification={handleToggleElectrification}
                inspectorActive={
                  (selectedEntity?.kind === 'segment' && inspectorData !== null) ||
                  (selectedEntity?.kind === 'depot' && depotInspectorData !== null)
                }
                contextPanel={
                  <ErrorBoundary label="Panel Konteks">
                    {selectedEntity?.kind === 'segment' && inspectorData ? (
                      <TrackInspectorPanel
                        state={snapshot.state}
                        data={inspectorData}
                        onClose={() => useGameStore.getState().setSelectedEntity(null)}
                        onFocus={handleFocusSegment}
                        onOpenPpka={handleOpenPpkaAtSegment}
                        onUpgradeTrack={handleUpgradeTrack}
                        onUpgradeTrackCorridor={handleUpgradeTrackCorridor}
                        onDemolishTrack={handleDemolishTrack}
                        onBuildLaa={handleBuildLaa}
                        onRemoveLaa={handleRemoveLaa}
                        onBuildSensor={handleBuildSensor}
                        onRemoveSensor={handleRemoveSensor}
                        onBuildGardu={handleBuildGardu}
                        onSpawnProbe={handleSpawnProbe}
                        onClearProbes={handleClearProbes}
                        onTriggerPowerOut={handleTriggerTestPowerOut}
                        onClearPowerOut={handleClearTestPowerOut}
                        debugMode={debugMode}
                      />
                    ) : selectedEntity?.kind === 'depot' && depotInspectorData ? (
                      <DepotInspectorPanel
                        state={snapshot.state}
                        data={depotInspectorData}
                        onClose={() => useGameStore.getState().setSelectedEntity(null)}
                        onFocus={handleFocusDepot}
                        onOpenPpka={handleOpenPpkaAtDepot}
                        onOpenFleet={handleOpenFleetPanel}
                        onUpgradeDepot={handleUpgradeDepot}
                        onSellDepot={handleSellDepot}
                      />
                    ) : (
                      <ContextPanel
                        state={snapshot.state}
                        derived={snapshot.derived}
                        selectedEntity={selectedEntity}
                        onCloseSelection={() => useGameStore.getState().setSelectedEntity(null)}
                        onUpgradeTrack={handleUpgradeTrack}
                        onDemolishTrack={handleDemolishTrack}
                        onUpgradeDepot={handleUpgradeDepot}
                        onBuildLaa={handleBuildLaa}
                        onRemoveLaa={handleRemoveLaa}
                        onBuildGardu={handleBuildGardu}
                        onDemolishGardu={handleDemolishGardu}
                        onBuildSensor={handleBuildSensor}
                        onRemoveSensor={handleRemoveSensor}
                        onSpawnProbe={handleSpawnProbe}
                        onClearProbes={handleClearProbes}
                        debugMode={debugMode}
                      />
  
                    )}
                  </ErrorBoundary>
                }
                onTogglePause={() => void controller.togglePaused()}
                onSpeed={(speed) => void controller.setSpeed(speed)}
                onOpenPanel={(target) => useGameStore.getState().openPanel(target)}
                onResetCamera={() => mapRef.current?.resetView()}
                onZoom={(delta) => mapRef.current?.zoomBy(delta)}
                onRotate={(deg) => mapRef.current?.rotateBy(deg)}
                onTilt={(deg) => mapRef.current?.tiltBy(deg)}
                onToggleSpike={() => useGameStore.getState().setSpikeEnabled(!spikeEnabled)}
                trainInfoCard={
                  trainInfo ? (
                    <section className="nt-train-info-card" data-testid="train-info-card" onWheel={(event) => event.stopPropagation()} onTouchMove={(event) => event.stopPropagation()}>
                      <header className="nt-side-panel__header">
                        <h2 className="nt-side-panel__title" data-testid="train-info-title">
                          {trainInfo.label}
                        </h2>
                        <button
                          type="button"
                          className="nt-side-panel__close"
                          aria-label={STR.trainInfoClose}
                          onClick={() => {
                            setTrainInfo(null);
                            useGameStore.getState().setFollowTrainId(null);
                          }}
                          data-testid="train-info-close"
                        >
                          ×
                        </button>
                      </header>
                      <div className="nt-side-panel__section">
                        {/* 4B3-FIX6: judul header sudah memuat nama kereta — hanya tampilkan arti
                            nomor armada bila berbeda dari label (mis. "KA 1 Uji Coba" tidak dobel). */}
                        {fleetNumberDescription(trainInfo.label) !== trainInfo.label ? (
                          <p className="nt-field__hint" data-testid="train-info-number-meaning">
                            {fleetNumberDescription(trainInfo.label)}
                          </p>
                        ) : null}
                        <p className="nt-entity-card__meta">
                          {STR.trainInfoModel}: {trainInfo.modelName}
                        </p>
                        <p className="nt-entity-card__meta">
                          {STR.trainInfoCategory}:{' '}
                          {trainInfo.category === 'diesel'
                            ? STR.trainCategoryDiesel
                            : trainInfo.category === 'krl'
                              ? STR.trainCategoryKrl
                              : trainInfo.category === 'coach'
                                ? STR.fleetCategoryCoach
                                : STR.trainCategorySupport}
                        </p>
                        <p className="nt-entity-card__meta">
                          {STR.trainInfoCars}: {String(trainInfo.carCount)}
                        </p>
                        <p className="nt-entity-card__meta">
                          {STR.trainInfoSource}:{' '}
                          {trainInfo.source === 'depot_parked'
                            ? STR.trainInfoSourceDepot
                            : trainInfo.source === 'probe'
                              ? STR.trainInfoSourceProbe
                              : STR.trainInfoSourceOther}
                        </p>
                        {trainInfo.serviceRunId ? (
                          <>
                            {trainInfo.serviceFleetLabel ? (
                              <p className="nt-entity-card__meta" data-testid="train-info-sarana">
                                {trainInfo.serviceFleetLabel}
                                {trainInfo.serviceCoachesLabel ? ` · ${trainInfo.serviceCoachesLabel}` : ''}
                              </p>
                            ) : null}
                            <p className="nt-entity-card__meta" data-testid="train-info-phase">
                              {servicePhaseLabel(trainInfo.servicePhase)}
                            </p>
                            <p className="nt-entity-card__meta" data-testid="train-info-speed">
                              {String(Math.round(trainInfo.serviceSpeedKmh ?? 0))}
                              {trainInfo.serviceLimitKmh != null
                                ? ` / ${String(Math.round(trainInfo.serviceLimitKmh))}`
                                : ''}{' '}
                              km/j
                              {trainInfo.serviceNextStopName
                                ? ` · → ${trainInfo.serviceNextStopName}`
                                : ''}
                            </p>
                            {trainInfo.serviceAspect ? (
                              <p className="nt-entity-card__meta" data-testid="train-info-signal">
                                Sinyal depan:{' '}
                                {trainInfo.serviceAspect === 'green'
                                  ? STR.svcAspectHijau
                                  : trainInfo.serviceAspect === 'yellow'
                                    ? STR.svcAspectKuning
                                    : STR.svcAspectMerah}
                              </p>
                            ) : null}
                            {trainInfo.serviceBlockReason &&
                            trainInfo.serviceBlockReason !== 'none' ? (
                              <p className="nt-field__hint" data-testid="train-info-block-reason">
                                {trainInfo.serviceBlockReason === 'red_signal'
                                  ? STR.svcBlockRedSignal
                                  : trainInfo.serviceBlockReason === 'yellow_caution'
                                    ? STR.svcBlockYellow
                                    : trainInfo.serviceBlockReason === 'single_track_wait'
                                      ? STR.svcBlockSingle
                                      : trainInfo.serviceBlockReason === 'station_approach'
                                        ? STR.svcBlockStation
                                        : trainInfo.serviceBlockReason === 'power_out'
                                          ? STR.svcBlockPower
                                          : trainInfo.serviceBlockReason === 'signal_degraded'
                                            ? STR.svcBlockDegraded
                                            : ''}
                              </p>
                            ) : null}
                          </>
                        ) : null}
                        <div className="nt-entity-card__actions">
                          <Button
                            variant="primary"
                            data-testid="train-info-focus"
                            onClick={() => {
                              mapRef.current?.focusCoord({ lng: trainInfo.lng, lat: trainInfo.lat });
                            }}
                          >
                            {STR.trainInfoFocus}
                          </Button>
                          {trainInfo.source === 'depot_parked' ? (
                            <Button
                              variant="secondary"
                              data-testid="train-info-open-fleet"
                              onClick={() => {
                                const st = useGameStore.getState();
                                if (!st.fleetOpen) st.toggleFleetOpen();
                              }}
                            >
                              {STR.trainInfoOpenFleet}
                            </Button>
                          ) : null}
                          <Button
                            variant="secondary"
                            data-testid="train-info-copy-diag"
                            onClick={() => {
                              const run = trainInfo.serviceRunId
                                ? snapshot?.state.services.activeRuns[trainInfo.serviceRunId]
                                : undefined;
                              const shunt = run
                                ? Object.values(snapshot?.state.shuntingTasks ?? {}).find(
                                    (t) => t.serviceRunId === run.id,
                                  )
                                : undefined;
                              const loco = run?.locomotiveId
                                ? snapshot?.state.fleet.units[run.locomotiveId]
                                : undefined;
                              const coachSet = run?.coachSetId
                                ? snapshot?.state.fleet.coachSets?.[run.coachSetId]
                                : undefined;
                              const redSignalsCount = snapshot
                                ? snapshot.signaling.signals.filter((s) => s.aspect === 'red').length
                                : 0;
                              const payload = {
                                phase: run?.phase ?? trainInfo.servicePhase ?? null,
                                blockingReason: run?.blockingReason ?? trainInfo.serviceBlockReason ?? null,
                                aheadSignalId: run?.aheadSignalId ?? null,
                                aheadSignalAspect: run?.aheadSignalAspect ?? trainInfo.serviceAspect ?? null,
                                locoTrackIndex: shunt?.locoTrackIndex ?? loco?.depotTrackIndex ?? null,
                                coachTrackIndex: shunt?.coachTrackIndex ?? coachSet?.depotTrackIndex ?? null,
                                routeSegIds: run ? run.pathSegments.map((s) => s.segmentId) : [],
                                blocksCount: snapshot?.signaling.blocks.length ?? 0,
                                redSignalsCount,
                                gapM: run ? Math.round((run.pathLengthM - run.pathArcM) * 10) / 10 : null,
                              };
                              void navigator.clipboard?.writeText(JSON.stringify(payload));
                            }}
                          >
                            Salin Diagnostik
                          </Button>
                          <Button
                            variant={followTrainId === trainInfo.consistId ? 'primary' : 'secondary'}
                            data-testid="train-info-follow"
                            onClick={() => {
                              useGameStore
                                .getState()
                                .setFollowTrainId(
                                  followTrainId === trainInfo.consistId ? null : trainInfo.consistId,
                                );
                            }}
                          >
                            {followTrainId === trainInfo.consistId ? 'Mengikuti (Lepas)' : 'Ikuti Kamera'}
                          </Button>
                        </div>
                      </div>
                    </section>
                  ) : null
                }
              />
            </ErrorBoundary>
          ) : null}

          {trackChainPlan && cursorPos ? (
            <div
              className="nt-track-tooltip"
              style={{ left: `${String(cursorPos.x)}px`, top: `${String(cursorPos.y)}px` }}
              data-testid="track-tooltip"
            >
              <div>
                <strong>{STR.constructionPreviewTitle}</strong>
              </div>
              <div>
                {STR.constructionPreviewLength}: {formatNumber(trackChainPlan.lengthM, 0)} m ·{' '}
                {trackChainPlan.tracks === 2 ? STR.contextDouble : STR.contextSingle}
                {trackChainPlan.autoSplitCount > 0
                  ? ` (${STR.constructionAutoSplitShort}: ${String(trackChainPlan.segments.length)} ${STR.constructionChainSegments})`
                  : trackChainPlan.segments.length > 1
                    ? ` · ${String(trackChainPlan.segments.length)} ${STR.constructionChainSegments}`
                    : ''}
              </div>
              <div>
                {STR.constructionPreviewCost}: {formatRupiah(trackChainPlan.totalCost)} ·{' '}
                {STR.constructionPreviewTime}:{' '}
                {trackChainPlan.totalTicks === 0
                  ? STR.constructionInstant
                  : `${formatNumber(trackChainPlan.totalDays, 1)} ${STR.constructionDaysUnit}`}
              </div>
              {trackChainPlan.curveRadiusM !== null || trackChainPlan.speedLimitKmh !== 120 ? (
                <div>
                  {STR.constructionPreviewCurve}:{' '}
                  {trackChainPlan.curveRadiusM === null ? '-' : `${formatNumber(trackChainPlan.curveRadiusM, 0)} m`} ·{' '}
                  {formatNumber(trackChainPlan.speedLimitKmh, 0)} km/jam
                </div>
              ) : null}
              {trackSnapHint ? <div className="nt-text--ok">{trackSnapHint}</div> : null}
              {trackChainPlan.valid ? (
                <div className="nt-text--ok">{STR.constructionPreviewValid}</div>
              ) : (
                <div className="nt-text--danger">
                  {trackChainPlan.issues[0]?.message ?? STR.constructionPreviewIssues}
                </div>
              )}
              <div className="nt-field__hint">{STR.constructionEstimateNote}</div>
            </div>
          ) : null}

          {shouldShowTrackConfirm(buildTool, trackWaypoints.length) && confirmPopoverPos ? (
            <div
              className="nt-track-confirm-popover"
              style={{ left: `${String(confirmPopoverPos.x)}px`, top: `${String(confirmPopoverPos.y)}px` }}
              data-testid="track-confirm-popover"
              onMouseEnter={() => getStoreState().setTrackHover(null)}
              onMouseDown={(event) => event.stopPropagation()}
              onClick={(event) => event.stopPropagation()}
              onPointerDown={(event) => event.stopPropagation()}
              onDoubleClick={(event) => event.stopPropagation()}
              onWheel={(event) => event.stopPropagation()}
            >
              <div className="nt-track-confirm-popover__summary">
                {trackChainPlan
                  ? `${String(trackChainPlan.segments.length)} ${STR.constructionChainSegments} · ${formatNumber(trackChainPlan.lengthM, 0)} m · ${formatRupiah(trackChainPlan.totalCost)}`
                  : STR.constructionPreviewNext}
              </div>
              {trackChainPlan && !trackChainPlan.valid ? (
                <div className="nt-track-confirm-popover__reason">
                  {trackChainPlan.issues[0]?.message ?? STR.constructionPreviewIssues}
                </div>
              ) : null}
                            <div className="nt-track-confirm-popover__buttons">
                <Button
                  variant="primary"
                  disabled={!trackChainPlan || !trackChainPlan.valid}
                  onClick={handleConfirmTrack}
                  data-testid="track-action-confirm"
                >
                  {STR.constructionConfirmTrack}
                </Button>
                <div className="nt-track-confirm-popover__buttons-row">
                  <Button variant="ghost" onClick={handleUndoTrackPoint} data-testid="track-action-undo">
                    {STR.constructionUndoPoint}
                  </Button>
                  <Button variant="ghost" onClick={handleClearTrackDraft} data-testid="track-action-cancel">
                    {STR.constructionClearDraft}
                  </Button>
                </div>
              </div>
            </div>
          ) : null}

          {snapshot && constructionOpen ? (
            <ErrorBoundary label="Menu Konstruksi">
              <ConstructionMenu
                state={snapshot.state}
                region={region}
                buildTool={buildTool}
                buildStructure={buildStructure}
                buildTracks={buildTracks}
                buildElectrified={buildElectrified}
                buildStationMode={buildStationMode}
                buildDepotKind={buildDepotKind}
                buildStationTracks={buildStationTracks}
                buildDepotTracks={buildDepotTracks}
                trackWaypoints={trackWaypoints}
                trackChainPlan={trackChainPlan}
                trackAutoSplit={trackAutoSplit}
                trackAngleSnap={trackAngleSnap}
                trackSnapHint={trackSnapHint}
                onSelectTool={handleSelectTool}
                onStructure={(structure) => useGameStore.getState().setBuildStructure(structure)}
                onTracks={(tracks) => useGameStore.getState().setBuildTracks(tracks)}
                onElectrified={(electrified) => useGameStore.getState().setBuildElectrified(electrified)}
                onStationMode={(mode) => useGameStore.getState().setBuildStationMode(mode)}
                onDepotKind={(kind) => useGameStore.getState().setBuildDepotKind(kind)}
                onStationTracks={(tracks) => useGameStore.getState().setBuildStationTracks(tracks)}
                onDepotTracks={(tracks) => useGameStore.getState().setBuildDepotTracks(tracks)}
                onUndoTrackPoint={handleUndoTrackPoint}
                onClearTrackDraft={handleClearTrackDraft}
                onConfirmTrack={handleConfirmTrack}
                onTrackAutoSplit={handleTrackAutoSplit}
                onTrackAngleSnap={handleTrackAngleSnap}
                onCancelProject={handleCancelProject}
                onUpgradeTrack={handleUpgradeTrack}
                onDemolishTrack={handleDemolishTrack}
                showTerrainGrid={showTerrainGrid}
                showDistanceLabels={showDistanceLabels}
                showCurveRadius={showCurveRadius}
                onShowTerrainGrid={(show) => useGameStore.getState().setShowTerrainGrid(show)}
                onShowDistanceLabels={(show) => useGameStore.getState().setShowDistanceLabels(show)}
                onShowCurveRadius={(show) => useGameStore.getState().setShowCurveRadius(show)}
                onClose={handleToggleConstruction}
              />
            </ErrorBoundary>
          ) : null}

          {snapshot && fleetOpen && stationPickKind === null ? (
            <ErrorBoundary label="Panel Armada" onDismiss={handleToggleFleet}>
              <FleetPanel
                state={snapshot.state}
                onBuy={handleFleetBuy}
                onSell={handleFleetSell}
                onAssignDepot={handleFleetAssignDepot}
                onCoupleCoaches={handleFleetCoupleCoaches}
                onDecoupleCoaches={handleFleetDecoupleCoaches}
                onMaintenance={handleFleetMaintenance}
                onCoupleKirow={handleFleetCoupleKirow}
                onDecoupleKirow={handleFleetDecoupleKirow}
                onClose={handleToggleFleet}
                initialTab={fleetInitialTab}
                serviceDraft={serviceDraft}
                servicePreview={servicePreview}
                onServiceDraftChange={handleServiceDraftChange}
                onStartStationPick={handleStartStationPick}
                onCreateKrlLine={handleCreateKrlLine}
                onCreateKajj={handleCreateKajj}
                onRecallService={handleRecallService}
                onDeleteService={handleDeleteService}
                onUpdateServiceName={handleUpdateServiceName}
                onFocusService={handleFocusService}
                onCoupleCoachSet={handleCoupleCoachSet}
                onCancelShunting={handleCancelShunting}
                onSplitCoachSet={handleSplitCoachSet}
                onMergeCoachSets={handleMergeCoachSets}
              />
            </ErrorBoundary>
          ) : null}

          {snapshot && stationPickKind !== null ? (
            <div className="nt-service-pick-bar" data-testid="service-pick-bar">
              <strong>
                {stationPickKind === 'krl' ? STR.svcPickGuideKrl : STR.svcPickGuideKajj}
              </strong>
              <span className="nt-field__hint" data-testid="service-pick-values">
                {STR.svcLoadPicked}:{' '}
                {(stationPickKind === 'krl'
                  ? [serviceDraft.krl.startStationId, serviceDraft.krl.endStationId]
                  : serviceDraft.kajj.stopStationIds)
                  .filter((id) => id.length > 0)
                  .map((id) => snapshot.state.stations.find((st) => st.id === id)?.name ?? id)
                  .join(' → ') || '—'}
              </span>
              <div className="nt-entity-card__actions">
                {stationPickKind === 'kajj' ? (
                  <Button
                    variant="ghost"
                    disabled={serviceDraft.kajj.stopStationIds.length === 0}
                    onClick={() =>
                      setServiceDraft((prev) => ({
                        ...prev,
                        kajj: {
                          ...prev.kajj,
                          stopStationIds: prev.kajj.stopStationIds.slice(0, -1),
                        },
                      }))
                    }
                    data-testid="picker-undo"
                  >
                    {STR.svcUndoStop}
                  </Button>
                ) : null}
                <Button
                  variant="secondary"
                  onClick={() => setStationPickKind(null)}
                  data-testid="picker-done"
                >
                  {STR.svcDone}
                </Button>
                <Button
                  variant="ghost"
                  onClick={() => setStationPickKind(null)}
                  data-testid="picker-cancel"
                >
                  {STR.svcCancel}
                </Button>
              </div>
            </div>
          ) : null}

          {snapshot && stationMgmtOpen ? (
            <ErrorBoundary label="Manajemen Stasiun">
              <StationManagement
                state={snapshot.state}
                stationConnectedToDepot={snapshot.derived.stationConnectedToDepot}
                stationStats={snapshot.derived.stationStats}
                totalDepotSlots={snapshot.derived.totalDepotSlots}
                onRenameStation={handleRenameStation}
                onUpgradeStation={handleUpgradeStation}
                onRenovateStation={handleRenovateStation}
                onSellStation={handleSellStation}
                onSetPolicy={handleSetPolicy}
                onUpgradeDepot={handleUpgradeDepot}
                onSellDepot={handleSellDepot}
                onClose={handleToggleStationMgmt}
              />
            </ErrorBoundary>
          ) : null}

          {ppkaInput && ppkaOpen ? (
            <ErrorBoundary label="Panel PPKA">
              <PpkaPanel
                input={ppkaInput}
                mode={snapshot?.state.meta.mode ?? 'Normal'}
                debugMode={debugMode}
                onClose={handleTogglePpka}
                onFocusCoord={handleFocusCoord}
                onSetSignalPriority={handleSetSignalPriority}
                onSetCrossingPolicy={handleSetCrossingPolicy}
                onSetMinHeadway={handleSetMinHeadway}
                onSpawnProbe={handlePpkaSpawnProbe}
                probeModel={trainProbeModel}
                onProbeModelChange={(model) => useGameStore.getState().setTrainProbeModel(model)}
                probeCoaches={trainProbeCoaches}
                onProbeCoachesChange={(count) => useGameStore.getState().setTrainProbeCoaches(count)}
                onRemoveProbe={handleRemoveProbe}
                onClearProbes={handleClearProbes}
                onTriggerTestPowerOut={handleTriggerTestPowerOut}
                onClearTestPowerOut={handleClearTestPowerOut}
                onTriggerTestSignalDegraded={handleTriggerTestSignalDegraded}
                onClearTestSignalDegraded={handleClearTestSignalDegraded}
                onSetStationPolicy={handleSetStationPolicy}
                initialSelection={ppkaInitialSelection}
                initialDepotId={ppkaInitialDepotId}
              />
            </ErrorBoundary>
          ) : null}

          {snapshot && electrificationOpen ? (
            <ErrorBoundary label="Elektrifikasi & LAA">
              <ElectrificationPanel
                state={snapshot.state}
                laaPoweredBySegment={snapshot.derived.laaPoweredBySegment}
                onBuildLaa={handleBuildLaa}
                onRemoveLaa={handleRemoveLaa}
                onBuildGardu={handleBuildGardu}
                onDemolishGardu={handleDemolishGardu}
                onBuildSensor={handleBuildSensor}
                onRemoveSensor={handleRemoveSensor}
                onRepairPowerOut={handleRepairPowerOut}
                onClose={handleToggleElectrification}
                showAllGarduRadius={showAllGarduRadius}
                onToggleGarduRadius={(show) => useGameStore.getState().setShowAllGarduRadius(show)}
              />
            </ErrorBoundary>
          ) : null}
        </div>
      ) : null}

      {screen === 'game' && snapshot === null ? (
        <div className="nt-loading-overlay">
          <div className="nt-loading-card">
            <h2>{STR.appTitle}</h2>
            <p>{STR.loading}</p>
          </div>
        </div>
      ) : null}

      {loadingMessage ? (
        <div className="nt-loading-overlay">
          <div className="nt-loading-card">
            <h2>{STR.appTitle}</h2>
            <p>{loadingMessage}</p>
          </div>
        </div>
      ) : null}

      {/* ── Panel / Modal ── */}
      <ErrorBoundary label="Panel">
        {panel === 'settings' ? (
          <SettingsPanel
            settings={settings}
            inGame={inGame}
            sandboxMode={isSandboxMode}
            sandbox={isSandboxMode && snapshot ? snapshot.state.sandbox : null}
            storageWarning={storageWarning}
            projectPace={snapshot ? projectPaceOf(snapshot.state) : undefined}
            activeProjectCount={snapshot ? snapshot.derived.activeProjectCount : 0}
            longestRemainingTicks={snapshot ? longestActiveProjectTicks(snapshot.state) : null}
            onSetProjectPace={handleSetProjectPace}
            trainTimeScale={snapshot?.state.settings?.trainTimeScale ?? 'realistic'}
            onSetTrainTimeScale={handleSetTrainTimeScale}
            onUpdate={handleUpdateSettings}
            onUpdateSandbox={handleUpdateSandbox}
            onClose={handleClosePanel}
          />
        ) : null}

        {panel === 'saveload' ? (
          <SaveLoadPanel
            saves={saves}
            manualSlots={MANUAL_SLOTS}
            autoSlots={AUTO_SLOTS}
            quickSlot={QUICK_SLOT}
            inGame={inGame}
            onSave={(slot) => controller.saveManual(slot as SaveSlot)}
            onLoad={handleLoadFromSlot}
            onDelete={(slot) => controller.removeSave(slot as SaveSlot)}
            onRecoverAutosave={() => controller.recoverLatestAutosave()}
            onClose={handleClosePanel}
          />
        ) : null}

        {panel === 'credits' ? (
          <CreditsModal
            version={GAME_VERSION}
            region={region}
            regionError={regionError}
            onClose={handleClosePanel}
          />
        ) : null}

        {panel === 'pause' ? (
          <Modal title={STR.hudMenuPauseTitle} size="sm" onClose={handleClosePanel} testId="pause-menu">
            <div className="nt-menu__actions">{pauseFooter}</div>
          </Modal>
        ) : null}

        {panel === 'confirm-exit' ? (
          <ConfirmDialog
            title={STR.hudExitConfirmTitle}
            body={STR.hudExitConfirmBody}
            confirmLabel={STR.hudExitConfirmYes}
            cancelLabel={STR.hudExitConfirmNo}
            danger
            onConfirm={handleExitToMenu}
            onCancel={() => useGameStore.getState().setPanel('pause')}
          />
        ) : null}
      </ErrorBoundary>

      <ToastArea toasts={toasts} onDismiss={dismissToast} />
    </div>
  );
}

