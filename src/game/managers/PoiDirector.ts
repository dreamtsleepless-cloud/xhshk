import Phaser from 'phaser';
import { grantStargateKey } from '../../core/ambitions';
import { getFactions } from '../../core/economy';
import { eventBus } from '../../core/eventBus';
import {
  POI_DISCOVER_RADIUS,
  createBlackMarketStationProxy,
  createInitialPois,
  getPoiLabel,
  markPoiCleared,
  tickPois,
} from '../../core/poiSim';
import { createShipFromBlueprint } from '../../core/shipGrid';
import type { DockHint, PlayerState, PoiState, StationState } from '../../core/types';
import { ASSET_KEYS } from '../ProceduralAssets';
import { ShipEntity, type ShipControlInput } from '../entities/ShipEntity';
import type { CombatManager } from './CombatManager';
import type { SalvageManager } from './SalvageManager';

const POI_HYDRATE_RADIUS = 1850;
const POI_DEHYDRATE_RADIUS = 2400;
const BLACK_MARKET_DOCK_DIST = 185;
const RARE_LOOT_MODULES = ['weapon_railgun', 'weapon_scatter', 'shield_gen', 'drone_bay', 'ram_prow', 'repair_bay'];

interface AsteroidNode {
  x: number;
  y: number;
  hp: number;
  radius: number;
  graphic: Phaser.GameObjects.Container;
}

interface HydratedEncounter {
  poiId: string;
  marker: Phaser.GameObjects.Graphics;
  label: Phaser.GameObjects.Text;
  hostiles: ShipEntity[];
  neutrals: ShipEntity[];
  asteroids: AsteroidNode[];
  lootSpawned: boolean;
}

export class PoiDirector {
  private readonly scene: Phaser.Scene;
  private readonly signalGraphics: Phaser.GameObjects.Graphics;
  private readonly encounters = new Map<string, HydratedEncounter>();
  private readonly shipToPoi = new Map<string, string>();
  private pois: PoiState[];
  private tickAccSec = 0;

  constructor(
    scene: Phaser.Scene,
    stations: readonly StationState[],
    basePos: { x: number; y: number },
    savedPois?: readonly PoiState[],
  ) {
    this.scene = scene;
    this.signalGraphics = scene.add.graphics().setDepth(13);
    this.pois = savedPois && savedPois.length > 0 ? savedPois.map((p) => ({ ...p })) : createInitialPois(stations, basePos);
  }

  update(
    dtSec: number,
    nowMs: number,
    simTimeSec: number,
    playerShip: ShipEntity,
    playerState: PlayerState,
    stations: readonly StationState[],
    basePos: { x: number; y: number },
    combat: CombatManager,
    salvage: SalvageManager,
  ): void {
    this.tickAccSec += dtSec;
    if (this.tickAccSec >= 1) {
      this.tickAccSec = 0;
      this.pois = tickPois(this.pois, simTimeSec, stations, basePos);
    }

    if (!playerShip.isDestroyed()) {
      const disc = this.revealNearby(playerShip.x, playerShip.y, playerState, salvage);
      for (const poi of disc) {
        eventBus.emit('ui:toast', { message: `探测到信号点：${getPoiLabel(poi.kind)}`, level: 'info' });
      }
    }

    const activeIds = new Set(this.pois.filter((p) => !p.cleared).map((p) => p.id));
    for (const id of [...this.encounters.keys()]) {
      if (!activeIds.has(id)) this.destroyEncounter(id);
    }

    for (const poi of this.pois) {
      if (poi.cleared) continue;
      const dist = Math.hypot(poi.x - playerShip.x, poi.y - playerShip.y);
      const enc = this.encounters.get(poi.id);
      if (!enc && dist <= POI_HYDRATE_RADIUS) {
        this.hydrateEncounter(poi, playerState, salvage);
      } else if (enc && dist > POI_DEHYDRATE_RADIUS) {
        this.destroyEncounter(poi.id);
      }
    }

    this.stepEncounters(dtSec, nowMs, simTimeSec, playerShip, playerState, combat, salvage);
    this.renderSpaceSignals(playerShip, nowMs);
  }

  private revealNearby(px: number, py: number, playerState: PlayerState, salvage: SalvageManager): PoiState[] {
    const newly: PoiState[] = [];
    this.pois = this.pois.map((poi) => {
      if (poi.cleared || poi.discovered) return poi;
      if (Math.hypot(px - poi.x, py - poi.y) <= POI_DISCOVER_RADIUS) {
        const revealed = { ...poi, discovered: true };
        newly.push(revealed);
        const enc = this.encounters.get(poi.id);
        if (enc) {
          enc.label.setText(getPoiLabel(poi.kind));
          if (poi.kind === 'wreck_graveyard' && !enc.lootSpawned) {
            this.spawnWreckageLoot(poi, enc, playerState, salvage);
          }
        }
        return revealed;
      }
      return poi;
    });
    return newly;
  }

