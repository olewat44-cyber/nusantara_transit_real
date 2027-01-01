/**
 * tests/ui/train-info-card-fix6.test.ts — 4B3-FIX6 poin 5 & penanda arah overlay.
 */

import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { STR, servicePhaseLabel } from '../../src/ui/strings.id';

describe('4B3-FIX6 — 5. kartu info kereta rapi di HP landscape', () => {
  const appSrc = readFileSync('src/app/App.tsx', 'utf8');
  const css = readFileSync('src/app/app.css', 'utf8');
  const overlaySrc = readFileSync('src/render/map/signalingOverlay.ts', 'utf8');

  it('nama kereta hanya tampil sekali di judul (tidak dobel) & tidak ada key mentah', () => {
    expect(appSrc).not.toContain('data-testid="train-info-number"');
    const directLabelUsages = appSrc.match(/\{trainInfo\.label\}/g) ?? [];
    expect(directLabelUsages).toHaveLength(1);
    // Baris arti nomor hanya muncul bila berbeda dari label (tidak menduplikasi "KA 1 Uji Coba").
    expect(appSrc).toContain('fleetNumberDescription(trainInfo.label) !== trainInfo.label');
    expect(appSrc).toContain('servicePhaseLabel(trainInfo.servicePhase)');
    expect(servicePhaseLabel('hauling_out')).toBe(STR.svcPhaseHauling);
    expect(servicePhaseLabel('hauling_out')).not.toContain('_');
    expect(servicePhaseLabel('running')).toBe(STR.svcPhaseRunning);
    expect(servicePhaseLabel('running')).not.toContain('_');
  });

  it('kartu punya area scroll bersih: max-height, overflow-y auto, padding bawah & z-index di atas footer', () => {
    const cardStart = css.indexOf('.nt-train-info-card {');
    expect(cardStart).toBeGreaterThanOrEqual(0);
    const cardBlock = css.slice(cardStart, css.indexOf('}', cardStart) + 1);
    expect(cardBlock).toMatch(/max-height:\s*[^;]+;/);
    expect(cardBlock).toMatch(/overflow-y:\s*auto;/);
    expect(cardBlock).toMatch(/padding-bottom:\s*calc\([^;]*34px\)/);
    const zMatch = /z-index:\s*(\d+)/.exec(cardBlock);
    expect(Number(zMatch?.[1] ?? 0)).toBeGreaterThanOrEqual(25);
    // Footer atribusi ber-z-index 25 → kolom kartu juga di atasnya di HP landscape.
    const rightStart = css.indexOf('.nt-hud-right {');
    const rightBlock = css.slice(rightStart, css.indexOf('}', rightStart) + 1);
    const rightZ = /z-index:\s*(\d+)/.exec(rightBlock);
    expect(Number(rightZ?.[1] ?? 0)).toBeGreaterThanOrEqual(25);
  });

  it('overlay sinyal memberi penanda arah hadap (fwd/bwd) agar lajur lawan tidak terbaca tertukar', () => {
    expect(overlaySrc).toContain("dataset['dir']");
    expect(overlaySrc).toContain("dataset['direction']");
    expect(overlaySrc).toContain('nt-sigmark__dir');
    expect(css).toContain('.nt-sigmark__dir');
  });
});
