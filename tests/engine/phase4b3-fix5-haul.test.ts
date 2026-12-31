/**
 * tests/engine/phase4b3-fix5-haul.test.ts — 4B3-FIX5 poin 4.
 *
 * `hauling_out` hanya selama rangkaian masih keluar dari leher depo. Begitu ekor gerbong
 * terakhir melewati segmen leher depo, fase menjadi `running` — kereta sudah melaju di
 * jalur utama menuju stasiun awal (dulu `hauling_out` bertahan sampai tiba di stasiun,
 * sehingga kartu info menampilkan `hauling_out` sepanjang perjalanan).
 */

import { describe, expect, it } from 'vitest';
import { stepServicesTick } from '../../src/engine/services/runtime';
import { runTrainLengthM } from '../../src/engine/signaling/aspects';
import { servicePhaseLabel } from '../../src/ui/strings.id';
import { buildFix5Net, fix5Run, withFix5Run } from '../helpers/fix5Net';

describe('4B3-FIX5 — 4. hauling_out → running setelah ekor keluar leher depo', () => {
  it('fase berubah ke running saat ekor melewati ujung segmen leher depo (arc 200)', () => {
    const base = buildFix5Net();
    const run = {
      ...fix5Run(0),
      phase: 'hauling_out' as const,
      pathKind: 'to_origin' as const,
      pathSegments: [
        { segmentId: 's1', dir: 'fwd' as const, startArcM: 0, endArcM: 200 },
        { segmentId: 's2', dir: 'fwd' as const, startArcM: 200, endArcM: 1600 },
      ],
      pathStops: [],
      pathLengthM: 1600,
      pathArcM: 0,
      speedKmh: 0,
      targetSpeedKmh: 0,
    };
    let state = withFix5Run(base, run);
    const lenM = runTrainLengthM(state, run);
    expect(lenM).toBeGreaterThan(110);

    let sawHauling = false;
    let runningAt = Number.NaN;
    for (let i = 0; i < 4000; i += 1) {
      const stepped = stepServicesTick(state, 6).state;
      state = stepped;
      const current = Object.values(state.services.activeRuns)[0];
      if (!current) break;
      if (current.phase === 'hauling_out') sawHauling = true;
      if (current.phase === 'running' && Number.isNaN(runningAt)) {
        runningAt = current.pathArcM;
        break;
      }
      if (current.phase === 'dwelling') break;
    }
    expect(sawHauling).toBe(true);
    expect(Number.isFinite(runningAt)).toBe(true);
    // Transisi terjadi tepat saat ekor melewati ujung leher depo (arc 200) — bukan jauh
    // setelahnya di jalur utama.
    expect(runningAt - lenM).toBeGreaterThanOrEqual(200);
    expect(runningAt - lenM).toBeLessThan(200 + 40);
  });

  it('label fase Bahasa Indonesia (tidak pernah key mentah hauling_out)', () => {
    expect(servicePhaseLabel('hauling_out')).toBe('Keluar depo');
    expect(servicePhaseLabel('hauling_out')).not.toContain('_');
    expect(servicePhaseLabel('running')).not.toContain('_');
    expect(servicePhaseLabel(null)).not.toContain('_');
  });
});
