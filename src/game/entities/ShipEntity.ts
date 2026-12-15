import Phaser from 'phaser';
import { getFactions } from '../../core/economy';
import { eventBus } from '../../core/eventBus';
import {
  applyDamageToCell,
  calculateShipBoundingRadius,
  calculateShipStats,
  getModuleDef,
  getPowerEfficiency,
} from '../../core/shipGrid';
import { TILE_SIZE, type CombatFaction, type DamageCellResult, type PlacedModule, type ShipStats } from '../../core/types';
import { ASSET_KEYS, getModuleTextureKey } from '../ProceduralAssets';
import { ShipSystemsController, drawFactionOutline } from './ShipSystemsController';

export interface ShipControlInput {
  thrustForward: boolean;
  thrustReverse: boolean;
  brake: boolean;
  turnLeft: boolean;
  turnRight: boolean;
  aimWorldX: number;
  aimWorldY: number;
  usePointerAim: boolean;
  touchThrustX?: number;
  touchThrustY?: number;
  touchThrottle?: number;
}

export interface ShipEntityOptions {
  faction?: CombatFaction;
  factionId?: string;
  label?: string;
  labelColor?: string;
  exhaustTint?: number[];
}

const MAX_SPEED = 480;
const BASE_ACCEL_SCALE = 55;
let nextShipSeq = 1;

export class ShipEntity extends Phaser.GameObjects.Container {
  readonly shipId: string;
  readonly faction: CombatFaction;
  readonly factionId: string;
  private cells: PlacedModule[] = [];
  private stats: ShipStats = calculateShipStats([]);
  private boundingRadius = TILE_SIZE * 0.75;
  private thrusterOffsets: Array<{ x: number; y: number }> = [];
  private moduleSprites: Phaser.GameObjects.Image[] = [];
  private readonly exhaustEmitter: Phaser.GameObjects.Particles.ParticleEmitter;
  private readonly bodyRef: Phaser.Physics.Arcade.Body;
  private readonly systems: ShipSystemsController;
  private readonly labelText?: Phaser.GameObjects.Text;
  private exhaustAccumulator = 0;
  private hitFlashTimer?: Phaser.Time.TimerEvent;
  private destroyedFlag = false;

  constructor(
    scene: Phaser.Scene,
    x: number,
    y: number,
    initialCells: readonly PlacedModule[],
    options: ShipEntityOptions = {},
  ) {
    super(scene, x, y);
    this.faction = options.faction ?? 'player';
    this.factionId = options.factionId ?? this.faction;
    this.shipId = `${this.faction}_${nextShipSeq++}`;

    scene.add.existing(this);
    scene.physics.world.enable(this);

    this.bodyRef = this.body as Phaser.Physics.Arcade.Body;
    this.bodyRef.setAllowGravity(false);
    this.setDepth(this.faction === 'player' ? 20 : 19);

    const defaultExhaustTint =
      this.faction === 'player'
        ? [0xfff7ed, 0xfdba74, 0xf97316, 0xef4444]
        : this.faction === 'wingman'
          ? [0xe0f2fe, 0x7dd3fc, 0x38bdf8, 0x0284c7]
          : this.faction === 'convoy'
            ? [0xfef9c3, 0xfde047, 0xf59e0b, 0xb45309]
            : [0xfef2f2, 0xfca5a5, 0xef4444, 0x991b1b];

    this.exhaustEmitter = scene.add.particles(0, 0, ASSET_KEYS.particleGlow, {
      lifespan: { min: 150, max: 280 },
      speed: { min: 30, max: 85 },
      scale: { start: 0.65, end: 0.05 },
      alpha: { start: 0.9, end: 0 },
      tint: options.exhaustTint ?? defaultExhaustTint,
      blendMode: Phaser.BlendModes.ADD,
      emitting: false,
    });
    this.exhaustEmitter.setDepth(15);
    this.systems = new ShipSystemsController(scene, this.stats);

    if (options.label) {
      this.labelText = scene.add
        .text(x, y - 42, options.label, {
          fontFamily: 'system-ui, -apple-system, sans-serif', fontSize: '11px',
          color: options.labelColor ?? (this.faction === 'wingman' ? '#67e8f9' : this.faction === 'convoy' ? '#fde68a' : '#fca5a5'),
          stroke: '#020617', strokeThickness: 3, resolution: 2,
        })
        .setOrigin(0.5, 1)
        .setDepth(22);
    }

    this.setCells(initialCells);
  }

