import Phaser from 'phaser';
import {
  type PirateClanDef,
  getPirateClanById,
  pickPirateEncounterForRing,
  resolveClanForBlueprint,
} from '../../core/pirateClans';
import {
  STATION_SAFE_ZONE_RADIUS,
  computeSafeZoneAvoidanceWaypoint,
  findSafePirateSpawnPoint,
  getRiskRing,
  getZonePirateSpawnConfig,
  isWithinAnyStationRadius,
} from '../../core/sectorZones';
import { createShipFromBlueprint, getBlueprintCatalog, getModuleDef } from '../../core/shipGrid';
import type { RiskRing, StationState } from '../../core/types';
import type { SectorUnrestMetrics } from '../../core/worldSim';
import { ShipEntity, type ShipControlInput } from '../entities/ShipEntity';
import type { CombatManager } from './CombatManager';

interface PirateEntry {
  ship: ShipEntity;
  clan: PirateClanDef;
  anchorX: number;
  anchorY: number;
  patrolAngle: number;
  strafeSign: 1 | -1;
  sniperChargeSec: number;
  sniperTargetId: string | null;
  tier: number;
  ring: RiskRing;
}

const DETECT_RANGE = 820;
const FIRE_RANGE = 480;
const IDEAL_MIN_DIST = 210;
const IDEAL_MAX_DIST = 340;
const SNIPER_CHARGE_DURATION = 0.65;

export class PirateManager {
  private readonly scene: Phaser.Scene;
  private readonly telegraphGraphics: Phaser.GameObjects.Graphics;
  private readonly pirates: PirateEntry[] = [];
  private spawnTimerMs = 0;
  private destroyedCount = 0;

  constructor(scene: Phaser.Scene) {
    this.scene = scene;
    this.telegraphGraphics = scene.add.graphics().setDepth(24).setBlendMode(Phaser.BlendModes.ADD);
  }

  spawnInitialWave(_playerX: number, _playerY: number, stations: readonly StationState[] = []): void {
    // 初始在中环分布不同流派海盗，内环保持安全供新手发育
    const anchors: Array<{ x: number; y: number; bp: string; clanId: string }> = [
      { x: 0, y: -2350, bp: 'pirate_raider', clanId: 'rust_raiders' },
      { x: 2350, y: 1200, bp: 'pirate_rammer', clanId: 'shark_rammers' },
      { x: -2350, y: 1450, bp: 'pirate_phantom_drone', clanId: 'phantom_swarm' },
    ];
    for (const a of anchors) {
      const pt = findSafePirateSpawnPoint(a.x, a.y, stations, 120, 420);
      if (pt) {
        const clan = getPirateClanById(a.clanId) ?? resolveClanForBlueprint(a.bp);
        this.spawnPirateAt(pt.x, pt.y, a.bp, getRiskRing(pt.x, pt.y), clan);
      }
    }
  }

  private spawnPirateAt(x: number, y: number, blueprintId: string, ring: RiskRing, clanArg?: PirateClanDef): void {
    const clan = clanArg ?? resolveClanForBlueprint(blueprintId);
    const bp = getBlueprintCatalog().find((b) => b.id === blueprintId);
    const cells = createShipFromBlueprint(blueprintId);
    const prefix = ring === 'outer' ? `[深空·${clan.tag}]` : `[${clan.tag}]`;
    const ship = new ShipEntity(this.scene, x, y, cells, {
      faction: 'pirate',
      factionId: clan.paletteId,
      label: `${prefix} ${bp?.name ?? '海盗船'}`,
      labelColor: ring === 'outer' ? '#fb7185' : '#fca5a5',
    });
    ship.rotation = Math.random() * Math.PI * 2;
    this.pirates.push({
      ship,
      clan,
      anchorX: x,
      anchorY: y,
      patrolAngle: Math.random() * Math.PI * 2,
      strafeSign: Math.random() > 0.5 ? 1 : -1,
      sniperChargeSec: 0,
      sniperTargetId: null,
      tier: bp?.tier ?? 1,
      ring,
    });
  }

