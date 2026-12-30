/**
 * trackConfirm.ts — Logika murni untuk popover konfirmasi rel (F2-12).
 *
 * Dipisah dari App.tsx agar dapat diuji unit tanpa React/MapLibre.
 */

export function shouldShowTrackConfirm(buildTool: string, waypointCount: number): boolean {
  return buildTool === 'track' && waypointCount >= 2;
}

export interface PointPx {
  readonly x: number;
  readonly y: number;
}

export interface CanvasSize {
  readonly width: number;
  readonly height: number;
}

/**
 * Hitung posisi (clamped) popover konfirmasi relatif terhadap kanvas peta.
 * Mengembalikan null bila titik terakhir berada jauh di luar layar (popover disembunyikan).
 */
export function computeDraftAnchorPosition(point: PointPx, canvas: CanvasSize): PointPx | null {
  const width = canvas.width > 0 ? canvas.width : 1;
  const height = canvas.height > 0 ? canvas.height : 1;
  if (!Number.isFinite(point.x) || !Number.isFinite(point.y)) return null;
  if (point.x < -40 || point.x > width + 40 || point.y < -40 || point.y > height + 40) return null;
  const x = Math.max(12, Math.min(point.x + 16, width - 280));
  const y = Math.max(12, Math.min(point.y - 16, height - 160));
  if (!Number.isFinite(x) || !Number.isFinite(y)) return null;
  return { x, y };
}