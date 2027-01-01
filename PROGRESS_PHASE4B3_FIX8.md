# PROGRESS TAHAP 4B3-FIX8 (urutan "rel dulu → stasiun", cabang lurus/belok ganda, split stasiun & upgrade jalur)

Baseline: Phase 4B3-FIX7 / commit 1b60ea2
SchemaVersion: **9** (tidak berubah)
Signaling graphVersion: **3**
Branch: main

| Milestone | Status | Ringkasan / File Utama | Verifikasi |
|---|---|---|---|
| F8-0 | DONE | Startup git, `.gitignore` utuh (`node_modules/`, `dist/`, `.env*` diabaikan; `package-lock.json` teracak), audit `file:line` 5 poin | `git status`/`git log`, audit kode |
| F8-1 | DONE | `src/engine/network/geometry.ts`: ujung logis segmen (`from`/`to`) mengikuti titik ujung geometri ber-fillet (menghapus stub lurus antara node sudut dan awal busur), `alignFilletEndpoints` + `projectPointOnSegmentPolyline`; `src/engine/network/index.ts` & `construction.ts`: pemanggilan penyelarasan setelah `recomputeFilletGeometry` | `phase4b3-fix8.test.ts` (2 segmen, sambungan geometri identik < 0,05 m, C¹, 0 wesel palsu) |
| F8-2 | DONE | `src/engine/construction.ts`: penempatan stasiun/depo di atas rel eksisting otomatis memotong segmen (`autoSegmentForStation`, margin ≥ 350 m dari ujung, proyeksi polyline) meski UI tidak mengirim `splitSegmentId`; `src/engine/save/deserialize.ts`: self-heal `repairUnsplitStations` (schema tetap 9) | `phase4b3-fix8.test.ts` (segmen lama terpecah atomik, node stasiun jadi ujung 2 segmen, save lama pulih) |
| F8-3 | DONE | `findCorridorFromSegment` berhenti di node stasiun/depo/simpang (diverifikasi di skenario); upgrade in-place `tracks` 1→2 tanpa segmen paralel; tidak ada id yatim | `phase4b3-fix8.test.ts` (hanya segmen antara Stasiun 1–2 menjadi tracks=2, jumlah segmen tetap, unik) |
| F8-4 | DONE | `src/engine/services/pathfinding.ts`: bobot tie-breaker ringan (jalur tunggal ×1,01) sehingga jalur ganda sebanding dipilih; `src/render/map/stationDetailGeometry.ts`: transisi `tracks 2 ↔ 1` di node pasif memakai offset variabel + densifikasi sampel (wesel Y menyatu ke sumbu, tanpa lompatan lateral/kink) | `phase4b3-fix8.test.ts` (rute memilih segmen ganda; ujung lajur ganda menyatu ke node single < 1,5 m) |
| F8-5 | DONE | Verifikasi ulang siklus sinyal & blok FIX7 pada topologi hasil skenario pengguna (rel → belokan → stasiun split → upgrade → LAA/gardu) | `phase4b3-fix8.test.ts` + seluruh suite `phase4b3-fix7.test.ts` tetap hijau |
| F8-6 | DONE | Tes regresi baru + gerbang penuh | `npm ci --dry-run` exit 0; `typecheck` 0 error; `lint` 0 error/0 warning; `npm test` 63 file / 519 tes lulus; `build` exit 0 |
| F8-7 | DONE | Commit bertahap + push ke `origin/main` | lihat bagian Git |

## Akar Masalah (audit file:line)