  update(
    dtSec: number,
    deltaMs: number,
    nowMs: number,
    playerShip: ShipEntity,
    combat: CombatManager,
    stations: readonly StationState[] = [],
    convoyShips: readonly ShipEntity[] = [],
    unrest?: SectorUnrestMetrics,
  ): void {
    this.cleanupDestroyed();
    this.telegraphGraphics.clear();

    const playerRing = getRiskRing(playerShip.x, playerShip.y);
    const zoneCfg = getZonePirateSpawnConfig(playerRing);
    const effectiveMaxPirates = zoneCfg.maxPirates + (unrest?.bonusMaxPirates ?? 0);
    const effectiveIntervalMs = zoneCfg.spawnIntervalMs / Math.max(1, unrest?.pirateSpawnMultiplier ?? 1);
    this.spawnTimerMs += deltaMs;
    if (zoneCfg.allowSpawn && this.spawnTimerMs >= effectiveIntervalMs) {
      this.spawnTimerMs = 0;
      if (this.pirates.length < effectiveMaxPirates && !playerShip.isDestroyed()) {
        const pt = findSafePirateSpawnPoint(playerShip.x, playerShip.y, stations, 760, 1140);
        if (pt) {
          const spawnRing = getRiskRing(pt.x, pt.y);
          if (getZonePirateSpawnConfig(spawnRing).allowSpawn) {
            const pick = pickPirateEncounterForRing(spawnRing);
            this.spawnPirateAt(pt.x, pt.y, pick.blueprintId, spawnRing, pick.clan);
          }
        }
      }
    }

    const playerAlive = !playerShip.isDestroyed();
    const playerInSafeZone = isWithinAnyStationRadius(playerShip.x, playerShip.y, stations, STATION_SAFE_ZONE_RADIUS);

    for (const entry of this.pirates) {
      const { ship, clan } = entry;
      if (ship.isDestroyed()) continue;

      const pirateNearSafe = isWithinAnyStationRadius(ship.x, ship.y, stations, STATION_SAFE_ZONE_RADIUS + 140);
      let input: ShipControlInput;

      let prey: ShipEntity | null = null;
      let preyScore = DETECT_RANGE + 80;
      if (playerAlive && !playerInSafeZone) {
        const dPlayer = Math.hypot(playerShip.x - ship.x, playerShip.y - ship.y);
        if (dPlayer <= DETECT_RANGE) {
          prey = playerShip;
          preyScore = dPlayer;
        }
      }
      const convoyWeight = clan.tactic === 'raider' ? 0.82 : 0.94;
      for (const convoy of convoyShips) {
        if (convoy.isDestroyed() || convoy.factionId === 'black_market') continue;
        if (isWithinAnyStationRadius(convoy.x, convoy.y, stations, STATION_SAFE_ZONE_RADIUS)) continue;
        const dConvoy = Math.hypot(convoy.x - ship.x, convoy.y - ship.y);
        if (dConvoy <= DETECT_RANGE + 60 && dConvoy * convoyWeight < preyScore) {
          preyScore = dConvoy * convoyWeight;
          prey = convoy;
        }
      }

      if (pirateNearSafe) {
        entry.sniperChargeSec = 0;
        entry.sniperTargetId = null;
        const avoid = computeSafeZoneAvoidanceWaypoint(ship.x, ship.y, ship.x, ship.y, stations);
        input = {
          thrustForward: true, thrustReverse: false, brake: false,
          turnLeft: false, turnRight: false, aimWorldX: avoid.x, aimWorldY: avoid.y, usePointerAim: true,
        };
      } else if (prey) {
        input = this.steerByClanTactic(entry, prey, dtSec, nowMs, combat);
      } else {
        entry.sniperChargeSec = 0;
        entry.sniperTargetId = null;
        entry.patrolAngle += 0.38 * dtSec;
        const rawX = entry.anchorX + Math.cos(entry.patrolAngle) * 180;
        const rawY = entry.anchorY + Math.sin(entry.patrolAngle) * 180;
        const safe = computeSafeZoneAvoidanceWaypoint(ship.x, ship.y, rawX, rawY, stations);
        input = {
          thrustForward: true, thrustReverse: false, brake: false,
          turnLeft: false, turnRight: false, aimWorldX: safe.x, aimWorldY: safe.y, usePointerAim: true,
        };
      }

      ship.updateFlight(dtSec, input);
    }
  }

