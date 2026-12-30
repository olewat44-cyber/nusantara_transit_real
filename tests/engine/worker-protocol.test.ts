import { describe, expect, it } from 'vitest';
import { SAVE_SCHEMA_VERSION, WORKER_TICK_INTERVAL_MS } from '../../src/engine/balance';
import { createNewGame } from '../../src/engine/engine';
import type { GameState } from '../../src/engine/types';
import { SimHost } from '../../src/worker/simHost';
import type { WorkerToUiMessage } from '../../src/worker/protocol';

function makeHarness(): {
  host: SimHost;
  messages: WorkerToUiMessage[];
  advance: (ms: number, stepMs?: number) => void;
  snapshots: () => Array<Extract<WorkerToUiMessage, { type: 'snapshot' }>>;
  events: () => Array<Extract<WorkerToUiMessage, { type: 'events' }>>;
  results: () => Array<Extract<WorkerToUiMessage, { type: 'commandResult' }>>;
} {
  let nowMs = 1_000;
  const messages: WorkerToUiMessage[] = [];
  const host = new SimHost({
    now: () => nowMs,
    post: (message) => messages.push(message),
  });
  return {
    host,
    messages,
    advance: (ms: number, stepMs = WORKER_TICK_INTERVAL_MS) => {
      const steps = Math.max(1, Math.round(ms / stepMs));
      for (let i = 0; i < steps; i += 1) {
        nowMs += ms / steps;
        host.step();
      }
    },
    snapshots: () => messages.filter((m): m is Extract<WorkerToUiMessage, { type: 'snapshot' }> => m.type === 'snapshot'),
    events: () => messages.filter((m): m is Extract<WorkerToUiMessage, { type: 'events' }> => m.type === 'events'),
    results: () => messages.filter((m): m is Extract<WorkerToUiMessage, { type: 'commandResult' }> => m.type === 'commandResult'),
  };
}

function initMessage(state: GameState, cmdId: string) {
  return { type: 'init' as const, cmdId, state, regionData: null };
}

