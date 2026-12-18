import { getCommodityDef, getFactions } from './economy';
import { BASE_CLAIM_COST, BASE_UPGRADE_COSTS, PLAYER_BASE_FACTION_ID } from './playerBase';
import { getModuleDef } from './shipGrid';
import type {
  AmbitionId,
  AmbitionProgress,
  AmbitionSnapshot,
  PlayerBaseState,
  PlayerState,
  StationState,
} from './types';

export const TRADE_CHARTER_COST = 2500;
export const TYCOON_REQUIRED_CHARTERS = 3;
export const TYCOON_REQUIRED_NET_WORTH = 15000;
export const WARLORD_REQUIRED_STATIONS = 4;
export const HUNTER_REQUIRED_KEYS = 3;
export const KINGMAKER_REQUIRED_REP = 80;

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

export function computePlayerNetWorth(
  player: PlayerState,
  playerBase?: PlayerBaseState | null,
): number {
  let total = Math.max(0, Math.round(player.credits));

  const addCargo = (cargo: Readonly<Record<string, number>> | undefined) => {
    if (!cargo) return;
    for (const [id, qty] of Object.entries(cargo)) {
      if (qty > 0) total += qty * (getCommodityDef(id)?.basePrice ?? 0);
    }
  };
  addCargo(player.cargo);
  addCargo(playerBase?.storedCargo);

  for (const cell of player.shipCells) {
    total += getModuleDef(cell.moduleId)?.cost ?? 0;
  }
  const addModules = (mods: Readonly<Record<string, number>> | undefined) => {
    if (!mods) return;
    for (const [id, qty] of Object.entries(mods)) {
      if (qty > 0) total += qty * (getModuleDef(id)?.cost ?? 0);
    }
  };
  addModules(player.moduleWarehouse);
  addModules(playerBase?.storedModules);
  for (const hangarShip of playerBase?.hangarShips ?? []) {
    for (const cell of hangarShip.cells) {
      total += getModuleDef(cell.moduleId)?.cost ?? 0;
    }
  }

  total += (player.tradeCharterStationIds?.length ?? 0) * TRADE_CHARTER_COST;
  if (playerBase?.claimed) {
    total += BASE_CLAIM_COST;
    if (playerBase.level >= 2) total += BASE_UPGRADE_COSTS[2] ?? 2800;
    if (playerBase.level >= 3) total += BASE_UPGRADE_COSTS[3] ?? 5200;
  }

  return Math.round(total);
}

export function buyStationTradeCharter(
  player: PlayerState,
  station: StationState,
): {
  success: boolean;
  reason?: 'not_available' | 'already_owned' | 'insufficient_credits';
  cost: number;
  playerState: PlayerState;
} {
  if (station.factionId === 'black_market' || station.factionId === PLAYER_BASE_FACTION_ID) {
    return { success: false, reason: 'not_available', cost: 0, playerState: clonePlayer(player) };
  }
  const owned = player.tradeCharterStationIds ?? [];
  if (owned.includes(station.id)) {
    return { success: false, reason: 'already_owned', cost: 0, playerState: clonePlayer(player) };
  }
  if (player.credits < TRADE_CHARTER_COST) {
    return { success: false, reason: 'insufficient_credits', cost: TRADE_CHARTER_COST, playerState: clonePlayer(player) };
  }
  const next = clonePlayer(player);
  next.credits -= TRADE_CHARTER_COST;
  next.tradeCharterStationIds = [...owned, station.id];
  return { success: true, cost: TRADE_CHARTER_COST, playerState: next };
}

export function grantStargateKey(player: PlayerState): {
  granted: boolean;
  count: number;
  playerState: PlayerState;
} {
  const current = Math.max(0, player.stargateKeys ?? 0);
  if (current >= HUNTER_REQUIRED_KEYS) {
    return { granted: false, count: current, playerState: clonePlayer(player) };
  }
  const next = clonePlayer(player);
  next.stargateKeys = current + 1;
  return { granted: true, count: next.stargateKeys, playerState: next };
}

