import { getFactions, getUsedCargoVolume } from './economy';
import {
  calculateShipStats,
  getModuleCatalog,
  getModuleDef,
  placeModule,
  removeModule,
  validateModulePlacement,
} from './shipGrid';
import type { FactionDefinition, ModuleDefinition, PlacedModule, PlayerState } from './types';

export const WORKSHOP_GRID_RADIUS = 4;

export type WorkshopFailureReason =
  | 'out_of_bounds'
  | 'insufficient_warehouse'
  | 'invalid_placement'
  | 'core_protected'
  | 'not_found'
  | 'cargo_exceeds_capacity'
  | 'no_damage'
  | 'insufficient_credits'
  | 'unknown_module'
  | 'core_not_for_sale';

export interface WorkshopMutationResult {
  success: boolean;
  reason?: WorkshopFailureReason;
  playerState: PlayerState;
  returnedModules?: string[];
  repairCost?: number;
}

export interface RepairQuote {
  damagedCount: number;
  missingHp: number;
  totalCost: number;
}

function clonePlayer(player: PlayerState): PlayerState {
  return {
    ...player,
    credits: player.credits,
    shipCells: player.shipCells.map((c) => ({ ...c })),
    cargo: { ...player.cargo },
    moduleWarehouse: { ...player.moduleWarehouse },
    reputation: { ...player.reputation },
    ...(player.wingmen
      ? { wingmen: player.wingmen.map((w) => ({ ...w, shipCells: w.shipCells.map((c) => ({ ...c })) })) }
      : {}),
    ...(player.activeMissions
      ? { activeMissions: player.activeMissions.map((m) => ({ ...m, reward: { ...m.reward } })) }
      : {}),
  };
}

export function isWithinWorkshopGrid(
  gx: number,
  gy: number,
  radius: number = WORKSHOP_GRID_RADIUS,
): boolean {
  return Number.isInteger(gx) && Number.isInteger(gy) && Math.abs(gx) <= radius && Math.abs(gy) <= radius;
}

export function getValidPlacementCoords(
  cells: readonly PlacedModule[],
  moduleId: string,
  radius: number = WORKSHOP_GRID_RADIUS,
  catalog?: readonly ModuleDefinition[],
): Array<{ gx: number; gy: number }> {
  const valid: Array<{ gx: number; gy: number }> = [];
  for (let gy = -radius; gy <= radius; gy++) {
    for (let gx = -radius; gx <= radius; gx++) {
      if (validateModulePlacement(cells, gx, gy, moduleId, catalog).valid) {
        valid.push({ gx, gy });
      }
    }
  }
  return valid;
}

export function calculateRepairQuote(
  cells: readonly PlacedModule[],
  catalog?: readonly ModuleDefinition[],
): RepairQuote {
  let damagedCount = 0;
  let missingHp = 0;
  for (const cell of cells) {
    const def = getModuleDef(cell.moduleId, catalog);
    if (!def) continue;
    const missing = Math.max(0, def.maxHp - cell.hp);
    if (missing > 0) {
      damagedCount += 1;
      missingHp += missing;
    }
  }
  const totalCost = missingHp === 0 ? 0 : Math.max(10, Math.ceil(missingHp * 0.4));
  return { damagedCount, missingHp, totalCost };
}

export function repairAllModules(
  player: PlayerState,
  catalog?: readonly ModuleDefinition[],
): WorkshopMutationResult {
  const quote = calculateRepairQuote(player.shipCells, catalog);
  if (quote.missingHp === 0) {
    return { success: false, reason: 'no_damage', playerState: clonePlayer(player), repairCost: 0 };
  }
  if (player.credits < quote.totalCost) {
    return {
      success: false,
      reason: 'insufficient_credits',
      playerState: clonePlayer(player),
      repairCost: quote.totalCost,
    };
  }

  const next = clonePlayer(player);
  next.credits -= quote.totalCost;
  next.shipCells = next.shipCells.map((cell) => {
    const def = getModuleDef(cell.moduleId, catalog);
    return def ? { ...cell, hp: def.maxHp } : cell;
  });
  return { success: true, playerState: next, repairCost: quote.totalCost };
}

