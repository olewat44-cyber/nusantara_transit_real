import { describe, expect, it } from 'vitest';
import type { Command, Phase3BCommandPayload } from '../../src/engine/commands';
import { computeLaaPower } from '../../src/engine/electrification/power';
import { applyCommand, createNewGame, tick } from '../../src/engine/engine';
import { buildSignalingSnapshot } from '../../src/engine/snapshot';
import { rebuildBlocks } from '../../src/engine/signaling/blocks';
import type {
  Coord,
  Gardu,
  GameState,
  SegLaa,
  Segment,
  Station,
  TrackNode,
} from '../../src/engine/types';
import {
  PPKA_MAX_HEADWAY_SEC,
  PPKA_MIN_HEADWAY_SEC,
  buildCorridorLayout,
  buildPpkaLayout,
  buildSingleTrackLayout,
  buildStationLayout,
  computePpkaBlockStates,
  filterLogEntries,
  formatLogTick,
  isDebugToolsVisible,
  sortLogEntries,
  validateHeadwayUi,
  type PpkaInput,
  type PpkaLayout,
  type PpkaLogEntry,
} from '../../src/ui/components/ppkaLayout';

// ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
// Fixture jaringan mini Tahap 3
// ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━

function offsetCoord(from: Coord, bearingDeg: number, distM: number): Coord {
  const rad = (bearingDeg * Math.PI) / 180;
  const mLon = 111_320 * Math.cos((from.lat * Math.PI) / 180);
  return {
    lng: from.lng + (Math.sin(rad) * distM) / mLon,
    lat: from.lat + (Math.cos(rad) * distM) / 111_320,
  };
}

function makeSeg(id: string, a: string, b: string, ca: Coord, cb: Coord, o: Partial<Segment> = {}): Segment {
  return {
    id,
    fromNodeId: a,
    toNodeId: b,
    from: ca,
    to: cb,
    tracks: 2,
    structure: 'atGrade',
    status: 'active',
    speedClassKmh: 120,
    speedLimitKmh: 120,
    electrified: true,
    lengthM: 1400,
    buildCost: 1,
    terrainMix: [],
    constructionProjectId: null,
    builtAtTick: 0,
    connectedToStation: true,
    usable: true,
    capacityFactor: 1,
    satisfactionPenaltyPerDay: 0,
    upgrade: null,
    ...o,
  };
}

function makeStation(id: string, name: string, coord: Coord, nodeId: string, o: Partial<Station> = {}): Station {
  return {
    id,
    name,
    coord,
    mode: 'KRL',
    status: 'active',
    platformTracks: 2,
    sidingTracks: 1,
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
    ...o,
  };
}

/**
 * n-1(st-1) —seg-a double LAA 1400 m— n-2 —seg-b double LAA 1400 m— n-3(st-2)
 * —seg-s single 900 m— n-4 —seg-c double non-LAA 700 m— n-5.
 */
