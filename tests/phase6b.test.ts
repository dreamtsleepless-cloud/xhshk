import { describe, expect, it } from 'vitest';
import { checkPlayerIff, isHostilePair, resolvePlayerFactionStanding } from '../src/core/diplomacy';
import { buyCommodity, createInitialStations, sellCommodity } from '../src/core/economy';
import {
  getActiveModifierTotals,
  getEventCatalog,
  pickNextNarrativeEvent,
  pruneExpiredModifiers,
  resolveEventChoice,
  validateEventCatalog,
} from '../src/core/eventEngine';
import {
  ALLIANCE_COST,
  DONATE_COMMODITY_REP,
  DONATE_CREDITS_COST,
  DONATE_CREDITS_REP,
  INSTIGATE_COST,
  SUPPORT_PATROL_COST,
  TRUCE_PROTECTION_SEC,
  calculatePeaceCost,
  declareWarOnFaction,
  donateToFaction,
  formMilitaryAlliance,
  instigateFactionConflict,
  negotiatePeaceWithFaction,
  recordPlayerWarLoss,
  requestAlliedPatrol,
  signTradePact,
} from '../src/core/playerDiplomacy';
import { createShipFromBlueprint } from '../src/core/shipGrid';
import {
  deserializeGameState,
  exportSaveString,
  loadGameState,
  parseAndValidateSave,
  saveGameState,
  type StorageLike,
} from '../src/core/storage';
import type { PlayerState, SavedGameData } from '../src/core/types';
import { buyModuleFromShop } from '../src/core/workshop';
import { createInitialWorldState } from '../src/core/worldSim';

