import { addWarExhaustion, normalizeDiplomacyMatrix, setSymmetricRelation, stepDiplomacy, syncStandingMap } from './diplomacy';
import { createInitialStations, getAllStationConfigs, getFactions, migrateStationList } from './economy';
import { ensureStationMissionBoard } from './missions';
import { createShipFromBlueprint } from './shipGrid';
import { ensureStationHirePool } from './tavern';
import type { DiplomacyStanding, FleetShipState, StationState, WorldFleet, WorldSimEvent, WorldSimState, WorldState } from './types';

export const MAX_CONVOYS = 6;
export const MAX_INVASIONS = 2;
export const SURPLUS_DISPATCH_RATIO = 1.3;
export const SHORTAGE_TARGET_RATIO = 0.75;
export const CONVOYS_DISPATCH_COOLDOWN_SEC = 8;
export const INVASION_COOLDOWN_SEC = 18;
export const CONVOY_BASE_SPEED = 95;
export const INVASION_SPEED = 115;
export const INVASION_ATTACK_STRENGTH = 58;
export const ARRIVAL_DISTANCE = 110;
export const MAX_STOCK_RATIO = 2.5;

const clamp01 = (v: number): number => Math.max(0, Math.min(1, v));
const getFactionName = (id: string): string => getFactions().find((f) => f.id === id)?.name ?? id;

function cloneStation(st: StationState): StationState {
  return {
    ...st, inventory: { ...st.inventory }, targetInventory: { ...st.targetInventory },
    ...(st.produces ? { produces: { ...st.produces } } : {}),
    ...(st.consumes ? { consumes: { ...st.consumes } } : {}),
    ...(st.shopModules ? { shopModules: [...st.shopModules] } : {}),
    ...(st.productionBuffer ? { productionBuffer: { ...st.productionBuffer } } : {}),
    ...(st.hirePool ? { hirePool: st.hirePool.map((c) => ({ ...c })) } : {}),
    ...(st.missionBoard ? { missionBoard: st.missionBoard.map((m) => ({ ...m, reward: { ...m.reward } })) } : {}),
  };
}

function cloneFleet(fleet: WorldFleet): WorldFleet {
  return { ...fleet, cargo: { ...fleet.cargo }, ships: fleet.ships.map((s) => ({ ...s, cells: s.cells.map((c) => ({ ...c })) })) };
}

function computeSupplyRatio(
  inventory: Readonly<Record<string, number>>,
  targetInventory: Readonly<Record<string, number>>,
  consumes: Readonly<Record<string, number>>,
): number {
  const keys = Object.keys(consumes);
  if (keys.length === 0) return 1;
  let sum = 0;
  for (const id of keys) sum += clamp01(Math.max(0, inventory[id] ?? 0) / Math.max(1, targetInventory[id] ?? 1));
  return clamp01(sum / keys.length);
}

export function normalizeStationEconomy(station: StationState): StationState {
  const allConfigs = getAllStationConfigs();
  const matched = allConfigs.find((e) => e.config.id === station.id) ?? allConfigs.find((e) => e.factionId === station.factionId);
  const cfg = matched?.config;
  const produces = { ...(station.produces ?? cfg?.produces ?? {}) };
  const consumes = { ...(station.consumes ?? cfg?.consumes ?? {}) };
  const maxGarrison = Math.max(1, station.maxGarrison ?? cfg?.maxGarrison ?? 100);
  const garrisonStrength = Math.max(0, Math.min(maxGarrison, station.garrisonStrength ?? cfg?.initialGarrison ?? maxGarrison));
  return ensureStationHirePool({
    ...cloneStation(station),
    stationType: station.stationType ?? cfg?.stationType ?? 'capital',
    ...(station.shopModules ?? cfg?.shopModules ? { shopModules: [...(station.shopModules ?? cfg?.shopModules ?? [])] } : {}),
    produces,
    consumes,
    maxGarrison,
    garrisonStrength,
    supplyRatio: computeSupplyRatio(station.inventory, station.targetInventory, consumes),
    productionBuffer: { ...(station.productionBuffer ?? {}) },
  });
}

export function areFactionsAtWar(
  diplomacy: Readonly<Record<string, Readonly<Record<string, DiplomacyStanding>>>>,
  factionA: string,
  factionB: string,
): boolean {
  return factionA !== factionB && (diplomacy[factionA]?.[factionB] === 'war' || diplomacy[factionB]?.[factionA] === 'war');
}

