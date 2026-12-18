import { migrateStationList } from './economy';
import { isValidActiveMission, isValidMissionOffer } from './missions';
import { getModuleDef } from './shipGrid';
import type { HullTier, SavedGameData } from './types';
import { inferMinHullTier } from './workshop';

export const SAVE_STORAGE_KEY = 'xhshk_save_v1';
export const SAVE_EXPORT_FORMAT = 'xhshk_save_export';

export interface StorageLike {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem(key: string): void;
}

function resolveDefaultStorage(): StorageLike | undefined {
  try {
    const candidate = (globalThis as { localStorage?: StorageLike }).localStorage;
    if (
      candidate &&
      typeof candidate.getItem === 'function' &&
      typeof candidate.setItem === 'function' &&
      typeof candidate.removeItem === 'function'
    ) {
      return candidate;
    }
  } catch {
    return undefined;
  }
  return undefined;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isFiniteNumber(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value);
}

function isValidNumberRecord(value: unknown): value is Record<string, number> {
  if (!isRecord(value)) return false;
  for (const val of Object.values(value)) {
    if (!isFiniteNumber(val)) return false;
  }
  return true;
}

function isValidSavedBlueprint(bp: unknown): boolean {
  if (
    !isRecord(bp) ||
    typeof bp.id !== 'string' ||
    bp.id.trim().length === 0 ||
    typeof bp.name !== 'string' ||
    bp.name.trim().length === 0 ||
    !isFiniteNumber(bp.createdAt) ||
    bp.createdAt < 0 ||
    !Array.isArray(bp.cells) ||
    bp.cells.length === 0
  ) {
    return false;
  }

  const seenCoords = new Set<string>();
  let hasValidCore = false;

  for (const cell of bp.cells) {
    if (
      !isRecord(cell) ||
      !Number.isInteger(cell.gx) ||
      !Number.isInteger(cell.gy) ||
      typeof cell.moduleId !== 'string'
    ) {
      return false;
    }
    const def = getModuleDef(cell.moduleId);
    if (!def) return false;
    const key = `${cell.gx},${cell.gy}`;
    if (seenCoords.has(key)) return false;
    seenCoords.add(key);

    if (cell.gx === 0 && cell.gy === 0) {
      if (def.category !== 'core') return false;
      hasValidCore = true;
    } else if (def.category === 'core') {
      return false;
    }
  }
  return hasValidCore;
}

function isValidShipCells(cells: unknown): boolean {
  if (!Array.isArray(cells) || cells.length === 0) return false;
  const hasValidCore = cells.some(
    (cell) =>
      isRecord(cell) &&
      cell.gx === 0 &&
      cell.gy === 0 &&
      typeof cell.moduleId === 'string' &&
      isFiniteNumber(cell.hp) &&
      cell.hp > 0 &&
      Boolean(getModuleDef(cell.moduleId)),
  );
  if (!hasValidCore) return false;

  for (const cell of cells) {
    if (
      !isRecord(cell) ||
      !Number.isInteger(cell.gx) ||
      !Number.isInteger(cell.gy) ||
      typeof cell.moduleId !== 'string' ||
      !isFiniteNumber(cell.hp) ||
      !getModuleDef(cell.moduleId)
    ) {
      return false;
    }
  }
  return true;
}

const VALID_MODIFIER_KINDS = new Set(['solar_storm', 'rare_module_sale', 'tariff_boom', 'tariff_blockade']);

function isValidPlayerDiplomacy(val: unknown): boolean {
  if (!isRecord(val)) return false;
  for (const entry of Object.values(val)) {
    if (!isRecord(entry) || typeof entry.status !== 'string' || !VALID_STANDINGS.has(entry.status)) return false;
    if (entry.truceUntilSec !== undefined && !isFiniteNumber(entry.truceUntilSec)) return false;
    if (entry.tradePact !== undefined && typeof entry.tradePact !== 'boolean') return false;
    if (entry.militaryAlliance !== undefined && typeof entry.militaryAlliance !== 'boolean') return false;
    if (entry.warLosses !== undefined && (!isFiniteNumber(entry.warLosses) || entry.warLosses < 0)) return false;
    if (entry.lastSupportCallSec !== undefined && !isFiniteNumber(entry.lastSupportCallSec)) return false;
  }
  return true;
}

