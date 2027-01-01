/**
 * types.ts — Kontrak tipe domain inti (SYS-01 s.d. SYS-14) untuk Nusantara Transit.
 *
 * HANYA berisi tipe/interface, tanpa logika runtime.
 */

import type {
  BalancePreset,
  Difficulty,
  FleetCategory,
  FleetModelId,
  HourBand,
  ProjectPace,
  TrainTimeScale,
  RegionId,
  RegionMetadata,
  SpatialSensorKind,
  StationUpgradeId,
  TrackTerrainClass,
  TrainTypeId,
} from './balance';

// ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
// MODE & OPSI SANDBOX (GDD §4.2 — 15 opsi)
// ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━

export type GameMode = 'Sandbox' | 'Normal';

/**
 * Preferensi permainan (bukan cheat Sandbox). Semua field opsional agar save lama
 * (schemaVersion 5 tanpa field `settings`) tetap valid — nilai kosong memakai default engine.
 */
export interface GameSettings {
  /** Tempo durasi proyek & pengiriman (default `fast` bila tidak ada). */
  readonly projectPace?: ProjectPace;
  /** Tahap 4B3-FIX — kecepatan operasi kereta (default realistic = 1:1 fisik nyata). */
  readonly trainTimeScale?: TrainTimeScale;
}

export interface SandboxOptions {
  readonly unlimitedMoney: boolean;
  readonly customCash: number;
  readonly operationalRisks: boolean;
  readonly naturalDisasters: boolean;
  readonly disasterFreqMult: number;
  readonly minorFaultFreqMult: number;
  readonly demandMult: number;
  readonly demandAlwaysFull: boolean;
  readonly subsidies: boolean;
  readonly allRegionsUnlocked: boolean;
  readonly freeExpansion: boolean;
  readonly autoResumeOnVisible: boolean;
  readonly instantConstruction: boolean;
  readonly trackCostsInfoOnly: boolean;
  readonly maxSpeed: number;
}

// ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
// WAKTU (SYS-01)
// ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━

export interface TimeState {
  readonly totalTick: number;
  readonly totalGameSec: number;
  readonly secondOfDay: number;
  readonly hour: number;
  readonly minute: number;
  readonly second: number;
  readonly dayIndex: number;
  readonly dayOfMonth: number;
  readonly monthIndex: number;
  readonly month: number;
  readonly year: number;
  readonly weekdayName: string;
  readonly isWeekend: boolean;
  readonly season: 'rainy' | 'dry';
  readonly isNewDay: boolean;
  readonly isMonthClose: boolean;
  readonly isAutosaveDue: boolean;
}

/** PRNG ber-seed 2×32-bit yang tersimpan di GameState.rng. */
export interface RNGState {
  readonly s0: number;
  readonly s1: number;
}

/** Profil jam permintaan (label domain, bukan gameplay). */
export type DemandHourBand = HourBand;

// ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
// DUNIA / PETA (SYS-02)
// ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━

export type TerrainClass = 'swamp' | 'flat' | 'hilly' | 'mountain';

export interface Coord {
  readonly lng: number;
  readonly lat: number;
}

export type BBox = readonly [minLng: number, minLat: number, maxLng: number, maxLat: number];

export interface ZoneData {
  readonly id: string;
  readonly center: Coord;
  readonly polygon: ReadonlyArray<Coord>;
  readonly population: number;
  readonly jobWeight: number;
  readonly schoolWeight: number;
  readonly retailWeight: number;
  readonly terrainClass: TerrainClass;
  readonly elevationM: number;
}

export interface TerrainSample {
  readonly coord: Coord;
  readonly elevationM: number;
  readonly terrainClass: TerrainClass;
}

/** 10 field wajib metadata sumber data (sources.json). */
export interface SourceMetadata {
  readonly id: string;
  readonly nama: string;
  readonly versi: string;
  readonly url: string;
  readonly lisensi: string;
  readonly teksAtribusi: string;
  readonly cakupan: string;
  readonly formatAsli: string;
  readonly perubahan: string;
  readonly tanggalUnduh: string;
}

/** Entri sumber pada sources.json; boleh membawa field tambahan (mis. status referensi). */
export interface RegionSourceEntry extends SourceMetadata {
  readonly peran?: 'aktif' | 'referensi';
  readonly catatan?: string;
}

export interface SourcesMetadata {
  readonly regionId: RegionId;
  readonly dataStatus: 'placeholder-until-build' | 'real';
  readonly sources: ReadonlyArray<RegionSourceEntry>;
}

export interface RegionMetaFile {
  readonly regionId: RegionId;
  readonly folder: string;
  readonly nama: string;
  readonly dataVersion: string;
  readonly dataStatus: 'placeholder-until-build' | 'real';
  readonly bbox: BBox;
  readonly center: Coord;
  readonly zoneCount: number;
  readonly generatedBy: string;
  readonly layers: ReadonlyArray<string>;
  /** Berkas peta dasar di folder wilayah: 'base.geojson' atau 'base.pmtiles'. */
  readonly baseMap?: string;
}

/** Poligon daratan/perairan/kawasan padat wilayah (dari peta dasar GeoJSON lokal). */
export interface RegionGeoData {
  /** Cincin luar poligon daratan. */
  readonly land: ReadonlyArray<ReadonlyArray<Coord>>;
  /** Cincin luar poligon perairan. */
  readonly water: ReadonlyArray<ReadonlyArray<Coord>>;
  /** Cincin luar poligon kawasan padat (urban). */
  readonly dense: ReadonlyArray<ReadonlyArray<Coord>>;
}

export interface RegionData {
  readonly id: RegionId;
  readonly metadata: RegionMetadata;
  readonly zones: ReadonlyArray<ZoneData>;
  readonly terrain: ReadonlyArray<TerrainSample>;
  readonly inheritance: ReadonlyArray<unknown>;
  readonly meta: RegionMetaFile;
  readonly sources: SourcesMetadata;
  /** Opsional: poligon daratan/perairan dari peta dasar lokal (untuk validasi & lookup medan). */
  readonly geo?: RegionGeoData;
}

// ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
// JARINGAN REL, STASIUN, DEPO (dikunci untuk Tahap 2–7)
// ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━

export type EntityStatus = 'planned' | 'constructing' | 'active' | 'suspended' | 'removed';

export type TrackStructureKind = 'atGrade' | 'embankment' | 'bridge' | 'elevated' | 'tunnel';

/** Jenis node graf rel. Node stasiun & depo ditautkan ke entitasnya. */
export type TrackNodeKind = 'station' | 'junction' | 'buffer' | 'depot';

export interface TrackNode {
  readonly id: string;
  readonly coord: Coord;
  readonly kind: TrackNodeKind;
  readonly stationId: string | null;
  readonly depotId: string | null;
}

export type TrackTracks = 1 | 2;

export type SwitchKind = 'single' | 'crossover';

/** Wesel / persilangan di node junction. */
export interface Switch {
  readonly id: string;
  readonly nodeId: string;
  readonly kind: SwitchKind;
  readonly segmentIds: ReadonlyArray<string>;
  readonly status: 'constructing' | 'active';
  readonly constructionProjectId: string | null;
  readonly buildCost: number;
  readonly builtAtTick: number | null;
}

