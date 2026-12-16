import Phaser from 'phaser';
import { captureStationForPlayer, evaluateAmbitions, grantStargateKey, recordAchievedAmbitions } from '../../core/ambitions';
import { isHostilePair } from '../../core/diplomacy';
import { getUsedCargoVolume, migrateStationList } from '../../core/economy';
import { eventBus } from '../../core/eventBus';
import { PLAYER_BASE_COORDS, PLAYER_BASE_FACTION_ID } from '../../core/playerBase';
import { getAirspaceStatus, getRiskRing } from '../../core/sectorZones';
import { createShipFromBlueprint, getModuleDef } from '../../core/shipGrid';
import { clearGameState, loadGameState, saveGameState } from '../../core/storage';
import type { DockHint, DockKind, PlayerBaseState, PlayerState, SavedGameData, StationBeacon, StationState } from '../../core/types';
import { resolvePlayerHullTier } from '../../core/workshop';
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
import { PlayerBaseDirector } from '../managers/PlayerBaseDirector';
import { PoiDirector } from '../managers/PoiDirector';
import { SalvageManager } from '../managers/SalvageManager';
import { StationDefenseManager } from '../managers/StationDefenseManager';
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
  private stationDefense!: StationDefenseManager;
  private poiDirector!: PoiDirector;
  private playerBaseDirector!: PlayerBaseDirector;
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
  private ambitionTickSec = 0;
  private lastCapturePromptId: string | null = null;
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

    const initialStations = saved?.stations ? migrateStationList(saved.stations) : undefined;
    const stations = createStationVisuals(this, initialStations);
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
    this.stationDefense = new StationDefenseManager(this);
    this.pirateManager = new PirateManager(this);
    const stationList = this.stationVisuals.map((v) => v.state);
    this.pirateManager.spawnInitialWave(this.playerShip.x, this.playerShip.y, stationList);
    this.playerBaseDirector = new PlayerBaseDirector(this, saved?.playerBase);
    this.poiDirector = new PoiDirector(this, stationList, PLAYER_BASE_COORDS, saved?.pois);
    this.fleetDirector = new FleetDirector(this, stationList, saved?.worldSim);
    this.wingmanBrain = new WingmanBrain(this);
    this.wingmanBrain.syncFromPlayerState(this.playerState, this.playerShip);

    this.setupCameraAndInput();
    this.bindEvents();
    this.checkAmbitions();
    eventBus.emit('session:started', { isNewSave: !saved, bossDefeated: Boolean(this.playerState.bossDefeated) });
    if (this.respawnInvulnSec > 0) this.playerShip.grantInvulnerability(this.respawnInvulnSec);
    if (saved) eventBus.emit('ui:toast', { message: this.respawnInvulnSec > 0 ? '已读取上次存档 · 获得 3 秒护盾保护' : '已读取上次空间站停靠存档', level: 'info' });
  }

  private cloneIncomingPlayerState(playerState: PlayerState): PlayerState {
    return {
      ...playerState,
      shipCells: playerState.shipCells.map((c) => ({ ...c })),
      cargo: { ...playerState.cargo },
      moduleWarehouse: { ...playerState.moduleWarehouse },
      reputation: { ...playerState.reputation },
      ...(playerState.wingmen ? { wingmen: playerState.wingmen.map((w) => ({ ...w, shipCells: w.shipCells.map((c) => ({ ...c })) })) } : {}),
      ...(playerState.activeMissions ? { activeMissions: playerState.activeMissions.map((m) => ({ ...m, reward: { ...m.reward } })) } : {}),
      ...(playerState.tradeCharterStationIds ? { tradeCharterStationIds: [...playerState.tradeCharterStationIds] } : {}),
      ...(playerState.achievedAmbitions ? { achievedAmbitions: [...playerState.achievedAmbitions] } : {}),
    };
  }

  private buildSaveSnapshot(): SavedGameData {
    const snapshot = this.fleetDirector.getSaveSnapshot();
    return {
      version: 1,
      savedAt: Date.now(),
      lastDockedStationName: this.lastDockedStationName,
      playerState: this.cloneIncomingPlayerState({
        ...this.playerState,
        shipCells: this.playerShip && !this.playerShip.isDestroyed() ? this.playerShip.getCells() : this.playerState.shipCells,
      }),
      shipPosition: { x: this.playerShip.x, y: this.playerShip.y },
      stations: snapshot.stations,
      worldSim: snapshot.worldSim,
      pois: this.poiDirector.getPois(),
      playerBase: this.playerBaseDirector.getBaseState(),
    };
  }

  private checkAmbitions(): void {
    const stationStates = this.stationVisuals.map((v) => v.state);
    const baseState = this.playerBaseDirector.getBaseState();
    const res = evaluateAmbitions(this.playerState, stationStates, baseState);
    if (res.newlyAchieved.length > 0) {
      this.playerState = recordAchievedAmbitions(this.playerState, res.newlyAchieved.map((a) => a.id));
      for (const ambition of res.newlyAchieved) {
        eventBus.emit('ambition:achieved', { ambition, snapshot: res.snapshot });
      }
    }
    eventBus.emit('ambitions:update', res.snapshot);
  }

  private bindEvents(): void {
    this.unsubscribers = [
      eventBus.on('dock:state-sync', ({ stationState, playerState }) => {
        this.playerState = this.cloneIncomingPlayerState(playerState);
        const target = this.stationVisuals.find((s) => s.state.id === stationState.id);
        if (target) {
          target.state = {
            ...stationState, inventory: { ...stationState.inventory }, targetInventory: { ...stationState.targetInventory },
            ...(stationState.hirePool ? { hirePool: stationState.hirePool.map((c) => ({ ...c })) } : {}),
            ...(stationState.missionBoard ? { missionBoard: stationState.missionBoard.map((m) => ({ ...m, reward: { ...m.reward } })) } : {}),
          };
          syncStationVisualOwnership(target, this.stationBeacons.find((b) => b.id === target.state.id), target.state);
          this.fleetDirector.syncStationState(target.state);
        }
        this.playerShip.setCells(this.playerState.shipCells);
        this.wingmanBrain.syncFromPlayerState(this.playerState, this.playerShip);
        this.checkAmbitions();
      }),
      eventBus.on('base:state-sync', ({ playerBase, playerState }) => {
        this.playerState = this.cloneIncomingPlayerState(playerState);
        this.playerBaseDirector.syncBaseState(playerBase);
        this.playerShip.setCells(this.playerState.shipCells);
        this.wingmanBrain.syncFromPlayerState(this.playerState, this.playerShip);
        this.checkAmbitions();
      }),
      eventBus.on('dock:close', () => {
        this.isDocked = false;
        this.fireQueued = false;
        this.undockBufferSec = 2;
        this.playerShip.setCells(this.playerState.shipCells);
        this.wingmanBrain.syncFromPlayerState(this.playerState, this.playerShip);
        const savedOk = saveGameState(this.buildSaveSnapshot());
        if (savedOk) eventBus.emit('ui:toast', { message: '已离站并自动保存进度', level: 'info' });
        this.checkAmbitions();
      }),
      eventBus.on('save:snapshot-request', () => {
        eventBus.emit('save:snapshot-ready', { data: this.buildSaveSnapshot() });
      }),
      eventBus.on('station:capture-confirm', ({ stationId }) => {
        const idx = this.stationVisuals.findIndex((s) => s.state.id === stationId);
        if (idx === -1) return;
        const visual = this.stationVisuals[idx];
        if ((visual.state.garrisonStrength ?? 100) > 0 || visual.state.factionId === PLAYER_BASE_FACTION_ID) return;
        const captured = captureStationForPlayer(visual.state);
        syncStationVisualOwnership(visual, this.stationBeacons[idx], captured);
        this.fleetDirector.syncStationState(captured);
        this.lastCapturePromptId = null;
        eventBus.emit('station:capture-prompt', null);
        eventBus.emit('world:news', {
          id: `player_cap_${Date.now()}`, stationId: captured.id, stationName: captured.name,
          title: '空间站易主', headline: `玩家舰队攻克【${captured.name}】，将其正式纳入我方势力版图！`, direction: 'surge',
        });
        eventBus.emit('ui:toast', { message: `成功占领【${captured.name}】并划归我方派系！`, level: 'success' });
        this.checkAmbitions();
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
      this.stationDefense.destroy();
      this.poiDirector.destroy();
      this.playerBaseDirector.destroy();
      this.fleetDirector.destroy();
      this.wingmanBrain.destroy();
      this.playerShip.destroy();
    });
  }

  private createPlayer(saved: ReturnType<typeof loadGameState>): void {
    const starterCells = createShipFromBlueprint('player_starter');
    this.playerState = saved
      ? {
          ...saved.playerState,
          hullTier: resolvePlayerHullTier(saved.playerState),
        }
      : {
          credits: 500,
          shipCells: starterCells,
          cargo: {},
          moduleWarehouse: {},
          reputation: { free_miners: 0, star_guild: 0, red_star_mercs: 0 },
          hullTier: 1,
          stargateKeys: 0,
          tradeCharterStationIds: [],
          achievedAmbitions: [],
          playTimeSec: 0,
          totalKills: 0,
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

  private findDockCandidate(): { station: StationState; hint: DockHint; dockKind: DockKind; playerBase?: PlayerBaseState } | null {
    if (this.isDocked || this.playerShip.isDestroyed()) return null;
    const baseCand = this.playerBaseDirector.findDockCandidate(this.playerShip);
    if (baseCand) return { ...baseCand, playerBase: baseCand.base, dockKind: 'player_base' };
    const bmCand = this.poiDirector.findDockCandidate(this.playerShip);
    if (bmCand) return { ...bmCand, dockKind: 'black_market' };
    let nearest: StationState | null = null;
    let minDist = DOCK_DISTANCE;
    for (const visual of this.stationVisuals) {
      const d = Math.hypot(visual.state.x - this.playerShip.x, visual.state.y - this.playerShip.y);
      if (d < minDist) { minDist = d; nearest = visual.state; }
    }
    if (!nearest) return null;
    const canDock = this.playerShip.getSpeed() <= DOCK_MAX_SPEED;
    return { station: nearest, dockKind: 'station', hint: { stationId: nearest.id, stationName: nearest.name, canDock, speedTooHigh: !canDock, dockKind: 'station' } };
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
        dockKind: dockCandidate.dockKind, playerBase: dockCandidate.playerBase, poiId: dockCandidate.hint.poiId,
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
    const safeBase = this.playerBaseDirector.getSafeZoneStation();
    const safeStations = safeBase ? [...this.stationVisuals.map((v) => v.state), safeBase] : this.stationVisuals.map((v) => v.state);
    const airspace = getAirspaceStatus(this.playerShip.x, this.playerShip.y, safeStations);

    eventBus.emit('hud:update', {
      credits: this.playerState.credits, stats, usedCargo: getUsedCargoVolume(this.playerState.cargo),
      coreHp: coreHp.hp, coreMaxHp: coreHp.maxHp, warehouseCount, shield: shield.current, maxShield: shield.max,
      activeDrones: this.droneManager.getDroneCountFor(this.playerShip.shipId), maxDrones: Math.min(6, stats.droneCapacity),
      activePirates: this.pirateManager.getActiveCount(), activeConvoys: this.fleetDirector.getActiveConvoyCount(),
      wingmanCount: this.wingmanBrain.getShips().length, wingmanOrder: this.wingmanBrain.getOrder(),
      shipX: this.playerShip.x, shipY: this.playerShip.y, speed: this.playerShip.getSpeed(), zoom: cam.zoom,
      activeMissions: this.playerState.activeMissions ?? [], simTimeSec: this.fleetDirector.getSimTimeSec(),
      bossStatus: this.encounterDirector.getBossHudStatus(this.playerState), airspace,
      hullTier: resolvePlayerHullTier(this.playerState),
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
    this.playerState.playTimeSec = (this.playerState.playTimeSec ?? 0) + dtSec;
    const worldPoint = cam.getWorldPoint(this.input.activePointer.x, this.input.activePointer.y);
    const allHostiles = [
      ...this.pirateManager.getShips(),
      ...this.encounterDirector.getHostileShips(),
      ...this.poiDirector.getHostileShips(),
      ...this.playerBaseDirector.getHostileShips(),
    ];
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

    const stationStates = this.stationVisuals.map((v) => v.state);
    const simTimeSec = this.fleetDirector.getSimTimeSec();
    const safeBase = this.playerBaseDirector.getSafeZoneStation();
    const defenseStations = safeBase ? [...stationStates, safeBase] : stationStates;
    this.pirateManager.update(dtSec, delta, time, this.playerShip, this.combatManager, defenseStations);
    this.encounterDirector.update(dtSec, time, simTimeSec, this.playerShip, this.playerState, this.combatManager);
    this.poiDirector.update(dtSec, time, simTimeSec, this.playerShip, this.playerState, stationStates, PLAYER_BASE_COORDS, this.combatManager, this.salvageManager);
    this.playerBaseDirector.update(dtSec, time, this.playerShip, this.playerState, stationStates, this.combatManager);
    this.fleetDirector.update(
      dtSec, time, this.playerShip, allHostiles, this.combatManager, this.salvageManager, applyStations, this.playerState,
      { pois: this.poiDirector.getPois(), playerBase: this.playerBaseDirector.getBaseState() },
    );
    const convoyShips = [...this.fleetDirector.getActiveConvoyShips(), ...this.poiDirector.getNeutralShips()];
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

    const combatCallbacks = {
      onDetachedModule: (x: number, y: number, moduleId: string, vx: number, vy: number) => this.salvageManager.spawnModule(x, y, moduleId, vx, vy),
      onPirateDestroyed: (pirate: ShipEntity) => {
        this.playerState.totalKills = (this.playerState.totalKills ?? 0) + 1;
        if (this.encounterDirector.handleHostileDestroyed(pirate, this.playerState, this.salvageManager)) return;
        if (this.poiDirector.handleShipDestroyed(pirate, this.playerState, this.salvageManager, simTimeSec)) return;
        if (this.playerBaseDirector.handleHostileDestroyed(pirate, this.salvageManager)) return;
        const lootTier = this.pirateManager.getPirateLootTier(pirate);
        this.salvageManager.spawnPirateCoreLoot(pirate.x, pirate.y, lootTier);
        if (getRiskRing(pirate.x, pirate.y) === 'outer' && Math.random() < 0.65) {
          const keyRes = grantStargateKey(this.playerState);
          if (keyRes.granted) {
            this.playerState.stargateKeys = keyRes.count;
            eventBus.emit('ui:toast', { message: `从外环精英海盗残骸截获「远古星门密钥」(${keyRes.count}/3)`, level: 'success' });
          }
        }
        this.pirateManager.markDestroyed(pirate);
        this.fleetDirector.handlePirateDestroyed(pirate, this.playerState);
        eventBus.emit('pirate:destroyed', { isBoss: false });
        eventBus.emit('ui:toast', { message: '击毁海盗船！残骸已散落太空', level: 'success' });
      },
      onShipDamaged: (target: ShipEntity, attackerFaction: import('../../core/types').CombatFaction) => {
        this.fleetDirector.handleShipDamaged(target, attackerFaction, this.playerState);
        if (attackerFaction === 'player') this.wingmanBrain.recordPlayerHit(target);
      },
      onConvoyShipDestroyed: (ship: ShipEntity) => {
        if (this.poiDirector.handleShipDestroyed(ship, this.playerState, this.salvageManager, simTimeSec)) return;
        this.fleetDirector.handleConvoyShipDestroyed(ship, this.salvageManager, this.playerState);
      },
      onWingmanDestroyed: (ship: ShipEntity) => this.wingmanBrain.handleWingmanDestroyed(ship, this.playerState),
      onPlayerDestroyed: () => {
        this.playerState.shipCells = [];
        eventBus.emit('player:destroyed', {
          destroyedPirates: this.pirateManager.getDestroyedCount(), collectedModules: this.salvageManager.getCollectedModuleCount(), credits: this.playerState.credits,
        });
      },
    };

    this.wingmanBrain.update(dtSec, time, this.playerShip, this.playerState, worldPoint.x, worldPoint.y, allHostiles, convoyShips, this.combatManager);
    this.droneManager.update(dtSec, time, [this.playerShip, ...allHostiles, ...convoyShips, ...wingmen], this.combatManager);
    this.combatManager.update(dtSec, delta, this.playerShip, allHostiles, combatCallbacks, convoyShips, wingmen, time, isPairHostile);
    this.stationDefense.update(
      delta, time, defenseStations, [this.playerShip, ...allHostiles, ...convoyShips, ...wingmen],
      this.combatManager, combatCallbacks, diplomacy, this.playerState.reputation, (id) => this.fleetDirector.isShipAggroPlayer(id),
    );
    const besiegedStations = this.stationDefense.resolvePlayerSiege(time, stationStates, this.combatManager, this.playerState);
    if (besiegedStations) {
      applyStations(besiegedStations);
      this.fleetDirector.replaceStations(besiegedStations);
    }

    const captureCand = !this.playerShip.isDestroyed()
      ? this.stationVisuals.find(
          (v) =>
            v.state.factionId !== PLAYER_BASE_FACTION_ID &&
            (v.state.garrisonStrength ?? 100) <= 0 &&
            Math.hypot(v.state.x - this.playerShip.x, v.state.y - this.playerShip.y) <= 460,
        )
      : undefined;
    const nextCapId = captureCand?.state.id ?? null;
    if (nextCapId !== this.lastCapturePromptId) {
      this.lastCapturePromptId = nextCapId;
      eventBus.emit(
        'station:capture-prompt',
        captureCand ? { stationId: captureCand.state.id, stationName: captureCand.state.name } : null,
      );
    }

    this.salvageManager.update(dtSec, time, this.playerShip, this.playerState, this.keys.e.isDown);

    this.ambitionTickSec += dtSec;
    if (this.ambitionTickSec >= 0.5) {
      this.ambitionTickSec = 0;
      this.checkAmbitions();
    }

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
