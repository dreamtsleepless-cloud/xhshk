import Phaser from 'phaser';
import { eventBus } from '../../core/eventBus';
import {
  PLAYER_BASE_COLOR,
  PLAYER_BASE_FACTION_ID,
  BASE_CONVOY_SPEED,
  createPlayerBaseSafeZoneProxy,
  normalizePlayerBase,
  resolveBaseConvoyRescue,
  tickPlayerBase,
} from '../../core/playerBase';
import { STATION_SAFE_ZONE_RADIUS, getStationTurretRange } from '../../core/sectorZones';
import { createShipFromBlueprint } from '../../core/shipGrid';
import type { DockHint, PlayerBaseState, PlayerState, StationState } from '../../core/types';
import { ShipEntity } from '../entities/ShipEntity';
import { ASSET_KEYS } from '../ProceduralAssets';
import {
  getOrBakeStationHubTexture,
  getOrBakeStationRingTexture,
  getStationBeaconOffsets,
} from '../visuals/StationTextureBaker';
import type { CombatManager } from './CombatManager';
import type { SalvageManager } from './SalvageManager';

const GARRISON_HYDRATE_RADIUS = 1800;
const GARRISON_DEHYDRATE_RADIUS = 2300;
const BASE_DOCK_DIST = 190;

export class PlayerBaseDirector {
  private readonly scene: Phaser.Scene;
  private readonly baseContainer: Phaser.GameObjects.Container;
  private readonly ringImage: Phaser.GameObjects.Image;
  private readonly hubImage: Phaser.GameObjects.Image;
  private readonly navBeacons: Array<{ sprite: Phaser.GameObjects.Image; phaseOffset: number }> = [];
  private readonly safeZoneGraphics: Phaser.GameObjects.Graphics;
  private readonly label: Phaser.GameObjects.Text;
  private baseState: PlayerBaseState;
  private garrisonShips: ShipEntity[] = [];
  private ownConvoyEntity: ShipEntity | null = null;
  private ambushPirates: ShipEntity[] = [];
  private tickAccSec = 0;

  constructor(scene: Phaser.Scene, savedBase?: PlayerBaseState) {
    this.scene = scene;
    this.baseState = normalizePlayerBase(savedBase);
    this.safeZoneGraphics = scene.add.graphics().setDepth(4);
    this.baseContainer = scene.add.container(this.baseState.x, this.baseState.y).setDepth(10);
    const scale = 0.84;
    this.ringImage = scene.add.image(0, 0, getOrBakeStationRingTexture(scene, 'player', 'outpost', !this.baseState.claimed)).setScale(scale);
    this.hubImage = scene.add.image(0, 0, getOrBakeStationHubTexture(scene, 'player', 'outpost', !this.baseState.claimed)).setScale(scale);
    this.baseContainer.add([this.ringImage, this.hubImage]);
    for (const spec of getStationBeaconOffsets('outpost', scale)) {
      const dot = scene.add.image(spec.x, spec.y, ASSET_KEYS.beaconDot).setTint(spec.color).setScale(0.75).setBlendMode(Phaser.BlendModes.ADD);
      this.baseContainer.add(dot);
      this.navBeacons.push({ sprite: dot, phaseOffset: spec.phaseOffset });
    }
    this.label = scene.add
      .text(this.baseState.x, this.baseState.y + 126, '', {
        fontFamily: 'system-ui, -apple-system, sans-serif', fontSize: '12px', color: '#f8fafc', align: 'center', stroke: '#020617', strokeThickness: 4, resolution: 2,
      })
      .setOrigin(0.5, 0)
      .setDepth(11);
    this.redrawOutpostVisual();
  }