/** Porsi panjang segmen per kelas medan (dasar hitung ulang biaya upgrade). */
export interface TerrainShare {
  readonly terrain: TrackTerrainClass;
  readonly lengthM: number;
}

/** Status upgrade single → double yang sedang berjalan pada segmen. */
export interface SegmentUpgradeState {
  readonly projectId: string;
  readonly closeTrack: boolean;
  readonly origSpeedLimitKmh: number;
  readonly origCapacityFactor: number;
  readonly origSatisfactionPenalty: number;
}

export interface Segment {
  readonly id: string;
  readonly fromNodeId: string;
  readonly toNodeId: string;
  readonly from: Coord;
  readonly to: Coord;
  readonly tracks: TrackTracks;
  readonly structure: TrackStructureKind;
  readonly status: EntityStatus;
  /** Kelas jalur default (120 km/jam). */
  readonly speedClassKmh: number;
  /** Batas kecepatan aktual dari radius lengkung / upgrade berjalan. */
  readonly speedLimitKmh: number;
  readonly electrified: boolean;
  readonly lengthM: number;
  readonly buildCost: number;
  readonly terrainMix: ReadonlyArray<TerrainShare>;
  readonly constructionProjectId: string | null;
  readonly builtAtTick: number | null;
  /** Index turunan dari graf; dibangun ulang saat load / perubahan jaringan. */
  readonly connectedToStation: boolean;
  /** false selama upgrade dengan opsi tutup jalur. */
  readonly usable: boolean;
  /** 1 normal; 0,6 selama upgrade tanpa tutup jalur. */
  readonly capacityFactor: number;
  /** -1 poin/hari selama upgrade tanpa tutup jalur (dibaca SYS-09 Tahap 6). */
  readonly satisfactionPenaltyPerDay: number;
  readonly upgrade: SegmentUpgradeState | null;
  /** Opsional (kompatibel mundur skema 2): polyline ber-fillet dari `from` ke `to`. Kosong = garis lurus. */
  readonly geometry?: ReadonlyArray<Coord>;
  /** Radius lengkung minimum segmen (meter); null/kosong = lurus. */
  readonly curveRadiusM?: number | null;
}

export type StationMode = 'KRL' | 'KAJJ';

export type StationPlatformPolicy =
  | 'auto'
  | 'prefer-1'
  | 'prefer-2'
  | 'prefer-3'
  | 'prefer-4'
  | 'prefer-5'
  | 'prefer-6';

export interface Station {
  readonly id: string;
  readonly name: string;
  readonly coord: Coord;
  readonly mode: StationMode;
  readonly status: EntityStatus;
  readonly platformTracks: number;
  readonly sidingTracks: number;
  /** Otomatis aktif bila platformTracks ≥ 4 (tanpa biaya tambahan). */
  readonly hasThroughTrack: boolean;
  readonly platformPolicy: StationPlatformPolicy;
  readonly upgrades: ReadonlyArray<StationUpgradeId>;
  /** 0..100. */
  readonly condition: number;
  readonly atClosureRisk: boolean;
  /** Nilai kenyamanan dasar + upgrade. */
  readonly comfort: number;
  /** Akumulasi biaya bangun + seluruh upgrade (sudah termasuk pengali kesulitan). */
  readonly buildCost: number;
  readonly builtAtTick: number | null;
  readonly constructionProjectId: string | null;
  readonly upgradingProjectId: string | null;
  /** True selama upgrade/renovasi berjalan: kapasitas −20%, dwell +10%. */
  readonly isUpgrading?: boolean;
  readonly nodeId: string | null;
  /** Jumlah ujung segmen yang tersambung ke node stasiun (dihitung turunan). */
  readonly connectedTrackCount: number;
}

export type DepotKind = 'small' | 'large';

export interface Depot {
  readonly id: string;
  readonly name: string;
  readonly coord: Coord;
  readonly kind: DepotKind;
  readonly slots: number;
  readonly status: EntityStatus;
  readonly buildCost: number;
  readonly builtAtTick: number | null;
  readonly constructionProjectId: string | null;
  readonly upgradingProjectId: string | null;
  readonly nodeId: string | null;
}

// ── Proyeksi, snapping & validasi rencana rel (dipakai UI preview + Engine) ──

export type TrackStructureSelection = TrackStructureKind | 'auto';

export interface SnapNodeInfo {
  readonly kind: 'node';
  readonly nodeId: string;
  readonly nodeKind: TrackNodeKind;
  readonly coord: Coord;
  readonly distanceM: number;
  readonly stationId: string | null;
  readonly depotId: string | null;
}

export interface SnapSegmentInfo {
  readonly kind: 'segment';
  readonly segmentId: string;
  readonly coord: Coord;
  readonly alongM: number;
  readonly distanceM: number;
  readonly bearingDeg: number;
}

export interface SnapFreeInfo {
  readonly kind: 'free';
  readonly coord: Coord;
}

export type EndpointSnapInfo = SnapNodeInfo | SnapSegmentInfo | SnapFreeInfo;

export type TrackValidationCode =
  | 'CURVE_TOO_TIGHT'
  | 'GRADE_TOO_STEEP'
  | 'TOO_SHORT'
  | 'TOO_LONG'
  | 'CROSSES_STATION'
  | 'OVERLAPS_SEGMENT'
  | 'DANGLING_END'
  | 'INVALID_PORTAL'
  | 'OUTSIDE_UNLOCKED_REGION'
  | 'PRICE_MISMATCH'
  | 'SNAP_ANGLE_INVALID'
  | 'STATION_PLATFORM_FULL'
  | 'SAME_ENDPOINT'
  | 'INSUFFICIENT_FUNDS';

export interface TrackValidationIssue {
  readonly code: TrackValidationCode;
  readonly message: string;
}

/** Permintaan rantai rel multi-titik (polyline); auto-split leg > 20 km secara default. */
export interface TrackChainRequest {
  readonly waypoints: ReadonlyArray<Coord>;
  readonly tracks: TrackTracks;
  readonly structure: TrackStructureSelection;
  readonly electrified?: boolean;
  readonly expectedCost?: number;
  /** Default true: leg > 20.000 m dipecah otomatis menjadi beberapa segmen tersambung. */
  readonly autoSplit?: boolean;
}

export interface TrackChainResolvedNode {
  readonly index: number;
  readonly coord: Coord;
  readonly kind: TrackNodeKind;
  readonly existingNodeId: string | null;
  readonly stationId: string | null;
  readonly depotId: string | null;
  readonly snapSegmentId: string | null;
  readonly snapAlongM: number | null;
}

export interface TrackChainSegmentPlan {
  readonly index: number;
  readonly from: Coord;
  readonly to: Coord;
  readonly geometry: ReadonlyArray<Coord>;
  readonly lengthM: number;
  readonly cost: number;
  readonly days: number;
  readonly totalTicks: number;
  readonly speedLimitKmh: number;
  readonly curveRadiusM: number | null;
  readonly structure: TrackStructureKind;
  readonly terrainMix: ReadonlyArray<TerrainShare>;
  readonly issues: ReadonlyArray<TrackValidationIssue>;
  readonly valid: boolean;
  readonly startSnap: EndpointSnapInfo;
  readonly endSnap: EndpointSnapInfo;
}