export function applyPlayerStationSiegeDamage(
  station: StationState,
  damage: number,
): { station: StationState; garrisonDepleted: boolean } {
  const maxGarrison = station.maxGarrison ?? 100;
  const current = station.garrisonStrength ?? maxGarrison;
  const nextGarrison = Math.max(0, Math.round((current - Math.max(0, damage)) * 10) / 10);
  return {
    station: {
      ...station,
      inventory: { ...station.inventory },
      targetInventory: { ...station.targetInventory },
      garrisonStrength: nextGarrison,
      maxGarrison,
    },
    garrisonDepleted: nextGarrison <= 0,
  };
}

export function captureStationForPlayer(station: StationState): StationState {
  const maxGarrison = station.maxGarrison ?? 100;
  const nextInventory: Record<string, number> = {};
  for (const [k, v] of Object.entries(station.inventory)) {
    nextInventory[k] = Math.max(0, Math.floor(v * 0.7));
  }
  return {
    ...station,
    factionId: PLAYER_BASE_FACTION_ID,
    garrisonStrength: Math.round(maxGarrison * 0.6),
    maxGarrison,
    supplyRatio: 0.55,
    inventory: nextInventory,
    targetInventory: { ...station.targetInventory },
  };
}

export function countPlayerControlledStations(
  stations: readonly StationState[],
  playerBase?: PlayerBaseState | null,
): number {
  const capturedCount = stations.filter((s) => s.factionId === PLAYER_BASE_FACTION_ID).length;
  return capturedCount + (playerBase?.claimed ? 1 : 0);
}

