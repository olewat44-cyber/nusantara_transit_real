/**
 * camera.ts — Batas & perilaku kamera MapLibre (murni, tanpa impor engine).
 *
 * Awal  : 2D datar, center [106.85, -6.25], zoom 11, pitch 0, bearing 0.
 * Batas : minZoom 4, maxZoom 19, maxPitch 60, maxBounds Indonesia.
 * Histeresis 2D/3D: masuk 3D saat pitch >= 10°, kembali 2D saat pitch <= 5°.
 */

export interface CameraCenter {
  readonly lng: number;
  readonly lat: number;
}

export interface CameraState {
  readonly center: CameraCenter;
  readonly zoom: number;
  readonly pitch: number;
  readonly bearing: number;
}

export const INITIAL_CAMERA: CameraState = {
  center: { lng: 106.85, lat: -6.25 },
  zoom: 11,
  pitch: 0,
  bearing: 0,
};

export const CAMERA_LIMITS = {
  minZoom: 4,
  maxZoom: 19,
  minPitch: 0,
  maxPitch: 60,
} as const;

/** Batas geografis Indonesia: [[minLng, minLat], [maxLng, maxLat]]. */
export const INDONESIA_MAX_BOUNDS: [[number, number], [number, number]] = [
  [94.5, -11.5],
  [141.5, 6.5],
];

/** Ambang histeresis mode 2D/3D (derajat pitch). */
export const PITCH_HYSTERESIS = {
  enter3D: 10,
  exit3D: 5,
} as const;

export const CAMERA_STEP = {
  panPx: 90,
  zoom: 0.75,
  rotateDeg: 15,
  tiltDeg: 10,
} as const;

export function clamp(value: number, min: number, max: number): number {
  if (!Number.isFinite(value)) return min;
  return Math.min(max, Math.max(min, value));
}

/** Normalisasi bearing ke [0, 360). */
export function normalizeBearing(deg: number): number {
  if (!Number.isFinite(deg)) return 0;
  return ((deg % 360) + 360) % 360;
}

/** Mode 3D dengan histeresis: masuk saat pitch >= 10°, keluar saat pitch <= 5°. */
export function next3DMode(pitch: number, was3D: boolean): boolean {
  if (!Number.isFinite(pitch)) return false;
  if (was3D) return pitch > PITCH_HYSTERESIS.exit3D;
  return pitch >= PITCH_HYSTERESIS.enter3D;
}

export function isCenterInIndonesia(center: CameraCenter): boolean {
  const [[minLng, minLat], [maxLng, maxLat]] = INDONESIA_MAX_BOUNDS;
  return center.lng >= minLng && center.lng <= maxLng && center.lat >= minLat && center.lat <= maxLat;
}

/** Batasi kamera ke batas yang sah; fallback 2D memaksa pitch 0. */
export function clampCamera(
  camera: CameraState,
  options: { readonly force2D?: boolean } = {},
): CameraState {
  const [[minLng, minLat], [maxLng, maxLat]] = INDONESIA_MAX_BOUNDS;
  const pitchLimit = options.force2D ? 0 : CAMERA_LIMITS.maxPitch;
  return {
    center: {
      lng: clamp(camera.center.lng, minLng, maxLng),
      lat: clamp(camera.center.lat, minLat, maxLat),
    },
    zoom: clamp(camera.zoom, CAMERA_LIMITS.minZoom, CAMERA_LIMITS.maxZoom),
    pitch: clamp(camera.pitch, CAMERA_LIMITS.minPitch, pitchLimit),
    bearing: normalizeBearing(camera.bearing),
  };
}

/** Posisi kamera setelah satu langkah rotasi/tilt relatif. */
export function offsetCamera(
  camera: CameraState,
  delta: { readonly zoom?: number; readonly rotateDeg?: number; readonly tiltDeg?: number },
  options: { readonly force2D?: boolean } = {},
): CameraState {
  return clampCamera(
    {
      center: camera.center,
      zoom: camera.zoom + (delta.zoom ?? 0),
      bearing: camera.bearing + (delta.rotateDeg ?? 0),
      pitch: camera.pitch + (delta.tiltDeg ?? 0),
    },
    options,
  );
}

/** Daftar arah pan keyboard. */
export type PanDirection = 'up' | 'down' | 'left' | 'right';

export const PAN_VECTORS: Readonly<Record<PanDirection, readonly [number, number]>> = {
  up: [0, -1],
  down: [0, 1],
  left: [-1, 0],
  right: [1, 0],
};

/** Deteksi ketersediaan WebGL2 untuk mode 3D. */
export function detectWebGL2(): boolean {
  try {
    if (typeof document === 'undefined') return false;
    const canvas = document.createElement('canvas');
    const context = canvas.getContext('webgl2');
    if (!context) return false;
    // Lepas konteks uji agar tidak memakan slot konteks browser.
    const lose = (context as WebGL2RenderingContext).getExtension('WEBGL_lose_context');
    lose?.loseContext();
    return true;
  } catch {
    return false;
  }
}

/** Pilih kualitas grafis otomatis dari hardware (default 'Rendah' bila ragu). */
export function detectGraphicsQuality(info: {
  readonly hardwareConcurrency?: number;
  readonly deviceMemoryGb?: number;
}): 'Rendah' | 'Sedang' | 'Tinggi' {
  const cores = info.hardwareConcurrency ?? 0;
  const memory = info.deviceMemoryGb ?? 0;
  if (cores >= 8 && memory >= 8) return 'Tinggi';
  if (cores >= 4 && memory >= 4) return 'Sedang';
  return 'Rendah';
}
