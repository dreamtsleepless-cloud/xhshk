import { eventBus } from '../core/eventBus';
import type { DockHint, WingmanOrder } from '../core/types';

const JOY_MAX_RADIUS = 48;
const JOY_DEADZONE = 0.12;
const WINGMAN_ORDER_CYCLE: readonly WingmanOrder[] = ['escort', 'focus', 'guard'];
const WINGMAN_ORDER_SHORT: Record<WingmanOrder, string> = {
  escort: '护航',
  focus: '集火',
  guard: '警戒',
};

export class TouchControls {
  private readonly root: HTMLDivElement;
  private readonly joyZone: HTMLDivElement;
  private readonly joyBase: HTMLDivElement;
  private readonly joyKnob: HTMLDivElement;
  private readonly fireBtn: HTMLButtonElement;
  private readonly autoAimBtn: HTMLButtonElement;
  private readonly dockBtn: HTMLButtonElement;
  private readonly wingmanBtn: HTMLButtonElement;
  private readonly portraitOverlay: HTMLDivElement;
  private readonly unsubscribers: Array<() => void> = [];

  private touchActive = false;
  private modalOpen = false;
  private portraitDismissed = false;
  private joyPointerId: number | null = null;
  private joyOriginX = 0;
  private joyOriginY = 0;
  private firePointerId: number | null = null;
  private brakePointerId: number | null = null;
  private joyDx = 0;
  private joyDy = 0;
  private joyMagnitude = 0;
  private autoAim = false;
  private latestDockHint: DockHint | null = null;
  private wingmanOrder: WingmanOrder = 'escort';
  private wingmanCount = 0;

  private pinchPointers = new Map<number, { x: number; y: number }>();
  private lastPinchDist: number | null = null;

  constructor(mountEl: HTMLElement) {
    this.root = document.createElement('div');
    this.root.className = 'touch-controls-root';
    this.root.innerHTML = `
      <div class="touch-controls-layer" data-field="layer">
        <div class="touch-joy-zone" data-field="joyZone">
          <div class="touch-joy-base" data-field="joyBase">
            <div class="touch-joy-knob" data-field="joyKnob"></div>
          </div>
        </div>
        <div class="touch-quick-bar">
          <button type="button" class="touch-mini-btn" data-action="starmap">星图</button>
          <button type="button" class="touch-mini-btn" data-action="zoomIn">＋</button>
          <button type="button" class="touch-mini-btn" data-action="zoomOut">－</button>
          <button type="button" class="touch-mini-btn is-wingman" data-action="wingman" style="display:none">僚机:护航</button>
        </div>
        <div class="touch-combat-pad">
          <button type="button" class="touch-dock-btn" data-action="dock" style="display:none">停靠</button>
          <div class="touch-combat-row">
            <button type="button" class="touch-autoaim-btn" data-action="autoAim">自动索敌</button>
            <button type="button" class="touch-fire-btn" data-action="fire">开火</button>
          </div>
        </div>
      </div>
      <div class="portrait-hint-overlay" data-field="portraitOverlay">
        <div class="portrait-hint-card">
          <div class="portrait-hint-icon">📱↻</div>
          <h3>建议横屏游玩以获得完整星域视野</h3>
          <p>横屏模式下左右双拇指操控更舒适，星图与工坊视野更开阔。</p>
          <button type="button" class="portrait-dismiss-btn" data-action="dismissPortrait">继续竖屏游玩</button>
        </div>
      </div>
    `;
    mountEl.appendChild(this.root);

    this.joyZone = this.root.querySelector('[data-field="joyZone"]')!;
    this.joyBase = this.root.querySelector('[data-field="joyBase"]')!;
    this.joyKnob = this.root.querySelector('[data-field="joyKnob"]')!;
    this.fireBtn = this.root.querySelector('[data-action="fire"]')!;
    this.autoAimBtn = this.root.querySelector('[data-action="autoAim"]')!;
    this.dockBtn = this.root.querySelector('[data-action="dock"]')!;
    this.wingmanBtn = this.root.querySelector('[data-action="wingman"]')!;
    this.portraitOverlay = this.root.querySelector('[data-field="portraitOverlay"]')!;

    this.bindEvents();
    const coarse = this.isCoarsePointer();
    this.autoAim = coarse;
    this.autoAimBtn.classList.toggle('is-active', coarse);
    this.setTouchMode(coarse);
    this.syncPortraitHint();
  }

