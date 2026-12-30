/**
 * tests/engine/fleet-phase4b1-fix.test.ts — Tahap 4B1-FIX.
 *
 * Menguji: pemisahan gerbong dari lokomotif (kategori `coach`), slot depo adil,
 * penomoran sarana realistis (`{JENIS} {YY} {SERI}`), migrasi schemaVersion 5 → 6,
 * dan geometri 3D bebas z-fighting (winding + tanpa bidang koplanar).
 */

import { describe, expect, it } from 'vitest';
import {
  COACH_UNITS_PER_DEPOT_SLOT,
  DIESEL_COACH_COST,
  FLEET_MODELS,
  SAVE_SCHEMA_VERSION,
  fleetPurchasePrice,
} from '../../src/engine/balance';
import { applyCommand, createNewGame, tick } from '../../src/engine/engine';
import { depotBuildCost } from '../../src/engine/network';
import type { Command } from '../../src/engine/commands';
import type { GameState } from '../../src/engine/types';
import {
  allocateFleetNumber,
  describeFleetNumber,
  formatFleetNumber,
  gameYearOf,
  parseFleetNumber,
} from '../../src/engine/fleet/numbering';
import { computeDepotUsedSlots } from '../../src/engine/fleet/index';
import { deserializeState } from '../../src/engine/save/deserialize';
import { serializeState } from '../../src/engine/save/serialize';
import { validateState } from '../../src/engine/save/validate';
import { TRAIN_VISUAL_CATALOG } from '../../src/render/trains/trainVisualCatalog';
import { createTrain3dKit, buildCarGroup } from '../../src/render/trains/train3dModels';
import { sampleConsistOnPath } from '../../src/render/trains/trainGeometry';

const A = { lng: 106.8, lat: -6.2 };

function cmd(id: string, body: Record<string, unknown>): Command {
  return { cmdId: id, ...body } as Command;
}

function withDepot(tracks = 8): GameState {
  let s = createNewGame({
    mode: 'Sandbox',
    difficulty: 'Normal',
    company: 'PT Uji',
    seed: 7,
    sandbox: { unlimitedMoney: false, customCash: 50_000_000_000_000, instantConstruction: true, trackCostsInfoOnly: false },
  });
  s = applyCommand(s, cmd('build', { type: 'buildDepot', coord: A, kind: 'small', tracks, expectedCost: depotBuildCost('small', 'Normal', tracks) })).state;
  for (let i = 0; i < 4; i += 1) s = tick(s).state;
  return s;
}

function run(state: GameState, body: Record<string, unknown>): GameState {
  const res = applyCommand(state, nextCmd(body));
  if (!res.result.ok) throw new Error(`command gagal: ${res.result.error}`);
  return res.state;
}

let seq = 0;
function nextCmd(body: Record<string, unknown>): Command {
  seq += 1;
  return { cmdId: `c-${seq}`, ...body } as Command;
}

function tryCmd(state: GameState, body: Record<string, unknown>) {
  return applyCommand(state, nextCmd(body)).result;
}

