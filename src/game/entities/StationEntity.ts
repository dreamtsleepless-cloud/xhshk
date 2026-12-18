import Phaser from 'phaser';
import { getDiplomacyBadge } from '../../core/diplomacy';
import { createInitialStations, getFactions } from '../../core/economy';
import { PLAYER_BASE_COLOR, PLAYER_BASE_FACTION_ID } from '../../core/playerBase';
import { STATION_SAFE_ZONE_RADIUS, getStationTurretRange } from '../../core/sectorZones';
import type { DiplomacyStanding, StationBeacon, StationRole, StationState } from '../../core/types';
import { ASSET_KEYS } from '../ProceduralAssets';
import { SHADOW_DIR_X, SHADOW_DIR_Y, type Quality25D, computeParallaxOffset } from '../visuals/Depth25D';
import { resolveFactionPalette } from '../visuals/MetallicPalette';
import {
  getOrBakeStationRingTexture,
  getOrBakeStationSpireTexture,
  getOrBakeStationTrussTexture,
  getStationBeaconOffsets,
} from '../visuals/StationTextureBaker';

export interface StationVisual {
  state: StationState;
  color: string;
  scale: number;
  shadowLayer: Phaser.GameObjects.Container;
  outerRing: Phaser.GameObjects.Container;
  midTrussLayer: Phaser.GameObjects.Container;
  topSpireLayer: Phaser.GameObjects.Container;
  shadowRingImage: Phaser.GameObjects.Image;
  shadowHubImage: Phaser.GameObjects.Image;
  ringImage: Phaser.GameObjects.Image;
  trussImage: Phaser.GameObjects.Image;
  spireImage: Phaser.GameObjects.Image;
  navBeacons: Array<{ sprite: Phaser.GameObjects.Image; phaseOffset: number }>;
  turretRingGraphics: Phaser.GameObjects.Graphics;
  lastStandingKey: string;
  label: Phaser.GameObjects.Text;
}

const ROLE_TAG: Record<StationRole, string> = {
  capital: '主城',
  industry: '产业站',
  outpost: '军工前哨',
};

function drawSafeZoneCircle(scene: Phaser.Scene, x: number, y: number): void {
  const g = scene.add.graphics().setDepth(4);
  g.lineStyle(1, 0x38bdf8, 0.08);
  const segs = 64;
  for (let i = 0; i < segs; i += 2) {
    const a1 = (i / segs) * Math.PI * 2;
    const a2 = ((i + 1) / segs) * Math.PI * 2;
    g.beginPath();
    g.arc(x, y, STATION_SAFE_ZONE_RADIUS, a1, a2, false);
    g.strokePath();
  }
}

