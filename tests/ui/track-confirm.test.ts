import { describe, expect, it } from 'vitest';
import { computeDraftAnchorPosition, shouldShowTrackConfirm } from '../../src/app/trackConfirm';
import { useGameStore } from '../../src/store/useGameStore';

describe('F2-12 shouldShowTrackConfirm', () => {
  it('false saat kurang dari 2 waypoint', () => {
    expect(shouldShowTrackConfirm('track', 0)).toBe(false);
    expect(shouldShowTrackConfirm('track', 1)).toBe(false);
  });

  it('true saat titik ke-2 ditambahkan tanpa event kamera', () => {
    expect(shouldShowTrackConfirm('track', 2)).toBe(true);
    expect(shouldShowTrackConfirm('track', 5)).toBe(true);
  });

  it('false bila alat bukan track', () => {
    expect(shouldShowTrackConfirm('none', 2)).toBe(false);
    expect(shouldShowTrackConfirm('station', 2)).toBe(false);
  });
});

describe('F2-12 computeDraftAnchorPosition', () => {
  it('menghitung posisi dengan offset dari titik terakhir', () => {
    const pos = computeDraftAnchorPosition({ x: 100, y: 200 }, { width: 800, height: 600 });
    expect(pos).toEqual({ x: 116, y: 184 });
  });

  it('clamping agar tidak keluar kanvas', () => {
    const pos = computeDraftAnchorPosition({ x: 790, y: 10 }, { width: 800, height: 600 });
    expect(pos).not.toBeNull();
    expect(pos!.x).toBeLessThanOrEqual(800 - 280);
    expect(pos!.y).toBeGreaterThanOrEqual(12);
  });

  it('null bila titik jauh di luar layar', () => {
    expect(computeDraftAnchorPosition({ x: -100, y: 200 }, { width: 800, height: 600 })).toBeNull();
    expect(computeDraftAnchorPosition({ x: 100, y: 1000 }, { width: 800, height: 600 })).toBeNull();
  });

  it('null bila koordinat NaN', () => {
    expect(computeDraftAnchorPosition({ x: NaN, y: 10 }, { width: 800, height: 600 })).toBeNull();
  });
});

describe('F2-12 hoverPoint (trackHover) cleanup', () => {
  it('setTrackHover(null) mengosongkan hoverPoint', () => {
    useGameStore.getState().setTrackHover({ lng: 106.8, lat: -6.2 });
    expect(useGameStore.getState().trackHover).not.toBeNull();
    useGameStore.getState().setTrackHover(null);
    expect(useGameStore.getState().trackHover).toBeNull();
  });
});