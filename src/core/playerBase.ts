import { getCommodityCatalog, getCommodityDef, getUsedCargoVolume } from './economy';
import { getModuleDef } from './shipGrid';
import type { PlayerBaseConvoyState, PlayerBaseState, PlayerState, StationState } from './types';

export const PLAYER_BASE_ID = 'player_outpost_alpha';
export const PLAYER_BASE_FACTION_ID = 'player_base';
export const PLAYER_BASE_COLOR = '#14b8a6';
export const PLAYER_BASE_COORDS = { x: 1100, y: -2350 } as const;
export const BASE_CLAIM_COST = 3500;
export const BASE_MAX_LEVEL = 3;
export const BASE_UPGRADE_COSTS: Readonly<Record<number, number>> = { 2: 2800, 3: 5200 };
export const BASE_CONVOY_COOLDOWN_BY_LEVEL: Readonly<Record<number, number>> = { 1: 30, 2: 22, 3: 15 };
export const BASE_CONVOY_PAYOUT_BY_LEVEL: Readonly<Record<number, number>> = { 1: 480, 2: 860, 3: 1380 };
export const BASE_CONVOY_SPEED = 135;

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

export function clonePlayerBase(base: PlayerBaseState): PlayerBaseState {
  return {
    ...base,
    storedCargo: { ...base.storedCargo },
    storedModules: { ...base.storedModules },
    activeConvoy: base.activeConvoy ? { ...base.activeConvoy } : null,
  };
}

export function createInitialPlayerBase(): PlayerBaseState {
  return {
    id: PLAYER_BASE_ID,
    x: PLAYER_BASE_COORDS.x,
    y: PLAYER_BASE_COORDS.y,
    claimed: false,
    garrisonCleared: false,
    name: '废弃前哨站',
    level: 1,
    autoConvoyEnabled: false,
    convoyCooldownSec: 0,
    activeConvoy: null,
    storedCargo: {},
    storedModules: {},
    totalDividendEarned: 0,
  };
}

export function normalizePlayerBase(saved?: PlayerBaseState): PlayerBaseState {
  return saved ? clonePlayerBase(saved) : createInitialPlayerBase();
}

export function claimPlayerBase(
  player: PlayerState,
  base: PlayerBaseState,
  customName?: string,
): { success: boolean; reason?: 'already_claimed' | 'garrison_active' | 'insufficient_credits'; playerState: PlayerState; baseState: PlayerBaseState } {
  if (base.claimed) return { success: false, reason: 'already_claimed', playerState: clonePlayer(player), baseState: clonePlayerBase(base) };
  if (!base.garrisonCleared) return { success: false, reason: 'garrison_active', playerState: clonePlayer(player), baseState: clonePlayerBase(base) };
  if (player.credits < BASE_CLAIM_COST) return { success: false, reason: 'insufficient_credits', playerState: clonePlayer(player), baseState: clonePlayerBase(base) };

  const nextPlayer = clonePlayer(player);
  nextPlayer.credits -= BASE_CLAIM_COST;
  const nextBase = clonePlayerBase(base);
  nextBase.claimed = true;
  nextBase.name = customName?.trim() || '星海私人母港';
  return { success: true, playerState: nextPlayer, baseState: nextBase };
}

export function renamePlayerBase(base: PlayerBaseState, nextName: string): PlayerBaseState {
  const next = clonePlayerBase(base);
  const trimmed = nextName.trim();
  if (trimmed.length > 0) next.name = trimmed.slice(0, 18);
  return next;
}

export function upgradePlayerBase(
  player: PlayerState,
  base: PlayerBaseState,
): { success: boolean; reason?: 'not_claimed' | 'max_level' | 'insufficient_credits'; cost: number; playerState: PlayerState; baseState: PlayerBaseState } {
  if (!base.claimed) return { success: false, reason: 'not_claimed', cost: 0, playerState: clonePlayer(player), baseState: clonePlayerBase(base) };
  if (base.level >= BASE_MAX_LEVEL) return { success: false, reason: 'max_level', cost: 0, playerState: clonePlayer(player), baseState: clonePlayerBase(base) };
  const cost = BASE_UPGRADE_COSTS[base.level + 1] ?? 5200;
  if (player.credits < cost) return { success: false, reason: 'insufficient_credits', cost, playerState: clonePlayer(player), baseState: clonePlayerBase(base) };

  const nextPlayer = clonePlayer(player);
  nextPlayer.credits -= cost;
  const nextBase = clonePlayerBase(base);
  nextBase.level += 1;
  return { success: true, cost, playerState: nextPlayer, baseState: nextBase };
}

export function toggleBaseAutoConvoy(base: PlayerBaseState, enabled?: boolean): PlayerBaseState {
  const next = clonePlayerBase(base);
  next.autoConvoyEnabled = enabled !== undefined ? enabled : !next.autoConvoyEnabled;
  return next;
}

