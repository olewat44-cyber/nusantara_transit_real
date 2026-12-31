# PROGRESS TAHAP 4B3-FIX5 (arah lajur garpu, geometri rel stasiun, sinyal berantai per-lajur)
Last updated: 2026-12-31 23:30
Baseline: Phase 4B3-FIX4 / commit 2b34ad1 (schemaVersion 9)
SchemaVersion: 9 (tidak berubah)
Branch: main

| Milestone | Status | Commit Hash | Ringkasan / File Utama | Verifikasi |
|---|---|---|---|---|
| F5-0 | DONE | - | Audit `file:line` 4 poin & buat checkpoint | `git status` bersih, `package-lock.json` terlacak, `.gitignore` OK |
| F5-1 | TODO | - | Arah lajur (`RUNNING_HAND`) & titik henti peron | - |
| F5-2 | TODO | - | Geometri rel halus (0 chord pintas, 0 belok tajam) | - |
| F5-3 | DONE | pending-commit | Sinyal keluar/langsung kini menjaga blok SETELAH peron ( ) → tidak ikut merah saat kepala melewati Sinyal masuk; rantai red→yellow→green tetap per-lajur. Tes:  5/5 |
| F5-4 | DONE | pending-commit | `runtime.ts` transisi `hauling_out → running` saat ekor lewat leher depo (`depotThroatArcM`), `handlePathEnd` menerima `running + to_origin`; label fase ID lewat `servicePhaseLabel()` di `strings.id.ts` (dipakai App.tsx + FleetPanel.tsx); judul ganda kartu dihapus. Tes: `tests/engine/phase4b3-fix5-haul.test.ts` 2/2 |
| F5-5 | TODO | - | Tes regresi + gerbang `ci --dry-run`/`typecheck`/`lint`/`test`/`build` | - |
| F5-6 | TODO | - | Commit + push GitHub, tree bersih | - |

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
