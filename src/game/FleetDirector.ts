import Phaser from 'phaser';
import { applyPlayerDiplomacyImpact, computePriceHotspots, isHostilePair, normalizeDiplomacyMatrix, resolvePlayerFactionStanding } from '../core/diplomacy';
import { getFactions } from '../core/economy';
import { eventBus } from '../core/eventBus';
import { BOSS_ZONE } from '../core/missions';
import { recordPlayerWarLoss } from '../core/playerDiplomacy';
import { createShipFromBlueprint } from '../core/shipGrid';
import type { CombatFaction, DiplomacyStanding, FleetShipState, PlayerBaseState, PlayerState, PoiState, StationState, WorldFleet, WorldSimEvent, WorldSimState, WorldState } from '../core/types';
import {
  type SectorUnrestMetrics,
  applyFactionSiegeHit,
  areFactionsAtWar,
  computeSectorUnrest,
  createInitialWorldState,
  normalizeStationEconomy,
  recordNpcFleetLoss,
  removeFleetFromWorld,
  tickWorld,
} from '../core/worldSim';
import { ShipEntity } from './entities/ShipEntity';
import type { CombatManager } from './managers/CombatManager';
import { renderConvoyChevrons, steerConvoyShip } from './managers/ConvoySteering';
import type { SalvageManager } from './managers/SalvageManager';

export const HYDRATE_RADIUS = 2000;
export const DEHYDRATE_RADIUS = 2500;
const MACRO_TICK_INTERVAL_SEC = 0.5;
const STARMAP_EMIT_INTERVAL_SEC = 0.25;

interface HydratedShipEntry {
  shipState: FleetShipState;
  entity: ShipEntity;
}

export class FleetDirector {
  private readonly scene: Phaser.Scene;
  private readonly indicatorGraphics: Phaser.GameObjects.Graphics;
  private readonly factionNames: Map<string, string>;
  private readonly factionColors: Map<string, string>;
  private readonly hydratedFleets = new Map<string, HydratedShipEntry[]>();
  private readonly shipToFleet = new Map<string, { fleetId: string; shipId: string }>();
  private worldState: WorldState;
  private macroElapsedSec = 0;
  private starMapElapsedSec = STARMAP_EMIT_INTERVAL_SEC;

  constructor(scene: Phaser.Scene, initialStations?: readonly StationState[], savedSim?: WorldSimState) {
    this.scene = scene;
    this.worldState = createInitialWorldState(initialStations, savedSim);
    this.indicatorGraphics = scene.add.graphics().setDepth(24);
    const factions = getFactions();
    this.factionNames = new Map(factions.map((f) => [f.id, f.name]));
    this.factionColors = new Map(factions.map((f) => [f.id, f.color]));
  }

  update(
    dtSec: number,
    nowMs: number,
    playerShip: ShipEntity,
    pirates: readonly ShipEntity[],
    combat: CombatManager,
    _salvage: SalvageManager,
    onStationsUpdated: (stations: readonly StationState[]) => void,
    playerState: PlayerState,
    extraStarMap?: { pois?: PoiState[]; playerBase?: PlayerBaseState },
  ): void {
    this.syncHydratedShipsToWorld();
    this.macroElapsedSec += dtSec;
    let ticked = false;
    if (this.macroElapsedSec >= MACRO_TICK_INTERVAL_SEC) {
      this.worldState = tickWorld(this.worldState, this.macroElapsedSec);
      this.macroElapsedSec = 0;
      ticked = true;
      onStationsUpdated(this.worldState.stations);
      const activeIds = new Set(this.worldState.sim.fleets.map((f) => f.id));
      for (const fleetId of [...this.hydratedFleets.keys()]) {
        if (!activeIds.has(fleetId)) this.destroyHydratedFleet(fleetId);
      }
      this.broadcastWorldEvents(this.worldState.events ?? []);
    }

    const toRemove: string[] = [];
    for (const fleet of this.worldState.sim.fleets) {
      const dist = Math.hypot(fleet.x - playerShip.x, fleet.y - playerShip.y);
      if (!fleet.hydrated && dist <= HYDRATE_RADIUS && fleet.ships.length > 0) {
        this.hydrateFleet(fleet);
      } else if (fleet.hydrated && dist > DEHYDRATE_RADIUS) {
        this.dehydrateFleet(fleet);
        const hasLead = fleet.ships.some((s) => s.role === 'lead');
        const hasCargo = Object.values(fleet.cargo).some((q) => q > 0);
        if (fleet.ships.length === 0 || (fleet.role === 'convoy' && !hasLead && !hasCargo)) toRemove.push(fleet.id);
      }
    }
    for (const fleetId of toRemove) this.worldState = removeFleetFromWorld(this.worldState, fleetId);

    this.updateHydratedConvoys(dtSec, nowMs, playerShip, pirates, combat, playerState);
    renderConvoyChevrons(this.indicatorGraphics, playerShip, this.worldState.sim.fleets);

    this.starMapElapsedSec += dtSec;
    if (ticked || this.starMapElapsedSec >= STARMAP_EMIT_INTERVAL_SEC) {
      this.starMapElapsedSec = 0;
      this.emitStarMapUpdate(playerShip, playerState, extraStarMap);
    }
  }