  private maybeAwardOuterKey(poi: PoiState, playerState: PlayerState): void {
    if (poi.ring !== 'outer') return;
    const keyRes = grantStargateKey(playerState);
    if (keyRes.granted) {
      playerState.stargateKeys = keyRes.count;
      eventBus.emit('ui:toast', { message: `破译远古信号，获得「远古星门密钥」(${keyRes.count}/3)`, level: 'success' });
    }
  }

  private spawnWreckageLoot(poi: PoiState, enc: HydratedEncounter, playerState: PlayerState, salvage: SalvageManager): void {
    enc.lootSpawned = true;
    const modId = RARE_LOOT_MODULES[poi.seed % RARE_LOOT_MODULES.length];
    salvage.spawnModule(poi.x + 28, poi.y - 18, modId, 18, -14);
    salvage.spawnCargoLoot(poi.x - 24, poi.y + 18, { pulse_chip: 2, contraband_powder: 2 }, 180);
    this.maybeAwardOuterKey(poi, playerState);
    if (poi.seed % 2 === 0 || poi.ring === 'outer') {
      const sentryCount = poi.ring === 'outer' ? 2 : 1;
      for (let i = 0; i < sentryCount; i++) {
        const ang = i * Math.PI + 0.4;
        const sentry = new ShipEntity(this.scene, poi.x + Math.cos(ang) * 120, poi.y + Math.sin(ang) * 120, createShipFromBlueprint('pirate_raider'), {
          faction: 'pirate', label: '沉睡防御炮台', labelColor: '#f87171',
        });
        enc.hostiles.push(sentry);
        this.shipToPoi.set(sentry.shipId, poi.id);
      }
      eventBus.emit('ui:toast', { message: '残骸坟场唤醒了沉睡自动防御炮台！', level: 'warning' });
    }
  }

  private hydrateEncounter(poi: PoiState, playerState: PlayerState, salvage: SalvageManager): void {
    const marker = this.scene.add.graphics().setDepth(9);
    marker.lineStyle(1.6, poi.kind === 'black_market' ? 0xc084fc : poi.kind === 'sos_distress' ? 0x38bdf8 : 0xfbbf24, 0.42);
    marker.strokeCircle(poi.x, poi.y, 110);

    const label = this.scene.add
      .text(poi.x, poi.y - 122, poi.discovered ? getPoiLabel(poi.kind) : '？ 未知信号', {
        fontFamily: 'system-ui, -apple-system, sans-serif', fontSize: '12px', color: '#fde68a', stroke: '#020617', strokeThickness: 3, resolution: 2,
      })
      .setOrigin(0.5, 1)
      .setDepth(14);

    const enc: HydratedEncounter = { poiId: poi.id, marker, label, hostiles: [], neutrals: [], asteroids: [], lootSpawned: false };

    if (poi.kind === 'wreck_graveyard') {
      marker.fillStyle(0x475569, 0.7);
      marker.fillRect(poi.x - 42, poi.y - 10, 84, 20);
      if (poi.discovered) this.spawnWreckageLoot(poi, enc, playerState, salvage);
    } else if (poi.kind === 'sos_distress') {
      const cells = createShipFromBlueprint('convoy_freighter').map((c, idx) => (idx > 0 ? { ...c, hp: Math.max(15, c.hp - 20) } : c));
      const facName = getFactions().find((f) => f.id === poi.factionId)?.name ?? '商队';
      const freighter = new ShipEntity(this.scene, poi.x, poi.y, cells, {
        faction: 'convoy', factionId: poi.factionId ?? 'star_guild', label: `[${facName}] 遇险商船 SOS`, labelColor: '#38bdf8',
      });
      enc.neutrals.push(freighter);
      this.shipToPoi.set(freighter.shipId, poi.id);
      for (let i = 0; i < 2; i++) {
        const ang = i * Math.PI + 0.5;
        const p = new ShipEntity(this.scene, poi.x + Math.cos(ang) * 210, poi.y + Math.sin(ang) * 210, createShipFromBlueprint('pirate_raider'), {
          faction: 'pirate', label: '劫掠海盗',
        });
        enc.hostiles.push(p);
        this.shipToPoi.set(p.shipId, poi.id);
      }
    } else if (poi.kind === 'black_market') {
      const smuggler = new ShipEntity(this.scene, poi.x, poi.y, createShipFromBlueprint('convoy_escort'), {
        faction: 'convoy', factionId: 'black_market', label: '[中立黑市] 走私船 (按F交易)', labelColor: '#c084fc',
      });
      enc.neutrals.push(smuggler);
      this.shipToPoi.set(smuggler.shipId, poi.id);
    } else if (poi.kind === 'rare_asteroids') {
      for (let i = 0; i < 5; i++) {
        const ang = (i / 5) * Math.PI * 2 + (poi.seed % 10) * 0.2;
        const r = 65 + (i % 2) * 55;
        const ax = poi.x + Math.cos(ang) * r;
        const ay = poi.y + Math.sin(ang) * r;
        const container = this.scene.add.container(ax, ay).setDepth(15);
        const shadow = this.scene.add
          .image(3.5, 4.5, ASSET_KEYS.asteroidRock)
          .setTint(0x020617)
          .setAlpha(0.62)
          .setScale(0.96);
        const body = this.scene.add
          .image(0, 0, ASSET_KEYS.asteroidRock)
          .setRotation((i * 1.1) % (Math.PI * 2))
          .setScale(0.92);
        container.add([shadow, body]);
        enc.asteroids.push({ x: ax, y: ay, hp: 55, radius: 26, graphic: container });
      }
    }

    this.encounters.set(poi.id, enc);
  }

