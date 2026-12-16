import eventsData from '../data/events.json';
import {
  normalizeDiplomacyMatrix,
  setSymmetricRelation,
  syncStandingMap,
} from './diplomacy';
import { getCommodityDef, getFactions } from './economy';
import { createShipFromBlueprint, getBlueprintCatalog, getModuleDef } from './shipGrid';
import { getMaxWingmenForPlayer } from './tavern';
import type {
  ActiveEventModifier,
  EventEffectSpec,
  EventTriggerContext,
  NarrativeEventDefinition,
  NarrativeEventOption,
  PlayerState,
  WorldNewsEvent,
  WorldSimEvent,
  WorldState,
} from './types';
import { getUsedCargoVolume } from './economy';
import { calculateShipStats } from './shipGrid';

const DEFAULT_EVENTS = eventsData as NarrativeEventDefinition[];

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

export function getEventCatalog(): readonly NarrativeEventDefinition[] {
  return DEFAULT_EVENTS;
}

export function validateEventCatalog(catalog: readonly NarrativeEventDefinition[] = DEFAULT_EVENTS): string[] {
  const errors: string[] = [];
  const factionIds = new Set(getFactions().map((f) => f.id));
  const bpIds = new Set(getBlueprintCatalog().map((b) => b.id));
  const ids = new Set<string>();

  for (const ev of catalog) {
    if (!ev.id || ids.has(ev.id)) errors.push(`Duplicate/empty event id: ${ev.id}`);
    ids.add(ev.id);
    if (!ev.title || !ev.description || ev.options.length < 2 || ev.options.length > 3) {
      errors.push(`Invalid structure in event ${ev.id}`);
    }
    for (const opt of ev.options) {
      if (opt.riskChance !== undefined && (opt.riskChance < 0 || opt.riskChance > 1 || !opt.riskEffect)) {
        errors.push(`Invalid risk config in ${ev.id}.${opt.id}`);
      }
      if (opt.requireCommodity && !getCommodityDef(opt.requireCommodity.commodityId)) {
        errors.push(`Unknown requireCommodity in ${ev.id}.${opt.id}`);
      }
      for (const eff of [opt.effect, ...(opt.riskEffect ? [opt.riskEffect] : [])]) {
        if (eff.grantModuleId && !getModuleDef(eff.grantModuleId)) errors.push(`Unknown module ${eff.grantModuleId} in ${ev.id}`);
        if (eff.grantCommodity && !getCommodityDef(eff.grantCommodity.commodityId)) errors.push(`Unknown commodity in ${ev.id}`);
        if (eff.removeCommodity && !getCommodityDef(eff.removeCommodity.commodityId)) errors.push(`Unknown removeCommodity in ${ev.id}`);
        if (eff.spawnWingmanBlueprintId && !bpIds.has(eff.spawnWingmanBlueprintId)) errors.push(`Unknown blueprint in ${ev.id}`);
        if (eff.reputationDelta) {
          for (const fid of Object.keys(eff.reputationDelta)) {
            if (!factionIds.has(fid)) errors.push(`Unknown faction ${fid} in ${ev.id}`);
          }
        }
        if (eff.npcRelationDelta) {
          if (!factionIds.has(eff.npcRelationDelta.factionA) || !factionIds.has(eff.npcRelationDelta.factionB)) {
            errors.push(`Unknown npcRelationDelta faction in ${ev.id}`);
          }
        }
      }
    }
  }
  return errors;
}

export function pruneExpiredModifiers(player: PlayerState, simTimeSec: number): PlayerState {
  const mods = player.activeEventModifiers;
  if (!mods || mods.length === 0) return player;
  const active = mods.filter((m) => m.expiresAtSec > simTimeSec);
  if (active.length === mods.length) return player;
  const next = clonePlayer(player);
  next.activeEventModifiers = active;
  return next;
}

export function getActiveModifierTotals(
  player: PlayerState,
  simTimeSec: number,
): { shieldRechargeMultiplier: number; rareDropMultiplier: number; activeModifiers: ActiveEventModifier[] } {
  let shieldRechargeMultiplier = 1;
  let rareDropMultiplier = 1;
  const activeModifiers: ActiveEventModifier[] = [];
  for (const mod of player.activeEventModifiers ?? []) {
    if (mod.expiresAtSec <= simTimeSec) continue;
    activeModifiers.push(mod);
    if (mod.shieldRechargeMultiplier !== undefined) shieldRechargeMultiplier *= mod.shieldRechargeMultiplier;
    if (mod.rareDropMultiplier !== undefined) rareDropMultiplier *= mod.rareDropMultiplier;
  }
  return { shieldRechargeMultiplier, rareDropMultiplier, activeModifiers };
}

