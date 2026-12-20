import { describe, expect, it } from 'vitest';
import { createInitialStations } from '../src/core/economy';
import {
  BOSS_ZONE,
  MAX_ACTIVE_MISSIONS,
  MISSION_BOARD_REFRESH_SEC,
  abandonMission,
  acceptMission,
  claimMissionReward,
  ensureStationMissionBoard,
  evaluateBossPhaseTrigger,
  recordMissionKill,
  tickActiveMissions,
} from '../src/core/missions';
import {
  applyDamageToCell,
  calculateShipStats,
  createShipFromBlueprint,
  findDisconnectedCells,
} from '../src/core/shipGrid';
import { deserializeGameState, serializeGameState } from '../src/core/storage';
import type { PlayerState } from '../src/core/types';
import { createInitialWorldState, tickWorld } from '../src/core/worldSim';

function makePlayer(overrides: Partial<PlayerState> = {}): PlayerState {
  return {
    credits: 500,
    shipCells: createShipFromBlueprint('player_starter'),
    cargo: {},
    moduleWarehouse: {},
    reputation: { free_miners: 0, star_guild: 0, red_star_mercs: 0 },
    ...overrides,
  };
}

describe('Phase 3-B: dynamic missions & Boss dreadnought', () => {
  it('verifies boss_dreadnought has 25-30 modules, full 4-adjacency connectivity, and tactical dismemberment', () => {
    const bossCells = createShipFromBlueprint(BOSS_ZONE.bossBlueprintId);
    expect(bossCells.length).toBeGreaterThanOrEqual(25);
    expect(bossCells.length).toBeLessThanOrEqual(30);

    const { connected, detached } = findDisconnectedCells(bossCells);
    expect(detached).toEqual([]);
    expect(connected).toHaveLength(bossCells.length);

    const stats = calculateShipStats(bossCells);
    expect(stats.powerBalance).toBeGreaterThanOrEqual(0);
    expect(stats.maxShield).toBeGreaterThanOrEqual(200);
    expect(stats.droneCapacity).toBeGreaterThanOrEqual(4);
    expect(stats.ramProwCount).toBeGreaterThanOrEqual(3);
    expect(stats.repairPerTick).toBeGreaterThan(0);

    // Flank strike at (0, 1) detaches the entire 6-cell rear reactor/thruster cluster
    const rearSever = applyDamageToCell(bossCells, 0, 1, 999);
    expect(rearSever.coreDestroyed).toBe(false);
    expect(rearSever.detachedCells).toHaveLength(6);
  });

  it('refreshes mission boards with 3 contract types and enforces max 3 active missions', () => {
    const world = createInitialWorldState();
    const st0 = world.stations[0];
    expect(st0.missionBoard).toHaveLength(3);
    expect(st0.missionBoard!.map((m) => m.kind).sort()).toEqual([
      'bounty_hunt',
      'urgent_delivery',
      'warzone_clear',
    ]);

    let player = makePlayer();
    let station = st0;
    for (const offer of st0.missionBoard!) {
      const res = acceptMission(player, station, offer.id, 10);
      expect(res.success).toBe(true);
      player = res.playerState;
      station = res.stationState;
    }
    expect(player.activeMissions).toHaveLength(MAX_ACTIVE_MISSIONS);
    expect(station.missionBoard).toHaveLength(0);

    // 4th mission from another station is rejected
    const st1 = world.stations[1];
    const extra = acceptMission(player, st1, st1.missionBoard![0].id, 12);
    expect(extra.success).toBe(false);
    expect(extra.reason).toBe('mission_limit_reached');

    // Abandoning frees a slot
    const abandoned = abandonMission(player, player.activeMissions![0].id);
    expect(abandoned.removed).toBe(true);
    expect(abandoned.playerState.activeMissions).toHaveLength(2);

    // Refresh cycle generates new offers after MISSION_BOARD_REFRESH_SEC
    const refreshed = ensureStationMissionBoard(station, world.stations, world.sim.diplomacy, MISSION_BOARD_REFRESH_SEC + 5);
    expect(refreshed.missionBoard).toHaveLength(3);
  });

  it('completes bounty_hunt, urgent_delivery (including timeout), and warzone_clear reward loops', () => {
    const world = createInitialWorldState();
    const st0 = world.stations[0];
    const bountyOffer = st0.missionBoard!.find((m) => m.kind === 'bounty_hunt')!;
    const deliveryOffer = st0.missionBoard!.find((m) => m.kind === 'urgent_delivery')!;
    const warzoneOffer = st0.missionBoard!.find((m) => m.kind === 'warzone_clear')!;

    let player = makePlayer({
      cargo: { [deliveryOffer.commodityId!]: deliveryOffer.requiredQuantity! },
    });
    let station = st0;

    player = acceptMission(player, station, bountyOffer.id, 0).playerState;
    station = ensureStationMissionBoard(st0, world.stations);
    player = acceptMission(player, station, deliveryOffer.id, 0).playerState;
    station = ensureStationMissionBoard(st0, world.stations);
    player = acceptMission(player, station, warzoneOffer.id, 0).playerState;

    // 1) Bounty hunt kill + claim
    const afterBounty = recordMissionKill(player, {
      missionId: bountyOffer.id,
      x: bountyOffer.targetX,
      y: bountyOffer.targetY,
      victimFaction: 'pirate',
    });
    expect(afterBounty.newlyReady).toHaveLength(1);
    const bountyClaim = claimMissionReward(afterBounty.playerState, st0, bountyOffer.id, 30);
    expect(bountyClaim.success).toBe(true);
    expect(bountyClaim.playerState.credits).toBe(500 + bountyOffer.reward.credits);
    expect(bountyClaim.playerState.reputation[bountyOffer.factionId]).toBe(15);

    // 2) Warzone clear: far kill ignored, 3 in-zone kills ready, claim grants bonus module
    let wzPlayer = bountyClaim.playerState;
    wzPlayer = recordMissionKill(wzPlayer, { x: warzoneOffer.targetX + 5000, y: 0, victimFaction: 'pirate' }).playerState;
    expect(wzPlayer.activeMissions!.find((m) => m.id === warzoneOffer.id)!.progress).toBe(0);
    for (let i = 0; i < 3; i++) {
      wzPlayer = recordMissionKill(wzPlayer, {
        x: warzoneOffer.targetX + 100,
        y: warzoneOffer.targetY - 50,
        victimFaction: 'pirate',
      }).playerState;
    }
    const wzClaim = claimMissionReward(wzPlayer, st0, warzoneOffer.id, 60);
    expect(wzClaim.success).toBe(true);
    expect(wzClaim.playerState.moduleWarehouse[warzoneOffer.reward.bonusModuleId!]).toBe(1);

    // 3) Urgent delivery: wrong station blocked; right station within time succeeds; expired fails
    const destStation = world.stations.find((s) => s.id === deliveryOffer.targetStationId)!;
    const wrongClaim = claimMissionReward(wzClaim.playerState, st0, deliveryOffer.id, 80);
    expect(wrongClaim.success).toBe(false);
    expect(wrongClaim.reason).toBe('wrong_station');

    const okDelivery = claimMissionReward(wzClaim.playerState, destStation, deliveryOffer.id, 100);
    expect(okDelivery.success).toBe(true);
    expect(okDelivery.playerState.cargo[deliveryOffer.commodityId!]).toBeUndefined();
    expect(okDelivery.stationState.inventory[deliveryOffer.commodityId!]).toBe(
      destStation.inventory[deliveryOffer.commodityId!] + deliveryOffer.requiredQuantity!,
    );

    const expiredTick = tickActiveMissions(wzClaim.playerState, 200);
    expect(expiredTick.expired).toHaveLength(1);
    const lateClaim = claimMissionReward(expiredTick.playerState, destStation, deliveryOffer.id, 200);
    expect(lateClaim.success).toBe(false);
    expect(lateClaim.reason).toBe('expired');
  });

  it('maintains v1 save compatibility and propagates mission boards during world ticks', () => {
    let world = createInitialWorldState();
    world = tickWorld(world, 2);
    const st0 = world.stations[0];
    const accepted = acceptMission(makePlayer(), st0, st0.missionBoard![0].id, 2);
    world.stations[0] = accepted.stationState;

    const saved = {
      version: 1 as const,
      savedAt: Date.now(),
      playerState: { ...accepted.playerState, bossDefeated: true, completedMissionCount: 1 },
      shipPosition: { x: 0, y: 0 },
      stations: world.stations,
      worldSim: world.sim,
    };
    const loaded = deserializeGameState(serializeGameState(saved));
    expect(loaded).not.toBeNull();
    expect(loaded!.playerState.bossDefeated).toBe(true);
    expect(loaded!.playerState.activeMissions).toHaveLength(1);
    expect(loaded!.stations[0].missionBoard).toHaveLength(2);

    // Legacy v1 save without Phase 3-B fields still loads
    const legacy = deserializeGameState(
      serializeGameState({
        version: 1,
        savedAt: 1700000000000,
        playerState: makePlayer(),
        shipPosition: { x: 0, y: 0 },
        stations: createInitialStations(),
      }),
    );
    expect(legacy).not.toBeNull();
    expect(legacy!.playerState.activeMissions).toBeUndefined();
  });

  it('triggers boss phases at 60% and 30% health (via core HP or cell loss) without retriggering', () => {
    const triggered = new Set<number>();
    expect(evaluateBossPhaseTrigger(380, 420, 28, 29, triggered).triggered).toBe(false);

    const p0 = evaluateBossPhaseTrigger(240, 420, 29, 29, triggered);
    expect(p0.triggered).toBe(true);
    expect(p0.phaseIndex).toBe(0);
    expect(p0.overloadShield).toBeGreaterThan(0);
    expect(p0.escortBlueprints).toHaveLength(2);
    triggered.add(0);

    // Phase 0 does not retrigger
    expect(evaluateBossPhaseTrigger(210, 420, 25, 29, triggered).triggered).toBe(false);

    // Phase 1 can trigger from remaining cell loss even if core HP is high
    const p1 = evaluateBossPhaseTrigger(400, 420, 8, 29, triggered);
    expect(p1.triggered).toBe(true);
    expect(p1.phaseIndex).toBe(1);
    expect(p1.escortBlueprints).toHaveLength(2);
    triggered.add(1);

    expect(evaluateBossPhaseTrigger(50, 420, 3, 29, triggered).triggered).toBe(false);
  });
});
