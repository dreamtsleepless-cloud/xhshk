import Phaser from 'phaser';
import { eventBus } from '../../core/eventBus';
import { BOSS_ZONE, evaluateBossPhaseTrigger, recordMissionKill, tickActiveMissions } from '../../core/missions';
import { createShipFromBlueprint, getModuleDef } from '../../core/shipGrid';
import type { BossHudStatus, PlacedModule, PlayerState } from '../../core/types';
import { ASSET_KEYS } from '../ProceduralAssets';
import { ShipEntity } from '../entities/ShipEntity';
import type { CombatEffects } from './CombatEffects';
import type { CombatManager } from './CombatManager';
import type { SalvageManager } from './SalvageManager';

const BOSS_HYDRATE_RADIUS = 1850;
const BOSS_DEHYDRATE_RADIUS = 2400;
const MISSION_SPAWN_RADIUS = 1450;
const WARZONE_ENGAGE_RADIUS = 980;
const BOSS_LOOT_MODULES = [
  'weapon_railgun',
  'shield_array',
  'hull_composite',
  'reactor_fusion',
  'gyro_stabilizer',
  'weapon_pd_turret',
  'heat_sink',
  'thruster_vector',
] as const;

export class EncounterDirector {
  private readonly scene: Phaser.Scene;
  private readonly zoneGraphics: Phaser.GameObjects.Graphics;
  private readonly bossLabel: Phaser.GameObjects.Text;
  private readonly bossBoomEmitter: Phaser.GameObjects.Particles.ParticleEmitter;
  private readonly bountyShips = new Map<string, ShipEntity>();
  private readonly warzoneShips = new Map<string, ShipEntity[]>();
  private readonly shipToMissionId = new Map<string, string>();
  private readonly effects?: CombatEffects;
  private readonly bossTriggeredPhases = new Set<number>();
  private bossEscorts: ShipEntity[] = [];
  private readonly bossInitialCellsCount: number;
  private bossEntity: ShipEntity | null = null;
  private bossCells: PlacedModule[] | null = null;
  private bossPatrolAngle = 0;
  private missionTickAccSec = 0;

  constructor(scene: Phaser.Scene, effects?: CombatEffects) {
    this.scene = scene;
    this.effects = effects;
    this.bossInitialCellsCount = createShipFromBlueprint(BOSS_ZONE.bossBlueprintId).length;
    this.zoneGraphics = scene.add.graphics().setDepth(8);
    this.bossLabel = scene.add
      .text(BOSS_ZONE.x, BOSS_ZONE.y - BOSS_ZONE.radius - 16, `☠ ${BOSS_ZONE.name} · 终局禁区 ☠`, {
        fontFamily: 'system-ui, -apple-system, sans-serif', fontSize: '13px', fontStyle: 'bold',
        color: '#f87171', stroke: '#020617', strokeThickness: 3, resolution: 2,
      })
      .setOrigin(0.5, 1)
      .setDepth(9);

    this.bossBoomEmitter = scene.add.particles(0, 0, ASSET_KEYS.particleGlow, {
      lifespan: { min: 320, max: 680 }, speed: { min: 55, max: 280 },
      scale: { start: 1.5, end: 0.08 }, alpha: { start: 1, end: 0 },
      tint: [0xffffff, 0xfef08a, 0xf97316, 0xef4444, 0xc084fc], blendMode: Phaser.BlendModes.ADD, emitting: false,
    }).setDepth(30);
  }

  update(dtSec: number, nowMs: number, simTimeSec: number, playerShip: ShipEntity, playerState: PlayerState, combat: CombatManager): void {
    this.missionTickAccSec += dtSec;
    if (this.missionTickAccSec >= 1) {
      this.missionTickAccSec = 0;
      const tick = tickActiveMissions(playerState, simTimeSec);
      playerState.activeMissions = tick.playerState.activeMissions;
      for (const exp of tick.expired) eventBus.emit('ui:toast', { message: `加急悬赏已超时：${exp.title}`, level: 'warning' });
    }
    this.updateBossLifecycle(dtSec, nowMs, playerShip, playerState, combat);
    this.updateBountyAndWarzone(dtSec, nowMs, playerShip, playerState, combat);
    this.renderZoneMarkers(nowMs, playerShip, playerState);
  }

