import {
  HOSTILE_RELATION_THRESHOLD,
  normalizeDiplomacyMatrix,
  resolvePlayerFactionStanding,
  setSymmetricRelation,
  syncStandingMap,
} from './diplomacy';
import { getCommodityDef, getFactions } from './economy';
import type {
  PlayerFactionDiplomacy,
  PlayerState,
  WorldNewsEvent,
  WorldSimEvent,
  WorldState,
} from './types';

export const TRUCE_PROTECTION_SEC = 120;
export const DONATE_CREDITS_COST = 200;
export const DONATE_CREDITS_REP = 12;
export const DONATE_COMMODITY_QTY = 3;
export const DONATE_COMMODITY_REP = 18;
export const TRADE_PACT_MIN_REP = 40;
export const TRADE_PACT_COST = 250;
export const TRADE_PACT_BUY_MULT = 0.9;
export const TRADE_PACT_SELL_MULT = 1.08;
export const TRADE_PACT_MODULE_MULT = 0.9;
export const ALLIANCE_MIN_REP = 75;
export const ALLIANCE_COST = 400;
export const SUPPORT_PATROL_COST = 180;
export const SUPPORT_PATROL_COOLDOWN_SEC = 60;
export const INSTIGATE_COST = 450;
export const INSTIGATE_RELATION_DROP = -32;

const clampRep = (v: number): number => Math.max(-100, Math.min(100, Math.round(v)));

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
    ...(p.activeEventModifiers ? { activeEventModifiers: p.activeEventModifiers.map((m) => ({ ...m })) } : {}),
  };
}

function getFactionDef(factionId: string) {
  return getFactions().find((f) => f.id === factionId);
}

export function getPlayerFactionDip(player: PlayerState, factionId: string): PlayerFactionDiplomacy {
  const standing = resolvePlayerFactionStanding(factionId, player.reputation, player.playerDiplomacy);
  const stored = player.playerDiplomacy?.[factionId];
  return {
    status: standing,
    ...(stored?.truceUntilSec !== undefined ? { truceUntilSec: stored.truceUntilSec } : {}),
    ...(stored?.tradePact ? { tradePact: true } : {}),
    ...(stored?.militaryAlliance ? { militaryAlliance: true } : {}),
    ...(stored?.warLosses ? { warLosses: stored.warLosses } : {}),
    ...(stored?.lastSupportCallSec !== undefined ? { lastSupportCallSec: stored.lastSupportCallSec } : {}),
  };
}

export function getTradePactModifiers(
  player: PlayerState,
  factionId: string,
  simTimeSec = 0,
): { buyMultiplier: number; sellMultiplier: number; moduleDiscount: number; hasTradePact: boolean } {
  const hasTradePact = Boolean(player.playerDiplomacy?.[factionId]?.tradePact);
  let buyMultiplier = hasTradePact ? TRADE_PACT_BUY_MULT : 1;
  const sellMultiplier = hasTradePact ? TRADE_PACT_SELL_MULT : 1;
  let moduleDiscount = hasTradePact ? TRADE_PACT_MODULE_MULT : 1;

  for (const mod of player.activeEventModifiers ?? []) {
    if (mod.expiresAtSec <= simTimeSec) continue;
    if (mod.factionId && mod.factionId !== factionId) continue;
    if (mod.moduleDiscount && mod.moduleDiscount > 0 && mod.moduleDiscount < moduleDiscount) {
      moduleDiscount = mod.moduleDiscount;
    }
    if (mod.priceMultiplier && mod.priceMultiplier > 0) {
      buyMultiplier *= mod.priceMultiplier;
    }
  }
  return { buyMultiplier, sellMultiplier, moduleDiscount, hasTradePact };
}

export function calculatePeaceCost(player: PlayerState, factionId: string): number {
  const rep = player.reputation[factionId] ?? 0;
  const losses = player.playerDiplomacy?.[factionId]?.warLosses ?? 0;
  const raw = 450 + Math.max(0, -rep) * 6 + losses * 180;
  return Math.round(raw / 10) * 10;
}

export interface PlayerDiplomacyActionResult {
  success: boolean;
  reason?: string;
  playerState: PlayerState;
  cost?: number;
  newsEvent?: WorldNewsEvent;
}

