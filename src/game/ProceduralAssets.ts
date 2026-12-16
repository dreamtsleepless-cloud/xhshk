import Phaser from 'phaser';
import { getModuleCatalog } from '../core/shipGrid';
import { getOrBakeModuleTexture } from './visuals/ModuleTextureBaker';

export const ASSET_KEYS = {
  particleGlow: 'particle_glow',
  projectilePulse: 'projectile_pulse',
  projectileRailgun: 'projectile_railgun',
  projectileScatter: 'projectile_scatter',
  droneMini: 'drone_mini',
  starsFar: 'bg_stars_far',
  starsMid: 'bg_stars_mid',
  starsNear: 'bg_stars_near',
  hexShield: 'fx_hex_shield',
  thrusterPlume: 'fx_thruster_plume',
  muzzleFlash: 'fx_muzzle_flash',
  damageCrackLight: 'fx_damage_light',
  damageCrackHeavy: 'fx_damage_heavy',
  nebulaIndigo: 'bg_nebula_indigo',
  nebulaTeal: 'bg_nebula_teal',
  salvageCrate: 'fx_salvage_crate',
  salvageCredit: 'fx_salvage_credit',
  beaconDot: 'fx_beacon_dot',
  abyssSilhouette: 'bg_abyss_silhouette',
  shieldDomeHighlight: 'fx_shield_dome_hi',
  asteroidRock: 'fx_asteroid_rock',
} as const;

export function getModuleTextureKey(moduleId: string): string {
  return `mod_player_${moduleId}_15`;
}

function createRng(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (1664525 * state + 1013904223) >>> 0;
    return state / 0xffffffff;
  };
}

function bakeHexShieldTexture(scene: Phaser.Scene): void {
  if (scene.textures.exists(ASSET_KEYS.hexShield)) return;
  const size = 256;
  const cx = size * 0.5;
  const cy = size * 0.5;
  const radius = size * 0.45;
  const tex = scene.textures.createCanvas(ASSET_KEYS.hexShield, size, size);
  if (!tex) return;
  const ctx = tex.getContext();

  // 柔青色径向光晕底层
  const radial = ctx.createRadialGradient(cx, cy, radius * 0.15, cx, cy, radius);
  radial.addColorStop(0, 'rgba(6, 182, 212, 0.03)');
  radial.addColorStop(0.68, 'rgba(34, 211, 238, 0.14)');
  radial.addColorStop(0.92, 'rgba(56, 189, 248, 0.42)');
  radial.addColorStop(1, 'rgba(186, 230, 253, 0)');
  ctx.fillStyle = radial;
  ctx.beginPath();
  ctx.arc(cx, cy, radius, 0, Math.PI * 2);
  ctx.fill();

  // 六边形蜂窝网格遮罩（边缘稍清晰，中心柔和淡出）
  ctx.save();
  ctx.beginPath();
  ctx.arc(cx, cy, radius * 0.96, 0, Math.PI * 2);
  ctx.clip();

  const hexR = 13;
  const stepX = hexR * 1.5;
  const stepY = hexR * Math.sqrt(3);
  ctx.lineWidth = 1.1;
  for (let col = -12; col <= 12; col++) {
    for (let row = -12; row <= 12; row++) {
      const hx = cx + col * stepX;
      const hy = cy + row * stepY + (Math.abs(col) % 2 === 1 ? stepY * 0.5 : 0);
      const distRatio = Math.hypot(hx - cx, hy - cy) / radius;
      if (distRatio > 1.06) continue;
      const alpha = 0.08 + Math.pow(Math.min(1, distRatio), 1.6) * 0.28;
      ctx.strokeStyle = `rgba(125, 211, 252, ${alpha.toFixed(3)})`;
      ctx.beginPath();
      for (let i = 0; i < 6; i++) {
        const a = (i / 6) * Math.PI * 2;
        const px = hx + Math.cos(a) * hexR;
        const py = hy + Math.sin(a) * hexR;
        if (i === 0) ctx.moveTo(px, py);
        else ctx.lineTo(px, py);
      }
      ctx.closePath();
      ctx.stroke();
    }
  }
  ctx.restore();

  // 外缘亮青光环
  ctx.strokeStyle = 'rgba(165, 243, 252, 0.88)';
  ctx.lineWidth = 2.6;
  ctx.beginPath();
  ctx.arc(cx, cy, radius * 0.95, 0, Math.PI * 2);
  ctx.stroke();

  ctx.strokeStyle = 'rgba(224, 242, 254, 0.95)';
  ctx.lineWidth = 1.1;
  ctx.beginPath();
  ctx.arc(cx, cy, radius * 0.95, 0, Math.PI * 2);
  ctx.stroke();

  tex.refresh();
}

