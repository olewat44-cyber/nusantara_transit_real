# PROGRESS TAHAP 4B3-FIX6 (urutan sinyal, fase keluar depo, kink stasiun, rebuild sinyal)

Last updated: 2026-12-31 23:59
Baseline: Phase 4B3-FIX5 / commit 1682238 (schemaVersion 9)
SchemaVersion: 9 (tidak berubah)
Signaling graphVersion: 2 (`SIGNALING_GRAPH_VERSION`, bukan schemaVersion)
Branch: main

| Milestone | Status | Commit Hash | Ringkasan / File Utama | Verifikasi |
|---|---|---|---|---|
| F6-0 | DONE | e0714dc (awal) | Startup, audit `file:line`, `.gitignore` & `package-lock.json` utuh | `git status` bersih sebelum kerja; `package-lock.json` tidak berubah |
| F6-1 | DONE | e0714dc | `src/engine/signaling/blocks.ts`: `entry` di mulut datang / `exit`+`through` di ujung pergi per lajur, `dirSign`, `protectedBlockId`, `upstreamSignalIds`; `src/render/map/stationDetailGeometry.ts`: anchor `dirSign` & sisi lajur; `src/render/map/signalingOverlay.ts`: penanda arah hadap (▶/◀), `data-dir`/`data-direction`/`data-lane` | Tes orientasi 2/4/6 jalur lulus (fwd `x<0→x>0`, bwd kebalikan); label `Sinyal masuk`/`Sinyal keluar` tidak tertukar |
| F6-2 | DONE | 0d2b02b (+5840fb9) | `src/engine/services/runtime.ts`: transisi `hauling_out → running` berbasis ekor melewati leher depo, fallback bila node depo absen, fase lama `pathKind≠to_origin` dilepas, batas 40 km/j tidak terkunci, dwell stasiun pertama terpicu | Tes KAJJ depo→st-b: fase `running` di arc ≈318 m, limit koridor 100 km/j (≥80), kecepatan >75 km/j, lalu `dwelling` di st-b (arc 0) |
| F6-3 | DONE | 758b35c | `src/render/map/mapController.ts`: rel koridor detail terpotong selalu dipakai; sambungan antar-langkah & awal/akhir stasiun menelusuri rel utama lajur (`stationRailAt`, `slicePolylineBetweenNearestOriented`), anchor tengah peron = proyeksi ke rel, tanpa lompatan diagonal 2×24 m antar-lajur | Tes sampel 1 m & gerbong ±150 m stasiun (2/4/6 jalur, fwd/bwd, mulai/akhir): off-rail < 0,35 m, `|Δbearing|` per 5 m ≤ 15° |
| F6-4 | DONE | e0714dc + 0d2b02b | `blocks.ts`: graf sinyal terarah (`protectedBlockId`, `upstreamSignalIds` searah & selajur, `dirSign`) + `SIGNALING_GRAPH_VERSION=2`; `save/deserialize.ts`: deteksi save lama tanpa graf terarah → `rebuildBlocks` otomatis (schema tetap 9); `services/runtime.ts` + `engine.ts`: `aheadSignalId/aheadSignalAspect` dihitung dari `evaluateSignalAspect(..., {inferOwnRoute:true})` pasca-layanan & pasca-persinyalan; `SimHost.step` sudah bypass throttle saat aspek sinyal berubah | Tes: 1 m sebelum entry kuning → `aheadSignalAspect='yellow'` = overlay; lewat 2 m → entry red, blok belakang red/kuning berantai, exit/through & lajur lawan hijau; fixture save lama direbuild |
| F6-5 | DONE | 9416e3d | `src/app/App.tsx`: baris arti nomor hanya tampil bila berbeda dari label (nama `KA 1 Uji Coba` tidak dobel); `src/app/app.css`: `.nt-train-info-card` `max-height`, `overflow-y:auto`, `padding-bottom:calc(11px + 34px)`, `z-index:30`; `.nt-hud-right` `z-index:28` di atas footer atribusi | Tes statis UI lulus; nama tampil 1×, `servicePhaseLabel` tanpa raw key, tombol aksi dalam area scroll bersih |
| F6-6 | DONE | commit tes/docs setelah 9416e3d | `tests/engine/phase4b3-fix6.test.ts`, `tests/render/phase4b3-fix6-geometry.test.ts`, `tests/ui/train-info-card-fix6.test.ts` | `npm ci --dry-run` exit 0; `typecheck` 0 error; `lint` 0 error/0 warning; `npm test` 61 file / 498 tes lulus; `build` exit 0 (`dist/assets/index-2z4-LfqY.js`, 1.829,01 kB) |
| F6-7 | DONE | commit tes/docs ini | Commit bertahap per milestone + push ke `origin/main`; tanpa `--force`/`--no-verify` | `git status` bersih; `git log -n 8 --oneline` terverifikasi |

## Diagram ASCII Stasiun 2 Jalur (contoh st-b: kiri `fromNode`/s2 → kanan `toNode`/s3)

