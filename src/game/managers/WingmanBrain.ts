import Phaser from 'phaser';
import { eventBus } from '../../core/eventBus';
import { UPKEEP_INTERVAL_SEC, settleWingmenPayroll } from '../../core/tavern';
import type { PlayerState, WingmanOrder, WingmanState } from '../../core/types';
import { ShipEntity } from '../entities/ShipEntity';
import type { CombatManager } from './CombatManager';

const PLAYER_KEEP_OUT = 110;
const SIBLING_KEEP_OUT = 85;
const HARD_REPEL_DIST = 80;
const FIRE_RANGE = 490;

const ORDER_LABEL: Record<WingmanOrder, string> = {
  escort: '护航编队',
  focus: '集火目标',
  guard: '原地警戒',
};

interface WingmanRuntime {
  id: string;
  entity: ShipEntity;
  guardX: number;
  guardY: number;
}

export class WingmanBrain {
  private readonly scene: Phaser.Scene;
  private readonly active = new Map<string, WingmanRuntime>();
  private currentOrder: WingmanOrder = 'escort';
  private lastPlayerHitTarget: ShipEntity | null = null;
  private payrollElapsedSec = 0;

  constructor(scene: Phaser.Scene) {
    this.scene = scene;
  }

  setOrder(order: WingmanOrder, playerState: PlayerState, playerShip: ShipEntity): void {
    this.currentOrder = order;
    playerState.wingmanOrder = order;
    if (order === 'guard') {
      for (const rt of this.active.values()) {
        rt.guardX = rt.entity.isDestroyed() ? playerShip.x : rt.entity.x;
        rt.guardY = rt.entity.isDestroyed() ? playerShip.y : rt.entity.y;
      }
    }
    eventBus.emit('ui:toast', { message: `僚机指令已切换：${ORDER_LABEL[order]}`, level: 'info' });
  }

  syncFromPlayerState(playerState: PlayerState, playerShip: ShipEntity): void {
    if (playerState.wingmanOrder) this.currentOrder = playerState.wingmanOrder;
    const roster = playerState.wingmen ?? [];
    const rosterIds = new Set(roster.map((w) => w.id));

    for (const [id, rt] of [...this.active.entries()]) {
      if (!rosterIds.has(id) || rt.entity.isDestroyed()) {
        rt.entity.destroy();
        this.active.delete(id);
      }
    }

    roster.forEach((wm, idx) => {
      const existing = this.active.get(wm.id);
      if (existing) {
        if (JSON.stringify(existing.entity.getCells()) !== JSON.stringify(wm.shipCells)) {
          existing.entity.setCells(wm.shipCells);
        }
        return;
      }
      const angle = (idx / Math.max(1, roster.length)) * Math.PI * 2 + Math.PI * 0.75;
      const sx = playerShip.x + Math.cos(angle) * 145;
      const sy = playerShip.y + Math.sin(angle) * 145;
      const entity = new ShipEntity(this.scene, sx, sy, wm.shipCells, {
        faction: 'wingman',
        label: wm.callsign,
        labelColor: '#67e8f9',
      });
      this.active.set(wm.id, { id: wm.id, entity, guardX: sx, guardY: sy });
    });
  }

  update(
    dtSec: number,
    nowMs: number,
    playerShip: ShipEntity,
    playerState: PlayerState,
    aimWorldX: number,
    aimWorldY: number,
    pirates: readonly ShipEntity[],
    convoyShips: readonly ShipEntity[],
    combat: CombatManager,
    isHostileToPlayer?: (ship: ShipEntity) => boolean,
    lockedTarget?: ShipEntity | null,
  ): void {
    this.syncFromPlayerState(playerState, playerShip);
    const roster = playerState.wingmen ?? [];
    if (roster.length === 0) {
      this.payrollElapsedSec = 0;
      return;
    }

    this.payrollElapsedSec += dtSec;
    if (this.payrollElapsedSec >= UPKEEP_INTERVAL_SEC) {
      this.payrollElapsedSec = 0;
      this.processPayroll(playerState, playerShip);
    }

    const updatedRoster = playerState.wingmen ?? [];
    const hostileFn = isHostileToPlayer ?? ((c: ShipEntity) => this.isHostileTarget(c, pirates));
    if (this.lastPlayerHitTarget && !hostileFn(this.lastPlayerHitTarget)) {
      this.lastPlayerHitTarget = null;
    }
    const enemies = [...pirates, ...convoyShips.filter((c) => !c.isDestroyed() && hostileFn(c))];
    const livingRuntimes = updatedRoster
      .map((wm, idx) => ({ wm, idx, rt: this.active.get(wm.id) }))
      .filter((item): item is { wm: WingmanState; idx: number; rt: WingmanRuntime } => Boolean(item.rt && !item.rt.entity.isDestroyed()));

    const focusTarget = lockedTarget && !lockedTarget.isDestroyed() && hostileFn(lockedTarget) ? lockedTarget : null;
    for (const { wm, idx, rt } of livingRuntimes) {
      this.applyAntiClumpSeparation(rt.entity, playerShip, livingRuntimes.map((l) => l.rt.entity), dtSec);
      this.steerWingman(rt, wm, idx, livingRuntimes.length, dtSec, nowMs, playerShip, aimWorldX, aimWorldY, enemies, combat, focusTarget);
      wm.shipCells = rt.entity.getCells();
    }
  }

