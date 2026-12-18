import { describe, expect, it } from 'vitest';
import { computePlayerNetWorth } from '../src/core/ambitions';
import { createInitialStations } from '../src/core/economy';
import {
  MAX_HANGAR_PARKED_SHIPS,
  NEW_SHIP_CHASSIS_COST,
  commissionHangarShip,
  createInitialPlayerBase,
  renameHangarShip,
  repairHangarShips,
  scrapHangarShip,
  swapActiveShipWithHangar,
} from '../src/core/playerBase';
import { createShipFromBlueprint } from '../src/core/shipGrid';
import { deserializeGameState, serializeGameState } from '../src/core/storage';
import { ensureStationHirePool, getMaxWingmenForPlayer, hireWingman } from '../src/core/tavern';
import type { PlayerState } from '../src/core/types';

function makePlayer(overrides: Partial<PlayerState> = {}): PlayerState {
  return {
    credits: 3000,
    shipCells: createShipFromBlueprint('player_starter'),
    cargo: {},
    moduleWarehouse: {},
    reputation: { free_miners: 0, star_guild: 0, red_star_mercs: 0 },
    hullTier: 1,
    ...overrides,
  };
}

describe('playerBase multi-ship hangar & decoupled wingman cap', () => {
  it('commissions up to 4 parked ships (5 total), renames, repairs, and scraps them', () => {
    let player = makePlayer({ credits: 3000 });
    let base = { ...createInitialPlayerBase(), claimed: true, garrisonCleared: true, level: 2 };

    for (let i = 0; i < MAX_HANGAR_PARKED_SHIPS; i++) {
      const res = commissionHangarShip(player, base, `备用舰${i + 1}`, 1000 + i);
      expect(res.success).toBe(true);
      player = res.playerState;
      base = res.baseState;
    }
    expect(player.credits).toBe(3000 - NEW_SHIP_CHASSIS_COST * MAX_HANGAR_PARKED_SHIPS);
    expect(base.hangarShips).toHaveLength(4);

    // 超过 4 艘停泊上限（共 5 艘）必须拒绝
    const overflow = commissionHangarShip(player, base, '第6艘');
    expect(overflow.success).toBe(false);
    expect(overflow.reason).toBe('hangar_full');

    // 改名 & 免费维修停泊受损舰船
    const targetId = base.hangarShips![0].id;
    base = renameHangarShip(base, targetId, '猎隼拦截舰');
    expect(base.hangarShips![0].name).toBe('猎隼拦截舰');
    base.hangarShips![0].cells = [
      { gx: 0, gy: 0, moduleId: 'core_mk1', hp: 50 },
      { gx: 0, gy: -1, moduleId: 'weapon_pulse', hp: 20 },
      { gx: 0, gy: 1, moduleId: 'thruster_ion', hp: 45 },
    ];
    const rep = repairHangarShips(base, 1);
    expect(rep.repaired).toBe(true);
    base = rep.baseState;
    expect(base.hangarShips![0].cells[0].hp).toBe(68);
    expect(base.hangarShips![0].cells[1].hp).toBe(38);

    // 拆解返还非核心模块到仓库并释放机库槽位
    const scrap = scrapHangarShip(player, base, targetId);
    expect(scrap.success).toBe(true);
    expect(scrap.returnedCount).toBe(2);
    expect(scrap.playerState.moduleWarehouse.weapon_pulse).toBe(1);
    expect(scrap.playerState.moduleWarehouse.thruster_ion).toBe(1);
    expect(scrap.baseState.hangarShips).toHaveLength(3);
  });

  it('swaps active heavy hauler with smaller hangar ship and safely offloads excess cargo into base storage', () => {
    // 玩家开着带 2 个货舱的船（容量 24）装了 20 单位 scrap_metal（每件体积 1）
    const haulerCells = [
      ...createShipFromBlueprint('player_starter'), // 1 cargo_pod (12)
      { gx: -1, gy: 0, moduleId: 'cargo_pod', hp: 55 }, // +12 -> 24
    ];
    let player = makePlayer({
      shipCells: haulerCells,
      cargo: { scrap_metal: 20 },
    });
    let base = { ...createInitialPlayerBase(), claimed: true, garrisonCleared: true };
    const comm = commissionHangarShip(player, base, '轻量核心船', 2000);
    player = comm.playerState;
    base = comm.baseState;
    const hangarId = comm.ship!.id; // 新船 0 货舱容量

    const worthBefore = computePlayerNetWorth(player, base);
    const swapped = swapActiveShipWithHangar(player, base, hangarId, '主力货船', 3000);
    expect(swapped.success).toBe(true);
    expect(swapped.offloadedUnits).toBe(20);
    expect(swapped.playerState.cargo).toEqual({});
    expect(swapped.baseState.storedCargo.scrap_metal).toBe(20);
    expect(swapped.playerState.shipCells).toHaveLength(1);
    expect(swapped.baseState.hangarShips![0].name).toBe('主力货船');
    expect(swapped.baseState.hangarShips![0].cells).toHaveLength(5);
    // 换船停入机库不影响玩家总净资产
    expect(computePlayerNetWorth(swapped.playerState, swapped.baseState)).toBe(worthBefore);

    // 存档与校验兼容
    const saved = deserializeGameState(
      serializeGameState({
        version: 1,
        savedAt: 1700000000000,
        shipPosition: { x: 0, y: 0 },
        playerState: swapped.playerState,
        stations: createInitialStations(),
        playerBase: swapped.baseState,
      }),
    );
    expect(saved?.playerBase?.hangarShips).toHaveLength(1);

    const badSave = {
      version: 1 as const,
      savedAt: 1700000000000,
      shipPosition: { x: 0, y: 0 },
      playerState: swapped.playerState,
      stations: createInitialStations(),
      playerBase: {
        ...swapped.baseState,
        hangarShips: [{ id: 'bad', name: '无核船', storedAt: 1, cells: [{ gx: 1, gy: 0, moduleId: 'hull_scrap', hp: 50 }] }],
      },
    };
    expect(deserializeGameState(JSON.stringify(badSave))).toBeNull();
  });

  it('grants command-center wingman cap bonus from player base even while piloting a T1 starter ship', () => {
    const player = makePlayer({ credits: 2000, hullTier: 1 });
    const base = { ...createInitialPlayerBase(), claimed: true, garrisonCleared: true, level: 2 };
    // T1 (1) + 母港 Lv.2 (+2) = 3
    expect(getMaxWingmenForPlayer(player, base)).toBe(3);

    let st = ensureStationHirePool(createInitialStations()[0], 0);
    const h1 = hireWingman(player, st, st.hirePool![0].id, base);
    expect(h1.success).toBe(true);
    const h2 = hireWingman(h1.playerState, h1.stationState, h1.stationState.hirePool![0].id, base);
    expect(h2.success).toBe(true);
    const h3 = hireWingman(h2.playerState, h2.stationState, h2.stationState.hirePool![0].id, base);
    expect(h3.success).toBe(true);
    expect(h3.playerState.wingmen).toHaveLength(3);
  });
});
