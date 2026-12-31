import { describe, expect, it } from 'vitest';
import { createNewGame } from '../../src/engine/engine';
import {
  computeAllSignalAspects,
  computeSignalAspect,
  computeSignalView,
  evaluateSignalAspect,
} from '../../src/engine/signaling/aspects';
import { rebuildBlocks } from '../../src/engine/signaling/blocks';
import type {
  Block,
  GameState,
  ProbeTrain,
  Segment,
  SignalDegradedArea,
  SignalRoute,
  Station,
} from '../../src/engine/types';

function newState(): GameState {
  return createNewGame({ mode: 'Sandbox', difficulty: 'Normal', company: 'Uji Aspek', seed: 202 });
}

function seg(id: string, fromNodeId: string, toNodeId: string, overrides: Partial<Segment> = {}): Segment {
  return {
    id,
    fromNodeId,
    toNodeId,
    from: { lng: 106.8, lat: -6.2 },
    to: { lng: 106.85, lat: -6.2 },
    tracks: 2,
    structure: 'atGrade',
    status: 'active',
    speedClassKmh: 120,
    speedLimitKmh: 120,
    electrified: true,
    lengthM: 700,
    buildCost: 1,
    terrainMix: [],
    constructionProjectId: null,
    builtAtTick: 0,
    connectedToStation: false,
    usable: true,
    capacityFactor: 1,
    satisfactionPenaltyPerDay: 0,
    upgrade: null,
    ...overrides,
  };
}

function station(id: string, nodeId: string, overrides: Partial<Station> = {}): Station {
  return {
    id,
    name: `Stasiun ${id}`,
    coord: { lng: 106.85, lat: -6.2 },
    mode: 'KRL',
    status: 'active',
    platformTracks: 2,
    sidingTracks: 0,
    hasThroughTrack: true,
    platformPolicy: 'auto',
    upgrades: [],
    condition: 100,
    atClosureRisk: false,
    comfort: 60,
    buildCost: 1,
    builtAtTick: 0,
    constructionProjectId: null,
    upgradingProjectId: null,
    nodeId,
    connectedTrackCount: 2,
    ...overrides,
  };
}

function buildLine(): GameState {
  const base = newState();
  const segA = seg('seg-a', 'n1', 'n2');
  const segB = seg('seg-b', 'n2', 'n3');
  const withSegs: GameState = {
    ...base,
    nodes: [
      { id: 'n1', coord: { lng: 106.75, lat: -6.2 }, kind: 'junction', stationId: null, depotId: null },
      { id: 'n2', coord: { lng: 106.85, lat: -6.2 }, kind: 'junction', stationId: null, depotId: null },
      { id: 'n3', coord: { lng: 106.95, lat: -6.2 }, kind: 'junction', stationId: null, depotId: null },
    ],
    segments: [segA, segB],
    segLaa: [segA, segB].map((s) => ({
      id: `laa-${s.id}`,
      segmentId: s.id,
      status: 'active' as const,
      installedAtTick: 0,
      constructionProjectId: null,
      powered: true,
    })),
    networkVersion: base.networkVersion + 1,
    electrificationVersion: base.electrificationVersion + 1,
  };
  return rebuildBlocks(withSegs);
}

function probeOn(blockId: string, id = 'probe-1'): ProbeTrain {
  return {
    id,
    name: id,
    propulsion: 'electric',
    serviceClass: 'KRL',
    trainLengthM: 100,
    maxSpeedKmh: 120,
    routeId: `route-${id}`,
    blockId,
    offsetM: 50,
    direction: 1,
    speedMs: 0,
    status: 'stopped',
    enteredBlockAtTick: 0,
    waitedTicks: 0,
    totalDistanceM: 50,
    spadCount: 0,
    createdAtTick: 0,
  };
}

function withProbes(state: GameState, probes: ReadonlyArray<ProbeTrain>): GameState {
  return { ...state, signaling: { ...state.signaling, testProbes: probes } };
}

function blockOf(state: GameState, id: string): Block {
  const block = state.signaling.blocks.find((b) => b.id === id);
  if (!block) throw new Error(`missing block ${id}`);
  return block;
}

