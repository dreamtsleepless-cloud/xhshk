import { describe, expect, it } from 'vitest';
import { createInitialStations, getCommodityPrice, getFactions, migrateStationList } from '../src/core/economy';
import {
  DEFAULT_STATION_TURRET_RANGE,
  INNER_RING_RADIUS,
  MID_RING_RADIUS,
  PIRATE_MIN_STATION_SPAWN_DIST,
  STATION_SAFE_ZONE_RADIUS,
  computeSafeZoneAvoidanceWaypoint,
  evaluateStationDefenseWave,
  findSafePirateSpawnPoint,
  getAirspaceStatus,
  getRiskRing,
  getStationCounterFireRange,
  getStationTurretRange,
  getZonePirateSpawnConfig,
  isWithinAnyStationRadius,
} from '../src/core/sectorZones';
import { createShipFromBlueprint } from '../src/core/shipGrid';
import { SAVE_STORAGE_KEY, loadGameState, saveGameState, type StorageLike } from '../src/core/storage';
import { ensureStationHirePool } from '../src/core/tavern';
import type { SavedGameData, StationState } from '../src/core/types';
import { getStationShopModules } from '../src/core/workshop';

function createMemoryStorage(): StorageLike {
  const map = new Map<string, string>();
  return {
    getItem: (k) => map.get(k) ?? null,
    setItem: (k, v) => { map.set(k, v); },
    removeItem: (k) => { map.delete(k); },
  };
}

