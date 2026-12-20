import { getFactions, getUsedCargoVolume } from './economy';
import {
  calculateShipStats,
  getCellMaxHp,
  getModuleCatalog,
  getModuleDef,
  placeModule,
  removeModule,
  syncCoreHpForHullTier,
  validateModulePlacement,
} from './shipGrid';
import type {
  DockKind,
  FactionDefinition,
  HullTier,
  ModuleDefinition,
  PlacedModule,
  PlayerBaseState,
  PlayerState,
  StationState,
} from './types';

export const WORKSHOP_GRID_RADIUS = 4;

export interface HullTierSpec {
  tier: HullTier;
  name: string;
  gridSize: number;
  radius: number;
  maxWingmen: number;
  upgradeCost: number;
  description: string;
}

export const HULL_TIER_SPECS: Readonly<Record<HullTier, HullTierSpec>> = {
  1: { tier: 1, name: 'T1 拾荒艇', gridSize: 5, radius: 2, maxWingmen: 1, upgradeCost: 0, description: '5×5 轻快骨架 · 核心耐久 100 · 可指挥 1 架僚机' },
  2: { tier: 2, name: 'T2 护卫舰', gridSize: 7, radius: 3, maxWingmen: 2, upgradeCost: 1400, description: '7×7 扩容骨架 · 核心耐久 160 · 可指挥 2 架僚机' },
  3: { tier: 3, name: 'T3 巡洋舰', gridSize: 9, radius: 4, maxWingmen: 4, upgradeCost: 4000, description: '9×9 巡洋骨架 · 核心耐久 240 · 可指挥 4 架僚机' },
  4: { tier: 4, name: 'T4 无畏堡垒', gridSize: 13, radius: 6, maxWingmen: 6, upgradeCost: 9500, description: '13×13 巨舰骨架 · 核心耐久 360 · 可指挥 6 架僚机' },
};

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
  | 'core_not_for_sale'
  | 'max_tier'
  | 'not_allowed_here';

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
    ...(player.tradeCharterStationIds ? { tradeCharterStationIds: [...player.tradeCharterStationIds] } : {}),
    ...(player.achievedAmbitions ? { achievedAmbitions: [...player.achievedAmbitions] } : {}),
    ...(player.savedBlueprints
      ? { savedBlueprints: player.savedBlueprints.map((bp) => ({ ...bp, cells: bp.cells.map((c) => ({ ...c })) })) }
      : {}),
    ...(player.playerDiplomacy
      ? { playerDiplomacy: Object.fromEntries(Object.entries(player.playerDiplomacy).map(([k, v]) => [k, { ...v }])) }
      : {}),
    ...(player.activeEventModifiers
      ? { activeEventModifiers: player.activeEventModifiers.map((m) => ({ ...m })) }
      : {}),
  };
}

export function inferMinHullTier(cells: readonly PlacedModule[], wingmenCount = 0): HullTier {
  let maxCoord = 0;
  for (const c of cells) {
    const m = Math.max(Math.abs(c.gx), Math.abs(c.gy));
    if (m > maxCoord) maxCoord = m;
  }
  if (maxCoord > 4 || wingmenCount > 4) return 4;
  if (maxCoord > 3 || wingmenCount > 2) return 3;
  if (maxCoord > 2 || wingmenCount > 1) return 2;
  return 1;
}

export function resolvePlayerHullTier(player: Pick<PlayerState, 'hullTier' | 'shipCells' | 'wingmen'>): HullTier {
  const minTier = inferMinHullTier(player.shipCells, player.wingmen?.length ?? 0);
  const current = player.hullTier ?? 1;
  return Math.max(current, minTier) as HullTier;
}

export function getHullGridRadius(tier: HullTier): number {
  return HULL_TIER_SPECS[tier].radius;
}

export function getWingmanLimitForTier(tier: HullTier): number {
  return HULL_TIER_SPECS[tier].maxWingmen;
}

