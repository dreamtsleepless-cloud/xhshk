import blueprintsData from '../data/blueprints.json';
import modulesData from '../data/modules.json';
import {
  TILE_SIZE,
  type BlueprintDefinition,
  type DamageCellResult,
  type HullTier,
  type ModuleDefinition,
  type PlacedModule,
  type PlacementValidationResult,
  type PlaceModuleResult,
  type RemoveModuleResult,
  type ShipStats,
} from './types';

const ORTHOGONAL_DIRS: ReadonlyArray<readonly [number, number]> = [[1, 0], [-1, 0], [0, 1], [0, -1]];
const DEFAULT_MODULES = modulesData as ModuleDefinition[];
const DEFAULT_BLUEPRINTS = blueprintsData as BlueprintDefinition[];
const cellKey = (gx: number, gy: number): string => `${gx},${gy}`;
const cloneCells = (cells: readonly PlacedModule[]): PlacedModule[] => cells.map((c) => ({ ...c }));
const buildModuleMap = (catalog: readonly ModuleDefinition[]): Map<string, ModuleDefinition> =>
  new Map(catalog.map((mod) => [mod.id, mod]));

export function getModuleCatalog(): readonly ModuleDefinition[] { return DEFAULT_MODULES; }
export function getModuleDef(moduleId: string, catalog: readonly ModuleDefinition[] = DEFAULT_MODULES): ModuleDefinition | undefined {
  return catalog.find((mod) => mod.id === moduleId);
}
export function getBlueprintCatalog(): readonly BlueprintDefinition[] { return DEFAULT_BLUEPRINTS; }

export function getCellMaxHp(
  cell: Pick<PlacedModule, 'gx' | 'gy' | 'moduleId'>,
  hullTier?: HullTier,
  catalog: readonly ModuleDefinition[] = DEFAULT_MODULES,
): number {
  const def = getModuleDef(cell.moduleId, catalog);
  if (!def) return 100;
  if (cell.gx === 0 && cell.gy === 0 && hullTier) {
    const tiered = def.stats.coreMaxHpByTier?.[String(hullTier)];
    if (typeof tiered === 'number' && Number.isFinite(tiered) && tiered > 0) {
      return tiered;
    }
  }
  return def.maxHp;
}

export function syncCoreHpForHullTier(
  cells: readonly PlacedModule[],
  prevTier: HullTier,
  nextTier: HullTier,
  catalog: readonly ModuleDefinition[] = DEFAULT_MODULES,
): PlacedModule[] {
  return cells.map((cell) => {
    if (cell.gx !== 0 || cell.gy !== 0) return { ...cell };
    const prevMax = getCellMaxHp(cell, prevTier, catalog);
    const nextMax = getCellMaxHp(cell, nextTier, catalog);
    const bonus = Math.max(0, nextMax - prevMax);
    return { ...cell, hp: Math.min(nextMax, cell.hp + bonus) };
  });
}

export function computePiercingHitDamage(
  baseDamage: number,
  hitIndex: number,
  decay = 0.28,
  targetModuleId?: string,
  catalog: readonly ModuleDefinition[] = DEFAULT_MODULES,
): { damage: number; blockedAfterHit: boolean } {
  const safeDecay = Math.max(0, Math.min(0.9, decay));
  let raw = baseDamage * Math.pow(1 - safeDecay, Math.max(0, hitIndex));
  const def = targetModuleId ? getModuleDef(targetModuleId, catalog) : undefined;
  if (def?.stats.pierceDamageReduction && def.stats.pierceDamageReduction > 0) {
    raw *= Math.max(0.1, 1 - def.stats.pierceDamageReduction);
  }
  return {
    damage: Math.max(1, Math.round(raw)),
    blockedAfterHit: Boolean(def?.stats.blocksPierce),
  };
}

