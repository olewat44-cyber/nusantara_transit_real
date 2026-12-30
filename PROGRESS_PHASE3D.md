# PROGRESS TAHAP 3D — NUSANTARA TRANSIT
Last updated: 2026-12-21 (Tahap 3D selesai — P3D-0 s.d. P3D-6 DONE)
Baseline: Phase 3C (schemaVersion 4)
SchemaVersion: 4 (tidak berubah)

| Milestone | Status | Ringkasan / File Utama | Verifikasi |
|---|---|---|---|
| P3D-0 | DONE | Audit baseline (18 file/230 tes lulus, typecheck+lint bersih). Polish 3C: (a) `SIGNAL_SIDE_OFFSET_M` 20→30 m + papan loop dijauhkan dari pusat + `avoidStationOverlap` di overlay (zona ikon+label stasiun 48×26/42 px) dipakai `mapController`; (b) `blocks.ts`: sinyal `entry` tanpa pendekat (ujung buntu terminus) tidak lagi punya cabang → aspek merah, ditambah tes terminus di `aspects.test.ts` & `detail-geometry.test.ts` | `aspects.test.ts` 12/12, `detail-geometry.test.ts` 13/13, `signaling-overlay.test.ts` 12/12 lulus |
| P3D-1 | DONE | Generator layout skematik murni `src/ui/components/ppkaLayout.ts`: 3 view (koridor/blok, stasiun lurus+loop+siding+wesel `<>`+papan+sinyal, single track + token/antrean), helper `validateHeadwayUi`, `isDebugToolsVisible`, `filterLogEntries`/`sortLogEntries`/`formatLogTick`, `computePpkaBlockStates`, `isSegmentPowerOutUi`, `isSegmentPowerOutUi` | `tests/ui/ppka-layout.test.ts` 10/10 lulus; typecheck & lint bersih |
| P3D-2 | DONE | `src/ui/screens/PpkaPanel.tsx` (SVG interaktif 3 tab + kartu detail klik ID/Tipe/Aspek/Alasan/Batas/Status + tombol **Fokus di Peta** + log kejadian), tombol HUD **Sinyal & Interlocking** aktif (`MapHud.tsx`), shortcut `P` & `Esc` di `App.tsx`, `ErrorBoundary`, `MapController.focusCoord`, store `ppkaOpen`, CSS `.nt-ppka-*` | typecheck & lint bersih; 61 tes UI/render/aspek lulus |
| P3D-3 | DONE | Kontrol kebijakan (`setSignalPriority`, `setCrossingPolicy`, `setMinHeadway` dengan validasi ≥180 dtk di UI + engine) + alat uji Sandbox/?debug (spawn/remove/clear probe, `triggerTestPowerOut`/`clearTestPowerOut` baru di engine+Worker, `triggerTestSignalDegraded`/`clearTestSignalDegraded`), ringkasan/kontrol `setStationPolicy`, tombol Fokus di Peta | command baru di `commands.ts`, `engine.ts`, `electrification/commands.ts`, `simHost.ts`; typecheck & lint bersih |
| P3D-4 | DONE | `tests/engine/phase3-final.test.ts` 5 tes (property gabungan 10.000 tick + powerOut KRL/KAJJ + command saat paused via `SimHost` + save/load roundtrip v4 + migrasi v1→v4 & v3→v4) + `tests/ui/ppka-layout.test.ts` 10 tes + `tests/ui/ppka-panel.test.ts` (helper detail, fokus peta, kartu detail) | 10.000 tick deterministik: **0 pelanggaran** INV-01/02/03/04/07/08/09/13/14/15; `phase3-final.test.ts` 5/5 lulus |
| P3D-5 | DONE | Smoke check build & bundle: `npm run build` sukses, preview `http://127.0.0.1:4173/` HTTP 200 menyajikan bundle baru (memuat `PPKA — Sinyal & Interlocking`, `hud-menu-signaling`, worker `triggerTestPowerOut`); verifikasi render React otomatis tidak tersedia stabil di lingkungan Vitest (React 19 dispatcher ganda) → verifikasi UI lewat helper murni + pemeriksaan bundle | HTTP 200 & bundle terverifikasi |
| P3D-6 | DONE | Gerbang akhir Tahap 3: `typecheck` bersih, `lint` bersih, `npm test` **21 file / 250 tes lulus**, `npm run build` sukses (`dist` 3,8 MB; `index-CDuZKBSU.js` 1.573,91 kB / gzip 433,93 kB; CSS `index-I35ee0sy.css` 104,47 kB), preview HTTP 200 | Semua hijau |

## Next Action (Untuk Agent Penerus)
Tahap 3 (3A–3D) selesai. **JANGAN mulai Tahap 4 tanpa persetujuan eksplisit pengguna.** Kandidat Tahap 4: armada nyata (`SYS-07`), layanan/jadwal (`SYS-08`), kereta 3D Three.js, `Fleet Management` & `Line Manager`.

## Known Issues / Deviations
- Tidak ada perubahan `schemaVersion` (tetap `4`).
- `triggerTestPowerOut` / `clearTestPowerOut` ditambahkan sebagai perluasan Phase 3A Command (murni engine, fault uji berbiaya 0, durasi 1–8 jam) dan dirutekan di Worker.
- KRL yang berada di blok auto-350 saat powerOut memicu rebuild blok (auto→conventional) dapat membuat rute yang melintasi blok >0 dibatalkan oleh rekonsiliasi (`blocks-rebuilt`) dan probe berhenti aman; pada segmen 1-blok (≤400 m) rute tetap aktif dan KRL berhenti di tempat lalu lanjut setelah daya pulih. Ini perilaku rekonsiliasi 3B yang sah (blok hilang → rute dibatalkan, tanpa tabrakan).
- Render React komponen di Vitest tidak stabil (dispatcher React 19 ganda pada konfigurasi ini); tes panel memakai helper murni (`describeSelection`, `focusCoordFor`, `buildPpkaLayout`, `validateHeadwayUi`, `isDebugToolsVisible`, `filterLogEntries`) + verifikasi bundle build. Verifikasi interaktif manual tetap jadi acuan visual.
- Stasiun `platformPolicy` di panel PPKA disederhanakan menjadi dua tombol (Auto vs Utamakan jalur `prefer-1`); jenis `prefer-2..6` tetap didukung engine.
