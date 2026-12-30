/**
 * tests/ui/fleet-checkbox-safety.test.ts — regresi crash `Cannot read properties of null
 * (reading 'checked' | 'value')` akibat `Event.currentTarget` di-null-kan setelah handler.
 */

import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { toggleCoachDraft } from '../../src/ui/screens/FleetPanel';

function walk(dir: string, out: string[] = []): string[] {
  for (const entry of readdirSync(dir)) {
    const full = join(dir, entry);
    if (statSync(full).isDirectory()) walk(full, out);
    else if (/\.(ts|tsx)$/.test(entry)) out.push(full.replace(/\\/g, '/'));
  }
  return out;
}

/**
 * Cari setiap `setX((prev) => ...)` lalu ambil rentang argumen updater dengan pencocokan
 * kurung seimbang; kembalikan true bila ada `.currentTarget.` di dalam updater tersebut.
 */
function findLazyCurrentTargetInUpdater(source: string): string | null {
  const marker = /set[A-Za-z0-9_]+\(\(/g;
  let match = marker.exec(source);
  while (match !== null) {
    const start = match.index + match[0].length - 1; // posisi '(' pembuka argumen updater
    let depth = 0;
    let end = start;
    for (let i = start; i < source.length; i += 1) {
      const ch = source[i];
      if (ch === '(') depth += 1;
      else if (ch === ')') {
        depth -= 1;
        if (depth === 0) {
          end = i;
          break;
        }
      }
    }
    const region = source.slice(start, end);
    if (region.includes('.currentTarget.')) {
      const line = source.slice(0, match.index).split('\n').length;
      return `baris ${line}: ${region.slice(0, 120).replace(/\s+/g, ' ')}`;
    }
    match = marker.exec(source);
  }
  return null;
}

describe('sapuan total event.currentTarget.* di src/ui & src/app', () => {
  it('tidak ada updater setState((prev) => ...) yang membaca event.currentTarget', () => {
    const files = [...walk('src/ui'), ...walk('src/app')];
    expect(files.length).toBeGreaterThan(10);
    const hits: string[] = [];
    for (const file of files) {
      const source = readFileSync(file, 'utf8');
      if (!source.includes('currentTarget')) continue;
      const bad = findLazyCurrentTargetInUpdater(source);
      if (bad) hits.push(`${file} → ${bad}`);
    }
    expect(hits, hits.join('\n')).toEqual([]);
  });

  it('semua akses .currentTarget.* berada di handler sinkron (bukan requestAnimationFrame/setTimeout/Promise)', () => {
    const files = [...walk('src/ui'), ...walk('src/app')];
    const hits: string[] = [];
    for (const file of files) {
      const source = readFileSync(file, 'utf8');
      const lines = source.split('\n');
      lines.forEach((line, index) => {
        if (!line.includes('.currentTarget.')) return;
        const context = lines.slice(Math.max(0, index - 3), index + 1).join(' ');
        if (/setTimeout\(|requestAnimationFrame\(|\.then\(/.test(context)) {
          hits.push(`${file}:${index + 1}`);
        }
      });
    }
    expect(hits, hits.join('\n')).toEqual([]);
  });
});

describe('Panel Armada — toggle checkbox aman dari event.currentTarget null', () => {
  it('toggleCoachDraft: centang → lepas → centang berulang deterministik', () => {
    let draft: Readonly<Record<string, ReadonlyArray<string>>> = {};
    draft = toggleCoachDraft(draft, 'loco-1', 'coach-1', true);
    expect(draft['loco-1']).toEqual(['coach-1']);
    draft = toggleCoachDraft(draft, 'loco-1', 'coach-2', true);
    expect(draft['loco-1']).toEqual(['coach-1', 'coach-2']);
    draft = toggleCoachDraft(draft, 'loco-1', 'coach-1', false);
    expect(draft['loco-1']).toEqual(['coach-2']);
    draft = toggleCoachDraft(draft, 'loco-1', 'coach-1', true);
    expect(draft['loco-1']).toEqual(['coach-2', 'coach-1']);
    draft = toggleCoachDraft(draft, 'loco-1', 'coach-1', true);
    expect(draft['loco-1']).toEqual(['coach-2', 'coach-1']);
  });

  it('simulasi event React: currentTarget di-null-kan setelah handler mengembalikan updater (checked & value)', () => {
    const event = {
      currentTarget: { checked: true } as { checked: boolean } | null,
    };
    let applied: Readonly<Record<string, ReadonlyArray<string>>> = {};
    const isChecked = event.currentTarget?.checked === true;
    const updater = (prev: Readonly<Record<string, ReadonlyArray<string>>>) =>
      toggleCoachDraft(prev, 'loco-1', 'coach-1', isChecked);
    event.currentTarget = null;
    applied = updater(applied);
    expect(applied['loco-1']).toEqual(['coach-1']);

    // Pola select `<select onChange>`: nilai dibaca sinkron sebelum setState.
    const selectEvent = { currentTarget: { value: '8' } as { value: string } | null };
    let draft: Record<string, number> = {};
    const nextValue = Number(selectEvent.currentTarget?.value ?? 0);
    const selectUpdater = (prev: Record<string, number>) => ({ ...prev, formation: nextValue });
    selectEvent.currentTarget = null;
    draft = selectUpdater(draft);
    expect(draft['formation']).toBe(8);
  });

  it('FleetPanel & StationManagement tidak membaca currentTarget.value di dalam updater', () => {
    const fleet = readFileSync('src/ui/screens/FleetPanel.tsx', 'utf8');
    const station = readFileSync('src/ui/screens/StationManagement.tsx', 'utf8');
    expect(findLazyCurrentTargetInUpdater(fleet)).toBeNull();
    expect(findLazyCurrentTargetInUpdater(station)).toBeNull();
  });
});