export function installWarehouseModule(
  player: PlayerState,
  gx: number,
  gy: number,
  moduleId: string,
  radius: number = WORKSHOP_GRID_RADIUS,
  catalog?: readonly ModuleDefinition[],
): WorkshopMutationResult {
  if (!isWithinWorkshopGrid(gx, gy, radius)) {
    return { success: false, reason: 'out_of_bounds', playerState: clonePlayer(player) };
  }
  const stock = player.moduleWarehouse[moduleId] ?? 0;
  if (stock < 1) {
    return { success: false, reason: 'insufficient_warehouse', playerState: clonePlayer(player) };
  }

  const placed = placeModule(player.shipCells, gx, gy, moduleId, catalog);
  if (!placed.valid) {
    return { success: false, reason: 'invalid_placement', playerState: clonePlayer(player) };
  }

  const next = clonePlayer(player);
  next.shipCells = placed.cells;
  if (stock - 1 > 0) {
    next.moduleWarehouse[moduleId] = stock - 1;
  } else {
    delete next.moduleWarehouse[moduleId];
  }
  return { success: true, playerState: next };
}

export function uninstallModuleToWarehouse(
  player: PlayerState,
  gx: number,
  gy: number,
  catalog?: readonly ModuleDefinition[],
): WorkshopMutationResult {
  if (gx === 0 && gy === 0) {
    return { success: false, reason: 'core_protected', playerState: clonePlayer(player) };
  }

  const target = player.shipCells.find((c) => c.gx === gx && c.gy === gy);
  if (!target) {
    return { success: false, reason: 'not_found', playerState: clonePlayer(player) };
  }

  const removal = removeModule(player.shipCells, gx, gy);
  if (!removal.removed) {
    return { success: false, reason: 'not_found', playerState: clonePlayer(player) };
  }

  const nextStats = calculateShipStats(removal.remainingCells, catalog);
  const usedCargo = getUsedCargoVolume(player.cargo);
  if (usedCargo > nextStats.cargoCapacity) {
    return { success: false, reason: 'cargo_exceeds_capacity', playerState: clonePlayer(player) };
  }

  const next = clonePlayer(player);
  next.shipCells = removal.remainingCells;

  const returnedModules = [target.moduleId, ...removal.detachedCells.map((c) => c.moduleId)];
  for (const modId of returnedModules) {
    next.moduleWarehouse[modId] = (next.moduleWarehouse[modId] ?? 0) + 1;
  }

  return { success: true, playerState: next, returnedModules };
}

export const BASE_SHOP_MODULE_IDS = new Set([
  'hull_scrap',
  'thruster_ion',
  'weapon_pulse',
  'cargo_pod',
  'reactor_mini',
]);

export function getStationShopModules(
  factionId: string,
  moduleCatalog: readonly ModuleDefinition[] = getModuleCatalog(),
  factions: readonly FactionDefinition[] = getFactions(),
): { modules: ModuleDefinition[]; specialtyIds: Set<string> } {
  const faction = factions.find((f) => f.id === factionId);
  const allowedIds = faction?.shopModules;
  if (!allowedIds || allowedIds.length === 0) {
    const modules = moduleCatalog.filter((m) => m.category !== 'core');
    const specialtyIds = new Set(modules.filter((m) => !BASE_SHOP_MODULE_IDS.has(m.id)).map((m) => m.id));
    return { modules, specialtyIds };
  }

  const byId = new Map(moduleCatalog.map((m) => [m.id, m]));
  const modules: ModuleDefinition[] = [];
  const specialtyIds = new Set<string>();
  for (const id of allowedIds) {
    const def = byId.get(id);
    if (!def || def.category === 'core') continue;
    modules.push(def);
    if (!BASE_SHOP_MODULE_IDS.has(def.id)) specialtyIds.add(def.id);
  }
  return { modules, specialtyIds };
}

export function buyModuleFromShop(
  player: PlayerState,
  moduleId: string,
  catalog?: readonly ModuleDefinition[],
): WorkshopMutationResult {
  const def = getModuleDef(moduleId, catalog);
  if (!def) {
    return { success: false, reason: 'unknown_module', playerState: clonePlayer(player) };
  }
  if (def.category === 'core') {
    return { success: false, reason: 'core_not_for_sale', playerState: clonePlayer(player) };
  }
  if (player.credits < def.cost) {
    return { success: false, reason: 'insufficient_credits', playerState: clonePlayer(player) };
  }

  const next = clonePlayer(player);
  next.credits -= def.cost;
  next.moduleWarehouse[moduleId] = (next.moduleWarehouse[moduleId] ?? 0) + 1;
  return { success: true, playerState: next };
}
