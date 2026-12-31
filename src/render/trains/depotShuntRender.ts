/**
 * trains/depotShuntRender.ts — Pemetaan posisi langsir ke geometri jalur hijau depo
 * (Tahap 4B3-FIX3). Murni: dipakai mapController & tes SAT poligon.
 *
 * Konvensi siding (`DepotSidingRail.points`): points[0] = leher/wesel depo (throat),
 * ujung akhir = buffer stop merah. `s = 0` di buffer stop, `s = trackLenM` di throat.
 *
 * CoachSet terparkir: near-throat end berada pada `DEPOT_PARK_INSET_M` (8 m) dari throat,
 * badan gerbong memanjang ke arah buffer.
 * Lokomotif langsir berhenti dengan ujung dekat-gerbong tepat di `COUPLER_GAP_M` (1.4 m)
 * sebelum ujung gerbong → TIDAK PERNAH masuk ke kotak gerbong.
 */

import { DEPOT_PARK_INSET_M, lngLatDistanceM, pathLengthM } from './trainGeometry';
import type { LngLat } from './types';

export const SHUNT_COUPLER_GAP_M = 1.4;

export interface ShuntTaskLike {
  readonly phase: string;
  readonly progressM: number;
  readonly leg1M: number;
  readonly leg2M?: number;
  readonly totalPathM: number;
  readonly locoTrackIndex: number;
  readonly coachTrackIndex: number;
}

export interface SidingLike {
  readonly depotId: string;
  readonly trackIndex: number;
  readonly points: ReadonlyArray<LngLat>;
}

/** Rel depo (lead / ladder) yang benar-benar digambar — sumber rantai keluar depo. */
export interface DepotRailLike {
  readonly role: string;
  readonly points: ReadonlyArray<LngLat>;
}

export interface DepotExitChain {
  /** Titik sambungan dari leher jalur simpan sampai titik awal jalur utama. */
  readonly connector: LngLat[];
  /** Panjang (meter) dari titik sambung terakhir ke `mainPath[0]`. */
  readonly gapM: number;
}

function closestOnPolyline(points: ReadonlyArray<LngLat>, target: LngLat): { point: LngLat; arcM: number } {
  let best = Number.POSITIVE_INFINITY;
  let bestPoint: LngLat = points[0] ?? target;
  let bestArc = 0;
  let acc = 0;
  for (let i = 1; i < points.length; i += 1) {
    const a = points[i - 1] as LngLat;
    const b = points[i] as LngLat;
    const segLen = lngLatDistanceM(a, b);
    const refLat = (a[1] + b[1]) / 2;
    const mPerLon = 111_320 * Math.cos((refLat * Math.PI) / 180);
    const ax = a[0] * mPerLon;
    const ay = a[1] * 111_320;
    const bx = b[0] * mPerLon;
    const by = b[1] * 111_320;
    const px = target[0] * mPerLon;
    const py = target[1] * 111_320;
    const dx = bx - ax;
    const dy = by - ay;
    const len2 = dx * dx + dy * dy;
    const t = len2 > 1e-9 ? Math.max(0, Math.min(1, ((px - ax) * dx + (py - ay) * dy) / len2)) : 0;
    const cx = ax + t * dx;
    const cy = ay + t * dy;
    const d = Math.hypot(px - cx, py - cy);
    if (d < best) {
      best = d;
      bestPoint = [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t];
      bestArc = acc + segLen * t;
    }
    acc += segLen;
  }
  return { point: bestPoint, arcM: bestArc };
}

/** Potong polyline dari posisi arc `arcM` menuju ujung `toEnd` (true = ujung akhir). */
function sliceFromArc(points: ReadonlyArray<LngLat>, arcM: number, fromPoint: LngLat, toEnd: boolean): LngLat[] {
  let acc = 0;
  let segIdx = 0;
  for (let i = 1; i < points.length; i += 1) {
    const a = points[i - 1] as LngLat;
    const b = points[i] as LngLat;
    const segLen = lngLatDistanceM(a, b);
    segIdx = i - 1;
    if (arcM <= acc + segLen + 1e-6 || i === points.length - 1) break;
    acc += segLen;
  }
  const out: LngLat[] = [fromPoint];
  if (toEnd) {
    for (let i = segIdx + 1; i < points.length; i += 1) out.push(points[i] as LngLat);
  } else {
    for (let i = segIdx; i >= 0; i -= 1) out.push(points[i] as LngLat);
  }
  return out;
}