function isValidEventModifier(m: unknown): boolean {
  return (
    isRecord(m) &&
    typeof m.id === 'string' &&
    typeof m.kind === 'string' &&
    VALID_MODIFIER_KINDS.has(m.kind) &&
    typeof m.label === 'string' &&
    isFiniteNumber(m.expiresAtSec) &&
    (m.factionId === undefined || typeof m.factionId === 'string') &&
    (m.stationId === undefined || typeof m.stationId === 'string') &&
    (m.shieldRechargeMultiplier === undefined || isFiniteNumber(m.shieldRechargeMultiplier)) &&
    (m.rareDropMultiplier === undefined || isFiniteNumber(m.rareDropMultiplier)) &&
    (m.moduleDiscount === undefined || isFiniteNumber(m.moduleDiscount)) &&
    (m.priceMultiplier === undefined || isFiniteNumber(m.priceMultiplier))
  );
}

const VALID_FLEET_ROLES = new Set(['convoy', 'patrol', 'invasion', 'pirate']);
const VALID_STANDINGS = new Set(['allied', 'neutral', 'hostile', 'war']);
const VALID_PERSONALITIES = new Set(['aggressive', 'defensive', 'scavenger']);
const VALID_ORDERS = new Set(['escort', 'focus', 'guard']);
const VALID_STATION_ROLES = new Set(['capital', 'industry', 'outpost']);
const VALID_POI_KINDS = new Set(['wreck_graveyard', 'sos_distress', 'black_market', 'rare_asteroids']);
const VALID_RINGS = new Set(['inner', 'mid', 'outer']);
const VALID_AMBITIONS = new Set(['tycoon', 'warlord', 'hunter', 'kingmaker']);

function isValidPoi(p: unknown): boolean {
  return (
    isRecord(p) &&
    typeof p.id === 'string' &&
    typeof p.kind === 'string' &&
    VALID_POI_KINDS.has(p.kind) &&
    isFiniteNumber(p.x) &&
    isFiniteNumber(p.y) &&
    typeof p.ring === 'string' &&
    VALID_RINGS.has(p.ring) &&
    typeof p.discovered === 'boolean' &&
    typeof p.cleared === 'boolean' &&
    isFiniteNumber(p.seed) &&
    (p.respawnAtSec === undefined || isFiniteNumber(p.respawnAtSec))
  );
}

function isValidPlayerBase(b: unknown): boolean {
  if (
    !isRecord(b) ||
    typeof b.id !== 'string' ||
    !isFiniteNumber(b.x) ||
    !isFiniteNumber(b.y) ||
    typeof b.claimed !== 'boolean' ||
    typeof b.garrisonCleared !== 'boolean' ||
    typeof b.name !== 'string' ||
    !isFiniteNumber(b.level) ||
    !Number.isInteger(b.level) ||
    b.level < 1 ||
    b.level > 3 ||
    typeof b.autoConvoyEnabled !== 'boolean' ||
    !isFiniteNumber(b.convoyCooldownSec) ||
    !isValidNumberRecord(b.storedCargo) ||
    !isValidNumberRecord(b.storedModules) ||
    !isFiniteNumber(b.totalDividendEarned)
  ) {
    return false;
  }
  if (b.activeConvoy !== null) {
    const c = b.activeConvoy;
    if (
      !isRecord(c) ||
      typeof c.id !== 'string' ||
      typeof c.targetStationId !== 'string' ||
      typeof c.targetStationName !== 'string' ||
      !isFiniteNumber(c.x) ||
      !isFiniteNumber(c.y) ||
      typeof c.returning !== 'boolean' ||
      !isFiniteNumber(c.payoutCredits) ||
      typeof c.distressActive !== 'boolean' ||
      !isFiniteNumber(c.hpRatio)
    ) {
      return false;
    }
  }
  if (b.hangarShips !== undefined) {
    if (
      !Array.isArray(b.hangarShips) ||
      !b.hangarShips.every(
        (s) =>
          isRecord(s) &&
          typeof s.id === 'string' &&
          typeof s.name === 'string' &&
          isFiniteNumber(s.storedAt) &&
          isValidShipCells(s.cells),
      )
    ) {
      return false;
    }
  }
  return true;
}

function isValidHireCandidate(cand: unknown): boolean {
  return (
    isRecord(cand) &&
    typeof cand.id === 'string' &&
    typeof cand.callsign === 'string' &&
    typeof cand.blueprintId === 'string' &&
    isFiniteNumber(cand.hireCost) &&
    cand.hireCost >= 0 &&
    isFiniteNumber(cand.upkeepCost) &&
    cand.upkeepCost >= 0 &&
    typeof cand.personality === 'string' &&
    VALID_PERSONALITIES.has(cand.personality)
  );
}

