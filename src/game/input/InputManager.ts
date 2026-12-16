import Phaser from 'phaser';
import { eventBus } from '../../core/eventBus';
import {
  GAMEPAD_DEADZONE,
  type InputMode,
  type StickVector,
  applyRadialDeadzone,
} from './inputHelpers';

export interface FlightCommand {
  activeInput: InputMode;
  controlScheme: 'directional' | 'tank';
  thrustForward: boolean;
  thrustReverse: boolean;
  turnLeft: boolean;
  turnRight: boolean;
  moveX: number;
  moveY: number;
  throttle: number;
  rightStick: StickVector;
  mouseAimWorld?: { x: number; y: number };
  fire: boolean;
  brake: boolean;
  magnetBoost: boolean;
  toggleAutoAim: boolean;
  cycleTarget: boolean;
  dock: boolean;
  toggleMap: boolean;
  cycleWingmanOrder: boolean;
  zoomDelta: number;
  cancelModal: boolean;
  modalTabDelta: -1 | 0 | 1;
}

type KeyMap = Record<
  'w' | 's' | 'a' | 'd' | 'e' | 'f' | 'j' | 'q' | 'r' | 'tab' | 'up' | 'down' | 'left' | 'right' | 'space' | 'minus' | 'plus',
  Phaser.Input.Keyboard.Key
>;

export class InputManager {
  private readonly scene: Phaser.Scene;
  private readonly keys: KeyMap;
  private readonly onCanvasTapWorld?: (worldX: number, worldY: number) => void;
  private readonly unsubscribers: Array<() => void> = [];
  private readonly prevPadButtons = new Map<number, boolean>();

  private activeInput: InputMode;
  private autoAimEnabled: boolean;
  private mouseDown = false;
  private mouseScreenX = 0;
  private mouseScreenY = 0;
  private hasMouseMoved = false;
  private pendingTabEdge = false;
  private pendingCanvasTap: { sx: number; sy: number } | null = null;
  private pointerDownPos: { id: number; sx: number; sy: number; isTouch: boolean } | null = null;
  private lastEmittedMode: InputMode | null = null;
  private lastEmittedAutoAim: boolean | null = null;

  private touchState = {
    joyActive: false,
    dx: 0,
    dy: 0,
    magnitude: 0,
    firing: false,
    autoAim: false,
    braking: false,
  };

  constructor(
    scene: Phaser.Scene,
    options?: { onCanvasTapWorld?: (worldX: number, worldY: number) => void },
  ) {
    this.scene = scene;
    this.onCanvasTapWorld = options?.onCanvasTapWorld;
    const isCoarse = this.detectCoarsePointer();
    this.activeInput = isCoarse ? 'touch' : 'keyboard';
    this.autoAimEnabled = isCoarse;
    this.touchState.autoAim = isCoarse;

    const kb = scene.input.keyboard!;
    const { KeyCodes } = Phaser.Input.Keyboard;
    this.keys = {
      w: kb.addKey(KeyCodes.W, false),
      s: kb.addKey(KeyCodes.S, false),
      a: kb.addKey(KeyCodes.A, false),
      d: kb.addKey(KeyCodes.D, false),
      e: kb.addKey(KeyCodes.E, false),
      f: kb.addKey(KeyCodes.F, false),
      j: kb.addKey(KeyCodes.J, false),
      q: kb.addKey(KeyCodes.Q, false),
      r: kb.addKey(KeyCodes.R, false),
      tab: kb.addKey(KeyCodes.TAB, false),
      up: kb.addKey(KeyCodes.UP, false),
      down: kb.addKey(KeyCodes.DOWN, false),
      left: kb.addKey(KeyCodes.LEFT, false),
      right: kb.addKey(KeyCodes.RIGHT, false),
      space: kb.addKey(KeyCodes.SPACE, false),
      minus: kb.addKey(KeyCodes.MINUS, false),
      plus: kb.addKey(KeyCodes.PLUS, false),
    };

    this.bindEvents();
    this.broadcastModeIfChanged();
  }

  private detectCoarsePointer(): boolean {
    try {
      return typeof window !== 'undefined' && Boolean(window.matchMedia?.('(pointer: coarse)').matches);
    } catch {
      return false;
    }
  }

  private isTextInputFocused(): boolean {
    const el = document.activeElement;
    return el instanceof HTMLInputElement || el instanceof HTMLTextAreaElement || el instanceof HTMLSelectElement;
  }