export interface TrackChainPlan {
  readonly waypoints: ReadonlyArray<Coord>;
  readonly resolvedNodes: ReadonlyArray<TrackChainResolvedNode>;
  readonly segments: ReadonlyArray<TrackChainSegmentPlan>;
  readonly totalCost: number;
  readonly totalDays: number;
  readonly totalTicks: number;
  readonly lengthM: number;
  readonly curveRadiusM: number | null;
  readonly speedLimitKmh: number;
  readonly issues: ReadonlyArray<TrackValidationIssue>;
  readonly valid: boolean;
  readonly tracks: TrackTracks;
  readonly requestedStructure: TrackStructureSelection;
  readonly electrified: boolean;
  readonly autoSplit: boolean;
  readonly autoSplitCount: number;
}

/** Hasil preview rencana rel — dipakai UI (gambar preview + tooltip) dan Engine (validasi ulang). */
export interface TrackPlanPreview {
  readonly start: EndpointSnapInfo;
  readonly end: EndpointSnapInfo;
  readonly from: Coord;
  readonly to: Coord;
  readonly tracks: TrackTracks;
  readonly structure: TrackStructureKind;
  readonly requestedStructure: TrackStructureSelection;
  readonly autoStructure: TrackStructureKind;
  readonly lengthM: number;
  readonly cost: number;
  readonly days: number;
  readonly totalTicks: number;
  readonly speedLimitKmh: number;
  readonly curveRadiusM: number | null;
  readonly terrainMix: ReadonlyArray<TerrainShare>;
  readonly valid: boolean;
  readonly issues: ReadonlyArray<TrackValidationIssue>;
  readonly snapRadiusM: number;
  readonly instant: boolean;
  /** Polyline geometri final segmen (ber-fillet bila ada belokan). */
  readonly geometry: ReadonlyArray<Coord>;
}

// ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
// ARMADA & LAYANAN (Tahap 4)
// ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━

export type TrainSetStatus =
  | 'delivering'
  | 'idle'
  | 'reserve'
  | 'active'
  | 'maintenance'
  | 'failed'
  | 'sold';

export interface TrainSet {
  readonly id: string;
  readonly name: string;
  readonly type: TrainTypeId;
  readonly status: TrainSetStatus;
  readonly assignedServiceId: string | null;
  readonly depotId: string | null;
  /** Lokasi rangkaian saat ini (stasiun/depo). */
  readonly coord: Coord;
  /** Kondisi 0..1. */
  readonly condition: number;
  readonly purchaseTick: number;
  readonly deliveryDoneTick: number | null;
}

export type ServiceMode = 'krlBj' | 'krlLokal' | 'kajj';

export type PlatformPolicy = 'firstAvailable' | 'assigned' | 'longestTrain';

export interface Service {
  readonly id: string;
  readonly name: string;
  readonly color: string;
  readonly mode: ServiceMode;
  readonly stationIds: ReadonlyArray<string>;
  readonly skipStopIds: ReadonlyArray<string>;
  readonly startHour: number;
  readonly endHour: number;
  readonly headwayMin: number;
  readonly targetTrainCount: number;
  readonly tariffMultiplier: number;
  readonly trainsetIds: ReadonlyArray<string>;
  readonly platformPolicy: PlatformPolicy;
}

export interface Route {
  readonly id: string;
  readonly serviceId: string;
  readonly stopOrder: ReadonlyArray<string>;
  readonly segmentIds: ReadonlyArray<string>;
  readonly lengthM: number;
  readonly createdAtTick: number;
}

export interface RouteRequest {
  readonly id: string;
  readonly serviceId: string;
  readonly requestedBy: 'player' | 'system';
  readonly status: 'pending' | 'resolved' | 'rejected';
  readonly submittedTick: number;
  readonly resolvedTick: number | null;
  readonly reason: string | null;
}

export interface Trip {
  readonly id: string;
  readonly serviceId: string;
  readonly routeId: string;
  readonly trainsetId: string;
  readonly direction: 1 | -1;
  readonly status: 'scheduled' | 'running' | 'completed' | 'cancelled';
  readonly startedTick: number | null;
  readonly endedTick: number | null;
  readonly delaySec: number;
}

export interface StopTime {
  readonly tripId: string;
  readonly stationId: string;
  readonly arrivalTick: number | null;
  readonly departureTick: number | null;
  readonly dwellSec: number;
}

// ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
// LAYANAN OPERASI KERETA (Tahap 4B2)
// ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━

export type ServiceLineKind = 'krl' | 'kajj';
export type ServiceStopMode = 'all_passed' | 'manual';
export type ServiceRouteDir = 'fwd' | 'bwd';

export interface ServiceRouteSegment {
  readonly segmentId: string;
  readonly dir: ServiceRouteDir;
  readonly startArcM: number;
  readonly endArcM: number;
}

export interface ServicePassedStation {
  readonly stationId: string;
  readonly isStop: boolean;
}

export interface ServicePathStop {
  readonly stationId: string;
  readonly arcM: number;
  readonly isStop: boolean;
}

export interface ServiceLine {
  readonly id: string;
  readonly name: string;
  readonly kind: ServiceLineKind;
  readonly color: string;
  readonly stopMode: ServiceStopMode;
  readonly depotId: string;
  readonly stopStationIds: ReadonlyArray<string>;
  readonly passedStations: ReadonlyArray<ServicePassedStation>;
  readonly routeSegments: ReadonlyArray<ServiceRouteSegment>;
  readonly routeLengthM: number;
  readonly createdTick: number;
}

export type ServicePhase =
  | 'shunting_pull_out'
  | 'shunting_reverse'
  | 'shunting_approach'
  | 'waiting_loco'
  | 'fetching_coaches'
  | 'coupling'
  | 'hauling_out'
  | 'running'
  | 'dwelling'
  /** 4B3-FIX7 — Sinyal keluar kuning ~2–3 dtk (kereta masih diam di peron) sebelum berangkat. */
  | 'departing'
  | 'departing_prepare'
  /** 4B3-FIX7 — Sinyal keluar hijau, kereta mulai berakselerasi keluar peron (≤40 km/j). */
  | 'departing_clear'
  | 'turning_around'
  | 'returning_to_depot';

export type ServicePathKind = 'to_coach_depot' | 'to_origin' | 'service' | 'to_depot';
export type ServiceBlockingReason =
  | null
  | 'none'
  | 'red_signal'
  | 'signal_fault'
  | 'occupied_ahead'
  | 'yellow_caution'
  | 'single_track_wait'
  | 'speed_limit'
  | 'station_approach'
  | 'station_loop'
  | 'power_out'
  | 'signal_degraded';

