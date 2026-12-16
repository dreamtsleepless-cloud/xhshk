import Phaser from 'phaser';
import type { StationRole } from '../../core/types';
import { FACTION_PALETTES, type FactionPaletteId } from './MetallicPalette';

export const STATION_RING_TEX_SIZE = 320;
export const STATION_HUB_TEX_SIZE = 340;

export interface StationBeaconSpec {
  x: number;
  y: number;
  color: number;
  phaseOffset: number;
}

function drawRingSectorPlates(
  ctx: CanvasRenderingContext2D,
  cx: number,
  cy: number,
  innerR: number,
  outerR: number,
  segments: number,
  light: string,
  mid: string,
  dark: string,
  trim: string,
  trimAlt: string,
): void {
  const gap = 0.035;
  for (let i = 0; i < segments; i++) {
    const a0 = (i / segments) * Math.PI * 2 + gap;
    const a1 = ((i + 1) / segments) * Math.PI * 2 - gap;
    const midA = (a0 + a1) * 0.5;

    ctx.beginPath();
    ctx.arc(cx, cy, outerR, a0, a1);
    ctx.arc(cx, cy, innerR, a1, a0, true);
    ctx.closePath();

    const gx0 = cx + Math.cos(a0) * innerR;
    const gy0 = cy + Math.sin(a0) * innerR;
    const gx1 = cx + Math.cos(a1) * outerR;
    const gy1 = cy + Math.sin(a1) * outerR;
    const grad = ctx.createLinearGradient(gx0, gy0, gx1, gy1);
    grad.addColorStop(0, light);
    grad.addColorStop(0.5, mid);
    grad.addColorStop(1, dark);
    ctx.fillStyle = grad;
    ctx.fill();
    ctx.strokeStyle = '#090e18';
    ctx.lineWidth = 2;
    ctx.stroke();

    // 内外倒角边缘高光与接缝细节
    ctx.strokeStyle = 'rgba(226, 232, 240, 0.34)';
    ctx.lineWidth = 1.4;
    ctx.beginPath();
    ctx.arc(cx, cy, outerR - 2, a0 + 0.02, a1 - 0.02);
    ctx.stroke();

    // 停靠舱口凹槽与微亮引导灯
    if (i % 2 === 0) {
      const bayR = (innerR + outerR) * 0.5;
      ctx.save();
      ctx.translate(cx + Math.cos(midA) * bayR, cy + Math.sin(midA) * bayR);
      ctx.rotate(midA + Math.PI / 2);
      ctx.fillStyle = '#090e18';
      ctx.fillRect(-10, -5, 20, 10);
      ctx.fillStyle = trim;
      ctx.fillRect(-7, -2, 14, 3);
      ctx.restore();
    } else {
      ctx.save();
      ctx.translate(cx + Math.cos(midA) * (outerR - 6), cy + Math.sin(midA) * (outerR - 6));
      ctx.rotate(midA + Math.PI / 2);
      ctx.fillStyle = trimAlt;
      ctx.fillRect(-10, -2, 20, 4);
      ctx.restore();
    }
  }
}

