export type Quality25D = 'high' | 'lite' | 'off';

export const QUALITY_STORAGE_KEY = 'xhshk_graphics_25d';
export const PARALLAX_FACTOR = 0.012;
export const SHADOW_DIR_X = 0.65;
export const SHADOW_DIR_Y = 0.76;

export function computeParallaxOffset(
  worldX: number,
  worldY: number,
  camCenterX: number,
  camCenterY: number,
  zHeight: number,
  quality: Quality25D,
): { x: number; y: number } {
  if (quality === 'off' || zHeight === 0) return { x: 0, y: 0 };
  const scale = quality === 'lite' ? 0.65 : 1;
  const dx = Math.max(-600, Math.min(600, worldX - camCenterX));
  const dy = Math.max(-600, Math.min(600, worldY - camCenterY));
  return {
    x: dx * PARALLAX_FACTOR * zHeight * scale,
    y: dy * PARALLAX_FACTOR * zHeight * scale,
  };
}

export function getDefault25DQuality(): Quality25D {
  try {
    if (typeof window !== 'undefined' && window.matchMedia?.('(pointer: coarse)').matches) {
      return 'lite';
    }
  } catch {
    // ignore restricted environments
  }
  return 'high';
}

export function load25DQuality(): Quality25D {
  try {
    if (typeof window !== 'undefined' && window.localStorage) {
      const saved = window.localStorage.getItem(QUALITY_STORAGE_KEY);
      if (saved === 'high' || saved === 'lite' || saved === 'off') return saved;
    }
  } catch {
    // ignore storage restriction
  }
  return getDefault25DQuality();
}

export function save25DQuality(quality: Quality25D): void {
  try {
    if (typeof window !== 'undefined' && window.localStorage) {
      window.localStorage.setItem(QUALITY_STORAGE_KEY, quality);
    }
  } catch {
    // ignore storage restriction
  }
}

export function cycle25DQuality(current: Quality25D): Quality25D {
  return current === 'high' ? 'lite' : current === 'lite' ? 'off' : 'high';
}
