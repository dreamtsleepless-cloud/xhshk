import Phaser from 'phaser';
import { captureStationForPlayer, evaluateAmbitions, grantStargateKey, recordAchievedAmbitions } from '../../core/ambitions';
import { checkPlayerIff, isHostilePair, resolvePlayerFactionStanding } from '../../core/diplomacy';
import { getUsedCargoVolume, migrateStationList } from '../../core/economy';
import { calculateEscapeQuote, executeEmergencyEscape } from '../../core/escapePod';
import { getActiveModifierTotals } from '../../core/eventEngine';
import { eventBus } from '../../core/eventBus';
import { PLAYER_BASE_COORDS, PLAYER_BASE_FACTION_ID } from '../../core/playerBase';
import { getAirspaceStatus, getRiskRing } from '../../core/sectorZones';
import { createShipFromBlueprint, getModuleDef } from '../../core/shipGrid';
import { clearGameState, loadGameState, saveGameState } from '../../core/storage';
import type { DockHint, DockKind, PlacedModule, PlayerBaseState, PlayerState, SavedGameData, StationBeacon, StationState } from '../../core/types';
import { resolvePlayerHullTier } from '../../core/workshop';
import { WORLD_TICK_INTERVAL_MS, applyWorldTickEvent } from '../../core/worldEvents';
import { FleetDirector } from '../FleetDirector';
import { generateProceduralAssets } from '../ProceduralAssets';
import { ShipEntity, type ShipControlInput } from '../entities/ShipEntity';
import { createStationVisuals, syncStationVisualOwnership, updateStationVisuals, type StationVisual } from '../entities/StationEntity';
import { InputManager, type FlightCommand } from '../input/InputManager';
import {
  type LockableTarget,
  cycleHostileTarget,
  pickTargetAtWorldPoint,
  resolveAimMode,
} from '../input/inputHelpers';
import { CombatEffects } from '../managers/CombatEffects';
import { CombatManager } from '../managers/CombatManager';
import { DroneManager } from '../managers/DroneManager';
import { EncounterDirector } from '../managers/EncounterDirector';
import { EventSessionManager } from '../managers/EventSessionManager';
import { PirateManager } from '../managers/PirateManager';
import { PlayerBaseDirector } from '../managers/PlayerBaseDirector';
import { PoiDirector } from '../managers/PoiDirector';
import { SalvageManager } from '../managers/SalvageManager';
import { StationDefenseManager } from '../managers/StationDefenseManager';
import { WingmanBrain } from '../managers/WingmanBrain';
import { WorldBackdrop } from '../managers/WorldBackdrop';
import { type Quality25D, load25DQuality } from '../visuals/Depth25D';
import { SectorLandmarks } from '../visuals/SectorLandmarks';

const MIN_ZOOM = 0.45;
const MAX_ZOOM = 1.5;
const DOCK_DISTANCE = 180;
const DOCK_MAX_SPEED = 95;
const LOCK_DROP_RANGE = 1350;
const WINGMAN_ORDER_CYCLE: ReadonlyArray<import('../../core/types').WingmanOrder> = ['escort', 'focus', 'guard'];

export class SpaceScene extends Phaser.Scene {
  private playerShip!: ShipEntity;
  private playerState!: PlayerState;
  private stationVisuals: StationVisual[] = [];
  private stationBeacons: StationBeacon[] = [];
  private backdrop!: WorldBackdrop;
  private landmarks!: SectorLandmarks;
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
  private eventSession!: EventSessionManager;
  private inputManager!: InputManager;
  private lockReticleGraphics!: Phaser.GameObjects.Graphics;

  private targetZoom = 1;
  private isDocked = false;
  private isEventPaused = false;
  private ignoreSave = false;
  private respawnInvulnSec = 0;
  private lastDockedStationName?: string;
  private dockRequested = false;
  private undockBufferSec = 0;
  private worldTickElapsedMs = 0;
  private ambitionTickSec = 0;
  private lastCapturePromptId: string | null = null;
  private lockedTarget: ShipEntity | null = null;
  private pendingTapWorld: { x: number; y: number } | null = null;
  private preCrashShipCells: PlacedModule[] = [];
  private quality25D: Quality25D = load25DQuality();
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
    this.isDocked = false;
    this.isEventPaused = false;
    this.worldTickElapsedMs = 0;
    this.lockedTarget = null;
    this.pendingTapWorld = null;
    this.quality25D = load25DQuality();
    this.lockReticleGraphics = this.add.graphics().setDepth(26);

