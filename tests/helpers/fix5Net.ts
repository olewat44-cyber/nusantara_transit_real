/**
 * tests/helpers/fix5Net.ts — jaring uji 4B3-FIX5 (bukan berkas tes).
 *
 * Topologi:
 *   n0 (depo dp-1) --s1 single 200--> st-a --s2 double 1400--> st-b (through) --s3 double 700--> st-c
 */

import { createNewGame } from '../../src/engine/engine';
import { recomputeSegmentConnectivity } from '../../src/engine/network';
import { rebuildBlocks } from '../../src/engine/signaling/blocks';
import type {
  Coord,
  Depot,
  FleetUnit,
  GameState,
  Segment,
  Station,
  TrackNode,
} from '../../src/engine/types';
import type { ServiceRun } from '../../src/engine/types';

function node(id: string, lng: number, lat: number): Coord {
  return { lng, lat };
}

function makeNode(
  id: string,
  lng: number,
  kind: TrackNode['kind'],
  stationId: string | null,
  depotId: string | null = null,
): TrackNode {
  return { id, coord: node(id, lng, -6.2), kind, stationId, depotId };
}

function makeSegment(
  id: string,
  fromNodeId: string,
  toNodeId: string,
  tracks: 1 | 2,
  lengthM: number,
  lngFrom: number,
  lngTo: number,
): Segment {
  return {
    id,
    fromNodeId,
    toNodeId,
    from: { lng: lngFrom, lat: -6.2 },
    to: { lng: lngTo, lat: -6.2 },
    geometry: [
      { lng: lngFrom, lat: -6.2 },
      { lng: lngTo, lat: -6.2 },
    ],
    tracks,
    structure: 'atGrade',
    status: 'active',
    speedClassKmh: 120,
    speedLimitKmh: 120,
    electrified: true,
    lengthM,
    buildCost: 1,
    terrainMix: [],
    constructionProjectId: null,
    builtAtTick: 0,
    connectedToStation: true,
    usable: true,
    capacityFactor: 1,
    satisfactionPenaltyPerDay: 0,
    upgrade: null,
  } as Segment;
}

function makeStation(
  id: string,
  name: string,
  nodeId: string,
  lng: number,
  hasThroughTrack: boolean,
): Station {
  return {
    id,
    name,
    coord: { lng, lat: -6.2 },
    mode: 'KRL',
    status: 'active',
    platformTracks: 2,
    sidingTracks: 0,
    hasThroughTrack,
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
  };
}

export function makeUnit(id: string, modelId: string, category: FleetUnit['category']): FleetUnit {
  return {
    id,
    name: id,
    fleetNumber: id.toUpperCase(),
    buildYear: 2020,
    modelId: modelId as FleetUnit['modelId'],
    category,
    status: 'idle',
    depotId: 'dp-1',
    depotTrackIndex: 1,
    purchasedAtTick: 0,
    deliveryRemainingTicks: 0,
    deliveryTotalTicks: 0,
    condition: 100,
    ageDays: 0,
    coachCount: 0,
    coupledCoachIds: [],
    formationCars: 0,
    overheatHeat: 0,
    isOverheated: false,
    attachedLocomotiveId: null,
    purchaseCost: 1,
    maintenanceRemainingTicks: 0,
    maintenanceTotalTicks: 0,
  };
}

export function buildFix5Net(): GameState {
  const base = createNewGame({
    mode: 'Sandbox',
    difficulty: 'Normal',
    company: 'Uji Sinyal FIX5',
    seed: 505,
    sandbox: {
      unlimitedMoney: false,
      customCash: 50_000_000_000_000,
      instantConstruction: true,
      trackCostsInfoOnly: false,
    },
  });
  const nodes: TrackNode[] = [
    makeNode('n0', 106.74, 'depot', null, 'dp-1'),
    makeNode('n1', 106.76, 'station', 'st-a'),
    makeNode('n2', 106.83, 'station', 'st-b'),
    makeNode('n3', 106.89, 'station', 'st-c'),
  ];
  const segments: Segment[] = [
    makeSegment('s1', 'n0', 'n1', 1, 200, 106.74, 106.76),
    makeSegment('s2', 'n1', 'n2', 2, 1400, 106.76, 106.83),
    makeSegment('s3', 'n2', 'n3', 2, 700, 106.83, 106.89),
  ];
  const stations: Station[] = [
    makeStation('st-a', 'Stasiun A', 'n1', 106.76, false),
    makeStation('st-b', 'Stasiun B', 'n2', 106.83, true),
    makeStation('st-c', 'Stasiun C', 'n3', 106.89, false),
  ];
  const conn = recomputeSegmentConnectivity(nodes, segments, stations);
  const depot: Depot = {
    id: 'dp-1',
    name: 'Depo 1',
    coord: { lng: 106.74, lat: -6.2 },
    kind: 'small',
    slots: 6,
    status: 'active',
    buildCost: 1,
    builtAtTick: 0,
    constructionProjectId: null,
    upgradingProjectId: null,
    nodeId: 'n0',
  };
  return rebuildBlocks({
    ...base,
    nodes,
    segments: conn.segments,
    stations: conn.stations,
    depots: [depot],
    segLaa: segments.map((sg, i) => ({
      id: `laa-${i}`,
      segmentId: sg.id,
      status: 'active' as const,
      installedAtTick: 0,
      constructionProjectId: null,
      powered: true,
      distanceToGarduM: 100,
      poweredByGarduId: 'g1',
    })),
    fleet: {
      ...base.fleet,
      units: { ...base.fleet.units, loco1: makeUnit('loco1', 'CC201', 'diesel') },
    },
    networkVersion: base.networkVersion + 1,
    electrificationVersion: base.electrificationVersion + 1,
    settings: { ...base.settings, trainTimeScale: 'fast' },
  });
}

/** Rangkaian KA 4 gerbong di lajur fwd s1→s2 (kepala di `head`). */
export function fix5Run(head: number, coachCount = 4): ServiceRun {
  return {
    id: 'sv-fix5',
    lineId: 'ln-fix5',
    name: 'KA Uji',
    kind: 'kajj',
    color: '#2563EB',
    krlUnitId: null,
    locomotiveId: 'loco1',
    coachIds: Array.from({ length: coachCount }, (_, i) => `c${i + 1}`),
    coachDepotId: 'dp-1',
    locoDepotId: 'dp-1',
    phase: 'running',
    phaseRemainingSec: 0,
    direction: 1,
    pathKind: 'service',
    pathSegments: [
      { segmentId: 's1', dir: 'fwd', startArcM: 0, endArcM: 200 },
      { segmentId: 's2', dir: 'fwd', startArcM: 200, endArcM: 1600 },
      { segmentId: 's3', dir: 'fwd', startArcM: 1600, endArcM: 2300 },
    ],
    pathStops: [],
    pathLengthM: 2300,
    pathArcM: head,
    directionArc: 1,
    speedKmh: 0,
    targetSpeedKmh: 0,
    routeIndex: 0,
    currentSegmentId: 's2',
    currentArcM: head,
    nextStopStationId: 'st-c',
    lastPassedStationId: 'st-a',
    blockingReason: 'none',
    awaitingLocoReason: null,
    departureDelaySec: 0,
  } as ServiceRun;
}

export function withFix5Run(base: GameState, run: ServiceRun | null): GameState {
  return {
    ...base,
    services: {
      ...base.services,
      activeRuns: run ? { [run.id]: run } : {},
    },
  };
}
