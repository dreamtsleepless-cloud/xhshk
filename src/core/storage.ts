import { isValidActiveMission, isValidMissionOffer } from './missions';
import { getModuleDef } from './shipGrid';
import type { SavedGameData } from './types';

export const SAVE_STORAGE_KEY = 'xhshk_save_v1';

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

const VALID_FLEET_ROLES = new Set(['convoy', 'patrol', 'invasion', 'pirate']);
const VALID_STANDINGS = new Set(['allied', 'neutral', 'hostile', 'war']);
const VALID_PERSONALITIES = new Set(['aggressive', 'defensive', 'scavenger']);
const VALID_ORDERS = new Set(['escort', 'focus', 'guard']);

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

export function loadGameState(storage: StorageLike | undefined = resolveDefaultStorage()): SavedGameData | null {
  if (!storage) return null;
  try {
    return deserializeGameState(storage.getItem(SAVE_STORAGE_KEY));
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