function networkState(): GameState {
  const base = createNewGame({ mode: 'Sandbox', difficulty: 'Normal', company: 'PPKA', seed: 909 });
  const n1: Coord = { lng: 106.79, lat: -6.2 };
  const n2 = offsetCoord(n1, 90, 1400);
  const n3 = offsetCoord(n2, 90, 1400);
  const n4 = offsetCoord(n3, 90, 900);
  const n5 = offsetCoord(n4, 90, 700);
  const nodes: TrackNode[] = [
    { id: 'n-1', coord: n1, kind: 'station', stationId: 'st-1', depotId: null },
    { id: 'n-2', coord: n2, kind: 'junction', stationId: null, depotId: null },
    { id: 'n-3', coord: n3, kind: 'station', stationId: 'st-2', depotId: null },
    { id: 'n-4', coord: n4, kind: 'junction', stationId: null, depotId: null },
    { id: 'n-5', coord: n5, kind: 'buffer', stationId: null, depotId: null },
  ];
  const segments: Segment[] = [
    makeSeg('seg-a', 'n-1', 'n-2', n1, n2, { lengthM: 1400 }),
    makeSeg('seg-b', 'n-2', 'n-3', n2, n3, { lengthM: 1400 }),
    makeSeg('seg-s', 'n-3', 'n-4', n3, n4, { tracks: 1, electrified: false, lengthM: 900 }),
    makeSeg('seg-c', 'n-4', 'n-5', n4, n5, { electrified: false, lengthM: 700 }),
  ];
  const stations: Station[] = [
    makeStation('st-1', 'Stasiun Barat', n1, 'n-1', { connectedTrackCount: 1 }),
    makeStation('st-2', 'Stasiun Tengah', n3, 'n-3', { connectedTrackCount: 2, sidingTracks: 0 }),
  ];
  const gardus: Gardu[] = [
    {
      id: 'g-1',
      name: 'Gardu Tengah',
      coord: n2,
      status: 'active',
      capacityKva: 100_000,
      builtAtTick: 0,
      constructionProjectId: null,
      nodeId: 'n-2',
      buildCost: 1,
    },
  ];
  const laaBase: SegLaa[] = segments
    .filter((s) => s.electrified)
    .map((s) => ({
      id: `laa-${s.id}`,
      segmentId: s.id,
      status: 'active' as const,
      installedAtTick: 0,
      constructionProjectId: null,
    }));
  const state: GameState = {
    ...base,
    nodes,
    segments,
    stations,
    gardus,
    segLaa: computeLaaPower(nodes, segments, gardus, laaBase, []),
    electrification: { version: 1, faults: [] },
    faults: [],
    networkVersion: base.networkVersion + 1,
    stationVersion: base.stationVersion + 1,
    electrificationVersion: base.electrificationVersion + 1,
  };
  return rebuildBlocks(state);
}

function ppkaInputOf(state: GameState): PpkaInput {
  const snap = buildSignalingSnapshot(state);
  return {
    blocks: snap.blocks,
    signals: snap.signals,
    stations: state.stations,
    depots: state.depots,
    segments: state.segments,
    speedBoards: snap.speedBoards,
    stationTopologies: snap.stationTopologies,
    depotTopologies: snap.depotTopologies,
    singleTrackSections: snap.singleTrackSections,
    routes: snap.routes,
    testProbes: snap.testProbes,
    signalDegradedAreas: snap.signalDegradedAreas,
    policies: snap.policies,
    runningHand: snap.runningHand,
    segLaa: state.segLaa,
    faults: state.faults,
    recentEvents: snap.recentEvents,
  };
}

function send(state: GameState, command: Phase3BCommandPayload): GameState {
  return applyCommand(state, { ...command, cmdId: 'c-ppka' } as Command).state;
}

function assertFiniteLayout(layout: PpkaLayout): void {
  const check = (x: number, y: number): void => {
    expect(Number.isFinite(x) && Number.isFinite(y)).toBe(true);
  };
  for (const line of layout.lines) for (const p of line.points) check(p.x, p.y);
  for (const b of layout.blocks) {
    check(b.x, b.y);
    expect(b.width > 0 && b.height > 0).toBe(true);
  }
  for (const s of layout.signals) check(s.x, s.y);
  for (const b of layout.boards) check(b.x, b.y);
  for (const p of layout.probes) check(p.x, p.y);
  for (const t of layout.turnouts) check(t.x, t.y);
  for (const t of layout.texts) check(t.x, t.y);
  expect(layout.width > 0 && layout.height > 0).toBe(true);
}

// ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
// P3D-1 — Layout skematik PPKA murni
// ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━