function appendUnique(dst: LngLat[], pts: ReadonlyArray<LngLat>): void {
  for (const p of pts) {
    const last = dst[dst.length - 1];
    if (last && lngLatDistanceM(last, p) < 0.5) continue;
    dst.push(p);
  }
}

/**
 * Rangkai jalur keluar depo NYATA: ujung leher jalur simpan → tulang ladder → lead →
 * titik awal jalur utama (`mainPath[0]`). Tidak ada garis lurus potong tanah.
 */
export function buildDepotExitChain(
  throatPoint: LngLat,
  depotRails: ReadonlyArray<DepotRailLike>,
  mainTarget: LngLat,
): DepotExitChain | null {
  const rails = depotRails.filter((r) => r.points.length >= 2 && (r.role === 'lead' || r.role === 'ladder'));
  if (rails.length === 0) return null;
  // Pilih rel tembok pertama dekat leher jalur simpan.
  let current = throatPoint;
  const chain: LngLat[] = [];
  const used = new Set<number>();
  for (let hop = 0; hop < 4; hop += 1) {
    let pickIdx = -1;
    let pickProj: { point: LngLat; arcM: number } | null = null;
    let pickDist = Number.POSITIVE_INFINITY;
    for (let i = 0; i < rails.length; i += 1) {
      if (used.has(i)) continue;
      const proj = closestOnPolyline(rails[i]!.points, current);
      const d = lngLatDistanceM(proj.point, current);
      if (d < pickDist) {
        pickDist = d;
        pickIdx = i;
        pickProj = proj;
      }
    }
    if (pickIdx < 0 || !pickProj || pickDist > 2) break;
    used.add(pickIdx);
    const pts = rails[pickIdx]!.points;
    const first = pts[0] as LngLat;
    const last = pts[pts.length - 1] as LngLat;
    const dFirst = lngLatDistanceM(first, mainTarget);
    const dLast = lngLatDistanceM(last, mainTarget);
    const toEnd = dLast < dFirst;
    const slice = sliceFromArc(pts, pickProj.arcM, pickProj.point, toEnd);
    appendUnique(chain, slice);
    current = slice[slice.length - 1] ?? current;
    if (lngLatDistanceM(current, mainTarget) < 1) break;
  }
  const gapM = lngLatDistanceM(current, mainTarget);
  if (chain.length === 0 || gapM > 2) return null;
  return { connector: chain, gapM };
}

export interface ShuntRenderPose {
  /** path berorientasi buffer-loco → throat → (masuk jalur gerbong menuju buffer). */
  readonly path: LngLat[];
  /** arc kepala lokomotif (ukuran dari path[0]) — badan memanjang ke belakang (arc lebih kecil). */
  readonly headArcM: number;
  /** arc ujung dekat-gerbong (leading edge) pada jalur gerbong (dari throat). */
  readonly locoCoachSideFromThroatM: number;
  readonly coachNearFromThroatM: number;
}

/** Tambah ekor lurus virtual di luar leher depo (untuk ruang badan lokomotif). */
function extendBeyondThroat(reversedBufferToThroat: LngLat[], extM: number): LngLat[] {
  if (reversedBufferToThroat.length < 2 || !(extM > 0)) return reversedBufferToThroat;
  const throat = reversedBufferToThroat[reversedBufferToThroat.length - 1] as LngLat;
  const prev = reversedBufferToThroat[reversedBufferToThroat.length - 2] as LngLat;
  const refLat = throat[1];
  const mPerLon = 111_320 * Math.cos((refLat * Math.PI) / 180);
  const dx = (throat[0] - prev[0]) * mPerLon;
  const dy = (throat[1] - prev[1]) * 111_320;
  const len = Math.hypot(dx, dy);
  if (len < 1e-6) return reversedBufferToThroat;
  const ux = dx / len;
  const uy = dy / len;
  const tip: LngLat = [throat[0] + (ux * extM) / mPerLon, throat[1] + (uy * extM) / 111_320];
  return [...reversedBufferToThroat, tip];
}

/**
 * Hitung pose visual lokomotif langsir di jalur depo (buffer→throat orientation).
 * Mengembalikan null bila siding untuk track yang diminta tidak tersedia.
 */
function leadJunction(lead: DepotRailLike | undefined, reference: LngLat): LngLat | null {
  if (!lead || lead.points.length < 2) return null;
  const first = lead.points[0] as LngLat;
  const last = lead.points[lead.points.length - 1] as LngLat;
  // Titik sambung jaringan = ujung lead yang lebih jauh dari leher jalur simpan.
  return lngLatDistanceM(first, reference) >= lngLatDistanceM(last, reference) ? first : last;
}

