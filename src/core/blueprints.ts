import { getUsedCargoVolume } from './economy';
import {
  calculateShipStats,
  findDisconnectedCells,
  getModuleCatalog,
} from './shipGrid';
import type {
  BlueprintCell,
  HullTier,
  ModuleDefinition,
  PlacedModule,
  PlayerState,
  SavedBlueprint,
} from './types';
import {
  WORKSHOP_GRID_RADIUS,
  getHullGridRadius,
  isWithinWorkshopGrid,
  resolvePlayerHullTier,
} from './workshop';

export interface ModuleCountEntry {
  moduleId: string;
  name: string;
  count: number;
  unitCost: number;
  totalCost: number;
}

export interface SkippedCellInfo {
  gx: number;
  gy: number;
  moduleId: string;
  name: string;
  reason: 'disconnected' | 'out_of_bounds';
  message: string;
}

export interface PlannedCellPlacement {
  gx: number;
  gy: number;
  moduleId: string;
  source: 'core' | 'owned' | 'buyable';
}

export interface BlueprintCellStatus {
  gx: number;
  gy: number;
  moduleId: string;
  status: 'core' | 'owned' | 'buyable' | 'unavailable' | 'out_of_bounds';
}

export interface BlueprintRestorePlan {
  blueprintId: string;
  blueprintName: string;
  maxGridRadius: number;
  totalTargetNonCore: number;
  ownedUsed: ModuleCountEntry[];
  ownedUsedCount: number;
  buyableAtStation: ModuleCountEntry[];
  buyableCount: number;
  totalBuyCost: number;
  unavailable: ModuleCountEntry[];
  unavailableCount: number;
  outOfBounds: SkippedCellInfo[];
  ownedOnlyCells: PlannedCellPlacement[];
  buyAndFillCells: PlannedCellPlacement[];
  skippedDisconnectedOwnedOnly: SkippedCellInfo[];
  skippedDisconnectedBuyAndFill: SkippedCellInfo[];
  skippedDisconnected: SkippedCellInfo[];
  cellStatuses: BlueprintCellStatus[];
}

export type BlueprintRestoreMode = 'owned_only' | 'buy_and_fill';

export type BlueprintRestoreFailureReason =
  | 'invalid_blueprint'
  | 'insufficient_credits'
  | 'cargo_exceeds_capacity';

export interface ApplyBlueprintRestoreOptions {
  mode: BlueprintRestoreMode;
  stationShopModuleIds: readonly string[] | ReadonlySet<string>;
  moduleCatalog?: readonly ModuleDefinition[];
  maxGridRadius?: number;
  allowPartialPurchase?: boolean;
}

export interface ApplyBlueprintRestoreResult {
  success: boolean;
  reason?: BlueprintRestoreFailureReason;
  mode: BlueprintRestoreMode;
  playerState: PlayerState;
  plan: BlueprintRestorePlan;
  installedCount: number;
  boughtModules: ModuleCountEntry[];
  spentCredits: number;
  returnedToWarehouseCount: number;
  skippedDisconnected: SkippedCellInfo[];
  outOfBounds: SkippedCellInfo[];
  missingUnavailable: ModuleCountEntry[];
  missingBuyable: ModuleCountEntry[];
  affordableCount?: number;
  affordableCost?: number;
}

const HULL_PREFIX_BY_TIER: Readonly<Record<HullTier, string>> = {
  1: '拾荒艇',
  2: '护卫舰',
  3: '巡洋舰',
  4: '无畏堡垒',
};

const ORTHO_DIRS: ReadonlyArray<readonly [number, number]> = [[1, 0], [-1, 0], [0, 1], [0, -1]];
const coordKey = (gx: number, gy: number): string => `${gx},${gy}`;

