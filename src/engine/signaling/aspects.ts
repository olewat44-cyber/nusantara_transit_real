/**
 * signaling/aspects.ts — Perhitungan ASPEK SINYAL murni (SYS-06).
 *
 * Aspek TIDAK PERNAH disimpan di state; selalu dihitung dari okupansi blok,
 * rute aktif, kaskade sinyal berikutnya, gangguan daya, dan area signalDegraded.
 * Murni & deterministik: tanpa DOM, tanpa Math.random/Date.now.
 */

import {
  DIESEL_POWER_OUT_MAX_KMH,
  SIGNAL_DEGRADED_MAX_SPEED_KMH,
  STATION_APPROACH_HOLD_M,
  STATION_BLOCK_CLEARANCE_M,
  STATION_PLATFORM_HALF_ARC_M,
} from '../balance';
import { isSegmentElectrifiedUnpowered } from '../electrification/power';
import { stationExitSignalId } from './blocks';
import type {
  GameState,
  Propulsion,
  ServiceRun,
  Signal,
  SignalAspect,
  SignalDegradedArea,
  SignalKind,
  SignalRoute,
  TrainClass,
} from '../types';

/** Konteks opsional saat mengevaluasi aspek sinyal untuk kereta tertentu. */
export interface SignalAspectContext {
  /** Kereta yang bertanya: blok miliknya & rute miliknya sendiri tidak dianggap konflik. */
  readonly trainId?: string;
  /** Kelas kereta (default KRL). KRL berhenti saat powerOut; KAJJ diesel lewat maks 40 km/j. */
  readonly trainClass?: TrainClass;
  /** Alternatif `trainClass` menurut propulsi: 'electric' → KRL, 'diesel' → KAJJ. */
  readonly propulsion?: Propulsion;
  /** Rute aktif kereta yang ditanyakan; sinyal di luar rute tersebut bernilai merah. */
  readonly targetRouteId?: string;
  /** Paksa blok berikutnya (B2) untuk pengujian kaskade tanpa mengikuti transisi state. */
  readonly nextBlockOverride?: string;
  /** Paksa status powerOut (default: dideteksi dari segmen blok yang dilindungi). */
  readonly powerOut?: boolean;
  /** Paksa status signalDegraded (default: dideteksi dari area aktif di state). */
  readonly signalDegraded?: boolean;
  /** Abaikan kunci rute (dipakai untuk tampilan murni / pengujian). */
  readonly ignoreRoutes?: boolean;
  /**
   * 4B3-FIX4 (e): untuk tampilan/snapshot tanpa `trainId`, inferensi pemilik rute
   * mencegah kunci rute sendiri memerahkan sinyal di depan kereta (anti self-block).
   * Default false agar query murni P3B ("kunci rute aktif kereta lain → merah") utuh.
   */
  readonly inferOwnRoute?: boolean;
  /** Okupansi & kunci rute yang dihitung sekali per computeAllSignalAspects. */
  readonly precomputed?: {
    readonly occupied: ReadonlyMap<string, string>;
    readonly locked: ReadonlyMap<string, string>;
  };
}

/** Hasil evaluasi detail satu sinyal. */
export interface SignalAspectDetail {
  readonly signalId: string;
  readonly aspect: SignalAspect;
  readonly reason: string;
  /** Batas kecepatan efektif yang diizinkan aspek ini (0 saat merah). */
  readonly maxSpeedKmh: number;
  /** true bila kereta wajib berhenti (merah / KRL saat powerOut). */
  readonly stopRequired: boolean;
  readonly nextRedSignalId: string | null;
  readonly signalDegraded: boolean;
  readonly powerOut: boolean;
}

interface EvalInternal {
  readonly aspect: SignalAspect;
  readonly reason: string;
  readonly nextRedSignalId: string | null;
}

/** Panjang unit & celah kopler (meter) — diselaraskan dengan katalog visual rangkaian. */
const KRL_CAR_SPEC: Record<string, { readonly cab: number; readonly middle: number; readonly gap: number }> = {
  JR205: { cab: 20, middle: 20, gap: 1.5 },
  CLI125: { cab: 22.5, middle: 22, gap: 1.5 },
};
const KAJJ_LOCO_LENGTH_M: Record<string, number> = {
  CC201: 16,
  CC203: 16.5,
  CC206: 19,
};
const KAJJ_COACH_LENGTH_M = 24;
const KAJJ_COACH_GAP_M = 1.4;

/**
 * Panjang rangkaian kereta dinas (meter) termasuk celah kopler — untuk pelepasan blok
 * berbasis ekor dan geser titik acuan saat balik arah (kepala baru = ekor lama).
 * Harus sama dengan `consistTotalLengthM` katalog visual agar posisi visual kontinu.
 */
export function runTrainLengthM(state: GameState, run: {
  readonly kind: string;
  readonly krlUnitId?: string | null;
  readonly coachIds?: ReadonlyArray<string>;
  readonly locomotiveId?: string | null;
}): number {
  if (run.kind === 'krl') {
    const unit = run.krlUnitId ? state.fleet.units[run.krlUnitId] : undefined;
    const cars = unit && unit.formationCars > 0 ? unit.formationCars : 4;
    const spec = KRL_CAR_SPEC[unit?.modelId ?? 'JR205'] ?? KRL_CAR_SPEC.JR205!;
    if (cars <= 1) return spec.cab;
    // Formasi KRL: kabin depan + (cars-2) kereta tengah + kabin belakang.
    return 2 * spec.cab + (cars - 2) * spec.middle + (cars - 1) * spec.gap;
  }
  const coaches = run.coachIds?.length ?? 0;
  const loco = run.locomotiveId ? state.fleet.units[run.locomotiveId] : undefined;
  const locoLen = KAJJ_LOCO_LENGTH_M[loco?.modelId ?? 'CC201'] ?? 16;
  return locoLen + coaches * KAJJ_COACH_LENGTH_M + (coaches > 0 ? coaches * KAJJ_COACH_GAP_M : 0);
}

