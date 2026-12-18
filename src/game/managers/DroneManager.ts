import Phaser from 'phaser';
import { getModuleDef, getPowerEfficiency } from '../../core/shipGrid';
import { ASSET_KEYS } from '../ProceduralAssets';
import type { ShipEntity } from '../entities/ShipEntity';
import type { CombatManager } from './CombatManager';

interface DroneUnit {
  ownerId: string;
  sprite: Phaser.GameObjects.Image;
  vx: number;
  vy: number;
  orbitPhase: number;
  lastFireMs: number;
}

const MAX_DRONES_PER_SHIP = 6;
const DRONE_MAX_SPEED = 360;

export class DroneManager {
  private readonly scene: Phaser.Scene;
  private readonly drones: DroneUnit[] = [];

  constructor(scene: Phaser.Scene) {
    this.scene = scene;
  }

  private getDroneSpec(ship: ShipEntity): { damage: number; range: number; fireRateMs: number } {
    for (const cell of ship.getCells()) {
      const def = getModuleDef(cell.moduleId);
      if (def?.stats.droneCapacity) {
        return {
          damage: def.stats.droneDamage ?? 10,
          range: def.stats.droneRange ?? 440,
          fireRateMs: def.stats.droneFireRateMs ?? 500,
        };
      }
    }
    return { damage: 10, range: 440, fireRateMs: 500 };
  }

  private findTarget(
    owner: ShipEntity,
    allShips: readonly ShipEntity[],
    maxRange: number,
    isHostilePairFn?: (a: ShipEntity, b: ShipEntity) => boolean,
  ): ShipEntity | null {
    let best: ShipEntity | null = null;
    let bestDist = maxRange * 1.35;

    for (const other of allShips) {
      if (other === owner || other.isDestroyed()) continue;
      const isHostile = isHostilePairFn
        ? isHostilePairFn(owner, other)
        : owner.faction === 'player' || owner.faction === 'wingman'
          ? other.faction === 'pirate'
          : owner.faction === 'pirate'
            ? other.faction === 'player' || other.faction === 'wingman' || other.faction === 'convoy'
            : other.faction === 'pirate';
      if (!isHostile) continue;

      const d = Math.hypot(other.x - owner.x, other.y - owner.y);
      if (d < bestDist) {
        bestDist = d;
        best = other;
      }
    }
    return best;
  }

  private syncShipDrones(livingShips: readonly ShipEntity[]): void {
    const desiredByOwner = new Map<string, ShipEntity>();
    for (const ship of livingShips) {
      if (!ship.isDestroyed() && ship.getStats().droneCapacity > 0) {
        desiredByOwner.set(ship.shipId, ship);
      }
    }

    for (let i = this.drones.length - 1; i >= 0; i--) {
      const d = this.drones[i];
      const owner = desiredByOwner.get(d.ownerId);
      const cap = owner ? Math.min(MAX_DRONES_PER_SHIP, owner.getStats().droneCapacity) : 0;
      const existingCount = this.drones.filter((x) => x.ownerId === d.ownerId).length;
      if (!owner || existingCount > cap) {
        d.sprite.destroy();
        this.drones.splice(i, 1);
      }
    }

    for (const [ownerId, owner] of desiredByOwner.entries()) {
      const cap = Math.min(MAX_DRONES_PER_SHIP, owner.getStats().droneCapacity);
      const current = this.drones.filter((x) => x.ownerId === ownerId).length;
      const tint =
        owner.faction === 'player'
          ? 0xc084fc
          : owner.faction === 'wingman'
            ? 0x22d3ee
            : owner.faction === 'convoy'
              ? 0xfbbf24
              : 0xf87171;
      for (let idx = current; idx < cap; idx++) {
        const angle = (idx / Math.max(1, cap)) * Math.PI * 2;
        const r = owner.getBoundingRadius() + 34;
        const sprite = this.scene.add
          .image(owner.x + Math.cos(angle) * r, owner.y + Math.sin(angle) * r, ASSET_KEYS.droneMini)
          .setDepth(23)
          .setTint(tint);
        this.drones.push({ ownerId, sprite, vx: 0, vy: 0, orbitPhase: angle, lastFireMs: 0 });
      }
    }
  }