  private getFactionOutlineColor(): number {
    if (this.faction === 'player') return 0x38bdf8;
    if (this.faction === 'wingman') return 0x34d399;
    if (this.faction === 'pirate') return 0xef4444;
    const fac = getFactions().find((f) => f.id === this.factionId);
    return fac ? Number.parseInt(fac.color.replace('#', ''), 16) : 0xfbbf24;
  }

  setCells(nextCells: readonly PlacedModule[]): void {
    this.cells = nextCells.map((c) => ({ ...c }));
    this.stats = calculateShipStats(this.cells);
    this.systems?.syncStats(this.stats);
    this.boundingRadius = calculateShipBoundingRadius(this.cells, TILE_SIZE);
    this.bodyRef.setCircle(this.boundingRadius, -this.boundingRadius, -this.boundingRadius);

    this.removeAll(true);
    this.thrusterOffsets = [];
    this.moduleSprites = [];

    for (const cell of this.cells) {
      const def = getModuleDef(cell.moduleId);
      if (!def) continue;

      const localX = cell.gx * TILE_SIZE;
      const localY = cell.gy * TILE_SIZE;
      const sprite = this.scene.add.image(localX, localY, getModuleTextureKey(cell.moduleId));

      const hpRatio = Phaser.Math.Clamp(cell.hp / Math.max(1, def.maxHp), 0, 1);
      if (hpRatio < 1) {
        const tint = Phaser.Display.Color.Interpolate.RGBWithRGB(
          255, 255, 255, 239, 68, 68, 100, Math.round((1 - hpRatio) * 85),
        );
        sprite.setTint(Phaser.Display.Color.GetColor(tint.r, tint.g, tint.b));
      }
      this.add(sprite);
      this.moduleSprites.push(sprite);

      if (hpRatio < 1) {
        const barW = TILE_SIZE - 4;
        const fillW = Math.max(1, barW * hpRatio);
        const barY = localY + TILE_SIZE * 0.42;
        this.add(this.scene.add.rectangle(localX, barY, barW, 2.5, 0x090d16, 0.9));
        this.add(this.scene.add.rectangle(
          localX - (barW - fillW) * 0.5, barY, fillW, 2.5, hpRatio > 0.5 ? 0xfacc15 : 0xef4444, 1,
        ));
      }

      if (def.category === 'thruster') {
        this.thrusterOffsets.push({ x: localX, y: localY + TILE_SIZE * 0.56 });
      }
    }

    const outline = this.scene.add.graphics();
    drawFactionOutline(outline, this.cells, this.getFactionOutlineColor(), TILE_SIZE);
    this.add(outline);

    if (this.faction === 'player') {
      eventBus.emit('ship:updated', { shipCells: this.getCells(), stats: this.getStats() });
    }
  }

  grantInvulnerability(seconds: number): void { this.systems.grantInvulnerability(seconds); }
  applyRepairedCells(nextCells: readonly PlacedModule[]): void {
    if (!this.destroyedFlag) this.setCells(nextCells);
  }

