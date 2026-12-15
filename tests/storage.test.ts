import { describe, expect, it } from 'vitest';
import { createInitialStations } from '../src/core/economy';
import { createShipFromBlueprint } from '../src/core/shipGrid';
import { ensureStationHirePool, hireWingman } from '../src/core/tavern';
import { createInitialWorldState, tickWorld } from '../src/core/worldSim';
import {
  SAVE_STORAGE_KEY,
  clearGameState,
  deserializeGameState,
  getSaveSummary,
  loadGameState,
  saveGameState,
  type StorageLike,
} from '../src/core/storage';
import type { SavedGameData } from '../src/core/types';

function createMemoryStorage(): StorageLike {
  const map = new Map<string, string>();
  return {
    getItem: (k) => map.get(k) ?? null,
    setItem: (k, v) => {
      map.set(k, v);
    },
    removeItem: (k) => {
      map.delete(k);
    },
  };
}

function makeSave(): SavedGameData {
  return {
    version: 1,
    savedAt: 1734240000000,
    shipPosition: { x: 200, y: 1400 },
    playerState: {
      credits: 1250,
      shipCells: createShipFromBlueprint('player_starter'),
      cargo: { scrap_metal: 4 },
      moduleWarehouse: { weapon_pulse: 2 },
      reputation: { free_miners: 10, star_guild: 0, red_star_mercs: -5 },
    },
    stations: createInitialStations(),
  };
}

describe('storage', () => {
  it('saves, loads, and clears game state cleanly', () => {
    const mem = createMemoryStorage();
    const data = makeSave();

    expect(saveGameState(data, mem)).toBe(true);
    const loaded = loadGameState(mem);
    expect(loaded).toEqual(data);

    clearGameState(mem);
    expect(loadGameState(mem)).toBeNull();
  });

  it('rejects corrupted or invalid save payloads safely', () => {
    const mem = createMemoryStorage();
    mem.setItem(SAVE_STORAGE_KEY, '{not-json');
    expect(loadGameState(mem)).toBeNull();

    // 缺少核心 (0,0) 的无效飞船存档
    const bad = makeSave();
    bad.playerState.shipCells = bad.playerState.shipCells.filter((c) => c.gx !== 0 || c.gy !== 0);
    expect(deserializeGameState(JSON.stringify(bad))).toBeNull();

    // 错误版本号
    expect(deserializeGameState(JSON.stringify({ ...makeSave(), version: 99 }))).toBeNull();
  });

  it('round-trips Phase 2-A worldSim fleets and diplomacy while rejecting malformed worldSim', () => {
    const mem = createMemoryStorage();
    const world = tickWorld(createInitialWorldState(), 2);
    expect(world.sim.fleets.length).toBeGreaterThan(0);

    // 模拟受损模块与已具象化状态一同存档
    world.sim.fleets[0].ships[0].cells[0].hp = 72;
    const saveWithWorld = {
      ...makeSave(),
      stations: world.stations,
      worldSim: world.sim,
    };

    expect(saveGameState(saveWithWorld, mem)).toBe(true);
    const loaded = loadGameState(mem);
    expect(loaded).toEqual(saveWithWorld);

    const badSim = structuredClone(saveWithWorld);
    badSim.worldSim.fleets[0].x = Number.NaN;
    expect(deserializeGameState(JSON.stringify(badSim))).toBeNull();
  });

  it('backfills initial diplomacy on legacy v1 saves and validates Phase 2-B diplomacyMatrix', () => {
    const mem = createMemoryStorage();
    const legacySave = makeSave();
    expect(saveGameState(legacySave, mem)).toBe(true);
    const loadedLegacy = loadGameState(mem);
    expect(loadedLegacy).toEqual(legacySave);

    // 旧存档无 worldSim 时，自动补全完整初始外交矩阵而不报错
    const restoredWorld = createInitialWorldState(loadedLegacy!.stations, loadedLegacy!.worldSim);
    expect(restoredWorld.sim.diplomacyMatrix?.star_guild?.red_star_mercs?.status).toBe('hostile');

    // Phase 2-B 完整外交矩阵 + 远征舰队存档往返
    let advanced = createInitialWorldState();
    for (let i = 0; i < 60; i++) advanced = tickWorld(advanced, 2);
    const phase2bSave: SavedGameData = {
      ...makeSave(),
      stations: advanced.stations,
      worldSim: advanced.sim,
    };
    const loaded2b = deserializeGameState(JSON.stringify(phase2bSave));
    expect(loaded2b).toEqual(phase2bSave);

    // 破坏 diplomacyMatrix 边界值应被安全拒绝
    const corrupted = structuredClone(phase2bSave);
    corrupted.worldSim!.diplomacyMatrix!.star_guild.red_star_mercs.relation = 999;
    expect(deserializeGameState(JSON.stringify(corrupted))).toBeNull();
  });

  it('round-trips Phase 2-C wingmen, wingmanOrder, and station hirePool', () => {
    const base = makeSave();
    const st0 = ensureStationHirePool(base.stations[0], 0);
    const hired = hireWingman(base.playerState, st0, st0.hirePool![0].id);
    expect(hired.success).toBe(true);
    hired.playerState.wingmanOrder = 'focus';
    hired.playerState.wingmen![0].shipCells[0].hp = 64;

    const save2c: SavedGameData = {
      ...base,
      playerState: hired.playerState,
      stations: [hired.stationState, ...base.stations.slice(1)],
    };
    const loaded = deserializeGameState(JSON.stringify(save2c));
    expect(loaded).toEqual(save2c);

    const invalidWm = structuredClone(save2c);
    invalidWm.playerState.wingmen![0].morale = 150;
    expect(deserializeGameState(JSON.stringify(invalidWm))).toBeNull();
  });

  it('prevents destroyed ship state from overwriting valid saves and restores full state on reload', () => {
    const mem = createMemoryStorage();
    expect(getSaveSummary(mem)).toEqual({ exists: false });

    const world = tickWorld(createInitialWorldState(), 4);
    const validSave: SavedGameData = {
      ...makeSave(),
      lastDockedStationName: '天秤商贸港',
      stations: world.stations,
      worldSim: world.sim,
    };
    validSave.playerState.shipCells[0].hp = 92;
    expect(saveGameState(validSave, mem)).toBe(true);

    const summary = getSaveSummary(mem);
    expect(summary).toEqual({
      exists: true,
      savedAt: validSave.savedAt,
      stationName: '天秤商贸港',
      credits: 1250,
    });

    // 模拟飞船坠毁后（shipCells 为空，或核心 hp <= 0）尝试写入存档，必须被拒绝且不污染原存档
    const deadEmptySave = structuredClone(validSave);
    deadEmptySave.playerState.shipCells = [];
    expect(saveGameState(deadEmptySave, mem)).toBe(false);

    const deadZeroCoreSave = structuredClone(validSave);
    deadZeroCoreSave.playerState.shipCells[0].hp = 0;
    expect(saveGameState(deadZeroCoreSave, mem)).toBe(false);

    // 重新读取存档，核心血量、飞船模块与世界状态完整还原
    const reloaded = loadGameState(mem);
    expect(reloaded).toEqual(validSave);
    expect(reloaded!.playerState.shipCells[0].hp).toBe(92);
    expect(reloaded!.playerState.shipCells).toHaveLength(4);
    expect(reloaded!.worldSim?.fleets).toEqual(world.sim.fleets);
  });
});