  private redrawOutpostVisual(): void {
    const { x, y, claimed, garrisonCleared, name, level } = this.baseState;
    this.safeZoneGraphics.clear();
    const scale = claimed ? 0.84 + (level - 1) * 0.05 : 0.8;
    this.ringImage.setTexture(getOrBakeStationRingTexture(this.scene, 'player', 'outpost', !claimed)).setScale(scale);
    this.hubImage.setTexture(getOrBakeStationHubTexture(this.scene, 'player', 'outpost', !claimed)).setScale(scale);
    for (const b of this.navBeacons) b.sprite.setVisible(claimed);

    if (claimed) {
      const turretRange = getStationTurretRange({ stationType: 'capital' });
      this.safeZoneGraphics.lineStyle(1.4, 0x14b8a6, 0.24);
      this.safeZoneGraphics.strokeCircle(x, y, turretRange);
      this.safeZoneGraphics.lineStyle(1, 0x38bdf8, 0.08);
      for (let i = 0; i < 64; i += 2) {
        this.safeZoneGraphics.beginPath();
        this.safeZoneGraphics.arc(x, y, STATION_SAFE_ZONE_RADIUS, (i / 64) * Math.PI * 2, ((i + 1) / 64) * Math.PI * 2, false);
        this.safeZoneGraphics.strokePath();
      }
      this.label.setText(`★ ${name}\n[私人母港 · Lv.${level}]`);
      this.label.setColor(PLAYER_BASE_COLOR);
    } else {
      this.label.setText(`${garrisonCleared ? '◈' : '☠'} ${name}\n[${garrisonCleared ? '已肃清 · 按F停靠占领' : '无主 · 海盗守军盘踞'}]`);
      this.label.setColor('#cbd5e1');
    }
  }

  updateZoomScale(cameraZoom: number): void {
    const invScale = Phaser.Math.Clamp(1 / Math.max(0.45, cameraZoom), 1, 1.75);
    this.label.setScale(invScale);
  }

  update(
    dtSec: number,
    nowMs: number,
    playerShip: ShipEntity,
    playerState: PlayerState,
    stations: readonly StationState[],
    combat: CombatManager,
  ): void {
    if (this.baseState.claimed) {
      this.ringImage.rotation += 0.14 * dtSec;
      const t = nowMs * 0.004;
      for (const b of this.navBeacons) {
        b.sprite.setAlpha(Math.sin(t + b.phaseOffset) > 0.2 ? 0.92 : 0.18);
      }
    }
    this.updateGarrison(dtSec, nowMs, playerShip, combat);

    this.tickAccSec += dtSec;
    if (this.tickAccSec >= 0.5) {
      const elapsed = this.tickAccSec;
      this.tickAccSec = 0;
      const res = tickPlayerBase(this.baseState, playerState, stations, elapsed);
      this.baseState = res.base;
      playerState.credits = res.player.credits;
      for (const ev of res.events) {
        if (ev.type === 'convoy_dispatched') {
          const feeText = ev.upkeepCost ? `（调度维护费 -${ev.upkeepCost} CR）` : '';
          eventBus.emit('ui:toast', { message: `私人母港已派出自有商队前往【${ev.targetStationName}】${feeText}`, level: 'info' });
        }
        if (ev.type === 'convoy_distress') eventBus.emit('ui:toast', { message: `⚠ 自有商队在前往【${ev.targetStationName}】途中遭海盗劫掠求救！`, level: 'danger' });
        if (ev.type === 'dividend_paid') eventBus.emit('ui:toast', { message: `自有商队返航分红 +${ev.credits} CR`, level: 'success' });
        if (ev.type === 'convoy_lost') eventBus.emit('ui:toast', { message: `前往【${ev.targetStationName}】的自有商队失联损毁`, level: 'warning' });
      }
    }

    this.updateOwnConvoyVisual(dtSec, nowMs, playerShip, stations, combat);
  }

  private updateGarrison(dtSec: number, nowMs: number, playerShip: ShipEntity, combat: CombatManager): void {
    if (this.baseState.claimed || this.baseState.garrisonCleared) {
      for (const g of this.garrisonShips) g.destroy();
      this.garrisonShips = [];
      return;
    }

    const dist = Math.hypot(playerShip.x - this.baseState.x, playerShip.y - this.baseState.y);
    if (this.garrisonShips.length === 0 && dist <= GARRISON_HYDRATE_RADIUS) {
      const bps = ['pirate_frigate', 'pirate_rammer', 'pirate_raider'];
      bps.forEach((bp, idx) => {
        const ang = (idx / bps.length) * Math.PI * 2;
        const ship = new ShipEntity(this.scene, this.baseState.x + Math.cos(ang) * 230, this.baseState.y + Math.sin(ang) * 230, createShipFromBlueprint(bp), {
          faction: 'pirate', label: '前哨海盗守军', labelColor: '#f87171',
        });
        this.garrisonShips.push(ship);
      });
    } else if (this.garrisonShips.length > 0 && dist > GARRISON_DEHYDRATE_RADIUS) {
      for (const g of this.garrisonShips) g.destroy();
      this.garrisonShips = [];
    }

    for (const g of this.garrisonShips) {
      if (g.isDestroyed()) continue;
      const d = Math.hypot(playerShip.x - g.x, playerShip.y - g.y);
      if (!playerShip.isDestroyed() && d <= 860) {
        const diff = Math.abs(Phaser.Math.Angle.Wrap(Math.atan2(playerShip.y - g.y, playerShip.x - g.x) + Math.PI / 2 - g.rotation));
        g.updateFlight(dtSec, {
          thrustForward: d > 310, thrustReverse: d < 180, brake: d >= 180 && d <= 310 && g.getSpeed() > 100,
          turnLeft: false, turnRight: false, aimWorldX: playerShip.x, aimWorldY: playerShip.y, usePointerAim: true,
        });
        if (d <= 500 && diff <= 0.35) combat.fireShipWeapons(g, nowMs);
      }
    }
  }

