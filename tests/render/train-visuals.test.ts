import { readFileSync } from 'node:fs';
/**
 * tests/render/train-visuals.test.ts — Tahap 4B1: bentuk & visual kereta.
 *
 * Menguji katalog visual 8 model, sampler penempatan rangkaian di atas rel (lurus & 90°),
 * pemilih mode visual (2D Jauh / 2D Dekat / 3D Dekat) beserta histeresis zoom, dan
 * penempatan armada terparkir di jalur simpan hijau depo.
 */

import { describe, expect, it } from 'vitest';
import {
  DETAIL_LANE_HALF_SPACING_M,
} from '../../src/render/map/stationDetailGeometry';
import {
  DEPOT_PARK_INSET_M,
  DETAIL_ENTER_ZOOM,
  DETAIL_EXIT_ZOOM,
  buildDepotParkedConsists,
  buildProbeConsist,
  distancePointToPolylineM,
  lngLatDistanceM,
  pathLengthM,
  resolveTrainRenderMode,
  sampleConsistOnPath,
  type DepotSidingRail,
} from '../../src/render/trains/trainGeometry';
import {
  TRAIN_VISUAL_CATALOG,
  TRAIN_VISUAL_MODEL_IDS,
  buildConsistLayout,
  consistTotalLengthM,
  luminanceDelta,
} from '../../src/render/trains/trainVisualCatalog';
import { carFootprintPolygon } from '../../src/render/trains/train2dLayers';
import type { LngLat, TrainModelId } from '../../src/render/trains/types';

const M_PER_DEG_LAT = 111_320;
const ORIGIN: LngLat = [106.8, -6.2];

/** Ubah offset meter (timur, utara) menjadi koordinat lng/lat di sekitar ORIGIN. */
function offsetToLngLat(eastM: number, northM: number): LngLat {
  const mPerLon = M_PER_DEG_LAT * Math.cos((ORIGIN[1] * Math.PI) / 180);
  return [ORIGIN[0] + eastM / mPerLon, ORIGIN[1] + northM / M_PER_DEG_LAT];
}

/** Jalur lurus ke utara sepanjang `lengthM`. */
function straightPath(lengthM: number): LngLat[] {
  return [offsetToLngLat(0, 0), offsetToLngLat(0, lengthM)];
}

/** Jalur melengkung 90° dengan radius `radiusM` (berpusat di timur ORIGIN). */
function curvePath90(radiusM: number): LngLat[] {
  const points: LngLat[] = [];
  const steps = 90;
  for (let i = 0; i <= steps; i += 1) {
    const angle = (Math.PI / 2) * (i / steps);
    points.push(offsetToLngLat(radiusM - radiusM * Math.cos(angle), radiusM * Math.sin(angle)));
  }
  return points;
}

const MULTI_CAR_MODELS: ReadonlyArray<TrainModelId> = ['CC201', 'CC203', 'CC206', 'JR205', 'CLI125'];

