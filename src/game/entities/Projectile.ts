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
  maxPierceCount = 4;
  pierceDecay = 0.28;
  pierceHits = 0;
  isSubdued = false;
  trailLen = 22;
  tintHex = 0x38bdf8;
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
    options?: {
      piercing?: boolean;
      maxPierceCount?: number;
      pierceDecay?: number;
      textureKey?: string;
      ownerFactionId?: string;
      ownerShipId?: string;
      isDrone?: boolean;
    },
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
    this.maxPierceCount = options?.maxPierceCount ?? 4;
    this.pierceDecay = options?.pierceDecay ?? 0.28;
    this.pierceHits = 0;
    this.isSubdued = Boolean(options?.isDrone) || owner === 'wingman' || owner === 'convoy';
    this.tintHex = tint;
    this.trailLen = this.piercing
      ? 58
      : options?.textureKey === ASSET_KEYS.projectileScatter
        ? 14
        : 24;
    this.hitCells.clear();
    this.remainingRange = range;
    const speed = Math.hypot(vx, vy);
    this.maxLifetimeMs = speed > 0 ? Math.max(300, (range / speed) * 1000 + 200) : 1000;
    this.ageMs = 0;
    this.owner = owner;
    this.ownerFactionId = options?.ownerFactionId ?? owner;
    this.ownerShipId = options?.ownerShipId ?? '';
    this.setTint(tint);
    this.setAlpha(this.isSubdued ? 0.54 : 1);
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
  private readonly trailGraphics: Phaser.GameObjects.Graphics;
  private cursor = 0;

  constructor(scene: Phaser.Scene, size = 140) {
    this.trailGraphics = scene.add.graphics().setDepth(24).setBlendMode(Phaser.BlendModes.ADD);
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
    options?: {
      piercing?: boolean;
      maxPierceCount?: number;
      pierceDecay?: number;
      textureKey?: string;
      ownerFactionId?: string;
      ownerShipId?: string;
      isDrone?: boolean;
    },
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
    this.trailGraphics.clear();
    for (const proj of this.pool) {
      if (!proj.active) continue;
      proj.step(dtSec, deltaMs);
      if (!proj.active) continue;
      const spd = Math.hypot(proj.vx, proj.vy);
      if (spd < 10) continue;
      const ux = proj.vx / spd;
      const uy = proj.vy / spd;
      const tx = proj.x - ux * proj.trailLen;
      const ty = proj.y - uy * proj.trailLen;
      const trailScale = proj.isSubdued ? 0.45 : 1;
      const coreScale = proj.isSubdued ? 0.38 : 1;
      this.trailGraphics.lineStyle(proj.piercing ? 4.2 : 2.8, proj.tintHex, (proj.piercing ? 0.52 : 0.36) * trailScale);
      this.trailGraphics.lineBetween(tx, ty, proj.x, proj.y);
      this.trailGraphics.lineStyle(proj.piercing ? 1.6 : 1.1, 0xffffff, (proj.piercing ? 0.72 : 0.48) * coreScale);
      this.trailGraphics.lineBetween(tx + ux * proj.trailLen * 0.45, ty + uy * proj.trailLen * 0.45, proj.x, proj.y);
    }
  }

  getActive(): Projectile[] {
    return this.pool.filter((p) => p.active);
  }

  destroy(): void {
    this.trailGraphics.destroy();
    for (const proj of this.pool) {
      proj.destroy();
    }
    this.pool.length = 0;
  }
}
