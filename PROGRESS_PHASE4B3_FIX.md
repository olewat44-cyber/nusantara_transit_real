# PROGRESS TAHAP 4B3-FIX (LANGSIR KAJJ, SINGLE→DOUBLE, ANTI-FLICKER & KECEPATAN)
Last updated: sesi selesai
Baseline: Phase 4B3 (schemaVersion 9)
SchemaVersion: 9 (tidak berubah)

| Milestone | Status | Ringkasan / File Utama | Verifikasi |
|---|---|---|---|
| B3F-0 | DONE | Audit 4 bug: (1) KAJJ model lama instant coupling → sudah dijadikan `shunting_pull_out` sejak `createAndDispatchKajj`, tetapi `speedKmh` dibulatkan integer sehingga pada `dt` kecil kecepatan rendah terpotong ke `0` → kereta BERHENTI di garpu/peron & langsir <0.3 dtk; (2) flicker = ekstrapolasi `dt*150*speed` tidak sinkron dengan laju snapshot & `speedKmh` → posisi mundur sesaat; (3) kecepatan: `TRAIN_SIM_TIME_SCALE=0.05` → 100 km/j ≈ 208 m/dtk nyata @1× (10 km ≈ 48 dtk). | baseline hijau |
| B3F-1 | DONE | `services/index.ts` — `createAndDispatchKajj` membuat `ShuntingTask` langsung di tick-0 (lokomotif `shunting`, `coupledCoachIds: []`, `CoachSet.awaiting_pickup`), gerbong tetap `idle` (terlihat di depo) sampai coupling selesai; `services/runtime.ts` — `prepareKajjDispatch` tidak lagi men-set `assigned` lebih awal; `recallService` membatalkan ShuntingTask bila dipanggil saat langsir. | tes KAJJ no instant-couple (tick 0, >10 dtk nyata) lulus |
| B3F-2 | DONE | Akar utama kereta berhenti di percabangan single→double: `speedKmh` di-store sebagai `Math.round(movedMps*3.6)` → pada `dt` kecil (0.04 dtk) kecepatan rendah (< ~12 km/j) terbulat ke `0` sehingga kereta macet saat melambat ke 40 km/j peron/garpu. Diperbaiki presisi `Math.round(newMps*3.6*100)/100`. Ditambah tes topologi `single→double→stasiun utama` memastikan tidak lagi macet di garpu. | tes single→double lulus |
| B3F-3 | DONE | `mapController.ts` — `applyServiceMotion`: `dtRealSec <= 0.12`, laju = `speedMps × simSpeed × trainFactor` (konsisten engine), clamp **monoton non-mundur** selama `direction` & `phase` sama (reset pada `turning_around`/`shunting_reverse`), path detail lintas segmen kontinu dari `laneRails`. | typecheck + tes layanan |
| B3F-4 | DONE | `balance.ts`: `TRAIN_TIME_SCALE_FACTORS = { realistic: 1, medium: 2, fast: 4 }`, default `realistic`; `TRAIN_SIM_TIME_SCALE = 1/150` (1 tick = 0,04 dtk latih @1×). **Sesudah:** kereta 100 km/j = **27,8 m/dtk nyata** → 10 km ≈ **6 menit @1×**, **45 dtk @8×**; langsir 20 km/j (5,56 m/s) 150 m ≈ 27 dtk @1×. `settings.trainTimeScale` opsional (schema tetap 9), command `setTrainTimeScale`, dropdown **Kecepatan Operasi Kereta** di Pengaturan, `dwell/coupling/reverse_pause` ikut `trainDt`. | tes kalibrasi & Settings lulus |
| B3F-5 | DONE | Tes baru di `tests/engine/services-fix.test.ts`: KAJJ tick-0 shunting_pull_out (depo sama), transisi single→double→stasiun utama, kalibrasi ≤250 m/dtk; seluruh tes 4B3 (no-SPAD, powerOut KRL/diesel, anti head-on, dll) tetap hijau. Loop tes disesuaikan ke skala realistik. | 48 berkas / 451 lulus |
| B3F-6 | DONE | `typecheck` 0 · `lint` 0/0 · `test` 48/451 lulus · `build` exit 0 (`index-vxmGIVL5.js`, `index-Bnn50MJS.css`) · preview HTTP 200. | semua gerbang hijau |

## Next Action (Untuk Agent Penerus)
4B3-FIX SELESAI. JANGAN mulai 4B4 tanpa persetujuan eksplisit pengguna.

## Known Issues / Deviations
- `TRAIN_SIM_TIME_SCALE` digabung dengan `speedMultiplier` (1×–8×) sehingga 8× = 8× laju nyata.
- Sinyal peta belum menampilkan aspek dinamis per-kereta (info ada di `TrainInfoCard`).
- Geometri langsir engine tetap sintetis; renderer memetakan progres ke jalur hijau depo.