export function declareWarOnFaction(
  player: PlayerState,
  factionId: string,
  simTimeSec = 0,
): PlayerDiplomacyActionResult {
  const fac = getFactionDef(factionId);
  if (!fac) return { success: false, reason: '未知派系', playerState: clonePlayer(player) };

  const cur = getPlayerFactionDip(player, factionId);
  if (cur.status === 'war') return { success: false, reason: '已处于交战状态', playerState: clonePlayer(player) };
  if (cur.truceUntilSec !== undefined && simTimeSec < cur.truceUntilSec) {
    const left = Math.ceil(cur.truceUntilSec - simTimeSec);
    return { success: false, reason: `停战保护期内禁止宣战（剩余 ${left} 秒）`, playerState: clonePlayer(player) };
  }

  const next = clonePlayer(player);
  next.playerDiplomacy = { ...(next.playerDiplomacy ?? {}) };
  next.playerDiplomacy[factionId] = { status: 'war', warLosses: 0 };
  next.reputation[factionId] = Math.min(next.reputation[factionId] ?? 0, -65);

  return {
    success: true,
    playerState: next,
    newsEvent: {
      id: `pwar_${factionId}_${Date.now()}`,
      stationId: fac.station.id,
      stationName: fac.name,
      title: '正式宣战',
      headline: `玩家舰队向【${fac.name}】发布正式宣战通牒，IFF 安全锁已解除！`,
      direction: 'surge',
    },
  };
}

export function negotiatePeaceWithFaction(
  player: PlayerState,
  factionId: string,
  simTimeSec = 0,
): PlayerDiplomacyActionResult {
  const fac = getFactionDef(factionId);
  if (!fac) return { success: false, reason: '未知派系', playerState: clonePlayer(player) };

  const cur = getPlayerFactionDip(player, factionId);
  if (cur.status !== 'war' && cur.status !== 'hostile') {
    return { success: false, reason: '当前未与该派系交战', playerState: clonePlayer(player) };
  }

  const cost = calculatePeaceCost(player, factionId);
  if (player.credits < cost) {
    return { success: false, reason: `战争赔款不足（需 ${cost} CR）`, cost, playerState: clonePlayer(player) };
  }

  const next = clonePlayer(player);
  next.credits -= cost;
  next.reputation[factionId] = Math.max(next.reputation[factionId] ?? 0, -10);
  next.playerDiplomacy = { ...(next.playerDiplomacy ?? {}) };
  next.playerDiplomacy[factionId] = {
    status: 'neutral',
    truceUntilSec: simTimeSec + TRUCE_PROTECTION_SEC,
    warLosses: 0,
  };

  return {
    success: true,
    cost,
    playerState: next,
    newsEvent: {
      id: `ppeace_${factionId}_${Date.now()}`,
      stationId: fac.station.id,
      stationName: fac.name,
      title: '停战议和',
      headline: `玩家向【${fac.name}】支付 ${cost} CR 赔款签署停战协议（${TRUCE_PROTECTION_SEC}s 保护期生效）。`,
      direction: 'drop',
    },
  };
}

export function findDonatableShortageCommodity(player: PlayerState, factionId: string): string | null {
  const fac = getFactionDef(factionId);
  if (!fac) return null;
  for (const cid of fac.shortages) {
    if ((player.cargo[cid] ?? 0) >= DONATE_COMMODITY_QTY) return cid;
  }
  return null;
}

