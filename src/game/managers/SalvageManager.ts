import Phaser from 'phaser';
import { getCommodityCatalog, getCommodityDef, getUsedCargoVolume } from '../../core/economy';
import { eventBus } from '../../core/eventBus';
import type { PirateClanDef } from '../../core/pirateClans';
import { getZonePirateSpawnConfig } from '../../core/sectorZones';
import { getModuleDef } from '../../core/shipGrid';
import type { PlayerState, RiskRing } from '../../core/types';
import { SalvageItem, type SalvagePayload } from '../entities/SalvageItem';
import type { ShipEntity } from '../entities/ShipEntity';

const PASSIVE_MAGNET_RADIUS = 140;
const BOOST_MAGNET_RADIUS = 280;
const COLLECT_RADIUS = 28;
const MAX_SALVAGE_ITEMS = 90;

export class SalvageManager {
  private readonly scene: Phaser.Scene;
  private readonly items: SalvageItem[] = [];
  private readonly beamGraphics: Phaser.GameObjects.Graphics;
  private collectedModules = 0;
  private lastCargoFullToastMs = 0;

  constructor(scene: Phaser.Scene) {
    this.scene = scene;
    this.beamGraphics = scene.add.graphics().setDepth(18);
  }

  spawnModule(x: number, y: number, moduleId: string, driftVx = 0, driftVy = 0): void {
    const jitterVx = (Math.random() - 0.5) * 36;
    const jitterVy = (Math.random() - 0.5) * 36;
    this.spawnItem(
      x,
      y,
      { kind: 'module', itemId: moduleId, quantity: 1 },
      driftVx + jitterVx,
      driftVy + jitterVy,
    );
  }

  spawnPirateCoreLoot(x: number, y: number, ring: RiskRing = 'mid', clan?: PirateClanDef): void {
    const cfg = getZonePirateSpawnConfig(ring);
    const creditAmount = Math.round((55 + Math.floor(Math.random() * 55)) * cfg.lootMultiplier);
    const angle = Math.random() * Math.PI * 2;
    this.spawnItem(
      x,
      y,
      { kind: 'credits', itemId: 'credits', quantity: creditAmount },
      Math.cos(angle) * 55,
      Math.sin(angle) * 55,
    );

    const modChance = cfg.rareModuleChance + (clan ? 0.12 : 0);
    if (modChance > 0 && Math.random() < modChance) {
      const rarePool = clan?.signatureModules.length
        ? clan.signatureModules
        : [
            'ram_prow', 'hull_composite', 'shield_gen', 'shield_array',
            'repair_bay', 'drone_bay', 'weapon_railgun', 'weapon_scatter',
            'weapon_pd_turret', 'gyro_stabilizer', 'thruster_vector', 'reactor_fusion', 'heat_sink',
          ];
      const modId = rarePool[Math.floor(Math.random() * rarePool.length)];
      this.spawnModule(x, y, modId, -Math.cos(angle) * 65, -Math.sin(angle) * 65);
    }

    if (clan?.bonusCommodity) {
      const bonusDef = getCommodityDef(clan.bonusCommodity);
      if (bonusDef) {
        this.spawnItem(
          x,
          y,
          { kind: 'commodity', itemId: bonusDef.id, quantity: ring === 'outer' ? 2 : 1, color: bonusDef.color },
          Math.cos(angle + 1.2) * 62,
          Math.sin(angle + 1.2) * 62,
        );
      }
    }

    const commodities = getCommodityCatalog();
    if (commodities.length === 0) return;

    const dropCount = ring === 'outer' ? 3 : Math.random() > 0.4 ? 2 : 1;
    for (let i = 0; i < dropCount; i++) {
      const chosen = commodities[Math.floor(Math.random() * commodities.length)];
      const dir = angle + ((i + 1) * Math.PI * 2) / 3 + (Math.random() - 0.5) * 0.5;
      this.spawnItem(
        x,
        y,
        {
          kind: 'commodity',
          itemId: chosen.id,
          quantity: ring === 'outer' ? 2 : 1,
          color: chosen.color,
        },
        Math.cos(dir) * 70,
        Math.sin(dir) * 70,
      );
    }
  }

  spawnCargoLoot(
    x: number,
    y: number,
    cargo: Readonly<Record<string, number>>,
    creditsBonus = 0,
  ): void {
    if (creditsBonus > 0) {
      const angle = Math.random() * Math.PI * 2;
      this.spawnItem(
        x,
        y,
        { kind: 'credits', itemId: 'credits', quantity: Math.round(creditsBonus) },
        Math.cos(angle) * 45,
        Math.sin(angle) * 45,
      );
    }

    const crates: Array<{ itemId: string; quantity: number; color?: string }> = [];
    for (const [commodityId, rawQty] of Object.entries(cargo)) {
      let remaining = Math.floor(rawQty);
      if (remaining <= 0) continue;
      const def = getCommodityDef(commodityId);
      while (remaining > 0 && crates.length < 16) {
        const chunk = crates.length >= 12 ? remaining : Math.min(2, remaining);
        crates.push({ itemId: commodityId, quantity: chunk, color: def?.color });
        remaining -= chunk;
      }
    }

    crates.forEach((crate, idx) => {
      const dir = (idx / Math.max(1, crates.length)) * Math.PI * 2 + (Math.random() - 0.5) * 0.35;
      const speed = 50 + Math.random() * 65;
      this.spawnItem(
        x,
        y,
        { kind: 'commodity', itemId: crate.itemId, quantity: crate.quantity, color: crate.color },
        Math.cos(dir) * speed,
        Math.sin(dir) * speed,
      );
    });
  }

