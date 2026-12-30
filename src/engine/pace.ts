/**
 * pace.ts — Penerapan tempo proyek (`projectPace`) pada GameState (murni).
 *
 * Mengubah tempo TIDAK pernah menyentuh biaya (cost) proyek — hanya durasi (tick).
 * Saat `rescaleActive` aktif, seluruh proyek queued/active serta pengiriman/perawatan
 * armada yang sedang berjalan diskalakan proporsional dengan mempertahankan rasio progress.
 */

import {
  PROJECT_PACES,
  normalizeProjectPace,
  projectPaceMultiplier,
} from './balance';
import type { ProjectPace } from './balance';
import { projectPaceOf } from './defaults';
import type { GameState } from './types';

export interface RescaledTicks {
  readonly totalTicks: number;
  readonly remainingTicks: number;
}

/**
 * Skalakan pasangan (totalTicks, remainingTicks) dengan rasio tempo.
 * Invarian: `0 <= remainingTicks <= totalTicks`, dan `remainingTicks >= 1` bila belum selesai.
 */
export function rescaleTicks(
  totalTicks: number,
  remainingTicks: number,
  ratio: number,
): RescaledTicks {
  if (!Number.isFinite(totalTicks) || totalTicks <= 0) {
    return { totalTicks: Math.max(0, totalTicks), remainingTicks: 0 };
  }
  const safeRatio = Number.isFinite(ratio) && ratio > 0 ? ratio : 1;
  const newTotal = Math.max(1, Math.round(totalTicks * safeRatio));
  const progress = Math.min(1, Math.max(0, 1 - remainingTicks / totalTicks));
  const rawRemaining = Math.round(newTotal * (1 - progress));
  const newRemaining = Math.min(newTotal, Math.max(1, rawRemaining));
  return { totalTicks: newTotal, remainingTicks: newRemaining };
}

/** Sisa tick terpanjang dari proyek queued/active (null bila tidak ada) — untuk info ringkas UI. */
export function longestActiveProjectTicks(state: GameState): number | null {
  let longest: number | null = null;
  for (const project of state.constructionProjects) {
    if (project.status !== 'queued' && project.status !== 'active') continue;
    if (longest === null || project.remainingTicks > longest) longest = project.remainingTicks;
  }
  return longest;
}

/** Apakah nilai tempo valid (dipakai validasi command). */
export function isProjectPace(value: unknown): value is ProjectPace {
  return typeof value === 'string' && (PROJECT_PACES as ReadonlyArray<string>).includes(value);
}

/**
 * Terapkan tempo proyek baru ke state (murni).
 * `rescaleActive` = true → sesuaikan totalTicks/remainingTicks proyek & armada yang berjalan.
 */
export function withProjectPace(
  state: GameState,
  pace: ProjectPace,
  rescaleActive: boolean,
): GameState {
  const nextPace = normalizeProjectPace(pace);
  const oldPace = projectPaceOf(state);
  const ratio = projectPaceMultiplier(nextPace) / projectPaceMultiplier(oldPace);
  const settings = { ...(state.settings ?? {}), projectPace: nextPace };

  if (!rescaleActive || ratio === 1) {
    return { ...state, settings };
  }

  let projectsChanged = false;
  const constructionProjects = state.constructionProjects.map((project) => {
    if (project.status !== 'queued' && project.status !== 'active') return project;
    if (project.totalTicks <= 0) return project;
    const rescaled = rescaleTicks(project.totalTicks, project.remainingTicks, ratio);
    if (rescaled.totalTicks === project.totalTicks && rescaled.remainingTicks === project.remainingTicks) {
      return project;
    }
    projectsChanged = true;
    return { ...project, totalTicks: rescaled.totalTicks, remainingTicks: rescaled.remainingTicks };
  });

  let fleetChanged = false;
  const units = state.fleet.units;
  const nextUnits: Record<string, (typeof units)[string]> = {};
  for (const [id, unit] of Object.entries(units)) {
    let nextUnit = unit;
    if (unit.deliveryTotalTicks > 0) {
      const rescaled = rescaleTicks(unit.deliveryTotalTicks, unit.deliveryRemainingTicks, ratio);
      if (
        rescaled.totalTicks !== unit.deliveryTotalTicks ||
        rescaled.remainingTicks !== unit.deliveryRemainingTicks
      ) {
        nextUnit = {
          ...nextUnit,
          deliveryTotalTicks: rescaled.totalTicks,
          deliveryRemainingTicks: rescaled.remainingTicks,
        };
      }
    }
    if (unit.maintenanceTotalTicks > 0) {
      const rescaled = rescaleTicks(unit.maintenanceTotalTicks, unit.maintenanceRemainingTicks, ratio);
      if (
        rescaled.totalTicks !== unit.maintenanceTotalTicks ||
        rescaled.remainingTicks !== unit.maintenanceRemainingTicks
      ) {
        nextUnit = {
          ...nextUnit,
          maintenanceTotalTicks: rescaled.totalTicks,
          maintenanceRemainingTicks: rescaled.remainingTicks,
        };
      }
    }
    if (nextUnit !== unit) fleetChanged = true;
    nextUnits[id] = nextUnit;
  }

  const nextFleet = fleetChanged ? { ...state.fleet, units: nextUnits } : state.fleet;
  return {
    ...state,
    settings,
    constructionProjects: projectsChanged ? constructionProjects : state.constructionProjects,
    projectsVersion: projectsChanged ? state.projectsVersion + 1 : state.projectsVersion,
    fleet: nextFleet,
  };
}