function bakeThrusterPlumeTexture(scene: Phaser.Scene): void {
  if (scene.textures.exists(ASSET_KEYS.thrusterPlume)) return;
  const w = 32;
  const h = 64;
  const tex = scene.textures.createCanvas(ASSET_KEYS.thrusterPlume, w, h);
  if (!tex) return;
  const ctx = tex.getContext();
  const cx = w * 0.5;

  // 外焰柔和渐变（可按派系着色）
  const outer = ctx.createRadialGradient(cx, 12, 2, cx, 24, 34);
  outer.addColorStop(0, 'rgba(255, 255, 255, 0.96)');
  outer.addColorStop(0.35, 'rgba(255, 255, 255, 0.68)');
  outer.addColorStop(0.72, 'rgba(255, 255, 255, 0.22)');
  outer.addColorStop(1, 'rgba(255, 255, 255, 0)');
  ctx.fillStyle = outer;
  ctx.beginPath();
  ctx.moveTo(cx - 11, 2);
  ctx.quadraticCurveTo(cx - 13, 26, cx, 62);
  ctx.quadraticCurveTo(cx + 13, 26, cx + 11, 2);
  ctx.closePath();
  ctx.fill();

  // 纯白热内芯
  const core = ctx.createLinearGradient(cx, 2, cx, 36);
  core.addColorStop(0, 'rgba(255, 255, 255, 1)');
  core.addColorStop(0.55, 'rgba(255, 255, 255, 0.82)');
  core.addColorStop(1, 'rgba(255, 255, 255, 0)');
  ctx.fillStyle = core;
  ctx.beginPath();
  ctx.moveTo(cx - 5, 2);
  ctx.quadraticCurveTo(cx - 4, 18, cx, 38);
  ctx.quadraticCurveTo(cx + 4, 18, cx + 5, 2);
  ctx.closePath();
  ctx.fill();

  tex.refresh();
}

function bakeDamageTextures(scene: Phaser.Scene): void {
  const bake = (key: string, heavy: boolean) => {
    if (scene.textures.exists(key)) return;
    const size = 48;
    const tex = scene.textures.createCanvas(key, size, size);
    if (!tex) return;
    const ctx = tex.getContext();

    // 焦黑灼痕
    const scorch = ctx.createRadialGradient(24, 24, 3, 24, 24, heavy ? 22 : 16);
    scorch.addColorStop(0, heavy ? 'rgba(10, 10, 12, 0.78)' : 'rgba(12, 12, 16, 0.5)');
    scorch.addColorStop(1, 'rgba(12, 12, 16, 0)');
    ctx.fillStyle = scorch;
    ctx.fillRect(0, 0, size, size);

    // 金属裂纹
    ctx.strokeStyle = heavy ? 'rgba(9, 10, 14, 0.95)' : 'rgba(15, 23, 42, 0.85)';
    ctx.lineWidth = heavy ? 2 : 1.4;
    ctx.beginPath();
    ctx.moveTo(10, 14);
    ctx.lineTo(22, 22);
    ctx.lineTo(34, 18);
    ctx.moveTo(22, 22);
    ctx.lineTo(18, 36);
    if (heavy) {
      ctx.moveTo(22, 22);
      ctx.lineTo(36, 35);
      ctx.moveTo(14, 28);
      ctx.lineTo(28, 30);
    }
    ctx.stroke();

    ctx.strokeStyle = 'rgba(248, 113, 113, 0.45)';
    ctx.lineWidth = 0.8;
    ctx.beginPath();
    ctx.moveTo(11, 15);
    ctx.lineTo(22, 23);
    ctx.stroke();

    tex.refresh();
  };
  bake(ASSET_KEYS.damageCrackLight, false);
  bake(ASSET_KEYS.damageCrackHeavy, true);
}