describe('P3D-1 Layout skematik PPKA', () => {
  it('corridor: blok berurutan, label 350m hanya auto-block-350, mode non-auto jujur, koordinat rapi', () => {
    const state = networkState();
    const input = ppkaInputOf(state);
    const layout = buildCorridorLayout(input);
    expect(layout.mode).toBe('corridor');
    assertFiniteLayout(layout);

    // seg-a (auto-350): 8 blok (4 fwd + 4 bwd), semuanya berlabel 350m.
    const segABlocks = layout.blocks.filter((b) => b.segmentId === 'seg-a');
    expect(segABlocks).toHaveLength(8);
    expect(segABlocks.every((b) => b.blockMode === 'auto-block-350')).toBe(true);
    expect(segABlocks.every((b) => b.label === '350m')).toBe(true);
    // seg-c (double non-LAA): 2 blok conventional tanpa label 350m.
    const segCBlocks = layout.blocks.filter((b) => b.segmentId === 'seg-c');
    expect(segCBlocks).toHaveLength(2);
    expect(segCBlocks.every((b) => b.blockMode === 'conventional')).toBe(true);
    expect(segCBlocks.every((b) => b.label === null)).toBe(true);
    // seg-s (single track): 1 blok both.
    const segSBlocks = layout.blocks.filter((b) => b.segmentId === 'seg-s');
    expect(segSBlocks).toHaveLength(1);
    expect(segSBlocks[0]?.blockMode).toBe('single-track-token');
    expect(segSBlocks[0]?.label).toBeNull();

    // Badge mode jujur.
    const textValues = layout.texts.map((t) => t.text);
    expect(textValues.some((t) => t.includes('Blok Otomatis 350 m'))).toBe(true);
    expect(textValues.some((t) => t.includes('Single Track — Token Blok'))).toBe(true);
    expect(textValues.some((t) => t.includes('Blok Konvensional (non-LAA)'))).toBe(true);

    // Label span tidak menumpuk di koridor panjang: jarak pusat label >= 40 px & urut.
    const segALabels = layout.texts
      .filter((t) => t.id.startsWith('block-label-blk-seg-a-fwd'))
      .slice()
      .sort((a, b) => a.x - b.x);
    expect(segALabels).toHaveLength(4);
    for (let i = 1; i < segALabels.length; i += 1) {
      const prev = segALabels[i - 1] as (typeof segALabels)[number];
      const cur = segALabels[i] as (typeof segALabels)[number];
      expect(cur.x - prev.x).toBeGreaterThanOrEqual(40);
    }
    // Papan kecepatan koridor hadir (belah ketupat kuning).
    expect(layout.boards.length).toBeGreaterThanOrEqual(3);
    for (const board of layout.boards) expect(board.label).toMatch(/^\d+km\/j$/);
    // Sinyal blok: ada untuk blok fwd seg-a.
    expect(layout.signals.some((s) => s.signalId === 'sig-blk-seg-a-fwd-0')).toBe(true);
    expect(layout.signals.some((s) => s.signalId === 'sig-blk-seg-s-both-0-fwd')).toBe(true);
    expect(layout.signals.some((s) => s.signalId === 'sig-blk-seg-s-both-0-bwd')).toBe(true);
  });

  it('corridor: probe, okupansi, powerOut dan signalDegraded tampil sebagai sorot/badge', () => {
    let state = networkState();
    state = send(state, { type: 'spawnProbeTrain', segmentId: 'seg-a', direction: 'fwd', name: 'Uji KRL' });
    state = tick(state).state;
    const baseInput = ppkaInputOf(state);
    const layout = buildCorridorLayout(baseInput);
    assertFiniteLayout(layout);
    const probeIcons = layout.probes;
    expect(probeIcons.length).toBe(1);
    expect(probeIcons[0]?.text).toContain('Uji KRL');
    expect(probeIcons[0]?.text).toContain('km/j');
    // Blok terisi & dipesan tersorot.
    const states = computePpkaBlockStates(baseInput);
    const probeBlockId = state.signaling.testProbes[0]?.blockId as string;
    expect(states.get(probeBlockId)).toBe('occupied');
    expect([...states.values()]).toContain('reserved');

    // PowerOut pada seg-b → badge + sorot power-out.
    const outInput: PpkaInput = {
      ...baseInput,
      segLaa: baseInput.segLaa.map((laa) => (laa.segmentId === 'seg-b' ? { ...laa, powered: false } : laa)),
    };
    const outLayout = buildCorridorLayout(outInput);
    expect(outLayout.texts.some((t) => t.text === 'LAA Putus — Blok Otomatis Nonaktif')).toBe(true);
    const outStates = computePpkaBlockStates(outInput);
    const segBFreeBlock = outInput.blocks.find((b) => b.segmentId === 'seg-b' && b.id !== probeBlockId);
    expect(segBFreeBlock).toBeDefined();
    if (segBFreeBlock) {
      expect(['power-out', 'occupied', 'reserved']).toContain(outStates.get(segBFreeBlock.id));
    }

    // signalDegraded aktif pada seg-c → badge gangguan & sorot degraded.
    const degInput: PpkaInput = {
      ...baseInput,
      signalDegradedAreas: [
        {
          id: 'sd-ppka',
          areaId: 'area-seg-c',
          affectedSegmentIds: ['seg-c'],
          startedTick: 0,
          endsTick: 600,
          durationTicks: 600,
          repairCost: 50_000_000_000,
          status: 'active',
          resolvedTick: null,
          testTriggered: true,
        },
      ],
    };
    const degLayout = buildCorridorLayout(degInput);
    expect(degLayout.texts.some((t) => t.text === 'Gangguan Sinyal — 40 km/j')).toBe(true);
    const degStates = computePpkaBlockStates(degInput);
    const segCBlock = degInput.blocks.find((b) => b.segmentId === 'seg-c');
    expect(segCBlock).toBeDefined();
    if (segCBlock) expect(degStates.get(segCBlock.id)).toBe('degraded');
  });

  it('station: jalur lurus + loop trapesium + siding + wesel <> + sinyal & papan < 50 km/j', () => {
    const state = networkState();
    const input = ppkaInputOf(state);
    const layout = buildStationLayout(input, 'st-1');
    expect(layout.mode).toBe('station');
    expect(layout.stationId).toBe('st-1');
    assertFiniteLayout(layout);
    // Jalur lurus 2 + loop 2 + siding 1 + buffer.
    expect(layout.lines.filter((l) => l.kind === 'rail')).toHaveLength(2);
    expect(layout.lines.filter((l) => l.kind === 'loop')).toHaveLength(2);
    expect(layout.lines.filter((l) => l.kind === 'siding')).toHaveLength(1);
    expect(layout.lines.filter((l) => l.kind === 'buffer')).toHaveLength(1);
    // Wesel belah ketupat <> di percabangan.
    expect(layout.turnouts.length).toBeGreaterThanOrEqual(8);
    expect(layout.turnouts.every((t) => t.id.startsWith('wesel-st-1-'))).toBe(true);
    // Sinyal: entry/through/exit fwd & bwd + sinyal blok siding.
    const sigIds = layout.signals.map((s) => s.signalId);
    expect(sigIds).toContain('sig-entry-st-1-fwd');
    expect(sigIds).toContain('sig-entry-st-1-bwd');
    expect(sigIds).toContain('sig-through-st-1-fwd');
    expect(sigIds).toContain('sig-exit-st-1-fwd');
    expect(sigIds).toContain('sig-blk-st-1-siding-0');
    // Kaskade live: exit bwd merah (buffer) → entry bwd kuning.
    const exitBwd = layout.signals.find((s) => s.signalId === 'sig-exit-st-1-bwd');
    const entryBwd = layout.signals.find((s) => s.signalId === 'sig-entry-st-1-bwd');
    expect(exitBwd?.aspect).toBe('red');
    expect(entryBwd?.aspect).toBe('yellow');
    // Papan kecepatan: loop & siding < 50 km/j, lurus >= 50 km/j.
    const boards = layout.boards;
    expect(boards.some((b) => b.anchorKind === 'station-through' && b.speedKmh >= 50)).toBe(true);
    const loopBoards = boards.filter((b) => b.anchorKind === 'station-loop');
    expect(loopBoards.length).toBeGreaterThanOrEqual(2);
    expect(loopBoards.every((b) => b.speedKmh < 50)).toBe(true);
    expect(loopBoards.every((b) => b.label === '40km/j')).toBe(true);
    const sidingBoard = boards.find((b) => b.anchorKind === 'siding');
    expect(sidingBoard?.speedKmh).toBeLessThan(50);
    expect(sidingBoard?.label).toBe('30km/j');
    // Judul stasiun bisa diklik sebagai station.
    const title = layout.texts.find((t) => t.id === 'station-title-st-1');
    expect(title?.select).toEqual({ kind: 'station', id: 'st-1' });
  });

  it('station: tanpa stasiun aktif & stationId tidak dikenal tetap aman tanpa NaN', () => {
    const state = networkState();
    const input = ppkaInputOf(state);
    const layout = buildStationLayout(input, 'st-tidak-ada');
    // Fallback ke stasiun aktif pertama sorted (st-1).
    expect(layout.stationId).toBe('st-1');
    assertFiniteLayout(layout);
    const empty = buildStationLayout({ ...input, stations: [] }, null);
    expect(empty.texts[0]?.text).toBe('Belum ada stasiun aktif.');
    assertFiniteLayout(empty);
  });

  it('single track: daftar seksi, token, antrean, kebijakan & sinyal blok', () => {
    const state = networkState();
    const input = ppkaInputOf(state);
    const layout = buildSingleTrackLayout(input);
    expect(layout.mode).toBe('single-track');
    assertFiniteLayout(layout);
    expect(layout.lines).toHaveLength(1);
    const texts = layout.texts.map((t) => t.text).join(' | ');
    expect(texts).toContain('Seksi');
    expect(texts).toContain('seg-s');
    expect(texts).toContain('Token: kosong');
    expect(texts).toContain('Antrean: -');
    expect(texts).toContain('Kebijakan persilangan: Auto');
    const signalIds = layout.signals.map((s) => s.signalId);
    expect(signalIds).toContain('sig-blk-seg-s-both-0-fwd');
    expect(signalIds).toContain('sig-blk-seg-s-both-0-bwd');

    // Token dipegang probe → nama probe tampil.
    const withOwner: PpkaInput = {
      ...input,
      testProbes: [
        {
          id: 'probe-1',
          name: 'Uji Token',
          propulsion: 'electric',
          serviceClass: 'KRL',
          trainLengthM: 100,
          maxSpeedKmh: 120,
          routeId: 'route-probe-1',
          blockId: 'blk-seg-s-both-0',
          offsetM: 100,
          direction: 1,
          speedMs: 10,
          status: 'running',
          enteredBlockAtTick: 0,
          waitedTicks: 0,
          totalDistanceM: 100,
          spadCount: 0,
          createdAtTick: 0,
        },
      ],
      singleTrackSections: input.singleTrackSections.map((s) => ({
        ...s,
        tokenOwnerTrainId: 'probe-1',
        policy: 'prefer-bwd' as const,
      })),
    };
    const owned = buildSingleTrackLayout(withOwner);
    const ownedText = owned.texts.map((t) => t.text).join(' | ');
    expect(ownedText).toContain('Token: Uji Token (probe-1)');
    expect(ownedText).toContain('Kebijakan persilangan: Prefer Bwd');
    expect(owned.probes).toHaveLength(1);

    const empty = buildSingleTrackLayout({ ...input, singleTrackSections: [] });
    expect(empty.texts[0]?.text).toBe('Belum ada seksi single track aktif.');
  });

  it('dispatcher buildPpkaLayout memilih view yang benar', () => {
    const input = ppkaInputOf(networkState());
    expect(buildPpkaLayout(input, 'corridor').mode).toBe('corridor');
    expect(buildPpkaLayout(input, 'station', 'st-2').mode).toBe('station');
    expect(buildPpkaLayout(input, 'single-track').mode).toBe('single-track');
  });
});

// ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
// Helper guard UI, log & validasi headway
// ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━

describe('P3D-1/P3D-4 Helper guard PPKA (headway, debug visibility, log)', () => {
  it('validasi headway UI: batas keras ≥ 180 dtk & ≤ 3600 dtk', () => {
    expect(PPKA_MIN_HEADWAY_SEC).toBe(180);
    expect(PPKA_MAX_HEADWAY_SEC).toBe(3600);
    expect(validateHeadwayUi(179.9)).toEqual({ ok: false, error: 'too-low', rounded: null });
    expect(validateHeadwayUi(0)).toEqual({ ok: false, error: 'too-low', rounded: null });
    expect(validateHeadwayUi(-50)).toEqual({ ok: false, error: 'too-low', rounded: null });
    expect(validateHeadwayUi(180)).toEqual({ ok: true, error: null, rounded: 180 });
    expect(validateHeadwayUi(240.4)).toEqual({ ok: true, error: null, rounded: 240 });
    expect(validateHeadwayUi(3600)).toEqual({ ok: true, error: null, rounded: 3600 });
    expect(validateHeadwayUi(3601)).toEqual({ ok: false, error: 'too-high', rounded: null });
    expect(validateHeadwayUi(Number.NaN)).toEqual({ ok: false, error: 'invalid', rounded: null });
    expect(validateHeadwayUi(Number.POSITIVE_INFINITY)).toEqual({ ok: false, error: 'invalid', rounded: null });
  });

  it('tombol uji debug hanya tampil di Sandbox atau mode ?debug', () => {
    expect(isDebugToolsVisible('Sandbox', false)).toBe(true);
    expect(isDebugToolsVisible('Sandbox', true)).toBe(true);
    expect(isDebugToolsVisible('Normal', false)).toBe(false);
    expect(isDebugToolsVisible('Hard', false)).toBe(false);
    expect(isDebugToolsVisible('Normal', true)).toBe(true);
    expect(isDebugToolsVisible('Hard', true)).toBe(true);
  });

  it('log kejadian persinyalan: urut terbaru di atas & filter cepat per kategori', () => {
    const entries: PpkaLogEntry[] = [
      { id: 'ev-1', tick: 10, type: 'routeGranted', message: 'Rute diberikan' },
      { id: 'ev-2', tick: 20, type: 'tokenAcquired', message: 'Token diambil' },
      { id: 'ev-3', tick: 30, type: 'emergencyBrake', message: 'Rem darurat' },
      { id: 'ev-4', tick: 40, type: 'routeConflictResolved', message: 'Konflik rute selesai' },
      { id: 'ev-5', tick: 50, type: 'signalDegradedStarted', message: 'Gangguan sinyal mulai' },
      { id: 'ev-6', tick: 60, type: 'powerOutStarted', message: 'Power out mulai' },
    ];
    const sorted = sortLogEntries(entries);
    expect(sorted.map((e) => e.id)).toEqual(['ev-6', 'ev-5', 'ev-4', 'ev-3', 'ev-2', 'ev-1']);
    expect(filterLogEntries(sorted, 'all').map((e) => e.id)).toEqual(['ev-6', 'ev-5', 'ev-4', 'ev-3', 'ev-2', 'ev-1']);
    expect(filterLogEntries(sorted, 'conflict').map((e) => e.id)).toEqual(['ev-4']);
    expect(filterLogEntries(sorted, 'brake').map((e) => e.id)).toEqual(['ev-3']);
    expect(filterLogEntries(sorted, 'token').map((e) => e.id)).toEqual(['ev-2']);
    expect(filterLogEntries(sorted, 'degraded').map((e) => e.id)).toEqual(['ev-5']);
    expect(filterLogEntries(sorted, 'power').map((e) => e.id)).toEqual(['ev-6']);
  });

  it('formatLogTick menampilkan hari & jam permainan yang deterministik', () => {
    expect(formatLogTick(0)).toBe('H1 00:00');
    // 1 jam = 600 tick (6 dtk/tick) → H1 01:00.
    expect(formatLogTick(600)).toBe('H1 01:00');
    // 1 hari = 14.400 tick → H2 00:00.
    expect(formatLogTick(14_400)).toBe('H2 00:00');
    expect(formatLogTick(-5)).toBe('H1 00:00');
    expect(formatLogTick(Number.NaN)).toBe('H1 00:00');
  });
});

// ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
// CAP-4 — Skematik PPKA stasiun 2..6 jalur & tab Depo 6..28 jalur
// ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━

function depotNetworkState(slots: number): GameState {
  const base = createNewGame({ mode: 'Sandbox', difficulty: 'Normal', company: 'PPKA Depo', seed: 911 });
  const dCoord: Coord = { lng: 106.82, lat: -6.2 };
  const far = offsetCoord(dCoord, 270, 900);
  const nodes: TrackNode[] = [
    { id: 'nd-d', coord: dCoord, kind: 'depot', stationId: null, depotId: 'dp-1' },
    { id: 'nd-f', coord: far, kind: 'junction', stationId: null, depotId: null },
  ];
  const segments: Segment[] = [
    makeSeg('seg-acc', 'nd-d', 'nd-f', dCoord, far, { tracks: 1, electrified: false, lengthM: 900 }),
  ];
  const depots = [
    {
      id: 'dp-1',
      name: 'Depo Uji',
      coord: dCoord,
      kind: 'large' as const,
      slots,
      status: 'active' as const,
      buildCost: 1,
      builtAtTick: 0,
      constructionProjectId: null,
      upgradingProjectId: null,
      nodeId: 'nd-d',
    },
  ];
  return rebuildBlocks({
    ...base,
    nodes,
    segments,
    depots,
    networkVersion: base.networkVersion + 1,
    stationVersion: base.stationVersion + 1,
  });
}