export interface ServiceRun {
  readonly id: string;
  readonly lineId: string;
  readonly name: string;
  readonly kind: ServiceLineKind;
  readonly color: string;
  readonly krlUnitId: string | null;
  readonly locomotiveId: string | null;
  readonly coachIds: ReadonlyArray<string>;
  readonly coachSetId?: string | null;
  readonly coachDepotId: string;
  readonly locoDepotId: string | null;
  readonly phase: ServicePhase;
  readonly phaseRemainingSec: number;
  /** Arah layanan: +1 origin→terminus, -1 terminus→origin. */
  readonly direction: 1 | -1;
  readonly pathKind: ServicePathKind;
  readonly pathSegments: ReadonlyArray<ServiceRouteSegment>;
  readonly pathStops: ReadonlyArray<ServicePathStop>;
  readonly pathLengthM: number;
  readonly pathArcM: number;
  readonly directionArc: 1 | -1;
  readonly speedKmh: number;
  readonly targetSpeedKmh: number;
  readonly routeIndex: number;
  readonly currentSegmentId: string | null;
  readonly currentArcM: number;
  readonly nextStopStationId: string | null;
  readonly lastPassedStationId: string | null;
  readonly blockingReason: ServiceBlockingReason;
  readonly awaitingLocoReason: string | null;
  readonly departureDelaySec: number;
  /** Tahap 4B3 — info kepatuhan sinyal & batas kecepatan. */
  readonly activeSpeedLimitKmh?: number;
  readonly aheadSignalAspect?: 'green' | 'yellow' | 'red' | null;
  readonly aheadSignalId?: string | null;
  /** Tahap 4B3-FIX2 — posisi keluar dari jalur simpan depo setelah coupling (anti teleport). */
  readonly coachTrackIndex?: number | null;
  readonly coachFrontS?: number | null;
  readonly reservedBlockIds?: ReadonlyArray<string>;
  /**
   * 4B3-FIX7 — jalur stasiun terpilih per stasiun pemberhentian:
   * stationId → indeks jalur peron (0 = jalur belok di sebelah jalur langsung).
   * Stasiun lewat (isStop: false) atau jalur langsung: kunci `stationId:<k>`
   * tidak ada (kereta melintas di jalur langsung). Bila stasiun tidak punya jalur belok,
   * nilai -1 berarti jalur langsung.
   */
  readonly stationTracks?: Readonly<Record<string, number>> | null;
}

export interface ServiceState {
  readonly lines: Readonly<Record<string, ServiceLine>>;
  readonly activeRuns: Readonly<Record<string, ServiceRun>>;
  readonly nextServiceSeq: number;
  readonly serviceVersion: number;
}

// ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
// LAA, SINYAL, SENSOR, PENUMPANG, KONTRAK, MITIGASI, PROYEK
// ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━

export interface Gardu {
  readonly id: string;
  readonly name: string;
  readonly coord: Coord;
  readonly status: EntityStatus;
  readonly capacityKva: number;
  readonly builtAtTick: number | null;
  readonly constructionProjectId: string | null;
  /** Node rel tempat gardu berdiri (selalu ada untuk gardu yang dibangun Tahap 3A). */
  readonly nodeId?: string | null;
  /** Biaya pembangunan aktual (dasar biaya pembongkaran 10%). */
  readonly buildCost?: number;
}

export interface SegLaa {
  readonly id: string;
  readonly segmentId: string;
  readonly status: EntityStatus;
  readonly installedAtTick: number | null;
  readonly constructionProjectId: string | null;
  /** Turunan: segmen dialiri listrik gardu aktif dalam radius 12 km. */
  readonly powered?: boolean;
  /** Turunan: jarak ujung terjauh segmen dari gardu terdekat (meter), null bila tak terjangkau. */
  readonly distanceToGarduM?: number | null;
  /** Turunan: gardu sumber terdekat. */
  readonly poweredByGarduId?: string | null;
  /** Biaya pemasangan aktual (dasar biaya pencabutan 10%). */
  readonly buildCost?: number;
}

export type { SpatialSensorKind };

export interface SpatialSensor {
  readonly id: string;
  readonly name: string;
  readonly coord: Coord;
  readonly radiusM: number;
  readonly kind: SpatialSensorKind;
  readonly active: boolean;
  readonly installedAtTick: number | null;
  /** Segmen yang dipantau sensor (maksimal 1 sensor aktif per segmen). */
  readonly segmentId?: string | null;
  readonly constructionProjectId?: string | null;
  readonly buildCost?: number;
}

export type PowerOutFaultStatus = 'active' | 'resolved';

/** Gangguan pasokan listrik (powerOut) pada satu segmen terlistriki (SYS-11 hook). */
export interface PowerOutFault {
  readonly id: string;
  readonly segmentId: string;
  readonly garduId: string | null;
  readonly startedTick: number;
  readonly endsTick: number;
  readonly durationTicks: number;
  readonly repairCost: number;
  readonly sensorAssisted: boolean;
  readonly status: PowerOutFaultStatus;
  readonly resolvedTick: number | null;
}

/** Kontainer state elektrifikasi Tahap 3A (versi turunan + fault list). */
export interface ElectrificationState {
  readonly version: number;
  readonly faults: ReadonlyArray<PowerOutFault>;
}

/** ── Persinyalan Tahap 3B (SYS-06) ─────────────────────────────────────────── */

export type SignalAspect = 'red' | 'yellow' | 'green';
export type BlockMode = 'auto-block-350' | 'single-track-token' | 'conventional';
export type SignalKind = 'entry' | 'through' | 'exit' | 'block';
export type BlockLane = 'fwd' | 'bwd' | 'both';
export type BlockKind = 'segment' | 'through' | 'platform' | 'siding' | 'depot-lead' | 'depot-track';
export type RunningHand = 'right' | 'left';
export type TrainClass = 'KAJJ' | 'KRL';
export type Propulsion = 'electric' | 'diesel';
export type CrossingPolicy = 'auto' | 'prefer-fwd' | 'prefer-bwd';
export type SignalContext = 'auto-block-350' | 'single-track-token' | 'conventional';
export type SignalDegradedStatus = 'active' | 'resolved';

/** Transisi antar-blok (arah +1 = naik offset blok tujuan; -1 = turun offset). */
export interface BlockTransition {
  readonly blockId: string;
  readonly direction: 1 | -1;
  readonly signalId: string;
}

/** Satu blok fisik/logis milik SYS-06 (hak tulis eksklusif `state.signaling.blocksBySegment`). */
export interface Block {
  readonly id: string;
  readonly segmentId: string | null;
  readonly stationId: string | null;
  readonly kind: BlockKind;
  readonly lane: BlockLane;
  readonly blockMode: BlockMode;
  readonly index: number;
  readonly startOffsetM: number;
  readonly endOffsetM: number;
  readonly lengthM: number;
  readonly speedLimitKmh: number;
  readonly originNodeId: string | null;
  readonly destNodeId: string | null;
  /** Sinyal yang melindungi masuknya blok ini (blok segmen: block signal; peron/lurus: entry). */
  readonly signalIds: ReadonlyArray<string>;
  readonly nextFwd: ReadonlyArray<BlockTransition>;
  readonly nextBwd: ReadonlyArray<BlockTransition>;
}

