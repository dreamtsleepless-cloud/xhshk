import pirateClansData from '../data/pirateClans.json';
import { getBlueprintCatalog } from './shipGrid';
import type { RiskRing } from './types';

export type PirateClanId = 'rust_raiders' | 'shark_rammers' | 'phantom_swarm' | 'crimson_snipers';
export type PirateTactic = 'raider' | 'rammer' | 'kiter' | 'sniper';

export interface PirateClanDef {
  id: PirateClanId;
  name: string;
  tag: string;
  description: string;
  tactic: PirateTactic;
  paletteId: string;
  rings: readonly RiskRing[];
  blueprints: readonly string[];
  signatureModules: readonly string[];
  bonusCommodity: string;
}

const CLANS: readonly PirateClanDef[] = pirateClansData as PirateClanDef[];

export function getPirateClans(): readonly PirateClanDef[] {
  return CLANS;
}

export function getPirateClanById(id: string): PirateClanDef | undefined {
  return CLANS.find((c) => c.id === id);
}

export function resolveClanForBlueprint(blueprintId: string): PirateClanDef {
  return CLANS.find((c) => c.blueprints.includes(blueprintId)) ?? CLANS[0];
}

export function pickPirateEncounterForRing(
  ring: RiskRing,
  rng: () => number = Math.random,
): { clan: PirateClanDef; blueprintId: string } {
  const candidates = CLANS.filter((c) => c.rings.includes(ring));
  const pool = candidates.length > 0 ? candidates : CLANS;
  const clan = pool[Math.floor(rng() * pool.length) % pool.length];
  const bpCatalog = new Map(getBlueprintCatalog().map((b) => [b.id, b]));

  const sortedBps = [...clan.blueprints].sort(
    (a, b) => (bpCatalog.get(a)?.tier ?? 1) - (bpCatalog.get(b)?.tier ?? 1),
  );
  if (sortedBps.length === 1) {
    return { clan, blueprintId: sortedBps[0] };
  }
  const pickIdx = ring === 'outer'
    ? Math.min(sortedBps.length - 1, Math.floor((0.35 + rng() * 0.65) * sortedBps.length))
    : Math.floor(rng() * sortedBps.length) % sortedBps.length;
  return { clan, blueprintId: sortedBps[pickIdx] };
}
