import Phaser from 'phaser';
import { getDiplomacyBadge } from '../../core/diplomacy';
import { eventBus } from '../../core/eventBus';
import {
  applyDamageToCell,
  calculateMaxShipSpeed,
  calculateShipBoundingRadius,
  calculateShipStats,
  calculateTurnRateFactor,
  getCellMaxHp,
  getModuleDef,
  getPowerEfficiency,
} from '../../core/shipGrid';
import { TILE_SIZE, type CombatFaction, type DamageCellResult, type DiplomacyStanding, type HullTier, type PlacedModule, type ShipStats } from '../../core/types';
import { ASSET_KEYS } from '../ProceduralAssets';
import { SHADOW_DIR_X, SHADOW_DIR_Y, type Quality25D, computeParallaxOffset } from '../visuals/Depth25D';
import { FACTION_PALETTES, resolveFactionPalette, type FactionPaletteId } from '../visuals/MetallicPalette';
import { computeCornerMask, getOrBakeModuleTexture } from '../visuals/ModuleTextureBaker';
import { ShipVfxHelper } from '../visuals/ShipVfxHelper';
import { ShipSystemsController, drawUnifiedChassis } from './ShipSystemsController';

function getOrBakeChassisSilhouette(
  scene: Phaser.Scene,
  cells: readonly PlacedModule[],
  tileSize: number,
): { key: string; centerX: number; centerY: number } {
  if (cells.length === 0) return { key: '', centerX: 0, centerY: 0 };
  let minGx = 0;
  let maxGx = 0;
  let minGy = 0;
  let maxGy = 0;
  for (const c of cells) {
    if (c.gx < minGx) minGx = c.gx;
    if (c.gx > maxGx) maxGx = c.gx;
    if (c.gy < minGy) minGy = c.gy;
    if (c.gy > maxGy) maxGy = c.gy;
  }
  const coords = cells
    .map((c) => `${c.gx},${c.gy}`)
    .sort()
    .join(';');
  const key = `ship_sil_${coords}`;
  const pad = 8;
  const w = (maxGx - minGx + 1) * tileSize + pad * 2;
  const h = (maxGy - minGy + 1) * tileSize + pad * 2;
  const ox = -minGx * tileSize + tileSize * 0.5 + pad;
  const oy = -minGy * tileSize + tileSize * 0.5 + pad;

  if (!scene.textures.exists(key)) {
    const tex = scene.textures.createCanvas(key, w, h);
    if (tex) {
      const ctx = tex.getContext();
      ctx.fillStyle = '#090e18';
      const half = tileSize * 0.5 + 2;
      for (const c of cells) {
        ctx.fillRect(ox + c.gx * tileSize - half, oy + c.gy * tileSize - half, half * 2, half * 2);
      }
      tex.refresh();
    }
  }
  return { key, centerX: w * 0.5 - ox, centerY: h * 0.5 - oy };
}

export interface ShipControlInput {
  thrustForward: boolean;
  thrustReverse: boolean;
  brake: boolean;
  turnLeft: boolean;
  turnRight: boolean;
  aimWorldX: number;
  aimWorldY: number;
  usePointerAim: boolean;
  cruiseThrottle?: number;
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
  hullTier?: HullTier;
}

const BASE_ACCEL_SCALE = 55;
let nextShipSeq = 1;

