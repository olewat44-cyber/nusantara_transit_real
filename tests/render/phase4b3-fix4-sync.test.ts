// @vitest-environment jsdom
/**
 * tests/render/phase4b3-fix4-sync.test.ts — 4B3-FIX4 poin 6.
 *
 *  - Kotak gerbong + label `2D Dekat` digambar pada SATU kanvas 2D dalam frame rAF yang
 *    sama lewat `map.project()` → 0 frame delay, 0 px drift, langkah monoton halus (60 fps).
 *  - `TrainCloseCanvasOverlay.draw` + `hitTest` akurat (unit, ctx distub).
 */

import { afterEach, describe, expect, it, vi } from 'vitest';
import { MapController } from '../../src/render/map/mapController';
import { TrainCloseCanvasOverlay } from '../../src/render/trains/train2dLayers';
import type { LngLat, PlacedCar, TrainRenderConsist } from '../../src/render/trains/types';

function makeCar(index: number, center: LngLat, bearingRad: number): PlacedCar {
  return {
    index,
    role: index === 0 ? 'locomotive' : 'coach',
    isLead: index === 0,
    modelId: 'CC206',
    lengthM: 19,
    widthM: 4.4,
    heightM: 4.2,
    color: '#15803D',
    accentColor: '#166534',
    centerLngLat: center,
    frontLngLat: center,
    rearLngLat: center,
    bearingRad,
  };
}

afterEach(() => {
  vi.restoreAllMocks();
});

