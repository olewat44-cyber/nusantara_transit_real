/**
 * tests/engine/phase4b3-fix6.test.ts — 4B3-FIX6 poin 1, 2 & 4.
 *
 * 1. Orientasi sinyal stasiun `entry`/`through`/`exit` untuk fwd & bwd (2/4/6 jalur):
 *    entry di mulut DATANG, exit/through di ujung PERGI + penanda arah.
 * 2. Transisi `hauling_out → running` begitu ekor keluar leher depo; batas 40 km/j
 *    dilepas di koridor (>= 80 km/j), dan kereta benar-benar berhenti (`dwelling`) di
 *    stasiun tujuan pertama.
 * 4. Graf sinyal terarah (`protectedBlockId`, `upstreamSignalIds`, `dirSign`), sinkronisasi
 *    `Sinyal depan` dengan overlay, serta rebuild otomatis save lama (schema tetap 9).
 */

import { describe, expect, it } from 'vitest';
import { SAVE_SCHEMA_VERSION } from '../../src/engine/balance';
import { applyCommand } from '../../src/engine/engine';
import { fleetPurchasePrice } from '../../src/engine/balance';
import { deserializeState, SIGNALING_GRAPH_VERSION } from '../../src/engine/save/deserialize';
import { serializeState } from '../../src/engine/save/serialize';
import { stepShuntingTasks } from '../../src/engine/fleet/shunting';
import { computeAllSignalAspects } from '../../src/engine/signaling/aspects';
import { STATION_LOOP_BLOCK_LENGTH_M } from '../../src/engine/balance';
import { rebuildBlocks } from '../../src/engine/signaling/blocks';
import { stepServicesTick } from '../../src/engine/services/runtime';
import { buildSignalingSnapshot } from '../../src/engine/snapshot';
import { STR, servicePhaseLabel } from '../../src/ui/strings.id';
import { buildDetailScene, worldToLocal } from '../../src/render/map/stationDetailGeometry';
import type { Command } from '../../src/engine/commands';
import type { GameState, ProbeTrain } from '../../src/engine/types';
import { buildFix5Net, fix5Run, withFix5Run } from '../helpers/fix5Net';

function withPlatformTracks(base: GameState, platformTracks: number): GameState {
  const next: GameState = {
    ...base,
    stations: base.stations.map((st) =>
      st.id === 'st-b' ? { ...st, platformTracks } : st,
    ),
    stationVersion: base.stationVersion + 1,
  };
  return rebuildBlocks(next);
}

function probeOn(blockId: string, id = 'probe-red'): ProbeTrain {
  return {
    id,
    name: id,
    propulsion: 'electric',
    serviceClass: 'KRL',
    trainLengthM: 60,
    maxSpeedKmh: 0,
    routeId: `route-${id}`,
    blockId,
    offsetM: 40,
    direction: 1,
    speedMs: 0,
    status: 'stopped',
    enteredBlockAtTick: 0,
    waitedTicks: 0,
    totalDistanceM: 40,
    spadCount: 0,
    createdAtTick: 0,
  };
}

function runCommand(state: GameState, body: Record<string, unknown>, id: string): GameState {
  const applied = applyCommand(state, { cmdId: id, ...body } as Command);
  if (!applied.result.ok) throw new Error(`command gagal: ${applied.result.error}`);
  return applied.state;
}

