import standardBlueprintsData from '../data/standardBlueprints.json';
import type { BlueprintCell, HullTier, PlayerState, SavedBlueprint, StationRole } from './types';

export interface StandardBlueprintDef {
  id: string;
  name: string;
  roleTag: string;
  description: string;
  requiredTier: HullTier;
  cost: number;
  factionIds: readonly string[];
  cells: readonly BlueprintCell[];
}

const CATALOG: readonly StandardBlueprintDef[] = standardBlueprintsData as StandardBlueprintDef[];

function clonePlayer(p: PlayerState): PlayerState {
  return {
    ...p,
    shipCells: p.shipCells.map((c) => ({ ...c })),
    cargo: { ...p.cargo },
    moduleWarehouse: { ...p.moduleWarehouse },
    reputation: { ...p.reputation },
    ...(p.wingmen ? { wingmen: p.wingmen.map((w) => ({ ...w, shipCells: w.shipCells.map((c) => ({ ...c })) })) } : {}),
    ...(p.activeMissions ? { activeMissions: p.activeMissions.map((m) => ({ ...m, reward: { ...m.reward } })) } : {}),
    ...(p.tradeCharterStationIds ? { tradeCharterStationIds: [...p.tradeCharterStationIds] } : {}),
    ...(p.achievedAmbitions ? { achievedAmbitions: [...p.achievedAmbitions] } : {}),
    ...(p.savedBlueprints
      ? { savedBlueprints: p.savedBlueprints.map((bp) => ({ ...bp, cells: bp.cells.map((c) => ({ ...c })) })) }
      : {}),
    ...(p.playerDiplomacy
      ? { playerDiplomacy: Object.fromEntries(Object.entries(p.playerDiplomacy).map(([k, v]) => [k, { ...v }])) }
      : {}),
    ...(p.activeEventModifiers
      ? { activeEventModifiers: p.activeEventModifiers.map((m) => ({ ...m })) }
      : {}),
  };
}

export function getStandardBlueprints(): readonly StandardBlueprintDef[] {
  return CATALOG;
}

export function getStandardBlueprintById(id: string): StandardBlueprintDef | undefined {
  return CATALOG.find((bp) => bp.id === id);
}

export function getStandardBlueprintsForStation(
  factionId: string,
  stationType?: StationRole,
): readonly StandardBlueprintDef[] {
  if (factionId === 'black_market') return CATALOG;
  const maxTier: HullTier = stationType === 'industry' ? 2 : stationType === 'outpost' ? 3 : 4;
  return CATALOG.filter((bp) => bp.requiredTier <= maxTier && bp.factionIds.includes(factionId));
}

export function hasUnlockedStandardBlueprint(player: Pick<PlayerState, 'savedBlueprints'>, blueprintId: string): boolean {
  const def = getStandardBlueprintById(blueprintId);
  return Boolean(player.savedBlueprints?.some((b) => b.id === blueprintId || (def && b.name === def.name)));
}

export function buyStandardBlueprint(
  player: PlayerState,
  blueprintId: string,
  options?: { discountMultiplier?: number; now?: number },
): {
  success: boolean;
  reason?: 'unknown_blueprint' | 'already_owned' | 'insufficient_credits';
  cost: number;
  blueprint?: SavedBlueprint;
  playerState: PlayerState;
} {
  const def = getStandardBlueprintById(blueprintId);
  if (!def) {
    return { success: false, reason: 'unknown_blueprint', cost: 0, playerState: clonePlayer(player) };
  }
  if (hasUnlockedStandardBlueprint(player, blueprintId)) {
    return { success: false, reason: 'already_owned', cost: 0, playerState: clonePlayer(player) };
  }
  const effectiveCost = Math.max(1, Math.round(def.cost * (options?.discountMultiplier ?? 1)));
  if (player.credits < effectiveCost) {
    return { success: false, reason: 'insufficient_credits', cost: effectiveCost, playerState: clonePlayer(player) };
  }

  const created: SavedBlueprint = {
    id: def.id,
    name: def.name,
    cells: def.cells.map((c) => ({ ...c })),
    createdAt: options?.now ?? Date.now(),
  };
  const next = clonePlayer(player);
  next.credits -= effectiveCost;
  next.savedBlueprints = [...(next.savedBlueprints ?? []), created];
  return { success: true, cost: effectiveCost, blueprint: created, playerState: next };
}
