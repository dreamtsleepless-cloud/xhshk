import Phaser from 'phaser';
import { getModuleCatalog } from '../core/shipGrid';
import { TILE_SIZE, type ModuleDefinition } from '../core/types';

export const ASSET_KEYS = {
  particleGlow: 'particle_glow',
  projectilePulse: 'projectile_pulse',
  projectileRailgun: 'projectile_railgun',
  projectileScatter: 'projectile_scatter',
  droneMini: 'drone_mini',
  starsFar: 'bg_stars_far',
  starsMid: 'bg_stars_mid',
  starsNear: 'bg_stars_near',
} as const;

export function getModuleTextureKey(moduleId: string): string {
  return `mod_${moduleId}`;
}

function parseHexColor(hex: string): number {
  return Number.parseInt(hex.replace('#', ''), 16);
}

function createRng(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (1664525 * state + 1013904223) >>> 0;
    return state / 0xffffffff;
  };
}

function drawModuleDetail(g: Phaser.GameObjects.Graphics, def: ModuleDefinition, size: number): void {
  const half = size / 2;
  if (def.id === 'ram_prow') {
    g.fillStyle(0xe2e8f0, 0.95);
    g.fillTriangle(half, 1.5, 4, size - 5, size - 4, size - 5);
    g.fillStyle(0x475569, 0.9);
    g.fillTriangle(half, 6, 7.5, size - 6, size - 7.5, size - 6);
    g.lineStyle(1.4, 0xfef08a, 0.85);
    g.lineBetween(4, 11, 8, 5);
    g.lineBetween(size - 4, 11, size - 8, 5);
    return;
  }
  if (def.id === 'weapon_railgun') {
    g.fillStyle(0x1e1b4b, 0.95);
    g.fillRect(half - 4, 6, 8, size - 10);
    g.fillStyle(0xa5b4fc, 0.98);
    g.fillRect(half - 3.5, 0.5, 2, 16);
    g.fillRect(half + 1.5, 0.5, 2, 16);
    g.fillStyle(0x38bdf8, 0.95);
    g.fillRect(half - 1, 2, 2, 12);
    return;
  }
  if (def.id === 'weapon_scatter') {
    g.fillStyle(0x3f0d1c, 0.95);
    g.fillCircle(half, half + 3, 6);
    g.fillStyle(0xfda4af, 0.95);
    g.fillRect(half - 6, 2, 2.5, 9);
    g.fillRect(half - 1.25, 1, 2.5, 10);
    g.fillRect(half + 3.5, 2, 2.5, 9);
    return;
  }
  switch (def.category) {
    case 'core': {
      g.fillStyle(0xe0f2fe, 0.92);
      g.fillCircle(half, half - 1, 5);
      g.lineStyle(1.5, 0x0284c7, 0.9);
      g.strokeCircle(half, half - 1, 6.5);
      g.fillStyle(0xffffff, 0.95);
      g.fillTriangle(half, 3, half - 3.5, 8, half + 3.5, 8);
      break;
    }
    case 'hull': {
      g.lineStyle(1, 0x0f172a, 0.6);
      g.lineBetween(4, half, size - 4, half);
      g.lineBetween(half, 4, half, size - 4);
      g.fillStyle(0xcbd5e1, 0.8);
      g.fillCircle(5, 5, 1.1);
      g.fillCircle(size - 5, 5, 1.1);
      g.fillCircle(5, size - 5, 1.1);
      g.fillCircle(size - 5, size - 5, 1.1);
      break;
    }
    case 'thruster': {
      g.fillStyle(0x1e293b, 0.95);
      g.fillRect(5, size - 6, size - 10, 5);
      g.fillStyle(0xfef08a, 0.95);
      g.fillRect(7, size - 3, size - 14, 2);
      g.lineStyle(1, 0xfff7ed, 0.55);
      g.lineBetween(6, 7, size - 6, 7);
      g.lineBetween(6, 11, size - 6, 11);
      break;
    }
    case 'weapon': {
      g.fillStyle(0x1e293b, 0.95);
      g.fillCircle(half, half + 2, 5.5);
      g.fillStyle(0xfecaca, 0.95);
      g.fillRect(half - 4.5, 1, 2.5, 10);
      g.fillRect(half + 2, 1, 2.5, 10);
      g.fillStyle(0xffffff, 0.9);
      g.fillCircle(half, half + 2, 2);
      break;
    }
    case 'cargo': {
      g.lineStyle(1.2, 0x713f12, 0.8);
      g.strokeRect(4.5, 4.5, size - 9, size - 9);
      g.lineBetween(5, 9, size - 5, 9);
      g.lineBetween(5, 15, size - 5, 15);
      g.fillStyle(0xfef9c3, 0.75);
      g.fillRect(6, 6, 3, 2);
      g.fillRect(size - 9, size - 8, 3, 2);
      break;
    }
    case 'reactor': {
      g.fillStyle(0x052e16, 0.9);
      g.fillCircle(half, half, 6.5);
      g.fillStyle(0x86efac, 0.95);
      g.fillCircle(half, half, 4);
      g.fillStyle(0xffffff, 0.9);
      g.fillCircle(half - 1, half - 1, 1.5);
      g.lineStyle(1.2, 0xbbf7d0, 0.8);
      g.lineBetween(2, half, 6, half);
      g.lineBetween(size - 6, half, size - 2, half);
      break;
    }
    case 'shield': {
      g.fillStyle(0x083344, 0.92);
      g.fillCircle(half, half, 7);
      g.lineStyle(1.6, 0xa5f3fc, 0.95);
      g.strokeCircle(half, half, 6.2);
      g.fillStyle(0xecfeff, 0.95);
      g.fillCircle(half, half, 2.8);
      break;
    }
    case 'utility': {
      if (def.id === 'repair_bay') {
        g.fillStyle(0x022c22, 0.88);
        g.fillRoundedRect(4, 4, size - 8, size - 8, 3);
        g.fillStyle(0xa7f3d0, 0.96);
        g.fillRect(half - 2, 6, 4, size - 12);
        g.fillRect(6, half - 2, size - 12, 4);
      } else {
        g.fillStyle(0x2e1065, 0.9);
        g.fillRoundedRect(4, 4, size - 8, size - 8, 3);
        g.lineStyle(1.3, 0xe9d5ff, 0.9);
        g.lineBetween(7, 5, 7, size - 5);
        g.lineBetween(size - 7, 5, size - 7, size - 5);
        g.fillStyle(0xf5d0fe, 0.95);
        g.fillTriangle(half, 6, half - 3, 12, half + 3, 12);
      }
      break;
    }
  }
}

