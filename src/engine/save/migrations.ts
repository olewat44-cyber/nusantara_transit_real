/**
 * migrations.ts — Rantai migrasi schema save game (SYS-13).
 *
 * Versi 1 adalah skema awal. Migrasi 0 → 1 disediakan sebagai stub/kerangka
 * untuk save lama (pra-schema) yang belum memiliki field v1.
 */

import {
  COACH_UNITS_PER_DEPOT_SLOT,
  DEFAULT_SEED,
  DIESEL_COACH_COST,
  DIFFICULTY_BALANCE,
  FLEET_MODELS,
  SAVE_SCHEMA_VERSION,
} from '../balance';
import { DEFAULT_SANDBOX_OPTIONS } from '../defaults';
import { allocateFleetNumber, gameYearOf } from '../fleet/numbering';
import { MIN_DEPOT_TRACKS, MAX_DEPOT_TRACKS } from '../balance';
import { createInitialSignalingState } from '../signaling/blocks';
import { computeTimeState } from '../time/calendar';
import { seedRng } from '../time/prng';

export type MigrationFn = (state: Record<string, unknown>) => Record<string, unknown>;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** Migrasi 0 → 1: lengkapi field v1 yang belum ada pada save lama. */
const migration0to1: MigrationFn = (raw) => {
  const seed = typeof raw['seed'] === 'number' ? raw['seed'] : DEFAULT_SEED;
  const timeRaw = isRecord(raw['time']) ? raw['time'] : {};
  const totalTick = typeof timeRaw['totalTick'] === 'number' ? timeRaw['totalTick'] : 0;
  const rng = isRecord(raw['rng']) ? raw['rng'] : seedRng(seed);
  const metaRaw = isRecord(raw['meta']) ? raw['meta'] : {};
  const sandboxRaw = isRecord(raw['sandbox']) ? raw['sandbox'] : {};
  const ledgerRaw = isRecord(raw['ledger']) ? raw['ledger'] : {};

  const base = raw;
  return {
    ...base,
    schemaVersion: 1,
    balancePreset: typeof base['balancePreset'] === 'string' ? base['balancePreset'] : 'spec-exact',
    meta: {
      mode: metaRaw['mode'] === 'Sandbox' ? 'Sandbox' : 'Normal',
      difficulty:
        metaRaw['difficulty'] === 'Easy' || metaRaw['difficulty'] === 'Hard'
          ? metaRaw['difficulty']
          : 'Normal',
      company: typeof metaRaw['company'] === 'string' ? metaRaw['company'] : 'Nusantara Transit',
      createdAtGameTick:
        typeof metaRaw['createdAtGameTick'] === 'number' ? metaRaw['createdAtGameTick'] : 0,
      playTimeSec: typeof metaRaw['playTimeSec'] === 'number' ? metaRaw['playTimeSec'] : 0,
    },
    seed,
    time: computeTimeState(totalTick),
    rng,
    sandbox: { ...DEFAULT_SANDBOX_OPTIONS, ...sandboxRaw },
    cash: typeof base['cash'] === 'number' ? base['cash'] : 0,
    debt: typeof base['debt'] === 'number' ? base['debt'] : 0,
    ledger: {
      entries: Array.isArray(ledgerRaw['entries']) ? ledgerRaw['entries'] : [],
      lastMonthCloseTick:
        typeof ledgerRaw['lastMonthCloseTick'] === 'number' ? ledgerRaw['lastMonthCloseTick'] : null,
    },
    segments: Array.isArray(base['segments']) ? base['segments'] : [],
    stations: Array.isArray(base['stations']) ? base['stations'] : [],
    depots: Array.isArray(base['depots']) ? base['depots'] : [],
    trainsets: Array.isArray(base['trainsets']) ? base['trainsets'] : [],
    services: Array.isArray(base['services']) ? base['services'] : [],
    routes: Array.isArray(base['routes']) ? base['routes'] : [],
    routeRequests: Array.isArray(base['routeRequests']) ? base['routeRequests'] : [],
    trips: Array.isArray(base['trips']) ? base['trips'] : [],
    stopTimes: Array.isArray(base['stopTimes']) ? base['stopTimes'] : [],
    gardus: Array.isArray(base['gardus']) ? base['gardus'] : [],
    segLaa: Array.isArray(base['segLaa']) ? base['segLaa'] : [],
    sensors: Array.isArray(base['sensors']) ? base['sensors'] : [],
    stationQueues: Array.isArray(base['stationQueues']) ? base['stationQueues'] : [],
    contracts: Array.isArray(base['contracts']) ? base['contracts'] : [],
    mitigations: Array.isArray(base['mitigations']) ? base['mitigations'] : [],
    constructionProjects: Array.isArray(base['constructionProjects'])
      ? base['constructionProjects']
      : [],
    activeEvents: Array.isArray(base['activeEvents']) ? base['activeEvents'] : [],
    unlockedRegions: Array.isArray(base['unlockedRegions']) ? base['unlockedRegions'] : ['R0'],
    activeRegionId: typeof base['activeRegionId'] === 'string' ? base['activeRegionId'] : 'R0',
    autosaveRequested: false,
    nextEntitySeq: typeof base['nextEntitySeq'] === 'number' ? base['nextEntitySeq'] : 1,
  };
};