describe('4B3-FIX6 — 1. orientasi Sinyal masuk/keluar/langsung per lajur (2/4/6 jalur)', () => {
  it('fwd: entry di mulut datang (x<0), exit/through di ujung pergi (x>0); bwd kebalikannya', () => {
    const base = buildFix5Net();
    for (const platformTracks of [2, 4, 6]) {
      const state = withPlatformTracks(base, platformTracks);
      const scene = buildDetailScene({
        signaling: buildSignalingSnapshot(state),
        segments: state.segments,
        stations: state.stations,
        depots: state.depots,
        segLaa: state.segLaa,
        faults: state.faults,
      });
      const layout = scene.stations.find((st) => st.stationId === 'st-b');
      expect(layout, `layout st-b tracks=${platformTracks}`).toBeDefined();
      if (!layout) continue;
      const anchorById = new Map(layout.signalAnchors.map((a) => [a.signalId, a]));
      const topo = state.signaling.stationTopologies['st-b'];
      expect(topo).toBeDefined();
      if (!topo) continue;

      for (const signalId of topo.entrySignalIds) {
        const anchor = anchorById.get(signalId);
        expect(anchor, signalId).toBeDefined();
        if (!anchor) continue;
        const lx = worldToLocal(layout.frame, anchor.coord).x;
        expect(anchor.kind).toBe('entry');
        if (anchor.lane === 'fwd') {
          expect(lx, `${signalId} fwd masuk dari kiri`).toBeLessThan(-10);
        } else {
          expect(lx, `${signalId} bwd masuk dari kanan`).toBeGreaterThan(10);
        }
        expect(anchor.dirSign).toBe(anchor.lane === 'bwd' ? -1 : 1);
      }
      for (const signalId of [...topo.exitSignalIds, ...topo.throughSignalIds]) {
        const anchor = anchorById.get(signalId);
        expect(anchor, signalId).toBeDefined();
        if (!anchor) continue;
        const lx = worldToLocal(layout.frame, anchor.coord).x;
        if (anchor.kind !== 'entry') {
          if (anchor.lane === 'fwd') {
            expect(lx, `${signalId} fwd keluar di kanan`).toBeGreaterThan(0);
          } else {
            expect(lx, `${signalId} bwd keluar di kiri`).toBeLessThan(0);
          }
        }
      }

      // Data engine: offset lane-oriented & graf terarah.
      const entryFwd = state.signaling.signals.find((s) => s.id === 'sig-entry-st-b-fwd');
      const exitFwd = state.signaling.signals.find((s) => s.id === 'sig-exit-st-b-fwd');
      const entryBwd = state.signaling.signals.find((s) => s.id === 'sig-entry-st-b-bwd');
      const exitBwd = state.signaling.signals.find((s) => s.id === 'sig-exit-st-b-bwd');
      expect(entryFwd?.offsetM).toBe(0);
      expect(exitFwd?.offsetM).toBe(STATION_LOOP_BLOCK_LENGTH_M);
      expect(entryBwd?.offsetM).toBe(0);
      expect(exitBwd?.offsetM).toBe(STATION_LOOP_BLOCK_LENGTH_M);
      expect(entryFwd?.protectedBlockId).toBeTruthy();
      expect(exitFwd?.protectedBlockId).toBeTruthy();
      expect(entryFwd?.dirSign).toBe(1);
      expect(exitBwd?.dirSign).toBe(-1);
    }
    // Label UI tidak tertukar.
    expect(STR.sigOverlaySignalEntry).toBe('Sinyal masuk');
    expect(STR.sigOverlaySignalExit).toBe('Sinyal keluar');
  });
});

describe('4B3-FIX6 — 2. hauling_out → running, lepas 40 km/j & dwell di stasiun pertama', () => {
  it('ekor keluar leher depo → running, koridor >= 80 km/j, lalu dwelling di st-b', () => {
    let state = buildFix5Net();
    state = runCommand(
      state,
      {
        type: 'buyFleetUnit',
        modelId: 'K3_COACH',
        depotId: 'dp-1',
        count: 4,
        expectedCost: fleetPurchasePrice('K3_COACH', 0, 'Normal') * 4,
      },
      'f6-buy',
    );
    const coachSetId = Object.keys(state.fleet.coachSets ?? {})[0]!;
    state = runCommand(
      state,
      {
        type: 'createAndDispatchKajj',
        coachSetId,
        coachDepotId: 'dp-1',
        stopStationIds: ['st-b', 'st-c'],
      },
      'f6-dispatch',
    );

    let sawHauling = false;
    let runningLimit = 0;
    let runningSpeed = 0;
    let runningAtArc = Number.NaN;
    let dwellingAtOrigin = false;
    for (let i = 0; i < 5000; i += 1) {
      state = stepServicesTick(state, 6).state;
      state = stepShuntingTasks(state, 6).state;
      const run = Object.values(state.services.activeRuns)[0];
      if (!run) break;
      if (run.phase === 'hauling_out') sawHauling = true;
      if (run.phase === 'running' && run.pathKind === 'to_origin') {
        if (Number.isNaN(runningAtArc)) runningAtArc = run.pathArcM;
        if (run.pathArcM > 400 && run.pathArcM < 1300) {
          runningLimit = Math.max(runningLimit, run.activeSpeedLimitKmh ?? 0);
          runningSpeed = Math.max(runningSpeed, run.speedKmh);
          // Fase tidak boleh kembali menjadi hauling_out setelah masuk koridor.
          expect(run.phase).toBe('running');
        }
      }
      if (run.phase === 'dwelling' && run.pathKind === 'service' && run.nextStopStationId === 'st-b') {
        dwellingAtOrigin = true;
        expect(run.pathArcM).toBe(0);
        break;
      }
    }
    expect(sawHauling).toBe(true);
    expect(Number.isFinite(runningAtArc)).toBe(true);
    // Begitu ekor (≈118 m) keluar leher 200 m → kepala ≈318 m, bukan terkunci sampai stasiun.
    expect(runningAtArc).toBeGreaterThan(250);
    expect(runningAtArc).toBeLessThan(420);
    expect(runningLimit).toBeGreaterThanOrEqual(80);
    expect(runningSpeed).toBeGreaterThan(75);
    expect(dwellingAtOrigin).toBe(true);
    expect(servicePhaseLabel('running')).toBe('Berjalan');
    expect(servicePhaseLabel('hauling_out')).not.toContain('_');
  });
});

