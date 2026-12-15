import { describe, expect, it } from 'vitest';
import { applyPlayerDiplomacyImpact } from '../src/core/diplomacy';
import { getCommodityPrice } from '../src/core/economy';
import { MAX_CONVOYS, MAX_INVASIONS, createInitialWorldState, tickWorld } from '../src/core/worldSim';

describe('diplomacy and station capture', () => {
  it('simulates 500 ticks where war erupts, starved station is captured, and truce restores peace', () => {
    let world = createInitialWorldState();
    let warDeclaredCount = 0;
    let captureCount = 0;
    let truceCount = 0;
    let sawWar = false;
    let sawPeaceAfterWar = false;
    let capturedStationId: string | null = null;
    let preCaptureScrapPrice = 0;
    let postCaptureScrapPrice = 0;
    let postCaptureMedkitPrice = 0;

    for (let i = 0; i < 500; i++) {
      const prevFort = world.stations.find((s) => s.id === 'station_red_star_fort')!;
      const prevScrapPrice = getCommodityPrice(prevFort, 'scrap_metal').unitPrice;
      world = tickWorld(world, 2);

      const convoys = world.sim.fleets.filter((f) => f.role === 'convoy');
      const invasions = world.sim.fleets.filter((f) => f.role === 'invasion');
      expect(convoys.length).toBeLessThanOrEqual(MAX_CONVOYS);
      expect(invasions.length).toBeLessThanOrEqual(MAX_INVASIONS);

      for (const ev of world.events ?? []) {
        if (ev.type === 'war_declared') warDeclaredCount += 1;
        if (ev.type === 'station_captured') {
          captureCount += 1;
          capturedStationId = ev.stationId;
          const capturedSt = world.stations.find((s) => s.id === ev.stationId)!;
          expect(capturedSt.factionId).toBe(ev.newFactionId);
          expect(capturedSt.factionId).not.toBe(ev.oldFactionId);
          preCaptureScrapPrice = prevScrapPrice;
          postCaptureScrapPrice = getCommodityPrice(capturedSt, 'scrap_metal').unitPrice;
          postCaptureMedkitPrice = getCommodityPrice(capturedSt, 'medkit').unitPrice;
        }
        if (ev.type === 'truce_signed') truceCount += 1;
      }

      const matrix = world.sim.diplomacyMatrix!;
      const anyWar = Object.values(matrix).some((row) => Object.values(row).some((c) => c.status === 'war'));
      if (anyWar) sawWar = true;
      if (sawWar && !anyWar) sawPeaceAfterWar = true;

      for (const st of world.stations) {
        for (const qty of Object.values(st.inventory)) {
          expect(Number.isFinite(qty)).toBe(true);
          expect(qty).toBeGreaterThanOrEqual(0);
        }
      }
    }

    expect(warDeclaredCount).toBeGreaterThan(0);
    expect(captureCount).toBeGreaterThan(0);
    expect(truceCount).toBeGreaterThan(0);
    expect(sawPeaceAfterWar).toBe(true);
    expect(capturedStationId).not.toBeNull();
    expect(postCaptureScrapPrice).toBeGreaterThan(preCaptureScrapPrice);
    expect(postCaptureMedkitPrice).toBeGreaterThan(80);
  });

  it('updates player reputation and faction diplomacy on convoy attacks and defense assistance', () => {
    let world = createInitialWorldState();
    let rep: Record<string, number> = { free_miners: 0, star_guild: 0, red_star_mercs: 0 };

    // 多次攻击红星佣兵团商队，引发声望下跌并与敌对邻居爆发战争
    let warEventCount = 0;
    for (let i = 0; i < 3; i++) {
      const res = applyPlayerDiplomacyImpact(world, rep, { kind: 'destroy_convoy', factionId: 'red_star_mercs' });
      world = res.world;
      rep = res.reputation;
      warEventCount += res.events.filter((e) => e.type === 'war_declared').length;
    }

    expect(rep.red_star_mercs).toBe(-54);
    expect(rep.star_guild).toBeGreaterThan(0);
    expect(warEventCount).toBeGreaterThan(0);
    expect(world.sim.diplomacy.red_star_mercs.star_guild).toBe('war');

    // 协助自由矿工联盟清剿海盗，提升好感度
    const assist = applyPlayerDiplomacyImpact(world, rep, { kind: 'assist_defense', factionId: 'free_miners' });
    expect(assist.reputation.free_miners).toBe(rep.free_miners + 10);
  });
});
