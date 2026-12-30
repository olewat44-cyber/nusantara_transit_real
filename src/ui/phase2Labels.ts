/**
 * phase2Labels.ts — Label tampilan Bahasa Indonesia untuk entitas Tahap 2 (hanya string & tipe).
 */

import { DEFAULT_PROJECT_PACE, TICKS_PER_DAY, projectPaceTicks } from '../engine/balance';
import type { ProjectPace } from '../engine/balance';
import type { SpatialSensorKind, StationPlatformPolicy, TrackStructureKind, TrackStructureSelection } from '../engine/types';
import { formatNumber, formatRemainingDuration } from './format';
import { STR } from './strings.id';

export const STRUCTURE_OPTIONS: ReadonlyArray<TrackStructureSelection> = [
  'auto',
  'atGrade',
  'embankment',
  'bridge',
  'elevated',
  'tunnel',
];

export function structureLabel(kind: TrackStructureKind | TrackStructureSelection): string {
  switch (kind) {
    case 'auto':
      return STR.structureAuto;
    case 'atGrade':
      return STR.structureAtGrade;
    case 'embankment':
      return STR.structureEmbankment;
    case 'bridge':
      return STR.structureBridge;
    case 'elevated':
      return STR.structureElevated;
    case 'tunnel':
      return STR.structureTunnel;
  }
}

export function projectStatusLabel(status: 'queued' | 'active' | 'done' | 'cancelled'): string {
  switch (status) {
    case 'queued':
      return STR.constructionProjectQueued;
    case 'active':
      return STR.constructionProjectActive;
    case 'done':
      return STR.constructionProjectDone;
    case 'cancelled':
      return STR.constructionProjectCancelled;
  }
}

export function policyLabel(policy: StationPlatformPolicy): string {
  if (policy === 'auto') return STR.stationMgmtPolicyAuto;
  const n = policy.slice('prefer-'.length);
  return `${STR.stationMgmtPolicyPrefer} ${n}`;
}

export function sensorKindLabel(kind: SpatialSensorKind): string {
  switch (kind) {
    case 'flood':
      return STR.sensorKindFlood;
    case 'landslide':
      return STR.sensorKindLandslide;
    case 'seismic':
      return STR.sensorKindSeismic;
    case 'wind':
      return STR.sensorKindWind;
    case 'floodAndLandslide':
      return STR.sensorKindFloodAndLandslide;
  }
}

export function stationStatusLabel(status: string): string {
  if (status === 'active') return STR.stationMgmtStatusActive;
  if (status === 'constructing') return STR.stationMgmtStatusConstructing;
  return status;
}

export function envelopeLabel(key: string): string {
  switch (key) {
    case 'rel':
      return STR.envelopeRel;
    case 'stasiun':
      return STR.envelopeStation;
    case 'armada':
      return STR.envelopeFleet;
    case 'laa':
      return STR.envelopeLaa;
    case 'depo':
      return STR.envelopeDepot;
    case 'operasional':
      return STR.envelopeOperations;
    case 'cadangan':
      return STR.envelopeReserve;
    default:
      return key;
  }
}

/**
 * Estimasi durasi proyek dari jumlah HARI (tempo aktif diterapkan) — satu sumber dengan engine:
 * `projectPaceTicks` (balance.ts) lalu `formatRemainingDuration` agar cocok dengan progress bar peta.
 */
export function formatEstimateDays(
  days: number,
  instant: boolean,
  projectPace: ProjectPace = DEFAULT_PROJECT_PACE,
): string {
  if (instant) return STR.constructionInstant;
  return formatRemainingDuration(projectPaceTicks(days, false, projectPace));
}

/** Estimasi durasi proyek dari TICK yang sudah dihitung (mis. hasil `garduBuildTicksUi`). */
export function formatEstimateTicks(totalTicks: number, instant: boolean): string {
  if (instant) return STR.constructionInstant;
  return formatRemainingDuration(totalTicks);
}

export function formatRemainingDays(remainingTicks: number): string {
  const days = remainingTicks / TICKS_PER_DAY;
  return `${formatNumber(days, 1)} ${STR.constructionDaysUnit}`;
}