  private spawnItem(x: number, y: number, payload: SalvagePayload, vx: number, vy: number): void {
    if (this.items.length >= MAX_SALVAGE_ITEMS) {
      const oldest = this.items.shift();
      oldest?.destroy();
    }
    this.items.push(new SalvageItem(this.scene, x, y, payload, vx, vy));
  }

  update(
    dtSec: number,
    nowMs: number,
    playerShip: ShipEntity,
    playerState: PlayerState,
    magnetBoostActive: boolean,
  ): void {
    this.beamGraphics.clear();
    const playerAlive = !playerShip.isDestroyed();
    const magnetRadius = magnetBoostActive ? BOOST_MAGNET_RADIUS : PASSIVE_MAGNET_RADIUS;
    const pullAccel = magnetBoostActive ? 820 : 520;
    const cargoCapacity = playerShip.getStats().cargoCapacity;

    for (let i = this.items.length - 1; i >= 0; i--) {
      const item = this.items[i];
      item.step(dtSec);

      if (item.isExpired()) {
        item.destroy();
        this.items.splice(i, 1);
        continue;
      }

      if (!playerAlive) continue;

      const dist = Math.hypot(item.x - playerShip.x, item.y - playerShip.y);
      if (dist > magnetRadius) continue;

      // 牵引光束视觉线
      const alpha = Phaser.Math.Clamp(1 - dist / magnetRadius, 0.2, 0.85);
      this.beamGraphics.lineStyle(magnetBoostActive ? 2.2 : 1.4, 0x38bdf8, alpha * 0.75);
      this.beamGraphics.lineBetween(playerShip.x, playerShip.y, item.x, item.y);

      item.applyMagnetPull(playerShip.x, playerShip.y, dtSec, pullAccel);

      if (dist <= COLLECT_RADIUS) {
        const collected = this.tryCollect(item.payload, playerState, cargoCapacity, nowMs);
        if (collected) {
          item.destroy();
          this.items.splice(i, 1);
        } else {
          item.nudgeAwayFrom(playerShip.x, playerShip.y, 75);
        }
      }
    }
  }

  private tryCollect(
    payload: SalvagePayload,
    playerState: PlayerState,
    cargoCapacity: number,
    nowMs: number,
  ): boolean {
    if (payload.kind === 'module') {
      playerState.moduleWarehouse[payload.itemId] =
        (playerState.moduleWarehouse[payload.itemId] ?? 0) + payload.quantity;
      this.collectedModules += payload.quantity;
      const name = getModuleDef(payload.itemId)?.name ?? payload.itemId;
      eventBus.emit('salvage:collected', payload);
      eventBus.emit('ui:toast', { message: `回收模块 +${payload.quantity} ${name}`, level: 'success' });
      return true;
    }

    if (payload.kind === 'credits') {
      playerState.credits += payload.quantity;
      eventBus.emit('salvage:collected', payload);
      eventBus.emit('ui:toast', { message: `拾取残骸资金 +${payload.quantity} CR`, level: 'info' });
      return true;
    }

    const commodity = getCommodityDef(payload.itemId);
    const unitVolume = commodity?.volume ?? 1;
    const usedVolume = getUsedCargoVolume(playerState.cargo);
    if (usedVolume + unitVolume * payload.quantity > cargoCapacity) {
      if (nowMs - this.lastCargoFullToastMs > 2000) {
        this.lastCargoFullToastMs = nowMs;
        eventBus.emit('ui:toast', {
          message: `货舱已满 (${usedVolume}/${cargoCapacity})，无法装入 ${commodity?.name ?? payload.itemId}`,
          level: 'warning',
        });
      }
      return false;
    }

    playerState.cargo[payload.itemId] = (playerState.cargo[payload.itemId] ?? 0) + payload.quantity;
    eventBus.emit('salvage:collected', payload);
    eventBus.emit('ui:toast', {
      message: `回收货物 +${payload.quantity} ${commodity?.name ?? payload.itemId}`,
      level: 'success',
    });
    return true;
  }

  getCollectedModuleCount(): number {
    return this.collectedModules;
  }

  getActiveCount(): number {
    return this.items.length;
  }

  destroy(): void {
    this.beamGraphics.destroy();
    for (const item of this.items) {
      item.destroy();
    }
    this.items.length = 0;
  }
}
