import Phaser from 'phaser';
import { getModuleDef } from '../../core/shipGrid';
import { ASSET_KEYS } from '../ProceduralAssets';
import { getOrBakeModuleTexture } from '../visuals/ModuleTextureBaker';

export type SalvageKind = 'module' | 'commodity' | 'credits';

export interface SalvagePayload {
  kind: SalvageKind;
  itemId: string;
  quantity: number;
  color?: string;
}

const MAX_SALVAGE_AGE_SEC = 75;
const SPACE_DRAG_RATE = 1.1;

function parseColor(hex: string | undefined, fallback: number): number {
  if (!hex) return fallback;
  const parsed = Number.parseInt(hex.replace('#', ''), 16);
  return Number.isNaN(parsed) ? fallback : parsed;
}

export class SalvageItem extends Phaser.GameObjects.Container {
  readonly payload: SalvagePayload;
  private vx: number;
  private vy: number;
  private readonly spinSpeed: number;
  private readonly halo: Phaser.GameObjects.Graphics;
  private readonly glint: Phaser.GameObjects.Image;
  private readonly itemShadow: Phaser.GameObjects.Image | null;
  private readonly itemBody: Phaser.GameObjects.Container | Phaser.GameObjects.Image;
  private pulsePhase = Math.random() * Math.PI * 2;
  private ageSec = 0;
  private expired = false;

  constructor(
    scene: Phaser.Scene,
    x: number,
    y: number,
    payload: SalvagePayload,
    vx = 0,
    vy = 0,
  ) {
    super(scene, x, y);
    this.payload = { ...payload };
    this.vx = vx;
    this.vy = vy;
    this.spinSpeed = (Math.random() > 0.5 ? 1 : -1) * (0.55 + Math.random() * 0.9);

    const glowColor = this.resolveGlowColor();

    this.halo = scene.add.graphics();
    this.halo.lineStyle(1.2, glowColor, 0.45);
    this.halo.strokeCircle(0, 0, 14);
    this.add(this.halo);

    this.glint = scene.add
      .image(0, 0, ASSET_KEYS.particleGlow)
      .setScale(0.7)
      .setAlpha(0.28)
      .setTint(glowColor)
      .setBlendMode(Phaser.BlendModes.ADD);
    this.add(this.glint);

    this.itemShadow = this.createShadowBody(scene);
    if (this.itemShadow) this.add(this.itemShadow);
    this.itemBody = this.createVisualBody(scene, glowColor);
    this.add(this.itemBody);

    this.setDepth(16);
    scene.add.existing(this);
  }

  private resolveGlowColor(): number {
    if (this.payload.kind === 'credits') return 0xfacc15;
    if (this.payload.kind === 'module') {
      const def = getModuleDef(this.payload.itemId);
      return def?.category === 'weapon' ? 0x38bdf8 : def?.category === 'shield' ? 0x22d3ee : parseColor(def?.color, 0x94a3b8);
    }
    return parseColor(this.payload.color, 0x38bdf8);
  }

  private createShadowBody(scene: Phaser.Scene): Phaser.GameObjects.Image | null {
    const texKey =
      this.payload.kind === 'module'
        ? getOrBakeModuleTexture(scene, 'player', this.payload.itemId, 15)
        : this.payload.kind === 'credits'
          ? ASSET_KEYS.salvageCredit
          : ASSET_KEYS.salvageCrate;
    if (!scene.textures.exists(texKey)) return null;
    const scale = this.payload.kind === 'module' ? 0.38 : this.payload.kind === 'credits' ? 0.82 : 0.78;
    return scene.add
      .image(2.6, 3.2, texKey)
      .setScale(scale)
      .setTint(0x020617)
      .setAlpha(0.5);
  }

  private createVisualBody(scene: Phaser.Scene, color: number): Phaser.GameObjects.Container | Phaser.GameObjects.Image {
    if (this.payload.kind === 'module') {
      const holder = scene.add.container(0, 0);
      const texKey = getOrBakeModuleTexture(scene, 'player', this.payload.itemId, 15);
      const img = scene.add.image(0, 0, texKey).setScale(0.38);
      const crack = scene.add.image(0, 0, ASSET_KEYS.damageCrackLight).setScale(0.38).setAlpha(0.75);
      holder.add([img, crack]);
      return holder;
    }

    if (this.payload.kind === 'credits') {
      return scene.add.image(0, 0, ASSET_KEYS.salvageCredit).setScale(0.82);
    }

    return scene.add.image(0, 0, ASSET_KEYS.salvageCrate).setScale(0.78).setTint(color === 0x10b981 ? 0xffffff : color);
  }

  step(dtSec: number): void {
    if (this.expired) return;

    this.ageSec += dtSec;
    if (this.ageSec >= MAX_SALVAGE_AGE_SEC) {
      this.expired = true;
      return;
    }

    this.x += this.vx * dtSec;
    this.y += this.vy * dtSec;
    const drag = Math.exp(-SPACE_DRAG_RATE * dtSec);
    this.vx *= drag;
    this.vy *= drag;

    this.itemBody.rotation += this.spinSpeed * dtSec;
    if (this.itemShadow) this.itemShadow.rotation = this.itemBody.rotation;

    this.pulsePhase += dtSec * 3.8;
    const pulse = 0.9 + Math.sin(this.pulsePhase) * 0.12;
    this.halo.setScale(pulse);
    this.glint.setAlpha(0.18 + (Math.sin(this.pulsePhase * 1.4) * 0.5 + 0.5) * 0.24);

    if (this.ageSec > MAX_SALVAGE_AGE_SEC - 8) {
      const fade = Math.max(0.15, (MAX_SALVAGE_AGE_SEC - this.ageSec) / 8);
      this.setAlpha(fade);
    }
  }

  applyMagnetPull(targetX: number, targetY: number, dtSec: number, pullAccel: number): void {
    const dx = targetX - this.x;
    const dy = targetY - this.y;
    const dist = Math.hypot(dx, dy);
    if (dist < 1e-4) return;

    const nx = dx / dist;
    const ny = dy / dist;
    this.vx += nx * pullAccel * dtSec;
    this.vy += ny * pullAccel * dtSec;

    const maxPullSpeed = 420;
    const speed = Math.hypot(this.vx, this.vy);
    if (speed > maxPullSpeed) {
      this.vx = (this.vx / speed) * maxPullSpeed;
      this.vy = (this.vy / speed) * maxPullSpeed;
    }
  }

  nudgeAwayFrom(originX: number, originY: number, impulse = 70): void {
    const dx = this.x - originX;
    const dy = this.y - originY;
    const dist = Math.max(1, Math.hypot(dx, dy));
    this.vx = (dx / dist) * impulse;
    this.vy = (dy / dist) * impulse;
  }

  isExpired(): boolean {
    return this.expired;
  }
}