function isValidWingman(w: unknown): boolean {
  return (
    isRecord(w) &&
    typeof w.id === 'string' &&
    typeof w.callsign === 'string' &&
    typeof w.blueprintId === 'string' &&
    typeof w.personality === 'string' &&
    VALID_PERSONALITIES.has(w.personality) &&
    isFiniteNumber(w.upkeepCost) &&
    w.upkeepCost >= 0 &&
    isFiniteNumber(w.morale) &&
    w.morale >= 0 &&
    w.morale <= 100 &&
    isFiniteNumber(w.missedPayments) &&
    Number.isInteger(w.missedPayments) &&
    w.missedPayments >= 0 &&
    isValidShipCells(w.shipCells)
  );
}

function isValidWorldSim(sim: unknown): boolean {
  if (!isRecord(sim)) return false;
  if (
    !isFiniteNumber(sim.simTimeSec) ||
    !isFiniteNumber(sim.nextFleetSeq) ||
    !isFiniteNumber(sim.dispatchCooldownSec) ||
    !Array.isArray(sim.fleets) ||
    !isRecord(sim.diplomacy)
  ) {
    return false;
  }
  if (sim.invasionCooldownSec !== undefined && !isFiniteNumber(sim.invasionCooldownSec)) {
    return false;
  }

  for (const fleet of sim.fleets) {
    if (
      !isRecord(fleet) ||
      typeof fleet.id !== 'string' ||
      typeof fleet.factionId !== 'string' ||
      typeof fleet.role !== 'string' ||
      !VALID_FLEET_ROLES.has(fleet.role) ||
      !isFiniteNumber(fleet.x) ||
      !isFiniteNumber(fleet.y) ||
      !isFiniteNumber(fleet.vx) ||
      !isFiniteNumber(fleet.vy) ||
      !isFiniteNumber(fleet.speed) ||
      typeof fleet.originStationId !== 'string' ||
      typeof fleet.targetStationId !== 'string' ||
      !isValidNumberRecord(fleet.cargo) ||
      typeof fleet.hydrated !== 'boolean' ||
      !Array.isArray(fleet.ships) ||
      (fleet.strength !== undefined && !isFiniteNumber(fleet.strength))
    ) {
      return false;
    }
    for (const ship of fleet.ships) {
      if (
        !isRecord(ship) ||
        typeof ship.id !== 'string' ||
        typeof ship.blueprintId !== 'string' ||
        typeof ship.name !== 'string' ||
        (ship.role !== 'lead' && ship.role !== 'escort') ||
        !isFiniteNumber(ship.offsetX) ||
        !isFiniteNumber(ship.offsetY) ||
        !isValidShipCells(ship.cells)
      ) {
        return false;
      }
    }
  }

  for (const row of Object.values(sim.diplomacy)) {
    if (!isRecord(row)) return false;
    for (const standing of Object.values(row)) {
      if (typeof standing !== 'string' || !VALID_STANDINGS.has(standing)) {
        return false;
      }
    }
  }

  if (sim.diplomacyMatrix !== undefined) {
    if (!isRecord(sim.diplomacyMatrix)) return false;
    for (const row of Object.values(sim.diplomacyMatrix)) {
      if (!isRecord(row)) return false;
      for (const rel of Object.values(row)) {
        if (
          !isRecord(rel) ||
          !isFiniteNumber(rel.relation) ||
          rel.relation < -100 ||
          rel.relation > 100 ||
          typeof rel.status !== 'string' ||
          !VALID_STANDINGS.has(rel.status) ||
          !isFiniteNumber(rel.warExhaustion) ||
          rel.warExhaustion < 0
        ) {
          return false;
        }
      }
    }
  }
  return true;
}

export function serializeGameState(data: SavedGameData): string {
  return JSON.stringify(data);
}