export function depositCargoToBase(
  player: PlayerState,
  base: PlayerBaseState,
  commodityId: string,
  qty: number,
): { success: boolean; playerState: PlayerState; baseState: PlayerBaseState } {
  const held = player.cargo[commodityId] ?? 0;
  if (!Number.isInteger(qty) || qty <= 0 || held < qty) return { success: false, playerState: clonePlayer(player), baseState: clonePlayerBase(base) };
  const nextPlayer = clonePlayer(player);
  const nextBase = clonePlayerBase(base);
  if (held - qty > 0) nextPlayer.cargo[commodityId] = held - qty; else delete nextPlayer.cargo[commodityId];
  nextBase.storedCargo[commodityId] = (nextBase.storedCargo[commodityId] ?? 0) + qty;
  return { success: true, playerState: nextPlayer, baseState: nextBase };
}

export function withdrawCargoFromBase(
  player: PlayerState,
  base: PlayerBaseState,
  commodityId: string,
  qty: number,
  cargoCapacity: number,
): { success: boolean; reason?: 'insufficient_base_stock' | 'insufficient_cargo_space'; playerState: PlayerState; baseState: PlayerBaseState } {
  const stored = base.storedCargo[commodityId] ?? 0;
  if (!Number.isInteger(qty) || qty <= 0 || stored < qty) return { success: false, reason: 'insufficient_base_stock', playerState: clonePlayer(player), baseState: clonePlayerBase(base) };
  const unitVol = getCommodityDef(commodityId)?.volume ?? 1;
  if (getUsedCargoVolume(player.cargo, getCommodityCatalog()) + unitVol * qty > cargoCapacity) {
    return { success: false, reason: 'insufficient_cargo_space', playerState: clonePlayer(player), baseState: clonePlayerBase(base) };
  }
  const nextPlayer = clonePlayer(player);
  const nextBase = clonePlayerBase(base);
  if (stored - qty > 0) nextBase.storedCargo[commodityId] = stored - qty; else delete nextBase.storedCargo[commodityId];
  nextPlayer.cargo[commodityId] = (nextPlayer.cargo[commodityId] ?? 0) + qty;
  return { success: true, playerState: nextPlayer, baseState: nextBase };
}

export function depositModuleToBase(
  player: PlayerState,
  base: PlayerBaseState,
  moduleId: string,
  qty = 1,
): { success: boolean; playerState: PlayerState; baseState: PlayerBaseState } {
  const held = player.moduleWarehouse[moduleId] ?? 0;
  if (qty <= 0 || held < qty) return { success: false, playerState: clonePlayer(player), baseState: clonePlayerBase(base) };
  const nextPlayer = clonePlayer(player);
  const nextBase = clonePlayerBase(base);
  if (held - qty > 0) nextPlayer.moduleWarehouse[moduleId] = held - qty; else delete nextPlayer.moduleWarehouse[moduleId];
  nextBase.storedModules[moduleId] = (nextBase.storedModules[moduleId] ?? 0) + qty;
  return { success: true, playerState: nextPlayer, baseState: nextBase };
}

export function withdrawModuleFromBase(
  player: PlayerState,
  base: PlayerBaseState,
  moduleId: string,
  qty = 1,
): { success: boolean; playerState: PlayerState; baseState: PlayerBaseState } {
  const stored = base.storedModules[moduleId] ?? 0;
  if (qty <= 0 || stored < qty) return { success: false, playerState: clonePlayer(player), baseState: clonePlayerBase(base) };
  const nextPlayer = clonePlayer(player);
  const nextBase = clonePlayerBase(base);
  if (stored - qty > 0) nextBase.storedModules[moduleId] = stored - qty; else delete nextBase.storedModules[moduleId];
  nextPlayer.moduleWarehouse[moduleId] = (nextPlayer.moduleWarehouse[moduleId] ?? 0) + qty;
  return { success: true, playerState: nextPlayer, baseState: nextBase };
}

export function applyFreeBaseRepair(player: PlayerState, dtSec: number): { repaired: boolean; playerState: PlayerState } {
  if (dtSec <= 0) return { repaired: false, playerState: clonePlayer(player) };
  const heal = Math.max(1, Math.round(18 * dtSec));
  let repaired = false;
  const repairCells = (cells: PlayerState['shipCells']) =>
    cells.map((cell) => {
      const maxHp = getModuleDef(cell.moduleId)?.maxHp;
      if (maxHp && cell.hp < maxHp) {
        repaired = true;
        return { ...cell, hp: Math.min(maxHp, cell.hp + heal) };
      }
      return { ...cell };
    });

  const next = clonePlayer(player);
  next.shipCells = repairCells(next.shipCells);
  if (next.wingmen) {
    next.wingmen = next.wingmen.map((w) => ({ ...w, shipCells: repairCells(w.shipCells) }));
  }
  return { repaired, playerState: next };
}

