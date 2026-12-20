import { resolvePlayerFactionStanding } from './diplomacy';
import { PLAYER_BASE_FACTION_ID } from './playerBase';
import { createShipFromBlueprint, getCellMaxHp, getModuleDef } from './shipGrid';
import type { HullTier, PlacedModule, PlayerBaseState, PlayerState, StationState } from './types';
import { resolvePlayerHullTier } from './workshop';

export const ESCAPE_INSURANCE_FEE_BY_TIER: Readonly<Record<HullTier, number>> = {
  1: 180,
  2: 450,
  3: 1050,
  4: 2200,
};

export const ESCAPE_FALLBACK_CREDIT_RATIO = 0.25;

export interface EscapeDestination {
  id: string;
  name: string;
  x: number;
  y: number;
  dockKind: 'station' | 'player_base';
  station?: StationState;
}

export interface EscapeQuote {
  hullTier: HullTier;
  nominalFee: number;
  actualFee: number;
  isPartialFee: boolean;
  cargoUnitsLost: number;
  destination: EscapeDestination;
}

export interface EscapeExecutionResult {
  playerState: PlayerState;
  spawnPosition: { x: number; y: number };
  destination: EscapeDestination;
  quote: EscapeQuote;
}

function clonePlayerForEscape(p: PlayerState): PlayerState {
  return {
    ...p,
    shipCells: p.shipCells.map((c) => ({ ...c })),
    cargo: {},
    moduleWarehouse: { ...p.moduleWarehouse },
    reputation: { ...p.reputation },
    ...(p.wingmen
      ? { wingmen: p.wingmen.map((w) => ({ ...w, shipCells: w.shipCells.map((c) => ({ ...c })) })) }
      : {}),
    ...(p.activeMissions
      ? { activeMissions: p.activeMissions.map((m) => ({ ...m, reward: { ...m.reward } })) }
      : {}),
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

function resolveEscapeDestination(
  player: PlayerState,
  stations: readonly StationState[],
  playerX: number,
  playerY: number,
  playerBase?: PlayerBaseState | null,
): EscapeDestination {
  const friendlyCandidates: EscapeDestination[] = [];
  if (playerBase?.claimed) {
    friendlyCandidates.push({
      id: playerBase.id,
      name: playerBase.name,
      x: playerBase.x,
      y: playerBase.y,
      dockKind: 'player_base',
    });
  }
  for (const st of stations) {
    const standing = resolvePlayerFactionStanding(st.factionId, player.reputation, player.playerDiplomacy);
    if (st.factionId === PLAYER_BASE_FACTION_ID || (standing !== 'war' && standing !== 'hostile')) {
      friendlyCandidates.push({
        id: st.id,
        name: st.name,
        x: st.x,
        y: st.y,
        dockKind: 'station',
        station: st,
      });
    }
  }

  const pickNearest = (list: readonly EscapeDestination[]): EscapeDestination | undefined => {
    let best: EscapeDestination | undefined;
    let bestDist = Number.POSITIVE_INFINITY;
    for (const dest of list) {
      const d = Math.hypot(dest.x - playerX, dest.y - playerY);
      if (d < bestDist) {
        bestDist = d;
        best = dest;
      }
    }
    return best;
  };

  const nearestFriendly = pickNearest(friendlyCandidates);
  if (nearestFriendly) return nearestFriendly;

  const fallbackStations: EscapeDestination[] = stations.map((st) => ({
    id: st.id,
    name: st.name,
    x: st.x,
    y: st.y,
    dockKind: 'station',
    station: st,
  }));
  return (
    pickNearest(fallbackStations) ?? {
      id: 'emergency_beacon',
      name: '星海救援信标',
      x: 0,
      y: 0,
      dockKind: 'station',
    }
  );
}

export function calculateEscapeQuote(
  player: PlayerState,
  stations: readonly StationState[],
  playerX: number,
  playerY: number,
  playerBase?: PlayerBaseState | null,
  shipCellsOverride?: readonly PlacedModule[],
): EscapeQuote {
  const hullTier = resolvePlayerHullTier({
    hullTier: player.hullTier,
    shipCells: shipCellsOverride ? [...shipCellsOverride] : player.shipCells,
    wingmen: player.wingmen,
  });
  const nominalFee = ESCAPE_INSURANCE_FEE_BY_TIER[hullTier];
  const credits = Math.max(0, Math.round(player.credits));
  const isPartialFee = credits < nominalFee;
  const actualFee = isPartialFee
    ? Math.min(credits, Math.round(credits * ESCAPE_FALLBACK_CREDIT_RATIO))
    : nominalFee;
  const cargoUnitsLost = Object.values(player.cargo).reduce((sum, n) => sum + (n > 0 ? Math.floor(n) : 0), 0);
  const destination = resolveEscapeDestination(player, stations, playerX, playerY, playerBase);

  return {
    hullTier,
    nominalFee,
    actualFee,
    isPartialFee,
    cargoUnitsLost,
    destination,
  };
}

export function executeEmergencyEscape(
  player: PlayerState,
  preCrashShipCells: readonly PlacedModule[],
  stations: readonly StationState[],
  playerX: number,
  playerY: number,
  playerBase?: PlayerBaseState | null,
): EscapeExecutionResult {
  const baseCells =
    preCrashShipCells.length > 0 && preCrashShipCells.some((c) => c.gx === 0 && c.gy === 0)
      ? preCrashShipCells
      : createShipFromBlueprint('player_starter');

  const quote = calculateEscapeQuote(player, stations, playerX, playerY, playerBase, baseCells);
  const nextPlayer = clonePlayerForEscape(player);
  nextPlayer.credits = Math.max(0, Math.round(nextPlayer.credits - quote.actualFee));
  nextPlayer.cargo = {};
  nextPlayer.hullTier = quote.hullTier;

  nextPlayer.shipCells = baseCells.map((cell) => {
    const def = getModuleDef(cell.moduleId);
    const maxHp = getCellMaxHp(cell, quote.hullTier);
    if (cell.gx === 0 && cell.gy === 0) {
      return { ...cell, hp: Math.max(25, Math.round(maxHp * 0.3)) };
    }
    const capped = Math.round((def?.maxHp ?? maxHp) * 0.45);
    const prevHp = cell.hp > 0 ? cell.hp : capped;
    return { ...cell, hp: Math.max(10, Math.min(prevHp, capped)) };
  });

  return {
    playerState: nextPlayer,
    spawnPosition: { x: quote.destination.x, y: quote.destination.y + 95 },
    destination: quote.destination,
    quote,
  };
}