  private stepEncounters(
    dtSec: number,
    nowMs: number,
    simTimeSec: number,
    playerShip: ShipEntity,
    playerState: PlayerState,
    combat: CombatManager,
    salvage: SalvageManager,
  ): void {
    const projs = combat.getActiveProjectiles();
    for (const poi of this.pois) {
      if (poi.cleared) continue;
      const enc = this.encounters.get(poi.id);
      if (!enc) continue;

      for (const h of enc.hostiles) {
        if (h.isDestroyed()) continue;
        const target = enc.neutrals.find((n) => !n.isDestroyed()) ?? (!playerShip.isDestroyed() ? playerShip : null);
        if (!target) continue;
        const d = Math.hypot(target.x - h.x, target.y - h.y);
        const diff = Math.abs(Phaser.Math.Angle.Wrap(Math.atan2(target.y - h.y, target.x - h.x) + Math.PI / 2 - h.rotation));
        const input: ShipControlInput = {
          thrustForward: d > 300, thrustReverse: d < 180, brake: d >= 180 && d <= 300 && h.getSpeed() > 90,
          turnLeft: false, turnRight: false, aimWorldX: target.x, aimWorldY: target.y, usePointerAim: true,
        };
        h.updateFlight(dtSec, input);
        if (d <= 470 && diff <= 0.36) combat.fireShipWeapons(h, nowMs);
      }

      if (poi.kind === 'rare_asteroids' && enc.asteroids.length > 0) {
        for (let i = enc.asteroids.length - 1; i >= 0; i--) {
          const ast = enc.asteroids[i];
          if (!playerShip.isDestroyed()) {
            const dx = playerShip.x - ast.x;
            const dy = playerShip.y - ast.y;
            const dist = Math.hypot(dx, dy);
            const minD = playerShip.getBoundingRadius() + ast.radius;
            if (dist < minD) {
              const len = Math.max(1, dist);
              playerShip.applyImpulse((dx / len) * 190 * dtSec, (dy / len) * 190 * dtSec);
            }
          }
          for (const proj of projs) {
            if (!proj.active || (proj.owner !== 'player' && proj.owner !== 'wingman')) continue;
            if (Math.hypot(proj.x - ast.x, proj.y - ast.y) <= ast.radius + 6) {
              ast.hp -= proj.damage;
              if (!proj.piercing) proj.deactivate();
              if (ast.hp <= 0) {
                ast.graphic.destroy();
                enc.asteroids.splice(i, 1);
                salvage.spawnCargoLoot(ast.x, ast.y, { pulse_chip: 1, fuel_cell: 2 }, 75);
                eventBus.emit('ui:toast', { message: '击碎稀有发光陨石，散落高价矿石！', level: 'success' });
                break;
              }
            }
          }
        }
        if (enc.asteroids.length === 0) {
          this.maybeAwardOuterKey(poi, playerState);
          this.pois = markPoiCleared(this.pois, poi.id, simTimeSec);
        }
      } else if (poi.kind === 'wreck_graveyard' && poi.discovered && enc.lootSpawned && enc.hostiles.every((h) => h.isDestroyed())) {
        if (Math.hypot(playerShip.x - poi.x, playerShip.y - poi.y) > 950) {
          this.pois = markPoiCleared(this.pois, poi.id, simTimeSec);
        }
      } else if (poi.kind === 'sos_distress' && enc.hostiles.length > 0 && enc.hostiles.every((h) => h.isDestroyed())) {
        const savedFreighter = enc.neutrals.some((n) => !n.isDestroyed());
        if (savedFreighter) {
          playerState.credits += 320;
          const fac = poi.factionId ?? 'star_guild';
          playerState.reputation[fac] = Math.min(100, (playerState.reputation[fac] ?? 0) + 18);
          eventBus.emit('ui:toast', { message: '救援遇险商船成功！赏金 +320 CR，派系好感 +18', level: 'success' });
        }
        this.pois = markPoiCleared(this.pois, poi.id, simTimeSec);
      }
    }
  }