/**
 * Okupansi blok (probe + dinas aktif):
 *  - HEAD SETS RED: blok yang dilindungi sinyal dianggap terisi begitu KEPALA melewatinya.
 *  - TAIL RELEASES: blok tetap terisi sampai EKOR rangkaian keluar dari blok itu.
 *  - Sadar lajur (fwd/bwd/both) dan blok stasiun (through/platform) yang ber-segmentId null.
 */
export function computeOccupiedBlocks(
  state: GameState,
  excludeTrainId?: string,
): Map<string, string> {
  const map = new Map<string, string>();
  for (const probe of state.signaling.testProbes) {
    if (probe.status === 'arrived') continue;
    map.set(probe.blockId, probe.id);
  }
  const services = state.services;
  if (!services) return map;
  const allBlocks = state.signaling.blocks;
  const blocksBySeg = new Map<string, ReadonlyArray<(typeof allBlocks)[number]>>();
  for (const b of allBlocks) {
    if (!b.segmentId) continue;
    const list = blocksBySeg.get(b.segmentId);
    if (list) (list as Array<(typeof allBlocks)[number]>).push(b);
    else blocksBySeg.set(b.segmentId, [b]);
  }
  const segById = new Map(state.segments.map((sg) => [sg.id, sg]));
  const stationByNode = new Map<string, (typeof state.stations)[number]>();
  for (const st of state.stations) {
    if (st.nodeId) stationByNode.set(st.nodeId, st);
  }
  const markStationBlocks = (
    stationId: string,
    lane: 'fwd' | 'bwd',
    run: ServiceRun,
    markAllWhenUnassigned: boolean,
  ): void => {
    const assignedRaw = run.stationTracks?.[stationId];
    let assigned = typeof assignedRaw === 'number' ? assignedRaw : null;
    const candidates = allBlocks.filter(
      (b) =>
        b.stationId === stationId &&
        (b.kind === 'through' || b.kind === 'platform') &&
        (b.lane === lane || b.lane === 'both'),
    );
    if (assigned === null) {
      const stop = run.pathStops?.find((p) => p.stationId === stationId);
      if (stop) {
        assigned = stop.isStop
          ? 0
          : candidates.some((b) => b.kind === 'through')
            ? -1
            : 0;
      }
    }
    if (assigned === null && !markAllWhenUnassigned) return;
    if (assigned === null) {
      for (const b of candidates) map.set(b.id, run.id);
      return;
    }
    if (assigned === -1) {
      const through = candidates.filter((b) => b.kind === 'through');
      const target = through.length > 0 ? through : candidates.filter((b) => b.kind === 'platform' && b.index === 0);
      for (const b of target) map.set(b.id, run.id);
      return;
    }
    let platform = candidates.filter((b) => b.kind === 'platform' && b.index === assigned);
    if (platform.length === 0) platform = candidates.filter((b) => b.kind === 'platform');
    for (const b of platform) map.set(b.id, run.id);
  };
  // 4B3-FIX4 (e): okupansi HANYA pada rentang [tail, head] nyata tanpa toleransi
  // ke depan. Toleransi lama (+0,35 m kepala & ±0,5 m batas blok) membuat blok
  // berikutnya terisi ~0,85 m SEBELUM kepala melewati tiang → Sinyal blok/entry
  // self-block & pengereman palsu (kereta mandek tepat di depan sinyal hijau).
  const EPS = 1e-6;
  const HALF = STATION_PLATFORM_HALF_ARC_M;
  const CLEARANCE = STATION_BLOCK_CLEARANCE_M;
  for (const run of Object.values(services.activeRuns)) {
    if (excludeTrainId !== undefined && run.id === excludeTrainId) continue;
    const dirSign: 1 | -1 = run.directionArc === -1 ? -1 : 1;
    const head = run.pathArcM;
    const lenM = runTrainLengthM(state, run);
    const tail = dirSign === 1 ? Math.max(0, head - lenM) : Math.min(run.pathLengthM, head + lenM);
    const lo = Math.min(head, tail);
    const hi = Math.max(head, tail);
    const legacyStations = !runUsesStationBlocks(run);
    const stationTouches: Array<{ readonly stationId: string; readonly arc: number; readonly lane: 'fwd' | 'bwd' }> = [];
    const seenTouch = new Set<string>();
    const addTouch = (nodeId: string, arc: number, lane: 'fwd' | 'bwd'): void => {
      const st = stationByNode.get(nodeId);
      if (!st) return;
      const key = `${st.id}@${arc.toFixed(2)}@${lane}`;
      if (seenTouch.has(key)) return;
      seenTouch.add(key);
      stationTouches.push({ stationId: st.id, arc, lane });
    };
    for (const step of run.pathSegments) {
      const stepLo = step.startArcM;
      const stepHi = step.endArcM;
      const seg = segById.get(step.segmentId);
      if (!seg) continue;
      const lane: 'fwd' | 'bwd' =
        dirSign === -1 ? (step.dir === 'fwd' ? 'bwd' : 'fwd') : step.dir;
      const span = stepHi - stepLo;
      const originNode =
        dirSign === 1
          ? step.dir === 'fwd'
            ? seg.fromNodeId
            : seg.toNodeId
          : step.dir === 'fwd'
            ? seg.toNodeId
            : seg.fromNodeId;
      const destNode =
        dirSign === 1
          ? step.dir === 'fwd'
            ? seg.toNodeId
            : seg.fromNodeId
          : step.dir === 'fwd'
            ? seg.fromNodeId
            : seg.toNodeId;
      const originArc = dirSign === 1 ? stepLo : stepHi;
      const destArc = dirSign === 1 ? stepHi : stepLo;
      addTouch(originNode, originArc, lane);
      addTouch(destNode, destArc, lane);
      const a0 = Math.max(lo, stepLo);
      const a1 = Math.min(hi, stepHi);
      // Overlap NYATA (> 0): titik sentuh di batas langkah tidak boleh menandai blok
      // segmen berikutnya terisi saat kereta masih berdiri di peron stasiun.
      if (a1 > a0 + EPS && span > 1e-9) {
        const segLen = Math.max(0.001, seg.lengthM);
        const localMin =
          dirSign === 1 ? ((a0 - stepLo) / span) * segLen : ((stepHi - a1) / span) * segLen;
        const localMax =
          dirSign === 1 ? ((a1 - stepLo) / span) * segLen : ((stepHi - a0) / span) * segLen;
        for (const b of blocksBySeg.get(step.segmentId) ?? []) {
          if (b.lane !== lane && b.lane !== 'both') continue;
          const blo = Math.min(b.startOffsetM, b.endOffsetM);
          const bhi = Math.max(b.startOffsetM, b.endOffsetM);
          if (localMax >= blo - EPS && localMin <= bhi + EPS) map.set(b.id, run.id);
        }
      }
      if (legacyStations) {
        // 4B3-FIX7 — kompatibilitas save/test lama tanpa `stationTracks`: perilaku lama
        // (HEAD SETS RED saat kepala/node dilintasi, TAIL RELEASES saat ekor melewatinya).
        if (destArc >= lo - EPS && destArc <= hi + EPS) {
          const st = stationByNode.get(destNode);
          if (st) markStationBlocks(st.id, lane, run, true);
        }
        if (originArc >= lo - EPS && originArc <= hi + EPS) {
          const st = stationByNode.get(originNode);
          if (st) markStationBlocks(st.id, lane, run, true);
        }
      }
    }
    if (!legacyStations) {
      for (const touch of stationTouches) {
        // Zona blok peron [tengah − H, tengah + H] diperpanjang clearance di sisi keluar.
        const zoneLo = dirSign === 1 ? touch.arc - HALF : touch.arc - HALF - CLEARANCE;
        const zoneHi = dirSign === 1 ? touch.arc + HALF + CLEARANCE : touch.arc + HALF;
        if (hi < zoneLo - EPS || lo > zoneHi + EPS) continue;
        markStationBlocks(touch.stationId, touch.lane, run, false);
      }
    }
  }
  return map;
}