function redrawTurretRing(graphics: Phaser.GameObjects.Graphics, st: StationState, standing: DiplomacyStanding): void {
  graphics.clear();
  if ((st.garrisonStrength ?? 100) <= 0) return;
  const range = getStationTurretRange(st);
  const color = standing === 'war' || standing === 'hostile' ? 0xef4444 : standing === 'allied' ? 0x22c55e : 0x38bdf8;
  const alpha = standing === 'war' || standing === 'hostile' ? 0.48 : standing === 'allied' ? 0.32 : 0.3;
  graphics.lineStyle(1.8, color, alpha);
  graphics.strokeCircle(st.x, st.y, range);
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
    const turretRingGraphics = scene.add.graphics().setDepth(4);
    const initialStanding: DiplomacyStanding = isPlayerFac ? 'allied' : 'neutral';
    const initialBadge = getDiplomacyBadge(initialStanding);
    redrawTurretRing(turretRingGraphics, st, initialStanding);

    const root = scene.add.container(st.x, st.y).setDepth(10);
    const shadowLayer = scene.add.container(SHADOW_DIR_X * 14, SHADOW_DIR_Y * 14);
    const outerRing = scene.add.container(0, 0);
    const midTrussLayer = scene.add.container(0, 0);
    const topSpireLayer = scene.add.container(0, 0);

    const ringKey = getOrBakeStationRingTexture(scene, paletteId, role);
    const trussKey = getOrBakeStationTrussTexture(scene, paletteId, role);
    const spireKey = getOrBakeStationSpireTexture(scene, paletteId, role);

    const shadowRingImage = scene.add.image(0, 0, ringKey).setScale(scale).setTint(0x020617).setAlpha(0.55);
    const shadowHubImage = scene.add.image(0, 0, spireKey).setScale(scale).setTint(0x020617).setAlpha(0.65);
    shadowLayer.add([shadowRingImage, shadowHubImage]);

    const ringImage = scene.add.image(0, 0, ringKey).setScale(scale);
    outerRing.add(ringImage);

    const trussImage = scene.add.image(0, 0, trussKey).setScale(scale);
    midTrussLayer.add(trussImage);

    const spireImage = scene.add.image(0, 0, spireKey).setScale(scale);
    topSpireLayer.add(spireImage);

    const navBeacons: Array<{ sprite: Phaser.GameObjects.Image; phaseOffset: number }> = [];
    for (const spec of getStationBeaconOffsets(role, scale)) {
      const dot = scene.add
        .image(spec.x, spec.y, ASSET_KEYS.beaconDot)
        .setTint(spec.color)
        .setScale(0.75)
        .setBlendMode(Phaser.BlendModes.ADD);
      topSpireLayer.add(dot);
      navBeacons.push({ sprite: dot, phaseOffset: spec.phaseOffset });
    }

    const label = scene.add
      .text(0, 148 * scale, `${initialBadge.symbol} ${st.name}\n[${factionLabel} · ${ROLE_TAG[role]}]`, {
        fontFamily: 'system-ui, -apple-system, sans-serif',
        fontSize: '12px',
        color: isPlayerFac ? PLAYER_BASE_COLOR : initialBadge.color,
        align: 'center',
        stroke: '#020617',
        strokeThickness: 4,
        resolution: 2,
      })
      .setOrigin(0.5, 0);

    root.add([shadowLayer, outerRing, midTrussLayer, topSpireLayer, label]);
    visuals.push({
      state: st,
      color: colorHex,
      scale,
      shadowLayer,
      outerRing,
      midTrussLayer,
      topSpireLayer,
      shadowRingImage,
      shadowHubImage,
      ringImage,
      trussImage,
      spireImage,
      navBeacons,
      turretRingGraphics,
      lastStandingKey: `${st.factionId}:${initialStanding}:${(st.garrisonStrength ?? 100) > 0 ? 1 : 0}`,
      label,
    });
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

export function updateStationVisuals(
  visuals: readonly StationVisual[],
  dtSec: number,
  timeMs: number,
  camCenterX = 0,
  camCenterY = 0,
  quality: Quality25D = 'high',
  cameraZoom = 1,
  resolveStanding?: (factionId: string) => DiplomacyStanding,
): void {
  const t = timeMs * 0.004;
  const invScale = Phaser.Math.Clamp(1 / Math.max(0.45, cameraZoom), 1, 1.75);
  const factions = getFactions();
  for (const st of visuals) {
    st.outerRing.rotation += 0.11 * dtSec;
    st.shadowRingImage.rotation = st.outerRing.rotation;
    st.shadowLayer.setVisible(quality !== 'off');

    const off8 = computeParallaxOffset(st.state.x, st.state.y, camCenterX, camCenterY, 8, quality);
    const off16 = computeParallaxOffset(st.state.x, st.state.y, camCenterX, camCenterY, 16, quality);
    const off26 = computeParallaxOffset(st.state.x, st.state.y, camCenterX, camCenterY, 26, quality);
    st.outerRing.setPosition(off8.x, off8.y);
    st.midTrussLayer.setPosition(off16.x, off16.y);
    st.topSpireLayer.setPosition(off26.x, off26.y);

    for (const b of st.navBeacons) {
      const blink = Math.sin(t + b.phaseOffset) > 0.2 ? 0.95 : 0.18;
      b.sprite.setAlpha(blink).setScale(blink > 0.5 ? 0.85 : 0.52);
    }

    st.label.setScale(invScale);
    const standing = resolveStanding ? resolveStanding(st.state.factionId) : st.state.factionId === PLAYER_BASE_FACTION_ID ? 'allied' : 'neutral';
    const hasGarrison = (st.state.garrisonStrength ?? 100) > 0 ? 1 : 0;
    const key = `${st.state.factionId}:${standing}:${hasGarrison}`;
    if (st.lastStandingKey !== key) {
      st.lastStandingKey = key;
      const isPlayerFac = st.state.factionId === PLAYER_BASE_FACTION_ID;
      const fac = factions.find((f) => f.id === st.state.factionId);
      const facLabel = isPlayerFac ? '玩家势力' : (fac?.name ?? st.state.factionId);
      const role: StationRole = st.state.stationType ?? 'capital';
      const badge = getDiplomacyBadge(standing);
      st.label.setText(`${badge.symbol} ${st.state.name}\n[${facLabel} · ${ROLE_TAG[role]}]`);
      st.label.setColor(isPlayerFac ? PLAYER_BASE_COLOR : badge.color);
      redrawTurretRing(st.turretRingGraphics, st.state, standing);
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
  const ringKey = getOrBakeStationRingTexture(scene, paletteId, role);
  const trussKey = getOrBakeStationTrussTexture(scene, paletteId, role);
  const spireKey = getOrBakeStationSpireTexture(scene, paletteId, role);
  visual.ringImage.setTexture(ringKey).setScale(visual.scale);
  visual.shadowRingImage.setTexture(ringKey).setScale(visual.scale);
  visual.trussImage.setTexture(trussKey).setScale(visual.scale);
  visual.spireImage.setTexture(spireKey).setScale(visual.scale);
  visual.shadowHubImage.setTexture(spireKey).setScale(visual.scale);

  visual.color = colorHex;
  visual.lastStandingKey = '';
  visual.label.setText(`${nextState.name}\n[${factionLabel} · ${ROLE_TAG[role]}]`);
  visual.label.setColor(colorHex);
  if (beacon) {
    beacon.factionId = nextState.factionId;
    beacon.color = colorHex;
  }
}