export function createInitialWorldState(stations?: readonly StationState[], savedSim?: WorldSimState): WorldState {
  const diplomacyMatrix = normalizeDiplomacyMatrix(savedSim?.diplomacyMatrix, savedSim?.diplomacy);
  const standings = syncStandingMap(diplomacyMatrix);
  const simTime = savedSim?.simTimeSec ?? 0;
  const canonicalIds = new Set(getAllStationConfigs().map((e) => e.config.id));
  const rawStations =
    stations && stations.some((s) => canonicalIds.has(s.id))
      ? migrateStationList(stations)
      : stations ?? createInitialStations();
  const baseStations = rawStations.map(normalizeStationEconomy);
  const normalizedStations = baseStations.map((st) => ensureStationMissionBoard(st, baseStations, standings, simTime));
  const sim: WorldSimState = savedSim
    ? {
        simTimeSec: savedSim.simTimeSec, nextFleetSeq: savedSim.nextFleetSeq,
        dispatchCooldownSec: savedSim.dispatchCooldownSec, invasionCooldownSec: savedSim.invasionCooldownSec ?? 6,
        fleets: savedSim.fleets.map((f) => ({ ...cloneFleet(f), hydrated: false })),
        diplomacy: standings, diplomacyMatrix,
      }
    : { simTimeSec: 0, nextFleetSeq: 1, dispatchCooldownSec: 0, invasionCooldownSec: 6, fleets: [], diplomacy: standings, diplomacyMatrix };
  return { stations: normalizedStations, sim, events: [] };
}

export function removeFleetFromWorld(world: WorldState, fleetId: string): WorldState {
  const diplomacyMatrix = normalizeDiplomacyMatrix(world.sim.diplomacyMatrix, world.sim.diplomacy);
  return {
    stations: world.stations.map(cloneStation),
    sim: { ...world.sim, diplomacyMatrix, diplomacy: syncStandingMap(diplomacyMatrix), fleets: world.sim.fleets.filter((f) => f.id !== fleetId).map(cloneFleet) },
    events: [],
  };
}

function stepStationEconomy(rawStation: StationState, dtSec: number): StationState {
  const st = normalizeStationEconomy(rawStation);
  const produces = st.produces ?? {};
  const consumes = st.consumes ?? {};
  const buffer = { ...(st.productionBuffer ?? {}) };
  const prodScale = 0.45 + 0.55 * computeSupplyRatio(st.inventory, st.targetInventory, consumes);

  for (const id of new Set([...Object.keys(st.inventory), ...Object.keys(produces), ...Object.keys(consumes)])) {
    const rate = (produces[id] ?? 0) * prodScale - (consumes[id] ?? 0);
    if (rate === 0) continue;
    const nextBuf = (buffer[id] ?? 0) + rate * dtSec;
    const deltaInt = Math.trunc(nextBuf);
    const maxCap = Math.ceil(Math.max(1, st.targetInventory[id] ?? 20) * MAX_STOCK_RATIO);
    const updated = Math.max(0, Math.min(maxCap, Math.max(0, st.inventory[id] ?? 0) + deltaInt));
    st.inventory[id] = updated;
    let rem = nextBuf - deltaInt;
    if ((updated === 0 && rem < 0) || (updated === maxCap && rem > 0)) rem = 0;
    buffer[id] = rem;
  }

  const nextSupply = computeSupplyRatio(st.inventory, st.targetInventory, consumes);
  const maxGarrison = st.maxGarrison ?? 100;
  let nextGarrison = st.garrisonStrength ?? maxGarrison;
  if (nextSupply < 0.45 && nextGarrison > 8) {
    nextGarrison = Math.max(8, nextGarrison - 0.65 * ((0.45 - nextSupply) / 0.45) * dtSec);
  } else if (nextSupply >= 0.5) {
    nextGarrison = Math.min(maxGarrison, nextGarrison + 0.25 * nextSupply * dtSec);
  }
  st.productionBuffer = buffer;
  st.supplyRatio = nextSupply;
  st.garrisonStrength = Math.round(nextGarrison * 100) / 100;
  return st;
}

