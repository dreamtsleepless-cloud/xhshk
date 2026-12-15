import Phaser from 'phaser';
import { isHostilePair } from '../../core/diplomacy';
import { getUsedCargoVolume } from '../../core/economy';
import { eventBus } from '../../core/eventBus';
import { createShipFromBlueprint, getModuleDef } from '../../core/shipGrid';
import { clearGameState, loadGameState, saveGameState } from '../../core/storage';
import type { DockHint, PlayerState, StationBeacon, StationState } from '../../core/types';
import { WORLD_TICK_INTERVAL_MS, applyWorldTickEvent } from '../../core/worldEvents';
import { FleetDirector } from '../FleetDirector';
import { generateProceduralAssets } from '../ProceduralAssets';
import { ShipEntity, type ShipControlInput } from '../entities/ShipEntity';
import { createStationVisuals, syncStationVisualOwnership, type StationVisual } from '../entities/StationEntity';
import { CombatEffects } from '../managers/CombatEffects';
import { CombatManager } from '../managers/CombatManager';
import { DroneManager } from '../managers/DroneManager';
import { EncounterDirector } from '../managers/EncounterDirector';
import { PirateManager } from '../managers/PirateManager';
import { SalvageManager } from '../managers/SalvageManager';
import { WingmanBrain } from '../managers/WingmanBrain';
import { WorldBackdrop } from '../managers/WorldBackdrop';

const MIN_ZOOM = 0.5;
const MAX_ZOOM = 1.5;
const DOCK_DISTANCE = 180;
const DOCK_MAX_SPEED = 95;

export class SpaceScene extends Phaser.Scene {
  private playerShip!: ShipEntity;
  private playerState!: PlayerState;
  private stationVisuals: StationVisual[] = [];
  private stationBeacons: StationBeacon[] = [];
  private backdrop!: WorldBackdrop;
  private combatEffects!: CombatEffects;
  private combatManager!: CombatManager;
  private droneManager!: DroneManager;
  private encounterDirector!: EncounterDirector;
  private pirateManager!: PirateManager;
  private salvageManager!: SalvageManager;
  private fleetDirector!: FleetDirector;
  private wingmanBrain!: WingmanBrain;

  private keys!: Record<'w' | 's' | 'a' | 'd' | 'e' | 'f' | 'up' | 'down' | 'left' | 'right' | 'space', Phaser.Input.Keyboard.Key>;
  private targetZoom = 1;
  private usePointerAim = false;
  private fireQueued = false;
  private isDocked = false;
  private ignoreSave = false;
  private respawnInvulnSec = 0;
  private lastDockedStationName?: string;
  private dockRequested = false;
  private undockBufferSec = 0;
  private touchInput = { joyActive: false, dx: 0, dy: 0, magnitude: 0, firing: false, autoAim: false, braking: false };
  private worldTickElapsedMs = 0;
  private unsubscribers: Array<() => void> = [];

  constructor() {
    super('SpaceScene');
  }

  init(data?: { ignoreSave?: boolean; respawnInvulnSec?: number }): void {
    this.ignoreSave = Boolean(data?.ignoreSave);
    this.respawnInvulnSec = data?.respawnInvulnSec ?? 0;
  }

  create(): void {
    generateProceduralAssets(this);
    this.targetZoom = 1;
    this.usePointerAim = false;
    this.fireQueued = false;
    this.isDocked = false;
    this.worldTickElapsedMs = 0;

    const saved = this.ignoreSave ? null : loadGameState();
    this.backdrop = new WorldBackdrop(this, MIN_ZOOM);

    const stations = createStationVisuals(this, saved?.stations);
    this.stationVisuals = stations.visuals;
    this.stationBeacons = stations.beacons;

    this.createPlayer(saved);
    this.lastDockedStationName = saved?.lastDockedStationName;
    this.combatEffects = new CombatEffects(this);
    this.combatEffects.setPlayerShip(this.playerShip);
    this.combatManager = new CombatManager(this, this.combatEffects);
    this.droneManager = new DroneManager(this);
    this.encounterDirector = new EncounterDirector(this);
    this.salvageManager = new SalvageManager(this);
    this.pirateManager = new PirateManager(this);
    this.pirateManager.spawnInitialWave(this.playerShip.x, this.playerShip.y);
    this.fleetDirector = new FleetDirector(this, this.stationVisuals.map((v) => v.state), saved?.worldSim);
    this.wingmanBrain = new WingmanBrain(this);
    this.wingmanBrain.syncFromPlayerState(this.playerState, this.playerShip);

    this.setupCameraAndInput();
    this.bindEvents();
    eventBus.emit('session:started', { isNewSave: !saved, bossDefeated: Boolean(this.playerState.bossDefeated) });
    if (this.respawnInvulnSec > 0) this.playerShip.grantInvulnerability(this.respawnInvulnSec);
    if (saved) eventBus.emit('ui:toast', { message: this.respawnInvulnSec > 0 ? '已读取上次存档 · 获得 3 秒护盾保护' : '已读取上次空间站停靠存档', level: 'info' });
  }

