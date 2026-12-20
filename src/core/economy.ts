import commoditiesData from '../data/commodities.json';
import factionsData from '../data/factions.json';
import { calculateShipStats } from './shipGrid';
import type {
  CommodityDefinition,
  FactionDefinition,
  PlayerState,
  StationConfig,
  StationState,
  TradeQuote,
  TradeResult,
} from './types';

export const MIN_PRICE_MULTIPLIER = 0.4;
export const MAX_PRICE_MULTIPLIER = 2.8;

const DEFAULT_COMMODITIES = commoditiesData as CommodityDefinition[];
const DEFAULT_FACTIONS = factionsData as unknown as FactionDefinition[];

export function getCommodityCatalog(): readonly CommodityDefinition[] {
  return DEFAULT_COMMODITIES;
}

export function getCommodityDef(
  commodityId: string,
  catalog: readonly CommodityDefinition[] = DEFAULT_COMMODITIES,
): CommodityDefinition | undefined {
  return catalog.find((c) => c.id === commodityId);
}

export function getFactions(): readonly FactionDefinition[] {
  return DEFAULT_FACTIONS;
}

function computeInitialSupplyRatio(
  inventory: Readonly<Record<string, number>>,
  targetInventory: Readonly<Record<string, number>>,
  consumes?: Readonly<Record<string, number>>,
): number {
  const keys = consumes ? Object.keys(consumes) : [];
  if (keys.length === 0) return 1;
  let sum = 0;
  for (const id of keys) {
    const target = Math.max(1, targetInventory[id] ?? 1);
    const inv = Math.max(0, inventory[id] ?? 0);
    sum += Math.min(1, inv / target);
  }
  return Math.max(0, Math.min(1, sum / keys.length));
}

export function getAllStationConfigs(
  factions: readonly FactionDefinition[] = DEFAULT_FACTIONS,
): Array<{ factionId: string; config: StationConfig }> {
  const capitals = factions.map((faction) => ({
    factionId: faction.id,
    config: { ...faction.station, stationType: faction.station.stationType ?? ('capital' as const) },
  }));
  const satellites: Array<{ factionId: string; config: StationConfig }> = [];
  for (const faction of factions) {
    for (const st of faction.stations ?? []) {
      satellites.push({ factionId: faction.id, config: st });
    }
  }
  return [...capitals, ...satellites];
}

function buildStationFromConfig(factionId: string, cfg: StationConfig): StationState {
  const maxGarrison = cfg.maxGarrison ?? 100;
  const garrisonStrength = cfg.initialGarrison ?? maxGarrison;
  const produces = cfg.produces ? { ...cfg.produces } : {};
  const consumes = cfg.consumes ? { ...cfg.consumes } : {};
  const inventory = { ...cfg.initialInventory };
  const targetInventory = { ...cfg.targetInventory };
  return {
    id: cfg.id,
    name: cfg.name,
    factionId,
    x: cfg.x,
    y: cfg.y,
    stationType: cfg.stationType ?? 'capital',
    ...(cfg.shopModules ? { shopModules: [...cfg.shopModules] } : {}),
    inventory,
    targetInventory,
    produces,
    consumes,
    garrisonStrength,
    maxGarrison,
    supplyRatio: computeInitialSupplyRatio(inventory, targetInventory, consumes),
    productionBuffer: {},
  };
}

export function createInitialStations(
  factions: readonly FactionDefinition[] = DEFAULT_FACTIONS,
): StationState[] {
  return getAllStationConfigs(factions).map(({ factionId, config }) => buildStationFromConfig(factionId, config));
}

