# PROGRESS TAHAP 4B1-FIX (PISAH GERBONG, PENOMORAN & FIX 3D)
Last updated: selesai
SchemaVersion: 6

| Milestone | Status | Ringkasan / File Utama | Verifikasi |
|---|---|---|---|
| BF-0 | DONE | Audit: `maplibre-gl@6.23.0`, `three@0.180.0`; akar bug 3D = winding terbalik karena proyeksi mercator MapLibre membalik sumbu Y (det < 0) → `FrontSide` menampilkan dinding dalam; ditambah pita jendela/aksen 0,05 m yang koplanar dengan dinding bodi (z-fighting); state GL & depth buffer tidak dibersihkan. Kartu info memakai `position:absolute right/bottom` → menimpa panel anggaran. | baseline `typecheck`/`lint`/`test` hijau |
| BF-1 | DONE | `balance.ts` (kategori `coach`, `K3_COACH`/`K1_COACH`, `COACH_UNITS_PER_DEPOT_SLOT=8`, `SAVE_SCHEMA_VERSION=6`, batch tahun & awalan nomor), `types.ts` (`fleetNumber`,`buildYear`,`coupledCoachIds`,`nextSerialByKey`), `fleet/index.ts` (`depotSlotUsage`/`computeDepotUsedSlots`, beli lokomotif 0 gerbong, batch gerbong, `coupleCoaches`/`decoupleCoaches`, proteksi jual/pindah depo), `fleet/traits.ts`, `commands.ts`, `engine.ts`, `simHost.ts`, `fleet/catalog.ts`, `save/migrations.ts` (`migration5to6`), `save/validate.ts` (INV-05 baru), `snapshot.ts` | `tests/engine/fleet*.test.ts` hijau |
| BF-2 | DONE | `src/ui/screens/FleetPanel.tsx` (4 kategori beli + qty batch gerbong; kartu lokomotif `Rangkaian X / max` + `+ Rangkai Gerbong` + `Lepas`/`Lepas Semua`; kartu gerbong status lepas/terangkai), `trainGeometry.ts` (`buildDepotParkedConsists` mengelompokkan gerbong lepas 8/jalur), `trainVisualCatalog.ts` (K3/K1 + mode `coach_only`), `mapController.ts` (data armada baru) | `typecheck` + `lint` bersih; tes 4B1 hijau |
| BF-3 | DONE | `src/engine/fleet/numbering.ts` — `{JENIS} {YY} {SERI}` (CC 201 77 01, K3 0 26 01, JR 205 14 01, CLI 125 26 01, KRD NR 26 01, KUJR 26 01, KRW 26 01), counter monoton `nextSerialByKey`, dipakai di FleetPanel, depot, label peta & kartu info | tes penomoran hijau |
| BF-4 | DONE | `train3dModels.ts` — `flipWinding()` pada geometri bersama (normal tak diubah), seluruh detail menonjol ≥0,09 m / ditanam (0 bidang koplanar), susunan vertikal tegas (bogie 0,05–0,85 → bodi 1,0–h → atap > h); `train3dLayer.ts` — `resetState` + DEPTH_TEST/LEQUAL/depthMask/CULL_FACE/BACK/no-BLEND + `clearDepth()` + `gl.frontFace(CCW)` setelah render | tes anti-koplanar & winding hijau |
| BF-5 | DONE | Kartu info kereta pindah ke slot kolom kanan `MapHud.trainInfoCard` (menggantikan panel konteks, tanpa `absolute`), isi: nomor sarana + arti kode, model, kategori, jumlah unit, sumber, `Fokus Kamera`, `Buka Panel Armada`, `Tutup`; `tests/engine/fleet-phase4b1-fix.test.ts` (7 tes) | 7/7 lulus |
| BF-6 | DONE | Gerbang akhir | `typecheck` 0 · `lint` 0 · `test` 43 berkas / 413 lulus · `build` exit 0 |

## Next Action (Untuk Agent Penerus)
Tahap 4B1-FIX SELESAI. JANGAN mulai 4B2 (kereta jalan otomatis) tanpa persetujuan eksplisit pengguna.

## Known Issues / Deviations
- Aturan bisnis baru (sesuai permintaan): lokomotif diesel dibeli TANPA gerbong; gerbong adalah unit `coach` terpisah yang dirangkai (`coupleCoaches`) / dilepas (`decoupleCoaches`).
- `setDieselCoaches` (command lama) dipertahankan sebagai pengatur jumlah gerbong TERANGKAI memakai gerbong milik pemain di depo yang sama (tanpa biaya).
- Slot depo: 1 unit non-gerbong = 1 slot; gerbong terangkai = 0 slot; gerbong lepas dikelompokkan `ceil(n/8)` slot.
- Nomor seri: batch tahun kanonik (indeks 0 dari `FLEET_BUILD_YEAR_BATCHES`) dipakai untuk model klasik agar nomor urut per tahun tetap berurutan; kode tahun ≥ 50 dibaca abad ke-20.
- Screenshot browser otomatis tidak tersedia di lingkungan ini → verifikasi visual 3D dilakukan manual oleh pengguna.