function generateEffectTextures(scene: Phaser.Scene): void {
  if (!scene.textures.exists(ASSET_KEYS.particleGlow)) {
    const tex = scene.textures.createCanvas(ASSET_KEYS.particleGlow, 24, 24);
    if (tex) {
      const ctx = tex.getContext();
      const grad = ctx.createRadialGradient(12, 12, 1, 12, 12, 12);
      grad.addColorStop(0, 'rgba(255,255,255,1)');
      grad.addColorStop(0.45, 'rgba(255,255,255,0.55)');
      grad.addColorStop(1, 'rgba(255,255,255,0)');
      ctx.fillStyle = grad;
      ctx.fillRect(0, 0, 24, 24);
      tex.refresh();
    }
  }

  if (!scene.textures.exists(ASSET_KEYS.muzzleFlash)) {
    const tex = scene.textures.createCanvas(ASSET_KEYS.muzzleFlash, 32, 32);
    if (tex) {
      const ctx = tex.getContext();
      const g = ctx.createRadialGradient(16, 16, 1, 16, 16, 15);
      g.addColorStop(0, 'rgba(255,255,255,1)');
      g.addColorStop(0.4, 'rgba(224,242,254,0.75)');
      g.addColorStop(1, 'rgba(56,189,248,0)');
      ctx.fillStyle = g;
      ctx.fillRect(0, 0, 32, 32);
      ctx.fillStyle = '#ffffff';
      ctx.fillRect(14.5, 4, 3, 24);
      ctx.fillRect(4, 14.5, 24, 3);
      tex.refresh();
    }
  }

  if (!scene.textures.exists(ASSET_KEYS.beaconDot)) {
    const tex = scene.textures.createCanvas(ASSET_KEYS.beaconDot, 16, 16);
    if (tex) {
      const ctx = tex.getContext();
      const g = ctx.createRadialGradient(8, 8, 1, 8, 8, 8);
      g.addColorStop(0, 'rgba(255,255,255,1)');
      g.addColorStop(0.45, 'rgba(255,255,255,0.65)');
      g.addColorStop(1, 'rgba(255,255,255,0)');
      ctx.fillStyle = g;
      ctx.fillRect(0, 0, 16, 16);
      tex.refresh();
    }
  }

  // 纯白高热核心 + 外晕白底纹理（ADD 模式下可受 tint 呈现强烈彩色发光外晕）
  const bakeBolt = (key: string, w: number, h: number, coreW: number) => {
    if (scene.textures.exists(key)) return;
    const tex = scene.textures.createCanvas(key, w, h);
    if (!tex) return;
    const ctx = tex.getContext();
    const g = ctx.createRadialGradient(w * 0.5, h * 0.5, 1, w * 0.5, h * 0.5, h * 0.5);
    g.addColorStop(0, 'rgba(255,255,255,0.95)');
    g.addColorStop(0.45, 'rgba(255,255,255,0.52)');
    g.addColorStop(1, 'rgba(255,255,255,0)');
    ctx.fillStyle = g;
    ctx.fillRect(0, 0, w, h);
    ctx.fillStyle = '#ffffff';
    ctx.fillRect((w - coreW) * 0.5, 2, coreW, h - 4);
    tex.refresh();
  };
  bakeBolt(ASSET_KEYS.projectilePulse, 14, 28, 3);
  bakeBolt(ASSET_KEYS.projectileRailgun, 12, 46, 2.5);
  bakeBolt(ASSET_KEYS.projectileScatter, 12, 18, 3.2);

  if (!scene.textures.exists(ASSET_KEYS.droneMini)) {
    const tex = scene.textures.createCanvas(ASSET_KEYS.droneMini, 24, 24);
    if (tex) {
      const ctx = tex.getContext();
      ctx.fillStyle = '#64748b';
      ctx.strokeStyle = '#090e18';
      ctx.lineWidth = 1.5;
      ctx.beginPath();
      ctx.moveTo(12, 2);
      ctx.lineTo(22, 19);
      ctx.lineTo(12, 15);
      ctx.lineTo(2, 19);
      ctx.closePath();
      ctx.fill();
      ctx.stroke();
      ctx.fillStyle = '#7dd3fc';
      ctx.beginPath();
      ctx.arc(12, 11, 2.5, 0, Math.PI * 2);
      ctx.fill();
      tex.refresh();
    }
  }

  if (!scene.textures.exists(ASSET_KEYS.salvageCrate)) {
    const tex = scene.textures.createCanvas(ASSET_KEYS.salvageCrate, 28, 28);
    if (tex) {
      const ctx = tex.getContext();
      ctx.fillStyle = '#475569';
      ctx.strokeStyle = '#0f172a';
      ctx.lineWidth = 2;
      ctx.fillRect(4, 5, 20, 18);
      ctx.strokeRect(4, 5, 20, 18);
      ctx.fillStyle = '#94a3b8';
      ctx.fillRect(6, 8, 16, 3);
      ctx.fillRect(6, 17, 16, 3);
      ctx.fillStyle = '#facc15';
      ctx.fillRect(10, 5, 2, 18);
      ctx.fillRect(16, 5, 2, 18);
      tex.refresh();
    }
  }

  if (!scene.textures.exists(ASSET_KEYS.salvageCredit)) {
    const tex = scene.textures.createCanvas(ASSET_KEYS.salvageCredit, 24, 24);
    if (tex) {
      const ctx = tex.getContext();
      const grad = ctx.createLinearGradient(4, 4, 20, 20);
      grad.addColorStop(0, '#fef08a');
      grad.addColorStop(0.55, '#eab308');
      grad.addColorStop(1, '#854d0e');
      ctx.fillStyle = grad;
      ctx.strokeStyle = '#422006';
      ctx.lineWidth = 1.8;
      ctx.beginPath();
      for (let i = 0; i < 6; i++) {
        const a = (i / 6) * Math.PI * 2 - Math.PI / 2;
        const px = 12 + Math.cos(a) * 9;
        const py = 12 + Math.sin(a) * 9;
        if (i === 0) ctx.moveTo(px, py);
        else ctx.lineTo(px, py);
      }
      ctx.closePath();
      ctx.fill();
      ctx.stroke();
      tex.refresh();
    }
  }

  bakeHexShieldTexture(scene);
  bakeThrusterPlumeTexture(scene);
  bakeDamageTextures(scene);
}