export function donateToFaction(
  player: PlayerState,
  factionId: string,
  mode: 'credits' | 'commodity',
  commodityId?: string,
): PlayerDiplomacyActionResult {
  const fac = getFactionDef(factionId);
  if (!fac) return { success: false, reason: '未知派系', playerState: clonePlayer(player) };
  const cur = getPlayerFactionDip(player, factionId);
  if (cur.status === 'war') {
    return { success: false, reason: '交战状态无法外交捐助，请先停战议和', playerState: clonePlayer(player) };
  }

  const next = clonePlayer(player);
  next.playerDiplomacy = { ...(next.playerDiplomacy ?? {}) };
  let gain = DONATE_CREDITS_REP;
  let cost = 0;
  let itemLabel = `${DONATE_CREDITS_COST} CR`;

  if (mode === 'credits') {
    if (player.credits < DONATE_CREDITS_COST) {
      return { success: false, reason: `金币不足（需 ${DONATE_CREDITS_COST} CR）`, playerState: clonePlayer(player) };
    }
    cost = DONATE_CREDITS_COST;
    next.credits -= DONATE_CREDITS_COST;
  } else {
    const chosen = commodityId ?? findDonatableShortageCommodity(player, factionId);
    if (!chosen || !fac.shortages.includes(chosen) || (player.cargo[chosen] ?? 0) < DONATE_COMMODITY_QTY) {
      return { success: false, reason: `缺少该派系紧缺物资（需任意紧缺商品 ×${DONATE_COMMODITY_QTY}）`, playerState: clonePlayer(player) };
    }
    const left = (next.cargo[chosen] ?? 0) - DONATE_COMMODITY_QTY;
    if (left > 0) next.cargo[chosen] = left;
    else delete next.cargo[chosen];
    gain = DONATE_COMMODITY_REP;
    itemLabel = `${getCommodityDef(chosen)?.name ?? chosen} ×${DONATE_COMMODITY_QTY}`;
  }

  const nextRep = clampRep((next.reputation[factionId] ?? 0) + gain);
  next.reputation[factionId] = nextRep;
  const prevEntry = next.playerDiplomacy[factionId];
  if (prevEntry?.status === 'hostile' && nextRep > HOSTILE_RELATION_THRESHOLD) {
    next.playerDiplomacy[factionId] = { ...prevEntry, status: 'neutral' };
  }

  return {
    success: true,
    cost,
    playerState: next,
    newsEvent: {
      id: `pdon_${factionId}_${Date.now()}`,
      stationId: fac.station.id,
      stationName: fac.name,
      title: '外交捐助',
      headline: `玩家向【${fac.name}】捐助 ${itemLabel}，好感提升 +${gain}（当前 ${nextRep}）。`,
      direction: 'drop',
    },
  };
}

export function signTradePact(player: PlayerState, factionId: string): PlayerDiplomacyActionResult {
  const fac = getFactionDef(factionId);
  if (!fac) return { success: false, reason: '未知派系', playerState: clonePlayer(player) };
  const cur = getPlayerFactionDip(player, factionId);
  if (cur.status === 'war') return { success: false, reason: '交战状态不可签订贸易协定', playerState: clonePlayer(player) };
  if (cur.tradePact) return { success: false, reason: '已签订该派系贸易协定', playerState: clonePlayer(player) };
  const rep = player.reputation[factionId] ?? 0;
  if (rep < TRADE_PACT_MIN_REP) {
    return { success: false, reason: `好感不足（需要 ≥ ${TRADE_PACT_MIN_REP}，当前 ${Math.round(rep)}）`, playerState: clonePlayer(player) };
  }
  if (player.credits < TRADE_PACT_COST) {
    return { success: false, reason: `金币不足（需 ${TRADE_PACT_COST} CR）`, playerState: clonePlayer(player) };
  }

  const next = clonePlayer(player);
  next.credits -= TRADE_PACT_COST;
  next.playerDiplomacy = { ...(next.playerDiplomacy ?? {}) };
  next.playerDiplomacy[factionId] = { ...cur, tradePact: true };

  return {
    success: true,
    cost: TRADE_PACT_COST,
    playerState: next,
    newsEvent: {
      id: `ptp_${factionId}_${Date.now()}`,
      stationId: fac.station.id,
      stationName: fac.name,
      title: '贸易协定',
      headline: `玩家与【${fac.name}】签署贸易协定：商品买-10%/卖+8%，模块商店享9折！`,
      direction: 'drop',
    },
  };
}

export function formMilitaryAlliance(player: PlayerState, factionId: string): PlayerDiplomacyActionResult {
  const fac = getFactionDef(factionId);
  if (!fac) return { success: false, reason: '未知派系', playerState: clonePlayer(player) };
  const cur = getPlayerFactionDip(player, factionId);
  if (cur.status === 'war') return { success: false, reason: '交战状态不可结盟', playerState: clonePlayer(player) };
  if (cur.militaryAlliance) return { success: false, reason: '已缔结军事同盟', playerState: clonePlayer(player) };
  const rep = player.reputation[factionId] ?? 0;
  if (rep < ALLIANCE_MIN_REP) {
    return { success: false, reason: `好感不足（需要 ≥ ${ALLIANCE_MIN_REP}，当前 ${Math.round(rep)}）`, playerState: clonePlayer(player) };
  }
  if (player.credits < ALLIANCE_COST) {
    return { success: false, reason: `金币不足（需 ${ALLIANCE_COST} CR）`, playerState: clonePlayer(player) };
  }

  const next = clonePlayer(player);
  next.credits -= ALLIANCE_COST;
  next.playerDiplomacy = { ...(next.playerDiplomacy ?? {}) };
  next.playerDiplomacy[factionId] = { ...cur, status: 'allied', militaryAlliance: true };

  return {
    success: true,
    cost: ALLIANCE_COST,
    playerState: next,
    newsEvent: {
      id: `pally_${factionId}_${Date.now()}`,
      stationId: fac.station.id,
      stationName: fac.name,
      title: '军事同盟',
      headline: `玩家与【${fac.name}】缔结正式军事同盟！巡逻队将协防并在战时响应支援请求。`,
      direction: 'drop',
    },
  };
}

