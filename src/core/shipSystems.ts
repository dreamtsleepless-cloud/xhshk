import { getCellMaxHp, getModuleDef, getPowerEfficiency } from './shipGrid';
import type { HullTier, ModuleDefinition, PlacedModule, ShipStats } from './types';

export const MIN_RAM_SPEED = 85;

export interface ShieldState {
  current: number;
  max: number;
  timeSinceHitSec: number;
  rechargeDelaySec: number;
  rechargeRate: number;
  overload?: number;
}

export interface RamImpactInput {
  relSpeed: number;
  attackerMass: number;
  defenderMass: number;
  attackerRamProws: number;
  attackerRamBonus: number;
  attackerRecoilReduction: number;
  defenderRamProws: number;
  defenderRamBonus: number;
  defenderRecoilReduction: number;
  isHostile?: boolean;
}

export interface RamImpactResult {
  triggered: boolean;
  damageToDefender: number;
  damageToAttacker: number;
}

export interface AutoRepairResult {
  repaired: boolean;
  nextCells: PlacedModule[];
  nextAccumulatorSec: number;
  totalHealed: number;
}

const clamp = (value: number, min: number, max: number): number => Math.max(min, Math.min(max, value));

export function createShieldState(stats: ShipStats): ShieldState {
  return {
    current: Math.max(0, stats.maxShield),
    max: Math.max(0, stats.maxShield),
    timeSinceHitSec: Math.max(0, stats.shieldRechargeDelaySec),
    rechargeDelaySec: Math.max(0, stats.shieldRechargeDelaySec),
    rechargeRate: Math.max(0, stats.shieldRechargeRate),
  };
}

export function syncShieldWithStats(state: ShieldState, stats: ShipStats): ShieldState {
  const nextMax = Math.max(0, stats.maxShield);
  if (nextMax === 0) {
    return {
      current: 0,
      max: 0,
      timeSinceHitSec: 0,
      rechargeDelaySec: 0,
      rechargeRate: 0,
    };
  }
  const current = state.max === 0 ? nextMax : clamp(state.current, 0, nextMax);
  return {
    current,
    max: nextMax,
    timeSinceHitSec: state.timeSinceHitSec,
    rechargeDelaySec: Math.max(0, stats.shieldRechargeDelaySec),
    rechargeRate: Math.max(0, stats.shieldRechargeRate),
    ...(state.overload && state.overload > 0 ? { overload: state.overload } : {}),
  };
}

export function applyOverloadShield(state: ShieldState, bonusShield: number): ShieldState {
  const bonus = Math.max(0, bonusShield);
  return {
    ...state,
    current: state.max,
    overload: Math.round(((state.overload ?? 0) + bonus) * 10) / 10,
  };
}

export function absorbDamageWithShield(
  state: ShieldState,
  damage: number,
): { nextState: ShieldState; absorbed: number; overflow: number } {
  const overloadCur = Math.max(0, state.overload ?? 0);
  if (damage <= 0 || (state.max <= 0 && overloadCur <= 0)) {
    return { nextState: { ...state }, absorbed: 0, overflow: Math.max(0, damage) };
  }
  const fromOverload = Math.min(overloadCur, damage);
  const afterOverload = damage - fromOverload;
  const fromCurrent = Math.min(state.current, afterOverload);
  const absorbed = fromOverload + fromCurrent;
  const overflow = Math.max(0, damage - absorbed);
  return {
    nextState: {
      ...state,
      current: Math.max(0, state.current - fromCurrent),
      overload: Math.max(0, overloadCur - fromOverload),
      timeSinceHitSec: 0,
    },
    absorbed,
    overflow,
  };
}

export function tickShieldRecharge(
  state: ShieldState,
  dtSec: number,
  powerEfficiency: number = 1,
): ShieldState {
  if (!Number.isFinite(dtSec) || dtSec <= 0) {
    return { ...state };
  }
  const nextOverload = (state.overload ?? 0) > 0 ? Math.max(0, (state.overload ?? 0) - 28 * dtSec) : 0;
  if (state.max <= 0) {
    return { ...state, overload: nextOverload };
  }
  const nextTimeSinceHit = state.timeSinceHitSec + dtSec;
  if (nextTimeSinceHit < state.rechargeDelaySec || state.current >= state.max) {
    return { ...state, timeSinceHitSec: nextTimeSinceHit, overload: nextOverload };
  }
  const rechargeWindow =
    state.timeSinceHitSec >= state.rechargeDelaySec ? dtSec : nextTimeSinceHit - state.rechargeDelaySec;
  const gain = state.rechargeRate * Math.max(0, powerEfficiency) * Math.max(0, rechargeWindow);
  return {
    ...state,
    current: Math.min(state.max, state.current + gain),
    timeSinceHitSec: nextTimeSinceHit,
    overload: nextOverload,
  };
}

