import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { MAX_DEPOT_TRACKS, MIN_DEPOT_TRACKS, depotUpgradeDays, depotUpgradePrice } from '../../src/engine/balance';
import {
  DEPOT_PICK_TOLERANCE_PX,
  DETAIL_DEPOT_PICK_LAYERS,
  pickDepotFromDetail,
  pickNetworkEntityWithDepot,
} from '../../src/render/picking';
import {
  depotInspectorQuickDeltas,
  depotInspectorTargetOptions,
  depotInspectorUpgradeEstimateCost,
} from '../../src/ui/screens/DepotInspectorPanel';

describe('FX-2 — picking depo (ikon, node, jalur simpan hijau)', () => {
  it('toleransi klik depo ≥ 12 px dan layer detail depo terdaftar', () => {
    expect(DEPOT_PICK_TOLERANCE_PX).toBeGreaterThanOrEqual(12);
    expect(DETAIL_DEPOT_PICK_LAYERS).toContain('nt-sigdetail-station-rail');
    expect(DETAIL_DEPOT_PICK_LAYERS).toContain('nt-sigdetail-station-casing');
  });

  it('ikon/node depo menang atas segmen di sekitarnya; station tetap prioritas', () => {
    const pick = pickNetworkEntityWithDepot(
      [
        { layer: { id: 'nt-depots' }, properties: { id: 'dp-7' } },
        { layer: { id: 'nt-segments' }, properties: { id: 'seg-1' } },
      ],
      [{ layer: { id: 'nt-segments' }, properties: { id: 'seg-1' } }],
      [],
    );
    expect(pick).toEqual({ kind: 'depot', id: 'dp-7' });

    const withStation = pickNetworkEntityWithDepot(
      [
        { layer: { id: 'nt-depots' }, properties: { id: 'dp-7' } },
        { layer: { id: 'nt-stations' }, properties: { id: 'st-1' } },
      ],
      [],
      [],
    );
    expect(withStation).toEqual({ kind: 'station', id: 'st-1' });
  });

  it('geometri detail depo (jalur simpan hijau/leher/buffer/wesel) me-resolve ke { kind: depot }', () => {
    const detailFeatures = [
      { layer: { id: 'nt-sigdetail-corridor-rail' }, properties: { id: 'x', kind: 'corridor-rail' } },
      { layer: { id: 'nt-sigdetail-station-rail' }, properties: { depotId: 'dp-9', kind: 'depot-track' } },
    ];
    expect(pickDepotFromDetail(detailFeatures)).toEqual({ kind: 'depot', id: 'dp-9' });
    expect(
      pickNetworkEntityWithDepot(
        [],
        [{ layer: { id: 'nt-segments' }, properties: { id: 'seg-2' } }],
        detailFeatures,
      ),
    ).toEqual({ kind: 'depot', id: 'dp-9' });
    // Tanpa depotId → jatuh kembali ke segmen.
    expect(
      pickNetworkEntityWithDepot(
        [],
        [{ layer: { id: 'nt-segments' }, properties: { id: 'seg-2' } }],
        [{ layer: { id: 'nt-sigdetail-station-rail' }, properties: { depotId: 42 } }],
      ),
    ).toEqual({ kind: 'segment', id: 'seg-2' });
    expect(pickDepotFromDetail([])).toBeNull();
  });
});

describe('FX-2 — helper estimasi Panel Info Depo (PRICE_MISMATCH 0)', () => {
  it('estimasi biaya & waktu = kalkulator balance.ts untuk semua target', () => {
    for (const target of [7, 12, 28]) {
      const est = depotInspectorUpgradeEstimateCost(6, target, 'Normal');
      expect(est.delta).toBe(target - 6);
      expect(est.cost).toBe(depotUpgradePrice(target - 6, 'Normal'));
      expect(est.days).toBe(depotUpgradeDays(target - 6));
    }
    const from12 = depotInspectorUpgradeEstimateCost(12, 28, 'Hard');
    expect(from12.delta).toBe(16);
    expect(from12.cost).toBe(depotUpgradePrice(16, 'Hard'));
    // Target di luar batas dijepit 6..28.
    const clamped = depotInspectorUpgradeEstimateCost(6, 99, 'Normal');
    expect(clamped.delta).toBe(MAX_DEPOT_TRACKS - MIN_DEPOT_TRACKS);
  });

  it('pilihan cepat +2/+4/+6 & opsi target current+1..28', () => {
    expect(depotInspectorQuickDeltas(6)).toEqual([2, 4, 6]);
    expect(depotInspectorQuickDeltas(20)).toEqual([2, 4, 6]);
    expect(depotInspectorQuickDeltas(24)).toEqual([2, 4]);
    expect(depotInspectorQuickDeltas(27)).toEqual([]);
    expect(depotInspectorQuickDeltas(28)).toEqual([]);

    const options = depotInspectorTargetOptions(6);
    expect(options[0]).toBe(7);
    expect(options[options.length - 1]).toBe(28);
    expect(options).toHaveLength(22);
    expect(depotInspectorTargetOptions(28)).toEqual([]);
  });
});

