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

export function serializeGameState(data: SavedGameData): string {
  return JSON.stringify(data);
}

export function deserializeGameState(raw: string | null): SavedGameData | null {
  if (!raw) return null;
  try {
    const parsed: unknown = JSON.parse(raw);
    if (!isRecord(parsed) || parsed.version !== 1 || typeof parsed.savedAt !== 'number') {
      return null;
    }

    const { playerState, shipPosition, stations } = parsed;
    if (!isRecord(playerState) || typeof playerState.credits !== 'number' || !Array.isArray(playerState.shipCells)) {
      return null;
    }
    if (!isRecord(shipPosition) || typeof shipPosition.x !== 'number' || typeof shipPosition.y !== 'number') {
      return null;
    }
    if (!Array.isArray(stations) || stations.length === 0) {
      return null;
    }

    const hasValidCore = playerState.shipCells.some(
      (cell) =>
        isRecord(cell) &&
        cell.gx === 0 &&
        cell.gy === 0 &&
        typeof cell.moduleId === 'string' &&
        typeof cell.hp === 'number' &&
        cell.hp > 0 &&
        Boolean(getModuleDef(cell.moduleId)),
    );
    if (!hasValidCore) return null;

    for (const cell of playerState.shipCells) {
      if (
        !isRecord(cell) ||
        !Number.isInteger(cell.gx) ||
        !Number.isInteger(cell.gy) ||
        typeof cell.moduleId !== 'string' ||
        typeof cell.hp !== 'number' ||
        !getModuleDef(cell.moduleId)
      ) {
        return null;
      }
    }

    for (const st of stations) {
      if (
        !isRecord(st) ||
        typeof st.id !== 'string' ||
        typeof st.name !== 'string' ||
        typeof st.factionId !== 'string' ||
        typeof st.x !== 'number' ||
        typeof st.y !== 'number' ||
        !isRecord(st.inventory) ||
        !isRecord(st.targetInventory)
      ) {
        return null;
      }
    }

    return parsed as unknown as SavedGameData;
  } catch {
    return null;
  }
}

export function saveGameState(data: SavedGameData, storage: StorageLike | undefined = resolveDefaultStorage()): boolean {
  if (!storage) return false;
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

export function clearGameState(storage: StorageLike | undefined = resolveDefaultStorage()): void {
  if (!storage) return;
  try {
    storage.removeItem(SAVE_STORAGE_KEY);
  } catch {
    // 忽略受限环境异常
  }
}
