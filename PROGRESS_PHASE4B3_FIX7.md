# PROGRESS TAHAP 4B3-FIX7 (posisi peron, jalur belok stasiun ≥3 jalur, siklus sinyal stasiun/blok & anti-SPAD mutlak)

Last updated: selesai F7-0 s.d. F7-7 (menunggu persetujuan sebelum 4B4)
Baseline: Phase 4B3-FIX6 / commit 2d47f93 (schemaVersion 9)
SchemaVersion: **9** (TIDAK berubah — dilarang naikkan)
Signaling graphVersion: **3** (`SIGNALING_GRAPH_VERSION`, dinaikkan 2 → 3 agar save lama rebuild blok)
Branch: main

| Milestone | Status | Commit Hash | Ringkasan / File Utama | Verifikasi |
|---|---|---|---|---|
| F7-0 | DONE | 2d47f93 (baseline) | Startup git, `.gitignore` utuh (`node_modules/`, `dist/`, `.env*` diabaikan; `package-lock.json` teracak), audit `file:line` 5 poin | `git status`/`git log`, audit kode |
| F7-1 | DONE | — | Posisi berhenti tepat di peron (stasiun awal & antara, fwd & bwd); tiang sinyal stasiun entry/exit dipisah `±STATION_PLATFORM_HALF_ARC_M` dari tengah peron | `phase4b3-fix7.test.ts` (dwell 0 / 1300 fwd & bwd, badan di dalam peron) |
| F7-2 | DONE | — | Stasiun `tracks>=3`: berhenti wajib jalur belok k=0 (bukan through -1), lewat tetap -1, k0 terisi → k berikutnya; kecepatan ≤40 km/j zona wesel/peron; loop C¹ halus | `phase4b3-fix7.test.ts` (3/4/6 jalur + kecepatan ≤40), seam/detail geometry |
| F7-3 | DONE | — | Siklus sinyal stasiun deterministik: masuk kuning → merah saat lewat tiang → dwell merah → keluar kuning ~2,5 dtk → hijau → jalan → keluar merah → masuk kuning lalu hijau | `phase4b3-fix7.test.ts` (urutan aspek + durasi prepare 10–25 tick ≈2,5 dtk) |
| F7-4 | DONE | — | Sinyal blok aktif lagi: occupancy overlap nyata (>0, batas langkah tidak menandai blok berikut), station block zone, graphVersion 3 + rebuild save lama, overlay signature + `aspectReason`, worker bypass throttle | `phase4b3-fix7.test.ts` (blok s2 green→red→yellow→green; save graph 2 → graph 3, schema 9) |
| F7-5 | DONE | — | Hard anti-SPAD mutlak semua tipe sinyal: fault/error/degraded/undefined = MERAH, clamp posisi `mastArc − 2`, speed 0, blockingReason `signal_fault`/`red_signal`; 100 km/j @ 8× | `phase4b3-fix7.test.ts` (entry/exit/through/block fault, degraded, undefined; semua 0 SPAD) |
| F7-6 | DONE | — | Tes regresi baru + seluruh tes lama hijau; gerbang typecheck/lint/test/build/ci | 62 file, 512 test lulus |
| F7-7 | DONE | — | Commit & push bertahap tanpa `--force`/`--no-verify` | lihat bagian Git di bawah |

## Akar Masalah (audit file:line)

1. **Berhenti sebelum peron**
   - `src/engine/services/runtime.ts:577` (`evaluateCompliance`) menempatkan semua sinyal stasiun (entry/exit/through) di arc node tengah peron. Saat sinyal keluar merah karena tahan siklus/okupansi, target rem `mastArc - 8` jatuh **sebelum tengah peron** sehingga kereta berhenti 8–10 m sebelum peron.
   - `src/engine/signaling/aspects.ts:125` (`computeOccupiedBlocks`) memakai `a1 >= a0 - EPS`: titik sentuh nol di batas langkah menandai blok segmen berikutnya terisi saat kereta masih di peron (sinyal blok keluar langsung merah palsu), dan blok stasiun hanya ditandai saat kepala melewati node.
   - Perbaikan: tiang sinyal stasiun dipetakan di `±STATION_PLATFORM_HALF_ARC_M` (`aspects.ts:465` `stationSignalMastArcOnRun`), stop arc tetap tengah peron (node), occupancy memakai overlap nyata `a1 > a0 + EPS` dan zona blok peron `[tengah − H, tengah + H]` + clearance (`aspects.ts:125`, `runtime.ts:1736`).

2. **Pemilihan jalur stasiun `tracks>=3` & kecepatan wesel**
   - `runtime.ts:278` (`assignStationTrack`) sebelumnya belum membedakan tegas kereta berhenti vs lewat; `runtime.ts:467` (`assignPathStationTracks`) tidak memetakan node asal (stasiun awal) dan tidak mengecualikan kereta sendiri dari okupansi.
   - Perbaikan: `assignPathStationTracks` memetakan origin+dest node, mengecualikan `excludeTrainId`, kereta `isStop` selalu jalur belok k≥0 (k=0 terdekat jalur langsung; k0 terisi → k berikutnya; tidak pernah `through`), kereta lewat memakai `-1` (through). Zona kecepatan diperluas `STATION_LOOP_HALF_ZONE_M = H + 60` (`balance.ts:1204`) dan dicek di `runtime.ts:546` (`stationLoopZoneOfRun`) → `≤40 km/j` masuk/keluar wesel. Loop geometri stasiun dibuat kurva-S C¹ (`stationDetailGeometry.ts:1027` `smoothS`).

