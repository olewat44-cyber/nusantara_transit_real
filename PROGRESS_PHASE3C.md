# PROGRESS TAHAP 3C — NUSANTARA TRANSIT
Last updated: 2026-12-21 (Tahap 3C selesai — P3C-0 s.d. P3C-6 DONE)
Baseline: Phase 3B (schemaVersion 4)
SchemaVersion: 4 (tidak berubah)

| Milestone | Status | Ringkasan / File Utama | Verifikasi |
|---|---|---|---|
| P3C-0 | DONE | Audit repo & kontrak `snapshot.signaling`; tambah field baca-saja `SnapshotSignal.aspectReason` & `SnapshotSignal.blockMode` di `src/engine/snapshot.ts` (tanpa ubah schemaVersion) | Baseline `typecheck`/`lint`/`build` bersih; `signaling-integration.test.ts` 4/4 lulus |
| P3C-1 | DONE | Geometri visual murni `src/render/map/stationDetailGeometry.ts`: proyeksi lokal-bearning (`localToWorld`/`worldToLocal`), layout stasiun (jalur lurus, loop trapesium 2/4/6 peron, siding, wesel, buffer, koneksi mulus ke segmen), anchor sinyal `entry/through/exit/block` & diamond, mirror `RUNNING_HAND`, slicing blok 350 m + span mengikuti kurva, `computeProbeCoord`, `buildDetailScene`, `dedupeBoardAnchors` | `tests/render/detail-geometry.test.ts` 12/12 lulus |
| P3C-2 | DONE | Layer MapLibre `src/render/map/signalingDetailLayers.ts` (source `nt-sigdetail-lines/fills/probes/markers`; rel stasiun/loop/siding/buffer, corridor rail, span & tick 350 m, sorot okupansi blok occupied/reserved/degraded/power-out, marker probe) + masking segmen induk di footprint stasiun via `NetworkMapData.cutBySegment` (`networkLayers.ts`) | typecheck & lint bersih; koleksi fitur diuji 2 tes di P3C-5 |
| P3C-3 | DONE | Overlay imperatif `src/render/map/signalingOverlay.ts`: kapsul hitam horizontal 3-slot (hijau kiri/kuning tengah/merah kanan), diamond kuning teks horizontal, label `350m`, label status non-auto, titik indikator zoom menengah, tooltip hover/klik, zoom threshold 14.5/12.5, culling 80 px, batas 120 elemen DOM, `pointer-events` hanya saat mode inspeksi | typecheck & lint bersih; 7 tes overlay di P3C-5 |
| P3C-4 | DONE | Integrasi: `mapController.ts` (overlay rAF, layer detail, masking zoom-aware, `setSignalingDetailData/Enabled/InspectionMode`, `detailZoomReached`), `App.tsx` (label dari `strings.id.ts`, efek snapshot/toggle/inspeksi, handler probe), `GameController.ts` (`spawnProbeTrain/removeProbeTrain/clearProbeTrains`), `useGameStore.ts` (`showSignalingDetail` default ON, `camera.detailZoomReached`), `MapHud.tsx` (toggle + hint zoom), `ContextPanel.tsx` (uji Sandbox: spawn KRL/KAJJ, hapus probe), `app.css` (gaya overlay) | typecheck & lint bersih; 220 tes lama tetap hijau |
| P3C-5 | DONE | Tes P3C: `tests/render/signaling-overlay.test.ts` 10 tes (mode zoom, culling, dedupe layar, tooltip, overlay DOM kapsul 3-slot/diamond/label/dots/batas 120, koleksi fitur layer, non-LAA/single track tanpa span, Worker `SimHost` probe + snapshot aspek) + `tests/render/detail-geometry.test.ts` 12 tes | 22 tes baru lulus; total 18 file / 230 tes lulus |
| P3C-6 | DONE | Gerbang verifikasi akhir: `typecheck` bersih, `lint` bersih, `npm test` 230/230 lulus, `npm run build` sukses (104 modul; `dist` 3,7 MB; `index-ByEPV80v.js` 1.530,57 kB / gzip 422,11 kB), preview `http://127.0.0.1:4173/` HTTP 200 menyajikan bundle baru (mengandung `nt-sig-overlay` & string `Detail Sinyal & Kecepatan`) | Semua hijau |

## Next Action (Untuk Agent Penerus)
Tidak ada — Tahap 3C selesai. Tahap 3D (panel diagram PPKA `P`, kontrol kebijakan prioritas/persilangan/headway, tombol **Sinyal & Interlocking** di HUD) belum dimulai; tunggu instruksi pengguna.

## Known Issues / Deviations
- `snapshot.signaling` tidak punya field `powerOut`; status `power-out` per blok dihitung di render dari `state.segLaa` + `state.faults` yang dioper App ke `SignalingDetailData` (tanpa ubah schema/state).
- Pada zoom menengah (12.5–14.5) overlay hanya menampilkan titik indikator kecil (tanpa kapsul/diamond/span); detail penuh + masking segmen + layer GeoJSON baru aktif pada `zoom ≥ 14.5` dan toggle ON.
- Stasiun tanpa segmen aktif (terisolasi) memakai heading 0° (utara) dan buffer stop di kedua ujung; tidak ada kasus NaN.
- Verifikasi visual browser otomatis (Playwright) tidak tersedia di lingkungan ini; verifikasi dilakukan lewat unit/integrasi jsdom + pemeriksaan bundle/preview HTTP. Skenario manual ada di laporan akhir.
- Catatan untuk Tahap 3D: panel PPKA dapat langsung memakai `snapshot.signaling` (`blocks`, `signals` + `aspectReason`/`blockMode`, `routes`, `testProbes`, `singleTrackSections`, `policies`) dan command 3B yang sudah dirutekan Worker; tombol **Sinyal & Interlocking** di `MapHud.tsx` sengaja tetap `disabled`.