function makePlayer(overrides: Partial<PlayerState> = {}): PlayerState {
  return {
    credits: 3000,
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

describe('Phase 6-B IFF safety lock & manual war diplomacy', () => {
  it('blocks player/wingman damage against neutral and allied targets while allowing natural hostiles', () => {
    const rep = { free_miners: 0, star_guild: 70, red_star_mercs: -10 };

    // Neutral convoy & station -> blocked by IFF (0 damage, no rep drop)
    const neutralConvoy = checkPlayerIff({ combatFaction: 'convoy', factionId: 'free_miners' }, rep);
    expect(neutralConvoy).toEqual({ canHarm: false, blockedByIff: true, standing: 'neutral' });

    const neutralStation = checkPlayerIff({ combatFaction: 'station', factionId: 'free_miners' }, rep);
    expect(neutralStation).toEqual({ canHarm: false, blockedByIff: true, standing: 'neutral' });

    const alliedConvoy = checkPlayerIff({ combatFaction: 'convoy', factionId: 'star_guild' }, rep);
    expect(alliedConvoy).toEqual({ canHarm: false, blockedByIff: true, standing: 'allied' });

    // Natural hostiles: pirates, bounty/boss, and hostile reputation
    expect(checkPlayerIff({ combatFaction: 'pirate', factionId: 'pirate' }, rep).canHarm).toBe(true);
    expect(checkPlayerIff({ combatFaction: 'convoy', factionId: 'free_miners', isBountyOrBoss: true }, rep).canHarm).toBe(true);
    expect(checkPlayerIff({ combatFaction: 'convoy', factionId: 'red_star_mercs' }, { red_star_mercs: -30 }).canHarm).toBe(true);

    // Manual war lifts IFF lock immediately
    const warRes = declareWarOnFaction(makePlayer({ reputation: rep }), 'free_miners', 100);
    expect(warRes.success).toBe(true);
    expect(resolvePlayerFactionStanding('free_miners', warRes.playerState.reputation, warRes.playerState.playerDiplomacy)).toBe('war');
    expect(checkPlayerIff({ combatFaction: 'convoy', factionId: 'free_miners' }, warRes.playerState.reputation, warRes.playerState.playerDiplomacy)).toEqual({
      canHarm: true,
      blockedByIff: false,
      standing: 'war',
    });
    expect(isHostilePair('player', 'free_miners', undefined, {
      playerReputation: warRes.playerState.reputation,
      playerDiplomacy: warRes.playerState.playerDiplomacy,
    })).toBe(true);
  });

  it('executes all 6 diplomacy actions, truce protection, trade/shop discounts, and NPC instigation', () => {
    let player = makePlayer({ credits: 4000, cargo: { medkit: 5 } });
    let world = createInitialWorldState();

    // 1. Declare war & accumulate war loss
    const war = declareWarOnFaction(player, 'free_miners', 10);
    expect(war.success).toBe(true);
    player = war.playerState;
    recordPlayerWarLoss(player, 'free_miners');
    const peaceCost = calculatePeaceCost(player, 'free_miners');
    expect(peaceCost).toBeGreaterThan(450);

    // 2. Negotiate peace & verify 120s truce protection
    const peace = negotiatePeaceWithFaction(player, 'free_miners', 50);
    expect(peace.success).toBe(true);
    expect(peace.cost).toBe(peaceCost);
    player = peace.playerState;
    expect(player.playerDiplomacy?.free_miners?.status).toBe('neutral');
    expect(player.playerDiplomacy?.free_miners?.truceUntilSec).toBe(50 + TRUCE_PROTECTION_SEC);
    expect(declareWarOnFaction(player, 'free_miners', 100).success).toBe(false);
    expect(declareWarOnFaction(player, 'free_miners', 50 + TRUCE_PROTECTION_SEC).success).toBe(true);

    // 3. Diplomatic donations (credits + shortage commodity)
    const donCr = donateToFaction(player, 'star_guild', 'credits');
    expect(donCr.success).toBe(true);
    expect(donCr.playerState.credits).toBe(player.credits - DONATE_CREDITS_COST);
    expect(donCr.playerState.reputation.star_guild).toBe(DONATE_CREDITS_REP);
    player = donCr.playerState;

    const donCargo = donateToFaction(player, 'free_miners', 'commodity', 'medkit');
    expect(donCargo.success).toBe(true);
    expect(donCargo.playerState.cargo.medkit).toBe(2);
    expect(donCargo.playerState.reputation.free_miners).toBe((-10) + DONATE_COMMODITY_REP);

    // 4. Trade pact: -10% buy, +8% sell, 0.9x module shop
    let guildPlayer = makePlayer({ credits: 3000, reputation: { free_miners: 0, star_guild: 45, red_star_mercs: 0 }, cargo: { scrap_metal: 2 } });
    const pact = signTradePact(guildPlayer, 'star_guild');
    expect(pact.success).toBe(true);
    guildPlayer = pact.playerState;

    const guildStation = world.stations.find((s) => s.factionId === 'star_guild')!;
    const baseBuy = buyCommodity(makePlayer({ credits: 3000 }), guildStation, 'medkit', 1);
    const pactBuy = buyCommodity(guildPlayer, guildStation, 'medkit', 1);
    expect(pactBuy.unitPrice).toBe(Math.max(1, Math.round(baseBuy.unitPrice * 0.9)));

    const baseSell = sellCommodity(makePlayer({ cargo: { scrap_metal: 2 } }), guildStation, 'scrap_metal', 1);
    const pactSell = sellCommodity(guildPlayer, guildStation, 'scrap_metal', 1);
    expect(pactSell.unitPrice).toBe(Math.max(1, Math.round(baseSell.unitPrice * 1.08)));

    const shopFull = buyModuleFromShop(makePlayer({ credits: 500 }), 'weapon_pulse');
    const shopDisc = buyModuleFromShop(makePlayer({ credits: 500 }), 'weapon_pulse', undefined, { discountMultiplier: 0.9 });
    expect(shopFull.playerState.credits - shopDisc.playerState.credits).toBe(-12); // 120 vs 108

    // 5. Military alliance & allied support patrol cooldown
    guildPlayer = { ...guildPlayer, credits: 2000, reputation: { ...guildPlayer.reputation, star_guild: 80 } };
    const ally = formMilitaryAlliance(guildPlayer, 'star_guild');
    expect(ally.success).toBe(true);
    guildPlayer = ally.playerState;
    expect(guildPlayer.playerDiplomacy?.star_guild?.militaryAlliance).toBe(true);

    const sup1 = requestAlliedPatrol(guildPlayer, 'star_guild', 200);
    expect(sup1.success).toBe(true);
    expect(sup1.playerState.credits).toBe(2000 - ALLIANCE_COST - SUPPORT_PATROL_COST);
    const supCooldown = requestAlliedPatrol(sup1.playerState, 'star_guild', 210);
    expect(supCooldown.success).toBe(false);

    // 6. Instigate NPC conflict -> lowers relation and can trigger war
    const beforeRel = world.sim.diplomacyMatrix!.star_guild.red_star_mercs.relation;
    const inst1 = instigateFactionConflict(sup1.playerState, world, 'star_guild', 'red_star_mercs');
    expect(inst1.success).toBe(true);
    expect(inst1.playerState.credits).toBe(sup1.playerState.credits - INSTIGATE_COST);
    expect(inst1.world.sim.diplomacyMatrix!.star_guild.red_star_mercs.relation).toBeLessThan(beforeRel);
    expect(inst1.world.sim.diplomacy.star_guild.red_star_mercs).toBe('war');
    expect(inst1.events.some((e) => e.type === 'war_declared')).toBe(true);
  });

  it('validates events.json catalog (>=14 events) and executes branching choices & modifiers', () => {
    const catalog = getEventCatalog();
    expect(catalog.length).toBeGreaterThanOrEqual(14);
    expect(catalog.filter((e) => e.category === 'faction').length).toBeGreaterThanOrEqual(7);
    expect(catalog.filter((e) => e.category === 'encounter').length).toBeGreaterThanOrEqual(7);
    expect(validateEventCatalog(catalog)).toEqual([]);

    const player = makePlayer({
      credits: 2000,
      cargo: { medkit: 3, fuel_cell: 3, contraband_powder: 2 },
    });
    const world = createInitialWorldState();

    // Every single option in events.json resolves cleanly
    for (const ev of catalog) {
      for (const opt of ev.options) {
        const res = resolveEventChoice(player, world, ev, opt.id, 100, () => 0.99);
        expect(res.success).toBe(true);
        if (opt.riskChance && opt.riskEffect) {
          const risky = resolveEventChoice(player, world, ev, opt.id, 100, () => 0.01);
          expect(risky.success).toBe(true);
          expect(risky.triggeredRisk).toBe(true);
        }
      }
    }

    // Solar storm modifier applies and prunes cleanly after expiry
    const stormEv = catalog.find((e) => e.id === 'ev_solar_magnetic_storm')!;
    const stormRes = resolveEventChoice(player, world, stormEv, 'ride_storm', 100);
    expect(stormRes.success).toBe(true);
    expect(getActiveModifierTotals(stormRes.playerState, 120).shieldRechargeMultiplier).toBe(0.5);
    expect(getActiveModifierTotals(stormRes.playerState, 120).rareDropMultiplier).toBe(2);
    const pruned = pruneExpiredModifiers(stormRes.playerState, 250);
    expect(pruned.activeEventModifiers).toHaveLength(0);

    // Picker respects recent deduplication
    const picked = pickNextNarrativeEvent(player, 'space', [], () => 0.25);
    expect(picked).not.toBeNull();
  });

  it('round-trips playerDiplomacy & activeEventModifiers while preserving legacy save compatibility', () => {
    const mem = createMemoryStorage();
    const stations = createInitialStations();
    const war = declareWarOnFaction(makePlayer({ credits: 1500 }), 'red_star_mercs', 40);
    const saveData: SavedGameData = {
      version: 1,
      savedAt: 1734260000000,
      shipPosition: { x: 0, y: 0 },
      playerState: {
        ...war.playerState,
        activeEventModifiers: [
          {
            id: 'mod_test',
            kind: 'solar_storm',
            label: '太阳磁暴',
            expiresAtSec: 200,
            shieldRechargeMultiplier: 0.5,
            rareDropMultiplier: 2,
          },
        ],
      },
      stations,
    };

    expect(saveGameState(saveData, mem)).toBe(true);
    const loaded = loadGameState(mem);
    expect(loaded?.playerState.playerDiplomacy).toEqual(saveData.playerState.playerDiplomacy);
    expect(loaded?.playerState.activeEventModifiers).toEqual(saveData.playerState.activeEventModifiers);

    const exported = exportSaveString(saveData);
    const imported = parseAndValidateSave(exported);
    expect(imported.ok).toBe(true);

    // Legacy save without Phase 6-B fields still loads
    const legacy = structuredClone(saveData);
    delete legacy.playerState.playerDiplomacy;
    delete legacy.playerState.activeEventModifiers;
    expect(deserializeGameState(JSON.stringify(legacy))).not.toBeNull();

    // Corrupted playerDiplomacy rejected
    const corrupted = structuredClone(saveData);
    (corrupted.playerState.playerDiplomacy!.red_star_mercs as { status: string }).status = 'invalid_status';
    expect(deserializeGameState(JSON.stringify(corrupted))).toBeNull();
  });
});