    const saved = this.ignoreSave ? null : loadGameState();
    this.backdrop = new WorldBackdrop(this, MIN_ZOOM);

    const initialStations = saved?.stations ? migrateStationList(saved.stations) : undefined;
    const stations = createStationVisuals(this, initialStations);
    this.stationVisuals = stations.visuals;
    this.stationBeacons = stations.beacons;
    this.landmarks = new SectorLandmarks(this, this.stationVisuals.map((v) => v.state));

    this.createPlayer(saved);
    this.lastDockedStationName = saved?.lastDockedStationName;
    this.combatEffects = new CombatEffects(this);
    this.combatEffects.setPlayerShip(this.playerShip);
    this.combatManager = new CombatManager(this, this.combatEffects);
    this.droneManager = new DroneManager(this);
    this.encounterDirector = new EncounterDirector(this, this.combatEffects);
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
    this.eventSession = new EventSessionManager({
      getPlayerState: () => this.playerState,
      setPlayerState: (next) => { this.playerState = next; },
      getPlayerShip: () => this.playerShip,
      getFleetDirector: () => this.fleetDirector,
      getPirateManager: () => this.pirateManager,
      getWingmanBrain: () => this.wingmanBrain,
      getExtraStarMapData: () => ({ pois: this.poiDirector.getPois(), playerBase: this.playerBaseDirector.getBaseState() }),
      isDockedOrDead: () => this.isDocked || this.playerShip.isDestroyed(),
      setEventPaused: (paused) => {
        this.isEventPaused = paused;
        if (paused) this.playerShip.stopVelocity();
      },
      checkAmbitions: () => this.checkAmbitions(),
    });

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
      ...(playerState.savedBlueprints
        ? { savedBlueprints: playerState.savedBlueprints.map((bp) => ({ ...bp, cells: bp.cells.map((c) => ({ ...c })) })) }
        : {}),
      ...(playerState.playerDiplomacy
        ? { playerDiplomacy: Object.fromEntries(Object.entries(playerState.playerDiplomacy).map(([k, v]) => [k, { ...v }])) }
        : {}),
      ...(playerState.activeEventModifiers
        ? { activeEventModifiers: playerState.activeEventModifiers.map((m) => ({ ...m })) }
        : {}),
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
        this.playerShip.setHullTier(resolvePlayerHullTier(this.playerState));
        this.playerShip.setCells(this.playerState.shipCells);
        this.wingmanBrain.syncFromPlayerState(this.playerState, this.playerShip);
        this.checkAmbitions();
      }),
      eventBus.on('base:state-sync', ({ playerBase, playerState }) => {
        this.playerState = this.cloneIncomingPlayerState(playerState);
        this.playerBaseDirector.syncBaseState(playerBase);
        this.playerShip.setHullTier(resolvePlayerHullTier(this.playerState));
        this.playerShip.setCells(this.playerState.shipCells);
        this.wingmanBrain.syncFromPlayerState(this.playerState, this.playerShip);
        this.checkAmbitions();
      }),
      eventBus.on('dock:close', () => {
        this.isDocked = false;
        this.undockBufferSec = 2;
        this.playerShip.setHullTier(resolvePlayerHullTier(this.playerState));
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
      eventBus.on('diplomacy:action', (payload) => this.eventSession.handleDiplomacyAction(payload)),
      eventBus.on('narrative-event:scan-request', () => this.eventSession.triggerScanRequest()),
      eventBus.on('narrative-event:choose', ({ eventId, optionId }) => this.eventSession.handleChoice(eventId, optionId)),
      eventBus.on('graphics:quality-changed', ({ quality }) => {
        this.quality25D = quality;
      }),
      eventBus.on('camera:zoom', ({ delta }) => {
        if (!this.isDocked) this.targetZoom = Phaser.Math.Clamp(this.targetZoom + delta, MIN_ZOOM, MAX_ZOOM);
      }),
      eventBus.on('dock:request', () => { if (!this.isDocked) this.dockRequested = true; }),
      eventBus.on('game:emergency-escape', () => this.handleEmergencyEscape()),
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
      this.landmarks.destroy();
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
      this.eventSession.destroy();
      this.inputManager.destroy();
      this.lockReticleGraphics.destroy();
      this.playerShip.destroy();
    });
  }

  private handleEmergencyEscape(): void {
    const stationsNow = this.stationVisuals.map((v) => v.state);
    const baseNow = this.playerBaseDirector.getBaseState();
    const res = executeEmergencyEscape(
      this.playerState,
      this.preCrashShipCells,
      stationsNow,
      this.playerShip.x,
      this.playerShip.y,
      baseNow,
    );
    this.playerState = res.playerState;
    this.preCrashShipCells = [];
    this.lockedTarget = null;
    this.lastDockedStationName = res.destination.name;

    this.playerShip.destroy();
    this.playerShip = new ShipEntity(
      this,
      res.spawnPosition.x,
      res.spawnPosition.y,
      this.playerState.shipCells,
      { faction: 'player', hullTier: resolvePlayerHullTier(this.playerState) },
    );
    this.playerShip.grantInvulnerability(4);
    this.combatEffects.setPlayerShip(this.playerShip);
    this.cameras.main.startFollow(this.playerShip, true, 0.08, 0.08);
    this.cameras.main.centerOn(res.spawnPosition.x, res.spawnPosition.y);
    this.wingmanBrain.syncFromPlayerState(this.playerState, this.playerShip);

    const savedOk = saveGameState(this.buildSaveSnapshot());
    const feeMsg = res.quote.isPartialFee
      ? `按余额 25% 扣除 ${res.quote.actualFee} CR`
      : `扣除救援费 ${res.quote.actualFee} CR`;
    const cargoMsg = res.quote.cargoUnitsLost > 0 ? `，货舱未入库货物 ${res.quote.cargoUnitsLost} 单位已弃置` : '';
    eventBus.emit('ui:toast', {
      message: `紧急逃生舱已抵达【${res.destination.name}】（${feeMsg}${cargoMsg}）${savedOk ? ' · 已自动存档' : ''}`,
      level: 'warning',
    });

    const dockStation: StationState | undefined =
      res.destination.dockKind === 'player_base'
        ? (this.playerBaseDirector.getSafeZoneStation() ?? res.destination.station)
        : res.destination.station;
    if (dockStation) {
      this.isDocked = true;
      this.playerShip.stopVelocity();
      eventBus.emit('dock:open', {
        stationId: dockStation.id,
        stationState: dockStation,
        playerState: this.playerState,
        simTimeSec: this.fleetDirector.getSimTimeSec(),
        dockKind: res.destination.dockKind,
        playerBase: this.playerBaseDirector.getBaseState(),
      });
    }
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
    this.playerShip = new ShipEntity(
      this,
      saved?.shipPosition.x ?? 0,
      saved?.shipPosition.y ?? 0,
      this.playerState.shipCells,
      { faction: 'player', hullTier: resolvePlayerHullTier(this.playerState) },
    );
  }

  private setupCameraAndInput(): void {
    const cam = this.cameras.main;
    cam.setZoom(this.targetZoom);
    cam.startFollow(this.playerShip, true, 0.08, 0.08);
    this.input.mouse?.disableContextMenu();
    this.inputManager = new InputManager(this, {
      onCanvasTapWorld: (wx, wy) => {
        this.pendingTapWorld = { x: wx, y: wy };
      },
    });
    this.input.on('wheel', (_p: Phaser.Input.Pointer, _g: unknown[], _dx: number, dy: number) => {
      if (!this.isDocked && !this.isEventPaused) {
        this.targetZoom = Phaser.Math.Clamp(this.targetZoom + (dy > 0 ? -0.1 : 0.1), MIN_ZOOM, MAX_ZOOM);
      }
    });
  }

  private hasOpenDomModal(): boolean {
    return Boolean(document.querySelector('.dock-backdrop.is-open, .starmap-backdrop.is-open, .savemgr-backdrop.is-open, .ambitions-backdrop.is-open, .evmodal-backdrop.is-open'));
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
    const atWar = resolvePlayerFactionStanding(nearest.factionId, this.playerState.reputation, this.playerState.playerDiplomacy) === 'war';
    if (atWar) {
      return { station: nearest, dockKind: 'station', hint: { stationId: nearest.id, stationName: nearest.name, canDock: false, speedTooHigh: false, dockKind: 'station' } };
    }
    const canDock = this.playerShip.getSpeed() <= DOCK_MAX_SPEED;
    return { station: nearest, dockKind: 'station', hint: { stationId: nearest.id, stationName: nearest.name, canDock, speedTooHigh: !canDock, dockKind: 'station' } };
  }

  override update(time: number, delta: number): void {
    const dtSec = Math.min(delta / 1000, 0.05);
    const cam = this.cameras.main;
    const modalOpen = this.isDocked || this.isEventPaused || this.hasOpenDomModal();
    const cmd = this.inputManager.poll(cam, modalOpen);
    const dockCandidate = this.findDockCandidate();

    if (cmd.zoomDelta !== 0 && !modalOpen) {
      this.targetZoom = Phaser.Math.Clamp(this.targetZoom + cmd.zoomDelta, MIN_ZOOM, MAX_ZOOM);
    }
    if (cmd.toggleMap && !this.isDocked && !this.isEventPaused) {
      eventBus.emit('starmap:toggle', undefined);
    }
    if (cmd.cancelModal && modalOpen) {
      eventBus.emit('modal:close-active', undefined);
    }
    if (cmd.modalTabDelta !== 0 && modalOpen) {
      eventBus.emit('modal:tab-step', { delta: cmd.modalTabDelta });
    }
    if (cmd.cycleWingmanOrder && !modalOpen && (this.playerState.wingmen?.length ?? 0) > 0) {
      const idx = WINGMAN_ORDER_CYCLE.indexOf(this.wingmanBrain.getOrder());
      const next = WINGMAN_ORDER_CYCLE[(idx + 1) % WINGMAN_ORDER_CYCLE.length];
      this.wingmanBrain.setOrder(next, this.playerState, this.playerShip);
    }

    const wantDock = cmd.dock || this.dockRequested;
    this.dockRequested = false;
    if (!this.isDocked && !this.isEventPaused && wantDock && dockCandidate && !dockCandidate.hint.canDock && !dockCandidate.hint.speedTooHigh) {
      eventBus.emit('ui:toast', { message: `交战状态：禁止停靠【${dockCandidate.station.name}】，需先在外交面板停战议和`, level: 'warning' });
    }
    if (!this.isDocked && !this.isEventPaused && dockCandidate?.hint.canDock && wantDock) {
      this.isDocked = true;
      this.lastDockedStationName = dockCandidate.station.name;
      this.playerShip.stopVelocity();
      eventBus.emit('dock:open', {
        stationId: dockCandidate.station.id, stationState: dockCandidate.station,
        playerState: this.playerState, simTimeSec: this.fleetDirector.getSimTimeSec(),
        dockKind: dockCandidate.dockKind,
        playerBase: dockCandidate.playerBase ?? this.playerBaseDirector.getBaseState(),
        poiId: dockCandidate.hint.poiId,
      });
    }

    if (!this.isDocked && !this.isEventPaused && !modalOpen) this.updateActiveSpace(time, delta, dtSec, cam, cmd);

    cam.setZoom(Phaser.Math.Linear(cam.zoom, this.targetZoom, Math.min(1, dtSec * 10)));
    this.backdrop.update(cam.scrollX, cam.scrollY);
    this.landmarks.update(dtSec, time, cam, this.playerShip.getVelocity());
    const camCenterX = cam.scrollX + cam.width * 0.5;
    const camCenterY = cam.scrollY + cam.height * 0.5;
    updateStationVisuals(
      this.stationVisuals,
      dtSec,
      time,
      camCenterX,
      camCenterY,
      this.quality25D,
      cam.zoom,
      (factionId) => resolvePlayerFactionStanding(factionId, this.playerState.reputation, this.playerState.playerDiplomacy),
    );
    this.playerBaseDirector.updateZoomScale(cam.zoom);
    this.renderLockReticle(time);

    const coreHp = this.playerShip.getCoreHp();
    const shield = this.playerShip.getShield();
    const heat = this.playerShip.getHeat();
    const stats = this.playerShip.getStats();
    const warehouseCount = Object.values(this.playerState.moduleWarehouse).reduce((sum, n) => sum + n, 0);
    const safeBase = this.playerBaseDirector.getSafeZoneStation();
    const safeStations = safeBase ? [...this.stationVisuals.map((v) => v.state), safeBase] : this.stationVisuals.map((v) => v.state);
    const airspace = getAirspaceStatus(this.playerShip.x, this.playerShip.y, safeStations);

    eventBus.emit('hud:update', {
      credits: this.playerState.credits, stats, usedCargo: getUsedCargoVolume(this.playerState.cargo),
      coreHp: coreHp.hp, coreMaxHp: coreHp.maxHp, warehouseCount, shield: shield.current, maxShield: shield.max,
      heat: heat.current, maxHeat: heat.max, overheated: heat.overheated,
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

  private renderLockReticle(timeMs: number): void {
    this.lockReticleGraphics.clear();
    const target = this.lockedTarget;
    if (!target || target.isDestroyed() || this.playerShip.isDestroyed()) return;
    const r = target.getBoundingRadius() + 12 + Math.sin(timeMs * 0.01) * 3;
    const arm = 10;
    const { x, y } = target;
    this.lockReticleGraphics.lineStyle(2, 0xf43f5e, 0.92);
    for (const [sx, sy] of [[-1, -1], [1, -1], [1, 1], [-1, 1]] as const) {
      this.lockReticleGraphics.lineBetween(x + sx * r, y + sy * r, x + sx * (r - arm), y + sy * r);
      this.lockReticleGraphics.lineBetween(x + sx * r, y + sy * r, x + sx * r, y + sy * (r - arm));
    }
  }

  private updateActiveSpace(
    time: number,
    delta: number,
    dtSec: number,
    cam: Phaser.Cameras.Scene2D.Camera,
    cmd: FlightCommand,
  ): void {
    this.playerState.playTimeSec = (this.playerState.playTimeSec ?? 0) + dtSec;
    const allHostiles = [
      ...this.pirateManager.getShips(),
      ...this.encounterDirector.getHostileShips(),
      ...this.poiDirector.getHostileShips(),
      ...this.playerBaseDirector.getHostileShips(),
    ];
    const convoyShips = [...this.fleetDirector.getActiveConvoyShips(), ...this.poiDirector.getNeutralShips()];
    const canPlayerHarm = (target: ShipEntity) =>
      checkPlayerIff(
        { combatFaction: target.faction, factionId: target.factionId },
        this.playerState.reputation,
        this.playerState.playerDiplomacy,
      );
    const isHostileToPlayer = (target: ShipEntity): boolean => canPlayerHarm(target).canHarm;
    const lockCandidates: Array<{ ship: ShipEntity; meta: LockableTarget }> = [...allHostiles, ...convoyShips]
      .filter((s) => !s.isDestroyed())
      .map((s) => ({
        ship: s,
        meta: { id: s.shipId, x: s.x, y: s.y, isHostile: isHostileToPlayer(s), destroyed: s.isDestroyed() },
      }));

    if (
      this.lockedTarget &&
      (this.lockedTarget.isDestroyed() ||
        !isHostileToPlayer(this.lockedTarget) ||
        Math.hypot(this.lockedTarget.x - this.playerShip.x, this.lockedTarget.y - this.playerShip.y) > LOCK_DROP_RANGE)
    ) {
      this.lockedTarget = null;
    }
    if (this.pendingTapWorld) {
      const pickedId = pickTargetAtWorldPoint(lockCandidates.map((c) => c.meta), this.pendingTapWorld.x, this.pendingTapWorld.y, 76);
      if (pickedId) {
        this.lockedTarget = lockCandidates.find((c) => c.meta.id === pickedId)?.ship ?? null;
      }
      this.pendingTapWorld = null;
    }
    if (cmd.cycleTarget) {
      const nextId = cycleHostileTarget(
        lockCandidates.map((c) => c.meta),
        this.playerShip.x,
        this.playerShip.y,
        LOCK_DROP_RANGE,
        this.lockedTarget?.shipId ?? null,
      );
      this.lockedTarget = nextId ? (lockCandidates.find((c) => c.meta.id === nextId)?.ship ?? null) : null;
      if (this.lockedTarget) {
        eventBus.emit('ui:toast', { message: '已锁定敌对目标', level: 'info' });
      }
    }

    const autoAimEnabled = this.inputManager.isAutoAimEnabled();
    const hostileShipsForAuto = lockCandidates.filter((c) => c.meta.isHostile).map((c) => c.ship);
    const autoTarget = autoAimEnabled ? this.findAutoAimTarget(hostileShipsForAuto) : null;
    const activeTarget = this.lockedTarget ?? autoTarget;
    const aimWorld = cmd.mouseAimWorld ?? { x: this.playerShip.x + Math.sin(this.playerShip.rotation) * 300, y: this.playerShip.y - Math.cos(this.playerShip.rotation) * 300 };

    if (!this.playerShip.isDestroyed()) {
      const mouseAimAngle = cmd.mouseAimWorld
        ? Math.atan2(cmd.mouseAimWorld.y - this.playerShip.y, cmd.mouseAimWorld.x - this.playerShip.x) + Math.PI / 2
        : undefined;
      const lockedAngle = this.lockedTarget
        ? Math.atan2(this.lockedTarget.y - this.playerShip.y, this.lockedTarget.x - this.playerShip.x) + Math.PI / 2
        : undefined;
      const autoAngle = autoTarget
        ? Math.atan2(autoTarget.y - this.playerShip.y, autoTarget.x - this.playerShip.x) + Math.PI / 2
        : undefined;
      const resolvedAim = resolveAimMode({
        activeInput: cmd.activeInput,
        rightStick: cmd.rightStick,
        mouseAimAngle,
        lockedTargetAngle: lockedAngle,
        autoAimEnabled,
        autoAimAngle: autoAngle,
      });

      const steerPoint =
        resolvedAim.angle !== undefined
          ? {
              x: this.playerShip.x + Math.sin(resolvedAim.angle) * 400,
              y: this.playerShip.y - Math.cos(resolvedAim.angle) * 400,
            }
          : aimWorld;
      const usePointerAim =
        resolvedAim.mode === 'manual' ||
        (resolvedAim.mode === 'target' && !cmd.turnLeft && !cmd.turnRight && !cmd.rightStick.active);

      const input: ShipControlInput = {
        thrustForward: cmd.thrustForward,
        thrustReverse: cmd.thrustReverse,
        brake: cmd.brake,
        turnLeft: cmd.turnLeft,
        turnRight: cmd.turnRight,
        aimWorldX: steerPoint.x,
        aimWorldY: steerPoint.y,
        usePointerAim,
        touchThrustX: cmd.controlScheme === 'directional' ? cmd.moveX : undefined,
        touchThrustY: cmd.controlScheme === 'directional' ? cmd.moveY : undefined,
        touchThrottle: cmd.controlScheme === 'directional' ? cmd.throttle : 0,
      };
      const simSecNow = this.fleetDirector.getSimTimeSec();
      const shieldScale = getActiveModifierTotals(this.playerState, simSecNow).shieldRechargeMultiplier;
      this.playerShip.updateFlight(dtSec, input, shieldScale);
      this.playerState.shipCells = this.playerShip.getCells();
      if (cmd.fire || (autoAimEnabled && Boolean(activeTarget))) {
        this.combatManager.fireShipWeapons(this.playerShip, time, activeTarget, { autoTargets: hostileShipsForAuto });
      } else {
        this.combatManager.fireShipWeapons(this.playerShip, time, activeTarget, {
          autoTargets: hostileShipsForAuto,
          onlyAutoTurrets: true,
        });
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
    this.pirateManager.update(
      dtSec, delta, time, this.playerShip, this.combatManager, defenseStations,
      convoyShips, this.fleetDirector.getSectorUnrest(),
    );
    this.encounterDirector.update(dtSec, time, simTimeSec, this.playerShip, this.playerState, this.combatManager);
    this.poiDirector.update(dtSec, time, simTimeSec, this.playerShip, this.playerState, stationStates, PLAYER_BASE_COORDS, this.combatManager, this.salvageManager);
    this.playerBaseDirector.update(dtSec, time, this.playerShip, this.playerState, stationStates, this.combatManager);
    this.fleetDirector.update(
      dtSec, time, this.playerShip, allHostiles, this.combatManager, this.salvageManager, applyStations, this.playerState,
      { pois: this.poiDirector.getPois(), playerBase: this.playerBaseDirector.getBaseState() },
    );
    const updatedConvoyShips = [...this.fleetDirector.getActiveConvoyShips(), ...this.poiDirector.getNeutralShips()];
    const wingmen = this.wingmanBrain.getShips();
    const diplomacy = this.fleetDirector.getDiplomacyStandings();
    const isPairHostile = (a: ShipEntity, b: ShipEntity): boolean => {
      const facA = a.faction === 'pirate' ? 'pirate' : a.faction === 'player' || a.faction === 'wingman' ? 'player' : a.factionId;
      const facB = b.faction === 'pirate' ? 'pirate' : b.faction === 'player' || b.faction === 'wingman' ? 'player' : b.factionId;
      const aggroPlayer =
        facA === 'player' || facB === 'player'
          ? this.fleetDirector.isShipAggroPlayer(a.shipId) || this.fleetDirector.isShipAggroPlayer(b.shipId)
          : false;
      return isHostilePair(facA, facB, diplomacy, {
        playerReputation: this.playerState.reputation,
        playerDiplomacy: this.playerState.playerDiplomacy,
        aggroPlayer,
      });
    };

    if (this.undockBufferSec > 0 && !this.playerShip.isDestroyed()) {
      this.undockBufferSec = Math.max(0, this.undockBufferSec - dtSec);
      for (const other of [...updatedConvoyShips, ...wingmen]) {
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
        this.inputManager.triggerRumble(110, 0.25, 0.45);
        this.playerState.totalKills = (this.playerState.totalKills ?? 0) + 1;
        if (this.encounterDirector.handleHostileDestroyed(pirate, this.playerState, this.salvageManager)) return;
        if (this.poiDirector.handleShipDestroyed(pirate, this.playerState, this.salvageManager, simTimeSec)) return;
        if (this.playerBaseDirector.handleHostileDestroyed(pirate, this.salvageManager)) return;
        const modTotals = getActiveModifierTotals(this.playerState, simTimeSec);
        const lootTier = this.pirateManager.getPirateLootTier(pirate);
        const clan = this.pirateManager.getPirateClan(pirate);
        this.salvageManager.spawnPirateCoreLoot(pirate.x, pirate.y, lootTier, clan);
        if (modTotals.rareDropMultiplier > 1) {
          this.salvageManager.spawnPirateCoreLoot(pirate.x + 18, pirate.y - 18, lootTier, clan);
        }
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
        eventBus.emit('ui:toast', {
          message: clan ? `击毁【${clan.tag}】海盗！专属战利品与残骸已散落` : '击毁海盗船！残骸已散落太空',
          level: 'success',
        });
      },
      onShipDamaged: (target: ShipEntity, attackerFaction: import('../../core/types').CombatFaction) => {
        if (target === this.playerShip) {
          this.eventSession.notePlayerDamaged();
          this.inputManager.triggerRumble(90, 0.3, 0.5);
        }
        this.fleetDirector.handleShipDamaged(target, attackerFaction, this.playerState);
        if (attackerFaction === 'player') this.wingmanBrain.recordPlayerHit(target, isHostileToPlayer);
      },
      onConvoyShipDestroyed: (ship: ShipEntity, attackerFaction?: import('../../core/types').CombatFaction, attackerFactionId?: string) => {
        if (this.poiDirector.handleShipDestroyed(ship, this.playerState, this.salvageManager, simTimeSec)) return;
        this.fleetDirector.handleConvoyShipDestroyed(ship, this.salvageManager, this.playerState, attackerFaction, attackerFactionId);
      },
      onWingmanDestroyed: (ship: ShipEntity) => this.wingmanBrain.handleWingmanDestroyed(ship, this.playerState),
      onPlayerDestroyed: () => {
        this.preCrashShipCells = this.playerState.shipCells.map((c) => ({ ...c }));
        const stationsNow = this.stationVisuals.map((v) => v.state);
        const quote = calculateEscapeQuote(
          this.playerState,
          stationsNow,
          this.playerShip.x,
          this.playerShip.y,
          this.playerBaseDirector.getBaseState(),
          this.preCrashShipCells,
        );
        this.playerState.shipCells = [];
        eventBus.emit('player:destroyed', {
          destroyedPirates: this.pirateManager.getDestroyedCount(),
          collectedModules: this.salvageManager.getCollectedModuleCount(),
          credits: this.playerState.credits,
          escapePod: {
            fee: quote.actualFee,
            nominalFee: quote.nominalFee,
            isPartialFee: quote.isPartialFee,
            cargoUnitsLost: quote.cargoUnitsLost,
            destinationName: quote.destination.name,
          },
        });
      },
    };

    const isFactionHostile = (facA: string, facB: string): boolean =>
      isHostilePair(facA, facB, diplomacy, {
        playerReputation: this.playerState.reputation,
        playerDiplomacy: this.playerState.playerDiplomacy,
      });
    this.wingmanBrain.update(dtSec, time, this.playerShip, this.playerState, aimWorld.x, aimWorld.y, allHostiles, updatedConvoyShips, this.combatManager, isHostileToPlayer, this.lockedTarget);
    this.droneManager.update(dtSec, time, [this.playerShip, ...allHostiles, ...updatedConvoyShips, ...wingmen], this.combatManager, isPairHostile);
    this.combatManager.update(dtSec, delta, this.playerShip, allHostiles, combatCallbacks, updatedConvoyShips, wingmen, time, isPairHostile, canPlayerHarm, isFactionHostile);
    this.stationDefense.update(
      delta, time, defenseStations, [this.playerShip, ...allHostiles, ...updatedConvoyShips, ...wingmen],
      this.combatManager, combatCallbacks, diplomacy, this.playerState.reputation, (id) => this.fleetDirector.isShipAggroPlayer(id), this.playerState.playerDiplomacy,
    );
    this.eventSession.update(dtSec, allHostiles);
    const npcSiegeHits = this.stationDefense.resolveFactionStationSiege(stationStates, this.combatManager, diplomacy);
    this.fleetDirector.applyNpcSiegeHits(npcSiegeHits, applyStations);
    const besiegedStations = this.stationDefense.resolvePlayerSiege(
      time,
      this.stationVisuals.map((v) => v.state),
      this.combatManager,
      this.playerState,
      (station, waveIndex, shipCount) => this.fleetDirector.spawnStationDefenseFleet(station, waveIndex, shipCount),
    );
    if (besiegedStations) {
      applyStations(besiegedStations);
      this.fleetDirector.replaceStations(besiegedStations);
    }

    const ownConvoy = this.playerBaseDirector.getOwnConvoyShip();
    const camCenterX = cam.scrollX + cam.width * 0.5;
    const camCenterY = cam.scrollY + cam.height * 0.5;
    const allVisualShips = ownConvoy
      ? [this.playerShip, ...allHostiles, ...updatedConvoyShips, ownConvoy, ...wingmen]
      : [this.playerShip, ...allHostiles, ...updatedConvoyShips, ...wingmen];
    for (const s of allVisualShips) {
      if (s.isDestroyed()) continue;
      s.update25DParallax(camCenterX, camCenterY, this.quality25D);
      const isPirate = s.faction === 'pirate';
      const standing = isPirate
        ? 'war'
        : this.fleetDirector.isShipAggroPlayer(s.shipId)
          ? 'hostile'
          : s.factionId === 'black_market'
            ? 'neutral'
            : resolvePlayerFactionStanding(s.factionId, this.playerState.reputation, this.playerState.playerDiplomacy);
      s.syncStandingVisual(standing, cam.zoom, isPirate);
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

    this.salvageManager.update(dtSec, time, this.playerShip, this.playerState, cmd.magnetBoost);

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
