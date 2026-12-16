export type InputMode = 'keyboard' | 'gamepad' | 'touch' | 'mouse';

export interface StickVector {
  x: number;
  y: number;
  magnitude: number;
  active: boolean;
}

export interface LockableTarget {
  id: string;
  x: number;
  y: number;
  isHostile: boolean;
  destroyed?: boolean;
}

export const GAMEPAD_DEADZONE = 0.18;

export function wrapAngle(rad: number): number {
  let a = rad;
  while (a > Math.PI) a -= Math.PI * 2;
  while (a < -Math.PI) a += Math.PI * 2;
  return a;
}

export function applyRadialDeadzone(
  rawX: number,
  rawY: number,
  deadzone: number = GAMEPAD_DEADZONE,
): StickVector {
  const len = Math.hypot(rawX, rawY);
  if (!Number.isFinite(len) || len <= deadzone) {
    return { x: 0, y: 0, magnitude: 0, active: false };
  }
  const clamped = Math.min(1, len);
  const magnitude = Math.min(1, (clamped - deadzone) / Math.max(1e-4, 1 - deadzone));
  return {
    x: rawX / len,
    y: rawY / len,
    magnitude,
    active: true,
  };
}

export function resolveAimMode(params: {
  activeInput: InputMode;
  rightStick: StickVector;
  mouseAimAngle?: number;
  lockedTargetAngle?: number;
  autoAimEnabled: boolean;
  autoAimAngle?: number;
}): {
  mode: 'manual' | 'target' | 'heading';
  angle?: number;
  source: 'gamepad' | 'mouse' | 'lock' | 'auto' | 'none';
} {
  if (params.activeInput === 'gamepad' && params.rightStick.active) {
    const angle = Math.atan2(params.rightStick.y, params.rightStick.x) + Math.PI / 2;
    return { mode: 'manual', angle: wrapAngle(angle), source: 'gamepad' };
  }
  if (params.activeInput === 'mouse' && params.mouseAimAngle !== undefined && !params.autoAimEnabled) {
    return { mode: 'manual', angle: wrapAngle(params.mouseAimAngle), source: 'mouse' };
  }
  if (params.lockedTargetAngle !== undefined) {
    return { mode: 'target', angle: wrapAngle(params.lockedTargetAngle), source: 'lock' };
  }
  if (params.autoAimEnabled && params.autoAimAngle !== undefined) {
    return { mode: 'target', angle: wrapAngle(params.autoAimAngle), source: 'auto' };
  }
  if (params.activeInput === 'mouse' && params.mouseAimAngle !== undefined) {
    return { mode: 'manual', angle: wrapAngle(params.mouseAimAngle), source: 'mouse' };
  }
  return { mode: 'heading', source: 'none' };
}

export function cycleHostileTarget(
  candidates: readonly LockableTarget[],
  originX: number,
  originY: number,
  maxRange: number,
  currentTargetId: string | null,
): string | null {
  const valid = candidates
    .filter((t) => !t.destroyed && t.isHostile)
    .map((t) => ({ id: t.id, dist: Math.hypot(t.x - originX, t.y - originY) }))
    .filter((t) => t.dist <= maxRange)
    .sort((a, b) => (a.dist !== b.dist ? a.dist - b.dist : a.id.localeCompare(b.id)));

  if (valid.length === 0) return null;
  if (!currentTargetId) return valid[0].id;
  const idx = valid.findIndex((t) => t.id === currentTargetId);
  if (idx === -1) return valid[0].id;
  return valid[(idx + 1) % valid.length].id;
}

export function pickTargetAtWorldPoint(
  candidates: readonly LockableTarget[],
  worldX: number,
  worldY: number,
  pickRadius = 72,
): string | null {
  let bestId: string | null = null;
  let bestDist = pickRadius;
  for (const t of candidates) {
    if (t.destroyed || !t.isHostile) continue;
    const d = Math.hypot(t.x - worldX, t.y - worldY);
    if (d <= bestDist) {
      bestDist = d;
      bestId = t.id;
    }
  }
  return bestId;
}

export function computeTurretAimAngle(
  shipRotation: number,
  targetAngle: number | undefined,
  maxSectorRad: number = Math.PI * 0.42,
): number {
  if (targetAngle === undefined || !Number.isFinite(targetAngle)) return shipRotation;
  const delta = wrapAngle(targetAngle - shipRotation);
  const clamped = Math.max(-maxSectorRad, Math.min(maxSectorRad, delta));
  return wrapAngle(shipRotation + clamped);
}