function buildFleetShips(fleetId: string, role: 'convoy' | 'invasion'): FleetShipState[] {
  const leadBp = role === 'invasion' ? 'faction_vanguard' : 'convoy_freighter';
  const leadName = role === 'invasion' ? '远征先锋舰' : '商队货船';
  const escortName = role === 'invasion' ? '远征护卫艇' : '商队护航艇';
  return [
    { id: `${fleetId}_lead`, blueprintId: leadBp, name: leadName, role: 'lead', cells: createShipFromBlueprint(leadBp), offsetX: 0, offsetY: 0 },
    { id: `${fleetId}_escort`, blueprintId: 'convoy_escort', name: escortName, role: 'escort', cells: createShipFromBlueprint('convoy_escort'), offsetX: -75, offsetY: 65 },
  ];
}

function findBestConvoyRoute(
  stations: readonly StationState[], fleets: readonly WorldFleet[], diplomacy: Readonly<Record<string, Readonly<Record<string, DiplomacyStanding>>>>,
): { originIdx: number; targetIdx: number; commodityId: string; quantity: number } | null {
  const activeRoutes = new Set(fleets.filter((f) => f.role === 'convoy').map((f) => `${f.originStationId}->${f.targetStationId}:${Object.keys(f.cargo)[0] ?? ''}`));
  let best: { originIdx: number; targetIdx: number; commodityId: string; quantity: number; score: number } | null = null;
  for (let i = 0; i < stations.length; i++) {
    const origin = stations[i];
    for (let j = 0; j < stations.length; j++) {
      if (i === j || areFactionsAtWar(diplomacy, origin.factionId, stations[j].factionId)) continue;
      const target = stations[j];
      for (const [commodityId, originInv] of Object.entries(origin.inventory)) {
        const originTarget = Math.max(1, origin.targetInventory[commodityId] ?? 1);
        if (originInv <= originTarget * SURPLUS_DISPATCH_RATIO) continue;
        const destInv = target.inventory[commodityId] ?? 0;
        const destTarget = Math.max(1, target.targetInventory[commodityId] ?? 1);
        if (destInv >= destTarget * SHORTAGE_TARGET_RATIO) continue;
        const quantity = Math.min(24, Math.max(8, Math.floor(originInv - originTarget * 1.05)), Math.max(0, originInv - Math.floor(originTarget * 0.9)), originInv);
        if (quantity < 1) continue;
        const score = (originInv / originTarget - destInv / destTarget) * (activeRoutes.has(`${origin.id}->${target.id}:${commodityId}`) ? 0.25 : 1);
        if (!best || score > best.score) best = { originIdx: i, targetIdx: j, commodityId, quantity, score };
      }
    }
  }
  return best ? { originIdx: best.originIdx, targetIdx: best.targetIdx, commodityId: best.commodityId, quantity: best.quantity } : null;
}

function findInvasionTarget(
  stations: readonly StationState[], fleets: readonly WorldFleet[], diplomacy: Readonly<Record<string, Readonly<Record<string, DiplomacyStanding>>>>,
): { originIdx: number; targetIdx: number } | null {
  const targetedIds = new Set(fleets.filter((f) => f.role === 'invasion').map((f) => f.targetStationId));
  let best: { originIdx: number; targetIdx: number; score: number } | null = null;
  for (let i = 0; i < stations.length; i++) {
    const origin = stations[i];
    const originMax = origin.maxGarrison ?? 100;
    if ((origin.garrisonStrength ?? originMax) < originMax * 0.52) continue;
    for (let j = 0; j < stations.length; j++) {
      if (i === j || targetedIds.has(stations[j].id) || !areFactionsAtWar(diplomacy, origin.factionId, stations[j].factionId)) continue;
      const target = stations[j];
      const targetMax = target.maxGarrison ?? 100;
      const targetGar = target.garrisonStrength ?? targetMax;
      if (targetGar > targetMax * 0.72 && (target.supplyRatio ?? 1) >= 0.55) continue;
      const score = (origin.garrisonStrength ?? originMax) - targetGar;
      if (!best || score > best.score) best = { originIdx: i, targetIdx: j, score };
    }
  }
  return best ? { originIdx: best.originIdx, targetIdx: best.targetIdx } : null;
}

