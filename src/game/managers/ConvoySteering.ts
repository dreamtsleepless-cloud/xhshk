import Phaser from 'phaser';
import type { FleetShipState, StationState, WorldFleet } from '../../core/types';
import type { ShipEntity, ShipControlInput } from '../entities/ShipEntity';
import type { CombatManager } from './CombatManager';

const ESCORT_DETECT_RANGE = 680;
const ESCORT_FIRE_RANGE = 460;

function findNearestThreat(
  escort: ShipEntity,
  pirates: readonly ShipEntity[],
  playerShip: ShipEntity,
  aggroPlayer: boolean,
  alliedToPlayer = false,
): ShipEntity | null {
  let best: ShipEntity | null = null;
  let bestDist = alliedToPlayer ? 920 : ESCORT_DETECT_RANGE;
  for (const pirate of pirates) {
    if (pirate.isDestroyed()) continue;
    const d = Math.hypot(pirate.x - escort.x, pirate.y - escort.y);
    const dPlayer = alliedToPlayer && !playerShip.isDestroyed() ? Math.hypot(pirate.x - playerShip.x, pirate.y - playerShip.y) : Infinity;
    if (d < bestDist || dPlayer < 650) {
      bestDist = Math.min(bestDist, d);
      best = pirate;
    }
  }
  if (aggroPlayer && !playerShip.isDestroyed()) {
    const d = Math.hypot(playerShip.x - escort.x, playerShip.y - escort.y);
    if (d < bestDist) best = playerShip;
  }
  return best;
}

export function steerConvoyShip(
  ship: ShipEntity,
  meta: FleetShipState,
  anchorX: number,
  anchorY: number,
  targetStation: StationState,
  fleetSpeed: number,
  aggroPlayer: boolean,
  dtSec: number,
  nowMs: number,
  playerShip: ShipEntity,
  pirates: readonly ShipEntity[],
  combat: CombatManager,
  alliedToPlayer = false,
): void {
  if (meta.role === 'lead' && !alliedToPlayer) {
    const distToDest = Math.hypot(targetStation.x - ship.x, targetStation.y - ship.y);
    ship.updateFlight(dtSec, {
      thrustForward: distToDest > 65 && ship.getSpeed() < fleetSpeed * 1.15,
      thrustReverse: false,
      brake: distToDest <= 65 && ship.getSpeed() > 35,
      turnLeft: false,
      turnRight: false,
      aimWorldX: targetStation.x,
      aimWorldY: targetStation.y,
      usePointerAim: true,
    });
    return;
  }

  const threat = findNearestThreat(ship, pirates, playerShip, aggroPlayer, alliedToPlayer);
  if (threat) {
    const dist = Math.hypot(threat.x - ship.x, threat.y - ship.y);
    const angleToTarget = Math.atan2(threat.y - ship.y, threat.x - ship.x) + Math.PI / 2;
    const headingDiff = Math.abs(Phaser.Math.Angle.Wrap(angleToTarget - ship.rotation));
    const input: ShipControlInput = {
      thrustForward: dist > 260,
      thrustReverse: dist < 170,
      brake: dist >= 170 && dist <= 260 && ship.getSpeed() > 95,
      turnLeft: false,
      turnRight: false,
      aimWorldX: threat.x,
      aimWorldY: threat.y,
      usePointerAim: true,
    };
    ship.updateFlight(dtSec, input);
    if (dist <= ESCORT_FIRE_RANGE && headingDiff <= 0.36) {
      combat.fireShipWeapons(ship, nowMs);
    }
    return;
  }

  const formX = anchorX + (meta.offsetX || -75);
  const formY = anchorY + (meta.offsetY || 65);
  const distForm = Math.hypot(formX - ship.x, formY - ship.y);
  ship.updateFlight(dtSec, {
    thrustForward: distForm > 75 && ship.getSpeed() < fleetSpeed * 1.35,
    thrustReverse: false,
    brake: distForm <= 75 && ship.getSpeed() > fleetSpeed,
    turnLeft: false,
    turnRight: false,
    aimWorldX: distForm > 95 ? formX : targetStation.x,
    aimWorldY: distForm > 95 ? formY : targetStation.y,
    usePointerAim: true,
  });
}

export function renderConvoyChevrons(
  graphics: Phaser.GameObjects.Graphics,
  playerShip: ShipEntity,
  fleets: readonly WorldFleet[],
): void {
  graphics.clear();
  if (playerShip.isDestroyed()) return;
  for (const fleet of fleets) {
    if (!fleet.hydrated || fleet.role !== 'convoy') continue;
    const dx = fleet.x - playerShip.x;
    const dy = fleet.y - playerShip.y;
    if (Math.hypot(dx, dy) < 180) continue;
    const angle = Math.atan2(dy, dx);
    const cx = playerShip.x + Math.cos(angle) * 82;
    const cy = playerShip.y + Math.sin(angle) * 82;
    graphics.fillStyle(0xfbbf24, 0.85);
    graphics.fillTriangle(
      cx + Math.cos(angle) * 9,
      cy + Math.sin(angle) * 9,
      cx + Math.cos(angle + 2.4) * 6,
      cy + Math.sin(angle + 2.4) * 6,
      cx + Math.cos(angle - 2.4) * 6,
      cy + Math.sin(angle - 2.4) * 6,
    );
  }
}