  private broadcastWorldEvents(events: readonly WorldSimEvent[]): void {
    for (const ev of events) {
      if (ev.type === 'war_declared' || ev.type === 'truce_signed') {
        const isTruce = ev.type === 'truce_signed';
        eventBus.emit('world:news', { id: `${ev.type}_${Date.now()}`, stationId: ev.factionA, stationName: isTruce ? '星域停战' : '星域外交', title: isTruce ? '停战协议' : '派系宣战', headline: ev.headline, direction: isTruce ? 'drop' : 'surge' });
      } else if (ev.type === 'invasion_dispatched' || ev.type === 'station_captured') {
        const isCap = ev.type === 'station_captured';
        eventBus.emit('world:news', { id: `${ev.type}_${Date.now()}`, stationId: isCap ? ev.stationId : ev.targetStationId, stationName: isCap ? ev.stationName : '星域外交', title: isCap ? '空间站易主' : '远征出动', headline: ev.headline, direction: 'surge' });
      }
    }
  }

  private emitStarMapUpdate(
    playerShip: ShipEntity,
    playerState: PlayerState,
    extraStarMap?: { pois?: PoiState[]; playerBase?: PlayerBaseState },
  ): void {
    const matrix = normalizeDiplomacyMatrix(this.worldState.sim.diplomacyMatrix, this.worldState.sim.diplomacy);
    eventBus.emit('starmap:update', {
      stations: this.worldState.stations,
      fleets: this.worldState.sim.fleets.map((f) => ({ id: f.id, factionId: f.factionId, role: f.role, x: f.x, y: f.y, originStationId: f.originStationId, targetStationId: f.targetStationId })),
      diplomacyMatrix: matrix, playerReputation: { ...playerState.reputation }, playerX: playerShip.x, playerY: playerShip.y,
      hotspots: computePriceHotspots(this.worldState.stations, 5),
      missions: (playerState.activeMissions ?? []).map((m) => ({ ...m, reward: { ...m.reward } })),
      bossZone: {
        id: BOSS_ZONE.id, name: BOSS_ZONE.name, x: BOSS_ZONE.x, y: BOSS_ZONE.y,
        radius: BOSS_ZONE.radius, bossName: BOSS_ZONE.bossName, defeated: Boolean(playerState.bossDefeated),
      },
      ...(extraStarMap?.pois ? { pois: extraStarMap.pois } : {}),
      ...(extraStarMap?.playerBase ? { playerBase: extraStarMap.playerBase } : {}),
      ...(playerState.playerDiplomacy ? { playerDiplomacy: playerState.playerDiplomacy } : {}),
      playerCredits: playerState.credits,
      playerCargo: { ...playerState.cargo },
      simTimeSec: this.worldState.sim.simTimeSec,
      ...(playerState.activeEventModifiers ? { activeEventModifiers: playerState.activeEventModifiers } : {}),
    });
  }

