import Phaser from 'phaser';
import {
  STATION_SAFE_ZONE_RADIUS,
  computeSafeZoneAvoidanceWaypoint,
  findSafePirateSpawnPoint,
  getRiskRing,
  getZonePirateSpawnConfig,
  isWithinAnyStationRadius,
} from '../../core/sectorZones';
import { createShipFromBlueprint, getBlueprintCatalog, getModuleDef } from '../../core/shipGrid';
import type { RiskRing, StationState } from '../../core/types';
import type { SectorUnrestMetrics } from '../../core/worldSim';
import { ShipEntity, type ShipControlInput } from '../entities/ShipEntity';
import type { CombatManager } from './CombatManager';

interface PirateEntry {
  ship: ShipEntity;
  anchorX: number;
  anchorY: number;
  patrolAngle: number;
  tier: number;
  ring: RiskRing;
}

const DETECT_RANGE = 780;
const FIRE_RANGE = 480;
const IDEAL_MIN_DIST = 210;
const IDEAL_MAX_DIST = 340;

export class PirateManager {
  private readonly scene: Phaser.Scene;
  private readonly pirates: PirateEntry[] = [];
  private spawnTimerMs = 0;
  private destroyedCount = 0;

  constructor(scene: Phaser.Scene) {
    this.scene = scene;
  }

  spawnInitialWave(_playerX: number, _playerY: number, stations: readonly StationState[] = []): void {
    // 初始野生海盗仅在中环（远离安全区 >1200px）刷新，内环保持安全供新手发育与跑商
    const anchors: Array<{ x: number; y: number; bp: string }> = [
      { x: 0, y: -2350, bp: 'pirate_raider' },
      { x: 2350, y: 1200, bp: 'pirate_rammer' },
    ];
    for (const a of anchors) {
      const pt = findSafePirateSpawnPoint(a.x, a.y, stations, 120, 420);
      if (pt) this.spawnPirateAt(pt.x, pt.y, a.bp, getRiskRing(pt.x, pt.y));
    }
  }

  private pickBlueprintForRing(ring: RiskRing): string {
    const pool = getZonePirateSpawnConfig(ring).blueprintPool;
    return pool[Math.floor(Math.random() * pool.length)] ?? 'pirate_raider';
  }

  private spawnPirateAt(x: number, y: number, blueprintId: string, ring: RiskRing): void {
    const bp = getBlueprintCatalog().find((b) => b.id === blueprintId);
    const cells = createShipFromBlueprint(blueprintId);
    const ship = new ShipEntity(this.scene, x, y, cells, {
      faction: 'pirate',
      label: ring === 'outer' ? `[深空] ${bp?.name ?? '深空海盗'}` : bp?.name ?? '海盗船',
      labelColor: ring === 'outer' ? '#fb7185' : '#fca5a5',
    });
    ship.rotation = Math.random() * Math.PI * 2;
    this.pirates.push({
      ship,
      anchorX: x,
      anchorY: y,
      patrolAngle: Math.random() * Math.PI * 2,
      tier: bp?.tier ?? 1,
      ring,
    });
  }