describe('4B3-FIX4 — 6. sinkron kotak vs label 2D Dekat (rAF 60 fps)', () => {
  it('satu draw per frame: label & kotak frame sama, 0 px drift, langkah monoton halus', () => {
    let nowMs = 100_000;
    vi.spyOn(Date, 'now').mockImplementation(() => nowMs);

    const path: LngLat[] = [
      [106.8, -6.2],
      [106.8, -6.19],
    ];
    const consist = {
      id: 'service-sv-sync',
      label: 'KA Sinkron',
      modelId: 'CC206',
      category: 'diesel',
      coachCount: 2,
      attachedLocomotiveModelId: null,
      isReversed: false,
      source: 'service',
      trackPath: path,
      headArcM: 0,
      compactScale: 1,
      serviceRunId: 'sv-sync',
      servicePhase: 'running',
    } as unknown as TrainRenderConsist;
    const car0 = makeCar(0, [106.8, -6.2], 0);

    interface CapturedFrame {
      readonly cars: ReadonlyArray<{ consistId: string; car: PlacedCar }>;
      readonly labels: ReadonlyArray<{ lng: number; lat: number }>;
      readonly project: (lng: number, lat: number) => { x: number; y: number } | null;
    }
    const frames: CapturedFrame[] = [];
    const domLabels: unknown[][] = [];
    const ctl = Object.create(MapController.prototype) as unknown as Record<string, unknown>;
    ctl.loaded = true;
    ctl.destroyed = false;
    ctl.is3D = false;
    ctl.trainMode = '2d-close';
    ctl.trainAppliedMode = '2d-close';
    ctl.trainVersion = 1;
    ctl.trainAppliedVersion = 1;
    ctl.train3d = null;
    ctl.followConsistId = null;
    ctl.trainConsists = [consist];
    ctl.trainCars = [{ consistId: consist.id, car: car0 }];
    ctl.canvas = { clientWidth: 800, clientHeight: 600, width: 800, height: 600 };
    ctl.map = {
      getZoom: () => 15,
      project: (c: [number, number]) => ({
        x: (c[0] - 106.8) * 100_000 + 400,
        y: (c[1] + 6.2) * 111_320 + 300,
      }),
      getCenter: () => ({ lng: 106.8, lat: -6.2 }),
      jumpTo: () => {},
    };
    ctl.trainCloseCanvas = {
      draw: (
        cars: CapturedFrame['cars'],
        labels: CapturedFrame['labels'],
        project: CapturedFrame['project'],
      ) => {
        frames.push({ cars: [...cars], labels: [...labels], project });
      },
      clear: () => {},
      hitTest: () => null,
    };
    ctl.trainLabelOverlay = { update: (items: unknown[]) => domLabels.push(items) };
    ctl.serviceAnim = new Map([
      [
        consist.id,
        {
          arcM: 0,
          dirArc: 1,
          speedMps: 20 / 3.6,
          atMs: nowMs,
          lengthM: 1113.2,
          reverse: false,
        },
      ],
    ]);
    ctl.serviceDisplay = new Map();
    ctl.serviceRaf = 0;
    ctl.simSpeed = 1;
    ctl.simTrainFactor = 1;
    ctl.simPaused = false;
    ctl.probeModelOverride = null;
    ctl.probeCoachOverride = null;
    ctl.shuntAnim = null;
    ctl.followConsistId = null;
    ctl.callbacks = {};

    const proto = MapController.prototype as unknown as {
      applyServiceMotion: (this: unknown) => void;
      setFollowTrainId: (this: unknown, id: string | null) => void;
    };

    const FRAME_MS = 1000 / 60;
    const FRAMES = 60;
    const headArcPerFrame: number[] = [];
    const carPxPerFrame: Array<{ x: number; y: number }> = [];
    const labelPxPerFrame: Array<{ x: number; y: number }> = [];

    for (let f = 0; f < FRAMES; f += 1) {
      nowMs += FRAME_MS;
      proto.applyServiceMotion.call(ctl);
      expect(frames.length, `frame ${f}: satu draw kanvas per frame`).toBe(f + 1);
      const frame = frames[f]!;
      // Kotak + label dikirim dalam panggilan draw yang SAMA (0 frame delay).
      expect(frame.cars.length).toBe(1);
      expect(frame.labels.length).toBe(1);
      // DOM label dikosongkan pada 2D Dekat (label ikut kanvas yang sama).
      expect(domLabels[f]!.length).toBe(0);
      const car = frame.cars[0]!.car;
      const label = frame.labels[0]!;
      const carPx = frame.project(
        car.centerLngLat[0],
        car.centerLngLat[1],
      )!;
      const labelPx = frame.project(label.lng, label.lat)!;
      expect(Number.isFinite(carPx.x) && Number.isFinite(carPx.y)).toBe(true);
      expect(Number.isFinite(labelPx.x) && Number.isFinite(labelPx.y)).toBe(true);
      carPxPerFrame.push(carPx);
      labelPxPerFrame.push(labelPx);
      headArcPerFrame.push((ctl.trainConsists as TrainRenderConsist[])[0]!.headArcM);
    }

    // Offset label−kotak tetap stabil tiap frame (< 1e-6 px drift).
    const baseDx = labelPxPerFrame[0]!.x - carPxPerFrame[0]!.x;
    const baseDy = labelPxPerFrame[0]!.y - carPxPerFrame[0]!.y;
    let maxDriftPx = 0;
    let maxDeltaMismatchPx = 0;
    for (let f = 0; f < FRAMES; f += 1) {
      const drift = Math.hypot(
        labelPxPerFrame[f]!.x - carPxPerFrame[f]!.x - baseDx,
        labelPxPerFrame[f]!.y - carPxPerFrame[f]!.y - baseDy,
      );
      expect(drift, `frame ${f} drift`).toBeLessThan(1e-6);
      maxDriftPx = Math.max(maxDriftPx, drift);
      if (f > 0) {
        const dLabelX = labelPxPerFrame[f]!.x - labelPxPerFrame[f - 1]!.x;
        const dLabelY = labelPxPerFrame[f]!.y - labelPxPerFrame[f - 1]!.y;
        const dBoxX = carPxPerFrame[f]!.x - carPxPerFrame[f - 1]!.x;
        const dBoxY = carPxPerFrame[f]!.y - carPxPerFrame[f - 1]!.y;
        const mismatch = Math.hypot(dLabelX - dBoxX, dLabelY - dBoxY);
        expect(mismatch, `frame ${f} delta label vs kotak`).toBeLessThan(1e-6);
        maxDeltaMismatchPx = Math.max(maxDeltaMismatchPx, mismatch);
      }
    }
    expect(maxDriftPx).toBeLessThan(1e-6);
    expect(maxDeltaMismatchPx).toBeLessThan(1e-6);

    // Head arc monoton naik & langkah per frame halus (20 km/j × 16.67 ms ≈ 0.0926 m).
    const expectedStep = (20 / 3.6) * (FRAME_MS / 1000); // 0.09259 m
    let maxStepErr = 0;
    for (let f = 1; f < FRAMES; f += 1) {
      const step = headArcPerFrame[f]! - headArcPerFrame[f - 1]!;
      expect(step, `frame ${f} monoton`).toBeGreaterThan(0);
      maxStepErr = Math.max(maxStepErr, Math.abs(step - expectedStep));
      expect(Math.abs(step - expectedStep), `frame ${f} langkah halus`).toBeLessThan(1e-6);
    }
    expect(maxStepErr).toBeLessThan(1e-6);

    // Saat kamera mengikuti (jumpTo center tiap frame), kotak & label tetap tergambar tiap
    // frame pada posisi layar yang sama (tidak ada frame kosong / stutter).
    let center: LngLat = [106.8, -6.2];
    let jumpCount = 0;
    ctl.map = {
      getZoom: () => 15,
      project: (c: [number, number]) => ({
        x: (c[0] - center[0]) * 100_000 + 400,
        y: (c[1] - center[1]) * 111_320 + 300,
      }),
      getCenter: () => ({ lng: center[0], lat: center[1] }),
      jumpTo: (args: { center?: [number, number] }) => {
        if (args.center) {
          center = [args.center[0], args.center[1]];
          jumpCount += 1;
        }
      },
    };
    proto.setFollowTrainId.call(ctl, consist.id);
    const followFramesStart = frames.length;
    for (let f = 0; f < 10; f += 1) {
      nowMs += FRAME_MS;
      proto.applyServiceMotion.call(ctl);
    }
    expect(frames.length - followFramesStart).toBe(10);
    expect(jumpCount).toBeGreaterThan(0);
    for (let i = followFramesStart; i < frames.length; i += 1) {
      const frame = frames[i]!;
      expect(frame.cars.length).toBe(1);
      expect(frame.labels.length).toBe(1);
      const car = frame.cars[0]!.car;
      const label = frame.labels[0]!;
      const cpx = frame.project(car.centerLngLat[0], car.centerLngLat[1])!;
      const lpx = frame.project(label.lng, label.lat)!;
      // Karena kamera dipusatkan ke anchor, kereta relatif tetap; offset label−kotak tetap.
      expect(Math.abs(lpx.x - cpx.x - baseDx)).toBeLessThan(1e-3);
      expect(Math.abs(lpx.y - cpx.y - baseDy)).toBeLessThan(1e-3);
    }
  });
});