/**
 * Migrasi 1 → 2: tambah state jaringan rel/stasiun/depo Tahap 2.
 * Save Tahap 1 belum memiliki entitas jaringan (array selalu kosong), sehingga array
 * jaringan dikosongkan dan versi turunan dimulai dari 0. Buku besar bulan berjalan
 * serta amplop anggaran awal dibuat dari waktu & kesulitan yang tersimpan.
 */
const migration1to2: MigrationFn = (raw) => {
  const metaRaw = isRecord(raw['meta']) ? raw['meta'] : {};
  const difficulty =
    metaRaw['difficulty'] === 'Easy' || metaRaw['difficulty'] === 'Hard' ? metaRaw['difficulty'] : 'Normal';
  const timeRaw = isRecord(raw['time']) ? raw['time'] : {};
  const totalTick =
    typeof timeRaw['totalTick'] === 'number' && Number.isFinite(timeRaw['totalTick'])
      ? Math.max(0, Math.floor(timeRaw['totalTick']))
      : 0;
  const time = computeTimeState(totalTick);
  const monthIndex = time.monthIndex;
  return {
    ...raw,
    schemaVersion: 2,
    time,
    segments: [],
    stations: [],
    depots: [],
    constructionProjects: [],
    nodes: [],
    switches: [],
    networkVersion: 0,
    stationVersion: 0,
    projectsVersion: 0,
    nextEntitySeq: typeof raw['nextEntitySeq'] === 'number' ? raw['nextEntitySeq'] : 1,
    ledgerMonth: {
      monthIndex,
      entries: [],
      spentByCategory: {},
      incomeByCategory: {},
      totalSpent: 0,
      totalIncome: 0,
    },
    budgetEnvelope: {
      baseBudget: Math.round(DIFFICULTY_BALANCE[difficulty].initialMoney),
      spent: {},
    },
  };
};

/**
 * Migrasi 2 → 3 (Tahap 3A): tambah kontainer elektrifikasi (`electrification`),
 * daftar gangguan (`faults`), hook persinyalan (`signaling`), serta flag `isUpgrading`
 * pada stasiun dan field daya turunan pada SegLaa (dihitung ulang saat load).
 */