  private isCoarsePointer(): boolean {
    try {
      return window.matchMedia('(pointer: coarse)').matches;
    } catch {
      return false;
    }
  }

  private setTouchMode(active: boolean): void {
    this.touchActive = active;
    document.body.classList.toggle('is-touch-mode', active);
    if (!active) this.resetTouchInputs();
    this.syncVisibility();
    this.syncPortraitHint();
  }

  private syncVisibility(): void {
    const layer = this.root.querySelector<HTMLElement>('[data-field="layer"]')!;
    layer.style.display = this.touchActive && !this.modalOpen ? 'block' : 'none';
  }

  private syncPortraitHint(): void {
    const isPortrait = window.innerHeight > window.innerWidth;
    const show = this.touchActive && isPortrait && !this.portraitDismissed;
    this.portraitOverlay.classList.toggle('is-visible', show);
  }

  private emitInput(): void {
    eventBus.emit('touch:input', {
      joyActive: this.joyPointerId !== null && this.joyMagnitude > JOY_DEADZONE,
      dx: this.joyDx,
      dy: this.joyDy,
      magnitude: this.joyMagnitude,
      firing: this.firePointerId !== null,
      autoAim: this.autoAim,
      braking: this.brakePointerId !== null,
    });
  }

  private resetTouchInputs(): void {
    this.joyPointerId = null;
    this.firePointerId = null;
    this.brakePointerId = null;
    this.joyDx = 0;
    this.joyDy = 0;
    this.joyMagnitude = 0;
    this.joyBase.classList.remove('is-active');
    this.joyBase.style.transform = '';
    this.joyKnob.style.transform = 'translate(-50%, -50%)';
    this.fireBtn.classList.remove('is-pressed');
    this.emitInput();
  }