  private bindEvents(): void {
    this.unsubscribers = [
      eventBus.on('dock:state-sync', ({ stationState, playerState }) => {
        this.playerState = {
          ...playerState, shipCells: playerState.shipCells.map((c) => ({ ...c })), cargo: { ...playerState.cargo },
          moduleWarehouse: { ...playerState.moduleWarehouse }, reputation: { ...playerState.reputation },
          ...(playerState.wingmen ? { wingmen: playerState.wingmen.map((w) => ({ ...w, shipCells: w.shipCells.map((c) => ({ ...c })) })) } : {}),
          ...(playerState.activeMissions ? { activeMissions: playerState.activeMissions.map((m) => ({ ...m, reward: { ...m.reward } })) } : {}),
        };
        const target = this.stationVisuals.find((s) => s.state.id === stationState.id);
        if (target) {
          target.state = {
            ...stationState, inventory: { ...stationState.inventory }, targetInventory: { ...stationState.targetInventory },
            ...(stationState.hirePool ? { hirePool: stationState.hirePool.map((c) => ({ ...c })) } : {}),
            ...(stationState.missionBoard ? { missionBoard: stationState.missionBoard.map((m) => ({ ...m, reward: { ...m.reward } })) } : {}),
          };
          this.fleetDirector.syncStationState(target.state);
        }
        this.playerShip.setCells(this.playerState.shipCells);
        this.wingmanBrain.syncFromPlayerState(this.playerState, this.playerShip);
      }),
      eventBus.on('dock:close', () => {
        this.isDocked = false;
        this.fireQueued = false;
        this.undockBufferSec = 2;
        this.playerShip.setCells(this.playerState.shipCells);
        this.wingmanBrain.syncFromPlayerState(this.playerState, this.playerShip);
        const snapshot = this.fleetDirector.getSaveSnapshot();
        const savedOk = saveGameState({
          version: 1,
          savedAt: Date.now(),
          lastDockedStationName: this.lastDockedStationName,
          playerState: this.playerState,
          shipPosition: { x: this.playerShip.x, y: this.playerShip.y },
          stations: snapshot.stations,
          worldSim: snapshot.worldSim,
        });
        if (savedOk) eventBus.emit('ui:toast', { message: '已离站并自动保存进度', level: 'info' });
      }),
      eventBus.on('wingman:order', ({ order }) => this.wingmanBrain.setOrder(order, this.playerState, this.playerShip)),
      eventBus.on('touch:input', (input) => {
        this.touchInput = input;
        if (input.joyActive) this.usePointerAim = false;
      }),
      eventBus.on('camera:zoom', ({ delta }) => {
        if (!this.isDocked) this.targetZoom = Phaser.Math.Clamp(this.targetZoom + delta, MIN_ZOOM, MAX_ZOOM);
      }),
      eventBus.on('dock:request', () => { if (!this.isDocked) this.dockRequested = true; }),
      eventBus.on('game:load-save', () => { if (this.scene.isActive('SpaceScene')) this.scene.restart({ ignoreSave: false, respawnInvulnSec: 3 }); }),
      eventBus.on('game:restart', () => { if (this.scene.isActive('SpaceScene')) this.scene.restart({ ignoreSave: true }); }),
      eventBus.on('game:reset-save', () => {
        clearGameState();
        if (this.scene.isActive('SpaceScene')) this.scene.restart({ ignoreSave: true });
      }),
    ];

    this.events.once(Phaser.Scenes.Events.SHUTDOWN, () => {
      for (const unsub of this.unsubscribers) unsub();
      this.unsubscribers = [];
      this.backdrop.destroy();
      this.combatEffects.destroy();
      this.combatManager.destroy();
      this.droneManager.destroy();
      this.encounterDirector.destroy();
      this.pirateManager.destroy();
      this.salvageManager.destroy();
      this.fleetDirector.destroy();
      this.wingmanBrain.destroy();
      this.playerShip.destroy();
    });
  }

