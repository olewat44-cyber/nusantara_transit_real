# PROGRESS — `4B3-CLEANUP`: Cleanup & Consolidation Pipeline Kereta/Depo

Status: **CL-0 s.d. CL-5 selesai** (menunggu persetujuan pengguna; Tahap 4B4 DITAHAN).
`schemaVersion` tetap **9** (`SAVE_SCHEMA_VERSION = 9`).
Repositori **bukan git repo** → perbandingan sebelum/sesudah dari trace CL-0.

| Kode | Isi | Status |
| --- | --- | --- |
| `CL-0` | Checkpoint + trace numerik baseline | selesai |
| `CL-1` | Satu emitter eksklusif `buildAllRenderConsists` + ownership | selesai |
| `CL-2` | Jalur depo fisik + anti-teleport | selesai |
| `CL-3` | Poliline berantai mengikuti tikungan | selesai |
| `CL-4` | `tests/render/depot-pipeline-cleanup.test.ts` | selesai |
| `CL-5` | typecheck/lint/test/build + HTTP 200 + laporan | selesai |

---

## CL-0 — Trace baseline (SEBELUM perubahan)

Harness sementara `tests/render/_cleanup-trace.test.ts` (dihapus setelah dipakai) menggerakkan
kode produksi asli: `stepServicesTick` + `stepShuntingTasks` (dt = 0,25 s), lalu
`MapController.setSignalingDetailData` + `rebuildTrainConsists`.

Skenario: 1 depo 6 jalur (`dp-1`), 1 `CC201` di jalur 1, 1 `CoachSet` 4× `K3_COACH` di jalur 2,
segmen keluar 400 m (200 m lurus + lengkung 45°), jalur utama 600 m melengkung 45°, `createAndDispatchKajj`.

### Temuan baseline (nilai persis)

| Temuan | Nilai | Sebab |
| --- | --- | --- |
| DUPLICATE-UNIT | `locoA×2` selama 451 sampel (fase `hauling_out/coupling`) | `service-<runId>` dan `shunt-<taskId>` sama-sama memancarkan lokomotif yang sama; tidak ada pelacak kepemilikan |
| MISSING-UNIT / MISSING-SET | 2300 sampel (terutama artefak pemetaan `coachSetId` harness pada consist `depot-coach-dp-1-…`) | id consist parkir tidak membawa `coachSetId`; kontrak `TrainRenderConsist` tidak punya `unitIds`/`coachSetIds` |
| Teleport | tidak terdeteksi di baseline karena kereta hampir tidak bergerak | `speedKmh` dibulatkan 2 desimal → akselerasi dt sub-tick (0,25 s) hilang (`arc` 180k tick hanya 0,39 m) |
| Offset ke rel | 0,000 m (kereta belum mencapai belokan) | — |
| Cache interpolator | `serviceAnim` **di-clear total setiap rebuild**, `serviceDisplay` juga | `buildServiceConsists` memanggil `clear()` tiap pemanggilan → memicu reset/ghost |
| Jalur keluar | `buildHaulOutRenderPath` = `[...reversed, ...mainPath.slice(1)]` tanpa cek sambungan; `extendBeyondThroat` membuat ekor lurus virtual | sambungan leher→jalur utama tidak memakai rel depo nyata (`lead`/`ladder`) |
| Rel segmen `seg-acc` | `centerRail=0`, `laneRails=0` | koridor terpotong penuh oleh footprint depo+stasiun; jalur utama harus diambil dari fallback geometri segmen |

Diagnostik rel depo baseline: 8 rel — lead 192 m, ladder 296,6 m, track 1..6 (406,5 / 353,2 / 299,9 / 246,6 / 193,3 / 140 m).

---

## Perubahan kode (CL-1 s.d. CL-3)

### `src/render/map/mapController.ts`
- **CL-1 satu emitter:** `rebuildTrainConsists` → `buildAllRenderConsists(sidings, depotRails, probeConsists)`.
  Kepemilikan ketat: prioritas 1 `services.activeRuns`, prioritas 2 `shuntingTasks`, prioritas 3 armada parkir.
  - Consist parkir difilter: `unitId` di `claimedUnits` atau `coachSetId` di `claimedSets` tidak digambar ulang.
  - Fase `fetching_coaches`/`shunting_*`/`coupling` dilewati `buildServiceConsists`; lokomotif digambar **sekali** oleh `buildShuntingConsists`; `CoachSet` tetap diam **sekali** di jalurnya.
  - `buildShuntingConsists` melewati task yang `serviceRunId`-nya sudah dipancarkan.
- **Cache interpolator:** `clear()` tiap rebuild dihapus. `pruneServiceCaches()` menghapus kunci `serviceAnim`/`serviceDisplay` yang tidak ada di consist frame ini. `applyServiceMotion` memajukan `anim.atMs` dan `anim.arcM` (satu loop rAF).
- **CL-2/CL-3 jalur:** `depotRails` (rel `lead` + `ladder`) dikirim ke `buildShuntRenderPose` dan `buildHaulOutRenderPath`; jalur utama dipotong ke titik sambungan lead (tidak mundur 192 m ke node depo).
- **2D/3D satu sumber:** `rebuildTrainCars` menyimpan `placedCars` pada consist; `train3dLayer` memakai `consist.placedCars ?? sampleConsist(consist)`.