describe('FX-3 — struktur CSS scroll FleetPanel & isolasi wheel panel', () => {
  const css = readFileSync('src/app/app.css', 'utf8');
  const fleetSrc = readFileSync('src/ui/screens/FleetPanel.tsx', 'utf8');

  it('body tab FleetPanel punya flex:1, min-height:0, overflow-y:auto, overscroll-behavior:contain', () => {
    const bodyRule = /\.nt-fleet-panel__body\s*\{([^}]*)\}/.exec(css)?.[1] ?? '';
    expect(bodyRule).toMatch(/flex:\s*1/);
    expect(bodyRule).toMatch(/min-height:\s*0/);
    expect(bodyRule).toMatch(/overflow-y:\s*auto/);
    expect(bodyRule).toMatch(/overflow-x:\s*hidden/);
    expect(bodyRule).toMatch(/overscroll-behavior:\s*contain/);
    // Padding bawah ekstra agar kartu terakhir tidak terpotong.
    expect(bodyRule).toMatch(/padding:[^;]*22px/);
  });

  it('panel FleetPanel dibatasi tinggi viewport, header/tab flex-shrink:0, dan scrollbar tidak disembunyikan', () => {
    const panelRule = /\.nt-fleet-panel\s*\{([^}]*)\}/.exec(css)?.[1] ?? '';
    expect(panelRule).toMatch(/max-height:\s*min\(85vh, calc\(100dvh - 104px\)\)/);
    expect(panelRule).toMatch(/display:\s*flex/);
    expect(panelRule).toMatch(/flex-direction:\s*column/);
    expect(panelRule).toMatch(/overflow:\s*hidden/);
    expect(panelRule).toMatch(/min-height:\s*0/);
    const shrinkRule = /\.nt-fleet-panel > \.nt-side-panel__header,\s*\.nt-fleet-panel > \.nt-fleet-summary,\s*\.nt-fleet-panel > \.nt-choice-row--tabs\s*\{([^}]*)\}/.exec(
      css,
    )?.[1];
    expect(shrinkRule).toMatch(/flex-shrink:\s*0/);
    expect(css).not.toMatch(/scrollbar-width:\s*none/);
  });

  it('wheel/touchmove diisolasi (stopPropagation tanpa preventDefault) pada panel overlay', () => {
    expect(fleetSrc).toContain('onWheel={(event) => event.stopPropagation()}');
    expect(fleetSrc).toContain('onTouchMove={(event) => event.stopPropagation()}');
    expect(fleetSrc).not.toMatch(/onWheel=\{\(event\) => \{\s*event\.preventDefault/);
    for (const file of [
      'src/ui/screens/TrackInspectorPanel.tsx',
      'src/ui/screens/DepotInspectorPanel.tsx',
      'src/ui/screens/PpkaPanel.tsx',
      'src/ui/screens/ConstructionMenu.tsx',
    ]) {
      const src = readFileSync(file, 'utf8');
      expect(src).toContain('onWheel={(event) => event.stopPropagation()}');
      expect(src).toContain('onTouchMove={(event) => event.stopPropagation()}');
    }
  });

  it('DepotInspectorPanel punya area body scroll internal yang terpisah dari header', () => {
    const bodyRule = /\.nt-depot-inspector__body\s*\{([^}]*)\}/.exec(css)?.[1] ?? '';
    expect(bodyRule).toMatch(/flex:\s*1/);
    expect(bodyRule).toMatch(/min-height:\s*0/);
    expect(bodyRule).toMatch(/overflow-y:\s*auto/);
    expect(bodyRule).toMatch(/overscroll-behavior:\s*contain/);
  });
});
