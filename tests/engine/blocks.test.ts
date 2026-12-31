import { describe, expect, it } from 'vitest';
import {
  AUTO_BLOCK_LENGTH_M,
  STATION_PLATFORM_LOOP_MAX_KMH,
  STATION_SIDING_MAX_KMH,
} from '../../src/engine/balance';
import { createNewGame } from '../../src/engine/engine';
import {
  blockModeForSegment,
  createInitialSignalingState,
  ensureSignalingFresh,
  isAutoBlock350Eligible,
  needsBlockRebuild,
  rebuildBlocks,
  splitSegmentBlockRanges,
} from '../../src/engine/signaling/blocks';
import type { Block, GameState, ProbeTrain, Segment, Signal, SignalRoute, Station, TrackNode } from '../../src/engine/types';

function newState(): GameState {
  return createNewGame({ mode: 'Sandbox', difficulty: 'Normal', company: 'Uji Blok', seed: 101 });
}

function node(id: string, lng: number, lat = -6.2): TrackNode {
  return { id, coord: { lng, lat }, kind: 'junction', stationId: null, depotId: null };
}

function seg(id: string, fromNodeId: string, toNodeId: string, overrides: Partial<Segment> = {}): Segment {
  const from = { lng: 106.8, lat: -6.2 };
  const to = { lng: 106.85, lat: -6.2 };
  return {
    id,
    fromNodeId,
    toNodeId,
    from,
    to,
    tracks: 2,
    structure: 'atGrade',
    status: 'active',
    speedClassKmh: 120,
    speedLimitKmh: 120,
    electrified: true,
    lengthM: 1_000,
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
    coord: { lng: 106.8, lat: -6.2 },
    mode: 'KRL',
    status: 'active',
    platformTracks: 2,
    sidingTracks: 1,
    hasThroughTrack: false,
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
    connectedTrackCount: 1,
    ...overrides,
  };
}

/** Tambah segmen; `power` = null (tanpa LAA), true (LAA berdaya), false (LAA mati). */
function addSeg(state: GameState, segment: Segment, power: boolean | null = true): GameState {
  const segLaa =
    power === null
      ? state.segLaa
      : [
          ...state.segLaa,
          {
            id: `laa-${segment.id}`,
            segmentId: segment.id,
            status: 'active' as const,
            installedAtTick: 0,
            constructionProjectId: null,
            powered: power,
          },
        ];
  const nodeIds = new Set([segment.fromNodeId, segment.toNodeId]);
  const existing = new Set(state.nodes.map((n) => n.id));
  const newNodes = [...nodeIds].filter((n) => !existing.has(n)).map((n, i) => node(n, 106.8 + i * 0.05));
  return {
    ...state,
    nodes: [...state.nodes, ...newNodes],
    segments: [...state.segments, segment],
    segLaa,
    networkVersion: state.networkVersion + 1,
    electrificationVersion: state.electrificationVersion + 1,
  };
}

function addStation(state: GameState, st: Station): GameState {
  const existing = new Set(state.nodes.map((n) => n.id));
  const newNodes = st.nodeId && !existing.has(st.nodeId) ? [node(st.nodeId, st.coord.lng, st.coord.lat)] : [];
  return {
    ...state,
    nodes: [...state.nodes, ...newNodes],
    stations: [...state.stations, st],
    stationVersion: state.stationVersion + 1,
  };
}

function assertNoDeadReferences(blocks: ReadonlyArray<Block>, signals: ReadonlyArray<Signal>): void {
  const blockIds = new Set(blocks.map((b) => b.id));
  const signalIds = new Set(signals.map((s) => s.id));
  expect(blockIds.size).toBe(blocks.length);
  expect(signalIds.size).toBe(signals.length);
  for (const b of blocks) {
    for (const sid of b.signalIds) expect(signalIds.has(sid), `block ${b.id} signal ${sid}`).toBe(true);
    for (const t of [...b.nextFwd, ...b.nextBwd]) {
      expect(blockIds.has(t.blockId), `transition block ${t.blockId}`).toBe(true);
      expect(signalIds.has(t.signalId), `transition signal ${t.signalId}`).toBe(true);
    }
  }
  for (const s of signals) {
    if (s.blockId !== null) expect(blockIds.has(s.blockId), `signal ${s.id} block ${s.blockId}`).toBe(true);
    for (const bid of s.governedBlockIds) expect(blockIds.has(bid), `governed ${bid}`).toBe(true);
    for (const bid of s.branchBlockIds) expect(blockIds.has(bid), `branch ${bid}`).toBe(true);
    for (const sid of s.nextSignalIds) expect(signalIds.has(sid), `next signal ${sid}`).toBe(true);
    for (const bid of s.nextBlockIds) expect(bid === '' || blockIds.has(bid), `next block ${bid}`).toBe(true);
  }
}