describe('4B1-FIX — pembelian terpisah & slot depo adil', () => {
  it('CC201 datang TANPA gerbong; 8 gerbong dibeli terpisah dengan nomor unik & slot hemat', () => {
    let s = withDepot(6);
    const depotId = s.depots[0]!.id;
    s = run(s, { type: 'buyFleetUnit', modelId: 'CC201', depotId, expectedCost: fleetPurchasePrice('CC201', 0, 'Normal') });
    const loco = Object.values(s.fleet.units)[0]!;
    expect(loco.modelId).toBe('CC201');
    expect(loco.coupledCoachIds).toEqual([]);
    expect(loco.coachCount).toBe(0);

    const coachCost = fleetPurchasePrice('K3_COACH', 0, 'Normal') * 8;
    s = run(s, { type: 'buyFleetUnit', modelId: 'K3_COACH', depotId, count: 8, expectedCost: coachCost });
    const coaches = Object.values(s.fleet.units).filter((u) => u.modelId === 'K3_COACH');
    expect(coaches).toHaveLength(8);
    expect(new Set(coaches.map((c) => c.fleetNumber)).size).toBe(8);
    for (const coach of coaches) {
      expect(coach.category).toBe('coach');
      expect(coach.attachedLocomotiveId).toBeNull();
      expect(FLEET_MODELS[coach.modelId].price).toBe(DIESEL_COACH_COST);
    }
    // 1 lokomotif + ceil(8 / 8) = 2 slot.
    expect(computeDepotUsedSlots(s, depotId)).toBe(1 + Math.ceil(8 / COACH_UNITS_PER_DEPOT_SLOT));
    // Rangkai 8 → hemat: hanya 1 slot.
    const ids = coaches.map((c) => c.id).sort();
    s = run(s, { type: 'coupleCoaches', locomotiveId: loco.id, coachIds: ids });
    expect(s.fleet.units[loco.id]?.coupledCoachIds).toHaveLength(8);
    expect(computeDepotUsedSlots(s, depotId)).toBe(1);
    // Gerbong ke-9 ditolak untuk CC201.
    s = run(s, {
      type: 'buyFleetUnit',
      modelId: 'K3_COACH',
      depotId,
      count: 1,
      expectedCost: fleetPurchasePrice('K3_COACH', 0, 'Normal'),
    });
    const extra = Object.values(s.fleet.units).find(
      (u) => u.modelId === 'K3_COACH' && !ids.includes(u.id),
    )!;
    const over = tryCmd(s, { type: 'coupleCoaches', locomotiveId: loco.id, coachIds: [extra.id] });
    expect(over.ok).toBe(false);
    if (over.ok) return;
    expect(over.code).toBe('coach-limit-exceeded');
    expect(over.error).toContain('8 gerbong');
  });

  it('lepas gerbong mengembalikan unit mandiri & validasi INV-05 tetap lulus', () => {
    let s = withDepot(6);
    const depotId = s.depots[0]!.id;
    s = run(s, { type: 'buyFleetUnit', modelId: 'CC203', depotId, expectedCost: fleetPurchasePrice('CC203', 0, 'Normal') });
    s = run(s, {
      type: 'buyFleetUnit',
      modelId: 'K3_COACH',
      depotId,
      count: 4,
      expectedCost: fleetPurchasePrice('K3_COACH', 0, 'Normal') * 4,
    });
    const loco = Object.values(s.fleet.units).find((u) => u.modelId === 'CC203')!;
    const coachIds = Object.values(s.fleet.units)
      .filter((u) => u.modelId === 'K3_COACH')
      .map((u) => u.id)
      .sort();
    s = run(s, { type: 'coupleCoaches', locomotiveId: loco.id, coachIds });
    expect(computeDepotUsedSlots(s, depotId)).toBe(1);
    s = run(s, { type: 'decoupleCoaches', locomotiveId: loco.id });
    expect(s.fleet.units[loco.id]?.coupledCoachIds).toEqual([]);
    expect(computeDepotUsedSlots(s, depotId)).toBe(1 + 1);
    for (const id of coachIds) expect(s.fleet.units[id]?.attachedLocomotiveId).toBeNull();
    expect(validateState(s).violations).toEqual([]);
  });
});

describe('4B1-FIX — penomoran sarana realistis', () => {
  it('format {JENIS} {YY} {SERI} untuk tiap model', () => {
    expect(formatFleetNumber('CC 201', 1983, 1)).toBe('CC 201 83 01');
    expect(formatFleetNumber('K3 0', 2026, 12)).toBe('K3 0 26 12');
    expect(formatFleetNumber('KRW', 2026, 100)).toBe('KRW 26 100');
    const parsed = parseFleetNumber('CC 201 83 07');
    expect(parsed).toMatchObject({ prefix: 'CC 201', yearCode: '83', serial: '07' });
    expect(describeFleetNumber('CC 201 83 07')).toContain('CC 201');
    expect(describeFleetNumber('CC 201 83 07')).toContain('1983');
    expect(gameYearOf(0)).toBeGreaterThanOrEqual(2026);
  });

  it('counter monoton per jenis|tahun: menjual unit tidak menduplikasi nomor', () => {
    let s = withDepot(8);
    const depotId = s.depots[0]!.id;
    s = run(s, { type: 'buyFleetUnit', modelId: 'CC201', depotId, expectedCost: fleetPurchasePrice('CC201', 0, 'Normal') });
    s = run(s, { type: 'buyFleetUnit', modelId: 'CC201', depotId, expectedCost: fleetPurchasePrice('CC201', 0, 'Normal') });
    const first = Object.values(s.fleet.units).sort((a, b) => (a.fleetNumber < b.fleetNumber ? -1 : 1));
    expect(first[0]?.fleetNumber.endsWith(' 01')).toBe(true);
    expect(first[1]?.fleetNumber.endsWith(' 02')).toBe(true);
    expect(first[0]?.fleetNumber.split(' ')[2]).toBe(first[1]?.fleetNumber.split(' ')[2]);
    // Jual unit 01 lalu beli lagi → nomor tetap 03 (tidak pernah duplikat).
    s = run(s, { type: 'sellFleetUnit', unitId: first[0]!.id });
    s = run(s, { type: 'buyFleetUnit', modelId: 'CC201', depotId, expectedCost: fleetPurchasePrice('CC201', 0, 'Normal') });
    const numbers = Object.values(s.fleet.units).map((u) => u.fleetNumber);
    expect(numbers).toContain(first[1]!.fleetNumber);
    expect(numbers.some((n) => n.endsWith(' 03'))).toBe(true);
    expect(new Set(numbers).size).toBe(numbers.length);
    expect(allocateFleetNumber({ modelId: 'CLI125', modelCount: 0, gameYear: 2031, nextSerialByKey: {} }).fleetNumber).toBe('CLI 125 31 01');
  });
});

