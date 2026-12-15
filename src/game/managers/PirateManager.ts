import Phaser from 'phaser';
import { createShipFromBlueprint, getBlueprintCatalog } from '../../core/shipGrid';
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
    // 初始在玩家视野外缘附近生成 2 艘海盗，便于快速接敌测试与拾荒
    this.spawnPirateAt(playerX + 430, playerY - 210, 'pirate_raider');
    this.spawnPirateAt(playerX - 520, playerY + 260, 'pirate_frigate');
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
        const bpId = Math.random() > 0.45 ? 'pirate_raider' : 'pirate_frigate';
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
        const angleToPlayer = Math.atan2(playerShip.y - ship.y, playerShip.x - ship.x) + Math.PI / 2;
        const headingDiff = Math.abs(Phaser.Math.Angle.Wrap(angleToPlayer - ship.rotation));

        input = {
          thrustForward: distToPlayer > IDEAL_MAX_DIST,
          thrustReverse: distToPlayer < IDEAL_MIN_DIST,
          brake: distToPlayer >= IDEAL_MIN_DIST && distToPlayer <= IDEAL_MAX_DIST && ship.getSpeed() > 110,
          turnLeft: false,
          turnRight: false,
          aimWorldX: playerShip.x,
          aimWorldY: playerShip.y,
          usePointerAim: true,
        };

        if (distToPlayer <= FIRE_RANGE && headingDiff <= 0.34) {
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