  private renderZoneMarkers(nowMs: number, playerShip: ShipEntity, playerState: PlayerState): void {
    this.zoneGraphics.clear();
    const defeated = Boolean(playerState.bossDefeated);
    const pulse = 0.45 + 0.25 * Math.sin(nowMs * 0.003);

    if (Math.hypot(playerShip.x - BOSS_ZONE.x, playerShip.y - BOSS_ZONE.y) < 3200) {
      this.zoneGraphics.lineStyle(2, defeated ? 0x22c55e : 0xef4444, defeated ? 0.35 : pulse);
      this.zoneGraphics.strokeCircle(BOSS_ZONE.x, BOSS_ZONE.y, BOSS_ZONE.radius);
      this.zoneGraphics.lineStyle(1, defeated ? 0x4ade80 : 0xf43f5e, 0.28);
      this.zoneGraphics.strokeCircle(BOSS_ZONE.x, BOSS_ZONE.y, BOSS_ZONE.radius - 26);
      this.bossLabel.setVisible(true);
      this.bossLabel.setText(defeated ? `★ ${BOSS_ZONE.name} · 已肃清 ★` : `☠ ${BOSS_ZONE.name} · 终局禁区 ☠`);
      this.bossLabel.setColor(defeated ? '#4ade80' : '#f87171');
    } else {
      this.bossLabel.setVisible(false);
    }

    for (const m of playerState.activeMissions ?? []) {
      if (m.status !== 'active' || m.kind === 'urgent_delivery') continue;
      if (Math.hypot(playerShip.x - m.targetX, playerShip.y - m.targetY) > 1600) continue;
      const color = m.kind === 'bounty_hunt' ? 0xf59e0b : 0xf43f5e;
      this.zoneGraphics.lineStyle(1.6, color, 0.55);
      this.zoneGraphics.strokeCircle(m.targetX, m.targetY, m.kind === 'warzone_clear' ? (m.zoneRadius ?? 680) : 130);
    }
  }

  private updateBossLifecycle(dtSec: number, nowMs: number, playerShip: ShipEntity, playerState: PlayerState, combat: CombatManager): void {
    if (playerState.bossDefeated) {
      if (this.bossEntity) { this.bossEntity.destroy(); this.bossEntity = null; }
      return;
    }
    const distToZone = Math.hypot(playerShip.x - BOSS_ZONE.x, playerShip.y - BOSS_ZONE.y);
    if (!this.bossEntity && distToZone <= BOSS_HYDRATE_RADIUS) {
      if (!this.bossCells) this.bossCells = createShipFromBlueprint(BOSS_ZONE.bossBlueprintId);
      if (this.bossCells.length > 0) {
        this.bossEntity = new ShipEntity(this.scene, BOSS_ZONE.x, BOSS_ZONE.y, this.bossCells, {
          faction: 'pirate', label: `[BOSS] ${BOSS_ZONE.bossName}`, labelColor: '#fb7185',
        });
        eventBus.emit('ui:toast', { message: `警告！已进入【${BOSS_ZONE.name}】，探测到巨型母舰！`, level: 'danger' });
      }
    } else if (this.bossEntity && distToZone > BOSS_DEHYDRATE_RADIUS) {
      this.bossCells = this.bossEntity.getCells();
      this.bossEntity.destroy();
      this.bossEntity = null;
    }
    if (!this.bossEntity || this.bossEntity.isDestroyed()) return;
    this.bossCells = this.bossEntity.getCells();
    this.bossEscorts = this.bossEscorts.filter((e) => !e.isDestroyed());
    for (const escort of this.bossEscorts) {
      this.steerHostileShip(escort, this.bossEntity.x, this.bossEntity.y, dtSec, nowMs, playerShip, combat, 980, 190, 340, false);
    }

    const coreHp = this.bossEntity.getCoreHp();
    const phaseRes = evaluateBossPhaseTrigger(
      coreHp.hp,
      coreHp.maxHp,
      this.bossCells.length,
      this.bossInitialCellsCount,
      this.bossTriggeredPhases,
    );
    if (phaseRes.triggered) {
      this.bossTriggeredPhases.add(phaseRes.phaseIndex);
      this.bossEntity.activateOverloadShield(phaseRes.overloadShield);
      phaseRes.escortBlueprints.forEach((bpId, idx) => {
        const ang = (idx === 0 ? -0.65 : 0.65) + this.bossEntity!.rotation;
        const ex = this.bossEntity!.x + Math.cos(ang) * 190;
        const ey = this.bossEntity!.y + Math.sin(ang) * 190;
        const escort = new ShipEntity(this.scene, ex, ey, createShipFromBlueprint(bpId), {
          faction: 'pirate',
          label: '巨鲸护卫舰',
          labelColor: '#fda4af',
        });
        this.bossEscorts.push(escort);
      });
      this.effects?.spawnShockwave(this.bossEntity.x, this.bossEntity.y, 190, 0xf43f5e, 460);
      this.effects?.spawnFloatingText(this.bossEntity.x, this.bossEntity.y - 54, '⚠ 过载护盾 · 护卫出击!', '#fb7185');
      this.scene.cameras.main.shake(260, 0.012);
      eventBus.emit('ui:toast', { message: phaseRes.alertMessage, level: 'danger' });
      eventBus.emit('world:news', {
        id: `boss_phase_${phaseRes.phaseIndex}_${Date.now()}`,
        stationId: BOSS_ZONE.id,
        stationName: BOSS_ZONE.name,
        title: '深空警报',
        headline: phaseRes.alertMessage,
        direction: 'surge',
      });
    }

    this.steerHostileShip(this.bossEntity, BOSS_ZONE.x, BOSS_ZONE.y, dtSec, nowMs, playerShip, combat, 950, 340, 520, true);
  }

