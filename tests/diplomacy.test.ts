import { describe, expect, it } from 'vitest';
import { applyPlayerDiplomacyImpact, formatStandingName, getDiplomacyBadge, isHostilePair } from '../src/core/diplomacy';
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
      const prevScrapPrices = new Map(
        world.stations.map((s) => [s.id, getCommodityPrice(s, 'scrap_metal').unitPrice]),
      );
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
          preCaptureScrapPrice = prevScrapPrices.get(ev.stationId) ?? 0;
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

  it('evaluates isHostilePair accurately for neutral, friendly, pirate, and war pairs', () => {
    const world = createInitialWorldState();
    const diplomacy = world.sim.diplomacy;
    const neutralRep = { free_miners: 0, star_guild: 15, red_star_mercs: -10 };

    // 玩家/僚机 vs 中立或友好派系 -> 非敌对
    expect(isHostilePair('player', 'star_guild', diplomacy, { playerReputation: neutralRep })).toBe(false);
    expect(isHostilePair('wingman', 'free_miners', diplomacy, { playerReputation: neutralRep })).toBe(false);
    expect(isHostilePair('player', 'wingman', diplomacy, { playerReputation: neutralRep })).toBe(false);

    // 玩家 vs 已敌对派系（声望 <= -25）或已被主动攻击激怒 -> 敌对
    expect(isHostilePair('player', 'red_star_mercs', diplomacy, { playerReputation: { red_star_mercs: -25 } })).toBe(true);
    expect(isHostilePair('player', 'star_guild', diplomacy, { playerReputation: neutralRep, aggroPlayer: true })).toBe(true);

    // 海盗对所有阵营均敌对
    expect(isHostilePair('player', 'pirate', diplomacy)).toBe(true);
    expect(isHostilePair('wingman', 'pirate', diplomacy)).toBe(true);
    expect(isHostilePair('star_guild', 'pirate', diplomacy)).toBe(true);

    // 派系之间：星际商会与自由矿工中立，与红星佣兵团敌对
    expect(isHostilePair('star_guild', 'free_miners', diplomacy)).toBe(false);
    expect(isHostilePair('star_guild', 'red_star_mercs', diplomacy)).toBe(true);
    expect(isHostilePair('star_guild', 'star_guild', diplomacy)).toBe(false);
  });

  it('provides distinct diplomacy badge symbols and formatted names for all standings and pirates', () => {
    const war = getDiplomacyBadge('war');
    const hostile = getDiplomacyBadge('hostile');
    const neutral = getDiplomacyBadge('neutral');
    const allied = getDiplomacyBadge('allied');
    const pirate = getDiplomacyBadge('neutral', true);

    expect(war.symbol).toBe('⚔');
    expect(hostile.symbol).toBe('☠');
    expect(neutral.symbol).toBe('◈');
    expect(allied.symbol).toBe('★');
    expect(pirate.symbol).toBe('☠');
    expect(pirate.standing).toBe('war');
    expect(new Set([war.symbol, hostile.symbol, neutral.symbol, allied.symbol]).size).toBe(4);
    expect(formatStandingName('allied', '星际商会')).toBe('★ 星际商会');
    expect(formatStandingName('neutral', '狂鲨撞击艇', true)).toBe('☠ 狂鲨撞击艇');
  });
});