  getSimTimeSec(): number { return this.worldState.sim.simTimeSec; }

  private hydrateFleet(fleet: WorldFleet): void {
    const entries: HydratedShipEntry[] = [];
    const factionLabel = this.factionNames.get(fleet.factionId) ?? fleet.factionId;
    const labelColor = this.factionColors.get(fleet.factionId) ?? '#fde68a';
    for (const shipState of fleet.ships) {
      if (shipState.cells.length === 0) continue;
      const entity = new ShipEntity(this.scene, fleet.x + shipState.offsetX, fleet.y + shipState.offsetY, shipState.cells, {
        faction: 'convoy',
        factionId: fleet.factionId,
        label: `[${factionLabel}] ${shipState.name}`,
        labelColor,
      });
      entity.rotation = Math.atan2(fleet.vy, fleet.vx) + Math.PI / 2;
      entity.setVelocity(fleet.vx, fleet.vy);
      entries.push({ shipState, entity });
      this.shipToFleet.set(entity.shipId, { fleetId: fleet.id, shipId: shipState.id });
    }
    if (entries.length > 0) {
      this.hydratedFleets.set(fleet.id, entries);
      fleet.hydrated = true;
    }
  }

  private dehydrateFleet(fleet: WorldFleet): void {
    const entries = this.hydratedFleets.get(fleet.id);
    if (entries) {
      const alive = entries.filter((e) => !e.entity.isDestroyed());
      if (alive.length > 0) {
        const anchor = alive.find((e) => e.shipState.role === 'lead') ?? alive[0];
        const vel = anchor.entity.getVelocity();
        fleet.x = anchor.entity.x; fleet.y = anchor.entity.y; fleet.vx = vel.x; fleet.vy = vel.y;
        fleet.ships = alive.map((e) => ({
          ...e.shipState, cells: e.entity.getCells(), offsetX: e.entity.x - fleet.x, offsetY: e.entity.y - fleet.y,
        }));
      } else {
        fleet.ships = [];
      }
    }
    this.destroyHydratedFleet(fleet.id);
    fleet.hydrated = false;
  }

  private destroyHydratedFleet(fleetId: string): void {
    const entries = this.hydratedFleets.get(fleetId);
    if (!entries) return;
    for (const entry of entries) {
      this.shipToFleet.delete(entry.entity.shipId);
      entry.entity.destroy();
    }
    this.hydratedFleets.delete(fleetId);
  }

  private syncHydratedShipsToWorld(): void {
    for (const fleet of this.worldState.sim.fleets) {
      if (!fleet.hydrated) continue;
      const entries = this.hydratedFleets.get(fleet.id);
      if (!entries) continue;
      const alive = entries.filter((e) => !e.entity.isDestroyed());
      if (alive.length === 0) continue;
      const anchor = alive.find((e) => e.shipState.role === 'lead') ?? alive[0];
      const vel = anchor.entity.getVelocity();
      fleet.x = anchor.entity.x; fleet.y = anchor.entity.y; fleet.vx = vel.x; fleet.vy = vel.y;
      for (const entry of alive) {
        entry.shipState.cells = entry.entity.getCells();
        entry.shipState.offsetX = entry.entity.x - fleet.x;
        entry.shipState.offsetY = entry.entity.y - fleet.y;
      }
    }
  }