### Sebelum perbaikan (persepsi lapangan)
```
arah fwd (kiri -> kanan):
[fromNode] --(bwd exit tampil di kiri, tanpa panah arah)--> [mulut kiri] ==peron== [mulut kanan] --(bwd entry tampil di kanan)--> [toNode]
             ^ tampak seperti "Sinyal keluar" di sisi datang            ^ tampak seperti "Sinyal masuk" di sisi pergi
kereta fwd: path melompat dari rel utama ke offset 24 m di tengah peron (menukik tajam melewati ikon stasiun)
```
Akar masalah: definisi `blocks.ts`/`stationDetailGeometry.ts` sudah lane-oriented, tetapi sinyal arah lawan (`bwd`) digambar di ujung berlawanan tanpa penanda arah hadap sehingga terbaca seolah `Sinyal masuk`/`Sinyal keluar` tertukar bagi pengamat fwd; path render juga memakai garis lurus node-center→offset lajur (kink) dan lompatan `endAnchorLane='opposite'`.

### Sesudah perbaikan
```
arah fwd (kiri -> kanan):
[fromNode] --entry fwd (x<0, ▶)--> [mulut kiri] ==peron fwd x=0== [exit/through fwd (x>0, ▶)] --> [toNode]
            sig-entry-st-b-fwd      protected=blk-st-b-platform-fwd   protected=blk-s3-fwd-1
            upstream=sig-blk-s2-fwd-3

arah bwd (kanan -> kiri):
[toNode] <--entry bwd (x>0, ◀)-- [mulut kanan] ==peron bwd x=0== [exit/through bwd (x<0, ◀)] <-- [fromNode]
            sig-entry-st-b-bwd        protected=blk-st-b-platform-bwd  protected=blk-s2-bwd-0
```
Path kereta kini: rel koridor → rel utama stasiun lajur sendiri → tengah peron → rel utama lajur sama → rel koridor (off-rail < 0,35 m, tanpa patahan sudut di atas ikon stasiun).

## Akar Masalah Utama (file:line)
1. **Sinyal tampak tertukar**: `src/engine/signaling/blocks.ts` (entry/exit/through sudah per lajur; kini `dirSign`/`protectedBlockId`/`upstreamSignalIds` di baris ~58, 703–897) + `src/render/map/stationDetailGeometry.ts:1139–1165` (anchor fwd/bwd) + `src/render/map/signalingOverlay.ts:659–680` (tanpa penanda arah → ditambah `nt-sigmark__dir`, `data-dir`/`data-direction`/`data-lane`).
2. **`hauling_out` macet & 39/100**: `src/engine/services/runtime.ts:1012–1038` (transisi hanya berbasis ekor/leher + fallback; kini aman untuk `directionArc=-1`, node depo absen, `pathKind` lama) dan `src/engine/services/runtime.ts:1083–1098` (`depotThroatArcM` mengembalikan langkah pertama yang menyentuh depo, bukan ditimpa langkah lain).
3. **Jalur menukik di ikon stasiun**: `src/render/map/mapController.ts:1707–1825` — fallback `buildServiceTrackPath`/`usable >=60%` menolak rel koridor terpotong lalu memakai garis lurus node center→offset lajur; `endAnchorLane='opposite'` menambah lompatan 2×24 m di tengah peron. Kini memakai `stationRailAt` + `slicePolylineBetweenNearestOriented` dan anchor tengah peron pada rel lajur.
4. **`Sinyal depan` diam `Hijau`**: `src/engine/services/runtime.ts:1056` menyimpan aspek dari jalur pengereman (hanya merah); diganti `syncAheadSignals` (`runtime.ts:1300–1324`, dipanggil `stepServicesTick` & `engine.ts:698`) yang memilih sinyal terdekat searah/selajur dan mengevaluasi aspek dengan `evaluateSignalAspect(..., {inferOwnRoute:true})` yang sama dengan overlay; `SimHost.step` bypass throttle saat signature aspek berubah.
5. **Nama kereta ganda**: `src/app/App.tsx:1956` `fleetNumberDescription('KA 1 Uji Coba')` mengembalikan string yang sama dengan label → kini dirender hanya bila berbeda; `src/app/app.css:2873–2896` kartu scroll bersih di atas footer atribusi.

## Gates Terakhir
- `npm ci --dry-run`: exit 0
- `npm run typecheck`: exit 0 (0 error)
- `npm run lint`: exit 0 (0 error, 0 warning)
- `npm test`: exit 0 — 61 file, 498 tes lulus (0 gagal)
- `npm run build`: exit 0 — `dist/assets/index-2z4-LfqY.js` (1.829.01 kB, gzip 502.67 kB)
- `schemaVersion` tetap **9**; `SIGNALING_GRAPH_VERSION = 2`; save lama tanpa graf terarah otomatis `rebuildBlocks`.

## Catatan
- `npm run build` masih menampilkan peringatan informasional ukuran chunk >1800 kB (bukan error).
- Tahap `4B4` TIDAK dimulai; menunggu persetujuan pengguna.
