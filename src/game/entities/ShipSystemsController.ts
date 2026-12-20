import Phaser from 'phaser';
import { getPowerEfficiency } from '../../core/shipGrid';
import {
  absorbDamageWithShield,
  addWeaponHeat,
  applyOverloadShield,
  createHeatState,
  createShieldState,
  syncHeatWithStats,
  syncShieldWithStats,
  tickAutoRepair,
  tickHeatCooling,
  tickShieldRecharge,
  type HeatState,
  type ShieldState,
} from '../../core/shipSystems';
import type { HullTier, PlacedModule, ShipStats } from '../../core/types';
import { ASSET_KEYS } from '../ProceduralAssets';
import { computeCornerMask } from '../visuals/ModuleTextureBaker';

export interface ShipSystemsHost {
  x: number;
  y: number;
  getBoundingRadius(): number;
  getCells(): PlacedModule[];
  getStats(): ShipStats;
  getHullTier?(): HullTier;
  isDestroyed(): boolean;
  applyRepairedCells(nextCells: readonly PlacedModule[]): void;
  setAlpha(value?: number): unknown;
}

function buildChamferPoints(cx: number, cy: number, half: number, chamfer: number, mask: number): Phaser.Geom.Point[] {
  const tl = (mask & 1) !== 0 ? chamfer : 0;
  const tr = (mask & 2) !== 0 ? chamfer : 0;
  const br = (mask & 4) !== 0 ? chamfer : 0;
  const bl = (mask & 8) !== 0 ? chamfer : 0;
  const pts: Phaser.Geom.Point[] = [];
  pts.push(new Phaser.Geom.Point(cx - half + tl, cy - half));
  pts.push(new Phaser.Geom.Point(cx + half - tr, cy - half));
  if (tr > 0) pts.push(new Phaser.Geom.Point(cx + half, cy - half + tr));
  pts.push(new Phaser.Geom.Point(cx + half, cy + half - br));
  if (br > 0) pts.push(new Phaser.Geom.Point(cx + half - br, cy + half));
  pts.push(new Phaser.Geom.Point(cx - half + bl, cy + half));
  if (bl > 0) pts.push(new Phaser.Geom.Point(cx - half, cy + half - bl));
  pts.push(new Phaser.Geom.Point(cx - half, cy - half + tl));
  return pts;
}

/**
 * 底层（Layer 1）：沿整艘战舰外轮廓绘制统一深黑钢外甲底盘与跨格骨架连接槽，弱化内部方格缝线。
 */
export function drawUnifiedChassis(
  graphics: Phaser.GameObjects.Graphics,
  cells: readonly PlacedModule[],
  tileSize: number,
): void {
  graphics.clear();
  if (cells.length === 0) return;

  const occupied = new Set(cells.map((c) => `${c.gx},${c.gy}`));
  const half = tileSize * 0.5;

  // 深黑钢外扩装甲轮廓底盘
  graphics.fillStyle(0x090e18, 0.96);
  for (const c of cells) {
    const mask = computeCornerMask(c.gx, c.gy, occupied);
    const pts = buildChamferPoints(c.gx * tileSize, c.gy * tileSize, half + 2.4, 6.2, mask);
    graphics.fillPoints(pts, true);
  }

  // 跨模块结构骨架连接槽（消除相邻格生硬黑缝，形成整体战舰底盘）
  graphics.fillStyle(0x1e293b, 0.95);
  for (const c of cells) {
    const cx = c.gx * tileSize;
    const cy = c.gy * tileSize;
    if (occupied.has(`${c.gx + 1},${c.gy}`)) {
      graphics.fillRect(cx + half - 5, cy - half + 4, 10, tileSize - 8);
    }
    if (occupied.has(`${c.gx},${c.gy + 1}`)) {
      graphics.fillRect(cx - half + 4, cy + half - 5, tileSize - 8, 10);
    }
  }
}