export function canChooseEventOption(
  player: PlayerState,
  option: NarrativeEventOption,
): { ok: boolean; reason?: string } {
  if (option.requireCredits !== undefined && player.credits < option.requireCredits) {
    return { ok: false, reason: `金币不足（需 ${option.requireCredits} CR）` };
  }
  if (option.requireCommodity) {
    const { commodityId, quantity } = option.requireCommodity;
    if ((player.cargo[commodityId] ?? 0) < quantity) {
      const name = getCommodityDef(commodityId)?.name ?? commodityId;
      return { ok: false, reason: `货舱缺少 ${name} ×${quantity}` };
    }
  }
  if (option.requireHullNotFullWingmen) {
    const count = player.wingmen?.length ?? 0;
    const cap = getMaxWingmenForPlayer(player);
    if (count >= cap) {
      return { ok: false, reason: `僚机编队已满（${count}/${cap}）` };
    }
  }
  return { ok: true };
}

export function pickNextNarrativeEvent(
  player: PlayerState,
  context: Exclude<EventTriggerContext, 'any'>,
  recentIds: readonly string[] = [],
  rng: () => number = Math.random,
  catalog: readonly NarrativeEventDefinition[] = DEFAULT_EVENTS,
): NarrativeEventDefinition | null {
  const recentSet = new Set(recentIds.slice(-4));
  const hasContraband = (player.cargo.contraband_powder ?? 0) > 0;

  let pool = catalog.filter((ev) => {
    if (ev.trigger !== 'any' && ev.trigger !== context) return false;
    if (ev.requireContraband && !hasContraband) return false;
    return !recentSet.has(ev.id);
  });
  if (pool.length === 0) {
    pool = catalog.filter((ev) => (ev.trigger === 'any' || ev.trigger === context) && (!ev.requireContraband || hasContraband));
  }
  if (pool.length === 0) return null;

  const totalWeight = pool.reduce((sum, ev) => sum + Math.max(1, ev.weight), 0);
  let roll = rng() * totalWeight;
  for (const ev of pool) {
    roll -= Math.max(1, ev.weight);
    if (roll <= 0) return ev;
  }
  return pool[pool.length - 1];
}

export interface ResolveEventResult {
  success: boolean;
  reason?: string;
  playerState: PlayerState;
  world: WorldState;
  triggeredRisk: boolean;
  spawnPirateAmbush: number;
  spawnWingmanBlueprintId?: string;
  newsEvent: WorldNewsEvent;
  outcomeText: string;
  extraWorldEvents: WorldSimEvent[];
}

