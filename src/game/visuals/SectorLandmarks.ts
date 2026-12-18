import Phaser from 'phaser';
import { getFactions } from '../../core/economy';
import { BOSS_ZONE } from '../../core/missions';
import { INNER_RING_RADIUS, MID_RING_RADIUS, OUTER_RING_GUIDE_RADIUS } from '../../core/sectorZones';
import type { StationState } from '../../core/types';
import { ASSET_KEYS } from '../ProceduralAssets';

interface NebulaSpec {
  key: string;
  x: number;
  y: number;
  scale: number;
  alpha: number;
  rotation: number;
}

interface LaneLink {
  x1: number;
  y1: number;
  x2: number;
  y2: number;
  color: number;
  phase: number;
}

interface DustParticle {
  x: number;
  y: number;
  depthScale: number;
  alpha: number;
}

const NEBULA_KEYS = {
  amber: 'lm_nebula_amber',
  azure: 'lm_nebula_azure',
  crimson: 'lm_nebula_crimson',
  void: 'lm_nebula_void',
} as const;

function bakeCloudTexture(
  scene: Phaser.Scene,
  key: string,
  innerRgba: string,
  midRgba: string,
  outerRgba: string,
): void {
  if (scene.textures.exists(key)) return;
  const size = 256;
  const tex = scene.textures.createCanvas(key, size, size);
  if (!tex) return;
  const ctx = tex.getContext();
  const blobs = [
    { cx: 128, cy: 128, r: 120, a: 1 },
    { cx: 88, cy: 102, r: 78, a: 0.72 },
    { cx: 164, cy: 146, r: 82, a: 0.68 },
    { cx: 136, cy: 84, r: 64, a: 0.54 },
  ];
  for (const b of blobs) {
    ctx.save();
    ctx.globalAlpha = b.a;
    const g = ctx.createRadialGradient(b.cx, b.cy, 4, b.cx, b.cy, b.r);
    g.addColorStop(0, innerRgba);
    g.addColorStop(0.45, midRgba);
    g.addColorStop(1, outerRgba);
    ctx.fillStyle = g;
    ctx.beginPath();
    ctx.arc(b.cx, b.cy, b.r, 0, Math.PI * 2);
    ctx.fill();
    ctx.restore();
  }
  tex.refresh();
}

export class SectorLandmarks {
  private readonly clouds: Phaser.GameObjects.Image[] = [];
  private readonly asteroids: Array<{ sprite: Phaser.GameObjects.Image; rotSpeed: number }> = [];
  private readonly ringGraphics: Phaser.GameObjects.Graphics;
  private readonly laneGraphics: Phaser.GameObjects.Graphics;
  private readonly dustGraphics: Phaser.GameObjects.Graphics;
  private readonly lanes: LaneLink[] = [];
  private readonly dust: DustParticle[] = [];