/** Blok yang dikunci rute aktif (firstReservedIndex..reservedUpToIndex) → trainId. */
function lockedBlocks(state: GameState): ReadonlyMap<string, string> {
  const map = new Map<string, string>();
  for (const route of state.signaling.routes) {
    if (route.status !== 'active') continue;
    const lo = Math.max(0, route.firstReservedIndex);
    const hi = Math.min(route.steps.length - 1, route.reservedUpToIndex);
    for (let i = lo; i <= hi; i += 1) {
      const step = route.steps[i];
      if (step && !map.has(step.blockId)) map.set(step.blockId, route.trainId);
    }
  }
  return map;
}

function isBlockBlocked(
  blockId: string,
  occupied: ReadonlyMap<string, string>,
  locked: ReadonlyMap<string, string>,
  ctx: SignalAspectContext,
): boolean {
  // 4B3-FIX4 (d): OKUPANSI selalu memblokir, termasuk rangkaian sendiri. Dahulu `occ ===
  // ctx.trainId` diabaikan sehingga sinyal tidak pernah merah setelah KEPALA lewat (entry/
  // through/block) dan blok baru dilepas saat kereta lain datang. Hanya KUNCI RUTE sendiri
  // yang diabaikan (anti self-block saat mendekat sebelum tiang).
  if (occupied.get(blockId) !== undefined) return true;
  if (ctx.ignoreRoutes) return false;
  const lock = locked.get(blockId);
  if (lock !== undefined && lock !== ctx.trainId) return true;
  return false;
}

/** Apakah segmen dari sinyal berada di area signalDegraded aktif. */
export function activeDegradedAreaForSegment(
  state: GameState,
  segmentId: string | null,
): SignalDegradedArea | null {
  if (!segmentId) return null;
  for (const area of state.signaling.signalDegradedAreas) {
    if (area.status !== 'active') continue;
    if (area.affectedSegmentIds.includes(segmentId)) return area;
  }
  return null;
}

/** Apakah ada area signalDegraded aktif yang mencakup stasiun. */
export function activeDegradedAreaForStation(
  state: GameState,
  stationId: string | null,
): SignalDegradedArea | null {
  if (!stationId) return null;
  const st = state.stations.find((s) => s.id === stationId);
  if (!st) return null;
  const touching = state.segments
    .filter((seg) => seg.fromNodeId === st.nodeId || seg.toNodeId === st.nodeId)
    .map((seg) => seg.id);
  for (const area of state.signaling.signalDegradedAreas) {
    if (area.status !== 'active') continue;
    if (area.affectedSegmentIds.some((id) => touching.includes(id))) return area;
  }
  return null;
}

function signalPowerOut(state: GameState, signal: Signal): boolean {
  if (!Array.isArray(signal.governedBlockIds)) return false;
  for (const blockId of signal.governedBlockIds) {
    const block = state.signaling.blocks.find((b) => b.id === blockId);
    if (!block?.segmentId) continue;
    if (isSegmentElectrifiedUnpowered(state, block.segmentId)) return true;
  }
  return false;
}

function signalDegradedAuto(state: GameState, signal: Signal): boolean {
  if (!Array.isArray(signal.governedBlockIds)) return true;
  for (const blockId of signal.governedBlockIds) {
    const block = state.signaling.blocks.find((b) => b.id === blockId);
    if (block?.segmentId && activeDegradedAreaForSegment(state, block.segmentId)) return true;
  }
  if (activeDegradedAreaForStation(state, signal.stationId)) return true;
  return false;
}

// ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
// 4B3-FIX7 — siklus sinyal stasiun deterministik (tidak acak, tidak loncat):
//   mendekat berhenti → Sinyal masuk KUNING, Sinyal keluar MERAH;
//   kepala lewat Sinyal masuk → masuk MERAH seketika (okupansi sendiri);
//   dwell → masuk MERAH + keluar MERAH;
//   keberangkatan → keluar MERAH → KUNING (departing_prepare ~2,5 dtk) → HIJAU
//   (departing_clear) → bergerak; kepala lewat keluar → keluar MERAH; ekor lewat
//   blok peron + clearance → masuk KUNING lalu HIJAU.
// ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━

/** Info posisi stasiun pada lintasan run: arc tengah peron, lajur jelajah & arah arc. */
export interface RunStationArcInfo {
  readonly arc: number;
  readonly lane: 'fwd' | 'bwd';
  readonly dirSign: 1 | -1;
  readonly assignedK: number | null;
}

/** Apakah run memakai semantik blok peron baru (punya `pathStops`/`stationTracks`). */
export function runUsesStationBlocks(run: ServiceRun): boolean {
  if (run.stationTracks != null) return true;
  return (run.pathStops?.length ?? 0) > 0;
}

/** Jalur peron efektif run untuk satu stasiun (fallback dari `pathStops` untuk save lama). */
export function runAssignedTrackForStation(
  state: GameState,
  run: ServiceRun,
  stationId: string,
  lane: 'fwd' | 'bwd',
): number | null {
  const raw = run.stationTracks?.[stationId];
  if (typeof raw === 'number') return raw;
  const stop = run.pathStops?.find((p) => p.stationId === stationId);
  if (!stop) return null;
  if (stop.isStop) return 0;
  const hasThrough = state.signaling.blocks.some(
    (b) => b.stationId === stationId && b.kind === 'through' && (b.lane === lane || b.lane === 'both'),
  );
  return hasThrough ? -1 : 0;
}

/** Arc node stasiun (tengah peron) pada lintasan run (sisi datang diutamakan) + lajur & arah. */
export function runStationNodeArc(
  state: GameState,
  run: ServiceRun,
  stationId: string,
): RunStationArcInfo | null {
  const station = state.stations.find((st) => st.id === stationId);
  if (!station?.nodeId) return null;
  const nodeId = station.nodeId;
  const dirSign: 1 | -1 = run.directionArc === -1 ? -1 : 1;
  const segById = new Map(state.segments.map((seg) => [seg.id, seg]));
  let originHit: { arc: number; lane: 'fwd' | 'bwd' } | null = null;
  for (const step of run.pathSegments) {
    const seg = segById.get(step.segmentId);
    if (!seg) continue;
    const lane: 'fwd' | 'bwd' =
      dirSign === 1 ? step.dir : step.dir === 'fwd' ? 'bwd' : 'fwd';
    const originNode =
      dirSign === 1
        ? step.dir === 'fwd'
          ? seg.fromNodeId
          : seg.toNodeId
        : step.dir === 'fwd'
          ? seg.toNodeId
          : seg.fromNodeId;
    const destNode =
      dirSign === 1
        ? step.dir === 'fwd'
          ? seg.toNodeId
          : seg.fromNodeId
        : step.dir === 'fwd'
          ? seg.fromNodeId
          : seg.toNodeId;
    const originArc = dirSign === 1 ? step.startArcM : step.endArcM;
    const destArc = dirSign === 1 ? step.endArcM : step.startArcM;
    if (destNode === nodeId) {
      return {
        arc: destArc,
        lane,
        dirSign,
        assignedK: runAssignedTrackForStation(state, run, stationId, lane),
      };
    }
    if (originNode === nodeId && originHit === null) originHit = { arc: originArc, lane };
  }
  if (!originHit) return null;
  return {
    arc: originHit.arc,
    lane: originHit.lane,
    dirSign,
    assignedK: runAssignedTrackForStation(state, run, stationId, originHit.lane),
  };
}

/** Arc tiang sinyal stasiun pada lintasan run (entry di mulut datang, exit/through di ujung pergi). */
export function stationSignalMastArcOnRun(
  state: GameState,
  run: ServiceRun,
  stationId: string,
  kind: SignalKind,
): number | null {
  const info = runStationNodeArc(state, run, stationId);
  if (!info) return null;
  const half = STATION_PLATFORM_HALF_ARC_M;
  if (kind === 'entry') return info.arc - info.dirSign * half;
  return info.arc + info.dirSign * half;
}

/** Indeks jalur peron dari id sinyal keluar (`sig-exit-...-fwd-2` → 2; tanpa angka → 0). */
function exitSignalPlatformK(signalId: string): number {
  const tail = signalId.slice(signalId.lastIndexOf('-') + 1);
  const parsed = Number.parseInt(tail, 10);
  return Number.isFinite(parsed) && `${parsed}` === tail ? parsed : 0;
}

interface ExitHoldCtx {
  readonly degraded: boolean;
  readonly powerOut: boolean;
  readonly trainClass: TrainClass;
}

function exitGovernedBlocked(
  state: GameState,
  sig: Signal,
  occupied: ReadonlyMap<string, string>,
  ignoreRunId?: string,
): boolean {
  if (sig.governedBlockIds.length === 0) return true;
  for (const bid of sig.governedBlockIds) {
    const block = state.signaling.blocks.find((b) => b.id === bid);
    if (!block) return true;
    const owner = occupied.get(bid);
    if (owner !== undefined && owner !== ignoreRunId) return true;
  }
  return false;
}