export function requestAlliedPatrol(
  player: PlayerState,
  factionId: string,
  simTimeSec = 0,
): PlayerDiplomacyActionResult {
  const fac = getFactionDef(factionId);
  if (!fac) return { success: false, reason: '未知派系', playerState: clonePlayer(player) };
  const cur = getPlayerFactionDip(player, factionId);
  if (!cur.militaryAlliance) return { success: false, reason: '需先缔结军事同盟', playerState: clonePlayer(player) };
  if (cur.lastSupportCallSec !== undefined && simTimeSec - cur.lastSupportCallSec < SUPPORT_PATROL_COOLDOWN_SEC) {
    const left = Math.ceil(SUPPORT_PATROL_COOLDOWN_SEC - (simTimeSec - cur.lastSupportCallSec));
    return { success: false, reason: `协防调度冷却中（剩余 ${left} 秒）`, playerState: clonePlayer(player) };
  }
  if (player.credits < SUPPORT_PATROL_COST) {
    return { success: false, reason: `金币不足（需 ${SUPPORT_PATROL_COST} CR）`, playerState: clonePlayer(player) };
  }

  const next = clonePlayer(player);
  next.credits -= SUPPORT_PATROL_COST;
  next.playerDiplomacy = { ...(next.playerDiplomacy ?? {}) };
  next.playerDiplomacy[factionId] = { ...cur, lastSupportCallSec: simTimeSec };

  return {
    success: true,
    cost: SUPPORT_PATROL_COST,
    playerState: next,
    newsEvent: {
      id: `psup_${factionId}_${Date.now()}`,
      stationId: fac.station.id,
      stationName: fac.name,
      title: '盟友驰援',
      headline: `【${fac.name}】派出协防巡逻编队赶赴玩家所在空域！`,
      direction: 'drop',
    },
  };
}

export function instigateFactionConflict(
  player: PlayerState,
  world: WorldState,
  factionA: string,
  factionB: string,
): { success: boolean; reason?: string; playerState: PlayerState; world: WorldState; events: WorldSimEvent[] } {
  const facA = getFactionDef(factionA);
  const facB = getFactionDef(factionB);
  if (!facA || !facB || factionA === factionB) {
    return { success: false, reason: '请选择两个不同的派系', playerState: clonePlayer(player), world, events: [] };
  }
  if (player.credits < INSTIGATE_COST) {
    return { success: false, reason: `情报经费不足（需 ${INSTIGATE_COST} CR）`, playerState: clonePlayer(player), world, events: [] };
  }

  const nextPlayer = clonePlayer(player);
  nextPlayer.credits -= INSTIGATE_COST;
  const matrix = normalizeDiplomacyMatrix(world.sim.diplomacyMatrix, world.sim.diplomacy);
  const prev = matrix[factionA][factionB];
  setSymmetricRelation(matrix, factionA, factionB, prev.relation + INSTIGATE_RELATION_DROP);
  const updated = matrix[factionA][factionB];
  const events: WorldSimEvent[] = [];
  if (prev.status !== 'war' && updated.status === 'war') {
    events.push({
      type: 'war_declared',
      factionA,
      factionB,
      headline: `情报泄露引发边界冲突！${facA.name}与${facB.name}正式爆发战争！`,
    });
  }

  return {
    success: true,
    playerState: nextPlayer,
    world: {
      ...world,
      sim: {
        ...world.sim,
        diplomacyMatrix: matrix,
        diplomacy: syncStandingMap(matrix),
      },
    },
    events,
  };
}

export function recordPlayerWarLoss(player: PlayerState, factionId: string): void {
  const standing = resolvePlayerFactionStanding(factionId, player.reputation, player.playerDiplomacy);
  if (standing !== 'war' && standing !== 'hostile') return;
  player.playerDiplomacy = { ...(player.playerDiplomacy ?? {}) };
  const prev = player.playerDiplomacy[factionId] ?? { status: standing };
  player.playerDiplomacy[factionId] = { ...prev, warLosses: (prev.warLosses ?? 0) + 1 };
}