function generateModuleTextures(scene: Phaser.Scene): void {
  const s = TILE_SIZE;
  for (const def of getModuleCatalog()) {
    const key = getModuleTextureKey(def.id);
    if (scene.textures.exists(key)) continue;

    const g = scene.make.graphics({ x: 0, y: 0 }, false);
    const baseColor = parseHexColor(def.color);

    // 外框底色与主体填充
    g.fillStyle(0x0b1120, 1);
    g.fillRoundedRect(0, 0, s, s, 3);
    g.fillStyle(baseColor, 1);
    g.fillRoundedRect(1.5, 1.5, s - 3, s - 3, 2.5);

    // 左上高光倒角 & 右下阴影倒角
    g.lineStyle(1.2, 0xffffff, 0.38);
    g.lineBetween(2, 2, s - 3, 2);
    g.lineBetween(2, 2, 2, s - 3);
    g.lineStyle(1.2, 0x020617, 0.48);
    g.lineBetween(2, s - 2.5, s - 2, s - 2.5);
    g.lineBetween(s - 2.5, 2, s - 2.5, s - 2);

    drawModuleDetail(g, def, s);
    g.generateTexture(key, s, s);
    g.destroy();
  }
}

function generateEffectTextures(scene: Phaser.Scene): void {
  if (!scene.textures.exists(ASSET_KEYS.particleGlow)) {
    const g = scene.make.graphics({ x: 0, y: 0 }, false);
    g.fillStyle(0xffffff, 0.16);
    g.fillCircle(8, 8, 8);
    g.fillStyle(0xffffff, 0.42);
    g.fillCircle(8, 8, 5.2);
    g.fillStyle(0xffffff, 0.95);
    g.fillCircle(8, 8, 2.6);
    g.generateTexture(ASSET_KEYS.particleGlow, 16, 16);
    g.destroy();
  }

  if (!scene.textures.exists(ASSET_KEYS.projectilePulse)) {
    const g = scene.make.graphics({ x: 0, y: 0 }, false);
    g.fillStyle(0x38bdf8, 0.35);
    g.fillRoundedRect(0, 0, 8, 18, 4);
    g.fillStyle(0xbae6fd, 0.78);
    g.fillRoundedRect(1.5, 1.5, 5, 15, 2.5);
    g.fillStyle(0xffffff, 1);
    g.fillRoundedRect(2.8, 3, 2.4, 12, 1.2);
    g.generateTexture(ASSET_KEYS.projectilePulse, 8, 18);
    g.destroy();
  }

  if (!scene.textures.exists(ASSET_KEYS.projectileRailgun)) {
    const g = scene.make.graphics({ x: 0, y: 0 }, false);
    g.fillStyle(0x818cf8, 0.45);
    g.fillRoundedRect(0, 0, 6, 30, 3);
    g.fillStyle(0xe0e7ff, 0.9);
    g.fillRoundedRect(1.2, 1, 3.6, 28, 1.8);
    g.fillStyle(0xffffff, 1);
    g.fillRect(2.2, 2, 1.6, 26);
    g.generateTexture(ASSET_KEYS.projectileRailgun, 6, 30);
    g.destroy();
  }

  if (!scene.textures.exists(ASSET_KEYS.projectileScatter)) {
    const g = scene.make.graphics({ x: 0, y: 0 }, false);
    g.fillStyle(0xfb7185, 0.48);
    g.fillRoundedRect(0, 0, 6, 10, 3);
    g.fillStyle(0xffffff, 0.95);
    g.fillCircle(3, 5, 2);
    g.generateTexture(ASSET_KEYS.projectileScatter, 6, 10);
    g.destroy();
  }

  if (!scene.textures.exists(ASSET_KEYS.droneMini)) {
    const g = scene.make.graphics({ x: 0, y: 0 }, false);
    g.fillStyle(0xa855f7, 0.95);
    g.fillTriangle(7, 1, 1, 13, 13, 13);
    g.fillStyle(0xf5d0fe, 0.98);
    g.fillTriangle(7, 3.5, 4, 11, 10, 11);
    g.generateTexture(ASSET_KEYS.droneMini, 14, 14);
    g.destroy();
  }
}