  private updateBountyAndWarzone(dtSec: number, nowMs: number, playerShip: ShipEntity, playerState: PlayerState, combat: CombatManager): void {
    const active = playerState.activeMissions ?? [];
    const activeBountyIds = new Set(active.filter((m) => m.kind === 'bounty_hunt' && m.status === 'active').map((m) => m.id));
    const activeWarzoneIds = new Set(active.filter((m) => m.kind === 'warzone_clear' && m.status === 'active').map((m) => m.id));

    for (const [id, ship] of [...this.bountyShips.entries()]) {
      if (!activeBountyIds.has(id) || ship.isDestroyed()) {
        this.shipToMissionId.delete(ship.shipId); ship.destroy(); this.bountyShips.delete(id);
      }
    }
    for (const [id, list] of [...this.warzoneShips.entries()]) {
      if (!activeWarzoneIds.has(id)) {
        for (const s of list) { this.shipToMissionId.delete(s.shipId); s.destroy(); }
        this.warzoneShips.delete(id);
      } else {
        this.warzoneShips.set(id, list.filter((s) => !s.isDestroyed()));
      }
    }

    for (const m of active) {
      if (m.status !== 'active') continue;
      const distPlayer = Math.hypot(playerShip.x - m.targetX, playerShip.y - m.targetY);
      if (m.kind === 'bounty_hunt') {
        if (!this.bountyShips.has(m.id) && distPlayer <= MISSION_SPAWN_RADIUS) {
          const ship = new ShipEntity(this.scene, m.targetX, m.targetY, createShipFromBlueprint(m.targetBlueprintId ?? 'pirate_frigate'), {
            faction: 'pirate', label: `通缉: ${m.targetName ?? '精英海盗'}`, labelColor: '#fbbf24',
          });
          this.bountyShips.set(m.id, ship);
          this.shipToMissionId.set(ship.shipId, m.id);
        }
        const target = this.bountyShips.get(m.id);
        if (target && !target.isDestroyed()) this.steerHostileShip(target, m.targetX, m.targetY, dtSec, nowMs, playerShip, combat, 820, 210, 350, false);
      } else if (m.kind === 'warzone_clear') {
        const list = this.warzoneShips.get(m.id) ?? [];
        const remainingNeed = Math.max(0, m.goal - m.progress);
        if (distPlayer <= WARZONE_ENGAGE_RADIUS && list.length < Math.min(3, remainingNeed)) {
          const angle = Math.random() * Math.PI * 2, r = 220 + Math.random() * 220;
          const ship = new ShipEntity(this.scene, m.targetX + Math.cos(angle) * r, m.targetY + Math.sin(angle) * r, createShipFromBlueprint(Math.random() > 0.45 ? 'pirate_raider' : 'pirate_rammer'), {
            faction: 'pirate', label: '战区敌舰', labelColor: '#fca5a5',
          });
          list.push(ship);
          this.warzoneShips.set(m.id, list);
          this.shipToMissionId.set(ship.shipId, m.id);
        }
        for (const s of list) if (!s.isDestroyed()) this.steerHostileShip(s, m.targetX, m.targetY, dtSec, nowMs, playerShip, combat, 860, 200, 340, false);
      }
    }
  }