/** Sinyal (geometri tetap; ASPEK TIDAK DISIMPAN — selalu dihitung fungsi murni). */
export interface Signal {
  readonly id: string;
  readonly kind: SignalKind;
  /** Blok utama yang dilindungi (B1); null bila sinyal keluar/langsung di ujung buffer. */
  readonly blockId: string | null;
  /** Blok yang diperiksa ketersediaannya (entry: semua cabang; lainnya: [blockId]). */
  readonly governedBlockIds: ReadonlyArray<string>;
  /** Cabang blok untuk sinyal entry (paralel dengan nextSignalIds). */
  readonly branchBlockIds: ReadonlyArray<string>;
  readonly nextSignalIds: ReadonlyArray<string>;
  readonly nextBlockIds: ReadonlyArray<string>;
  readonly segmentId: string | null;
  readonly stationId: string | null;
  /** Depo pemilik sinyal (khusus sinyal leher/jalur depo). */
  readonly depotId?: string | null;
  readonly lane: BlockLane;
  readonly offsetM: number;
  readonly lonLat: Coord;
  readonly speedLimitKmh: number;
  readonly label: string;
  /**
   * 4B3-FIX6 — graf sinyal TERARAH per-lajur:
   *  - `protectedBlockId`: blok TEPAT DI DEPAN tiang searah perjalanan (head sets red).
   *  - `upstreamSignalIds`: sinyal tepat di BELAKANG tiang searah & selajur (propagasi 1 langkah).
   *  - `dirSign`: +1 searah `fwd` segmen/stasiun, -1 searah `bwd`.
   * Opsional agar fixture/SnapshotSignal lama tetap valid; rebuildBlocks selalu mengisinya.
   */
  readonly dirSign?: 1 | -1;
  readonly protectedBlockId?: string | null;
  readonly upstreamSignalIds?: ReadonlyArray<string>;
}

/** Papan kecepatan (metadata untuk visualisasi zoom-in Tahap 3C). */
export interface SpeedBoard {
  readonly id: string;
  readonly anchorKind:
    | 'segment'
    | 'station-through'
    | 'station-loop'
    | 'siding'
    | 'depot-lead'
    | 'depot-track';
  readonly refId: string;
  readonly blockId: string | null;
  readonly lonLat: Coord;
  readonly direction: 'fwd' | 'bwd' | 'both';
  readonly speedKmh: number;
  readonly label: string;
}

/** Ringkasan topologi stasiun untuk snapshot & Tahap 3C. */
export interface StationTopology {
  readonly stationId: string;
  readonly throughBlockIds: ReadonlyArray<string>;
  readonly platformBlockIds: ReadonlyArray<string>;
  readonly sidingBlockIds: ReadonlyArray<string>;
  readonly entrySignalIds: ReadonlyArray<string>;
  readonly throughSignalIds: ReadonlyArray<string>;
  readonly exitSignalIds: ReadonlyArray<string>;
  readonly runningHand: RunningHand;
  readonly speedBoards: ReadonlyArray<SpeedBoard>;
  readonly hasThroughTrack: boolean;
  /** Jumlah jalur peron stasiun (2..6) saat topologi dibangun. */
  readonly platformTrackCount?: number;
}

/** Ringkasan topologi depo (leher akses 40 km/j, jalur simpan 30 km/j, sinyal entry/exit). */
export interface DepotTopology {
  readonly depotId: string;
  readonly leadBlockIds: ReadonlyArray<string>;
  readonly trackBlockIds: ReadonlyArray<string>;
  readonly entrySignalIds: ReadonlyArray<string>;
  readonly exitSignalIds: ReadonlyArray<string>;
  readonly speedBoards: ReadonlyArray<SpeedBoard>;
  readonly trackCount: number;
  /** true bila depo tersambung ke minimal satu segmen rel aktif. */
  readonly connected: boolean;
}

/** Seksi single track yang dikendalikan Token Blok (Q-31). */
export interface SingleTrackSection {
  readonly id: string;
  readonly segmentId: string;
  readonly blockId: string;
  readonly fromNodeId: string;
  readonly toNodeId: string;
  readonly tokenOwnerTrainId: string | null;
  readonly tokenAcquiredAtTick: number | null;
  readonly policy: CrossingPolicy | null;
}

export interface RouteStep {
  readonly blockId: string;
  readonly direction: 1 | -1;
  readonly signalId: string;
}

export type SignalRouteStatus = 'active' | 'pending' | 'released' | 'cancelled';

/** Reservasi rute parsial; blok terkunci = steps[firstReservedIndex..reservedUpToIndex]. */
export interface SignalRoute {
  readonly id: string;
  readonly trainId: string;
  readonly steps: ReadonlyArray<RouteStep>;
  readonly status: SignalRouteStatus;
  readonly priorityClass: TrainClass;
  readonly requestedAtTick: number;
  readonly grantedAtTick: number | null;
  readonly resolvedAtTick: number | null;
  readonly currentIndex: number;
  readonly firstReservedIndex: number;
  readonly reservedUpToIndex: number;
  readonly reason: string | null;
}

export type ProbeTrainStatus = 'running' | 'holding' | 'stopped' | 'arrived';

/** Kereta uji ringan (khusus Sandbox/debug/test; tanpa depo/armada Tahap 4). */
export interface ProbeTrain {
  readonly id: string;
  readonly name: string;
  readonly propulsion: Propulsion;
  readonly serviceClass: TrainClass;
  readonly trainLengthM: number;
  readonly maxSpeedKmh: number;
  readonly routeId: string;
  readonly blockId: string;
  readonly offsetM: number;
  readonly direction: 1 | -1;
  readonly speedMs: number;
  readonly status: ProbeTrainStatus;
  readonly enteredBlockAtTick: number;
  readonly waitedTicks: number;
  readonly totalDistanceM: number;
  readonly spadCount: number;
  readonly createdAtTick: number;
}

export type SignalingEventType =
  | 'probeSpawned'
  | 'probeRemoved'
  | 'probeArrived'
  | 'routeGranted'
  | 'routeConflictResolved'
  | 'emergencyBrake'
  | 'tokenAcquired'
  | 'tokenReleased'
  | 'signalDegradedStarted'
  | 'signalDegradedResolved'
  | 'policyChanged';

export interface SignalingEventRecord {
  readonly id: string;
  readonly tick: number;
  readonly type: SignalingEventType;
  readonly message: string;
  readonly trainId: string | null;
  readonly blockId: string | null;
  readonly segmentId: string | null;
  readonly areaId: string | null;
}

/** Gangguan persinyalan (SYS-11) per area. */
export interface SignalDegradedArea {
  readonly id: string;
  readonly areaId: string;
  readonly affectedSegmentIds: ReadonlyArray<string>;
  readonly startedTick: number;
  readonly endsTick: number;
  readonly durationTicks: number;
  readonly repairCost: number;
  readonly status: SignalDegradedStatus;
  readonly resolvedTick: number | null;
  readonly testTriggered: boolean;
}

export interface SignalingPolicies {
  readonly priorityOrder: ReadonlyArray<TrainClass>;
  readonly crossingPolicy: CrossingPolicy;
  readonly minHeadwaySec: number;
}

/** State persinyalan penuh Tahap 3B (SYS-06; blok & topologi ditulis ulang oleh rebuildBlocks). */
export interface SignalingState {
  readonly enabled: boolean;
  readonly version: number;
  readonly blocks: ReadonlyArray<Block>;
  readonly signals: ReadonlyArray<Signal>;
  readonly blocksBySegment: Readonly<Record<string, ReadonlyArray<string>>>;
  readonly speedBoards: ReadonlyArray<SpeedBoard>;
  readonly stationTopologies: Readonly<Record<string, StationTopology>>;
  readonly depotTopologies: Readonly<Record<string, DepotTopology>>;
  readonly singleTrackSections: ReadonlyArray<SingleTrackSection>;
  readonly routes: ReadonlyArray<SignalRoute>;
  readonly recentEvents: ReadonlyArray<SignalingEventRecord>;
  readonly testProbes: ReadonlyArray<ProbeTrain>;
  readonly signalDegradedAreas: ReadonlyArray<SignalDegradedArea>;
  readonly policies: SignalingPolicies;
  readonly lastEntryTickByBlock: Readonly<Record<string, number>>;
  /** 4B3-FIX6 — versi graf sinyal terarah (bukan schemaVersion; schema tetap 9). */
  readonly graphVersion?: number;
  readonly rebuiltAtNetworkVersion: number;
  readonly rebuiltAtStationVersion: number;
  readonly rebuiltAtElectrificationVersion: number;
}

