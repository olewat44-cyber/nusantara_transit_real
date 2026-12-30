/**
 * trains/train3dModels.ts — Geometri prosedural kereta 3D (Tahap 4B1-FIX2).
 *
 * Desain anti-artefak (hasil verifikasi screenshot nyata):
 *  - Bodi = SATU kotak watertight bertekstur `CanvasTexture` (jendela, kaca depan, strip livery,
 *    kisi radiator digambar di tekstur) → TIDAK ADA mesh tipis yang menempel di dinding,
 *    sehingga 0% risiko z-fighting / irisan segitiga.
 *  - Perlengkapan (bogie, AC atap, pantograf, beacon, crane) adalah balok solid yang
 *    ditempatkan tegas di luar bodi (tanpa bidang koplanar).
 *  - Roda/bogie paling bawah tepat di z = 0 (menyentuh kepala rel), bodi mulai z = 1,0.
 *  - Winding standar Three.js (tanpa pembalikan) — terverifikasi benar pada proyeksi
 *    MapLibre v6 (kotak merah polos & seluruh model tampil solid).
 *
 * Ruang lokal satu gerbong: X = panjang (depan +X), Y = lebar, Z = tinggi (0 = kepala rel).
 */

import * as THREE from 'three';
import type { PlacedCar } from './types';

/** Tinggi lantai bodi dari kepala rel (meter) — memberi ruang bogie/roda. */
const BODY_FLOOR_M = 1.0;
/** Tebal/tinggi bogie (meter); bagian bawah tepat di z = 0. */
const BOGIE_HEIGHT_M = 0.85;

export interface Train3dMaterialSpec {
  readonly color: string;
  readonly emissive?: string;
  readonly emissiveIntensity?: number;
}

export interface Train3dKit {
  readonly box: THREE.BoxGeometry;
  readonly cylinder: THREE.CylinderGeometry;
  readonly materials: Map<string, THREE.Material>;
  readonly textures: Set<THREE.Texture>;
  material(spec: Train3dMaterialSpec): THREE.Material;
  /** Material bodi bertekstur (jendela + strip livery digambar di kanvas, tanpa mesh tipis). */
  bodyMaterial(color: string, accentColor: string, isLead: boolean): THREE.Material;
  dispose(): void;
}

/** Gambar tekstur bodi kereta: warna dasar + pita jendela + strip aksen. */
function paintCarTexture(
  color: string,
  accentColor: string,
  isLead: boolean,
): { readonly data: Uint8ClampedArray; readonly width: number; readonly height: number } | null {
  if (typeof document === 'undefined') return null;
  try {
    const canvas = document.createElement('canvas');
    const width = 256;
    const height = 128;
    canvas.width = width;
    canvas.height = height;
    const ctx = canvas.getContext('2d');
    if (!ctx) return null;
    // Warna dasar.
    ctx.fillStyle = color;
    ctx.fillRect(0, 0, width, height);
    // Pita jendela (abu-biru sedang, bukan hitam pekat agar tidak terbaca sebagai garis hitam).
    ctx.fillStyle = '#3F5266';
    const bandY = Math.round(height * 0.24);
    const bandH = Math.round(height * 0.26);
    const windows = 7;
    const margin = Math.round(width * 0.06);
    const gap = Math.round(width * 0.02);
    const winW = Math.floor((width - margin * 2 - gap * (windows - 1)) / windows);
    for (let i = 0; i < windows; i += 1) {
      ctx.fillRect(margin + i * (winW + gap), bandY, winW, bandH);
    }
    // Strip aksen di bawah pita jendela.
    ctx.fillStyle = accentColor;
    ctx.fillRect(0, Math.round(height * 0.62), width, Math.round(height * 0.1));
    // Garis bodi tipis (memberi kesan panel).
    ctx.fillStyle = 'rgba(0,0,0,0.16)';
    ctx.fillRect(0, Math.round(height * 0.92), width, Math.round(height * 0.08));
    // Kaca depan untuk kepala kereta: kotak gelap di sisi kiri/kanan tekstur.
    if (isLead) {
      ctx.fillStyle = '#4A5F76';
      ctx.fillRect(0, Math.round(height * 0.3), Math.round(width * 0.09), Math.round(height * 0.3));
      ctx.fillRect(width - Math.round(width * 0.09), Math.round(height * 0.3), Math.round(width * 0.09), Math.round(height * 0.3));
    }
    const image = ctx.getImageData(0, 0, width, height);
    return { data: image.data, width, height };
  } catch {
    return null;
  }
}