/** Sinyal masuk wajib MERAH selama rangkaian yang berhenti masih menempati blok peronnya. */
function stationEntryBlockedByRun(
  state: GameState,
  sig: Signal,
  occupied: ReadonlyMap<string, string>,
): boolean {
  const stationId = sig.stationId;
  if (!stationId) return false;
  const runs = state.services?.activeRuns ?? {};
  for (const run of Object.values(runs)) {
    if (run.nextStopStationId !== stationId && run.lastPassedStationId !== stationId) continue;
    const info = runStationNodeArc(state, run, stationId);
    if (!info || info.lane !== sig.lane) continue;
    const stop = run.pathStops?.find((p) => p.stationId === stationId);
    if (!stop || !stop.isStop) continue;
    const assigned = info.assignedK;
    if (assigned === null || assigned < 0) continue;
    const platform = state.signaling.blocks.find(
      (b) =>
        b.stationId === stationId &&
        b.kind === 'platform' &&
        b.index === assigned &&
        (b.lane === sig.lane || b.lane === 'both'),
    );
    if (platform && occupied.has(platform.id)) return true;
  }
  return false;
}

/**
 * Aspek Sinyal keluar jalur peron menurut siklus stasiun — null = evaluasi normal.
 * Merah saat kereta mendekat/berhenti/meninggalkan; kuning HANYA pada `departing_prepare`
 * (persiapan keberangkatan) dan hijau pada `departing_clear` — keduanya hanya bila blok
 * yang dijaga bebas & tanpa gangguan; bila terisi/gangguan tetap MERAH.
 */
function stationExitHold(
  state: GameState,
  sig: Signal,
  occupied: ReadonlyMap<string, string>,
  ctx: ExitHoldCtx,
): EvalInternal | null {
  const stationId = sig.stationId;
  if (!stationId || (sig.kind !== 'exit' && sig.kind !== 'through')) return null;
  // Sinyal langsung (through) melayani jalur langsung — tidak ikut siklus peron.
  if (sig.kind === 'through') return null;
  const sigK = exitSignalPlatformK(sig.id);
  const runs = state.services?.activeRuns ?? {};
  for (const run of Object.values(runs)) {
    const atStation =
      run.nextStopStationId === stationId || run.lastPassedStationId === stationId;
    if (!atStation) continue;
    const info = runStationNodeArc(state, run, stationId);
    if (!info || info.lane !== sig.lane) continue;
    const stop = run.pathStops?.find((p) => p.stationId === stationId);
    const stopsHere = stop?.isStop === true;
    const assigned = info.assignedK;
    // Jalur langsung (assigned -1) tidak pernah menahan Sinyal keluar peron.
    if (assigned === -1) continue;
    if (assigned === null) continue;
    if (assigned !== sigK) continue;
    // Stasiun yang hanya dilewati (tidak berhenti) tidak mengikuti siklus tahan peron.
    if (
      !stopsHere &&
      run.phase !== 'dwelling' &&
      run.phase !== 'departing' &&
      run.phase !== 'departing_prepare' &&
      run.phase !== 'departing_clear' &&
      run.phase !== 'turning_around'
    ) {
      continue;
    }
    const legacyMasts = run.stationTracks == null && (run.pathStops?.length ?? 0) === 0;
    const exitArc = legacyMasts
      ? info.arc
      : info.arc + info.dirSign * STATION_PLATFORM_HALF_ARC_M;
    const head = run.pathArcM;
    const len = runTrainLengthM(state, run);
    const tail = info.dirSign === 1 ? head - len : head + len;
    const passedExit =
      info.dirSign === 1 ? head >= exitArc - 1e-6 : head <= exitArc + 1e-6;
    const clearedExit =
      info.dirSign === 1
        ? tail >= exitArc + STATION_BLOCK_CLEARANCE_M - 1e-6
        : tail <= exitArc - STATION_BLOCK_CLEARANCE_M + 1e-6;
    const faulted = ctx.degraded || (ctx.powerOut && ctx.trainClass === 'KRL');
    if (passedExit && !clearedExit) {
      return { aspect: 'red', reason: 'exit-passed', nextRedSignalId: null };
    }
    if (run.phase === 'dwelling' || run.phase === 'turning_around' || run.phase === 'coupling') {
      return { aspect: 'red', reason: 'platform-hold', nextRedSignalId: null };
    }
    if (run.phase === 'departing' || run.phase === 'departing_prepare') {
      if (faulted) return { aspect: 'red', reason: 'signal-fault-hold', nextRedSignalId: null };
      if (exitGovernedBlocked(state, sig, occupied, run.id)) {
        return { aspect: 'red', reason: 'platform-occupied', nextRedSignalId: null };
      }
      return { aspect: 'yellow', reason: 'departing-prepare', nextRedSignalId: null };
    }
    if (run.phase === 'departing_clear') {
      if (faulted) return { aspect: 'red', reason: 'signal-fault-hold', nextRedSignalId: null };
      if (exitGovernedBlocked(state, sig, occupied, run.id)) {
        return { aspect: 'red', reason: 'platform-occupied', nextRedSignalId: null };
      }
      return { aspect: 'green', reason: 'departing-clear', nextRedSignalId: null };
    }
    // Mendekat untuk berhenti di jalur belok → Sinyal keluar MERAH sampai jadwal berangkat.
    if (run.nextStopStationId === stationId && stopsHere) {
      return { aspect: 'red', reason: 'approach-hold', nextRedSignalId: null };
    }
    // Baru berangkat (sebelum tiang keluar) → hijau; setelah lewat tiang ditahan merah di atas.
    if (run.lastPassedStationId === stationId && !passedExit) {
      if (faulted) return { aspect: 'red', reason: 'signal-fault-hold', nextRedSignalId: null };
      if (exitGovernedBlocked(state, sig, occupied, run.id)) {
        return { aspect: 'red', reason: 'platform-occupied', nextRedSignalId: null };
      }
      return { aspect: 'green', reason: 'departing-clear', nextRedSignalId: null };
    }
  }
  return null;
}

