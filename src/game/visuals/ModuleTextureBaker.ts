import Phaser from 'phaser';
import { getModuleDef } from '../../core/shipGrid';
import type { ModuleDefinition } from '../../core/types';
import { FACTION_PALETTES, type FactionPaletteId, type FactionVisualPalette } from './MetallicPalette';

export const MODULE_TEX_SIZE = 64;
const PAD = 8;
const INNER = MODULE_TEX_SIZE - PAD * 2; // 48px -> scales 0.5x to exact 24px TILE_SIZE
const CHAMFER = 11;

export function computeCornerMask(gx: number, gy: number, occupied: ReadonlySet<string>): number {
  const n = occupied.has(`${gx},${gy - 1}`);
  const s = occupied.has(`${gx},${gy + 1}`);
  const w = occupied.has(`${gx - 1},${gy}`);
  const e = occupied.has(`${gx + 1},${gy}`);
  let mask = 0;
  if (!n && !w) mask |= 1; // TL exposed
  if (!n && !e) mask |= 2; // TR exposed
  if (!s && !e) mask |= 4; // BR exposed
  if (!s && !w) mask |= 8; // BL exposed
  return mask;
}

export function traceChamferRect(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  c: number,
  mask: number,
): void {
  const tl = (mask & 1) !== 0 ? c : 0;
  const tr = (mask & 2) !== 0 ? c : 0;
  const br = (mask & 4) !== 0 ? c : 0;
  const bl = (mask & 8) !== 0 ? c : 0;
  ctx.beginPath();
  ctx.moveTo(x + tl, y);
  ctx.lineTo(x + w - tr, y);
  if (tr > 0) ctx.lineTo(x + w, y + tr);
  ctx.lineTo(x + w, y + h - br);
  if (br > 0) ctx.lineTo(x + w - br, y + h);
  ctx.lineTo(x + bl, y + h);
  if (bl > 0) ctx.lineTo(x, y + h - bl);
  ctx.lineTo(x, y + tl);
  if (tl > 0) ctx.lineTo(x + tl, y);
  ctx.closePath();
}