  private readonly onWindowKeyDown = (e: KeyboardEvent): void => {
    if (e.code === 'Tab' && !this.isTextInputFocused() && !document.querySelector('.dock-backdrop.is-open, .starmap-backdrop.is-open, .savemgr-backdrop.is-open, .evmodal-backdrop.is-open')) {
      e.preventDefault();
      this.pendingTabEdge = true;
      this.setActiveInput('keyboard');
    }
  };

  private bindEvents(): void {
    window.addEventListener('keydown', this.onWindowKeyDown);

    this.scene.input.on('pointermove', (pointer: Phaser.Input.Pointer) => {
      const ev = pointer.event as PointerEvent | MouseEvent | TouchEvent | undefined;
      const isTouch =
        pointer.wasTouch ||
        (typeof TouchEvent !== 'undefined' && ev instanceof TouchEvent) ||
        ('pointerType' in (ev ?? {}) && (ev as PointerEvent).pointerType === 'touch');
      if (isTouch) return;
      if (ev && ev.target !== this.scene.game.canvas) return;
      const distMoved = Math.hypot(pointer.x - this.mouseScreenX, pointer.y - this.mouseScreenY);
      if (this.hasMouseMoved && distMoved < 4) return;
      this.mouseScreenX = pointer.x;
      this.mouseScreenY = pointer.y;
      this.hasMouseMoved = true;
      this.setActiveInput('mouse');
    });

    this.scene.input.on('pointerdown', (pointer: Phaser.Input.Pointer) => {
      const ev = pointer.event as PointerEvent | MouseEvent | TouchEvent | undefined;
      if (ev && ev.target !== this.scene.game.canvas) return;
      const isTouch =
        pointer.wasTouch ||
        (typeof TouchEvent !== 'undefined' && ev instanceof TouchEvent) ||
        ('pointerType' in (ev ?? {}) && (ev as PointerEvent).pointerType === 'touch');

      this.pointerDownPos = { id: pointer.id, sx: pointer.x, sy: pointer.y, isTouch };
      if (!isTouch && pointer.leftButtonDown()) {
        this.mouseDown = true;
        this.mouseScreenX = pointer.x;
        this.mouseScreenY = pointer.y;
        this.hasMouseMoved = true;
        this.setActiveInput('mouse');
      }
    });

    this.scene.input.on('pointerup', (pointer: Phaser.Input.Pointer) => {
      if (!pointer.leftButtonDown()) this.mouseDown = false;
      if (this.pointerDownPos && this.pointerDownPos.id === pointer.id) {
        const moved = Math.hypot(pointer.x - this.pointerDownPos.sx, pointer.y - this.pointerDownPos.sy);
        if (moved <= 14 && (this.pointerDownPos.isTouch || pointer.rightButtonReleased())) {
          this.pendingCanvasTap = { sx: pointer.x, sy: pointer.y };
        }
        this.pointerDownPos = null;
      }
    });

    const gamepad = this.scene.input.gamepad;
    if (gamepad) {
      gamepad.on('connected', (pad: Phaser.Input.Gamepad.Gamepad) => {
        this.setActiveInput('gamepad');
        this.setAutoAimEnabled(true);
        eventBus.emit('ui:toast', { message: `已连接游戏手柄：${pad.id.slice(0, 28)}`, level: 'success' });
      });
      gamepad.on('disconnected', () => {
        this.prevPadButtons.clear();
        eventBus.emit('ui:toast', { message: '游戏手柄已断开连接', level: 'info' });
      });
    }

    this.unsubscribers.push(
      eventBus.on('touch:input', (input) => {
        this.touchState = { ...input };
        this.autoAimEnabled = input.autoAim;
        if (input.joyActive || input.firing || input.braking) {
          this.setActiveInput('touch');
        }
        this.broadcastModeIfChanged();
      }),
      eventBus.on('autoaim:toggle', ({ enabled }) => {
        this.setAutoAimEnabled(enabled !== undefined ? enabled : !this.autoAimEnabled);
      }),
    );
  }

  private setActiveInput(mode: InputMode): void {
    if (this.activeInput !== mode) {
      this.activeInput = mode;
      if (mode !== 'mouse') this.mouseDown = false;
      this.broadcastModeIfChanged();
    }
  }

  setAutoAimEnabled(enabled: boolean): void {
    if (this.autoAimEnabled !== enabled) {
      this.autoAimEnabled = enabled;
      this.touchState.autoAim = enabled;
      this.broadcastModeIfChanged();
    }
  }