/**
 * Penurunan aspek Sinyal masuk: kuning selama ada run yang mendekat untuk BERHENTI di
 * stasiun ini (jalur belok), atau selama Sinyal keluar jalur yang baru ditinggalkan masih
 * merah (pelepasan blok peron/koridor pertama). Bila normalnya MERAH, tetap MERAH.
 */
function entryStationEngagement(
  state: GameState,
  sig: Signal,
  occupied: ReadonlyMap<string, string>,
  evalAspectOf?: (signalId: string) => EvalInternal | null,
): EvalInternal | null {
  const stationId = sig.stationId;
  if (!stationId || sig.kind !== 'entry') return null;
  const lane: 'fwd' | 'bwd' = sig.lane === 'bwd' ? 'bwd' : 'fwd';
  const runs = state.services?.activeRuns ?? {};
  for (const run of Object.values(runs)) {
    const info = runStationNodeArc(state, run, stationId);
    if (!info || info.lane !== lane) continue;
    const stop = run.pathStops?.find((p) => p.stationId === stationId);
    if (!stop || !stop.isStop) continue;
    const legacyMasts = run.stationTracks == null && (run.pathStops?.length ?? 0) === 0;
    const half = STATION_PLATFORM_HALF_ARC_M;
    const entryArc = legacyMasts ? info.arc : info.arc - info.dirSign * half;
    const head = run.pathArcM;
    const beforeEntry = info.dirSign === 1 ? head < entryArc : head > entryArc;
    const distToEntry = Math.abs(head - entryArc);
    if (run.nextStopStationId === stationId && beforeEntry && distToEntry <= STATION_APPROACH_HOLD_M) {
      return { aspect: 'yellow', reason: 'stop-approach', nextRedSignalId: null };
    }
    // Pelepasan: selama Sinyal keluar jalur peron ini masih MERAH (ekor belum lepas blok
    // koridor pertama / tiang keluar), Sinyal masuk tetap KUNING — tidak hijau dini.
    if (
      run.lastPassedStationId === stationId ||
      run.phase === 'dwelling' ||
      run.phase === 'departing' ||
      run.phase === 'departing_prepare' ||
      run.phase === 'departing_clear' ||
      run.phase === 'turning_around'
    ) {
      const k = info.assignedK !== null && info.assignedK >= 0 ? info.assignedK : 0;
      const exitId = stationExitSignalId(stationId, lane, k);
      const exitEval = evalAspectOf ? evalAspectOf(exitId) : null;
      if (exitEval && exitEval.aspect === 'red') {
        return { aspect: 'yellow', reason: 'departure-clearing', nextRedSignalId: exitId };
      }
    }
  }
  // Blok koridor pertama setelah peron masih ditempati kereta yang baru berangkat → kuning.
  const exit0Id = stationExitSignalId(stationId, lane, 0);
  const exit0 = state.signaling.signals.find((s) => s.id === exit0Id);
  const firstAfterId = exit0?.protectedBlockId ?? exit0?.governedBlockIds[0] ?? null;
  if (firstAfterId && occupied.has(firstAfterId)) {
    return { aspect: 'yellow', reason: 'departure-clearing', nextRedSignalId: null };
  }
  return null;
}

const SIGNAL_KIND_ORDER: Record<SignalKind, number> = {
  entry: 0,
  block: 1,
  exit: 2,
  through: 3,
};

/**
 * Evaluasi detail satu sinyal (murni).
 * Aturan:
 * - Blok yang dilindungi ditempati kereta lain / dikunci rute lain → MERAH.
 * - Sinyal keluar/langsung tanpa blok (ujung buffer) → MERAH.
 * - Sinyal berikutnya (kaskade 350 m) MERAH → KUNING.
 * - Entry: semua cabang terblokir → MERAH; ada cabang bebas yang keluarannya hijau → HIJAU;
 *   selain itu (exit/langsung merah atau cabang terblokir) → KUNING.
 * - powerOut: KRL → MERAH (wajib berhenti); KAJJ diesel → aspek normal, batas 40 km/j.
 * - signalDegraded: hijau diturunkan menjadi kuning, batas 40 km/j.
 */
/**
 * 4B3-FIX4 (d): cari kereta pemilik rute yang melewati sinyal ini. Snapshot & SimHost
 * memanggil computeAllSignalAspects TANPA ctx; tanpa inferensi ini, kunci rute kereta
 * sendiri terbaca sebagai "rute asing" sehingga Sinyal langsung/block merah palsu
 * (self-block) dan aspek tidak pernah hijau normal.
 */
