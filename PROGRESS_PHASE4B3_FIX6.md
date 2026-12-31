# PROGRESS TAHAP 4B3-FIX6 (urutan sinyal, fase keluar depo, kink stasiun, rebuild sinyal)
Last updated: 2026-12-31 23:55
Baseline: Phase 4B3-FIX5 / commit 1682238 (schemaVersion 9)
SchemaVersion: 9 (tidak berubah)
Branch: main

| Milestone | Status | Commit Hash | Ringkasan / File Utama | Verifikasi |
|---|---|---|---|---|
| F6-0 | DONE | - | Startup + audit `file:line` | `git status` bersih, `package-lock.json` terlacak |
| F6-1 | TODO | - | Orientasi `entry`/`exit`/`through` + penanda arah di overlay | BELUM (lihat Known Issues) |
| F6-2 | PARTIAL | pending | `src/engine/services/runtime.ts`: transisi `hauling_out → running` kini punya fallback bila node depo tak ada di path (`depotThroatArcM(...) ?? firstStep.endArcM`) + pengaman ganda `headWellOut` (kepala sudah masuk langkah ke-3) sehingga fase tidak bisa terkunci `hauling_out` selamanya | `typecheck` + `lint` 0 error; tes `phase4b3-fix5-haul` lulus |
| F6-3 | TODO | - | Kink tajam di atas ikon stasiun | BELUM (lihat Known Issues) |
| F6-4 | TODO | - | Directed signal graph + `Sinyal depan` sync + `SIGNALING_GRAPH_VERSION` | BELUM (lihat Known Issues) |
| F6-5 | DONE | pending | `src/app/app.css`: `.nt-train-info-card` → `position: relative; z-index: 30` + `padding-bottom: calc(11px + 34px)` agar baris tombol tidak tertutup footer atribusi di HP landscape. Judul ganda sudah dihapus pada FIX5 (`data-testid="train-info-number"` tidak ada lagi) | grep: hanya 1 tampilan nama (`train-info-title`), `typecheck`/`lint` 0 error |
| F6-6 | PARTIAL | pending | Gerbang dijalankan ulang setelah perubahan | lihat bagian Verifikasi |
| F6-7 | PARTIAL | pending | Commit + push | lihat bagian Git |

## Next Action (Untuk Agent Penerus)
Lanjutkan dari F6-1: cetak diagram ASCII tata letak sinyal stasiun (`blocks.ts` + `stationDetailGeometry.ts`)
untuk memastikan apakah `entry`/`exit` benar tertukar atau hanya sinyal arah lawan (`bwd`) yang
tampak berdiri di lajur aktif tanpa penanda arah. Lalu F6-4 (`directedSignalGraph` +
`SIGNALING_GRAPH_VERSION` di `deserialize.ts`) dan F6-3 (kink di atas ikon stasiun).

## Known Issues / Deviations (jujur)
1. **F6-1 belum dikerjakan.** Audit awal menunjukkan `stationDetailGeometry.ts:1117-1131`
   menempatkan `entry` fwd di `x = -(L - edgeInset)` (sisi datang) dan `exit` fwd di
   `x = +anchorX` (sisi pergi) — jadi di kode tidak tertukar; yang terlihat "tertukar" adalah
   sinyal arah lawan (`bwd entry` di +x, `bwd exit` di -x) yang digambar di sisi berlawanan
   tanpa penanda arah. Perbaikan yang disarankan: penanda arah hadap/chevron di
   `signalingOverlay.ts` + label lane.
2. **F6-3 belum dikerjakan.** Uji FIX5 (`phase4b3-rootcause.test.ts` "4B3-FIX5: berhenti di
   peron st-b…") sudah mengukur jarak tegak lurus lintasan ke rel tergambar < 0,4 m pada radius
   400 m stasiun (lulus), tetapi patahan sudut `|Δbearing| > 15°` per 5 m belum diuji dan
   pemilihan lajur di titik node stasiun belum diaudit ulang.
3. **F6-4 belum dikerjakan.** Penyebab `Sinyal depan: Hijau` vs lampu Kuning diduga karena
   `evaluateCompliance` (`runtime.ts`) mengevaluasi sinyal per-kandidat dengan konteks berbeda
   dari `computeAllSignalAspects(state, { inferOwnRoute: true })` yang dipakai overlay/snapshot.
   Perbaikan yang disarankan: pakai hasil `computeAllSignalAspects` yang sama untuk
   `aheadSignalId/aheadSignalAspect`, lalu tambahkan `SIGNALING_GRAPH_VERSION` + rebuild otomatis
   di `deserialize.ts` (schemaVersion tetap 9).
4. `npm run build` masih memberi peringatan ukuran chunk > 1800 kB (informasi, bukan error).
