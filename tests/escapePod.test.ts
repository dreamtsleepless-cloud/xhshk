import { describe, expect, it } from 'vitest';
import { createInitialStations } from '../src/core/economy';
import {
  ESCAPE_FALLBACK_CREDIT_RATIO,
  ESCAPE_INSURANCE_FEE_BY_TIER,
  calculateEscapeQuote,
  executeEmergencyEscape,
} from '../src/core/escapePod';
import { createInitialPlayerBase } from '../src/core/playerBase';
import { createShipFromBlueprint, getCellMaxHp } from '../src/core/shipGrid';
import type { PlayerState } from '../src/core/types';

function makePlayer(overrides: Partial<PlayerState> = {}): PlayerState {
  return {
    credits: 3000,
    shipCells: createShipFromBlueprint('player_starter'),
    cargo: { scrap_metal: 5, pulse_chip: 2 },
    moduleWarehouse: { weapon_railgun: 1, shield_gen: 1 },
    reputation: { free_miners: 20, star_guild: 10, red_star_mercs: -10 },
    hullTier: 2,
    stargateKeys: 2,
    completedMissionCount: 3,
    ...overrides,
  };
}

describe('escapePod (wreck insurance recovery)', () => {
  it('scales insurance fee by hull tier and applies 25% fallback when credits are insufficient', () => {
    const stations = createInitialStations();
    const richT1 = makePlayer({ credits: 5000, hullTier: 1 });
    const richT4 = makePlayer({ credits: 5000, hullTier: 4 });
    expect(calculateEscapeQuote(richT1, stations, 0, 0).actualFee).toBe(ESCAPE_INSURANCE_FEE_BY_TIER[1]);
    expect(calculateEscapeQuote(richT4, stations, 0, 0).actualFee).toBe(ESCAPE_INSURANCE_FEE_BY_TIER[4]);
    expect(calculateEscapeQuote(richT4, stations, 0, 0).actualFee).toBeGreaterThan(
      calculateEscapeQuote(richT1, stations, 0, 0).actualFee,
    );

    const brokeT4 = makePlayer({ credits: 400, hullTier: 4 });
    const q = calculateEscapeQuote(brokeT4, stations, 0, 0);
    expect(q.isPartialFee).toBe(true);
    expect(q.actualFee).toBe(Math.round(400 * ESCAPE_FALLBACK_CREDIT_RATIO));
    expect(q.cargoUnitsLost).toBe(7);
  });

  it('clears cargo, retains warehouse/keys/credits, restores damaged ship, and routes to nearest friendly station or claimed base', () => {
    const stations = createInitialStations();
    const preCrash = createShipFromBlueprint('player_starter');
    preCrash[0].hp = 1; // destroyed core before crash

    const player = makePlayer({
      credits: 2000,
      hullTier: 2,
      reputation: { free_miners: -100, star_guild: 25, red_star_mercs: 0 },
      playerDiplomacy: { free_miners: { status: 'war' } },
    });

    const minersCap = stations.find((s) => s.id === 'station_miners_outpost')!;
    const res = executeEmergencyEscape(player, preCrash, stations, minersCap.x + 20, minersCap.y + 20);

    // Must avoid hostile/war free_miners station
    expect(res.destination.id).not.toBe(minersCap.id);
    expect(res.playerState.credits).toBe(2000 - ESCAPE_INSURANCE_FEE_BY_TIER[2]);
    expect(res.playerState.cargo).toEqual({});
    expect(res.playerState.moduleWarehouse).toEqual({ weapon_railgun: 1, shield_gen: 1 });
    expect(res.playerState.stargateKeys).toBe(2);
    expect(res.playerState.completedMissionCount).toBe(3);
    expect(res.playerState.shipCells[0].hp).toBe(Math.round(getCellMaxHp(preCrash[0], 2) * 0.3));

    // When player base is claimed and closest, route directly to player base
    const claimedBase = { ...createInitialPlayerBase(), claimed: true, garrisonCleared: true, name: '星海私人母港' };
    const baseRes = executeEmergencyEscape(player, preCrash, stations, claimedBase.x + 50, claimedBase.y + 50, claimedBase);
    expect(baseRes.destination.dockKind).toBe('player_base');
    expect(baseRes.destination.id).toBe(claimedBase.id);
    expect(baseRes.spawnPosition.x).toBe(claimedBase.x);
  });
});
