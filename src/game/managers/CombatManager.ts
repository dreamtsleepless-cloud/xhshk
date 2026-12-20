import Phaser from 'phaser';
import { isHostilePair, type IffCheckResult } from '../../core/diplomacy';
import { eventBus } from '../../core/eventBus';
import { computePiercingHitDamage, getModuleDef, getPowerEfficiency, shipGridToWorld, shouldStopPiercing, worldToShipGrid } from '../../core/shipGrid';
import { computeWeaponShotHeat } from '../../core/shipSystems';
import { TILE_SIZE, type CombatFaction, type DamageCellResult, type SoundKind } from '../../core/types';
import { ASSET_KEYS } from '../ProceduralAssets';
import { ProjectilePool, type Projectile } from '../entities/Projectile';
import type { ShipEntity } from '../entities/ShipEntity';
import { computeTurretAimAngle } from '../input/inputHelpers';
import type { CombatEffects } from './CombatEffects';
import { RammingHelper } from './RammingHelper';

export interface CombatCallbacks {
  onDetachedModule: (x: number, y: number, moduleId: string, vx: number, vy: number) => void;
  onPirateDestroyed: (pirate: ShipEntity) => void;
  onPlayerDestroyed: () => void;
  onShipDamaged?: (target: ShipEntity, attackerFaction: CombatFaction, attackerFactionId?: string) => void;
  onConvoyShipDestroyed?: (ship: ShipEntity, attackerFaction?: CombatFaction, attackerFactionId?: string) => void;
  onWingmanDestroyed?: (ship: ShipEntity) => void;
}

export class CombatManager {
  private readonly scene: Phaser.Scene;
  private readonly pool: ProjectilePool;
  private readonly sparkEmitter: Phaser.GameObjects.Particles.ParticleEmitter;
  private readonly explosionEmitter: Phaser.GameObjects.Particles.ParticleEmitter;
  private readonly shieldSparkEmitter: Phaser.GameObjects.Particles.ParticleEmitter;
  private readonly cooldowns = new Map<string, number>();
  private readonly ramming = new RammingHelper();
  private effects?: CombatEffects;
  private lastIffWarnMs = -99999;

  constructor(scene: Phaser.Scene, effects?: CombatEffects) {
    this.scene = scene;
    this.effects = effects;
    this.pool = new ProjectilePool(scene, 200);

    this.sparkEmitter = scene.add.particles(0, 0, ASSET_KEYS.particleGlow, {
      lifespan: { min: 140, max: 260 }, speed: { min: 60, max: 180 },
      scale: { start: 0.55, end: 0.05 }, alpha: { start: 1, end: 0 },
      tint: [0xffffff, 0xfef08a, 0xf97316], blendMode: Phaser.BlendModes.ADD, emitting: false,
    }).setDepth(28);

    this.shieldSparkEmitter = scene.add.particles(0, 0, ASSET_KEYS.particleGlow, {
      lifespan: { min: 150, max: 280 }, speed: { min: 70, max: 190 },
      scale: { start: 0.6, end: 0.05 }, alpha: { start: 0.95, end: 0 },
      tint: [0xe0f2fe, 0x22d3ee, 0x06b6d4], blendMode: Phaser.BlendModes.ADD, emitting: false,
    }).setDepth(28);

    this.explosionEmitter = scene.add.particles(0, 0, ASSET_KEYS.particleGlow, {
      lifespan: { min: 240, max: 460 }, speed: { min: 45, max: 210 },
      scale: { start: 1.05, end: 0.08 }, alpha: { start: 1, end: 0 },
      tint: [0xffffff, 0xfdba74, 0xef4444, 0x38bdf8], blendMode: Phaser.BlendModes.ADD, emitting: false,
    }).setDepth(29);
  }

  private getFactionTint(faction: CombatFaction): number {
    return faction === 'player' ? 0x38bdf8 : faction === 'wingman' ? 0x22d3ee : faction === 'convoy' ? 0xfbbf24 : 0xf97316;
  }

  spawnDroneShot(
    x: number, y: number, rotation: number, vx: number, vy: number,
    damage: number, range: number, owner: CombatFaction, tint: number,
    ownerFactionId?: string, ownerShipId?: string,
  ): void {
    this.pool.spawn(x, y, rotation, vx, vy, damage, range, owner, tint, {
      textureKey: ASSET_KEYS.projectileScatter,
      ownerFactionId,
      ownerShipId,
      isDrone: true,
    });
  }