const migration2to3: MigrationFn = (raw) => {
  const stationsRaw = Array.isArray(raw['stations']) ? raw['stations'] : [];
  const stations = stationsRaw.map((station) => {
    if (!isRecord(station)) return station;
    const upgradingProjectId = station['upgradingProjectId'];
    const isUpgrading =
      typeof station['isUpgrading'] === 'boolean'
        ? station['isUpgrading']
        : typeof upgradingProjectId === 'string' && upgradingProjectId.length > 0;
    return { ...station, isUpgrading };
  });
  const segLaaRaw = Array.isArray(raw['segLaa']) ? raw['segLaa'] : [];
  const segLaa = segLaaRaw.map((laa) => {
    if (!isRecord(laa)) return laa;
    return {
      ...laa,
      powered: laa['powered'] === true,
      distanceToGarduM: typeof laa['distanceToGarduM'] === 'number' ? laa['distanceToGarduM'] : null,
      poweredByGarduId: typeof laa['poweredByGarduId'] === 'string' ? laa['poweredByGarduId'] : null,
    };
  });
  const faults = Array.isArray(raw['faults']) ? raw['faults'] : [];
  const electrificationRaw = isRecord(raw['electrification']) ? raw['electrification'] : {};
  return {
    ...raw,
    schemaVersion: 3,
    stations,
    segLaa,
    gardus: Array.isArray(raw['gardus']) ? raw['gardus'] : [],
    sensors: Array.isArray(raw['sensors']) ? raw['sensors'] : [],
    electrification: {
      version: typeof electrificationRaw['version'] === 'number' ? electrificationRaw['version'] : 0,
      faults,
    },
    faults,
    signaling: isRecord(raw['signaling']) ? raw['signaling'] : { enabled: false },
    electrificationVersion:
      typeof raw['electrificationVersion'] === 'number' ? raw['electrificationVersion'] : 0,
  };
};

/**
 * Migrasi 3 → 4 (Tahap 3B): lengkapi state persinyalan penuh (SYS-06).
 * Save v3 hanya memiliki hook `signaling: { enabled: false }`; blok, sinyal, topologi stasiun,
 * seksi single track, kebijakan, kereta uji & area signalDegraded dibuat dari state awal.
 * `rebuiltAt*` sengaja diisi -1 agar `deserializeState` membangun ulang seluruh blok/topologi
 * dari data jaringan + LAA yang sudah dihitung ulang.
 */
const migration3to4: MigrationFn = (raw) => {
  const initial = createInitialSignalingState();
  return {
    ...raw,
    schemaVersion: 4,
    faults: Array.isArray(raw['faults']) ? raw['faults'] : [],
    signaling: {
      ...initial,
      rebuiltAtNetworkVersion: -1,
      rebuiltAtStationVersion: -1,
      rebuiltAtElectrificationVersion: -1,
    },
  };
};

/**
 * Migrasi 4 → 5 (Tahap 4A): tambah kontainer armada (`fleet`) kosong.
 * Save v4 belum memiliki data armada; unit armada dibeli lewat Command setelah load.
 */
const migration4to5: MigrationFn = (raw) => {
  const fleetRaw = isRecord(raw['fleet']) ? raw['fleet'] : null;
  const fleet =
    fleetRaw && isRecord(fleetRaw['units'])
      ? {
          units: fleetRaw['units'],
          usedStockByModel: isRecord(fleetRaw['usedStockByModel']) ? fleetRaw['usedStockByModel'] : {},
          fleetVersion: typeof fleetRaw['fleetVersion'] === 'number' ? fleetRaw['fleetVersion'] : 0,
        }
      : { units: {}, usedStockByModel: {}, fleetVersion: 0 };
  return {
    ...raw,
    schemaVersion: 5,
    fleet,
  };
};

/**
 * Migrasi 5 → 6 (Tahap 4B1-FIX): pemisahan gerbong dari lokomotif + penomoran realistis.
 *
 *  - Setiap unit mendapat `fleetNumber` (mis. `CC 201 83 01`), `buildYear`, dan `coupledCoachIds`.
 *  - Lokomotif diesel lama dengan `coachCount > 0` dipecah: lokomotif menjadi 0 gerbong dan
 *    `coachCount` unit `K3_COACH` TERPISAH dibuat di depo yang sama (nilai beli tiap gerbong
 *    `DIESEL_COACH_COST` dipindahkan dari harga lokomotif → total nilai aset tidak hilang).
 *  - Counter `nextSerialByKey` disimpan agar nomor sarana naik monoton & tidak pernah dobel.
 *  - Bila gerbong lepas membuat slot depo melebihi kapasitas (INV-05), gerbong tersebut
 *    otomatis dirangkai ke lokomotif asalnya (gerbong terangkai = 0 slot tambahan).
 */
