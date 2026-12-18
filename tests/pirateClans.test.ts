import { describe, expect, it } from 'vitest';
import { getCommodityDef } from '../src/core/economy';
import {
  getPirateClanById,
  getPirateClans,
  pickPirateEncounterForRing,
  resolveClanForBlueprint,
} from '../src/core/pirateClans';
import { createShipFromBlueprint, findDisconnectedCells, getModuleDef } from '../src/core/shipGrid';

describe('pirateClans', () => {
  it('loads 4 distinct pirate clans with valid connected blueprints, signature modules, and bonus commodities', () => {
    const clans = getPirateClans();
    expect(clans).toHaveLength(4);
    expect(new Set(clans.map((c) => c.tactic)).size).toBe(4);
    expect(new Set(clans.map((c) => c.tag)).size).toBe(4);

    for (const clan of clans) {
      expect(getPirateClanById(clan.id)?.name).toBe(clan.name);
      expect(clan.blueprints.length).toBeGreaterThan(0);
      for (const bpId of clan.blueprints) {
        const cells = createShipFromBlueprint(bpId);
        expect(cells.length).toBeGreaterThan(3);
        expect(cells.some((c) => c.gx === 0 && c.gy === 0)).toBe(true);
        expect(findDisconnectedCells(cells).detached).toHaveLength(0);
        expect(resolveClanForBlueprint(bpId).id).toBe(clan.id);
      }
      for (const modId of clan.signatureModules) {
        expect(getModuleDef(modId)).toBeDefined();
      }
      expect(getCommodityDef(clan.bonusCommodity)).toBeDefined();
    }
  });

  it('samples multiple clans across mid and outer risk rings', () => {
    let seed = 42;
    const rng = () => {
      seed = (seed * 1664525 + 1013904223) >>> 0;
      return seed / 4294967296;
    };

    const midClans = new Set<string>();
    const outerClans = new Set<string>();
    for (let i = 0; i < 40; i++) {
      const midPick = pickPirateEncounterForRing('mid', rng);
      const outerPick = pickPirateEncounterForRing('outer', rng);
      midClans.add(midPick.clan.id);
      outerClans.add(outerPick.clan.id);
      expect(midPick.clan.blueprints).toContain(midPick.blueprintId);
      expect(outerPick.clan.blueprints).toContain(outerPick.blueprintId);
    }

    expect(midClans.size).toBe(4);
    expect(outerClans.size).toBe(4);
  });
});