export interface StationQueue {
  readonly stationId: string;
  readonly tick: number;
  readonly waiting: number;
}

export interface Contract {
  readonly id: string;
  readonly name: string;
  readonly status: 'offered' | 'active' | 'fulfilled' | 'failed' | 'expired';
  readonly startedTick: number | null;
  readonly endsTick: number | null;
  readonly reward: number;
  readonly penalty: number;
  readonly targetTrips: number;
  readonly progressTrips: number;
}

export type MitigationKind =
  | 'floodBarrier'
  | 'slopeStabilization'
  | 'drainage'
  | 'elevatedTrack'
  | 'sensorNetwork';

export interface Mitigation {
  readonly id: string;
  readonly kind: MitigationKind;
  readonly targetId: string | null;
  readonly coord: Coord | null;
  readonly level: number;
  readonly status: EntityStatus;
  readonly builtAtTick: number | null;
}

export type ConstructionProjectKind =
  | 'track'
  | 'station'
  | 'depot'
  | 'mitigation'
  | 'renovation'
  | 'gardu'
  | 'laa'
  | 'sensor'
  | 'upgradeTrack'
  | 'upgradeStation'
  | 'upgradeDepot'
  | 'demolish'
  | 'trainset';

// ── Muatan proyek konstruksi Tahap 2 ──────────────────────────────────────────

export interface TrackSplitRequest {
  readonly nodeId: string;
  readonly segmentId: string;
  readonly alongM: number;
  readonly coord: Coord;
}

export interface TrackProjectPayload {
  readonly kind: 'track';
  readonly from: Coord;
  readonly to: Coord;
  readonly tracks: TrackTracks;
  readonly structure: TrackStructureKind;
  readonly speedClassKmh: number;
  readonly speedLimitKmh: number;
  readonly lengthM: number;
  readonly terrainMix: ReadonlyArray<TerrainShare>;
  readonly electrified: boolean;
  readonly startSnap: EndpointSnapInfo;
  readonly endSnap: EndpointSnapInfo;
  /** Node id tiap ujung: node lama (snap node) atau node baru (buffer/junction). */
  readonly fromNodeId: string;
  readonly toNodeId: string;
  /** Node baru yang ditambahkan saat proyek selesai (buffer/junction). */
  readonly newNodes: ReadonlyArray<TrackNode>;
  /** Permintaan pemecahan segmen lama pada snap segmen interior. */
  readonly splits: ReadonlyArray<TrackSplitRequest>;
  /** Wesel baru yang dibuat pada tiap node junction hasil snap segmen interior. */
  readonly newSwitches: ReadonlyArray<{ readonly kind: SwitchKind; readonly nodeId: string }>;
  /** Opsional (kompatibel mundur skema 2): polyline ber-fillet & radius lengkung minimum. */
  readonly geometry?: ReadonlyArray<Coord>;
  readonly curveRadiusM?: number | null;
}

export interface UpgradeTrackSegmentTarget {
  readonly segmentId: string;
  readonly origSpeedLimitKmh: number;
  readonly origCapacityFactor: number;
  readonly origSatisfactionPenalty: number;
  /** Porsi biaya proyek untuk segmen ini (jumlah seluruh target === project.cost). */
  readonly cost: number;
}

export interface UpgradeTrackProjectPayload {
  readonly kind: 'upgradeTrack';
  readonly segmentId: string;
  readonly closeTrack: boolean;
  readonly origSpeedLimitKmh: number;
  readonly origCapacityFactor: number;
  readonly origSatisfactionPenalty: number;
  /** Koridor: daftar seluruh segmen target (bila ada, menggantikan target tunggal). */
  readonly targets?: ReadonlyArray<UpgradeTrackSegmentTarget>;
  /** Titik jangkar progress bar koridor (opsional). */
  readonly anchor?: Coord;
}

export interface StationProjectPayload {
  readonly kind: 'station';
  readonly stationId: string;
  readonly nodeId: string;
}

export interface DepotProjectPayload {
  readonly kind: 'depot';
  readonly depotId: string;
  readonly nodeId: string;
}

export interface UpgradeStationProjectPayload {
  readonly kind: 'upgradeStation';
  readonly stationId: string;
  readonly upgradeId: StationUpgradeId;
  /** Target jumlah jalur peron setelah upgrade selesai (addPlatform; default +1). */
  readonly targetTracks?: number;
}

export interface RenovateStationProjectPayload {
  readonly kind: 'renovation';
  readonly stationId: string;
}

export interface UpgradeDepotProjectPayload {
  readonly kind: 'upgradeDepot';
  readonly depotId: string;
  /** Target jumlah jalur/slot depo setelah upgrade selesai (default +12, maks 28). */
  readonly targetTracks?: number;
}

// ── Muatan proyek konstruksi Tahap 3A (LAA, gardu, sensor) ────────────────────

export interface BuildLaaProjectPayload {
  readonly kind: 'laa';
  readonly segmentId: string;
  readonly segLaaId: string;
}

export interface BuildGarduProjectPayload {
  readonly kind: 'gardu';
  readonly garduId: string;
  readonly nodeId: string;
}

export interface BuildSensorProjectPayload {
  readonly kind: 'sensor';
  readonly sensorId: string;
  readonly segmentId: string;
}

export type ConstructionProjectPayload =
  | TrackProjectPayload
  | UpgradeTrackProjectPayload
  | StationProjectPayload
  | DepotProjectPayload
  | UpgradeStationProjectPayload
  | RenovateStationProjectPayload
  | UpgradeDepotProjectPayload
  | BuildLaaProjectPayload
  | BuildGarduProjectPayload
  | BuildSensorProjectPayload;

export interface ConstructionProject {
  readonly id: string;
  readonly kind: ConstructionProjectKind;
  readonly targetId: string | null;
  readonly label: string;
  readonly status: 'queued' | 'active' | 'done' | 'cancelled';
  readonly startTick: number;
  readonly totalTicks: number;
  readonly remainingTicks: number;
  readonly cost: number;
  readonly payload: ConstructionProjectPayload | null;
}

export type EventSeverity = 'info' | 'warning' | 'critical';

export interface ActiveEvent {
  readonly id: string;
  readonly type: string;
  readonly severity: EventSeverity;
  readonly title: string;
  readonly description: string;
  readonly regionId: RegionId;
  readonly startedTick: number;
  readonly endsTick: number | null;
  readonly resolved: boolean;
  readonly affectedIds: ReadonlyArray<string>;
}

export interface LedgerEntry {
  readonly tick: number;
  readonly category: string;
  readonly amount: number;
  readonly note: string;
}

export interface Ledger {
  readonly entries: ReadonlyArray<LedgerEntry>;
  readonly lastMonthCloseTick: number | null;
}