  private steerByClanTactic(
    entry: PirateEntry,
    prey: ShipEntity,
    dtSec: number,
    nowMs: number,
    combat: CombatManager,
  ): ShipControlInput {
    const { ship, clan } = entry;
    const dx = prey.x - ship.x;
    const dy = prey.y - ship.y;
    const dist = Math.hypot(dx, dy);
    const len = Math.max(1, dist);
    const nx = dx / len;
    const ny = dy / len;
    const stats = ship.getStats();
    const maxWeaponRange = stats.weaponCells.reduce((m, c) => Math.max(m, getModuleDef(c.moduleId)?.stats.range ?? 480), 480);
    const angleToTarget = Math.atan2(dy, dx) + Math.PI / 2;
    const headingDiff = Math.abs(Phaser.Math.Angle.Wrap(angleToTarget - ship.rotation));

    if (clan.tactic === 'rammer' || stats.ramProwCount > 0) {
      entry.sniperChargeSec = 0;
      if (dist <= 340 && headingDiff <= 0.42) combat.fireShipWeapons(ship, nowMs, { x: prey.x, y: prey.y });
      return {
        thrustForward: dist > 35,
        thrustReverse: false,
        brake: false,
        turnLeft: false,
        turnRight: false,
        aimWorldX: prey.x,
        aimWorldY: prey.y,
        usePointerAim: true,
      };
    }

    if (clan.tactic === 'kiter') {
      entry.sniperChargeSec = 0;
      const radialBias = dist < 390 ? -0.65 : dist > 590 ? 0.55 : 0;
      const strafeX = -ny * entry.strafeSign * 0.78 + nx * radialBias;
      const strafeY = nx * entry.strafeSign * 0.78 + ny * radialBias;
      const sLen = Math.max(1, Math.hypot(strafeX, strafeY));
      if (dist <= 560 && headingDiff <= 0.45) combat.fireShipWeapons(ship, nowMs, { x: prey.x, y: prey.y });
      return {
        thrustForward: false,
        thrustReverse: false,
        brake: false,
        turnLeft: false,
        turnRight: false,
        aimWorldX: prey.x,
        aimWorldY: prey.y,
        usePointerAim: true,
        touchThrustX: strafeX / sLen,
        touchThrustY: strafeY / sLen,
        touchThrottle: 0.72,
      };
    }

    if (clan.tactic === 'sniper') {
      const fireCap = Math.min(820, maxWeaponRange * 0.88);
      if (dist <= fireCap && headingDiff <= 0.24) {
        if (entry.sniperTargetId !== prey.shipId) {
          entry.sniperTargetId = prey.shipId;
          entry.sniperChargeSec = 0;
        }
        entry.sniperChargeSec += dtSec;
        const chargeRatio = Phaser.Math.Clamp(entry.sniperChargeSec / SNIPER_CHARGE_DURATION, 0, 1);
        const pulse = 0.75 + 0.25 * Math.sin(nowMs * 0.03);
        this.telegraphGraphics.lineStyle(1 + chargeRatio * 2.2, 0xf43f5e, (0.28 + chargeRatio * 0.62) * pulse);
        this.telegraphGraphics.lineBetween(ship.x, ship.y, prey.x, prey.y);
        if (entry.sniperChargeSec >= SNIPER_CHARGE_DURATION) {
          if (combat.fireShipWeapons(ship, nowMs, { x: prey.x, y: prey.y })) {
            entry.sniperChargeSec = 0;
          }
        }
      } else {
        entry.sniperChargeSec = Math.max(0, entry.sniperChargeSec - dtSec * 1.5);
      }
      return {
        thrustForward: dist > 720,
        thrustReverse: dist < 520,
        brake: dist >= 520 && dist <= 720 && ship.getSpeed() > 70,
        turnLeft: false,
        turnRight: false,
        aimWorldX: prey.x,
        aimWorldY: prey.y,
        usePointerAim: true,
      };
    }

    // raider 默认游走侧袭
    entry.sniperChargeSec = 0;
    const fireRange = Math.max(FIRE_RANGE, Math.min(720, maxWeaponRange * 0.85));
    if (dist <= fireRange && headingDiff <= 0.34) combat.fireShipWeapons(ship, nowMs, { x: prey.x, y: prey.y });
    return {
      thrustForward: dist > IDEAL_MAX_DIST,
      thrustReverse: dist < IDEAL_MIN_DIST,
      brake: dist >= IDEAL_MIN_DIST && dist <= IDEAL_MAX_DIST && ship.getSpeed() > 110,
      turnLeft: false,
      turnRight: false,
      aimWorldX: prey.x,
      aimWorldY: prey.y,
      usePointerAim: true,
    };
  }

  spawnAmbushNear(x: number, y: number, count: number): void {
    for (let i = 0; i < count; i++) {
      const ang = (i / Math.max(1, count)) * Math.PI * 2 + Math.random() * 0.7;
      const dist = 420 + Math.random() * 140;
      const sx = x + Math.cos(ang) * dist;
      const sy = y + Math.sin(ang) * dist;
      const bp = i % 2 === 0 ? 'pirate_raider' : 'pirate_rammer';
      this.spawnPirateAt(sx, sy, bp, getRiskRing(sx, sy));
    }
  }

  getPirateLootTier(ship: ShipEntity): RiskRing {
    return this.pirates.find((p) => p.ship === ship)?.ring ?? getRiskRing(ship.x, ship.y);
  }

  getPirateClan(ship: ShipEntity): PirateClanDef | undefined {
    return this.pirates.find((p) => p.ship === ship)?.clan;
  }

  markDestroyed(ship: ShipEntity): void {
    const idx = this.pirates.findIndex((p) => p.ship === ship);
    if (idx !== -1) {
      this.destroyedCount += 1;
      this.pirates[idx].ship.destroy();
      this.pirates.splice(idx, 1);
    }
  }

  private cleanupDestroyed(): void {
    for (let i = this.pirates.length - 1; i >= 0; i--) {
      if (this.pirates[i].ship.isDestroyed()) {
        this.pirates[i].ship.destroy();
        this.pirates.splice(i, 1);
      }
    }
  }

  getShips(): readonly ShipEntity[] { return this.pirates.map((p) => p.ship); }
  getActiveCount(): number { return this.pirates.length; }
  getDestroyedCount(): number { return this.destroyedCount; }

  destroy(): void {
    this.telegraphGraphics.destroy();
    for (const entry of this.pirates) entry.ship.destroy();
    this.pirates.length = 0;
  }
}