  isAutoAimEnabled(): boolean {
    return this.autoAimEnabled;
  }

  getActiveInput(): InputMode {
    return this.activeInput;
  }

  private broadcastModeIfChanged(): void {
    if (this.lastEmittedMode === this.activeInput && this.lastEmittedAutoAim === this.autoAimEnabled) return;
    this.lastEmittedMode = this.activeInput;
    this.lastEmittedAutoAim = this.autoAimEnabled;
    eventBus.emit('input:mode-changed', { mode: this.activeInput, autoAim: this.autoAimEnabled });
  }

  private isPadEdge(pad: Phaser.Input.Gamepad.Gamepad, index: number): boolean {
    const down = Boolean(pad.buttons[index]?.pressed || (pad.buttons[index]?.value ?? 0) > 0.5);
    const prev = this.prevPadButtons.get(index) ?? false;
    this.prevPadButtons.set(index, down);
    return down && !prev;
  }

  private isPadHeld(pad: Phaser.Input.Gamepad.Gamepad, index: number): boolean {
    const down = Boolean(pad.buttons[index]?.pressed || (pad.buttons[index]?.value ?? 0) > 0.35);
    this.prevPadButtons.set(index, down);
    return down;
  }

  triggerRumble(durationMs: number, weakMagnitude: number, strongMagnitude: number): void {
    try {
      const navPads = typeof navigator !== 'undefined' && navigator.getGamepads ? navigator.getGamepads() : null;
      const nativePad = navPads?.[0] as (Gamepad & {
        vibrationActuator?: { playEffect?: (type: string, params: Record<string, number>) => Promise<unknown> };
      }) | null;
      if (nativePad?.vibrationActuator?.playEffect) {
        void nativePad.vibrationActuator.playEffect('dual-rumble', {
          startDelay: 0,
          duration: durationMs,
          weakMagnitude,
          strongMagnitude,
        });
      }
    } catch {
      // ignore unsupported vibration hardware
    }
  }

