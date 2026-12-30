/**
 * sim.worker.ts — Loop waktu tetap di Web Worker.
 *
 * Main thread/UI tidak pernah memodifikasi GameState langsung. Komunikasi:
 *   UI → Worker : Command + pesan kontrol runtime (lihat protocol.ts)
 *   Worker → UI : commandResult, snapshot (10 Hz), events, saveData, stats
 *
 * Timer internal 33 ms; dt nyata diukur dengan performance.now() (boleh di Worker).
 */

import { WORKER_TICK_INTERVAL_MS } from '../engine/balance';
import { isUiToWorkerMessage } from './protocol';
import type { UiToWorkerMessage, WorkerToUiMessage } from './protocol';
import { SimHost } from './simHost';

interface WorkerScope {
  postMessage(message: WorkerToUiMessage): void;
  addEventListener(type: 'message', listener: (event: MessageEvent<unknown>) => void): void;
}

const scope = globalThis as unknown as WorkerScope;

const host = new SimHost({
  now: () => performance.now(),
  post: (message) => scope.postMessage(message),
});

scope.addEventListener('message', (event) => {
  const data: unknown = event.data;
  if (!isUiToWorkerMessage(data)) {
    scope.postMessage({
      type: 'commandResult',
      result: { cmdId: 'unknown', ok: false, error: 'Format pesan tidak valid.', code: 'invalid-command' },
    });
    return;
  }
  host.handleMessage(data as UiToWorkerMessage);
});

setInterval(() => host.step(), WORKER_TICK_INTERVAL_MS);
