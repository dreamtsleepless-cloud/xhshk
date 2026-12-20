import Phaser from 'phaser';
import type { DiplomacyBadgeInfo } from '../../core/diplomacy';

interface TrailPoint {
  x: number;
  y: number;
}

const MAX_TRAIL_POINTS = 14;
const SAMPLE_INTERVAL_SEC = 0.028;

export class ShipVfxHelper {
  private readonly trailGraphics: Phaser.GameObjects.Graphics;
  private readonly tacticalGraphics: Phaser.GameObjects.Graphics;
  private trails: TrailPoint[][] = [];
  private sampleAccSec = 0;

  constructor(scene: Phaser.Scene) {
    this.trailGraphics = scene.add.graphics().setDepth(14).setBlendMode(Phaser.BlendModes.ADD);
    this.tacticalGraphics = scene.add.graphics().setDepth(23);
  }

  resetTrails(thrusterCount: number): void {
    this.trails = Array.from({ length: Math.max(0, thrusterCount) }, () => []);
    this.sampleAccSec = 0;
    this.trailGraphics.clear();
  }

  updateTrails(
    dtSec: number,
    shipX: number,
    shipY: number,
    rotation: number,
    thrusterOffsets: ReadonlyArray<{ x: number; y: number }>,
    speed: number,
    visualThrust: number,
    colorHex: number,
    alphaScale = 1,
  ): void {
    if (this.trails.length !== thrusterOffsets.length) {
      this.resetTrails(thrusterOffsets.length);
    }

    this.trailGraphics.clear();
    if (thrusterOffsets.length === 0) return;

    const emitting = speed > 20 || visualThrust > 0.08;
    const cos = Math.cos(rotation);
    const sin = Math.sin(rotation);
    this.sampleAccSec += dtSec;

    if (emitting) {
      if (this.sampleAccSec >= SAMPLE_INTERVAL_SEC) {
        this.sampleAccSec = 0;
        for (let i = 0; i < thrusterOffsets.length; i++) {
          const off = thrusterOffsets[i];
          const wx = shipX + off.x * cos - off.y * sin;
          const wy = shipY + off.x * sin + off.y * cos;
          const q = this.trails[i];
          q.push({ x: wx, y: wy });
          if (q.length > MAX_TRAIL_POINTS) q.shift();
        }
      }
    } else if (this.sampleAccSec >= SAMPLE_INTERVAL_SEC) {
      this.sampleAccSec = 0;
      for (const q of this.trails) {
        if (q.length > 0) q.shift();
      }
    }

    const thrustBoost = Phaser.Math.Clamp(0.45 + visualThrust * 0.75 + Math.min(0.35, speed / 360), 0.35, 1.25);

    for (let i = 0; i < thrusterOffsets.length; i++) {
      const q = this.trails[i];
      if (q.length === 0) continue;

      const off = thrusterOffsets[i];
      const headX = shipX + off.x * cos - off.y * sin;
      const headY = shipY + off.x * sin + off.y * cos;
      const pts = emitting ? [...q, { x: headX, y: headY }] : q;
      if (pts.length < 2) continue;

      const total = pts.length - 1;
      for (let s = 0; s < total; s++) {
        const p0 = pts[s];
        const p1 = pts[s + 1];
        const t = (s + 1) / total;
        const width = (1.2 + t * 3.4) * Math.min(1.15, thrustBoost);
        const alpha = (0.05 + t * 0.5) * Math.min(1, thrustBoost * 0.85) * alphaScale;
        this.trailGraphics.lineStyle(width, colorHex, alpha);
        this.trailGraphics.lineBetween(p0.x, p0.y, p1.x, p1.y);

        const coreWidth = Math.max(0.7, width * 0.36);
        const coreAlpha = (0.03 + t * 0.32) * Math.min(1, thrustBoost * 0.85) * alphaScale;
        this.trailGraphics.lineStyle(coreWidth, 0xffffff, coreAlpha);
        this.trailGraphics.lineBetween(p0.x, p0.y, p1.x, p1.y);
      }
    }
  }

  updateTacticalMarker(
    x: number,
    y: number,
    boundingRadius: number,
    badge: DiplomacyBadgeInfo,
    zoom: number,
    isPlayer: boolean,
  ): void {
    this.tacticalGraphics.clear();
    if (isPlayer) return;

    const safeZoom = Math.max(0.45, zoom);
    const isHostile = badge.standing === 'war' || badge.standing === 'hostile';
    const isAllied = badge.standing === 'allied';

    if (!isHostile && !(isAllied && zoom < 0.88) && !(badge.standing === 'neutral' && zoom < 0.78)) {
      return;
    }

    const lineWidth = Phaser.Math.Clamp(1.6 / safeZoom, 1.4, 3.2);
    const r = Math.max(boundingRadius + 10, 18 / safeZoom);

    if (isHostile) {
      const alpha = zoom < 0.88 ? 0.88 : 0.62;
      this.tacticalGraphics.lineStyle(lineWidth, badge.hex, alpha);
      this.tacticalGraphics.beginPath();
      this.tacticalGraphics.moveTo(x, y - r);
      this.tacticalGraphics.lineTo(x + r, y);
      this.tacticalGraphics.lineTo(x, y + r);
      this.tacticalGraphics.lineTo(x - r, y);
      this.tacticalGraphics.closePath();
      this.tacticalGraphics.strokePath();

      const arm = Math.max(5, r * 0.28);
      const b = r * 1.18;
      this.tacticalGraphics.lineStyle(lineWidth * 0.9, badge.hex, alpha * 0.8);
      for (const [sx, sy] of [[-1, -1], [1, -1], [1, 1], [-1, 1]] as const) {
        this.tacticalGraphics.lineBetween(x + sx * b, y + sy * b, x + sx * (b - arm), y + sy * b);
        this.tacticalGraphics.lineBetween(x + sx * b, y + sy * b, x + sx * b, y + sy * (b - arm));
      }
      return;
    }

    if (isAllied) {
      this.tacticalGraphics.lineStyle(lineWidth, badge.hex, 0.72);
      this.tacticalGraphics.strokeCircle(x, y, r);
      return;
    }

    const nr = r * 0.82;
    this.tacticalGraphics.lineStyle(lineWidth * 0.85, badge.hex, 0.56);
    this.tacticalGraphics.beginPath();
    this.tacticalGraphics.moveTo(x, y - nr);
    this.tacticalGraphics.lineTo(x + nr, y);
    this.tacticalGraphics.lineTo(x, y + nr);
    this.tacticalGraphics.lineTo(x - nr, y);
    this.tacticalGraphics.closePath();
    this.tacticalGraphics.strokePath();
  }

  clear(): void {
    this.trails = [];
    this.trailGraphics.clear();
    this.tacticalGraphics.clear();
  }

  destroy(): void {
    this.trailGraphics.destroy();
    this.tacticalGraphics.destroy();
    this.trails = [];
  }
}