export function migrateStationList(
  savedStations?: readonly StationState[],
  factions: readonly FactionDefinition[] = DEFAULT_FACTIONS,
): StationState[] {
  const canonical = getAllStationConfigs(factions);
  if (!savedStations || savedStations.length === 0) {
    return canonical.map(({ factionId, config }) => buildStationFromConfig(factionId, config));
  }

  const configById = new Map(canonical.map((entry) => [entry.config.id, entry]));
  const migratedById = new Map<string, StationState>();
  const extraStations: StationState[] = [];

  for (const raw of savedStations) {
    const match = configById.get(raw.id);
    const base = match ? buildStationFromConfig(match.factionId, match.config) : undefined;
    const merged: StationState = base
      ? {
          ...base,
          ...cloneStationState(raw),
          name: match!.config.name,
          stationType: raw.stationType ?? base.stationType,
          shopModules:
            raw.shopModules && base.shopModules
              ? Array.from(new Set([...raw.shopModules, ...base.shopModules]))
              : (raw.shopModules ?? base.shopModules),
          produces: raw.produces ?? base.produces,
          consumes: raw.consumes ?? base.consumes,
          maxGarrison: raw.maxGarrison ?? base.maxGarrison,
          garrisonStrength: raw.garrisonStrength ?? base.garrisonStrength,
          supplyRatio:
            raw.supplyRatio ??
            computeInitialSupplyRatio(raw.inventory, raw.targetInventory, raw.consumes ?? base.consumes),
          productionBuffer: raw.productionBuffer ?? base.productionBuffer,
        }
      : cloneStationState(raw);
    if (match) migratedById.set(merged.id, merged);
    else extraStations.push(merged);
  }

  const ordered: StationState[] = [];
  for (const { factionId, config } of canonical) {
    ordered.push(migratedById.get(config.id) ?? buildStationFromConfig(factionId, config));
  }
  return [...ordered, ...extraStations];
}

/**
 * 计算库存供需倍率：基准库存 / 当前库存，严格限制在 [0.4, 2.8] 区间。
 */
export function calculateDynamicMultiplier(inventory: number, targetInventory: number): number {
  if (inventory <= 0) {
    return MAX_PRICE_MULTIPLIER;
  }
  if (targetInventory <= 0) {
    return MIN_PRICE_MULTIPLIER;
  }
  const rawRatio = targetInventory / inventory;
  return Math.min(MAX_PRICE_MULTIPLIER, Math.max(MIN_PRICE_MULTIPLIER, rawRatio));
}

/**
 * 计算最终整型单价，确保严格落在 [basePrice * 0.4, basePrice * 2.8] 范围之内。
 */
export function calculateUnitPrice(basePrice: number, inventory: number, targetInventory: number): number {
  const multiplier = calculateDynamicMultiplier(inventory, targetInventory);
  const minPrice = Math.max(1, Math.ceil(basePrice * MIN_PRICE_MULTIPLIER));
  const maxPrice = Math.max(minPrice, Math.floor(basePrice * MAX_PRICE_MULTIPLIER));
  const rawPrice = Math.round(basePrice * multiplier);
  return Math.min(maxPrice, Math.max(minPrice, rawPrice));
}

export function getCommodityPrice(
  station: StationState,
  commodityId: string,
  catalog: readonly CommodityDefinition[] = DEFAULT_COMMODITIES,
): TradeQuote {
  const def = getCommodityDef(commodityId, catalog);
  if (!def) {
    throw new Error(`Unknown commodity: ${commodityId}`);
  }
  const stationInventory = station.inventory[commodityId] ?? 0;
  const targetInventory = station.targetInventory[commodityId] ?? 1;
  const multiplier = calculateDynamicMultiplier(stationInventory, targetInventory);
  const unitPrice = calculateUnitPrice(def.basePrice, stationInventory, targetInventory);

  return {
    commodityId,
    unitPrice,
    multiplier,
    basePrice: def.basePrice,
    stationInventory,
    targetInventory,
  };
}

