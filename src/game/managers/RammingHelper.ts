import { shipGridToWorld, worldToShipGrid } from '../../core/shipGrid';
import { calculateRamDamage } from '../../core/shipSystems';
import { TILE_SIZE, type CombatFaction } from '../../core/types';
import type { ShipEntity } from '../entities/ShipEntity';

const RAM_COOLDOWN_MS = 450;
const SOFT_PUSH_COOLDOWN_MS = 140;

export type RamImpactHandler = (
  target: ShipEntity,
  gx: number,
  gy: number,
  damage: number,
  attackerFaction: CombatFaction,
  contactX: number,
  contactY: number,
) => void;

function findNearestCell(ship: ShipEntity, worldX: number, worldY: number): { gx: number; gy: number } {
  const raw = worldToShipGrid(ship.x, ship.y, ship.rotation, worldX, worldY, TILE_SIZE);
  const cells = ship.getCells();
  if (cells.length === 0) return raw;
  if (cells.some((c) => c.gx === raw.gx && c.gy === raw.gy)) return raw;

  let best = cells[0];
  let bestDist = Number.POSITIVE_INFINITY;
  for (const c of cells) {
    const pos = shipGridToWorld(ship.x, ship.y, ship.rotation, c.gx, c.gy, TILE_SIZE);
    const d = Math.hypot(pos.x - worldX, pos.y - worldY);
    if (d < bestDist) {
      bestDist = d;
      best = c;
    }
  }
  return { gx: best.gx, gy: best.gy };
}

export class RammingHelper {
  private readonly cooldowns = new Map<string, number>();

  resolveCollisions(
    nowMs: number,
    playerShip: ShipEntity,
    pirates: readonly ShipEntity[],
    convoyShips: readonly ShipEntity[],
    wingmen: readonly ShipEntity[],
    isHostilePairFn: (a: ShipEntity, b: ShipEntity) => boolean,
    onImpact: RamImpactHandler,
  ): void {
    const checkPair = (a: ShipEntity, b: ShipEntity): void => {
      if (a.isDestroyed() || b.isDestroyed()) return;
      const dx = b.x - a.x;
      const dy = b.y - a.y;
      const dist = Math.hypot(dx, dy);
      const hitRadius = (a.getBoundingRadius() + b.getBoundingRadius()) * 0.72;
      if (dist > hitRadius) return;

      const pairKey = a.shipId < b.shipId ? `${a.shipId}:${b.shipId}` : `${b.shipId}:${a.shipId}`;
      if (nowMs < (this.cooldowns.get(pairKey) ?? 0)) return;

      const nx = dist > 1e-4 ? dx / dist : 1;
      const ny = dist > 1e-4 ? dy / dist : 0;
      const va = a.getVelocity();
      const vb = b.getVelocity();
      const rvx = va.x - vb.x;
      const rvy = va.y - vb.y;
      const closingSpeed = rvx * nx + rvy * ny;
      const relSpeed = Math.max(closingSpeed, Math.hypot(rvx, rvy) * 0.75);

      const statsA = a.getStats();
      const statsB = b.getStats();
      const massSum = Math.max(20, statsA.totalMass + statsB.totalMass);
      const hostile = isHostilePairFn(a, b);

      if (!hostile) {
        // 非敌对船只：仅施加柔和的物理弹开/分离推力，强制 0 伤害、不降好感、不触发敌对
        this.cooldowns.set(pairKey, nowMs + SOFT_PUSH_COOLDOWN_MS);
        const softPush = Math.max(48, Math.min(115, relSpeed * 0.35));
        a.applyImpulse(-nx * softPush * (statsB.totalMass / massSum) * 1.25, -ny * softPush * (statsB.totalMass / massSum) * 1.25);
        b.applyImpulse(nx * softPush * (statsA.totalMass / massSum) * 1.25, ny * softPush * (statsA.totalMass / massSum) * 1.25);
        return;
      }

      const ram = calculateRamDamage({
        relSpeed,
        attackerMass: statsA.totalMass,
        defenderMass: statsB.totalMass,
        attackerRamProws: statsA.ramProwCount,
        attackerRamBonus: statsA.ramDamageBonus,
        attackerRecoilReduction: statsA.ramRecoilReduction,
        defenderRamProws: statsB.ramProwCount,
        defenderRamBonus: statsB.ramDamageBonus,
        defenderRecoilReduction: statsB.ramRecoilReduction,
        isHostile: true,
      });

      this.cooldowns.set(pairKey, nowMs + RAM_COOLDOWN_MS);
      const push = Math.max(70, Math.min(220, relSpeed * 0.55));
      a.applyImpulse(-nx * push * (statsB.totalMass / massSum) * 1.4, -ny * push * (statsB.totalMass / massSum) * 1.4);
      b.applyImpulse(nx * push * (statsA.totalMass / massSum) * 1.4, ny * push * (statsA.totalMass / massSum) * 1.4);

      if (!ram.triggered) return;

      const contactX = (a.x + b.x) * 0.5;
      const contactY = (a.y + b.y) * 0.5;
      const cellB = findNearestCell(b, contactX, contactY);
      const cellA = findNearestCell(a, contactX, contactY);
      onImpact(b, cellB.gx, cellB.gy, ram.damageToDefender, a.faction, contactX, contactY);
      if (!a.isDestroyed()) {
        onImpact(a, cellA.gx, cellA.gy, ram.damageToAttacker, b.faction, contactX, contactY);
      }
    };

    for (const p of pirates) {
      checkPair(playerShip, p);
      for (const w of wingmen) checkPair(w, p);
      for (const c of convoyShips) checkPair(p, c);
    }
    for (const c of convoyShips) {
      checkPair(playerShip, c);
      for (const w of wingmen) checkPair(w, c);
    }
    for (let i = 0; i < convoyShips.length; i++) {
      for (let j = i + 1; j < convoyShips.length; j++) {
        checkPair(convoyShips[i], convoyShips[j]);
      }
    }
  }

  clear(): void {
    this.cooldowns.clear();
  }
}
