# PROGRESS TAHAP 3B — NUSANTARA TRANSIT
Last updated: 2026-12-21 (Tahap 3B selesai — P3B-0 s.d. P3B-6 DONE)
Baseline: Phase 3A (schemaVersion 3)
SchemaVersion: 4 (`SAVE_SCHEMA_VERSION = 4`, migrasi penuh v1→v2→v3→v4)

| Milestone | Status | Ringkasan / File Utama | Verifikasi |
|---|---|---|---|
| P3B-0 | DONE | Audit repo & baseline Tahap 3A | Baseline terverifikasi; 3 error lint & 13 tes gagal pada kondisi awal sudah diselesaikan |
| P3B-1 | DONE | Kecepatan otomatis (`signaling/speedLimits.ts`), konstanta di `balance.ts` (120/110/100/80/60, peron 40, siding 30, `RUNNING_HAND='right'`, blok 350 m) | `tests/engine/speed-limits.test.ts` 10/10 lulus |
| P3B-2 | DONE | Pembentuk blok & topologi sinyal (`signaling/blocks.ts`): `auto-block-350` wajib `tracks===2` + LAA aktif berdaya; single track → token; double non-LAA → conventional; blok stasiun `through/platform/siding`; sinyal `entry/through/exit/block`; `stationTopologies`; rebuild otomatis saat `networkVersion/stationVersion/electrificationVersion` berubah | `tests/engine/blocks.test.ts` 11/11 lulus |
| P3B-3 | DONE | Aspek sinyal murni & kaskade (`signaling/aspects.ts`): `evaluateSignalAspect`, `computeSignalAspect`, `computeSignalView`; kaskade 3-aspek `B_n=red, B_{n-1}=yellow, B_{n-2}=green` (S_next kuning/hijau → hijau); `S_next` merah → kuning; ujung buffer → kuning; entry cabang bebas; powerOut KRL merah / KAJJ 40 km/j; ctx `propulsion`, `targetRouteId`, `nextBlockOverride` | `tests/engine/aspects.test.ts` 11/11 lulus |
| P3B-4 | DONE | Interlocking, deadlock DFS, token single track (`Q-31`), braking 0,8/0,6 m/s², SPAD darurat, headway ≥180 dtk, `signalDegraded` (0,01/area/bulan, 2–12 jam, Rp50–200 M, 40 km/j, headway 600 dtk, maks 1 kereta/area), `testProbes` (`signaling/{interlocking,tokens,braking,probes,commands,index}.ts`, `events/faults.ts`) | `tests/engine/signaling.test.ts` 11/11 lulus (property 10.000 tick: 0 pelanggaran INV-07/08/09, determinisme penuh) |
| P3B-5 | DONE | `migrate_v3_to_v4` (`save/migrations.ts`), rebuild blok/topologi/seksi saat `deserializeState` (`save/deserialize.ts`), view `signaling` di `snapshot.ts` (blocks, signals+aspect murni, aspects, speedBoards, stationTopologies, singleTrackSections, routes, recentEvents, testProbes, signalDegradedAreas, policies, runningHand), routing 8 command 3B di `src/worker/simHost.ts`, INV-07/08/09 aktif di `save/validate.ts` | `save.test.ts` 18/18 (termasuk rantai v1→v2→v3→v4, rebuild struktur termanipulasi, INV-07/08/09) & `signaling-integration.test.ts` 4/4 lulus |
| P3B-6 | DONE | Gerbang verifikasi akhir: `typecheck` bersih, `lint` bersih, `npm test` 16 file / 208 tes lulus, `npm run build` sukses, preview `http://127.0.0.1:4173/` HTTP 200 (menyajikan bundle baru `assets/index-INuCcK2D.js`) | Semua hijau |

