import { describe, expect, it } from 'vitest';
import { createInitialStations } from '../src/core/economy';
import {
  BASE_CLAIM_COST,
  BASE_CONVOY_COOLDOWN_BY_LEVEL,
  BASE_CONVOY_DISPATCH_UPKEEP_BY_LEVEL,
  BASE_CONVOY_PAYOUT_BY_LEVEL,
  PLAYER_BASE_COORDS,
  applyFreeBaseRepair,
  claimPlayerBase,
  createInitialPlayerBase,
  createPlayerBaseSafeZoneProxy,
  depositCargoToBase,
  depositModuleToBase,
  normalizePlayerBase,
  resolveBaseConvoyRescue,
  tickPlayerBase,
  toggleBaseAutoConvoy,
  upgradePlayerBase,
  withdrawCargoFromBase,
  withdrawModuleFromBase,
} from '../src/core/playerBase';
import {
  MAX_ACTIVE_POIS,
  MIN_ACTIVE_POIS,
  POI_MIN_STATION_DIST,
  createBlackMarketStationProxy,
  createInitialPois,
  discoverNearbyPois,
  markPoiCleared,
  tickPois,
} from '../src/core/poiSim';
import { createShipFromBlueprint } from '../src/core/shipGrid';
import { deserializeGameState, loadGameState, saveGameState, type StorageLike } from '../src/core/storage';
import { ensureStationHirePool, hireWingman } from '../src/core/tavern';
import type { PlayerState, SavedGameData } from '../src/core/types';

function makePlayer(credits = 10000): PlayerState {
  return {
    credits,
    shipCells: createShipFromBlueprint('player_starter'),
    cargo: { scrap_metal: 3 },
    moduleWarehouse: { weapon_pulse: 2 },
    reputation: { free_miners: 20, star_guild: 10, red_star_mercs: -10 },
  };
}

function createMemoryStorage(): StorageLike {
  const map = new Map<string, string>();
  return {
    getItem: (k) => map.get(k) ?? null,
    setItem: (k, v) => { map.set(k, v); },
    removeItem: (k) => { map.delete(k); },
  };
}

