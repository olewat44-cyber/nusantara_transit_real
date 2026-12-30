/**
 * trains/train3dLayer.ts — Mode 3 (3D Jarak Dekat) lewat MapLibre `CustomLayerInterface`.
 *
 * - Berbagi konteks WebGL2 MapLibre (`renderer.autoClear = false`, `renderer.resetState()`).
 * - LOCAL-ORIGIN ANCHOR: koordinat Web Mercator absolut tidak pernah masuk atribut mesh;
 *   setiap gerbong diposisikan relatif dalam satuan meter terhadap anchor klaster
 *   (selisih dihitung di float64 JavaScript) → nol float32 jitter.
 * - Hemat GPU: `triggerRepaint()` hanya saat data berubah (bukan loop 60 fps saat statis).
 */

import * as THREE from 'three';
import { MercatorCoordinate, type CustomLayerInterface, type Map as MapLibreMap } from 'maplibre-gl';
import { sampleConsist } from './trainGeometry';
import { buildCarGroup, createTrain3dKit, type Train3dKit } from './train3dModels';
import type { TrainRenderConsist } from './types';

export const TRAIN_3D_LAYER_ID = 'nt-trains-3d';

export interface Train3dHandle {
  readonly ok: boolean;
  readonly reason: string | null;
  setConsists(consists: ReadonlyArray<TrainRenderConsist>): void;
  setVisible(visible: boolean): void;
  destroy(): void;
}

function emptyHandle(reason: string): Train3dHandle {
  return {
    ok: false,
    reason,
    setConsists: () => undefined,
    setVisible: () => undefined,
    destroy: () => undefined,
  };
}

/** Sidik ringan data rangkaian: rebuild scene hanya saat posisi/komposisi benar-benar berubah. */
function consistSignature(consists: ReadonlyArray<TrainRenderConsist>): string {
  return consists
    .map(
      (c) =>
        `${c.id}:${c.modelId}:${c.coachCount}:${Math.round(c.headArcM * 2)}:${c.trackPath.length}:${
          c.trackPath[0] ? `${c.trackPath[0][0].toFixed(5)},${c.trackPath[0][1].toFixed(5)}` : '-'
        }:${Math.round((c.compactScale ?? 1) * 100)}`,
    )
    .join('|');
}

/**
 * Pasang layer 3D kereta. Mengembalikan handle aman: bila WebGL/three gagal, `ok=false`
 * sehingga pemanggil bisa fallback mulus ke Mode 2D Dekat tanpa crash.
 */