describe('CAP-4 Skematik PPKA stasiun multi-jalur & depo', () => {
  it('stasiun 2..6 jalur: jumlah loop mengikuti jalur peron & koordinat tetap rapi', () => {
    for (const tracks of [2, 3, 4, 5, 6]) {
      const base = networkState();
      const state = rebuildBlocks({
        ...base,
        stations: base.stations.map((st) =>
          st.id === 'st-1' ? { ...st, platformTracks: tracks, hasThroughTrack: tracks >= 4 } : st,
        ),
        stationVersion: base.stationVersion + 1,
      });
      const layout = buildStationLayout(ppkaInputOf(state), 'st-1');
      assertFiniteLayout(layout);
      const loopLines = layout.lines.filter((l) => l.kind === 'loop');
      expect(loopLines).toHaveLength(tracks);
      // Sinyal exit per jalur peron + entry 2.
      const exitSignals = layout.signals.filter((s) => s.kind === 'exit');
      expect(exitSignals).toHaveLength(tracks);
      expect(layout.signals.filter((s) => s.kind === 'entry')).toHaveLength(2);
    }
  });

  it('depo 6/12/18/28 jalur: leher, jalur simpan, wesel, buffer, sinyal & papan 40/30 menampilkan skematik', () => {
    for (const slots of [6, 12, 18, 28]) {
      const state = depotNetworkState(slots);
      const layout = buildPpkaLayout(ppkaInputOf(state), 'depot', 'dp-1');
      expect(layout.mode).toBe('depot');
      expect(layout.depotId).toBe('dp-1');
      assertFiniteLayout(layout);
      const trackLines = layout.lines.filter((l) => l.id.startsWith('depot-track-dp-1-'));
      expect(trackLines).toHaveLength(slots);
      const buffers = layout.lines.filter((l) => l.kind === 'buffer');
      expect(buffers).toHaveLength(slots);
      expect(layout.turnouts).toHaveLength(slots);
      // Sinyal kapsul: entry 1 + exit 1 (depo buntu satu sumbu akses — tanpa exit ganda).
      expect(layout.signals.filter((s) => s.kind === 'entry')).toHaveLength(1);
      expect(layout.signals.filter((s) => s.kind === 'exit')).toHaveLength(1);
      expect(layout.signals.some((s) => s.signalId === 'sig-entry-dp-1')).toBe(true);
      // Papan kecepatan 40 km/j (leher) & 30 km/j (jalur simpan) — tidak 28 papan bertumpuk.
      expect(layout.boards.some((b) => b.speedKmh === 40)).toBe(true);
      expect(layout.boards.filter((b) => b.speedKmh === 30).length).toBeGreaterThanOrEqual(1);
      expect(layout.boards.filter((b) => b.speedKmh === 30).length).toBeLessThanOrEqual(2);
      expect(layout.boards.every((b) => b.speedKmh < 50)).toBe(true);
      expect(layout.texts.some((t) => t.text.includes(`Depo: ${slots} jalur`))).toBe(true);
      // Blok jalur simpan 6..28 (untuk state okupansi).
      expect(layout.blocks).toHaveLength(slots);
    }
  });

  it('tab Depo tanpa depo aktif menampilkan pesan kosong yang aman', () => {
    const state = networkState();
    const layout = buildPpkaLayout(ppkaInputOf(state), 'depot', null);
    expect(layout.mode).toBe('depot');
    expect(layout.texts.map((t) => t.text).join(' ')).toContain('Belum ada depo aktif');
    assertFiniteLayout(layout);
  });
});
