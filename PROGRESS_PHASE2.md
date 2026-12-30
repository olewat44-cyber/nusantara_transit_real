# Progres Tahap 2 — Nusantara Transit

Last updated: 2026-12-21 (sesi akhir Tahap 2)
Versi aplikasi: `0.2.0-phase2` · SchemaVersion: `2` (naik dari `1`; migrasi `v1 → v2` ada di `src/engine/save/migrations.ts` dan diuji)

Tahap 2 mencakup: jaringan rel & konstruksi (`SYS-03`), stasiun & depo (`SYS-05`), ekonomi minimal (`SYS-10`), simpan/muat + invarian + migrasi (`SYS-13`), serta layer/picking/pratinjau MapLibre + menu konstruksi, manajemen stasiun, dan panel konteks (`SYS-14`).

| Milestone | Status | Ringkasan / File Utama | Verifikasi |
| --- | --- | --- | --- |
| P2-0 | DONE | Audit repo Tahap 1, baseline build/test | Baseline `typecheck` 0 error, `lint` 0 error, `test` 90 lulus, `build` lulus |
| P2-1 | DONE | `balance.ts` (konstanta Tahap 2), `types.ts`, save schema v2 + migrasi v1→v2 (`src/engine/save/migrations.ts`) | `typecheck` OK, `lint` OK |
| P2-2 | DONE | `src/engine/network/` (geometry, cost, probe, validation, graph, index) + `tests/engine/phase2.test.ts` | Termasuk dalam `npm test` |
| P2-3 | DONE | `src/engine/construction.ts`, `commands.ts` (+`renameStation`), `engine.ts` (tick proyek, degradasi harian), `snapshot.ts` (+`stationStats`, `upgradeCloseAllowed`) | `phase2.test.ts` 28 tes hijau |
| P2-4 | DONE | `src/engine/economy/index.ts`, `save/*` (INV-02/03/13, rebuild konektivitas) | `save.test.ts` 13 tes hijau |
| P2-5 | DONE | `src/render/map/networkLayers.ts` (single/double/constructing/upgrading/disconnected, ikon SVG stasiun KRL/KAJJ & depo, elektrik, wesel, pratinjau hijau/merah, grid medan), `src/render/map/mapController.ts` (label stasiun zoom ≥ 11, label jarak/radius), `src/render/picking/index.ts` (semua layer segmen), `tokens.ts` | `lint` 0 error; tes UI helper hijau |
| P2-6 | DONE | `src/ui/screens/ConstructionMenu.tsx` (tab Rel/Stasiun/Depo/Upgrade-Bongkar, toggle lapisan bantu), `StationManagement.tsx` (rename, kapasitas/antrean/dwell/throughput, upgrade, renovasi, jual), `ContextPanel.tsx` (checkbox tutup jalur bersyarat jalur alternatif, upgrade depo), `src/store/useGameStore.ts`, `src/app/App.tsx` (klik stasiun → Station Management, tooltip pratinjau), `src/ui/strings.id.ts`, `src/app/app.css` | `typecheck` OK, `lint` 0 error |
| P2-7 | DONE | Gerbang verifikasi akhir | `typecheck` 0 error; `lint` 0 error; `test` 92 lulus / 7 file; `build` lulus (`dist/` 3,5 MB: worker 55,32 kB, maplibre worker 506,60 kB); preview `http://127.0.0.1:4173/` HTTP 200 (index, worker, maplibre worker, geojson) |

## Known Issues / Deviations

- `SAVE_SCHEMA_VERSION` 1 → 2; migrasi `v1 → v2` menambah field jaringan, `ledgerMonth`, `budgetEnvelope` (diuji di `save.test.ts`: "migrasi skema 1 → 2 …").
- Nama command: spesifikasi menyebut `setStationPlatformPolicy`; engine memakai `setStationPolicy`. Spesifikasi juga menyebut `sellDepot` tidak ada di daftar, namun engine menyediakannya (dipakai UI Station Management).
- `upgradeTrack` dengan `closeTrack=true` kini ditolak Engine (`invalid-state`) bila tidak ada jalur alternatif (BFS `hasAlternativePath`); UI menonaktifkan checkbox dengan alasan jelas.
- Label peta memakai overlay HTML (`nt-map-labels`) karena style lokal tanpa layanan glyph font; tooltip pratinjau rel memakai overlay HTML `nt-track-tooltip`.
- `throughputPerHour` stasiun di engine dihitung kapasitas × faktor kondisi (0,5–1), bukan rumus dwell+entry/exit; `stationStats.dwellSec` memakai dwell dasar (boarding 0). Tercatat untuk Tahap 3/4.
- `createNewGame` dan `stationCapacityPerHour` belum memasukkan faktor `isUpgrading` (kapasitas −20%, dwell +10%) pada rumus kapasitas; `upgradingProjectId` sudah tersedia di state. Tercatat untuk Tahap 4/6.
- Port preview 4173 sudah dipakai server preview lama; server itu langsung melayani `dist/` baru (aset worker baru HTTP 200).

## Next Action (Untuk Agent Penerus)

Tahap 2 selesai dan semua gerbang hijau. **Berhenti dan tunggu instruksi pengguna sebelum memulai Tahap 3 (LAA & Persinyalan/PPKA).**
