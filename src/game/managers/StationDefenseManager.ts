import Phaser from 'phaser';
import { applyPlayerStationSiegeDamage } from '../../core/ambitions';
import { checkPlayerIff, isHostilePair } from '../../core/diplomacy';
import { eventBus } from '../../core/eventBus';
import { PLAYER_BASE_FACTION_ID } from '../../core/playerBase';
import {
  evaluateStationDefenseWave,
  getStationCounterFireRange,
  getStationTurretRange,
} from '../../core/sectorZones';
import type { DiplomacyStanding, PlayerFactionDiplomacy, PlayerState, StationState } from '../../core/types';
import { areFactionsAtWar } from '../../core/worldSim';
import type { ShipEntity } from '../entities/ShipEntity';
import type { CombatCallbacks, CombatManager } from './CombatManager';

const TURRET_FIRE_COOLDOWN_MS = 360;
const TURRET_BEAM_DAMAGE = 28;
const TURRET_COUNTER_BEAM_DAMAGE = 34;
const SIEGE_ALERT_DURATION_MS = 14000;
const COUNTER_BEAM_WARN_COOLDOWN_MS = 6000;
const BEAM_LIFETIME_MS = 160;

interface ActiveBeam {
  x1: number;
  y1: number;
  x2: number;
  y2: number;
  ttlMs: number;
  kind?: 'normal' | 'counter';
}

export class StationDefenseManager {
  private readonly beamGraphics: Phaser.GameObjects.Graphics;
  private readonly stationCooldowns = new Map<string, number>();
  private readonly underSiegeUntilMs = new Map<string, number>();
  private readonly triggeredDefenseWaves = new Map<string, Set<number>>();
  private readonly counterBeamWarnCooldowns = new Map<string, number>();
  private readonly activeBeams: ActiveBeam[] = [];

  constructor(scene: Phaser.Scene) {
    this.beamGraphics = scene.add.graphics().setDepth(27);
  }

  update(
    deltaMs: number,
    nowMs: number,
    stations: readonly StationState[],
    ships: readonly ShipEntity[],
    combat: CombatManager,
    callbacks: CombatCallbacks,
    diplomacy: Readonly<Record<string, Readonly<Record<string, DiplomacyStanding>>>>,
    playerReputation: Readonly<Record<string, number>>,
    isAggroPlayer: (shipId: string) => boolean,
    playerDiplomacy?: Readonly<Record<string, PlayerFactionDiplomacy>>,
  ): void {
    for (const station of stations) {
      const maxGarrison = station.maxGarrison ?? 100;
      const curGarrison = station.garrisonStrength ?? maxGarrison;
      if (curGarrison >= maxGarrison * 0.9) {
        this.triggeredDefenseWaves.delete(station.id);
      }
      if (curGarrison <= 0) continue;
      const nextReady = this.stationCooldowns.get(station.id) ?? 0;
      if (nowMs < nextReady) continue;

      const normalRange = getStationTurretRange(station);
      const isUnderSiege = nowMs <= (this.underSiegeUntilMs.get(station.id) ?? 0);
      let targetShip: ShipEntity | null = null;
      let bestDist = isUnderSiege ? getStationCounterFireRange(station) : normalRange;

      for (const ship of ships) {
        if (ship.isDestroyed()) continue;
        const d = Math.hypot(ship.x - station.x, ship.y - station.y);
        if (d > bestDist) continue;

        const shipFac = ship.faction === 'pirate' ? 'pirate' : ship.faction === 'player' || ship.faction === 'wingman' ? 'player' : ship.factionId;
        const hostile =
          ship.faction === 'pirate' ||
          isHostilePair(station.factionId, shipFac, diplomacy, {
            playerReputation,
            playerDiplomacy,
            aggroPlayer: isAggroPlayer(ship.shipId),
          });
        if (hostile) {
          bestDist = d;
          targetShip = ship;
        }
      }

      if (!targetShip) continue;

      const isCounterBeam = bestDist > normalRange;
      this.stationCooldowns.set(station.id, nowMs + TURRET_FIRE_COOLDOWN_MS);
      this.activeBeams.push({
        x1: station.x,
        y1: station.y,
        x2: targetShip.x,
        y2: targetShip.y,
        ttlMs: BEAM_LIFETIME_MS,
        kind: isCounterBeam ? 'counter' : 'normal',
      });
      combat.applyTurretBeamHit(
        targetShip,
        isCounterBeam ? TURRET_COUNTER_BEAM_DAMAGE : TURRET_BEAM_DAMAGE,
        callbacks,
        station.factionId,
      );

      if (isCounterBeam && targetShip.faction === 'player') {
        const lastWarn = this.counterBeamWarnCooldowns.get(station.id) ?? -99999;
        if (nowMs - lastWarn >= COUNTER_BEAM_WARN_COOLDOWN_MS) {
          this.counterBeamWarnCooldowns.set(station.id, nowMs);
          eventBus.emit('ui:toast', {
            message: `⚠ 【${station.name}】启动远程轨道拦截光束反击超视距袭击！`,
            level: 'warning',
          });
        }
      }

      if (!targetShip.isDestroyed()) {
        const dx = targetShip.x - station.x;
        const dy = targetShip.y - station.y;
        const len = Math.max(1, Math.hypot(dx, dy));
        targetShip.applyImpulse((dx / len) * 140, (dy / len) * 140);
      }
    }

    this.renderBeams(deltaMs);
  }

