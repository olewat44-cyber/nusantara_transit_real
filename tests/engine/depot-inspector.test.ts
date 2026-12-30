import { describe, expect, it } from 'vitest';
import { MAX_DEPOT_TRACKS } from '../../src/engine/balance';
import type { FleetModelId } from '../../src/engine/balance';
import type { Command } from '../../src/engine/commands';
import { applyCommand, buildSnapshot, createNewGame, tick } from '../../src/engine/engine';
import { buildDepotInspectorData } from '../../src/engine/inspector';
import {
  depotBuildCost,
  depotUpgradeCost,
  previewTrackChain,
  stationBuildCost,
} from '../../src/engine/network';
import { deserializeState } from '../../src/engine/save/deserialize';
import { serializeState } from '../../src/engine/save/serialize';
import { validateState } from '../../src/engine/save/validate';
import { canUpgradeDepot, depotTrackCount } from '../../src/engine/stations';
import type { Coord, GameState } from '../../src/engine/types';

const STATION: Coord = { lng: 106.8, lat: -6.2 };
const DEPOT: Coord = { lng: 106.82, lat: -6.22 };

let cmdSeq = 0;
function cmd(payload: Record<string, unknown>): Command {
  cmdSeq += 1;
  return { ...payload, cmdId: `dpins-${cmdSeq}` } as Command;
}

function run(state: GameState, payload: Record<string, unknown>): GameState {
  const result = applyCommand(state, cmd(payload));
  if (!result.result.ok) {
    throw new Error(`Command gagal (${String(payload.type)}): ${result.result.error}`);
  }
  return result.state;
}

type Failed = { readonly ok: false; readonly code?: string; readonly error?: string };
function tryRun(state: GameState, payload: Record<string, unknown>): Failed {
  const result = applyCommand(state, cmd(payload)).result;
  if (result.ok) throw new Error(`Command seharusnya gagal: ${String(payload.type)}`);
  return result;
}

function tickN(state: GameState, count: number): GameState {
  let current = state;
  for (let i = 0; i < count; i += 1) current = tick(current).state;
  return current;
}

function sandboxGame(): GameState {
  return createNewGame({
    mode: 'Sandbox',
    difficulty: 'Normal',
    company: 'Uji Panel Depo',
    seed: 1234,
    sandbox: {
      unlimitedMoney: false,
      customCash: 1_000_000_000_000_000,
      instantConstruction: true,
      trackCostsInfoOnly: false,
    },
  });
}

/** Stasiun + depo 6 jalur + rel akses 2 jalur; semua langsung aktif (instant). */
function stationWithDepot(): GameState {
  let s = run(sandboxGame(), {
    type: 'buildStation',
    coord: STATION,
    mode: 'KRL',
    name: 'Stasiun Depo',
    tracks: 2,
    expectedCost: stationBuildCost('Normal', 2),
  });
  s = run(s, {
    type: 'buildDepot',
    coord: DEPOT,
    kind: 'small',
    expectedCost: depotBuildCost('small', 'Normal', 6),
    tracks: 6,
  });
  s = tickN(s, 2);
  const plan = previewTrackChain(s, null, { waypoints: [STATION, DEPOT], tracks: 2, structure: 'auto' });
  expect(plan.valid).toBe(true);
  s = run(s, {
    type: 'buildTrackChain',
    request: { waypoints: [STATION, DEPOT], tracks: 2, structure: 'auto', expectedCost: plan.totalCost },
  });
  return tickN(s, 2);
}

function snapshotOf(state: GameState) {
  return buildSnapshot(state, { paused: true, speed: 1, tickMs: 0, ticksPerSec: 0, timestampRealMs: 0 });
}

function reload(state: GameState): GameState {
  const result = deserializeState(JSON.stringify(JSON.parse(serializeState(state)) as unknown));
  if (!result.ok) throw new Error(`deserialize gagal: ${result.message}`);
  return result.state;
}

