import {
  getEventCatalog,
  pickNextNarrativeEvent,
  pruneExpiredModifiers,
  resolveEventChoice,
} from '../../core/eventEngine';
import { eventBus } from '../../core/eventBus';
import {
  declareWarOnFaction,
  donateToFaction,
  formMilitaryAlliance,
  instigateFactionConflict,
  negotiatePeaceWithFaction,
  requestAlliedPatrol,
  signTradePact,
} from '../../core/playerDiplomacy';
import type {
  NarrativeEventDefinition,
  PlayerDiplomacyActionPayload,
  PlayerState,
} from '../../core/types';
import type { FleetDirector } from '../FleetDirector';
import type { ShipEntity } from '../entities/ShipEntity';
import type { PirateManager } from './PirateManager';
import type { WingmanBrain } from './WingmanBrain';

const EVENT_MIN_INTERVAL_SEC = 90;
const EVENT_MAX_INTERVAL_SEC = 150;
const SCAN_COOLDOWN_SEC = 60;

export interface EventSessionHost {
  getPlayerState(): PlayerState;
  setPlayerState(next: PlayerState): void;
  getPlayerShip(): ShipEntity;
  getFleetDirector(): FleetDirector;
  getPirateManager(): PirateManager;
  getWingmanBrain(): WingmanBrain;
  getExtraStarMapData(): { pois?: import('../../core/types').PoiState[]; playerBase?: import('../../core/types').PlayerBaseState };
  isDockedOrDead(): boolean;
  setEventPaused(paused: boolean): void;
  checkAmbitions(): void;
}

export class EventSessionManager {
  private readonly host: EventSessionHost;
  private readonly recentEventIds: string[] = [];
  private activeEvent: NarrativeEventDefinition | null = null;
  private nextEventCountdownSec = 95;
  private lastScanSec = -999;
  private lastDamageAtSec = -999;
  private elapsedSec = 0;

  constructor(host: EventSessionHost) {
    this.host = host;
    this.resetTimer();
  }

  private resetTimer(): void {
    this.nextEventCountdownSec =
      EVENT_MIN_INTERVAL_SEC + Math.random() * (EVENT_MAX_INTERVAL_SEC - EVENT_MIN_INTERVAL_SEC);
  }

  notePlayerDamaged(): void {
    this.lastDamageAtSec = this.elapsedSec;
  }

  update(dtSec: number, hostiles: readonly ShipEntity[]): void {
    this.elapsedSec += dtSec;
    const simTimeSec = this.host.getFleetDirector().getSimTimeSec();
    const curPlayer = this.host.getPlayerState();
    const pruned = pruneExpiredModifiers(curPlayer, simTimeSec);
    if (pruned !== curPlayer) this.host.setPlayerState(pruned);

    if (this.activeEvent || this.host.isDockedOrDead()) return;

    this.nextEventCountdownSec -= dtSec;
    if (this.nextEventCountdownSec > 0) return;

    const playerShip = this.host.getPlayerShip();
    const inCombat =
      this.elapsedSec - this.lastDamageAtSec < 4 ||
      hostiles.some((h) => !h.isDestroyed() && Math.hypot(h.x - playerShip.x, h.y - playerShip.y) <= 520);
    if (inCombat) {
      this.nextEventCountdownSec = 8;
      return;
    }

    this.resetTimer();
    this.triggerEvent('space');
  }

  triggerScanRequest(): void {
    if (this.activeEvent || this.host.isDockedOrDead()) return;
    if (this.elapsedSec - this.lastScanSec < SCAN_COOLDOWN_SEC) {
      const left = Math.ceil(SCAN_COOLDOWN_SEC - (this.elapsedSec - this.lastScanSec));
      eventBus.emit('ui:toast', { message: `深空加密频段扫描冷却中（剩余 ${left} 秒）`, level: 'info' });
      return;
    }
    this.lastScanSec = this.elapsedSec;
    this.resetTimer();
    this.triggerEvent('space');
  }

  private triggerEvent(context: 'space' | 'dock'): void {
    const player = this.host.getPlayerState();
    const picked = pickNextNarrativeEvent(player, context, this.recentEventIds);
    if (!picked) return;
    this.activeEvent = picked;
    this.recentEventIds.push(picked.id);
    if (this.recentEventIds.length > 8) this.recentEventIds.shift();
    this.host.setEventPaused(true);
    eventBus.emit('narrative-event:open', { event: picked, playerState: player });
  }

