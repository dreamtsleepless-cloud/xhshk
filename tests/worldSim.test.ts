import { describe, expect, it } from 'vitest';
import { setSymmetricRelation } from '../src/core/diplomacy';
import { getCommodityPrice } from '../src/core/economy';
import {
  MAX_CONVOYS,
  applyFactionSiegeHit,
  computeSectorUnrest,
  createInitialWorldState,
  recordNpcFleetLoss,
  removeFleetFromWorld,
  tickWorld,
} from '../src/core/worldSim';

describe('worldSim', () => {
  it('simulates 300 consecutive ticks without convoy overflow, negative stock, or NaN', () => {
    let world = createInitialWorldState();
    let maxObservedConvoys = 0;
    let dispatchedCount = 0;
    let arrivedCount = 0;

    for (let i = 0; i < 300; i++) {
      world = tickWorld(world, 2);
      const convoys = world.sim.fleets.filter((f) => f.role === 'convoy');
      maxObservedConvoys = Math.max(maxObservedConvoys, convoys.length);
      expect(convoys.length).toBeLessThanOrEqual(MAX_CONVOYS);

      for (const ev of world.events ?? []) {
        if (ev.type === 'convoy_dispatched') dispatchedCount += 1;
        if (ev.type === 'convoy_arrived') arrivedCount += 1;
      }

      for (const station of world.stations) {
        expect(Number.isFinite(station.supplyRatio)).toBe(true);
        expect(station.supplyRatio!).toBeGreaterThanOrEqual(0);
        expect(station.supplyRatio!).toBeLessThanOrEqual(1);
        expect(Number.isFinite(station.garrisonStrength)).toBe(true);
        expect(station.garrisonStrength!).toBeGreaterThanOrEqual(0);
        expect(station.garrisonStrength!).toBeLessThanOrEqual(station.maxGarrison!);

        for (const qty of Object.values(station.inventory)) {
          expect(Number.isFinite(qty)).toBe(true);
          expect(Number.isInteger(qty)).toBe(true);
          expect(qty).toBeGreaterThanOrEqual(0);
        }
      }
    }

    expect(maxObservedConvoys).toBeGreaterThan(0);
    expect(maxObservedConvoys).toBeLessThanOrEqual(MAX_CONVOYS);
    expect(dispatchedCount).toBeGreaterThan(0);
    expect(arrivedCount).toBeGreaterThan(0);
  });

  it('causes higher target station prices when a dispatched convoy is raided', () => {
    const initial = createInitialWorldState();
    const afterDispatch = tickWorld(initial, 1);
    const dispatchEvent = afterDispatch.events?.find((e) => e.type === 'convoy_dispatched');
    expect(dispatchEvent).toBeDefined();

    const convoy = afterDispatch.sim.fleets.find((f) => f.role === 'convoy')!;
    const commodityId = Object.keys(convoy.cargo)[0];
    expect(convoy.cargo[commodityId]).toBeGreaterThan(0);

    let deliveredBranch = afterDispatch;
    let raidedBranch = removeFleetFromWorld(afterDispatch, convoy.id);

    for (let i = 0; i < 40; i++) {
      deliveredBranch = tickWorld(deliveredBranch, 1.5);
      raidedBranch = tickWorld(raidedBranch, 1.5);
    }

    const deliveredTarget = deliveredBranch.stations.find((s) => s.id === convoy.targetStationId)!;
    const raidedTarget = raidedBranch.stations.find((s) => s.id === convoy.targetStationId)!;

    expect(raidedTarget.inventory[commodityId]).toBeLessThan(deliveredTarget.inventory[commodityId]);
    expect(getCommodityPrice(raidedTarget, commodityId).unitPrice).toBeGreaterThan(
      getCommodityPrice(deliveredTarget, commodityId).unitPrice,
    );
  });

  it('does not dispatch convoys between factions at war', () => {
    const world = createInitialWorldState();
    for (const a of Object.keys(world.sim.diplomacy)) {
      for (const b of Object.keys(world.sim.diplomacy[a])) {
        if (a !== b) world.sim.diplomacy[a][b] = 'war';
      }
    }

    let next = world;
    for (let i = 0; i < 20; i++) {
      next = tickWorld(next, 2);
      const stationMap = new Map(next.stations.map((s) => [s.id, s]));
      const crossFactionConvoys = next.sim.fleets.filter((f) => {
        if (f.role !== 'convoy') return false;
        const origin = stationMap.get(f.originStationId);
        const target = stationMap.get(f.targetStationId);
        return origin && target && origin.factionId !== target.factionId;
      });
      expect(crossFactionConvoys).toHaveLength(0);
    }
  });

  it('applies visible faction siege damage and captures station when garrison falls to zero', () => {
    let world = createInitialWorldState();
    const targetStation = world.stations.find((s) => s.factionId === 'star_guild')!;
    const attacker = 'red_star_mercs';

    // 非交战状态下不生效
    const noWar = applyFactionSiegeHit(world, targetStation.id, attacker, 50);
    expect(noWar.captured).toBe(false);
    expect(noWar.world.stations.find((s) => s.id === targetStation.id)!.garrisonStrength).toBe(targetStation.garrisonStrength);

    // 设为交战状态后逐次炮击直到攻占
    setSymmetricRelation(world.sim.diplomacyMatrix!, attacker, 'star_guild', -85, 'war', 0);
    world.sim.diplomacy[attacker].star_guild = 'war';
    world.sim.diplomacy.star_guild[attacker] = 'war';

    const hit1 = applyFactionSiegeHit(world, targetStation.id, attacker, 30);
    expect(hit1.captured).toBe(false);
    const after1 = hit1.world.stations.find((s) => s.id === targetStation.id)!;
    expect(after1.garrisonStrength!).toBeCloseTo((targetStation.garrisonStrength ?? 100) - 30, 1);

    const hit2 = applyFactionSiegeHit(hit1.world, targetStation.id, attacker, 500);
    expect(hit2.captured).toBe(true);
    expect(hit2.events.some((e) => e.type === 'station_captured')).toBe(true);
    const captured = hit2.world.stations.find((s) => s.id === targetStation.id)!;
    expect(captured.factionId).toBe(attacker);
    expect(captured.garrisonStrength).toBe(Math.round((captured.maxGarrison ?? 100) * 0.35));
  });

  it('computes higher sector unrest and pirate spawn pressure during wars and supply shortages', () => {
    const world = createInitialWorldState();
    const healthyStations = world.stations.map((s) => ({
      ...s,
      supplyRatio: 0.9,
      garrisonStrength: s.maxGarrison ?? 100,
    }));
    const calm = computeSectorUnrest(healthyStations, world.sim.diplomacy);
    expect(calm.warPairs).toBe(0);
    expect(calm.starvedStations).toBe(0);
    expect(calm.pirateSpawnMultiplier).toBe(1);
    expect(calm.bonusMaxPirates).toBe(0);

    world.sim.diplomacy.star_guild.red_star_mercs = 'war';
    world.sim.diplomacy.red_star_mercs.star_guild = 'war';
    const stressedStations = healthyStations.map((s, idx) => (idx < 2 ? { ...s, supplyRatio: 0.3 } : s));
    const chaotic = computeSectorUnrest(stressedStations, world.sim.diplomacy);
    expect(chaotic.warPairs).toBe(1);
    expect(chaotic.starvedStations).toBe(2);
    expect(chaotic.pirateSpawnMultiplier).toBeGreaterThan(calm.pirateSpawnMultiplier);
    expect(chaotic.bonusMaxPirates).toBeGreaterThan(0);
  });

  it('records NPC fleet losses to degrade relations and escalate to war', () => {
    let world = createInitialWorldState();
    const beforeRel = world.sim.diplomacyMatrix!.free_miners.red_star_mercs.relation;
    const res1 = recordNpcFleetLoss(world, 'free_miners', 'red_star_mercs');
    expect(res1.world.sim.diplomacyMatrix!.free_miners.red_star_mercs.relation).toBe(beforeRel - 6);

    world = res1.world;
    setSymmetricRelation(world.sim.diplomacyMatrix!, 'free_miners', 'red_star_mercs', -58, 'hostile', 0);
    const res2 = recordNpcFleetLoss(world, 'free_miners', 'red_star_mercs');
    expect(res2.world.sim.diplomacy.free_miners.red_star_mercs).toBe('war');
    expect(res2.events.some((e) => e.type === 'war_declared')).toBe(true);
  });
});
