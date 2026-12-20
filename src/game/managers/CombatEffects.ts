import Phaser from 'phaser';
import { getCommodityDef } from '../../core/economy';
import { eventBus } from '../../core/eventBus';
import { getModuleDef } from '../../core/shipGrid';
import type { ShipEntity } from '../entities/ShipEntity';

export class CombatEffects {
  private readonly scene: Phaser.Scene;
  private playerShip: ShipEntity | null = null;
  private readonly unsubscribers: Array<() => void> = [];

  constructor(scene: Phaser.Scene) {
    this.scene = scene;
    this.unsubscribers.push(
      eventBus.on('salvage:collected', (payload) => {
        if (!this.playerShip || this.playerShip.isDestroyed()) return;
        let label = '';
        let color = '#e2e8f0';
        if (payload.kind === 'module') {
          const name = getModuleDef(payload.itemId)?.name ?? payload.itemId;
          label = `+${payload.quantity} ${name}`;
          color = '#67e8f9';
        } else if (payload.kind === 'credits') {
          label = `+${payload.quantity} Cr`;
          color = '#facc15';
        } else {
          const name = getCommodityDef(payload.itemId)?.name ?? payload.itemId;
          label = `+${payload.quantity} ${name}`;
          color = '#4ade80';
        }
        this.spawnFloatingText(
          this.playerShip.x + (Math.random() - 0.5) * 18,
          this.playerShip.y - this.playerShip.getBoundingRadius() - 10,
          label,
          color,
        );
      }),
    );
  }

  setPlayerShip(ship: ShipEntity): void {
    this.playerShip = ship;
  }

  spawnShockwave(x: number, y: number, maxRadius: number, color: number, durationMs = 300): void {
    const startRadius = Math.max(8, maxRadius * 0.18);
    const ring = this.scene.add.circle(x, y, startRadius);
    ring.setFillStyle(color, 0);
    ring.setStrokeStyle(2.6, color, 0.92);
    ring.setDepth(27);

    const endScale = maxRadius / startRadius;
    this.scene.tweens.add({
      targets: ring,
      scaleX: endScale,
      scaleY: endScale,
      alpha: 0,
      duration: durationMs,
      ease: 'Cubic.easeOut',
      onComplete: () => ring.destroy(),
    });
  }

  spawnShieldRipple(shipX: number, shipY: number, hitX: number, hitY: number, shieldRadius: number, alphaScale = 1): void {
    const angle = Math.atan2(hitY - shipY, hitX - shipX);
    const g = this.scene.add.graphics({ x: shipX, y: shipY }).setDepth(28).setBlendMode(Phaser.BlendModes.ADD);
    g.lineStyle(3.2, 0x67e8f9, 0.95 * alphaScale);
    g.beginPath();
    g.arc(0, 0, shieldRadius, angle - 0.58, angle + 0.58, false);
    g.strokePath();
    g.lineStyle(1.4, 0xffffff, 0.85 * alphaScale);
    g.beginPath();
    g.arc(0, 0, shieldRadius - 2, angle - 0.34, angle + 0.34, false);
    g.strokePath();

    this.scene.tweens.add({
      targets: g,
      scaleX: 1.18,
      scaleY: 1.18,
      alpha: 0,
      duration: 210,
      ease: 'Quad.easeOut',
      onComplete: () => g.destroy(),
    });
  }

  spawnDebrisExplosion(x: number, y: number, tier: 'module' | 'core', tintHex = 0xf97316): void {
    const isCore = tier === 'core';
    const flash = this.scene.add.circle(x, y, isCore ? 18 : 10, 0xffffff, 0.95).setDepth(30).setBlendMode(Phaser.BlendModes.ADD);
    this.scene.tweens.add({
      targets: flash,
      scaleX: isCore ? 3.2 : 2.1,
      scaleY: isCore ? 3.2 : 2.1,
      alpha: 0,
      duration: isCore ? 240 : 150,
      ease: 'Quad.easeOut',
      onComplete: () => flash.destroy(),
    });

    if (isCore) {
      this.spawnShockwave(x, y, 82, 0xfef08a, 240);
      this.spawnShockwave(x, y, 145, tintHex, 420);
    } else {
      this.spawnShockwave(x, y, 64, 0xfef08a, 260);
    }

    const pieceCount = isCore ? 10 : 5;
    for (let i = 0; i < pieceCount; i++) {
      const ang = (i / pieceCount) * Math.PI * 2 + (Math.random() - 0.5) * 0.45;
      const dist = (isCore ? 65 : 38) + Math.random() * (isCore ? 75 : 35);
      const shard = this.scene.add
        .rectangle(x, y, 4 + Math.random() * 5, 2.5 + Math.random() * 3.5, i % 2 === 0 ? 0x94a3b8 : tintHex, 0.95)
        .setDepth(28)
        .setRotation(Math.random() * Math.PI * 2);
      this.scene.tweens.add({
        targets: shard,
        x: x + Math.cos(ang) * dist,
        y: y + Math.sin(ang) * dist,
        rotation: shard.rotation + (Math.random() - 0.5) * 7,
        alpha: 0,
        duration: (isCore ? 480 : 320) + Math.random() * 200,
        ease: 'Cubic.easeOut',
        onComplete: () => shard.destroy(),
      });
    }
  }

  spawnFloatingText(x: number, y: number, text: string, color = '#facc15'): void {
    const label = this.scene.add
      .text(x, y, text, {
        fontFamily: 'system-ui, -apple-system, sans-serif',
        fontSize: '12px',
        fontStyle: 'bold',
        color,
        stroke: '#020617',
        strokeThickness: 3,
        resolution: 2,
      })
      .setOrigin(0.5, 1)
      .setDepth(32);

    this.scene.tweens.add({
      targets: label,
      y: y - 38,
      alpha: 0,
      duration: 900,
      ease: 'Cubic.easeOut',
      onComplete: () => label.destroy(),
    });
  }

  destroy(): void {
    for (const unsub of this.unsubscribers) unsub();
    this.unsubscribers.length = 0;
    this.playerShip = null;
  }
}