  constructor(scene: Phaser.Scene, stations: readonly StationState[]) {
    bakeCloudTexture(scene, NEBULA_KEYS.amber, 'rgba(245, 158, 11, 0.36)', 'rgba(180, 83, 9, 0.14)', 'rgba(180, 83, 9, 0)');
    bakeCloudTexture(scene, NEBULA_KEYS.azure, 'rgba(56, 189, 248, 0.34)', 'rgba(14, 116, 144, 0.14)', 'rgba(14, 116, 144, 0)');
    bakeCloudTexture(scene, NEBULA_KEYS.crimson, 'rgba(239, 68, 68, 0.34)', 'rgba(153, 27, 27, 0.14)', 'rgba(153, 27, 27, 0)');
    bakeCloudTexture(scene, NEBULA_KEYS.void, 'rgba(168, 85, 247, 0.42)', 'rgba(88, 28, 135, 0.16)', 'rgba(88, 28, 135, 0)');

    const cloudSpecs: NebulaSpec[] = [
      { key: NEBULA_KEYS.amber, x: -1950, y: -1100, scale: 6.2, alpha: 0.22, rotation: 0.4 },
      { key: NEBULA_KEYS.amber, x: -1150, y: -2650, scale: 4.8, alpha: 0.18, rotation: -0.6 },
      { key: NEBULA_KEYS.azure, x: 1850, y: -950, scale: 6.0, alpha: 0.21, rotation: 1.1 },
      { key: NEBULA_KEYS.azure, x: 2850, y: 350, scale: 5.2, alpha: 0.17, rotation: -0.3 },
      { key: NEBULA_KEYS.crimson, x: 550, y: 1850, scale: 6.4, alpha: 0.22, rotation: 0.7 },
      { key: NEBULA_KEYS.crimson, x: -1150, y: 2650, scale: 5.0, alpha: 0.19, rotation: -0.9 },
      { key: NEBULA_KEYS.void, x: BOSS_ZONE.x, y: BOSS_ZONE.y, scale: 6.8, alpha: 0.24, rotation: 0.2 },
    ];
    for (const s of cloudSpecs) {
      const img = scene.add
        .image(s.x, s.y, s.key)
        .setScale(s.scale)
        .setAlpha(s.alpha)
        .setRotation(s.rotation)
        .setBlendMode(Phaser.BlendModes.SCREEN)
        .setDepth(-60);
      this.clouds.push(img);
    }

    // 风险环区划微弱同心引导线
    this.ringGraphics = scene.add.graphics().setDepth(-48);
    const ringDefs: Array<{ r: number; color: number; alpha: number }> = [
      { r: INNER_RING_RADIUS, color: 0x38bdf8, alpha: 0.08 },
      { r: MID_RING_RADIUS, color: 0xf59e0b, alpha: 0.07 },
      { r: OUTER_RING_GUIDE_RADIUS, color: 0xf43f5e, alpha: 0.07 },
    ];
    for (const ring of ringDefs) {
      this.ringGraphics.lineStyle(1.4, ring.color, ring.alpha);
      const segs = 96;
      for (let i = 0; i < segs; i += 2) {
        this.ringGraphics.beginPath();
        this.ringGraphics.arc(0, 0, ring.r, (i / segs) * Math.PI * 2, ((i + 1) / segs) * Math.PI * 2, false);
        this.ringGraphics.strokePath();
      }
    }

    // 构建派系内部航道与跨区商道
    this.laneGraphics = scene.add.graphics().setDepth(-45).setBlendMode(Phaser.BlendModes.ADD);
    const factionColors = new Map(getFactions().map((f) => [f.id, Number.parseInt(f.color.replace('#', ''), 16)]));
    const capitals = stations.filter((s) => s.stationType === 'capital');
    for (const st of stations) {
      if (st.stationType === 'capital') continue;
      const cap = capitals.find((c) => c.factionId === st.factionId);
      if (cap) {
        this.lanes.push({
          x1: cap.x, y1: cap.y, x2: st.x, y2: st.y,
          color: factionColors.get(st.factionId) ?? 0x38bdf8,
          phase: Math.random(),
        });
      }
    }
    for (let i = 0; i < capitals.length; i++) {
      const a = capitals[i];
      const b = capitals[(i + 1) % capitals.length];
      this.lanes.push({ x1: a.x, y1: a.y, x2: b.x, y2: b.y, color: 0x64748b, phase: i * 0.33 });
    }
    this.drawStaticLanes();

    // 矿工带与中环过渡区背景装饰陨石群
    if (scene.textures.exists(ASSET_KEYS.asteroidRock)) {
      let seed = 9001;
      const rng = () => {
        seed = (seed * 1664525 + 1013904223) >>> 0;
        return seed / 4294967296;
      };
      for (let i = 0; i < 24; i++) {
        const ang = (i / 24) * Math.PI * 2 + rng() * 0.35;
        const radius = i < 10 ? 1550 + rng() * 950 : 2100 + rng() * 1400;
        const ax = Math.cos(ang) * radius;
        const ay = Math.sin(ang) * radius;
        const sprite = scene.add
          .image(ax, ay, ASSET_KEYS.asteroidRock)
          .setScale(0.7 + rng() * 1.4)
          .setAlpha(0.18 + rng() * 0.16)
          .setTint(i % 3 === 0 ? 0x94a3b8 : 0x64748b)
          .setRotation(rng() * Math.PI * 2)
          .setDepth(-35);
        this.asteroids.push({ sprite, rotSpeed: (rng() - 0.5) * 0.12 });
      }
    }

    // 近景动态速度星尘池
    this.dustGraphics = scene.add.graphics().setDepth(-15).setBlendMode(Phaser.BlendModes.ADD);
    for (let i = 0; i < 42; i++) {
      this.dust.push({
        x: (Math.random() - 0.5) * 1800,
        y: (Math.random() - 0.5) * 1400,
        depthScale: 0.6 + Math.random() * 0.8,
        alpha: 0.22 + Math.random() * 0.35,
      });
    }
  }