/** Buku besar bulan berjalan (Tahap 2; penutupan bulan penuh milik Tahap 5). */
export interface LedgerMonth {
  readonly monthIndex: number;
  readonly entries: ReadonlyArray<LedgerEntry>;
  readonly spentByCategory: Readonly<Record<string, number>>;
  readonly incomeByCategory: Readonly<Record<string, number>>;
  readonly totalSpent: number;
  readonly totalIncome: number;
}

/** Realisasi amplop anggaran awal — panduan & peringatan visual, bukan rekening terpisah. */
export interface BudgetEnvelopeState {
  readonly baseBudget: number;
  readonly spent: Readonly<Record<string, number>>;
}

// ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
// STATE PERMAINAN
// ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━

export interface GameMeta {
  readonly mode: GameMode;
  readonly difficulty: Difficulty;
  readonly company: string;
  readonly createdAtGameTick: number;
  readonly playTimeSec: number;
}

export interface GameState {
  readonly schemaVersion: number;
  readonly balancePreset: BalancePreset;
  readonly meta: GameMeta;
  readonly seed: number;
  readonly time: TimeState;
  readonly rng: RNGState;
  readonly sandbox: SandboxOptions;
  /** Preferensi tempo permainan (opsional; default engine bila tidak ada). */
  readonly settings?: GameSettings;
  /** Kas perusahaan (integer rupiah aman). */
  readonly cash: number;
  /** Utang (integer rupiah aman, ≥ 0). */
  readonly debt: number;
  readonly ledger: Ledger;
  readonly segments: ReadonlyArray<Segment>;
  readonly stations: ReadonlyArray<Station>;
  readonly depots: ReadonlyArray<Depot>;
  readonly trainsets: ReadonlyArray<TrainSet>;
  readonly services: ServiceState;
  readonly routes: ReadonlyArray<Route>;
  readonly routeRequests: ReadonlyArray<RouteRequest>;
  readonly trips: ReadonlyArray<Trip>;
  readonly stopTimes: ReadonlyArray<StopTime>;
  readonly gardus: ReadonlyArray<Gardu>;
  readonly segLaa: ReadonlyArray<SegLaa>;
  readonly sensors: ReadonlyArray<SpatialSensor>;
  readonly stationQueues: ReadonlyArray<StationQueue>;
  readonly contracts: ReadonlyArray<Contract>;
  readonly mitigations: ReadonlyArray<Mitigation>;
  readonly constructionProjects: ReadonlyArray<ConstructionProject>;
  readonly activeEvents: ReadonlyArray<ActiveEvent>;
  readonly unlockedRegions: ReadonlyArray<RegionId>;
  readonly activeRegionId: RegionId;
  /** Flag internal langkah 12 tick; tidak dipakai UI. */
  readonly autosaveRequested: boolean;
  /** Counter ID entitas deterministik. */
  readonly nextEntitySeq: number;

  // ── Tahap 2: jaringan rel, stasiun, depo, proyek & ekonomi minimal ──────────
  readonly nodes: ReadonlyArray<TrackNode>;
  readonly switches: ReadonlyArray<Switch>;
  /** Naik setiap topologi/atribut jaringan rel berubah. */
  readonly networkVersion: number;
  /** Naik setiap stasiun/depo berubah. */
  readonly stationVersion: number;
  /** Naik setiap daftar proyek berubah status (bukan tiap tick progres). */
  readonly projectsVersion: number;
  readonly ledgerMonth: LedgerMonth;
  readonly budgetEnvelope: BudgetEnvelopeState;

  // ── Tahap 3A: elektrifikasi (LAA), gardu, sensor, powerOut & hook persinyalan ─
  readonly electrification: ElectrificationState;
  /** Daftar gangguan listrik (cermin `electrification.faults`; dipertahankan sebagai hook). */
  readonly faults: ReadonlyArray<PowerOutFault>;
  readonly signaling: SignalingState;
  readonly electrificationVersion: number;
  // ── Tahap 4A: armada (SYS-07) ────────────────────────────────────────────────
  readonly fleet: FleetState;
  /** Tahap 4B2-FIX — tugas langsir aktif (lokomotif menjemput rangkaian gerbong). */
  readonly shuntingTasks?: Readonly<Record<string, ShuntingTask>>;
}

// ── Panel inspeksi rel (Tahap 3 — data baca-saja untuk UI, diturunkan murni) ──

export interface TrackInspectorEndpoint {
  readonly nodeId: string;
  readonly kind: TrackNodeKind | null;
  readonly name: string | null;
  readonly coord: Coord | null;
}

export type TrackTrafficRole = 'occupied' | 'reserved' | 'token-owner' | 'queued';

/** Satu kereta yang mengisi blok / memesan rute / memegang token / mengantre di segmen ini. */
export interface TrackTrafficItem {
  readonly trainId: string;
  readonly name: string;
  readonly trainClass: TrainClass;
  readonly propulsion: Propulsion;
  readonly role: TrackTrafficRole;
  readonly speedKmh: number;
  readonly direction: 'forward' | 'backward';
  readonly blockId: string;
  readonly routeStatus: 'active' | 'pending' | null;
  readonly blockMode: BlockMode | null;
}

export interface TrackInspectorLaaState {
  readonly status: 'none' | 'constructing' | 'active';
  readonly powered: boolean;
  readonly garduId: string | null;
  readonly distanceToGarduM: number | null;
  readonly buildCost: number;
  readonly progress: number | null;
  readonly remainingTicks: number | null;
  readonly totalTicks: number | null;
}

export interface TrackInspectorSensorState {
  readonly status: 'none' | 'constructing' | 'active';
  readonly sensorId: string | null;
  readonly name: string | null;
  readonly kind: SpatialSensorKind | null;
  readonly buildCost: number;
  readonly progress: number | null;
  readonly remainingTicks: number | null;
  readonly totalTicks: number | null;
}

export interface TrackInspectorPowerOut {
  readonly active: boolean;
  readonly faultId: string | null;
  readonly remainingTicks: number | null;
  readonly repairCost: number | null;
}

export interface TrackInspectorSignalSummary {
  readonly green: number;
  readonly yellow: number;
  readonly red: number;
  readonly signalDegraded: boolean;
  readonly degradedAreaId: string | null;
}

export interface TrackInspectorProject {
  readonly projectId: string;
  readonly kind: 'upgradeTrack' | 'laa' | 'sensor';
  readonly status: 'queued' | 'active';
  readonly label: string;
  readonly progress: number;
  readonly remainingTicks: number;
  readonly totalTicks: number;
  readonly cost: number;
}

/** Data lengkap Panel Inspeksi Rel untuk satu segmen (turunan murni dari GameState). */
// ── Koridor upgrade (melewati gardu inline) ───────────────────────────────────
export type CorridorAnchorKind = 'station' | 'depot' | 'junction' | 'buffer' | 'unknown';

export interface CorridorAnchor {
  readonly nodeId: string;
  readonly kind: CorridorAnchorKind;
  readonly name: string | null;
  readonly label: string;
}

