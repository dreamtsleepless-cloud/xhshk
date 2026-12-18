import type { CombatFaction } from '../../core/types';

export type FactionPaletteId =
  | 'player'
  | 'free_miners'
  | 'star_guild'
  | 'red_star_mercs'
  | 'pirate'
  | 'pirate_shark'
  | 'pirate_phantom'
  | 'pirate_sniper';

export interface FactionVisualPalette {
  id: FactionPaletteId;
  plateLight: string;
  plateMid: string;
  plateDark: string;
  bevelHighlight: string;
  bevelShadow: string;
  trim: string;
  trimSecondary: string;
  glow: string;
  exhaustHex: number;
  exhaustParticles: number[];
  ringColor: number;
  hazardStripes?: boolean;
  crimsonSlash?: boolean;
  weathered?: boolean;
}

export const FACTION_PALETTES: Readonly<Record<FactionPaletteId, FactionVisualPalette>> = {
  player: {
    id: 'player',
    plateLight: '#6b7c93',
    plateMid: '#475569',
    plateDark: '#263142',
    bevelHighlight: 'rgba(226, 232, 240, 0.45)',
    bevelShadow: 'rgba(2, 6, 23, 0.78)',
    trim: '#38bdf8',
    trimSecondary: '#0284c7',
    glow: '#7dd3fc',
    exhaustHex: 0x38bdf8,
    exhaustParticles: [0xffffff, 0xbae6fd, 0x38bdf8, 0x0284c7],
    ringColor: 0x38bdf8,
  },
  free_miners: {
    id: 'free_miners',
    plateLight: '#5c6672',
    plateMid: '#3c4552',
    plateDark: '#1e242d',
    bevelHighlight: 'rgba(226, 232, 240, 0.36)',
    bevelShadow: 'rgba(2, 6, 23, 0.82)',
    trim: '#f59e0b',
    trimSecondary: '#111827',
    glow: '#fde047',
    exhaustHex: 0xf59e0b,
    exhaustParticles: [0xfffbeb, 0xfde047, 0xf59e0b, 0xb45309],
    ringColor: 0xf59e0b,
    hazardStripes: true,
  },
  star_guild: {
    id: 'star_guild',
    plateLight: '#cbd5e1',
    plateMid: '#8a99ad',
    plateDark: '#475569',
    bevelHighlight: 'rgba(255, 255, 255, 0.56)',
    bevelShadow: 'rgba(15, 23, 42, 0.72)',
    trim: '#f59e0b',
    trimSecondary: '#fef3c7',
    glow: '#7dd3fc',
    exhaustHex: 0x60a5fa,
    exhaustParticles: [0xffffff, 0xfef3c7, 0x93c5fd, 0x3b82f6],
    ringColor: 0xfbbf24,
  },
  red_star_mercs: {
    id: 'red_star_mercs',
    plateLight: '#4b525e',
    plateMid: '#2a2f3a',
    plateDark: '#151820',
    bevelHighlight: 'rgba(203, 213, 225, 0.34)',
    bevelShadow: 'rgba(2, 6, 23, 0.86)',
    trim: '#dc2626',
    trimSecondary: '#7f1d1d',
    glow: '#f87171',
    exhaustHex: 0xef4444,
    exhaustParticles: [0xfff1f2, 0xfca5a5, 0xef4444, 0x991b1b],
    ringColor: 0xef4444,
    crimsonSlash: true,
  },
  pirate: {
    id: 'pirate',
    plateLight: '#685950',
    plateMid: '#433831',
    plateDark: '#241d19',
    bevelHighlight: 'rgba(231, 229, 228, 0.32)',
    bevelShadow: 'rgba(12, 10, 9, 0.86)',
    trim: '#ea580c',
    trimSecondary: '#7c2d12',
    glow: '#fb923c',
    exhaustHex: 0xf97316,
    exhaustParticles: [0xfff7ed, 0xfdba74, 0xf97316, 0xdc2626],
    ringColor: 0xf97316,
    weathered: true,
  },
  pirate_shark: {
    id: 'pirate_shark',
    plateLight: '#4a4046',
    plateMid: '#2b2228',
    plateDark: '#161115',
    bevelHighlight: 'rgba(244, 244, 245, 0.34)',
    bevelShadow: 'rgba(10, 10, 12, 0.88)',
    trim: '#f43f5e',
    trimSecondary: '#881337',
    glow: '#fb7185',
    exhaustHex: 0xf43f5e,
    exhaustParticles: [0xfff1f2, 0xfda4af, 0xf43f5e, 0x9f1239],
    ringColor: 0xf43f5e,
    crimsonSlash: true,
  },
  pirate_phantom: {
    id: 'pirate_phantom',
    plateLight: '#484569',
    plateMid: '#2c2946',
    plateDark: '#171529',
    bevelHighlight: 'rgba(224, 231, 255, 0.38)',
    bevelShadow: 'rgba(9, 8, 22, 0.86)',
    trim: '#a855f7',
    trimSecondary: '#22d3ee',
    glow: '#d8b4fe',
    exhaustHex: 0xa855f7,
    exhaustParticles: [0xfaf5ff, 0xd8b4fe, 0xa855f7, 0x6b21a8],
    ringColor: 0xa855f7,
  },
  pirate_sniper: {
    id: 'pirate_sniper',
    plateLight: '#3f4552',
    plateMid: '#222731',
    plateDark: '#10131a',
    bevelHighlight: 'rgba(248, 250, 252, 0.36)',
    bevelShadow: 'rgba(2, 6, 23, 0.9)',
    trim: '#f59e0b',
    trimSecondary: '#b45309',
    glow: '#fde047',
    exhaustHex: 0xfbbf24,
    exhaustParticles: [0xfffbeb, 0xfef08a, 0xf59e0b, 0x92400e],
    ringColor: 0xfbbf24,
    hazardStripes: true,
  },
};

export function resolveFactionPalette(faction: CombatFaction, factionId?: string): FactionPaletteId {
  if (factionId === 'pirate_shark' || factionId === 'pirate_phantom' || factionId === 'pirate_sniper') {
    return factionId;
  }
  if (faction === 'pirate' || factionId === 'pirate') return 'pirate';
  if (faction === 'player' || faction === 'wingman' || factionId === 'player_base') return 'player';
  if (factionId === 'free_miners' || factionId === 'star_guild' || factionId === 'red_star_mercs') {
    return factionId;
  }
  if (factionId === 'black_market') return 'red_star_mercs';
  return 'star_guild';
}
