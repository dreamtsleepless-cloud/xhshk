import Phaser from 'phaser';
import { getModuleDef, getPowerEfficiency, shipGridToWorld, worldToShipGrid } from '../../core/shipGrid';
import { TILE_SIZE, type CombatFaction } from '../../core/types';
import { ASSET_KEYS } from '../ProceduralAssets';
import { ProjectilePool } from '../entities/Projectile';
import type { ShipEntity } from '../entities/ShipEntity';

export interface CombatCallbacks {
  onDetachedModule: (x: number, y: number, moduleId: string, vx: number, vy: number) => void;
  onPirateDestroyed: (pirate: ShipEntity) => void;
  onPlayerDestroyed: () => void;
  onShipDamaged?: (target: ShipEntity, attackerFaction: CombatFaction) => void;
  onConvoyShipDestroyed?: (ship: ShipEntity) => void;
  onWingmanDestroyed?: (ship: ShipEntity) => void;
}

export class CombatManager {
  private readonly scene: Phaser.Scene;
  private readonly pool: ProjectilePool;
  private readonly sparkEmitter: Phaser.GameObjects.Particles.ParticleEmitter;
  private readonly explosionEmitter: Phaser.GameObjects.Particles.ParticleEmitter;
  private readonly cooldowns = new Map<string, number>();

  constructor(scene: Phaser.Scene) {
    this.scene = scene;
    this.pool = new ProjectilePool(scene, 140);

    this.sparkEmitter = scene.add.particles(0, 0, ASSET_KEYS.particleGlow, {
      lifespan: { min: 140, max: 260 },
      speed: { min: 60, max: 180 },
      scale: { start: 0.55, end: 0.05 },
      alpha: { start: 1, end: 0 },
      tint: [0xffffff, 0xfef08a, 0xf97316],
      blendMode: Phaser.BlendModes.ADD,
      emitting: false,
    });
    this.sparkEmitter.setDepth(28);

    this.explosionEmitter = scene.add.particles(0, 0, ASSET_KEYS.particleGlow, {
      lifespan: { min: 240, max: 460 },
      speed: { min: 45, max: 210 },
      scale: { start: 1.05, end: 0.08 },
      alpha: { start: 1, end: 0 },
      tint: [0xffffff, 0xfdba74, 0xef4444, 0x38bdf8],
      blendMode: Phaser.BlendModes.ADD,
      emitting: false,
    });
    this.explosionEmitter.setDepth(29);
  }

  fireShipWeapons(ship: ShipEntity, nowMs: number): boolean {
    if (ship.isDestroyed()) return false;

    const stats = ship.getStats();
    if (stats.weaponCells.length === 0) return false;

    const efficiency = getPowerEfficiency(stats.powerBalance);
    const forwardX = Math.sin(ship.rotation);
    const forwardY = -Math.cos(ship.rotation);
    const shipVel = ship.getVelocity();
    const tint =
      ship.faction === 'player'
        ? 0x38bdf8
        : ship.faction === 'wingman'
          ? 0x22d3ee
          : ship.faction === 'convoy'
            ? 0xfbbf24
            : 0xf87171;
    let firedAny = false;

    for (const weapon of stats.weaponCells) {
      const def = getModuleDef(weapon.moduleId);
      if (!def) continue;

      const damage = def.stats.damage ?? 15;
      const baseFireRateMs = def.stats.fireRateMs ?? 350;
      const range = def.stats.range ?? 520;
      const projSpeed = def.stats.projectileSpeed ?? 700;

      const cooldownMs = Math.round(baseFireRateMs / efficiency);
      const key = `${ship.shipId}:${weapon.gx},${weapon.gy}`;
      const nextReady = this.cooldowns.get(key) ?? 0;
      if (nowMs < nextReady) continue;

      const muzzle = shipGridToWorld(ship.x, ship.y, ship.rotation, weapon.gx, weapon.gy, TILE_SIZE);
      const spawnX = muzzle.x + forwardX * (TILE_SIZE * 0.6);
      const spawnY = muzzle.y + forwardY * (TILE_SIZE * 0.6);

      this.pool.spawn(
        spawnX,
        spawnY,
        ship.rotation,
        shipVel.x * 0.35 + forwardX * projSpeed,
        shipVel.y * 0.35 + forwardY * projSpeed,
        damage,
        range,
        ship.faction,
        tint,
      );

      this.cooldowns.set(key, nowMs + cooldownMs);
      firedAny = true;
    }

    return firedAny;
  }