/**
 * Perpanjang jalur simpan (buffer→throat) menyusuri ladder ke akar wesel lalu masuk
 * ke leher internal depo sejauh `headshuntM` (tetap di DALAM depo, tidak keluar ke jaringan).
 */
function extendToInternalHeadshunt(
  base: LngLat[],
  continuation: ReadonlyArray<DepotRailLike> | undefined,
  headshuntM: number,
): LngLat[] {
  if (!continuation || continuation.length === 0) return base;
  const throat = base[base.length - 1] as LngLat;
  const out = [...base];
  const ladders = continuation.filter((r) => r.role === 'ladder' && r.points.length >= 2);
  let current = throat;
  // 1. Jika leher jalur simpan menempel pada tulang ladder, susuri menuju akar (points[0] = (0,0)).
  let bestLadder: DepotRailLike | null = null;
  let bestLadderProj: { point: LngLat; arcM: number } | null = null;
  let bestLadderDist = Number.POSITIVE_INFINITY;
  for (const lad of ladders) {
    const proj = closestOnPolyline(lad.points, current);
    const d = lngLatDistanceM(proj.point, current);
    if (d < bestLadderDist) {
      bestLadderDist = d;
      bestLadder = lad;
      bestLadderProj = proj;
    }
  }
  if (bestLadder && bestLadderProj && bestLadderDist <= 2) {
    const slice = sliceFromArc(bestLadder.points, bestLadderProj.arcM, bestLadderProj.point, false);
    appendUnique(out, slice);
    current = out[out.length - 1] ?? current;
  }
  // 2. Di akar ladder, lanjutkan sedikit ke rel `lead` (maks `headshuntM` menuju points[0] = sisi luar).
  const lead = continuation.find((r) => r.role === 'lead' && r.points.length >= 2);
  if (lead) {
    const proj = closestOnPolyline(lead.points, current);
    if (lngLatDistanceM(proj.point, current) <= 3) {
      const towardOuter = sliceFromArc(lead.points, proj.arcM, proj.point, false);
      if (towardOuter.length >= 2) {
        let acc = 0;
        const limited: LngLat[] = [towardOuter[0] as LngLat];
        for (let i = 1; i < towardOuter.length; i += 1) {
          const a = towardOuter[i - 1] as LngLat;
          const b = towardOuter[i] as LngLat;
          const segLen = lngLatDistanceM(a, b);
          if (acc + segLen >= headshuntM) {
            const rem = Math.max(0, headshuntM - acc);
            const t = segLen > 1e-9 ? rem / segLen : 0;
            limited.push([a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t]);
            break;
          }
          limited.push(b);
          acc += segLen;
        }
        appendUnique(out, limited);
      }
    }
  }
  // 4B3-FIX4: bila rel ladder/lead tidak dapat disusuri (geometri depo buntu, atau data rel
  // belum lengkap) tetap sediakan headshunt internal sebagai lanjutan LURUS sepanjang
  // `headshuntM` dari leher. Tanpa ini ujung path hanya sepanjang jalur simpan, sehingga
  // `headArcM` fase approach/pull_out tertahan di ujung path → lokomotif tampak diam total
  // di belakang gerbong sementara mesin terus memajukan `progressM`.
  if (out.length === base.length) {
    return extendBeyondThroat(base, headshuntM);
  }
  return out;
}