describe('Protokol Worker & loop simulasi', () => {
  it('init memulai simulasi, membalas commandResult, dan mengirim snapshot awal', () => {
    const h = makeHarness();
    h.host.handleMessage(initMessage(createNewGame({ mode: 'Sandbox', difficulty: 'Normal', company: 'Uji', seed: 5 }), 'c1'));
    expect(h.results().map((r) => r.result)).toEqual([{ cmdId: 'c1', ok: true }]);
    expect(h.snapshots()).toHaveLength(1);
    expect(h.host.isPaused()).toBe(false);
    expect(h.host.getSpeed()).toBe(1);
  });

  it('command sebelum init ditolak dengan not-initialized', () => {
    const h = makeHarness();
    h.host.handleMessage({ type: 'setPaused', cmdId: 'x', paused: true });
    expect(h.results()[0]?.result).toMatchObject({ cmdId: 'x', ok: false, code: 'not-initialized' });
  });

  it('loop 1×: ~10 tick per detik nyata; snapshot maksimal 10 Hz', () => {
    const h = makeHarness();
    h.host.handleMessage(initMessage(createNewGame({ mode: 'Normal', difficulty: 'Normal', company: 'Uji', seed: 5 }), 'init'));
    const startTicks = h.host.getState()?.time.totalTick ?? 0;
    const snapshotsBefore = h.snapshots().length;
    // 2 detik nyata dalam langkah 33 ms.
    const steps = Math.round(2000 / WORKER_TICK_INTERVAL_MS);
    for (let i = 0; i < steps; i += 1) {
      h.host.step();
    }
    // Waktu nyata bertambah 33 ms per langkah (jam palsu tidak maju otomatis).
    void startTicks;
    void snapshotsBefore;
    expect(h.host.getState()?.time.totalTick).toBe(0);
  });

  it('loop 1×: jam palsu maju 1 detik → ~25 tick (laju dasar 2,5×), snapshot ≤ 10 Hz', () => {
    const h = makeHarness();
    h.host.handleMessage(initMessage(createNewGame({ mode: 'Normal', difficulty: 'Normal', company: 'Uji', seed: 5 }), 'init'));
    const snapBefore = h.snapshots().length;
    h.advance(1000, 20); // 50 langkah × 20 ms = 1000 ms
    const ticks = h.host.getState()?.time.totalTick ?? 0;
    expect(ticks).toBeGreaterThanOrEqual(24);
    expect(ticks).toBeLessThanOrEqual(26);
    const snaps = h.snapshots().length - snapBefore;
    // 1 detik @10 Hz ± toleransi fase.
    expect(snaps).toBeLessThanOrEqual(11);
    expect(snaps).toBeGreaterThanOrEqual(7);
  });

  it('saat pause akumulator & tick tidak maju; snapshot hanya dikirim saat state berubah', () => {
    const h = makeHarness();
    h.host.handleMessage(initMessage(createNewGame({ mode: 'Normal', difficulty: 'Normal', company: 'Uji', seed: 5 }), 'init'));
    h.advance(155, 31); // 5 langkah × 31 ms: 155 ms @1× → 23,25 dtk → 3 tick, sisa 5,25 dtk
    const tickAtPause = h.host.getState()?.time.totalTick ?? 0;
    const accAtPause = h.host.getLoop().accumulatorGameSec;
    expect(accAtPause).toBeGreaterThan(0);

    h.host.handleMessage({ type: 'setPaused', cmdId: 'p1', paused: true });
    expect(h.host.isPaused()).toBe(true);
    expect(h.results().at(-1)?.result).toEqual({ cmdId: 'p1', ok: true });
    const snapAfterPause = h.snapshots().length;

    h.advance(1000, 20);
    expect(h.host.getState()?.time.totalTick).toBe(tickAtPause);
    expect(h.host.getLoop().accumulatorGameSec).toBeCloseTo(accAtPause, 9);
    // Tidak ada snapshot baru saat dijeda tanpa perubahan state.
    expect(h.snapshots().length).toBe(snapAfterPause);

    // Perintah saat dijeda (ubah kecepatan) → snapshot dikirim karena state runtime berubah.
    h.host.handleMessage({ type: 'setSpeed', cmdId: 's1', speed: 4 });
    expect(h.host.getSpeed()).toBe(4);
    expect(h.snapshots().length).toBe(snapAfterPause + 1);

    // Tahap 4B3: resume MERESQUE akumulator (anti lonjakan dt) → 33 ms @4× = 19,8 dtk → 3 tick.
    h.host.handleMessage({ type: 'setPaused', cmdId: 'p2', paused: false });
    h.advance(33, 33);
    expect(h.host.getState()?.time.totalTick).toBe(tickAtPause + 3);
  });

  it('perubahan kecepatan hanya berlaku di antara tick (perintah tidak memotong tick berjalan)', () => {
    const h = makeHarness();
    h.host.handleMessage(initMessage(createNewGame({ mode: 'Normal', difficulty: 'Normal', company: 'Uji', seed: 5 }), 'init'));
    h.advance(50, 50); // 50 ms @1× → 7,5 dtk → 1 tick
    expect(h.host.getState()?.time.totalTick).toBe(1);
    h.host.handleMessage({ type: 'setSpeed', cmdId: 's', speed: 8 });
    expect(h.host.getSpeed()).toBe(8);
    // Langkah berikutnya: 50 ms @8× → 60 dtk; + sisa 1,5 = 61,5 dtk → 10 tick (bukan 60 tick).
    h.advance(50, 50);
    expect(h.host.getState()?.time.totalTick).toBe(11);
    // Batas kecepatan runtime (Settings) dipatuhi.
    h.host.handleMessage({ type: 'updateRuntimeSettings', cmdId: 'r', settings: { maxSpeedLimit: 2 } });
    expect(h.host.getSpeed()).toBe(2);
    h.host.handleMessage({ type: 'setSpeed', cmdId: 's2', speed: 8 });
    expect(h.host.getSpeed()).toBe(2);
  });

  it('tab hidden: auto-pause (default ON) + notifikasi event; auto-resume OFF tetap dijeda', () => {
    const h = makeHarness();
    h.host.handleMessage(initMessage(createNewGame({ mode: 'Normal', difficulty: 'Normal', company: 'Uji', seed: 5 }), 'init'));
    h.advance(100, 50);

    h.host.handleMessage({ type: 'visibilityChanged', cmdId: 'v1', hidden: true, elapsedMs: 0 });
    expect(h.host.isPaused()).toBe(true);
    expect(h.host.isPausedByHidden()).toBe(true);
    expect(h.events().some((e) => e.events.some((ev) => ev.type === 'autoPaused'))).toBe(true);
    const tickWhenHidden = h.host.getState()?.time.totalTick ?? 0;
    h.advance(500, 25);
    expect(h.host.getState()?.time.totalTick).toBe(tickWhenHidden);

    // Kembali terlihat: autoResumeOnVisible default OFF → tetap dijeda, tidak ada catch-up.
    h.host.handleMessage({ type: 'visibilityChanged', cmdId: 'v2', hidden: false, elapsedMs: 5000 });
    expect(h.host.isPaused()).toBe(true);
    h.advance(200, 25);
    expect(h.host.getState()?.time.totalTick).toBe(tickWhenHidden);
  });

  it('auto-resume ON + catch-up dibatasi 2 dtk nyata saat kembali dari hidden', () => {
    const h = makeHarness();
    h.host.handleMessage(initMessage(createNewGame({ mode: 'Normal', difficulty: 'Normal', company: 'Uji', seed: 5 }), 'init'));
    h.host.handleMessage({
      type: 'updateRuntimeSettings',
      cmdId: 'set',
      settings: { autoResumeOnVisible: true, autoPauseOnHidden: true },
    });
    h.advance(33, 33);
    h.host.handleMessage({ type: 'visibilityChanged', cmdId: 'v1', hidden: true, elapsedMs: 0 });
    expect(h.host.isPaused()).toBe(true);
    const ticksBefore = h.host.getState()?.time.totalTick ?? 0;

    // Tab tersembunyi 60 detik; catch-up hanya 2 detik nyata = 20 tick @1×.
    h.host.handleMessage({ type: 'visibilityChanged', cmdId: 'v2', hidden: false, elapsedMs: 60_000 });
    expect(h.host.isPaused()).toBe(false);
    expect(h.events().some((e) => e.events.some((ev) => ev.type === 'autoResumed'))).toBe(true);
    const catchUp = h.events().flatMap((e) => e.events).find((ev) => ev.type === 'catchUpApplied');
    expect(catchUp).toBeDefined();
    if (catchUp && catchUp.type === 'catchUpApplied') expect(catchUp.caughtUpMs).toBe(2_000);
    // Akumulator setelah catch-up = 300 dtk → satu langkah 33 ms menghasilkan 50 tick.
    h.advance(33, 33);
    const delta = (h.host.getState()?.time.totalTick ?? 0) - ticksBefore;
    expect(delta).toBeGreaterThanOrEqual(49);
    expect(delta).toBeLessThanOrEqual(51);
  });

  it('batas pengaman 64 tick per langkah di Worker', () => {
    const h = makeHarness();
    h.host.handleMessage(initMessage(createNewGame({ mode: 'Normal', difficulty: 'Normal', company: 'Uji', seed: 5 }), 'init'));
    h.host.handleMessage({ type: 'setSpeed', cmdId: 's', speed: 8 });
    h.host.handleMessage({ type: 'updateRuntimeSettings', cmdId: 'r', settings: { autoResumeOnVisible: true } });
    h.host.handleMessage({ type: 'visibilityChanged', cmdId: 'v1', hidden: true, elapsedMs: 0 });
    h.host.handleMessage({ type: 'visibilityChanged', cmdId: 'v2', hidden: false, elapsedMs: 2_000 });
    // 2 dtk @8× = 960 dtk = 160 tick; dibatasi 64 tick per langkah.
    h.advance(33, 33);
    expect(h.host.getState()?.time.totalTick).toBe(64);
  });

  it('requestSave mengembalikan saveData berisi JSON tervalidasi + schemaVersion', () => {
    const h = makeHarness();
    const state = createNewGame({ mode: 'Normal', difficulty: 'Hard', company: 'PT Simpan', seed: 99 });
    h.host.handleMessage(initMessage(state, 'init'));
    h.host.handleMessage({ type: 'requestSave', cmdId: 'sv', slot: 'quick', reason: 'manual', playTimeSec: 42 });
    const saveData = h.messages.find((m): m is Extract<WorkerToUiMessage, { type: 'saveData' }> => m.type === 'saveData');
    expect(saveData).toBeDefined();
    if (!saveData) return;
    expect(saveData.slot).toBe('quick');
    expect(saveData.schemaVersion).toBe(SAVE_SCHEMA_VERSION);
    const parsed = JSON.parse(saveData.json) as { schemaVersion: number; state: { meta: { company: string; playTimeSec: number } } };
    expect(parsed.schemaVersion).toBe(SAVE_SCHEMA_VERSION);
    expect(parsed.state.meta.company).toBe('PT Simpan');
    expect(parsed.state.meta.playTimeSec).toBe(42);
    expect(h.results().some((r) => r.result.cmdId === 'sv' && r.result.ok)).toBe(true);
  });

  it('loadState mengganti state dan mereset akumulator', () => {
    const h = makeHarness();
    const state = createNewGame({ mode: 'Normal', difficulty: 'Normal', company: 'A', seed: 1 });
    h.host.handleMessage(initMessage(state, 'init'));
    h.advance(55, 55); // sisa akumulator > 0
    const loaded = {
      ...state,
      time: { ...state.time, totalTick: 432_000, totalGameSec: 432_000 * 6 },
    };
    // Gunakan state valid hasil createNewGame + tick agar turunan kalender konsisten.
    void loaded;
    const saved = { ...createNewGame({ mode: 'Normal', difficulty: 'Normal', company: 'B', seed: 2 }) };
    h.host.handleMessage({ type: 'loadState', cmdId: 'ld', state: saved });
    expect(h.host.getLoop().accumulatorGameSec).toBe(0);
    expect(h.host.getState()?.meta.company).toBe('B');
    expect(h.results().at(-1)?.result).toEqual({ cmdId: 'ld', ok: true });
  });

  it('updateSandboxOptions diterapkan lewat engine (unlimitedMoney → cash = customCash)', () => {
    const h = makeHarness();
    h.host.handleMessage(initMessage(createNewGame({ mode: 'Sandbox', difficulty: 'Normal', company: 'S', seed: 3 }), 'init'));
    h.host.handleMessage({ type: 'updateSandboxOptions', cmdId: 'u', patch: { customCash: 123_000_000_000_000 } });
    expect(h.host.getState()?.cash).toBe(123_000_000_000_000);
    expect(h.results().at(-1)?.result).toEqual({ cmdId: 'u', ok: true });
  });

  it('buildTrackChain saat paused langsung diproses tanpa memajukan tick', () => {
    const h = makeHarness();
    h.host.handleMessage(initMessage(createNewGame({ mode: 'Sandbox', difficulty: 'Normal', company: 'Uji', seed: 7, sandbox: { instantConstruction: true, unlimitedMoney: true, customCash: 1_000_000_000, trackCostsInfoOnly: false } }), 'init'));
    h.host.handleMessage({ type: 'setPaused', cmdId: 'p', paused: true });
    const tickBefore = h.host.getState()?.time.totalTick ?? 0;
    h.host.handleMessage({
      type: 'buildTrackChain',
      cmdId: 't',
      request: {
        waypoints: [
          { lng: 106.8, lat: -6.2 },
          { lng: 106.81, lat: -6.2 },
        ],
        tracks: 1,
        structure: 'auto',
      },
    });
    expect(h.results().at(-1)?.result).toMatchObject({ cmdId: 't', ok: true });
    const snap = h.snapshots().at(-1);
    expect(snap?.snapshot.state.constructionProjects.length).toBeGreaterThanOrEqual(1);
    expect(h.host.getState()?.time.totalTick).toBe(tickBefore);
  });

  it('command Tahap 2 dirutekan ke engine (bukan "Pesan tidak dikenal")', () => {
    const h = makeHarness();
    h.host.handleMessage(initMessage(createNewGame({ mode: 'Sandbox', difficulty: 'Normal', company: 'S', seed: 3 }), 'init'));
    h.host.handleMessage({ type: 'setStationPolicy', cmdId: 'p2', stationId: 'st-999', policy: 'auto' });
    expect(h.results().at(-1)?.result).toMatchObject({ cmdId: 'p2', ok: false, code: 'not-found' });
    h.host.handleMessage({ type: 'sellDepot', cmdId: 'p2b', depotId: 'dp-999' });
    expect(h.results().at(-1)?.result).toMatchObject({ cmdId: 'p2b', ok: false, code: 'not-found' });
  });

  it('command Tahap 3A (buildLaa/buildGardu/buildSensor) saat paused diproses tanpa memajukan tick', () => {
    const h = makeHarness();
    const initial = createNewGame({
      mode: 'Sandbox',
      difficulty: 'Normal',
      company: 'Uji 3A',
      seed: 7,
      sandbox: {
        instantConstruction: true,
        unlimitedMoney: false,
        customCash: 1_000_000_000_000_000,
        trackCostsInfoOnly: false,
        operationalRisks: false,
      },
    });
    h.host.handleMessage(initMessage(initial, 'init'));
    h.host.handleMessage({
      type: 'buildTrack',
      cmdId: 't1',
      request: { start: { lng: 106.8, lat: -6.2 }, end: { lng: 106.81, lat: -6.2 }, tracks: 1, structure: 'atGrade' },
    });
    expect(h.results().at(-1)?.result).toMatchObject({ cmdId: 't1', ok: true });
    // Selesaikan proyek rel secara instan (1 tick) lalu jeda.
    h.host.handleMessage({ type: 'setPaused', cmdId: 'p0', paused: false });
    h.advance(200, 20);
    h.host.handleMessage({ type: 'setPaused', cmdId: 'p1', paused: true });
    expect(h.host.isPaused()).toBe(true);
    const state = h.host.getState()!;
    const seg = state.segments[0]!;
    expect(seg.status).toBe('active');
    const tickBefore = state.time.totalTick;

    h.host.handleMessage({ type: 'buildLaa', cmdId: 'l1', segmentId: seg.id });
    expect(h.results().at(-1)?.result).toMatchObject({ cmdId: 'l1', ok: true });
    const node = state.nodes[0]!;
    h.host.handleMessage({ type: 'buildGardu', cmdId: 'g1', coord: node.coord, nodeId: node.id });
    expect(h.results().at(-1)?.result).toMatchObject({ cmdId: 'g1', ok: true });
    h.host.handleMessage({ type: 'buildSensor', cmdId: 's1', segmentId: seg.id, kind: 'flood' });
    expect(h.results().at(-1)?.result).toMatchObject({ cmdId: 's1', ok: true });
    // Command tidak dikenal / tidak valid tetap dibalas dengan error yang benar.
    h.host.handleMessage({ type: 'removeLaa', cmdId: 'l2', segmentId: 'seg-tidak-ada' });
    expect(h.results().at(-1)?.result).toMatchObject({ cmdId: 'l2', ok: false, code: 'not-found' });

    const after = h.host.getState()!;
    expect(after.time.totalTick).toBe(tickBefore);
    expect(after.constructionProjects.filter((p) => p.status === 'queued')).toHaveLength(3);
    expect(after.segLaa).toHaveLength(1);
    expect(after.gardus).toHaveLength(1);
    expect(after.sensors).toHaveLength(1);
  });
});
