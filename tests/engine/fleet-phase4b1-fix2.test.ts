/**
 * tests/engine/fleet-phase4b1-fix2.test.ts — Tahap 4B1-FIX2.
 *
 * Menguji: opsi beli gerbong lengkap (filter `Gerbong Penumpang`, batch 1..16) dan
 * opsi gerbong awal opsional pada kartu lokomotif diesel (default 0 & terpisah),
 * termasuk validasi atomik, batas `maxCoaches`, harga (`PRICE_MISMATCH === 0`) & slot depo.
 */

import { describe, expect, it } from 'vitest';
import { COACH_UNITS_PER_DEPOT_SLOT, fleetPurchasePrice } from '../../src/engine/balance';
import { applyCommand, createNewGame, tick } from '../../src/engine/engine';
import { depotBuildCost } from '../../src/engine/network';
import { computeDepotUsedSlots } from '../../src/engine/fleet/index';
import { validateState } from '../../src/engine/save/validate';
import type { Command } from '../../src/engine/commands';
import type { GameState } from '../../src/engine/types';
import { fleetCoachSlotDelta, fleetSampleCoachNumbers } from '../../src/ui/screens/FleetPanel';

const A = { lng: 106.8, lat: -6.2 };

function withDepot(tracks = 8): GameState {
  let s = createNewGame({
    mode: 'Sandbox',
    difficulty: 'Normal',
    company: 'PT Uji 4B1F2',
    seed: 4242,
    sandbox: {
      unlimitedMoney: false,
      customCash: 50_000_000_000_000,
      instantConstruction: true,
      trackCostsInfoOnly: false,
    },
  });
  s = applyCommand(s, cmd({ type: 'buildDepot', coord: A, kind: 'small', tracks, expectedCost: depotBuildCost('small', 'Normal', tracks) })).state;
  for (let i = 0; i < 4; i += 1) s = tick(s).state;
  return s;
}

let seq = 0;
function cmd(body: Record<string, unknown>): Command {
  seq += 1;
  return { cmdId: `f2-${seq}`, ...body } as Command;
}

function run(state: GameState, body: Record<string, unknown>): GameState {
  const res = applyCommand(state, cmd(body));
  if (!res.result.ok) throw new Error(`command gagal: ${res.result.error}`);
  return res.state;
}

function tryRun(state: GameState, body: Record<string, unknown>) {
  return applyCommand(state, cmd(body)).result;
}