export function tickWorld(world: WorldState, dtSec: number): WorldState {
  const baseMatrix = normalizeDiplomacyMatrix(world.sim.diplomacyMatrix, world.sim.diplomacy);
  if (!Number.isFinite(dtSec) || dtSec <= 0) {
    return {
      stations: world.stations.map(cloneStation),
      sim: { ...world.sim, diplomacyMatrix: baseMatrix, diplomacy: syncStandingMap(baseMatrix), fleets: world.sim.fleets.map(cloneFleet) },
      events: [],
    };
  }

  const nextStations = world.stations.map((st) => ensureStationHirePool(stepStationEconomy(st, dtSec), world.sim.simTimeSec + dtSec));
  const dipStep = stepDiplomacy(baseMatrix, nextStations, dtSec);
  const matrix = dipStep.matrix;
  let standings = syncStandingMap(matrix);
  const nextTimeSec = world.sim.simTimeSec + dtSec;
  for (let i = 0; i < nextStations.length; i++) {
    nextStations[i] = ensureStationMissionBoard(nextStations[i], nextStations, standings, nextTimeSec);
  }
  const events: WorldSimEvent[] = [...dipStep.events];
  const stationById = new Map(nextStations.map((st) => [st.id, st]));
  const nextFleets: WorldFleet[] = [];

  for (const rawFleet of world.sim.fleets) {
    const fleet = cloneFleet(rawFleet);
    const target = stationById.get(fleet.targetStationId);
    if (fleet.role === 'invasion' && (!target || !areFactionsAtWar(standings, fleet.factionId, target.factionId))) continue;
    if (target && !fleet.hydrated) {
      const dx = target.x - fleet.x;
      const dy = target.y - fleet.y;
      const dist = Math.hypot(dx, dy);
      if (dist > 1e-4) {
        const step = Math.min(dist, fleet.speed * dtSec);
        fleet.x += (dx / dist) * step;
        fleet.y += (dy / dist) * step;
        fleet.vx = (dx / dist) * fleet.speed;
        fleet.vy = (dy / dist) * fleet.speed;
      }
    }
    if (target && (fleet.role === 'convoy' || (fleet.role === 'invasion' && !fleet.hydrated)) && Math.hypot(target.x - fleet.x, target.y - fleet.y) <= ARRIVAL_DISTANCE) {
      if (fleet.role === 'convoy') {
        for (const [id, qty] of Object.entries(fleet.cargo)) {
          if (Number.isFinite(qty) && qty > 0) target.inventory[id] = Math.max(0, (target.inventory[id] ?? 0) + Math.floor(qty));
        }
        target.supplyRatio = computeSupplyRatio(target.inventory, target.targetInventory, target.consumes ?? {});
        if (fleet.factionId !== target.factionId && matrix[fleet.factionId]?.[target.factionId]?.status !== 'war') {
          setSymmetricRelation(matrix, fleet.factionId, target.factionId, matrix[fleet.factionId][target.factionId].relation + 3);
        }
        events.push({ type: 'convoy_arrived', fleetId: fleet.id, factionId: fleet.factionId, originStationId: fleet.originStationId, targetStationId: fleet.targetStationId, cargo: { ...fleet.cargo } });
        continue;
      }
      if (fleet.role === 'invasion') {
        const prevGar = target.garrisonStrength ?? target.maxGarrison ?? 100;
        const remainingGar = Math.max(0, prevGar - (fleet.strength ?? INVASION_ATTACK_STRENGTH) * 1.15);
        target.garrisonStrength = Math.round(remainingGar * 100) / 100;
        addWarExhaustion(matrix, fleet.factionId, target.factionId, 15);
        if (remainingGar <= 0) {
          const oldFactionId = target.factionId;
          target.factionId = fleet.factionId;
          target.garrisonStrength = Math.round((target.maxGarrison ?? 100) * 0.35);
          for (const key of ['medkit', 'fuel_cell', 'scrap_metal', 'pulse_chip']) {
            if ((target.inventory[key] ?? 0) > 0) target.inventory[key] = Math.max(1, Math.floor(target.inventory[key] * 0.35));
          }
          target.supplyRatio = computeSupplyRatio(target.inventory, target.targetInventory, target.consumes ?? {});
          addWarExhaustion(matrix, fleet.factionId, oldFactionId, 28);
          events.push({ type: 'station_captured', stationId: target.id, stationName: target.name, oldFactionId, newFactionId: fleet.factionId, headline: `战报！【${target.name}】驻防崩溃，已被${getFactionName(fleet.factionId)}攻占，物资紧缺物价飙升！` });
        }
        continue;
      }
    }
    nextFleets.push(fleet);
  }

  standings = syncStandingMap(matrix);
  let nextFleetSeq = world.sim.nextFleetSeq;
  let dispatchCooldownSec = Math.max(0, world.sim.dispatchCooldownSec - dtSec);
  let invasionCooldownSec = Math.max(0, (world.sim.invasionCooldownSec ?? 6) - dtSec);

  if (nextFleets.filter((f) => f.role === 'convoy').length < MAX_CONVOYS && dispatchCooldownSec <= 0) {
    const route = findBestConvoyRoute(nextStations, nextFleets, standings);
    if (route) {
      const origin = nextStations[route.originIdx];
      const target = nextStations[route.targetIdx];
      origin.inventory[route.commodityId] = Math.max(0, (origin.inventory[route.commodityId] ?? 0) - route.quantity);
      const fleetId = `convoy_${nextFleetSeq++}`;
      const len = Math.max(1, Math.hypot(target.x - origin.x, target.y - origin.y));
      const cargo = { [route.commodityId]: route.quantity };
      nextFleets.push({
        id: fleetId, factionId: origin.factionId, role: 'convoy', x: origin.x, y: origin.y,
        vx: ((target.x - origin.x) / len) * CONVOY_BASE_SPEED, vy: ((target.y - origin.y) / len) * CONVOY_BASE_SPEED, speed: CONVOY_BASE_SPEED,
        originStationId: origin.id, targetStationId: target.id, cargo, ships: buildFleetShips(fleetId, 'convoy'), hydrated: false,
      });
      dispatchCooldownSec = CONVOYS_DISPATCH_COOLDOWN_SEC;
      events.push({ type: 'convoy_dispatched', fleetId, factionId: origin.factionId, originStationId: origin.id, targetStationId: target.id, cargo });
    }
  }

  if (nextFleets.filter((f) => f.role === 'invasion').length < MAX_INVASIONS && invasionCooldownSec <= 0) {
    const plan = findInvasionTarget(nextStations, nextFleets, standings);
    if (plan) {
      const origin = nextStations[plan.originIdx];
      const target = nextStations[plan.targetIdx];
      origin.garrisonStrength = Math.max(10, (origin.garrisonStrength ?? 100) - 18);
      const fleetId = `invasion_${nextFleetSeq++}`;
      const len = Math.max(1, Math.hypot(target.x - origin.x, target.y - origin.y));
      nextFleets.push({
        id: fleetId, factionId: origin.factionId, role: 'invasion', x: origin.x, y: origin.y,
        vx: ((target.x - origin.x) / len) * INVASION_SPEED, vy: ((target.y - origin.y) / len) * INVASION_SPEED, speed: INVASION_SPEED,
        originStationId: origin.id, targetStationId: target.id, cargo: {}, ships: buildFleetShips(fleetId, 'invasion'), hydrated: false, strength: INVASION_ATTACK_STRENGTH,
      });
      invasionCooldownSec = INVASION_COOLDOWN_SEC;
      events.push({ type: 'invasion_dispatched', fleetId, factionId: origin.factionId, originStationId: origin.id, targetStationId: target.id, headline: `军情！${getFactionName(origin.factionId)}集结远征舰队，正前往围攻【${target.name}】！` });
    }
  }

  return { stations: nextStations, sim: { simTimeSec: world.sim.simTimeSec + dtSec, nextFleetSeq, dispatchCooldownSec, invasionCooldownSec, fleets: nextFleets, diplomacy: syncStandingMap(matrix), diplomacyMatrix: matrix }, events };
}