  update(
    dtSec: number,
    deltaMs: number,
    playerShip: ShipEntity,
    pirates: readonly ShipEntity[],
    callbacks: CombatCallbacks,
    convoyShips: readonly ShipEntity[] = [],
    wingmen: readonly ShipEntity[] = [],
  ): void {
    this.pool.update(dtSec, deltaMs);

    const hitList = (proj: { x: number; y: number; damage: number; owner: CombatFaction; deactivate: () => void }, targets: readonly ShipEntity[]): boolean => {
      for (const t of targets) {
        if (t.isDestroyed()) continue;
        if (this.tryHitShip(proj.x, proj.y, proj.damage, t, proj.owner, callbacks)) {
          proj.deactivate();
          return true;
        }
      }
      return false;
    };

    for (const proj of this.pool.getActive()) {
      if (proj.owner === 'player' || proj.owner === 'wingman') {
        if (hitList(proj, pirates)) continue;
        hitList(proj, convoyShips);
      } else if (proj.owner === 'pirate') {
        if (!playerShip.isDestroyed() && this.tryHitShip(proj.x, proj.y, proj.damage, playerShip, proj.owner, callbacks)) {
          proj.deactivate();
          continue;
        }
        if (hitList(proj, wingmen)) continue;
        hitList(proj, convoyShips);
      } else {
        if (hitList(proj, pirates)) continue;
        if (!playerShip.isDestroyed() && this.tryHitShip(proj.x, proj.y, proj.damage, playerShip, proj.owner, callbacks)) {
          proj.deactivate();
          continue;
        }
        hitList(proj, wingmen);
      }
    }
  }

  private tryHitShip(
    projX: number,
    projY: number,
    damage: number,
    target: ShipEntity,
    attackerFaction: CombatFaction,
    callbacks: CombatCallbacks,
  ): boolean {
    const dist = Math.hypot(projX - target.x, projY - target.y);
    if (dist > target.getBoundingRadius() + 8) return false;

    const { gx, gy } = worldToShipGrid(target.x, target.y, target.rotation, projX, projY, TILE_SIZE);
    const result = target.applyHit(gx, gy, damage);
    if (!result.hit) return false;

    callbacks.onShipDamaged?.(target, attackerFaction);
    this.sparkEmitter.emitParticleAt(projX, projY, 6);

    if (result.coreDestroyed) {
      this.explosionEmitter.emitParticleAt(target.x, target.y, 26);
      this.scene.cameras.main.shake(200, 0.01);
    } else if (result.destroyedCell) {
      const destroyedPos = shipGridToWorld(
        target.x,
        target.y,
        target.rotation,
        result.destroyedCell.gx,
        result.destroyedCell.gy,
        TILE_SIZE,
      );
      this.explosionEmitter.emitParticleAt(destroyedPos.x, destroyedPos.y, 14);
      this.scene.cameras.main.shake(120, 0.005);
    } else {
      this.scene.cameras.main.shake(65, 0.0022);
    }

    if (result.detachedCells.length > 0) {
      for (const detached of result.detachedCells) {
        const pos = shipGridToWorld(
          target.x,
          target.y,
          target.rotation,
          detached.gx,
          detached.gy,
          TILE_SIZE,
        );
        const dirX = pos.x - target.x;
        const dirY = pos.y - target.y;
        const len = Math.max(1, Math.hypot(dirX, dirY));
        const speed = 45 + Math.random() * 55;
        callbacks.onDetachedModule(
          pos.x,
          pos.y,
          detached.moduleId,
          (dirX / len) * speed,
          (dirY / len) * speed,
        );
      }
    }

    if (result.coreDestroyed) {
      if (target.faction === 'pirate') {
        callbacks.onPirateDestroyed(target);
      } else if (target.faction === 'convoy') {
        callbacks.onConvoyShipDestroyed?.(target);
      } else if (target.faction === 'wingman') {
        callbacks.onWingmanDestroyed?.(target);
      } else {
        callbacks.onPlayerDestroyed();
      }
    }

    return true;
  }

  destroy(): void {
    this.pool.destroy();
    this.sparkEmitter.destroy();
    this.explosionEmitter.destroy();
    this.cooldowns.clear();
  }
}