export function resolveEventChoice(
  player: PlayerState,
  world: WorldState,
  event: NarrativeEventDefinition,
  optionId: string,
  simTimeSec: number,
  rng: () => number = Math.random,
): ResolveEventResult {
  const option = event.options.find((o) => o.id === optionId);
  if (!option) {
    return {
      success: false,
      reason: '无效的事件选项',
      playerState: clonePlayer(player),
      world,
      triggeredRisk: false,
      spawnPirateAmbush: 0,
      newsEvent: { id: `ev_err_${Date.now()}`, stationId: 'event', stationName: event.sender, title: event.title, headline: event.title, direction: 'drop' },
      outcomeText: '无效选项',
      extraWorldEvents: [],
    };
  }

  const check = canChooseEventOption(player, option);
  if (!check.ok) {
    return {
      success: false,
      reason: check.reason,
      playerState: clonePlayer(player),
      world,
      triggeredRisk: false,
      spawnPirateAmbush: 0,
      newsEvent: { id: `ev_err_${Date.now()}`, stationId: 'event', stationName: event.sender, title: event.title, headline: event.title, direction: 'drop' },
      outcomeText: check.reason ?? '条件不满足',
      extraWorldEvents: [],
    };
  }

  const triggeredRisk = Boolean(option.riskChance && option.riskEffect && rng() < option.riskChance);
  const eff: EventEffectSpec = triggeredRisk && option.riskEffect ? option.riskEffect : option.effect;
  const nextPlayer = clonePlayer(player);
  let nextWorld = world;
  const extraWorldEvents: WorldSimEvent[] = [];

  if (eff.creditsDelta) {
    nextPlayer.credits = Math.max(0, nextPlayer.credits + eff.creditsDelta);
  }
  if (eff.reputationDelta) {
    for (const [fid, delta] of Object.entries(eff.reputationDelta)) {
      nextPlayer.reputation[fid] = Math.max(-100, Math.min(100, (nextPlayer.reputation[fid] ?? 0) + delta));
    }
  }
  if (eff.removeCommodity) {
    const { commodityId, quantity } = eff.removeCommodity;
    const left = (nextPlayer.cargo[commodityId] ?? 0) - quantity;
    if (left > 0) nextPlayer.cargo[commodityId] = left;
    else delete nextPlayer.cargo[commodityId];
  }
  if (eff.grantCommodity) {
    const { commodityId, quantity } = eff.grantCommodity;
    const def = getCommodityDef(commodityId);
    const cap = calculateShipStats(nextPlayer.shipCells).cargoCapacity;
    const used = getUsedCargoVolume(nextPlayer.cargo);
    const fitQty = def && def.volume > 0 ? Math.min(quantity, Math.floor(Math.max(0, cap - used) / def.volume)) : quantity;
    if (fitQty > 0) {
      nextPlayer.cargo[commodityId] = (nextPlayer.cargo[commodityId] ?? 0) + fitQty;
    }
  }
  if (eff.grantModuleId && getModuleDef(eff.grantModuleId)) {
    nextPlayer.moduleWarehouse[eff.grantModuleId] = (nextPlayer.moduleWarehouse[eff.grantModuleId] ?? 0) + 1;
  }
  if (eff.spawnWingmanBlueprintId) {
    const cap = getMaxWingmenForPlayer(nextPlayer);
    const list = [...(nextPlayer.wingmen ?? [])];
    if (list.length < cap) {
      list.push({
        id: `wm_ev_${Math.round(simTimeSec)}_${list.length + 1}`,
        callsign: `义勇护卫-${list.length + 1}`,
        blueprintId: eff.spawnWingmanBlueprintId,
        personality: 'defensive',
        upkeepCost: 25,
        morale: 90,
        missedPayments: 0,
        shipCells: createShipFromBlueprint(eff.spawnWingmanBlueprintId),
      });
      nextPlayer.wingmen = list;
    }
  }
  if (eff.modifier) {
    const m = eff.modifier;
    const existing = (nextPlayer.activeEventModifiers ?? []).filter((x) => x.expiresAtSec > simTimeSec && x.kind !== m.kind);
    existing.push({
      id: `mod_${event.id}_${Math.round(simTimeSec)}`,
      kind: m.kind,
      label: m.label,
      ...(m.factionId ? { factionId: m.factionId } : {}),
      expiresAtSec: simTimeSec + m.durationSec,
      ...(m.shieldRechargeMultiplier !== undefined ? { shieldRechargeMultiplier: m.shieldRechargeMultiplier } : {}),
      ...(m.rareDropMultiplier !== undefined ? { rareDropMultiplier: m.rareDropMultiplier } : {}),
      ...(m.moduleDiscount !== undefined ? { moduleDiscount: m.moduleDiscount } : {}),
      ...(m.priceMultiplier !== undefined ? { priceMultiplier: m.priceMultiplier } : {}),
    });
    nextPlayer.activeEventModifiers = existing;
  }
  if (eff.npcRelationDelta) {
    const { factionA, factionB, delta } = eff.npcRelationDelta;
    const matrix = normalizeDiplomacyMatrix(world.sim.diplomacyMatrix, world.sim.diplomacy);
    const prev = matrix[factionA]?.[factionB];
    if (prev) {
      setSymmetricRelation(matrix, factionA, factionB, prev.relation + delta);
      if (prev.status !== 'war' && matrix[factionA][factionB].status === 'war') {
        const facAName = getFactions().find((f) => f.id === factionA)?.name ?? factionA;
        const facBName = getFactions().find((f) => f.id === factionB)?.name ?? factionB;
        extraWorldEvents.push({
          type: 'war_declared',
          factionA,
          factionB,
          headline: `局势失控！${facAName}与${facBName}正式爆发战争！`,
        });
      }
      nextWorld = {
        ...world,
        sim: { ...world.sim, diplomacyMatrix: matrix, diplomacy: syncStandingMap(matrix) },
      };
    }
  }

  return {
    success: true,
    playerState: nextPlayer,
    world: nextWorld,
    triggeredRisk,
    spawnPirateAmbush: eff.spawnPirateAmbush ?? 0,
    spawnWingmanBlueprintId: eff.spawnWingmanBlueprintId,
    newsEvent: {
      id: `evnews_${event.id}_${Date.now()}`,
      stationId: 'event',
      stationName: event.category === 'faction' ? '星域政局' : '深空奇遇',
      title: event.title,
      headline: eff.headline,
      direction: triggeredRisk || (eff.spawnPirateAmbush ?? 0) > 0 ? 'surge' : 'drop',
    },
    outcomeText: eff.outcomeText,
    extraWorldEvents,
  };
}
