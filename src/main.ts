import Phaser from 'phaser';
import './style.css';
import './dock.css';
import './starmap.css';
import { SoundEngine } from './game/SoundEngine';
import { SpaceScene } from './game/scenes/SpaceScene';
import { DockModal } from './ui/DockModal';
import { HudOverlay } from './ui/HudOverlay';
import { MissionTrackerOverlay } from './ui/MissionTrackerOverlay';
import { StarMapModal } from './ui/StarMapModal';
import { WingmanOrderBar } from './ui/WingmanOrderBar';

const gameRoot = document.getElementById('game-root');
const uiRoot = document.getElementById('ui-root');

if (!gameRoot || !uiRoot) {
  throw new Error('Missing #game-root or #ui-root mount element');
}

const soundEngine = new SoundEngine();
const hudOverlay = new HudOverlay(uiRoot);
const missionTracker = new MissionTrackerOverlay(uiRoot);
const dockModal = new DockModal(uiRoot);
const starMapModal = new StarMapModal(uiRoot);
const wingmanOrderBar = new WingmanOrderBar(uiRoot);

const game = new Phaser.Game({
  type: Phaser.AUTO,
  parent: gameRoot,
  backgroundColor: '#050814',
  scale: {
    mode: Phaser.Scale.RESIZE,
    autoCenter: Phaser.Scale.CENTER_BOTH,
    width: window.innerWidth,
    height: window.innerHeight,
  },
  physics: {
    default: 'arcade',
    arcade: {
      gravity: { x: 0, y: 0 },
      debug: false,
    },
  },
  scene: [SpaceScene],
});

window.addEventListener('beforeunload', () => {
  wingmanOrderBar.destroy();
  starMapModal.destroy();
  dockModal.destroy();
  missionTracker.destroy();
  hudOverlay.destroy();
  soundEngine.destroy();
  game.destroy(true);
});