export function calculateRamDamage(input: RamImpactInput): RamImpactResult {
  if (input.isHostile === false || !Number.isFinite(input.relSpeed) || input.relSpeed < MIN_RAM_SPEED) {
    return { triggered: false, damageToDefender: 0, damageToAttacker: 0 };
  }
  const base = (input.relSpeed - MIN_RAM_SPEED) * 0.24;
  const massRatioA = clamp(input.attackerMass / Math.max(12, input.defenderMass), 0.55, 2.0);
  const massRatioB = clamp(input.defenderMass / Math.max(12, input.attackerMass), 0.55, 2.0);

  const rawOnDefender = base * massRatioA * (input.attackerRamProws > 0 ? 1 + input.attackerRamBonus : 0.6);
  const rawOnAttacker = base * massRatioB * (input.defenderRamProws > 0 ? 1 + input.defenderRamBonus : 0.6);

  const damageToDefender = Math.max(1, Math.round(rawOnDefender * (1 - clamp(input.defenderRecoilReduction, 0, 0.85))));
  const damageToAttacker = Math.max(1, Math.round(rawOnAttacker * (1 - clamp(input.attackerRecoilReduction, 0, 0.85))));
  return { triggered: true, damageToDefender, damageToAttacker };
}

export function tickAutoRepair(
  cells: readonly PlacedModule[],
  accumulatorSec: number,
  dtSec: number,
  stats: ShipStats,
  catalog?: readonly ModuleDefinition[],
  hullTier?: HullTier,
): AutoRepairResult {
  const nextCells = cells.map((c) => ({ ...c }));
  if (stats.repairPerTick <= 0 || stats.repairIntervalSec <= 0 || !Number.isFinite(dtSec) || dtSec <= 0) {
    return { repaired: false, nextCells, nextAccumulatorSec: 0, totalHealed: 0 };
  }

  let acc = Math.max(0, accumulatorSec) + dtSec;
  let totalHealed = 0;
  const efficiency = getPowerEfficiency(stats.powerBalance);

  while (acc >= stats.repairIntervalSec) {
    acc -= stats.repairIntervalSec;
    let budget = Math.max(1, Math.round(stats.repairPerTick * efficiency));

    const damaged = nextCells
      .map((cell, index) => {
        const def = getModuleDef(cell.moduleId, catalog);
        const maxHp = def ? getCellMaxHp(cell, hullTier, catalog) : cell.hp;
        const ratio = maxHp > 0 ? cell.hp / maxHp : 1;
        return { cell, index, maxHp, ratio };
      })
      .filter((item) => item.cell.hp < item.maxHp)
      .sort((a, b) => {
        if (a.ratio !== b.ratio) return a.ratio - b.ratio;
        const aCore = a.cell.gx === 0 && a.cell.gy === 0 ? 0 : 1;
        const bCore = b.cell.gx === 0 && b.cell.gy === 0 ? 0 : 1;
        return aCore - bCore;
      });

    for (const item of damaged) {
      if (budget <= 0) break;
      const missing = item.maxHp - item.cell.hp;
      const heal = Math.min(budget, missing);
      item.cell.hp += heal;
      budget -= heal;
      totalHealed += heal;
    }
  }

  return { repaired: totalHealed > 0, nextCells, nextAccumulatorSec: acc, totalHealed };
}

export interface HeatState {
  current: number;
  max: number;
  coolingRate: number;
  overheated: boolean;
}

const WEAPON_SHOT_HEAT: Readonly<Record<string, number>> = {
  weapon_railgun: 18,
  weapon_scatter: 10,
  weapon_pulse: 5,
};

export function createHeatState(stats: ShipStats): HeatState {
  return {
    current: 0,
    max: Math.max(60, stats.heatCapacity ?? 100),
    coolingRate: Math.max(12, stats.coolingRate ?? 24),
    overheated: false,
  };
}

export function syncHeatWithStats(state: HeatState, stats: ShipStats): HeatState {
  const max = Math.max(60, stats.heatCapacity ?? 100);
  const current = clamp(state.current, 0, max);
  return {
    current,
    max,
    coolingRate: Math.max(12, stats.coolingRate ?? 24),
    overheated: state.overheated && current > max * 0.35,
  };
}

export function computeWeaponShotHeat(
  moduleId: string,
  totalWeaponCount: number,
  catalog?: readonly ModuleDefinition[],
): number {
  const fromDef = getModuleDef(moduleId, catalog)?.stats.heatPerShot;
  const base = fromDef !== undefined && Number.isFinite(fromDef) ? fromDef : (WEAPON_SHOT_HEAT[moduleId] ?? 6);
  const mult = 1 + Math.max(0, totalWeaponCount - 4) * 0.16;
  return Math.round(base * mult * 100) / 100;
}

export function addWeaponHeat(
  state: HeatState,
  amount: number,
): { nextState: HeatState; triggeredOverheat: boolean } {
  if (!Number.isFinite(amount) || amount <= 0) {
    return { nextState: { ...state }, triggeredOverheat: false };
  }
  const current = Math.min(state.max, Math.round((state.current + amount) * 100) / 100);
  const triggeredOverheat = !state.overheated && current >= state.max;
  return {
    nextState: {
      ...state,
      current,
      overheated: state.overheated || current >= state.max,
    },
    triggeredOverheat,
  };
}

export function tickHeatCooling(
  state: HeatState,
  dtSec: number,
  powerEfficiency = 1,
): HeatState {
  if (!Number.isFinite(dtSec) || dtSec <= 0 || state.current <= 0) {
    return { ...state };
  }
  const rate = state.coolingRate * Math.max(0.4, powerEfficiency) * (state.overheated ? 1.15 : 1);
  const current = Math.max(0, Math.round((state.current - rate * dtSec) * 100) / 100);
  const overheated = state.overheated ? current > state.max * 0.35 : false;
  return { ...state, current, overheated };
}