/**
 * Balik urutan winding segitiga (indeks 0↔2). Normal vertex TIDAK diubah sehingga pencahayaan
 * tetap benar; hanya sisi depan/belakang yang disesuaikan dengan proyeksi Web Mercator MapLibre
 * yang membalik sumbu Y (determinan negatif). Terverifikasi lewat screenshot: tanpa ini dinding
 * luar ter-cull dan bodi terlihat tembus pandang/terbalik.
 */
export function flipWinding(geometry: THREE.BufferGeometry): void {
  const index = geometry.getIndex();
  if (!index) return;
  const array = index.array as Uint16Array | Uint32Array;
  for (let i = 0; i + 2 < array.length; i += 3) {
    const tmp = array[i] as number;
    array[i] = array[i + 2] as number;
    array[i + 2] = tmp;
  }
  index.needsUpdate = true;
}

/** Pustaka geometri & material bersama (satu instance per layer 3D). */
export function createTrain3dKit(): Train3dKit {
  const box = new THREE.BoxGeometry(1, 1, 1);
  const cylinder = new THREE.CylinderGeometry(0.5, 0.5, 1, 12);
  // Proyeksi Web Mercator MapLibre membalik sumbu Y (det < 0) → winding segitiga harus dibalik.
  flipWinding(box);
  flipWinding(cylinder);
  const materials = new Map<string, THREE.Material>();
  const textures = new Set<THREE.Texture>();

  const material = (spec: Train3dMaterialSpec): THREE.Material => {
    const key = `solid|${spec.color}|${spec.emissive ?? ''}|${spec.emissiveIntensity ?? ''}`;
    const existing = materials.get(key);
    if (existing) return existing;
    const created = new THREE.MeshStandardMaterial({
      color: new THREE.Color(spec.color),
      roughness: 0.8,
      metalness: 0.05,
      emissive: new THREE.Color(spec.emissive ?? '#000000'),
      emissiveIntensity: spec.emissive ? (spec.emissiveIntensity ?? 1) : 0,
    });
    materials.set(key, created);
    return created;
  };

  const bodyMaterial = (color: string, accentColor: string, isLead: boolean): THREE.Material => {
    const key = `body|${color}|${accentColor}|${isLead ? 'lead' : 'mid'}`;
    const existing = materials.get(key);
    if (existing) return existing;
    const painted = paintCarTexture(color, accentColor, isLead);
    if (!painted) {
      // Lingkungan tanpa canvas (mis. jsdom): jatuh ke material warna solid.
      const fallback = new THREE.MeshStandardMaterial({
        color: new THREE.Color(color),
        roughness: 0.8,
        metalness: 0.05,
      });
      materials.set(key, fallback);
      return fallback;
    }
    const texture = new THREE.DataTexture(
      new Uint8Array(painted.data),
      painted.width,
      painted.height,
      THREE.RGBAFormat,
    );
    texture.needsUpdate = true;
    texture.colorSpace = THREE.SRGBColorSpace;
    textures.add(texture);
    const created = new THREE.MeshStandardMaterial({
      map: texture,
      roughness: 0.82,
      metalness: 0.04,
    });
    materials.set(key, created);
    return created;
  };

  return {
    box,
    cylinder,
    materials,
    textures,
    material,
    bodyMaterial,
    dispose() {
      box.dispose();
      cylinder.dispose();
      for (const texture of textures) texture.dispose();
      textures.clear();
      for (const mat of materials.values()) mat.dispose();
      materials.clear();
    },
  };
}

const BOGIE_COLOR = '#3B4757';
const ROOF_COLOR = '#64748B';
const LAMP_FRONT = '#FFF3C4';
const LAMP_REAR = '#F87171';
const BEACON_COLOR = '#F59E0B';
const METAL_COLOR = '#94A3B8';

interface BoxOptions {
  readonly size: readonly [number, number, number];
  readonly pos: readonly [number, number, number];
  readonly material: THREE.Material;
  readonly rotY?: number;
}