export function evaluateAmbitions(
  player: PlayerState,
  stations: readonly StationState[],
  playerBase?: PlayerBaseState | null,
): { snapshot: AmbitionSnapshot; newlyAchieved: AmbitionProgress[] } {
  const netWorth = computePlayerNetWorth(player, playerBase);
  const charters = player.tradeCharterStationIds?.length ?? 0;
  const controlled = countPlayerControlledStations(stations, playerBase);
  const baseLevel = playerBase?.claimed ? playerBase.level : 0;
  const keys = Math.min(HUNTER_REQUIRED_KEYS, Math.max(0, player.stargateKeys ?? 0));
  const bossDone = Boolean(player.bossDefeated);

  const tycoonAchieved = charters >= TYCOON_REQUIRED_CHARTERS && netWorth >= TYCOON_REQUIRED_NET_WORTH;
  const tycoonProgress = Math.min(
    1,
    0.5 * Math.min(1, charters / TYCOON_REQUIRED_CHARTERS) + 0.5 * Math.min(1, netWorth / TYCOON_REQUIRED_NET_WORTH),
  );

  const warlordAchieved = baseLevel >= 3 && controlled >= WARLORD_REQUIRED_STATIONS;
  const warlordProgress = Math.min(
    1,
    0.4 * Math.min(1, baseLevel / 3) + 0.6 * Math.min(1, controlled / WARLORD_REQUIRED_STATIONS),
  );

  const hunterAchieved = keys >= HUNTER_REQUIRED_KEYS && bossDone;
  const hunterProgress = Math.min(1, 0.6 * Math.min(1, keys / HUNTER_REQUIRED_KEYS) + 0.4 * (bossDone ? 1 : 0));

  const majorityTarget = Math.floor(stations.length / 2) + 1;
  const factions = getFactions();
  let bestNpcProgress = 0;
  let kingmakerAchieved = false;
  let kingmakerBestSummary = '未绑定核心盟友派系';
  let kingmakerHint = `在某 NPC 派系声望达到 ${KINGMAKER_REQUIRED_REP} 并助其掌控 ${majorityTarget} 座空间站`;

  for (const fac of factions) {
    const ownedCount = stations.filter((s) => s.factionId === fac.id).length;
    const rep = player.reputation[fac.id] ?? 0;
    const score = 0.55 * Math.min(1, ownedCount / Math.max(1, majorityTarget)) + 0.45 * Math.min(1, Math.max(0, rep) / KINGMAKER_REQUIRED_REP);
    const done = stations.length > 0 && ownedCount >= majorityTarget && rep >= KINGMAKER_REQUIRED_REP;
    if (done) kingmakerAchieved = true;
    if (score >= bestNpcProgress) {
      bestNpcProgress = score;
      kingmakerBestSummary = `${fac.name}：据点 ${ownedCount}/${majorityTarget} · 声望 ${Math.round(rep)}/${KINGMAKER_REQUIRED_REP}`;
      if (!done) {
        kingmakerHint =
          rep < KINGMAKER_REQUIRED_REP
            ? `提升${fac.name}声望至 ${KINGMAKER_REQUIRED_REP}（护航/悬赏），并协助夺取据点`
            : `协助${fac.name}扩张至 ${majorityTarget} 座空间站`;
      }
    }
  }

  const routes: AmbitionProgress[] = [
    {
      id: 'tycoon',
      title: '星际大财阀',
      subtitle: '商业路线 · 垄断星域命脉',
      epithet: '星域巨贾',
      achieved: tycoonAchieved,
      progress: tycoonProgress,
      summary: `贸易特许权 ${charters}/${TYCOON_REQUIRED_CHARTERS} · 总资产 ${netWorth}/${TYCOON_REQUIRED_NET_WORTH} CR`,
      nextHint: tycoonAchieved
        ? '商业霸权已达成，可继续无尽跑商！'
        : charters < TYCOON_REQUIRED_CHARTERS
          ? `停靠空间站市场购买贸易特许权（${TRADE_CHARTER_COST} CR/座）`
          : `继续跑商或搜刮积累总资产至 ${TYCOON_REQUIRED_NET_WORTH} CR`,
    },
    {
      id: 'warlord',
      title: '自立军阀',
      subtitle: '征服路线 · 建立私人星际政权',
      epithet: '星海霸主',
      achieved: warlordAchieved,
      progress: warlordProgress,
      summary: `母港等级 Lv.${baseLevel}/3 · 掌控据点 ${controlled}/${WARLORD_REQUIRED_STATIONS}`,
      nextHint: warlordAchieved
        ? '私人政权已称霸星域！'
        : baseLevel < 3
          ? '占领中环废弃前哨并将私人母港升级至 Lv.3'
          : `武装舰队围攻敌对空间站，清空驻防后占领至少 ${WARLORD_REQUIRED_STATIONS} 座据点（含母港）`,
    },
    {
      id: 'hunter',
      title: '深空猎人',
      subtitle: '搜打撤路线 · 终结失落星冢',
      epithet: '深空传奇',
      achieved: hunterAchieved,
      progress: hunterProgress,
      summary: `星门密钥 ${keys}/${HUNTER_REQUIRED_KEYS} · 海盗母舰 ${bossDone ? '已击毁' : '未击毁'}`,
      nextHint: hunterAchieved
        ? '深渊禁区已被肃清，传奇响彻星海！'
        : keys < HUNTER_REQUIRED_KEYS
          ? '探索外环遗迹/矿带或击毁外环精英海盗收集 3 枚远古星门密钥'
          : '集结僚机前往西南外环「失落星冢」击毁深渊巨鲸号母舰',
    },
    {
      id: 'kingmaker',
      title: '幕后黑手',
      subtitle: '外交权谋路线 · 扶持傀儡霸主',
      epithet: '星域执棋者',
      achieved: kingmakerAchieved,
      progress: kingmakerAchieved ? 1 : Math.min(0.99, bestNpcProgress),
      summary: kingmakerBestSummary,
      nextHint: kingmakerAchieved ? '星域霸主已在你的幕后操盘下诞生！' : kingmakerHint,
    },
  ];

  const prevAchieved = new Set(player.achievedAmbitions ?? []);
  const newlyAchieved = routes.filter((r) => r.achieved && !prevAchieved.has(r.id));
  const achievedIds = Array.from(new Set([...prevAchieved, ...routes.filter((r) => r.achieved).map((r) => r.id)]));

  return {
    snapshot: {
      routes,
      netWorth,
      playerControlledStations: controlled,
      stargateKeys: keys,
      tradeCharters: charters,
      playTimeSec: Math.round(player.playTimeSec ?? 0),
      totalKills: Math.round(player.totalKills ?? 0),
      achievedIds,
    },
    newlyAchieved,
  };
}

export function recordAchievedAmbitions(player: PlayerState, ids: readonly AmbitionId[]): PlayerState {
  const next = clonePlayer(player);
  const merged = new Set<AmbitionId>([...(next.achievedAmbitions ?? []), ...ids]);
  next.achievedAmbitions = Array.from(merged);
  return next;
}