export function getOrBakeStationRingTexture(
  scene: Phaser.Scene,
  paletteId: FactionPaletteId,
  role: StationRole,
  abandoned = false,
): string {
  const key = `station_ring_${paletteId}_${role}_${abandoned ? 'ab' : 'act'}`;
  if (scene.textures.exists(key)) return key;

  const palette = FACTION_PALETTES[paletteId];
  const tex = scene.textures.createCanvas(key, STATION_RING_TEX_SIZE, STATION_RING_TEX_SIZE);
  if (!tex) return key;

  const ctx = tex.getContext();
  const cx = STATION_RING_TEX_SIZE * 0.5;
  const cy = STATION_RING_TEX_SIZE * 0.5;
  ctx.clearRect(0, 0, STATION_RING_TEX_SIZE, STATION_RING_TEX_SIZE);

  // 外围金属环暗底骨架圈
  ctx.strokeStyle = '#0f172a';
  ctx.lineWidth = 22;
  ctx.beginPath();
  ctx.arc(cx, cy, 108, 0, Math.PI * 2);
  ctx.stroke();

  const segments = role === 'capital' ? 12 : role === 'outpost' ? 8 : 10;
  drawRingSectorPlates(
    ctx,
    cx,
    cy,
    92,
    120,
    segments,
    abandoned ? '#52525b' : palette.plateLight,
    abandoned ? '#3f3f46' : palette.plateMid,
    abandoned ? '#18181b' : palette.plateDark,
    abandoned ? '#71717a' : palette.trim,
    abandoned ? '#27272a' : palette.trimSecondary,
  );

  // 主城加装外层强化船坞护环
  if (role === 'capital') {
    drawRingSectorPlates(
      ctx,
      cx,
      cy,
      125,
      138,
      6,
      abandoned ? '#3f3f46' : palette.plateMid,
      abandoned ? '#27272a' : palette.plateDark,
      '#090e18',
      abandoned ? '#52525b' : palette.trim,
      '#1e293b',
    );
  } else if (role === 'outpost') {
    // 前哨站四角外挂装甲炮台节点
    for (let i = 0; i < 4; i++) {
      const ang = (i / 4) * Math.PI * 2 + Math.PI / 4;
      ctx.save();
      ctx.translate(cx + Math.cos(ang) * 124, cy + Math.sin(ang) * 124);
      ctx.rotate(ang);
      ctx.fillStyle = palette.plateDark;
      ctx.strokeStyle = '#090e18';
      ctx.lineWidth = 1.6;
      ctx.fillRect(-8, -11, 18, 22);
      ctx.strokeRect(-8, -11, 18, 22);
      ctx.fillStyle = palette.trim;
      ctx.fillRect(4, -5, 5, 10);
      ctx.restore();
    }
  }

  tex.refresh();
  return key;
}

function drawSolarWing(ctx: CanvasRenderingContext2D, x: number, y: number, w: number, h: number): void {
  ctx.fillStyle = '#0f172a';
  ctx.fillRect(x - 2, y - 2, w + 4, h + 4);
  const g = ctx.createLinearGradient(x, y, x + w, y + h);
  g.addColorStop(0, '#1e3a8a');
  g.addColorStop(0.5, '#0f295c');
  g.addColorStop(1, '#172554');
  ctx.fillStyle = g;
  ctx.fillRect(x, y, w, h);

  // 深蓝光伏格纹线
  ctx.strokeStyle = 'rgba(148, 163, 184, 0.52)';
  ctx.lineWidth = 1;
  for (let gx = x + 9; gx < x + w; gx += 9) {
    ctx.beginPath();
    ctx.moveTo(gx, y);
    ctx.lineTo(gx, y + h);
    ctx.stroke();
  }
  for (let gy = y + 8; gy < y + h; gy += 8) {
    ctx.beginPath();
    ctx.moveTo(x, gy);
    ctx.lineTo(x + w, gy);
    ctx.stroke();
  }
  ctx.strokeStyle = '#64748b';
  ctx.lineWidth = 1.5;
  ctx.strokeRect(x, y, w, h);
}