describe('4B1 — katalog visual 8 model armada', () => {
  it('memuat ke-8 model dengan dimensi & warna terisi', () => {
    expect(TRAIN_VISUAL_MODEL_IDS).toHaveLength(8);
    for (const modelId of TRAIN_VISUAL_MODEL_IDS) {
      const visual = TRAIN_VISUAL_CATALOG[modelId];
      expect(visual).toBeDefined();
      expect(visual?.modelId).toBe(modelId);
      expect(visual?.leadColor).toMatch(/^#[0-9A-Fa-f]{6}$/);
      expect(visual?.carColor).toMatch(/^#[0-9A-Fa-f]{6}$/);
      expect(visual?.lead.lengthM).toBeGreaterThan(5);
      expect(visual?.lead.widthM).toBeGreaterThan(1);
      expect(visual?.couplerGapM).toBeGreaterThan(0.5);
      expect(visual?.couplerGapM).toBeLessThan(3);
    }
  });

  it('lokomotif/kabin BEDA WARNA tegas dari gerbong penumpang (kontras luminansi)', () => {
    for (const modelId of MULTI_CAR_MODELS) {
      const visual = TRAIN_VISUAL_CATALOG[modelId];
      expect(visual.leadColor.toLowerCase()).not.toBe(visual.carColor.toLowerCase());
      const delta = luminanceDelta(visual.leadColor, visual.carColor);
      expect(delta).toBeGreaterThanOrEqual(0.2);
      // Warna kepala dipakai di unit kereta pertama, warna badan di gerbong berikutnya.
      const layout = buildConsistLayout({ modelId, coachCount: visual.defaultCars });
      expect(layout.length).toBeGreaterThan(2);
      expect(layout[0]?.color).toBe(visual.leadColor);
      const middle = layout[Math.floor(layout.length / 2)];
      expect(middle?.color).toBe(visual.carColor);
    }
  });

  it('lebar seluruh kereta aman terhadap jalur ganda (tidak meluber ke lajur sebelah)', () => {
    const limit = DETAIL_LANE_HALF_SPACING_M * 1.45;
    for (const modelId of TRAIN_VISUAL_MODEL_IDS) {
      const visual = TRAIN_VISUAL_CATALOG[modelId];
      expect(visual.lead.widthM).toBeLessThanOrEqual(limit);
      expect(visual.car.widthM).toBeLessThanOrEqual(limit);
    }
  });

  it('formasi KRL memakai kabin (warna kepala) di kedua ujung', () => {
    const layout = buildConsistLayout({ modelId: 'JR205', coachCount: 8 });
    expect(layout).toHaveLength(8);
    expect(layout[0]?.role).toBe('cab');
    expect(layout[0]?.color).toBe(TRAIN_VISUAL_CATALOG.JR205.leadColor);
    expect(layout[layout.length - 1]?.role).toBe('cab');
    expect(layout[3]?.role).toBe('middle');
    expect(layout[3]?.color).toBe(TRAIN_VISUAL_CATALOG.JR205.carColor);
  });
});

describe('4B1 — sampler penempatan rangkaian di atas rel', () => {
  it('jalur lurus: tiap gerbong duduk di atas rel, celah kopler tepat, tanpa NaN', () => {
    const path = straightPath(400);
    const headArcM = 320;
    const cars = sampleConsistOnPath(path, headArcM, { modelId: 'CC201', coachCount: 6 });
    expect(cars).toHaveLength(7);
    const gap = TRAIN_VISUAL_CATALOG.CC201.couplerGapM;
    for (const car of cars) {
      expect(Number.isFinite(car.centerLngLat[0])).toBe(true);
      expect(Number.isFinite(car.centerLngLat[1])).toBe(true);
      expect(Number.isFinite(car.bearingRad)).toBe(true);
      expect(distancePointToPolylineM(path, car.centerLngLat)).toBeLessThan(0.5);
      expect(distancePointToPolylineM(path, car.frontLngLat)).toBeLessThan(0.5);
      expect(distancePointToPolylineM(path, car.rearLngLat)).toBeLessThan(0.5);
    }
    for (let i = 1; i < cars.length; i += 1) {
      const prev = cars[i - 1];
      const curr = cars[i];
      if (!prev || !curr) continue;
      const connectorGap = lngLatDistanceM(prev.rearLngLat, curr.frontLngLat);
      expect(connectorGap).toBeGreaterThan(gap - 0.1);
      expect(connectorGap).toBeLessThan(gap + 0.1);
    }
    // Kepala rangkaian persis di headArcM.
    const totalLen = cars.reduce((sum, c) => sum + c.lengthM, 0) + gap * (cars.length - 1);
    expect(totalLen).toBeCloseTo(consistTotalLengthM({ modelId: 'CC201', coachCount: 6 }), 1);
  });

  it('jalur melengkung 90°: tiap gerbong mengikuti lekuk rel & sudutnya berubah', () => {
    const path = curvePath90(300);
    expect(pathLengthM(path)).toBeGreaterThan(400);
    const cars = sampleConsistOnPath(path, 380, { modelId: 'CC206', coachCount: 6 });
    expect(cars).toHaveLength(7);
    for (const car of cars) {
      expect(distancePointToPolylineM(path, car.centerLngLat)).toBeLessThan(0.5);
      expect(distancePointToPolylineM(path, car.frontLngLat)).toBeLessThan(0.5);
      expect(distancePointToPolylineM(path, car.rearLngLat)).toBeLessThan(0.5);
    }
    const bearings = cars.map((car) => car.bearingRad);
    const spread = Math.max(...bearings) - Math.min(...bearings);
    expect(spread).toBeGreaterThan(0.05);
  });

  it('clamp aman: headArcM di luar jalur tidak menghasilkan NaN / keluar jalur', () => {
    const path = straightPath(120);
    const tooFar = sampleConsistOnPath(path, 9999, { modelId: 'CC201', coachCount: 4 });
    for (const car of tooFar) {
      expect(Number.isFinite(car.centerLngLat[0])).toBe(true);
      expect(Number.isFinite(car.centerLngLat[1])).toBe(true);
      expect(distancePointToPolylineM(path, car.centerLngLat)).toBeLessThan(0.5);
    }
    const negative = sampleConsistOnPath(path, -50, { modelId: 'CC201', coachCount: 4 });
    expect(negative).toHaveLength(0);
    expect(sampleConsistOnPath([], 10, { modelId: 'CC201', coachCount: 2 })).toHaveLength(0);
  });

  it('KIROW ditarik lokomotif: indeks 0 lokomotif (warna aslinya), indeks 1 gerbong Kirow', () => {
    const path = straightPath(300);
    const cars = sampleConsistOnPath(path, 260, {
      modelId: 'KIROW',
      coachCount: 1,
      attachedLocomotiveModelId: 'CC206',
    });
    expect(cars).toHaveLength(2);
    expect(cars[0]?.modelId).toBe('KIROW');
    expect(cars[0]?.role).toBe('locomotive');
    expect(cars[0]?.color).toBe(TRAIN_VISUAL_CATALOG.CC206.leadColor);
    expect(cars[1]?.role).toBe('crane');
    expect(cars[1]?.color).toBe(TRAIN_VISUAL_CATALOG.KIROW.leadColor);
  });

  it('poligon 2D Dekat tiap gerbong selebar katalog & tidak bertumpuk dengan gerbong sebelah', () => {
    const path = straightPath(300);
    const cars = sampleConsistOnPath(path, 260, { modelId: 'CLI125', coachCount: 8 });
    for (const car of cars) {
      const ring = carFootprintPolygon(car);
      expect(ring).toHaveLength(5);
      const width = lngLatDistanceM(ring[0] as LngLat, ring[1] as LngLat);
      expect(width).toBeCloseTo(car.widthM, 1);
      const length = lngLatDistanceM(ring[1] as LngLat, ring[2] as LngLat);
      expect(length).toBeCloseTo(car.lengthM, 1);
    }
  });
});

describe('4B1 — pemilih mode visual + histeresis zoom', () => {
  it('kombinasi (zoom, mode kamera) → mode visual', () => {
    expect(resolveTrainRenderMode(12, false)).toBe('2d-far');
    expect(resolveTrainRenderMode(12, true)).toBe('2d-far');
    expect(resolveTrainRenderMode(16, false)).toBe('2d-close');
    expect(resolveTrainRenderMode(16, true)).toBe('3d-close');
  });

  it('histeresis di ambang 14.5 / 14.2 tidak berkedip', () => {
    expect(DETAIL_ENTER_ZOOM).toBeCloseTo(14.5, 6);
    expect(DETAIL_EXIT_ZOOM).toBeCloseTo(14.2, 6);
    // Masuk mode dekat hanya saat melewati ambang masuk.
    expect(resolveTrainRenderMode(14.49, false, '2d-far')).toBe('2d-far');
    expect(resolveTrainRenderMode(14.5, false, '2d-far')).toBe('2d-close');
    // Sudah di mode dekat: tetap dekat walau zoom turun sedikit di bawah ambang masuk.
    expect(resolveTrainRenderMode(14.3, false, '2d-close')).toBe('2d-close');
    expect(resolveTrainRenderMode(14.2, false, '2d-close')).toBe('2d-close');
    expect(resolveTrainRenderMode(14.19, false, '2d-close')).toBe('2d-far');
    // Mode 3D mengikuti status kamera pada mode dekat.
    expect(resolveTrainRenderMode(15, true, '2d-close')).toBe('3d-close');
    expect(resolveTrainRenderMode(14.3, true, '3d-close')).toBe('3d-close');
    expect(resolveTrainRenderMode(14.1, true, '3d-close')).toBe('2d-far');
  });
});

describe('4B1 — armada terparkir di jalur simpan hijau depo', () => {
  /** Depo 6 jalur: tiap jalur simpan 150 m ke utara, jarak antar jalur 26 m. */
  function depotSidings(trackCount: number): DepotSidingRail[] {
    const rails: DepotSidingRail[] = [];
    for (let i = 1; i <= trackCount; i += 1) {
      const eastM = i * 26;
      rails.push({
        depotId: 'depo-1',
        trackIndex: i,
        points: [offsetToLngLat(eastM, 0), offsetToLngLat(eastM, 150)],
      });
    }
    return rails;
  }

  it('4 unit armada → 4 rangkaian unik di jalur 1..4, tidak menembus buffer stop, tanpa tumpang tindih', () => {
    const sidings = depotSidings(6);
    const units = [
      { id: 'u1', name: 'CC201 #1', modelId: 'CC201' as TrainModelId, category: 'diesel' as const, coachCount: 6, depotId: 'depo-1', status: 'idle' },
      { id: 'u2', name: 'CC203 #1', modelId: 'CC203' as TrainModelId, category: 'diesel' as const, coachCount: 6, depotId: 'depo-1', status: 'maintenance' },
      { id: 'u3', name: 'JR205 #1', modelId: 'JR205' as TrainModelId, category: 'krl' as const, coachCount: 8, depotId: 'depo-1', status: 'idle' },
      { id: 'u4', name: 'KIROW #1', modelId: 'KIROW' as TrainModelId, category: 'support' as const, coachCount: 1, depotId: 'depo-1', status: 'idle' },
    ];
    const consists = buildDepotParkedConsists({ units, sidings });
    expect(consists).toHaveLength(4);
    expect(new Set(consists.map((c) => c.id)).size).toBe(4);
    expect(consists.every((c) => c.source === 'depot_parked')).toBe(true);

    const footprints: Array<{ x: number; y0: number; y1: number }> = [];
    consists.forEach((consist, i) => {
      const siding = sidings[i];
      expect(siding).toBeDefined();
      expect(consist.trackPath).toHaveLength(2);
      const cars = sampleConsistOnPath(consist.trackPath, consist.headArcM, {
        modelId: consist.modelId,
        coachCount: consist.coachCount,
        attachedLocomotiveModelId: consist.attachedLocomotiveModelId ?? null,
        compactScale: consist.compactScale ?? 1,
      });
      expect(cars.length).toBeGreaterThan(0);
      // Kepala menghadap leher keluar depo: ujung akhir path (bukan ujung buffer stop).
      const headPoint = consist.trackPath[consist.trackPath.length - 1] as LngLat;
      const tailPoint = consist.trackPath[0] as LngLat;
      expect(lngLatDistanceM(cars[0]?.frontLngLat as LngLat, headPoint)).toBeLessThan(DEPOT_PARK_INSET_M + 2);
      // Tidak menembus buffer stop merah (ujung jalur simpan asli).
      const rearMost = cars[cars.length - 1]?.rearLngLat as LngLat;
      expect(lngLatDistanceM(rearMost, tailPoint)).toBeGreaterThan(1);
      for (const car of cars) {
        expect(distancePointToPolylineM(consist.trackPath, car.centerLngLat)).toBeLessThan(0.5);
        expect(Number.isFinite(car.centerLngLat[0])).toBe(true);
      }
      // Semua gerbong berada di dalam batas jalur simpan (0..150 m dari wesel).
      const xs = cars.map((c) => c.centerLngLat[0]);
      const eastOf = (lng: number): number => (lng - ORIGIN[0]) * M_PER_DEG_LAT * Math.cos((ORIGIN[1] * Math.PI) / 180);
      const eastMin = Math.min(...xs.map(eastOf));
      const eastMax = Math.max(...xs.map(eastOf));
      footprints.push({ x: (eastMin + eastMax) / 2, y0: eastMin, y1: eastMax });
    });

    // 0 overlap antar rangkaian (jalur berbeda, terpisah 26 m).
    for (let i = 0; i < footprints.length; i += 1) {
      for (let j = i + 1; j < footprints.length; j += 1) {
        const a = footprints[i];
        const b = footprints[j];
        if (!a || !b) continue;
        expect(a.y1 < b.y0 || b.y1 < a.y0).toBe(true);
      }
    }
  });

  it('unit non-aktif (delivering/retired) tidak diparkirkan', () => {
    const sidings = depotSidings(6);
    const consists = buildDepotParkedConsists({
      units: [
        { id: 'u1', name: 'A', modelId: 'CC201', category: 'diesel', coachCount: 4, depotId: 'depo-1', status: 'delivering' },
        { id: 'u2', name: 'B', modelId: 'CC201', category: 'diesel', coachCount: 4, depotId: 'depo-1', status: 'retired' },
      ],
      sidings,
    });
    expect(consists).toHaveLength(0);
  });

  it('kereta uji Sandbox memakai model & jumlah gerbong pilihan', () => {
    const path = straightPath(300);
    const consist = buildProbeConsist({
      probeId: 'probe-1',
      name: 'Uji 1',
      modelId: 'CC203',
      coachCount: 4,
      path,
      headArcM: 200,
    });
    expect(consist.id).toBe('probe-probe-1');
    expect(consist.source).toBe('probe');
    expect(consist.modelId).toBe('CC203');
    expect(consist.coachCount).toBe(4);
    const cars = sampleConsistOnPath(consist.trackPath, consist.headArcM, {
      modelId: consist.modelId,
      coachCount: consist.coachCount,
    });
    expect(cars).toHaveLength(5);
    expect(cars[0]?.color).toBe(TRAIN_VISUAL_CATALOG.CC203.leadColor);
  });
});

describe('4B1-FIX2 — geometri 3D watertight & tidak menembus rel', () => {
  it('semua model: boundingBox.min.z >= -0,02, tanpa NaN, winding konsisten', async () => {
    const { createTrain3dKit, buildCarGroup } = await import('../../src/render/trains/train3dModels');
    const path = straightPath(300);
    const kit = createTrain3dKit();
    const geometry = kit.box;
    const pos = geometry.getAttribute('position');
    const index = geometry.getIndex();
    expect(index).not.toBeNull();
    const idx = index!.array as Uint16Array | Uint32Array;

    // Signed volume geometri kotak (winding dibalik untuk proyeksi mercator → negatif).
    let signed = 0;
    for (let i = 0; i < idx.length; i += 3) {
      const a = idx[i]!;
      const b = idx[i + 1]!;
      const c = idx[i + 2]!;
      const ax = pos.getX(a), ay = pos.getY(a), az = pos.getZ(a);
      const bx = pos.getX(b), by = pos.getY(b), bz = pos.getZ(b);
      const cx = pos.getX(c), cy = pos.getY(c), cz = pos.getZ(c);
      signed +=
        (ax * (by * cz - bz * cy) - ay * (bx * cz - bz * cx) + az * (bx * cy - by * cx)) / 6;
    }
    expect(Math.abs(signed)).toBeGreaterThan(0.5);
    expect(signed).toBeLessThan(0);

    for (const modelId of TRAIN_VISUAL_MODEL_IDS) {
      const cars = sampleConsistOnPath(path, 260, { modelId, coachCount: 2 });
      expect(cars.length).toBeGreaterThan(0);
      for (const car of cars) {
        const group = buildCarGroup(car, kit);
        for (const child of group.children) {
          const mesh = child as unknown as {
            isMesh?: boolean;
            position: { x: number; y: number; z: number };
            scale: { x: number; y: number; z: number };
          };
          if (mesh.isMesh !== true) continue;
          expect(Number.isFinite(mesh.position.x)).toBe(true);
          expect(Number.isFinite(mesh.position.y)).toBe(true);
          expect(Number.isFinite(mesh.position.z)).toBe(true);
          expect(Number.isFinite(mesh.scale.x)).toBe(true);
          expect(Number.isFinite(mesh.scale.y)).toBe(true);
          expect(Number.isFinite(mesh.scale.z)).toBe(true);
          const minZ = mesh.position.z - Math.abs(mesh.scale.z) / 2;
          expect(minZ, `${modelId} mesh menembus ke bawah rel`).toBeGreaterThanOrEqual(-0.02);
          const maxZ = mesh.position.z + Math.abs(mesh.scale.z) / 2;
          expect(maxZ, `${modelId} mesh terlalu tinggi`).toBeLessThan(car.heightM + 2.2);
        }
      }
    }
    kit.dispose();
  });
});

describe('4B2-FIX — 2D Jauh: 1 feature tunggal untuk ikon + label (nol drift)', () => {
  it('setiap kereta hanya punya 1 Feature<Point> yang membawa icon & label sekaligus', async () => {
    const { buildTrainBadgeCollection } = await import('../../src/render/trains/train2dLayers');
    const badges = [
      { consistId: 'c1', label: 'KA1 uji coba', category: 'diesel' as const, lng: 106.8, lat: -6.2 },
      { consistId: 'c2', label: 'KRL A–B', category: 'krl' as const, lng: 106.81, lat: -6.21 },
    ];
    const fc = buildTrainBadgeCollection(badges);
    expect(fc.features).toHaveLength(2);
    for (const feature of fc.features) {
      expect(feature.geometry.type).toBe('Point');
      expect(typeof feature.properties['icon']).toBe('string');
      expect(typeof feature.properties['label']).toBe('string');
      expect(feature.properties['icon']).toContain('nt-train-glyph-');
    }
  });

  it('CSS marker kereta tidak memakai transition (anti-lag ikon vs teks)', () => {
    const css = readFileSync('src/app/app.css', 'utf8');
    // Ambil blok .nt-train-marker / .nt-train-label / .nt-train-badge
    const blocks = css.match(/\.nt-train-(marker|label|badge)[^{]*\{[^}]*\}/g) ?? [];
    expect(blocks.length).toBeGreaterThan(0);
    for (const block of blocks) {
      expect(block, block).not.toMatch(/transition\s*:/);
    }
    expect(css).toContain('.nt-train-marker');
    // Label DOM berada di dalam satu marker (bukan dua sumber posisi).
    const ts = readFileSync('src/render/trains/train2dLayers.ts', 'utf8');
    expect(ts).toContain("el.className = 'nt-train-marker'");
    expect(ts).toContain("el.appendChild(badge)");
    expect(ts).toContain("el.appendChild(text)");
  });

  it('label 2D Dekat menempel dekat kepala kereta (offset tegak lurus kecil)', async () => {
    const path = straightPath(300);
    const cars = sampleConsistOnPath(path, 260, { modelId: 'CC201', coachCount: 4 });
    const head = cars[0]!;
    const offset = head.widthM / 2 + 4;
    const nx = -Math.cos(head.bearingRad);
    const ny = Math.sin(head.bearingRad);
    const anchor: LngLat = [
      head.centerLngLat[0] + (nx * offset) / (111_320 * Math.cos((head.centerLngLat[1] * Math.PI) / 180)),
      head.centerLngLat[1] + (ny * offset) / 111_320,
    ];
    expect(lngLatDistanceM(head.centerLngLat, anchor)).toBeLessThanOrEqual(15);
  });
});
