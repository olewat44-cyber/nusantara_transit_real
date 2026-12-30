# PROGRESS TAHAP 4B2-FIX (LANGSIR NO-TP, PILIH STASIUN & RANGKAIAN GERBONG)
Last updated: sesi selesai
Baseline: Phase 4B2 (schemaVersion 7)
SchemaVersion: 8

| Milestone | Status | Ringkasan / File Utama | Verifikasi |
|---|---|---|---|
| B2F-0 | DONE | Audit: pembelian batch membuat N unit terpisah tanpa `CoachSet`; `coupleCoaches`/KAJJ menggandeng instan (TP); picker stasiun toleransi 18px tanpa fallback; FleetPanel state di App; semua `.currentTarget` sudah aman dari fix sebelumnya. | baseline hijau |
| B2F-1 | DONE | `types.ts` (`CoachSet`, `ShuntingTask`, `FleetUnitStatus` + `'shunting'`, `FleetState.coachSets`, `GameState.shuntingTasks`), `balance.ts` schema 8, `save/migrations.ts` `migration7to8` (kelompokkan gerbong lepas jadi `CoachSet` maks 16/set, buat `shuntingTasks`), `fleet/index.ts` (pembelian batch `N` gerbong = 1 `CoachSet` dengan `fleetNumber` unik per gerbong; slot `ceil(n/8)` per set; command `splitCoachSet`/`mergeCoachSets`), `render/trains/trainGeometry.ts` (parkir menyatu per set, status `awaiting_pickup`), `FleetPanel` (kartu `CoachSet` di Armada Saya + Pisah/Gabung/Rangkai, form KAJJ pilih 1 `CoachSet`), `validate.ts` (slot per set + status shunting). | `tests/engine/services-fix.test.ts` (CoachSet, split/merge, parkir) lulus |
| B2F-2 | DONE | `fleet/shunting.ts` (`stepShuntingTasks`, `SHUNT_TIMING`: 18 km/j, reverse 2.5 dtk, coupling 6 dtk, fase `shunting_pull_out → shunting_reverse → shunting_approach → coupling`), command `coupleCoachSet`, `cancelShunting`, `splitCoachSet`, `mergeCoachSets`; `engine.ts` step 6c; `createAndDispatchKajj`/`runtime.ts` depo sama & lintas depo masuk fase langsir sebelum coupling (0 TP, lokomotif tunggal 0 gerbong saat menjemput). | tes no-TP (delta progress ≤ maxSpeed·dt, coupling baru setelah selesai) lulus |
| B2F-3 | DONE | `mapController.ts`: konsist `buildShuntingConsists` (lokomotif bergerak di jalur hijau depo berdasarkan `shuntingTasks`), `ServiceRun` shunting tidak melaju sendiri, lokomotif `shunting` dikecualikan dari parkir statis, `awaiting_pickup` set tetap tampil sebagai rangkaian diam. | `typecheck` & tes render lulus |
| B2F-4 | DONE | Picker stasiun: `mapController` memprioritaskan mode pick sebelum pick lain, toleransi 30px + fallback stasiun terdekat 32px; `FleetPanel` KAJJ kini punya dropdown `CoachSet` + `+ Tambah Stasiun Berhenti`, KRL tetap dropdown Awal/Akhir + `Pilih Stasiun di Peta`, state draft di `App.tsx` (tidak hilang saat panel di-minimize ke bar panduan), `Esc` batal. | tes drop-down/anti-crash `fleet-checkbox-safety` lulus |
| B2F-5 | DONE | `tests/engine/services-fix.test.ts` (5 tes: CoachSet 6 unit/parkir, split 4+2 & merge, no-TP coupleCoachSet, KAJJ shunting sebelum hauling, migrasi v1→v8 & roundtrip mid-langsir); `tests/engine/services.test.ts` disesuaikan; semua tes schema v8. | 48 berkas / 443 lulus |
| B2F-6 | DONE | `typecheck` 0, `lint` 0 error/0 warning, `build` exit 0, preview HTTP 200. | `dist/assets/index-BjcN5as5.js` |

## Next Action (Untuk Agent Penerus)
Tahap 4B2-FIX SELESAI. JANGAN mulai 4B3/4B4 tanpa persetujuan eksplisit pengguna.

## Known Issues / Deviations
- Geometri langsir engine memakai panjang sintetis deterministik; renderer memetakan progres langsir ke jalur simpan hijau depo aktual (visual cocok dengan jalur depo).
- Garis putus-putus lintasan langsir & tombol Tambah Stasiun urut naik/turun belum ditambahkan sebagai layer terpisah (pickup visual sudah diperlihatkan oleh pergerakan lokomotif + status).
- KRL & KAJJ memilih stasiun lewat dropdown maupun klik peta (bar panduan); `stationId` ↔ `nodeId` terverifikasi lewat pathfinding (`station.nodeId`).