function generateStarfieldLayers(scene: Phaser.Scene): void {
  const tileSize = 512;
  const layers = [
    { key: ASSET_KEYS.starsFar, seed: 101, count: 170, minR: 0.7, maxR: 1.2, solidBg: true },
    { key: ASSET_KEYS.starsMid, seed: 202, count: 85, minR: 1.0, maxR: 1.7, solidBg: false },
    { key: ASSET_KEYS.starsNear, seed: 303, count: 32, minR: 1.4, maxR: 2.2, solidBg: false },
  ] as const;

  const palette = [0xe2e8f0, 0xbae6fd, 0xfef3c7, 0xc7d2fe, 0xffffff];

  for (const layer of layers) {
    if (scene.textures.exists(layer.key)) continue;
    const rng = createRng(layer.seed);
    const g = scene.make.graphics({ x: 0, y: 0 }, false);

    if (layer.solidBg) {
      g.fillStyle(0x050814, 1);
      g.fillRect(0, 0, tileSize, tileSize);
      // 柔和星云色块
      const nebulaColors = [0x1e1b4b, 0x0f172a, 0x0c4a6e];
      for (let i = 0; i < 6; i++) {
        const cx = rng() * tileSize;
        const cy = rng() * tileSize;
        const r = 70 + rng() * 90;
        g.fillStyle(nebulaColors[i % nebulaColors.length], 0.14);
        g.fillCircle(cx, cy, r);
      }
    }

    for (let i = 0; i < layer.count; i++) {
      const x = rng() * tileSize;
      const y = rng() * tileSize;
      const r = layer.minR + rng() * (layer.maxR - layer.minR);
      const color = palette[Math.floor(rng() * palette.length)];
      const alpha = layer.solidBg ? 0.35 + rng() * 0.45 : 0.55 + rng() * 0.45;
      g.fillStyle(color, alpha);
      g.fillCircle(x, y, r);

      if (!layer.solidBg && r > 1.85) {
        g.lineStyle(1, color, alpha * 0.55);
        g.lineBetween(x - 4, y, x + 4, y);
        g.lineBetween(x, y - 4, x, y + 4);
      }
    }

    g.generateTexture(layer.key, tileSize, tileSize);
    g.destroy();
  }
}

export function generateProceduralAssets(scene: Phaser.Scene): void {
  generateModuleTextures(scene);
  generateEffectTextures(scene);
  generateStarfieldLayers(scene);
}
