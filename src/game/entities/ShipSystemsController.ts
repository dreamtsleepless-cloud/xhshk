import Phaser from 'phaser';
import { getPowerEfficiency } from '../../core/shipGrid';
import {
  absorbDamageWithShield,
  createShieldState,
  syncShieldWithStats,
  tickAutoRepair,
  tickShieldRecharge,
  type ShieldState,
} from '../../core/shipSystems';
import type { PlacedModule, ShipStats } from '../../core/types';

export interface ShipSystemsHost {
  x: number;
  y: number;
  getBoundingRadius(): number;
  getCells(): PlacedModule[];
  getStats(): ShipStats;
  isDestroyed(): boolean;
  applyRepairedCells(nextCells: readonly PlacedModule[]): void;
  setAlpha(value?: number): unknown;
}

export function drawFactionOutline(
  graphics: Phaser.GameObjects.Graphics,
  cells: readonly PlacedModule[],
  color: number,
  tileSize: number,
): void {
  graphics.clear();
  if (cells.length === 0) return;

  const occupied = new Set(cells.map((c) => `${c.gx},${c.gy}`));
  const half = tileSize * 0.5;
  graphics.lineStyle(2, color, 0.88);

  for (const c of cells) {
    const cx = c.gx * tileSize;
    const cy = c.gy * tileSize;
    if (!occupied.has(`${c.gx},${c.gy - 1}`)) graphics.lineBetween(cx - half, cy - half, cx + half, cy - half);
    if (!occupied.has(`${c.gx},${c.gy + 1}`)) graphics.lineBetween(cx - half, cy + half, cx + half, cy + half);
    if (!occupied.has(`${c.gx - 1},${c.gy}`)) graphics.lineBetween(cx - half, cy - half, cx - half, cy + half);
    if (!occupied.has(`${c.gx + 1},${c.gy}`)) graphics.lineBetween(cx + half, cy - half, cx + half, cy + half);
  }
}

export class ShipSystemsController {
  private readonly graphics: Phaser.GameObjects.Graphics;
  private shield: ShieldState;
  private repairAccSec = 0;
  private shieldFlashAlpha = 0;
  private repairPulseAlpha = 0;
  private invulnRemainingSec = 0;

  constructor(scene: Phaser.Scene, initialStats: ShipStats) {
    this.shield = createShieldState(initialStats);
    this.graphics = scene.add.graphics().setDepth(21);
  }

  syncStats(stats: ShipStats): void {
    this.shield = syncShieldWithStats(this.shield, stats);
  }

  grantInvulnerability(seconds: number): void {
    this.invulnRemainingSec = Math.max(this.invulnRemainingSec, seconds);
  }

  isInvulnerable(): boolean {
    return this.invulnRemainingSec > 0;
  }

  absorbDamage(damage: number): { absorbed: number; overflow: number } {
    const res = absorbDamageWithShield(this.shield, damage);
    this.shield = res.nextState;
    if (res.absorbed > 0) this.shieldFlashAlpha = 0.9;
    return { absorbed: res.absorbed, overflow: res.overflow };
  }

  update(dtSec: number, host: ShipSystemsHost): void {
    if (host.isDestroyed()) {
      this.graphics.clear();
      return;
    }

    if (this.invulnRemainingSec > 0) {
      this.invulnRemainingSec = Math.max(0, this.invulnRemainingSec - dtSec);
      host.setAlpha(this.invulnRemainingSec > 0 ? (Math.sin(this.invulnRemainingSec * 28) > 0 ? 1 : 0.42) : 1);
    }

    const stats = host.getStats();
    const efficiency = getPowerEfficiency(stats.powerBalance);

    if (this.shield.max > 0) {
      this.shield = tickShieldRecharge(this.shield, dtSec, efficiency);
    }

    if (stats.repairPerTick > 0) {
      const rep = tickAutoRepair(host.getCells(), this.repairAccSec, dtSec, stats);
      this.repairAccSec = rep.nextAccumulatorSec;
      if (rep.repaired) {
        host.applyRepairedCells(rep.nextCells);
        this.repairPulseAlpha = 0.65;
      }
    } else {
      this.repairAccSec = 0;
    }

    if (this.shieldFlashAlpha > 0) this.shieldFlashAlpha = Math.max(0, this.shieldFlashAlpha - dtSec * 3.2);
    if (this.repairPulseAlpha > 0) this.repairPulseAlpha = Math.max(0, this.repairPulseAlpha - dtSec * 1.8);
    this.renderOverlay(host);
  }

  private renderOverlay(host: ShipSystemsHost): void {
    this.graphics.clear();
    const radius = host.getBoundingRadius() + 10;

    if (this.invulnRemainingSec > 0) {
      this.graphics.lineStyle(2.2, 0xfef08a, 0.78);
      this.graphics.strokeCircle(host.x, host.y, radius + 4);
    }

    if (this.shield.max > 0 && (this.shield.current > 0 || this.shieldFlashAlpha > 0.02)) {
      const ratio = this.shield.max > 0 ? this.shield.current / this.shield.max : 0;
      const fillAlpha = Math.min(0.45, 0.06 + ratio * 0.08 + this.shieldFlashAlpha * 0.32);
      const strokeAlpha = Math.min(0.95, 0.25 + ratio * 0.28 + this.shieldFlashAlpha * 0.55);
      const strokeColor = this.shieldFlashAlpha > 0.2 ? 0xe0f2fe : 0x22d3ee;

      this.graphics.fillStyle(0x06b6d4, fillAlpha);
      this.graphics.fillCircle(host.x, host.y, radius);
      this.graphics.lineStyle(this.shieldFlashAlpha > 0.2 ? 2.6 : 1.5, strokeColor, strokeAlpha);
      this.graphics.strokeCircle(host.x, host.y, radius);

      if (this.shieldFlashAlpha > 0.15) {
        this.graphics.lineStyle(1.4, 0x67e8f9, this.shieldFlashAlpha * 0.65);
        this.graphics.strokeCircle(host.x, host.y, radius + (1 - this.shieldFlashAlpha) * 8);
      }
    }

    if (this.repairPulseAlpha > 0.02) {
      this.graphics.lineStyle(1.8, 0x34d399, this.repairPulseAlpha);
      this.graphics.strokeCircle(host.x, host.y, host.getBoundingRadius() + 4 + (1 - this.repairPulseAlpha) * 10);
    }
  }

  getShield(): { current: number; max: number } {
    return { current: Math.round(this.shield.current), max: Math.round(this.shield.max) };
  }

  destroy(): void {
    this.graphics.destroy();
  }
}
