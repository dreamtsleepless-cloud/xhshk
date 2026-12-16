import Phaser from 'phaser';
import { ASSET_KEYS } from '../ProceduralAssets';

export class WorldBackdrop {
  private readonly scene: Phaser.Scene;
  private readonly minZoom: number;
  private readonly starFar: Phaser.GameObjects.TileSprite;
  private readonly abyssLayer: Phaser.GameObjects.TileSprite;
  private readonly nebulaA: Phaser.GameObjects.TileSprite;
  private readonly nebulaB: Phaser.GameObjects.TileSprite;
  private readonly starMid: Phaser.GameObjects.TileSprite;
  private readonly starNear: Phaser.GameObjects.TileSprite;
  private readonly gridGraphics: Phaser.GameObjects.Graphics;

  constructor(scene: Phaser.Scene, minZoom: number) {
    this.scene = scene;
    this.minZoom = minZoom;

    const cam = scene.cameras.main;
    const width = cam.width / minZoom + 96;
    const height = cam.height / minZoom + 96;
    const cx = cam.width * 0.5;
    const cy = cam.height * 0.5;

    this.starFar = scene.add.tileSprite(cx, cy, width, height, ASSET_KEYS.starsFar).setScrollFactor(0).setDepth(-100);
    this.abyssLayer = scene.add
      .tileSprite(cx, cy, width, height, ASSET_KEYS.abyssSilhouette)
      .setScrollFactor(0)
      .setDepth(-99.8)
      .setAlpha(0.75);
    this.nebulaA = scene.add
      .tileSprite(cx, cy, width, height, ASSET_KEYS.nebulaIndigo)
      .setScrollFactor(0)
      .setDepth(-99.5)
      .setAlpha(0.58)
      .setBlendMode(Phaser.BlendModes.SCREEN);
    this.nebulaB = scene.add
      .tileSprite(cx, cy, width, height, ASSET_KEYS.nebulaTeal)
      .setScrollFactor(0)
      .setDepth(-99.2)
      .setAlpha(0.48)
      .setBlendMode(Phaser.BlendModes.SCREEN);
    this.starMid = scene.add.tileSprite(cx, cy, width, height, ASSET_KEYS.starsMid).setScrollFactor(0).setDepth(-99);
    this.starNear = scene.add.tileSprite(cx, cy, width, height, ASSET_KEYS.starsNear).setScrollFactor(0).setDepth(-98);

    this.gridGraphics = scene.add.graphics().setDepth(-50);
    this.gridGraphics.lineStyle(1, 0x38bdf8, 0.06);
    for (const radius of [240, 600, 1100, 1750]) this.gridGraphics.strokeCircle(0, 0, radius);
    this.gridGraphics.lineStyle(1, 0x94a3b8, 0.07);
    this.gridGraphics.lineBetween(-320, 0, 320, 0);
    this.gridGraphics.lineBetween(0, -320, 0, 320);

    scene.scale.on('resize', this.handleResize, this);
  }

  private handleResize(gameSize: Phaser.Structs.Size): void {
    const w = gameSize.width / this.minZoom + 96;
    const h = gameSize.height / this.minZoom + 96;
    const cx = gameSize.width * 0.5;
    const cy = gameSize.height * 0.5;
    for (const layer of [this.starFar, this.abyssLayer, this.nebulaA, this.nebulaB, this.starMid, this.starNear]) {
      layer.setPosition(cx, cy);
      layer.setSize(w, h);
    }
  }

  update(scrollX: number, scrollY: number): void {
    this.starFar.tilePositionX = scrollX * 0.08;
    this.starFar.tilePositionY = scrollY * 0.08;
    this.abyssLayer.tilePositionX = scrollX * 0.12 - 90;
    this.abyssLayer.tilePositionY = scrollY * 0.12 + 40;
    this.nebulaA.tilePositionX = scrollX * 0.16 + 120;
    this.nebulaA.tilePositionY = scrollY * 0.16 + 80;
    this.nebulaB.tilePositionX = scrollX * 0.24 - 160;
    this.nebulaB.tilePositionY = scrollY * 0.24 + 210;
    this.starMid.tilePositionX = scrollX * 0.32;
    this.starMid.tilePositionY = scrollY * 0.32;
    this.starNear.tilePositionX = scrollX * 0.58;
    this.starNear.tilePositionY = scrollY * 0.58;
  }

  destroy(): void {
    this.scene.scale.off('resize', this.handleResize, this);
    this.starFar.destroy();
    this.abyssLayer.destroy();
    this.nebulaA.destroy();
    this.nebulaB.destroy();
    this.starMid.destroy();
    this.starNear.destroy();
    this.gridGraphics.destroy();
  }
}
