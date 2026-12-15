import Phaser from 'phaser';
import { createShipFromBlueprint, getBlueprintCatalog, getModuleDef } from '../../core/shipGrid';
import { ShipEntity, type ShipControlInput } from '../entities/ShipEntity';
import type { CombatManager } from './CombatManager';

interface PirateEntry {
  ship: ShipEntity;
  anchorX: number;
  anchorY: number;
  patrolAngle: number;
  tier: number;
}

const MAX_PIRATES = 4;
const SPAWN_INTERVAL_MS = 12000;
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

  spawnInitialWave(playerX: number, playerY: number): void {
    // 初始在玩家视野外缘附近生成多种流派海盗，便于接敌测试与稀有模块拾荒
    this.spawnPirateAt(playerX + 430, playerY - 210, 'pirate_raider');
    this.spawnPirateAt(playerX - 520, playerY + 260, 'pirate_rammer');
    this.spawnPirateAt(playerX + 760, playerY + 460, 'pirate_carrier');
  }

  private pickPirateBlueprint(): string {
    const roll = Math.random();
    if (roll < 0.35) return 'pirate_raider';
    if (roll < 0.6) return 'pirate_frigate';
    if (roll < 0.85) return 'pirate_rammer';
    return 'pirate_carrier';
  }

  private spawnPirateAt(x: number, y: number, blueprintId: string): void {
    const bp = getBlueprintCatalog().find((b) => b.id === blueprintId);
    const cells = createShipFromBlueprint(blueprintId);
    const ship = new ShipEntity(this.scene, x, y, cells, {
      faction: 'pirate',
      label: bp?.name ?? '海盗船',
    });
    ship.rotation = Math.random() * Math.PI * 2;
    this.pirates.push({
      ship,
      anchorX: x,
      anchorY: y,
      patrolAngle: Math.random() * Math.PI * 2,
      tier: bp?.tier ?? 1,
    });
  }

  update(dtSec: number, deltaMs: number, nowMs: number, playerShip: ShipEntity, combat: CombatManager): void {
    this.cleanupDestroyed();

    this.spawnTimerMs += deltaMs;
    if (this.spawnTimerMs >= SPAWN_INTERVAL_MS) {
      this.spawnTimerMs = 0;
      if (this.pirates.length < MAX_PIRATES && !playerShip.isDestroyed()) {
        const angle = Math.random() * Math.PI * 2;
        const dist = 620 + Math.random() * 260;
        const bpId = this.pickPirateBlueprint();
        this.spawnPirateAt(
          playerShip.x + Math.cos(angle) * dist,
          playerShip.y + Math.sin(angle) * dist,
          bpId,
        );
      }
    }

    const playerAlive = !playerShip.isDestroyed();
    for (const entry of this.pirates) {
      const { ship } = entry;
      if (ship.isDestroyed()) continue;

      const distToPlayer = Math.hypot(playerShip.x - ship.x, playerShip.y - ship.y);
      let input: ShipControlInput;

      if (playerAlive && distToPlayer <= DETECT_RANGE) {
        const stats = ship.getStats();
        const maxWeaponRange = stats.weaponCells.reduce((maxR, cell) => {
          const r = getModuleDef(cell.moduleId)?.stats.range ?? 480;
          return Math.max(maxR, r);
        }, 480);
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
          turnLeft: false,
          turnRight: false,
          aimWorldX: playerShip.x,
          aimWorldY: playerShip.y,
          usePointerAim: true,
        };

        if (distToPlayer <= fireRange && headingDiff <= 0.34) {
          combat.fireShipWeapons(ship, nowMs);
        }
      } else {
        entry.patrolAngle += 0.38 * dtSec;
        const waypointX = entry.anchorX + Math.cos(entry.patrolAngle) * 180;
        const waypointY = entry.anchorY + Math.sin(entry.patrolAngle) * 180;
        input = {
          thrustForward: true,
          thrustReverse: false,
          brake: false,
          turnLeft: false,
          turnRight: false,
          aimWorldX: waypointX,
          aimWorldY: waypointY,
          usePointerAim: true,
        };
      }

      ship.updateFlight(dtSec, input);
    }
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

  getShips(): readonly ShipEntity[] {
    return this.pirates.map((p) => p.ship);
  }

  getActiveCount(): number {
    return this.pirates.length;
  }

  getDestroyedCount(): number {
    return this.destroyedCount;
  }

  destroy(): void {
    for (const entry of this.pirates) {
      entry.ship.destroy();
    }
    this.pirates.length = 0;
  }
}
