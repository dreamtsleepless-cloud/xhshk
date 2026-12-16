import { describe, expect, it } from 'vitest';
import {
  HUNTER_REQUIRED_KEYS,
  KINGMAKER_REQUIRED_REP,
  TRADE_CHARTER_COST,
  TYCOON_REQUIRED_NET_WORTH,
  WARLORD_REQUIRED_STATIONS,
  applyPlayerStationSiegeDamage,
  buyStationTradeCharter,
  captureStationForPlayer,
  evaluateAmbitions,
  grantStargateKey,
  recordAchievedAmbitions,
} from '../src/core/ambitions';
import { createInitialStations } from '../src/core/economy';
import { PLAYER_BASE_FACTION_ID, createInitialPlayerBase } from '../src/core/playerBase';
import { createInitialPois } from '../src/core/poiSim';
import { createShipFromBlueprint } from '../src/core/shipGrid';
import {
  SAVE_STORAGE_KEY,
  exportSaveString,
  loadGameState,
  migrateSavedGameData,
  parseAndValidateSave,
  saveGameState,
  type StorageLike,
} from '../src/core/storage';
import { ensureStationHirePool, getMaxWingmenForPlayer, hireWingman } from '../src/core/tavern';
import type { PlacedModule, PlayerState, SavedGameData } from '../src/core/types';
import {
  HULL_TIER_SPECS,
  canUpgradeHullAt,
  getHullGridRadius,
  inferMinHullTier,
  installWarehouseModule,
  resolvePlayerHullTier,
  upgradePlayerHullTier,
} from '../src/core/workshop';

function makePlayer(overrides: Partial<PlayerState> = {}): PlayerState {
  return {
    credits: 1000,
    shipCells: createShipFromBlueprint('player_starter'),
    cargo: {},
    moduleWarehouse: {},
    reputation: { free_miners: 0, star_guild: 0, red_star_mercs: 0 },
    hullTier: 1,
    stargateKeys: 0,
    tradeCharterStationIds: [],
    achievedAmbitions: [],
    playTimeSec: 0,
    totalKills: 0,
    ...overrides,
  };
}

function makeChainCells(maxX: number): PlacedModule[] {
  const cells: PlacedModule[] = [{ gx: 0, gy: 0, moduleId: 'core_mk1', hp: 100 }];
  for (let gx = 1; gx <= maxX; gx++) {
    cells.push({ gx, gy: 0, moduleId: 'hull_scrap', hp: 60 });
  }
  return cells;
}

