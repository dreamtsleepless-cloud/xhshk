import Phaser from 'phaser';
import type { CombatFaction } from '../../core/types';
import { ASSET_KEYS } from '../ProceduralAssets';

export type { CombatFaction };

export class Projectile extends Phaser.GameObjects.Image {
  owner: CombatFaction = 'player';
  ownerFactionId = 'player';
  ownerShipId = '';
  damage = 10;
  vx = 0;
  vy = 0;
  piercing = false;
  prevX = 0;
  prevY = 0;
  readonly hitCells = new Set<string>();
  private remainingRange = 0;
  private maxLifetimeMs = 1200;
  private ageMs = 0;

  constructor(scene: Phaser.Scene) {
    super(scene, 0, 0, ASSET_KEYS.projectilePulse);
    scene.add.existing(this);
    this.setBlendMode(Phaser.BlendModes.ADD);
    this.setDepth(25);
    this.deactivate();
  }

  launch(
    x: number,
    y: number,
    rotation: number,
    vx: number,
    vy: number,
    damage: number,
    range: number,
    owner: CombatFaction,
    tint: number,
    options?: { piercing?: boolean; textureKey?: string; ownerFactionId?: string; ownerShipId?: string },
  ): void {
    this.setTexture(options?.textureKey ?? ASSET_KEYS.projectilePulse);
    this.setPosition(x, y);
    this.prevX = x;
    this.prevY = y;
    this.setRotation(rotation);
    this.vx = vx;
    this.vy = vy;
    this.damage = damage;
    this.piercing = Boolean(options?.piercing);
    this.hitCells.clear();
    this.remainingRange = range;
    const speed = Math.hypot(vx, vy);
    this.maxLifetimeMs = speed > 0 ? Math.max(300, (range / speed) * 1000 + 200) : 1000;
    this.ageMs = 0;
    this.owner = owner;
    this.ownerFactionId = options?.ownerFactionId ?? owner;
    this.ownerShipId = options?.ownerShipId ?? '';
    this.setTint(tint);
    this.setActive(true);
    this.setVisible(true);
  }

  step(dtSec: number, deltaMs: number): void {
    if (!this.active) return;

    this.prevX = this.x;
    this.prevY = this.y;
    const dx = this.vx * dtSec;
    const dy = this.vy * dtSec;
    this.x += dx;
    this.y += dy;
    this.remainingRange -= Math.hypot(dx, dy);
    this.ageMs += deltaMs;

    if (this.remainingRange <= 0 || this.ageMs >= this.maxLifetimeMs) {
      this.deactivate();
    }
  }

  deactivate(): void {
    this.setActive(false);
    this.setVisible(false);
  }
}

export class ProjectilePool {
  private readonly pool: Projectile[] = [];
  private cursor = 0;

  constructor(scene: Phaser.Scene, size = 140) {
    for (let i = 0; i < size; i++) {
      this.pool.push(new Projectile(scene));
    }
  }

  spawn(
    x: number,
    y: number,
    rotation: number,
    vx: number,
    vy: number,
    damage: number,
    range: number,
    owner: CombatFaction,
    tint: number,
    options?: { piercing?: boolean; textureKey?: string; ownerFactionId?: string; ownerShipId?: string },
  ): Projectile {
    for (const proj of this.pool) {
      if (!proj.active) {
        proj.launch(x, y, rotation, vx, vy, damage, range, owner, tint, options);
        return proj;
      }
    }
    const recycled = this.pool[this.cursor % this.pool.length];
    this.cursor += 1;
    recycled.launch(x, y, rotation, vx, vy, damage, range, owner, tint, options);
    return recycled;
  }

  update(dtSec: number, deltaMs: number): void {
    for (const proj of this.pool) {
      if (proj.active) {
        proj.step(dtSec, deltaMs);
      }
    }
  }

  getActive(): Projectile[] {
    return this.pool.filter((p) => p.active);
  }

  destroy(): void {
    for (const proj of this.pool) {
      proj.destroy();
    }
    this.pool.length = 0;
  }
}
