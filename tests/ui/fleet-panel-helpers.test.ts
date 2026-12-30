import { describe, expect, it } from 'vitest';
import {
  FLEET_KUJR_MIN_CONDITION,
  fleetMaintenancePrice,
  fleetPurchasePrice,
  fleetUnitSellValue,
} from '../../src/engine/balance';
import type { Command } from '../../src/engine/commands';
import { applyCommand, createNewGame } from '../../src/engine/engine';
import { rebuildBlocks } from '../../src/engine/signaling/blocks';
import { validateState } from '../../src/engine/save/validate';
import type { Coord, FleetUnit, GameState } from '../../src/engine/types';
import {
  fleetCatalogModels,
  fleetCategoryLabel,
  fleetDeliveryText,
  fleetPanelDepotCapacity,
  fleetPanelSlotSummary,
  fleetStatusLabel,
} from '../../src/ui/screens/FleetPanel';

const A: Coord = { lng: 106.8, lat: -6.2 };

function stateWithDepot(slots: number): GameState {
  const base = createNewGame({
    mode: 'Sandbox',
    difficulty: 'Normal',
    company: 'Uji UI Armada',
    seed: 808,
    sandbox: { unlimitedMoney: false, customCash: 1_000_000_000_000_000, instantConstruction: true, trackCostsInfoOnly: false },
  });
  return {
    ...base,
    depots: [
      {
        id: 'dp-1',
        name: 'Depo Uji',
        coord: A,
        kind: slots > 6 ? 'large' : 'small',
        slots,
        status: 'active',
        buildCost: 1,
        builtAtTick: 0,
        constructionProjectId: null,
        upgradingProjectId: null,
        nodeId: 'node-d',
      },
    ],
    nodes: [{ id: 'node-d', coord: A, kind: 'depot', stationId: null, depotId: 'dp-1' }],
  };
}

function unit(id: string, overrides: Partial<FleetUnit> = {}): FleetUnit {
  return {
    id,
    name: id,
    fleetNumber: `CC 201 83 0${id.slice(-1)}`,
    buildYear: 1983,
    modelId: 'CC201',
    category: 'diesel',
    status: 'idle',
    depotId: 'dp-1',
    purchasedAtTick: 0,
    deliveryRemainingTicks: 0,
    deliveryTotalTicks: 0,
    condition: 100,
    ageDays: 0,
    coachCount: 4,
    coupledCoachIds: [],
    formationCars: 0,
    overheatHeat: 0,
    isOverheated: false,
    attachedLocomotiveId: null,
    purchaseCost: 300_000_000_000,
    maintenanceRemainingTicks: 0,
    maintenanceTotalTicks: 0,
    ...overrides,
  };
}