describe('Phase 5-C hull tier progression & legacy protection', () => {
  it('enforces T1->T4 grid radii, wingman caps, and dock location restrictions', () => {
    expect(getHullGridRadius(1)).toBe(2); // 5x5
    expect(getHullGridRadius(2)).toBe(3); // 7x7
    expect(getHullGridRadius(3)).toBe(4); // 9x9
    expect(getHullGridRadius(4)).toBe(6); // 13x13

    let player = makePlayer({
      credits: 20000,
      shipCells: makeChainCells(2),
      moduleWarehouse: { hull_scrap: 6 },
    });

    // T1 (5x5) rejects (3, 0)
    const t1Fail = installWarehouseModule(player, 3, 0, 'hull_scrap');
    expect(t1Fail.success).toBe(false);
    expect(t1Fail.reason).toBe('out_of_bounds');
    expect(getMaxWingmenForPlayer(player)).toBe(1);

    // Non-capital outpost cannot upgrade hull
    expect(canUpgradeHullAt('station', { stationType: 'industry' })).toBe(false);
    expect(canUpgradeHullAt('station', { stationType: 'capital' })).toBe(true);
    expect(canUpgradeHullAt('player_base', undefined, { claimed: false })).toBe(false);
    expect(canUpgradeHullAt('player_base', undefined, { claimed: true })).toBe(true);

    const disallowed = upgradePlayerHullTier(player, { canUpgradeHere: false });
    expect(disallowed.success).toBe(false);
    expect(disallowed.reason).toBe('not_allowed_here');

    // Upgrade T1 -> T2 (7x7, max 2 wingmen)
    const up2 = upgradePlayerHullTier(player, { canUpgradeHere: true });
    expect(up2.success).toBe(true);
    expect(up2.nextTier).toBe(2);
    expect(up2.cost).toBe(HULL_TIER_SPECS[2].upgradeCost);
    player = up2.playerState;
    expect(getMaxWingmenForPlayer(player)).toBe(2);

    const t2Install = installWarehouseModule(player, 3, 0, 'hull_scrap');
    expect(t2Install.success).toBe(true);
    expect(installWarehouseModule(t2Install.playerState, 4, 0, 'hull_scrap').reason).toBe('out_of_bounds');

    // Wingman cap respects tier dynamically (T2 allows 2, rejects 3rd)
    let st = ensureStationHirePool(createInitialStations()[0], 0);
    const h1 = hireWingman(player, st, st.hirePool![0].id);
    expect(h1.success).toBe(true);
    const h2 = hireWingman(h1.playerState, h1.stationState, h1.stationState.hirePool![0].id);
    expect(h2.success).toBe(true);
    const h3 = hireWingman(h2.playerState, h2.stationState, h2.stationState.hirePool![0].id);
    expect(h3.success).toBe(false);
    expect(h3.reason).toBe('roster_full');

    // Upgrade T2 -> T3 -> T4 (13x13, max 6 wingmen)
    const up3 = upgradePlayerHullTier(player);
    expect(up3.success && up3.nextTier === 3).toBe(true);
    expect(getMaxWingmenForPlayer(up3.playerState)).toBe(4);

    const up4 = upgradePlayerHullTier(up3.playerState);
    expect(up4.success && up4.nextTier === 4).toBe(true);
    expect(getMaxWingmenForPlayer(up4.playerState)).toBe(6);

    const chain6 = { ...up4.playerState, shipCells: makeChainCells(5), moduleWarehouse: { hull_scrap: 1 } };
    const t4Install = installWarehouseModule(chain6, 6, 0, 'hull_scrap');
    expect(t4Install.success).toBe(true);
    expect(installWarehouseModule(t4Install.playerState, 7, 0, 'hull_scrap').reason).toBe('out_of_bounds');
  });

  it('auto-unlocks hullTier on legacy saves with big ships without truncating modules', () => {
    const bigLegacyCells = makeChainCells(4); // 9x9 footprint from earlier versions
    expect(inferMinHullTier(bigLegacyCells)).toBe(3);

    const legacySave: SavedGameData = {
      version: 1,
      savedAt: 1734240000000,
      shipPosition: { x: 0, y: 0 },
      playerState: {
        credits: 800,
        shipCells: bigLegacyCells,
        cargo: {},
        moduleWarehouse: {},
        reputation: { free_miners: 0, star_guild: 0, red_star_mercs: 0 },
      },
      stations: createInitialStations().slice(0, 3),
    };

    const migrated = migrateSavedGameData(legacySave);
    expect(migrated.playerState.hullTier).toBe(3);
    expect(resolvePlayerHullTier(migrated.playerState)).toBe(3);
    expect(migrated.playerState.shipCells).toHaveLength(bigLegacyCells.length);
    expect(migrated.stations).toHaveLength(9);
  });
});