  private updateHydratedConvoys(
    dtSec: number,
    nowMs: number,
    playerShip: ShipEntity,
    pirates: readonly ShipEntity[],
    combat: CombatManager,
    playerState: PlayerState,
  ): void {
    const stationMap = new Map(this.worldState.stations.map((s) => [s.id, s]));
    const allFactionShips = this.getActiveConvoyShips();
    const isFactionHostile = (facA: string, facB: string): boolean =>
      isHostilePair(facA, facB, this.worldState.sim.diplomacy);

    for (const fleet of this.worldState.sim.fleets) {
      if (!fleet.hydrated) continue;
      const entries = this.hydratedFleets.get(fleet.id);
      const targetStation = stationMap.get(fleet.targetStationId);
      if (!entries || !targetStation) continue;
      const lead = entries.find((e) => e.shipState.role === 'lead' && !e.entity.isDestroyed());
      const anchorX = lead ? lead.entity.x : fleet.x;
      const anchorY = lead ? lead.entity.y : fleet.y;
      const standing = resolvePlayerFactionStanding(fleet.factionId, playerState.reputation, playerState.playerDiplomacy);
      const hostileToPlayer = Boolean(fleet.aggroPlayer) || standing === 'war' || standing === 'hostile';
      const alliedToPlayer = standing === 'allied' && Boolean(playerState.playerDiplomacy?.[fleet.factionId]?.militaryAlliance);
      const isTargetStationHostile = areFactionsAtWar(this.worldState.sim.diplomacy, fleet.factionId, targetStation.factionId);
      for (const entry of entries) {
        if (!entry.entity.isDestroyed()) {
          steerConvoyShip(
            entry.entity, entry.shipState, anchorX, anchorY, targetStation, fleet.speed,
            hostileToPlayer, dtSec, nowMs, playerShip, pirates, combat, alliedToPlayer,
            fleet.role, allFactionShips, isFactionHostile, isTargetStationHostile,
          );
        }
      }
    }
  }

  applyNpcSiegeHits(
    hits: ReadonlyArray<{ stationId: string; attackerFactionId: string; damage: number }>,
    onStationsUpdated: (stations: readonly StationState[]) => void,
  ): void {
    if (hits.length === 0) return;
    let changed = false;
    for (const hit of hits) {
      const res = applyFactionSiegeHit(this.worldState, hit.stationId, hit.attackerFactionId, hit.damage);
      this.worldState = res.world;
      changed = true;
      if (res.events.length > 0) this.broadcastWorldEvents(res.events);
      if (res.captured) {
        const st = this.worldState.stations.find((s) => s.id === hit.stationId);
        if (st) {
          eventBus.emit('ui:toast', {
            message: `战报：【${st.name}】在舰队围攻下易主！归入 ${this.factionNames.get(st.factionId) ?? st.factionId}`,
            level: 'warning',
          });
        }
      }
    }
    if (changed) onStationsUpdated(this.worldState.stations);
  }

  getSectorUnrest(): SectorUnrestMetrics {
    return computeSectorUnrest(this.worldState.stations, this.worldState.sim.diplomacy);
  }

  private applyDiplomacyImpact(playerState: PlayerState, kind: 'attack_convoy' | 'destroy_convoy' | 'assist_defense', factionId: string): void {
    const res = applyPlayerDiplomacyImpact(this.worldState, playerState.reputation, { kind, factionId });
    this.worldState = res.world;
    Object.assign(playerState.reputation, res.reputation);
    this.broadcastWorldEvents(res.events);
  }

  handleShipDamaged(target: ShipEntity, attackerFaction: CombatFaction, playerState: PlayerState): void {
    const ref = this.shipToFleet.get(target.shipId);
    if (!ref) return;
    const fleet = this.worldState.sim.fleets.find((f) => f.id === ref.fleetId);
    if (!fleet) return;
    const shipState = fleet.ships.find((s) => s.id === ref.shipId);
    if (shipState) shipState.cells = target.getCells();
    if (attackerFaction === 'player' && !fleet.aggroPlayer) {
      fleet.aggroPlayer = true;
      this.applyDiplomacyImpact(playerState, 'attack_convoy', fleet.factionId);
    }
  }