describe('P3B-3 Aspek sinyal murni & kaskade 350 m', () => {
  it('semua sinyal hijau saat blok bebas kecuali blok terakhir (ujung buffer → kuning); aspek tidak disimpan di state', () => {
    const state = buildLine();
    const view = computeSignalView(state);
    expect(Object.keys(view).sort()).toEqual(state.signaling.signals.map((s) => s.id).sort());
    // Sinyal blok terakhir tiap arah tidak punya B2 (ujung buffer) → kuning; sisanya hijau.
    expect(view['sig-blk-seg-b-fwd-1']).toBe('yellow');
    expect(view['sig-blk-seg-a-bwd-1']).toBe('yellow');
    for (const [id, aspect] of Object.entries(view)) {
      if (id === 'sig-blk-seg-b-fwd-1' || id === 'sig-blk-seg-a-bwd-1') continue;
      expect(aspect, id).toBe('green');
    }
    // Tidak ada field `aspect` yang tersimpan pada sinyal.
    for (const sig of state.signaling.signals) {
      expect('aspect' in sig).toBe(false);
    }
    const all = computeAllSignalAspects(state);
    expect(all['sig-blk-seg-a-fwd-0']?.maxSpeedKmh).toBe(120);
    expect(all['sig-blk-seg-a-fwd-0']?.stopRequired).toBe(false);
  });

  it('kaskade: blok terisi → sinyal pelindung merah, sinyal sebelumnya kuning', () => {
    const state0 = buildLine();
    const state = withProbes(state0, [probeOn('blk-seg-b-fwd-0')]);
    // Sinyal blok yang dilindungi langsung merah.
    expect(computeSignalAspect(state, 'sig-blk-seg-b-fwd-0')).toBe('red');
    const detailRed = evaluateSignalAspect(state, 'sig-blk-seg-b-fwd-0');
    expect(detailRed.reason).toBe('block-occupied');
    expect(detailRed.stopRequired).toBe(true);
    expect(detailRed.maxSpeedKmh).toBe(0);
    // Sinyal sebelumnya (blok terakhir seg-a) → kuning karena sinyal berikutnya merah.
    expect(computeSignalAspect(state, 'sig-blk-seg-a-fwd-1')).toBe('yellow');
    const detailYellow = evaluateSignalAspect(state, 'sig-blk-seg-a-fwd-1');
    expect(detailYellow.reason).toBe('next-red');
    expect(detailYellow.nextRedSignalId).toBe('sig-blk-seg-b-fwd-0');
    // Kaskade 350 m: B_n = merah, B_{n-1} = kuning, B_{n-2} = hijau (S_next kuning → hijau).
    expect(computeSignalAspect(state, 'sig-blk-seg-a-fwd-0')).toBe('green');
    // Blok terakhir jalur (tanpa B2) tetap kuning karena ujung buffer.
    expect(computeSignalAspect(state, 'sig-blk-seg-b-fwd-1')).toBe('yellow');
    // Arah berlawanan tidak terpengaruh.
    expect(computeSignalAspect(state, 'sig-blk-seg-b-bwd-0')).toBe('green');
  });

  it('4B3-FIX4 head sets red: okupansi kepala sendiri memerahkan sinyal blok; kunci rute sendiri tidak', () => {
    const state0 = buildLine();
    const state = withProbes(state0, [probeOn('blk-seg-b-fwd-0', 'probe-self')]);
    expect(computeSignalAspect(state, 'sig-blk-seg-b-fwd-0')).toBe('red');
    // HEAD SETS RED: begitu kepala berada di blok, sinyal pelindung langsung merah
    // (termasuk untuk kereta itu sendiri) — tidak menunggu ekor/dwelling.
    expect(computeSignalAspect(state, 'sig-blk-seg-b-fwd-0', { trainId: 'probe-self' })).toBe('red');
    expect(computeSignalAspect(state, 'sig-blk-seg-b-fwd-0', { trainId: 'probe-other' })).toBe('red');
  });

  it('kunci rute aktif kereta lain memerahkan sinyal; ignoreRoutes mengabaikannya', () => {
    const state0 = buildLine();
    const route: SignalRoute = {
      id: 'route-x',
      trainId: 'probe-x',
      steps: [
        { blockId: 'blk-seg-a-fwd-0', direction: 1, signalId: 'sig-blk-seg-a-fwd-0' },
        { blockId: 'blk-seg-a-fwd-1', direction: 1, signalId: 'sig-blk-seg-a-fwd-1' },
      ],
      status: 'active',
      priorityClass: 'KRL',
      requestedAtTick: 0,
      grantedAtTick: 0,
      resolvedAtTick: null,
      currentIndex: 0,
      firstReservedIndex: 0,
      reservedUpToIndex: 1,
      reason: null,
    };
    const state: GameState = { ...state0, signaling: { ...state0.signaling, routes: [route] } };
    expect(computeSignalAspect(state, 'sig-blk-seg-a-fwd-1')).toBe('red');
    expect(computeSignalAspect(state, 'sig-blk-seg-a-fwd-1', { trainId: 'probe-x' })).toBe('green');
    expect(computeSignalAspect(state, 'sig-blk-seg-a-fwd-1', { ignoreRoutes: true })).toBe('green');
  });

  it('powerOut: KRL merah/berhenti; KAJJ diesel lewat dengan batas 40 km/j', () => {
    const state0 = buildLine();
    const state: GameState = {
      ...state0,
      segLaa: state0.segLaa.map((l) => (l.segmentId === 'seg-b' ? { ...l, powered: false } : l)),
    };
    const sigId = 'sig-blk-seg-b-fwd-1';
    const krl = evaluateSignalAspect(state, sigId, { trainClass: 'KRL' });
    expect(krl.aspect).toBe('red');
    expect(krl.reason).toBe('power-out-krl');
    expect(krl.stopRequired).toBe(true);
    expect(krl.maxSpeedKmh).toBe(0);
    expect(krl.powerOut).toBe(true);

    const diesel = evaluateSignalAspect(state, sigId, { trainClass: 'KAJJ' });
    // Blok terakhir jalur tanpa sinyal penerus → kuning (ujung buffer), daya padam tidak menghentikan KAJJ.
    expect(diesel.aspect).toBe('yellow');
    expect(diesel.powerOut).toBe(true);
    expect(diesel.maxSpeedKmh).toBe(40);
    expect(diesel.stopRequired).toBe(false);
    // Sinyal di segmen berdaya: bagi KRL, sinyal berikutnya (di segmen padam) merah → kuning.
    expect(computeSignalAspect(state, 'sig-blk-seg-a-fwd-1')).toBe('yellow');
    // Bagi KAJJ diesel, sinyal berikutnya tetap hijau → sinyal ini hijau.
    expect(computeSignalAspect(state, 'sig-blk-seg-a-fwd-1', { trainClass: 'KAJJ' })).toBe('green');
  });

  it('signalDegraded: hijau turun ke kuning, batas 40 km/j; area selesai → hijau lagi', () => {
    const state0 = buildLine();
    const area: SignalDegradedArea = {
      id: 'sd-1',
      areaId: 'area-seg-b',
      affectedSegmentIds: ['seg-b'],
      startedTick: 0,
      endsTick: 7200,
      durationTicks: 7200,
      repairCost: 50_000_000_000,
      status: 'active',
      resolvedTick: null,
      testTriggered: true,
    };
    const state: GameState = { ...state0, signaling: { ...state0.signaling, signalDegradedAreas: [area] } };
    const degraded = evaluateSignalAspect(state, 'sig-blk-seg-b-fwd-1');
    expect(degraded.aspect).toBe('yellow');
    expect(degraded.reason).toBe('signal-degraded');
    expect(degraded.maxSpeedKmh).toBe(40);
    expect(degraded.signalDegraded).toBe(true);
    // Blok terisi tetap merah (gangguan tidak menimpa merah).
    const occupied = withProbes(state, [probeOn('blk-seg-b-fwd-1')]);
    expect(computeSignalAspect(occupied, 'sig-blk-seg-b-fwd-1')).toBe('red');
    // Area resolved → kembali hijau.
    const resolved: GameState = {
      ...state,
      signaling: {
        ...state.signaling,
        signalDegradedAreas: [{ ...area, status: 'resolved', resolvedTick: 100 }],
      },
    };
    expect(computeSignalAspect(resolved, 'sig-blk-seg-b-fwd-0')).toBe('green');
  });

  it('stasiun: Exit/Langsung merah → Entry kuning; semua cabang terblokir → Entry merah', () => {
    const base = buildLine();
    const st = station('st-1', 'n2');
    const withStation: GameState = {
      ...base,
      stations: [st],
      stationVersion: base.stationVersion + 1,
    };
    const state = rebuildBlocks(withStation);
    // Semua bebas → entry hijau.
    expect(computeSignalAspect(state, 'sig-entry-st-1-fwd')).toBe('green');

    // 4B3-FIX5: tiang Sinyal keluar berdiri di ujung peron → yang dijaga adalah blok PERTAMA
    // SETELAH peron (blok 1 seg-b). Blok 0 (0–350 m) adalah badan peron itu sendiri.
    const occupiedOut = withProbes(state, [probeOn('blk-seg-b-fwd-1')]);
    expect(computeSignalAspect(occupiedOut, 'sig-exit-st-1-fwd')).toBe('red');
    expect(computeSignalAspect(occupiedOut, 'sig-through-st-1-fwd')).toBe('red');
    const entryYellow = evaluateSignalAspect(occupiedOut, 'sig-entry-st-1-fwd');
    expect(entryYellow.aspect).toBe('yellow');
    expect(entryYellow.reason).toBe('exit-red');
    expect(entryYellow.nextRedSignalId).toBe('sig-exit-st-1-fwd');

    // Kedua cabang (platform & through) terisi → entry merah.
    const bothOccupied = withProbes(state, [
      probeOn('blk-st-1-platform-fwd', 'p-a'),
      probeOn('blk-st-1-through-fwd', 'p-b'),
    ]);
    expect(computeSignalAspect(bothOccupied, 'sig-entry-st-1-fwd')).toBe('red');

    // Hanya satu cabang terblokir & blok keluar bebas → cabang lain tetap bisa hijau → entry hijau.
    const oneBranchOccupied = withProbes(state, [probeOn('blk-st-1-platform-fwd')]);
    expect(computeSignalAspect(oneBranchOccupied, 'sig-entry-st-1-fwd')).toBe('green');
  });

  it('sinyal keluar tanpa blok keluar (buffer) selalu merah', () => {
    const base = buildLine();
    const st = station('st-end', 'n3', { hasThroughTrack: false, connectedTrackCount: 1 });
    const state = rebuildBlocks({ ...base, stations: [st], stationVersion: base.stationVersion + 1 });
    const exit = evaluateSignalAspect(state, 'sig-exit-st-end-fwd');
    expect(exit.aspect).toBe('red');
    expect(exit.reason).toBe('buffer');
    expect(exit.stopRequired).toBe(true);
    // Sinyal tidak dikenal → merah aman.
    expect(computeSignalAspect(state, 'sig-tidak-ada')).toBe('red');
  });

  it('blok kosong pada segmen terakhir tanpa B2 (ujung buffer) → kuning (bukan hijau)', () => {
    const state = buildLine();
    expect(blockOf(state, 'blk-seg-b-fwd-1').nextFwd).toEqual([]);
    const detail = evaluateSignalAspect(state, 'sig-blk-seg-b-fwd-1');
    expect(detail.aspect).toBe('yellow');
    expect(detail.reason).toBe('buffer-ahead');
    expect(detail.stopRequired).toBe(false);
  });

  it('kaskade eksplisit 3-aspek per 350 m: B_n merah → B_{n-1} kuning → B_{n-2} hijau', () => {
    const state0 = buildLine();
    const state = withProbes(state0, [probeOn('blk-seg-b-fwd-0')]);
    expect(computeSignalAspect(state, 'sig-blk-seg-b-fwd-0')).toBe('red');
    expect(computeSignalAspect(state, 'sig-blk-seg-a-fwd-1')).toBe('yellow');
    expect(computeSignalAspect(state, 'sig-blk-seg-a-fwd-0')).toBe('green');
    // Konteks propulsi: 'electric' = KRL, 'diesel' = KAJJ.
    expect(evaluateSignalAspect(state, 'sig-blk-seg-a-fwd-1', { propulsion: 'electric' }).aspect).toBe('yellow');
  });

  it('konteks targetRouteId: sinyal di luar rute aktif kereta bernilai merah', () => {
    const state0 = buildLine();
    const route: SignalRoute = {
      id: 'route-target',
      trainId: 'probe-t',
      steps: [
        { blockId: 'blk-seg-a-fwd-0', direction: 1, signalId: 'sig-blk-seg-a-fwd-0' },
        { blockId: 'blk-seg-a-fwd-1', direction: 1, signalId: 'sig-blk-seg-a-fwd-1' },
      ],
      status: 'active',
      priorityClass: 'KRL',
      requestedAtTick: 0,
      grantedAtTick: 0,
      resolvedAtTick: null,
      currentIndex: 0,
      firstReservedIndex: 0,
      reservedUpToIndex: 1,
      reason: null,
    };
    const state: GameState = { ...state0, signaling: { ...state0.signaling, routes: [route] } };
    expect(computeSignalAspect(state, 'sig-blk-seg-a-fwd-1', { targetRouteId: 'route-target' })).toBe('green');
    expect(computeSignalAspect(state, 'sig-blk-seg-b-fwd-0', { targetRouteId: 'route-target' })).toBe('red');
    expect(computeSignalAspect(state, 'sig-blk-seg-a-fwd-1', { targetRouteId: 'route-tidak-ada' })).toBe('red');
  });

  it('stasiun terminus: sinyal masuk tanpa pendekat & keluar/langsung ke ujung buntu wajib merah', () => {
    const base = newState();
    const segIn = seg('seg-in', 'n-1', 'n-2', { lengthM: 1_400 });
    const st = station('st-t', 'n-2', { coord: { lng: 106.85, lat: -6.2 }, hasThroughTrack: true });
    const state = rebuildBlocks({
      ...base,
      segments: [segIn],
      stations: [st],
      // LAA berdaya → segmen double terpecah menjadi blok auto-block-350 (4 blok per lajur).
      segLaa: [
        {
          id: 'laa-seg-in',
          segmentId: 'seg-in',
          status: 'active',
          installedAtTick: 0,
          constructionProjectId: null,
          powered: true,
          distanceToGarduM: 0,
        },
      ],
      networkVersion: base.networkVersion + 1,
      stationVersion: base.stationVersion + 1,
    });
    // Rel hanya ada di sisi barat (datang sebagai fwd, keluar sebagai bwd).
    // Sisi timur (ujung buntu) tidak punya rel keluar maupun pendekat masuk.
    expect(computeSignalAspect(state, 'sig-exit-st-t-fwd')).toBe('red');
    expect(computeSignalAspect(state, 'sig-through-st-t-fwd')).toBe('red');
    expect(computeSignalAspect(state, 'sig-entry-st-t-bwd')).toBe('red');
    // Sisi yang punya rel: entry fwd kuning karena exit/through fwd merah (kaskade buffer); keluar bwd hijau.
    expect(computeSignalAspect(state, 'sig-entry-st-t-fwd')).toBe('yellow');
    expect(computeSignalAspect(state, 'sig-exit-st-t-bwd')).toBe('green');
    expect(computeSignalAspect(state, 'sig-through-st-t-bwd')).toBe('green');
    // Tidak boleh ada satu pun sinyal stasiun di stasiun terminus bernilai hijau mengarah ke buffer.
    const snapView = computeSignalView(state);
    expect(snapView['sig-exit-st-t-fwd']).not.toBe('green');
    expect(snapView['sig-through-st-t-fwd']).not.toBe('green');
    expect(snapView['sig-entry-st-t-bwd']).not.toBe('green');
  });
});
