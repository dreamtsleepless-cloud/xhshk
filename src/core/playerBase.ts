import { getCommodityCatalog, getCommodityDef, getUsedCargoVolume } from './economy';
import { calculateShipStats, getCellMaxHp, getModuleDef } from './shipGrid';
import type { HangarShip, HullTier, PlayerBaseConvoyState, PlayerBaseState, PlayerState, StationState } from './types';

export const PLAYER_BASE_ID = 'player_outpost_alpha';
export const PLAYER_BASE_FACTION_ID = 'player_base';
export const PLAYER_BASE_COLOR = '#14b8a6';
export const PLAYER_BASE_COORDS = { x: 1100, y: -2350 } as const;
export const BASE_CLAIM_COST = 3500;
export const BASE_MAX_LEVEL = 3;
export const MAX_HANGAR_PARKED_SHIPS = 4;
export const NEW_SHIP_CHASSIS_COST = 400;
export const BASE_UPGRADE_COSTS: Readonly<Record<number, number>> = { 2: 3600, 3: 7200 };
export const BASE_CONVOY_COOLDOWN_BY_LEVEL: Readonly<Record<number, number>> = { 1: 55, 2: 45, 3: 36 };
export const BASE_CONVOY_PAYOUT_BY_LEVEL: Readonly<Record<number, number>> = { 1: 320, 2: 520, 3: 780 };
export const BASE_CONVOY_DISPATCH_UPKEEP_BY_LEVEL: Readonly<Record<number, number>> = { 1: 45, 2: 80, 3: 120 };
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
    ...(base.hangarShips
      ? {
          hangarShips: base.hangarShips.map((s) => ({
            ...s,
            cells: s.cells.map((c) => ({ ...c })),
          })),
        }
      : {}),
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
  const playerTier = player.hullTier ?? 1;
  const repairCells = (cells: PlayerState['shipCells'], tier?: HullTier) =>
    cells.map((cell) => {
      const def = getModuleDef(cell.moduleId);
      const maxHp = def ? getCellMaxHp(cell, tier) : undefined;
      if (maxHp && cell.hp < maxHp) {
        repaired = true;
        return { ...cell, hp: Math.min(maxHp, cell.hp + heal) };
      }
      return { ...cell };
    });

  const next = clonePlayer(player);
  next.shipCells = repairCells(next.shipCells, playerTier);
  if (next.wingmen) {
    next.wingmen = next.wingmen.map((w) => ({ ...w, shipCells: repairCells(w.shipCells, 1) }));
  }
  return { repaired, playerState: next };
}

export function repairHangarShips(
  base: PlayerBaseState,
  dtSec: number,
  hullTier?: HullTier,
): { repaired: boolean; baseState: PlayerBaseState } {
  if (dtSec <= 0 || !base.hangarShips || base.hangarShips.length === 0) {
    return { repaired: false, baseState: clonePlayerBase(base) };
  }
  const heal = Math.max(1, Math.round(18 * dtSec));
  let repaired = false;
  const nextBase = clonePlayerBase(base);
  nextBase.hangarShips = (nextBase.hangarShips ?? []).map((ship) => ({
    ...ship,
    cells: ship.cells.map((cell) => {
      const def = getModuleDef(cell.moduleId);
      const maxHp = def ? getCellMaxHp(cell, hullTier) : undefined;
      if (maxHp && cell.hp < maxHp) {
        repaired = true;
        return { ...cell, hp: Math.min(maxHp, cell.hp + heal) };
      }
      return { ...cell };
    }),
  }));
  return { repaired, baseState: nextBase };
}

export function commissionHangarShip(
  player: PlayerState,
  base: PlayerBaseState,
  customName?: string,
  now = Date.now(),
): {
  success: boolean;
  reason?: 'not_claimed' | 'hangar_full' | 'insufficient_credits';
  ship?: HangarShip;
  playerState: PlayerState;
  baseState: PlayerBaseState;
} {
  if (!base.claimed) {
    return { success: false, reason: 'not_claimed', playerState: clonePlayer(player), baseState: clonePlayerBase(base) };
  }
  const current = base.hangarShips ?? [];
  if (current.length >= MAX_HANGAR_PARKED_SHIPS) {
    return { success: false, reason: 'hangar_full', playerState: clonePlayer(player), baseState: clonePlayerBase(base) };
  }
  if (player.credits < NEW_SHIP_CHASSIS_COST) {
    return { success: false, reason: 'insufficient_credits', playerState: clonePlayer(player), baseState: clonePlayerBase(base) };
  }

  const nextPlayer = clonePlayer(player);
  nextPlayer.credits -= NEW_SHIP_CHASSIS_COST;
  const nextBase = clonePlayerBase(base);
  const seq = current.length + 1;
  const coreDef = getModuleDef('core_mk1');
  const ship: HangarShip = {
    id: `hangar_${now.toString(36)}_${seq}`,
    name: customName?.trim().slice(0, 20) || `备用舰 #${seq}`,
    cells: [{ gx: 0, gy: 0, moduleId: 'core_mk1', hp: coreDef?.maxHp ?? 100 }],
    storedAt: now,
  };
  nextBase.hangarShips = [...current, ship];
  return { success: true, ship, playerState: nextPlayer, baseState: nextBase };
}

