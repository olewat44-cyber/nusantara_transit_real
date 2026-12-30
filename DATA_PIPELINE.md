# DATA_PIPELINE — Nusantara Transit (SYS-02)

Panduan menyiapkan data geografis **nyata** untuk peta Indonesia. Build default Tahap 1 memakai
data **placeholder sintetis** (`dataStatus: 'placeholder-until-build'`); dokumen ini menjelaskan
cara menggantinya dengan data asli.

## 1. Ringkasan alur

```text
Berkas lokal (PBF, GeoTIFF) ──► npm run data:prepare ──► public/data/regions/<id>/
   OSM Geofabrik .osm.pbf          osmosis/osmium + GDAL         base.pmtiles | base.geojson
   GHS-POP R2023A .tif             tippecanoe (opsional)         zones.json
   Copernicus DEM GLO-30 .tif                                    terrain.json
   SRTM .tif (cadangan)                                          meta.json (dataStatus: real)
                                                                 sources.json (10 field wajib)
```

Skrip **tidak pernah** mengunduh dari URL apa pun. Semua sumber dibaca dari berkas lokal yang
Anda sebutkan lewat argumen. URL pada `sources.json` hanya metadata atribusi.

## 2. Alat eksternal yang disarankan

| Alat | Fungsi | Pasang |
| --- | --- | --- |
| `osmium` (osmium-tool) | Ekstrak fitur dari PBF ke GeoJSON | `apt install osmium-tool` / `brew install osmium-tool` / [docs.osmcode.org/osmium](https://docs.osmcode.org/osmium/latest/) |
| GDAL (`gdal_translate`) | Konversi GeoTIFF → ESRI ASCII Grid | `apt install gdal-bin` / `brew install gdal` / [gdal.org](https://gdal.org/) |
| `tippecanoe` (opsional) | GeoJSON → `base.pmtiles` | [github.com/felt/tippecanoe](https://github.com/felt/tippecanoe) |
| Node.js ≥ 24 | Menjalankan `workers-build/*.ts` (type stripping bawaan) | [nodejs.org](https://nodejs.org/) |

Tanpa `tippecanoe`, skrip menulis `base.geojson` dan `meta.baseMap = "base.geojson"`; peta tetap
dimuat oleh `regionLoader.ts` (fallback GeoJSON lokal).

## 3. Ambil berkas sumber (unduh manual, sekali)

1. **OpenStreetMap — Geofabrik Indonesia**
   - Halaman: <https://download.geofabrik.de/asia/indonesia.html>
   - Berkas: `indonesia-latest.osm.pbf` (atau ekstrak per pulau: `java-latest.osm.pbf`).
   - Lisensi: **ODbL 1.0** — wajib atribusi "© Kontributor OpenStreetMap".
2. **GHS-POP R2023A (JRC)**
   - Halaman: <https://human-settlement.emergency.copernicus.eu/ghs_pop2023.php>
   - Pilih epoch **2020**, resolusi 3″ (100 m), sistem Mollweide/Raster; potong ke wilayah Anda dengan GDAL bila perlu.
   - Lisensi: **CC BY 4.0**.
3. **Copernicus DEM GLO-30 Public**
   - Halaman: <https://dataspace.copernicus.eu/explore-data/data-collections/copernicus-contributing-missions/collections-description/COP-DEM>
   - Lisensi: Copernicus DEM GLO-30 Public (atribusi DLR/Airbus/ESA).
4. **Cadangan DEM: SRTM / NASADEM (NASA)**
   - Halaman: <https://www.earthdata.nasa.gov/data/instruments/srtm>
   - Lisensi: **CC0 1.0**.

Simpan semua berkas di folder lokal, misalnya `gis/` (jangan di-commit).

## 4. Siapkan grid zona wilayah

`zones.json` (±500 m, ≤ 1.200 zona untuk R0) dihasilkan oleh generator placeholder dan dipakai
sebagai kerangka grid:

```bash
npm run data:placeholder          # menulis public/data/regions/r0-jakarta/* (bbox, center, grid zona)
```

Untuk wilayah R1–R12 (Tahap 7), salin struktur folder `r0-jakarta` ke folder wilayah baru
(`r1-bandung`, dst. — lihat `REGION_FOLDERS` di `src/engine/balance.ts`) dan sesuaikan `bbox`,
`center`, serta grid pada generator.

## 5. Jalankan pipeline data nyata

```bash
npm run data:prepare -- \
  --region r0-jakarta \
  --osm-pbf gis/java-latest.osm.pbf \
  --ghs-pop gis/GHS_POP_E2020_GLOBE_R2023A_54009_100_V1_0.tif \
  --dem gis/COP30_Hh.tif \
  --dem-fallback gis/SRTMGL1.tif
```

Yang dilakukan skrip:

| Argumen | Proses | Keluaran |
| --- | --- | --- |
| `--osm-pbf` | `osmium export` → klasifikasi 7 layer (`land`, `water`, `green`, `urban`, `roads` + `roadClass`, `admin`, `rail_existing`) → Douglas-Peucker ±25 m → `tippecanoe` (bila ada) | `base.geojson` / `base.pmtiles` |
| `--ghs-pop` | `gdal_translate -of AAIGrid` → sampel pusat zona → populasi + bobot kerja/sekolah/ritel | `zones.json` |
| `--dem` / `--dem-fallback` | `gdal_translate -of AAIGrid` → sampel tiap ±200 m → kelas medan via `TERRAIN_ELEVATION_THRESHOLDS` | `terrain.json` |
| semua | Validasi 10 field lisensi tiap sumber | `sources.json`, `meta.json` (`dataStatus: real`) |

Opsi lain: `--region <folder>`, `--out <folder>`, `--sources <override.json>`, `--help`.

### Validasi lisensi

Setiap sumber wajib memiliki **10 field**: `id, nama, versi, url, lisensi, teksAtribusi, cakupan,
formatAsli, perubahan, tanggalUnduh`. Bila ada yang kosong, skrip **menolak** sumber tersebut
(keluar dengan kode 1) dan tidak menulis `sources.json` setengah jadi. Field dapat ditimpa lewat
`--sources <file.json>` (format: `{ "<id>": { ...10 field... } }`).

## 6. Atribusi wajib (tampil di peta & menu Kredit)

| Sumber | Lisensi | Teks atribusi |
| --- | --- | --- |
| OpenStreetMap (Geofabrik) | ODbL 1.0 | © Kontributor OpenStreetMap, tersedia di bawah lisensi Open Database License (ODbL) 1.0 |
| GHS-POP R2023A (JRC) | CC BY 4.0 | GHS-POP R2023A © European Commission, Joint Research Centre — CC BY 4.0 |
| Copernicus DEM GLO-30 Public | Copernicus DEM | Copernicus DEM GLO-30 Public © DLR e.V. / Airbus, dikelola oleh ESA |
| SRTM (NASA) | CC0 1.0 | SRTM © NASA — CC0 1.0 |

Aplikasi menampilkan sumber secara dinamis dari `sources.json`. Selama `dataStatus` masih
`placeholder-until-build`, UI menampilkan badge **"Data placeholder sintetis"**.

## 7. Target ukuran

| Cakupan | Target |
| --- | --- |
| Seluruh Indonesia (semua wilayah) | ≤ 25 MB |
| Jakarta Raya (R0) | ≤ 5 MB |
| Muat pertama (first paint data) | ≤ 2,5 MB |

Tips: gunakan `tippecanoe -zg --drop-densest-as-needed`, buang layer `local` bila terlalu besar,
dan simpan `base.pmtiles` (lebih kecil daripada GeoJSON).

## 8. Verifikasi setelah build

1. `meta.json` berisi `dataStatus: "real"` dan `baseMap` yang sesuai.
2. `sources.json` berisi seluruh sumber yang dipakai dengan 10 field lengkap.
3. Jalankan `npm run dev`, buka peta: tidak ada request ke tile server publik; badge placeholder
   hilang; atribusi nyata tampil di pojok peta dan menu Kredit.
4. Uji muat: `npm test` (tes `world.test.ts` memvalidasi `zones.json` & `sources.json` R0).
