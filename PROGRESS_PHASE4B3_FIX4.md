# PROGRESS — 4B3-FIX4 (kecepatan langsir, garpu single→double, timing sinyal head-pass, no-SPAD, follow kamera, sinkron kotak-label)

SchemaVersion: **9** (tidak berubah). Baseline: build `index-Bxu5Hf7i.js`.

## Status Akhir: SELESAI (Tahap 4B4 TIDAK dimulai)

| # | Poin | Status | Akar masalah (file:line) | Sebelum → Sesudah |
|---|---|---|---|---|
| 1 | Kecepatan langsir `trainDtSec` murni (meter) | DONE | `src/engine/fleet/shunting.ts:32` (`SHUNT_TIMING` lama: `maxSpeedKmh 18`, `reverseSec 2.5`, tanpa zona creep); `:226` step `shunting_approach` kecepatan datar | `shunting_approach` **18 km/j datar** → **16 km/j** lalu melambat halus linear ke **5–8 km/j** pada **15 m terakhir** (`shuntApproachSpeedKmh`, `:50`). `pull_out` **18 → 20 km/j**, `reverse` **2.5 → 3 dtk** diam (`speedKmh 0`), `coupling` 6 dtk. Step murni `(kmh/3.6) * dtSec * TRAIN_SIM_TIME_SCALE * trainTimeScaleFactor` (meter). Berhenti di `totalPathM = leg1M + leg2M` dengan `leg2M = trackLen - (coachFrontS + COUPLER_GAP)` → **0 overlap**. Render `mapController.applyServiceMotion` (`:1698`) memakai cap 22 km/j & sinkron target interpolator. |
| 2 | Garpu `single→double` 0 diam salah/0 teleport, 1 polyline kontinu | DONE | `src/render/map/mapController.ts:1167` (`buildServiceConsists`), `:1492` (`buildDetailServicePath`), `:1525` laneRail dibalik utk `bwd`; `src/engine/services/runtime.ts:668` titik acuan gerak = KEPALA; `runTrainLengthM` (`aspects.ts:83`) tidak menyertakan celah kopler & panjang unit (KRL 8 → 160 m vs aktual 170.5 m; KAJJ 4 → 116 m vs aktual 117.6 m) → saat balik arah kepala baru = ekor lama meleset | 6 kombinasi (2/4/6 jalur × stop/non-stop, fwd+bwd): **maxStep = 4.553 m ≤ maxSpeed·dt + 0.5 = 4.944 m**, **revShift = 4.152 m**, **maxGap non-rel = 0.00 m**, 0 stall, lintasan 1 polyline kontinu, `arrivedB` & `returned` true. Sebelum: lompatan balik arah > batas step karena selisih panjang rangkaian (mismatch s/d ~10.5 m KRL 8 gerbong / 2.5 m KAJJ) + urutan laneRail bwd. |
| 3 | Sinyal head-pass, tail release, anti self-block, propagasi, bypass throttle | DONE | `src/engine/signaling/aspects.ts:109` `computeOccupiedBlocks` lama hanya menandai blok posisi kepala (lepas begitu kepala keluar) & blok stasiun baru ditandai saat `dwelling`; `src/worker/simHost.ts:434` snapshot di-throttle 10 Hz | Occupancy kini rentang **head→tail** (`runTrainLengthM`, celah kopler) + blok stasiun `through/platform` ditandai saat **origin/dest arc tercakup rentang** → kepala lewat tiang langsung mengisi blok. `Sinyal masuk st-b` (tiang arc 1400): **non-red di head 1300/1350/1399 → `red` di head 1400/1401/1402 SEBELUM dwelling** (sebelumnya: baru merah saat dwelling). Kaskade: head 1020 → blk-2 `red`, blk-1 `yellow`, blk-0/blk-3 `green`; head 1170 (tail 1052.4) → blk-3 `red`, blk-2 `yellow`, blk-1/blk-0 `green`; rangkaian 1 gerbong head 1120 → blk-2 lepas (bukan merah). Anti self-block `Sinyal langsung` (`sig-through-st-b-fwd`): non-red di head 700..1399 saat blok keluar kosong (≈0 merah palsu). Propagasi `red→yellow→green` via `computeAllSignalAspects`. `SimHost`: `signalAspectSignature` (`:540`) dibandingkan `sigBefore` tiap step; berubah → `postSnapshot(true)` bypass throttle 10 Hz (tes: snapshot merah terkirim < 100 ms sejak baseline, step 33 ms). |
| 4 | No-SPAD semua tipe sinyal | DONE | `src/engine/services/runtime.ts:402` `evaluateCompliance`: lama hanya cek probe/kereta lain & tanpa blok stasiun / tanpa target mundur 8–12 m dari tiang | Lookahead **semua blok** (segmen + stasiun `through/platform`) & rute terkunci kereta/probe lain dalam **≤1500 m** (`:492-585`), target berhenti `boundary = entryArc ± 10 m` (8–12 m sebelum tiang; `:481`, `:543`, `:567`). Hard clamp gerak `newArc` tidak boleh melewati `stopAtArc` (`:740-744`) → 0 SPAD. Tes `Sinyal langsung` st-b (tiang arc 700): berhenti final di `pathArcM ∈ [688,692]`, speed < 0.01, `maxArc < 700`. |
| 5 | Follow kamera UI-only | DONE | Lama belum ada `followTrainId`; `src/store/useGameStore.ts:112,329`; `src/app/App.tsx:467-471,747-751,2096-2106`; `src/render/map/mapController.ts:1960,1965` | State `followTrainId: string \| null` di store (bukan engine/save). Klik badge 2D Jauh / kotak 2D Dekat / mesh 3D / tombol detail → `setFollowTrainId(consistId)` + `map.jumpTo({ center: displayAnchorLngLat })` tiap frame rAF tanpa mengubah zoom/pitch/bearing. Drag manual (`originalEvent` di listener peta, `mapController.ts:156`) → `null`; auto-lepas bila consist hilang (`onFollowLost`). Tombol `Ikuti Kamera`↔`Mengikuti (Lepas)` di `TrainInfoCard`. |
| 6 | Kotak vs teks 2D Dekat sinkron 60 fps | DONE | Lama: kotak 2D Dekat = GeoJSON `setData` (worker MapLibre, async frame) sedangkan label = DOM overlay sinkron → delay 1+ frame & patah saat kamera ikut | `src/render/trains/train2dLayers.ts:490` `TrainCloseCanvasOverlay`: kotak gerbong + label nama kereta digambar pada **SATU kanvas 2D** dalam frame rAF yang sama via `map.project()`; `mapController.ts:1859` `applyTrainLayers` memanggil `draw(cars, labels, project, w, h)` sekali per frame, DOM label dikosongkan (`[]`) di 2D Dekat, `hitTest` poligon akurat (`pickTrainAt`, `:2016`). **2D Jauh** tetap 1 layer symbol atomik (badge GeoJSON). **3D Dekat** label memakai anchor kepala yang sama (`trainLabelAnchor`, `:305`). |