  private createPlayer(saved: ReturnType<typeof loadGameState>): void {
    const starterCells = createShipFromBlueprint('player_starter');
    this.playerState = saved
      ? saved.playerState
      : {
          credits: 500,
          shipCells: starterCells,
          cargo: {},
          moduleWarehouse: {},
          reputation: { free_miners: 0, star_guild: 0, red_star_mercs: 0 },
        };
    this.playerShip = new ShipEntity(this, saved?.shipPosition.x ?? 0, saved?.shipPosition.y ?? 0, this.playerState.shipCells, { faction: 'player' });
  }

  private setupCameraAndInput(): void {
    const cam = this.cameras.main;
    cam.setZoom(this.targetZoom);
    cam.startFollow(this.playerShip, true, 0.08, 0.08);

    const kb = this.input.keyboard!;
    const { KeyCodes } = Phaser.Input.Keyboard;
    this.keys = {
      w: kb.addKey(KeyCodes.W), s: kb.addKey(KeyCodes.S), a: kb.addKey(KeyCodes.A), d: kb.addKey(KeyCodes.D),
      e: kb.addKey(KeyCodes.E), f: kb.addKey(KeyCodes.F),
      up: kb.addKey(KeyCodes.UP), down: kb.addKey(KeyCodes.DOWN),
      left: kb.addKey(KeyCodes.LEFT), right: kb.addKey(KeyCodes.RIGHT), space: kb.addKey(KeyCodes.SPACE),
    };

    this.input.on('pointermove', () => { this.usePointerAim = true; });
    this.input.on('pointerdown', (pointer: Phaser.Input.Pointer) => {
      if (this.isDocked) return;
      this.usePointerAim = true;
      if (pointer.leftButtonDown()) this.fireQueued = true;
    });
    this.input.on('wheel', (_p: Phaser.Input.Pointer, _g: unknown[], _dx: number, dy: number) => {
      if (!this.isDocked) this.targetZoom = Phaser.Math.Clamp(this.targetZoom + (dy > 0 ? -0.1 : 0.1), MIN_ZOOM, MAX_ZOOM);
    });
  }

  private findDockCandidate(): { station: StationState; hint: DockHint } | null {
    if (this.isDocked || this.playerShip.isDestroyed()) return null;
    let nearest: StationState | null = null;
    let minDist = DOCK_DISTANCE;
    for (const visual of this.stationVisuals) {
      const d = Math.hypot(visual.state.x - this.playerShip.x, visual.state.y - this.playerShip.y);
      if (d < minDist) { minDist = d; nearest = visual.state; }
    }
    if (!nearest) return null;
    const canDock = this.playerShip.getSpeed() <= DOCK_MAX_SPEED;
    return { station: nearest, hint: { stationId: nearest.id, stationName: nearest.name, canDock, speedTooHigh: !canDock } };
  }

  override update(time: number, delta: number): void {
    const dtSec = Math.min(delta / 1000, 0.05);
    const cam = this.cameras.main;
    const dockCandidate = this.findDockCandidate();

    const wantDock = Phaser.Input.Keyboard.JustDown(this.keys.f) || this.dockRequested;
    this.dockRequested = false;
    if (!this.isDocked && dockCandidate?.hint.canDock && wantDock) {
      this.isDocked = true;
      this.fireQueued = false;
      this.lastDockedStationName = dockCandidate.station.name;
      this.playerShip.stopVelocity();
      eventBus.emit('dock:open', {
        stationId: dockCandidate.station.id, stationState: dockCandidate.station,
        playerState: this.playerState, simTimeSec: this.fleetDirector.getSimTimeSec(),
      });
    }

    if (!this.isDocked) this.updateActiveSpace(time, delta, dtSec, cam);

    cam.setZoom(Phaser.Math.Linear(cam.zoom, this.targetZoom, Math.min(1, dtSec * 10)));
    this.backdrop.update(cam.scrollX, cam.scrollY);
    for (const station of this.stationVisuals) {
      station.outerRing.rotation += 0.25 * dtSec;
      station.innerRing.rotation -= 0.4 * dtSec;
    }

    const coreHp = this.playerShip.getCoreHp();
    const shield = this.playerShip.getShield();
    const stats = this.playerShip.getStats();
    const warehouseCount = Object.values(this.playerState.moduleWarehouse).reduce((sum, n) => sum + n, 0);

    eventBus.emit('hud:update', {
      credits: this.playerState.credits, stats, usedCargo: getUsedCargoVolume(this.playerState.cargo),
      coreHp: coreHp.hp, coreMaxHp: coreHp.maxHp, warehouseCount, shield: shield.current, maxShield: shield.max,
      activeDrones: this.droneManager.getDroneCountFor(this.playerShip.shipId), maxDrones: Math.min(6, stats.droneCapacity),
      activePirates: this.pirateManager.getActiveCount(), activeConvoys: this.fleetDirector.getActiveConvoyCount(),
      wingmanCount: this.wingmanBrain.getShips().length, wingmanOrder: this.wingmanBrain.getOrder(),
      shipX: this.playerShip.x, shipY: this.playerShip.y, speed: this.playerShip.getSpeed(), zoom: cam.zoom,
      activeMissions: this.playerState.activeMissions ?? [], simTimeSec: this.fleetDirector.getSimTimeSec(),
      bossStatus: this.encounterDirector.getBossHudStatus(this.playerState),
      cameraCenterX: cam.scrollX + cam.width * 0.5, cameraCenterY: cam.scrollY + cam.height * 0.5,
      viewportWidth: cam.width, viewportHeight: cam.height, stations: this.stationBeacons, dockHint: dockCandidate?.hint ?? null,
    });
  }