export class ShipEntity extends Phaser.GameObjects.Container {
  readonly shipId: string;
  readonly faction: CombatFaction;
  readonly factionId: string;
  private readonly paletteId: FactionPaletteId;
  private hullTier: HullTier;
  private cells: PlacedModule[] = [];
  private stats: ShipStats = calculateShipStats([]);
  private boundingRadius = TILE_SIZE * 0.75;
  private thrusterOffsets: Array<{ x: number; y: number }> = [];
  private thrusterPlumes: Phaser.GameObjects.Image[] = [];
  private damagedSparkOffsets: Array<{ x: number; y: number }> = [];
  private corePulseSprite: Phaser.GameObjects.Image | null = null;
  private weakpointGraphics: Phaser.GameObjects.Graphics | null = null;
  private weakpointCells: Array<{ gx: number; gy: number; kind: 'core' | 'reactor' }> = [];
  private showEnemyWeakpoints = false;
  private moduleSprites: Phaser.GameObjects.Image[] = [];
  private baseShadowLayer!: Phaser.GameObjects.Container;
  private deckLayer!: Phaser.GameObjects.Container;
  private topLayer!: Phaser.GameObjects.Container;
  private extrusionSlices: Phaser.GameObjects.Image[] = [];
  private silCenterX = 0;
  private silCenterY = 0;
  private readonly exhaustEmitter: Phaser.GameObjects.Particles.ParticleEmitter;
  private readonly sparkEmitter: Phaser.GameObjects.Particles.ParticleEmitter;
  private readonly bodyRef: Phaser.Physics.Arcade.Body;
  private readonly systems: ShipSystemsController;
  private readonly vfxHelper: ShipVfxHelper;
  private readonly labelText?: Phaser.GameObjects.Text;
  private readonly baseLabel?: string;
  private lastStandingKey = '';
  private currentLabelInvScale = 1;
  private exhaustAccumulator = 0;
  private rcsCooldownAcc = 0;
  private overheatSparkAcc = 0;
  private damageSparkAcc = 0;
  private pulseClock = Math.random() * Math.PI * 2;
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
    this.hullTier = options.hullTier ?? 1;
    this.showEnemyWeakpoints = this.faction === 'pirate';
    this.paletteId = resolveFactionPalette(this.faction, this.factionId);
    this.shipId = `${this.faction}_${nextShipSeq++}`;

    scene.add.existing(this);
    scene.physics.world.enable(this);

    this.bodyRef = this.body as Phaser.Physics.Arcade.Body;
    this.bodyRef.setAllowGravity(false);
    this.setDepth(this.faction === 'player' ? 20 : 19);

    const palette = FACTION_PALETTES[this.paletteId];
    this.exhaustEmitter = scene.add.particles(0, 0, ASSET_KEYS.particleGlow, {
      lifespan: { min: 130, max: 240 },
      speed: { min: 28, max: 78 },
      scale: { start: this.faction === 'wingman' ? 0.34 : 0.42, end: 0.04 },
      alpha: { start: this.faction === 'wingman' ? 0.42 : 0.72, end: 0 },
      tint: options.exhaustTint ?? palette.exhaustParticles,
      blendMode: Phaser.BlendModes.ADD,
      emitting: false,
    });
    this.exhaustEmitter.setDepth(15);

    this.sparkEmitter = scene.add.particles(0, 0, ASSET_KEYS.particleGlow, {
      lifespan: { min: 120, max: 230 },
      speed: { min: 40, max: 110 },
      scale: { start: 0.34, end: 0.04 },
      alpha: { start: 0.95, end: 0 },
      tint: [0xffffff, 0xfef08a, 0x38bdf8],
      blendMode: Phaser.BlendModes.ADD,
      emitting: false,
    });
    this.sparkEmitter.setDepth(22);

    this.systems = new ShipSystemsController(scene, this.stats);
    this.vfxHelper = new ShipVfxHelper(scene);
    this.baseLabel = options.label;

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

