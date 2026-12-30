/**
 * tests/render/service-render.test.ts — Tahap 4B2: offset lajur jalur ganda & parkir depo.
 */

import { describe, expect, it } from 'vitest';
import { buildServiceTrackPath, offsetPolyline } from '../../src/render/trains/servicePath';
import { buildDepotParkedConsists } from '../../src/render/trains/trainGeometry';
import type { Segment } from '../../src/engine/types';

const SEG: Segment = {
  id: 'seg-1',
  fromNodeId: 'n1',
  toNodeId: 'n2',
  from: { lng: 106.8, lat: -6.2 },
  to: { lng: 106.8, lat: -6.19 },
  tracks: 2,
  structure: 'atGrade',
  status: 'active',
  speedClassKmh: 120,
  speedLimitKmh: 120,
  electrified: true,
  lengthM: 1113,
  buildCost: 1,
  terrainMix: [],
  constructionProjectId: null,
  builtAtTick: 0,
  connectedToStation: true,
  usable: true,
  capacityFactor: 1,
  satisfactionPenaltyPerDay: 0,
  upgrade: null,
};

describe('4B2 — offset lajur jalur ganda', () => {
  it('dua arah berlawanan duduk di sisi berlawanan (RUNNING_HAND kanan)', () => {
    const segById = new Map([['seg-1', SEG]]);
    const route = [{ segmentId: 'seg-1', dir: 'fwd' as const, startArcM: 0, endArcM: 1113 }];
    const fwd = buildServiceTrackPath(segById, route, false, 'right');
    const bwd = buildServiceTrackPath(segById, route, true, 'right');
    expect(fwd.path.length).toBeGreaterThanOrEqual(2);
    expect(bwd.path.length).toBeGreaterThanOrEqual(2);
    // Forward ke utara → lajur kanan = sisi timur (lng lebih besar dari 106.8).
    const fwdMid = fwd.path[0]!;
    const bwdMid = bwd.path[0]!;
    expect(fwdMid[0]).toBeGreaterThan(106.8);
    // Backward ke selatan → lajur kanan = sisi barat (lng lebih kecil).
    expect(bwdMid[0]).toBeLessThan(106.8);
    // Titik tengah keduanya berseberangan (dot < 0).
    const dx = fwdMid[0] - 106.8;
    const dx2 = bwdMid[0] - 106.8;
    expect(dx * dx2).toBeLessThan(0);
  });

  it('offsetPolyline menggeser tegak lurus sejauh halfM', () => {
    const line: ReadonlyArray<readonly [number, number]> = [
      [106.8, -6.2],
      [106.8, -6.19],
    ];
    const shifted = offsetPolyline(line, 5, 'right');
    const mPerLon = 111_320 * Math.cos((-6.2 * Math.PI) / 180);
    const eastM = (shifted[0]![0] - 106.8) * mPerLon;
    expect(eastM).toBeCloseTo(5, 1);
  });
});

describe('4B2 — unit assigned tidak diparkir dobel di depo', () => {
  it('buildDepotParkedConsists mengecualikan status assigned', () => {
    const sidings = [
      {
        depotId: 'depA',
        trackIndex: 1,
        points: [
          [106.8, -6.2],
          [106.8, -6.195],
        ] as ReadonlyArray<readonly [number, number]>,
      },
      {
        depotId: 'depA',
        trackIndex: 2,
        points: [
          [106.8, -6.2],
          [106.801, -6.195],
        ] as ReadonlyArray<readonly [number, number]>,
      },
    ];
    const consists = buildDepotParkedConsists({
      units: [
        {
          id: 'u1',
          name: 'CC 201 83 01',
          modelId: 'CC201',
          category: 'diesel',
          coachCount: 4,
          depotId: 'depA',
          status: 'assigned',
        },
        {
          id: 'u2',
          name: 'CC 201 83 02',
          modelId: 'CC201',
          category: 'diesel',
          coachCount: 0,
          depotId: 'depA',
          status: 'idle',
        },
      ],
      sidings,
    });
    expect(consists.map((c) => c.id)).toEqual(['depot-u2']);
  });
});