const migration5to6: MigrationFn = (raw) => {
  const fleetRaw = isRecord(raw['fleet']) ? raw['fleet'] : {};
  const unitsRaw = isRecord(fleetRaw['units']) ? fleetRaw['units'] : {};
  const timeRaw = isRecord(raw['time']) ? raw['time'] : {};
  const totalTick = typeof timeRaw['totalTick'] === 'number' ? timeRaw['totalTick'] : 0;
  const gameYear = gameYearOf(totalTick);

  const depotsRaw = Array.isArray(raw['depots']) ? raw['depots'] : [];
  const depotCapacity = new Map<string, number>();
  for (const depot of depotsRaw) {
    if (!isRecord(depot) || typeof depot['id'] !== 'string') continue;
    const slotsRaw =
      typeof depot['slots'] === 'number' && Number.isFinite(depot['slots'])
        ? Math.round(depot['slots'])
        : MIN_DEPOT_TRACKS;
    depotCapacity.set(depot['id'], Math.min(MAX_DEPOT_TRACKS, Math.max(MIN_DEPOT_TRACKS, slotsRaw)));
  }

  let nextSerialByKey: Record<string, number> = isRecord(fleetRaw['nextSerialByKey'])
    ? { ...(fleetRaw['nextSerialByKey'] as Record<string, number>) }
    : {};
  const modelCounts: Record<string, number> = {};

  const units: Record<string, Record<string, unknown>> = {};
  let maxNumericId = 0;
  const orderedIds = Object.keys(unitsRaw).sort();
  for (const unitId of orderedIds) {
    const unit = unitsRaw[unitId];
    if (!isRecord(unit) || unit['id'] !== unitId) continue;
    const numeric = Number.parseInt(unitId.replace(/^[^0-9]*/, ''), 10);
    if (Number.isFinite(numeric)) maxNumericId = Math.max(maxNumericId, numeric);
    units[unitId] = { ...unit };
  }

  /** Nomor sarana untuk sebuah unit (mempertahankan yang sudah ada). */
  const assignNumber = (unit: Record<string, unknown>, modelId: string): void => {
    if (typeof unit['fleetNumber'] === 'string' && unit['fleetNumber'].length > 0) return;
    const modelCount = modelCounts[modelId] ?? 0;
    modelCounts[modelId] = modelCount + 1;
    const allocation = allocateFleetNumber({
      modelId,
      modelCount,
      gameYear,
      nextSerialByKey,
    });
    nextSerialByKey = { ...allocation.nextSerialByKey };
    unit['fleetNumber'] = allocation.fleetNumber;
    unit['buildYear'] = allocation.buildYear;
  };

  // 1. Lengkapi field baru & nomor sarana untuk semua unit lama.
  for (const unitId of orderedIds) {
    const unit = units[unitId];
    if (!unit) continue;
    const modelId = typeof unit['modelId'] === 'string' ? unit['modelId'] : '';
    if (!(modelId in FLEET_MODELS)) continue;
    assignNumber(unit, modelId);
    if (!Array.isArray(unit['coupledCoachIds'])) unit['coupledCoachIds'] = [];
    // Nama default lama (mis. "CC201 #1") diganti nomor sarana resmi.
    const oldName = typeof unit['name'] === 'string' ? unit['name'] : '';
    if (oldName === '' || oldName.startsWith(modelId + ' #')) {
      unit['name'] = unit['fleetNumber'];
    }
  }

  // 2. Pecah gerbong yang menempel di lokomotif diesel lama menjadi unit `K3_COACH` terpisah.
  const createdIds: string[] = [];
  for (const unitId of orderedIds) {
    const unit = units[unitId];
    if (!unit) continue;
    const modelId = typeof unit['modelId'] === 'string' ? unit['modelId'] : '';
    const spec = FLEET_MODELS[modelId as keyof typeof FLEET_MODELS];
    if (!spec || spec.category !== 'diesel') continue;
    const coachCount =
      typeof unit['coachCount'] === 'number' && Number.isFinite(unit['coachCount'])
        ? Math.max(0, Math.round(unit['coachCount']))
        : 0;
    unit['coachCount'] = 0;
    unit['coupledCoachIds'] = [];
    if (coachCount === 0) continue;
    const depotId = typeof unit['depotId'] === 'string' ? unit['depotId'] : '';
    const coachValue = DIESEL_COACH_COST;
    const locoCost = typeof unit['purchaseCost'] === 'number' ? unit['purchaseCost'] : spec.price;
    // Pindahkan porsi nilai beli gerbong dari lokomotif → total aset tetap.
    unit['purchaseCost'] = Math.max(spec.price, locoCost - coachCount * coachValue);
    for (let i = 0; i < coachCount; i += 1) {
      maxNumericId += 1;
      let coachId = `${unitId}-c${i + 1}`;
      while (units[coachId]) coachId = `${coachId}x`;
      const coach: Record<string, unknown> = {
        id: coachId,
        name: '',
        modelId: 'K3_COACH',
        category: 'coach',
        status: 'idle',
        depotId,
        purchasedAtTick: typeof unit['purchasedAtTick'] === 'number' ? unit['purchasedAtTick'] : 0,
        deliveryRemainingTicks: 0,
        deliveryTotalTicks: 0,
        condition: typeof unit['condition'] === 'number' ? unit['condition'] : 100,
        ageDays: typeof unit['ageDays'] === 'number' ? unit['ageDays'] : 0,
        coachCount: 0,
        coupledCoachIds: [],
        formationCars: 0,
        overheatHeat: 0,
        isOverheated: false,
        attachedLocomotiveId: null,
        purchaseCost: coachValue,
        maintenanceRemainingTicks: 0,
        maintenanceTotalTicks: 0,
      };
      assignNumber(coach, 'K3_COACH');
      coach['name'] = coach['fleetNumber'];
      units[coachId] = coach;
      createdIds.push(coachId);
    }
  }

  // 3. Jaga INV-05: bila gerbong lepas membuat slot depo penuh, rangkai ke lokomotif asalnya.
  const looseByDepot = new Map<string, string[]>();
  const unitSlotsByDepot = new Map<string, number>();
  for (const [unitId, unit] of Object.entries(units)) {
    const depotId = typeof unit['depotId'] === 'string' ? unit['depotId'] : '';
    if (!depotId || unit['status'] === 'retired') continue;
    if (unit['category'] === 'coach') {
      if (unit['attachedLocomotiveId'] === null) {
        const list = looseByDepot.get(depotId);
        if (list) list.push(unitId);
        else looseByDepot.set(depotId, [unitId]);
      }
      continue;
    }
    unitSlotsByDepot.set(depotId, (unitSlotsByDepot.get(depotId) ?? 0) + 1);
  }
  for (const [depotId, loose] of looseByDepot) {
    const capacity = depotCapacity.get(depotId);
    if (capacity === undefined) continue;
    const unitSlots = unitSlotsByDepot.get(depotId) ?? 0;
    let overflow =
      unitSlots + Math.ceil(loose.length / COACH_UNITS_PER_DEPOT_SLOT) - capacity;
    if (overflow <= 0) continue;
    // Rangkai gerbong (dari yang paling awal dibuat) ke lokomotif idle di depo yang sama.
    const locos = Object.entries(units)
      .filter(([, unit]) => {
        const modelId = typeof unit['modelId'] === 'string' ? unit['modelId'] : '';
        const spec = FLEET_MODELS[modelId as keyof typeof FLEET_MODELS];
        return (
          spec !== undefined &&
          spec.category === 'diesel' &&
          unit['depotId'] === depotId &&
          unit['status'] === 'idle'
        );
      })
      .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
    for (const coachId of loose.slice().sort()) {
      if (overflow <= 0) break;
      const coach = units[coachId];
      if (!coach) continue;
      for (const [locoId, loco] of locos) {
        const modelId = typeof loco['modelId'] === 'string' ? loco['modelId'] : '';
        const spec = FLEET_MODELS[modelId as keyof typeof FLEET_MODELS];
        const coupled = Array.isArray(loco['coupledCoachIds'])
          ? (loco['coupledCoachIds'] as string[])
          : [];
        if (!spec || coupled.length >= spec.maxCoaches) continue;
        coupled.push(coachId);
        loco['coupledCoachIds'] = coupled;
        loco['coachCount'] = coupled.length;
        coach['attachedLocomotiveId'] = locoId;
        overflow -= 1;
        break;
      }
    }
  }

  return {
    ...raw,
    schemaVersion: 6,
    fleet: {
      units,
      usedStockByModel: isRecord(fleetRaw['usedStockByModel']) ? fleetRaw['usedStockByModel'] : {},
      nextSerialByKey,
      fleetVersion: typeof fleetRaw['fleetVersion'] === 'number' ? fleetRaw['fleetVersion'] : 0,
    },
  };
};