export function buildShuntRenderPose(
  task: ShuntTaskLike,
  sidings: ReadonlyArray<SidingLike>,
  depotId: string,
  locoLengthM = 16,
  depotRails?: ReadonlyArray<DepotRailLike>,
): ShuntRenderPose | null {
  const depotSidings = sidings
    .filter((s) => s.depotId === depotId)
    .sort((a, b) => a.trackIndex - b.trackIndex);
  if (depotSidings.length === 0) return null;
  const locoSiding = depotSidings.find((s) => s.trackIndex === task.locoTrackIndex) ?? depotSidings[0];
  const coachSiding =
    depotSidings.find((s) => s.trackIndex === task.coachTrackIndex) ??
    depotSidings[depotSidings.length - 1];
  if (!locoSiding || !coachSiding) return null;
  // Siding asli throat→buffer; kita memakai orientasi buffer→throat (headArc naik ke arah leher).
  const legA = [...locoSiding.points].reverse();
  const legB = [...coachSiding.points].reverse();
  if (legA.length < 2 || legB.length < 2) return null;
  const lenA = pathLengthM(legA);
  const lenB = pathLengthM(legB);
  if (!(lenA > 0) || !(lenB > 0)) return null;

  const coachNearFromThroatM = Math.min(lenB, DEPOT_PARK_INSET_M);
  const safeGap = Math.min(SHUNT_COUPLER_GAP_M, Math.max(0.5, coachNearFromThroatM - 0.5));
  const locoRearFromThroatM = Math.max(0, coachNearFromThroatM - safeGap);
  // Pada orientasi buffer→throat: rear loco berada di arc lenB - locoRearFromThroatM.
  const locoHeadFinalArc = lenB - locoRearFromThroatM + locoLengthM;

  const leg1 = Math.max(1, task.leg1M);
  const leg2 = Math.max(1, task.leg2M ?? Math.max(0.1, task.totalPathM - task.leg1M));
  const headshuntM = locoLengthM + 10;
  // 4B3-FIX4 (c): pemetaan 1:1 METER (bukan fraksi panjang total). Engine kini memakai
  // panjang ladder nyata (depotLadderLengthM) sehingga jarak tempuh render = leg engine;
  // kepala langsir bergerak dengan kecepatan yang dilaporkan engine (pull_out ≤20,
  // approach ≤16 → 5–8 km/j), tanpa regangan fraksi yang membuat approach melesat.
  const pullOutEndArc = Math.min(
    pathLengthM(
      depotRails && depotRails.length > 0
        ? extendToInternalHeadshunt(legA, depotRails, headshuntM)
        : legA,
    ),
    Math.max(0, lenA - DEPOT_PARK_INSET_M) + leg1,
  );
  const approachStartArc = Math.min(
    pathLengthM(
      depotRails && depotRails.length > 0
        ? extendToInternalHeadshunt(legB, depotRails, headshuntM)
        : extendBeyondThroat(legB, locoLengthM + 12),
    ),
    locoHeadFinalArc + leg2,
  );

  if (task.locoTrackIndex === task.coachTrackIndex && task.phase === 'shunting_pull_out') {
    // Kasus jalur sama (data lama): lokomotif menunggu DI LUAR leher agar tidak menembus
    // gerbong yang berada di jalur yang sama — pose tidak pernah masuk kotak gerbong.
    const extSame = locoLengthM + 12;
    return {
      path: extendBeyondThroat(legB, extSame),
      headArcM: lenB + locoLengthM,
      locoCoachSideFromThroatM: locoRearFromThroatM,
      coachNearFromThroatM,
    };
  }
  if (task.phase === 'shunting_pull_out') {
    const startHead = Math.max(0, lenA - DEPOT_PARK_INSET_M);
    if (depotRails && depotRails.length > 0 && task.locoTrackIndex !== task.coachTrackIndex) {
      // Rel nyata: lokomotif menarik keluar sepanjang jalurnya lalu menyusuri ladder ke
      // headshunt internal depo — TIDAK keluar ke jaringan utama.
      const pathA = extendToInternalHeadshunt(legA, depotRails, headshuntM);
      return {
        path: pathA,
        // 1:1 meter: maju sebesar progress engine, dijepit ujung headshunt nyata.
        headArcM: Math.max(0, Math.min(pullOutEndArc, startHead + task.progressM)),
        locoCoachSideFromThroatM: locoRearFromThroatM,
        coachNearFromThroatM,
      };
    }
    return {
      path: legA,
      headArcM: Math.max(0, Math.min(lenA, startHead + Math.min(DEPOT_PARK_INSET_M, task.progressM))),
      locoCoachSideFromThroatM: locoRearFromThroatM,
      coachNearFromThroatM,
    };
  }
  // Approach/coupling: jalur berorientasi buffer→throat + headshunt internal depo yang sama.
  const ext = locoLengthM + 12;
  const approachPath =
    depotRails && depotRails.length > 0
      ? extendToInternalHeadshunt(legB, depotRails, headshuntM)
      : extendBeyondThroat(legB, ext);
  if (task.phase === 'shunting_reverse') {
    return {
      path: approachPath,
      headArcM: approachStartArc,
      locoCoachSideFromThroatM: locoRearFromThroatM,
      coachNearFromThroatM,
    };
  }
  // approach/coupling: sisa jarak engine (totalPathM − progressM) dipetakan 1:1 ke meter
  // render dari titik headshunt internal menuju posisi kopler (locoHeadFinalArc).
  const remainingM = Math.max(0, task.totalPathM - task.progressM);
  return {
    path: approachPath,
    headArcM: Math.max(locoHeadFinalArc, Math.min(approachStartArc, locoHeadFinalArc + remainingM)),
    locoCoachSideFromThroatM: locoRearFromThroatM,
    coachNearFromThroatM,
  };
}