describe('4B1-FIX2 — opsi pembelian gerbong lengkap', () => {
  it('1. CC201 dengan initialCoachCount 0 → 1 lokomotif kosong', () => {
    let s = withDepot(6);
    const depotId = s.depots[0]!.id;
    s = run(s, {
      type: 'buyFleetUnit',
      modelId: 'CC201',
      depotId,
      expectedCost: fleetPurchasePrice('CC201', 0, 'Normal'),
    });
    const units = Object.values(s.fleet.units);
    expect(units).toHaveLength(1);
    expect(units[0]?.modelId).toBe('CC201');
    expect(units[0]?.coupledCoachIds).toEqual([]);
    expect(units[0]?.coachCount).toBe(0);
    expect(computeDepotUsedSlots(s, depotId)).toBe(1);
  });

  it('2. batch 6 K3 langsung dari filter Gerbong Penumpang → 6 unit unik & 1 slot', () => {
    let s = withDepot(6);
    const depotId = s.depots[0]!.id;
    const coachCost = fleetPurchasePrice('K3_COACH', 0, 'Normal') * 6;
    s = run(s, { type: 'buyFleetUnit', modelId: 'K3_COACH', depotId, count: 6, expectedCost: coachCost });
    const coaches = Object.values(s.fleet.units).filter((u) => u.modelId === 'K3_COACH');
    expect(coaches).toHaveLength(6);
    expect(new Set(coaches.map((c) => c.fleetNumber)).size).toBe(6);
    const serials = coaches.map((c) => c.fleetNumber).sort();
    expect(serials[0]).toBe('K3 0 26 01');
    expect(serials[5]).toBe('K3 0 26 06');
    expect(coaches.every((c) => c.category === 'coach' && c.attachedLocomotiveId === null)).toBe(true);
    expect(computeDepotUsedSlots(s, depotId)).toBe(Math.ceil(6 / COACH_UNITS_PER_DEPOT_SLOT));
    expect(validateState(s).violations).toEqual([]);
  });

  it('3. pembelian bundling gerbong pada lokomotif DITOLAK (pemisahan total)', () => {
    const s = withDepot(8);
    const depotId = s.depots[0]!.id;
    const result = tryRun(s, {
      type: 'buyFleetUnit',
      modelId: 'CC201',
      depotId,
      coachCount: 4,
      coachModelId: 'K3_COACH',
      autoCouple: false,
      expectedCost:
        fleetPurchasePrice('CC201', 0, 'Normal') + fleetPurchasePrice('K3_COACH', 0, 'Normal') * 4,
    });
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.code).toBe('invalid-command');
    expect(Object.keys(s.fleet.units)).toHaveLength(0);
  });

  it('4. gerbong K1 dibeli terpisah (batch 4) → 4 unit unik + 1 slot', () => {
    let s = withDepot(8);
    const depotId = s.depots[0]!.id;
    const expected = fleetPurchasePrice('K1_COACH', 0, 'Normal') * 4;
    s = run(s, { type: 'buyFleetUnit', modelId: 'K1_COACH', depotId, count: 4, expectedCost: expected });
    const coaches = Object.values(s.fleet.units).filter((u) => u.modelId === 'K1_COACH');
    expect(coaches).toHaveLength(4);
    expect(new Set(coaches.map((c) => c.fleetNumber)).size).toBe(4);
    expect(computeDepotUsedSlots(s, depotId)).toBe(1);
    expect(validateState(s).violations).toEqual([]);
  });

  it('5. lokomotif kosong + gerbong terpisah: beli CC201 lalu 4 K3 → 2 slot, tanpa relasi otomatis', () => {
    let s = withDepot(8);
    const depotId = s.depots[0]!.id;
    s = run(s, {
      type: 'buyFleetUnit',
      modelId: 'CC201',
      depotId,
      expectedCost: fleetPurchasePrice('CC201', 0, 'Normal'),
    });
    s = run(s, {
      type: 'buyFleetUnit',
      modelId: 'K3_COACH',
      depotId,
      count: 4,
      expectedCost: fleetPurchasePrice('K3_COACH', 0, 'Normal') * 4,
    });
    const loco = Object.values(s.fleet.units).find((u) => u.modelId === 'CC201')!;
    expect(loco.coupledCoachIds).toEqual([]);
    expect(loco.coachCount).toBe(0);
    const coaches = Object.values(s.fleet.units).filter((u) => u.modelId === 'K3_COACH');
    expect(coaches.every((c) => c.attachedLocomotiveId === null)).toBe(true);
    expect(computeDepotUsedSlots(s, depotId)).toBe(2);
    expect(validateState(s).violations).toEqual([]);
  });

  it('6. dana kurang untuk batch gerbong → atomik (0 gerbong)', () => {
    let s = withDepot(8);
    const depotId = s.depots[0]!.id;
    s = { ...s, cash: 100_000_000 };
    const beforeUnits = Object.keys(s.fleet.units).length;
    const applied = applyCommand(s, cmd({
      type: 'buyFleetUnit',
      modelId: 'K3_COACH',
      depotId,
      count: 4,
      expectedCost: fleetPurchasePrice('K3_COACH', 0, 'Normal') * 4,
    }));
    expect(applied.result.ok).toBe(false);
    if (applied.result.ok) return;
    expect(applied.result.code).toBe('insufficient-funds');
    expect(Object.keys(applied.state.fleet.units)).toHaveLength(beforeUnits);
    expect(applied.state.cash).toBe(100_000_000);
  });

  it('7. batch gerbong 1..16 & helper UI (slot delta + contoh nomor seri)', () => {
    let s = withDepot(28);
    const depotId = s.depots[0]!.id;
    const cost16 = fleetPurchasePrice('K3_COACH', 0, 'Normal') * 16;
    s = run(s, { type: 'buyFleetUnit', modelId: 'K3_COACH', depotId, count: 16, expectedCost: cost16 });
    expect(Object.values(s.fleet.units).filter((u) => u.modelId === 'K3_COACH')).toHaveLength(16);
    const over = tryRun(s, {
      type: 'buyFleetUnit',
      modelId: 'K3_COACH',
      depotId,
      count: 17,
      expectedCost: fleetPurchasePrice('K3_COACH', 0, 'Normal') * 17,
    });
    expect(over.ok).toBe(false);
    // Slot: 16 lepas = 2 slot, delta benar untuk sisa 0..8.
    expect(fleetCoachSlotDelta(0, 6)).toBe(1);
    expect(fleetCoachSlotDelta(6, 4)).toBe(1);
    expect(fleetCoachSlotDelta(8, 4)).toBe(1);
    expect(fleetCoachSlotDelta(4, 4)).toBe(0);
    const sample = fleetSampleCoachNumbers('K3_COACH', {}, 2026, 4);
    expect(sample).toEqual(['K3 0 26 01', 'K3 0 26 02', 'K3 0 26 03', 'K3 0 26 04']);
  });
});