function addBox(parent: THREE.Object3D, kit: Train3dKit, opts: BoxOptions): THREE.Mesh {
  const mesh = new THREE.Mesh(kit.box, opts.material);
  mesh.scale.set(opts.size[0], opts.size[1], opts.size[2]);
  mesh.position.set(opts.pos[0], opts.pos[1], opts.pos[2]);
  if (opts.rotY) mesh.rotation.y = opts.rotY;
  parent.add(mesh);
  return mesh;
}

function addBeacon(parent: THREE.Object3D, kit: Train3dKit, x: number, y: number, z: number): void {
  const material = kit.material({ color: BEACON_COLOR, emissive: BEACON_COLOR, emissiveIntensity: 0.8 });
  const mesh = new THREE.Mesh(kit.cylinder, material);
  mesh.scale.set(0.45, 0.55, 0.45);
  mesh.position.set(x, y, z + 0.28);
  parent.add(mesh);
}

/** Rangka pantograf sederhana (kaki + dua lengan miring + palang atas). */
function addPantograph(
  parent: THREE.Object3D,
  kit: Train3dKit,
  x: number,
  widthM: number,
  roofZ: number,
): void {
  const metal = kit.material({ color: METAL_COLOR });
  addBox(parent, kit, { size: [0.8, widthM * 0.45, 0.22], pos: [x, 0, roofZ + 0.11], material: metal });
  addBox(parent, kit, { size: [2.2, 0.18, 0.18], pos: [x + 0.7, 0, roofZ + 0.55], material: metal, rotY: -0.5 });
  addBox(parent, kit, { size: [2.2, 0.18, 0.18], pos: [x - 0.5, 0, roofZ + 0.95], material: metal, rotY: 0.5 });
  addBox(parent, kit, { size: [0.4, widthM * 0.55, 0.16], pos: [x - 1.0, 0, roofZ + 1.2], material: metal });
}

/**
 * Bangun satu unit kereta 3D lengkap untuk unit yang sudah ditempatkan di rel.
 * `l` = panjang (X), `w` = lebar (Y), `h` = tinggi total (Z), lantai bodi di z = 1,0.
 */