function paintStationTrussLayer(
  ctx: CanvasRenderingContext2D,
  cx: number,
  cy: number,
  palette: (typeof FACTION_PALETTES)[FactionPaletteId],
  role: StationRole,
  abandoned: boolean,
): void {
  const wingAngles = role === 'capital' ? [Math.PI * 0.25, Math.PI * 0.75, Math.PI * 1.25, Math.PI * 1.75] : [Math.PI * 0.25, Math.PI * 1.25];
  for (const ang of wingAngles) {
    ctx.save();
    ctx.translate(cx, cy);
    ctx.rotate(ang);
    ctx.fillStyle = '#334155';
    ctx.fillRect(92, -3, 30, 6);
    drawSolarWing(ctx, 118, -22, 42, 18);
    drawSolarWing(ctx, 118, 4, 42, 18);
    ctx.restore();
  }

  const spokes = role === 'capital' ? 6 : 4;
  for (let i = 0; i < spokes; i++) {
    const ang = (i / spokes) * Math.PI * 2;
    ctx.save();
    ctx.translate(cx, cy);
    ctx.rotate(ang);
    ctx.fillStyle = '#1e293b';
    ctx.fillRect(32, -7, 74, 14);
    ctx.strokeStyle = '#64748b';
    ctx.lineWidth = 1.4;
    ctx.strokeRect(32, -7, 74, 14);
    ctx.strokeStyle = '#475569';
    ctx.beginPath();
    for (let tx = 36; tx < 98; tx += 14) {
      ctx.moveTo(tx, -6);
      ctx.lineTo(tx + 12, 6);
      ctx.moveTo(tx + 12, -6);
      ctx.lineTo(tx, 6);
    }
    ctx.stroke();
    ctx.fillStyle = abandoned ? '#52525b' : palette.trim;
    ctx.fillRect(58, -2, 16, 4);
    ctx.restore();
  }
}

function paintStationSpireLayer(
  ctx: CanvasRenderingContext2D,
  cx: number,
  cy: number,
  palette: (typeof FACTION_PALETTES)[FactionPaletteId],
  role: StationRole,
  abandoned: boolean,
): void {
  const hubR = role === 'capital' ? 50 : role === 'outpost' ? 42 : 44;
  ctx.fillStyle = 'rgba(2, 6, 23, 0.72)';
  ctx.beginPath();
  ctx.arc(cx + 5, cy + 6, hubR + 6, 0, Math.PI * 2);
  ctx.fill();

  ctx.fillStyle = '#090e18';
  ctx.beginPath();
  ctx.arc(cx, cy, hubR + 4, 0, Math.PI * 2);
  ctx.fill();

  const outerGrad = ctx.createRadialGradient(cx - 12, cy - 12, 8, cx, cy, hubR);
  outerGrad.addColorStop(0, abandoned ? '#52525b' : palette.plateLight);
  outerGrad.addColorStop(0.65, abandoned ? '#27272a' : palette.plateMid);
  outerGrad.addColorStop(1, '#0f172a');
  ctx.fillStyle = outerGrad;
  ctx.beginPath();
  ctx.arc(cx, cy, hubR, 0, Math.PI * 2);
  ctx.fill();
  ctx.strokeStyle = '#94a3b8';
  ctx.lineWidth = 1.5;
  ctx.stroke();

  ctx.fillStyle = abandoned ? '#27272a' : palette.plateDark;
  ctx.beginPath();
  ctx.arc(cx, cy, hubR * 0.68, 0, Math.PI * 2);
  ctx.fill();
  ctx.strokeStyle = '#090e18';
  ctx.lineWidth = 2;
  ctx.stroke();

  ctx.strokeStyle = 'rgba(226, 232, 240, 0.35)';
  ctx.lineWidth = 1.2;
  for (let i = 0; i < 6; i++) {
    const a = (i / 6) * Math.PI * 2;
    ctx.beginPath();
    ctx.moveTo(cx + Math.cos(a) * 16, cy + Math.sin(a) * 16);
    ctx.lineTo(cx + Math.cos(a) * (hubR - 4), cy + Math.sin(a) * (hubR - 4));
    ctx.stroke();
  }

  const coreR = 16;
  ctx.fillStyle = '#050814';
  ctx.beginPath();
  ctx.arc(cx, cy, coreR, 0, Math.PI * 2);
  ctx.fill();
  const coreGlow = ctx.createRadialGradient(cx, cy, 2, cx, cy, coreR - 2);
  if (abandoned) {
    coreGlow.addColorStop(0, '#64748b');
    coreGlow.addColorStop(1, 'rgba(30, 41, 59, 0)');
  } else {
    coreGlow.addColorStop(0, '#ffffff');
    coreGlow.addColorStop(0.42, palette.glow);
    coreGlow.addColorStop(1, 'rgba(14, 116, 144, 0)');
  }
  ctx.fillStyle = coreGlow;
  ctx.beginPath();
  ctx.arc(cx, cy, coreR - 2, 0, Math.PI * 2);
  ctx.fill();
}