  resolvePlayerSiege(
    nowMs: number,
    stations: readonly StationState[],
    combat: CombatManager,
    playerState: PlayerState,
    onDefenseWave?: (station: StationState, waveIndex: number, shipCount: number) => void,
  ): StationState[] | null {
    const projs = combat.getActiveProjectiles();
    if (projs.length === 0) return null;

    let nextStations: StationState[] | null = null;
    for (const proj of projs) {
      if (!proj.active || (proj.owner !== 'player' && proj.owner !== 'wingman')) continue;
      const currentList = nextStations ?? stations;
      for (let i = 0; i < currentList.length; i++) {
        const st = currentList[i];
        if (st.factionId === PLAYER_BASE_FACTION_ID) continue;
        if (Math.hypot(proj.x - st.x, proj.y - st.y) > 84) continue;

        const key = `station:${st.id}`;
        if (proj.hitCells.has(key)) continue;
        proj.hitCells.add(key);
        if (!proj.piercing) proj.deactivate();

        const iff = checkPlayerIff(
          { combatFaction: 'station', factionId: st.factionId },
          playerState.reputation,
          playerState.playerDiplomacy,
        );
        if (!iff.canHarm) {
          combat.emitIffDeflectSpark(proj.x, proj.y);
          if (proj.owner === 'player' && iff.blockedByIff) {
            combat.maybeEmitIffWarning(nowMs);
          }
          break;
        }

        const maxGar = st.maxGarrison ?? 100;
        if ((st.garrisonStrength ?? maxGar) <= 0) break;
        const prevGar = st.garrisonStrength ?? maxGar;
        this.underSiegeUntilMs.set(st.id, nowMs + SIEGE_ALERT_DURATION_MS);
        const siege = applyPlayerStationSiegeDamage(st, proj.damage * 0.45);
        if (!nextStations) nextStations = stations.map((s) => ({ ...s, inventory: { ...s.inventory }, targetInventory: { ...s.targetInventory } }));
        nextStations[i] = siege.station;

        const nextGar = siege.station.garrisonStrength ?? 0;
        let waveSet = this.triggeredDefenseWaves.get(st.id);
        if (!waveSet) {
          waveSet = new Set<number>();
          this.triggeredDefenseWaves.set(st.id, waveSet);
        }
        const waveRes = evaluateStationDefenseWave(prevGar, nextGar, maxGar, waveSet);
        if (waveRes.shouldSpawn) {
          waveSet.add(waveRes.waveIndex);
          onDefenseWave?.(siege.station, waveRes.waveIndex, waveRes.shipCount);
        }

        if (siege.garrisonDepleted && prevGar > 0) {
          eventBus.emit('ui:toast', {
            message: `【${st.name}】守备炮台已瘫痪！靠近可占领归入我方势力`,
            level: 'success',
          });
        } else if (Math.floor(prevGar / 25) > Math.floor(nextGar / 25)) {
          const pct = Math.max(0, Math.round((nextGar / maxGar) * 100));
          eventBus.emit('ui:toast', { message: `正在围攻【${st.name}】，剩余驻防 ${pct}%`, level: 'info' });
        }
        break;
      }
    }
    return nextStations;
  }

