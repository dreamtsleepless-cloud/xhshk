import { describe, expect, it } from 'vitest';
import {
  applyBlueprintRestore,
  deleteShipBlueprint,
  planBlueprintRestore,
  saveShipBlueprint,
  suggestBlueprintName,
} from '../src/core/blueprints';
import { buyCommodity, createInitialStations } from '../src/core/economy';
import { createShipFromBlueprint, findDisconnectedCells } from '../src/core/shipGrid';
import {
  deserializeGameState,
  exportSaveString,
  loadGameState,
  parseAndValidateSave,
  saveGameState,
  type StorageLike,
} from '../src/core/storage';
import type { PlayerState, SavedBlueprint, SavedGameData } from '../src/core/types';
import { installWarehouseModule } from '../src/core/workshop';

function makePlayer(overrides: Partial<PlayerState> = {}): PlayerState {
  return {
    credits: 1000,
    shipCells: createShipFromBlueprint('player_starter'),
    cargo: {},
    moduleWarehouse: {},
    reputation: { free_miners: 0, star_guild: 0, red_star_mercs: 0 },
    hullTier: 2,
    ...overrides,
  };
}

function createMemoryStorage(): StorageLike {
  const map = new Map<string, string>();
  return {
    getItem: (k) => map.get(k) ?? null,
    setItem: (k, v) => map.set(k, v),
    removeItem: (k) => map.delete(k),
  };
}