## Catatan Desain Penting
- **Model blok**: `Block.nextFwd`/`nextBwd` = transisi keluar; lane `fwd`/`bwd`/`both`; offset `fwd` dari `fromNodeId`, `bwd` dari `toNodeId`, `both` dari `fromNodeId` (arah -1 = turun offset).
- **Blok segmen**: id `blk-<segmentId>-<lane>-<index>`; auto-350 hanya bila `status==='active' && tracks===2 && LAA aktif powered`; single track → 1 blok lane `both` + sinyal `sig-<blockId>-fwd` & `-bwd`; double non-auto → 1 blok per lane `conventional`.
- **Blok stasiun**: `blk-<stationId>-platform-<lane>` (40 km/j), `blk-<stationId>-through-<lane>` (bila `hasThroughTrack`), `blk-<stationId>-siding-<i>` (30 km/j). Sinyal: `sig-entry-<stationId>-<lane>` (branch platform + through), `sig-exit-<stationId>-<lane>`, `sig-through-<stationId>-<lane>`.
- **Kaskade aspek (murni, tanpa field `aspect` di state)**: sinyal pelindung `B1` merah bila blok terisi/dikunci pihak lain/powerOut KRL/di luar rute target; kuning bila `S_next` merah, blok/B2 berikut terisi, atau B2 tidak ada (ujung buffer); hijau bila `B1` aman dan `S_next` kuning/hijau. Entry: semua cabang terblokir → merah; ada cabang dengan `S_next` bukan merah → hijau; selain itu (exit/through merah / tanpa sinyal keluar) → kuning.
- **Rekonsiliasi pasca-rebuild**: rute/probe yang bloknya hilang → rute `cancelled`, probe `stopped` (id kecil menang bila ganda); rute yatim dibatalkan; token owner dilepas bila pemilik/rute tak lagi mencakup seksi.
- **Deserialize**: urutan `rebuildDerivedConnectivity` → `rebuildLaaPower` → `rebuildSignalingStructure` → `validateState`. Struktur blok/sinyal/topologi/seksi selalu dibangun ulang dari jaringan + LAA; nomor `signaling.version` dipertahankan bila versi turunan sudah segar agar round-trip identik.
- **Tipe command**: `Phase3BCommandPayload = DistributiveOmit<Phase3BCommand,'cmdId'>` (Omit biasa atas union menyusutkan field payload — jangan dipakai).
- **Tes signaling**: helper `buildLine` memasang gardu aktif di tiap node agar LAA di seberang celah single-track tetap berdaya (INV-04) dan KRL tidak tertahan `power-out-krl`.

## Next Action (Tidak ada — Tahap 3B selesai)
Tahap berikutnya di luar lingkup 3B: **Tahap 3C** — visualisasi zoom-in stasiun & blok 350 m di MapLibre memakai kontrak `snapshot.signaling` + `speedBoards` + `stationTopologies`; **Tahap 3D** — panel diagram PPKA & tombol Sinyal/Interlocking HUD (saat ini tetap `disabled`).

## Known Issues / Deviations
- `state.faults` tetap `PowerOutFault[]`; area `signalDegraded` disimpan di `state.signaling.signalDegradedAreas` (bukan `faults.signalDegradedByArea`) — migrasi v3→v4 mengisi `[]` sesuai model ini.
- `AUTO_TRACK_TIGHT_RADIUS_MIN_M` (150 m) adalah ambang terdokumentasi; `radiusSpeedLimitKmh` memetakan semua `R < 300 m` ke 60 km/j (tidak ada tier lebih rendah yang didefinisikan), sehingga perilaku `R < 150 m` = 60 km/j.
- Beberapa assertion tes yang ditulis sesi sebelumnya diselaraskan dengan spesifikasi prompt: (a) sinyal blok terakhir tanpa B2 kini kuning (`buffer-ahead`, bukan hijau); (b) kaskade `S_next` kuning → hijau (sebelumnya keliru kuning); (c) prefer-bwd: rute kereta yang kalah tetap boleh aktif sebagian sampai sebelum seksi single track (bukan wajib `pending`) selama reservasi berhenti sebelum seksi token.