/**
 * Jalur `hauling_out` yang berangkat TEPAT dari posisi CoachSet terparkir (jalur
 * `coachTrackIndex`) menuju leher depo lalu menyambung ke jalur utama.
 * Mengembalikan path (buffer→throat + jalur utama) dan offset `prefixM` sehingga
 * `headArcM = prefixM + frac * mainPathLen`.
 */
export function buildHaulOutRenderPath(
  siding: SidingLike,
  mainPath: ReadonlyArray<LngLat>,
  locoLengthM: number,
  depotRails?: ReadonlyArray<DepotRailLike>,
): { readonly path: LngLat[]; readonly prefixM: number } {
  const reversed = [...siding.points].reverse(); // buffer → throat
  if (reversed.length < 2) return { path: [...mainPath], prefixM: 0 };
  const sidingLen = pathLengthM(reversed);
  const coachNearAlong = Math.max(0, sidingLen - DEPOT_PARK_INSET_M);
  // Loco sits on the throat side of the coach set; its head (outer/front) is at
  // coachNear + gap + locoLength.
  const base = coachNearAlong + SHUNT_COUPLER_GAP_M + locoLengthM;
  const path: LngLat[] = [...reversed];
  let main = [...mainPath];
  if (depotRails && depotRails.length > 0 && mainPath.length >= 2) {
    const throat = reversed[reversed.length - 1] as LngLat;
    const lead = depotRails.find((r) => r.role === 'lead' && r.points.length >= 2);
    const junction = leadJunction(lead, mainPath[0] as LngLat) ?? (mainPath[0] as LngLat);
    const chain = buildDepotExitChain(throat, depotRails, junction);
    if (chain) {
      // Mulai dari leher itu sendiri (bukan titik proyeksi yang sedikit mundur).
      appendUnique(path, chain.connector);
      // Potong awalan jalur utama sampai titik paling dekat dengan ujung sambungan
      // (jalur utama bisa dimulai dari node depo, sehingga bagian awal tumpang-tindih lead).
      const end = path[path.length - 1] as LngLat;
      let bestIdx = 0;
      let bestD = Number.POSITIVE_INFINITY;
      for (let i = 0; i < main.length; i += 1) {
        const d = lngLatDistanceM(main[i] as LngLat, end);
        if (d < bestD) {
          bestD = d;
          bestIdx = i;
        }
      }
      if (bestD <= 2) {
        main = main.slice(bestIdx);
      } else {
        const proj = closestOnPolyline(main, end);
        if (lngLatDistanceM(proj.point, end) <= 2) {
          main = sliceFromArc(main, proj.arcM, proj.point, true);
        }
      }
    }
  }
  appendUnique(path, main);
  return { path, prefixM: base };
}

/** Jarak titik ke polyline (meter) — untuk uji posisi rel. */
export function distancePointToPolyline(points: ReadonlyArray<LngLat>, target: LngLat): number {
  let best = Number.POSITIVE_INFINITY;
  for (let i = 1; i < points.length; i += 1) {
    const a = points[i - 1] as LngLat;
    const b = points[i] as LngLat;
    const refLat = (a[1] + b[1] + target[1]) / 3;
    const mPerLon = 111_320 * Math.cos((refLat * Math.PI) / 180);
    const ax = a[0] * mPerLon;
    const ay = a[1] * 111_320;
    const bx = b[0] * mPerLon;
    const by = b[1] * 111_320;
    const px = target[0] * mPerLon;
    const py = target[1] * 111_320;
    const dx = bx - ax;
    const dy = by - ay;
    const len2 = dx * dx + dy * dy;
    const t = len2 > 1e-9 ? Math.max(0, Math.min(1, ((px - ax) * dx + (py - ay) * dy) / len2)) : 0;
    const cx = ax + t * dx;
    const cy = ay + t * dy;
    best = Math.min(best, Math.hypot(px - cx, py - cy));
  }
  return best;
}

export function depotsidingLength(points: ReadonlyArray<LngLat>): number {
  let total = 0;
  for (let i = 1; i < points.length; i += 1) {
    total += lngLatDistanceM(points[i - 1] as LngLat, points[i] as LngLat);
  }
  return total;
}
