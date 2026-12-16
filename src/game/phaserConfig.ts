import Phaser from 'phaser';
import { SpaceScene } from './scenes/SpaceScene';

export const MAX_RENDER_DPR = 2;

export function getClampedDpr(): number {
  if (typeof window === 'undefined') return 1;
  return Math.max(1, Math.min(window.devicePixelRatio || 1, MAX_RENDER_DPR));
}

export function createPhaserConfig(parent: HTMLElement): Phaser.Types.Core.GameConfig {
  return {
    type: Phaser.AUTO,
    parent,
    backgroundColor: '#050814',
    scale: {
      mode: Phaser.Scale.RESIZE,
      autoCenter: Phaser.Scale.CENTER_BOTH,
      autoRound: true,
      width: window.innerWidth,
      height: window.innerHeight,
    },
    render: {
      antialias: true,
      powerPreference: 'default',
    },
    fps: {
      target: 60,
      smoothStep: true,
    },
    input: {
      gamepad: true,
    },
    physics: {
      default: 'arcade',
      arcade: {
        gravity: { x: 0, y: 0 },
        debug: false,
      },
    },
    scene: [SpaceScene],
  };
}