export function deserializeGameState(raw: string | null): SavedGameData | null {
  if (!raw) return null;
  try {
    const parsed: unknown = JSON.parse(raw);
    if (!isRecord(parsed) || parsed.version !== 1 || !isFiniteNumber(parsed.savedAt)) {
      return null;
    }

    const { playerState, shipPosition, stations } = parsed;
    if (!isRecord(playerState) || !isFiniteNumber(playerState.credits) || !isValidShipCells(playerState.shipCells)) {
      return null;
    }
    if (playerState.wingmanOrder !== undefined && (typeof playerState.wingmanOrder !== 'string' || !VALID_ORDERS.has(playerState.wingmanOrder))) {
      return null;
    }
    if (playerState.wingmen !== undefined && (!Array.isArray(playerState.wingmen) || !playerState.wingmen.every(isValidWingman))) {
      return null;
    }
    if (playerState.activeMissions !== undefined && (!Array.isArray(playerState.activeMissions) || !playerState.activeMissions.every(isValidActiveMission))) {
      return null;
    }
    if (playerState.completedMissionCount !== undefined && !isFiniteNumber(playerState.completedMissionCount)) return null;
    if (playerState.bossDefeated !== undefined && typeof playerState.bossDefeated !== 'boolean') return null;
    if (
      playerState.hullTier !== undefined &&
      (!isFiniteNumber(playerState.hullTier) || !Number.isInteger(playerState.hullTier) || playerState.hullTier < 1 || playerState.hullTier > 4)
    ) {
      return null;
    }
    if (
      playerState.stargateKeys !== undefined &&
      (!isFiniteNumber(playerState.stargateKeys) || !Number.isInteger(playerState.stargateKeys) || playerState.stargateKeys < 0)
    ) {
      return null;
    }
    if (
      playerState.tradeCharterStationIds !== undefined &&
      (!Array.isArray(playerState.tradeCharterStationIds) || !playerState.tradeCharterStationIds.every((id) => typeof id === 'string'))
    ) {
      return null;
    }
    if (
      playerState.achievedAmbitions !== undefined &&
      (!Array.isArray(playerState.achievedAmbitions) ||
        !playerState.achievedAmbitions.every((id) => typeof id === 'string' && VALID_AMBITIONS.has(id)))
    ) {
      return null;
    }
    if (playerState.playTimeSec !== undefined && (!isFiniteNumber(playerState.playTimeSec) || playerState.playTimeSec < 0)) return null;
    if (
      playerState.totalKills !== undefined &&
      (!isFiniteNumber(playerState.totalKills) || !Number.isInteger(playerState.totalKills) || playerState.totalKills < 0)
    ) {
      return null;
    }
    if (
      playerState.savedBlueprints !== undefined &&
      (!Array.isArray(playerState.savedBlueprints) || !playerState.savedBlueprints.every(isValidSavedBlueprint))
    ) {
      return null;
    }
    if (playerState.playerDiplomacy !== undefined && !isValidPlayerDiplomacy(playerState.playerDiplomacy)) {
      return null;
    }
    if (
      playerState.activeEventModifiers !== undefined &&
      (!Array.isArray(playerState.activeEventModifiers) || !playerState.activeEventModifiers.every(isValidEventModifier))
    ) {
      return null;
    }
    if (!isRecord(shipPosition) || !isFiniteNumber(shipPosition.x) || !isFiniteNumber(shipPosition.y)) {
      return null;
    }
    if (!Array.isArray(stations) || stations.length === 0) {
      return null;
    }

    for (const st of stations) {
      if (
        !isRecord(st) ||
        typeof st.id !== 'string' ||
        typeof st.name !== 'string' ||
        typeof st.factionId !== 'string' ||
        !isFiniteNumber(st.x) ||
        !isFiniteNumber(st.y) ||
        !isValidNumberRecord(st.inventory) ||
        !isValidNumberRecord(st.targetInventory)
      ) {
        return null;
      }
      if (st.stationType !== undefined && (typeof st.stationType !== 'string' || !VALID_STATION_ROLES.has(st.stationType))) return null;
      if (st.shopModules !== undefined && (!Array.isArray(st.shopModules) || !st.shopModules.every((id) => typeof id === 'string'))) return null;
      if (st.garrisonStrength !== undefined && !isFiniteNumber(st.garrisonStrength)) return null;
      if (st.maxGarrison !== undefined && !isFiniteNumber(st.maxGarrison)) return null;
      if (st.supplyRatio !== undefined && !isFiniteNumber(st.supplyRatio)) return null;
      if (st.produces !== undefined && !isValidNumberRecord(st.produces)) return null;
      if (st.consumes !== undefined && !isValidNumberRecord(st.consumes)) return null;
      if (st.productionBuffer !== undefined && !isValidNumberRecord(st.productionBuffer)) return null;
      if (st.hirePoolRefreshAtSec !== undefined && !isFiniteNumber(st.hirePoolRefreshAtSec)) return null;
      if (st.hirePool !== undefined && (!Array.isArray(st.hirePool) || !st.hirePool.every(isValidHireCandidate))) return null;
      if (st.missionBoardRefreshAtSec !== undefined && !isFiniteNumber(st.missionBoardRefreshAtSec)) return null;
      if (st.missionBoard !== undefined && (!Array.isArray(st.missionBoard) || !st.missionBoard.every(isValidMissionOffer))) return null;
    }

    if (parsed.lastDockedStationName !== undefined && typeof parsed.lastDockedStationName !== 'string') {
      return null;
    }
    if (parsed.worldSim !== undefined && !isValidWorldSim(parsed.worldSim)) {
      return null;
    }
    if (parsed.pois !== undefined && (!Array.isArray(parsed.pois) || !parsed.pois.every(isValidPoi))) {
      return null;
    }
    if (parsed.playerBase !== undefined && !isValidPlayerBase(parsed.playerBase)) {
      return null;
    }

    return parsed as unknown as SavedGameData;
  } catch {
    return null;
  }
}

