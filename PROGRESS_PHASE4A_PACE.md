# PROGRESS PERCEPATAN WAKTU IN-GAME & PROYEK
Last updated: 2026-02-14 (PC-0 s.d. PC-5 selesai)
SchemaVersion: 5 (tidak berubah)

| Milestone | Status | Ringkasan / File Utama | Verifikasi |
|---|---|---|---|
| PC-0 | DONE | Audit clock & durasi aktual (lihat §PC-0) | `typecheck` 0 error, `test` 370/370, `lint` 0 error |
| PC-1 | DONE | Laju jam dasar 2,5× (`BASE_CLOCK_RATE_MULT`) di `src/engine/balance.ts` | `tests/engine/time.test.ts`, `worker-protocol` (25 tick/dtk @1×) |
| PC-2 | DONE | `projectPace` + `rescaleActive` + batas proyek paralel 6/12 | `tests/engine/project-pace.test.ts` |
| PC-3 | DONE | Pemilih tempo di Pengaturan + estimasi UI satu sumber | `typecheck`/`lint` 0 error |
| PC-4 | DONE | 10 tes baru `tests/engine/project-pace.test.ts` | 10/10 lulus |
| PC-5 | DONE | Gerbang verifikasi akhir | typecheck 0, lint 0, test 380/380, build exit 0, HTTP 200 |

## PC-0 — Audit Kecepatan Clock & Durasi Aktual

### Laju jam (kondisi awal, sebelum perubahan)
- `src/engine/balance.ts`: `TICK_GAME_SEC = 6`, `TICKS_PER_DAY = 14_400`, `REAL_SEC_PER_TICK_AT_1X = 0.1`,
  `TICKS_PER_REAL_SEC_AT_1X = 10`, `GAME_SEC_PER_REAL_SEC_AT_1X = 60`.
- Loop: `src/worker/sim.worker.ts` → `setInterval(33 ms)` → `SimHost.step()` →
  `stepLoop()` di `src/engine/time/clock.ts` (dt nyata di-clamp `MAX_DT_MS = 250 ms`,
  `MAX_TICKS_PER_STEP = 64`, catch-up maks `MAX_CATCHUP_REAL_MS = 2000 ms`).
- **1 hari permainan (14.400 tick) pada 1× = 1.440 detik nyata = 24 menit nyata.**
- **1 hari permainan pada 8× = 180 detik nyata = 3 menit nyata.**

### Batas proyek paralel (kondisi awal)
- Tidak ada konstanta batas: `advanceProjects()` di `src/engine/engine.ts` mempromosikan
  **semua** proyek `queued` → `active` pada tick yang sama (efektif tanpa batas / 1 tick antre).
- Label `Antre` muncul hanya pada tick pertama sebelum promosi.

### Daftar semua tempat kalkulasi durasi
| Entitas | Kalkulator | Sumber hari |
|---|---|---|
| rel (`buildTrack`/`buildTrackChain`) | `estimateTrack` → `daysToTicks` (`network/cost.ts`) | `TRACK_BUILD_KM_PER_DAY`, `TRACK_MIN_BUILD_DAYS`, `TRACK_CONSTRUCTION_TIME_FACTOR`, `TRACK_TERRAIN_COST_FACTOR` |
| `upgradeTrack` | `estimateUpgradeTrack` → `daysToTicks` | `TRACK_UPGRADE_TIME_RATE`, `TRACK_UPGRADE_CLOSED_TIME_RATE` |
| `upgradeTrackCorridor` | `corridorUpgradeTicks` → `daysToTicks` | `corridor.ts` |
| stasiun | `stationBuildTicks` → `stationBuildDays` × `constructionTimeMult` | `STATION_BASE_DAYS = 3` |
| `upgradeStation` | `stationUpgradeTicks` → `stationUpgradeDays` | `STATION_UPGRADES[].days` |
| renovasi stasiun | `stationRenovateTicks` | `STATION_RENOVATE_DAYS = 3` |
| depo | `depotBuildTicks` → `depotBuildDays` | `DEPOT_SMALL_DAYS = 3` + `DEPOT_UPGRADE_DAYS_PER_TRACK` |
| `upgradeDepot` | `depotUpgradeTicks` → `depotUpgradeDays` | `DEPOT_UPGRADE_DAYS = 3` |
| LAA | `estimateLaa` → `daysToTicks` | `LAA_BUILD_KM_PER_DAY = 6`, `LAA_MIN_BUILD_DAYS` |
| gardu | `garduBuildTicks` → `daysToTicks` | `GARDU_BUILD_DAYS = 2` |
| sensor | `sensorBuildTicks` → `daysToTicks` | `SENSOR_BUILD_DAYS = 0.5` |
| pengiriman armada | `fleetDeliveryTicks` (`balance.ts`) | `FLEET_MODELS[].deliveryDays` |
| perawatan armada | `fleetMaintenanceTicks` (`balance.ts`) | `FLEET_MAINTENANCE_DAYS = 2` |
| mirror UI | `electrificationUi.ts` (`daysToTicksUi`), `formatEstimateDays`, `formatEstimateTicks` | memakai `projectPaceTicks` yang sama |

## PC-1 — Percepat Laju Jam Dasar
- `src/engine/balance.ts`: `BASE_CLOCK_RATE_MULT = 2.5` → `TICKS_PER_REAL_SEC_AT_1X = 25`,
  `REAL_SEC_PER_TICK_AT_1X = 0.04`, `GAME_SEC_PER_REAL_SEC_AT_1X = 150`.
  `TICK_GAME_SEC = 6` dan `TICKS_PER_DAY = 14_400` **tidak berubah** (fisika, pengereman, headway,
  durasi powerOut/signalDegraded tetap 100% akurat).