  poll(cam: Phaser.Cameras.Scene2D.Camera, modalOpen: boolean): FlightCommand {
    if (this.pendingCanvasTap && !modalOpen && this.onCanvasTapWorld) {
      const worldPt = cam.getWorldPoint(this.pendingCanvasTap.sx, this.pendingCanvasTap.sy);
      this.onCanvasTapWorld(worldPt.x, worldPt.y);
    }
    this.pendingCanvasTap = null;

    const textFocused = this.isTextInputFocused();
    const kbTurnLeft = !modalOpen && !textFocused && (this.keys.a.isDown || this.keys.left.isDown);
    const kbTurnRight = !modalOpen && !textFocused && (this.keys.d.isDown || this.keys.right.isDown);
    const kbThrustFwd = !modalOpen && !textFocused && (this.keys.w.isDown || this.keys.up.isDown);
    const kbThrustRev = !modalOpen && !textFocused && (this.keys.s.isDown || this.keys.down.isDown);
    const kbFire = !modalOpen && !textFocused && this.keys.j.isDown;
    const kbBrake = !modalOpen && !textFocused && this.keys.space.isDown;
    const kbMagnet = !modalOpen && !textFocused && this.keys.e.isDown;
    const kbToggleAutoAim = !modalOpen && !textFocused && Phaser.Input.Keyboard.JustDown(this.keys.q);
    const kbCycleTarget = !modalOpen && !textFocused && (this.pendingTabEdge || Phaser.Input.Keyboard.JustDown(this.keys.tab));
    this.pendingTabEdge = false;
    const kbDock = !modalOpen && !textFocused && Phaser.Input.Keyboard.JustDown(this.keys.f);
    const kbWingman = !modalOpen && !textFocused && Phaser.Input.Keyboard.JustDown(this.keys.r);
    const kbZoom =
      !modalOpen && !textFocused
        ? (Phaser.Input.Keyboard.JustDown(this.keys.plus) ? 0.14 : 0) -
          (Phaser.Input.Keyboard.JustDown(this.keys.minus) ? 0.14 : 0)
        : 0;

    if (kbTurnLeft || kbTurnRight || kbFire || kbCycleTarget || kbToggleAutoAim) {
      this.setActiveInput('keyboard');
    }

    let leftStick: StickVector = { x: 0, y: 0, magnitude: 0, active: false };
    let rightStick: StickVector = { x: 0, y: 0, magnitude: 0, active: false };
    let padFire = false;
    let padBrake = false;
    let padToggleAutoAim = false;
    let padCycleTarget = false;
    let padDock = false;
    let padToggleMap = false;
    let padCycleWingman = false;
    let padZoom = 0;
    let padCancelModal = false;
    let padModalTabDelta: -1 | 0 | 1 = 0;

    const pad = this.scene.input.gamepad?.total ? this.scene.input.gamepad.getPad(0) : null;
    if (pad && pad.connected) {
      leftStick = applyRadialDeadzone(pad.axes[0]?.getValue() ?? 0, pad.axes[1]?.getValue() ?? 0, GAMEPAD_DEADZONE);
      rightStick = applyRadialDeadzone(pad.axes[2]?.getValue() ?? 0, pad.axes[3]?.getValue() ?? 0, GAMEPAD_DEADZONE);
      const rt = this.isPadHeld(pad, 7);
      const lt = this.isPadHeld(pad, 6);
      const aEdge = this.isPadEdge(pad, 0);
      const bEdge = this.isPadEdge(pad, 1);
      const xEdge = this.isPadEdge(pad, 2);
      const yEdge = this.isPadEdge(pad, 3);
      const lbEdge = this.isPadEdge(pad, 4);
      const rbEdge = this.isPadEdge(pad, 5);
      const dUp = this.isPadEdge(pad, 12);
      const dDown = this.isPadEdge(pad, 13);

      if (leftStick.active || rightStick.active || rt || lt || aEdge || bEdge || xEdge || yEdge || lbEdge || rbEdge || dUp || dDown) {
        this.setActiveInput('gamepad');
      }

      if (modalOpen) {
        if (rbEdge) padModalTabDelta = 1;
        else if (lbEdge) padModalTabDelta = -1;
        if (bEdge) padCancelModal = true;
        if (yEdge) padToggleMap = true;
      } else {
        padFire = rt || (rightStick.active && rightStick.magnitude >= 0.65);
        padBrake = lt;
        padToggleAutoAim = xEdge;
        padCycleTarget = rbEdge;
        padCycleWingman = lbEdge;
        padDock = aEdge;
        padToggleMap = yEdge;
        padZoom = (dUp ? 0.14 : 0) - (dDown ? 0.14 : 0);
      }
    }

    if (kbToggleAutoAim || padToggleAutoAim) {
      const next = !this.autoAimEnabled;
      this.setAutoAimEnabled(next);
      eventBus.emit('ui:toast', { message: `自动索敌已${next ? '开启' : '关闭'}`, level: 'info' });
    }

    const useDirectional = this.touchState.joyActive || leftStick.active;
    const moveX = this.touchState.joyActive ? this.touchState.dx : leftStick.x;
    const moveY = this.touchState.joyActive ? this.touchState.dy : leftStick.y;
    const throttle = this.touchState.joyActive ? this.touchState.magnitude : leftStick.magnitude;

    const mouseWorld =
      this.activeInput === 'mouse' && this.hasMouseMoved && !modalOpen
        ? cam.getWorldPoint(this.mouseScreenX, this.mouseScreenY)
        : undefined;

    return {
      activeInput: this.activeInput,
      controlScheme: useDirectional ? 'directional' : 'tank',
      thrustForward: kbThrustFwd,
      thrustReverse: kbThrustRev,
      turnLeft: kbTurnLeft,
      turnRight: kbTurnRight,
      moveX,
      moveY,
      throttle,
      rightStick,
      ...(mouseWorld ? { mouseAimWorld: { x: mouseWorld.x, y: mouseWorld.y } } : {}),
      fire: kbFire || padFire || this.touchState.firing || (this.activeInput === 'mouse' && this.mouseDown && !modalOpen),
      brake: kbBrake || padBrake || this.touchState.braking,
      magnetBoost: kbMagnet,
      toggleAutoAim: kbToggleAutoAim || padToggleAutoAim,
      cycleTarget: kbCycleTarget || padCycleTarget,
      dock: kbDock || padDock,
      toggleMap: padToggleMap,
      cycleWingmanOrder: kbWingman || padCycleWingman,
      zoomDelta: kbZoom + padZoom,
      cancelModal: padCancelModal,
      modalTabDelta: padModalTabDelta,
    };
  }

  destroy(): void {
    window.removeEventListener('keydown', this.onWindowKeyDown);
    for (const unsub of this.unsubscribers) unsub();
    this.unsubscribers.length = 0;
  }
}
