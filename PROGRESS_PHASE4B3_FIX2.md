# PROGRESS TAHAP 4B3-FIX2 (LANGSIR NO-TP, SINYAL LIVE & DINAS KRL)
Last updated: sesi selesai
Baseline: Phase 4B3-FIX (schemaVersion 9)
SchemaVersion: 9 (tidak berubah)

| Milestone | Status | Ringkasan / File Utama | Verifikasi |
|---|---|---|---|
| B3F2-0 | DONE | Audit akar: (1) `trainGeometry.buildDepotParkedConsists` memilih `sidings[i]` dari urutan array draft → saat lokomotif hilang dari daftar parked (status `shunting`), CoachSet bergeser ke jalur lokomotif; (2) shunting geometry `leg1M/leg2M` sintetis (30+track*15) tanpa clamp `coachFrontS + COUPLER_GAP` → lokomotif bisa masuk gerbong & mundur; (3) `hauling_out` mulai `pathArcM=0` di leher depo tanpa info posisi CoachSet → teleport; (4) `aspects.ts occupiedBlocks()` hanya membaca `testProbes`, kereta dinas tidak dihitung → sinyal tidak pernah berubah; (5) tombol `Aktifkan & Berangkatkan` disabled tanpa alasan terlihat di UI KRL/KAJJ. | audit |
| B3F2-1 | DONE | `types.ts` `FleetUnit.depotTrackIndex?`; `fleet/index.ts` alokasi `depotTrackIndex` stabil saat pembelian (unit & CoachSet); `trainGeometry.ts` `DepotParkedUnit.depotTrackIndex` + pemilihan siding berdasarkan `depotTrackIndex` (fallback bebas deterministik, tidak bergeser saat langsir); `shunting.ts` model 1D `SHUNT_YARD` (trackLen 200, rearMargin 8, coachLen 25, couplerGap 1.4) → `leg1M = trackLen-locoParkS`, `leg2M = trackLen-(coachFrontS+gap)` clamp anti-tembus; `runtime/types` simpan `coachTrackIndex`+`coachFrontS` saat coupling → `mapController.ts` `buildServiceConsists` prepend potongan siding dari posisi gerbong ke leher untuk `hauling_out` (nol loncatan). `recallService` membatalkan task langsir. | tes KAJJ stabil lulus (`tests/engine/services-fix.test.ts`) |
| B3F2-2 | DONE | `aspects.ts occupiedBlocks()` kini menggabungkan hunian `services.activeRuns` (dipetakan dari `currentSegmentId` + arc lokal ke blok) bersama `testProbes`; aspek dihitung ulang di setiap snapshot (`signaling.aspects`) → `mapController` detail signature sudah memuat aspek → layer sinyal ikut update. | tes sinyal live (red/green berubah) lulus |
| B3F2-3 | DONE | `FleetPanel.tsx` menampilkan pesan validasi inline id-ID di form KRL (`svcKrlNeedStations`, `svcKrlNeedUnits`) & KAJJ (`svcKajjNeedCoaches`, `svcKajjNeedStops`) tepat di atas tombol disabled; `strings.id.ts` label baru. Engine `createKrlLine` tetap atomik (line + penugasan) dan sudah diuji. | typecheck/lint hijau |
| B3F2-4 | DONE | Tes baru `tests/engine/services-fix.test.ts`: (a) `depotTrackIndex` CoachSet tetap & tidak pernah pindah jalur selama shunting; `gap >= 0.5 m` selama `shunting_approach`; `maxDelta <= maxSpeed*dt + 0.05`; `hauling_out` membawa `coachTrackIndex/coachFrontS`; (b) sinyal blok/stasiun live → `computeAllSignalAspects` memuat `'red'` saat kereta dinas menempati blok. Semua tes lama (anti-flicker, single→double, trainTimeScale, no-SPAD, anti head-on, CoachSet, currentTarget) tetap hijau. | 48 berkas / 453 lulus |
| B3F2-5 | DONE | Gerbang akhir: `tsc --noEmit` 0 · `eslint .` 0 error/0 warning · `vitest run` 48/453 lulus · `vite build` exit 0 (4,1 MB, `index-DGK3nvjh.js`) · preview `http://127.0.0.1:4173/` HTTP 200. | semua gerbang hijau |

## Next Action (Untuk Agent Penerus)
4B3-FIX2 SELESAI. JANGAN mulai 4B4 (fisika tanjakan/overheat/mogok/penumpang) tanpa persetujuan eksplisit pengguna.

## Known Issues / Deviations
- Geometri langsir engine memakai model 1D `SHUNT_YARD` sintetis; renderer memetakan prosa ke jalur hijau depo (berdasarkan trackIndex stabil) sehingga pergerakan konsisten tanpa geser jalur/tembus gerbong/teleport.
- Pesan error penolakan dari Worker tetap via toast (belum inline state error server) — validasi sisi UI sudah inline.
- Persentase terbesar fix sinyal: `computeAllSignalAspects` dipakai snapshot setiap kali; tidak ada penambahan `aspectVersion` terpisah agar tidak mengubah schema.
