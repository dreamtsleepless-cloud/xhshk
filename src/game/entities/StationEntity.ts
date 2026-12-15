import Phaser from 'phaser';
import { createInitialStations, getFactions } from '../../core/economy';
import type { StationBeacon, StationState } from '../../core/types';

export interface StationVisual {
  state: StationState;
  color: string;
  outerRing: Phaser.GameObjects.Container;
  innerRing: Phaser.GameObjects.Container;
  label: Phaser.GameObjects.Text;
}

function buildPolygonPoints(radius: number, sides: number): Phaser.Geom.Point[] {
  const pts: Phaser.Geom.Point[] = [];
  for (let i = 0; i < sides; i++) {
    const angle = (i / sides) * Math.PI * 2 - Math.PI / 2;
    pts.push(new Phaser.Geom.Point(Math.cos(angle) * radius, Math.sin(angle) * radius));
  }
  return pts;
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

  stations.forEach((st, index) => {
    const faction = factionMap.get(st.factionId);
    const colorHex = faction?.color ?? '#38bdf8';
    const colorNum = Number.parseInt(colorHex.replace('#', ''), 16);

    const root = scene.add.container(st.x, st.y).setDepth(10);
    const outerRing = scene.add.container(0, 0);
    const innerRing = scene.add.container(0, 0);

    const outerG = scene.add.graphics();
    outerG.lineStyle(2.5, colorNum, 0.6);
    for (let i = 0; i < 4; i++) {
      const start = i * (Math.PI / 2) + 0.18;
      const end = (i + 1) * (Math.PI / 2) - 0.18;
      outerG.beginPath();
      outerG.arc(0, 0, 82, start, end, false);
      outerG.strokePath();
    }
    outerG.lineStyle(1, 0xe2e8f0, 0.25);
    outerG.strokeCircle(0, 0, 92);
    outerRing.add(outerG);

    const innerG = scene.add.graphics();
    innerG.lineStyle(2, colorNum, 0.85);
    const sides = index === 0 ? 6 : index === 1 ? 8 : 4;
    const points = buildPolygonPoints(58, sides);
    innerG.strokePoints(points, true);
    for (const pt of points) {
      innerG.fillStyle(colorNum, 0.95);
      innerG.fillCircle(pt.x, pt.y, 3);
    }
    innerRing.add(innerG);

    const coreG = scene.add.graphics();
    coreG.fillStyle(0x0f172a, 0.96);
    coreG.fillCircle(0, 0, 38);
    coreG.lineStyle(3, colorNum, 0.95);
    coreG.strokePoints(buildPolygonPoints(38, sides), true);
    coreG.fillStyle(colorNum, 0.22);
    coreG.fillCircle(0, 0, 24);
    coreG.fillStyle(0xffffff, 0.9);
    coreG.fillCircle(0, 0, 6);

    const label = scene.add
      .text(0, 108, `${st.name}\n[${faction?.name ?? st.factionId}]`, {
        fontFamily: 'system-ui, -apple-system, sans-serif',
        fontSize: '13px',
        color: '#f8fafc',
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

  const faction = getFactions().find((f) => f.id === nextState.factionId);
  const colorHex = faction?.color ?? '#38bdf8';
  visual.color = colorHex;
  visual.label.setText(`${nextState.name}\n[${faction?.name ?? nextState.factionId}]`);
  visual.label.setColor(colorHex);
  if (beacon) {
    beacon.factionId = nextState.factionId;
    beacon.color = colorHex;
  }
}
