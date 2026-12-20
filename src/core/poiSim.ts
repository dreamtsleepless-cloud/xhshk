import { getFactions } from './economy';
import { getRiskRing, isWithinAnyStationRadius } from './sectorZones';
import type { PoiKind, PoiState, StationState } from './types';

export const MIN_ACTIVE_POIS = 5;
export const MAX_ACTIVE_POIS = 8;
export const TARGET_ACTIVE_POIS = 6;
export const POI_DISCOVER_RADIUS = 600;
export const POI_RESPAWN_DELAY_SEC = 75;
export const POI_MIN_STATION_DIST = 1050;
export const POI_MIN_PAIR_DIST = 900;

export const BLACK_MARKET_MODULES = [
  'weapon_railgun',
  'weapon_scatter',
  'weapon_pd_turret',
  'shield_gen',
  'shield_array',
  'drone_bay',
  'ram_prow',
  'hull_composite',
  'repair_bay',
  'gyro_stabilizer',
  'thruster_vector',
  'reactor_fusion',
  'heat_sink',
  'hull_scrap',
  'thruster_ion',
  'reactor_mini',
  'cargo_pod',
] as const;

const ALL_POI_KINDS: readonly PoiKind[] = [
  'wreck_graveyard',
  'sos_distress',
  'black_market',
  'rare_asteroids',
];

const POI_LABELS: Record<PoiKind, string> = {
  wreck_graveyard: '古代战舰残骸坟场',
  sos_distress: '商船求救信号 (SOS)',
  black_market: '漂流黑市走私船',
  rare_asteroids: '发光稀有陨石矿带',
};

let poiSeq = 1;

export function getPoiLabel(kind: PoiKind): string {
  return POI_LABELS[kind];
}

function samplePoiPosition(
  stations: readonly Pick<StationState, 'x' | 'y'>[],
  basePos: { x: number; y: number },
  existing: readonly Pick<PoiState, 'x' | 'y'>[],
  preferOuter: boolean,
  rng: () => number,
): { x: number; y: number } {
  for (let attempt = 0; attempt < 48; attempt++) {
    const outer = attempt > 24 ? !preferOuter : preferOuter;
    const minR = outer ? 3550 : 2050;
    const maxR = outer ? 4350 : 3250;
    const angle = rng() * Math.PI * 2;
    const r = minR + rng() * (maxR - minR);
    const x = Math.round(Math.cos(angle) * r);
    const y = Math.round(Math.sin(angle) * r);

    if (isWithinAnyStationRadius(x, y, stations, POI_MIN_STATION_DIST)) continue;
    if (Math.hypot(x - basePos.x, y - basePos.y) < 750) continue;
    if (existing.some((p) => Math.hypot(x - p.x, y - p.y) < POI_MIN_PAIR_DIST)) continue;
    return { x, y };
  }

  // 确定性兜底采样，保证必定避开所有空间站安全区
  for (let i = 0; i < 36; i++) {
    const angle = (i / 36) * Math.PI * 2;
    const r = preferOuter ? 3900 : 2500;
    const x = Math.round(Math.cos(angle) * r);
    const y = Math.round(Math.sin(angle) * r);
    if (!isWithinAnyStationRadius(x, y, stations, POI_MIN_STATION_DIST)) {
      return { x, y };
    }
  }
  return { x: 0, y: 3900 };
}

function makePoi(
  kind: PoiKind,
  stations: readonly Pick<StationState, 'x' | 'y'>[],
  basePos: { x: number; y: number },
  existing: readonly PoiState[],
  rng: () => number,
): PoiState {
  const preferOuter = kind === 'wreck_graveyard' ? rng() > 0.45 : rng() > 0.7;
  const pos = samplePoiPosition(stations, basePos, existing, preferOuter, rng);
  const factions = getFactions();
  const factionId = factions.length > 0 ? factions[Math.floor(rng() * factions.length)].id : 'star_guild';
  return {
    id: `poi_${poiSeq++}`,
    kind,
    x: pos.x,
    y: pos.y,
    ring: getRiskRing(pos.x, pos.y),
    discovered: false,
    cleared: false,
    factionId,
    seed: Math.floor(rng() * 100000),
  };
}

export function createInitialPois(
  stations: readonly Pick<StationState, 'x' | 'y'>[],
  basePos: { x: number; y: number },
  rng: () => number = Math.random,
): PoiState[] {
  const pois: PoiState[] = [];
  const kinds: PoiKind[] = [
    ...ALL_POI_KINDS,
    ALL_POI_KINDS[Math.floor(rng() * ALL_POI_KINDS.length)],
    ALL_POI_KINDS[Math.floor(rng() * ALL_POI_KINDS.length)],
  ];
  for (const kind of kinds.slice(0, TARGET_ACTIVE_POIS)) {
    pois.push(makePoi(kind, stations, basePos, pois, rng));
  }
  return pois;
}

export function discoverNearbyPois(
  pois: readonly PoiState[],
  playerX: number,
  playerY: number,
): { pois: PoiState[]; newlyDiscovered: PoiState[] } {
  const newlyDiscovered: PoiState[] = [];
  const next = pois.map((p) => {
    if (p.cleared || p.discovered) return { ...p };
    if (Math.hypot(playerX - p.x, playerY - p.y) <= POI_DISCOVER_RADIUS) {
      const revealed = { ...p, discovered: true };
      newlyDiscovered.push(revealed);
      return revealed;
    }
    return { ...p };
  });
  return { pois: next, newlyDiscovered };
}

export function markPoiCleared(pois: readonly PoiState[], poiId: string, simTimeSec: number): PoiState[] {
  return pois.map((p) =>
    p.id === poiId
      ? { ...p, cleared: true, respawnAtSec: simTimeSec + POI_RESPAWN_DELAY_SEC }
      : { ...p },
  );
}

export function tickPois(
  pois: readonly PoiState[],
  simTimeSec: number,
  stations: readonly Pick<StationState, 'x' | 'y'>[],
  basePos: { x: number; y: number },
  rng: () => number = Math.random,
): PoiState[] {
  const active: PoiState[] = [];
  let dueRespawns = 0;

  for (const p of pois) {
    if (!p.cleared) {
      active.push({ ...p });
    } else if (p.respawnAtSec === undefined || simTimeSec >= p.respawnAtSec) {
      dueRespawns += 1;
    } else {
      active.push({ ...p });
    }
  }

  const aliveCount = active.filter((p) => !p.cleared).length;
  const needed = Math.max(0, Math.min(MAX_ACTIVE_POIS - aliveCount, Math.max(dueRespawns, MIN_ACTIVE_POIS - aliveCount)));

  for (let i = 0; i < needed; i++) {
    const kind = ALL_POI_KINDS[(active.length + i + Math.floor(rng() * ALL_POI_KINDS.length)) % ALL_POI_KINDS.length];
    active.push(makePoi(kind, stations, basePos, active, rng));
  }

  return active;
}

export function createBlackMarketStationProxy(poi: PoiState): StationState {
  return {
    id: poi.id,
    name: '漂流黑市走私船',
    factionId: 'black_market',
    x: poi.x,
    y: poi.y,
    stationType: 'outpost',
    shopModules: [...BLACK_MARKET_MODULES],
    inventory: {
      scrap_metal: 32,
      fuel_cell: 26,
      medkit: 18,
      pulse_chip: 18,
      contraband_powder: 22,
    },
    targetInventory: {
      scrap_metal: 30,
      fuel_cell: 24,
      medkit: 22,
      pulse_chip: 24,
      contraband_powder: 30,
    },
  };
}