describe('4B1-FIX — migrasi schemaVersion 5 → 6', () => {
  it('save v5 dengan lokomotif 4 gerbong dipecah jadi 1 lokomotif + 4 K3_COACH terpisah, nilai aset utuh', () => {
    expect(SAVE_SCHEMA_VERSION).toBe(9);
    let s = withDepot(8);
    const depotId = s.depots[0]!.id;
    s = run(s, { type: 'buyFleetUnit', modelId: 'CC201', depotId, expectedCost: fleetPurchasePrice('CC201', 0, 'Normal') });
    const unitId = Object.values(s.fleet.units)[0]!.id;

    // Bentuk ulang menjadi save v5 lama: coachCount 4 menempel, tanpa field baru.
    const envelope = JSON.parse(serializeState(s)) as {
      schemaVersion: number;
      savedAtGameTick: number;
      state: Record<string, unknown>;
    };
    envelope.schemaVersion = 5;
    envelope.state['schemaVersion'] = 5;
    const fleet = envelope.state['fleet'] as Record<string, unknown>;
    const units = fleet['units'] as Record<string, Record<string, unknown>>;
    const oldUnit = units[unitId]!;
    oldUnit['coachCount'] = 4;
    oldUnit['purchaseCost'] = FLEET_MODELS.CC201.price + 4 * DIESEL_COACH_COST;
    delete oldUnit['fleetNumber'];
    delete oldUnit['buildYear'];
    delete oldUnit['coupledCoachIds'];
    delete fleet['nextSerialByKey'];

    const migrated = deserializeState(JSON.stringify(envelope));
    expect(migrated.ok).toBe(true);
    if (!migrated.ok) return;
    expect(migrated.migratedFrom).toBe(5);
    expect(migrated.state.schemaVersion).toBe(9);
    const state = migrated.state;
    const allUnits = Object.values(state.fleet.units);
    const locos = allUnits.filter((u) => u.modelId === 'CC201');
    const coaches = allUnits.filter((u) => u.modelId === 'K3_COACH');
    expect(locos).toHaveLength(1);
    expect(locos[0]?.coupledCoachIds).toEqual([]);
    expect(locos[0]?.coachCount).toBe(0);
    expect(coaches).toHaveLength(4);
    for (const coach of coaches) {
      expect(coach.attachedLocomotiveId).toBeNull();
      expect(coach.depotId).toBe(depotId);
      expect(coach.purchaseCost).toBe(DIESEL_COACH_COST);
    }
    // Total nilai beli aset tidak hilang.
    const totalCost = allUnits.reduce((sum, unit) => sum + unit.purchaseCost, 0);
    expect(totalCost).toBe(FLEET_MODELS.CC201.price + 4 * DIESEL_COACH_COST);
    // Semua unit punya nomor sarana unik.
    expect(new Set(allUnits.map((u) => u.fleetNumber)).size).toBe(allUnits.length);
    expect(validateState(state).violations).toEqual([]);
  });
});

