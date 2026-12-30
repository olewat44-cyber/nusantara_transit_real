# Progres Perbaikan Bug Tahap 2 — Nusantara Transit

Last updated: 2026-12-21
Ruang lingkup: perbaikan Bug 1–4 + bug UI Tahap 2. **Tahap 3 ditahan** (tidak ada LAA, gardu, blok sinyal, PPKA, atau naik `schemaVersion` ke 3).

| Item | Status | Ringkasan |
| --- | --- | --- |
| F2-0 | DONE | Audit kode aktual & akar masalah Bug 1–4 + bug UI |
| F2-1 | DONE | Builder rantai rel multi-titik (waypoint P1..Pn, undo, batal, setujui, auto-split > 5 km) |
| F2-2 | DONE | Fillet busur lingkaran (R target 500 m, min 150 m, tangen ≤ 40% kaki) di pratinjau & geometri segment |
| F2-3 | DONE | Snap piksel 21 px ke stasiun/depo/node graf + prioritas klik alat rel + konektivitas depo |
| F2-4 | DONE | Garis lurus murni 2 titik + antialias WebGL + line-cap/join round + pixelRatio ≥ 1 |
| F2-5 | DONE | Tooltip terjepit, format rupiah, judul panel kanan, badge footer ringkas, toggle LAA disabled |
| F2-6 | DONE | Tes baru `tests/engine/phase2-fix.test.ts` (9 tes) + seluruh gerbang hijau |
| F2-7 | DONE | Bug konfirmasi/penyimpanan draft rel: simHost rute `buildTrackChain`, bar aksi mengambang + sticky, double-click zoom dimatikan saat alat Rel, draft tidak dihapus diam-diam, eksekusi saat paused, tes baru |
| F2-8 | DONE | Batas panjang rel maksimal 5.000 m → 20.000 m: `TRACK_MAX_LENGTH_M`, validasi/auto-split/UI, tes baru |
| F2-9 | DONE | Progress bar konstruksi di peta: snapshot `constructionProgress`, anchor midpoint kurva, format durasi, render HTML overlay di mapController |
| F2-10 | DONE | Kemiringan palsu Jakarta diperbaiki: lookup elevasi bilinear, terrain placeholder dihaluskan, gradien ujung-ke-ujung untuk non-at-grade, mode auto memakai embankment, bar konfirmasi & kapsul progress diperbaiki |
| F2-11 | DONE | Lag preview diperbaiki (hover terisolasi, terrain lookup O(1) grid, popover konfirmasi di titik terakhir, auto-submit dblclick dimatikan, garis constructing lebih jelas) |
| F2-12 | DONE | Popover konfirmasi selalu muncul di titik terakhir: CSS position/z-index/pointer-events ditambahkan, anchor dihitung langsung saat waypoint ke-2 ditambahkan, hoverPoint dibersihkan saat kursor keluar (mouseleave/pointerleave/blur), teks bantuan disinkronkan, fallback tombol sticky di ConstructionMenu |
| F2-13 | DONE | PRICE_MISMATCH saat Setujui Bangun diperbaiki: sinkronisasi regionData Worker (loadState membawa regionData, sync pada loadRegion), pesan error menyertakan expected→actual, pratinjau cache diperbarui otomatis saat mismatch; sticky bar ConstructionMenu jadi footer flex (latar putih solid) + tombol utama penuh lalu Undo/Batal sejajar; toast deduplikasi (maks 3, counter ×N, auto-dismiss 4,5 dtk) |

Notes / Deferred (Tahap 3):
- Dengan `maxSegmentLength = 20 km`, di Tahap 3 (SYS-04) gardu traksi ber-radius 12 km perlu dapat memecah/memasang gardu di sepanjang segmen > 12 km agar tidak ada bagian tengah segmen yang tak terjangkau BFS dari node ujung.

## F2-0 — Audit & Akar Masalah

