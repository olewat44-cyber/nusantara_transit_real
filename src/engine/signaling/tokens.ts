/**
 * signaling/tokens.ts — Token Blok untuk seksi single track (SYS-06, Q-31).
 *
 * Aturan: satu seksi single track hanya boleh dimiliki satu kereta pada satu waktu.
 * Kebijakan persilangan (`auto` / `prefer-fwd` / `prefer-bwd`) hanya menjadi tie-break
 * saat seksi bebas dan ada kereta dari arah yang diprioritaskan sedang menunggu.
 * Murni & deterministik.
 */

import { appendSignalingEvent } from '../events/faults';
import type { CrossingPolicy, GameState, SignalRoute, SingleTrackSection } from '../types';

export interface TokenResult {
  readonly ok: boolean;
  readonly state: GameState;
  readonly error?: string;
}

/** Cari seksi single track berdasarkan blok atau segmen. */
export function findSectionByBlock(state: GameState, blockId: string): SingleTrackSection | undefined {
  return state.signaling.singleTrackSections.find((s) => s.blockId === blockId);
}

export function findSectionBySegment(state: GameState, segmentId: string): SingleTrackSection | undefined {
  return state.signaling.singleTrackSections.find((s) => s.segmentId === segmentId);
}

/** Arah yang diprioritaskan kebijakan persilangan (null = bebas / auto). */
export function preferredDirectionForPolicy(policy: CrossingPolicy | null): 'fwd' | 'bwd' | null {
  if (policy === 'prefer-fwd') return 'fwd';
  if (policy === 'prefer-bwd') return 'bwd';
  return null;
}

function stepDirectionName(direction: 1 | -1): 'fwd' | 'bwd' {
  return direction === 1 ? 'fwd' : 'bwd';
}

/**
 * Apakah rute lain (bukan trainId) sedang menunggu untuk masuk seksi dari arah yang
 * diprioritaskan kebijakan? Dipakai sebagai tie-break saat seksi masih bebas.
 */
function preferredWaiterExists(
  state: GameState,
  section: SingleTrackSection,
  requesterTrainId: string,
): boolean {
  const preferred = preferredDirectionForPolicy(section.policy);
  if (!preferred) return false;
  for (const route of state.signaling.routes) {
    if (route.trainId === requesterTrainId) continue;
    if (route.status !== 'pending' && route.status !== 'active') continue;
    const nextIndex = Math.max(route.firstReservedIndex, route.reservedUpToIndex + 1);
    for (let i = nextIndex; i < route.steps.length; i += 1) {
      const step = route.steps[i];
      if (!step || step.blockId !== section.blockId) continue;
      if (stepDirectionName(step.direction) === preferred) return true;
    }
  }
  return false;
}

export interface TokenRequestContext {
  readonly tick: number;
  readonly direction?: 1 | -1;
}

/** Apakah kereta boleh mengambil token seksi (owner kosong/sama, tie-break kebijakan). */
export function canAcquireToken(
  state: GameState,
  section: SingleTrackSection,
  trainId: string,
  ctx: TokenRequestContext,
): boolean {
  if (section.tokenOwnerTrainId !== null && section.tokenOwnerTrainId !== trainId) return false;
  if (section.tokenOwnerTrainId === trainId) return true;
  if (ctx.direction !== undefined && preferredWaiterExists(state, section, trainId)) return false;
  return true;
}

/** Ambil token untuk kereta; idempoten bila sudah dimiliki kereta yang sama. */
export function acquireToken(
  state: GameState,
  segmentId: string,
  trainId: string,
  tickNo: number,
  direction?: 1 | -1,
): TokenResult {
  const section = findSectionBySegment(state, segmentId);
  if (!section) return { ok: false, state, error: `Seksi single track ${segmentId} tidak ditemukan.` };
  if (section.tokenOwnerTrainId === trainId) return { ok: true, state };
  if (!canAcquireToken(state, section, trainId, { tick: tickNo, direction })) {
    return { ok: false, state, error: `Token seksi ${segmentId} sedang dimiliki kereta lain.` };
  }
  const sections = state.signaling.singleTrackSections.map((s) =>
    s.id === section.id ? { ...s, tokenOwnerTrainId: trainId, tokenAcquiredAtTick: tickNo } : s,
  );
  let next: GameState = { ...state, signaling: { ...state.signaling, singleTrackSections: sections } };
  next = appendSignalingEvent(
    next,
    'tokenAcquired',
    `Token single track ${section.segmentId} diambil.`,
    { trainId, blockId: section.blockId, segmentId: section.segmentId },
    tickNo,
  );
  return { ok: true, state: next };
}

/** Lepas token bila dimiliki kereta tersebut. */
export function releaseToken(state: GameState, segmentId: string, trainId: string, tickNo: number): GameState {
  const section = findSectionBySegment(state, segmentId);
  if (!section || section.tokenOwnerTrainId !== trainId) return state;
  const sections = state.signaling.singleTrackSections.map((s) =>
    s.id === section.id ? { ...s, tokenOwnerTrainId: null, tokenAcquiredAtTick: null } : s,
  );
  let next: GameState = { ...state, signaling: { ...state.signaling, singleTrackSections: sections } };
  next = appendSignalingEvent(
    next,
    'tokenReleased',
    `Token single track ${section.segmentId} dilepas.`,
    { trainId, blockId: section.blockId, segmentId: section.segmentId },
    tickNo,
  );
  return next;
}

/** Lepas semua token milik kereta (dipakai saat rute selesai/dibatalkan/kereta dihapus). */
export function releaseAllTokensForTrain(state: GameState, trainId: string, tickNo: number): GameState {
  let next = state;
  for (const section of state.signaling.singleTrackSections) {
    if (section.tokenOwnerTrainId === trainId) {
      next = releaseToken(next, section.segmentId, trainId, tickNo);
    }
  }
  return next;
}

/**
 * Lepas token yang bloknya sudah tidak lagi ditempati/dipesan rute kereta pemilik.
 * `stillNeededBlockIds` = blok yang masih ditempati atau dalam jendela reservasi rute.
 */
export function releaseUnusedTokens(
  state: GameState,
  trainId: string,
  stillNeededBlockIds: ReadonlySet<string>,
  tickNo: number,
): GameState {
  let next = state;
  for (const section of state.signaling.singleTrackSections) {
    if (section.tokenOwnerTrainId !== trainId) continue;
    if (stillNeededBlockIds.has(section.blockId)) continue;
    next = releaseToken(next, section.segmentId, trainId, tickNo);
  }
  return next;
}

/** Apakah rute aktif masih mencakup blok seksi (dipakai validasi INV-09). */
export function routeCoversBlock(route: SignalRoute, blockId: string): boolean {
  if (route.status !== 'active') return false;
  const lo = Math.max(0, route.firstReservedIndex);
  const hi = Math.min(route.steps.length - 1, route.reservedUpToIndex);
  for (let i = lo; i <= hi; i += 1) {
    if (route.steps[i]?.blockId === blockId) return true;
  }
  return false;
}