/**
 * Migrasi 6 → 7 (Tahap 4B2): tambah kontainer layanan (`services`) untuk line KRL & dinas KAJJ.
 * Save v6 belum memiliki definisi layanan; kontainer dibuat kosong.
 */
const migration6to7: MigrationFn = (raw) => {
  const servicesRaw = isRecord(raw['services']) ? raw['services'] : null;
  const lines = servicesRaw && isRecord(servicesRaw['lines']) ? servicesRaw['lines'] : {};
  const activeRuns = servicesRaw && isRecord(servicesRaw['activeRuns']) ? servicesRaw['activeRuns'] : {};
  return {
    ...raw,
    schemaVersion: 7,
    services: {
      lines,
      activeRuns,
      nextServiceSeq:
        servicesRaw && typeof servicesRaw['nextServiceSeq'] === 'number' && servicesRaw['nextServiceSeq'] >= 1
          ? Math.round(servicesRaw['nextServiceSeq'])
          : 1,
      serviceVersion:
        servicesRaw && typeof servicesRaw['serviceVersion'] === 'number' ? servicesRaw['serviceVersion'] : 0,
    },
  };
};

/**
 * Migrasi 7 → 8 (Tahap 4B2-FIX): rangkaian gerbong (CoachSet) + tugas langsir (shuntingTasks).
 * Seluruh gerbong lepas lama dikelompokkan per (depotId, modelId) menjadi CoachSet utuh
 * (maks 16 gerbong/set, tie-break fleetNumber) tanpa menghilangkan aset.
 */