  setCells(nextCells: readonly PlacedModule[]): void {
    this.cells = nextCells.map((c) => ({ ...c }));
    this.stats = calculateShipStats(this.cells);
    this.systems?.syncStats(this.stats);
    this.boundingRadius = calculateShipBoundingRadius(this.cells, TILE_SIZE);
    this.bodyRef.setCircle(this.boundingRadius, -this.boundingRadius, -this.boundingRadius);

    this.removeAll(true);
    this.thrusterOffsets = [];
    this.thrusterPlumes = [];
    this.damagedSparkOffsets = [];
    this.moduleSprites = [];
    this.extrusionSlices = [];
    this.corePulseSprite = null;
    this.weakpointGraphics = null;
    this.weakpointCells = [];

    this.baseShadowLayer = this.scene.add.container(0, 0);
    this.deckLayer = this.scene.add.container(0, 0);
    this.topLayer = this.scene.add.container(0, 0);
    this.add([this.baseShadowLayer, this.deckLayer, this.topLayer]);

    const palette = FACTION_PALETTES[this.paletteId];
    const occupied = new Set(this.cells.map((c) => `${c.gx},${c.gy}`));

    // 第 0 层（z=0）：预烘焙底盘轮廓暗化错位切片，营造立体船身厚度
    const sil = getOrBakeChassisSilhouette(this.scene, this.cells, TILE_SIZE);
    this.silCenterX = sil.centerX;
    this.silCenterY = sil.centerY;
    if (sil.key && this.scene.textures.exists(sil.key)) {
      const sliceSteps = [6, 4, 2];
      sliceSteps.forEach((step, idx) => {
        const slice = this.scene.add
          .image(sil.centerX, sil.centerY, sil.key)
          .setTint(idx === 0 ? 0x020617 : 0x0f172a)
          .setAlpha(idx === 0 ? 0.58 : 0.86);
        slice.setData('step', step);
        this.baseShadowLayer.add(slice);
        this.extrusionSlices.push(slice);
      });
    }

    // 第 1 层（z=6）：统一深黑钢外甲轮廓 + 跨格连接槽底盘
    const chassis = this.scene.add.graphics();
    drawUnifiedChassis(chassis, this.cells, TILE_SIZE);
    this.deckLayer.add(chassis);

    // 推进尾焰层（位于喷口下方，ADD 叠加）
    for (const cell of this.cells) {
      const def = getModuleDef(cell.moduleId);
      if (def?.category !== 'thruster') continue;
      const localX = cell.gx * TILE_SIZE;
      const localY = cell.gy * TILE_SIZE + TILE_SIZE * 0.6;
      this.thrusterOffsets.push({ x: localX, y: localY });
      const plume = this.scene.add
        .image(localX, localY - 3, ASSET_KEYS.thrusterPlume)
        .setOrigin(0.5, 0)
        .setScale(0.45, 0.25)
        .setAlpha(0.18)
        .setTint(palette.exhaustHex)
        .setBlendMode(Phaser.BlendModes.ADD);
      this.deckLayer.add(plume);
      this.thrusterPlumes.push(plume);
    }

    // 第 2+3 层（z=6 甲板 / z=11 核心与炮塔顶层）
    for (const cell of this.cells) {
      const def = getModuleDef(cell.moduleId);
      if (!def) continue;

      const localX = cell.gx * TILE_SIZE;
      const localY = cell.gy * TILE_SIZE;
      const isElevated = def.category === 'core' || def.category === 'weapon';
      const targetLayer = isElevated ? this.topLayer : this.deckLayer;

      if (isElevated) {
        const contactShadow = this.scene.add
          .image(localX + 1.5, localY + 2, ASSET_KEYS.particleGlow)
          .setScale(0.56)
          .setAlpha(0.55)
          .setTint(0x020617);
        targetLayer.add(contactShadow);
      }

      const cornerMask = computeCornerMask(cell.gx, cell.gy, occupied);
      const texKey = getOrBakeModuleTexture(this.scene, this.paletteId, cell.moduleId, cornerMask);
      const sprite = this.scene.add.image(localX, localY, texKey).setScale(0.5);
      targetLayer.add(sprite);
      this.moduleSprites.push(sprite);

      if (def.category === 'core') {
        const coreGlow = this.scene.add
          .image(localX, localY + 2.5, ASSET_KEYS.particleGlow)
          .setScale(0.46)
          .setAlpha(0.55)
          .setTint(palette.ringColor)
          .setBlendMode(Phaser.BlendModes.ADD);
        targetLayer.add(coreGlow);
        this.corePulseSprite = coreGlow;
        this.weakpointCells.push({ gx: cell.gx, gy: cell.gy, kind: 'core' });
      } else if (def.category === 'reactor') {
        this.weakpointCells.push({ gx: cell.gx, gy: cell.gy, kind: 'reactor' });
      }

      const maxHp = getCellMaxHp(cell, this.hullTier);
      const hpRatio = Phaser.Math.Clamp(cell.hp / Math.max(1, maxHp), 0, 1);
      if (hpRatio < 0.72) {
        const crackKey = hpRatio < 0.42 ? ASSET_KEYS.damageCrackHeavy : ASSET_KEYS.damageCrackLight;
        targetLayer.add(this.scene.add.image(localX, localY, crackKey).setScale(0.5).setAlpha(0.9));
      }
      if (hpRatio < 0.45) {
        this.damagedSparkOffsets.push({ x: localX, y: localY });
      }
      if (hpRatio < 1) {
        const barW = TILE_SIZE - 4;
        const fillW = Math.max(1, barW * hpRatio);
        const barY = localY + TILE_SIZE * 0.42;
        targetLayer.add(this.scene.add.rectangle(localX, barY, barW, 2.2, 0x090d16, 0.9));
        targetLayer.add(this.scene.add.rectangle(
          localX - (barW - fillW) * 0.5, barY, fillW, 2.2, hpRatio > 0.5 ? 0xfacc15 : 0xef4444, 1,
        ));
      }
    }

    if (this.weakpointCells.length > 0 && this.faction !== 'player' && this.faction !== 'wingman') {
      this.weakpointGraphics = this.scene.add.graphics();
      this.topLayer.add(this.weakpointGraphics);
    }

    if (this.faction === 'player') {
      eventBus.emit('ship:updated', { shipCells: this.getCells(), stats: this.getStats() });
    }
    this.vfxHelper.resetTrails(this.thrusterOffsets.length);
  }