  private updateOwnConvoyVisual(
    dtSec: number,
    nowMs: number,
    playerShip: ShipEntity,
    stations: readonly StationState[],
    combat: CombatManager,
  ): void {
    const c = this.baseState.activeConvoy;
    if (!c || Math.hypot(c.x - playerShip.x, c.y - playerShip.y) > 2100) {
      this.ownConvoyEntity?.destroy();
      this.ownConvoyEntity = null;
      for (const a of this.ambushPirates) a.destroy();
      this.ambushPirates = [];
      return;
    }

    const targetSt = stations.find((s) => s.id === c.targetStationId);
    const destX = c.returning ? this.baseState.x : (targetSt?.x ?? this.baseState.x);
    const destY = c.returning ? this.baseState.y : (targetSt?.y ?? this.baseState.y);
    const routeDx = destX - c.x;
    const routeDy = destY - c.y;
    const routeDist = Math.hypot(routeDx, routeDy);
    const dirX = routeDist > 1e-4 ? routeDx / routeDist : 0;
    const dirY = routeDist > 1e-4 ? routeDy / routeDist : -1;

    if (!this.ownConvoyEntity || this.ownConvoyEntity.isDestroyed()) {
      this.ownConvoyEntity = new ShipEntity(this.scene, c.x, c.y, createShipFromBlueprint('convoy_freighter'), {
        faction: 'convoy', factionId: PLAYER_BASE_FACTION_ID, label: `[${this.baseState.name}] 自有商队`, labelColor: '#5eead4',
      });
      this.ownConvoyEntity.rotation = Math.atan2(dirY, dirX) + Math.PI / 2;
      this.ownConvoyEntity.setVelocity(dirX * BASE_CONVOY_SPEED, dirY * BASE_CONVOY_SPEED);
    }

    if (c.distressActive) {
      const attacker = this.ambushPirates.find((p) => !p.isDestroyed());
      this.ownConvoyEntity.updateFlight(dtSec, {
        thrustForward: false,
        thrustReverse: false,
        brake: true,
        turnLeft: false,
        turnRight: false,
        aimWorldX: attacker ? attacker.x : destX,
        aimWorldY: attacker ? attacker.y : destY,
        usePointerAim: true,
      });
    } else {
      const lookAhead = Math.min(routeDist, 90);
      const leadX = c.x + dirX * lookAhead;
      const leadY = c.y + dirY * lookAhead;
      const driftDist = Math.hypot(c.x - this.ownConvoyEntity.x, c.y - this.ownConvoyEntity.y);
      if (driftDist > 320) {
        this.ownConvoyEntity.setPosition(c.x, c.y);
        this.ownConvoyEntity.rotation = Math.atan2(dirY, dirX) + Math.PI / 2;
      }
      const distToLead = Math.hypot(leadX - this.ownConvoyEntity.x, leadY - this.ownConvoyEntity.y);
      const targetSpeed = Phaser.Math.Clamp(distToLead * 2.1, 65, BASE_CONVOY_SPEED * 1.45);
      const curSpeed = this.ownConvoyEntity.getSpeed();
      const cruiseThrottle = Phaser.Math.Clamp((targetSpeed - curSpeed) / 45 + 0.35, 0.35, 1);
      this.ownConvoyEntity.updateFlight(dtSec, {
        thrustForward: false,
        thrustReverse: false,
        brake: false,
        turnLeft: false,
        turnRight: false,
        aimWorldX: leadX,
        aimWorldY: leadY,
        usePointerAim: true,
        cruiseThrottle,
      });
    }

    if (c.distressActive && this.ambushPirates.length === 0) {
      for (let i = 0; i < 2; i++) {
        const ang = i * Math.PI + 0.3;
        this.ambushPirates.push(
          new ShipEntity(this.scene, c.x + Math.cos(ang) * 180, c.y + Math.sin(ang) * 180, createShipFromBlueprint('pirate_raider'), {
            faction: 'pirate', label: '劫掠商队海盗',
          }),
        );
      }
    }
    for (const p of this.ambushPirates) {
      if (p.isDestroyed()) continue;
      const target = !playerShip.isDestroyed() && Math.hypot(playerShip.x - p.x, playerShip.y - p.y) < 750 ? playerShip : this.ownConvoyEntity;
      if (!target) continue;
      const d = Math.hypot(target.x - p.x, target.y - p.y);
      const diff = Math.abs(Phaser.Math.Angle.Wrap(Math.atan2(target.y - p.y, target.x - p.x) + Math.PI / 2 - p.rotation));
      p.updateFlight(dtSec, {
        thrustForward: d > 280, thrustReverse: d < 170, brake: d >= 170 && d <= 280 && p.getSpeed() > 95,
        turnLeft: false, turnRight: false, aimWorldX: target.x, aimWorldY: target.y, usePointerAim: true,
      });
      if (d <= 460 && diff <= 0.36) combat.fireShipWeapons(p, nowMs);
    }
  }

