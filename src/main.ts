import Phaser from 'phaser';
import './style.css';
import './dock.css';
import './starmap.css';
import './mobile.css';
import { SoundEngine } from './game/SoundEngine';
import { createPhaserConfig } from './game/phaserConfig';
import { AmbitionsModal } from './ui/AmbitionsModal';
import { DockModal } from './ui/DockModal';
import { EventModal } from './ui/EventModal';
import { HudOverlay } from './ui/HudOverlay';
import { MissionTrackerOverlay } from './ui/MissionTrackerOverlay';
import { SaveManagerModal } from './ui/SaveManagerModal';
import { StarMapModal } from './ui/StarMapModal';
import { TouchControls } from './ui/TouchControls';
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
const ambitionsModal = new AmbitionsModal(uiRoot);
const saveManagerModal = new SaveManagerModal(uiRoot);
const eventModal = new EventModal(uiRoot);
const wingmanOrderBar = new WingmanOrderBar(uiRoot);
const touchControls = new TouchControls(uiRoot);

const game = new Phaser.Game(createPhaserConfig(gameRoot));

const handleOrientationResize = (): void => {
  window.setTimeout(() => {
    game.scale.resize(window.innerWidth, window.innerHeight);
  }, 120);
};
window.addEventListener('orientationchange', handleOrientationResize);

window.addEventListener('beforeunload', () => {
  window.removeEventListener('orientationchange', handleOrientationResize);
  touchControls.destroy();
  wingmanOrderBar.destroy();
  eventModal.destroy();
  saveManagerModal.destroy();
  ambitionsModal.destroy();
  starMapModal.destroy();
  dockModal.destroy();
  missionTracker.destroy();
  hudOverlay.destroy();
  soundEngine.destroy();
  game.destroy(true);
});
