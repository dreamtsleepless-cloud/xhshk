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
      label: ring === 'outer' ? `☠ ${bp?.name ?? '深空海盗'}` : bp?.name ?? '海盗船',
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
  ): void {
    this.cleanupDestroyed();

    const playerRing = getRiskRing(playerShip.x, playerShip.y);
    const zoneCfg = getZonePirateSpawnConfig(playerRing);
    this.spawnTimerMs += deltaMs;
    if (zoneCfg.allowSpawn && this.spawnTimerMs >= zoneCfg.spawnIntervalMs) {
      this.spawnTimerMs = 0;
      if (this.pirates.length < zoneCfg.maxPirates && !playerShip.isDestroyed()) {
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

      const distToPlayer = Math.hypot(playerShip.x - ship.x, playerShip.y - ship.y);
      const pirateNearSafe = isWithinAnyStationRadius(ship.x, ship.y, stations, STATION_SAFE_ZONE_RADIUS + 140);
      let input: ShipControlInput;

      if (pirateNearSafe) {
        const avoid = computeSafeZoneAvoidanceWaypoint(ship.x, ship.y, ship.x, ship.y, stations);
        input = {
          thrustForward: true, thrustReverse: false, brake: false,
          turnLeft: false, turnRight: false, aimWorldX: avoid.x, aimWorldY: avoid.y, usePointerAim: true,
        };
      } else if (playerAlive && !playerInSafeZone && distToPlayer <= DETECT_RANGE) {
        const stats = ship.getStats();
        const maxWeaponRange = stats.weaponCells.reduce((maxR, cell) => Math.max(maxR, getModuleDef(cell.moduleId)?.stats.range ?? 480), 480);
        const isRammer = stats.ramProwCount > 0;
        const idealMin = isRammer ? 0 : maxWeaponRange >= 800 ? 350 : IDEAL_MIN_DIST;
        const idealMax = isRammer ? 45 : maxWeaponRange >= 800 ? 550 : IDEAL_MAX_DIST;
        const fireRange = Math.max(FIRE_RANGE, Math.min(760, maxWeaponRange * 0.85));
        const angleToPlayer = Math.atan2(playerShip.y - ship.y, playerShip.x - ship.x) + Math.PI / 2;
        const headingDiff = Math.abs(Phaser.Math.Angle.Wrap(angleToPlayer - ship.rotation));

        input = {
          thrustForward: distToPlayer > idealMax,
          thrustReverse: distToPlayer < idealMin,
          brake: !isRammer && distToPlayer >= idealMin && distToPlayer <= idealMax && ship.getSpeed() > 110,
          turnLeft: false, turnRight: false, aimWorldX: playerShip.x, aimWorldY: playerShip.y, usePointerAim: true,
        };
        if (distToPlayer <= fireRange && headingDiff <= 0.34) combat.fireShipWeapons(ship, nowMs);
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
