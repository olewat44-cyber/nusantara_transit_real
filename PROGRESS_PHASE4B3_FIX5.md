# PROGRESS TAHAP 4B3-FIX5 (arah lajur garpu, geometri rel stasiun, sinyal berantai per-lajur)
Last updated: 2026-12-31 23:30
Baseline: Phase 4B3-FIX4 / commit 2b34ad1 (schemaVersion 9)
SchemaVersion: 9 (tidak berubah)
Branch: main

| Milestone | Status | Commit Hash | Ringkasan / File Utama | Verifikasi |
|---|---|---|---|---|
| F5-0 | DONE | - | Audit `file:line` 4 poin & buat checkpoint | `git status` bersih, `package-lock.json` terlacak, `.gitignore` OK |
| F5-1 | DONE | a268088 | Diverifikasi programatik: stasiun 2 lajur fwd/bwd konsisten kanan (`corridorLaneGeometry` fwd = -24*handSign = `offsetPolyline(right)`), `Sinyal masuk` di sisi lajur yang sama, kereta berhenti DI PERON (jarak kepala ke koordinat stasiun < 60 m, sebelumnya bisa tertahan sebelum peron). Tes: `phase4b3-rootcause.test.ts` "4B3-FIX5: berhenti di peron st-b…" |
| F5-2 | DONE | a268088 | Uji jarak tegak lurus SETIAP titik lintasan rangkaian (radius 400 m dari stasiun, termasuk wesel & koridor) ke rel yang digambar < 0,4 m (0 pintasan diagonal). Rel koridor di luar jendela detail = geometri segmen ±24 m (konvensi sama dengan layer koridor). |
| F5-3 | DONE | 4c9bddf | Sinyal keluar/langsung kini menjaga blok SETELAH peron (`blocks.ts` `makeStationExitSignal`) → tidak ikut merah saat kepala melewati Sinyal masuk; rantai red→yellow→green tetap per-lajur. Tes: `tests/render/phase4b3-fix5-signals.test.ts` 5/5 |
| F5-4 | DONE | 4c9bddf | `runtime.ts` transisi `hauling_out → running` saat ekor lewat leher depo (`depotThroatArcM`), `handlePathEnd` menerima `running + to_origin`; label fase ID lewat `servicePhaseLabel()` di `strings.id.ts` (dipakai App.tsx + FleetPanel.tsx); judul ganda kartu dihapus. Tes: `tests/engine/phase4b3-fix5-haul.test.ts` 2/2 |
| F5-5 | DONE | a268088 | `npm ci --dry-run` exit 0 · `typecheck` 0 error · `lint` 0 error 0 warning · `npm test` **488/488 lulus (58 file)** · `npm run build` exit 0 (`dist/assets/index-B6v3NkKc.js`) · `SAVE_SCHEMA_VERSION = 9` |
| F5-6 | DONE | a268088 | Commit bertahap + `git push origin main` | `git status` bersih, `HEAD == origin/main` |

## Next Action (Untuk Agent Penerus)
Mulai dari F5-1. Catatan audit awal ada di bagian "Audit Awal" di bawah.

## Audit Awal (bukti `file:line`)
1. **Arah lajur**
   - `src/render/map/stationDetailGeometry.ts:336` `corridorLaneGeometry()` → `lateral = (lane === 'fwd' ? -1 : 1) * 24 * handSign` (fwd = kanan as).
   - `src/render/trains/servicePath.ts:73` `offsetPolyline(points, 24, runningHand)` — konvensi sisi sama (kanan = +1), tetapi offset dilakukan SETELAH `points.reverse()` untuk `dir === 'bwd'`.
   - `src/render/map/mapController.ts:1679` `buildDetailServicePath(..., runningHand, ...)` memilih `laneDir = step.dir` (FIX4) sehingga leg balik arah memakai lajur `fwd`.
2. **Posisi berhenti**
   - `src/engine/services/runtime.ts:111` `buildApproachPath` → stop tunggal di `route.lengthM` (ujung path), bukan di tengah peron.
3. **Sinyal**
   - `src/engine/signaling/blocks.ts:690` `makeStationExitSignal` → `governedBlockIds = [firstBlock]` (blok keluar) ; `blocks.ts:760` entry → `branchBlockIds = platform + through`.
   - `src/engine/signaling/aspects.ts:150` `computeOccupiedBlocks` menandai blok segmen memakai `[tail, head]`; blok ditandai terisi sudah saat kepala TEPAT di batas blok → `Sinyal keluar`/`Sinyal langsung` ikut merah saat kereta berdiri di peron asal.
   - `src/engine/signaling/aspects.ts:200` `isBlockBlocked` memblokir semua okupansi (termasuk sendiri).
4. **UI kartu**
   - `src/app/App.tsx:1954` `<p data-testid="train-info-number">{trainInfo.label}</p>` menduplikasi `<h2 data-testid="train-info-title">` di `App.tsx:1937`.
   - `src/app/App.tsx:1992-1994` menampilkan `trainInfo.servicePhase` mentah (`hauling_out`).
   - `src/engine/services/runtime.ts:1071` `handlePathEnd` — `hauling_out` baru selesai saat path `to_origin` berakhir; tidak ada transisi ke `running` setelah ekor keluar lewes wesel depo.

## Hasil Akhir (F5-5) & Catatan Jujur
- `npm ci --dry-run` → exit 0 (`package-lock.json` tetap sinkron).
- `npm run typecheck` → 0 error · `npm run lint` → 0 error, 0 warning.
- `npm test` → **488/488 lulus, 58 file** (semua suite lama hijau).
- `npm run build` → exit 0, `dist/assets/index-B6v3NkKc.js`.
- `SAVE_SCHEMA_VERSION = 9` (tidak berubah). Tahap 4B4 **tidak** dimulai.

### Perubahan yang menyentuh tes lama (model berubah sengaja, bukan dilemahkan)
1. `tests/engine/blocks.test.ts` — Sinyal keluar kini menjaga blok **setelah** peron
   (`governedBlockIds = blk-seg-2-fwd-1`), bukan blok 0 yang bertumpang-tindih dengan blok peron.
2. `tests/engine/aspects.test.ts` — probe uji "blok keluar terisi" dipindah ke `blk-seg-b-fwd-1`.
3. `tests/render/detail-geometry.test.ts` — probe uji exit merah dipindah ke `blk-seg-b-fwd-1`.

### Batas verifikasi (jujur)
- Perbaikan F5-1/F5-2 diverifikasi **programatik** (jarak ke rel tergambar < 0,4 m; kepala
  berhenti di peron; lajur fwd konsisten). Tidak ada browser/Playwright di lingkungan ini,
  jadi **tangkapan layar tidak dapat diuji** — mohon cek visual di preview Cloudflare Pages.
- `npm run build` masih memberi peringatan ukuran chunk > 1800 kB (informasi, bukan error).