3. **Siklus sinyal stasiun terbalik/acak**
   - `runtime.ts` sebelumnya memakai satu arc node untuk entry/exit/through + fallback bebas fase; sinyal keluar bisa hijau saat kereta akan berangkat lalu merah setelah lewat karena okupansi blok berikutnya dan `stationExitHold` lama tidak mengenal fase.
   - Perbaikan: siklus deterministik di `aspects.ts:542` (`stationExitHold`), `aspects.ts:633` (`entryStationEngagement`), `aspects.ts:125` occupancy, dan state machine `runtime.ts:1089` (`stepRunMotion`) dengan fase `departing_prepare` (kuning 2,5 dtk, kereta diam) → `departing_clear` (hijau, mulai bergerak) → `running`. Entry langsung merah setelah tiang terlewati (okupansi zona peron), keluar merah saat kepala lewat `exitArc`, entry kuning selama keluar merah, hijau setelah blok berikutnya bebas.

4. **Sinyal blok mati/tidak berubah**
   - `aspects.ts:125` `computeOccupiedBlocks`: (a) titik sentuh batas langkah (`a1 >= a0 - EPS`) menandai blok berikutnya terlalu dini; (b) blok stasiun hanya di node, bukan zona; (c) okupansi diri sendiri ikut dipakai saat lookahead sinyal di depan (`runtime.ts:945` old `precomputed.occupied = occupiedAll`), membuat sinyal statis/tumpang-tindih.
   - `blocks.ts:58` `SIGNALING_GRAPH_VERSION` naik 2→3 + `needsBlockRebuild`/`deserialize.ts` rebuild graf lama otomatis (schema tetap 9).
   - `signalingOverlay.ts:665` cache DOM + `aspectReason`; `mapController.detailSignatureOf` sudah memuat aspek semua sinyal (termasuk blok); `simHost.signalAspectSignature` memuat seluruh sinyal sehingga snapshot dipaksa kirim saat warna berubah.
   - Perbaikan occupancy overlap nyata + zona blok stasiun + lookahead runtime memakai okupansi kereta/probe LAIN (`precomputed.occupied = occupiedByOthers`).

5. **Celah anti-SPAD saat error/gangguan**
   - `runtime.ts` hanya memeriksa `aspect !== 'red'`; sinyal fault/degraded/undefined/ref blok hilang bisa dianggap kuning/hijau dan lolos. Clamp keras lama `mastArc − 0.5` tanpa fail-safe.
   - Perbaikan: `runtime.ts:577` `evaluateCompliance` menganggap semua tipe sinyal (entry/exit/through/block) dengan `signalDegraded`, `signal-fault`, ref blok hilang, atau aspek invalid sebagai MERAH (`signal_fault`), termasuk sinyal jalur lain yang rusak; hard clamp `mastArc − 2` (`SIGNAL_HARD_STOP_MARGIN_M`) memaksa `newArc ≤ mastArc − 2`, `speedMps = 0`, `blockingReason = signal_fault/red_signal`; fail-safe struktur sinyal rusak di `aspects.ts:computeForSignal` (`signal-fault`). Tidak ada bypass timeout.

## Bukti Trace / Angka

- Siklus stasiun (test `phase4b3-fix7.test.ts` — st-a 0 → st-b 1300 fwd/bwd):
  - mendekat: `entry-st-b-fwd = yellow`, `exit-st-b-fwd = red`.
  - lewat tiang masuk: `entry = red` (okupansi blok peron).
  - dwell: `entry = red`, `exit = red`.
  - `departing_prepare` (keluar kuning, speed 0): 10–25 tick pada fast ≈ 2,5 dtk (`SERVICE_DEPART_PREPARE_SEC`).
  - `departing_clear` keluar hijau → bergerak; lewat exit mast: keluar merah; setelah clearance: entry kuning lalu hijau.
- Kecepatan jalur belok/wesel: semua sampel di zona `±300 m` stasiun `≤ 40,5 km/j` (aktual limit 40 km/j), 3/4/6 jalur.
- Sinyal blok s2 (corridor 2100 m, 6 blok): `sig-blk-s2-fwd-1/2/3` masing-masing `green → red → yellow → green` berurutan.
- Anti-SPAD fault/error 100 km/j (fast 8×): entry/exit/through/block semuanya berhenti `pathArcM ≤ mastArc − 2` dengan `speedKmh === 0`; degraded & undefined gov ref juga berhenti sebelum tiang (`signal_fault`).

## Gates Terakhir

- `npm ci --dry-run`: exit 0 (25 packages ditambah, sinkron `package-lock.json`)
- `npm run typecheck`: exit 0 (0 error)
- `npm run lint`: exit 0 (0 error, 0 warning)
- `npm test`: 62 files, **512 passed** / 0 failed
- `npm run build`: exit 0
  - `dist/assets/index-DTOCYIUe.js` (1,835.50 kB, gzip 504.39 kB)
  - `dist/assets/sim.worker-9yV3nsL-.js` (264.17 kB)
- `SAVE_SCHEMA_VERSION = 9` (tidak berubah); `SIGNALING_GRAPH_VERSION = 3`

## Git
- Branch: main
- Commit: lihat `git log` setelah F7-7.
- Tidak menggunakan `--force` maupun `--no-verify`.