  fireShipWeapons(
    ship: ShipEntity,
    nowMs: number,
    aimTargetWorld?: { x: number; y: number } | null,
    options?: { autoTargets?: readonly ShipEntity[]; onlyAutoTurrets?: boolean },
  ): boolean {
    if (ship.isDestroyed() || ship.isOverheated()) return false;
    const stats = ship.getStats();
    if (stats.weaponCells.length === 0) return false;

    const efficiency = getPowerEfficiency(stats.powerBalance);
    const shipVel = ship.getVelocity();
    const baseTint = this.getFactionTint(ship.faction);
    let firedAny = false;

    for (const weapon of stats.weaponCells) {
      const def = getModuleDef(weapon.moduleId);
      if (!def) continue;
      const isAutoTurret = Boolean(def.stats.autoTrack);
      if (options?.onlyAutoTurrets && !isAutoTurret) continue;

      const damage = def.stats.damage ?? 15;
      const cooldownMs = Math.round((def.stats.fireRateMs ?? 350) / efficiency);
      const range = def.stats.range ?? 520;
      const projSpeed = def.stats.projectileSpeed ?? 700;
      const pelletCount = Math.max(1, def.stats.pelletCount ?? 1);
      const spreadRad = Phaser.Math.DegToRad(def.stats.spreadDeg ?? 0);
      const piercing = Boolean(def.stats.piercing);
      const maxSectorRad = (def.stats.turretArcDeg ?? 0) >= 360
        ? Math.PI
        : Phaser.Math.DegToRad((def.stats.turretArcDeg ?? 151.2) * 0.5);
      const textureKey = piercing
        ? ASSET_KEYS.projectileRailgun
        : pelletCount > 1
          ? ASSET_KEYS.projectileScatter
          : ASSET_KEYS.projectilePulse;
      const tint = piercing
        ? 0xa5b4fc
        : pelletCount > 1
          ? 0xfb7185
          : isAutoTurret && ship.faction === 'player'
            ? 0xfde047
            : baseTint;

      const key = `${ship.shipId}:${weapon.gx},${weapon.gy}`;
      if (nowMs < (this.cooldowns.get(key) ?? 0)) continue;

      const muzzle = shipGridToWorld(ship.x, ship.y, ship.rotation, weapon.gx, weapon.gy, TILE_SIZE);
      let resolvedTarget: { x: number; y: number } | null | undefined = aimTargetWorld;
      if (isAutoTurret && options?.autoTargets && options.autoTargets.length > 0) {
        const aimInRange =
          !options.onlyAutoTurrets &&
          aimTargetWorld &&
          Math.hypot(aimTargetWorld.x - muzzle.x, aimTargetWorld.y - muzzle.y) <= range;
        if (!aimInRange) {
          let bestDist = range;
          let nearest: ShipEntity | null = null;
          for (const cand of options.autoTargets) {
            if (cand.isDestroyed()) continue;
            const d = Math.hypot(cand.x - muzzle.x, cand.y - muzzle.y);
            if (d <= bestDist) {
              bestDist = d;
              nearest = cand;
            }
          }
          resolvedTarget = nearest;
        }
      }
      if (options?.onlyAutoTurrets && !resolvedTarget) continue;
      if (isAutoTurret && resolvedTarget && options?.autoTargets && Math.hypot(resolvedTarget.x - muzzle.x, resolvedTarget.y - muzzle.y) > range) {
        continue;
      }

      const targetAngle = resolvedTarget
        ? Math.atan2(resolvedTarget.y - muzzle.y, resolvedTarget.x - muzzle.x) + Math.PI / 2
        : undefined;
      const baseAngle = resolvedTarget
        ? computeTurretAimAngle(ship.rotation, targetAngle, maxSectorRad)
        : ship.rotation;
      const fwdX = Math.sin(baseAngle);
      const fwdY = -Math.cos(baseAngle);
      const spawnX = muzzle.x + fwdX * (TILE_SIZE * 0.6);
      const spawnY = muzzle.y + fwdY * (TILE_SIZE * 0.6);

      for (let i = 0; i < pelletCount; i++) {
        const t = pelletCount === 1 ? 0 : i / (pelletCount - 1) - 0.5;
        const jitter = pelletCount > 1 ? (Math.random() - 0.5) * 0.04 : 0;
        const angle = baseAngle + t * spreadRad + jitter;
        const dx = Math.sin(angle);
        const dy = -Math.cos(angle);
        this.pool.spawn(
          spawnX, spawnY, angle,
          shipVel.x * 0.35 + dx * projSpeed, shipVel.y * 0.35 + dy * projSpeed,
          damage, range, ship.faction, tint,
          {
            piercing,
            maxPierceCount: def.stats.maxPierceCount,
            pierceDecay: def.stats.pierceDecay,
            textureKey,
            ownerFactionId: ship.factionId,
            ownerShipId: ship.shipId,
          },
        );
      }

      this.cooldowns.set(key, nowMs + cooldownMs);
      firedAny = true;
      const heatGain = computeWeaponShotHeat(weapon.moduleId, stats.weaponCells.length);
      const heatRes = ship.addWeaponHeat(heatGain);
      if (heatRes.triggeredOverheat && ship.faction === 'player') {
        eventBus.emit('ui:toast', { message: '⚠ 武器过热锁定！暂停开火等待系统散热', level: 'warning' });
      }
      ship.triggerMuzzleFlash(weapon.gx, weapon.gy);
      if (ship.faction === 'player') {
        const sfx: SoundKind = piercing ? 'railgun' : pelletCount > 1 ? 'scatter' : 'pulse';
        eventBus.emit('sfx:play', { kind: sfx });
      }
      if (ship.isOverheated()) break;
    }
    return firedAny;
  }