1. **Stub/garis lurus + belok terlihat dobel di node sambungan (`degree === 2`)**
   - `src/engine/network/geometry.ts` `recomputeFilletGeometry` menghitung geometri ber-fillet tetapi **tidak** memperbarui `segment.from`/`segment.to`; metadata segmen tetap di sudut tajam node (puluhan meter dari ujung busur). Pemakai yang memakai `from`/`to` (snapping chord, bridge, penyambung) menggambar garis lurus pendek dari ujung kurva ke node sudut → tampak "stub lurus menggantung" di samping busur belok.
   - `findSegmentSnap` memproyeksikan ke tali busur `from→to` alih-alih polyline (sekarang ditambahkan `projectPointOnSegmentPolyline` untuk kebutuhan split/potong atomik tanpa mengubah perilaku validasi lama).
   - Perbaikan: ujung logis segmen mengikuti geometri (`from = geometry[0]`, `to = geometry[last]`), `alignFilletEndpoints` dipanggil setelah recompute di `network/index.ts` & `construction.ts`.

2. **Stasiun di atas rel tidak memotong segmen (`rel dulu → stasiun`)**
   - `src/engine/construction.ts` `handleBuildStation` hanya memecah segmen bila pemanggil mengirim `splitSegmentId` + `alongM` (hanya saat snap piksel peta kena segmen). Bila snap meleset / command dipanggil tanpa field itu, stasiun diletakkan di badan segmen tanpa split → segmen utuh tetap melintasi stasiun dan node stasiun jadi yatim.
   - Perbaikan: deteksi otomatis segmen aktif di bawah koordinat (`autoSegmentForStation`, proyeksi polyline, margin 350 m) lalu `applySegmentSplit` atomik dengan `nodeKind: 'station'`. Depo mendapat perlakuan sama. Save lama dipulihkan saat load via `repairUnsplitStations` (schema tetap 9).

3. **Seleksi upgrade melompati stasiun sampai depo**
   - Karena Poin 2 (segmen belum terpotong di node stasiun), `findCorridorFromSegment` menelusuri seluruh lintasan sampai ujung koridor (depo/belokan). Setelah split atomik, node stasiun menjadi jangkar (`isInlineGarduNode` false) sehingga koridor hanya berisi segmen di antara dua stasiun.
   - Eksekusi upgrade sudah in-place (`completeProject` → `seg.tracks = 2`) sehingga tidak menambah segmen paralel.

4. **`KA 101` memilih jalur tunggal & kink di transisi `2 ↔ 1`**
   - `src/engine/services/pathfinding.ts`: bobot murni panjang; pada dua lintasan sebanding tidak ada preferensi kapasitas. Ditambahkan faktor 1,01 pada `tracks === 1` (tie-breaker ringan).
   - `src/render/map/stationDetailGeometry.ts`: koridor `tracks === 2` digambar offset penuh ±24 m sampai node, sementara tetangga `tracks === 1` di sumbu → ujung menggantung 24 m & jalur kereta melompat diagonal. Ditambahkan `offsetPolylineVariableM` + densifikasi titik transisi sehingga kedua lajur menyatu ke sumbu node (wesel Y) pada node pasif (bukan stasiun/depo).

## Bukti Tes / Angka
- Skenario reproduksi: Depo → 3 km lurus single → belokan 45° 1,5 km → Stasiun 1 & 2 otomatis split (jumlah segmen aktif 2 → 4) → upgrade koridor tengah: tepat 1 segmen `tracks=2`, 0 segmen paralel kembar, 0 id blok/sinyal yatim.
- Pathfinding: pada dua segmen paralel (single 3.000 m vs double 3.020 m) rute memilih segmen ganda.
- Transisi 2 ↔ 1: ujung lajur ganda menyatu ke titik node tunggal < 1,5 m.

## Gates Terakhir
- `npm ci --dry-run`: exit 0
- `npm run typecheck`: exit 0 (0 error)
- `npm run lint`: exit 0 (0 error, 0 warning)
- `npm test`: 63 file, **519 passed** / 0 failed
- `npm run build`: exit 0 — `dist/assets/index-7doVejIV.js` (1.839,54 kB, gzip 505,68 kB), `dist/assets/sim.worker-Cq3Jnu4H.js` (265,46 kB)
- `SAVE_SCHEMA_VERSION = 9` (tidak berubah)

## Catatan
- Tahap `4B4` TIDAK dimulai; menunggu persetujuan pengguna.
