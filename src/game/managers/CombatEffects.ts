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