export function getUsedCargoVolume(
  cargo: Readonly<Record<string, number>>,
  catalog: readonly CommodityDefinition[] = DEFAULT_COMMODITIES,
): number {
  const volumeMap = new Map<string, number>();
  for (const item of catalog) {
    volumeMap.set(item.id, item.volume);
  }
  let used = 0;
  for (const [id, qty] of Object.entries(cargo)) {
    if (qty > 0) {
      used += qty * (volumeMap.get(id) ?? 1);
    }
  }
  return used;
}

function clonePlayerState(player: PlayerState): PlayerState {
  return {
    ...player,
    credits: player.credits,
    shipCells: player.shipCells.map((c) => ({ ...c })),
    cargo: { ...player.cargo },
    moduleWarehouse: { ...player.moduleWarehouse },
    reputation: { ...player.reputation },
    ...(player.wingmen
      ? { wingmen: player.wingmen.map((w) => ({ ...w, shipCells: w.shipCells.map((c) => ({ ...c })) })) }
      : {}),
    ...(player.activeMissions
      ? { activeMissions: player.activeMissions.map((m) => ({ ...m, reward: { ...m.reward } })) }
      : {}),
    ...(player.tradeCharterStationIds ? { tradeCharterStationIds: [...player.tradeCharterStationIds] } : {}),
    ...(player.achievedAmbitions ? { achievedAmbitions: [...player.achievedAmbitions] } : {}),
    ...(player.savedBlueprints
      ? { savedBlueprints: player.savedBlueprints.map((bp) => ({ ...bp, cells: bp.cells.map((c) => ({ ...c })) })) }
      : {}),
    ...(player.playerDiplomacy
      ? { playerDiplomacy: Object.fromEntries(Object.entries(player.playerDiplomacy).map(([k, v]) => [k, { ...v }])) }
      : {}),
    ...(player.activeEventModifiers
      ? { activeEventModifiers: player.activeEventModifiers.map((m) => ({ ...m })) }
      : {}),
  };
}

function cloneStationState(station: StationState): StationState {
  return {
    ...station,
    inventory: { ...station.inventory },
    targetInventory: { ...station.targetInventory },
    ...(station.shopModules ? { shopModules: [...station.shopModules] } : {}),
    ...(station.produces ? { produces: { ...station.produces } } : {}),
    ...(station.consumes ? { consumes: { ...station.consumes } } : {}),
    ...(station.productionBuffer ? { productionBuffer: { ...station.productionBuffer } } : {}),
    ...(station.hirePool ? { hirePool: station.hirePool.map((c) => ({ ...c })) } : {}),
    ...(station.missionBoard
      ? { missionBoard: station.missionBoard.map((m) => ({ ...m, reward: { ...m.reward } })) }
      : {}),
  };
}

export interface TradeOptions {
  cargoCapacity?: number;
  commodityCatalog?: readonly CommodityDefinition[];
  simTimeSec?: number;
}

function resolveTradePrice(
  baseQuotePrice: number,
  player: PlayerState,
  factionId: string,
  side: 'buy' | 'sell',
  simTimeSec = 0,
): number {
  let mult = 1;
  if (player.playerDiplomacy?.[factionId]?.tradePact) {
    mult *= side === 'buy' ? 0.9 : 1.08;
  }
  if (side === 'buy') {
    for (const mod of player.activeEventModifiers ?? []) {
      if (mod.expiresAtSec <= simTimeSec) continue;
      if (mod.factionId && mod.factionId !== factionId) continue;
      if (mod.priceMultiplier && mod.priceMultiplier > 0) mult *= mod.priceMultiplier;
    }
  }
  return Math.max(1, Math.round(baseQuotePrice * mult));
}

