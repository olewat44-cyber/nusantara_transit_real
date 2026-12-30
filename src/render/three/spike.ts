/**
 * spike.ts — T-01 (opsional, terisolasi): uji CustomLayerInterface Three.js di MapLibre.
 *
 * Menguji 1 kubus low-poly di Monas [106.8272, -6.1754] pada pitch 0°, 30°, 60° untuk
 * membuktikan tidak ada camera drift. Dimuat lazy (dynamic import 'three') dan hanya
 * diaktifkan lewat tombol debug atau ?debug=3d-spike.
 *
 * maplibre-gl terpasang: v6 (render(gl, options) → options.defaultProjectionData.mainMatrix).
 */

import {
  MercatorCoordinate,
  type CustomLayerInterface,
  type Map as MapLibreMap,
} from 'maplibre-gl';

export const MONAS_COORD = { lng: 106.8272, lat: -6.1754 } as const;
export const SPIKE_LAYER_ID = 't01-three-spike';
export const SPIKE_CUBE_SIZE_M = 120;
export const SPIKE_CUBE_HEIGHT_M = 180;
export const SPIKE_TEST_PITCHES = [0, 30, 60] as const;

export interface ThreeSpikeHandle {
  readonly ok: boolean;
  readonly reason: string | null;
  /** Hapus layer & lepaskan resource GPU. */
  remove(): void;
}

/**
 * Pasang kubus uji Three.js di Monas. Tidak melakukan apa pun bila peta belum siap.
 * Aman dipanggil kapan pun: kegagalan (three tidak ada, WebGL gagal) dikembalikan sebagai handle.ok=false.
 */
export async function mountThreeSpike(map: MapLibreMap): Promise<ThreeSpikeHandle> {
  try {
    if (!map.getLayer('background')) {
      return { ok: false, reason: 'Peta belum siap (style belum dimuat).', remove: () => undefined };
    }
    if (map.getLayer(SPIKE_LAYER_ID)) {
      return { ok: true, reason: null, remove: () => map.removeLayer(SPIKE_LAYER_ID) };
    }

    const THREE = await import('three');

    const origin = MercatorCoordinate.fromLngLat([MONAS_COORD.lng, MONAS_COORD.lat], 0);
    const metersPerMercatorUnit = origin.meterInMercatorCoordinateUnits();

    const scene = new THREE.Scene();
    const camera = new THREE.Camera();

    // Kubus low-poly (BoxGeometry 1 segmen) + garis tepi agar pitch mudah diamati.
    const geometry = new THREE.BoxGeometry(1, 1, 1);
    const material = new THREE.MeshNormalMaterial();
    const cube = new THREE.Mesh(geometry, material);
    const edgesGeometry = new THREE.EdgesGeometry(geometry);
    const edgesMaterial = new THREE.LineBasicMaterial({ color: 0x0f4c81 });
    const edges = new THREE.LineSegments(edgesGeometry, edgesMaterial);
    cube.add(edges);

    const width = SPIKE_CUBE_SIZE_M * metersPerMercatorUnit;
    const depth = SPIKE_CUBE_SIZE_M * metersPerMercatorUnit;
    const height = SPIKE_CUBE_HEIGHT_M * metersPerMercatorUnit;
    // Titik origin = pusat alas kubus di permukaan tanah Monas.
    cube.scale.set(width, depth, height);
    cube.position.set(0, 0, height / 2);
    cube.matrixAutoUpdate = false;
    cube.updateMatrix();
    const anchor = new THREE.Matrix4().makeTranslation(origin.x, origin.y, origin.z);
    cube.applyMatrix4(anchor);
    scene.add(cube);

    const gl = map.getCanvas().getContext('webgl2');
    if (!gl) {
      return { ok: false, reason: 'Konteks WebGL2 tidak tersedia untuk Three.js.', remove: () => undefined };
    }
    const renderer = new THREE.WebGLRenderer({
      canvas: map.getCanvas(),
      context: gl as unknown as WebGL2RenderingContext,
      antialias: true,
    });
    renderer.autoClear = false;

    const layer: CustomLayerInterface = {
      id: SPIKE_LAYER_ID,
      type: 'custom',
      renderingMode: '3d',
      render: (_gl, options) => {
        // MapLibre v6: matriks proyeksi utama ada di defaultProjectionData.mainMatrix.
        const mainMatrix = options.defaultProjectionData.mainMatrix as unknown as number[];
        camera.projectionMatrix = new THREE.Matrix4().fromArray(mainMatrix);
        renderer.resetState();
        renderer.render(scene, camera);
        map.triggerRepaint();
      },
    };

    map.addLayer(layer);
    map.triggerRepaint();

    const remove = (): void => {
      try {
        if (map.getLayer(SPIKE_LAYER_ID)) map.removeLayer(SPIKE_LAYER_ID);
      } catch {
        // peta mungkin sudah dibongkar
      }
      geometry.dispose();
      material.dispose();
      edgesGeometry.dispose();
      edgesMaterial.dispose();
      renderer.dispose();
    };

    return { ok: true, reason: null, remove };
  } catch (error) {
    return {
      ok: false,
      reason: error instanceof Error ? error.message : String(error),
      remove: () => undefined,
    };
  }
}

/** Apakah URL meminta spike T-01 aktif (?debug=3d-spike). */
export function isSpikeRequested(search: string): boolean {
  try {
    const params = new URLSearchParams(search);
    return params.get('debug') === '3d-spike';
  } catch {
    return false;
  }
}