  handleConvoyShipDestroyed(
    ship: ShipEntity,
    salvage: SalvageManager,
    playerState: PlayerState,
    attackerFaction?: CombatFaction,
    attackerFactionId?: string,
  ): void {
    const ref = this.shipToFleet.get(ship.shipId);
    if (!ref) return;
    this.shipToFleet.delete(ship.shipId);
    const entries = this.hydratedFleets.get(ref.fleetId);
    if (entries) {
      const idx = entries.findIndex((e) => e.entity === ship);
      if (idx !== -1) entries.splice(idx, 1);
    }
    ship.destroy();

    const fleet = this.worldState.sim.fleets.find((f) => f.id === ref.fleetId);
    if (!fleet) return;
    const destroyedMeta = fleet.ships.find((s) => s.id === ref.shipId);
    fleet.ships = fleet.ships.filter((s) => s.id !== ref.shipId);

    const byPlayer = attackerFaction === 'player' || attackerFaction === 'wingman';
    const factionName = this.factionNames.get(fleet.factionId) ?? fleet.factionId;
    if (byPlayer) {
      recordPlayerWarLoss(playerState, fleet.factionId);
      this.applyDiplomacyImpact(playerState, 'destroy_convoy', fleet.factionId);
    } else if (attackerFaction === 'convoy' && attackerFactionId) {
      const res = recordNpcFleetLoss(this.worldState, fleet.factionId, attackerFactionId);
      this.worldState = res.world;
      this.broadcastWorldEvents(res.events);
    }

    if ((destroyedMeta?.role === 'lead' || fleet.ships.length === 0) && Object.values(fleet.cargo).some((q) => q > 0)) {
      salvage.spawnCargoLoot(ship.x, ship.y, fleet.cargo, 60);
      fleet.cargo = {};
      eventBus.emit('ui:toast', {
        message: byPlayer ? '劫掠商队货船！货物与残骸已散落太空' : `${factionName}商队遭劫毁，货物散落太空！`,
        level: byPlayer ? 'success' : 'info',
      });
    } else if (destroyedMeta?.role === 'escort' && byPlayer) {
      eventBus.emit('ui:toast', { message: '击毁商队护航艇！', level: 'info' });
    }
    if (fleet.ships.length === 0) {
      this.hydratedFleets.delete(ref.fleetId);
      this.worldState = removeFleetFromWorld(this.worldState, ref.fleetId);
    }
  }

  handlePirateDestroyed(pirate: ShipEntity, playerState: PlayerState): void {
    let nearestFaction: string | null = null;
    let bestDist = 900;
    for (const st of this.worldState.stations) {
      const d = Math.hypot(st.x - pirate.x, st.y - pirate.y);
      if (d < bestDist) { bestDist = d; nearestFaction = st.factionId; }
    }
    for (const fl of this.worldState.sim.fleets) {
      const d = Math.hypot(fl.x - pirate.x, fl.y - pirate.y);
      if (d < bestDist) { bestDist = d; nearestFaction = fl.factionId; }
    }
    if (nearestFaction) {
      this.applyDiplomacyImpact(playerState, 'assist_defense', nearestFaction);
      const name = this.factionNames.get(nearestFaction) ?? nearestFaction;
      eventBus.emit('ui:toast', { message: `协助 ${name} 清剿海盗，派系好感 +10`, level: 'info' });
    }
  }

  getWorldState(): WorldState {
    this.syncHydratedShipsToWorld();
    return this.worldState;
  }

  setWorldState(nextWorld: WorldState): void {
    this.worldState = nextWorld;
  }

  clearFactionAggro(factionId: string): void {
    for (const fleet of this.worldState.sim.fleets) {
      if (fleet.factionId === factionId) fleet.aggroPlayer = false;
    }
  }

  spawnAlliedPatrolSquad(factionId: string, nearX: number, nearY: number): void {
    const homeStation = this.worldState.stations.find((s) => s.factionId === factionId) ?? this.worldState.stations[0];
    if (!homeStation) return;
    const fleetId = `ally_patrol_${this.worldState.sim.nextFleetSeq++}`;
    const fleet: WorldFleet = {
      id: fleetId,
      factionId,
      role: 'patrol',
      x: nearX + 180,
      y: nearY + 120,
      vx: 0,
      vy: 0,
      speed: 135,
      originStationId: homeStation.id,
      targetStationId: homeStation.id,
      cargo: {},
      hydrated: false,
      ships: [
        { id: `${fleetId}_lead`, blueprintId: 'faction_vanguard', name: '盟军协防先锋', role: 'lead', cells: createShipFromBlueprint('faction_vanguard'), offsetX: 0, offsetY: 0 },
        { id: `${fleetId}_escort`, blueprintId: 'convoy_escort', name: '盟军协防护卫', role: 'escort', cells: createShipFromBlueprint('convoy_escort'), offsetX: -75, offsetY: 65 },
      ],
    };
    this.worldState.sim.fleets.push(fleet);
    this.hydrateFleet(fleet);
  }

