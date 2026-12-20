import Phaser from 'phaser';
import type { FleetShipState, StationState, WorldFleet } from '../../core/types';
import type { ShipEntity, ShipControlInput } from '../entities/ShipEntity';
import type { CombatManager } from './CombatManager';

const ESCORT_DETECT_RANGE = 680;
const ESCORT_FIRE_RANGE = 460;

function findNearestThreat(
  escort: ShipEntity,
  pirates: readonly ShipEntity[],
  allFactionShips: readonly ShipEntity[],
  isFactionHostile: (facA: string, facB: string) => boolean,
  playerShip: ShipEntity,
  aggroPlayer: boolean,
  alliedToPlayer = false,
  fleetRole: WorldFleet['role'] = 'convoy',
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
  for (const other of allFactionShips) {
    if (other === escort || other.isDestroyed() || other.factionId === escort.factionId) continue;
    if (!isFactionHostile(escort.factionId, other.factionId)) continue;
    const d = Math.hypot(other.x - escort.x, other.y - escort.y);
    if (d < bestDist) {
      bestDist = d;
      best = other;
    }
  }
  if (aggroPlayer && !playerShip.isDestroyed()) {
    const playerDetectRange = fleetRole === 'patrol' ? 1500 : bestDist;
    const d = Math.hypot(playerShip.x - escort.x, playerShip.y - escort.y);
    if (d <= playerDetectRange && (d < bestDist || fleetRole === 'patrol')) best = playerShip;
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
  fleetRole: WorldFleet['role'] = 'convoy',
  allFactionShips: readonly ShipEntity[] = [],
  isFactionHostile: (facA: string, facB: string) => boolean = () => false,
  isTargetStationHostile = false,
): void {
  const threat = findNearestThreat(ship, pirates, allFactionShips, isFactionHostile, playerShip, aggroPlayer, alliedToPlayer, fleetRole);

  if (fleetRole === 'invasion') {
    if (threat) {
      const dist = Math.hypot(threat.x - ship.x, threat.y - ship.y);
      const angleToTarget = Math.atan2(threat.y - ship.y, threat.x - ship.x) + Math.PI / 2;
      const headingDiff = Math.abs(Phaser.Math.Angle.Wrap(angleToTarget - ship.rotation));
      ship.updateFlight(dtSec, {
        thrustForward: dist > 260,
        thrustReverse: dist < 170,
        brake: dist >= 170 && dist <= 260 && ship.getSpeed() > 95,
        turnLeft: false,
        turnRight: false,
        aimWorldX: threat.x,
        aimWorldY: threat.y,
        usePointerAim: true,
      });
      if (dist <= ESCORT_FIRE_RANGE + 60 && headingDiff <= 0.38) {
        combat.fireShipWeapons(ship, nowMs, { x: threat.x, y: threat.y });
      }
      return;
    }

    const dx = ship.x - targetStation.x;
    const dy = ship.y - targetStation.y;
    const distToStation = Math.hypot(dx, dy);
    if (isTargetStationHostile && distToStation <= 540) {
      const len = Math.max(1, distToStation);
      const nx = dx / len;
      const ny = dy / len;
      const orbitDist = 310;
      const aimOrbitX = targetStation.x + nx * orbitDist - ny * 180;
      const aimOrbitY = targetStation.y + ny * orbitDist + nx * 180;
      const dirToOrbit = Math.atan2(aimOrbitY - ship.y, aimOrbitX - ship.x);
      const angleToStation = Math.atan2(targetStation.y - ship.y, targetStation.x - ship.x) + Math.PI / 2;
      const headingDiff = Math.abs(Phaser.Math.Angle.Wrap(angleToStation - ship.rotation));
      ship.updateFlight(dtSec, {
        thrustForward: false,
        thrustReverse: false,
        brake: false,
        turnLeft: false,
        turnRight: false,
        aimWorldX: targetStation.x,
        aimWorldY: targetStation.y,
        usePointerAim: true,
        touchThrustX: Math.cos(dirToOrbit),
        touchThrustY: Math.sin(dirToOrbit),
        touchThrottle: 0.65,
      });
      if (distToStation <= 480 && headingDiff <= 0.45) {
        combat.fireShipWeapons(ship, nowMs, { x: targetStation.x, y: targetStation.y });
      }
      return;
    }

    if (meta.role === 'lead') {
      const cruiseThrottle = distToStation > 180
        ? Phaser.Math.Clamp((fleetSpeed * 1.2 - ship.getSpeed()) / 50 + 0.42, 0.38, 1)
        : 0;
      ship.updateFlight(dtSec, {
        thrustForward: false,
        thrustReverse: false,
        brake: distToStation <= 180 && ship.getSpeed() > 45,
        turnLeft: false,
        turnRight: false,
        aimWorldX: targetStation.x,
        aimWorldY: targetStation.y,
        usePointerAim: true,
        cruiseThrottle,
      });
      return;
    }
  }

  if (meta.role === 'lead' && !alliedToPlayer && !(fleetRole === 'patrol' && threat)) {
    if (threat && ship.getStats().weaponCells.length > 0) {
      const dist = Math.hypot(threat.x - ship.x, threat.y - ship.y);
      const angleToTarget = Math.atan2(threat.y - ship.y, threat.x - ship.x) + Math.PI / 2;
      const headingDiff = Math.abs(Phaser.Math.Angle.Wrap(angleToTarget - ship.rotation));
      if (dist <= ESCORT_FIRE_RANGE && headingDiff <= 0.45) {
        combat.fireShipWeapons(ship, nowMs, { x: threat.x, y: threat.y });
      }
    }
    const distToDest = Math.hypot(targetStation.x - ship.x, targetStation.y - ship.y);
    const cruiseThrottle = distToDest > 65
      ? Phaser.Math.Clamp((fleetSpeed * 1.15 - ship.getSpeed()) / 50 + 0.38, 0.35, 1)
      : 0;
    ship.updateFlight(dtSec, {
      thrustForward: false,
      thrustReverse: false,
      brake: distToDest <= 65 && ship.getSpeed() > 35,
      turnLeft: false,
      turnRight: false,
      aimWorldX: targetStation.x,
      aimWorldY: targetStation.y,
      usePointerAim: true,
      cruiseThrottle,
    });
    return;
  }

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
      combat.fireShipWeapons(ship, nowMs, { x: threat.x, y: threat.y });
    }
    return;
  }

  const formX = anchorX + (meta.offsetX || -75);
  const formY = anchorY + (meta.offsetY || 65);
  const distForm = Math.hypot(formX - ship.x, formY - ship.y);
  const formThrottle = distForm > 75
    ? Phaser.Math.Clamp((fleetSpeed * 1.3 - ship.getSpeed()) / 55 + 0.38, 0.35, 1)
    : 0;
  ship.updateFlight(dtSec, {
    thrustForward: false,
    thrustReverse: false,
    brake: distForm <= 75 && ship.getSpeed() > fleetSpeed,
    turnLeft: false,
    turnRight: false,
    aimWorldX: distForm > 95 ? formX : targetStation.x,
    aimWorldY: distForm > 95 ? formY : targetStation.y,
    usePointerAim: true,
    cruiseThrottle: formThrottle,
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
