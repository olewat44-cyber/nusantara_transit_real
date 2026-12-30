# PROGRESS TAHAP 4B1 — BENTUK & VISUAL KERETA (2D JAUH, 2D DEKAT, 3D)
Last updated: 2026-01-01
Baseline: Phase 4A + AG/GS (schemaVersion 5)
SchemaVersion: 5 (tidak berubah)

| Milestone | Status | Ringkasan / File Utama | Verifikasi |
|---|---|---|---|
| B1-0 | DONE | Audit repo: `three@0.180.0` + `@types/three@0.180.0` sudah ada; `DETAIL_ZOOM_THRESHOLD=14.5`, `DETAIL_LANE_HALF_SPACING_M=24`; 3D via `is3D` (histeresis pitch 10°/5°); style tanpa `glyphs` → label DOM | `typecheck` 0, `lint` 0, `test` 41 berkas/392 lulus, baseline hijau |
| B1-1 | DONE | `src/render/trains/{types,trainVisualCatalog,trainGeometry}.ts` — katalog 8 model (warna `leadColor` vs `carColor`, dimensi, gap kopler), `sampleConsistOnPath`, `resolveTrainRenderMode`, `buildDepotParkedConsists`, `buildProbeConsist`, `consistTotalLengthM`, `luminanceDelta` | `tests/render/train-visuals.test.ts` (14 tes) hijau |
| B1-2 | DONE | `src/render/trains/train2dLayers.ts` — layer 2D Jauh (halo + lingkaran putih + ring biru/amber + ikon muka kereta canvas) & 2D Dekat (fill + outline per gerbong), `TrainLabelOverlay` DOM ter-pool dengan halo putih | tes sampler + poligon 2D Dekat hijau |
| B1-3 | DONE | `src/render/trains/{train3dModels,train3dLayer}.ts` — 8 siluet prosedural (hood CC201, hidung miring CC203, double-cab CC206, AC+pantograf JR205, hidung lancip+pantograf CLI125, beacon KRD_NR, dek ukur KUJR, crane Kirow), local-origin anchor, kit geometry/material ter-share, fallback aman | `typecheck`/`lint` bersih; mount lazy via dynamic import |
| B1-4 | DONE | Wiring `mapController` (mode + histeresis, `rebuildTrainConsists`, `applyTrainLayers`, `pickTrainAt` + `onTrainClick`), armada parkir di jalur simpan hijau depo, pemilih model/jumlah gerbong kereta uji di panel `Sinyal & Interlocking [P]`, kartu info klik + `Fokus Kamera` | `typecheck`/`lint` bersih; tes 4B1 hijau |
| B1-5 | DONE | `tests/render/train-visuals.test.ts` — kontras warna, lebar aman double track, akurasi sampler (lurus & 90°), KIROW ditarik CC206, pemilih mode + histeresis 14.5/14.2, parkir depo 6 jalur / 4 unit | 14/14 lulus |
| B1-6 | DONE | Gerbang verifikasi akhir | `typecheck` 0 error · `lint` 0 error/0 warning · `test` 42 berkas / 406 lulus · `build` exit 0 (`dist` 4,0 MB, `index-IlYcfJVa.js`, chunk lazy `train3dLayer-Df0qM8f4.js`) · preview HTTP 200 di `http://127.0.0.1:4173/` |

## Next Action (Untuk Agent Penerus)
Tahap 4B1 SELESAI. JANGAN mulai 4B2 (kereta jalan otomatis / layanan & jadwal) tanpa persetujuan eksplisit pengguna. Titik sambung untuk 4B2: `src/render/trains/trainGeometry.ts` (`sampleConsistOnPath`) + `MapController.rebuildTrainConsists()` — cukup menyuapi `TrainRenderConsist` dengan `source: 'service'` dan `headArcM` dinamis.

## Known Issues / Deviations
Catatan audit B1-0 (konvensi repo aktual, berbeda dari asumsi awal prompt):
- `DETAIL_LANE_HALF_SPACING_M = 24` (bukan 3.2) → batas lebar kereta = 24 × 1.45 = 34.8 m; lebar aktual 4.0–4.6 m.
- `DETAIL_ZOOM_THRESHOLD = 14.5`.
- Penentu mode 3D: `camera.is3D` (histeresis pitch 10°/5° lewat `next3DMode`), bukan string `viewMode`.
- Style peta tidak punya blok `glyphs` → label teks kereta memakai overlay DOM ter-pool, bukan `symbol` text-field.
- Folder output: `src/render/trains/` (sesuai prompt), bukan `src/render/train/` (rencana lama).
- `TrainModelId` didefinisikan sebagai `FleetUnit['modelId']` karena `engine/types.ts` tidak me-re-export `FleetModelId` secara langsung (batas impor render).
- Pilihan model/jumlah gerbong kereta uji disimpan di store UI (`trainProbeModel`, `trainProbeCoaches`) dan TIDAK masuk save/IndexedDB → `schemaVersion` tetap 5.
- Screenshot browser otomatis gagal di lingkungan ini (headless tidak tersedia); verifikasi UI akhir dilakukan manual oleh pengguna.
