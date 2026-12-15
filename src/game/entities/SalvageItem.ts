import Phaser from 'phaser';
import { getModuleDef } from '../../core/shipGrid';
import { getModuleTextureKey } from '../ProceduralAssets';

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
  private readonly itemBody: Phaser.GameObjects.GameObject;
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
    this.spinSpeed = (Math.random() > 0.5 ? 1 : -1) * (0.6 + Math.random() * 1.1);

    const glowColor = this.resolveGlowColor();

    this.halo = scene.add.graphics();
    this.halo.fillStyle(glowColor, 0.16);
    this.halo.fillCircle(0, 0, 17);
    this.halo.lineStyle(1.5, glowColor, 0.72);
    this.halo.strokeCircle(0, 0, 14);
    this.add(this.halo);

    this.itemBody = this.createVisualBody(scene, glowColor);
    this.add(this.itemBody);

    this.setDepth(16);
    scene.add.existing(this);
  }

  private resolveGlowColor(): number {
    if (this.payload.kind === 'credits') return 0xfacc15;
    if (this.payload.kind === 'module') {
      const def = getModuleDef(this.payload.itemId);
      return parseColor(def?.color, 0x38bdf8);
    }
    return parseColor(this.payload.color, 0x10b981);
  }

  private createVisualBody(scene: Phaser.Scene, color: number): Phaser.GameObjects.GameObject {
    if (this.payload.kind === 'module') {
      const img = scene.add.image(0, 0, getModuleTextureKey(this.payload.itemId));
      img.setScale(0.86);
      return img;
    }

    const g = scene.add.graphics();
    if (this.payload.kind === 'credits') {
      g.fillStyle(0xfef08a, 1);
      g.lineStyle(1.5, 0xca8a04, 1);
      const pts = [
        new Phaser.Geom.Point(0, -7),
        new Phaser.Geom.Point(6, -3.5),
        new Phaser.Geom.Point(6, 3.5),
        new Phaser.Geom.Point(0, 7),
        new Phaser.Geom.Point(-6, 3.5),
        new Phaser.Geom.Point(-6, -3.5),
      ];
      g.fillPoints(pts, true);
      g.strokePoints(pts, true);
      return g;
    }

    g.fillStyle(color, 0.95);
    g.lineStyle(1.5, 0xf8fafc, 0.85);
    g.fillRoundedRect(-7, -7, 14, 14, 3);
    g.strokeRoundedRect(-7, -7, 14, 14, 3);
    return g;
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

    if (this.itemBody instanceof Phaser.GameObjects.Image || this.itemBody instanceof Phaser.GameObjects.Graphics) {
      this.itemBody.rotation += this.spinSpeed * dtSec;
    }

    this.pulsePhase += dtSec * 4.2;
    const pulse = 0.88 + Math.sin(this.pulsePhase) * 0.14;
    this.halo.setScale(pulse);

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
