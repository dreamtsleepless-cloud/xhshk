import { createShipFromBlueprint, getModuleDef } from './shipGrid';
import type { HireCandidate, PlayerBaseState, PlayerState, StationState, WingmanPersonality, WingmanState } from './types';
import { calculateRepairQuote, getWingmanLimitForTier, resolvePlayerHullTier, type RepairQuote } from './workshop';

export const MAX_WINGMEN = 3;
export const HIRE_POOL_SIZE = 3;
export const HIRE_POOL_REFRESH_SEC = 180;
export const UPKEEP_INTERVAL_SEC = 60;
export const MAX_MISSED_PAYMENTS = 2;

const CANDIDATE_TEMPLATES: ReadonlyArray<{
  blueprintId: string;
  hireCost: number;
  upkeepCost: number;
  personality: WingmanPersonality;
  callsigns: readonly string[];
}> = [
  {
    blueprintId: 'pirate_raider',
    hireCost: 160,
    upkeepCost: 20,
    personality: 'aggressive',
    callsigns: ['赤隼-01', '猎犬-04', '狼蛛-07', '狂蜂-11'],
  },
  {
    blueprintId: 'convoy_escort',
    hireCost: 240,
    upkeepCost: 30,
    personality: 'defensive',
    callsigns: ['铁盾-02', '壁垒-05', '哨兵-08', '重锤-12'],
  },
  {
    blueprintId: 'pirate_frigate',
    hireCost: 360,
    upkeepCost: 45,
    personality: 'scavenger',
    callsigns: ['拾荒客-03', '渡鸦-06', '秃鹫-09', '磁爪-15'],
  },
];

function clonePlayer(player: PlayerState): PlayerState {
  return {
    ...player,
    credits: player.credits,
    shipCells: player.shipCells.map((c) => ({ ...c })),
    cargo: { ...player.cargo },
    moduleWarehouse: { ...player.moduleWarehouse },
    reputation: { ...player.reputation },
    wingmen: (player.wingmen ?? []).map((w) => ({ ...w, shipCells: w.shipCells.map((c) => ({ ...c })) })),
    ...(player.activeMissions
      ? { activeMissions: player.activeMissions.map((m) => ({ ...m, reward: { ...m.reward } })) }
      : {}),
    ...(player.tradeCharterStationIds ? { tradeCharterStationIds: [...player.tradeCharterStationIds] } : {}),
    ...(player.achievedAmbitions ? { achievedAmbitions: [...player.achievedAmbitions] } : {}),
    ...(player.savedBlueprints
      ? { savedBlueprints: player.savedBlueprints.map((bp) => ({ ...bp, cells: bp.cells.map((c) => ({ ...c })) })) }
      : {}),
    ...(player.playerDiplomacy
      ? { playerDiplomacy: Object.fromEntries(Object.entries(player.playerDiplomacy).map(([k, v]) => [k, { ...v }])) }
      : {}),
    ...(player.activeEventModifiers
      ? { activeEventModifiers: player.activeEventModifiers.map((m) => ({ ...m })) }
      : {}),
  };
}

export function getMaxWingmenForPlayer(
  player: PlayerState,
  playerBase?: Pick<PlayerBaseState, 'claimed' | 'level'> | null,
): number {
  const baseCap = player.hullTier !== undefined ? getWingmanLimitForTier(resolvePlayerHullTier(player)) : MAX_WINGMEN;
  const baseBonus = playerBase?.claimed ? Math.max(0, playerBase.level) : 0;
  return Math.min(6, baseCap + baseBonus);
}

function cloneStation(station: StationState): StationState {
  return {
    ...station,
    inventory: { ...station.inventory },
    targetInventory: { ...station.targetInventory },
    ...(station.produces ? { produces: { ...station.produces } } : {}),
    ...(station.consumes ? { consumes: { ...station.consumes } } : {}),
    ...(station.productionBuffer ? { productionBuffer: { ...station.productionBuffer } } : {}),
    ...(station.hirePool ? { hirePool: station.hirePool.map((c) => ({ ...c })) } : {}),
    ...(station.missionBoard
      ? { missionBoard: station.missionBoard.map((m) => ({ ...m, reward: { ...m.reward } })) }
      : {}),
  };
}

function hashString(input: string): number {
  let h = 0;
  for (let i = 0; i < input.length; i++) {
    h = (h * 31 + input.charCodeAt(i)) >>> 0;
  }
  return h;
}

export function generateHirePool(stationId: string, refreshCycle = 0, poolSize = HIRE_POOL_SIZE): HireCandidate[] {
  const seed = hashString(stationId) + refreshCycle;
  const count = Math.max(1, Math.min(HIRE_POOL_SIZE, poolSize));
  return CANDIDATE_TEMPLATES.slice(0, count).map((tpl, idx) => {
    const callsign = tpl.callsigns[(seed + idx) % tpl.callsigns.length];
    return {
      id: `${stationId}_hire_${refreshCycle}_${idx}`,
      callsign,
      blueprintId: tpl.blueprintId,
      hireCost: tpl.hireCost,
      upkeepCost: tpl.upkeepCost,
      personality: tpl.personality,
    };
  });
}

export function ensureStationHirePool(station: StationState, simTimeSec = 0): StationState {
  const targetSize = station.stationType === 'industry' ? 1 : station.stationType === 'outpost' ? 2 : HIRE_POOL_SIZE;
  const hasPool = Array.isArray(station.hirePool) && station.hirePool.length > 0;
  const due = simTimeSec >= (station.hirePoolRefreshAtSec ?? 0);
  if (hasPool && !due) return cloneStation(station);

  const cycle = Math.floor(Math.max(0, simTimeSec) / HIRE_POOL_REFRESH_SEC);
  const next = cloneStation(station);
  next.hirePool = generateHirePool(station.id, cycle, targetSize);
  next.hirePoolRefreshAtSec = (cycle + 1) * HIRE_POOL_REFRESH_SEC;
  return next;
}