export interface CorridorInfo {
  readonly seedSegmentId: string;
  readonly segmentIds: ReadonlyArray<string>;
  readonly segmentCount: number;
  readonly anchorStart: CorridorAnchor;
  readonly anchorEnd: CorridorAnchor;
  /** Label ringkas mis. "Stasiun A ↔ Stasiun B". */
  readonly label: string;
  readonly inlineGarduIds: ReadonlyArray<string>;
  readonly inlineGarduCount: number;
  readonly totalLengthM: number;
  readonly singleSegmentIds: ReadonlyArray<string>;
  readonly singleCount: number;
  readonly doubleCount: number;
  readonly upgradingCount: number;
  readonly constructingCount: number;
}

export interface TrackInspectorCorridorInfo extends CorridorInfo {
  readonly totalUpgradeLengthM: number;
  readonly upgradeBaseCost: number;
  readonly upgradeLaaAdjustment: number;
  readonly upgradeTotalCost: number;
  readonly upgradeDaysOpen: number;
  readonly upgradeDaysClosed: number;
  readonly closeTrackAllowed: boolean;
}

export interface TrackInspectorData {
  readonly segmentId: string;
  readonly blockMode: BlockMode | null;
  readonly endpoints: {
    readonly from: TrackInspectorEndpoint | null;
    readonly to: TrackInspectorEndpoint | null;
  };
  readonly laa: TrackInspectorLaaState;
  readonly sensor: TrackInspectorSensorState;
  readonly powerOut: TrackInspectorPowerOut;
  readonly traffic: ReadonlyArray<TrackTrafficItem>;
  readonly signalSummary: TrackInspectorSignalSummary;
  readonly upgradeProject: TrackInspectorProject | null;
  readonly laaProject: TrackInspectorProject | null;
  readonly sensorProject: TrackInspectorProject | null;
  readonly closeUpgradeAllowed: boolean;
  readonly singleTrackSectionId: string | null;
  /** Info koridor single→double melewati gardu inline (null bila bukan koridor). */
  readonly corridor?: TrackInspectorCorridorInfo | null;
}

// ── Panel Inspeksi Depo (FX-2) ─────────────────────────────────────────────────

export type DepotInspectorSellBlock = 'constructing' | 'upgrading' | 'fleet' | 'attached';

export interface DepotInspectorProject {
  readonly targetTracks: number | null;
  readonly progress: number;
  readonly remainingTicks: number;
  readonly totalTicks: number;
}

export interface DepotInspectorSignal {
  readonly id: string;
  readonly kind: SignalKind;
  readonly aspect: SignalAspect;
  readonly label: string;
}

export interface DepotInspectorData {
  readonly depotId: string;
  readonly tracks: number;
  readonly capacity: number;
  readonly usedSlots: number;
  readonly deliveringCount: number;
  readonly availableSlots: number;
  readonly connectedStationIds: ReadonlyArray<string>;
  readonly entrySignal: DepotInspectorSignal | null;
  readonly exitSignals: ReadonlyArray<DepotInspectorSignal>;
  readonly fleetUnitIds: ReadonlyArray<string>;
  readonly upgradeProject: DepotInspectorProject | null;
  readonly constructingProject: DepotInspectorProject | null;
  readonly upgrading: boolean;
  readonly constructing: boolean;
  readonly upgradeCheck: { readonly ok: boolean; readonly reason: string | null };
  readonly sellBlock: DepotInspectorSellBlock | null;
  readonly hasConnectedRail: boolean;
}

// ── Tahap 4A: armada (SYS-07) ──────────────────────────────────────────────────

export type FleetUnitStatus = 'delivering' | 'idle' | 'maintenance' | 'assigned' | 'shunting' | 'retired';

export type CoachSetStatus = 'idle' | 'awaiting_pickup' | 'assigned';

export interface CoachSet {
  readonly id: string;
  readonly name: string;
  readonly depotId: string;
  readonly modelId: FleetModelId;
  readonly coachIds: ReadonlyArray<string>;
  readonly attachedLocomotiveId: string | null;
  readonly status: CoachSetStatus;
  readonly depotTrackIndex?: number | null;
}

export type ShuntPhase = 'shunting_pull_out' | 'shunting_reverse' | 'shunting_approach' | 'coupling';

export interface ShuntingTask {
  readonly id: string;
  readonly kind: 'couple_set' | 'kajj_pickup';
  readonly phase: ShuntPhase;
  readonly depotId: string;
  readonly locomotiveId: string;
  readonly coachSetId: string;
  readonly locoTrackIndex: number;
  readonly coachTrackIndex: number;
  readonly progressM: number;
  readonly leg1M: number;
  readonly totalPathM: number;
  readonly speedKmh: number;
  readonly reverseRemainingSec: number;
  readonly couplingRemainingSec: number;
  readonly serviceRunId: string | null;
}

export interface FleetUnit {
  readonly id: string;
  readonly name: string;
  /** Nomor sarana resmi gaya perkeretaapian Indonesia, mis. "CC 201 83 01" atau "K3 0 26 01". */
  readonly fleetNumber: string;
  /** Tahun pembuatan/pengiriman (4 digit, mis. 1983) — dasar kode tahun 2 digit di fleetNumber. */
  readonly buildYear: number;
  readonly modelId: FleetModelId;
  readonly category: FleetCategory;
  readonly status: FleetUnitStatus;
  /** Depo tempat unit menempati slot. */
  readonly depotId: string;
  readonly purchasedAtTick: number;
  readonly deliveryRemainingTicks: number;
  readonly deliveryTotalTicks: number;
  /** Kondisi 0..100. */
  readonly condition: number;
  readonly ageDays: number;
  /** Posisi awam gerbong terangkai (khusus diesel, mengikuti isi `coupledCoachIds`). */
  readonly coachCount: number;
  /** Id unit gerbong terpisah yang sedang dirangkai ke lokomotif ini (khusus diesel). */
  readonly coupledCoachIds: ReadonlyArray<string>;
  /** Formasi rangkaian (khusus KRL). */
  readonly formationCars: number;
  /** Panas mesin 0..100 (khusus diesel). */
  readonly overheatHeat: number;
  readonly isOverheated: boolean;
  /**
   * Unit pengikat: untuk KIROW = lokomotif penarik; untuk gerbong `coach` = lokomotif yang
   * merangkainya. `null` bila belum tertaut.
   */
  readonly attachedLocomotiveId: string | null;
  readonly purchaseCost: number;
  readonly maintenanceRemainingTicks: number;
  readonly maintenanceTotalTicks: number;
  /** Tahap 4B2-FIX — rangkaian gerbong induk (khusus kategori coach). */
  readonly coachSetId?: string | null;
  /** Tahap 4B3-FIX2 — nomor jalur simpan depo yang stabil (tidak bergeser saat langsir). */
  readonly depotTrackIndex?: number | null;
}

export interface FleetState {
  readonly units: Readonly<Record<string, FleetUnit>>;
  /** Pemakaian stok impor per model (JR205 maks 40). */
  readonly usedStockByModel: Readonly<Record<string, number>>;
  /** Counter nomor seri monoton per `${typePrefix}|${yy}` (tidak pernah direset saat unit dijual). */
  readonly nextSerialByKey: Readonly<Record<string, number>>;
  readonly fleetVersion: number;
  /** Tahap 4B2-FIX — rangkaian gerbong (`CoachSet`) yang saling terangkai. */
  readonly coachSets?: Readonly<Record<string, CoachSet>>;
}
