# Progres Tahap 3A — Nusantara Transit

Last updated: 2026-12-21 (P3A-0 s.d. P3A-5 selesai — Tahap 3A tuntas)
Versi aplikasi: `0.3.0-phase3a` · SchemaVersion: `3` (naik dari `2`; migrasi `v2 → v3` ada di `src/engine/save/migrations.ts` dan diuji)
Baseline Tahap 2: `0.2.0-phase2`, SchemaVersion `2`, `typecheck` bersih, `lint` bersih, `npm test` 10 file / 130 tes lulus.

| Milestone | Status | Ringkasan / File Utama | Verifikasi |
| --- | --- | --- | --- |
| P3A-0 | DONE | Perbaikan deviasi Tahap 2: `Station.isUpgrading`; throughput = `3600 / (dwell + entry/exit) × jalur platform × faktor kondisi`; upgrade berjalan → kapasitas −20%, dwell +10% (`src/engine/stations/index.ts`, `construction.ts`, `types.ts`) | `typecheck` OK, `lint` OK, tes P3A-0 di `tests/engine/electrification.test.ts` |
| P3A-1 | DONE | Engine elektrifikasi: `src/engine/electrification/{cost,power,splitForGardu,commands,index}.ts` — biaya LAA Rp0,60 T/km × faktor struktur (tanpa medan), gardu Rp1,20 T (2 hari, radius 12 km), sensor Rp0,25 T (0,5 hari), pencabutan 10%; daya multi-source Dijkstra deterministik; pemecahan segmen di tengah untuk gardu | Termasuk dalam `npm test` |
| P3A-2 | DONE | 8 command baru (`buildLaa`, `removeLaa`, `buildGardu`, `demolishGardu`, `buildSensor`, `removeSensor`, `repairPowerOut`, `resolvePowerOut`), `powerOut` (0,02/segmen/bulan; durasi 1–8 jam; biaya Rp0,10–0,50 T; sensor ×0,50 durasi & ×0,70 biaya; auto-resolve + debit), tick langkah 5, snapshot turunan, event `powerOutStarted`/`powerOutResolved`, kategori ledger & amplop `laa` | `typecheck` OK, `lint` OK, 154 tes lulus |
| P3A-3 | DONE | Schema v3 + migrasi `v2 → v3`, INV-04 (SegLaa aktif → segmen aktif; powered ⇒ jarak finite ≤ 12 km), INV-13 cabang `laa`/`gardu`/`sensor`, rebuild daya saat load (`src/engine/save/{migrations,deserialize,validate}.ts`) | Termasuk `npm test` (11 file / 154 tes) |
| P3A-4 | DONE | Overlay peta LAA (teraliri/tidak/konstruksi/bergangguan), radius layanan gardu 12 km, gardu & sensor (`src/render/map/networkLayers.ts`, `picking/index.ts`, `mapController.ts`); tombol HUD "Elektrifikasi & LAA" aktif, menu lain tetap terkunci (`MapHud.tsx`); `ElectrificationPanel.tsx` (ringkasan, gangguan + perbaiki, aksi LAA/sensor/gardu per segmen, daftar gardu/node, daftar sensor, `ConfirmDialog`) dibungkus `ErrorBoundary`; `ContextPanel.tsx` menampilkan status LAA/jarak/sensor + aksi & pratinjau biaya; `src/ui/electrificationUi.ts` cermin kalkulator dengan tes paritas; toast `powerOut` & aksi; wiring `App.tsx`, `GameController.ts`, `useGameStore.ts`, `app.css` | `typecheck` OK, `lint` OK, `npm test` 11 file / 156 tes lulus; smoke test browser: panel terbuka tanpa error konsol, tombol HUD benar |
| P3A-5 | DONE | Verifikasi akhir & build produksi | `npm run build` sukses: `dist/index.html` 0,53 kB; `assets/index-gV53lRww.js` 1.470,51 kB (gzip 404,52 kB); `assets/index-BWEuDxHF.css` 94,84 kB (gzip 14,86 kB); `assets/sim.worker-Bh_Hjtnt.js` 94,99 kB; `assets/three.module-C7-1i0wT.js` 693,55 kB; `assets/maplibre-gl-worker-twojjfEQ.mjs` 506,60 kB. `npm run preview` (port 4173) HTTP 200 menyajikan bundle baru |

## Ringkasan Tahap 3A

- **SYS-04**: LAA per segmen (Rp0,60 T/km × faktor struktur, tanpa faktor medan, min Rp1 M), gardu Rp1,20 T/unit (2 hari, kapasitas 5.000 kVA, radius 12 km sepanjang rel LAA aktif via multi-source Dijkstra), sensor Rp0,25 T/segmen (0,5 hari, maks 1 aktif/instalasi per segmen), pencabutan/pembongkaran 10% tanpa refund.
- **SYS-11 hook**: gangguan `powerOut` 0,02/segmen/bulan, durasi 1–8 jam, biaya perbaikan Rp0,10–0,50 T (per 0,01 T), sensor aktif memotong durasi ×0,50 & biaya ×0,70; selesai otomatis di `endsTick` atau manual via `repairPowerOut`/`resolvePowerOut`.
- **SYS-13**: Schema `2 → 3` + migrasi, INV-04 aktif, INV-13 cabang `laa`/`gardu`/`sensor`, rebuild daya saat load.
- **SYS-14**: Overlay peta, picking gardu/sensor/segmen LAA, label peta, panel Elektrifikasi & LAA, aksi ContextPanel, toast, ErrorBoundary.
- **Kalkulator UI**: `src/ui/electrificationUi.ts` (hanya impor `engine/balance`) identik dengan engine; diuji paritas di `tests/engine/electrification.test.ts`.

## Batas Lingkup (tidak dikerjakan di Tahap 3A)

- `SYS-06` blok/sinyal/interlocking, armada & layanan nyata, kereta 3D, penumpang, ekonomi bulanan penuh, bencana, wilayah `R1–R12` — tetap untuk tahap berikutnya.
- Tombol HUD "Sinyal & Interlocking (PPKA)" serta menu Tahap 4–7 tetap nonaktif.

## Known Issues / Deviations

- `stationThroughputPerHour` kini memakai rumus dwell + entry/exit (deviasi Tahap 2 diperbaiki di P3A-0); label UI "Kapasitas lintas kereta/jam" dipertahankan.
- Bundle utama `index-*.js` berukuran 1,47 MB (gzip 404 kB) — peringatan ukuran chunk Vite belum ditangani (di luar lingkup Tahap 3A).