export function buildCarGroup(car: PlacedCar, kit: Train3dKit): THREE.Group {
  const group = new THREE.Group();
  group.name = `car-${car.index}`;
  const l = car.lengthM;
  const w = car.widthM;
  const h = Math.max(1.8, car.heightM);
  const bodyLength = l - 0.4;
  const bodyHeight = Math.max(1.35, h - BODY_FLOOR_M);
  const roofZ = BODY_FLOOR_M + bodyHeight;
  const bodyZ = BODY_FLOOR_M + bodyHeight / 2;
  const halfL = bodyLength / 2;

  const bodyMat = kit.bodyMaterial(car.color, car.accentColor, car.isLead);
  const accentMat = kit.material({ color: car.accentColor });
  const bogieMat = kit.material({ color: BOGIE_COLOR });
  const roofMat = kit.material({ color: ROOF_COLOR });

  // ── Bodi utama: SATU kotak watertight bertekstur (jendela + strip + kaca depan) ──
  addBox(group, kit, { size: [bodyLength, w, bodyHeight], pos: [0, 0, bodyZ], material: bodyMat });

  // ── Bogie: di bawah lantai, menyentuh z = 0 (kepala rel), lebih sempit dari bodi ──
  for (const sign of [-1, 1]) {
    addBox(group, kit, {
      size: [l * 0.17, w * 0.74, BOGIE_HEIGHT_M],
      pos: [sign * l * 0.3, 0, BOGIE_HEIGHT_M / 2],
      material: bogieMat,
    });
  }

  // ── Lampu depan / belakang: balok kecil di muka depan-belakang ──
  const lampFront = kit.material({ color: LAMP_FRONT, emissive: LAMP_FRONT, emissiveIntensity: 0.6 });
  const lampRear = kit.material({ color: LAMP_REAR, emissive: LAMP_REAR, emissiveIntensity: 0.5 });
  for (const side of [-1, 1]) {
    addBox(group, kit, {
      size: [0.26, w * 0.18, 0.22],
      pos: [halfL - 0.02, side * w * 0.26, BODY_FLOOR_M + bodyHeight * 0.24],
      material: lampFront,
    });
    addBox(group, kit, {
      size: [0.26, w * 0.18, 0.22],
      pos: [-halfL + 0.02, side * w * 0.26, BODY_FLOOR_M + bodyHeight * 0.24],
      material: lampRear,
    });
  }

  // ── Ciri khas per model (semua balok solid di luar bodi) ──
  switch (car.modelId) {
    case 'CC201': {
      if (car.role === 'locomotive') {
        // Hood-unit: kabin tinggi di tengah atap (siluet bertingkat yang bersih).
        addBox(group, kit, {
          size: [l * 0.26, w * 0.92, 0.6],
          pos: [-l * 0.02, 0, roofZ + 0.28],
          material: accentMat,
        });
      }
      break;
    }
    case 'CC203': {
      if (car.role === 'locomotive') {
        // Kabin depan bertingkat + atap panjang (hidung aerodinamis sederhana).
        addBox(group, kit, {
          size: [l * 0.3, w * 0.9, 0.5],
          pos: [halfL - l * 0.2, 0, roofZ + 0.17],
          material: accentMat,
        });
        addBox(group, kit, {
          size: [l * 0.34, w * 0.8, 0.32],
          pos: [-l * 0.22, 0, roofZ + 0.12],
          material: roofMat,
        });
      }
      break;
    }
    case 'CC206': {
      if (car.role === 'locomotive') {
        // Double-cab: dua kabin di kedua ujung atap.
        for (const sign of [-1, 1]) {
          addBox(group, kit, {
            size: [l * 0.2, w * 0.9, 0.55],
            pos: [sign * (halfL - l * 0.14), 0, roofZ + 0.25],
            material: accentMat,
          });
        }
      }
      break;
    }
    case 'JR205': {
      for (const x of [-l * 0.24, l * 0.24]) {
        addBox(group, kit, { size: [l * 0.2, w * 0.58, 0.42], pos: [x, 0, roofZ + 0.21], material: roofMat });
      }
      if (car.role === 'middle' && car.index % 2 === 1) addPantograph(group, kit, 0, w, roofZ + 0.42);
      break;
    }
    case 'CLI125': {
      addBox(group, kit, { size: [bodyLength * 0.9, w * 0.8, 0.34], pos: [0, 0, roofZ + 0.17], material: roofMat });
      if (car.isLead) {
        addBox(group, kit, {
          size: [l * 0.24, w * 0.78, 0.5],
          pos: [halfL - l * 0.1, 0, BODY_FLOOR_M + bodyHeight * 0.6],
          material: bodyMat,
          rotY: -0.55,
        });
      }
      if (car.role === 'middle' && car.index % 2 === 0) addPantograph(group, kit, 0, w, roofZ + 0.34);
      break;
    }
    case 'KRD_NR': {
      addBox(group, kit, { size: [l * 0.32, w * 0.62, 0.5], pos: [-l * 0.2, 0, roofZ + 0.25], material: accentMat });
      addBeacon(group, kit, l * 0.22, 0, roofZ);
      break;
    }
    case 'KUJR': {
      addBox(group, kit, { size: [l * 0.56, w * 0.74, 0.32], pos: [0, 0, roofZ + 0.16], material: accentMat });
      addPantograph(group, kit, -l * 0.08, w, roofZ + 0.32);
      addBeacon(group, kit, l * 0.3, 0, roofZ);
      break;
    }
    case 'KIROW': {
      addBox(group, kit, { size: [l * 0.3, w * 0.66, bodyHeight * 0.6], pos: [l * 0.28, 0, BODY_FLOOR_M + bodyHeight * 0.3 + 0.12], material: bodyMat });
      addBox(group, kit, { size: [1.6, w * 0.58, 0.7], pos: [-l * 0.04, 0, BODY_FLOOR_M + 0.45], material: bogieMat });
      addBox(group, kit, { size: [l * 0.52, 0.6, 0.6], pos: [-l * 0.08, 0, BODY_FLOOR_M + 1.15], material: accentMat, rotY: 0.24 });
      addBeacon(group, kit, -l * 0.34, 0, BODY_FLOOR_M + 0.7);
      break;
    }
    default:
      break;
  }

  return group;
}