export function getOrBakeStationTrussTexture(
  scene: Phaser.Scene,
  paletteId: FactionPaletteId,
  role: StationRole,
  abandoned = false,
): string {
  const key = `station_truss_${paletteId}_${role}_${abandoned ? 'ab' : 'act'}`;
  if (scene.textures.exists(key)) return key;
  const tex = scene.textures.createCanvas(key, STATION_HUB_TEX_SIZE, STATION_HUB_TEX_SIZE);
  if (!tex) return key;
  const ctx = tex.getContext();
  ctx.clearRect(0, 0, STATION_HUB_TEX_SIZE, STATION_HUB_TEX_SIZE);
  paintStationTrussLayer(ctx, STATION_HUB_TEX_SIZE * 0.5, STATION_HUB_TEX_SIZE * 0.5, FACTION_PALETTES[paletteId], role, abandoned);
  tex.refresh();
  return key;
}

export function getOrBakeStationSpireTexture(
  scene: Phaser.Scene,
  paletteId: FactionPaletteId,
  role: StationRole,
  abandoned = false,
): string {
  const key = `station_spire_${paletteId}_${role}_${abandoned ? 'ab' : 'act'}`;
  if (scene.textures.exists(key)) return key;
  const tex = scene.textures.createCanvas(key, STATION_HUB_TEX_SIZE, STATION_HUB_TEX_SIZE);
  if (!tex) return key;
  const ctx = tex.getContext();
  ctx.clearRect(0, 0, STATION_HUB_TEX_SIZE, STATION_HUB_TEX_SIZE);
  paintStationSpireLayer(ctx, STATION_HUB_TEX_SIZE * 0.5, STATION_HUB_TEX_SIZE * 0.5, FACTION_PALETTES[paletteId], role, abandoned);
  tex.refresh();
  return key;
}

export function getOrBakeStationHubTexture(
  scene: Phaser.Scene,
  paletteId: FactionPaletteId,
  role: StationRole,
  abandoned = false,
): string {
  const key = `station_hub_${paletteId}_${role}_${abandoned ? 'ab' : 'act'}`;
  if (scene.textures.exists(key)) return key;

  const palette = FACTION_PALETTES[paletteId];
  const tex = scene.textures.createCanvas(key, STATION_HUB_TEX_SIZE, STATION_HUB_TEX_SIZE);
  if (!tex) return key;

  const ctx = tex.getContext();
  const cx = STATION_HUB_TEX_SIZE * 0.5;
  const cy = STATION_HUB_TEX_SIZE * 0.5;
  ctx.clearRect(0, 0, STATION_HUB_TEX_SIZE, STATION_HUB_TEX_SIZE);
  paintStationTrussLayer(ctx, cx, cy, palette, role, abandoned);
  paintStationSpireLayer(ctx, cx, cy, palette, role, abandoned);

  tex.refresh();
  return key;
}

export function getStationBeaconOffsets(role: StationRole, scale: number): StationBeaconSpec[] {
  const spokes = role === 'capital' ? 6 : 4;
  const dist = 104 * scale;
  const specs: StationBeaconSpec[] = [];
  for (let i = 0; i < spokes; i++) {
    const ang = (i / spokes) * Math.PI * 2;
    specs.push({
      x: Math.cos(ang) * dist,
      y: Math.sin(ang) * dist,
      color: i % 2 === 0 ? 0xef4444 : 0x22c55e,
      phaseOffset: i * 0.9,
    });
  }
  return specs;
}