describe('P4A-4 — helper Panel Armada', () => {
  it('katalog 3 kategori: 3 diesel, 2 KRL, 3 penolong (total 8)', () => {
    expect(fleetCatalogModels('diesel').map((m) => m.id)).toEqual(['CC201', 'CC203', 'CC206']);
    expect(fleetCatalogModels('krl').map((m) => m.id)).toEqual(['JR205', 'CLI125']);
    expect(fleetCatalogModels('support').map((m) => m.id)).toEqual(['KRD_NR', 'KUJR', 'KIROW']);
    expect(fleetCategoryLabel('diesel')).toBe('Diesel');
    expect(fleetCategoryLabel('krl')).toBe('KRL Listrik');
    expect(fleetCategoryLabel('support')).toBe('Penolong & Perawatan');
  });

  it('format waktu kirim & label status Bahasa Indonesia', () => {
    // Default tempo 'fast': CLI-125 10 hari → 2,5 hari; JR205 0,5 hari → 3 jam.
    expect(fleetDeliveryText('CLI125', false)).toBe('2,5 hari');
    expect(fleetDeliveryText('JR205', false)).toBe('3 jam');
    // Tempo 'realistic' mempertahankan durasi penuh dokumen.
    expect(fleetDeliveryText('CLI125', false, 'realistic')).toBe('10,0 hari');
    expect(fleetDeliveryText('JR205', false, 'realistic')).toBe('12 jam');
    expect(fleetDeliveryText('CC201', true)).toBe('Instan');
    expect(fleetStatusLabel({ status: 'delivering' })).toBe('Dalam Pengiriman');
    expect(fleetStatusLabel({ status: 'idle' })).toBe('Siap / Menganggur');
    expect(fleetStatusLabel({ status: 'maintenance' })).toBe('Perawatan');
    expect(fleetStatusLabel({ status: 'retired' })).toBe('Pensiun');
  });

  it('ringkasan slot: kapasitas 6..28, unit retired tidak dihitung, delivering tetap memesan slot', () => {
    expect(fleetPanelDepotCapacity(6)).toBe(6);
    expect(fleetPanelDepotCapacity(28)).toBe(28);
    expect(fleetPanelDepotCapacity(2)).toBe(6);
    expect(fleetPanelDepotCapacity(40)).toBe(28);
    const state = stateWithDepot(8);
    const withFleet: GameState = {
      ...state,
      fleet: {
        units: {
          'fl-1': unit('fl-1'),
          'fl-2': unit('fl-2', { status: 'delivering' }),
          'fl-3': unit('fl-3', { status: 'maintenance' }),
          'fl-4': unit('fl-4', { status: 'retired' }),
        },
        usedStockByModel: {},
        nextSerialByKey: {},
        fleetVersion: 1,
      },
    };
    const summary = fleetPanelSlotSummary(withFleet);
    expect(summary.used).toBe(3);
    expect(summary.total).toBe(8);
    expect(summary.usedByDepot['dp-1']).toBe(3);
  });

  it('kalkulator UI = validasi expectedCost engine (PRICE_MISMATCH 0) untuk beli, gerbong, perawatan & jual', () => {
    let state = stateWithDepot(10);
    // Tahap 4B1-FIX: beli CC201 (lokomotif kosong) memakai kalkulator UI.
    const buyCost = fleetPurchasePrice('CC201', 0, 'Normal');
    const bought = applyCommand(state, {
      type: 'buyFleetUnit',
      cmdId: 'ui-buy',
      modelId: 'CC201',
      depotId: 'dp-1',
      expectedCost: buyCost,
    } as Command);
    expect(bought.result).toMatchObject({ ok: true });
    state = bought.state;
    expect(state.cash).toBe(stateWithDepot(10).cash - buyCost);
    const locoId = Object.values(state.fleet.units)[0]!.id;
    expect(state.fleet.units[locoId]?.coupledCoachIds).toEqual([]);

    // Beli 4 gerbong K3 terpisah lewat batch (harga = 4 x harga satuan).
    const coachCost = fleetPurchasePrice('K3_COACH', 0, 'Normal');
    const coachesBought = applyCommand(state, {
      type: 'buyFleetUnit',
      cmdId: 'ui-coach-buy',
      modelId: 'K3_COACH',
      depotId: 'dp-1',
      count: 4,
      expectedCost: coachCost * 4,
    } as Command);
    expect(coachesBought.result).toMatchObject({ ok: true });
    state = coachesBought.state;
    const coachIds = Object.values(state.fleet.units)
      .filter((u) => u.modelId === 'K3_COACH')
      .map((u) => u.id)
      .sort();
    expect(coachIds).toHaveLength(4);

    // Rangkai 4 gerbong ke lokomotif (tanpa biaya tambahan).
    const coupled = applyCommand(state, {
      type: 'coupleCoaches',
      cmdId: 'ui-couple',
      locomotiveId: locoId,
      coachIds,
    } as Command);
    expect(coupled.result).toMatchObject({ ok: true });
    state = coupled.state;
    expect(state.fleet.units[locoId]?.coupledCoachIds).toHaveLength(4);
    expect(state.fleet.units[locoId]?.coachCount).toBe(4);

    // Perawatan memakai fleetMaintenancePrice (UI).
    const maint = fleetMaintenancePrice('CC201', 'Normal');
    const repaired = applyCommand(state, {
      type: 'sendFleetToMaintenance',
      cmdId: 'ui-maint',
      unitId: locoId,
      expectedCost: maint,
    } as Command);
    expect(repaired.result).toMatchObject({ ok: true });
    state = repaired.state;

    // Jual memakai fleetUnitSellValue (UI) → kas bertambah tepat sebesar itu.
    const sellValue = fleetUnitSellValue(state.fleet.units[locoId]!);
    const cashBeforeSell = state.cash;
    const sold = applyCommand(state, { type: 'sellFleetUnit', cmdId: 'ui-sell', unitId: locoId } as Command);
    expect(sold.result).toMatchObject({ ok: true });
    expect(sold.state.cash - cashBeforeSell).toBe(sellValue);
    expect(validateState(rebuildBlocks(sold.state)).violations).toEqual([]);
    void FLEET_KUJR_MIN_CONDITION;
  });
});