  emitIffDeflectSpark(x: number, y: number): void {
    this.shieldSparkEmitter.emitParticleAt(x, y, 4);
  }

  emitSiegeHitSpark(x: number, y: number): void {
    this.sparkEmitter.emitParticleAt(x, y, 5);
  }

  maybeEmitIffWarning(nowMs: number): void {
    if (nowMs - this.lastIffWarnMs < 4000) return;
    this.lastIffWarnMs = nowMs;
    eventBus.emit('ui:toast', {
      message: 'IFF 安全锁已拦截对中立目标的误伤，如需攻击请前往外交面板手动宣战',
      level: 'info',
    });
  }

  update(
    dtSec: number,
    deltaMs: number,
    playerShip: ShipEntity,
    pirates: readonly ShipEntity[],
    callbacks: CombatCallbacks,
    convoyShips: readonly ShipEntity[] = [],
    wingmen: readonly ShipEntity[] = [],
    nowMs: number = this.scene.time.now,
    isHostilePairFn?: (a: ShipEntity, b: ShipEntity) => boolean,
    canPlayerHarmFn?: (target: ShipEntity) => IffCheckResult,
    isFactionHostileFn?: (facA: string, facB: string) => boolean,
  ): void {
    this.pool.update(dtSec, deltaMs);

    const resolveTargets = (
      proj: Projectile,
      targets: readonly ShipEntity[],
      checkIff = false,
      filterTarget?: (t: ShipEntity) => boolean,
    ): void => {
      for (const t of targets) {
        if (!proj.active || t.isDestroyed()) continue;
        if (filterTarget && !filterTarget(t)) continue;
        if (checkIff && (proj.owner === 'player' || proj.owner === 'wingman') && canPlayerHarmFn) {
          const iff = canPlayerHarmFn(t);
          if (!iff.canHarm) {
            if (Math.hypot(proj.x - t.x, proj.y - t.y) <= t.getBoundingRadius() + 8) {
              proj.deactivate();
              this.emitIffDeflectSpark(proj.x, proj.y);
              if (proj.owner === 'player' && iff.blockedByIff) this.maybeEmitIffWarning(nowMs);
              return;
            }
            continue;
          }
        }
        if (proj.piercing) {
          this.tryPierceShip(proj, t, callbacks);
        } else if (this.tryHitShip(proj.x, proj.y, proj.damage, t, proj.owner, callbacks, proj.ownerFactionId)) {
          proj.deactivate();
          return;
        }
      }
    };

    const isFacHostile = isFactionHostileFn ?? ((a: string, b: string) => isHostilePair(a, b));
    for (const proj of this.pool.getActive()) {
      if (proj.owner === 'player' || proj.owner === 'wingman') {
        resolveTargets(proj, pirates, false);
        if (proj.active) resolveTargets(proj, convoyShips, true);
      } else if (proj.owner === 'pirate') {
        if (!playerShip.isDestroyed()) resolveTargets(proj, [playerShip]);
        if (proj.active) resolveTargets(proj, wingmen);
        if (proj.active) resolveTargets(proj, convoyShips);
      } else {
        resolveTargets(proj, pirates);
        if (proj.active) {
          resolveTargets(
            proj,
            convoyShips,
            false,
            (t) => t.shipId !== proj.ownerShipId && t.factionId !== proj.ownerFactionId && isFacHostile(proj.ownerFactionId, t.factionId),
          );
        }
        if (proj.active && isFacHostile(proj.ownerFactionId, 'player')) {
          if (!playerShip.isDestroyed()) resolveTargets(proj, [playerShip]);
          if (proj.active) resolveTargets(proj, wingmen);
        }
      }
    }

    const defaultHostileCheck = (a: ShipEntity, b: ShipEntity): boolean =>
      isHostilePair(a.faction === 'pirate' ? 'pirate' : a.factionId, b.faction === 'pirate' ? 'pirate' : b.factionId);
    this.ramming.resolveCollisions(
      nowMs,
      playerShip,
      pirates,
      convoyShips,
      wingmen,
      isHostilePairFn ?? defaultHostileCheck,
      (target, gx, gy, damage, attacker, cx, cy) => {
        const result = target.applyHit(gx, gy, damage);
        if (result.hit) this.applyDamageOutcome(cx, cy, damage, target, attacker, result, callbacks);
      },
    );
  }