describe('Phase 5-B POIs and Player Private Base', () => {
  it('generates 5-8 POIs clear of stations, discovers within 600px, and respawns after clearing', () => {
    const stations = createInitialStations();
    const pois = createInitialPois(stations, PLAYER_BASE_COORDS);
    expect(pois.length).toBeGreaterThanOrEqual(MIN_ACTIVE_POIS);
    expect(pois.length).toBeLessThanOrEqual(MAX_ACTIVE_POIS);

    const kinds = new Set(pois.map((p) => p.kind));
    expect(kinds).toEqual(new Set(['wreck_graveyard', 'sos_distress', 'black_market', 'rare_asteroids']));

    for (const p of pois) {
      expect(p.ring === 'mid' || p.ring === 'outer').toBe(true);
      for (const st of stations) {
        expect(Math.hypot(p.x - st.x, p.y - st.y)).toBeGreaterThanOrEqual(POI_MIN_STATION_DIST);
      }
    }

    const first = pois[0];
    const disc = discoverNearbyPois(pois, first.x + 250, first.y);
    expect(disc.newlyDiscovered.some((p) => p.id === first.id)).toBe(true);

    const bm = pois.find((p) => p.kind === 'black_market')!;
    const bmProxy = createBlackMarketStationProxy(bm);
    expect(bmProxy.factionId).toBe('black_market');
    expect(bmProxy.shopModules?.includes('weapon_railgun')).toBe(true);

    const cleared = markPoiCleared(disc.pois, first.id, 100);
    const respawned = tickPois(cleared, 200, stations, PLAYER_BASE_COORDS);
    const activeCount = respawned.filter((p) => !p.cleared).length;
    expect(activeCount).toBeGreaterThanOrEqual(MIN_ACTIVE_POIS);
    expect(activeCount).toBeLessThanOrEqual(MAX_ACTIVE_POIS);
    expect(respawned.some((p) => p.id === first.id)).toBe(false);
  });

  it('claims, upgrades, stores items, repairs ship+wingmen, and earns passive base convoy dividends', () => {
    const stations = createInitialStations();
    let base = createInitialPlayerBase();
    let player = makePlayer(12000);

    // 守军未肃清前禁止占领
    const failGarrison = claimPlayerBase(player, base, '苍穹港');
    expect(failGarrison.success).toBe(false);
    expect(failGarrison.reason).toBe('garrison_active');

    // 肃清后资金不足同样禁止占领
    base.garrisonCleared = true;
    const failCredits = claimPlayerBase(makePlayer(500), base, '苍穹港');
    expect(failCredits.success).toBe(false);
    expect(failCredits.reason).toBe('insufficient_credits');

    // 正式占领 & 升级
    const claimed = claimPlayerBase(player, base, '星海私人母港');
    expect(claimed.success).toBe(true);
    expect(claimed.playerState.credits).toBe(12000 - BASE_CLAIM_COST);
    expect(claimed.baseState.claimed).toBe(true);
    expect(createPlayerBaseSafeZoneProxy(claimed.baseState)?.factionId).toBe('player_base');

    const up2 = upgradePlayerBase(claimed.playerState, claimed.baseState);
    expect(up2.success).toBe(true);
    expect(up2.baseState.level).toBe(2);

    // 免费存取商品与模块
    const depC = depositCargoToBase(up2.playerState, up2.baseState, 'scrap_metal', 3);
    expect(depC.success).toBe(true);
    expect(depC.baseState.storedCargo.scrap_metal).toBe(3);
    const wdC = withdrawCargoFromBase(depC.playerState, depC.baseState, 'scrap_metal', 2, 12);
    expect(wdC.success).toBe(true);
    expect(wdC.playerState.cargo.scrap_metal).toBe(2);

    const depM = depositModuleToBase(wdC.playerState, wdC.baseState, 'weapon_pulse', 1);
    expect(depM.success).toBe(true);
    const wdM = withdrawModuleFromBase(depM.playerState, depM.baseState, 'weapon_pulse', 1);
    expect(wdM.success).toBe(true);

    // 免费维修玩家飞船与僚机
    const stWithPool = ensureStationHirePool(stations[0], 0);
    const hired = hireWingman(wdM.playerState, stWithPool, stWithPool.hirePool![0].id);
    expect(hired.success).toBe(true);
    player = hired.playerState;
    player.shipCells[0].hp = 40;
    player.wingmen![0].shipCells[0].hp = 50;
    const repaired = applyFreeBaseRepair(player, 1);
    expect(repaired.repaired).toBe(true);
    expect(repaired.playerState.shipCells[0].hp).toBeGreaterThan(40);
    expect(repaired.playerState.wingmen![0].shipCells[0].hp).toBeGreaterThan(50);

    // 派遣自有商队并完成往返分红结算（含调度维护费扣除与更长冷却）
    expect(BASE_CONVOY_COOLDOWN_BY_LEVEL[3]).toBeGreaterThanOrEqual(30);
    expect(BASE_CONVOY_PAYOUT_BY_LEVEL[3]).toBeLessThan(1000);
    expect(BASE_CONVOY_DISPATCH_UPKEEP_BY_LEVEL[2]).toBeGreaterThan(0);

    base = toggleBaseAutoConvoy(wdM.baseState, true);
    let creditsBefore = player.credits;
    let sawDispatchUpkeep = false;
    let earnedDividend = false;
    for (let i = 0; i < 120; i++) {
      const tick = tickPlayerBase(base, player, stations, 1, () => 0.99);
      base = tick.base;
      player = tick.player;
      if (tick.events.some((e) => e.type === 'convoy_dispatched' && (e.upkeepCost ?? 0) > 0)) {
        sawDispatchUpkeep = true;
      }
      if (tick.events.some((e) => e.type === 'dividend_paid')) {
        earnedDividend = true;
        break;
      }
    }
    expect(sawDispatchUpkeep).toBe(true);
    expect(earnedDividend).toBe(true);
    expect(player.credits).toBeGreaterThan(creditsBefore);
    expect(base.totalDividendEarned).toBeGreaterThan(0);

    // 求救解除状态
    base.activeConvoy = {
      id: 'c_distress', targetStationId: stations[0].id, targetStationName: stations[0].name,
      x: 0, y: 0, returning: false, payoutCredits: 480, distressActive: true, hpRatio: 0.7,
    };
    expect(resolveBaseConvoyRescue(base).activeConvoy?.distressActive).toBe(false);
  });

  it('migrates legacy saves cleanly and round-trips Phase 5-B pois and playerBase', () => {
    const mem = createMemoryStorage();
    const stations = createInitialStations();
    const legacy: SavedGameData = {
      version: 1,
      savedAt: 1734240000000,
      shipPosition: { x: 0, y: 0 },
      playerState: makePlayer(2000),
      stations: stations.slice(0, 3),
    };
    expect(saveGameState(legacy, mem)).toBe(true);
    const migrated = loadGameState(mem)!;
    expect(migrated.stations).toHaveLength(9);
    expect(normalizePlayerBase(migrated.playerBase).claimed).toBe(false);

    const pois = createInitialPois(stations, PLAYER_BASE_COORDS);
    const base = { ...createInitialPlayerBase(), garrisonCleared: true, claimed: true, name: '星海堡垒' };
    const fullSave: SavedGameData = { ...migrated, pois, playerBase: base };
    expect(saveGameState(fullSave, mem)).toBe(true);
    expect(loadGameState(mem)).toEqual(fullSave);

    const bad = structuredClone(fullSave);
    bad.playerBase!.level = 99;
    expect(deserializeGameState(JSON.stringify(bad))).toBeNull();
  });
});