  resolveFactionStationSiege(
    stations: readonly StationState[],
    combat: CombatManager,
    diplomacy: Readonly<Record<string, Readonly<Record<string, DiplomacyStanding>>>>,
  ): Array<{ stationId: string; attackerFactionId: string; damage: number }> {
    const projs = combat.getActiveProjectiles();
    if (projs.length === 0) return [];
    const hits: Array<{ stationId: string; attackerFactionId: string; damage: number }> = [];
    for (const proj of projs) {
      if (!proj.active || proj.owner !== 'convoy') continue;
      for (const st of stations) {
        if ((st.garrisonStrength ?? 100) <= 0) continue;
        if (!areFactionsAtWar(diplomacy, proj.ownerFactionId, st.factionId)) continue;
        if (Math.hypot(proj.x - st.x, proj.y - st.y) > 88) continue;
        const key = `npc_siege:${st.id}`;
        if (proj.hitCells.has(key)) continue;
        proj.hitCells.add(key);
        if (!proj.piercing) proj.deactivate();
        combat.emitSiegeHitSpark(proj.x, proj.y);
        hits.push({ stationId: st.id, attackerFactionId: proj.ownerFactionId, damage: proj.damage * 0.32 });
        break;
      }
    }
    return hits;
  }

  private renderBeams(deltaMs: number): void {
    this.beamGraphics.clear();
    for (let i = this.activeBeams.length - 1; i >= 0; i--) {
      const b = this.activeBeams[i];
      b.ttlMs -= deltaMs;
      if (b.ttlMs <= 0) {
        this.activeBeams.splice(i, 1);
        continue;
      }
      const alpha = Math.max(0.15, b.ttlMs / BEAM_LIFETIME_MS);
      const isCounter = b.kind === 'counter';
      this.beamGraphics.lineStyle(isCounter ? 12 : 10, isCounter ? 0xbe123c : 0x0284c7, alpha * 0.32);
      this.beamGraphics.lineBetween(b.x1, b.y1, b.x2, b.y2);
      this.beamGraphics.lineStyle(isCounter ? 5.5 : 4.5, isCounter ? 0xfb7185 : 0x38bdf8, alpha * 0.72);
      this.beamGraphics.lineBetween(b.x1, b.y1, b.x2, b.y2);
      this.beamGraphics.lineStyle(isCounter ? 2.1 : 1.8, isCounter ? 0xfef08a : 0xf0f9ff, alpha);
      this.beamGraphics.lineBetween(b.x1, b.y1, b.x2, b.y2);
      this.beamGraphics.lineStyle(1.6, isCounter ? 0xfda4af : 0x7dd3fc, alpha * 0.85);
      this.beamGraphics.strokeCircle(b.x2, b.y2, 8 + (1 - alpha) * 16);
    }
  }

  destroy(): void {
    this.beamGraphics.destroy();
    this.stationCooldowns.clear();
    this.underSiegeUntilMs.clear();
    this.triggeredDefenseWaves.clear();
    this.counterBeamWarnCooldowns.clear();
    this.activeBeams.length = 0;
  }
}