export function swapActiveShipWithHangar(
  player: PlayerState,
  base: PlayerBaseState,
  hangarShipId: string,
  activeShipName?: string,
  now = Date.now(),
): {
  success: boolean;
  reason?: 'not_claimed' | 'not_found';
  offloadedUnits: number;
  offloadedCargo: Record<string, number>;
  playerState: PlayerState;
  baseState: PlayerBaseState;
} {
  if (!base.claimed) {
    return { success: false, reason: 'not_claimed', offloadedUnits: 0, offloadedCargo: {}, playerState: clonePlayer(player), baseState: clonePlayerBase(base) };
  }
  const list = base.hangarShips ?? [];
  const idx = list.findIndex((s) => s.id === hangarShipId);
  if (idx === -1) {
    return { success: false, reason: 'not_found', offloadedUnits: 0, offloadedCargo: {}, playerState: clonePlayer(player), baseState: clonePlayerBase(base) };
  }

  const chosen = list[idx];
  const nextPlayer = clonePlayer(player);
  const nextBase = clonePlayerBase(base);
  const parkedShip: HangarShip = {
    id: `hangar_${now.toString(36)}_${idx + 1}`,
    name: activeShipName?.trim().slice(0, 20) || `停泊舰 #${idx + 1}`,
    cells: nextPlayer.shipCells.map((c) => ({ ...c })),
    storedAt: now,
  };
  nextPlayer.shipCells = chosen.cells.map((c) => ({ ...c }));
  nextBase.hangarShips = list.map((s, i) => (i === idx ? parkedShip : { ...s, cells: s.cells.map((c) => ({ ...c })) }));

  const nextCap = calculateShipStats(nextPlayer.shipCells).cargoCapacity;
  const catalog = getCommodityCatalog();
  const offloadedCargo: Record<string, number> = {};
  let offloadedUnits = 0;

  while (getUsedCargoVolume(nextPlayer.cargo, catalog) > nextCap) {
    const firstKey = Object.keys(nextPlayer.cargo).find((k) => (nextPlayer.cargo[k] ?? 0) > 0);
    if (!firstKey) break;
    nextPlayer.cargo[firstKey] -= 1;
    if (nextPlayer.cargo[firstKey] <= 0) delete nextPlayer.cargo[firstKey];
    nextBase.storedCargo[firstKey] = (nextBase.storedCargo[firstKey] ?? 0) + 1;
    offloadedCargo[firstKey] = (offloadedCargo[firstKey] ?? 0) + 1;
    offloadedUnits += 1;
  }

  return { success: true, offloadedUnits, offloadedCargo, playerState: nextPlayer, baseState: nextBase };
}

export function renameHangarShip(base: PlayerBaseState, hangarShipId: string, nextName: string): PlayerBaseState {
  const trimmed = nextName.trim().slice(0, 20);
  const next = clonePlayerBase(base);
  if (!trimmed || !next.hangarShips) return next;
  next.hangarShips = next.hangarShips.map((s) => (s.id === hangarShipId ? { ...s, name: trimmed } : s));
  return next;
}

export function scrapHangarShip(
  player: PlayerState,
  base: PlayerBaseState,
  hangarShipId: string,
): { success: boolean; returnedCount: number; playerState: PlayerState; baseState: PlayerBaseState } {
  const list = base.hangarShips ?? [];
  const target = list.find((s) => s.id === hangarShipId);
  if (!target) {
    return { success: false, returnedCount: 0, playerState: clonePlayer(player), baseState: clonePlayerBase(base) };
  }
  const nextPlayer = clonePlayer(player);
  const nextBase = clonePlayerBase(base);
  let returnedCount = 0;
  for (const cell of target.cells) {
    if (cell.gx === 0 && cell.gy === 0) continue;
    nextPlayer.moduleWarehouse[cell.moduleId] = (nextPlayer.moduleWarehouse[cell.moduleId] ?? 0) + 1;
    returnedCount += 1;
  }
  nextBase.hangarShips = list.filter((s) => s.id !== hangarShipId).map((s) => ({ ...s, cells: s.cells.map((c) => ({ ...c })) }));
  return { success: true, returnedCount, playerState: nextPlayer, baseState: nextBase };
}

export type BaseTickEvent =
  | { type: 'convoy_dispatched'; targetStationName: string; upkeepCost?: number }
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
      } else if (dist > 550 && Math.hypot(c.x - nextBase.x, c.y - nextBase.y) > 950) {
        const distressRisk = 0.018 + Math.max(0, nextBase.level - 1) * 0.006;
        if (rng() < distressRisk * dtSec) {
          c.distressActive = true;
          events.push({ type: 'convoy_distress', targetStationName: c.targetStationName, x: c.x, y: c.y });
        }
      }
    }
    return { base: nextBase, player: nextPlayer, events };
  }

  if (!nextBase.autoConvoyEnabled) return { base: nextBase, player: nextPlayer, events };
  nextBase.convoyCooldownSec = Math.max(0, nextBase.convoyCooldownSec - dtSec);
  if (nextBase.convoyCooldownSec <= 0 && stations.length > 0) {
    const upkeep = BASE_CONVOY_DISPATCH_UPKEEP_BY_LEVEL[nextBase.level] ?? 45;
    if (nextPlayer.credits < upkeep) {
      nextBase.convoyCooldownSec = 10;
      return { base: nextBase, player: nextPlayer, events };
    }
    nextPlayer.credits -= upkeep;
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
      payoutCredits: BASE_CONVOY_PAYOUT_BY_LEVEL[nextBase.level] ?? 320,
      distressActive: false,
      hpRatio: 1,
    };
    events.push({ type: 'convoy_dispatched', targetStationName: chosen.name, upkeepCost: upkeep });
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
