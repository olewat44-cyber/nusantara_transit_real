# PROGRESS TAHAP 4B3-FIX3 (ANTI-TEMBUS POLIGON & STUCK GARPU SINGLE→DOUBLE)
Last updated: sesi selesai
Baseline: Phase 4B3-FIX2 (schemaVersion 9)
SchemaVersion: 9 (tidak berubah)

| Milestone | Status | Ringkasan / File Utama | Verifikasi |
|---|---|---|---|
| B3F3-0 | DONE | Audit akar Bug #1: `mapController.buildShuntingConsists` memetakan `progressM/totalPathM` ke **seluruh panjang path gabungan** (`legA` siding lokomotif + `legB` siding gerbong penuh), sehingga pada akhir `shunting_approach` kepala lokomotif mendarat di ujung buffer siding gerbong — **100% menimpa CoachSet terparkir**; ditambah mismatch dimensi engine (`SHUNT_YARD` trackLen 200, coachLen 25) vs renderer (siding nyata ±150 m, inset parkir `DEPOT_PARK_INSET_M=8`) dan orientasi path. Audit Bug #2: tidak ada self-blocking di `evaluateCompliance` (`runOccupied` mengecualikan `runId`); stuck di garpu single→double berasal dari presisi `speedKmh` (pembulatan integer → kecepatan rendah jadi 0 saat deselerasi ke batas peron 40 km/j di ujung single track) yang sudah diperbaiki di 4B3-FIX + diverifikasi ulang; sinyal live kini memakai occupancy kereta dinas. | audit |
| B3F3-1 | DONE | Modul murni baru `src/render/trains/depotShuntRender.ts`: `buildShuntRenderPose` (orientasi buffer→throat, `pull_out` dari parkir ke leher, `shunting_approach` masuk siding gerbong berhenti dengan ujung dekat-gerbong di `coachNear − COUPLER_GAP` = 1.4 m, badan memanjang ke arah leher via ekor lurus virtual), `buildHaulOutRenderPath` (mulai TEPAT dari posisi gerbong di siding, prefix = `coachNear + gap + locoLen`), konstanta `SHUNT_COUPLER_GAP_M=1.4` + `DEPOT_PARK_INSET_M=8` satu sumber. `mapController.ts` memakai helper ini untuk `buildShuntingConsists` dan prepend `hauling_out`. | 4 tes SAT lulus: 0 overlap, gap ≥ 0.5 m, transisi coupling→hauling_out ≤ maxSpeed·dt+0.1 m |
| B3F3-2 | DONE | Stuck garpu single→double diverifikasi lewat tes topologi `single(500m) → junction → double(500m) → Stasiun B`: KRL meluncur melewati garpu tanpa berhenti dan berhenti (`dwelling`) di peron st-b; sinyal blok/stasiun live (occupancy `activeRuns` + `testProbes` di `aspects.ts`) tidak lagi self-blocking. | tes `single→double` & sinyal live lulus |
| B3F3-3 | DONE | Tes baru `tests/render/depot-shunt-sat.test.ts` (4 tes): SAT poligon 2D kotak lokomotif vs seluruh kotak gerbong pada `locoTrack < coachTrack`, `>`, dan `===` di setiap tick `dt=0.25s` sepanjang `shunting_pull_out → shunting_reverse → shunting_approach → coupling`, plus transisi `coupling → hauling_out`; tes `depotTrackIndex` eksplisit tidak bergeser. | 49 berkas / 457 lulus |
| B3F3-4 | DONE | `tsc --noEmit` 0 · `eslint .` 0 error/0 warning · `vitest run` 49/457 lulus · `vite build` exit 0 (`index-BNJAS8BL.js`, 4,1 MB) · preview HTTP 200. | semua gerbang hijau |

## Next Action (Untuk Agent Penerus)
4B3-FIX3 SELESAI. JANGAN mulai 4B4 tanpa persetujuan eksplisit pengguna.

## Known Issues / Deviations
- Jalur siding uji memakai geometri lurus; di peta nyata sidings bercabang dari leher (titik konvergensi) — renderer memakai titik siding aktual dari `stationDetailGeometry`.
- Sinyal peta di-update lewat `detailSignatureOf` yang memuat string aspek; belum ada `aspectVersion` terpisah.
- Playwright screenshot zoom 18 tidak dijalankan sesi ini (verifikasi geometris lewat SAT poligon + unit test renderer).