  update(
    dtSec: number,
    nowMs: number,
    allShips: readonly ShipEntity[],
    combat: CombatManager,
    isHostilePairFn?: (a: ShipEntity, b: ShipEntity) => boolean,
  ): void {
    this.syncShipDrones(allShips);
    const byId = new Map(allShips.map((s) => [s.shipId, s]));

    for (const drone of this.drones) {
      const owner = byId.get(drone.ownerId);
      if (!owner || owner.isDestroyed()) continue;

      const stats = owner.getStats();
      const efficiency = getPowerEfficiency(stats.powerBalance);
      const spec = this.getDroneSpec(owner);
      const target = this.findTarget(owner, allShips, spec.range, isHostilePairFn);

      drone.orbitPhase += dtSec * (target ? 2.4 : 1.7);
      let goalX: number;
      let goalY: number;

      if (target) {
        const strafeR = Math.max(105, target.getBoundingRadius() + 75);
        goalX = target.x + Math.cos(drone.orbitPhase) * strafeR;
        goalY = target.y + Math.sin(drone.orbitPhase) * strafeR;
      } else {
        const orbitR = owner.getBoundingRadius() + 34;
        goalX = owner.x + Math.cos(drone.orbitPhase) * orbitR;
        goalY = owner.y + Math.sin(drone.orbitPhase) * orbitR;
      }

      const toGoalX = goalX - drone.sprite.x;
      const toGoalY = goalY - drone.sprite.y;
      const distGoal = Math.hypot(toGoalX, toGoalY);
      const desiredSpeed = Math.min(DRONE_MAX_SPEED, distGoal * 4.2);
      const desiredVx = distGoal > 1 ? (toGoalX / distGoal) * desiredSpeed : 0;
      const desiredVy = distGoal > 1 ? (toGoalY / distGoal) * desiredSpeed : 0;

      const blend = Math.min(1, dtSec * 6.5);
      drone.vx = Phaser.Math.Linear(drone.vx, desiredVx, blend);
      drone.vy = Phaser.Math.Linear(drone.vy, desiredVy, blend);
      drone.sprite.x += drone.vx * dtSec;
      drone.sprite.y += drone.vy * dtSec;

      if (target) {
        const aimAngle = Math.atan2(target.y - drone.sprite.y, target.x - drone.sprite.x) + Math.PI / 2;
        drone.sprite.setRotation(aimAngle);
        const distTarget = Math.hypot(target.x - drone.sprite.x, target.y - drone.sprite.y);
        const cooldownMs = Math.round(spec.fireRateMs / efficiency);
        if (distTarget <= spec.range && nowMs - drone.lastFireMs >= cooldownMs) {
          drone.lastFireMs = nowMs;
          const dx = Math.sin(aimAngle);
          const dy = -Math.cos(aimAngle);
          const tint = owner.faction === 'pirate' ? 0xf87171 : 0xd8b4fe;
          combat.spawnDroneShot(
            drone.sprite.x + dx * 10,
            drone.sprite.y + dy * 10,
            aimAngle,
            dx * 680,
            dy * 680,
            spec.damage,
            spec.range,
            owner.faction,
            tint,
            owner.factionId,
            owner.shipId,
          );
        }
      } else if (Math.hypot(drone.vx, drone.vy) > 12) {
        drone.sprite.setRotation(Math.atan2(drone.vy, drone.vx) + Math.PI / 2);
      }
    }
  }

  getDroneCountFor(shipId: string): number {
    return this.drones.filter((d) => d.ownerId === shipId).length;
  }

  destroy(): void {
    for (const drone of this.drones) {
      drone.sprite.destroy();
    }
    this.drones.length = 0;
  }
}