function paintArmorPlate(
  ctx: CanvasRenderingContext2D,
  palette: FactionVisualPalette,
  cornerMask: number,
  moduleId: string,
): void {
  const x = PAD;
  const y = PAD;
  const w = INNER;
  const h = INNER;

  traceChamferRect(ctx, x, y, w, h, CHAMFER, cornerMask);
  ctx.save();
  ctx.clip();

  const grad = ctx.createLinearGradient(x, y, x + w, y + h);
  grad.addColorStop(0, palette.plateLight);
  grad.addColorStop(0.52, palette.plateMid);
  grad.addColorStop(1, palette.plateDark);
  ctx.fillStyle = grad;
  ctx.fillRect(x, y, w, h);

  // 斜向拉丝金属高光
  ctx.fillStyle = 'rgba(255, 255, 255, 0.06)';
  for (let i = -h; i < w + h; i += 10) {
    ctx.beginPath();
    ctx.moveTo(x + i, y);
    ctx.lineTo(x + i + 4, y);
    ctx.lineTo(x + i - 14, y + h);
    ctx.lineTo(x + i - 18, y + h);
    ctx.closePath();
    ctx.fill();
  }

  // 轻微接缝纹
  ctx.strokeStyle = 'rgba(9, 14, 24, 0.42)';
  ctx.lineWidth = 1;
  ctx.beginPath();
  ctx.moveTo(x + 4, y + h * 0.5);
  ctx.lineTo(x + w - 4, y + h * 0.5);
  ctx.moveTo(x + w * 0.5, y + 4);
  ctx.lineTo(x + w * 0.5, y + h - 4);
  ctx.stroke();

  // 派系局部色带涂装（低饱和底盘 + 局部识别色带）
  if (palette.hazardStripes) {
    ctx.fillStyle = palette.trim;
    ctx.fillRect(x + 2, y + h - 9, w - 4, 5);
    ctx.fillStyle = palette.trimSecondary;
    for (let sx = x; sx < x + w; sx += 10) {
      ctx.beginPath();
      ctx.moveTo(sx, y + h - 9);
      ctx.lineTo(sx + 5, y + h - 9);
      ctx.lineTo(sx + 2, y + h - 4);
      ctx.lineTo(sx - 3, y + h - 4);
      ctx.closePath();
      ctx.fill();
    }
  } else if (palette.crimsonSlash) {
    ctx.fillStyle = palette.trim;
    ctx.beginPath();
    ctx.moveTo(x + 5, y + 2);
    ctx.lineTo(x + 15, y + 2);
    ctx.lineTo(x + 25, y + h - 2);
    ctx.lineTo(x + 15, y + h - 2);
    ctx.closePath();
    ctx.fill();
  } else if (palette.weathered) {
    // 海盗铁锈焦痕斑块 + 橘红斑驳条纹
    ctx.fillStyle = 'rgba(18, 13, 11, 0.36)';
    ctx.beginPath();
    ctx.arc(x + w * 0.72, y + h * 0.28, 9, 0, Math.PI * 2);
    ctx.arc(x + w * 0.24, y + h * 0.78, 7, 0, Math.PI * 2);
    ctx.fill();
    ctx.fillStyle = palette.trim;
    ctx.globalAlpha = 0.82;
    ctx.fillRect(x + 4, y + 4, 5, h - 8);
    ctx.fillRect(x + w - 9, y + 8, 4, h - 16);
    ctx.globalAlpha = 1;
  } else if (moduleId !== 'ram_prow') {
    ctx.fillStyle = palette.trim;
    ctx.globalAlpha = 0.85;
    ctx.fillRect(x + 3, y + 4, 4, 14);
    ctx.fillRect(x + w - 7, y + 4, 4, 14);
    ctx.globalAlpha = 1;
  }

  // 左上亮斜边、右下暗倒角
  ctx.strokeStyle = palette.bevelHighlight;
  ctx.lineWidth = 2;
  ctx.beginPath();
  ctx.moveTo(x + ((cornerMask & 8) ? 2 : 1), y + h - ((cornerMask & 8) ? CHAMFER : 1));
  ctx.lineTo(x + 1, y + ((cornerMask & 1) ? CHAMFER : 1));
  if (cornerMask & 1) ctx.lineTo(x + CHAMFER, y + 1);
  ctx.lineTo(x + w - ((cornerMask & 2) ? CHAMFER : 1), y + 1);
  ctx.stroke();

  ctx.strokeStyle = palette.bevelShadow;
  ctx.lineWidth = 2;
  ctx.beginPath();
  ctx.moveTo(x + w - 1, y + ((cornerMask & 2) ? CHAMFER : 1));
  ctx.lineTo(x + w - 1, y + h - ((cornerMask & 4) ? CHAMFER : 1));
  if (cornerMask & 4) ctx.lineTo(x + w - CHAMFER, y + h - 1);
  ctx.lineTo(x + ((cornerMask & 8) ? CHAMFER : 1), y + h - 1);
  ctx.stroke();

  // 微铆钉
  ctx.fillStyle = 'rgba(226, 232, 240, 0.55)';
  for (const [rx, ry] of [
    [x + 11, y + 6],
    [x + w - 11, y + 6],
    [x + 11, y + h - 6],
    [x + w - 11, y + h - 6],
  ]) {
    ctx.fillRect(rx - 1, ry - 1, 2, 2);
  }
  ctx.restore();

  traceChamferRect(ctx, x, y, w, h, CHAMFER, cornerMask);
  ctx.strokeStyle = 'rgba(2, 6, 23, 0.72)';
  ctx.lineWidth = 1.4;
  ctx.stroke();
}

function drawSteelBevelBar(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  dark = '#1e293b',
  light = '#94a3b8',
): void {
  const g = ctx.createLinearGradient(x, y, x + w, y);
  g.addColorStop(0, dark);
  g.addColorStop(0.45, light);
  g.addColorStop(1, '#0f172a');
  ctx.fillStyle = g;
  ctx.fillRect(x, y, w, h);
  ctx.strokeStyle = 'rgba(2, 6, 23, 0.85)';
  ctx.lineWidth = 1;
  ctx.strokeRect(x, y, w, h);
}