export type BaseTickEvent =
  | { type: 'convoy_dispatched'; targetStationName: string }
  | { type: 'convoy_distress'; targetStationName: string; x: number; y: number }
  | { type: 'convoy_lost'; targetStationName: string }
  | { type: 'dividend_paid'; credits: number; targetStationName: string };

export function resolveBaseConvoyRescue(base: PlayerBaseState): PlayerBaseState {
  const next = clonePlayerBase(base);
  if (next.activeConvoy) next.activeConvoy.distressActive = false;
  return next;
}

export function tickPlayerBase(
  base: PlayerBaseState,
  player: PlayerState,
  stations: readonly StationState[],
  dtSec: number,
  rng: () => number = Math.random,
): { base: PlayerBaseState; player: PlayerState; events: BaseTickEvent[] } {
  const nextBase = clonePlayerBase(base);
  const nextPlayer = clonePlayer(player);
  const events: BaseTickEvent[] = [];
  if (!nextBase.claimed || dtSec <= 0) return { base: nextBase, player: nextPlayer, events };

  if (nextBase.activeConvoy) {
    const c: PlayerBaseConvoyState = nextBase.activeConvoy;
    if (c.distressActive) {
      c.hpRatio = Math.max(0, c.hpRatio - 0.015 * dtSec);
      if (c.hpRatio <= 0) {
        events.push({ type: 'convoy_lost', targetStationName: c.targetStationName });
        nextBase.activeConvoy = null;
        nextBase.convoyCooldownSec = BASE_CONVOY_COOLDOWN_BY_LEVEL[nextBase.level] ?? 30;
        return { base: nextBase, player: nextPlayer, events };
      }
    } else {
      const targetSt = stations.find((s) => s.id === c.targetStationId);
      const destX = c.returning ? nextBase.x : (targetSt?.x ?? nextBase.x);
      const destY = c.returning ? nextBase.y : (targetSt?.y ?? nextBase.y);
      const dx = destX - c.x;
      const dy = destY - c.y;
      const dist = Math.hypot(dx, dy);
      const step = Math.min(dist, BASE_CONVOY_SPEED * dtSec);
      if (dist > 1e-4) {
        c.x += (dx / dist) * step;
        c.y += (dy / dist) * step;
      }
      if (Math.hypot(destX - c.x, destY - c.y) <= 95) {
        if (!c.returning) {
          c.returning = true;
        } else {
          nextPlayer.credits += c.payoutCredits;
          nextBase.totalDividendEarned += c.payoutCredits;
          events.push({ type: 'dividend_paid', credits: c.payoutCredits, targetStationName: c.targetStationName });
          nextBase.activeConvoy = null;
          nextBase.convoyCooldownSec = BASE_CONVOY_COOLDOWN_BY_LEVEL[nextBase.level] ?? 30;
          return { base: nextBase, player: nextPlayer, events };
        }
      } else if (dist > 550 && Math.hypot(c.x - nextBase.x, c.y - nextBase.y) > 950 && rng() < 0.015 * dtSec) {
        c.distressActive = true;
        events.push({ type: 'convoy_distress', targetStationName: c.targetStationName, x: c.x, y: c.y });
      }
    }
    return { base: nextBase, player: nextPlayer, events };
  }

  if (!nextBase.autoConvoyEnabled) return { base: nextBase, player: nextPlayer, events };
  nextBase.convoyCooldownSec = Math.max(0, nextBase.convoyCooldownSec - dtSec);
  if (nextBase.convoyCooldownSec <= 0 && stations.length > 0) {
    const friendly = stations.filter((s) => (nextPlayer.reputation[s.factionId] ?? 0) > -25);
    const pool = friendly.length > 0 ? friendly : stations;
    const chosen = pool[Math.floor(rng() * pool.length) % pool.length];
    nextBase.activeConvoy = {
      id: `base_convoy_${Date.now().toString(36)}`,
      targetStationId: chosen.id,
      targetStationName: chosen.name,
      x: nextBase.x,
      y: nextBase.y,
      returning: false,
      payoutCredits: BASE_CONVOY_PAYOUT_BY_LEVEL[nextBase.level] ?? 480,
      distressActive: false,
      hpRatio: 1,
    };
    events.push({ type: 'convoy_dispatched', targetStationName: chosen.name });
  }

  return { base: nextBase, player: nextPlayer, events };
}

export function createPlayerBaseSafeZoneProxy(base: PlayerBaseState): StationState | null {
  if (!base.claimed) return null;
  return {
    id: base.id,
    name: base.name,
    factionId: PLAYER_BASE_FACTION_ID,
    x: base.x,
    y: base.y,
    stationType: 'capital',
    inventory: {},
    targetInventory: {},
  };
}