export class ShipSystemsController {
  private readonly scene: Phaser.Scene;
  private readonly graphics: Phaser.GameObjects.Graphics;
  private readonly shieldImage: Phaser.GameObjects.Image;
  private readonly shieldHighlightImage: Phaser.GameObjects.Image;
  private shield: ShieldState;
  private heat: HeatState;
  private repairAccSec = 0;
  private shieldFlashAlpha = 0;
  private shieldBounce = 0;
  private repairPulseAlpha = 0;
  private invulnRemainingSec = 0;

  constructor(scene: Phaser.Scene, initialStats: ShipStats) {
    this.scene = scene;
    this.shield = createShieldState(initialStats);
    this.heat = createHeatState(initialStats);
    this.graphics = scene.add.graphics().setDepth(21);
    this.shieldImage = scene.add
      .image(0, 0, ASSET_KEYS.hexShield)
      .setBlendMode(Phaser.BlendModes.ADD)
      .setDepth(21)
      .setVisible(false);
    this.shieldHighlightImage = scene.add
      .image(0, 0, ASSET_KEYS.shieldDomeHighlight)
      .setBlendMode(Phaser.BlendModes.ADD)
      .setDepth(21.5)
      .setVisible(false);
  }

  syncStats(stats: ShipStats): void {
    this.shield = syncShieldWithStats(this.shield, stats);
    this.heat = syncHeatWithStats(this.heat, stats);
  }

  addWeaponHeat(amount: number): { triggeredOverheat: boolean } {
    const res = addWeaponHeat(this.heat, amount);
    this.heat = res.nextState;
    return { triggeredOverheat: res.triggeredOverheat };
  }

  isOverheated(): boolean {
    return this.heat.overheated;
  }

  getHeat(): { current: number; max: number; overheated: boolean } {
    return {
      current: Math.round(this.heat.current),
      max: Math.round(this.heat.max),
      overheated: this.heat.overheated,
    };
  }

  grantInvulnerability(seconds: number): void {
    this.invulnRemainingSec = Math.max(this.invulnRemainingSec, seconds);
  }

  isInvulnerable(): boolean {
    return this.invulnRemainingSec > 0;
  }

  activateOverloadShield(bonusShield: number): void {
    this.shield = applyOverloadShield(this.shield, bonusShield);
    this.shieldFlashAlpha = 1;
    this.shieldBounce = 0.2;
  }

  absorbDamage(damage: number): { absorbed: number; overflow: number } {
    const prev = this.shield.current;
    const res = absorbDamageWithShield(this.shield, damage);
    this.shield = res.nextState;
    if (res.absorbed > 0) {
      this.shieldFlashAlpha = 1;
      this.shieldBounce = 0.14;
    }
    if (prev > 0 && this.shield.current <= 0) {
      this.spawnShieldShatter(this.shieldImage.x, this.shieldImage.y, this.shieldImage.scaleX);
    }
    return { absorbed: res.absorbed, overflow: res.overflow };
  }

  private spawnShieldShatter(x: number, y: number, baseScale: number): void {
    if (baseScale <= 0) return;
    const ghost = this.scene.add
      .image(x, y, ASSET_KEYS.hexShield)
      .setBlendMode(Phaser.BlendModes.ADD)
      .setDepth(22)
      .setScale(baseScale)
      .setTint(0xa5f3fc)
      .setAlpha(0.9);
    this.scene.tweens.add({
      targets: ghost,
      scaleX: baseScale * 1.28,
      scaleY: baseScale * 1.28,
      alpha: 0,
      duration: 320,
      ease: 'Cubic.easeOut',
      onComplete: () => ghost.destroy(),
    });
  }