  handleChoice(eventId: string, optionId: string): void {
    const ev = this.activeEvent ?? getEventCatalog().find((e) => e.id === eventId) ?? null;
    if (!ev || ev.id !== eventId) {
      this.activeEvent = null;
      this.host.setEventPaused(false);
      return;
    }

    const fleetDirector = this.host.getFleetDirector();
    const simTimeSec = fleetDirector.getSimTimeSec();
    const res = resolveEventChoice(
      this.host.getPlayerState(),
      fleetDirector.getWorldState(),
      ev,
      optionId,
      simTimeSec,
    );
    if (!res.success) {
      eventBus.emit('ui:toast', { message: res.reason ?? '无法选择该项', level: 'warning' });
      return;
    }

    this.activeEvent = null;
    this.host.setEventPaused(false);
    this.host.setPlayerState(res.playerState);
    fleetDirector.setWorldState(res.world);

    const playerShip = this.host.getPlayerShip();
    if (res.spawnPirateAmbush > 0) {
      this.host.getPirateManager().spawnAmbushNear(playerShip.x, playerShip.y, res.spawnPirateAmbush);
    }
    if (res.spawnWingmanBlueprintId) {
      this.host.getWingmanBrain().syncFromPlayerState(res.playerState, playerShip);
    }

    eventBus.emit('world:news', res.newsEvent);
    eventBus.emit('ui:toast', {
      message: res.outcomeText,
      level: res.triggeredRisk || res.spawnPirateAmbush > 0 ? 'warning' : 'success',
    });
    for (const wev of res.extraWorldEvents) {
      if (wev.type === 'war_declared') {
        eventBus.emit('world:news', {
          id: `evwar_${Date.now()}`,
          stationId: wev.factionA,
          stationName: '星域外交',
          title: '派系宣战',
          headline: wev.headline,
          direction: 'surge',
        });
      }
    }
    fleetDirector.pushStarMapSnapshot(playerShip, res.playerState, this.host.getExtraStarMapData());
    this.host.checkAmbitions();
  }

  handleDiplomacyAction(payload: PlayerDiplomacyActionPayload): void {
    const fleetDirector = this.host.getFleetDirector();
    const simTimeSec = fleetDirector.getSimTimeSec();
    const player = this.host.getPlayerState();
    const world = fleetDirector.getWorldState();

    if (payload.action === 'instigate') {
      const res = instigateFactionConflict(player, world, payload.factionA, payload.factionB);
      if (!res.success) {
        eventBus.emit('ui:toast', { message: res.reason ?? '挑拨行动失败', level: 'warning' });
        return;
      }
      this.host.setPlayerState(res.playerState);
      fleetDirector.setWorldState(res.world);
      const firstEv = res.events[0];
      const newsText =
        firstEv && 'headline' in firstEv ? firstEv.headline : `匿名假情报流出，双方关系急剧恶化（-32）。`;
      eventBus.emit('world:news', {
        id: `instigate_${Date.now()}`,
        stationId: payload.factionA,
        stationName: '情报战线',
        title: res.events.length > 0 ? '派系宣战' : '暗中挑拨',
        headline: newsText,
        direction: 'surge',
      });
      eventBus.emit('ui:toast', { message: newsText, level: res.events.length > 0 ? 'warning' : 'success' });
      this.syncAfterDiplomacy(res.playerState);
      return;
    }

    let actionRes;
    switch (payload.action) {
      case 'declare_war':
        actionRes = declareWarOnFaction(player, payload.factionId, simTimeSec);
        break;
      case 'negotiate_peace':
        actionRes = negotiatePeaceWithFaction(player, payload.factionId, simTimeSec);
        if (actionRes.success) fleetDirector.clearFactionAggro(payload.factionId);
        break;
      case 'donate_credits':
        actionRes = donateToFaction(player, payload.factionId, 'credits');
        break;
      case 'donate_commodity':
        actionRes = donateToFaction(player, payload.factionId, 'commodity', payload.commodityId);
        break;
      case 'sign_trade_pact':
        actionRes = signTradePact(player, payload.factionId);
        break;
      case 'form_alliance':
        actionRes = formMilitaryAlliance(player, payload.factionId);
        break;
      case 'call_support':
        actionRes = requestAlliedPatrol(player, payload.factionId, simTimeSec);
        if (actionRes.success) {
          const ship = this.host.getPlayerShip();
          fleetDirector.spawnAlliedPatrolSquad(payload.factionId, ship.x, ship.y);
        }
        break;
    }

    if (!actionRes.success) {
      eventBus.emit('ui:toast', { message: actionRes.reason ?? '外交操作无法执行', level: 'warning' });
      return;
    }

    this.host.setPlayerState(actionRes.playerState);
    if (actionRes.newsEvent) {
      eventBus.emit('world:news', actionRes.newsEvent);
      eventBus.emit('ui:toast', {
        message: actionRes.newsEvent.headline,
        level: payload.action === 'declare_war' ? 'warning' : 'success',
      });
    }
    this.syncAfterDiplomacy(actionRes.playerState);
  }

  private syncAfterDiplomacy(nextPlayer: PlayerState): void {
    const fleetDirector = this.host.getFleetDirector();
    const world = fleetDirector.getWorldState();
    const matrix = world.sim.diplomacyMatrix ?? {};
    fleetDirector.pushStarMapSnapshot(this.host.getPlayerShip(), nextPlayer, this.host.getExtraStarMapData());
    eventBus.emit('dock:diplomacy-sync', {
      playerState: nextPlayer,
      diplomacyMatrix: matrix,
      simTimeSec: fleetDirector.getSimTimeSec(),
    });
    this.host.checkAmbitions();
  }

  destroy(): void {
    this.activeEvent = null;
  }
}