export function mountTrain3dLayer(map: MapLibreMap): Train3dHandle {
  let gl: WebGL2RenderingContext | null;
  try {
    gl = map.getCanvas().getContext('webgl2') as WebGL2RenderingContext | null;
  } catch {
    gl = null;
  }
  if (!gl) return emptyHandle('Konteks WebGL2 tidak tersedia untuk Three.js.');

  let renderer: THREE.WebGLRenderer;
  try {
    renderer = new THREE.WebGLRenderer({
      canvas: map.getCanvas(),
      context: gl as unknown as WebGL2RenderingContext,
      antialias: true,
    });
  } catch (error) {
    return emptyHandle(error instanceof Error ? error.message : String(error));
  }
  renderer.autoClear = false;

  const scene = new THREE.Scene();
  const camera = new THREE.Camera();
  const anchorGroup = new THREE.Group();
  const carsGroup = new THREE.Group();
  anchorGroup.add(carsGroup);
  scene.add(anchorGroup);

  const hemi = new THREE.HemisphereLight(0xffffff, 0x94a3b8, 2.4);
  const dir = new THREE.DirectionalLight(0xffffff, 1.7);
  dir.position.set(0.4, -0.5, 1);
  const ambient = new THREE.AmbientLight(0xffffff, 0.9);
  scene.add(hemi);
  scene.add(dir);
  scene.add(ambient);

  const kit: Train3dKit = createTrain3dKit();
  let visible = false;
  let hasContent = false;
  let lastSignature = '';
  // Anchor mercator (float64) — ditransformasikan ke matriks proyeksi di CPU agar shader
  // hanya menerima koordinat lokal meter (≤ ~200 m) dan terhindar dari kehilangan presisi
  // float32 saat menjumlahkan 0,75 (mercator) + 1e-7 (meter).
  let anchorX = 0;
  let anchorY = 0;
  let anchorScale = 1;

  const clearCars = (): void => {
    // Geometri & material dipakai bersama (kit) → cukup lepas dari graf scene, tanpa dispose.
    for (const child of [...carsGroup.children]) carsGroup.remove(child);
  };

  const rebuild = (consists: ReadonlyArray<TrainRenderConsist>): void => {
    clearCars();
    const samples = consists
      .map((consist) => ({ consist, cars: consist.placedCars ?? sampleConsist(consist) }))
      .filter((entry) => entry.cars.length > 0);
    if (samples.length === 0) {
      hasContent = false;
      anchorGroup.position.set(0, 0, 0);
      return;
    }
    // Anchor = pusat seluruh gerbong (float64).
    let sumLng = 0;
    let sumLat = 0;
    let count = 0;
    for (const entry of samples) {
      for (const car of entry.cars) {
        sumLng += car.centerLngLat[0];
        sumLat += car.centerLngLat[1];
        count += 1;
      }
    }
    const anchorLL: [number, number] = [sumLng / count, sumLat / count];
    const anchor = MercatorCoordinate.fromLngLat(anchorLL, 0);
    const unitPerMeter = anchor.meterInMercatorCoordinateUnits();
    anchorX = anchor.x;
    anchorY = anchor.y;
    anchorScale = unitPerMeter;
    // Semua koordinat objek tetap dalam METER lokal terhadap anchor.
    anchorGroup.position.set(0, 0, 0);
    anchorGroup.scale.setScalar(1);

    for (const entry of samples) {
      for (const car of entry.cars) {
        const mc = MercatorCoordinate.fromLngLat([car.centerLngLat[0], car.centerLngLat[1]], 0);
        const group = buildCarGroup(car, kit);
        group.position.set((mc.x - anchor.x) / unitPerMeter, (mc.y - anchor.y) / unitPerMeter, 0);
        group.rotation.z = car.bearingRad - Math.PI / 2;
        carsGroup.add(group);
      }
    }
    hasContent = count > 0;
  };

  const layer: CustomLayerInterface = {
    id: TRAIN_3D_LAYER_ID,
    type: 'custom',
    renderingMode: '3d',
    render: (_gl, options) => {
      if (!visible || !hasContent) return;
      type ProjectionOptions = {
        readonly defaultProjectionData?: { readonly mainMatrix?: number[] };
        readonly mainMatrix?: number[];
      };
      const opts = options as unknown as ProjectionOptions;
      const mainMatrix = opts.defaultProjectionData?.mainMatrix ?? opts.mainMatrix;
      if (!mainMatrix) return;
      const projection = new THREE.Matrix4().fromArray(mainMatrix);
      // mainMatrix menerima koordinat mercator [0..1]; pre-multiply anchor (float64 JS)
      // sehingga shader cukup mengalikan koordinat lokal meter.
      const anchorMatrix = new THREE.Matrix4()
        .makeTranslation(anchorX, anchorY, 0)
        .multiply(new THREE.Matrix4().makeScale(anchorScale, anchorScale, anchorScale));
      projection.multiply(anchorMatrix);
      camera.projectionMatrix = projection;
      // ── State WebGL bersih (hasil audit BF-4) ──
      const gl = renderer.getContext();
      renderer.resetState();
      gl.enable(gl.DEPTH_TEST);
      gl.depthFunc(gl.LEQUAL);
      gl.depthMask(true);
      gl.enable(gl.CULL_FACE);
      gl.cullFace(gl.BACK);
      gl.disable(gl.BLEND);
      // Depth buffer peta 2D dibersihkan agar kereta 3D tidak bertabrakan dengan geometri datar.
      renderer.clearDepth();
      renderer.render(scene, camera);
      // Kembalikan state agar layer MapLibre lain tidak terpengaruh.
      gl.frontFace(gl.CCW);
      renderer.resetState();
    },
  };

  try {
    map.addLayer(layer);
  } catch (error) {
    renderer.dispose();
    kit.dispose();
    return emptyHandle(error instanceof Error ? error.message : String(error));
  }

  return {
    ok: true,
    reason: null,
    setConsists(consists) {
      const signature = consistSignature(consists);
      if (signature === lastSignature) return;
      lastSignature = signature;
      try {
        rebuild(consists);
        if (visible) map.triggerRepaint();
      } catch {
        hasContent = false;
      }
    },
    setVisible(next) {
      if (visible === next) return;
      visible = next;
      try {
        if (map.getLayer(TRAIN_3D_LAYER_ID)) {
          map.setLayoutProperty(TRAIN_3D_LAYER_ID, 'visibility', next ? 'visible' : 'none');
        }
      } catch {
        // visibilitas internal tetap tercatat
      }
      if (next) map.triggerRepaint();
    },
    destroy() {
      visible = false;
      clearCars();
      try {
        if (map.getLayer(TRAIN_3D_LAYER_ID)) map.removeLayer(TRAIN_3D_LAYER_ID);
      } catch {
        // peta mungkin sudah dibongkar
      }
      kit.dispose();
      try {
        renderer.dispose();
      } catch {
        // abaikan
      }
    },
  };
}
