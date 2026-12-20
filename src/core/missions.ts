import { getCommodityCatalog, getCommodityDef, getCommodityPrice, getFactions } from './economy';
import { getBlueprintCatalog, getModuleDef } from './shipGrid';
import type {
  ActiveMission,
  CombatFaction,
  DiplomacyStanding,
  MissionOffer,
  PlayerState,
  StationState,
} from './types';

export const MAX_ACTIVE_MISSIONS = 3;
export const MISSION_BOARD_REFRESH_SEC = 180;

export const BOSS_ZONE = {
  id: 'lost_graveyard',
  name: '失落星冢',
  x: -3200,
  y: 2200,
  radius: 520,
  bossBlueprintId: 'boss_dreadnought',
  bossName: '深渊巨鲸号·海盗母舰',
  bountyCredits: 2500,
} as const;

export const BOSS_PHASE_THRESHOLDS = [0.6, 0.3] as const;

export interface BossPhaseTriggerResult {
  triggered: boolean;
  phaseIndex: number;
  overloadShield: number;
  escortBlueprints: readonly string[];
  alertMessage: string;
}

export function evaluateBossPhaseTrigger(
  coreHp: number,
  coreMaxHp: number,
  remainingCells: number,
  initialCells: number,
  triggeredPhases: ReadonlySet<number>,
): BossPhaseTriggerResult {
  if (coreHp <= 0 || remainingCells <= 0) {
    return { triggered: false, phaseIndex: -1, overloadShield: 0, escortBlueprints: [], alertMessage: '' };
  }
  const coreRatio = coreHp / Math.max(1, coreMaxHp);
  const cellRatio = remainingCells / Math.max(1, initialCells);
  const healthRatio = Math.min(coreRatio, cellRatio);

  if (!triggeredPhases.has(0) && healthRatio <= BOSS_PHASE_THRESHOLDS[0]) {
    return {
      triggered: true,
      phaseIndex: 0,
      overloadShield: 220,
      escortBlueprints: ['pirate_raider', 'pirate_rammer'],
      alertMessage: '⚠ [BOSS 阶段二] 深渊巨鲸号启动过载护盾，召唤 2 艘护卫海盗支援！',
    };
  }
  if (!triggeredPhases.has(1) && healthRatio <= BOSS_PHASE_THRESHOLDS[1]) {
    return {
      triggered: true,
      phaseIndex: 1,
      overloadShield: 320,
      escortBlueprints: ['pirate_frigate', 'pirate_sniper'],
      alertMessage: '☠ [BOSS 狂暴阶段] 深渊巨鲸号触发死战过载护盾，释放精锐护卫编队！',
    };
  }
  return { triggered: false, phaseIndex: -1, overloadShield: 0, escortBlueprints: [], alertMessage: '' };
}

export const ADVANCED_REWARD_MODULES = [
  'ram_prow',
  'hull_composite',
  'shield_gen',
  'shield_array',
  'repair_bay',
  'drone_bay',
  'weapon_railgun',
  'weapon_scatter',
  'weapon_pd_turret',
  'gyro_stabilizer',
  'thruster_vector',
  'reactor_fusion',
  'heat_sink',
] as const;

const BOUNTY_BLUEPRINTS = ['pirate_rammer', 'pirate_carrier', 'pirate_frigate'] as const;
const BOUNTY_CALLSIGNS = ['黑翼屠夫', '血爪狂徒', '幽影劫掠者', '裂甲暴君', '铁齿煞星'] as const;

const clampRep = (v: number): number => Math.max(-100, Math.min(100, Math.round(v)));
const hashStr = (s: string): number => {
  let h = 2166136261;
  for (let i = 0; i < s.length; i++) h = Math.imul(h ^ s.charCodeAt(i), 16777619) >>> 0;
  return h;
};
const cloneOffer = (o: MissionOffer): MissionOffer => ({ ...o, reward: { ...o.reward } });
const cloneActive = (m: ActiveMission): ActiveMission => ({ ...m, reward: { ...m.reward } });