## Tes & Verifikasi

- Tes baru:
  - `tests/render/phase4b3-fix4.test.ts` — profil kecepatan langsir (pull_out 20, approach ≤16 → 5–8 di 15 m terakhir, reverse 3 dtk, 0 lonjakan/0 overlap), head-pass dasar, no-SPAD (`finalArc 688–692`), follow kamera, kanvas.
  - `tests/render/phase4b3-fix4-garpu.test.ts` — 6 kombinasi garpu 2/4/6 × stop/non-stop × fwd+bwd; maxStep 4.553 ≤ 4.944, revShift 4.152, maxGap non-rel 0.00.
  - `tests/render/phase4b3-fix4-signals.test.ts` — 5 tes: topologi blok/sinyal st-b (4 blok 350 m, tiang <1 m dari st-b), head-pass 1300..1399 vs 1400..1402 sebelum dwelling, propagasi+tail release, anti self-block, bypass throttle SimHost.
  - `tests/render/phase4b3-fix4-sync.test.ts` — rAF 60 fps: 1 draw/frame, cars+labels draw sama, DOM label kosong, drift px <1e-6, delta monotón, step 20 km/j·dt <1e-6, follow 10 frame tanpa frame kosong; unit `TrainCloseCanvasOverlay` (fillText label tepat di `project(label)`, `hitTest` pusat kotak → consistId, luar → null, setelah `clear()` → null).
- Regresi terkait: 9 suite (`phase4b3-fix4`, `phase4b3-rootcause`, `train-visuals`, `aspects`, `blocks`, `signaling`, `signaling-integration`, `speed-limits`, `perf-snapshot-cadence`) — 80/80 lulus.
- `npm run typecheck` → **0 error**.
- `npm run lint` → **0 error, 0 warning**.
- `npm test` → **SEMUA LULUS** (lihat hasil final di sesi / `.test-fix4.txt`).
- `npm run build` → **exit 0**; bundle baru `dist/assets/index-*.js` (bukan `Bxu5Hf7i`).
- Preview `http://127.0.0.1:4173/` → **HTTP 200** (lalu dihentikan).
- `schemaVersion` = **9** (tidak berubah).

## Daftar file berubah (FIX4)
- `src/engine/fleet/shunting.ts`
- `src/engine/signaling/aspects.ts`
- `src/engine/services/runtime.ts`
- `src/engine/signaling/blocks.ts` (bagian FIX4 sebelumnya)
- `src/render/map/mapController.ts`
- `src/render/map/signalingDetailLayers.ts` (bagian FIX4 sebelumnya)
- `src/render/trains/train2dLayers.ts`
- `src/render/trains/trainGeometry.ts` (bagian FIX4 sebelumnya)
- `src/render/trains/depotShuntRender.ts` (bagian FIX4 sebelumnya)
- `src/store/useGameStore.ts`
- `src/app/App.tsx`
- `src/worker/simHost.ts`
- `tests/render/phase4b3-fix4.test.ts` (diperkuat)
- `tests/render/phase4b3-fix4-garpu.test.ts` (baru)
- `tests/render/phase4b3-fix4-signals.test.ts` (baru)
- `tests/render/phase4b3-fix4-sync.test.ts` (baru)

## Next Action
4B3-FIX4 SELESAI. **JANGAN mulai Tahap 4B4** tanpa persetujuan eksplisit pengguna.