  spawnStationDefenseFleet(station: StationState, waveIndex: number, shipCount: number): void {
    const fleetId = `defense_${station.id}_w${waveIndex}_${this.worldState.sim.nextFleetSeq++}`;
    const blueprints = shipCount >= 3
      ? ['faction_vanguard', 'faction_vanguard', 'convoy_escort']
      : ['faction_vanguard', 'convoy_escort'];
    const ships: FleetShipState[] = blueprints.map((bpId, idx) => {
      const ang = (idx / blueprints.length) * Math.PI * 2;
      return {
        id: `${fleetId}_${idx}`,
        blueprintId: bpId,
        name: idx === 0 ? '空间站拦截领队' : '空间站防卫护卫',
        role: idx === 0 ? 'lead' : 'escort',
        cells: createShipFromBlueprint(bpId),
        offsetX: Math.round(Math.cos(ang) * 150),
        offsetY: Math.round(Math.sin(ang) * 150),
      };
    });
    const fleet: WorldFleet = {
      id: fleetId,
      factionId: station.factionId,
      role: 'patrol',
      x: station.x,
      y: station.y,
      vx: 0,
      vy: 0,
      speed: 175,
      originStationId: station.id,
      targetStationId: station.id,
      cargo: {},
      hydrated: false,
      aggroPlayer: true,
      ships,
    };
    this.worldState.sim.fleets.push(fleet);
    this.hydrateFleet(fleet);
    eventBus.emit('ui:toast', {
      message: `⚠ 【${station.name}】紧急派出派系防卫拦截舰队 (${shipCount} 艘) 迎击！`,
      level: 'danger',
    });
  }

  pushStarMapSnapshot(
    playerShip: ShipEntity,
    playerState: PlayerState,
    extraStarMap?: { pois?: PoiState[]; playerBase?: PlayerBaseState },
  ): void {
    this.emitStarMapUpdate(playerShip, playerState, extraStarMap);
  }

  syncStationState(station: StationState): void {
    const normalized = normalizeStationEconomy(station);
    this.worldState = { ...this.worldState, stations: this.worldState.stations.map((s) => (s.id === normalized.id ? normalized : s)) };
  }

  replaceStations(stations: readonly StationState[]): void {
    this.worldState = { ...this.worldState, stations: stations.map(normalizeStationEconomy) };
  }

  getActiveConvoyShips(): ShipEntity[] {
    const ships: ShipEntity[] = [];
    for (const entries of this.hydratedFleets.values()) {
      for (const entry of entries) if (!entry.entity.isDestroyed()) ships.push(entry.entity);
    }
    return ships;
  }

  getActiveConvoyCount(): number { return this.worldState.sim.fleets.filter((f) => f.role === 'convoy').length; }
  getDiplomacyStandings(): Readonly<Record<string, Readonly<Record<string, DiplomacyStanding>>>> { return this.worldState.sim.diplomacy; }
  isShipAggroPlayer(shipId: string): boolean {
    const ref = this.shipToFleet.get(shipId);
    if (!ref) return false;
    return Boolean(this.worldState.sim.fleets.find((f) => f.id === ref.fleetId)?.aggroPlayer);
  }

  getSaveSnapshot(): { stations: StationState[]; worldSim: WorldSimState } {
    this.syncHydratedShipsToWorld();
    const cloned = createInitialWorldState(this.worldState.stations, this.worldState.sim);
    return { stations: cloned.stations, worldSim: cloned.sim };
  }

  destroy(): void {
    this.indicatorGraphics.destroy();
    for (const fleetId of [...this.hydratedFleets.keys()]) this.destroyHydratedFleet(fleetId);
    this.shipToFleet.clear();
  }
}