function generateNebulaClouds(scene: Phaser.Scene): void {
  const specs = [
    { key: ASSET_KEYS.nebulaIndigo, seed: 707, rgb: '30, 41, 92', altRgb: '15, 23, 56' },
    { key: ASSET_KEYS.nebulaTeal, seed: 808, rgb: '14, 58, 78', altRgb: '15, 42, 54' },
  ] as const;

  for (const spec of specs) {
    if (scene.textures.exists(spec.key)) continue;
    const size = 512;
    const tex = scene.textures.createCanvas(spec.key, size, size);
    if (!tex) continue;
    const ctx = tex.getContext();
    const rng = createRng(spec.seed);

    for (let i = 0; i < 10; i++) {
      const cx = 110 + rng() * 292;
      const cy = 110 + rng() * 292;
      const r = 90 + rng() * 130;
      const g = ctx.createRadialGradient(cx, cy, 4, cx, cy, r);
      const col = i % 2 === 0 ? spec.rgb : spec.altRgb;
      g.addColorStop(0, `rgba(${col}, 0.22)`);
      g.addColorStop(0.55, `rgba(${col}, 0.09)`);
      g.addColorStop(1, `rgba(${col}, 0)`);
      ctx.fillStyle = g;
      ctx.beginPath();
      ctx.arc(cx, cy, r, 0, Math.PI * 2);
      ctx.fill();
    }
    tex.refresh();
  }
}

function generateStarfieldLayers(scene: Phaser.Scene): void {
  const tileSize = 512;
  const layers = [
    { key: ASSET_KEYS.starsFar, seed: 101, count: 190, minR: 0.6, maxR: 1.15, solidBg: true },
    { key: ASSET_KEYS.starsMid, seed: 202, count: 90, minR: 0.9, maxR: 1.6, solidBg: false },
    { key: ASSET_KEYS.starsNear, seed: 303, count: 36, minR: 1.2, maxR: 2.1, solidBg: false },
  ] as const;

  const palette = ['#e2e8f0', '#bae6fd', '#fef3c7', '#cbd5e1', '#ffffff'];

  for (const layer of layers) {
    if (scene.textures.exists(layer.key)) continue;
    const rng = createRng(layer.seed);
    const tex = scene.textures.createCanvas(layer.key, tileSize, tileSize);
    if (!tex) continue;
    const ctx = tex.getContext();

    if (layer.solidBg) {
      ctx.fillStyle = '#040711';
      ctx.fillRect(0, 0, tileSize, tileSize);
    }

    for (let i = 0; i < layer.count; i++) {
      const x = rng() * tileSize;
      const y = rng() * tileSize;
      const r = layer.minR + rng() * (layer.maxR - layer.minR);
      const color = palette[Math.floor(rng() * palette.length)];
      const alpha = layer.solidBg ? 0.28 + rng() * 0.48 : 0.45 + rng() * 0.52;
      ctx.globalAlpha = alpha;
      ctx.fillStyle = color;
      ctx.beginPath();
      ctx.arc(x, y, r, 0, Math.PI * 2);
      ctx.fill();

      if (!layer.solidBg && r > 1.78) {
        ctx.strokeStyle = color;
        ctx.lineWidth = 0.8;
        ctx.globalAlpha = alpha * 0.5;
        ctx.beginPath();
        ctx.moveTo(x - 4.5, y);
        ctx.lineTo(x + 4.5, y);
        ctx.moveTo(x, y - 4.5);
        ctx.lineTo(x, y + 4.5);
        ctx.stroke();
      }
    }
    ctx.globalAlpha = 1;
    tex.refresh();
  }
}