  update25DParallax(camCenterX: number, camCenterY: number, quality: Quality25D): void {
    if (this.destroyedFlag || !this.deckLayer || !this.topLayer) return;
    const cos = Math.cos(this.rotation);
    const sin = Math.sin(this.rotation);
    const toLocal = (wx: number, wy: number) => ({
      x: wx * cos + wy * sin,
      y: -wx * sin + wy * cos,
    });

    if (quality === 'off') {
      this.baseShadowLayer.setVisible(false);
      this.deckLayer.setPosition(0, 0);
      this.topLayer.setPosition(0, 0);
      return;
    }

    this.baseShadowLayer.setVisible(true);
    const maxSlices = quality === 'lite' ? 2 : 3;
    for (let i = 0; i < this.extrusionSlices.length; i++) {
      const slice = this.extrusionSlices[i];
      const show = i < maxSlices;
      slice.setVisible(show);
      if (show) {
        const step = (slice.getData('step') as number) ?? 2;
        const localShadow = toLocal(SHADOW_DIR_X * step, SHADOW_DIR_Y * step);
        slice.setPosition(this.silCenterX + localShadow.x, this.silCenterY + localShadow.y);
      }
    }

    const pDeck = computeParallaxOffset(this.x, this.y, camCenterX, camCenterY, 6, quality);
    const pTop = computeParallaxOffset(this.x, this.y, camCenterX, camCenterY, 11, quality);
    const lDeck = toLocal(pDeck.x, pDeck.y);
    const lTop = toLocal(pTop.x, pTop.y);
    this.deckLayer.setPosition(lDeck.x, lDeck.y);
    this.topLayer.setPosition(lTop.x, lTop.y);
  }

  triggerMuzzleFlash(gx: number, gy: number): void {
    if (this.destroyedFlag || !this.scene) return;
    const localX = gx * TILE_SIZE;
    const localY = gy * TILE_SIZE - TILE_SIZE * 0.65;
    const flash = this.scene.add
      .image(localX, localY, ASSET_KEYS.muzzleFlash)
      .setScale(0.58)
      .setBlendMode(Phaser.BlendModes.ADD);
    (this.topLayer ?? this).add(flash);
    this.scene.tweens.add({
      targets: flash,
      scaleX: 0.9,
      scaleY: 0.9,
      alpha: 0,
      duration: 60,
      ease: 'Quad.easeOut',
      onComplete: () => flash.destroy(),
    });
  }