  private findAutoAimTarget(hostiles: readonly ShipEntity[]): ShipEntity | null {
    const stats = this.playerShip.getStats();
    const maxRange = stats.weaponCells.reduce((m, c) => Math.max(m, getModuleDef(c.moduleId)?.stats.range ?? 520), 520);
    const lockRange = Math.max(520, Math.min(960, maxRange));
    let best: ShipEntity | null = null;
    let bestDist = lockRange;
    for (const enemy of hostiles) {
      if (enemy.isDestroyed()) continue;
      const d = Math.hypot(enemy.x - this.playerShip.x, enemy.y - this.playerShip.y);
      if (d < bestDist) { bestDist = d; best = enemy; }
    }
    return best;
  }

  private updateActiveSpace(time: number, delta: number, dtSec: number, cam: Phaser.Cameras.Scene2D.Camera): void {
    const worldPoint = cam.getWorldPoint(this.input.activePointer.x, this.input.activePointer.y);
    const allHostiles = [...this.pirateManager.getShips(), ...this.encounterDirector.getHostileShips()];
    if (!this.playerShip.isDestroyed()) {
      const pointer = this.input.activePointer;
      const autoTarget = this.touchInput.autoAim ? this.findAutoAimTarget(allHostiles) : null;
      const input: ShipControlInput = {
        thrustForward: this.keys.w.isDown || this.keys.up.isDown,
        thrustReverse: this.keys.s.isDown || this.keys.down.isDown,
        brake: this.keys.space.isDown || this.touchInput.braking,
        turnLeft: this.keys.a.isDown || this.keys.left.isDown,
        turnRight: this.keys.d.isDown || this.keys.right.isDown,
        aimWorldX: autoTarget ? autoTarget.x : worldPoint.x,
        aimWorldY: autoTarget ? autoTarget.y : worldPoint.y,
        usePointerAim: autoTarget ? true : this.usePointerAim && !this.touchInput.joyActive,
        touchThrustX: this.touchInput.joyActive ? this.touchInput.dx : undefined,
        touchThrustY: this.touchInput.joyActive ? this.touchInput.dy : undefined,
        touchThrottle: this.touchInput.joyActive ? this.touchInput.magnitude : 0,
      };
      this.playerShip.updateFlight(dtSec, input);
      this.playerState.shipCells = this.playerShip.getCells();
      if (pointer.leftButtonDown() || this.fireQueued || this.touchInput.firing || Boolean(autoTarget)) {
        this.combatManager.fireShipWeapons(this.playerShip, time);
        this.fireQueued = false;
      }
    }

    const applyStations = (stations: readonly StationState[]): void => {
      stations.forEach((nextState, idx) => {
        if (this.stationVisuals[idx]) syncStationVisualOwnership(this.stationVisuals[idx], this.stationBeacons[idx], nextState);
      });
    };

    this.pirateManager.update(dtSec, delta, time, this.playerShip, this.combatManager);
    this.encounterDirector.update(dtSec, time, this.fleetDirector.getSimTimeSec(), this.playerShip, this.playerState, this.combatManager);
    this.fleetDirector.update(dtSec, time, this.playerShip, allHostiles, this.combatManager, this.salvageManager, applyStations, this.playerState);
    const convoyShips = this.fleetDirector.getActiveConvoyShips();
    const wingmen = this.wingmanBrain.getShips();
    const diplomacy = this.fleetDirector.getDiplomacyStandings();
    const isPairHostile = (a: ShipEntity, b: ShipEntity): boolean => {
      const facA = a.faction === 'pirate' ? 'pirate' : a.faction === 'player' || a.faction === 'wingman' ? 'player' : a.factionId;
      const facB = b.faction === 'pirate' ? 'pirate' : b.faction === 'player' || b.faction === 'wingman' ? 'player' : b.factionId;
      const aggroPlayer = this.fleetDirector.isShipAggroPlayer(a.shipId) || this.fleetDirector.isShipAggroPlayer(b.shipId);
      return isHostilePair(facA, facB, diplomacy, { playerReputation: this.playerState.reputation, aggroPlayer });
    };

    if (this.undockBufferSec > 0 && !this.playerShip.isDestroyed()) {
      this.undockBufferSec = Math.max(0, this.undockBufferSec - dtSec);
      for (const other of [...convoyShips, ...wingmen]) {
        if (other.isDestroyed() || isPairHostile(this.playerShip, other)) continue;
        const dx = other.x - this.playerShip.x;
        const dy = other.y - this.playerShip.y;
        const dist = Math.hypot(dx, dy);
        const safeDist = this.playerShip.getBoundingRadius() + other.getBoundingRadius() + 48;
        if (dist < safeDist) {
          const nx = dist > 1e-4 ? dx / dist : 1;
          const ny = dist > 1e-4 ? dy / dist : 0;
          const nudge = ((safeDist - dist) / safeDist) * 140 * dtSec;
          other.applyImpulse(nx * nudge, ny * nudge);
          this.playerShip.applyImpulse(-nx * nudge * 0.5, -ny * nudge * 0.5);
        }
      }
    }

    this.wingmanBrain.update(dtSec, time, this.playerShip, this.playerState, worldPoint.x, worldPoint.y, allHostiles, convoyShips, this.combatManager);
    this.droneManager.update(dtSec, time, [this.playerShip, ...allHostiles, ...convoyShips, ...wingmen], this.combatManager);
    this.combatManager.update(dtSec, delta, this.playerShip, allHostiles, {
      onDetachedModule: (x, y, moduleId, vx, vy) => this.salvageManager.spawnModule(x, y, moduleId, vx, vy),
      onPirateDestroyed: (pirate) => {
        if (this.encounterDirector.handleHostileDestroyed(pirate, this.playerState, this.salvageManager)) return;
        this.salvageManager.spawnPirateCoreLoot(pirate.x, pirate.y);
        this.pirateManager.markDestroyed(pirate);
        this.fleetDirector.handlePirateDestroyed(pirate, this.playerState);
        eventBus.emit('pirate:destroyed', { isBoss: false });
        eventBus.emit('ui:toast', { message: '击毁海盗船！残骸已散落太空', level: 'success' });
      },
      onShipDamaged: (target, attackerFaction) => {
        this.fleetDirector.handleShipDamaged(target, attackerFaction, this.playerState);
        if (attackerFaction === 'player') this.wingmanBrain.recordPlayerHit(target);
      },
      onConvoyShipDestroyed: (ship) => this.fleetDirector.handleConvoyShipDestroyed(ship, this.salvageManager, this.playerState),
      onWingmanDestroyed: (ship) => this.wingmanBrain.handleWingmanDestroyed(ship, this.playerState),
      onPlayerDestroyed: () => {
        this.playerState.shipCells = [];
        eventBus.emit('player:destroyed', {
          destroyedPirates: this.pirateManager.getDestroyedCount(), collectedModules: this.salvageManager.getCollectedModuleCount(), credits: this.playerState.credits,
        });
      },
    }, convoyShips, wingmen, time, isPairHostile);

    this.salvageManager.update(dtSec, time, this.playerShip, this.playerState, this.keys.e.isDown);

    this.worldTickElapsedMs += delta;
    if (this.worldTickElapsedMs >= WORLD_TICK_INTERVAL_MS) {
      this.worldTickElapsedMs = 0;
      const tick = applyWorldTickEvent(this.stationVisuals.map((v) => v.state));
      applyStations(tick.stations);
      this.fleetDirector.replaceStations(tick.stations);
      eventBus.emit('world:news', tick.event);
    }
  }
}