export interface SaveSummary {
  exists: boolean;
  savedAt?: number;
  stationName?: string;
  credits?: number;
}

export function saveGameState(data: SavedGameData, storage: StorageLike | undefined = resolveDefaultStorage()): boolean {
  if (!storage || !isValidShipCells(data.playerState?.shipCells)) return false;
  try {
    storage.setItem(SAVE_STORAGE_KEY, serializeGameState(data));
    return true;
  } catch {
    return false;
  }
}

export function migrateSavedGameData(data: SavedGameData): SavedGameData {
  const inferredTier = inferMinHullTier(data.playerState.shipCells, data.playerState.wingmen?.length ?? 0);
  const currentTier = data.playerState.hullTier;
  let nextPlayer = data.playerState;
  if (currentTier !== undefined) {
    const unlockedTier = Math.max(currentTier, inferredTier) as HullTier;
    if (unlockedTier !== currentTier) {
      nextPlayer = { ...data.playerState, hullTier: unlockedTier };
    }
  } else if (inferredTier > 1) {
    nextPlayer = { ...data.playerState, hullTier: inferredTier };
  }

  return {
    ...data,
    playerState: nextPlayer,
    stations: migrateStationList(data.stations),
  };
}

export function computeSaveChecksum(text: string): string {
  let hash = 2166136261;
  for (let i = 0; i < text.length; i++) {
    hash ^= text.charCodeAt(i);
    hash = Math.imul(hash, 16777619) >>> 0;
  }
  return hash.toString(16).padStart(8, '0');
}

export function exportSaveString(data: SavedGameData): string {
  const payloadJson = JSON.stringify(data);
  return JSON.stringify({
    format: SAVE_EXPORT_FORMAT,
    schemaVersion: 1,
    exportedAt: Date.now(),
    checksum: computeSaveChecksum(payloadJson),
    payload: data,
  });
}

export function parseAndValidateSave(
  rawText: string,
): { ok: true; data: SavedGameData } | { ok: false; error: string } {
  const trimmed = rawText.trim();
  if (!trimmed) {
    return { ok: false, error: '存档内容为空，请粘贴存档码或选择 .json 文件。' };
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(trimmed);
  } catch {
    return { ok: false, error: 'JSON 格式解析失败，存档文本可能已被截断或损坏。' };
  }

  if (!isRecord(parsed)) {
    return { ok: false, error: '存档结构无效：根节点必须是 JSON 对象。' };
  }

  let candidateRaw: string;
  if (parsed.format === SAVE_EXPORT_FORMAT) {
    if (parsed.schemaVersion !== 1 || !isRecord(parsed.payload) || typeof parsed.checksum !== 'string') {
      return { ok: false, error: '导出存档封装格式不完整或版本不支持。' };
    }
    const serializedPayload = JSON.stringify(parsed.payload);
    if (computeSaveChecksum(serializedPayload) !== parsed.checksum) {
      return { ok: false, error: '存档校验和验证失败，文本已被篡改或存在字符缺失。' };
    }
    candidateRaw = serializedPayload;
  } else {
    candidateRaw = JSON.stringify(parsed);
  }

  const validated = deserializeGameState(candidateRaw);
  if (!validated) {
    return { ok: false, error: '存档核心字段校验失败（飞船核心模块、空间站或版本不合法）。' };
  }

  return { ok: true, data: migrateSavedGameData(validated) };
}

export function loadGameState(storage: StorageLike | undefined = resolveDefaultStorage()): SavedGameData | null {
  if (!storage) return null;
  try {
    const parsed = deserializeGameState(storage.getItem(SAVE_STORAGE_KEY));
    return parsed ? migrateSavedGameData(parsed) : null;
  } catch {
    return null;
  }
}

export function getSaveSummary(storage: StorageLike | undefined = resolveDefaultStorage()): SaveSummary {
  const data = loadGameState(storage);
  if (!data) return { exists: false };
  return {
    exists: true,
    savedAt: data.savedAt,
    stationName: data.lastDockedStationName,
    credits: data.playerState.credits,
  };
}

export function clearGameState(storage: StorageLike | undefined = resolveDefaultStorage()): void {
  if (!storage) return;
  try {
    storage.removeItem(SAVE_STORAGE_KEY);
  } catch {
    // 忽略受限环境异常
  }
}