function clonePlayerWithBlueprints(player: PlayerState): PlayerState {
  return {
    ...player,
    shipCells: player.shipCells.map((c) => ({ ...c })),
    cargo: { ...player.cargo },
    moduleWarehouse: { ...player.moduleWarehouse },
    reputation: { ...player.reputation },
    ...(player.wingmen ? { wingmen: player.wingmen.map((w) => ({ ...w, shipCells: w.shipCells.map((c) => ({ ...c })) })) } : {}),
    ...(player.activeMissions ? { activeMissions: player.activeMissions.map((m) => ({ ...m, reward: { ...m.reward } })) } : {}),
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

function buildCountEntries(counts: Map<string, number>, modMap: Map<string, ModuleDefinition>): ModuleCountEntry[] {
  const entries: ModuleCountEntry[] = [];
  for (const [moduleId, count] of counts.entries()) {
    if (count <= 0) continue;
    const def = modMap.get(moduleId);
    const unitCost = def?.cost ?? 0;
    entries.push({
      moduleId,
      name: def?.name ?? moduleId,
      count,
      unitCost,
      totalCost: unitCost * count,
    });
  }
  return entries;
}

function orderCellsByBfs(cells: readonly BlueprintCell[]): BlueprintCell[] {
  const map = new Map<string, BlueprintCell>();
  for (const cell of cells) {
    const key = coordKey(cell.gx, cell.gy);
    if (!map.has(key)) map.set(key, cell);
  }
  const ordered: BlueprintCell[] = [];
  const visited = new Set<string>([coordKey(0, 0)]);
  const queue: Array<{ gx: number; gy: number }> = [{ gx: 0, gy: 0 }];

  for (let head = 0; head < queue.length; head++) {
    const cur = queue[head];
    for (const [dx, dy] of ORTHO_DIRS) {
      const nx = cur.gx + dx;
      const ny = cur.gy + dy;
      const key = coordKey(nx, ny);
      if (visited.has(key)) continue;
      const cell = map.get(key);
      if (!cell) continue;
      visited.add(key);
      queue.push({ gx: nx, gy: ny });
      ordered.push(cell);
    }
  }
  for (const cell of cells) {
    if (!(cell.gx === 0 && cell.gy === 0) && !visited.has(coordKey(cell.gx, cell.gy))) {
      visited.add(coordKey(cell.gx, cell.gy));
      ordered.push(cell);
    }
  }
  return ordered;
}

function filterConnectedPlacements(
  coreCell: PlacedModule,
  placements: readonly PlannedCellPlacement[],
  modMap: Map<string, ModuleDefinition>,
): { connected: PlannedCellPlacement[]; skipped: SkippedCellInfo[] } {
  const sourceByKey = new Map<string, PlannedCellPlacement['source']>();
  const dummyCells: PlacedModule[] = [{ ...coreCell }];
  for (const p of placements) {
    sourceByKey.set(coordKey(p.gx, p.gy), p.source);
    dummyCells.push({ gx: p.gx, gy: p.gy, moduleId: p.moduleId, hp: modMap.get(p.moduleId)?.maxHp ?? 1 });
  }
  const { connected, detached } = findDisconnectedCells(dummyCells);
  const connectedPlacements: PlannedCellPlacement[] = connected.map((c) => ({
    gx: c.gx,
    gy: c.gy,
    moduleId: c.moduleId,
    source: c.gx === 0 && c.gy === 0 ? 'core' : (sourceByKey.get(coordKey(c.gx, c.gy)) ?? 'owned'),
  }));
  const skipped: SkippedCellInfo[] = detached.map((c) => {
    const name = modMap.get(c.moduleId)?.name ?? c.moduleId;
    return {
      gx: c.gx,
      gy: c.gy,
      moduleId: c.moduleId,
      name,
      reason: 'disconnected',
      message: `${name} (${c.gx},${c.gy}) 因中间缺少连接模块无法连通核心，已暂存仓库`,
    };
  });
  return { connected: connectedPlacements, skipped };
}

function poolOwnedModules(
  currentShipCells: readonly PlacedModule[],
  warehouse: Readonly<Record<string, number>>,
  modMap: Map<string, ModuleDefinition>,
): Map<string, number> {
  const pool = new Map<string, number>();
  for (const [modId, qty] of Object.entries(warehouse)) {
    if (qty > 0 && modMap.has(modId) && modMap.get(modId)!.category !== 'core') {
      pool.set(modId, (pool.get(modId) ?? 0) + Math.floor(qty));
    }
  }
  for (const cell of currentShipCells) {
    if (cell.gx === 0 && cell.gy === 0) continue;
    const def = modMap.get(cell.moduleId);
    if (!def || def.category === 'core') continue;
    pool.set(cell.moduleId, (pool.get(cell.moduleId) ?? 0) + 1);
  }
  return pool;
}

export function suggestBlueprintName(player: PlayerState): string {
  const prefix = HULL_PREFIX_BY_TIER[resolvePlayerHullTier(player)];
  const existing = new Set((player.savedBlueprints ?? []).map((bp) => bp.name));
  for (let i = 1; i <= 999; i++) {
    const candidate = `${prefix}-方案${i}`;
    if (!existing.has(candidate)) return candidate;
  }
  return `${prefix}-方案`;
}

export function saveShipBlueprint(
  player: PlayerState,
  name: string,
  options?: { overwriteId?: string; now?: number },
): { success: boolean; reason?: 'empty_name' | 'invalid_ship'; blueprint?: SavedBlueprint; playerState: PlayerState } {
  const trimmed = name.trim().slice(0, 24);
  if (!trimmed) return { success: false, reason: 'empty_name', playerState: clonePlayerWithBlueprints(player) };
  if (!player.shipCells.some((c) => c.gx === 0 && c.gy === 0)) {
    return { success: false, reason: 'invalid_ship', playerState: clonePlayerWithBlueprints(player) };
  }

  const now = options?.now ?? Date.now();
  const cells: BlueprintCell[] = player.shipCells.map((c) => ({ gx: c.gx, gy: c.gy, moduleId: c.moduleId }));
  const next = clonePlayerWithBlueprints(player);
  const list = [...(next.savedBlueprints ?? [])];
  const idx = options?.overwriteId ? list.findIndex((b) => b.id === options.overwriteId) : -1;

  if (idx !== -1) {
    const updated: SavedBlueprint = { ...list[idx], name: trimmed, cells, createdAt: now };
    list[idx] = updated;
    next.savedBlueprints = list;
    return { success: true, blueprint: updated, playerState: next };
  }

  const existingIds = new Set(list.map((b) => b.id));
  let seq = list.length + 1;
  let id = `bp_${now}_${seq}`;
  while (existingIds.has(id)) {
    seq += 1;
    id = `bp_${now}_${seq}`;
  }
  const created: SavedBlueprint = { id, name: trimmed, cells, createdAt: now };
  list.push(created);
  next.savedBlueprints = list;
  return { success: true, blueprint: created, playerState: next };
}

export function deleteShipBlueprint(
  player: PlayerState,
  blueprintId: string,
): { deleted: boolean; playerState: PlayerState } {
  const next = clonePlayerWithBlueprints(player);
  const before = next.savedBlueprints?.length ?? 0;
  const filtered = (next.savedBlueprints ?? []).filter((b) => b.id !== blueprintId);
  if (filtered.length === before) return { deleted: false, playerState: next };
  next.savedBlueprints = filtered;
  return { deleted: true, playerState: next };
}

export function planBlueprintRestore(
  blueprint: Pick<SavedBlueprint, 'id' | 'name' | 'cells'>,
  currentShipCells: readonly PlacedModule[],
  warehouse: Readonly<Record<string, number>>,
  stationShopModuleIds: readonly string[] | ReadonlySet<string>,
  moduleCatalog: readonly ModuleDefinition[] = getModuleCatalog(),
  maxGridRadius: number = WORKSHOP_GRID_RADIUS,
): BlueprintRestorePlan {
  const modMap = new Map(moduleCatalog.map((m) => [m.id, m]));
  const shopSet = new Set<string>();
  for (const id of stationShopModuleIds) {
    const def = modMap.get(id);
    if (def && def.category !== 'core') shopSet.add(id);
  }

  const ownedPool = poolOwnedModules(currentShipCells, warehouse, modMap);
  const remainingOwned = new Map(ownedPool);
  const inBoundsNonCore: BlueprintCell[] = [];
  const outOfBounds: SkippedCellInfo[] = [];
  const cellStatusMap = new Map<string, BlueprintCellStatus>();

  for (const cell of blueprint.cells) {
    if (cell.gx === 0 && cell.gy === 0) {
      cellStatusMap.set(coordKey(0, 0), { gx: 0, gy: 0, moduleId: cell.moduleId, status: 'core' });
      continue;
    }
    const def = modMap.get(cell.moduleId);
    if (!def || def.category === 'core') continue;
    if (!isWithinWorkshopGrid(cell.gx, cell.gy, maxGridRadius)) {
      outOfBounds.push({
        gx: cell.gx,
        gy: cell.gy,
        moduleId: cell.moduleId,
        name: def.name,
        reason: 'out_of_bounds',
        message: `${def.name} (${cell.gx},${cell.gy}) 超出当前船体网格范围`,
      });
      cellStatusMap.set(coordKey(cell.gx, cell.gy), { gx: cell.gx, gy: cell.gy, moduleId: cell.moduleId, status: 'out_of_bounds' });
      continue;
    }
    inBoundsNonCore.push(cell);
  }

  const orderedCells = orderCellsByBfs(inBoundsNonCore);
  const ownedCounts = new Map<string, number>();
  const buyableCounts = new Map<string, number>();
  const unavailableCounts = new Map<string, number>();
  const ownedPlacements: PlannedCellPlacement[] = [];
  const buyablePlacements: PlannedCellPlacement[] = [];

  for (const cell of orderedCells) {
    const stock = remainingOwned.get(cell.moduleId) ?? 0;
    if (stock > 0) {
      remainingOwned.set(cell.moduleId, stock - 1);
      ownedCounts.set(cell.moduleId, (ownedCounts.get(cell.moduleId) ?? 0) + 1);
      ownedPlacements.push({ gx: cell.gx, gy: cell.gy, moduleId: cell.moduleId, source: 'owned' });
      cellStatusMap.set(coordKey(cell.gx, cell.gy), { gx: cell.gx, gy: cell.gy, moduleId: cell.moduleId, status: 'owned' });
    } else if (shopSet.has(cell.moduleId)) {
      buyableCounts.set(cell.moduleId, (buyableCounts.get(cell.moduleId) ?? 0) + 1);
      buyablePlacements.push({ gx: cell.gx, gy: cell.gy, moduleId: cell.moduleId, source: 'buyable' });
      cellStatusMap.set(coordKey(cell.gx, cell.gy), { gx: cell.gx, gy: cell.gy, moduleId: cell.moduleId, status: 'buyable' });
    } else {
      unavailableCounts.set(cell.moduleId, (unavailableCounts.get(cell.moduleId) ?? 0) + 1);
      cellStatusMap.set(coordKey(cell.gx, cell.gy), { gx: cell.gx, gy: cell.gy, moduleId: cell.moduleId, status: 'unavailable' });
    }
  }

  const currentCore = currentShipCells.find((c) => c.gx === 0 && c.gy === 0);
  const bpCore = blueprint.cells.find((c) => c.gx === 0 && c.gy === 0);
  const coreModId = currentCore?.moduleId ?? bpCore?.moduleId ?? 'core_mk1';
  const coreCell: PlacedModule = currentCore ? { ...currentCore } : { gx: 0, gy: 0, moduleId: coreModId, hp: modMap.get(coreModId)?.maxHp ?? 100 };

  const ownedConn = filterConnectedPlacements(coreCell, ownedPlacements, modMap);
  const fullConn = filterConnectedPlacements(coreCell, [...ownedPlacements, ...buyablePlacements], modMap);

  const ownedUsed = buildCountEntries(ownedCounts, modMap);
  const buyableAtStation = buildCountEntries(buyableCounts, modMap);
  const unavailable = buildCountEntries(unavailableCounts, modMap);
  const buyableCount = buyablePlacements.length;

  return {
    blueprintId: blueprint.id,
    blueprintName: blueprint.name,
    maxGridRadius,
    totalTargetNonCore: inBoundsNonCore.length + outOfBounds.length,
    ownedUsed,
    ownedUsedCount: ownedPlacements.length,
    buyableAtStation,
    buyableCount,
    totalBuyCost: buyableAtStation.reduce((sum, e) => sum + e.totalCost, 0),
    unavailable,
    unavailableCount: unavailable.reduce((sum, e) => sum + e.count, 0),
    outOfBounds,
    ownedOnlyCells: ownedConn.connected,
    buyAndFillCells: fullConn.connected,
    skippedDisconnectedOwnedOnly: ownedConn.skipped,
    skippedDisconnectedBuyAndFill: fullConn.skipped,
    skippedDisconnected: buyableCount > 0 ? fullConn.skipped : ownedConn.skipped,
    cellStatuses: Array.from(cellStatusMap.values()),
  };
}

export function applyBlueprintRestore(
  player: PlayerState,
  blueprint: Pick<SavedBlueprint, 'id' | 'name' | 'cells'>,
  options: ApplyBlueprintRestoreOptions,
): ApplyBlueprintRestoreResult {
  const catalog = options.moduleCatalog ?? getModuleCatalog();
  const modMap = new Map(catalog.map((m) => [m.id, m]));
  const maxGridRadius = options.maxGridRadius ?? getHullGridRadius(resolvePlayerHullTier(player));
  const plan = planBlueprintRestore(blueprint, player.shipCells, player.moduleWarehouse, options.stationShopModuleIds, catalog, maxGridRadius);

  const currentCore = player.shipCells.find((c) => c.gx === 0 && c.gy === 0);
  if (!currentCore) {
    return {
      success: false,
      reason: 'invalid_blueprint',
      mode: options.mode,
      playerState: clonePlayerWithBlueprints(player),
      plan,
      installedCount: 0,
      boughtModules: [],
      spentCredits: 0,
      returnedToWarehouseCount: 0,
      skippedDisconnected: [],
      outOfBounds: plan.outOfBounds,
      missingUnavailable: plan.unavailable,
      missingBuyable: plan.buyableAtStation,
    };
  }

  let finalPlacements = plan.ownedOnlyCells;
  let skippedDisconnected = plan.skippedDisconnectedOwnedOnly;
  const boughtCounts = new Map<string, number>();
  let spentCredits = 0;
  let missingBuyable = plan.buyableAtStation;
  let affordableCount: number | undefined;
  let affordableCost: number | undefined;

  if (options.mode === 'buy_and_fill') {
    const buyableOrdered = orderCellsByBfs(
      plan.cellStatuses
        .filter((c) => c.status === 'buyable')
        .map((c) => ({ gx: c.gx, gy: c.gy, moduleId: c.moduleId })),
    );

    let budget = player.credits;
    let canAffordCount = 0;
    let canAffordCost = 0;
    const chosenBuyable: PlannedCellPlacement[] = [];
    const unboughtCounts = new Map<string, number>();

    for (const cell of buyableOrdered) {
      const cost = modMap.get(cell.moduleId)?.cost ?? 0;
      if (budget >= cost) {
        budget -= cost;
        canAffordCount += 1;
        canAffordCost += cost;
        chosenBuyable.push({ gx: cell.gx, gy: cell.gy, moduleId: cell.moduleId, source: 'buyable' });
      } else {
        unboughtCounts.set(cell.moduleId, (unboughtCounts.get(cell.moduleId) ?? 0) + 1);
      }
    }
    affordableCount = canAffordCount;
    affordableCost = canAffordCost;

    if (player.credits < plan.totalBuyCost && !options.allowPartialPurchase) {
      return {
        success: false,
        reason: 'insufficient_credits',
        mode: options.mode,
        playerState: clonePlayerWithBlueprints(player),
        plan,
        installedCount: 0,
        boughtModules: [],
        spentCredits: 0,
        returnedToWarehouseCount: 0,
        skippedDisconnected: plan.skippedDisconnectedBuyAndFill,
        outOfBounds: plan.outOfBounds,
        missingUnavailable: plan.unavailable,
        missingBuyable: plan.buyableAtStation,
        affordableCount,
        affordableCost,
      };
    }

    if (player.credits >= plan.totalBuyCost) {
      for (const entry of plan.buyableAtStation) boughtCounts.set(entry.moduleId, entry.count);
      spentCredits = plan.totalBuyCost;
      finalPlacements = plan.buyAndFillCells;
      skippedDisconnected = plan.skippedDisconnectedBuyAndFill;
      missingBuyable = [];
    } else {
      for (const cell of chosenBuyable) boughtCounts.set(cell.moduleId, (boughtCounts.get(cell.moduleId) ?? 0) + 1);
      spentCredits = canAffordCost;
      missingBuyable = buildCountEntries(unboughtCounts, modMap);
      const ownedBase: PlannedCellPlacement[] = plan.cellStatuses
        .filter((c) => c.status === 'owned')
        .map((c) => ({ gx: c.gx, gy: c.gy, moduleId: c.moduleId, source: 'owned' }));
      const partialConn = filterConnectedPlacements(currentCore, [...ownedBase, ...chosenBuyable], modMap);
      finalPlacements = partialConn.connected;
      skippedDisconnected = partialConn.skipped;
    }
  }

  // 构建新飞船模块列表并优先保留原有坐标与高耐久 HP
  const existingByCoord = new Map<string, PlacedModule>();
  const hpPoolByMod = new Map<string, number[]>();
  for (const cell of player.shipCells) {
    if (cell.gx === 0 && cell.gy === 0) continue;
    existingByCoord.set(coordKey(cell.gx, cell.gy), cell);
  }
  const matchedKeys = new Set<string>();
  for (const p of finalPlacements) {
    if (p.source === 'core') continue;
    const match = existingByCoord.get(coordKey(p.gx, p.gy));
    if (match && match.moduleId === p.moduleId) matchedKeys.add(coordKey(p.gx, p.gy));
  }
  for (const cell of player.shipCells) {
    if ((cell.gx === 0 && cell.gy === 0) || matchedKeys.has(coordKey(cell.gx, cell.gy))) continue;
    const arr = hpPoolByMod.get(cell.moduleId) ?? [];
    arr.push(cell.hp);
    hpPoolByMod.set(cell.moduleId, arr);
  }
  for (const arr of hpPoolByMod.values()) arr.sort((a, b) => b - a);

  const nextShipCells: PlacedModule[] = [{ ...currentCore }];
  const installedCounts = new Map<string, number>();

  for (const p of finalPlacements) {
    if (p.source === 'core') continue;
    const def = modMap.get(p.moduleId);
    if (!def) continue;
    installedCounts.set(p.moduleId, (installedCounts.get(p.moduleId) ?? 0) + 1);
    let hp = def.maxHp;
    if (p.source === 'owned') {
      const exact = existingByCoord.get(coordKey(p.gx, p.gy));
      if (exact && exact.moduleId === p.moduleId && matchedKeys.has(coordKey(p.gx, p.gy))) {
        hp = exact.hp;
      } else {
        const pool = hpPoolByMod.get(p.moduleId);
        if (pool && pool.length > 0) hp = pool.shift()!;
      }
    }
    nextShipCells.push({ gx: p.gx, gy: p.gy, moduleId: p.moduleId, hp });
  }

  const nextStats = calculateShipStats(nextShipCells, catalog);
  if (getUsedCargoVolume(player.cargo) > nextStats.cargoCapacity) {
    return {
      success: false,
      reason: 'cargo_exceeds_capacity',
      mode: options.mode,
      playerState: clonePlayerWithBlueprints(player),
      plan,
      installedCount: 0,
      boughtModules: [],
      spentCredits: 0,
      returnedToWarehouseCount: 0,
      skippedDisconnected,
      outOfBounds: plan.outOfBounds,
      missingUnavailable: plan.unavailable,
      missingBuyable: plan.buyableAtStation,
      affordableCount,
      affordableCost,
    };
  }

  const ownedPool = poolOwnedModules(player.shipCells, player.moduleWarehouse, modMap);
  const allModIds = new Set<string>([
    ...ownedPool.keys(),
    ...boughtCounts.keys(),
    ...installedCounts.keys(),
  ]);
  const nextWarehouse: Record<string, number> = {};
  for (const modId of allModIds) {
    const qty = (ownedPool.get(modId) ?? 0) + (boughtCounts.get(modId) ?? 0) - (installedCounts.get(modId) ?? 0);
    if (qty > 0) nextWarehouse[modId] = qty;
  }

  const nextPlayer = clonePlayerWithBlueprints(player);
  nextPlayer.credits -= spentCredits;
  nextPlayer.shipCells = nextShipCells;
  nextPlayer.moduleWarehouse = nextWarehouse;

  const returnedCount = Array.from(hpPoolByMod.values()).reduce((sum, arr) => sum + arr.length, 0);
  return {
    success: true,
    mode: options.mode,
    playerState: nextPlayer,
    plan,
    installedCount: nextShipCells.length - 1,
    boughtModules: buildCountEntries(boughtCounts, modMap),
    spentCredits,
    returnedToWarehouseCount: returnedCount,
    skippedDisconnected,
    outOfBounds: plan.outOfBounds,
    missingUnavailable: plan.unavailable,
    missingBuyable,
    affordableCount,
    affordableCost,
  };
}