describe('Phase 5-C four endgame ambitions', () => {
  it('evaluates tycoon (charters + net worth) and unlocks celebratory achievement once', () => {
    const stations = createInitialStations();
    let player = makePlayer({ credits: TYCOON_REQUIRED_NET_WORTH + TRADE_CHARTER_COST * 3 });

    for (let i = 0; i < 3; i++) {
      const res = buyStationTradeCharter(player, stations[i]);
      expect(res.success).toBe(true);
      player = res.playerState;
    }
    // Duplicate charter purchase rejected
    expect(buyStationTradeCharter(player, stations[0]).reason).toBe('already_owned');

    const eval1 = evaluateAmbitions(player, stations, createInitialPlayerBase());
    expect(eval1.snapshot.routes.find((r) => r.id === 'tycoon')?.achieved).toBe(true);
    expect(eval1.newlyAchieved.map((a) => a.id)).toContain('tycoon');

    player = recordAchievedAmbitions(player, eval1.newlyAchieved.map((a) => a.id));
    const eval2 = evaluateAmbitions(player, stations, createInitialPlayerBase());
    expect(eval2.newlyAchieved).toHaveLength(0);
  });

  it('evaluates warlord via Lv.3 base + station siege and capture', () => {
    const stations = createInitialStations();
    const base = { ...createInitialPlayerBase(), claimed: true, garrisonCleared: true, level: 3 };
    const player = makePlayer();

    // Siege stations[0..2] to deplete garrison and capture for player faction (base + 3 = 4)
    for (let i = 0; i < 3; i++) {
      let st = stations[i];
      const hit1 = applyPlayerStationSiegeDamage(st, 60);
      expect(hit1.garrisonDepleted).toBe(false);
      const hit2 = applyPlayerStationSiegeDamage(hit1.station, 100);
      expect(hit2.garrisonDepleted).toBe(true);
      stations[i] = captureStationForPlayer(hit2.station);
      expect(stations[i].factionId).toBe(PLAYER_BASE_FACTION_ID);
    }

    const res = evaluateAmbitions(player, stations, base);
    expect(res.snapshot.playerControlledStations).toBe(WARLORD_REQUIRED_STATIONS);
    expect(res.snapshot.routes.find((r) => r.id === 'warlord')?.achieved).toBe(true);
  });

  it('evaluates deep space hunter (3 keys + boss) and kingmaker (majority NPC + allied rep)', () => {
    const stations = createInitialStations();
    let player = makePlayer({ bossDefeated: true });

    for (let i = 0; i < HUNTER_REQUIRED_KEYS; i++) {
      const keyRes = grantStargateKey(player);
      expect(keyRes.granted).toBe(true);
      player = keyRes.playerState;
    }
    expect(grantStargateKey(player).granted).toBe(false);

    // Kingmaker: give star_guild 5 out of 9 stations + reputation >= 80
    for (let i = 0; i < 5; i++) {
      stations[i] = { ...stations[i], factionId: 'star_guild' };
    }
    player.reputation.star_guild = KINGMAKER_REQUIRED_REP;

    const evalRes = evaluateAmbitions(player, stations, createInitialPlayerBase());
    const hunter = evalRes.snapshot.routes.find((r) => r.id === 'hunter')!;
    const kingmaker = evalRes.snapshot.routes.find((r) => r.id === 'kingmaker')!;
    expect(hunter.achieved).toBe(true);
    expect(kingmaker.achieved).toBe(true);
  });
});

describe('Phase 5-C save export & import safety', () => {
  it('exports and validates save strings cleanly and rejects corrupted input without touching storage', () => {
    const stations = createInitialStations();
    const base = { ...createInitialPlayerBase(), claimed: true, garrisonCleared: true, level: 2 };
    const pois = createInitialPois(stations, { x: base.x, y: base.y });
    const fullSave: SavedGameData = {
      version: 1,
      savedAt: 1734245000000,
      lastDockedStationName: '自由港主城',
      shipPosition: { x: 120, y: -340 },
      playerState: makePlayer({
        credits: 8800,
        hullTier: 3,
        stargateKeys: 2,
        tradeCharterStationIds: [stations[0].id],
        achievedAmbitions: ['tycoon'],
        playTimeSec: 420,
        totalKills: 19,
        shipCells: makeChainCells(3),
      }),
      stations,
      pois,
      playerBase: base,
    };

    const memStore = new Map<string, string>();
    const storage: StorageLike = {
      getItem: (k) => memStore.get(k) ?? null,
      setItem: (k, v) => memStore.set(k, v),
      removeItem: (k) => memStore.delete(k),
    };
    saveGameState(fullSave, storage);
    const originalRaw = storage.getItem(SAVE_STORAGE_KEY);

    const exported = exportSaveString(fullSave);
    const parsed = parseAndValidateSave(exported);
    expect(parsed.ok).toBe(true);
    if (parsed.ok) {
      expect(parsed.data).toEqual(fullSave);
    }

    // Corrupted / truncated / tampered / missing-core payloads are rejected safely
    expect(parseAndValidateSave('')).toEqual({ ok: false, error: expect.any(String) });
    expect(parseAndValidateSave(exported.slice(0, 40))).toEqual({ ok: false, error: expect.any(String) });

    const tampered = exported.replace('"credits":8800', '"credits":999999');
    expect(parseAndValidateSave(tampered).ok).toBe(false);

    const noCoreSave = structuredClone(fullSave);
    noCoreSave.playerState.shipCells = noCoreSave.playerState.shipCells.filter((c) => c.gx !== 0 || c.gy !== 0);
    expect(parseAndValidateSave(JSON.stringify(noCoreSave)).ok).toBe(false);

    // Existing valid storage remains untouched after failed imports
    expect(storage.getItem(SAVE_STORAGE_KEY)).toBe(originalRaw);
    expect(loadGameState(storage)).toEqual(fullSave);
  });
});
