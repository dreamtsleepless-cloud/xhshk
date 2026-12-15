import { describe, expect, it } from 'vitest';
import { createInitialStations } from '../src/core/economy';
import { createShipFromBlueprint } from '../src/core/shipGrid';
import {
  SAVE_STORAGE_KEY,
  clearGameState,
  deserializeGameState,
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
});
