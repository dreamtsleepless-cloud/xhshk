import { describe, expect, it } from 'vitest';
import { createShipFromBlueprint } from '../src/core/shipGrid';
import type { PlayerState } from '../src/core/types';
import {
  buyModuleFromShop,
  calculateRepairQuote,
  getValidPlacementCoords,
  installWarehouseModule,
  repairAllModules,
  uninstallModuleToWarehouse,
  upgradePlayerHullTier,
} from '../src/core/workshop';

function makePlayer(overrides: Partial<PlayerState> = {}): PlayerState {
  return {
    credits: 500,
    shipCells: createShipFromBlueprint('player_starter'),
    cargo: {},
    moduleWarehouse: {},
    reputation: { free_miners: 0, star_guild: 0, red_star_mercs: 0 },
    ...overrides,
  };
}

describe('workshop', () => {
  it('computes valid 4-adjacent coordinates inside 9x9 grid', () => {
    const starter = createShipFromBlueprint('player_starter');
    const coords = getValidPlacementCoords(starter, 'weapon_pulse');
    expect(coords.every((c) => Math.abs(c.gx) <= 4 && Math.abs(c.gy) <= 4)).toBe(true);
    expect(coords).toContainEqual({ gx: -1, gy: 0 });
    expect(coords).toContainEqual({ gx: 2, gy: 0 });
    expect(coords).not.toContainEqual({ gx: 0, gy: 0 });
    expect(coords).not.toContainEqual({ gx: 3, gy: 3 });
  });

  it('installs module from warehouse and enforces bounds and stock', () => {
    const player = makePlayer({ moduleWarehouse: { weapon_pulse: 1 } });

    const outOfBounds = installWarehouseModule(player, 5, 0, 'weapon_pulse');
    expect(outOfBounds.success).toBe(false);
    expect(outOfBounds.reason).toBe('out_of_bounds');

    const installed = installWarehouseModule(player, -1, 0, 'weapon_pulse');
    expect(installed.success).toBe(true);
    expect(installed.playerState.shipCells).toHaveLength(5);
    expect(installed.playerState.moduleWarehouse.weapon_pulse).toBeUndefined();

    const missingStock = installWarehouseModule(installed.playerState, -2, 0, 'weapon_pulse');
    expect(missingStock.success).toBe(false);
    expect(missingStock.reason).toBe('insufficient_warehouse');
  });

  it('uninstalls modules back to warehouse, returns BFS orphans, and protects core & cargo', () => {
    const player = makePlayer({
      cargo: { scrap_metal: 5 },
      moduleWarehouse: {},
    });

    // 核心不可拆卸
    const coreRes = uninstallModuleToWarehouse(player, 0, 0);
    expect(coreRes.success).toBe(false);
    expect(coreRes.reason).toBe('core_protected');

    // 货舱已有 5 单位货物时，不允许拆掉唯一提供 12 容量的货舱
    const blockedCargo = uninstallModuleToWarehouse(player, 1, 0);
    expect(blockedCargo.success).toBe(false);
    expect(blockedCargo.reason).toBe('cargo_exceeds_capacity');

    // 先在 (-1, 0) 和 (-2, 0) 装两块装甲，拆 (-1, 0) 会连带 (-2, 0) 一起退回仓库
    const withBridge = installWarehouseModule(
      makePlayer({ moduleWarehouse: { hull_scrap: 2 } }),
      -1,
      0,
      'hull_scrap',
    ).playerState;
    const withBranch = installWarehouseModule(withBridge, -2, 0, 'hull_scrap').playerState;

    const removed = uninstallModuleToWarehouse(withBranch, -1, 0);
    expect(removed.success).toBe(true);
    expect(removed.returnedModules).toEqual(['hull_scrap', 'hull_scrap']);
    expect(removed.playerState.moduleWarehouse.hull_scrap).toBe(2);
    expect(removed.playerState.shipCells).toHaveLength(4);
  });

  it('quotes and repairs damaged modules and handles shop purchases', () => {
    const player = makePlayer({ credits: 300 });
    player.shipCells[0].hp = 70; // core 少 30
    player.shipCells[1].hp = 20; // weapon 少 30 -> 总共少 60 hp -> 费用 24

    const quote = calculateRepairQuote(player.shipCells);
    expect(quote).toEqual({ damagedCount: 2, missingHp: 60, totalCost: 24 });

    const repaired = repairAllModules(player);
    expect(repaired.success).toBe(true);
    expect(repaired.repairCost).toBe(24);
    expect(repaired.playerState.credits).toBe(276);
    expect(calculateRepairQuote(repaired.playerState.shipCells).missingHp).toBe(0);

    const shopBuy = buyModuleFromShop(repaired.playerState, 'weapon_pulse');
    expect(shopBuy.success).toBe(true);
    expect(shopBuy.playerState.credits).toBe(156);
    expect(shopBuy.playerState.moduleWarehouse.weapon_pulse).toBe(1);

    expect(buyModuleFromShop(shopBuy.playerState, 'core_mk1').reason).toBe('core_not_for_sale');
    expect(buyModuleFromShop(shopBuy.playerState, 'reactor_mini').success).toBe(true);
    expect(buyModuleFromShop({ ...shopBuy.playerState, credits: 10 }, 'weapon_pulse').reason).toBe(
      'insufficient_credits',
    );
  });

  it('scales core HP and repair quotes when upgrading hull tier T1->T2', () => {
    const player = makePlayer({ credits: 5000, hullTier: 1 });
    player.shipCells[0].hp = 90; // 缺 10 HP
    const up = upgradePlayerHullTier(player);
    expect(up.success).toBe(true);
    expect(up.nextTier).toBe(2);
    expect(up.playerState.shipCells[0].hp).toBe(150); // +60 阶梯上限增量
    expect(calculateRepairQuote(up.playerState.shipCells, undefined, 2).missingHp).toBe(10);

    const rep = repairAllModules(up.playerState);
    expect(rep.success).toBe(true);
    expect(rep.playerState.shipCells[0].hp).toBe(160);
  });
});