export function shouldStopPiercing(
  hitCountAfterHit: number,
  maxPierceCount = 4,
  shieldFullyAbsorbed = false,
  blockedAfterHit = false,
): boolean {
  return shieldFullyAbsorbed || blockedAfterHit || hitCountAfterHit >= Math.max(1, maxPierceCount);
}

export function createShipFromBlueprint(
  blueprintId: string,
  moduleCatalog: readonly ModuleDefinition[] = DEFAULT_MODULES,
  blueprintCatalog: readonly BlueprintDefinition[] = DEFAULT_BLUEPRINTS,
): PlacedModule[] {
  const blueprint = blueprintCatalog.find((bp) => bp.id === blueprintId);
  if (!blueprint) throw new Error(`Unknown blueprint: ${blueprintId}`);

  const modMap = buildModuleMap(moduleCatalog);
  return blueprint.cells.map((cell) => {
    const def = modMap.get(cell.moduleId);
    if (!def) throw new Error(`Unknown module "${cell.moduleId}" in blueprint "${blueprintId}"`);
    return { gx: cell.gx, gy: cell.gy, moduleId: cell.moduleId, hp: def.maxHp };
  });
}

/**
 * 校验模块放置合法性：坐标必须为整数、模块存在、不与现有模块重叠、核心仅限 (0,0)，且必须与现有模块四邻接。
 */
export function validateModulePlacement(
  cells: readonly PlacedModule[],
  gx: number,
  gy: number,
  moduleId: string,
  catalog: readonly ModuleDefinition[] = DEFAULT_MODULES,
): PlacementValidationResult {
  if (!Number.isInteger(gx) || !Number.isInteger(gy)) {
    return { valid: false, reason: 'invalid_coords' };
  }

  const def = getModuleDef(moduleId, catalog);
  if (!def) return { valid: false, reason: 'unknown_module' };

  if (def.category === 'core') {
    const hasCore = cells.some((c) => c.gx === 0 && c.gy === 0);
    return hasCore || gx !== 0 || gy !== 0
      ? { valid: false, reason: 'core_restricted' }
      : { valid: true };
  }

  let hasAdjacent = false;
  for (const cell of cells) {
    if (cell.gx === gx && cell.gy === gy) return { valid: false, reason: 'occupied' };
    if (Math.abs(cell.gx - gx) + Math.abs(cell.gy - gy) === 1) hasAdjacent = true;
  }

  return hasAdjacent ? { valid: true } : { valid: false, reason: 'not_adjacent' };
}

export function placeModule(
  cells: readonly PlacedModule[],
  gx: number,
  gy: number,
  moduleId: string,
  catalog: readonly ModuleDefinition[] = DEFAULT_MODULES,
): PlaceModuleResult {
  const validation = validateModulePlacement(cells, gx, gy, moduleId, catalog);
  if (!validation.valid) {
    return { valid: false, reason: validation.reason, cells: cloneCells(cells) };
  }
  const def = getModuleDef(moduleId, catalog)!;
  return {
    valid: true,
    cells: [...cloneCells(cells), { gx, gy, moduleId, hp: def.maxHp }],
  };
}

/**
 * 从核心 (0, 0) 出发执行四邻接 BFS，返回仍连通与失去连通（脱落）的模块集合。
 */
export function findDisconnectedCells(cells: readonly PlacedModule[]): {
  connected: PlacedModule[];
  detached: PlacedModule[];
} {
  const cellMap = new Map(cells.map((cell) => [cellKey(cell.gx, cell.gy), cell]));
  const core = cellMap.get(cellKey(0, 0));
  if (!core) return { connected: [], detached: cloneCells(cells) };

  const visited = new Set<string>([cellKey(0, 0)]);
  const queue: PlacedModule[] = [core];
  const connected: PlacedModule[] = [];

  for (let head = 0; head < queue.length; head++) {
    const current = queue[head];
    connected.push({ ...current });
    for (const [dx, dy] of ORTHOGONAL_DIRS) {
      const key = cellKey(current.gx + dx, current.gy + dy);
      if (visited.has(key)) continue;
      const neighbor = cellMap.get(key);
      if (neighbor) {
        visited.add(key);
        queue.push(neighbor);
      }
    }
  }

  const detached = cells
    .filter((cell) => !visited.has(cellKey(cell.gx, cell.gy)))
    .map((cell) => ({ ...cell }));
  return { connected, detached };
}