  private tryPierceShip(proj: Projectile, target: ShipEntity, callbacks: CombatCallbacks): void {
    const segLen = Math.hypot(proj.x - proj.prevX, proj.y - proj.prevY);
    const steps = Math.max(1, Math.ceil(segLen / (TILE_SIZE * 0.45)));
    for (let s = 0; s <= steps; s++) {
      if (!proj.active || target.isDestroyed()) return;
      const t = steps === 0 ? 1 : s / steps;
      const sx = proj.prevX + (proj.x - proj.prevX) * t;
      const sy = proj.prevY + (proj.y - proj.prevY) * t;
      if (Math.hypot(sx - target.x, sy - target.y) > target.getBoundingRadius() + 8) continue;

      const { gx, gy } = worldToShipGrid(target.x, target.y, target.rotation, sx, sy, TILE_SIZE);
      const cellKey = `${target.shipId}:${gx},${gy}`;
      if (proj.hitCells.has(cellKey)) continue;

      const shield = target.getShield();
      const hitCell = target.getCells().find((c) => c.gx === gx && c.gy === gy);
      if (!hitCell && !(shield.max > 0 && shield.current > 0)) continue;

      const step = computePiercingHitDamage(proj.damage, proj.pierceHits, proj.pierceDecay, hitCell?.moduleId);
      const result = target.applyHit(gx, gy, step.damage);
      if (!result.hit) continue;

      proj.hitCells.add(cellKey);
      proj.pierceHits += 1;
      this.applyDamageOutcome(sx, sy, step.damage, target, proj.owner, result, callbacks, proj.ownerFactionId);
      const shieldFullyAbsorbed = (result.shieldAbsorbed ?? 0) >= step.damage;
      if (step.blockedAfterHit && !shieldFullyAbsorbed) {
        this.effects?.spawnFloatingText(sx, sy - 10, '穿甲阻断', '#cbd5e1');
      }
      if (shouldStopPiercing(proj.pierceHits, proj.maxPierceCount, shieldFullyAbsorbed, step.blockedAfterHit)) {
        proj.deactivate();
        return;
      }
    }
  }

  private tryHitShip(
    projX: number, projY: number, damage: number, target: ShipEntity,
    attackerFaction: CombatFaction, callbacks: CombatCallbacks, attackerFactionId?: string,
  ): boolean {
    if (Math.hypot(projX - target.x, projY - target.y) > target.getBoundingRadius() + 8) return false;
    const { gx, gy } = worldToShipGrid(target.x, target.y, target.rotation, projX, projY, TILE_SIZE);
    const result = target.applyHit(gx, gy, damage);
    if (!result.hit) return false;
    this.applyDamageOutcome(projX, projY, damage, target, attackerFaction, result, callbacks, attackerFactionId);
    return true;
  }