export interface HireResult {
  success: boolean;
  reason?: 'not_found' | 'roster_full' | 'insufficient_credits';
  playerState: PlayerState;
  stationState: StationState;
  hired?: WingmanState;
}

export function hireWingman(
  player: PlayerState,
  station: StationState,
  candidateId: string,
  playerBase?: Pick<PlayerBaseState, 'claimed' | 'level'> | null,
): HireResult {
  const normalizedStation = ensureStationHirePool(station);
  const pool = normalizedStation.hirePool ?? [];
  const candIdx = pool.findIndex((c) => c.id === candidateId);
  if (candIdx === -1) {
    return { success: false, reason: 'not_found', playerState: clonePlayer(player), stationState: normalizedStation };
  }

  const currentWingmen = player.wingmen ?? [];
  if (currentWingmen.length >= getMaxWingmenForPlayer(player, playerBase)) {
    return { success: false, reason: 'roster_full', playerState: clonePlayer(player), stationState: normalizedStation };
  }

  const candidate = pool[candIdx];
  if (player.credits < candidate.hireCost) {
    return {
      success: false,
      reason: 'insufficient_credits',
      playerState: clonePlayer(player),
      stationState: normalizedStation,
    };
  }

  const wingman: WingmanState = {
    id: `wm_${candidate.id}_${Date.now().toString(36)}`,
    callsign: candidate.callsign,
    blueprintId: candidate.blueprintId,
    personality: candidate.personality,
    upkeepCost: candidate.upkeepCost,
    morale: 100,
    missedPayments: 0,
    shipCells: createShipFromBlueprint(candidate.blueprintId),
  };

  const nextPlayer = clonePlayer(player);
  nextPlayer.credits -= candidate.hireCost;
  nextPlayer.wingmen = [...(nextPlayer.wingmen ?? []), wingman];
  if (!nextPlayer.wingmanOrder) nextPlayer.wingmanOrder = 'escort';

  const nextStation = cloneStation(normalizedStation);
  nextStation.hirePool = pool.filter((c) => c.id !== candidateId);
  return { success: true, playerState: nextPlayer, stationState: nextStation, hired: wingman };
}

export function dismissWingman(player: PlayerState, wingmanId: string): { removed: boolean; playerState: PlayerState } {
  const next = clonePlayer(player);
  const before = next.wingmen?.length ?? 0;
  next.wingmen = (next.wingmen ?? []).filter((w) => w.id !== wingmanId);
  return { removed: next.wingmen.length < before, playerState: next };
}

export function calculateWingmanRepairQuote(wingman: WingmanState): RepairQuote {
  return calculateRepairQuote(wingman.shipCells);
}

export function repairWingman(
  player: PlayerState,
  wingmanId: string,
): { success: boolean; reason?: 'not_found' | 'no_damage' | 'insufficient_credits'; repairCost: number; playerState: PlayerState } {
  const target = (player.wingmen ?? []).find((w) => w.id === wingmanId);
  if (!target) return { success: false, reason: 'not_found', repairCost: 0, playerState: clonePlayer(player) };

  const quote = calculateWingmanRepairQuote(target);
  if (quote.missingHp === 0) return { success: false, reason: 'no_damage', repairCost: 0, playerState: clonePlayer(player) };
  if (player.credits < quote.totalCost) {
    return { success: false, reason: 'insufficient_credits', repairCost: quote.totalCost, playerState: clonePlayer(player) };
  }

  const next = clonePlayer(player);
  next.credits -= quote.totalCost;
  next.wingmen = (next.wingmen ?? []).map((w) => {
    if (w.id !== wingmanId) return w;
    return {
      ...w,
      morale: Math.min(100, w.morale + 10),
      shipCells: w.shipCells.map((cell) => {
        const def = getModuleDef(cell.moduleId);
        return def ? { ...cell, hp: def.maxHp } : cell;
      }),
    };
  });
  return { success: true, repairCost: quote.totalCost, playerState: next };
}

export interface PayrollResult {
  playerState: PlayerState;
  totalPaid: number;
  warned: WingmanState[];
  deserted: WingmanState[];
}

export function settleWingmenPayroll(player: PlayerState): PayrollResult {
  const next = clonePlayer(player);
  const current = next.wingmen ?? [];
  if (current.length === 0) return { playerState: next, totalPaid: 0, warned: [], deserted: [] };

  let totalPaid = 0;
  const survivors: WingmanState[] = [];
  const warned: WingmanState[] = [];
  const deserted: WingmanState[] = [];

  for (const w of current) {
    if (next.credits >= w.upkeepCost) {
      next.credits -= w.upkeepCost;
      totalPaid += w.upkeepCost;
      survivors.push({ ...w, missedPayments: 0, morale: Math.min(100, w.morale + 10) });
    } else {
      const missed = w.missedPayments + 1;
      const morale = Math.max(0, w.morale - 45);
      const updated = { ...w, missedPayments: missed, morale };
      if (missed >= MAX_MISSED_PAYMENTS || morale <= 0) {
        deserted.push(updated);
      } else {
        warned.push(updated);
        survivors.push(updated);
      }
    }
  }

  next.wingmen = survivors;
  return { playerState: next, totalPaid, warned, deserted };
}