  update(dtSec: number, host: ShipSystemsHost, shieldRechargeScale = 1): void {
    if (host.isDestroyed()) {
      this.graphics.clear();
      this.shieldImage.setVisible(false);
      this.shieldHighlightImage.setVisible(false);
      return;
    }

    if (this.invulnRemainingSec > 0) {
      this.invulnRemainingSec = Math.max(0, this.invulnRemainingSec - dtSec);
      host.setAlpha(this.invulnRemainingSec > 0 ? (Math.sin(this.invulnRemainingSec * 28) > 0 ? 1 : 0.42) : 1);
    }

    const stats = host.getStats();
    const efficiency = getPowerEfficiency(stats.powerBalance);

    if (this.shield.max > 0 || (this.shield.overload ?? 0) > 0) {
      this.shield = tickShieldRecharge(this.shield, dtSec * shieldRechargeScale, efficiency);
    }
    this.heat = tickHeatCooling(this.heat, dtSec, efficiency);

    if (stats.repairPerTick > 0) {
      const rep = tickAutoRepair(host.getCells(), this.repairAccSec, dtSec, stats, undefined, host.getHullTier?.());
      this.repairAccSec = rep.nextAccumulatorSec;
      if (rep.repaired) {
        host.applyRepairedCells(rep.nextCells);
        this.repairPulseAlpha = 0.65;
      }
    } else {
      this.repairAccSec = 0;
    }

    if (this.shieldFlashAlpha > 0) this.shieldFlashAlpha = Math.max(0, this.shieldFlashAlpha - dtSec * 3.6);
    if (this.shieldBounce > 0) this.shieldBounce = Math.max(0, this.shieldBounce - dtSec * 0.9);
    if (this.repairPulseAlpha > 0) this.repairPulseAlpha = Math.max(0, this.repairPulseAlpha - dtSec * 1.8);
    this.renderOverlay(host);
  }

  private renderOverlay(host: ShipSystemsHost): void {
    this.graphics.clear();
    const radius = host.getBoundingRadius() + 14;

    if (this.invulnRemainingSec > 0) {
      this.graphics.lineStyle(2, 0xfef08a, 0.72);
      this.graphics.strokeCircle(host.x, host.y, radius + 4);
    }

    const overloadActive = (this.shield.overload ?? 0) > 0;
    const totalShield = this.shield.current + (this.shield.overload ?? 0);
    if ((this.shield.max > 0 || overloadActive) && (totalShield > 0 || this.shieldFlashAlpha > 0.02)) {
      const ratio = this.shield.max > 0 ? Math.min(1, totalShield / this.shield.max) : 1;
      const baseScale = (radius * 2) / 219;
      const scale = baseScale * (1 + this.shieldBounce);
      const alpha = Math.min(1, (overloadActive ? 0.5 : 0.34) + ratio * 0.32 + this.shieldFlashAlpha * 0.45);
      this.shieldImage
        .setVisible(true)
        .setPosition(host.x, host.y)
        .setScale(scale)
        .setAlpha(alpha)
        .setTint(this.shieldFlashAlpha > 0.25 ? 0xe0f2fe : overloadActive ? 0xf472b6 : 0xffffff);
      this.shieldHighlightImage
        .setVisible(true)
        .setPosition(host.x - radius * 0.14, host.y - radius * 0.16)
        .setScale((radius * 1.45) / 128)
        .setAlpha(Math.min(0.68, alpha * 0.72));
    } else {
      this.shieldImage.setVisible(false);
      this.shieldHighlightImage.setVisible(false);
    }

    if (this.repairPulseAlpha > 0.02) {
      this.graphics.lineStyle(1.6, 0x34d399, this.repairPulseAlpha);
      this.graphics.strokeCircle(host.x, host.y, host.getBoundingRadius() + 4 + (1 - this.repairPulseAlpha) * 10);
    }
  }

  getShield(): { current: number; max: number } {
    return {
      current: Math.round(this.shield.current + (this.shield.overload ?? 0)),
      max: Math.round(this.shield.max),
    };
  }

  destroy(): void {
    this.graphics.destroy();
    this.shieldImage.destroy();
    this.shieldHighlightImage.destroy();
  }
}