export function removeModule(cells: readonly PlacedModule[], gx: number, gy: number): RemoveModuleResult {
  if (gx === 0 && gy === 0) {
    return { removed: false, remainingCells: cloneCells(cells), detachedCells: [] };
  }
  const targetIndex = cells.findIndex((c) => c.gx === gx && c.gy === gy);
  if (targetIndex === -1) {
    return { removed: false, remainingCells: cloneCells(cells), detachedCells: [] };
  }

  const withoutTarget = cells.filter((_, idx) => idx !== targetIndex);
  const { connected, detached } = findDisconnectedCells(withoutTarget);
  return { removed: true, remainingCells: connected, detachedCells: detached };
}

export function calculateTurnRateFactor(totalMass: number, momentOfInertia: number): number {
  const denom = Math.max(24, Math.sqrt(Math.max(1, momentOfInertia) * Math.max(12, totalMass)));
  return Math.round(Math.max(0.15, Math.min(1.25, 42 / denom)) * 1000) / 1000;
}

export function calculateMaxShipSpeed(totalMass: number): number {
  if (totalMass <= 90) return 480;
  return Math.round(Math.max(290, 480 - (totalMass - 90) * 0.72));
}

export function countAdjacentReactorPairs(
  cells: readonly PlacedModule[],
  catalog: readonly ModuleDefinition[] = DEFAULT_MODULES,
): number {
  const modMap = buildModuleMap(catalog);
  const reactorKeys = new Set<string>();
  for (const cell of cells) {
    if (modMap.get(cell.moduleId)?.category === 'reactor') {
      reactorKeys.add(cellKey(cell.gx, cell.gy));
    }
  }
  let pairs = 0;
  for (const key of reactorKeys) {
    const [gx, gy] = key.split(',').map(Number);
    if (reactorKeys.has(cellKey(gx + 1, gy))) pairs += 1;
    if (reactorKeys.has(cellKey(gx, gy + 1))) pairs += 1;
  }
  return pairs;
}