  private drawStaticLanes(): void {
    this.ringGraphics.lineStyle(1, 0x94a3b8, 0.08);
    for (const lane of this.lanes) {
      const dx = lane.x2 - lane.x1;
      const dy = lane.y2 - lane.y1;
      const dist = Math.hypot(dx, dy);
      const steps = Math.max(8, Math.floor(dist / 65));
      for (let i = 0; i < steps; i += 2) {
        const t0 = i / steps;
        const t1 = Math.min(1, (i + 1) / steps);
        this.ringGraphics.lineBetween(
          lane.x1 + dx * t0,
          lane.y1 + dy * t0,
          lane.x1 + dx * t1,
          lane.y1 + dy * t1,
        );
      }
    }
  }

  update(dtSec: number, timeMs: number, cam: Phaser.Cameras.Scene2D.Camera, playerVel: { x: number; y: number }): void {
    for (const ast of this.asteroids) {
      ast.sprite.rotation += ast.rotSpeed * dtSec;
    }

    // 航道脉冲光点
    this.laneGraphics.clear();
    const tBase = timeMs * 0.00008;
    for (const lane of this.lanes) {
      const t = (tBase + lane.phase) % 1;
      const px = lane.x1 + (lane.x2 - lane.x1) * t;
      const py = lane.y1 + (lane.y2 - lane.y1) * t;
      this.laneGraphics.fillStyle(lane.color, 0.38);
      this.laneGraphics.fillCircle(px, py, 4.2);
      this.laneGraphics.fillStyle(0xffffff, 0.45);
      this.laneGraphics.fillCircle(px, py, 1.8);
    }

    // 随相机平铺并按速度拉长的星尘流
    const viewW = cam.width / Math.max(0.45, cam.zoom) + 280;
    const viewH = cam.height / Math.max(0.45, cam.zoom) + 280;
    const cx = cam.scrollX + cam.width * 0.5;
    const cy = cam.scrollY + cam.height * 0.5;
    const halfW = viewW * 0.5;
    const halfH = viewH * 0.5;
    const speed = Math.hypot(playerVel.x, playerVel.y);
    const streakScale = speed > 45 ? Math.min(0.085, (speed - 45) / 4800) : 0;

    this.dustGraphics.clear();
    for (const d of this.dust) {
      let rx = ((d.x - cx) % viewW + viewW) % viewW;
      if (rx > halfW) rx -= viewW;
      let ry = ((d.y - cy) % viewH + viewH) % viewH;
      if (ry > halfH) ry -= viewH;
      const wx = cx + rx;
      const wy = cy + ry;
      if (streakScale > 0) {
        this.dustGraphics.lineStyle(1.3 * d.depthScale, 0xbae6fd, d.alpha);
        this.dustGraphics.lineBetween(wx, wy, wx - playerVel.x * streakScale * d.depthScale, wy - playerVel.y * streakScale * d.depthScale);
      } else {
        this.dustGraphics.fillStyle(0xbae6fd, d.alpha * 0.75);
        this.dustGraphics.fillCircle(wx, wy, 1.2 * d.depthScale);
      }
    }
  }

  destroy(): void {
    for (const c of this.clouds) c.destroy();
    for (const a of this.asteroids) a.sprite.destroy();
    this.clouds.length = 0;
    this.asteroids.length = 0;
    this.ringGraphics.destroy();
    this.laneGraphics.destroy();
    this.dustGraphics.destroy();
  }
}