  private steerHostileShip(
    ship: ShipEntity, anchorX: number, anchorY: number, dtSec: number, nowMs: number,
    playerShip: ShipEntity, combat: CombatManager, detectRange: number, idealMin: number, idealMax: number, isBoss: boolean,
  ): void {
    const dist = Math.hypot(playerShip.x - ship.x, playerShip.y - ship.y);
    if (!playerShip.isDestroyed() && dist <= detectRange) {
      const stats = ship.getStats();
      const maxRange = stats.weaponCells.reduce((m, c) => Math.max(m, getModuleDef(c.moduleId)?.stats.range ?? 480), 480);
      const isRammer = !isBoss && stats.ramProwCount > 0;
      const minD = isRammer ? 0 : idealMin;
      const maxD = isRammer ? 45 : idealMax;
      const fireRange = Math.max(460, Math.min(860, maxRange * 0.88));
      const diff = Math.abs(Phaser.Math.Angle.Wrap(Math.atan2(playerShip.y - ship.y, playerShip.x - ship.x) + Math.PI / 2 - ship.rotation));

      ship.updateFlight(dtSec, {
        thrustForward: dist > maxD, thrustReverse: dist < minD,
        brake: !isRammer && dist >= minD && dist <= maxD && ship.getSpeed() > 100,
        turnLeft: false, turnRight: false, aimWorldX: playerShip.x, aimWorldY: playerShip.y, usePointerAim: true,
      });
      if (dist <= fireRange && diff <= (isBoss ? 0.45 : 0.35)) combat.fireShipWeapons(ship, nowMs);
    } else {
      this.bossPatrolAngle += 0.32 * dtSec;
      const wx = anchorX + Math.cos(this.bossPatrolAngle) * 200;
      const wy = anchorY + Math.sin(this.bossPatrolAngle) * 200;
      ship.updateFlight(dtSec, {
        thrustForward: true, thrustReverse: false, brake: false,
        turnLeft: false, turnRight: false, aimWorldX: wx, aimWorldY: wy, usePointerAim: true,
      });
    }
  }