  private bindEvents(): void {
    window.addEventListener('touchstart', this.onFirstTouch, { passive: true });
    window.addEventListener('keydown', this.onPhysicalKey);
    window.addEventListener('pointermove', this.onGlobalPointerMove, { passive: true });
    window.addEventListener('resize', this.onViewportResize);
    window.addEventListener('orientationchange', this.onViewportResize);

    // 阻止触屏控件层点击或滑动穿透到 Phaser 画布
    const stopBleed = (e: Event): void => e.stopPropagation();
    for (const selector of ['.touch-joy-zone', '.touch-combat-pad', '.touch-quick-bar', '.portrait-hint-overlay']) {
      const el = this.root.querySelector(selector);
      el?.addEventListener('pointerdown', stopBleed);
      el?.addEventListener('touchstart', stopBleed, { passive: true });
    }

    // 太空画布双指捏合缩放
    const gameRoot = document.getElementById('game-root');
    if (gameRoot) {
      gameRoot.addEventListener('pointerdown', (e) => {
        if (this.modalOpen || e.pointerType !== 'touch') return;
        this.pinchPointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
        if (this.pinchPointers.size === 2) {
          const pts = [...this.pinchPointers.values()];
          this.lastPinchDist = Math.hypot(pts[0].x - pts[1].x, pts[0].y - pts[1].y);
        }
      });
      gameRoot.addEventListener('pointermove', (e) => {
        if (this.modalOpen || !this.pinchPointers.has(e.pointerId)) return;
        this.pinchPointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
        if (this.pinchPointers.size === 2 && this.lastPinchDist !== null) {
          const pts = [...this.pinchPointers.values()];
          const dist = Math.hypot(pts[0].x - pts[1].x, pts[0].y - pts[1].y);
          const delta = (dist - this.lastPinchDist) * 0.0045;
          if (Math.abs(delta) > 0.01) {
            eventBus.emit('camera:zoom', { delta });
            this.lastPinchDist = dist;
          }
        }
      });
      const endPinch = (e: PointerEvent): void => {
        this.pinchPointers.delete(e.pointerId);
        if (this.pinchPointers.size < 2) this.lastPinchDist = null;
      };
      gameRoot.addEventListener('pointerup', endPinch);
      gameRoot.addEventListener('pointercancel', endPinch);
    }

    // 左下角动态起手摇杆（通过 pointerId 独立追踪）
    this.joyZone.addEventListener('pointerdown', (e) => {
      if (this.joyPointerId !== null) return;
      e.preventDefault();
      e.stopPropagation();
      this.setTouchMode(true);
      this.joyPointerId = e.pointerId;
      this.joyZone.setPointerCapture?.(e.pointerId);
      const rect = this.joyZone.getBoundingClientRect();
      this.joyOriginX = Math.max(58, Math.min(rect.width - 58, e.clientX - rect.left));
      this.joyOriginY = Math.max(58, Math.min(rect.height - 58, e.clientY - rect.top));
      this.joyBase.style.left = `${this.joyOriginX}px`;
      this.joyBase.style.top = `${this.joyOriginY}px`;
      this.joyBase.style.bottom = 'auto';
      this.joyBase.classList.add('is-active');
      this.updateJoystick(e.clientX - rect.left, e.clientY - rect.top);
    });

    const handleJoyMove = (e: PointerEvent): void => {
      if (e.pointerId !== this.joyPointerId) return;
      e.preventDefault();
      const rect = this.joyZone.getBoundingClientRect();
      this.updateJoystick(e.clientX - rect.left, e.clientY - rect.top);
    };
    const handleJoyEnd = (e: PointerEvent): void => {
      if (e.pointerId !== this.joyPointerId) return;
      this.joyPointerId = null;
      this.joyDx = 0;
      this.joyDy = 0;
      this.joyMagnitude = 0;
      this.joyBase.classList.remove('is-active');
      this.joyKnob.style.transform = 'translate(-50%, -50%)';
      this.emitInput();
    };
    this.joyZone.addEventListener('pointermove', handleJoyMove);
    this.joyZone.addEventListener('pointerup', handleJoyEnd);
    this.joyZone.addEventListener('pointercancel', handleJoyEnd);

    // 右下角开火按钮（独立 pointerId）
    this.fireBtn.addEventListener('pointerdown', (e) => {
      e.preventDefault();
      e.stopPropagation();
      this.setTouchMode(true);
      this.firePointerId = e.pointerId;
      this.fireBtn.setPointerCapture?.(e.pointerId);
      this.fireBtn.classList.add('is-pressed');
      this.emitInput();
    });
    const endFire = (e: PointerEvent): void => {
      if (e.pointerId !== this.firePointerId) return;
      this.firePointerId = null;
      this.fireBtn.classList.remove('is-pressed');
      this.emitInput();
    };
    this.fireBtn.addEventListener('pointerup', endFire);
    this.fireBtn.addEventListener('pointercancel', endFire);

    // 自动索敌开关
    this.autoAimBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      this.autoAim = !this.autoAim;
      this.autoAimBtn.classList.toggle('is-active', this.autoAim);
      eventBus.emit('autoaim:toggle', { enabled: this.autoAim });
      this.emitInput();
    });

    // 动态停靠 / 按住减速按钮
    this.dockBtn.addEventListener('pointerdown', (e) => {
      e.preventDefault();
      e.stopPropagation();
      if (!this.latestDockHint) return;
      if (this.latestDockHint.canDock) {
        eventBus.emit('dock:request', undefined);
      } else {
        this.brakePointerId = e.pointerId;
        this.dockBtn.setPointerCapture?.(e.pointerId);
        this.emitInput();
      }
    });
    const endBrake = (e: PointerEvent): void => {
      if (e.pointerId !== this.brakePointerId) return;
      this.brakePointerId = null;
      this.emitInput();
    };
    this.dockBtn.addEventListener('pointerup', endBrake);
    this.dockBtn.addEventListener('pointercancel', endBrake);

    // 快捷按钮
    this.root.querySelector('[data-action="starmap"]')?.addEventListener('click', () => eventBus.emit('starmap:toggle', undefined));
    this.root.querySelector('[data-action="zoomIn"]')?.addEventListener('click', () => eventBus.emit('camera:zoom', { delta: 0.18 }));
    this.root.querySelector('[data-action="zoomOut"]')?.addEventListener('click', () => eventBus.emit('camera:zoom', { delta: -0.18 }));
    this.wingmanBtn.addEventListener('click', () => {
      const idx = WINGMAN_ORDER_CYCLE.indexOf(this.wingmanOrder);
      const next = WINGMAN_ORDER_CYCLE[(idx + 1) % WINGMAN_ORDER_CYCLE.length];
      this.wingmanOrder = next;
      eventBus.emit('wingman:order', { order: next });
    });
    this.root.querySelector('[data-action="dismissPortrait"]')?.addEventListener('click', () => {
      this.portraitDismissed = true;
      this.syncPortraitHint();
    });

    this.unsubscribers.push(
      eventBus.on('input:mode-changed', ({ autoAim }) => {
        if (this.autoAim !== autoAim) {
          this.autoAim = autoAim;
          this.autoAimBtn.classList.toggle('is-active', autoAim);
        }
      }),
      eventBus.on('hud:update', (payload) => {
        this.latestDockHint = payload.dockHint;
        if (payload.dockHint) {
          this.dockBtn.style.display = 'inline-flex';
          this.dockBtn.textContent = payload.dockHint.canDock ? `停靠 ${payload.dockHint.stationName}` : '按住减速';
          this.dockBtn.classList.toggle('is-ready', payload.dockHint.canDock);
          this.dockBtn.classList.toggle('is-warn', payload.dockHint.speedTooHigh);
        } else {
          this.dockBtn.style.display = 'none';
          if (this.brakePointerId !== null) {
            this.brakePointerId = null;
            this.emitInput();
          }
        }

        this.wingmanCount = payload.wingmanCount ?? 0;
        if (payload.wingmanOrder) this.wingmanOrder = payload.wingmanOrder;
        this.wingmanBtn.style.display = this.wingmanCount > 0 ? 'inline-flex' : 'none';
        this.wingmanBtn.textContent = `僚机:${WINGMAN_ORDER_SHORT[this.wingmanOrder]}`;
      }),
      eventBus.on('dock:open', () => {
        this.modalOpen = true;
        this.resetTouchInputs();
        this.syncVisibility();
      }),
      eventBus.on('dock:close', () => {
        this.modalOpen = false;
        this.syncVisibility();
      }),
      eventBus.on('player:destroyed', () => {
        this.modalOpen = true;
        this.resetTouchInputs();
        this.syncVisibility();
      }),
      eventBus.on('session:started', () => {
        this.modalOpen = false;
        this.syncVisibility();
      }),
    );
  }

  private updateJoystick(localX: number, localY: number): void {
    const rawDx = localX - this.joyOriginX;
    const rawDy = localY - this.joyOriginY;
    const dist = Math.hypot(rawDx, rawDy);
    const clamped = Math.min(JOY_MAX_RADIUS, dist);
    const angle = Math.atan2(rawDy, rawDx);
    const kx = Math.cos(angle) * clamped;
    const ky = Math.sin(angle) * clamped;

    this.joyKnob.style.transform = `translate(calc(-50% + ${kx.toFixed(1)}px), calc(-50% + ${ky.toFixed(1)}px))`;
    const norm = clamped / JOY_MAX_RADIUS;
    if (norm <= JOY_DEADZONE) {
      this.joyDx = 0;
      this.joyDy = 0;
      this.joyMagnitude = 0;
    } else {
      this.joyDx = dist > 1e-4 ? rawDx / dist : 0;
      this.joyDy = dist > 1e-4 ? rawDy / dist : 0;
      this.joyMagnitude = Math.min(1, (norm - JOY_DEADZONE) / (1 - JOY_DEADZONE));
    }
    this.emitInput();
  }

  private readonly onFirstTouch = (): void => {
    if (!this.touchActive) this.setTouchMode(true);
  };

  private readonly onPhysicalKey = (e: KeyboardEvent): void => {
    if (['KeyW', 'KeyA', 'KeyS', 'KeyD', 'ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight'].includes(e.code)) {
      if (this.touchActive && !this.isCoarsePointer()) this.setTouchMode(false);
    }
  };

  private readonly onGlobalPointerMove = (e: PointerEvent): void => {
    if (e.pointerType === 'mouse' && this.touchActive && !this.isCoarsePointer()) {
      this.setTouchMode(false);
    }
  };

  private readonly onViewportResize = (): void => {
    if (this.isCoarsePointer() && !this.touchActive) this.setTouchMode(true);
    this.syncPortraitHint();
  };

  destroy(): void {
    window.removeEventListener('touchstart', this.onFirstTouch);
    window.removeEventListener('keydown', this.onPhysicalKey);
    window.removeEventListener('pointermove', this.onGlobalPointerMove);
    window.removeEventListener('resize', this.onViewportResize);
    window.removeEventListener('orientationchange', this.onViewportResize);
    for (const unsub of this.unsubscribers) unsub();
    this.unsubscribers.length = 0;
    document.body.classList.remove('is-touch-mode');
    this.root.remove();
  }
}