  handleHostileDestroyed(ship: ShipEntity, salvage: SalvageManager): boolean {
    if (this.garrisonShips.includes(ship)) {
      this.garrisonShips = this.garrisonShips.filter((g) => g !== ship);
      salvage.spawnPirateCoreLoot(ship.x, ship.y, 'mid');
      ship.destroy();
      if (this.garrisonShips.length === 0 && !this.baseState.garrisonCleared) {
        this.baseState.garrisonCleared = true;
        this.redrawOutpostVisual();
        eventBus.emit('ui:toast', { message: '废弃前哨站海盗守军已肃清！靠近按 F 停靠修复占领', level: 'success' });
      }
      return true;
    }

    if (this.ambushPirates.includes(ship)) {
      this.ambushPirates = this.ambushPirates.filter((a) => a !== ship);
      salvage.spawnPirateCoreLoot(ship.x, ship.y, 'mid');
      ship.destroy();
      if (this.ambushPirates.length === 0 && this.baseState.activeConvoy?.distressActive) {
        this.baseState = resolveBaseConvoyRescue(this.baseState);
        eventBus.emit('ui:toast', { message: '已击退劫掠海盗，自有商队恢复航行！', level: 'success' });
      }
      return true;
    }
    return false;
  }

  findDockCandidate(playerShip: ShipEntity): { station: StationState; hint: DockHint; base: PlayerBaseState } | null {
    if (playerShip.isDestroyed()) return null;
    if (Math.hypot(playerShip.x - this.baseState.x, playerShip.y - this.baseState.y) <= BASE_DOCK_DIST) {
      const canDock = playerShip.getSpeed() <= 95;
      const station: StationState = createPlayerBaseSafeZoneProxy(this.baseState) ?? {
        id: this.baseState.id, name: this.baseState.name, factionId: 'neutral',
        x: this.baseState.x, y: this.baseState.y, inventory: {}, targetInventory: {},
      };
      return {
        station,
        base: this.baseState,
        hint: { stationId: this.baseState.id, stationName: this.baseState.name, canDock, speedTooHigh: !canDock, dockKind: 'player_base' },
      };
    }
    return null;
  }

  syncBaseState(nextBase: PlayerBaseState): void {
    this.baseState = normalizePlayerBase(nextBase);
    this.redrawOutpostVisual();
  }

  getSafeZoneStation(): StationState | null { return createPlayerBaseSafeZoneProxy(this.baseState); }
  getOwnConvoyShip(): ShipEntity | null {
    return this.ownConvoyEntity && !this.ownConvoyEntity.isDestroyed() ? this.ownConvoyEntity : null;
  }
  getHostileShips(): ShipEntity[] { return [...this.garrisonShips, ...this.ambushPirates].filter((s) => !s.isDestroyed()); }
  getBaseState(): PlayerBaseState { return normalizePlayerBase(this.baseState); }

  destroy(): void {
    this.safeZoneGraphics.destroy();
    this.baseContainer.destroy();
    this.label.destroy();
    for (const g of this.garrisonShips) g.destroy();
    for (const a of this.ambushPirates) a.destroy();
    this.ownConvoyEntity?.destroy();
    this.garrisonShips = [];
    this.ambushPirates = [];
    this.ownConvoyEntity = null;
  }
}