1. **Bug 1 (titik ke-3 menggeser titik ke-2).** `App.tsx` hanya menyimpan `trackStart` dan `trackEnd`; klik rel kedua menetapkan `trackEnd`, klik ketiga menimpa `trackEnd` lagi sehingga ujung segmen mengikuti kursor. Tidak ada daftar waypoint, undo, maupun batch submit. Engine hanya mengenal `buildTrack` satu segmen (maks 5 km) sehingga koridor > 5 km terblokir `TOO_LONG`.
2. **Bug 2 (belokan patah).** `geometry.ts` hanya punya rumus radius (`curveRadiusForBend`) tanpa pembangkit busur; `TrackPlanPreview`/`Segment`/`TrackProjectPayload` tidak menyimpan polyline; `networkLayers.ts` menggambar semua segmen sebagai garis 2 titik `[from, to]`. `applyTrackCompletion` tidak menghitung lengkungan pada node bersama.
3. **Bug 3 (tidak bisa tersambung ke stasiun/depo).** Engine sebenarnya sudah membuat node stasiun & depo sejak `buildStation`/`buildDepot` (`constructing` maupun `active`) dan `isStationConnectedToDepot` bekerja; masalah nyata ada di lapisan UI: klik/hover rel dikirim dengan koordinat mentah tanpa snap piksel, sehingga pada zoom 9–12 klik pada ikon (32 px) jatuh puluhan–ratusan meter dari node → gagal snap 120 m, memicu `CROSSES_STATION`/`DANGLING_END`, dan pick jaringan tidak diprioritaskan untuk snap. Tidak ada status "terhubung ke stasiun" untuk depo di panel konteks.
4. **Bug 4 (garis patah-patah/bergerigi).** (a) Ujung bebas selalu di-snap ke kelipatan 5° (`snapEndpointToAngleStep`) sehingga tarikan lurus bisa membengkok; (b) MapLibre dibuat tanpa `antialias`, `pixelRatio` dari `DPR_LIMITS` bisa < 1 pada kualitas Rendah bila DPR perangkat kecil; (c) layer garis tanpa antialias halus.
5. **Bug UI.** Tooltip pratinjau memakai `left/top = kursor + 18` tanpa penjepitan terhadap panel kanan (262 px) & bawah; biaya memakai `toLocaleString` mentah; panel konteks (kartu kedua) berjudul sama "Konteks Peta"; footer atribusi menggabungkan badge placeholder + teks sumber placeholder + daftar referensi panjang (tumpang tindih/berulang); toggle "Terlistriki (LAA)" aktif padahal belum berfungsi di Tahap 2.

## Perubahan Teknis

### Engine (murni, tanpa DOM/acak/waktu)
- `src/engine/balance.ts`: konstanta `TRACK_DEFAULT_FILLET_RADIUS_M = 500`, `TRACK_FILLET_MAX_TANGENT_RATIO = 0.4`, `TRACK_FILLET_MIN_DEFLECTION_DEG = 1`, `TRACK_FILLET_ARC_STEP_DEG = 5`.
- `src/engine/types.ts`: field opsional kompatibel-mundur pada `Segment` (`geometry?`, `curveRadiusM?`) dan `TrackProjectPayload` (`geometry?`, `curveRadiusM?`); `TrackPlanPreview.geometry`; tipe baru `TrackChainRequest`, `TrackChainResolvedNode`, `TrackChainSegmentPlan`, `TrackChainPlan`. **`schemaVersion` tetap 2.**
- `src/engine/network/geometry.ts`: `computeCornerFillet` (busur lingkaran singgung, tangen ≤ 40% kaki, target R 500, sampel tiap ~5°, simetris genap), `buildFilletedChain`, `splitLongLegs`, `polylineLength`, `computeSegmentFilletGeometry`, `recomputeFilletGeometry`. Segmen lurus = tepat 2 titik; belokan membagi busur di titik tengah sehingga dua segmen bersambung mulus.
- `src/engine/network/validation.ts`: `snapAngle` opsional (default true agar perilaku lama tetap); panjang, medan, kemiringan, `CROSSES_STATION`, radius & batas kecepatan dihitung dari geometri ber-curve (R ≥ 500 → 120, 300–499 → 100, 150–299 → 60, < 150 → `CURVE_TOO_TIGHT`); helper sampling polyline & `findBendNeighbor`.
- `src/engine/network/chain.ts` (baru): `validateTrackChain` (resolusi node/snap segmen per waypoint, auto-split > 5 km, fillet, validasi per segmen, total biaya/waktu, `expectedCost` ≤ Rp1), `materializeTrackChainPayloads` (node/split/wesel/payload deterministik), `previewTrackChainPlan`.
- `src/engine/network/index.ts`: ekspor `chain`, `previewTrackChain`, payload membawa `geometry`/`curveRadiusM`; `applyTrackCompletion` menyimpan geometri lalu menghitung ulang fillet seluruh segmen hidup.
- `src/engine/construction.ts`: `handleBuildTrackChain` (satu command membuat seluruh proyek segmen rantai); `demolishTrack` menghitung ulang fillet setelah segmen dihapus.
- `src/engine/commands.ts`, `src/engine/engine.ts`: command `buildTrackChain` di daftar Phase 2.
- `src/engine/snapshot.ts`: `derived.depotConnectedToStation`.