  grantInvulnerability(seconds: number): void { this.systems.grantInvulnerability(seconds); }
  activateOverloadShield(bonusShield: number): void { this.systems.activateOverloadShield(bonusShield); }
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
      this.thrusterPlumes = [];
      this.corePulseSprite = null;
      this.weakpointGraphics = null;
      this.weakpointCells = [];
      this.bodyRef.enable = false;
      this.setVisible(false);
      this.labelText?.setVisible(false);
      this.vfxHelper.clear();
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
    this.hitFlashTimer = this.scene.time.delayedCall(70, () => {
      if (!this.scene || this.destroyedFlag) return;
      for (const sprite of this.moduleSprites) sprite.clearTint();
    });
  }

  updateFlight(dtSec: number, input: ShipControlInput, shieldRechargeScale = 1): void {
    if (this.destroyedFlag) return;

    this.pulseClock += dtSec;
    if (this.corePulseSprite) {
      const pulse = 0.45 + 0.25 * Math.sin(this.pulseClock * 3.8);
      this.corePulseSprite.setAlpha(pulse).setScale(0.4 + pulse * 0.14);
    }
    this.renderEnemyWeakpoints();

    const efficiency = getPowerEfficiency(this.stats.powerBalance);
    const coreCell = this.cells.find((c) => c.gx === 0 && c.gy === 0);
    const baseTurnRate = (coreCell ? getModuleDef(coreCell.moduleId)?.stats.turnRate : undefined) ?? 2.4;
    const massFactor =
      this.stats.turnRateFactor ??
      calculateTurnRateFactor(this.stats.totalMass, this.stats.momentOfInertia ?? Math.max(12, this.stats.totalMass));
    const turnSpeed = baseTurnRate * efficiency * massFactor;
    const prevRotation = this.rotation;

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
    const cruiseThrottle = input.cruiseThrottle ?? 0;
    let thrustLevel = 0;

    if (touchThrottle > 0 && accel > 0) {
      thrustLevel = Math.min(1, touchThrottle);
      if (input.usePointerAim) {
        this.bodyRef.velocity.x += (input.touchThrustX ?? 0) * accel * touchThrottle * dtSec;
        this.bodyRef.velocity.y += (input.touchThrustY ?? 0) * accel * touchThrottle * dtSec;
      } else {
        this.bodyRef.velocity.x += forwardX * accel * touchThrottle * dtSec;
        this.bodyRef.velocity.y += forwardY * accel * dtSec * touchThrottle;
      }
      this.emitThrusterParticles(dtSec, forwardX, forwardY);
    } else if (input.thrustForward && accel > 0) {
      thrustLevel = 1;
      this.bodyRef.velocity.x += forwardX * accel * dtSec;
      this.bodyRef.velocity.y += forwardY * accel * dtSec;
      this.emitThrusterParticles(dtSec, forwardX, forwardY);
    } else if (!input.thrustReverse && cruiseThrottle > 0 && accel > 0) {
      thrustLevel = Phaser.Math.Clamp(cruiseThrottle, 0.2, 1);
      this.bodyRef.velocity.x += forwardX * accel * thrustLevel * dtSec;
      this.bodyRef.velocity.y += forwardY * accel * thrustLevel * dtSec;
      this.emitThrusterParticles(dtSec, forwardX, forwardY);
    } else if (input.thrustReverse && accel > 0) {
      this.bodyRef.velocity.x -= forwardX * accel * 0.52 * dtSec;
      this.bodyRef.velocity.y -= forwardY * accel * 0.52 * dtSec;
      this.exhaustAccumulator = 0;
    }

    const curSpeed = this.bodyRef.velocity.length();
    const visualThrust = Math.max(
      thrustLevel,
      !input.thrustReverse && !input.brake && curSpeed > 35 ? Phaser.Math.Clamp((curSpeed - 35) / 160, 0, 0.45) : 0,
    );
    if (thrustLevel === 0 && visualThrust > 0.15) {
      this.emitThrusterParticles(dtSec * 0.55, forwardX, forwardY);
    }

    for (let i = 0; i < this.thrusterPlumes.length; i++) {
      const plume = this.thrusterPlumes[i];
      const flicker = 0.9 + 0.14 * Math.sin(this.pulseClock * 34 + i * 1.7);
      const targetSy = (visualThrust > 0 ? 0.42 + visualThrust * 0.56 : 0.16) * flicker;
      const targetSx = visualThrust > 0 ? 0.44 + visualThrust * 0.14 : 0.34;
      const targetAlpha = visualThrust > 0 ? 0.38 + visualThrust * 0.52 : 0.18;
      plume.setScale(targetSx, targetSy).setAlpha(targetAlpha);
    }

    if (this.damagedSparkOffsets.length > 0) {
      this.damageSparkAcc += dtSec;
      if (this.damageSparkAcc >= 0.28) {
        this.damageSparkAcc = 0;
        const off = this.damagedSparkOffsets[Math.floor(Math.random() * this.damagedSparkOffsets.length)];
        const cos = Math.cos(this.rotation);
        const sin = Math.sin(this.rotation);
        this.sparkEmitter.emitParticleAt(this.x + off.x * cos - off.y * sin, this.y + off.x * sin + off.y * cos, 2);
      }
    }

    this.bodyRef.velocity.scale(Math.exp(-(input.brake ? 5.5 : 0.65) * dtSec));

    const maxSpeed = this.stats.maxSpeed ?? calculateMaxShipSpeed(this.stats.totalMass);
    if (input.brake && this.bodyRef.velocity.lengthSq() < 4) {
      this.bodyRef.velocity.set(0, 0);
    } else if (this.bodyRef.velocity.length() > maxSpeed) {
      this.bodyRef.velocity.setLength(maxSpeed);
    }

    if (this.systems.isOverheated()) {
      this.overheatSparkAcc += dtSec;
      if (this.overheatSparkAcc >= 0.14) {
        this.overheatSparkAcc = 0;
        const ang = Math.random() * Math.PI * 2;
        const rad = Math.max(10, this.boundingRadius * 0.55);
        this.sparkEmitter.emitParticleAt(this.x + Math.cos(ang) * rad, this.y + Math.sin(ang) * rad, 2);
      }
    }

    const palette = FACTION_PALETTES[this.paletteId];
    const rotDelta = Math.abs(Phaser.Math.Angle.Wrap(this.rotation - prevRotation));
    const angularSpeed = dtSec > 1e-4 ? rotDelta / dtSec : 0;
    const curFinalSpeed = this.bodyRef.velocity.length();
    this.rcsCooldownAcc += dtSec;
    if ((angularSpeed > 1.6 || (input.brake && curFinalSpeed > 55)) && this.rcsCooldownAcc >= 0.065) {
      this.rcsCooldownAcc = 0;
      const sideSign = Math.random() > 0.5 ? 1 : -1;
      const rcsDist = Math.max(12, this.boundingRadius * 0.72);
      const sideAngle = this.rotation + sideSign * Math.PI * 0.5;
      this.sparkEmitter.emitParticleAt(this.x + Math.sin(sideAngle) * rcsDist, this.y - Math.cos(sideAngle) * rcsDist, 1);
    }

    this.vfxHelper.updateTrails(
      dtSec,
      this.x,
      this.y,
      this.rotation,
      this.thrusterOffsets,
      curFinalSpeed,
      visualThrust,
      palette.exhaustHex,
      this.faction === 'wingman' ? 0.5 : 1,
    );

    this.labelText?.setPosition(this.x, this.y - this.boundingRadius - 10 * this.currentLabelInvScale);
    this.systems.update(dtSec, this, shieldRechargeScale);
  }

  private emitThrusterParticles(dtSec: number, forwardX: number, forwardY: number): void {
    if (this.thrusterOffsets.length === 0) return;

    this.exhaustAccumulator += dtSec;
    const emitInterval = 0.026;
    if (this.exhaustAccumulator < emitInterval) return;

    const bursts = Math.min(2, Math.floor(this.exhaustAccumulator / emitInterval));
    this.exhaustAccumulator -= bursts * emitInterval;

    const cos = Math.cos(this.rotation);
    const sin = Math.sin(this.rotation);
    for (const offset of this.thrusterOffsets) {
      const worldX = this.x + offset.x * cos - offset.y * sin;
      const worldY = this.y + offset.x * sin + offset.y * cos;
      for (let i = 0; i < bursts; i++) {
        this.exhaustEmitter.emitParticleAt(worldX - forwardX * 5 + (Math.random() - 0.5) * 4, worldY - forwardY * 5 + (Math.random() - 0.5) * 4, 1);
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
  getHullTier(): HullTier { return this.hullTier; }
  setHullTier(tier: HullTier): void {
    if (this.hullTier !== tier) {
      this.hullTier = tier;
      if (!this.destroyedFlag && this.cells.length > 0) this.setCells(this.cells);
    }
  }
  getCoreHp(): { hp: number; maxHp: number } {
    const core = this.cells.find((c) => c.gx === 0 && c.gy === 0);
    return { hp: core?.hp ?? 0, maxHp: core ? getCellMaxHp(core, this.hullTier) : 100 };
  }
  getShield(): { current: number; max: number } { return this.systems.getShield(); }
  isOverheated(): boolean { return this.systems.isOverheated(); }
  addWeaponHeat(amount: number): { triggeredOverheat: boolean } { return this.systems.addWeaponHeat(amount); }
  getHeat(): { current: number; max: number; overheated: boolean } { return this.systems.getHeat(); }
  isDestroyed(): boolean { return this.destroyedFlag; }
  getSpeed(): number { return this.bodyRef.velocity.length(); }
  setVelocity(vx: number, vy: number): void {
    if (!this.destroyedFlag) this.bodyRef.velocity.set(vx, vy);
  }
  stopVelocity(): void { this.bodyRef.velocity.set(0, 0); }
  applyImpulse(dvx: number, dvy: number): void {
    if (!this.destroyedFlag) { this.bodyRef.velocity.x += dvx; this.bodyRef.velocity.y += dvy; }
  }

  syncStandingVisual(standing: DiplomacyStanding, cameraZoom: number, isPirate = false): void {
    if (this.destroyedFlag) return;
    const badge = getDiplomacyBadge(standing, isPirate);
    const invScale = Phaser.Math.Clamp(1 / Math.max(0.45, cameraZoom), 1, 1.85);
    this.currentLabelInvScale = invScale;

    if (this.labelText && this.baseLabel) {
      const nextKey = `${badge.symbol}:${badge.color}`;
      if (this.lastStandingKey !== nextKey) {
        this.lastStandingKey = nextKey;
        this.labelText.setText(`${badge.symbol} ${this.baseLabel}`);
        this.labelText.setColor(badge.color);
      }
      this.labelText.setScale(invScale);
      this.labelText.setPosition(this.x, this.y - this.boundingRadius - 10 * invScale);
    }
    this.showEnemyWeakpoints = isPirate || standing === 'war' || standing === 'hostile';
    this.vfxHelper.updateTacticalMarker(this.x, this.y, this.boundingRadius, badge, cameraZoom, this.faction === 'player');
  }

  private renderEnemyWeakpoints(): void {
    const g = this.weakpointGraphics;
    if (!g) return;
    g.clear();
    if (!this.showEnemyWeakpoints) return;

    const pulse = 0.5 + 0.5 * Math.sin(this.pulseClock * 5.2);
    for (const wp of this.weakpointCells) {
      const cx = wp.gx * TILE_SIZE;
      const cy = wp.gy * TILE_SIZE;
      const half = TILE_SIZE * 0.48 + (wp.kind === 'core' ? pulse * 1.4 : pulse * 0.8);
      const arm = wp.kind === 'core' ? 5.5 : 4;
      const color = wp.kind === 'core' ? 0xf43f5e : 0x4ade80;
      const alpha = wp.kind === 'core' ? 0.42 + pulse * 0.34 : 0.34 + pulse * 0.3;
      g.lineStyle(wp.kind === 'core' ? 1.8 : 1.3, color, alpha);
      for (const [sx, sy] of [[-1, -1], [1, -1], [1, 1], [-1, 1]] as const) {
        g.lineBetween(cx + sx * half, cy + sy * half, cx + sx * (half - arm), cy + sy * half);
        g.lineBetween(cx + sx * half, cy + sy * half, cx + sx * half, cy + sy * (half - arm));
      }
    }
  }

  override destroy(fromScene?: boolean): void {
    this.hitFlashTimer?.remove(false);
    this.systems.destroy();
    this.vfxHelper.destroy();
    this.exhaustEmitter.destroy();
    this.sparkEmitter.destroy();
    this.labelText?.destroy();
    super.destroy(fromScene);
  }
}