  private isHostileTarget(ship: ShipEntity, pirates: readonly ShipEntity[]): boolean {
    return ship.faction === 'pirate' || pirates.includes(ship) || ship === this.lastPlayerHitTarget;
  }

  private processPayroll(playerState: PlayerState, playerShip: ShipEntity): void {
    const res = settleWingmenPayroll(playerState);
    playerState.credits = res.playerState.credits;
    playerState.wingmen = res.playerState.wingmen;
    if (res.totalPaid > 0) {
      eventBus.emit('ui:toast', { message: `已发放僚机周期佣金 -${res.totalPaid} CR`, level: 'info' });
    }
    for (const w of res.warned) {
      eventBus.emit('ui:toast', { message: `资金不足，拖欠 ${w.callsign} 薪金！士气大幅下降`, level: 'warning' });
    }
    for (const d of res.deserted) {
      eventBus.emit('ui:toast', { message: `${d.callsign} 因连续欠薪士气崩盘，脱离编队！`, level: 'danger' });
    }
    if (res.deserted.length > 0) this.syncFromPlayerState(playerState, playerShip);
  }

  private applyAntiClumpSeparation(ship: ShipEntity, playerShip: ShipEntity, siblings: readonly ShipEntity[], dtSec: number): void {
    let repX = 0;
    let repY = 0;
    const checkNeighbor = (ox: number, oy: number, minDist: number): void => {
      const dx = ship.x - ox;
      const dy = ship.y - oy;
      const d = Math.hypot(dx, dy);
      if (d > 1e-3 && d < minDist) {
        const push = ((minDist - d) / minDist) * (d < HARD_REPEL_DIST ? 460 : 220);
        repX += (dx / d) * push;
        repY += (dy / d) * push;
      }
    };

    if (!playerShip.isDestroyed()) checkNeighbor(playerShip.x, playerShip.y, PLAYER_KEEP_OUT);
    for (const other of siblings) {
      if (other !== ship && !other.isDestroyed()) checkNeighbor(other.x, other.y, SIBLING_KEEP_OUT);
    }
    if (repX !== 0 || repY !== 0) ship.applyImpulse(repX * dtSec, repY * dtSec);
  }

  private pickTarget(
    wm: WingmanState,
    ship: ShipEntity,
    playerShip: ShipEntity,
    aimWorldX: number,
    aimWorldY: number,
    enemies: readonly ShipEntity[],
    focusTarget: ShipEntity | null,
  ): ShipEntity | null {
    const detectRange = wm.personality === 'aggressive' ? 880 : wm.personality === 'defensive' ? 620 : 740;
    if (this.currentOrder === 'focus') {
      if (focusTarget && Math.hypot(focusTarget.x - ship.x, focusTarget.y - ship.y) < 1200) {
        return focusTarget;
      }
      if (this.lastPlayerHitTarget && !this.lastPlayerHitTarget.isDestroyed() && Math.hypot(this.lastPlayerHitTarget.x - ship.x, this.lastPlayerHitTarget.y - ship.y) < 1100) {
        return this.lastPlayerHitTarget;
      }
      let bestAim: ShipEntity | null = null;
      let bestAimDist = 900;
      for (const e of enemies) {
        if (e.isDestroyed()) continue;
        const dAim = Math.hypot(e.x - aimWorldX, e.y - aimWorldY);
        if (dAim < bestAimDist) { bestAimDist = dAim; bestAim = e; }
      }
      if (bestAim) return bestAim;
    }

    let best: ShipEntity | null = null;
    let bestScore = detectRange;
    for (const e of enemies) {
      if (e.isDestroyed()) continue;
      const refX = wm.personality === 'defensive' ? playerShip.x : ship.x;
      const refY = wm.personality === 'defensive' ? playerShip.y : ship.y;
      const d = Math.hypot(e.x - refX, e.y - refY);
      if (d < bestScore) { bestScore = d; best = e; }
    }
    return best;
  }