### UI / Render / App
- `src/store/useGameStore.ts`: `trackWaypoints`, `trackHover`, `trackChainPlan`, `trackAutoSplit` (default ON), `trackAngleSnap` (default OFF), `trackSnapHint` + aksi `addTrackWaypoint` (dedupe < 1 m), `undoTrackWaypoint`, `clearTrackDraft`, dll.
- `src/app/GameController.ts`: `previewTrackChain`, `buildTrackChain`, `snapTrackCoord`.
- `src/render/map/mapController.ts`: `canvasContextAttributes: { antialias: true }`, `pixelRatio = max(1, dpr)`, snap piksel 21 px ke stasiun/depo/node (`snapAtPoint` + `MapSnapInfo`), callback mousemove/dblclick/contextmenu, label jarak/radius dari pratinjau rantai.
- `src/render/map/networkLayers.ts`: segmen digambar dari `seg.geometry` (polyline ber-curve), `chainPreview` menggambar seluruh segmen rantai + titik waypoint, `nodes` untuk snap.
- `src/app/App.tsx`: klik rel = tambah waypoint (tidak pernah menggeser titik lama), hover = pratinjau (throttle 40 ms, snap piksel, opsional kunci sudut 5°), Enter/klik ganda = setujui, Backspace/klik kanan/Ctrl+Z = hapus titik terakhir, Esc = batalkan draft; tooltip terjepit di area aman + `formatRupiah` + info auto-split/radius/target snap; `nodes` & `chainPreview` ke peta.
- `src/ui/screens/ConstructionMenu.tsx`: kontrol waypoint (Hapus Titik Terakhir / Batalkan Draft / Setujui Bangun), toggle Auto-pecah > 5 km & Kunci sudut 5°, toggle LAA `disabled` berlabel "(Tersedia di Tahap 3)", ringkasan rantai dari `TrackChainPlan`.
- `src/ui/screens/ContextPanel.tsx`: judul kartu kedua → "Ringkasan & Amplop Anggaran"; status "Terhubung ke stasiun" untuk depo.
- `src/ui/screens/MapHud.tsx`: footer placeholder diringkas menjadi satu badge; `src/ui/strings.id.ts`: string baru; `src/app/app.css`: lebar tooltip.

## F2-6 — Verifikasi (setelah seluruh edit terakhir)

- `npm run typecheck`: EXIT 0 (0 error).
- `npm run lint`: EXIT 0 (0 error, 0 warning).
- `npm test`: EXIT 0 — 101 lulus / 8 file (sebelumnya 92 lulus / 7 file; +9 tes di `tests/engine/phase2-fix.test.ts`: chain P1→P4, auto-split 21.122 m → 5 segmen, fillet 90° R≈500 m + roundtrip save/load, `CURVE_TOO_TIGHT`, belokan terhadap segmen lama, koneksi stasiun/depo saat constructing & active, platform penuh, garis lurus 2 titik, proyek instant).
- `npm run build`: EXIT 0 — `dist/` (index 1.427,53 kB, worker `sim.worker-CO4-VnJO.js` 71,09 kB, `maplibre-gl-worker-twojjfEQ.mjs` 506,60 kB).
- Preview `http://127.0.0.1:4173/`: HTTP 200 untuk `/`, `/data/indonesia-base.geojson`, `/assets/index-CsK0a5kl.js`, `/assets/sim.worker-CO4-VnJO.js`, `/assets/maplibre-gl-worker-twojjfEQ.mjs`.
- Verifikasi visual di browser belum dilakukan oleh agen (hanya build/test/HTTP).

## Catatan / Deviasi
- `schemaVersion` tetap **2**; field `geometry`/`curveRadiusM` opsional pada `Segment` & payload (save lama tanpa field ini tetap valid, dibaca sebagai garis lurus `[from, to]`).
- `buildTrack` satu segmen tetap menolak > 5.000 m (`TOO_LONG`); auto-split hanya berlaku di `buildTrackChain` (builder UI).
- Aturan lama yang menolak R 150–299 m pada sambungan non-buntu dihapus agar sesuai spesifikasi perbaikan (R ≥ 150 m → 60 km/jam).
- Sudut yang terlalu tajam pada node hasil pemecahan segmen (radius < 150 m) dibiarkan lurus saat recompute agar invarian `INV-02` tetap terpenuhi.
- UI belum diverifikasi visual di browser oleh agen; verifikasi dilakukan lewat typecheck/lint/test/build + HTTP preview.
