import { getModuleDef } from '../core/shipGrid';

const iconCache = new Map<string, string>();
const SIZE = 48;

function drawBar(ctx: CanvasRenderingContext2D, x: number, y: number, w: number, h: number): void {
  const g = ctx.createLinearGradient(x, y, x + w, y);
  g.addColorStop(0, '#1e293b');
  g.addColorStop(0.45, '#94a3b8');
  g.addColorStop(1, '#0f172a');
  ctx.fillStyle = g;
  ctx.fillRect(x, y, w, h);
  ctx.strokeStyle = 'rgba(2, 6, 23, 0.85)';
  ctx.lineWidth = 1;
  ctx.strokeRect(x, y, w, h);
}

function paintMetallicIcon(ctx: CanvasRenderingContext2D, moduleId: string): void {
  const def = getModuleDef(moduleId);
  const cx = SIZE * 0.5;
  const cy = SIZE * 0.5;
  const pad = 5;
  const inner = SIZE - pad * 2;
  const c = 7;

  // 带 45° 斜切倒角的钛钢底板
  ctx.beginPath();
  ctx.moveTo(pad + c, pad);
  ctx.lineTo(pad + inner - c, pad);
  ctx.lineTo(pad + inner, pad + c);
  ctx.lineTo(pad + inner, pad + inner - c);
  ctx.lineTo(pad + inner - c, pad + inner);
  ctx.lineTo(pad + c, pad + inner);
  ctx.lineTo(pad, pad + inner - c);
  ctx.lineTo(pad, pad + c);
  ctx.closePath();

  const grad = ctx.createLinearGradient(pad, pad, pad + inner, pad + inner);
  grad.addColorStop(0, '#6b7c93');
  grad.addColorStop(0.52, '#475569');
  grad.addColorStop(1, '#263142');
  ctx.fillStyle = grad;
  ctx.fill();
  ctx.strokeStyle = '#090e18';
  ctx.lineWidth = 1.4;
  ctx.stroke();

  // 青色识别条纹 & 铆钉
  if (moduleId !== 'ram_prow') {
    ctx.fillStyle = '#38bdf8';
    ctx.fillRect(pad + 3, pad + 5, 3, 10);
    ctx.fillRect(pad + inner - 6, pad + 5, 3, 10);
  }
  ctx.fillStyle = 'rgba(226, 232, 240, 0.55)';
  ctx.fillRect(pad + 8, pad + 3, 2, 2);
  ctx.fillRect(pad + inner - 10, pad + 3, 2, 2);

  if (!def) return;

  if (def.id === 'ram_prow') {
    ctx.beginPath();
    ctx.moveTo(cx, 1);
    ctx.lineTo(cx + 16, pad + inner - 2);
    ctx.lineTo(cx, pad + inner + 1);
    ctx.lineTo(cx - 16, pad + inner - 2);
    ctx.closePath();
    const pg = ctx.createLinearGradient(cx - 14, 2, cx + 14, 42);
    pg.addColorStop(0, '#cbd5e1');
    pg.addColorStop(0.5, '#475569');
    pg.addColorStop(1, '#1e293b');
    ctx.fillStyle = pg;
    ctx.fill();
    ctx.strokeStyle = '#090e18';
    ctx.stroke();
    ctx.strokeStyle = 'rgba(248,250,252,0.7)';
    ctx.beginPath();
    ctx.moveTo(cx, 3);
    ctx.lineTo(cx, 38);
    ctx.stroke();
    return;
  }

  if (def.id === 'weapon_railgun') {
    drawBar(ctx, cx - 7, 18, 14, 18);
    drawBar(ctx, cx - 5, 1, 3.5, 26);
    drawBar(ctx, cx + 1.5, 1, 3.5, 26);
    ctx.fillStyle = '#38bdf8';
    ctx.fillRect(cx - 1, 3, 2, 22);
    return;
  }

  if (def.id === 'weapon_scatter') {
    drawBar(ctx, cx - 9, 20, 18, 15);
    drawBar(ctx, cx - 8, 3, 4, 18);
    drawBar(ctx, cx - 2, 2, 4, 19);
    drawBar(ctx, cx + 4, 3, 4, 18);
    ctx.fillStyle = '#f87171';
    ctx.fillRect(cx - 6, 21, 12, 2.5);
    return;
  }

  if (def.id === 'weapon_pd_turret') {
    ctx.strokeStyle = '#facc15';
    ctx.lineWidth = 1.4;
    ctx.beginPath();
    ctx.arc(cx, cy, 12, 0, Math.PI * 2);
    ctx.stroke();
    ctx.fillStyle = '#1e293b';
    ctx.beginPath();
    ctx.arc(cx, cy, 8, 0, Math.PI * 2);
    ctx.fill();
    drawBar(ctx, cx - 4, 6, 2.5, 15);
    drawBar(ctx, cx + 1.5, 6, 2.5, 15);
    ctx.fillStyle = '#facc15';
    ctx.beginPath();
    ctx.arc(cx, cy + 2, 3, 0, Math.PI * 2);
    ctx.fill();
    return;
  }

  if (def.id === 'hull_composite') {
    drawBar(ctx, 11, 11, 26, 26);
    ctx.fillStyle = '#334155';
    ctx.fillRect(15, 15, 18, 18);
    ctx.strokeStyle = '#e2e8f0';
    ctx.lineWidth = 1.8;
    ctx.beginPath();
    ctx.moveTo(15, 15);
    ctx.lineTo(33, 33);
    ctx.moveTo(33, 15);
    ctx.lineTo(15, 33);
    ctx.stroke();
    return;
  }

  if (def.id === 'thruster_vector') {
    drawBar(ctx, cx - 8, 11, 16, 17);
    drawBar(ctx, 8, 18, 6, 10);
    drawBar(ctx, 34, 18, 6, 10);
    ctx.fillStyle = '#fb923c';
    ctx.beginPath();
    ctx.moveTo(cx - 8, 30);
    ctx.lineTo(cx + 8, 30);
    ctx.lineTo(cx + 12, 46);
    ctx.lineTo(cx - 12, 46);
    ctx.closePath();
    ctx.fill();
    ctx.fillStyle = '#fef08a';
    ctx.fillRect(cx - 5, 42, 10, 3);
    return;
  }

  if (def.id === 'gyro_stabilizer') {
    ctx.fillStyle = '#090e18';
    ctx.beginPath();
    ctx.arc(cx, cy, 11, 0, Math.PI * 2);
    ctx.fill();
    ctx.strokeStyle = '#38bdf8';
    ctx.lineWidth = 1.8;
    ctx.beginPath();
    ctx.ellipse(cx, cy, 10, 4.5, 0.55, 0, Math.PI * 2);
    ctx.stroke();
    ctx.strokeStyle = '#7dd3fc';
    ctx.beginPath();
    ctx.ellipse(cx, cy, 10, 4.5, -0.55, 0, Math.PI * 2);
    ctx.stroke();
    ctx.fillStyle = '#e0f2fe';
    ctx.beginPath();
    ctx.arc(cx, cy, 3.2, 0, Math.PI * 2);
    ctx.fill();
    return;
  }

  if (def.id === 'heat_sink') {
    ctx.fillStyle = '#0f172a';
    ctx.fillRect(11, 11, 26, 26);
    for (let sx = 13; sx <= 31; sx += 5.5) {
      ctx.fillStyle = '#2dd4bf';
      ctx.fillRect(sx, 13, 3.5, 22);
    }
    ctx.fillStyle = '#99f6e4';
    ctx.fillRect(12, cy - 1.5, 24, 3);
    return;
  }

  if (def.id === 'reactor_fusion') {
    ctx.fillStyle = '#090e18';
    ctx.beginPath();
    ctx.arc(cx, cy, 12, 0, Math.PI * 2);
    ctx.fill();
    ctx.strokeStyle = '#34d399';
    ctx.lineWidth = 2;
    ctx.stroke();
    ctx.fillStyle = '#34d399';
    ctx.beginPath();
    ctx.arc(cx, cy, 7.5, 0, Math.PI * 2);
    ctx.fill();
    ctx.fillStyle = '#ecfdf5';
    ctx.beginPath();
    ctx.arc(cx, cy, 3, 0, Math.PI * 2);
    ctx.fill();
    return;
  }

  if (def.id === 'shield_array') {
    ctx.fillStyle = '#082f49';
    ctx.beginPath();
    ctx.arc(cx, cy, 12, 0, Math.PI * 2);
    ctx.fill();
    ctx.strokeStyle = '#38bdf8';
    ctx.lineWidth = 2;
    ctx.stroke();
    ctx.strokeStyle = '#bae6fd';
    ctx.lineWidth = 1.6;
    ctx.beginPath();
    ctx.arc(cx, cy, 7.5, 0, Math.PI * 2);
    ctx.stroke();
    ctx.fillStyle = '#ffffff';
    ctx.beginPath();
    ctx.arc(cx, cy, 3, 0, Math.PI * 2);
    ctx.fill();
    return;
  }

  if (def.id === 'core_boss') {
    ctx.fillStyle = '#1e1b2e';
    ctx.fillRect(cx - 11, 11, 22, 26);
    ctx.strokeStyle = '#f43f5e';
    ctx.lineWidth = 1.8;
    ctx.strokeRect(cx - 11, 11, 22, 26);
    ctx.fillStyle = '#f43f5e';
    ctx.beginPath();
    ctx.arc(cx, cy, 6.5, 0, Math.PI * 2);
    ctx.fill();
    return;
  }

  switch (def.category) {
    case 'core': {
      ctx.fillStyle = '#1e293b';
      ctx.fillRect(cx - 10, 11, 20, 24);
      ctx.fillStyle = '#0284c7';
      ctx.fillRect(cx - 6, 13, 12, 8);
      ctx.fillStyle = '#7dd3fc';
      ctx.beginPath();
      ctx.arc(cx, 28, 4.5, 0, Math.PI * 2);
      ctx.fill();
      break;
    }
    case 'weapon': {
      drawBar(ctx, cx - 5.5, 1, 3.5, 20);
      drawBar(ctx, cx + 2, 1, 3.5, 20);
      ctx.fillStyle = '#334155';
      ctx.beginPath();
      ctx.arc(cx, cy + 3, 9, 0, Math.PI * 2);
      ctx.fill();
      ctx.strokeStyle = '#090e18';
      ctx.stroke();
      ctx.fillStyle = '#38bdf8';
      ctx.fillRect(cx - 4, cy + 2, 8, 2.5);
      break;
    }
    case 'thruster': {
      drawBar(ctx, cx - 8, 12, 16, 18);
      ctx.fillStyle = '#1e293b';
      ctx.beginPath();
      ctx.moveTo(cx - 7, 32);
      ctx.lineTo(cx + 7, 32);
      ctx.lineTo(cx + 11, 46);
      ctx.lineTo(cx - 11, 46);
      ctx.closePath();
      ctx.fill();
      ctx.fillStyle = '#7dd3fc';
      ctx.fillRect(cx - 6, 43, 12, 3);
      break;
    }
    case 'cargo': {
      drawBar(ctx, 12, 12, 24, 5);
      drawBar(ctx, 12, 21, 24, 5);
      drawBar(ctx, 12, 30, 24, 5);
      ctx.fillStyle = '#38bdf8';
      ctx.fillRect(15, 10, 3, 27);
      ctx.fillRect(30, 10, 3, 27);
      break;
    }
    case 'reactor': {
      ctx.fillStyle = '#090e18';
      ctx.beginPath();
      ctx.arc(cx, cy, 10, 0, Math.PI * 2);
      ctx.fill();
      ctx.fillStyle = '#10b981';
      ctx.beginPath();
      ctx.arc(cx, cy, 6.5, 0, Math.PI * 2);
      ctx.fill();
      ctx.fillStyle = '#1e293b';
      ctx.fillRect(cx - 8, cy - 1.5, 16, 3);
      ctx.fillRect(cx - 1.5, cy - 8, 3, 16);
      break;
    }
    case 'shield': {
      ctx.fillStyle = '#0f172a';
      ctx.beginPath();
      ctx.arc(cx, cy, 10, 0, Math.PI * 2);
      ctx.fill();
      ctx.strokeStyle = '#22d3ee';
      ctx.lineWidth = 1.6;
      ctx.beginPath();
      ctx.arc(cx, cy, 6.5, 0, Math.PI * 2);
      ctx.stroke();
      ctx.fillStyle = '#a5f3fc';
      ctx.beginPath();
      ctx.arc(cx, cy, 2.8, 0, Math.PI * 2);
      ctx.fill();
      break;
    }
    case 'utility': {
      ctx.fillStyle = '#090e18';
      ctx.fillRect(13, 13, 22, 22);
      if (def.id === 'repair_bay') {
        ctx.strokeStyle = '#94a3b8';
        ctx.lineWidth = 1.8;
        ctx.beginPath();
        ctx.moveTo(15, 16);
        ctx.lineTo(22, 24);
        ctx.lineTo(16, 32);
        ctx.moveTo(33, 16);
        ctx.lineTo(26, 24);
        ctx.lineTo(32, 32);
        ctx.stroke();
        ctx.fillStyle = '#34d399';
        ctx.fillRect(cx - 4, cy - 2, 8, 4);
      } else {
        ctx.fillStyle = '#94a3b8';
        ctx.beginPath();
        ctx.moveTo(cx, 16);
        ctx.lineTo(cx + 5, 30);
        ctx.lineTo(cx - 5, 30);
        ctx.closePath();
        ctx.fill();
        ctx.fillStyle = '#7dd3fc';
        ctx.fillRect(cx - 2, 24, 4, 3);
      }
      break;
    }
    case 'hull':
    default: {
      drawBar(ctx, cx - 8, cy - 4, 16, 8);
      break;
    }
  }
}

export function getWorkshopModuleIconUrl(moduleId: string): string {
  const cached = iconCache.get(moduleId);
  if (cached) return cached;

  const canvas = document.createElement('canvas');
  canvas.width = SIZE;
  canvas.height = SIZE;
  const ctx = canvas.getContext('2d');
  if (ctx) paintMetallicIcon(ctx, moduleId);
  const url = canvas.toDataURL();
  iconCache.set(moduleId, url);
  return url;
}