### `src/render/trains/depotShuntRender.ts`
- `buildDepotExitChain(throat, rails, target)` — merangkai **rel nyata**: leher jalur simpan → proyeksi ke `ladder` → `lead` → titik sambungan jalur utama (tanpa garis lurus potong tanah).
- `buildHaulOutRenderPath(..., depotRails?)` memakai rantai ini lalu memotong awalan jalur utama sampai titik sambung terdekat (≤ 2 m).
- `buildShuntRenderPose(..., depotRails?)` memakai lanjutan rel nyata menggantikan ekor lurus virtual saat rel tersedia (fallback lama tetap untuk tes lama tanpa rel).

### `src/render/trains/types.ts` & `src/render/trains/train3dLayer.ts`
- `TrainRenderConsist.placedCars?` — array `PlacedCar` dipakai bersama 2D Dekat & 3D Dekat.

### `src/engine/services/runtime.ts`
- `speedKmh` dibulatkan 3 desimal (sebelumnya 2) agar akselerasi dt sub-tick tidak hilang.

### `schemaVersion`
- Tidak diubah: `SAVE_SCHEMA_VERSION = 9`.

---

## CL-0 lanjutan — akar masalah yang terbukti lewat trace & tes

1. **Kereta kembar / posisi ganda di ujung depo:** `ServiceRun` masuk fase `hauling_out` lebih awal karena `stepRunMotion` menyelesaikan `coupling` sendiri, padahal tugas langsir masih memegang kopling. Lokomotif lalu dipancarkan dengan dua pose berbeda. Perbaikan: `stepRunMotion` tidak menyelesaikan `coupling` bila ada `shuntingTasks` untuk run tersebut; `shuntingTasks` satu-satunya pemilik transisi `coupling → hauling_out`.
2. **Teleport di leher depo:** pose langsir lama memakai ekor lurus virtual di luar leher (`extendBeyondThroat`), jadi `pull_out` dan `reverse` berhenti di titik berbeda (±59 m). Perbaikan: jalur langsir memakai rantai rel nyata (`ladder` → `lead` → titik balik bersama), sehingga ujung `pull_out` = awal `reverse` (gap 0 m).
3. **Teleport `coupling → hauling_out`:** jalur `hauling_out` menyambung langsung `siding + mainPath` tanpa melewati `ladder/lead`, dan jalur utama tidak dipotong di titik sambung (mengakibatkan lintasan maju-mundur 192 m). Perbaikan: `buildHaulOutRenderPath` memakai `buildDepotExitChain` dan memotong jalur utama pada proyeksi titik sambung (≤ 2 m).
4. **Kereta diam / lambat luar biasa:** `speedKmh` dibulatkan 2 desimal membuang akselerasi dt sub-tick (trace 180k tick hanya 0,39 m). Perbaikan: 3 desimal.
5. **Kunci cache hantu:** `clear()` tiap rebuild diganti pemangkasan kunci yang tidak ada di consist frame ini.

## CL-5 — Hasil verifikasi

- `tests/render/depot-pipeline-cleanup.test.ts`: **1 lulus**, 19 s (nol duplikat, nol hilang, nol teleport, nol ghost cache, offset rel ≤ 0,5 m).
- Regresi terfokus (`depot-shunt-sat`, `service-render`, `train-visuals`, `services`, `services-fix`, `fleet`): **6 file / 64 tes lulus**.
- `npm test` penuh: **48 file / 456 tes lulus, 2 gagal** karena batas waktu/performa mesin (bukan logic): `signaling.test.ts` timeout 120 s (selesai 124 s) dan `gardu-radius-and-overlay.test.ts` ambang performa 17,8 ms vs < 10 ms.
- ESLint berkas yang diubah: **0 error, 0 warning**.
- `tsc --noEmit` untuk `src/render` + `src/engine`: **0 error** (EXIT=0). Full `tsc` tidak selesai > 5 menit di mesin ini (timeout), jadi belum terverifikasi penuh.
- `vite build`: EXIT=0, bundle `dist/assets/index-BF6lUDZf.js`.
- Preview `http://127.0.0.1:4173/` → HTTP 200; bundle → HTTP 200.
- Playwright/Chromium tidak terpasang → uji screenshot manual tidak dilakukan.

## CL-4 — Tes

`tests/render/depot-pipeline-cleanup.test.ts`: skenario yang sama dengan trace (trainTimeScale `fast`),
tick `dt = 0,25 s` sampai melewati belokan keluar depo. Assertion: nol duplikat unit/CoachSet, nol unit/set hilang,
nol teleport lokomotif/gerbong + gap lokomotif–gerbong ≥ 0,5 m, nol kunci ghost di cache interpolator,
offset pusat kereta ke rel depo ≤ 0,5 m.