describe('sectorZones and 9-station universe', () => {
  it('validates 9 distinct stations (3 factions × 3 roles) with valid prices, shop tiers, and tavern sizes', () => {
    const factions = getFactions();
    expect(factions).toHaveLength(3);

    const stations = createInitialStations();
    expect(stations).toHaveLength(9);

    const ids = new Set(stations.map((s) => s.id));
    expect(ids.size).toBe(9);

    for (const fac of factions) {
      const owned = stations.filter((s) => s.factionId === fac.id);
      expect(owned).toHaveLength(3);
      const roles = new Set(owned.map((s) => s.stationType));
      expect(roles).toEqual(new Set(['capital', 'industry', 'outpost']));
    }

    // 所有据点之间距离均大于安全区半径，互不重叠
    for (let i = 0; i < stations.length; i++) {
      for (let j = i + 1; j < stations.length; j++) {
        const d = Math.hypot(stations[i].x - stations[j].x, stations[i].y - stations[j].y);
        expect(d).toBeGreaterThan(1400);
      }
      expect(getCommodityPrice(stations[i], 'scrap_metal').unitPrice).toBeGreaterThan(0);
    }

    // 主城酒馆人数 >= 军工前哨 >= 产业站；军工前哨拥有派系特供高级模块
    const capital = ensureStationHirePool(stations.find((s) => s.stationType === 'capital')!, 0);
    const outpost = ensureStationHirePool(stations.find((s) => s.stationType === 'outpost')!, 0);
    const industry = ensureStationHirePool(stations.find((s) => s.stationType === 'industry')!, 0);
    expect(capital.hirePool!.length).toBeGreaterThanOrEqual(outpost.hirePool!.length);
    expect(outpost.hirePool!.length).toBeGreaterThan(industry.hirePool!.length);
    expect(getStationShopModules(outpost.factionId, undefined, undefined, outpost).specialtyIds.size).toBeGreaterThan(0);
  });

  it('seamlessly migrates legacy 3-station saves to 9 stations without losing player credits or ship', () => {
    const mem = createMemoryStorage();
    const legacyStations: StationState[] = createInitialStations()
      .slice(0, 3)
      .map((st, idx) => ({
        id: st.id,
        name: st.name,
        factionId: st.factionId,
        x: st.x,
        y: st.y,
        inventory: { ...st.inventory, scrap_metal: 42 + idx },
        targetInventory: { ...st.targetInventory },
      }));

    const legacySave: SavedGameData = {
      version: 1,
      savedAt: 1734240000000,
      shipPosition: { x: 1500, y: -600 },
      lastDockedStationName: '天秤商贸港',
      playerState: {
        credits: 4321,
        shipCells: createShipFromBlueprint('player_starter'),
        cargo: { medkit: 3 },
        moduleWarehouse: { shield_gen: 1 },
        reputation: { free_miners: 20, star_guild: 35, red_star_mercs: -10 },
      },
      stations: legacyStations,
    };

    expect(saveGameState(legacySave, mem)).toBe(true);
    expect(mem.getItem(SAVE_STORAGE_KEY)).toBeTruthy();

    const loaded = loadGameState(mem);
    expect(loaded).not.toBeNull();
    expect(loaded!.stations).toHaveLength(9);
    expect(loaded!.playerState.credits).toBe(4321);
    expect(loaded!.playerState.cargo.medkit).toBe(3);
    expect(loaded!.playerState.moduleWarehouse.shield_gen).toBe(1);
    expect(loaded!.playerState.shipCells).toHaveLength(4);

    // 保留旧存档 3 座主城库存，并自动补全新增的 6 座中环据点
    expect(loaded!.stations[0].inventory.scrap_metal).toBe(42);
    expect(loaded!.stations[1].inventory.scrap_metal).toBe(43);
    expect(loaded!.stations[2].inventory.scrap_metal).toBe(44);
    expect(migrateStationList(legacyStations).slice(3).every((s) => s.stationType === 'industry' || s.stationType === 'outpost')).toBe(true);
  });

  it('guarantees pirate spawn points are strictly further than 1200px from all 9 stations', () => {
    const stations = createInitialStations();
    const anchors = [
      ...stations.map((s) => ({ x: s.x, y: s.y })),
      { x: 0, y: -2400 },
      { x: 2400, y: 1200 },
      { x: -3200, y: 2200 },
      { x: 3800, y: -2000 },
    ];

    let seed = 1337;
    const rng = () => {
      seed = (seed * 1664525 + 1013904223) >>> 0;
      return seed / 4294967296;
    };

    let generated = 0;
    for (let i = 0; i < 250; i++) {
      const anchor = anchors[i % anchors.length];
      const pt = findSafePirateSpawnPoint(anchor.x, anchor.y, stations, 760, 1450, rng);
      if (!pt) continue;
      generated += 1;
      for (const st of stations) {
        const dist = Math.hypot(pt.x - st.x, pt.y - st.y);
        expect(dist).toBeGreaterThan(PIRATE_MIN_STATION_SPAWN_DIST);
      }
    }
    expect(generated).toBeGreaterThan(100);
  });

  it('classifies 3 risk rings, airspace safety status, and deflects pirates away from safe zones', () => {
    const stations = createInitialStations();
    expect(getRiskRing(0, 0)).toBe('inner');
    expect(getRiskRing(INNER_RING_RADIUS, 0)).toBe('inner');
    expect(getRiskRing(INNER_RING_RADIUS + 100, 0)).toBe('mid');
    expect(getRiskRing(MID_RING_RADIUS + 200, 0)).toBe('outer');

    expect(getZonePirateSpawnConfig('inner').allowSpawn).toBe(false);
    expect(getZonePirateSpawnConfig('mid').allowSpawn).toBe(true);
    expect(getZonePirateSpawnConfig('outer').rareModuleChance).toBeGreaterThan(
      getZonePirateSpawnConfig('mid').rareModuleChance,
    );

    const capital = stations[0];
    expect(getAirspaceStatus(capital.x + 200, capital.y, stations).kind).toBe('safe');
    expect(getAirspaceStatus(capital.x + 200, capital.y, stations).label).toBe('安全区');
    expect(getAirspaceStatus(0, 0, stations).label).toBe('自由空域');
    expect(getAirspaceStatus(4000, 0, stations).label).toBe('高危深空');

    // 海盗巡逻/追击接近安全区时自动偏向安全区外侧
    const deflected = computeSafeZoneAvoidanceWaypoint(
      capital.x + STATION_SAFE_ZONE_RADIUS - 20,
      capital.y,
      capital.x,
      capital.y,
      stations,
    );
    expect(deflected.deflected).toBe(true);
    expect(isWithinAnyStationRadius(deflected.x, deflected.y, stations, STATION_SAFE_ZONE_RADIUS)).toBe(false);
  });

  it('keeps station turret ranges strictly smaller than safe zone radius and scaled by station role', () => {
    const capRange = getStationTurretRange({ stationType: 'capital' });
    const outpostRange = getStationTurretRange({ stationType: 'outpost' });
    const industryRange = getStationTurretRange({ stationType: 'industry' });
    const fallbackRange = getStationTurretRange();

    expect(capRange).toBeLessThan(STATION_SAFE_ZONE_RADIUS);
    expect(outpostRange).toBeLessThan(STATION_SAFE_ZONE_RADIUS);
    expect(industryRange).toBeLessThan(STATION_SAFE_ZONE_RADIUS);
    expect(capRange).toBeGreaterThanOrEqual(outpostRange);
    expect(outpostRange).toBeGreaterThan(industryRange);
    expect(fallbackRange).toBe(DEFAULT_STATION_TURRET_RANGE);
    expect(fallbackRange).toBeLessThan(STATION_SAFE_ZONE_RADIUS);

    // 远程反制射程必须覆盖磁轨炮 960px 射程，防远程白嫖
    expect(getStationCounterFireRange({ stationType: 'capital' })).toBeGreaterThan(960);
    expect(getStationCounterFireRange({ stationType: 'outpost' })).toBeGreaterThan(960);
    expect(getStationCounterFireRange({ stationType: 'industry' })).toBeGreaterThan(960);

    // 驻防阈值 80% / 45% 触发防卫拦截舰队，且不重复触发
    const triggered = new Set<number>();
    const w0 = evaluateStationDefenseWave(85, 79, 100, triggered);
    expect(w0.shouldSpawn).toBe(true);
    expect(w0.waveIndex).toBe(0);
    expect(w0.shipCount).toBe(2);
    triggered.add(0);

    expect(evaluateStationDefenseWave(79, 70, 100, triggered).shouldSpawn).toBe(false);

    const w1 = evaluateStationDefenseWave(50, 44, 100, triggered);
    expect(w1.shouldSpawn).toBe(true);
    expect(w1.waveIndex).toBe(1);
    expect(w1.shipCount).toBe(3);
    triggered.add(1);

    expect(evaluateStationDefenseWave(44, 20, 100, triggered).shouldSpawn).toBe(false);
  });
});