function clonePlayer(p: PlayerState): PlayerState {
  return {
    ...p, shipCells: p.shipCells.map((c) => ({ ...c })), cargo: { ...p.cargo },
    moduleWarehouse: { ...p.moduleWarehouse }, reputation: { ...p.reputation },
    ...(p.wingmen ? { wingmen: p.wingmen.map((w) => ({ ...w, shipCells: w.shipCells.map((c) => ({ ...c })) })) } : {}),
    ...(p.activeMissions ? { activeMissions: p.activeMissions.map(cloneActive) } : {}),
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

function cloneStation(st: StationState): StationState {
  return {
    ...st, inventory: { ...st.inventory }, targetInventory: { ...st.targetInventory },
    ...(st.produces ? { produces: { ...st.produces } } : {}),
    ...(st.consumes ? { consumes: { ...st.consumes } } : {}),
    ...(st.productionBuffer ? { productionBuffer: { ...st.productionBuffer } } : {}),
    ...(st.hirePool ? { hirePool: st.hirePool.map((c) => ({ ...c })) } : {}),
    ...(st.missionBoard ? { missionBoard: st.missionBoard.map(cloneOffer) } : {}),
  };
}

export function generateMissionBoard(
  station: StationState,
  allStations: readonly StationState[],
  diplomacy?: Readonly<Record<string, Readonly<Record<string, DiplomacyStanding>>>>,
  refreshCycle = 0,
): MissionOffer[] {
  const seed = hashStr(station.id) + refreshCycle * 131;
  const offers: MissionOffer[] = [];
  const factionName = getFactions().find((f) => f.id === station.factionId)?.name ?? station.factionId;

  // 1. 通缉猎杀合约
  const bpId = BOUNTY_BLUEPRINTS[seed % BOUNTY_BLUEPRINTS.length];
  const bpName = getBlueprintCatalog().find((b) => b.id === bpId)?.name ?? '精英海盗';
  const targetName = `${BOUNTY_CALLSIGNS[(seed >> 2) % BOUNTY_CALLSIGNS.length]} · ${bpName}`;
  const huntAngle = ((seed % 360) * Math.PI) / 180;
  const huntDist = 960 + (seed % 260);
  const huntX = Math.round(station.x + Math.cos(huntAngle) * huntDist);
  const huntY = Math.round(station.y + Math.sin(huntAngle) * huntDist);
  const huntCredits = bpId === 'pirate_carrier' ? 540 : bpId === 'pirate_rammer' ? 460 : 420;
  offers.push({
    id: `${station.id}_bounty_${refreshCycle}_0`, kind: 'bounty_hunt', factionId: station.factionId, originStationId: station.id,
    title: `通缉猎杀：${targetName}`,
    description: `在坐标 (${huntX}, ${huntY}) 附近击毁通缉目标「${targetName}」，返回任意空间站即可领赏。`,
    targetX: huntX, targetY: huntY, targetBlueprintId: bpId, targetName, reward: { credits: huntCredits, reputation: 15 },
  });

  // 2. 紧急加急运货合约
  const candidates = allStations.filter((s) => s.id !== station.id);
  const nonWar = candidates.filter((s) => diplomacy?.[station.factionId]?.[s.factionId] !== 'war');
  const pool = nonWar.length > 0 ? nonWar : candidates;
  if (pool.length > 0) {
    const dest = pool[seed % pool.length];
    const commodities = getCommodityCatalog();
    let bestCom = commodities[0];
    let lowestRatio = Number.POSITIVE_INFINITY;
    for (const c of commodities) {
      const ratio = (dest.inventory[c.id] ?? 0) / Math.max(1, dest.targetInventory[c.id] ?? 1);
      if (ratio < lowestRatio) { lowestRatio = ratio; bestCom = c; }
    }
    const qty = 4;
    const deliveryCredits = Math.round(getCommodityPrice(dest, bestCom.id).unitPrice * qty * 2.2) + 180;
    offers.push({
      id: `${station.id}_delivery_${refreshCycle}_1`, kind: 'urgent_delivery', factionId: dest.factionId, originStationId: station.id,
      title: `加急运货：${qty} 单位${bestCom.name}`,
      description: `在 180 秒内将 ${qty} 单位紧缺「${bestCom.name}」运抵【${dest.name}】并交付，享高额加急溢价。`,
      targetX: dest.x, targetY: dest.y, targetStationId: dest.id, commodityId: bestCom.id,
      requiredQuantity: qty, timeLimitSec: 180, reward: { credits: deliveryCredits, reputation: 12 },
    });
  }

  // 3. 战区清剿合约
  let warX = Math.round(station.x - Math.cos(huntAngle) * 1020), warY = Math.round(station.y - Math.sin(huntAngle) * 1020);
  let warTitle = `${factionName}边境清剿`;
  for (let i = 0; i < allStations.length; i++) {
    for (let j = i + 1; j < allStations.length; j++) {
      if (diplomacy?.[allStations[i].factionId]?.[allStations[j].factionId] === 'war') {
        warX = Math.round((allStations[i].x + allStations[j].x) * 0.5);
        warY = Math.round((allStations[i].y + allStations[j].y) * 0.5);
        warTitle = `战区清剿：${allStations[i].name}-${allStations[j].name}前线`;
        break;
      }
    }
  }
  const bonusModuleId = ADVANCED_REWARD_MODULES[seed % ADVANCED_REWARD_MODULES.length];
  const bonusModName = getModuleDef(bonusModuleId)?.name ?? bonusModuleId;
  offers.push({
    id: `${station.id}_warzone_${refreshCycle}_2`, kind: 'warzone_clear', factionId: station.factionId, originStationId: station.id,
    title: warTitle,
    description: `前往高危交战空域 (${warX}, ${warY}) 击毁 3 艘敌对舰船，额外奖赏「${bonusModName}」。`,
    targetX: warX, targetY: warY, requiredKills: 3, zoneRadius: 680,
    reward: { credits: 460, reputation: 18, bonusModuleId },
  });

  return offers;
}

export function ensureStationMissionBoard(
  station: StationState,
  allStations: readonly StationState[],
  diplomacy?: Readonly<Record<string, Readonly<Record<string, DiplomacyStanding>>>>,
  simTimeSec = 0,
): StationState {
  const hasBoard = Array.isArray(station.missionBoard) && station.missionBoard.length > 0;
  const due = simTimeSec >= (station.missionBoardRefreshAtSec ?? 0);
  if (hasBoard && !due) return cloneStation(station);

  const cycle = Math.floor(Math.max(0, simTimeSec) / MISSION_BOARD_REFRESH_SEC);
  const next = cloneStation(station);
  next.missionBoard = generateMissionBoard(station, allStations, diplomacy, cycle);
  next.missionBoardRefreshAtSec = (cycle + 1) * MISSION_BOARD_REFRESH_SEC;
  return next;
}

export function acceptMission(
  player: PlayerState,
  station: StationState,
  offerId: string,
  simTimeSec = 0,
): { success: boolean; reason?: 'mission_limit_reached' | 'not_found'; playerState: PlayerState; stationState: StationState; mission?: ActiveMission } {
  const active = player.activeMissions ?? [];
  if (active.length >= MAX_ACTIVE_MISSIONS) {
    return { success: false, reason: 'mission_limit_reached', playerState: clonePlayer(player), stationState: cloneStation(station) };
  }
  const board = station.missionBoard ?? [];
  const offer = board.find((o) => o.id === offerId);
  if (!offer) {
    return { success: false, reason: 'not_found', playerState: clonePlayer(player), stationState: cloneStation(station) };
  }

  const mission: ActiveMission = {
    ...cloneOffer(offer),
    status: 'active',
    acceptedAtSec: simTimeSec,
    ...(offer.timeLimitSec ? { expiresAtSec: simTimeSec + offer.timeLimitSec } : {}),
    progress: 0,
    goal: offer.kind === 'urgent_delivery' ? (offer.requiredQuantity ?? 1) : offer.kind === 'warzone_clear' ? (offer.requiredKills ?? 3) : 1,
  };
  const nextPlayer = clonePlayer(player);
  nextPlayer.activeMissions = [...(nextPlayer.activeMissions ?? []), mission];
  const nextStation = cloneStation(station);
  nextStation.missionBoard = board.filter((o) => o.id !== offerId).map(cloneOffer);
  return { success: true, playerState: nextPlayer, stationState: nextStation, mission };
}

export function abandonMission(player: PlayerState, missionId: string): { removed: boolean; playerState: PlayerState } {
  const next = clonePlayer(player);
  const before = next.activeMissions?.length ?? 0;
  next.activeMissions = (next.activeMissions ?? []).filter((m) => m.id !== missionId);
  return { removed: next.activeMissions.length < before, playerState: next };
}

export function tickActiveMissions(
  player: PlayerState,
  simTimeSec: number,
): { playerState: PlayerState; expired: ActiveMission[] } {
  const next = clonePlayer(player);
  const expired: ActiveMission[] = [];
  next.activeMissions = (next.activeMissions ?? []).map((m) => {
    if (m.status === 'active' && m.kind === 'urgent_delivery' && m.expiresAtSec !== undefined && simTimeSec > m.expiresAtSec) {
      const updated: ActiveMission = { ...m, status: 'expired' };
      expired.push(updated);
      return updated;
    }
    return m;
  });
  return { playerState: next, expired };
}

export function recordMissionKill(
  player: PlayerState,
  kill: { missionId?: string; x: number; y: number; victimFaction: CombatFaction },
): { playerState: PlayerState; newlyReady: ActiveMission[]; progressed: ActiveMission[] } {
  const next = clonePlayer(player);
  const newlyReady: ActiveMission[] = [];
  const progressed: ActiveMission[] = [];

  next.activeMissions = (next.activeMissions ?? []).map((m) => {
    if (m.status !== 'active') return m;
    if (m.kind === 'bounty_hunt' && kill.missionId === m.id) {
      const done: ActiveMission = { ...m, progress: m.goal, status: 'ready_to_claim' };
      newlyReady.push(done);
      return done;
    }
    if (m.kind === 'warzone_clear' && kill.victimFaction === 'pirate') {
      const dist = Math.hypot(kill.x - m.targetX, kill.y - m.targetY);
      if (dist <= (m.zoneRadius ?? 680) + 180) {
        const progress = Math.min(m.goal, m.progress + 1);
        const status = progress >= m.goal ? 'ready_to_claim' : 'active';
        const updated: ActiveMission = { ...m, progress, status };
        progressed.push(updated);
        if (status === 'ready_to_claim') newlyReady.push(updated);
        return updated;
      }
    }
    return m;
  });
  return { playerState: next, newlyReady, progressed };
}

export function claimMissionReward(
  player: PlayerState,
  station: StationState,
  missionId: string,
  simTimeSec = 0,
): {
  success: boolean;
  reason?: 'not_found' | 'expired' | 'not_ready' | 'wrong_station' | 'insufficient_cargo';
  playerState: PlayerState;
  stationState: StationState;
  mission?: ActiveMission;
} {
  const mission = (player.activeMissions ?? []).find((m) => m.id === missionId);
  const fail = (reason: 'not_found' | 'expired' | 'not_ready' | 'wrong_station' | 'insufficient_cargo') => ({
    success: false,
    reason,
    playerState: clonePlayer(player),
    stationState: cloneStation(station),
  });
  if (!mission) return fail('not_found');
  const nextPlayer = clonePlayer(player);
  const nextStation = cloneStation(station);
  if (mission.kind === 'urgent_delivery') {
    if (mission.status === 'expired' || (mission.expiresAtSec !== undefined && simTimeSec > mission.expiresAtSec)) return fail('expired');
    if (station.id !== mission.targetStationId) return fail('wrong_station');
    const comId = mission.commodityId ?? '', qty = mission.requiredQuantity ?? 1, held = nextPlayer.cargo[comId] ?? 0;
    if (held < qty) return fail('insufficient_cargo');
    if (held - qty > 0) nextPlayer.cargo[comId] = held - qty; else delete nextPlayer.cargo[comId];
    nextStation.inventory[comId] = (nextStation.inventory[comId] ?? 0) + qty;
  } else if (mission.status !== 'ready_to_claim') {
    return fail('not_ready');
  }
  nextPlayer.credits += mission.reward.credits;
  nextPlayer.reputation[mission.factionId] = clampRep((nextPlayer.reputation[mission.factionId] ?? 0) + mission.reward.reputation);
  if (mission.reward.bonusModuleId) nextPlayer.moduleWarehouse[mission.reward.bonusModuleId] = (nextPlayer.moduleWarehouse[mission.reward.bonusModuleId] ?? 0) + 1;
  nextPlayer.activeMissions = (nextPlayer.activeMissions ?? []).filter((m) => m.id !== missionId);
  nextPlayer.completedMissionCount = (nextPlayer.completedMissionCount ?? 0) + 1;
  return { success: true, playerState: nextPlayer, stationState: nextStation, mission };
}

const VALID_KINDS = new Set(['bounty_hunt', 'urgent_delivery', 'warzone_clear']);
const VALID_STATUSES = new Set(['active', 'ready_to_claim', 'expired']);
const isRec = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
const isNum = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);

export function isValidMissionOffer(v: unknown): boolean {
  if (!isRec(v) || typeof v.id !== 'string' || typeof v.kind !== 'string' || !VALID_KINDS.has(v.kind)) return false;
  if (typeof v.factionId !== 'string' || typeof v.originStationId !== 'string' || typeof v.title !== 'string' || typeof v.description !== 'string') return false;
  if (!isNum(v.targetX) || !isNum(v.targetY) || !isRec(v.reward) || !isNum(v.reward.credits) || !isNum(v.reward.reputation)) return false;
  if (v.commodityId !== undefined && !getCommodityDef(String(v.commodityId))) return false;
  if (v.reward.bonusModuleId !== undefined && !getModuleDef(String(v.reward.bonusModuleId))) return false;
  return true;
}

export function isValidActiveMission(v: unknown): boolean {
  return isValidMissionOffer(v) && isRec(v) && typeof v.status === 'string' && VALID_STATUSES.has(v.status)
    && isNum(v.acceptedAtSec) && isNum(v.progress) && isNum(v.goal);
}