const migration7to8: MigrationFn = (raw) => {
  const fleetRaw = isRecord(raw['fleet']) ? raw['fleet'] : {};
  const unitsRaw = isRecord(fleetRaw['units']) ? (fleetRaw['units'] as Record<string, Record<string, unknown>>) : {};
  const existingSets = isRecord(fleetRaw['coachSets'])
    ? { ...(fleetRaw['coachSets'] as Record<string, Record<string, unknown>>) }
    : {};
  const groups = new Map<string, Array<{ id: string; fleetNumber: string }>>();
  for (const unitId of Object.keys(unitsRaw).sort()) {
    const unit = unitsRaw[unitId];
    if (!isRecord(unit) || unit['category'] !== 'coach') continue;
    if (unit['attachedLocomotiveId'] !== null && unit['attachedLocomotiveId'] !== undefined) continue;
    if (typeof unit['coachSetId'] === 'string' && existingSets[unit['coachSetId']]) continue;
    const depotId = typeof unit['depotId'] === 'string' ? unit['depotId'] : '';
    const modelId = typeof unit['modelId'] === 'string' ? unit['modelId'] : '';
    const key = depotId + '|' + modelId;
    const list = groups.get(key);
    const entry = {
      id: unitId,
      fleetNumber: typeof unit['fleetNumber'] === 'string' ? unit['fleetNumber'] : unitId,
    };
    if (list) list.push(entry);
    else groups.set(key, [entry]);
  }
  let seq = 0;
  for (const [key, list] of groups) {
    list.sort((a, b) => (a.fleetNumber < b.fleetNumber ? -1 : a.fleetNumber > b.fleetNumber ? 1 : 0));
    const [depotId, modelId] = key.split('|');
    for (let i = 0; i < list.length; i += 16) {
      const chunk = list.slice(i, i + 16);
      seq += 1;
      const setId = 'cs-mig-' + String(seq);
      const first = chunk[0]?.fleetNumber ?? '';
      const last = chunk[chunk.length - 1]?.fleetNumber ?? '';
      const prefix = modelId === 'K1_COACH' ? 'Rangkaian K1' : 'Rangkaian K3';
      existingSets[setId] = {
        id: setId,
        name: chunk.length > 1 ? prefix + ' ' + first + '–' + last : prefix + ' ' + first,
        depotId,
        modelId,
        coachIds: chunk.map((c) => c.id),
        attachedLocomotiveId: null,
        status: 'idle',
        depotTrackIndex: null,
      };
      for (const c of chunk) {
        const unit = unitsRaw[c.id];
        if (unit) unit['coachSetId'] = setId;
      }
    }
  }
  return {
    ...raw,
    schemaVersion: 8,
    fleet: {
      ...fleetRaw,
      units: unitsRaw,
      coachSets: existingSets,
    },
    shuntingTasks: isRecord(raw['shuntingTasks']) ? raw['shuntingTasks'] : {},
  };
};