export interface SectorUnrestMetrics {
  warPairs: number;
  starvedStations: number;
  pirateSpawnMultiplier: number;
  bonusMaxPirates: number;
}

export function applyFactionSiegeHit(
  world: WorldState,
  stationId: string,
  attackerFactionId: string,
  damage: number,
): { world: WorldState; captured: boolean; events: WorldSimEvent[] } {
  const matrix = normalizeDiplomacyMatrix(world.sim.diplomacyMatrix, world.sim.diplomacy);
  const standings = syncStandingMap(matrix);
  const nextStations = world.stations.map(cloneStation);
  const target = nextStations.find((s) => s.id === stationId);
  if (!target || damage <= 0 || target.factionId === attackerFactionId || !areFactionsAtWar(standings, attackerFactionId, target.factionId)) {
    return { world: { stations: nextStations, sim: { ...world.sim, diplomacy: standings, diplomacyMatrix: matrix, fleets: world.sim.fleets.map(cloneFleet) }, events: [] }, captured: false, events: [] };
  }

  const events: WorldSimEvent[] = [];
  const oldFactionId = target.factionId;
  const maxGar = target.maxGarrison ?? 100;
  const prevGar = target.garrisonStrength ?? maxGar;
  const remainingGar = Math.max(0, prevGar - damage);
  target.garrisonStrength = Math.round(remainingGar * 100) / 100;
  addWarExhaustion(matrix, attackerFactionId, oldFactionId, Math.max(0.5, damage * 0.2));

  let captured = false;
  if (remainingGar <= 0) {
    captured = true;
    target.factionId = attackerFactionId;
    target.garrisonStrength = Math.round(maxGar * 0.35);
    for (const key of ['medkit', 'fuel_cell', 'scrap_metal', 'pulse_chip']) {
      if ((target.inventory[key] ?? 0) > 0) target.inventory[key] = Math.max(1, Math.floor(target.inventory[key] * 0.35));
    }
    target.supplyRatio = computeSupplyRatio(target.inventory, target.targetInventory, target.consumes ?? {});
    addWarExhaustion(matrix, attackerFactionId, oldFactionId, 28);
    events.push({
      type: 'station_captured',
      stationId: target.id,
      stationName: target.name,
      oldFactionId,
      newFactionId: attackerFactionId,
      headline: `战报！【${target.name}】驻防在炮火中崩溃，已被${getFactionName(attackerFactionId)}攻占！`,
    });
  }

  return {
    world: { stations: nextStations, sim: { ...world.sim, fleets: world.sim.fleets.map(cloneFleet), diplomacy: syncStandingMap(matrix), diplomacyMatrix: matrix }, events },
    captured,
    events,
  };
}

