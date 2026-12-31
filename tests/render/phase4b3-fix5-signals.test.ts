/**
 * tests/render/phase4b3-fix5-signals.test.ts — 4B3-FIX5 poin 3.
 *
 * Sinyal harus saling mempengaruhi HANYA pada lajur & arah yang dilewati:
 *  - lewat `Sinyal masuk` → `Sinyal masuk` merah, sinyal blok searah tepat di belakangnya
 *    kuning, blok lebih jauh hijau.
 *  - `Sinyal keluar` / `Sinyal langsung` TETAP hijau selama kepala belum melewati tiang di
 *    ujung peron (blok setelah peron kosong).
 *  - lajur lawan arah & jalur paralel TIDAK tertulari.
 */

import { describe, expect, it } from 'vitest';
import { computeAllSignalAspects } from '../../src/engine/signaling/aspects';
import { buildFix5Net, fix5Run, withFix5Run } from '../helpers/fix5Net';

const base = buildFix5Net();

function aspectsAt(head: number, coachCount = 4): Record<string, string> {
  const all = computeAllSignalAspects(withFix5Run(base, fix5Run(head, coachCount)));
  const out: Record<string, string> = {};
  for (const [id, detail] of Object.entries(all)) out[id] = detail.aspect;
  return out;
}

describe('4B3-FIX5 — 3. sinyal berantai terarah per-lajur', () => {
  it('berhenti di peron st-b (kepala 1600): masuk merah, keluar/langsung tetap hijau', () => {
    // st-b node ada di arc 1600 (s2 berakhir di 1600).
    const a = aspectsAt(1600);
    expect(a['sig-entry-st-b-fwd']).toBe('red');
    // Sinyal keluar / langsung menjaga blok SETELAH peron → tetap hijau.
    expect(a['sig-through-st-b-fwd']).not.toBe('red');
    expect(a['sig-exit-st-b-fwd']).not.toBe('red');
    // Blok s2 terakhir (blok 3: 1250–1600) terisi → merah; blok sebelumnya kuning.
    expect(a['sig-blk-s2-fwd-3']).toBe('red');
    expect(a['sig-blk-s2-fwd-2']).toBe('yellow');
    expect(a['sig-blk-s2-fwd-1']).toBe('green');
    expect(a['sig-blk-s2-fwd-0']).toBe('green');
  });

  it('baru berangkat 5 m dari peron: keluar/langsung masih hijau, blok keluar-0 merah', () => {
    const a = aspectsAt(1605);
    expect(a['sig-entry-st-b-fwd']).toBe('red');
    expect(a['sig-through-st-b-fwd']).not.toBe('red');
    expect(a['sig-exit-st-b-fwd']).not.toBe('red');
    // Kepala sudah masuk blok pertama segmen keluar → sinyal blok s3-0 merah.
    expect(a['sig-blk-s3-fwd-0']).toBe('red');
  });

  it('kepala melewati tiang keluar (blok setelah peron terisi): keluar/langsung baru merah', () => {
    // s3 mulai di 1600; blok setelah peron = [350,700] → arc 1950.
    const a = aspectsAt(1960);
    expect(a['sig-through-st-b-fwd']).toBe('red');
    expect(a['sig-exit-st-b-fwd']).toBe('red');
    expect(a['sig-blk-s3-fwd-1']).toBe('red');
  });

  it('lajur lawan arah & jalur paralel tidak tertulari', () => {
    for (const head of [1600, 1605, 1960]) {
      const a = aspectsAt(head);
      for (const id of Object.keys(a)) {
        if (!id.includes('-bwd')) continue;
        // Sinyal ujung buffer (stasiun buntu tanpa cabang) selalu merah karena topologi,
        // bukan karena tertulari kereta di lajur fwd.
        if (id.startsWith('sig-entry-st-c') || id.startsWith('sig-exit-st-c')) continue;
        expect(a[id], `head ${head} ${id}`).toBe('green');
      }
    }
  });

  it('tail clearance: sinyal masuk jadi kuning begitu ekor keluar peron', () => {
    // Rangkaian ±120 m. Kepala 1700 → ekor 1580 < 1600 → masih menempati stasiun.
    const a = aspectsAt(1700);
    expect(a['sig-entry-st-b-fwd']).toBe('red');
    expect(a['sig-through-st-b-fwd']).not.toBe('red');
    // Kepala 1960 (blok setelah peron terisi) & ekor 1840 sudah lewat peron:
    // masuk → kuning (keluar merah), blok searah di belakangnya kembali hijau.
    const b = aspectsAt(1960);
    expect(b['sig-entry-st-b-fwd']).toBe('yellow');
    expect(b['sig-blk-s2-fwd-3']).toBe('green');
    expect(b['sig-blk-s2-fwd-2']).toBe('green');
  });
});