export function buyCommodity(
  player: PlayerState,
  station: StationState,
  commodityId: string,
  quantity: number,
  options: TradeOptions = {},
): TradeResult {
  const catalog = options.commodityCatalog ?? DEFAULT_COMMODITIES;
  const def = getCommodityDef(commodityId, catalog);
  if (!def) {
    return {
      success: false,
      reason: 'unknown_commodity',
      unitPrice: 0,
      totalPrice: 0,
      quantity: 0,
      playerState: clonePlayerState(player),
      stationState: cloneStationState(station),
    };
  }

  const quote = getCommodityPrice(station, commodityId, catalog);
  const effectiveUnitPrice = resolveTradePrice(quote.unitPrice, player, station.factionId, 'buy', options.simTimeSec);
  const fail = (reason: TradeResult['reason']): TradeResult => ({
    success: false,
    reason,
    unitPrice: effectiveUnitPrice,
    totalPrice: 0,
    quantity: 0,
    playerState: clonePlayerState(player),
    stationState: cloneStationState(station),
  });

  if (!Number.isInteger(quantity) || quantity <= 0) {
    return fail('invalid_quantity');
  }

  const stationStock = station.inventory[commodityId] ?? 0;
  if (stationStock < quantity) {
    return fail('insufficient_station_stock');
  }

  const cargoCapacity = options.cargoCapacity ?? calculateShipStats(player.shipCells).cargoCapacity;
  const usedVolume = getUsedCargoVolume(player.cargo, catalog);
  if (usedVolume + def.volume * quantity > cargoCapacity) {
    return fail('insufficient_cargo_space');
  }

  const totalPrice = effectiveUnitPrice * quantity;
  if (player.credits < totalPrice) {
    return fail('insufficient_credits');
  }

  const nextPlayer = clonePlayerState(player);
  const nextStation = cloneStationState(station);
  nextPlayer.credits -= totalPrice;
  nextPlayer.cargo[commodityId] = (nextPlayer.cargo[commodityId] ?? 0) + quantity;
  nextStation.inventory[commodityId] = stationStock - quantity;

  return {
    success: true,
    unitPrice: effectiveUnitPrice,
    totalPrice,
    quantity,
    playerState: nextPlayer,
    stationState: nextStation,
  };
}

export function sellCommodity(
  player: PlayerState,
  station: StationState,
  commodityId: string,
  quantity: number,
  options: TradeOptions = {},
): TradeResult {
  const catalog = options.commodityCatalog ?? DEFAULT_COMMODITIES;
  const def = getCommodityDef(commodityId, catalog);
  if (!def) {
    return {
      success: false,
      reason: 'unknown_commodity',
      unitPrice: 0,
      totalPrice: 0,
      quantity: 0,
      playerState: clonePlayerState(player),
      stationState: cloneStationState(station),
    };
  }

  const quote = getCommodityPrice(station, commodityId, catalog);
  const effectiveUnitPrice = resolveTradePrice(quote.unitPrice, player, station.factionId, 'sell', options.simTimeSec);
  const fail = (reason: TradeResult['reason']): TradeResult => ({
    success: false,
    reason,
    unitPrice: effectiveUnitPrice,
    totalPrice: 0,
    quantity: 0,
    playerState: clonePlayerState(player),
    stationState: cloneStationState(station),
  });

  if (!Number.isInteger(quantity) || quantity <= 0) {
    return fail('invalid_quantity');
  }

  const playerStock = player.cargo[commodityId] ?? 0;
  if (playerStock < quantity) {
    return fail('insufficient_player_cargo');
  }

  const totalPrice = effectiveUnitPrice * quantity;
  const nextPlayer = clonePlayerState(player);
  const nextStation = cloneStationState(station);

  nextPlayer.credits += totalPrice;
  const remaining = playerStock - quantity;
  if (remaining > 0) {
    nextPlayer.cargo[commodityId] = remaining;
  } else {
    delete nextPlayer.cargo[commodityId];
  }
  nextStation.inventory[commodityId] = (nextStation.inventory[commodityId] ?? 0) + quantity;

  return {
    success: true,
    unitPrice: effectiveUnitPrice,
    totalPrice,
    quantity,
    playerState: nextPlayer,
    stationState: nextStation,
  };
}
