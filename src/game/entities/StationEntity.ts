import Phaser from 'phaser';
import { createInitialStations, getFactions } from '../../core/economy';
import { PLAYER_BASE_COLOR, PLAYER_BASE_FACTION_ID } from '../../core/playerBase';
import { STATION_SAFE_ZONE_RADIUS } from '../../core/sectorZones';
import type { StationBeacon, StationRole, StationState } from '../../core/types';
import { ASSET_KEYS } from '../ProceduralAssets';
import { resolveFactionPalette } from '../visuals/MetallicPalette';
import {
  getOrBakeStationHubTexture,
  getOrBakeStationRingTexture,
  getStationBeaconOffsets,
} from '../visuals/StationTextureBaker';

export interface StationVisual {
  state: StationState;
  color: string;
  scale: number;
  outerRing: Phaser.GameObjects.Container;
  innerRing: Phaser.GameObjects.Container;
  ringImage: Phaser.GameObjects.Image;
  hubImage: Phaser.GameObjects.Image;
  navBeacons: Array<{ sprite: Phaser.GameObjects.Image; phaseOffset: number }>;
  label: Phaser.GameObjects.Text;
}

const ROLE_TAG: Record<StationRole, string> = {
  capital: '主城',
  industry: '产业站',
  outpost: '军工前哨',
};

function drawSafeZoneCircle(scene: Phaser.Scene, x: number, y: number): void {
  const g = scene.add.graphics().setDepth(4);
  g.lineStyle(1, 0x38bdf8, 0.11);
  const segs = 64;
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
    const role: StationRole = st.stationType ?? 'capital';
    const scale = role === 'capital' ? 0.96 : role === 'outpost' ? 0.78 : 0.7;
    const paletteId = resolveFactionPalette('convoy', st.factionId);

    drawSafeZoneCircle(scene, st.x, st.y);

    const root = scene.add.container(st.x, st.y).setDepth(10);
    const outerRing = scene.add.container(0, 0);
    const innerRing = scene.add.container(0, 0);

    const ringKey = getOrBakeStationRingTexture(scene, paletteId, role);
    const hubKey = getOrBakeStationHubTexture(scene, paletteId, role);

    const ringImage = scene.add.image(0, 0, ringKey).setScale(scale);
    outerRing.add(ringImage);

    const hubImage = scene.add.image(0, 0, hubKey).setScale(scale);
    innerRing.add(hubImage);

    const navBeacons: Array<{ sprite: Phaser.GameObjects.Image; phaseOffset: number }> = [];
    for (const spec of getStationBeaconOffsets(role, scale)) {
      const dot = scene.add
        .image(spec.x, spec.y, ASSET_KEYS.beaconDot)
        .setTint(spec.color)
        .setScale(0.75)
        .setBlendMode(Phaser.BlendModes.ADD);
      innerRing.add(dot);
      navBeacons.push({ sprite: dot, phaseOffset: spec.phaseOffset });
    }

    const label = scene.add
      .text(0, 148 * scale, `${st.name}\n[${factionLabel} · ${ROLE_TAG[role]}]`, {
        fontFamily: 'system-ui, -apple-system, sans-serif',
        fontSize: '12px',
        color: isPlayerFac ? PLAYER_BASE_COLOR : '#f8fafc',
        align: 'center',
        stroke: '#020617',
        strokeThickness: 4,
        resolution: 2,
      })
      .setOrigin(0.5, 0);

    root.add([outerRing, innerRing, label]);
    visuals.push({ state: st, color: colorHex, scale, outerRing, innerRing, ringImage, hubImage, navBeacons, label });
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

export function updateStationVisuals(visuals: readonly StationVisual[], dtSec: number, timeMs: number): void {
  const t = timeMs * 0.004;
  for (const st of visuals) {
    st.outerRing.rotation += 0.14 * dtSec;
    for (const b of st.navBeacons) {
      const blink = Math.sin(t + b.phaseOffset) > 0.2 ? 0.95 : 0.18;
      b.sprite.setAlpha(blink).setScale(blink > 0.5 ? 0.85 : 0.52);
    }
  }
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
  const paletteId = resolveFactionPalette('convoy', nextState.factionId);
  const scene = visual.ringImage.scene;
  visual.ringImage.setTexture(getOrBakeStationRingTexture(scene, paletteId, role)).setScale(visual.scale);
  visual.hubImage.setTexture(getOrBakeStationHubTexture(scene, paletteId, role)).setScale(visual.scale);

  visual.color = colorHex;
  visual.label.setText(`${nextState.name}\n[${factionLabel} · ${ROLE_TAG[role]}]`);
  visual.label.setColor(colorHex);
  if (beacon) {
    beacon.factionId = nextState.factionId;
    beacon.color = colorHex;
  }
}