export function canUpgradeHullAt(
  dockKind: DockKind,
  station?: Pick<StationState, 'stationType'>,
  playerBase?: Pick<PlayerBaseState, 'claimed'> | null,
): boolean {
  if (dockKind === 'player_base') return Boolean(playerBase?.claimed);
  if (dockKind === 'station') return (station?.stationType ?? 'capital') === 'capital';
  return false;
}

export function upgradePlayerHullTier(
  player: PlayerState,
  options?: { canUpgradeHere?: boolean },
): { success: boolean; reason?: WorkshopFailureReason; nextTier: HullTier; cost: number; playerState: PlayerState } {
  const currentTier = resolvePlayerHullTier(player);
  if (options?.canUpgradeHere === false) {
    return { success: false, reason: 'not_allowed_here', nextTier: currentTier, cost: 0, playerState: clonePlayer(player) };
  }
  if (currentTier >= 4) {
    return { success: false, reason: 'max_tier', nextTier: 4, cost: 0, playerState: clonePlayer(player) };
  }
  const nextTier = (currentTier + 1) as HullTier;
  const cost = HULL_TIER_SPECS[nextTier].upgradeCost;
  if (player.credits < cost) {
    return { success: false, reason: 'insufficient_credits', nextTier, cost, playerState: clonePlayer(player) };
  }
  const next = clonePlayer(player);
  next.credits -= cost;
  next.hullTier = nextTier;
  next.shipCells = syncCoreHpForHullTier(next.shipCells, currentTier, nextTier);
  return { success: true, nextTier, cost, playerState: next };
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
  hullTier?: HullTier,
): RepairQuote {
  let damagedCount = 0;
  let missingHp = 0;
  for (const cell of cells) {
    const def = getModuleDef(cell.moduleId, catalog);
    if (!def) continue;
    const maxHp = getCellMaxHp(cell, hullTier, catalog);
    const missing = Math.max(0, maxHp - cell.hp);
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
  const hullTier = resolvePlayerHullTier(player);
  const quote = calculateRepairQuote(player.shipCells, catalog, hullTier);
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
    return def ? { ...cell, hp: getCellMaxHp(cell, hullTier, catalog) } : cell;
  });
  return { success: true, playerState: next, repairCost: quote.totalCost };
}

export function installWarehouseModule(
  player: PlayerState,
  gx: number,
  gy: number,
  moduleId: string,
  radius?: number,
  catalog?: readonly ModuleDefinition[],
): WorkshopMutationResult {
  const effectiveRadius =
    radius ?? (player.hullTier !== undefined ? getHullGridRadius(resolvePlayerHullTier(player)) : WORKSHOP_GRID_RADIUS);
  if (!isWithinWorkshopGrid(gx, gy, effectiveRadius)) {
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
  station?: Pick<StationState, 'shopModules'>,
): { modules: ModuleDefinition[]; specialtyIds: Set<string> } {
  const faction = factions.find((f) => f.id === factionId);
  const allowedIds = station?.shopModules && station.shopModules.length > 0 ? station.shopModules : faction?.shopModules;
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
  options?: { discountMultiplier?: number },
): WorkshopMutationResult {
  const def = getModuleDef(moduleId, catalog);
  if (!def) {
    return { success: false, reason: 'unknown_module', playerState: clonePlayer(player) };
  }
  if (def.category === 'core') {
    return { success: false, reason: 'core_not_for_sale', playerState: clonePlayer(player) };
  }
  const effectiveCost = Math.max(1, Math.round(def.cost * (options?.discountMultiplier ?? 1)));
  if (player.credits < effectiveCost) {
    return { success: false, reason: 'insufficient_credits', playerState: clonePlayer(player) };
  }

  const next = clonePlayer(player);
  next.credits -= effectiveCost;
  next.moduleWarehouse[moduleId] = (next.moduleWarehouse[moduleId] ?? 0) + 1;
  return { success: true, playerState: next };
}