  applyHit(gx: number, gy: number, damage: number): DamageCellResult {
    if (this.destroyedFlag || this.systems.isInvulnerable()) {
      return { hit: false, destroyedCell: null, detachedCells: [], remainingCells: this.getCells(), coreDestroyed: false };
    }

    const shieldRes = this.systems.absorbDamage(damage);
    if (shieldRes.overflow <= 0) {
      return { hit: true, destroyedCell: null, detachedCells: [], remainingCells: this.getCells(), coreDestroyed: false, shieldAbsorbed: shieldRes.absorbed };
    }

    const result = applyDamageToCell(this.cells, gx, gy, shieldRes.overflow);
    if (!result.hit) return result;

    if (result.coreDestroyed) {
      this.destroyedFlag = true;
      this.cells = [];
      this.removeAll(true);
      this.moduleSprites = [];
      this.bodyRef.enable = false;
      this.setVisible(false);
      this.labelText?.setVisible(false);
    } else {
      this.setCells(result.remainingCells);
      this.triggerHitFlash();
    }
    if (this.faction === 'player') eventBus.emit('ship:damaged', { gx, gy, damage, coreDestroyed: result.coreDestroyed });
    return shieldRes.absorbed > 0 ? { ...result, shieldAbsorbed: shieldRes.absorbed } : result;
  }

  private triggerHitFlash(): void {
    this.hitFlashTimer?.remove(false);
    for (const sprite of this.moduleSprites) {
      sprite.setTintFill(0xffffff);
    }
    this.hitFlashTimer = this.scene.time.delayedCall(75, () => {
      if (!this.scene || this.destroyedFlag) return;
      this.setCells(this.cells);
    });
  }

  updateFlight(dtSec: number, input: ShipControlInput): void {
    if (this.destroyedFlag) return;

    const efficiency = getPowerEfficiency(this.stats.powerBalance);
    const coreCell = this.cells.find((c) => c.gx === 0 && c.gy === 0);
    const baseTurnRate = (coreCell ? getModuleDef(coreCell.moduleId)?.stats.turnRate : undefined) ?? 2.4;
    const massFactor = Phaser.Math.Clamp(24 / Math.max(12, this.stats.totalMass), 0.45, 1.25);
    const turnSpeed = baseTurnRate * efficiency * massFactor;

    if (input.turnLeft !== input.turnRight) {
      const dir = input.turnLeft ? -1 : 1;
      this.rotation = Phaser.Math.Angle.Wrap(this.rotation + dir * turnSpeed * dtSec);
    } else if (input.usePointerAim) {
      const targetAngle = Math.atan2(input.aimWorldY - this.y, input.aimWorldX - this.x) + Math.PI / 2;
      const diff = Phaser.Math.Angle.Wrap(targetAngle - this.rotation);
      const maxStep = turnSpeed * dtSec * 1.45;
      this.rotation = Phaser.Math.Angle.Wrap(this.rotation + Phaser.Math.Clamp(diff, -maxStep, maxStep));
    } else if ((input.touchThrottle ?? 0) > 0 && (input.touchThrustX !== undefined || input.touchThrustY !== undefined)) {
      const targetAngle = Math.atan2(input.touchThrustY ?? 0, input.touchThrustX ?? 0) + Math.PI / 2;
      const diff = Phaser.Math.Angle.Wrap(targetAngle - this.rotation);
      const maxStep = turnSpeed * dtSec * 1.45;
      this.rotation = Phaser.Math.Angle.Wrap(this.rotation + Phaser.Math.Clamp(diff, -maxStep, maxStep));
    }

    const forwardX = Math.sin(this.rotation);
    const forwardY = -Math.cos(this.rotation);
    const accel = (this.stats.totalThrust / Math.max(1, this.stats.totalMass)) * efficiency * BASE_ACCEL_SCALE;
    const touchThrottle = input.touchThrottle ?? 0;

    if (touchThrottle > 0 && accel > 0) {
      if (input.usePointerAim) {
        this.bodyRef.velocity.x += (input.touchThrustX ?? 0) * accel * touchThrottle * dtSec;
        this.bodyRef.velocity.y += (input.touchThrustY ?? 0) * accel * touchThrottle * dtSec;
      } else {
        this.bodyRef.velocity.x += forwardX * accel * touchThrottle * dtSec;
        this.bodyRef.velocity.y += forwardY * accel * touchThrottle * dtSec;
      }
      this.emitThrusterParticles(dtSec, forwardX, forwardY);
    } else if (input.thrustForward && accel > 0) {
      this.bodyRef.velocity.x += forwardX * accel * dtSec;
      this.bodyRef.velocity.y += forwardY * accel * dtSec;
      this.emitThrusterParticles(dtSec, forwardX, forwardY);
    } else if (input.thrustReverse && accel > 0) {
      this.bodyRef.velocity.x -= forwardX * accel * 0.52 * dtSec;
      this.bodyRef.velocity.y -= forwardY * accel * 0.52 * dtSec;
      this.exhaustAccumulator = 0;
    } else {
      this.exhaustAccumulator = 0;
    }

    this.bodyRef.velocity.scale(Math.exp(-(input.brake ? 5.5 : 0.65) * dtSec));

    if (input.brake && this.bodyRef.velocity.lengthSq() < 4) {
      this.bodyRef.velocity.set(0, 0);
    } else if (this.bodyRef.velocity.length() > MAX_SPEED) {
      this.bodyRef.velocity.setLength(MAX_SPEED);
    }

    this.labelText?.setPosition(this.x, this.y - this.boundingRadius - 10);
    this.systems.update(dtSec, this);
  }