describe('P3B-2 Pembentuk blok 350 m & topologi sinyal', () => {
  it('state awal: signaling aktif, kosong, kebijakan default & headway ≥ 180 dtk', () => {
    const state = newState();
    expect(state.signaling.enabled).toBe(true);
    expect(state.signaling.blocks).toHaveLength(0);
    expect(state.signaling.signals).toHaveLength(0);
    expect(state.signaling.policies.minHeadwaySec).toBeGreaterThanOrEqual(180);
    expect(state.signaling.policies.priorityOrder).toEqual(['KAJJ', 'KRL']);
    expect(needsBlockRebuild(state)).toBe(false);
    expect(createInitialSignalingState().rebuiltAtNetworkVersion).toBe(-1);
  });

  it('split 350 m: sisa < 100 m digabung, sisanya dipecah 350 m', () => {
    expect(splitSegmentBlockRanges(350)).toEqual([{ startOffsetM: 0, endOffsetM: 350 }]);
    expect(splitSegmentBlockRanges(345)).toEqual([{ startOffsetM: 0, endOffsetM: 345 }]);
    expect(splitSegmentBlockRanges(1_000)).toEqual([
      { startOffsetM: 0, endOffsetM: 350 },
      { startOffsetM: 350, endOffsetM: 700 },
      { startOffsetM: 700, endOffsetM: 1_000 },
    ]);
    expect(splitSegmentBlockRanges(750)).toEqual([
      { startOffsetM: 0, endOffsetM: 350 },
      { startOffsetM: 350, endOffsetM: 750 },
    ]);
    expect(splitSegmentBlockRanges(690)).toEqual([
      { startOffsetM: 0, endOffsetM: 350 },
      { startOffsetM: 350, endOffsetM: 690 },
    ]);
    expect(splitSegmentBlockRanges(800)).toEqual([
      { startOffsetM: 0, endOffsetM: 350 },
      { startOffsetM: 350, endOffsetM: 700 },
      { startOffsetM: 700, endOffsetM: 800 },
    ]);
  });

  it('auto-block-350 hanya untuk tracks === 2 DAN LAA aktif berdaya', () => {
    let state = addSeg(newState(), seg('seg-a', 'n1', 'n2', { tracks: 2 }), true);
    const doublePowered = state.segments[0] as Segment;
    expect(isAutoBlock350Eligible(state, doublePowered)).toBe(true);
    expect(blockModeForSegment(state, doublePowered)).toBe('auto-block-350');

    state = addSeg(state, seg('seg-b', 'n2', 'n3', { tracks: 2 }), false);
    const doubleUnpowered = state.segments[1] as Segment;
    expect(isAutoBlock350Eligible(state, doubleUnpowered)).toBe(false);
    expect(blockModeForSegment(state, doubleUnpowered)).toBe('conventional');

    state = addSeg(state, seg('seg-c', 'n3', 'n4', { tracks: 2, electrified: false }), null);
    const doubleNonLaa = state.segments[2] as Segment;
    expect(isAutoBlock350Eligible(state, doubleNonLaa)).toBe(false);
    expect(blockModeForSegment(state, doubleNonLaa)).toBe('conventional');

    state = addSeg(state, seg('seg-d', 'n4', 'n5', { tracks: 1 }), true);
    const singlePowered = state.segments[3] as Segment;
    expect(isAutoBlock350Eligible(state, singlePowered)).toBe(false);
    expect(blockModeForSegment(state, singlePowered)).toBe('single-track-token');
  });

  it('double + LAA berdaya → blok 350 m per arah (fwd/bwd) + sinyal blok unik', () => {
    const state = addSeg(newState(), seg('seg-a', 'n1', 'n2', { tracks: 2, lengthM: 1_000 }), true);
    const sig = rebuildBlocks(state).signaling;
    const segBlocks = sig.blocks.filter((b) => b.segmentId === 'seg-a');
    expect(segBlocks).toHaveLength(6);
    const fwd = segBlocks.filter((b) => b.lane === 'fwd').sort((a, b) => a.index - b.index);
    const bwd = segBlocks.filter((b) => b.lane === 'bwd').sort((a, b) => a.index - b.index);
    expect(fwd.map((b) => [b.startOffsetM, b.endOffsetM])).toEqual([
      [0, 350],
      [350, 700],
      [700, 1_000],
    ]);
    expect(bwd.map((b) => b.startOffsetM)).toEqual([0, 350, 700]);
    for (const b of [...fwd, ...bwd]) {
      expect(b.blockMode).toBe('auto-block-350');
      expect(b.lengthM).toBeLessThanOrEqual(AUTO_BLOCK_LENGTH_M);
      expect(b.signalIds).toHaveLength(1);
    }
    // Rantai transisi fwd: blok 0 → 1 → 2, tanpa keluar.
    const firstFwd = fwd[0] as Block;
    expect(firstFwd.nextFwd.map((t) => t.blockId)).toEqual([fwd[1]?.id]);
    expect(fwd[2]?.nextFwd).toEqual([]);
    expect(firstFwd.nextBwd).toEqual([]);
    expect(sig.blocksBySegment['seg-a']).toHaveLength(6);
    assertNoDeadReferences(sig.blocks, sig.signals);
  });

  it('single track → single-track-token, satu blok both, sinyal fwd & bwd, seksi token', () => {
    const state = addSeg(newState(), seg('seg-s', 'n1', 'n2', { tracks: 1, lengthM: 2_000 }), true);
    const sig = rebuildBlocks(state).signaling;
    const blocks = sig.blocks.filter((b) => b.segmentId === 'seg-s');
    expect(blocks).toHaveLength(1);
    const block = blocks[0] as Block;
    expect(block.blockMode).toBe('single-track-token');
    expect(block.lane).toBe('both');
    expect(block.lengthM).toBe(2_000);
    expect(block.signalIds).toHaveLength(2);
    expect(sig.singleTrackSections).toHaveLength(1);
    const section = sig.singleTrackSections[0];
    expect(section?.segmentId).toBe('seg-s');
    expect(section?.blockId).toBe(block.id);
    expect(section?.tokenOwnerTrainId).toBeNull();
    assertNoDeadReferences(sig.blocks, sig.signals);
  });

  it('double non-LAA / LAA mati → conventional 1 blok per arah', () => {
    const state = addSeg(newState(), seg('seg-c1', 'n1', 'n2', { tracks: 2, lengthM: 1_000, electrified: false }), null);
    const state2 = addSeg(state, seg('seg-c2', 'n2', 'n3', { tracks: 2, lengthM: 1_000 }), false);
    const sig = rebuildBlocks(state2).signaling;
    for (const id of ['seg-c1', 'seg-c2']) {
      const blocks = sig.blocks.filter((b) => b.segmentId === id);
      expect(blocks).toHaveLength(2);
      for (const b of blocks) {
        expect(b.blockMode).toBe('conventional');
        expect(b.lengthM).toBe(1_000);
      }
    }
    expect(sig.singleTrackSections).toHaveLength(0);
    assertNoDeadReferences(sig.blocks, sig.signals);
  });

  it('topologi stasiun: peron 40, siding 30, entry/through/exit + blok lurus, tanpa dead-reference', () => {
    let state = addSeg(newState(), seg('seg-1', 'n1', 'n2', { tracks: 2, lengthM: 700 }), true);
    state = addSeg(state, seg('seg-2', 'n2', 'n3', { tracks: 2, lengthM: 700 }), true);
    state = addStation(state, station('st-1', 'n2', { hasThroughTrack: true, sidingTracks: 2, platformTracks: 4 }));
    const sig = rebuildBlocks(state).signaling;
    const topo = sig.stationTopologies['st-1'];
    expect(topo).toBeDefined();
    if (!topo) return;
    expect(topo.hasThroughTrack).toBe(true);
    expect(topo.throughBlockIds).toHaveLength(2);
    // Kapasitas patch: 4 jalur peron → 4 blok peron (2 per lajur) & 4 sinyal keluar.
    expect(topo.platformBlockIds).toHaveLength(4);
    expect(topo.platformTrackCount).toBe(4);
    expect(topo.sidingBlockIds).toHaveLength(2);
    expect(topo.entrySignalIds).toHaveLength(2);
    expect(topo.throughSignalIds).toHaveLength(2);
    expect(topo.exitSignalIds).toHaveLength(4);
    expect(topo.runningHand === 'right' || topo.runningHand === 'left').toBe(true);
    expect(topo.speedBoards.length).toBeGreaterThanOrEqual(3);

    const platformBlocks = sig.blocks.filter((b) => b.stationId === 'st-1' && b.kind === 'platform');
    const throughBlocks = sig.blocks.filter((b) => b.stationId === 'st-1' && b.kind === 'through');
    const sidingBlocks = sig.blocks.filter((b) => b.stationId === 'st-1' && b.kind === 'siding');
    expect(platformBlocks.every((b) => b.speedLimitKmh === STATION_PLATFORM_LOOP_MAX_KMH)).toBe(true);
    expect(platformBlocks.every((b) => b.speedLimitKmh < 50)).toBe(true);
    expect(sidingBlocks.every((b) => b.speedLimitKmh === STATION_SIDING_MAX_KMH)).toBe(true);
    expect(sidingBlocks.every((b) => b.speedLimitKmh < 50)).toBe(true);
    expect(throughBlocks.every((b) => b.speedLimitKmh >= STATION_PLATFORM_LOOP_MAX_KMH)).toBe(true);

    const entryFwd = sig.signals.find((s) => s.id === 'sig-entry-st-1-fwd');
    expect(entryFwd?.kind).toBe('entry');
    // Lajur fwd stasiun 4 jalur: 2 blok peron + 1 blok lurus → 3 cabang, kaskade ke 2 exit + through.
    expect(entryFwd?.branchBlockIds).toHaveLength(3);
    expect(entryFwd?.nextSignalIds).toHaveLength(3);
    expect(entryFwd?.nextSignalIds).toEqual(
      expect.arrayContaining(['sig-exit-st-1-fwd', 'sig-exit-st-1-fwd-1', 'sig-through-st-1-fwd']),
    );

    const exitFwd = sig.signals.find((s) => s.id === 'sig-exit-st-1-fwd');
    expect(exitFwd?.kind).toBe('exit');
    expect(exitFwd?.blockId).toBe('blk-seg-2-fwd-0');
    // 4B3-FIX5: tiang Sinyal keluar berdiri di UJUNG PERON → blok yang dijaga adalah blok
    // PERTAMA SETELAH peron (blok 1), bukan blok 0 yang bertumpang-tindih dengan blok
    // peron. (Tanpa ini Sinyal keluar/langsung ikut merah begitu kepala melewati Sinyal masuk.)
    expect(exitFwd?.governedBlockIds).toEqual(['blk-seg-2-fwd-1']);

    const throughFwd = sig.signals.find((s) => s.id === 'sig-through-st-1-fwd');
    expect(throughFwd?.kind).toBe('through');
    expect(throughFwd?.blockId).toBe('blk-seg-2-fwd-0');

    // Transisi blok segmen masuk (bwd menuju stasiun dari seg-1 arah fwd) → blok stasiun via entry.
    const lastFwd = sig.blocks.find((b) => b.id === 'blk-seg-1-fwd-1');
    expect(lastFwd?.nextFwd).toHaveLength(1);
    expect(lastFwd?.nextFwd[0]?.blockId).toBe('blk-st-1-through-fwd');
    expect(lastFwd?.nextFwd[0]?.signalId).toBe('sig-entry-st-1-fwd');

    // Papan kecepatan: peron 40, siding 30.
    const boards = sig.speedBoards;
    expect(boards.some((b) => b.anchorKind === 'station-loop' && b.speedKmh === 40)).toBe(true);
    expect(boards.some((b) => b.anchorKind === 'siding' && b.speedKmh === 30)).toBe(true);
    expect(boards.some((b) => b.anchorKind === 'segment' && b.refId === 'seg-1')).toBe(true);
    expect(new Set(boards.map((b) => b.id)).size).toBe(boards.length);

    assertNoDeadReferences(sig.blocks, sig.signals);
  });

  it('stasiun tanpa jalur lurus: hanya blok peron & entry 1 cabang; ujung buffer → sinyal keluar merah', () => {
    let state = addSeg(newState(), seg('seg-1', 'n1', 'n2', { tracks: 1, lengthM: 800 }), null);
    state = addStation(state, station('st-x', 'n2', { hasThroughTrack: false, sidingTracks: 0, platformTracks: 2 }));
    const sig = rebuildBlocks(state).signaling;
    const topo = sig.stationTopologies['st-x'];
    expect(topo?.hasThroughTrack).toBe(false);
    expect(topo?.throughBlockIds).toHaveLength(0);
    expect(topo?.platformBlockIds).toHaveLength(2);
    const entry = sig.signals.find((s) => s.id === 'sig-entry-st-x-fwd');
    expect(entry?.branchBlockIds).toEqual(['blk-st-x-platform-fwd']);
    expect(entry?.nextSignalIds).toEqual(['sig-exit-st-x-fwd']);
    // Tidak ada segmen keluar dari st-x → sinyal keluar tidak melindungi blok apa pun (buffer).
    const exit = sig.signals.find((s) => s.id === 'sig-exit-st-x-fwd');
    expect(exit?.blockId).toBeNull();
    expect(exit?.governedBlockIds).toEqual([]);
    assertNoDeadReferences(sig.blocks, sig.signals);
  });

  it('rebuild otomatis saat networkVersion / stationVersion / electrificationVersion berubah', () => {
    let state = addSeg(newState(), seg('seg-a', 'n1', 'n2', { tracks: 2, lengthM: 1_000 }), true);
    state = rebuildBlocks(state);
    const firstVersion = state.signaling.version;
    expect(needsBlockRebuild(state)).toBe(false);
    expect(ensureSignalingFresh(state)).toBe(state);

    // Ubah tracks → 1 lalu bump networkVersion.
    const mutated: GameState = {
      ...state,
      segments: state.segments.map((s) => (s.id === 'seg-a' ? { ...s, tracks: 1 as const } : s)),
      networkVersion: state.networkVersion + 1,
    };
    expect(needsBlockRebuild(mutated)).toBe(true);
    const rebuilt = ensureSignalingFresh(mutated);
    expect(rebuilt.signaling.version).toBe(firstVersion + 1);
    expect(rebuilt.signaling.blocks.filter((b) => b.segmentId === 'seg-a')).toHaveLength(1);
    expect(rebuilt.signaling.singleTrackSections).toHaveLength(1);
    expect(needsBlockRebuild(rebuilt)).toBe(false);

    // Bump stationVersion → rebuild.
    const stChanged: GameState = { ...rebuilt, stationVersion: rebuilt.stationVersion + 1 };
    expect(needsBlockRebuild(stChanged)).toBe(true);
    const rebuilt2 = ensureSignalingFresh(stChanged);
    expect(rebuilt2.signaling.version).toBe(firstVersion + 2);

    // Bump electrificationVersion (LAA mati) → kembali conventional.
    const unpowered: GameState = {
      ...rebuilt2,
      segments: rebuilt2.segments.map((s) => (s.id === 'seg-a' ? { ...s, tracks: 2 as const } : s)),
      segLaa: rebuilt2.segLaa.map((l) => ({ ...l, powered: false })),
      networkVersion: rebuilt2.networkVersion + 1,
      electrificationVersion: rebuilt2.electrificationVersion + 1,
    };
    const rebuilt3 = ensureSignalingFresh(unpowered);
    expect(rebuilt3.signaling.singleTrackSections).toHaveLength(0);
    expect(rebuilt3.signaling.blocks.filter((b) => b.segmentId === 'seg-a')).toHaveLength(2);
    expect(rebuilt3.signaling.blocks.every((b) => b.segmentId !== 'seg-a' || b.blockMode === 'conventional')).toBe(true);
  });

  it('rekonsiliasi pasca-rebuild: rute & kereta pada blok hilang dibatalkan/berhenti aman, token dilepas', () => {
    let state = addSeg(newState(), seg('seg-a', 'n1', 'n2', { tracks: 1, lengthM: 800 }), null);
    state = addSeg(state, seg('seg-b', 'n2', 'n3', { tracks: 1, lengthM: 800 }), null);
    state = rebuildBlocks(state);
    const blockA = state.signaling.blocks.find((b) => b.segmentId === 'seg-a') as Block;
    const blockB = state.signaling.blocks.find((b) => b.segmentId === 'seg-b') as Block;

    const route: SignalRoute = {
      id: 'route-p1',
      trainId: 'probe-1',
      steps: [
        { blockId: blockA.id, direction: 1, signalId: blockA.signalIds[0] ?? '' },
        { blockId: blockB.id, direction: 1, signalId: blockB.signalIds[0] ?? '' },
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
    const probe: ProbeTrain = {
      id: 'probe-1',
      name: 'Uji 1',
      propulsion: 'electric',
      serviceClass: 'KRL',
      trainLengthM: 100,
      maxSpeedKmh: 120,
      routeId: 'route-p1',
      blockId: blockA.id,
      offsetM: 100,
      direction: 1,
      speedMs: 10,
      status: 'running',
      enteredBlockAtTick: 0,
      waitedTicks: 0,
      totalDistanceM: 100,
      spadCount: 0,
      createdAtTick: 0,
    };
    const withProbe: GameState = {
      ...state,
      signaling: {
        ...state.signaling,
        routes: [route],
        testProbes: [probe],
        singleTrackSections: state.signaling.singleTrackSections.map((s) =>
          s.segmentId === 'seg-a' ? { ...s, tokenOwnerTrainId: 'probe-1', tokenAcquiredAtTick: 0 } : s,
        ),
      },
    };

    // Rebuild tanpa perubahan struktur → rute, probe, dan token owner dipertahankan.
    const same = rebuildBlocks(withProbe);
    expect(same.signaling.routes[0]?.status).toBe('active');
    expect(same.signaling.testProbes).toHaveLength(1);
    expect(same.signaling.singleTrackSections.find((s) => s.segmentId === 'seg-a')?.tokenOwnerTrainId).toBe('probe-1');

    // Seg-b dihapus (networkVersion naik) → blok seg-b hilang → rute dibatalkan, probe berhenti aman, token dilepas.
    const removed: GameState = {
      ...withProbe,
      segments: withProbe.segments.filter((s) => s.id !== 'seg-b'),
      networkVersion: withProbe.networkVersion + 1,
    };
    const after = rebuildBlocks(removed);
    expect(after.signaling.routes[0]?.status).toBe('cancelled');
    expect(after.signaling.routes[0]?.reservedUpToIndex).toBeLessThan(after.signaling.routes[0]?.firstReservedIndex ?? 0);
    expect(after.signaling.testProbes).toHaveLength(1);
    expect(after.signaling.testProbes[0]?.status).toBe('stopped');
    expect(after.signaling.testProbes[0]?.speedMs).toBe(0);
    expect(after.signaling.singleTrackSections.find((s) => s.segmentId === 'seg-a')?.tokenOwnerTrainId).toBeNull();
  });

  it('dua probe pada blok yang sama pasca-rebuild: deterministik id kecil menang', () => {
    let state = addSeg(newState(), seg('seg-a', 'n1', 'n2', { tracks: 1, lengthM: 800 }), null);
    state = rebuildBlocks(state);
    const block = state.signaling.blocks[0] as Block;
    const mk = (id: string): { route: SignalRoute; probe: ProbeTrain } => ({
      route: {
        id: `route-${id}`,
        trainId: id,
        steps: [{ blockId: block.id, direction: 1, signalId: block.signalIds[0] ?? '' }],
        status: 'active',
        priorityClass: 'KRL',
        requestedAtTick: 0,
        grantedAtTick: 0,
        resolvedAtTick: null,
        currentIndex: 0,
        firstReservedIndex: 0,
        reservedUpToIndex: 0,
        reason: null,
      },
      probe: {
        id,
        name: id,
        propulsion: 'electric',
        serviceClass: 'KRL',
        trainLengthM: 100,
        maxSpeedKmh: 120,
        routeId: `route-${id}`,
        blockId: block.id,
        offsetM: 50,
        direction: 1,
        speedMs: 5,
        status: 'running',
        enteredBlockAtTick: 0,
        waitedTicks: 0,
        totalDistanceM: 50,
        spadCount: 0,
        createdAtTick: 0,
      },
    });
    const a = mk('probe-a');
    const b = mk('probe-b');
    const withTwo: GameState = {
      ...state,
      signaling: { ...state.signaling, routes: [a.route, b.route], testProbes: [b.probe, a.probe] },
    };
    const after = rebuildBlocks(withTwo);
    expect(after.signaling.testProbes.map((p) => p.id)).toEqual(['probe-a']);
    expect(after.signaling.routes.find((r) => r.id === 'route-probe-a')?.status).toBe('active');
    expect(after.signaling.routes.find((r) => r.id === 'route-probe-b')?.status).toBe('cancelled');
  });
});
