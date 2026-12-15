import { describe, expect, it } from 'vitest';
import { createInitialStations } from '../src/core/economy';
import { applyDamageToCell, createShipFromBlueprint } from '../src/core/shipGrid';
import {
  MAX_WINGMEN,
  dismissWingman,
  ensureStationHirePool,
  hireWingman,
  repairWingman,
  settleWingmenPayroll,
} from '../src/core/tavern';
import type { PlayerState } from '../src/core/types';

function makePlayer(credits = 1000): PlayerState {
  return {
    credits,
    shipCells: createShipFromBlueprint('player_starter'),
    cargo: {},
    moduleWarehouse: {},
    reputation: { free_miners: 0, star_guild: 0, red_star_mercs: 0 },
  };
}

describe('tavern and wingmen', () => {
  it('hires wingmen from station hirePool, enforces cap/credits, and supports dismissal', () => {
    let station = ensureStationHirePool(createInitialStations()[0], 0);
    expect(station.hirePool?.length).toBe(3);

    let player = makePlayer(500);
    const first = station.hirePool![0];
    const hire1 = hireWingman(player, station, first.id);
    expect(hire1.success).toBe(true);
    expect(hire1.playerState.credits).toBe(500 - first.hireCost);
    expect(hire1.playerState.wingmen).toHaveLength(1);
    expect(hire1.stationState.hirePool).toHaveLength(2);

    // 资金不足拒绝雇佣最贵候选人
    const expensive = hire1.stationState.hirePool![1];
    const failCredits = hireWingman({ ...hire1.playerState, credits: 50 }, hire1.stationState, expensive.id);
    expect(failCredits.success).toBe(false);
    expect(failCredits.reason).toBe('insufficient_credits');

    // 编队上限 MAX_WINGMEN = 3
    player = makePlayer(5000);
    station = ensureStationHirePool(createInitialStations()[1], 0);
    for (const c of station.hirePool!) {
      const res = hireWingman(player, station, c.id);
      expect(res.success).toBe(true);
      player = res.playerState;
      station = res.stationState;
    }
    expect(player.wingmen).toHaveLength(MAX_WINGMEN);

    const otherStation = ensureStationHirePool(createInitialStations()[2], 0);
    const fullRes = hireWingman(player, otherStation, otherStation.hirePool![0].id);
    expect(fullRes.success).toBe(false);
    expect(fullRes.reason).toBe('roster_full');

    // 解雇 1 架僚机
    const dismissed = dismissWingman(player, player.wingmen![0].id);
    expect(dismissed.removed).toBe(true);
    expect(dismissed.playerState.wingmen).toHaveLength(MAX_WINGMEN - 1);
  });

  it('supports BFS module detachment and paid repair on wingman shipCells', () => {
    const station = ensureStationHirePool(createInitialStations()[0], 0);
    const frigateCand = station.hirePool!.find((c) => c.blueprintId === 'pirate_frigate')!;
    const hired = hireWingman(makePlayer(1000), station, frigateCand.id);
    expect(hired.success).toBe(true);

    const wm = hired.playerState.wingmen![0];
    // 摧毁 (0, 1) 船尾连接桥，导致尾部反应堆、推进器与货舱整段断体脱落
    const dmg = applyDamageToCell(wm.shipCells, 0, 1, 999);
    expect(dmg.coreDestroyed).toBe(false);
    expect(dmg.detachedCells.length).toBeGreaterThanOrEqual(3);

    // 轻伤剩余模块后可一键付费维修恢复满耐久
    const bruised = dmg.remainingCells.map((c) => ({ ...c, hp: Math.max(1, c.hp - 15) }));
    const playerWithDamagedWm: PlayerState = {
      ...hired.playerState,
      wingmen: [{ ...wm, shipCells: bruised }],
    };

    const repaired = repairWingman(playerWithDamagedWm, wm.id);
    expect(repaired.success).toBe(true);
    expect(repaired.repairCost).toBeGreaterThan(0);
    expect(repaired.playerState.credits).toBeLessThan(playerWithDamagedWm.credits);
    const afterCore = repaired.playerState.wingmen![0].shipCells.find((c) => c.gx === 0 && c.gy === 0)!;
    expect(afterCore.hp).toBe(100);
  });

  it('settles periodic upkeep and causes desertion after consecutive missed payments', () => {
    const station = ensureStationHirePool(createInitialStations()[0], 0);
    const cand = station.hirePool![0];
    const hired = hireWingman(makePlayer(cand.hireCost + cand.upkeepCost), station, cand.id);
    expect(hired.success).toBe(true);

    // 第 1 次结算：资金恰好够支付佣金
    const paid = settleWingmenPayroll(hired.playerState);
    expect(paid.totalPaid).toBe(cand.upkeepCost);
    expect(paid.playerState.credits).toBe(0);
    expect(paid.warned).toHaveLength(0);
    expect(paid.deserted).toHaveLength(0);

    // 第 2 次结算：欠薪发出警告、士气下降但未离队
    const missed1 = settleWingmenPayroll(paid.playerState);
    expect(missed1.totalPaid).toBe(0);
    expect(missed1.warned).toHaveLength(1);
    expect(missed1.deserted).toHaveLength(0);
    expect(missed1.playerState.wingmen![0].morale).toBe(55);

    // 第 3 次结算：连续欠薪士气崩盘脱离编队
    const missed2 = settleWingmenPayroll(missed1.playerState);
    expect(missed2.deserted).toHaveLength(1);
    expect(missed2.playerState.wingmen).toHaveLength(0);
  });
});