- **1 hari permainan sekarang: 576 dtk nyata (9,6 menit) @1× dan 72 dtk (1,2 menit) @8×.**
- Loop tetap accumulator deterministik (`stepLoop`, `MAX_TICKS_PER_STEP = 64`, tanpa `setInterval` baru);
  1 bulan = 288 menit nyata @1×.
- Tombol kecepatan HUD tidak diubah (Jeda, 1×, 2×, 4×, 8×).

## PC-2 — Sistem `projectPace`, `rescaleActive` & Proyek Paralel
- `balance.ts`: `ProjectPace = 'fast' | 'normal' | 'realistic'`,
  `DEFAULT_PROJECT_PACE = 'fast'`, `PROJECT_PACE_MULTIPLIERS = { fast: 0.25, normal: 0.5, realistic: 1 }`,
  `normalizeProjectPace`, `projectPaceOf`, `projectPaceMultiplier`, `applyProjectPace`,
  `projectPaceTicks` (min 1 tick non-instan; 0 bila `instantConstruction`).
- `state.settings.projectPace` (opsional) — **schemaVersion tetap 5**; `deserialize` melakukan
  `repairProjectPace` (save v5 lama tanpa `settings` → fallback `fast`).
- Semua kalkulator durasi menerima argumen `projectPace` (default `fast`):
  `daysToTicks` (`network/cost.ts`), `estimateTrack`, `estimateUpgradeTrack`, `corridorUpgradeTicks`,
  `stationBuildTicks/UpgradeTicks/RenovateTicks`, `depotBuildTicks/UpgradeTicks`,
  `estimateLaa`, `garduBuildTicks`, `sensorBuildTicks`, `fleetDeliveryTicks`, `fleetMaintenanceTicks`.
  **Biaya (cost) tidak disentuh sama sekali → `PRICE_MISMATCH = 0`.**
- Command baru `setProjectPace { pace, rescaleActive? }` (`commands.ts`, `engine.ts`,
  `src/engine/pace.ts`, `src/worker/simHost.ts`) — diproses Worker walau game `Jeda`.
  `rescaleActive: true` menskalakan `totalTicks`/`remainingTicks` proyek queued/active serta
  `delivery*`/`maintenance*` armada dengan mempertahankan rasio progress
  (`1 ≤ remaining ≤ total`).
- Batas proyek paralel: `maxConcurrentProjects(mode, instant)` → **Normal 6, Sandbox 12**
  (`MAX_CONCURRENT_PROJECTS_NORMAL/SANDBOX`), diterapkan di `advanceProjects()` (engine.ts);
  proyek berlebih tetap `queued` dan dipromosikan saat slot aktif kosong.

## PC-3 — UI Pengaturan & Konsistensi Estimasi
- `src/ui/screens/SettingsPanel.tsx`: bagian **Tempo Proyek & Pengiriman** (Cepat 4× / Sedang 2× /
  Realistis) + toggle `Terapkan juga ke proyek yang sedang berjalan` (default aktif) + ringkasan
  proyek aktif & sisa waktu terpanjang. Tersedia di mode Normal maupun Sandbox (bukan cheat).
- `GameController.setProjectPace()` + `App.tsx` meneruskan `projectPaceOf(snapshot.state)`.
- Preview UI memakai tempo aktif yang sama: `ConstructionMenu`, `ContextPanel`,
  `TrackInspectorPanel`, `DepotInspectorPanel`, `ElectrificationPanel`, `StationManagement`,
  `FleetPanel` (`fleetDeliveryText`), `electrificationUi.ts`, `phase2Labels.ts`
  (`formatEstimateDays`/`formatEstimateTicks` → `formatRemainingDuration`).
- Daftar proyek berjalan (`ConstructionMenu`) menampilkan sisa waktu via `formatRemainingDuration`
  (`"6 jam 10 mnt"` / `"1,2 hari"`).

## PC-4 — Pengujian
`tests/engine/project-pace.test.ts` (10 tes): multiplier & default, durasi fast/normal/realistic,
min 1 tick & instan 0, biaya tetap (PRICE_MISMATCH 0), `rescaleActive` rasio 50% + invarian 0
pelanggaran, rescale armada, kapasitas paralel 6/12 + queued tertib, `setProjectPace` saat jeda,
roundtrip save v5 + fallback save lama.

## PC-5 — Gerbang Verifikasi Akhir
- `npm run typecheck`: 0 error.
- `npm run lint`: 0 error, 0 warning.
- `npm test`: 40 file, **380/380 tes lulus**.
- `npm run build`: exit 0 → `dist/assets/index-Cys0Qr9M.js` (md5 `5cf8fa2bfcd68c1bba8b124c5d469627`),
  `dist/assets/sim.worker-DN_P0wK5.js`.
- Preview `http://127.0.0.1:4173/`: **HTTP 200**, HTML merujuk `assets/index-Cys0Qr9M.js`.

## Next Action (Untuk Agent Penerus)
Tahap 4B masih **DITAHAN** (menunggu persetujuan eksplisit pengguna). Bila disetujui, mulai dari
jadwal otomatis & layanan/rute; jangan mengubah `TICKS_PER_DAY` maupun `schemaVersion`.

## Known Issues / Deviations
- Baseline repo sebelumnya **tidak punya batas** proyek paralel (semua proyek aktif pada tick yang
  sama). Kini batas eksplisit 6 (Normal) / 12 (Sandbox) ditambahkan sesuai permintaan; proyek
  berlebih tetap mengantre (`queued`) dan otomatis aktif saat slot kosong.
- Beberapa tes lama yang menguji angka mentah dokumen (durasi penuh) kini meminta tempo
  `'realistic'` secara eksplisit; assertion tidak dihapus.