  applyTurretBeamHit(target: ShipEntity, damage: number, callbacks: CombatCallbacks, attackerFactionId?: string): boolean {
    if (target.isDestroyed()) return false;
    const cells = target.getCells();
    if (cells.length === 0) return false;
    const outer = cells.find((c) => c.gx !== 0 || c.gy !== 0) ?? cells[0];
    const result = target.applyHit(outer.gx, outer.gy, damage);
    if (!result.hit) return false;
    this.applyDamageOutcome(target.x, target.y, damage, target, 'convoy', result, callbacks, attackerFactionId);
    return true;
  }

  private applyDamageOutcome(
    hitX: number, hitY: number, damage: number, target: ShipEntity,
    attackerFaction: CombatFaction, result: DamageCellResult, callbacks: CombatCallbacks, attackerFactionId?: string,
  ): void {
    callbacks.onShipDamaged?.(target, attackerFaction, attackerFactionId);
    const fullyAbsorbed = (result.shieldAbsorbed ?? 0) >= damage && !result.destroyedCell && !result.coreDestroyed;
    if (fullyAbsorbed) {
      const rippleScale = target.faction === 'wingman' || target.faction === 'convoy' ? 0.55 : 1;
      this.shieldSparkEmitter.emitParticleAt(hitX, hitY, target.faction === 'wingman' ? 4 : 7);
      this.effects?.spawnShieldRipple(target.x, target.y, hitX, hitY, target.getBoundingRadius() + 14, rippleScale);
      return;
    }

    this.sparkEmitter.emitParticleAt(hitX, hitY, 6);
    if (result.coreDestroyed) {
      this.explosionEmitter.emitParticleAt(target.x, target.y, 26);
      this.effects?.spawnDebrisExplosion(target.x, target.y, 'core', 0xf97316);
      eventBus.emit('sfx:play', { kind: 'core_explosion' });
      this.scene.cameras.main.shake(200, 0.01);
    } else if (result.destroyedCell) {
      const pos = shipGridToWorld(target.x, target.y, target.rotation, result.destroyedCell.gx, result.destroyedCell.gy, TILE_SIZE);
      this.explosionEmitter.emitParticleAt(pos.x, pos.y, result.detachedCells.length > 0 ? 22 : 14);
      this.effects?.spawnDebrisExplosion(pos.x, pos.y, 'module', 0xfacc15);
      eventBus.emit('sfx:play', { kind: 'module_break' });
      this.scene.cameras.main.shake(result.detachedCells.length > 0 ? 150 : 120, result.detachedCells.length > 0 ? 0.0065 : 0.005);
    } else {
      this.scene.cameras.main.shake(65, 0.0022);
    }

    if (result.reactorExplosions && result.reactorExplosions.length > 0) {
      for (const exp of result.reactorExplosions) {
        const rPos = shipGridToWorld(target.x, target.y, target.rotation, exp.gx, exp.gy, TILE_SIZE);
        this.explosionEmitter.emitParticleAt(rPos.x, rPos.y, 20);
        this.effects?.spawnDebrisExplosion(rPos.x, rPos.y, 'module', 0x22c55e);
        this.effects?.spawnFloatingText(rPos.x, rPos.y - 12, '反应堆殉爆!', '#4ade80');
      }
      this.scene.cameras.main.shake(180, 0.0085);
    }

    for (const detached of result.detachedCells) {
      const pos = shipGridToWorld(target.x, target.y, target.rotation, detached.gx, detached.gy, TILE_SIZE);
      const len = Math.max(1, Math.hypot(pos.x - target.x, pos.y - target.y));
      const speed = 45 + Math.random() * 55;
      callbacks.onDetachedModule(pos.x, pos.y, detached.moduleId, ((pos.x - target.x) / len) * speed, ((pos.y - target.y) / len) * speed);
    }

    if (result.coreDestroyed) {
      if (target.faction === 'pirate') callbacks.onPirateDestroyed(target);
      else if (target.faction === 'convoy') callbacks.onConvoyShipDestroyed?.(target, attackerFaction, attackerFactionId);
      else if (target.faction === 'wingman') callbacks.onWingmanDestroyed?.(target);
      else callbacks.onPlayerDestroyed();
    }
  }

  getActiveProjectiles(): readonly Projectile[] {
    return this.pool.getActive();
  }

  destroy(): void {
    this.pool.destroy();
    this.sparkEmitter.destroy();
    this.shieldSparkEmitter.destroy();
    this.explosionEmitter.destroy();
    this.cooldowns.clear();
    this.ramming.clear();
  }
}