export function calculateShipStats(
  cells: readonly PlacedModule[],
  catalog: readonly ModuleDefinition[] = DEFAULT_MODULES,
): ShipStats {
  const modMap = buildModuleMap(catalog);
  const stats: ShipStats = {
    totalMass: 0, totalThrust: 0, powerBalance: 0, cargoCapacity: 0, weaponCells: [],
    maxShield: 0, shieldRechargeRate: 0, shieldRechargeDelaySec: 0,
    repairPerTick: 0, repairIntervalSec: 0, droneCapacity: 0,
    ramProwCount: 0, ramDamageBonus: 0, ramRecoilReduction: 0,
  };
  const minPos = (cur: number, val?: number): number => (val && val > 0 ? (cur === 0 ? val : Math.min(cur, val)) : cur);
  let momentOfInertia = 0;
  let turnRateBonus = 0;
  let maxSpeedBonus = 0;
  let heatCapacityBonus = 0;
  let coolingRateBonus = 0;

  for (const cell of cells) {
    const def = modMap.get(cell.moduleId);
    if (!def) throw new Error(`Unknown moduleId in shipCells: ${cell.moduleId}`);
    const s = def.stats;
    stats.totalMass += def.mass;
    momentOfInertia += def.mass * (1 + (cell.gx * cell.gx + cell.gy * cell.gy) * 0.85);
    stats.powerBalance += def.powerDelta;
    stats.totalThrust += s.thrust ?? 0;
    turnRateBonus += s.turnRateBonus ?? 0;
    maxSpeedBonus += s.maxSpeedBonus ?? 0;
    heatCapacityBonus += s.heatCapacityBonus ?? 0;
    coolingRateBonus += s.coolingRateBonus ?? 0;
    stats.cargoCapacity += s.cargoCapacity ?? 0;
    stats.maxShield += s.shieldMax ?? 0;
    stats.shieldRechargeRate += s.shieldRechargeRate ?? 0;
    stats.shieldRechargeDelaySec = minPos(stats.shieldRechargeDelaySec, s.shieldRechargeDelaySec);
    stats.repairPerTick += s.repairAmount ?? 0;
    stats.repairIntervalSec = minPos(stats.repairIntervalSec, s.repairIntervalSec);
    stats.droneCapacity += s.droneCapacity ?? 0;
    if ((s.ramDamageBonus ?? 0) > 0) {
      stats.ramProwCount += 1;
      stats.ramDamageBonus = Math.min(3.2, stats.ramDamageBonus + (s.ramDamageBonus ?? 0));
    }
    stats.ramRecoilReduction = Math.min(0.85, Math.max(stats.ramRecoilReduction, s.ramRecoilReduction ?? 0));
    if (def.category === 'weapon') stats.weaponCells.push({ ...cell });
  }

  if (stats.maxShield > 0 && stats.shieldRechargeDelaySec === 0) stats.shieldRechargeDelaySec = 4;
  if (stats.repairPerTick > 0 && stats.repairIntervalSec === 0) stats.repairIntervalSec = 2;
  stats.momentOfInertia = Math.round(momentOfInertia * 10) / 10;
  stats.turnRateFactor = Math.round(Math.min(1.45, calculateTurnRateFactor(stats.totalMass, momentOfInertia) + turnRateBonus) * 1000) / 1000;
  stats.maxSpeed = Math.min(540, calculateMaxShipSpeed(stats.totalMass) + Math.min(90, maxSpeedBonus));
  stats.heatCapacity = 100 + Math.min(80, Math.floor(stats.totalMass * 0.25)) + heatCapacityBonus;
  stats.coolingRate = Math.round((24 + Math.max(0, stats.powerBalance) * 0.55 + coolingRateBonus) * 10) / 10;
  stats.weaponHeatMultiplier = Math.round((1 + Math.max(0, stats.weaponCells.length - 4) * 0.16) * 100) / 100;
  stats.adjacentReactorPairs = countAdjacentReactorPairs(cells, catalog);
  return stats;
}

export function getPowerEfficiency(powerBalance: number): number {
  return powerBalance < 0 ? 0.5 : 1;
}

/**
 * 计算飞船围绕核心 (0, 0) 的外接圆半径（供 Arcade 圆形碰撞体动态更新）。
 */
export function calculateShipBoundingRadius(
  cells: readonly PlacedModule[],
  tileSize: number = TILE_SIZE,
): number {
  if (cells.length === 0) {
    return tileSize * 0.75;
  }
  let maxRadius = 0;
  for (const cell of cells) {
    const r = Math.hypot((Math.abs(cell.gx) + 0.5) * tileSize, (Math.abs(cell.gy) + 0.5) * tileSize);
    if (r > maxRadius) {
      maxRadius = r;
    }
  }
  return maxRadius;
}

/**
 * 通过逆向旋转矩阵将世界坐标转换到飞船局部模块网格坐标 `(gx, gy)`。
 */
export function worldToShipGrid(
  shipX: number,
  shipY: number,
  shipRotation: number,
  worldX: number,
  worldY: number,
  tileSize: number = TILE_SIZE,
): { gx: number; gy: number } {
  const dx = worldX - shipX;
  const dy = worldY - shipY;
  const cos = Math.cos(shipRotation);
  const sin = Math.sin(shipRotation);
  const localX = dx * cos + dy * sin;
  const localY = -dx * sin + dy * cos;
  return {
    gx: Math.round(localX / tileSize) || 0,
    gy: Math.round(localY / tileSize) || 0,
  };
}

/**
 * 将飞船局部网格坐标 `(gx, gy)` 换算为当前旋转姿态下的世界坐标中心点。
 */