describe('4B3-FIX4 — 6. TrainCloseCanvasOverlay: draw + hitTest akurat', () => {
  it('menggambar kotak & label lewat ctx yang sama; hitTest menemukan consist di dalam kotak', () => {
    const ops: Array<{ op: string; args: number[] }> = [];
    const fakeCtx = {
      setTransform: (...args: number[]) => ops.push({ op: 'setTransform', args }),
      clearRect: (...args: number[]) => ops.push({ op: 'clearRect', args }),
      beginPath: () => ops.push({ op: 'beginPath', args: [] }),
      moveTo: (x: number, y: number) => ops.push({ op: 'moveTo', args: [x, y] }),
      lineTo: (x: number, y: number) => ops.push({ op: 'lineTo', args: [x, y] }),
      closePath: () => ops.push({ op: 'closePath', args: [] }),
      fill: () => ops.push({ op: 'fill', args: [] }),
      stroke: () => ops.push({ op: 'stroke', args: [] }),
      strokeText: (text: string, x: number, y: number) =>
        ops.push({ op: `strokeText:${text}`, args: [x, y] }),
      fillText: (text: string, x: number, y: number) =>
        ops.push({ op: `fillText:${text}`, args: [x, y] }),
      fillStyle: '',
      strokeStyle: '',
      lineWidth: 1,
      font: '',
      textAlign: '',
      textBaseline: '',
      lineJoin: '',
    };
    vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(
      fakeCtx as unknown as CanvasRenderingContext2D,
    );
    const container = document.createElement('div');
    document.body.appendChild(container);
    const overlay = new TrainCloseCanvasOverlay(container);

    const project = (lng: number, lat: number): { x: number; y: number } => ({
      x: (lng - 106.8) * 100_000 + 400,
      y: (lat + 6.2) * 111_320 + 300,
    });
    const front: LngLat = [106.8 + 5 / 111_320 * 1.04, -6.2 + 8 / 111_320];
    const rear: LngLat = [106.8 - 2 / 111_320, -6.2 - 8 / 111_320];
    const center: LngLat = [
      (front[0] + rear[0]) / 2,
      (front[1] + rear[1]) / 2,
    ];
    const car: PlacedCar = {
      index: 0,
      role: 'locomotive',
      isLead: true,
      modelId: 'CC206',
      lengthM: 16,
      widthM: 4.4,
      heightM: 4.2,
      color: '#15803D',
      accentColor: '#166534',
      centerLngLat: center,
      frontLngLat: front,
      rearLngLat: rear,
      bearingRad: Math.atan2(front[0] - rear[0], front[1] - rear[1]),
    };
    const label = { id: 'sv-1', text: 'KA Uji', lng: 106.8001, lat: -6.2, color: '#111111' };
    overlay.draw([{ consistId: 'sv-1', car }], [label], project, 800, 600);

    const labelFill = ops.find((o) => o.op === 'fillText:KA Uji');
    expect(labelFill).toBeDefined();
    const expLabel = project(label.lng, label.lat);
    // Label digambar tepat di koordinat hasil map.project label (frame yang sama).
    expect(labelFill!.args[0]).toBeCloseTo(expLabel.x, 9);
    expect(labelFill!.args[1]).toBeCloseTo(expLabel.y, 9);

    const centerPx = project(center[0], center[1]);
    expect(overlay.hitTest(centerPx.x, centerPx.y)).toBe('sv-1');
    expect(overlay.hitTest(centerPx.x + 200, centerPx.y + 200)).toBeNull();
    // Setelah clear(), tidak ada kotak yang bisa di-hit.
    overlay.clear();
    expect(overlay.hitTest(centerPx.x, centerPx.y)).toBeNull();
    overlay.destroy();
    container.remove();
  });
});
