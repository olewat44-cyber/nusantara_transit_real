/**
 * defaults.ts — Nilai default runtime yang diturunkan dari balance.ts.
 * Dipisah dari types.ts agar types.ts murni berisi tipe.
 */

import {
  COMPANY_NAME_DEFAULT,
  DEFAULT_DIFFICULTY,
  DEFAULT_SPEED,
  DIFFICULTY_BALANCE,
  MAX_SPEED,
  SAVE_SCHEMA_VERSION,
  STARTING_REGION_ID,
} from './balance';
import type { GameMode, SandboxOptions } from './types';

export { projectPaceOf } from './balance';

/** 15 opsi Sandbox (GDD §4.2) dengan nilai default Tahap 1. */
export const DEFAULT_SANDBOX_OPTIONS: SandboxOptions = {
  unlimitedMoney: true,
  customCash: DIFFICULTY_BALANCE.Normal.initialMoney,
  operationalRisks: true,
  naturalDisasters: true,
  disasterFreqMult: 1,
  minorFaultFreqMult: 1,
  demandMult: 1,
  demandAlwaysFull: false,
  subsidies: true,
  allRegionsUnlocked: false,
  freeExpansion: false,
  autoResumeOnVisible: false,
  instantConstruction: false,
  trackCostsInfoOnly: true,
  maxSpeed: MAX_SPEED,
};

/** Opsi netral untuk mode Normal (tanpa bantuan Sandbox). */
export const NORMAL_MODE_SANDBOX_OPTIONS: SandboxOptions = {
  unlimitedMoney: false,
  customCash: 0,
  operationalRisks: true,
  naturalDisasters: true,
  disasterFreqMult: 1,
  minorFaultFreqMult: 1,
  demandMult: 1,
  demandAlwaysFull: false,
  subsidies: true,
  allRegionsUnlocked: false,
  freeExpansion: false,
  autoResumeOnVisible: false,
  instantConstruction: false,
  trackCostsInfoOnly: false,
  maxSpeed: MAX_SPEED,
};

export const GAME_DEFAULTS = {
  mode: 'Normal' as GameMode,
  difficulty: DEFAULT_DIFFICULTY,
  company: COMPANY_NAME_DEFAULT,
  speed: DEFAULT_SPEED,
  schemaVersion: SAVE_SCHEMA_VERSION,
  startingRegionId: STARTING_REGION_ID,
} as const;