function buyUnit(state: GameState, modelId: FleetModelId, depotId: string): GameState {
  // Harga dihitung engine bila expectedCost tidak dikirim.
  return run(state, { type: 'buyFleetUnit', modelId, depotId });
}

describe('FX-2 — data Panel Info Depo (snapshot & engine)', () => {
  it('derive snapshot & buildDepotInspectorData memuat stasiun terhubung, sinyal, kapasitas & upgrade check', () => {
    const s = stationWithDepot();
    const snap = snapshotOf(s);
    const depotId = s.depots[0]!.id;
    const stationId = s.stations[0]!.id;
    expect(snap.derived.depotConnectedToStation[depotId]).toBe(true);
    expect(snap.derived.connectedStationsByDepot[depotId]).toEqual([stationId]);
    expect(snap.signaling.depotTopologies[depotId]?.trackCount).toBe(6);
    expect(snap.fleet.depotUsage[depotId]).toMatchObject({ used: 0, capacity: 6 });

    const data = buildDepotInspectorData(s, depotId);
    expect(data).not.toBeNull();
    if (!data) return;
    expect(data.tracks).toBe(6);
    expect(data.capacity).toBe(6);
    expect(data.usedSlots).toBe(0);
    expect(data.deliveringCount).toBe(0);
    expect(data.availableSlots).toBe(6);
    expect(data.connectedStationIds).toEqual([stationId]);
    expect(data.entrySignal?.kind).toBe('entry');
    expect(data.entrySignal?.aspect).toBe('yellow'); // depo buntu → tidak pernah hijau ke buffer
    expect(data.exitSignals.length).toBeGreaterThanOrEqual(1);
    expect(data.upgrading).toBe(false);
    expect(data.constructing).toBe(false);
    expect(data.upgradeCheck.ok).toBe(true);
    expect(data.sellBlock).toBe('attached'); // masih terhubung rel
    expect(data.hasConnectedRail).toBe(true);
    expect(buildDepotInspectorData(s, 'dp-tidak-ada')).toBeNull();
  });

  it('upgrade depo 6 → 12 → 28: estimasi UI = biaya engine (PRICE_MISMATCH 0) & bertahan setelah save/load', () => {
    let s = stationWithDepot();
    const depotId = s.depots[0]!.id;
    expect(depotTrackCount(s.depots[0]!)).toBe(6);

    // 6 → 12 via +6.
    const target1 = 12;
    expect(canUpgradeDepot(s.depots[0]!, target1).ok).toBe(true);
    const cost1 = depotUpgradeCost(s.meta.difficulty, target1 - 6);
    const mismatch = tryRun(s, {
      type: 'upgradeDepot',
      depotId,
      targetTracks: target1,
      expectedCost: cost1 - 10_000,
    });
    expect(mismatch.code).toBe('price-mismatch');
    s = run(s, { type: 'upgradeDepot', depotId, targetTracks: target1, expectedCost: cost1 });
    // Masih ada proyek upgrade berjalan → upgrade kedua ditolak, panel melaporkan upgrading.
    const busyData = buildDepotInspectorData(s, depotId);
    expect(busyData?.upgrading).toBe(true);
    expect(busyData?.upgradeCheck.ok).toBe(false);
    expect(busyData?.upgradeProject?.targetTracks).toBe(12);
    expect(busyData?.upgradeProject?.progress).toBeGreaterThanOrEqual(0);
    expect(tryRun(s, { type: 'upgradeDepot', depotId, targetTracks: 28 }).ok).toBe(false);
    s = tickN(s, 2);
    expect(s.depots[0]?.slots).toBe(12);
    expect(s.depots[0]?.upgradingProjectId).toBeNull();
    expect(snapshotOf(s).signaling.depotTopologies[depotId]?.trackCount).toBe(12);

    // 12 → 28 via +16.
    expect(canUpgradeDepot(s.depots[0]!, MAX_DEPOT_TRACKS).ok).toBe(true);
    const cost2 = depotUpgradeCost(s.meta.difficulty, MAX_DEPOT_TRACKS - 12);
    s = run(s, { type: 'upgradeDepot', depotId, targetTracks: MAX_DEPOT_TRACKS, expectedCost: cost2 });
    s = tickN(s, 2);
    expect(s.depots[0]?.slots).toBe(28);
    const snap = snapshotOf(s);
    expect(snap.signaling.depotTopologies[depotId]?.trackCount).toBe(28);
    expect(snap.fleet.depotUsage[depotId]?.capacity).toBe(28);
    expect(canUpgradeDepot(s.depots[0]!, 28).ok).toBe(false);
    const maxData = buildDepotInspectorData(s, depotId);
    expect(maxData?.tracks).toBe(28);
    expect(maxData?.upgradeCheck.ok).toBe(false);
    expect(validateState(s).ok).toBe(true);

    // Save/load mempertahankan 28 jalur.
    const loaded = reload(s);
    expect(loaded.depots[0]?.slots).toBe(28);
    expect(snapshotOf(loaded).signaling.depotTopologies[depotId]?.trackCount).toBe(28);
    expect(validateState(loaded).ok).toBe(true);
  });

  it('save/load mempertahankan armada di dalam depo 28 jalur & sellDepot ditolak bila masih berisi armada', () => {
    let s = stationWithDepot();
    const depotId = s.depots[0]!.id;
    const cost = depotUpgradeCost(s.meta.difficulty, MAX_DEPOT_TRACKS - 6);
    s = run(s, { type: 'upgradeDepot', depotId, targetTracks: MAX_DEPOT_TRACKS, expectedCost: cost });
    s = tickN(s, 2);
    expect(s.depots[0]?.slots).toBe(28);

    s = buyUnit(s, 'CC201', depotId);
    s = tickN(s, 2);
    const unitId = Object.keys(s.fleet.units)[0]!;
    expect(s.fleet.units[unitId]?.depotId).toBe(depotId);

    const data = buildDepotInspectorData(s, depotId);
    expect(data?.usedSlots).toBe(1);
    expect(data?.availableSlots).toBe(27);
    expect(data?.fleetUnitIds).toEqual([unitId]);
    expect(data?.sellBlock).toBe('fleet');

    // Depo berisi armada → sellDepot ditolak dengan kode depot-not-empty.
    const rejected = tryRun(s, { type: 'sellDepot', depotId });
    expect(rejected.code).toBe('depot-not-empty');
    expect(rejected.error).toContain('armada');

    const loaded = reload(s);
    expect(loaded.depots[0]?.slots).toBe(28);
    expect(loaded.fleet.units[unitId]?.depotId).toBe(depotId);
    expect(snapshotOf(loaded).fleet.units.some((u) => u.id === unitId && u.depotId === depotId)).toBe(true);
    expect(validateState(loaded).ok).toBe(true);
  });

  it('unit delivering & retired: delivering dihitung ke slot, retired diabaikan', () => {
    let s = stationWithDepot();
    const depotId = s.depots[0]!.id;
    // Non-instan agar unit KRL (CLI-125) berstatus delivering setelah dibeli.
    s = run(s, { type: 'updateSandboxOptions', patch: { instantConstruction: false } });
    s = run(s, { type: 'buyFleetUnit', modelId: 'CLI125', depotId });
    const unit = Object.values(s.fleet.units)[0]!;
    expect(unit.status).toBe('delivering');
    let data = buildDepotInspectorData(s, depotId);
    expect(data?.usedSlots).toBe(1);
    expect(data?.deliveringCount).toBe(1);
    expect(data?.availableSlots).toBe(5);

    // Pensiunkan unit (kondisi ≤ 0) → tidak menempati slot.
    const retired: GameState = {
      ...s,
      fleet: {
        ...s.fleet,
        units: { [unit.id]: { ...unit, status: 'retired' } },
      },
    };
    data = buildDepotInspectorData(retired, depotId);
    expect(data?.usedSlots).toBe(0);
    expect(data?.deliveringCount).toBe(0);
    expect(data?.sellBlock).not.toBe('fleet');
  });
});
