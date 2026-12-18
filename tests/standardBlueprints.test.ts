import { describe, expect, it } from 'vitest';
import { applyBlueprintRestore, planBlueprintRestore } from '../src/core/blueprints';
import { createInitialStations } from '../src/core/economy';
import {
  calculateShipStats,
  countAdjacentReactorPairs,
  findDisconnectedCells,
  getModuleCatalog,
} from '../src/core/shipGrid';
import {
  buyStandardBlueprint,
  getStandardBlueprints,
  getStandardBlueprintsForStation,
  hasUnlockedStandardBlueprint,
} from '../src/core/standardBlueprints';
import { deserializeGameState, serializeGameState } from '../src/core/storage';
import type { PlayerState } from '../src/core/types';
import { getHullGridRadius, isWithinWorkshopGrid } from '../src/core/workshop';

function makePlayer(overrides: Partial<PlayerState> = {}): PlayerState {
  return {
    credits: 10000,
    shipCells: [{ gx: 0, gy: 0, moduleId: 'core_mk1', hp: 100 }],
    cargo: {},
    moduleWarehouse: {},
    reputation: { free_miners: 0, star_guild: 0, red_star_mercs: 0 },
    hullTier: 4,
    ...overrides,
  };
}

describe('standardBlueprints', () => {
  it('validates all 8 standard blueprints are connected, bounded, powered, and free of adjacent reactors', () => {
    const bps = getStandardBlueprints();
    expect(bps).toHaveLength(8);
    const modMap = new Map(getModuleCatalog().map((m) => [m.id, m]));

    for (const bp of bps) {
      expect(bp.cells.some((c) => c.gx === 0 && c.gy === 0 && c.moduleId === 'core_mk1')).toBe(true);
      const radius = getHullGridRadius(bp.requiredTier);
      const placed = bp.cells.map((c) => {
        const def = modMap.get(c.moduleId)!;
        expect(def).toBeDefined();
        expect(isWithinWorkshopGrid(c.gx, c.gy, radius)).toBe(true);
        return { gx: c.gx, gy: c.gy, moduleId: c.moduleId, hp: def.maxHp };
      });
      expect(findDisconnectedCells(placed).detached).toHaveLength(0);
      expect(countAdjacentReactorPairs(placed)).toBe(0);
      expect(calculateShipStats(placed).powerBalance).toBeGreaterThanOrEqual(0);
    }
  });

  it('filters available blueprints by station faction and role', () => {
    const industryMiners = getStandardBlueprintsForStation('free_miners', 'industry');
    const outpostMiners = getStandardBlueprintsForStation('free_miners', 'outpost');
    const capitalMiners = getStandardBlueprintsForStation('free_miners', 'capital');
    const blackMarket = getStandardBlueprintsForStation('black_market');

    expect(industryMiners.every((b) => b.requiredTier <= 2 && b.factionIds.includes('free_miners'))).toBe(true);
    expect(outpostMiners.some((b) => b.requiredTier === 3)).toBe(true);
    expect(capitalMiners.some((b) => b.requiredTier === 4)).toBe(true);
    expect(blackMarket).toHaveLength(8);
  });

  it('purchases standard blueprint into savedBlueprints, prevents duplicates, restores cleanly, and persists in save', () => {
    const player = makePlayer({ credits: 2000 });
    const bought = buyStandardBlueprint(player, 'std_guild_aegis', { discountMultiplier: 0.9, now: 1234 });
    expect(bought.success).toBe(true);
    expect(bought.cost).toBe(Math.round(620 * 0.9));
    expect(bought.playerState.credits).toBe(2000 - bought.cost);
    expect(hasUnlockedStandardBlueprint(bought.playerState, 'std_guild_aegis')).toBe(true);

    const dup = buyStandardBlueprint(bought.playerState, 'std_guild_aegis');
    expect(dup.success).toBe(false);
    expect(dup.reason).toBe('already_owned');

    const rich = { ...bought.playerState, credits: 20000 };
    const allModIds = getModuleCatalog().filter((m) => m.category !== 'core').map((m) => m.id);
    const plan = planBlueprintRestore(bought.blueprint!, rich.shipCells, rich.moduleWarehouse, allModIds, undefined, 6);
    expect(plan.unavailableCount).toBe(0);
    expect(plan.outOfBounds).toHaveLength(0);

    const restored = applyBlueprintRestore(rich, bought.blueprint!, {
      mode: 'buy_and_fill',
      stationShopModuleIds: allModIds,
    });
    expect(restored.success).toBe(true);
    expect(restored.installedCount).toBe(bought.blueprint!.cells.length - 1);

    const savedJson = serializeGameState({
      version: 1,
      savedAt: 1700000000000,
      shipPosition: { x: 0, y: 0 },
      playerState: restored.playerState,
      stations: createInitialStations(),
    });
    const loaded = deserializeGameState(savedJson);
    expect(loaded).not.toBeNull();
    expect(hasUnlockedStandardBlueprint(loaded!.playerState, 'std_guild_aegis')).toBe(true);
  });
});