describe('4B3-FIX6 — 4. graf sinyal terarah, sinkronisasi Sinyal depan & rebuild save lama', () => {
  const base = buildFix5Net();

  it('setiap sinyal punya protectedBlockId, upstreamSignalIds searah & dirSign; tidak lintas lajur', () => {
    for (const sig of base.signaling.signals) {
      expect(sig.dirSign, sig.id).toBe(sig.lane === 'bwd' || sig.id.endsWith('-bwd') ? -1 : 1);
      expect(Array.isArray(sig.upstreamSignalIds), sig.id).toBe(true);
      expect('protectedBlockId' in sig, sig.id).toBe(true);
    }
    const entryFwd = base.signaling.signals.find((s) => s.id === 'sig-entry-st-b-fwd')!;
    const exitFwd = base.signaling.signals.find((s) => s.id === 'sig-exit-st-b-fwd')!;
    const entryBwd = base.signaling.signals.find((s) => s.id === 'sig-entry-st-b-bwd')!;
    expect(entryFwd.protectedBlockId).toBe('blk-st-b-platform-fwd');
    expect(exitFwd.protectedBlockId).toBe('blk-s3-fwd-1');
    expect(entryFwd.upstreamSignalIds).toContain('sig-blk-s2-fwd-3');
    expect(entryBwd.upstreamSignalIds).not.toContain('sig-blk-s2-fwd-3');
    // Semua upstream harus searah (fwd tidak pernah muncul di upstream sinyal bwd).
    for (const sig of base.signaling.signals) {
      for (const up of sig.upstreamSignalIds ?? []) {
        const u = base.signaling.signals.find((x) => x.id === up)!;
        expect(u.dirSign, `${sig.id} <- ${up}`).toBe(sig.dirSign);
      }
    }
  });

  it('1 m sebelum Sinyal masuk kuning → aheadSignalAspect = yellow (sama dengan overlay)', () => {
    const state0 = withFix5Run(base, { ...fix5Run(1599), speedKmh: 0, targetSpeedKmh: 0 });
    const stateWithProbe: GameState = {
      ...state0,
      signaling: { ...state0.signaling, testProbes: [probeOn('blk-s3-fwd-1')] },
    };
    const pre = computeAllSignalAspects(stateWithProbe, { inferOwnRoute: true });
    expect(pre['sig-entry-st-b-fwd']?.aspect).toBe('yellow');
    const stepped = stepServicesTick(stateWithProbe, 0.25).state;
    const run = Object.values(stepped.services.activeRuns)[0]!;
    expect(run.pathArcM).toBeGreaterThan(1598.9);
    expect(run.pathArcM).toBeLessThan(1600);
    expect(run.aheadSignalId).toBe('sig-entry-st-b-fwd');
    expect(run.aheadSignalAspect).toBe('yellow');
    const snap = buildSignalingSnapshot(stepped);
    expect(snap.aspects[run.aheadSignalId!]).toBe(run.aheadSignalAspect);
    const overlaySignal = snap.signals.find((s) => s.id === run.aheadSignalId);
    expect(overlaySignal?.aspect).toBe('yellow');
  });

  it('kepala 2 m melewati Sinyal masuk: entry red, keluar depan hijau, lajur lawan hijau', () => {
    const state0 = withFix5Run(base, fix5Run(1602));
    const stepped = stepServicesTick(state0, 0.25).state;
    const all = computeAllSignalAspects(stepped, { inferOwnRoute: true });
    expect(all['sig-entry-st-b-fwd']?.aspect).toBe('red');
    // Blok tepat di belakang entry masih ditempati ekor → merah; sinyal sebelumnya kuning.
    expect(all['sig-blk-s2-fwd-3']?.aspect).toBe('red');
    expect(all['sig-blk-s2-fwd-2']?.aspect).toBe('yellow');
    expect(all['sig-exit-st-b-fwd']?.aspect).toBe('green');
    expect(all['sig-through-st-b-fwd']?.aspect).toBe('green');
    // Lajur lawan & blok paralel bebas tidak tertulari.
    expect(all['sig-entry-st-b-bwd']?.aspect).toBe('green');
    expect(all['sig-exit-st-b-bwd']?.aspect).toBe('green');
    expect(all['sig-blk-s2-bwd-0']?.aspect).toBe('green');
    expect(all['sig-blk-s2-bwd-1']?.aspect).toBe('green');
    const run = Object.values(stepped.services.activeRuns)[0]!;
    if (run.aheadSignalId) {
      const snap = buildSignalingSnapshot(stepped);
      expect(run.aheadSignalAspect).toBe(snap.aspects[run.aheadSignalId]);
    }
  });

  it('save lama v9 tanpa graf terarah → deserialize rebuildBlocks otomatis, schema tetap 9', () => {
    const oldSignals = base.signaling.signals.map((sig) => {
      const copy: Record<string, unknown> = { ...sig };
      delete copy['dirSign'];
      delete copy['protectedBlockId'];
      delete copy['upstreamSignalIds'];
      // Simulasikan sinyal lama yang salah jenis di stasiun (entry tertukar jadi exit).
      if (sig.id === 'sig-entry-st-b-fwd') copy['kind'] = 'exit';
      return copy;
    });
    const legacy: GameState = {
      ...base,
      signaling: {
        ...base.signaling,
        graphVersion: undefined,
        signals: oldSignals as unknown as GameState['signaling']['signals'],
      },
    };
    const json = serializeState(legacy);
    const loaded = deserializeState(json);
    expect(loaded.ok).toBe(true);
    if (!loaded.ok) return;
    expect(loaded.schemaVersion).toBe(9);
    expect(loaded.schemaVersion).toBe(SAVE_SCHEMA_VERSION);
    const state = loaded.state;
    expect(state.signaling.graphVersion).toBe(SIGNALING_GRAPH_VERSION);
    expect(SIGNALING_GRAPH_VERSION).toBeGreaterThan(1);
    const entry = state.signaling.signals.find((s) => s.id === 'sig-entry-st-b-fwd');
    expect(entry?.kind).toBe('entry');
    expect(entry?.dirSign).toBe(1);
    expect(entry?.protectedBlockId).toBe('blk-st-b-platform-fwd');
    expect(entry?.upstreamSignalIds?.length ?? 0).toBeGreaterThan(0);
    for (const upId of entry?.upstreamSignalIds ?? []) {
      const upstream = state.signaling.signals.find((s) => s.id === upId);
      expect(upstream, upId).toBeDefined();
      expect(upstream?.nextSignalIds).toContain('sig-entry-st-b-fwd');
      expect(upstream?.dirSign).toBe(1);
    }
    for (const sig of state.signaling.signals) {
      expect(typeof sig.dirSign, sig.id).toBe('number');
      expect('protectedBlockId' in sig, sig.id).toBe(true);
      expect(Array.isArray(sig.upstreamSignalIds), sig.id).toBe(true);
    }
  });
});