/**
 * Migrasi 8 → 9 (Tahap 4B3): field kepatuhan sinyal/kecepatan pada ServiceRun (opsional).
 */
const migration8to9: MigrationFn = (raw) => {
  const servicesRaw = isRecord(raw['services']) ? raw['services'] : {};
  const runsRaw = isRecord(servicesRaw['activeRuns']) ? (servicesRaw['activeRuns'] as Record<string, unknown>) : {};
  const activeRuns: Record<string, unknown> = {};
  for (const [runId, run] of Object.entries(runsRaw)) {
    if (!isRecord(run)) continue;
    activeRuns[runId] = {
      ...run,
      blockingReason: typeof run['blockingReason'] === 'string' ? run['blockingReason'] : null,
      activeSpeedLimitKmh: typeof run['activeSpeedLimitKmh'] === 'number' ? run['activeSpeedLimitKmh'] : null,
      aheadSignalAspect: typeof run['aheadSignalAspect'] === 'string' ? run['aheadSignalAspect'] : null,
      aheadSignalId: typeof run['aheadSignalId'] === 'string' ? run['aheadSignalId'] : null,
      reservedBlockIds: Array.isArray(run['reservedBlockIds']) ? run['reservedBlockIds'] : [],
    };
  }
  return {
    ...raw,
    schemaVersion: 9,
    services: { ...servicesRaw, activeRuns },
  };
};

/** Rantai migrasi: kunci = versi asal, nilai = fungsi ke versi + 1. */
export const MIGRATIONS: Readonly<Record<number, MigrationFn>> = {
  0: migration0to1,
  1: migration1to2,
  2: migration2to3,
  3: migration3to4,
  4: migration4to5,
  5: migration5to6,
  6: migration6to7,
  7: migration7to8,
  8: migration8to9,
};

/** Versi skema saat ini. */
export const CURRENT_SCHEMA_VERSION = SAVE_SCHEMA_VERSION;

/**
 * Jalankan rantai migrasi dari `fromVersion` sampai CURRENT_SCHEMA_VERSION.
 * Mengembalikan state hasil migrasi (atau state asli bila tidak ada migrasi).
 */
export function migrateState(
  rawState: Record<string, unknown>,
  fromVersion: number,
): { state: Record<string, unknown>; migrated: boolean } {
  let current = rawState;
  let migrated = false;
  for (let version = fromVersion; version < CURRENT_SCHEMA_VERSION; version += 1) {
    const migration = MIGRATIONS[version];
    if (migration) {
      current = migration(current);
      migrated = true;
    }
  }
  return { state: current, migrated };
}
