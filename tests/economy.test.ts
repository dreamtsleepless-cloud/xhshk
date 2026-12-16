import { describe, expect, it } from 'vitest';
import {
  MAX_PRICE_MULTIPLIER,
  MIN_PRICE_MULTIPLIER,
  buyCommodity,
  calculateDynamicMultiplier,
  calculateUnitPrice,
  createInitialStations,
  getCommodityCatalog,
  getCommodityDef,
  getCommodityPrice,
  getFactions,
  getUsedCargoVolume,
  sellCommodity,
} from '../src/core/economy';
import { createShipFromBlueprint } from '../src/core/shipGrid';
import type { PlayerState, StationState } from '../src/core/types';

function makePlayer(overrides: Partial<PlayerState> = {}): PlayerState {
  return {
    credits: 1000,
    shipCells: createShipFromBlueprint('player_starter'),
    cargo: {},
    moduleWarehouse: {},
    reputation: {
      free_miners: 0,
      star_guild: 0,
      red_star_mercs: 0,
    },
    ...overrides,
  };
}

describe('economy', () => {
  it('loads 5 commodities and 3 distinct faction stations', () => {
    const commodities = getCommodityCatalog();
    expect(commodities.map((c) => c.id)).toEqual([
      'scrap_metal',
      'fuel_cell',
      'medkit',
      'pulse_chip',
      'contraband_powder',
    ]);

    const factions = getFactions();
    expect(factions.map((f) => f.name)).toEqual(['自由矿工联盟', '星际商会', '红星佣兵团']);

    const stations = createInitialStations();
    expect(stations).toHaveLength(9);
    const coordKeys = new Set(stations.map((s) => `${s.x},${s.y}`));
    expect(coordKeys.size).toBe(9);

    // 验证所有空间站价格都在合法上下限区间内
    for (const station of stations) {
      for (const commodity of commodities) {
        const quote = getCommodityPrice(station, commodity.id);
        expect(quote.unitPrice).toBeGreaterThanOrEqual(Math.ceil(commodity.basePrice * MIN_PRICE_MULTIPLIER));
        expect(quote.unitPrice).toBeLessThanOrEqual(Math.floor(commodity.basePrice * MAX_PRICE_MULTIPLIER));
      }
    }
  });

  it('clamps dynamic price multiplier strictly between 0.4x and 2.8x', () => {
    expect(calculateDynamicMultiplier(50, 50)).toBe(1);
    expect(calculateDynamicMultiplier(0, 50)).toBe(MAX_PRICE_MULTIPLIER);
    expect(calculateDynamicMultiplier(1, 100)).toBe(MAX_PRICE_MULTIPLIER);
    expect(calculateDynamicMultiplier(1000, 10)).toBe(MIN_PRICE_MULTIPLIER);
    expect(calculateDynamicMultiplier(10, 0)).toBe(MIN_PRICE_MULTIPLIER);

    // 基准价 100：最低 40，最高 280，基准库存时 100
    expect(calculateUnitPrice(100, 50, 50)).toBe(100);
    expect(calculateUnitPrice(100, 0, 50)).toBe(280);
    expect(calculateUnitPrice(100, 1, 50)).toBe(280);
    expect(calculateUnitPrice(100, 500, 50)).toBe(40);
  });

  it('settles high-price sales on zero/low inventory without exceeding 2.8x cap', () => {
    const medkit = getCommodityDef('medkit')!;
    const expectedMaxUnitPrice = Math.floor(medkit.basePrice * MAX_PRICE_MULTIPLIER); // 80 * 2.8 = 224

    // 场景 A：空间站库存归零（极度紧缺）
    const dryStation: StationState = {
      id: 'station_dry',
      name: '极度缺货站',
      factionId: 'free_miners',
      x: 0,
      y: 0,
      inventory: { medkit: 0 },
      targetInventory: { medkit: 30 },
    };
    const player = makePlayer({ credits: 200, cargo: { medkit: 5 } });

    const quote = getCommodityPrice(dryStation, 'medkit');
    expect(quote.multiplier).toBe(MAX_PRICE_MULTIPLIER);
    expect(quote.unitPrice).toBe(expectedMaxUnitPrice);

    const sellResult = sellCommodity(player, dryStation, 'medkit', 5);
    expect(sellResult.success).toBe(true);
    expect(sellResult.unitPrice).toBe(expectedMaxUnitPrice);
    expect(sellResult.totalPrice).toBe(expectedMaxUnitPrice * 5);
    expect(sellResult.playerState.credits).toBe(200 + expectedMaxUnitPrice * 5);
    expect(sellResult.playerState.cargo.medkit).toBeUndefined();
    expect(sellResult.stationState.inventory.medkit).toBe(5);

    // 原对象保持不可变
    expect(player.credits).toBe(200);
    expect(player.cargo.medkit).toBe(5);
    expect(dryStation.inventory.medkit).toBe(0);

    // 卖完 5 个后库存回升到 5（基准 30，比例仍 > 2.8 -> 仍封顶）；若再补货到 15（比例 2.0 -> 160），价格随供需回落
    const midStockStation: StationState = {
      ...sellResult.stationState,
      inventory: { medkit: 15 },
    };
    expect(getCommodityPrice(midStockStation, 'medkit').unitPrice).toBe(160);

    // 场景 B：极低库存（2 vs 30，比值 15 > 2.8）同样封顶 2.8x
    const lowStation: StationState = {
      ...dryStation,
      inventory: { medkit: 2 },
    };
    const lowQuote = getCommodityPrice(lowStation, 'medkit');
    expect(lowQuote.unitPrice).toBe(expectedMaxUnitPrice);
  });

  it('rejects invalid or unsafe buy and sell settlements cleanly', () => {
    const stations = createInitialStations();
    const miners = stations.find((s) => s.factionId === 'free_miners')!;
    const player = makePlayer({ credits: 500, cargo: { scrap_metal: 2 } });
    // player_starter 有 1 个扩展货舱，上限 12，已占 2，剩余 10

    // 超过货舱上限
    const tooHeavy = buyCommodity(player, miners, 'scrap_metal', 11);
    expect(tooHeavy.success).toBe(false);
    expect(tooHeavy.reason).toBe('insufficient_cargo_space');
    expect(tooHeavy.playerState).toEqual(player);

    // 资金不足
    const tooExpensive = buyCommodity(player, miners, 'pulse_chip', 5);
    expect(tooExpensive.success).toBe(false);
    expect(tooExpensive.reason).toBe('insufficient_credits');

    // 空间站库存不足
    const outOfStock = buyCommodity(makePlayer({ credits: 99999 }), miners, 'pulse_chip', 999, {
      cargoCapacity: 9999,
    });
    expect(outOfStock.success).toBe(false);
    expect(outOfStock.reason).toBe('insufficient_station_stock');

    // 玩家自身货物不足
    const notEnoughCargo = sellCommodity(player, miners, 'scrap_metal', 3);
    expect(notEnoughCargo.success).toBe(false);
    expect(notEnoughCargo.reason).toBe('insufficient_player_cargo');

    // 非法数量（0、负数、小数）与未知商品
    expect(buyCommodity(player, miners, 'scrap_metal', 0).reason).toBe('invalid_quantity');
    expect(buyCommodity(player, miners, 'scrap_metal', -2).reason).toBe('invalid_quantity');
    expect(sellCommodity(player, miners, 'scrap_metal', 1.5).reason).toBe('invalid_quantity');
    expect(buyCommodity(player, miners, 'unknown_good', 1).reason).toBe('unknown_commodity');
  });

  it('supports profitable cross-faction trade route between miners and guild', () => {
    const stations = createInitialStations();
    const miners = stations.find((s) => s.factionId === 'free_miners')!;
    const guild = stations.find((s) => s.factionId === 'star_guild')!;
    const player = makePlayer({ credits: 1000 });

    const buyRes = buyCommodity(player, miners, 'scrap_metal', 10);
    expect(buyRes.success).toBe(true);
    expect(getUsedCargoVolume(buyRes.playerState.cargo)).toBe(10);

    const sellRes = sellCommodity(buyRes.playerState, guild, 'scrap_metal', 10);
    expect(sellRes.success).toBe(true);
    expect(sellRes.playerState.credits).toBeGreaterThan(1000);
    expect(getUsedCargoVolume(sellRes.playerState.cargo)).toBe(0);
  });
});
