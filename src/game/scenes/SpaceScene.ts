import Phaser from 'phaser';
import { getUsedCargoVolume } from '../../core/economy';
import { eventBus } from '../../core/eventBus';
import { createShipFromBlueprint } from '../../core/shipGrid';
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

    if (!this.isDocked && dockCandidate?.hint.canDock && Phaser.Input.Keyboard.JustDown(this.keys.f)) {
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

  private updateActiveSpace(time: number, delta: number, dtSec: number, cam: Phaser.Cameras.Scene2D.Camera): void {
    const worldPoint = cam.getWorldPoint(this.input.activePointer.x, this.input.activePointer.y);
    if (!this.playerShip.isDestroyed()) {
      const pointer = this.input.activePointer;
      const input: ShipControlInput = {
        thrustForward: this.keys.w.isDown || this.keys.up.isDown,
        thrustReverse: this.keys.s.isDown || this.keys.down.isDown,
        brake: this.keys.space.isDown,
        turnLeft: this.keys.a.isDown || this.keys.left.isDown,
        turnRight: this.keys.d.isDown || this.keys.right.isDown,
        aimWorldX: worldPoint.x,
        aimWorldY: worldPoint.y,
        usePointerAim: this.usePointerAim,
      };
      this.playerShip.updateFlight(dtSec, input);
      this.playerState.shipCells = this.playerShip.getCells();
      if (pointer.leftButtonDown() || this.fireQueued) {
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
    const allHostiles = [...this.pirateManager.getShips(), ...this.encounterDirector.getHostileShips()];
    this.fleetDirector.update(dtSec, time, this.playerShip, allHostiles, this.combatManager, this.salvageManager, applyStations, this.playerState);
    this.wingmanBrain.update(dtSec, time, this.playerShip, this.playerState, worldPoint.x, worldPoint.y, allHostiles, this.fleetDirector.getActiveConvoyShips(), this.combatManager);
    this.droneManager.update(dtSec, time, [this.playerShip, ...allHostiles, ...this.fleetDirector.getActiveConvoyShips(), ...this.wingmanBrain.getShips()], this.combatManager);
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
    }, this.fleetDirector.getActiveConvoyShips(), this.wingmanBrain.getShips(), time);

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