describe('Phase 6-A blueprints', () => {
  it('saves, suggests tier-prefixed names, overwrites, and deletes blueprints cleanly', () => {
    const p1 = makePlayer({ hullTier: 2 });
    expect(suggestBlueprintName(p1)).toBe('护卫舰-方案1');

    const bad = saveShipBlueprint(p1, '   ');
    expect(bad.success).toBe(false);
    expect(bad.reason).toBe('empty_name');

    const saved1 = saveShipBlueprint(p1, suggestBlueprintName(p1), { now: 1000 });
    expect(saved1.success).toBe(true);
    expect(saved1.blueprint?.name).toBe('护卫舰-方案1');
    expect(saved1.playerState.savedBlueprints).toHaveLength(1);
    expect(suggestBlueprintName(saved1.playerState)).toBe('护卫舰-方案2');

    // Overwrite with modified ship
    const withArmor = installWarehouseModule(
      { ...saved1.playerState, moduleWarehouse: { hull_scrap: 1 } },
      -1,
      0,
      'hull_scrap',
    ).playerState;
    const overwritten = saveShipBlueprint(withArmor, '护卫舰-重装版', {
      overwriteId: saved1.blueprint!.id,
      now: 2000,
    });
    expect(overwritten.success).toBe(true);
    expect(overwritten.playerState.savedBlueprints).toHaveLength(1);
    expect(overwritten.playerState.savedBlueprints![0].cells).toHaveLength(5);
    expect(overwritten.playerState.savedBlueprints![0].name).toBe('护卫舰-重装版');

    const deleted = deleteShipBlueprint(overwritten.playerState, saved1.blueprint!.id);
    expect(deleted.deleted).toBe(true);
    expect(deleted.playerState.savedBlueprints).toHaveLength(0);
  });

  it('pools installed ship modules with warehouse stock to avoid double-charging', () => {
    // Target blueprint = starter (core + weapon_pulse + cargo_pod + thruster_ion) + 1 hull_scrap at (-1, 0)
    const bp: SavedBlueprint = {
      id: 'bp_pool',
      name: '护卫舰-池化测试',
      createdAt: 100,
      cells: [
        { gx: 0, gy: 0, moduleId: 'core_mk1' },
        { gx: 0, gy: -1, moduleId: 'weapon_pulse' },
        { gx: 1, gy: 0, moduleId: 'cargo_pod' },
        { gx: 0, gy: 1, moduleId: 'thruster_ion' },
        { gx: -1, gy: 0, moduleId: 'hull_scrap' },
      ],
    };

    // Ship already has starter modules + 1 hull_scrap in warehouse (none on (-1,0) yet)
    const player = makePlayer({
      credits: 500,
      moduleWarehouse: { hull_scrap: 1 },
    });

    const plan = planBlueprintRestore(
      bp,
      player.shipCells,
      player.moduleWarehouse,
      ['hull_scrap', 'weapon_pulse', 'cargo_pod', 'thruster_ion'],
      undefined,
      3,
    );
    expect(plan.ownedUsedCount).toBe(4);
    expect(plan.buyableCount).toBe(0);
    expect(plan.totalBuyCost).toBe(0);
    expect(plan.unavailableCount).toBe(0);

    // Even if we switch to buy_and_fill, 0 CR is spent because all modules are owned across ship + warehouse
    const applied = applyBlueprintRestore(player, bp, {
      mode: 'buy_and_fill',
      stationShopModuleIds: ['hull_scrap', 'weapon_pulse', 'cargo_pod', 'thruster_ion'],
    });
    expect(applied.success).toBe(true);
    expect(applied.spentCredits).toBe(0);
    expect(applied.playerState.credits).toBe(500);
    expect(applied.playerState.shipCells).toHaveLength(5);
    expect(applied.playerState.moduleWarehouse).toEqual({});
  });

  it('diagnoses buyable vs unavailable gaps and executes one-click buy_and_fill while conserving warehouse', () => {
    const bp: SavedBlueprint = {
      id: 'bp_mix',
      name: '混装测试',
      createdAt: 200,
      cells: [
        { gx: 0, gy: 0, moduleId: 'core_mk1' },
        { gx: 0, gy: -1, moduleId: 'weapon_pulse' },
        { gx: 1, gy: 0, moduleId: 'cargo_pod' },
        { gx: 0, gy: 1, moduleId: 'thruster_ion' },
        { gx: -1, gy: 0, moduleId: 'hull_scrap' },   // cost 40 (buyable)
        { gx: -2, gy: 0, moduleId: 'shield_gen' },   // unavailable at this station
      ],
    };

    // Current ship also has an extra reactor_mini at (0, 2) that is NOT in bp -> must be safely returned to warehouse
    const shipWithExtra = [
      ...createShipFromBlueprint('player_starter'),
      { gx: 0, gy: 2, moduleId: 'reactor_mini', hp: 55 },
    ];
    const player = makePlayer({
      credits: 200,
      shipCells: shipWithExtra,
      moduleWarehouse: {},
    });

    const plan = planBlueprintRestore(
      bp,
      player.shipCells,
      player.moduleWarehouse,
      ['hull_scrap', 'weapon_pulse'],
      undefined,
      3,
    );
    expect(plan.ownedUsedCount).toBe(3);
    expect(plan.buyableCount).toBe(1);
    expect(plan.totalBuyCost).toBe(40);
    expect(plan.unavailable).toHaveLength(1);
    expect(plan.unavailable[0].moduleId).toBe('shield_gen');

    const res = applyBlueprintRestore(player, bp, {
      mode: 'buy_and_fill',
      stationShopModuleIds: ['hull_scrap', 'weapon_pulse'],
    });
    expect(res.success).toBe(true);
    expect(res.spentCredits).toBe(40);
    expect(res.playerState.credits).toBe(160);
    expect(res.installedCount).toBe(4);
    expect(res.playerState.shipCells).toHaveLength(5);
    expect(res.playerState.moduleWarehouse.reactor_mini).toBe(1);
    expect(res.missingUnavailable).toHaveLength(1);

    // Insufficient credits check + partial purchase option
    const broke = makePlayer({ credits: 40, shipCells: createShipFromBlueprint('player_starter') });
    const bpTwoArmor: SavedBlueprint = {
      id: 'bp_2armor',
      name: '双甲',
      createdAt: 300,
      cells: [
        { gx: 0, gy: 0, moduleId: 'core_mk1' },
        { gx: 0, gy: -1, moduleId: 'weapon_pulse' },
        { gx: 1, gy: 0, moduleId: 'cargo_pod' },
        { gx: 0, gy: 1, moduleId: 'thruster_ion' },
        { gx: -1, gy: 0, moduleId: 'hull_scrap' },
        { gx: -2, gy: 0, moduleId: 'hull_scrap' },
      ],
    };
    const denied = applyBlueprintRestore(broke, bpTwoArmor, {
      mode: 'buy_and_fill',
      stationShopModuleIds: ['hull_scrap'],
    });
    expect(denied.success).toBe(false);
    expect(denied.reason).toBe('insufficient_credits');
    expect(denied.affordableCount).toBe(1);
    expect(denied.affordableCost).toBe(40);

    const partial = applyBlueprintRestore(broke, bpTwoArmor, {
      mode: 'buy_and_fill',
      stationShopModuleIds: ['hull_scrap'],
      allowPartialPurchase: true,
    });
    expect(partial.success).toBe(true);
    expect(partial.spentCredits).toBe(40);
    expect(partial.playerState.credits).toBe(0);
    expect(partial.playerState.shipCells.some((c) => c.gx === -1 && c.gy === 0)).toBe(true);
    expect(partial.playerState.shipCells.some((c) => c.gx === -2 && c.gy === 0)).toBe(false);
  });

  it('intercepts disconnected outer modules via BFS and stores them in warehouse', () => {
    // Bridge (-1, 0) is hull_scrap (missing & not sold here); outer (-2, 0) is weapon_railgun (owned in warehouse!)
    const bp: SavedBlueprint = {
      id: 'bp_bfs',
      name: '断桥拦截测试',
      createdAt: 400,
      cells: [
        { gx: 0, gy: 0, moduleId: 'core_mk1' },
        { gx: 0, gy: -1, moduleId: 'weapon_pulse' },
        { gx: 1, gy: 0, moduleId: 'cargo_pod' },
        { gx: 0, gy: 1, moduleId: 'thruster_ion' },
        { gx: -1, gy: 0, moduleId: 'shield_gen' },      // missing & NOT in shop
        { gx: -2, gy: 0, moduleId: 'weapon_railgun' },  // owned in warehouse, would float without (-1,0)
      ],
    };

    const player = makePlayer({
      credits: 1000,
      moduleWarehouse: { weapon_railgun: 1 },
    });

    const res = applyBlueprintRestore(player, bp, {
      mode: 'owned_only',
      stationShopModuleIds: ['weapon_pulse'], // shield_gen not sold
    });
    expect(res.success).toBe(true);
    expect(res.skippedDisconnected).toHaveLength(1);
    expect(res.skippedDisconnected[0].moduleId).toBe('weapon_railgun');
    expect(res.skippedDisconnected[0].reason).toBe('disconnected');
    // Must not install floating weapon_railgun; remains safely in warehouse
    expect(res.playerState.shipCells.some((c) => c.gx === -2 && c.gy === 0)).toBe(false);
    expect(res.playerState.moduleWarehouse.weapon_railgun).toBe(1);
    expect(findDisconnectedCells(res.playerState.shipCells).detached).toHaveLength(0);
  });

  it('enforces cargo capacity protection and grid bounds', () => {
    const bpNoCargo: SavedBlueprint = {
      id: 'bp_nocargo',
      name: '无货舱构型',
      createdAt: 500,
      cells: [
        { gx: 0, gy: 0, moduleId: 'core_mk1' },
        { gx: 0, gy: -1, moduleId: 'weapon_pulse' },
        { gx: 4, gy: 0, moduleId: 'hull_scrap' }, // out of bounds for T1 (radius 2)
      ],
    };
    const loadedPlayer = makePlayer({
      hullTier: 1,
      cargo: { scrap_metal: 5 },
      moduleWarehouse: { hull_scrap: 1 },
    });

    const blocked = applyBlueprintRestore(loadedPlayer, bpNoCargo, {
      mode: 'owned_only',
      stationShopModuleIds: [],
    });
    expect(blocked.success).toBe(false);
    expect(blocked.reason).toBe('cargo_exceeds_capacity');
    expect(blocked.outOfBounds).toHaveLength(1);
    expect(blocked.playerState.shipCells).toHaveLength(4);
  });

  it('persists blueprints through save/load, export/import, legacy saves, and economy/workshop clones', () => {
    const mem = createMemoryStorage();
    const stations = createInitialStations();
    const basePlayer = makePlayer({ credits: 2000 });
    const savedBp = saveShipBlueprint(basePlayer, '护卫舰-持久测试', { now: 123456 });
    expect(savedBp.success).toBe(true);

    // Ensure economy & workshop operations preserve savedBlueprints
    const bought = buyCommodity(savedBp.playerState, stations[0], 'scrap_metal', 1);
    expect(bought.success).toBe(true);
    expect(bought.playerState.savedBlueprints).toHaveLength(1);

    const saveData: SavedGameData = {
      version: 1,
      savedAt: 1734250000000,
      shipPosition: { x: 0, y: 0 },
      playerState: bought.playerState,
      stations: [bought.stationState, ...stations.slice(1)],
    };
    expect(saveGameState(saveData, mem)).toBe(true);
    const loaded = loadGameState(mem);
    expect(loaded?.playerState.savedBlueprints).toEqual(savedBp.playerState.savedBlueprints);

    // Export / Import round-trip
    const exported = exportSaveString(saveData);
    const imported = parseAndValidateSave(exported);
    expect(imported.ok).toBe(true);
    if (imported.ok) {
      expect(imported.data.playerState.savedBlueprints).toEqual(savedBp.playerState.savedBlueprints);
    }

    // Legacy save without savedBlueprints still loads cleanly
    const legacy = structuredClone(saveData);
    delete legacy.playerState.savedBlueprints;
    expect(deserializeGameState(JSON.stringify(legacy))).not.toBeNull();

    // Corrupted savedBlueprints (missing core or duplicate coords) rejected safely
    const badMissingCore = structuredClone(saveData);
    badMissingCore.playerState.savedBlueprints![0].cells = [{ gx: 1, gy: 0, moduleId: 'hull_scrap' }];
    expect(deserializeGameState(JSON.stringify(badMissingCore))).toBeNull();

    const badDupCoord = structuredClone(saveData);
    badDupCoord.playerState.savedBlueprints![0].cells.push({ gx: 0, gy: -1, moduleId: 'hull_scrap' });
    expect(deserializeGameState(JSON.stringify(badDupCoord))).toBeNull();
  });
});