function generate25DExtraAssets(scene: Phaser.Scene): void {
  if (!scene.textures.exists(ASSET_KEYS.abyssSilhouette)) {
    const tex = scene.textures.createCanvas(ASSET_KEYS.abyssSilhouette, 512, 512);
    if (tex) {
      const ctx = tex.getContext();
      const rng = createRng(909);
      ctx.clearRect(0, 0, 512, 512);
      for (let i = 0; i < 6; i++) {
        const x = rng() * 512;
        const y = rng() * 512;
        const w = 90 + rng() * 140;
        const h = 14 + rng() * 24;
        ctx.save();
        ctx.translate(x, y);
        ctx.rotate((rng() - 0.5) * 0.6);
        ctx.fillStyle = 'rgba(15, 23, 42, 0.34)';
        ctx.fillRect(-w * 0.5, -h * 0.5, w, h);
        ctx.fillStyle = 'rgba(30, 58, 138, 0.14)';
        ctx.fillRect(-w * 0.4, -h * 0.2, w * 0.8, 3);
        ctx.restore();
      }
      tex.refresh();
    }
  }

  if (!scene.textures.exists(ASSET_KEYS.shieldDomeHighlight)) {
    const tex = scene.textures.createCanvas(ASSET_KEYS.shieldDomeHighlight, 128, 128);
    if (tex) {
      const ctx = tex.getContext();
      const grad = ctx.createRadialGradient(44, 40, 4, 52, 48, 44);
      grad.addColorStop(0, 'rgba(224, 242, 254, 0.58)');
      grad.addColorStop(0.55, 'rgba(56, 189, 248, 0.18)');
      grad.addColorStop(1, 'rgba(56, 189, 248, 0)');
      ctx.fillStyle = grad;
      ctx.beginPath();
      ctx.arc(64, 64, 58, 0, Math.PI * 2);
      ctx.fill();
      tex.refresh();
    }
  }

  if (!scene.textures.exists(ASSET_KEYS.asteroidRock)) {
    const tex = scene.textures.createCanvas(ASSET_KEYS.asteroidRock, 64, 64);
    if (tex) {
      const ctx = tex.getContext();
      const cx = 32;
      const cy = 32;
      ctx.beginPath();
      const pts: Array<[number, number]> = [[0, -24], [18, -16], [25, 2], [16, 20], [-4, 25], [-21, 14], [-23, -8], [-12, -21]];
      pts.forEach(([px, py], idx) => (idx === 0 ? ctx.moveTo(cx + px, cy + py) : ctx.lineTo(cx + px, cy + py)));
      ctx.closePath();
      const g = ctx.createLinearGradient(10, 8, 54, 56);
      g.addColorStop(0, '#475569');
      g.addColorStop(0.55, '#1e293b');
      g.addColorStop(1, '#0f172a');
      ctx.fillStyle = g;
      ctx.fill();
      ctx.strokeStyle = '#38bdf8';
      ctx.lineWidth = 1.6;
      ctx.stroke();
      ctx.fillStyle = '#22d3ee';
      ctx.beginPath();
      ctx.moveTo(cx - 5, cy - 8);
      ctx.lineTo(cx + 9, cy - 2);
      ctx.lineTo(cx - 1, cy + 10);
      ctx.closePath();
      ctx.fill();
      tex.refresh();
    }
  }
}

export function generateProceduralAssets(scene: Phaser.Scene): void {
  // 预烘焙常用玩家/海盗默认模块纹理，其余按需懒缓存
  for (const def of getModuleCatalog()) {
    getOrBakeModuleTexture(scene, 'player', def.id, 15);
    getOrBakeModuleTexture(scene, 'pirate', def.id, 15);
  }
  generateEffectTextures(scene);
  generateNebulaClouds(scene);
  generateStarfieldLayers(scene);
  generate25DExtraAssets(scene);
}