function paintComponentTopLayer(
  ctx: CanvasRenderingContext2D,
  def: ModuleDefinition,
  palette: FactionVisualPalette,
): void {
  const cx = MODULE_TEX_SIZE * 0.5;
  const cy = MODULE_TEX_SIZE * 0.5;

  if (def.id === 'ram_prow') {
    // 尖锐楔形重装甲冲角（向前突破边界） + 锯齿强化钢刺
    ctx.save();
    ctx.beginPath();
    ctx.moveTo(cx, 1);
    ctx.lineTo(cx + 22, PAD + INNER - 2);
    ctx.lineTo(cx + 12, PAD + INNER + 2);
    ctx.lineTo(cx - 12, PAD + INNER + 2);
    ctx.lineTo(cx - 22, PAD + INNER - 2);
    ctx.closePath();
    const g = ctx.createLinearGradient(cx - 20, 4, cx + 20, 52);
    g.addColorStop(0, '#cbd5e1');
    g.addColorStop(0.5, palette.plateMid);
    g.addColorStop(1, palette.plateDark);
    ctx.fillStyle = g;
    ctx.fill();
    ctx.strokeStyle = '#090e18';
    ctx.lineWidth = 1.8;
    ctx.stroke();

    // 中脊高光 & 派系条纹
    ctx.strokeStyle = 'rgba(248, 250, 252, 0.68)';
    ctx.lineWidth = 1.8;
    ctx.beginPath();
    ctx.moveTo(cx, 3);
    ctx.lineTo(cx, 50);
    ctx.stroke();

    ctx.fillStyle = palette.trim;
    ctx.beginPath();
    ctx.moveTo(cx - 11, 30);
    ctx.lineTo(cx - 4, 24);
    ctx.lineTo(cx - 6, 44);
    ctx.lineTo(cx - 14, 44);
    ctx.closePath();
    ctx.fill();

    // 锯齿强化钢刺
    ctx.fillStyle = '#e2e8f0';
    for (const [sx, sy, dir] of [
      [cx - 8, 18, -1],
      [cx - 13, 30, -1],
      [cx + 8, 18, 1],
      [cx + 13, 30, 1],
    ] as const) {
      ctx.beginPath();
      ctx.moveTo(sx, sy - 3);
      ctx.lineTo(sx + dir * 7, sy - 6);
      ctx.lineTo(sx + dir * 2, sy + 4);
      ctx.closePath();
      ctx.fill();
    }
    ctx.restore();
    return;
  }

  if (def.id === 'weapon_railgun') {
    // 磁轨主炮：深钢底座 + 细长双导轨突出至顶端 + 电容发光缝
    drawSteelBevelBar(ctx, cx - 10, 22, 20, 24, '#1e293b', '#475569');
    drawSteelBevelBar(ctx, cx - 6, 1, 4, 34, '#334155', '#cbd5e1');
    drawSteelBevelBar(ctx, cx + 2, 1, 4, 34, '#334155', '#cbd5e1');
    ctx.fillStyle = '#38bdf8';
    ctx.fillRect(cx - 1.5, 4, 3, 28);
    ctx.fillStyle = '#e0f2fe';
    ctx.fillRect(cx - 0.8, 6, 1.6, 22);
    ctx.fillStyle = palette.trim;
    ctx.fillRect(cx - 8, 36, 16, 4);
    return;
  }

  if (def.id === 'weapon_scatter') {
    // 宽口散弹发射器：厚重炮座 + 三联宽口炮管 + 散热护罩
    drawSteelBevelBar(ctx, cx - 12, 24, 24, 20, '#1e293b', '#64748b');
    drawSteelBevelBar(ctx, cx - 10, 3, 5, 24, '#334155', '#94a3b8');
    drawSteelBevelBar(ctx, cx - 2.5, 2, 5, 25, '#334155', '#cbd5e1');
    drawSteelBevelBar(ctx, cx + 5, 3, 5, 24, '#334155', '#94a3b8');
    ctx.fillStyle = '#f87171';
    ctx.fillRect(cx - 8, 25, 16, 3);
    return;
  }

  if (def.id === 'weapon_pd_turret') {
    // 360° 全向近防炮塔：环轨转塔底座 + 紧凑双管 + 黄色雷达环
    ctx.strokeStyle = 'rgba(250, 204, 21, 0.72)';
    ctx.lineWidth = 1.6;
    ctx.beginPath();
    ctx.arc(cx, cy, 17, 0, Math.PI * 2);
    ctx.stroke();
    ctx.fillStyle = '#1e293b';
    ctx.beginPath();
    ctx.arc(cx, cy, 12, 0, Math.PI * 2);
    ctx.fill();
    ctx.strokeStyle = '#94a3b8';
    ctx.lineWidth = 1.2;
    ctx.stroke();
    drawSteelBevelBar(ctx, cx - 5, 7, 3, 21, '#334155', '#e2e8f0');
    drawSteelBevelBar(ctx, cx + 2, 7, 3, 21, '#334155', '#e2e8f0');
    ctx.fillStyle = '#facc15';
    ctx.beginPath();
    ctx.arc(cx, cy + 2, 4, 0, Math.PI * 2);
    ctx.fill();
    return;
  }

  if (def.id === 'hull_composite') {
    // 重型复合装甲：斜切厚钢叠层 + 十字防穿甲衬板
    drawSteelBevelBar(ctx, PAD + 5, PAD + 5, INNER - 10, INNER - 10, '#0f172a', '#cbd5e1');
    ctx.fillStyle = '#334155';
    ctx.fillRect(PAD + 9, PAD + 9, INNER - 18, INNER - 18);
    ctx.strokeStyle = '#e2e8f0';
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.moveTo(PAD + 9, PAD + 9);
    ctx.lineTo(PAD + INNER - 9, PAD + INNER - 9);
    ctx.moveTo(PAD + INNER - 9, PAD + 9);
    ctx.lineTo(PAD + 9, PAD + INNER - 9);
    ctx.stroke();
    ctx.fillStyle = '#94a3b8';
    ctx.fillRect(cx - 5, cy - 5, 10, 10);
    return;
  }

  if (def.id === 'thruster_vector') {
    // 矢量侧推引擎：主喷管 + 左右侧偏转辅助喷口
    ctx.fillStyle = '#0f172a';
    ctx.fillRect(cx - 14, PAD + 5, 28, 28);
    drawSteelBevelBar(ctx, cx - 10, PAD + 7, 20, 22, '#334155', '#cbd5e1');
    drawSteelBevelBar(ctx, PAD + 3, cy - 6, 8, 12, '#1e293b', '#f97316');
    drawSteelBevelBar(ctx, PAD + INNER - 11, cy - 6, 8, 12, '#1e293b', '#f97316');
    ctx.fillStyle = '#fb923c';
    ctx.beginPath();
    ctx.moveTo(cx - 11, 43);
    ctx.lineTo(cx + 11, 43);
    ctx.lineTo(cx + 15, 62);
    ctx.lineTo(cx - 15, 62);
    ctx.closePath();
    ctx.fill();
    ctx.fillStyle = '#fef08a';
    ctx.fillRect(cx - 7, 56, 14, 4);
    return;
  }

  if (def.id === 'gyro_stabilizer') {
    // 姿态陀螺仪：双交叉环 + 亮青中心动量飞轮
    ctx.fillStyle = '#090e18';
    ctx.beginPath();
    ctx.arc(cx, cy, 15, 0, Math.PI * 2);
    ctx.fill();
    ctx.strokeStyle = '#38bdf8';
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.ellipse(cx, cy, 14, 6, 0.55, 0, Math.PI * 2);
    ctx.stroke();
    ctx.strokeStyle = '#7dd3fc';
    ctx.beginPath();
    ctx.ellipse(cx, cy, 14, 6, -0.55, 0, Math.PI * 2);
    ctx.stroke();
    ctx.fillStyle = '#e0f2fe';
    ctx.beginPath();
    ctx.arc(cx, cy, 4.5, 0, Math.PI * 2);
    ctx.fill();
    return;
  }

  if (def.id === 'heat_sink') {
    // 超载散热电容：多排垂直青绿导热鳍片
    ctx.fillStyle = '#0f172a';
    ctx.fillRect(PAD + 7, PAD + 7, INNER - 14, INNER - 14);
    for (let sx = PAD + 10; sx <= PAD + INNER - 13; sx += 7) {
      drawSteelBevelBar(ctx, sx, PAD + 9, 4, INNER - 18, '#134e4a', '#2dd4bf');
    }
    ctx.fillStyle = '#99f6e4';
    ctx.fillRect(PAD + 8, cy - 2, INNER - 16, 4);
    return;
  }

  if (def.id === 'reactor_fusion') {
    // 高能聚变堆：六边形重壳 + 高亮翠绿-白热聚变核心
    ctx.fillStyle = '#090e18';
    ctx.beginPath();
    ctx.arc(cx, cy, 16, 0, Math.PI * 2);
    ctx.fill();
    ctx.strokeStyle = '#34d399';
    ctx.lineWidth = 2.4;
    ctx.stroke();
    const glow = ctx.createRadialGradient(cx, cy, 1, cx, cy, 13);
    glow.addColorStop(0, '#ffffff');
    glow.addColorStop(0.45, '#34d399');
    glow.addColorStop(1, 'rgba(6, 78, 59, 0)');
    ctx.fillStyle = glow;
    ctx.beginPath();
    ctx.arc(cx, cy, 13, 0, Math.PI * 2);
    ctx.fill();
    ctx.fillStyle = '#1e293b';
    ctx.fillRect(cx - 12, cy - 1.5, 24, 3);
    ctx.fillRect(cx - 1.5, cy - 12, 3, 24);
    ctx.fillStyle = '#a7f3d0';
    ctx.beginPath();
    ctx.arc(cx, cy, 3.2, 0, Math.PI * 2);
    ctx.fill();
    return;
  }

  if (def.id === 'shield_array') {
    // 重型护盾阵列：双层六角偏转线圈
    ctx.fillStyle = '#082f49';
    ctx.beginPath();
    ctx.arc(cx, cy, 16, 0, Math.PI * 2);
    ctx.fill();
    ctx.strokeStyle = '#38bdf8';
    ctx.lineWidth = 2.2;
    ctx.stroke();
    ctx.strokeStyle = '#bae6fd';
    ctx.lineWidth = 1.8;
    ctx.beginPath();
    ctx.arc(cx, cy, 10.5, 0, Math.PI * 2);
    ctx.stroke();
    for (let i = 0; i < 4; i++) {
      const a = (i * Math.PI) / 2;
      ctx.fillStyle = '#e0f2fe';
      ctx.fillRect(cx + Math.cos(a) * 12 - 2, cy + Math.sin(a) * 12 - 2, 4, 4);
    }
    ctx.fillStyle = '#ffffff';
    ctx.beginPath();
    ctx.arc(cx, cy, 4.5, 0, Math.PI * 2);
    ctx.fill();
    return;
  }

  if (def.id === 'core_boss') {
    // 深渊母舰主核：暗红装甲舰桥 + 猩红脉动核心
    ctx.fillStyle = '#1e1b2e';
    ctx.beginPath();
    ctx.moveTo(cx, 10);
    ctx.lineTo(cx + 18, 22);
    ctx.lineTo(cx + 18, 46);
    ctx.lineTo(cx - 18, 46);
    ctx.lineTo(cx - 18, 22);
    ctx.closePath();
    ctx.fill();
    ctx.strokeStyle = '#f43f5e';
    ctx.lineWidth = 2;
    ctx.stroke();
    const glow = ctx.createRadialGradient(cx, cy + 2, 2, cx, cy + 2, 11);
    glow.addColorStop(0, '#fff1f2');
    glow.addColorStop(0.5, '#f43f5e');
    glow.addColorStop(1, 'rgba(136, 19, 55, 0)');
    ctx.fillStyle = glow;
    ctx.beginPath();
    ctx.arc(cx, cy + 2, 11, 0, Math.PI * 2);
    ctx.fill();
    return;
  }

  switch (def.category) {
    case 'core': {
      // 装甲舰桥 + 深青高光观测窗 + 柔和脉动核心
      ctx.fillStyle = '#1e293b';
      ctx.beginPath();
      ctx.moveTo(cx, 12);
      ctx.lineTo(cx + 15, 22);
      ctx.lineTo(cx + 15, 44);
      ctx.lineTo(cx - 15, 44);
      ctx.lineTo(cx - 15, 22);
      ctx.closePath();
      ctx.fill();
      ctx.strokeStyle = '#94a3b8';
      ctx.lineWidth = 1.5;
      ctx.stroke();

      // 深青高光观测窗
      const canopy = ctx.createLinearGradient(cx - 8, 14, cx + 8, 28);
      canopy.addColorStop(0, '#7dd3fc');
      canopy.addColorStop(0.55, '#0284c7');
      canopy.addColorStop(1, '#082f49');
      ctx.fillStyle = canopy;
      ctx.beginPath();
      ctx.moveTo(cx, 14);
      ctx.lineTo(cx + 9, 22);
      ctx.lineTo(cx + 6, 28);
      ctx.lineTo(cx - 6, 28);
      ctx.lineTo(cx - 9, 22);
      ctx.closePath();
      ctx.fill();

      // 中央能量核心窗口
      ctx.fillStyle = '#090e18';
      ctx.beginPath();
      ctx.arc(cx, cy + 5, 6.5, 0, Math.PI * 2);
      ctx.fill();
      const coreGlow = ctx.createRadialGradient(cx, cy + 5, 1, cx, cy + 5, 6);
      coreGlow.addColorStop(0, '#ecfeff');
      coreGlow.addColorStop(0.5, palette.glow);
      coreGlow.addColorStop(1, 'rgba(14, 116, 144, 0)');
      ctx.fillStyle = coreGlow;
      ctx.beginPath();
      ctx.arc(cx, cy + 5, 6, 0, Math.PI * 2);
      ctx.fill();
      break;
    }
    case 'weapon': {
      // 双联脉冲炮塔：圆形钢底座 + 突出双联炮管
      drawSteelBevelBar(ctx, cx - 7, 1, 4.5, 25, '#334155', '#cbd5e1');
      drawSteelBevelBar(ctx, cx + 2.5, 1, 4.5, 25, '#334155', '#cbd5e1');
      ctx.fillStyle = '#e2e8f0';
      ctx.fillRect(cx - 7, 1, 4.5, 3);
      ctx.fillRect(cx + 2.5, 1, 4.5, 3);

      const turret = ctx.createRadialGradient(cx - 3, cy + 1, 2, cx, cy + 4, 13);
      turret.addColorStop(0, '#94a3b8');
      turret.addColorStop(0.6, '#334155');
      turret.addColorStop(1, '#0f172a');
      ctx.fillStyle = turret;
      ctx.beginPath();
      ctx.arc(cx, cy + 4, 12, 0, Math.PI * 2);
      ctx.fill();
      ctx.strokeStyle = '#090e18';
      ctx.lineWidth = 1.5;
      ctx.stroke();

      ctx.fillStyle = palette.trim;
      ctx.fillRect(cx - 5, cy + 3, 10, 3);
      break;
    }
    case 'thruster': {
      // 深色梯形喷口外壳 + 突出尾部喷管
      ctx.fillStyle = '#0f172a';
      ctx.fillRect(cx - 13, PAD + 4, 26, 30);
      drawSteelBevelBar(ctx, cx - 10, PAD + 8, 20, 22, '#1e293b', '#64748b');

      ctx.beginPath();
      ctx.moveTo(cx - 10, 44);
      ctx.lineTo(cx + 10, 44);
      ctx.lineTo(cx + 14, 62);
      ctx.lineTo(cx - 14, 62);
      ctx.closePath();
      const bell = ctx.createLinearGradient(cx - 14, 44, cx + 14, 62);
      bell.addColorStop(0, '#334155');
      bell.addColorStop(0.5, '#64748b');
      bell.addColorStop(1, '#090e18');
      ctx.fillStyle = bell;
      ctx.fill();
      ctx.strokeStyle = '#020617';
      ctx.lineWidth = 1.4;
      ctx.stroke();

      // 内喉高热发光源
      ctx.fillStyle = palette.glow;
      ctx.fillRect(cx - 8, 57, 16, 4);
      ctx.fillStyle = '#ffffff';
      ctx.fillRect(cx - 4, 58, 8, 2);
      break;
    }
    case 'cargo': {
      // 工业集装箱肋条 + 金属捆扎带
      ctx.fillStyle = '#1e293b';
      ctx.fillRect(PAD + 7, PAD + 7, INNER - 14, INNER - 14);
      for (let ry = PAD + 11; ry <= PAD + INNER - 11; ry += 7) {
        drawSteelBevelBar(ctx, PAD + 9, ry, INNER - 18, 4, '#334155', '#94a3b8');
      }
      ctx.fillStyle = palette.trim;
      ctx.fillRect(PAD + 12, PAD + 6, 4, INNER - 12);
      ctx.fillRect(PAD + INNER - 16, PAD + 6, 4, INNER - 12);
      break;
    }
    case 'reactor': {
      // 深钢壳 + 中央柔和蓝绿散热栅格开窗
      ctx.fillStyle = '#090e18';
      ctx.beginPath();
      ctx.arc(cx, cy, 13, 0, Math.PI * 2);
      ctx.fill();
      ctx.strokeStyle = '#64748b';
      ctx.lineWidth = 2;
      ctx.stroke();

      const glow = ctx.createRadialGradient(cx, cy, 1, cx, cy, 10);
      glow.addColorStop(0, '#a7f3d0');
      glow.addColorStop(0.55, '#10b981');
      glow.addColorStop(1, 'rgba(6, 78, 59, 0)');
      ctx.fillStyle = glow;
      ctx.beginPath();
      ctx.arc(cx, cy, 10, 0, Math.PI * 2);
      ctx.fill();

      // 金属散热栅格压条
      ctx.fillStyle = '#1e293b';
      ctx.fillRect(cx - 10, cy - 1.5, 20, 3);
      ctx.fillRect(cx - 1.5, cy - 10, 3, 20);
      break;
    }
    case 'shield': {
      // 深钢壳 + 聚焦发射线圈与小蓝青中心窗
      ctx.fillStyle = '#0f172a';
      ctx.beginPath();
      ctx.arc(cx, cy, 13.5, 0, Math.PI * 2);
      ctx.fill();
      ctx.strokeStyle = '#94a3b8';
      ctx.lineWidth = 2;
      ctx.stroke();
      ctx.strokeStyle = '#22d3ee';
      ctx.lineWidth = 1.6;
      ctx.beginPath();
      ctx.arc(cx, cy, 8.5, 0, Math.PI * 2);
      ctx.stroke();
      ctx.fillStyle = '#a5f3fc';
      ctx.beginPath();
      ctx.arc(cx, cy, 3.5, 0, Math.PI * 2);
      ctx.fill();
      break;
    }
    case 'utility': {
      if (def.id === 'repair_bay') {
        // 深钢仓 + 机械臂 + 小型绿色维修光学窗
        ctx.fillStyle = '#0f172a';
        ctx.fillRect(PAD + 9, PAD + 9, INNER - 18, INNER - 18);
        ctx.strokeStyle = '#94a3b8';
        ctx.lineWidth = 2;
        ctx.beginPath();
        ctx.moveTo(PAD + 11, PAD + 14);
        ctx.lineTo(cx - 2, cy);
        ctx.lineTo(PAD + 13, PAD + INNER - 13);
        ctx.moveTo(PAD + INNER - 11, PAD + 14);
        ctx.lineTo(cx + 2, cy);
        ctx.lineTo(PAD + INNER - 13, PAD + INNER - 13);
        ctx.stroke();
        ctx.fillStyle = '#34d399';
        ctx.fillRect(cx - 5, cy - 3, 10, 6);
      } else {
        // 无人机机库：装甲发射滑轨与微型无人机剪影
        ctx.fillStyle = '#090e18';
        ctx.fillRect(PAD + 9, PAD + 8, INNER - 18, INNER - 16);
        ctx.fillStyle = '#475569';
        ctx.fillRect(cx - 10, PAD + 10, 3, INNER - 20);
        ctx.fillRect(cx + 7, PAD + 10, 3, INNER - 20);
        ctx.fillStyle = '#94a3b8';
        ctx.beginPath();
        ctx.moveTo(cx, PAD + 14);
        ctx.lineTo(cx + 6, cy + 7);
        ctx.lineTo(cx - 6, cy + 7);
        ctx.closePath();
        ctx.fill();
        ctx.fillStyle = palette.glow;
        ctx.fillRect(cx - 2, cy + 1, 4, 3);
      }
      break;
    }
    case 'hull':
    default: {
      // 强化装甲加强筋与中心螺栓盘
      drawSteelBevelBar(ctx, cx - 10, cy - 5, 20, 10, '#1e293b', '#64748b');
      break;
    }
  }
}

export function getOrBakeModuleTexture(
  scene: Phaser.Scene,
  paletteId: FactionPaletteId,
  moduleId: string,
  cornerMask: number,
): string {
  const key = `mod_${paletteId}_${moduleId}_${cornerMask}`;
  if (scene.textures.exists(key)) return key;

  const def = getModuleDef(moduleId);
  const palette = FACTION_PALETTES[paletteId];
  const canvasTex = scene.textures.createCanvas(key, MODULE_TEX_SIZE, MODULE_TEX_SIZE);
  if (!canvasTex) return key;

  const ctx = canvasTex.getContext();
  ctx.clearRect(0, 0, MODULE_TEX_SIZE, MODULE_TEX_SIZE);
  paintArmorPlate(ctx, palette, cornerMask, moduleId);
  if (def) paintComponentTopLayer(ctx, def, palette);
  canvasTex.refresh();
  return key;
}