  private steerWingman(
    rt: WingmanRuntime,
    wm: WingmanState,
    idx: number,
    total: number,
    dtSec: number,
    nowMs: number,
    playerShip: ShipEntity,
    aimWorldX: number,
    aimWorldY: number,
    enemies: readonly ShipEntity[],
    combat: CombatManager,
    focusTarget: ShipEntity | null,
  ): void {
    const ship = rt.entity;
    const target = this.pickTarget(wm, ship, playerShip, aimWorldX, aimWorldY, enemies, focusTarget);

    if (this.currentOrder === 'guard') {
      const distAnchor = Math.hypot(rt.guardX - ship.x, rt.guardY - ship.y);
      const aimX = target ? target.x : rt.guardX;
      const aimY = target ? target.y : rt.guardY;
      ship.updateFlight(dtSec, {
        thrustForward: distAnchor > 85, thrustReverse: false, brake: distAnchor <= 85 && ship.getSpeed() > 30,
        turnLeft: false, turnRight: false, aimWorldX: aimX, aimWorldY: aimY, usePointerAim: true,
      });
      if (target) {
        const d = Math.hypot(target.x - ship.x, target.y - ship.y);
        const diff = Math.abs(Phaser.Math.Angle.Wrap(Math.atan2(target.y - ship.y, target.x - ship.x) + Math.PI / 2 - ship.rotation));
        if (d <= FIRE_RANGE && diff <= 0.36) combat.fireShipWeapons(ship, nowMs);
      }
      return;
    }

    if (target) {
      const d = Math.hypot(target.x - ship.x, target.y - ship.y);
      const idealMin = wm.personality === 'aggressive' ? 190 : 250;
      const idealMax = wm.personality === 'aggressive' ? 310 : 370;
      const diff = Math.abs(Phaser.Math.Angle.Wrap(Math.atan2(target.y - ship.y, target.x - ship.x) + Math.PI / 2 - ship.rotation));
      ship.updateFlight(dtSec, {
        thrustForward: d > idealMax, thrustReverse: d < idealMin,
        brake: d >= idealMin && d <= idealMax && ship.getSpeed() > 110,
        turnLeft: false, turnRight: false, aimWorldX: target.x, aimWorldY: target.y, usePointerAim: true,
      });
      if (d <= FIRE_RANGE && diff <= 0.36) combat.fireShipWeapons(ship, nowMs);
      return;
    }

    const offsetAngle = playerShip.rotation + Math.PI * 0.65 + (idx - (total - 1) * 0.5) * 0.9;
    const formX = playerShip.x + Math.cos(offsetAngle) * 165;
    const formY = playerShip.y + Math.sin(offsetAngle) * 165;
    const distForm = Math.hypot(formX - ship.x, formY - ship.y);
    ship.updateFlight(dtSec, {
      thrustForward: distForm > 75, thrustReverse: false, brake: distForm <= 75 && ship.getSpeed() > 45,
      turnLeft: false, turnRight: false, aimWorldX: distForm > 85 ? formX : aimWorldX, aimWorldY: distForm > 85 ? formY : aimWorldY, usePointerAim: true,
    });
  }

  recordPlayerHit(target: ShipEntity, isHostileToPlayer?: (ship: ShipEntity) => boolean): void {
    if (isHostileToPlayer && !isHostileToPlayer(target)) return;
    if (target.faction === 'pirate' || target.faction === 'convoy') this.lastPlayerHitTarget = target;
  }

  handleWingmanDestroyed(ship: ShipEntity, playerState: PlayerState): void {
    for (const [id, rt] of this.active.entries()) {
      if (rt.entity !== ship) continue;
      const lost = playerState.wingmen?.find((w) => w.id === id);
      rt.entity.destroy();
      this.active.delete(id);
      playerState.wingmen = (playerState.wingmen ?? []).filter((w) => w.id !== id);
      eventBus.emit('ui:toast', { message: `僚机 ${lost?.callsign ?? id} 已被击毁！`, level: 'danger' });
      break;
    }
  }

  getShips(): ShipEntity[] {
    const out: ShipEntity[] = [];
    for (const rt of this.active.values()) if (!rt.entity.isDestroyed()) out.push(rt.entity);
    return out;
  }

  getOrder(): WingmanOrder { return this.currentOrder; }

  destroy(): void {
    for (const rt of this.active.values()) rt.entity.destroy();
    this.active.clear();
    this.lastPlayerHitTarget = null;
  }
}
