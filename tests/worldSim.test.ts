import { describe, expect, it } from 'vitest';
import { getCommodityPrice } from '../src/core/economy';
import {
  MAX_CONVOYS,
  createInitialWorldState,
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
});