export function shipGridToWorld(
  shipX: number,
  shipY: number,
  shipRotation: number,
  gx: number,
  gy: number,
  tileSize: number = TILE_SIZE,
): { x: number; y: number } {
  const localX = gx * tileSize;
  const localY = gy * tileSize;
  const cos = Math.cos(shipRotation);
  const sin = Math.sin(shipRotation);
  return {
    x: shipX + localX * cos - localY * sin,
    y: shipY + localX * sin + localY * cos,
  };
}

/**
 * 对指定网格坐标模块造成伤害；若模块被摧毁，自动执行核心 BFS 断体分离。
 */
export function applyDamageToCell(
  cells: readonly PlacedModule[],
  gx: number,
  gy: number,
  damage: number,
  catalog: readonly ModuleDefinition[] = DEFAULT_MODULES,
): DamageCellResult {
  const targetIndex = cells.findIndex((c) => c.gx === gx && c.gy === gy);
  if (targetIndex === -1) {
    return { hit: false, destroyedCell: null, detachedCells: [], remainingCells: cloneCells(cells), coreDestroyed: false };
  }
  if (damage <= 0) {
    return { hit: true, destroyedCell: null, detachedCells: [], remainingCells: cloneCells(cells), coreDestroyed: false };
  }

  const nextCells = cloneCells(cells);
  const target = nextCells[targetIndex];
  target.hp = Math.max(0, target.hp - damage);
  if (target.hp > 0) {
    return { hit: true, destroyedCell: null, detachedCells: [], remainingCells: nextCells, coreDestroyed: false };
  }

  const destroyedCell = { ...target };
  const byKey = new Map<string, PlacedModule>();
  for (let i = 0; i < nextCells.length; i++) {
    if (i !== targetIndex) byKey.set(cellKey(nextCells[i].gx, nextCells[i].gy), nextCells[i]);
  }
  if (gx === 0 && gy === 0) {
    return { hit: true, destroyedCell, detachedCells: Array.from(byKey.values()), remainingCells: [], coreDestroyed: true };
  }

  const modMap = buildModuleMap(catalog);
  const reactorExplosions: Array<{ gx: number; gy: number; damage: number }> = [];
  const blastQueue: PlacedModule[] = [];
  if ((modMap.get(destroyedCell.moduleId)?.stats.explosionDamage ?? 0) > 0) {
    blastQueue.push(destroyedCell);
  }

  for (let head = 0; head < blastQueue.length; head++) {
    const src = blastQueue[head];
    const blastDmg = modMap.get(src.moduleId)?.stats.explosionDamage ?? 0;
    if (blastDmg <= 0) continue;
    reactorExplosions.push({ gx: src.gx, gy: src.gy, damage: blastDmg });

    for (const [dx, dy] of ORTHOGONAL_DIRS) {
      const nKey = cellKey(src.gx + dx, src.gy + dy);
      const neighbor = byKey.get(nKey);
      if (!neighbor) continue;
      neighbor.hp = Math.max(0, neighbor.hp - blastDmg);
      if (neighbor.hp <= 0) {
        byKey.delete(nKey);
        if (neighbor.gx === 0 && neighbor.gy === 0) {
          return {
            hit: true,
            destroyedCell,
            detachedCells: Array.from(byKey.values()),
            remainingCells: [],
            coreDestroyed: true,
            reactorExplosions,
          };
        }
        if ((modMap.get(neighbor.moduleId)?.stats.explosionDamage ?? 0) > 0) {
          blastQueue.push({ ...neighbor });
        }
      }
    }
  }

  const survivors = Array.from(byKey.values());
  const { connected, detached } = findDisconnectedCells(survivors);
  return {
    hit: true,
    destroyedCell,
    detachedCells: detached,
    remainingCells: connected,
    coreDestroyed: false,
    ...(reactorExplosions.length > 0 ? { reactorExplosions } : {}),
  };
}