function routeOwningSignal(state: GameState, signalId: string): SignalRoute | undefined {
  const sig = state.signaling.signals.find((s) => s.id === signalId);
  if (!sig) return undefined;
  const routes = state.signaling.routes
    .filter((r) => r.status === 'active' || r.status === 'pending')
    .sort((a, b) => a.requestedAtTick - b.requestedAtTick || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  if (routes.length === 0) return undefined;
  const direct = routes.find((r) => r.steps.some((step) => step.signalId === signalId));
  if (direct) return direct;
  const relevant = sig.kind === 'entry' ? sig.branchBlockIds : sig.governedBlockIds;
  return routes.find((r) => relevant.some((blockId) => r.steps.some((step) => step.blockId === blockId)));
}

export function evaluateSignalAspect(
  state: GameState,
  signalId: string,
  ctx: SignalAspectContext = {},
  cache?: Map<string, EvalInternal>,
  visiting?: Set<string>,
): SignalAspectDetail {
  const signalById = new Map(state.signaling.signals.map((s) => [s.id, s]));
  const occupied = ctx.precomputed?.occupied ?? computeOccupiedBlocks(state);
  const locked = ctx.precomputed?.locked ?? lockedBlocks(state);
  const memo = cache ?? new Map<string, EvalInternal>();
  const stack = visiting ?? new Set<string>();
  const trainClass: TrainClass =
    ctx.trainClass ?? (ctx.propulsion === 'diesel' ? 'KAJJ' : ctx.propulsion === 'electric' ? 'KRL' : 'KRL');

  // Rute aktif kereta (bila diketahui): sinyal di luar rute tersebut wajib merah.
  const trainRoute: SignalRoute | undefined =
    ctx.targetRouteId !== undefined
      ? state.signaling.routes.find((r) => r.id === ctx.targetRouteId)
      : ctx.trainId !== undefined
        ? state.signaling.routes.find(
            (r) =>
              r.trainId === ctx.trainId &&
              (r.status === 'active' || r.status === 'pending' || r.status === 'released'),
          )
        : ctx.inferOwnRoute
          ? routeOwningSignal(state, signalId)
          : undefined;
  const routeOnSignal = (sig: Signal): boolean => {
    if (!trainRoute) return true;
    const relevant = sig.kind === 'entry' ? sig.branchBlockIds : sig.governedBlockIds;
    if (!Array.isArray(relevant) || relevant.length === 0) return true;
    return relevant.some((blockId) => trainRoute.steps.some((step) => step.blockId === blockId));
  };
  const missingTargetRoute = ctx.targetRouteId !== undefined && trainRoute === undefined;
  // Evaluasi untuk rute target memakai kereta pemilik rute sebagai "diri sendiri".
  const evalCtx: SignalAspectContext =
    ctx.trainId === undefined && trainRoute !== undefined ? { ...ctx, trainId: trainRoute.trainId } : ctx;

  const evalRec = (id: string): EvalInternal => {
    const cached = memo.get(id);
    if (cached) return cached;
    const sig = signalById.get(id);
    if (!sig) {
      const res: EvalInternal = { aspect: 'red', reason: 'missing-signal', nextRedSignalId: null };
      memo.set(id, res);
      return res;
    }
    if (stack.has(id)) {
      return { aspect: 'yellow', reason: 'cascade-cycle', nextRedSignalId: null };
    }
    stack.add(id);
    const result = computeForSignal(sig);
    stack.delete(id);
    memo.set(id, result);
    return result;
  };

  const computeForSignal = (sig: Signal): EvalInternal => {
    // 4B3-FIX7 fail-safe: sinyal dengan struktur rusak/tak terdefinisi = MERAH.
    if (
      !Array.isArray(sig.governedBlockIds) ||
      !Array.isArray(sig.nextSignalIds) ||
      !Array.isArray(sig.branchBlockIds)
    ) {
      return { aspect: 'red', reason: 'signal-fault', nextRedSignalId: null };
    }
    const powerOut = ctx.powerOut ?? signalPowerOut(state, sig);
    if (powerOut && trainClass === 'KRL') {
      return { aspect: 'red', reason: 'power-out-krl', nextRedSignalId: null };
    }
    const degraded = ctx.signalDegraded ?? signalDegradedAuto(state, sig);

    // 4B3-FIX7 — siklus deterministik Sinyal keluar jalur peron stasiun.
    const exitHold = stationExitHold(state, sig, occupied, { degraded, powerOut, trainClass });
    if (exitHold) return exitHold;

    if (sig.kind === 'entry') {
      if (stationEntryBlockedByRun(state, sig, occupied)) {
        return { aspect: 'red', reason: 'block-occupied', nextRedSignalId: null };
      }
      const branches = sig.branchBlockIds;
      // Blok penjaga (mis. leher akses depo): tercantum di governedBlockIds namun bukan cabang
      // → wajib bebas, bila terisi/terkunci sinyal masuk MERAH.
      for (const guardId of sig.governedBlockIds) {
        if (branches.includes(guardId)) continue;
        if (isBlockBlocked(guardId, occupied, locked, evalCtx)) {
          return { aspect: 'red', reason: 'lead-occupied', nextRedSignalId: null };
        }
      }
      if (branches.length === 0) return { aspect: 'red', reason: 'no-branch', nextRedSignalId: null };
      const freeBranchIndexes: number[] = [];
      branches.forEach((blockId, index) => {
        if (!isBlockBlocked(blockId, occupied, locked, evalCtx)) freeBranchIndexes.push(index);
      });
      if (freeBranchIndexes.length === 0) return { aspect: 'red', reason: 'block-occupied', nextRedSignalId: null };
      let anyAvailable = false;
      let firstRedNext: string | null = null;
      let firstRedReason: string | null = null;
      for (const index of freeBranchIndexes) {
        const nextId = sig.nextSignalIds[index];
        if (!nextId) {
          if (firstRedNext === null) firstRedReason = 'no-exit-signal';
          continue;
        }
        const nextEval = evalRec(nextId);
        // S_next kuning atau hijau sama-sama berarti cabang tersedia; hanya merah yang menahan.
        if (nextEval.aspect !== 'red') anyAvailable = true;
        else if (firstRedNext === null) {
          firstRedNext = nextId;
          firstRedReason = nextEval.reason;
        }
      }
      if (anyAvailable) {
        if (degraded) return { aspect: 'yellow', reason: 'signal-degraded', nextRedSignalId: firstRedNext };
        return { aspect: 'green', reason: 'clear', nextRedSignalId: null };
      }
      return {
        aspect: 'yellow',
        reason: firstRedNext ? 'exit-red' : firstRedReason ?? 'branch-caution',
        nextRedSignalId: firstRedNext,
      };
    }

    // block / exit / through
    if (sig.governedBlockIds.length === 0) {
      return { aspect: 'red', reason: 'buffer', nextRedSignalId: null };
    }
    for (const blockId of sig.governedBlockIds) {
      if (isBlockBlocked(blockId, occupied, locked, evalCtx)) {
        return { aspect: 'red', reason: 'block-occupied', nextRedSignalId: null };
      }
    }
    // Blok berikutnya (B2) & sinyal penerus: override pengujian atau transisi state normal.
    let nextSignalIds: ReadonlyArray<string> = sig.nextSignalIds;
    let hasNextBlock = sig.nextSignalIds.length > 0;
    if (ctx.nextBlockOverride !== undefined) {
      const overrideId = ctx.nextBlockOverride;
      const overrideBlock = overrideId === '' ? undefined : state.signaling.blocks.find((b) => b.id === overrideId);
      hasNextBlock = overrideBlock !== undefined;
      if (!overrideBlock) {
        nextSignalIds = [];
      } else {
        const protecting = state.signaling.signals.find(
          (s) => s.id !== sig.id && (s.governedBlockIds.includes(overrideId) || s.branchBlockIds.includes(overrideId)),
        );
        if (isBlockBlocked(overrideId, occupied, locked, evalCtx)) {
          return { aspect: 'yellow', reason: 'next-block-occupied', nextRedSignalId: protecting?.id ?? null };
        }
        nextSignalIds = protecting ? [protecting.id] : [];
      }
    }
    let firstRedNext: string | null = null;
    for (const nextId of nextSignalIds) {
      const nextEval = evalRec(nextId);
      if (nextEval.aspect === 'red' && firstRedNext === null) firstRedNext = nextId;
    }
    if (firstRedNext) {
      return { aspect: 'yellow', reason: 'next-red', nextRedSignalId: firstRedNext };
    }
    if (degraded) return { aspect: 'yellow', reason: 'signal-degraded', nextRedSignalId: null };
    // B2 tidak ada (ujung buffer / ujung jalur) → wajib kuning (siap berhenti).
    if (!hasNextBlock) {
      return { aspect: 'yellow', reason: 'buffer-ahead', nextRedSignalId: null };
    }
    // S_next kuning atau hijau keduanya berarti jalur depan aman → hijau (kaskade 3-aspek).
    return { aspect: 'green', reason: 'clear', nextRedSignalId: null };
  };

  const sig = signalById.get(signalId);
  if (!sig) {
    return {
      signalId,
      aspect: 'red',
      reason: 'missing-signal',
      maxSpeedKmh: 0,
      stopRequired: true,
      nextRedSignalId: null,
      signalDegraded: false,
      powerOut: false,
    };
  }
  const powerOut = ctx.powerOut ?? signalPowerOut(state, sig);
  const degraded = ctx.signalDegraded ?? signalDegradedAuto(state, sig);
  // Aturan rute aktif hanya berlaku untuk sinyal yang ditanyakan (bukan kaskade sinyal hilir).
  let routeReason: string | null = null;
  if (missingTargetRoute) routeReason = 'missing-route';
  else if (!routeOnSignal(sig)) routeReason = 'not-on-route';
  let evaluated: EvalInternal = routeReason
    ? { aspect: 'red', reason: routeReason, nextRedSignalId: null }
    : evalRec(signalId);
  // 4B3-FIX7 — Sinyal masuk: kuning saat ada kereta mendekat untuk berhenti / selama
  // pelepasan blok koridor pertama setelah peron (tidak pernah HIJAU dini).
  if (!routeReason && sig.kind === 'entry' && sig.stationId) {
    const engagement = entryStationEngagement(state, sig, occupied, (id) => evalRec(id));
    if (engagement && evaluated.aspect === 'green') evaluated = engagement;
  }
  let maxSpeedKmh = sig.speedLimitKmh;
  if (degraded) maxSpeedKmh = Math.min(maxSpeedKmh, SIGNAL_DEGRADED_MAX_SPEED_KMH);
  if (powerOut && trainClass !== 'KRL') maxSpeedKmh = Math.min(maxSpeedKmh, DIESEL_POWER_OUT_MAX_KMH);
  if (evaluated.aspect === 'red') maxSpeedKmh = 0;
  return {
    signalId,
    aspect: evaluated.aspect,
    reason: evaluated.reason,
    maxSpeedKmh: Math.max(0, Math.round(maxSpeedKmh)),
    stopRequired: evaluated.aspect === 'red',
    nextRedSignalId: evaluated.nextRedSignalId,
    signalDegraded: degraded,
    powerOut,
  };
}

/** Aspek murni satu sinyal: 'red' | 'yellow' | 'green'. */
export function computeSignalAspect(state: GameState, signalId: string, ctx: SignalAspectContext = {}): SignalAspect {
  return evaluateSignalAspect(state, signalId, ctx).aspect;
}

/** Evaluasi seluruh sinyal sekaligus (satu cache & okupansi dihitung sekali; deterministik & murni). */
export function computeAllSignalAspects(
  state: GameState,
  ctx: SignalAspectContext = {},
): Readonly<Record<string, SignalAspectDetail>> {
  const cache = new Map<string, EvalInternal>();
  const precomputed = ctx.precomputed ?? { occupied: computeOccupiedBlocks(state), locked: lockedBlocks(state) };
  const sharedCtx: SignalAspectContext = { ...ctx, precomputed };
  const result: Record<string, SignalAspectDetail> = {};
  const sorted = [...state.signaling.signals].sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  for (const sig of sorted) {
    result[sig.id] = evaluateSignalAspect(state, sig.id, sharedCtx, cache);
  }
  return result;
}

/** Peta ringkas signalId → aspek (untuk snapshot). */
export function computeSignalView(
  state: GameState,
  ctx: SignalAspectContext = {},
): Readonly<Record<string, SignalAspect>> {
  const detail = computeAllSignalAspects(state, ctx);
  const view: Record<string, SignalAspect> = {};
  for (const [id, d] of Object.entries(detail)) view[id] = d.aspect;
  return view;
}

/** Urutan prioritas jenis sinyal (untuk pengurutan tampilan). */
export function signalKindRank(kind: SignalKind): number {
  return SIGNAL_KIND_ORDER[kind];
}