  private renderSpaceSignals(playerShip: ShipEntity, nowMs: number): void {
    this.signalGraphics.clear();
    if (playerShip.isDestroyed()) return;
    const pulse = 0.55 + 0.35 * Math.sin(nowMs * 0.004);
    for (const poi of this.pois) {
      if (poi.cleared) continue;
      const dx = poi.x - playerShip.x;
      const dy = poi.y - playerShip.y;
      const d = Math.hypot(dx, dy);
      if (d < 160 || d > 2200) continue;
      const ang = Math.atan2(dy, dx);
      const cx = playerShip.x + Math.cos(ang) * 98;
      const cy = playerShip.y + Math.sin(ang) * 98;
      this.signalGraphics.fillStyle(poi.discovered ? 0x22d3ee : 0xc084fc, pulse);
      this.signalGraphics.fillCircle(cx, cy, 4);
    }
  }

  handleShipDestroyed(ship: ShipEntity, playerState: PlayerState, salvage: SalvageManager, simTimeSec: number): boolean {
    const poiId = this.shipToPoi.get(ship.shipId);
    if (!poiId) return false;
    this.shipToPoi.delete(ship.shipId);
    const enc = this.encounters.get(poiId);
    const poi = this.pois.find((p) => p.id === poiId);
    if (!enc || !poi) return false;

    if (enc.neutrals.includes(ship)) {
      enc.neutrals = enc.neutrals.filter((n) => n !== ship);
      salvage.spawnCargoLoot(ship.x, ship.y, { pulse_chip: 3, medkit: 2, contraband_powder: 2 }, 120);
      const fac = poi.factionId ?? 'star_guild';
      playerState.reputation[fac] = Math.max(-100, (playerState.reputation[fac] ?? 0) - 20);
      ship.destroy();
      eventBus.emit('ui:toast', { message: '击毁求救商船洗劫货物！派系声望 -20', level: 'warning' });
      this.pois = markPoiCleared(this.pois, poiId, simTimeSec);
      return true;
    }

    enc.hostiles = enc.hostiles.filter((h) => h !== ship);
    salvage.spawnPirateCoreLoot(ship.x, ship.y, poi.ring);
    ship.destroy();
    return true;
  }

  findDockCandidate(playerShip: ShipEntity): { station: StationState; hint: DockHint } | null {
    if (playerShip.isDestroyed()) return null;
    for (const poi of this.pois) {
      if (poi.cleared || poi.kind !== 'black_market') continue;
      if (Math.hypot(poi.x - playerShip.x, poi.y - playerShip.y) <= BLACK_MARKET_DOCK_DIST) {
        const canDock = playerShip.getSpeed() <= 95;
        return {
          station: createBlackMarketStationProxy(poi),
          hint: { stationId: poi.id, stationName: '漂流黑市走私船', canDock, speedTooHigh: !canDock, dockKind: 'black_market', poiId: poi.id },
        };
      }
    }
    return null;
  }

  private destroyEncounter(poiId: string): void {
    const enc = this.encounters.get(poiId);
    if (!enc) return;
    enc.marker.destroy();
    enc.label.destroy();
    for (const h of enc.hostiles) { this.shipToPoi.delete(h.shipId); h.destroy(); }
    for (const n of enc.neutrals) { this.shipToPoi.delete(n.shipId); n.destroy(); }
    for (const a of enc.asteroids) a.graphic.destroy();
    this.encounters.delete(poiId);
  }

  getHostileShips(): ShipEntity[] {
    const out: ShipEntity[] = [];
    for (const enc of this.encounters.values()) for (const h of enc.hostiles) if (!h.isDestroyed()) out.push(h);
    return out;
  }

  getNeutralShips(): ShipEntity[] {
    const out: ShipEntity[] = [];
    for (const enc of this.encounters.values()) for (const n of enc.neutrals) if (!n.isDestroyed()) out.push(n);
    return out;
  }

  getPois(): PoiState[] { return this.pois.map((p) => ({ ...p })); }

  destroy(): void {
    this.signalGraphics.destroy();
    for (const id of [...this.encounters.keys()]) this.destroyEncounter(id);
  }
}
