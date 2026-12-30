import { describe, expect, it } from 'vitest';
import { createNewGame } from '../../src/engine/engine';
import { SimHost } from '../../src/worker/simHost';
import type { WorkerToUiMessage } from '../../src/worker/protocol';

function countSnapshots(messages: ReadonlyArray<WorkerToUiMessage>): number {
  return messages.filter((message) => message.type === 'snapshot').length;
}

/** Jalankan SimHost 2 detik nyata (langkah 33 ms) pada kecepatan tertentu dengan jam palsu. */
function snapshotsInTwoSeconds(speed: number): { readonly snapshots: number; readonly ticks: number } {
  let nowMs = 1_000;
  const messages: WorkerToUiMessage[] = [];
  const host = new SimHost({ now: () => nowMs, post: (message) => messages.push(message) });
  const state = createNewGame({ mode: 'Sandbox', difficulty: 'Normal', company: 'Uji Cadence', seed: 77 });
  host.handleMessage({ type: 'init', cmdId: 'init', state, regionData: null });
  host.handleMessage({ type: 'setSpeed', cmdId: 'speed', speed });
  host.handleMessage({ type: 'setPaused', cmdId: 'pause', paused: false });
  const before = countSnapshots(messages);
  for (let elapsed = 0; elapsed < 2_000; elapsed += 33) {
    nowMs += 33;
    host.step();
  }
  const snapshots = countSnapshots(messages) - before;
  const ticks = host.getState()?.time.totalTick ?? 0;
  return { snapshots, ticks };
}

describe('PD-5 — throttle snapshot adaptif pada kecepatan tinggi (hemat CPU 8x)', () => {
  it('8x mengirim snapshot lebih jarang daripada 1x (~5-6 Hz vs ~10 Hz) meski tick jauh lebih banyak', () => {
    const slow = snapshotsInTwoSeconds(1);
    const fast = snapshotsInTwoSeconds(8);
    expect(fast.ticks).toBeGreaterThan(slow.ticks * 4);
    expect(fast.snapshots).toBeGreaterThan(2);
    // 2000 ms / 180 ms ≈ 11-12 snapshot pada 8x (vs ~20 pada 1x).
    expect(fast.snapshots).toBeLessThanOrEqual(14);
    expect(slow.snapshots).toBeGreaterThanOrEqual(fast.snapshots - 1);
    expect(slow.snapshots).toBeLessThanOrEqual(22);
  });
});