  update(
    dtSec: number,
    deltaMs: number,
    nowMs: number,
    playerShip: ShipEntity,
    combat: CombatManager,
    stations: readonly StationState[] = [],
    convoyShips: readonly ShipEntity[] = [],
    unrest?: SectorUnrestMetrics,
  ): void {
    this.cleanupDestroyed();

    const playerRing = getRiskRing(playerShip.x, playerShip.y);
    const zoneCfg = getZonePirateSpawnConfig(playerRing);
    const effectiveMaxPirates = zoneCfg.maxPirates + (unrest?.bonusMaxPirates ?? 0);
    const effectiveIntervalMs = zoneCfg.spawnIntervalMs / Math.max(1, unrest?.pirateSpawnMultiplier ?? 1);
    this.spawnTimerMs += deltaMs;
    if (zoneCfg.allowSpawn && this.spawnTimerMs >= effectiveIntervalMs) {
      this.spawnTimerMs = 0;
      if (this.pirates.length < effectiveMaxPirates && !playerShip.isDestroyed()) {
        const pt = findSafePirateSpawnPoint(playerShip.x, playerShip.y, stations, 760, 1140);
        if (pt) {
          const spawnRing = getRiskRing(pt.x, pt.y);
          if (getZonePirateSpawnConfig(spawnRing).allowSpawn) {
            this.spawnPirateAt(pt.x, pt.y, this.pickBlueprintForRing(spawnRing), spawnRing);
          }
        }
      }
    }

    const playerAlive = !playerShip.isDestroyed();
    const playerInSafeZone = isWithinAnyStationRadius(playerShip.x, playerShip.y, stations, STATION_SAFE_ZONE_RADIUS);

    for (const entry of this.pirates) {
      const { ship } = entry;
      if (ship.isDestroyed()) continue;

      const pirateNearSafe = isWithinAnyStationRadius(ship.x, ship.y, stations, STATION_SAFE_ZONE_RADIUS + 140);
      let input: ShipControlInput;

      let prey: ShipEntity | null = null;
      let preyScore = DETECT_RANGE + 60;
      if (playerAlive && !playerInSafeZone) {
        const dPlayer = Math.hypot(playerShip.x - ship.x, playerShip.y - ship.y);
        if (dPlayer <= DETECT_RANGE) {
          prey = playerShip;
          preyScore = dPlayer;
        }
      }
      for (const convoy of convoyShips) {
        if (convoy.isDestroyed() || convoy.factionId === 'black_market') continue;
        if (isWithinAnyStationRadius(convoy.x, convoy.y, stations, STATION_SAFE_ZONE_RADIUS)) continue;
        const dConvoy = Math.hypot(convoy.x - ship.x, convoy.y - ship.y);
        if (dConvoy <= DETECT_RANGE + 60 && dConvoy * 0.92 < preyScore) {
          preyScore = dConvoy * 0.92;
          prey = convoy;
        }
      }

      if (pirateNearSafe) {
        const avoid = computeSafeZoneAvoidanceWaypoint(ship.x, ship.y, ship.x, ship.y, stations);
        input = {
          thrustForward: true, thrustReverse: false, brake: false,
          turnLeft: false, turnRight: false, aimWorldX: avoid.x, aimWorldY: avoid.y, usePointerAim: true,
        };
      } else if (prey) {
        const distToTarget = Math.hypot(prey.x - ship.x, prey.y - ship.y);
        const stats = ship.getStats();
        const maxWeaponRange = stats.weaponCells.reduce((maxR, cell) => Math.max(maxR, getModuleDef(cell.moduleId)?.stats.range ?? 480), 480);
        const isRammer = stats.ramProwCount > 0;
        const idealMin = isRammer ? 0 : maxWeaponRange >= 800 ? 350 : IDEAL_MIN_DIST;
        const idealMax = isRammer ? 45 : maxWeaponRange >= 800 ? 550 : IDEAL_MAX_DIST;
        const fireRange = Math.max(FIRE_RANGE, Math.min(760, maxWeaponRange * 0.85));
        const angleToTarget = Math.atan2(prey.y - ship.y, prey.x - ship.x) + Math.PI / 2;
        const headingDiff = Math.abs(Phaser.Math.Angle.Wrap(angleToTarget - ship.rotation));

        input = {
          thrustForward: distToTarget > idealMax,
          thrustReverse: distToTarget < idealMin,
          brake: !isRammer && distToTarget >= idealMin && distToTarget <= idealMax && ship.getSpeed() > 110,
          turnLeft: false, turnRight: false, aimWorldX: prey.x, aimWorldY: prey.y, usePointerAim: true,
        };
        if (distToTarget <= fireRange && headingDiff <= 0.34) combat.fireShipWeapons(ship, nowMs, { x: prey.x, y: prey.y });
      } else {
        entry.patrolAngle += 0.38 * dtSec;
        const rawX = entry.anchorX + Math.cos(entry.patrolAngle) * 180;
        const rawY = entry.anchorY + Math.sin(entry.patrolAngle) * 180;
        const safe = computeSafeZoneAvoidanceWaypoint(ship.x, ship.y, rawX, rawY, stations);
        input = {
          thrustForward: true, thrustReverse: false, brake: false,
          turnLeft: false, turnRight: false, aimWorldX: safe.x, aimWorldY: safe.y, usePointerAim: true,
        };
      }

      ship.updateFlight(dtSec, input);
    }
  }

  spawnAmbushNear(x: number, y: number, count: number): void {
    for (let i = 0; i < count; i++) {
      const ang = (i / Math.max(1, count)) * Math.PI * 2 + Math.random() * 0.7;
      const dist = 420 + Math.random() * 140;
      const sx = x + Math.cos(ang) * dist;
      const sy = y + Math.sin(ang) * dist;
      this.spawnPirateAt(sx, sy, i % 2 === 0 ? 'pirate_raider' : 'pirate_rammer', getRiskRing(sx, sy));
    }
  }

  getPirateLootTier(ship: ShipEntity): RiskRing {
    return this.pirates.find((p) => p.ship === ship)?.ring ?? getRiskRing(ship.x, ship.y);
  }

  markDestroyed(ship: ShipEntity): void {
    const idx = this.pirates.findIndex((p) => p.ship === ship);
    if (idx !== -1) {
      this.destroyedCount += 1;
      this.pirates[idx].ship.destroy();
      this.pirates.splice(idx, 1);
    }
  }

  private cleanupDestroyed(): void {
    for (let i = this.pirates.length - 1; i >= 0; i--) {
      if (this.pirates[i].ship.isDestroyed()) {
        this.pirates[i].ship.destroy();
        this.pirates.splice(i, 1);
      }
    }
  }

  getShips(): readonly ShipEntity[] { return this.pirates.map((p) => p.ship); }
  getActiveCount(): number { return this.pirates.length; }
  getDestroyedCount(): number { return this.destroyedCount; }

  destroy(): void {
    for (const entry of this.pirates) entry.ship.destroy();
    this.pirates.length = 0;
  }
}
