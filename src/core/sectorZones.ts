import type { AirspaceStatus, RiskRing, StationRole, StationState } from './types';

export const STATION_SAFE_ZONE_RADIUS = 900;
export const DEFAULT_STATION_TURRET_RANGE = 450;
export const STATION_TURRET_RANGE_BY_ROLE: Readonly<Record<StationRole, number>> = {
  capital: 480,
  outpost: 450,
  industry: 380,
};
export const PIRATE_MIN_STATION_SPAWN_DIST = 1200;
export const INNER_RING_RADIUS = 1900;
export const MID_RING_RADIUS = 3400;
export const OUTER_RING_GUIDE_RADIUS = 4600;

export function getStationTurretRange(station?: Pick<StationState, 'stationType'>): number {
  const role = station?.stationType;
  return role ? (STATION_TURRET_RANGE_BY_ROLE[role] ?? DEFAULT_STATION_TURRET_RANGE) : DEFAULT_STATION_TURRET_RANGE;
}

export interface ZonePirateSpawnConfig {
  allowSpawn: boolean;
  maxPirates: number;
  spawnIntervalMs: number;
  blueprintPool: readonly string[];
  lootMultiplier: number;
  rareModuleChance: number;
}

const INNER_SPAWN_CFG: ZonePirateSpawnConfig = {
  allowSpawn: false,
  maxPirates: 0,
  spawnIntervalMs: 45000,
  blueprintPool: ['pirate_raider'],
  lootMultiplier: 1,
  rareModuleChance: 0,
};

const MID_SPAWN_CFG: ZonePirateSpawnConfig = {
  allowSpawn: true,
  maxPirates: 3,
  spawnIntervalMs: 22000,
  blueprintPool: ['pirate_raider', 'pirate_frigate', 'pirate_rammer'],
  lootMultiplier: 1.4,
  rareModuleChance: 0.18,
};

const OUTER_SPAWN_CFG: ZonePirateSpawnConfig = {
  allowSpawn: true,
  maxPirates: 4,
  spawnIntervalMs: 18000,
  blueprintPool: ['pirate_frigate', 'pirate_rammer', 'pirate_carrier'],
  lootMultiplier: 2.0,
  rareModuleChance: 0.45,
};

export function getRiskRing(x: number, y: number): RiskRing {
  const dist = Math.hypot(x, y);
  if (dist <= INNER_RING_RADIUS) return 'inner';
  if (dist <= MID_RING_RADIUS) return 'mid';
  return 'outer';
}

export function getZonePirateSpawnConfig(ring: RiskRing): ZonePirateSpawnConfig {
  if (ring === 'inner') return INNER_SPAWN_CFG;
  if (ring === 'mid') return MID_SPAWN_CFG;
  return OUTER_SPAWN_CFG;
}

export function isWithinAnyStationRadius(
  x: number,
  y: number,
  stations: readonly Pick<StationState, 'x' | 'y'>[],
  radius: number = STATION_SAFE_ZONE_RADIUS,
): boolean {
  return stations.some((st) => Math.hypot(x - st.x, y - st.y) <= radius);
}

export function getAirspaceStatus(
  x: number,
  y: number,
  stations: readonly Pick<StationState, 'x' | 'y' | 'name'>[],
): AirspaceStatus {
  const ring = getRiskRing(x, y);
  let nearest: Pick<StationState, 'x' | 'y' | 'name'> | null = null;
  let nearestDist = STATION_SAFE_ZONE_RADIUS;

  for (const st of stations) {
    const d = Math.hypot(x - st.x, y - st.y);
    if (d <= nearestDist) {
      nearestDist = d;
      nearest = st;
    }
  }

  if (nearest) {
    return { kind: 'safe', label: '安全区', ring, stationName: nearest.name };
  }
  if (ring === 'outer') {
    return { kind: 'danger', label: '高危深空', ring };
  }
  return { kind: 'free', label: '自由空域', ring };
}

export function findSafePirateSpawnPoint(
  anchorX: number,
  anchorY: number,
  stations: readonly Pick<StationState, 'x' | 'y'>[],
  minDist = 720,
  maxDist = 1120,
  rng: () => number = Math.random,
  maxAttempts = 28,
): { x: number; y: number } | null {
  for (let i = 0; i < maxAttempts; i++) {
    const angle = rng() * Math.PI * 2;
    const dist = minDist + rng() * Math.max(1, maxDist - minDist);
    const x = anchorX + Math.cos(angle) * dist;
    const y = anchorY + Math.sin(angle) * dist;
    if (!isWithinAnyStationRadius(x, y, stations, PIRATE_MIN_STATION_SPAWN_DIST)) {
      return { x, y };
    }
  }
  return null;
}

export function computeSafeZoneAvoidanceWaypoint(
  shipX: number,
  shipY: number,
  targetX: number,
  targetY: number,
  stations: readonly Pick<StationState, 'x' | 'y'>[],
  avoidRadius: number = STATION_SAFE_ZONE_RADIUS + 140,
): { x: number; y: number; deflected: boolean } {
  for (const st of stations) {
    const distShip = Math.hypot(shipX - st.x, shipY - st.y);
    const distTarget = Math.hypot(targetX - st.x, targetY - st.y);
    if (distShip <= avoidRadius || distTarget <= avoidRadius) {
      const dx = shipX - st.x;
      const dy = shipY - st.y;
      const len = Math.max(1, Math.hypot(dx, dy));
      const nx = dx / len;
      const ny = dy / len;
      // 向外推离并叠加切向绕飞分量，避免海盗在安全区边界来回卡死
      const outDist = avoidRadius + 240;
      const tangentSign = (shipX * ny - shipY * nx) >= 0 ? 1 : -1;
      return {
        x: st.x + nx * outDist - ny * 220 * tangentSign,
        y: st.y + ny * outDist + nx * 220 * tangentSign,
        deflected: true,
      };
    }
  }
  return { x: targetX, y: targetY, deflected: false };
}