export function recordNpcFleetLoss(
  world: WorldState,
  victimFactionId: string,
  attackerFactionId?: string,
): { world: WorldState; events: WorldSimEvent[] } {
  const matrix = normalizeDiplomacyMatrix(world.sim.diplomacyMatrix, world.sim.diplomacy);
  const events: WorldSimEvent[] = [];
  if (attackerFactionId && attackerFactionId !== victimFactionId && matrix[victimFactionId]?.[attackerFactionId]) {
    const prev = matrix[victimFactionId][attackerFactionId];
    setSymmetricRelation(matrix, victimFactionId, attackerFactionId, prev.relation - 6);
    if (prev.status === 'war') {
      addWarExhaustion(matrix, victimFactionId, attackerFactionId, 8);
    } else if (matrix[victimFactionId][attackerFactionId].status === 'war') {
      events.push({
        type: 'war_declared',
        factionA: victimFactionId,
        factionB: attackerFactionId,
        headline: `舰队覆灭触发全面冲突！${getFactionName(victimFactionId)}与${getFactionName(attackerFactionId)}正式宣战！`,
      });
    }
  }
  return {
    world: {
      stations: world.stations.map(cloneStation),
      sim: { ...world.sim, fleets: world.sim.fleets.map(cloneFleet), diplomacy: syncStandingMap(matrix), diplomacyMatrix: matrix },
      events,
    },
    events,
  };
}

export function computeSectorUnrest(
  stations: readonly StationState[],
  diplomacy: Readonly<Record<string, Readonly<Record<string, DiplomacyStanding>>>>,
): SectorUnrestMetrics {
  const factionIds = Object.keys(diplomacy);
  let warPairs = 0;
  for (let i = 0; i < factionIds.length; i++) {
    for (let j = i + 1; j < factionIds.length; j++) {
      if (areFactionsAtWar(diplomacy, factionIds[i], factionIds[j])) warPairs += 1;
    }
  }
  let starvedStations = 0;
  for (const st of stations) {
    const maxGar = st.maxGarrison ?? 100;
    if ((st.supplyRatio ?? 1) < 0.55 || (st.garrisonStrength ?? maxGar) < maxGar * 0.5) {
      starvedStations += 1;
    }
  }
  return {
    warPairs,
    starvedStations,
    pirateSpawnMultiplier: Math.min(2, Math.round((1 + warPairs * 0.22 + starvedStations * 0.1) * 100) / 100),
    bonusMaxPirates: Math.min(3, warPairs + Math.floor(starvedStations / 2)),
  };
}
