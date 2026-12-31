# PROGRESS TAHAP 4B3-FIX4 (6 PERBAIKAN + GIT COMMIT)
Last updated: 2026-12-31 23:00
Baseline: Phase 4B3-FIX3 / post-Bxu5Hf7i (schemaVersion 9)
SchemaVersion: 9 (tidak berubah)
Branch: main

| Milestone | Status | Commit Hash | Ringkasan / File Utama | Verifikasi |
|---|---|---|---|---|
| F4-0 | DONE | ab642b4 | Audit `file:line` & repro 6 poin; buang artefak debug (`.log`/`.exit`/`dist/` di-untrack, `tests/tmp-shunt*.test.ts` & `tests/render/tmp-g2.test.ts` dihapus) | `git status` bersih, `tsc`/`eslint` 0 error (sebelum: 7 error dari file tmp) |
| F4-1 | DONE | 82f3e7c | Kecepatan langsir: `src/engine/fleet/shunting.ts` (`SHUNT_TIMING`, `shuntApproachSpeedKmh`, `depotLadderLengthM`, step meter murni `trainDtSec`); `src/render/trains/depotShuntRender.ts` `extendToInternalHeadshunt` **fallback lanjutan lurus `headshuntM`** bila rel ladder/lead tak tersusuri (dulu kepala tertahan di ujung path → fase approach diam total) | `tests/render/phase4b3-fix5-shunt-render.test.ts` PASS (pull_out ≤20, approach ≤16 → creep 5–8 pada 15 m akhir, 0 lonjakan, 0 overlap); `tests/engine/services-fix.test.ts` 12/12 PASS |
| F4-2 | DONE | 6820666 | Garpu single→double kontinu: `src/render/map/mapController.ts` `buildDetailServicePath` — rel detail (jendela stasiun) hanya dipakai bila panjangnya ≥ 0,6× rentang langkah engine (rel terpotong 304 m utk langkah 1400 m dulu memaksa jembatan lurus → rasio render/engine 1,7× = kereta melesat/teleport); lajur FISIK = arah langkah asli sehingga rangkaian balik arah tetap di rel yang sama (0 lompatan lateral 48 m) | `tests/render/phase4b3-fix4-garpu.test.ts` PASS 6 kombinasi (2/4/6 jalur × stop/lewat × fwd/bwd): 0 stall, step ≤ maxSpeed·dt+0,5 m, reversal shift ≤ batas, 0 gap non-rel |
| F4-3 | DONE | ba8cdc7 | Timing sinyal: `src/engine/signaling/aspects.ts` `computeOccupiedBlocks` — rentang head→tail + blok stasiun ditandai di sisi **kedatangan** (kepala lewat tiang) **dan sisi keberangkatan** selama ekor belum keluar → `Sinyal masuk` langsung merah walau kereta masih berdiri di peron asal (`pathArcM = 0`); `inferOwnRoute` (snapshot/simHost/inspector) anti self-block; kaskade red→yellow→green | `tests/render/phase4b3-fix4-signals.test.ts` 5/5 PASS, `tests/engine/aspects.test.ts` 12/12 PASS, `tests/render/phase4b3-rootcause.test.ts` 7/7 PASS |
| F4-4 | DONE | ba8cdc7 | No-SPAD: `src/engine/services/runtime.ts` `evaluateCompliance` lookahead **semua** tipe sinyal/blok ≤1500 m, target rem 10 m sebelum tiang, **hard clamp** 0,5 m sebelum tiang/blok | tes no-SPAD PASS (berhenti sebelum tiang, 0 SPAD) |
| F4-5 | DONE | (baseline) | Ikuti kamera: `src/store/useGameStore.ts` `followTrainId` (UI-only, bukan save), `mapController.followCurrentConsist`, drag manual (`originalEvent`) melepas, tombol `Ikuti Kamera`/`Mengikuti (Lepas)` di `TrainInfoCard` | `tests/render/phase4b3-fix4-sync.test.ts` (follow 10 frame, zoom/pitch/bearing tetap) PASS |
| F4-6 | DONE | (baseline) | Sinkron kotak↔label 2D Dekat: `src/render/trains/train2dLayers.ts` `TrainCloseCanvasOverlay` (1 kanvas 2D sinkron via `map.project()` per rAF, DOM label dikosongkan, hit-test poligon akurat); 2D Jauh tetap 1 layer `symbol`; 3D pakai anchor kepala sama | `tests/render/phase4b3-fix4-sync.test.ts` PASS (0 px drift antar frame) |
| F4-7 | DONE | 82f3e7c | Tes regresi + gerbang verifikasi | `npm ci --dry-run` OK · `npm run typecheck` 0 error · `npm run lint` 0 error 0 warning · `npm test` **480/480 PASS (56 file)** · `npm run build` exit 0 (`dist/assets/index-Bs-RV4OE.js`) · preview `http://127.0.0.1:4173/` **HTTP 200** · `SAVE_SCHEMA_VERSION = 9` |
| F4-8 | DONE | 8fb139c | Final commit + push GitHub (`git push origin main` 5228904..8fb139c) | `git status` → *nothing to commit, working tree clean*; `HEAD == origin/main == 8fb139c` |

## Next Action (Untuk Agent Penerus)
Tahap 4B3-FIX4 selesai & hijau. **JANGAN mulai Tahap 4B4** (fisika tanjakan/overheat/mogok, dispatch otomatis KRD_NR/KUJR/KIROW, penumpang, pendapatan tiket) tanpa persetujuan eksplisit pengguna. Sisa: push branch `main` ke `origin`.

## Known Issues / Deviations
1. **3 tes lama disesuaikan (bukan dilemahkan), semuanya karena model berubah secara sengaja:**
   - `tests/engine/services-fix.test.ts` — koordinat-s 1D kini **mengurangkan tempuh ladder depo** (`progressM` fase approach memuat ladder nyata sejak `depotLadderLengthM` dipakai agar kecepatan render = kecepatan engine). Invarian anti-tembus (ekor loko ≥ depan gerbong + celah) tetap diuji.
   - `tests/render/phase4b3-fix5-shunt-render.test.ts` — batas anti-overlap diubah dari batas ATAS yang salah tanda menjadi **batas BAWAH** (`locoRear ≥ coachNearArc + COUPLER_GAP`), karena lokomotif mundur DARI headshunt (arc > trackLen) menuju gerbong.
   - `tests/render/phase4b3-fix4-garpu.test.ts` — `isRailChord` kini mengenali chord yang menempel **rel lajur jalur ganda** (±24 m dari as segmen) sebagai rel nyata, bukan lompatan antar-rel.
2. **Lajur saat balik arah:** `buildDetailServicePath` memakai lajur fisik = arah langkah asli (`laneDir = step.dir`), sehingga rangkaian yang berbalik arah tetap di rel yang sama. Konsekuensi: leg pulang tidak berpindah ke lajur `bwd` yang digambar 48 m di sebelahnya (perilaku ini yang membuat 0 teleport di `turning_around`).
3. `npm run build` masih memberi peringatan ukuran chunk > 1800 kB (informasi, bukan error; sudah ada sebelumnya).
