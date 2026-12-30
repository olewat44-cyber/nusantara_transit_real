/**
 * trains/types.ts — Kontrak data baca-saja untuk seluruh renderer kereta Tahap 4B1.
 *
 * Satu struktur (`TrainRenderConsist`) dipakai bersama oleh 2D Jauh, 2D Dekat, dan 3D Dekat
 * sehingga Tahap 4B2 cukup menyuapi posisi dinamis tanpa menulis ulang renderer.
 *
 * Modul ini TIDAK mengenal MapLibre maupun Three.js (murni tipe + data).
 */

import type { FleetUnit } from '../../engine/types';

/** Id model armada (diambil dari tipe engine agar selalu sinkron, tanpa impor runtime). */
export type TrainModelId = FleetUnit['modelId'];

export type TrainCategory = 'diesel' | 'krl' | 'coach' | 'support';

/** Peran visual satu unit kereta di dalam rangkaian. */
export type TrainCarRole = 'locomotive' | 'cab' | 'coach' | 'middle' | 'railcar' | 'crane';

/** Mode render aktif (ditentukan zoom + status kamera 2D/3D). */
export type TrainRenderMode = '2d-far' | '2d-close' | '3d-close';

export type TrainConsistSource = 'depot_parked' | 'probe' | 'preview' | 'service';

/** Koordinat [lng, lat] sederhana agar mudah diserialisasi ke GeoJSON. */
export type LngLat = readonly [number, number];

/** Satu rangkaian kereta yang siap digambar (sumber kebenaran untuk ke-3 mode visual). */
export interface TrainRenderConsist {
  readonly id: string;
  /** Label tampilan, mis. "KA 192 Bogowonto" atau "CC201 #1". */
  readonly label: string;
  readonly modelId: TrainModelId;
  readonly category: TrainCategory;
  /** Jumlah gerbong penumpang (diesel) atau jumlah kereta formasi (KRL). */
  readonly coachCount: number;
  /** Khusus KIROW: model lokomotif penarik (null bila tidak ditarik). */
  readonly attachedLocomotiveModelId?: TrainModelId | null;
  readonly isReversed?: boolean;
  readonly source: TrainConsistSource;
  /** Koordinat centerline lajur aktual, cukup panjang untuk seluruh rangkaian. */
  readonly trackPath: ReadonlyArray<LngLat>;
  /** Jarak arc-length ujung kepala kereta dari `trackPath[0]` (meter). */
  readonly headArcM: number;
  /** Pengecil skala khusus (mis. parkir depo yang lebih panjang dari jalur simpan). */
  readonly compactScale?: number;
  /** Tahap 4B2 — metadata layanan untuk kartu info kereta berjalan. */
  readonly serviceRunId?: string;
  readonly servicePhase?: string;
  readonly serviceSpeedKmh?: number;
  readonly serviceNextStopName?: string | null;
  readonly serviceFleetLabel?: string;
  readonly serviceCoachesLabel?: string;
  /** Tahap 4B3 — kepatuhan sinyal & batas kecepatan. */
  readonly serviceLimitKmh?: number | null;
  readonly serviceAspect?: 'green' | 'yellow' | 'red' | null | undefined;
  readonly serviceBlockReason?: string | null;
  /** CL-3 — hasil penempatan yang SAMA dipakai 2D Dekat & 3D Dekat (satu sumber PlacedCar). */
  readonly placedCars?: ReadonlyArray<PlacedCar>;
}

/** Satu unit kereta yang sudah ditempatkan di atas rel (hasil `sampleConsistOnPath`). */
export interface PlacedCar {
  readonly index: number;
  readonly role: TrainCarRole;
  readonly isLead: boolean;
  readonly modelId: TrainModelId;
  readonly lengthM: number;
  readonly widthM: number;
  readonly heightM: number;
  readonly color: string;
  readonly accentColor: string;
  readonly centerLngLat: LngLat;
  readonly frontLngLat: LngLat;
  readonly rearLngLat: LngLat;
  /** Arah hadap kereta (radian, 0 = utara, searah jarum jam). */
  readonly bearingRad: number;
}

/** Data ringkas untuk kartu info saat kereta diklik (baca-saja). */
export interface TrainInfoCardData {
  readonly consistId: string;
  readonly label: string;
  readonly modelId: TrainModelId;
  readonly modelName: string;
  readonly category: TrainCategory;
  readonly carCount: number;
  readonly source: TrainConsistSource;
  readonly lng: number;
  readonly lat: number;
  readonly serviceRunId?: string;
  readonly servicePhase?: string;
  readonly serviceSpeedKmh?: number;
  readonly serviceNextStopName?: string | null;
  readonly serviceFleetLabel?: string;
  readonly serviceCoachesLabel?: string;
  readonly serviceLimitKmh?: number | null;
  readonly serviceAspect?: 'green' | 'yellow' | 'red' | null | undefined;
  readonly serviceBlockReason?: string | null;
}
