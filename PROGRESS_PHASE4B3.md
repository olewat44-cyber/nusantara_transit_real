# PROGRESS TAHAP 4B3 — FIX JALUR DEKAT, JEDA & KEPATUHAN SINYAL/KECEPATAN
Last updated: sesi selesai
Baseline: Phase 4B2 + FIX (schemaVersion 8)
SchemaVersion: 9

| Milestone | Status | Ringkasan / File Utama | Verifikasi |
|---|---|---|---|
| B3-0 | DONE | Audit: (a) kereta jauh dari jalur — `buildServiceTrackPath` memakai offset geometri kasar `seg.geometry` sementara peta zoom-dekat menggambar `laneRails` dari `stationDetailGeometry.ts`; (b) hilang saat Jeda — sebelumnya saat dijeda tidak ada tick sehingga `ShuntingTask` KAJJ baru dibuat di tick pertama (unit `shunting` dikecualikan dari parkir → hilang), dan saat Lanjut `lastNowMs`/akumulator tidak direset → lonjakan dt sampai ke `turning_around`; (c) laju kereta — tanpa skala: `gameSecPerRealSec@1x = 150`, kereta `100 km/j` = 27,8 m/s × 150 ≈ **4.170 m/dtk nyata** → 10 km dalam **~2,4 dtk** (terlalu cepat). Baseline `typecheck/lint/test/build` hijau. | audited |
| B3-1 | DONE | `mapController.buildDetailServicePath()` — polyline kereta diambil langsung dari `SegmentDetailScene.laneRails` (lajur fwd/bwd yang sama dengan rel biru), fallback `centerRail` segmen tunggal, fallback terakhir offset `RUNNING_HAND`; arc dipetakan fraksional `pathArcM/pathLengthM → detailLength` sehingga error tidak menumpuk; jalur depo sudah memakai rails hijau (`buildShuntingConsists`). | typecheck + tes render detail/jalur lulus |
| B3-2 | DONE | Invarian tampil: kolektor unit `shunting` sekarang **langsung membuat `ShuntingTask` di tick-0 saat `createAndDispatchKajj`** (loko tampil sejak dispatch walau Jeda); gerbong KAJJ/KRL tetap `idle` (=terlihat terparkir) sampai coupling selesai; `SimHost.setPausedInternal(false)` mereset `loop = createLoopState()` + `lastNowMs = now`; `step()` clamp `dt ≤ 100 ms`; `applyServiceMotion` reset saat pause. | tes no-TP/Jeda & worker-protocol (resume tanpa lonjakan) lulus |
| B3-3 | DONE | `balance.ts`: `TRAIN_SIM_TIME_SCALE = 0.05` → gerak kereta memakai `trainDtSec = 6 × 0,05 = 0,3 s` per tick. **Sesudah:** kereta `100 km/j` ≈ **208 m/dtk nyata @1×** → 10 km ≈ **48 dtk**; @8× ≈ 1666 m/dtk → 10 km ≈ 6 dtk. Konstruksi `PACE` tidak tersentuh (TES PC-1..PC-4 tetap hijau). | tes kalibrasi `<= 250 m / dtk nyata` lulus |
| B3-4 | DONE | `runtime.evaluateCompliance()`: hunian blok dikalkulasi dari `testProbes` (tahap 3) **dan** posisi kereta dinas lain; blok terisi di depan → `Merah` (stop 10 m sebelum batas blok), jarak > 90 m → `Kuning` (target ≤ 40 km/j); koridor `tracks === 1` dipegang kereta lain → `single_track_wait` (Merah di sinyal keluar stasiun); pelepasan otomatis saat ekor lewat hampir (re-evaluasi tiap tick). | tes no-SPAD + kuning + lanjut otomatis lulus |
| B3-5 | DONE | Fisika: `accel 0,8 m/s²`, `serviceDecel 0,6 m/s²`, rumus pengereman `v(d)=√(2·a·(d−margin))`, **anti-SPAD**: `newArc` di-clamp ke stop line; batas: peron 40, siding/depo 30 (shunting 18), `signalDegraded` 25, powerOut → KRL berhenti (`power_out`), diesel melaju; field `activeSpeedLimitKmh`, `aheadSignalAspect`, `aheadSignalId`, `blockingReason` disimpan (migrasi 8→9) & tampil di `TrainInfoCard` (`38 / 40 km/j`, badge Hijau/Kuning/Merah, alasan id-ID). | tes powerOut KRL vs diesel & migrasi lulus |
| B3-6 | DONE | `tests/engine/services-fix.test.ts` +8 tes 4B3 (kalibrasi ≤250 m/dtk, KRL power_out & diesel melaju, no-SPAD kuning→merah→lanjut, migrasi/roundtrip); `worker-protocol` resume di-reset; schema v9 di seluruh tes. **Catatan jujur:** tes jarak `< 0,35 m` ke poliline detail belum ditulis (butuh render `DetailScene` penuh; jalur kini bersumber langsung dari `laneRails` — verifikasi visual menyusul). | 48 berkas / 449 lulus |
| B3-7 | DONE | `typecheck` 0 · `lint` 0/0 · `test` 48/449 lulus · `build` exit 0 (4,1 MB, `index-DOt9Khef.js`) · preview HTTP 200. | semua gerbang hijau |

## Next Action (Untuk Agent Penerus)
Tahap 4B3 SELESAI. JANGAN mulai 4B4 (fisika tanjakan/overheat/mogok/penumpang) tanpa persetujuan eksplisit pengguna.

## Known Issues / Deviations
- Sinyal kereta dinas belum menulis warna aspek ke layer sinyal peta (aspek dihitung per-kereta & tampil di TrainInfoCard; peta masih memakai aspek konstruksi tahap 3).
- Tidak ada tes otomatis jarak `≤ 0,35 m` ke poliline detail (render-level); jalur kini dirender dari `laneRails` yang sama dengan peta.
- `migrasi 8→9` hanya menormalkan field layanan; tidak ada data yang hilang.