  private emitThrusterParticles(dtSec: number, forwardX: number, forwardY: number): void {
    if (this.thrusterOffsets.length === 0) return;

    this.exhaustAccumulator += dtSec;
    const emitInterval = 0.022;
    if (this.exhaustAccumulator < emitInterval) return;

    const bursts = Math.min(3, Math.floor(this.exhaustAccumulator / emitInterval));
    this.exhaustAccumulator -= bursts * emitInterval;

    const cos = Math.cos(this.rotation);
    const sin = Math.sin(this.rotation);
    for (const offset of this.thrusterOffsets) {
      const worldX = this.x + offset.x * cos - offset.y * sin;
      const worldY = this.y + offset.x * sin + offset.y * cos;
      for (let i = 0; i < bursts; i++) {
        this.exhaustEmitter.emitParticleAt(worldX - forwardX * 4 + (Math.random() - 0.5) * 4, worldY - forwardY * 4 + (Math.random() - 0.5) * 4, 1);
      }
    }
  }

  getCells(): PlacedModule[] {
    return this.cells.map((c) => ({ ...c }));
  }

  getStats(): ShipStats {
    return { ...this.stats, weaponCells: this.stats.weaponCells.map((w) => ({ ...w })) };
  }

  getBoundingRadius(): number { return this.boundingRadius; }
  getVelocity(): { x: number; y: number } { return { x: this.bodyRef.velocity.x, y: this.bodyRef.velocity.y }; }
  getCoreHp(): { hp: number; maxHp: number } {
    const core = this.cells.find((c) => c.gx === 0 && c.gy === 0);
    const def = core ? getModuleDef(core.moduleId) : undefined;
    return { hp: core?.hp ?? 0, maxHp: def?.maxHp ?? 100 };
  }
  getShield(): { current: number; max: number } { return this.systems.getShield(); }
  isDestroyed(): boolean { return this.destroyedFlag; }
  getSpeed(): number { return this.bodyRef.velocity.length(); }
  stopVelocity(): void { this.bodyRef.velocity.set(0, 0); }
  applyImpulse(dvx: number, dvy: number): void {
    if (!this.destroyedFlag) { this.bodyRef.velocity.x += dvx; this.bodyRef.velocity.y += dvy; }
  }

  override destroy(fromScene?: boolean): void {
    this.hitFlashTimer?.remove(false);
    this.systems.destroy();
    this.exhaustEmitter.destroy();
    this.labelText?.destroy();
    super.destroy(fromScene);
  }
}