describe('4B1-FIX — geometri 3D bebas z-fighting & winding benar', () => {
  const path = [
    [106.8, -6.2],
    [106.8, -6.195],
  ] as ReadonlyArray<readonly [number, number]>;

  it('tidak ada dua bidang sejajar koplanar (jarak < 0,05 m) pada semua model', () => {
    const kit = createTrain3dKit();
    const modelIds = Object.keys(TRAIN_VISUAL_CATALOG) as Array<keyof typeof TRAIN_VISUAL_CATALOG>;
    for (const modelId of modelIds) {
      const cars = sampleConsistOnPath(path, 400, {
        modelId,
        coachCount: 3,
        attachedLocomotiveModelId: modelId === 'KIROW' ? 'CC206' : null,
      });
      expect(cars.length).toBeGreaterThan(0);
      const firstCar = cars[0]!;
      const group = buildCarGroup(firstCar, kit);
      const meshes = group.children.filter(
        (child) => (child as { isMesh?: boolean }).isMesh === true,
      ) as Array<{ position: { x: number; y: number; z: number }; scale: { x: number; y: number; z: number }; rotation: { x: number; y: number; z: number } }>;
      const boxes = meshes
        .filter((m) => m.rotation.x === 0 && m.rotation.y === 0 && m.rotation.z === 0)
        .map((m) => ({
          x0: m.position.x - m.scale.x / 2,
          x1: m.position.x + m.scale.x / 2,
          y0: m.position.y - m.scale.y / 2,
          y1: m.position.y + m.scale.y / 2,
          z0: m.position.z - m.scale.z / 2,
          z1: m.position.z + m.scale.z / 2,
        }));
      for (let i = 0; i < boxes.length; i += 1) {
        for (let j = i + 1; j < boxes.length; j += 1) {
          const a = boxes[i]!;
          const b = boxes[j]!;
          const overlapX = Math.min(a.x1, b.x1) - Math.max(a.x0, b.x0);
          const overlapY = Math.min(a.y1, b.y1) - Math.max(a.y0, b.y0);
          const overlapZ = Math.min(a.z1, b.z1) - Math.max(a.z0, b.z0);
          const coplanarFaces = [
            [Math.abs(a.x1 - b.x1), Math.abs(a.x0 - b.x0), overlapY, overlapZ],
            [Math.abs(a.y1 - b.y1), Math.abs(a.y0 - b.y0), overlapX, overlapZ],
            [Math.abs(a.z1 - b.z1), Math.abs(a.z0 - b.z0), overlapX, overlapY],
          ];
          for (const [d1, d2, o1, o2] of coplanarFaces) {
            if (o1 !== undefined && o2 !== undefined && o1 > 0.02 && o2 > 0.02) {
              expect(Math.min(d1 as number, d2 as number), `${modelId} box ${i} vs ${j} koplanar`).toBeGreaterThanOrEqual(0.05);
            }
          }
        }
      }
    }
    kit.dispose();
  });

  it('winding segitiga dibalik untuk proyeksi mercator (determinan negatif)', () => {
    const kit = createTrain3dKit();
    const geometry = kit.box;
    const index = geometry.getIndex();
    expect(index).not.toBeNull();
    const pos = geometry.getAttribute('position');
    const normal = geometry.getAttribute('normal');
    const arr = index!.array as Uint16Array | Uint32Array;
    // Pada geometri asli (CCW), normal segitiga searah dengan normal vertex. Setelah dibalik,
    // hasil kali silang (v1-v0) × (v2-v0) menjadi BERLAWANAN arah dengan normal vertex.
    let flipped = 0;
    let aligned = 0;
    for (let i = 0; i < arr.length; i += 3) {
      const i0 = arr[i]!;
      const i1 = arr[i + 1]!;
      const i2 = arr[i + 2]!;
      const p0 = [pos.getX(i0), pos.getY(i0), pos.getZ(i0)];
      const p1 = [pos.getX(i1), pos.getY(i1), pos.getZ(i1)];
      const p2 = [pos.getX(i2), pos.getY(i2), pos.getZ(i2)];
      const u = [p1[0]! - p0[0]!, p1[1]! - p0[1]!, p1[2]! - p0[2]!];
      const v = [p2[0]! - p0[0]!, p2[1]! - p0[1]!, p2[2]! - p0[2]!];
      const cross = [
        u[1]! * v[2]! - u[2]! * v[1]!,
        u[2]! * v[0]! - u[0]! * v[2]!,
        u[0]! * v[1]! - u[1]! * v[0]!,
      ];
      const n = [normal.getX(i0), normal.getY(i0), normal.getZ(i0)];
      const dot = cross[0]! * n[0]! + cross[1]! * n[1]! + cross[2]! * n[2]!;
      if (dot < 0) flipped += 1;
      else aligned += 1;
    }
    expect(flipped).toBeGreaterThan(0);
    expect(aligned).toBe(0);
    kit.dispose();
  });
});