  handleHostileDestroyed(ship: ShipEntity, playerState: PlayerState, salvage: SalvageManager): boolean {
    const missionId = this.shipToMissionId.get(ship.shipId);
    const killRes = recordMissionKill(playerState, { missionId, x: ship.x, y: ship.y, victimFaction: 'pirate' });
    playerState.activeMissions = killRes.playerState.activeMissions;
    for (const m of killRes.newlyReady) {
      eventBus.emit('ui:toast', { message: `悬赏完成！可停靠空间站领赏：${m.title}`, level: 'success' });
    }

    if (this.bossEscorts.includes(ship)) {
      this.bossEscorts = this.bossEscorts.filter((e) => e !== ship);
      salvage.spawnPirateCoreLoot(ship.x, ship.y, 'outer');
      ship.destroy();
      eventBus.emit('pirate:destroyed', { isBoss: false });
      eventBus.emit('ui:toast', { message: '已击毁巨鲸护卫舰！', level: 'success' });
      return true;
    }

    if (ship === this.bossEntity) {
      eventBus.emit('pirate:destroyed', { isBoss: true });
      const bx = ship.x;
      const by = ship.y;
      ship.destroy();
      this.bossEntity = null;
      this.bossCells = [];
      this.bossTriggeredPhases.clear();
      playerState.bossDefeated = true;
      playerState.credits += BOSS_ZONE.bountyCredits;

      this.playBossChainExplosion(bx, by);
      BOSS_LOOT_MODULES.forEach((modId, idx) => {
        const ang = (idx / BOSS_LOOT_MODULES.length) * Math.PI * 2;
        salvage.spawnModule(bx + Math.cos(ang) * 32, by + Math.sin(ang) * 32, modId, Math.cos(ang) * 85, Math.sin(ang) * 85);
      });
      salvage.spawnPirateCoreLoot(bx, by);
      eventBus.emit('boss:defeated', {
        bossName: BOSS_ZONE.bossName,
        bountyCredits: BOSS_ZONE.bountyCredits,
        droppedModules: BOSS_LOOT_MODULES.length,
        totalCredits: playerState.credits,
      });
      return true;
    }

    if (!missionId) return false;

    this.shipToMissionId.delete(ship.shipId);
    if (this.bountyShips.get(missionId) === ship) this.bountyShips.delete(missionId);
    const wList = this.warzoneShips.get(missionId);
    if (wList) this.warzoneShips.set(missionId, wList.filter((s) => s !== ship));

    salvage.spawnPirateCoreLoot(ship.x, ship.y);
    ship.destroy();
    eventBus.emit('pirate:destroyed', { isBoss: false });
    return true;
  }

  private playBossChainExplosion(x: number, y: number): void {
    for (let i = 0; i < 6; i++) {
      this.scene.time.delayedCall(i * 150, () => {
        if (!this.scene) return;
        const ox = i === 5 ? 0 : (Math.random() - 0.5) * 110;
        const oy = i === 5 ? 0 : (Math.random() - 0.5) * 110;
        this.bossBoomEmitter.emitParticleAt(x + ox, y + oy, i === 5 ? 42 : 22);
        this.scene.cameras.main.shake(i === 5 ? 420 : 140, i === 5 ? 0.018 : 0.008);
      });
    }
  }

  getHostileShips(): ShipEntity[] {
    const out: ShipEntity[] = [];
    if (this.bossEntity && !this.bossEntity.isDestroyed()) out.push(this.bossEntity);
    for (const e of this.bossEscorts) if (!e.isDestroyed()) out.push(e);
    for (const s of this.bountyShips.values()) if (!s.isDestroyed()) out.push(s);
    for (const list of this.warzoneShips.values()) for (const s of list) if (!s.isDestroyed()) out.push(s);
    return out;
  }

  getBossHudStatus(playerState: PlayerState): BossHudStatus {
    const active = Boolean(this.bossEntity && !this.bossEntity.isDestroyed());
    const hp = this.bossEntity ? this.bossEntity.getCoreHp() : { hp: 0, maxHp: 100 };
    const shield = this.bossEntity ? this.bossEntity.getShield() : { current: 0, max: 0 };
    return {
      name: BOSS_ZONE.bossName, x: BOSS_ZONE.x, y: BOSS_ZONE.y, defeated: Boolean(playerState.bossDefeated),
      active, coreHp: hp.hp, coreMaxHp: hp.maxHp, shield: shield.current, maxShield: shield.max,
    };
  }

  destroy(): void {
    this.zoneGraphics.destroy();
    this.bossLabel.destroy();
    this.bossBoomEmitter.destroy();
    this.bossEntity?.destroy();
    this.bossEntity = null;
    for (const e of this.bossEscorts) e.destroy();
    this.bossEscorts = [];
    this.bossTriggeredPhases.clear();
    for (const s of this.bountyShips.values()) s.destroy();
    this.bountyShips.clear();
    for (const list of this.warzoneShips.values()) for (const s of list) s.destroy();
    this.warzoneShips.clear();
    this.shipToMissionId.clear();
  }
}
