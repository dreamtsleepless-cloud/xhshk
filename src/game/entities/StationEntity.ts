import Phaser from 'phaser';
import { createInitialStations, getFactions } from '../../core/economy';
import { PLAYER_BASE_COLOR, PLAYER_BASE_FACTION_ID } from '../../core/playerBase';
import { STATION_SAFE_ZONE_RADIUS } from '../../core/sectorZones';
import type { StationBeacon, StationRole, StationState } from '../../core/types';

export interface StationVisual {
  state: StationState;
  color: string;
  outerRing: Phaser.GameObjects.Container;
  innerRing: Phaser.GameObjects.Container;
  label: Phaser.GameObjects.Text;
}

const ROLE_TAG: Record<StationRole, string> = {
  capital: '主城',
  industry: '产业站',
  outpost: '军工前哨',
};

function buildPolygonPoints(radius: number, sides: number): Phaser.Geom.Point[] {
  const pts: Phaser.Geom.Point[] = [];
  for (let i = 0; i < sides; i++) {
    const angle = (i / sides) * Math.PI * 2 - Math.PI / 2;
    pts.push(new Phaser.Geom.Point(Math.cos(angle) * radius, Math.sin(angle) * radius));
  }
  return pts;
}

function drawSafeZoneCircle(scene: Phaser.Scene, x: number, y: number, colorNum: number): void {
  const g = scene.add.graphics().setDepth(4);
  g.lineStyle(1.4, colorNum, 0.16);
  const segs = 48;
  for (let i = 0; i < segs; i += 2) {
    const a1 = (i / segs) * Math.PI * 2;
    const a2 = ((i + 1) / segs) * Math.PI * 2;
    g.beginPath();
    g.arc(x, y, STATION_SAFE_ZONE_RADIUS, a1, a2, false);
    g.strokePath();
  }
}

export function createStationVisuals(
  scene: Phaser.Scene,
  initialStations?: readonly StationState[],
): {
  visuals: StationVisual[];
  beacons: StationBeacon[];
} {
  const factions = getFactions();
  const factionMap = new Map(factions.map((f) => [f.id, f]));
  const stations = initialStations
    ? initialStations.map((st) => ({
        ...st,
        inventory: { ...st.inventory },
        targetInventory: { ...st.targetInventory },
      }))
    : createInitialStations(factions);

  const visuals: StationVisual[] = [];
  const beacons: StationBeacon[] = [];

  stations.forEach((st) => {
    const isPlayerFac = st.factionId === PLAYER_BASE_FACTION_ID;
    const faction = factionMap.get(st.factionId);
    const factionLabel = isPlayerFac ? '玩家势力' : (faction?.name ?? st.factionId);
    const colorHex = isPlayerFac ? PLAYER_BASE_COLOR : (faction?.color ?? '#38bdf8');
    const colorNum = Number.parseInt(colorHex.replace('#', ''), 16);
    const role: StationRole = st.stationType ?? 'capital';
    const scale = role === 'capital' ? 1.16 : role === 'outpost' ? 0.96 : 0.84;
    const sides = role === 'capital' ? 8 : role === 'outpost' ? 4 : 6;

    drawSafeZoneCircle(scene, st.x, st.y, colorNum);

    const root = scene.add.container(st.x, st.y).setDepth(10);
    const outerRing = scene.add.container(0, 0);
    const innerRing = scene.add.container(0, 0);

    const outerG = scene.add.graphics();
    outerG.lineStyle(2.5, colorNum, 0.62);
    for (let i = 0; i < 4; i++) {
      const start = i * (Math.PI / 2) + 0.18;
      const end = (i + 1) * (Math.PI / 2) - 0.18;
      outerG.beginPath();
      outerG.arc(0, 0, 82 * scale, start, end, false);
      outerG.strokePath();
    }
    outerG.lineStyle(1, 0xe2e8f0, 0.25);
    outerG.strokeCircle(0, 0, 92 * scale);
    outerRing.add(outerG);

    const innerG = scene.add.graphics();
    innerG.lineStyle(2, colorNum, 0.85);
    const points = buildPolygonPoints(58 * scale, sides);
    innerG.strokePoints(points, true);
    for (const pt of points) {
      innerG.fillStyle(colorNum, 0.95);
      innerG.fillCircle(pt.x, pt.y, 3);
    }
    innerRing.add(innerG);

    const coreG = scene.add.graphics();
    coreG.fillStyle(0x0f172a, 0.96);
    coreG.fillCircle(0, 0, 38 * scale);
    coreG.lineStyle(3, colorNum, 0.95);
    coreG.strokePoints(buildPolygonPoints(38 * scale, sides), true);
    coreG.fillStyle(colorNum, 0.22);
    coreG.fillCircle(0, 0, 24 * scale);
    coreG.fillStyle(0xffffff, 0.9);
    coreG.fillCircle(0, 0, 6);

    const label = scene.add
      .text(0, 108 * scale, `${st.name}\n[${factionLabel} · ${ROLE_TAG[role]}]`, {
        fontFamily: 'system-ui, -apple-system, sans-serif',
        fontSize: '13px',
        color: isPlayerFac ? PLAYER_BASE_COLOR : '#f8fafc',
        align: 'center',
        stroke: '#020617',
        strokeThickness: 4,
        resolution: 2,
      })
      .setOrigin(0.5, 0);

    root.add([outerRing, innerRing, coreG, label]);
    visuals.push({ state: st, color: colorHex, outerRing, innerRing, label });
    beacons.push({
      id: st.id,
      name: st.name,
      factionId: st.factionId,
      color: colorHex,
      x: st.x,
      y: st.y,
      stationType: role,
    });
  });

  return { visuals, beacons };
}

export function syncStationVisualOwnership(
  visual: StationVisual,
  beacon: StationBeacon | undefined,
  nextState: StationState,
): void {
  const changed = visual.state.factionId !== nextState.factionId;
  visual.state = nextState;
  if (!changed) return;

  const isPlayerFac = nextState.factionId === PLAYER_BASE_FACTION_ID;
  const faction = getFactions().find((f) => f.id === nextState.factionId);
  const factionLabel = isPlayerFac ? '玩家势力' : (faction?.name ?? nextState.factionId);
  const colorHex = isPlayerFac ? PLAYER_BASE_COLOR : (faction?.color ?? '#38bdf8');
  const role: StationRole = nextState.stationType ?? 'capital';
  visual.color = colorHex;
  visual.label.setText(`${nextState.name}\n[${factionLabel} · ${ROLE_TAG[role]}]`);
  visual.label.setColor(colorHex);
  if (beacon) {
    beacon.factionId = nextState.factionId;
    beacon.color = colorHex;
  }
}
