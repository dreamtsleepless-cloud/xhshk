import { eventBus } from '../core/eventBus';
import { getSaveSummary } from '../core/storage';
import type {
  DockHint,
  HudTelemetryPayload,
  PlayerDestroyedPayload,
  StationBeacon,
  ToastPayload,
  WorldNewsEvent,
} from '../core/types';
import {
  type Quality25D,
  cycle25DQuality,
  load25DQuality,
  save25DQuality,
} from '../game/visuals/Depth25D';

const QUALITY_LABEL: Record<Quality25D, string> = {
  high: '2.5D:高',
  lite: '2.5D:轻',
  off: '2.5D:关',
};

const CONTROLS_BY_MODE: Record<'keyboard' | 'gamepad' | 'touch' | 'mouse', string> = {
  keyboard: '纯键盘: W/S 推力 · A/D 转向 · J 开火 · Tab 切锁 · Q 自动索敌 · Space 刹车 · E 磁吸 · F 停靠 · M 星图',
  gamepad: '手柄: 左摇杆 飞行 · 右摇杆 瞄准 · RT 开火 · LT 刹车 · X 自动索敌 · RB 切锁 · LB 僚机 · A 停靠 · Y 星图',
  touch: '触屏: 左摇杆 飞行 · 右开火/自动索敌 · 轻点敌舰锁敌 · 双指捏合缩放',
  mouse: '键鼠: W/S 推进 · 鼠标 瞄准 · 左键 开火 · Tab/Q 锁敌 · E 磁吸 · F 停靠 · M 星图 · Space 刹车 · 滚轮 缩放',
};

interface StationIndicatorRefs {
  root: HTMLDivElement;
  arrow: HTMLSpanElement;
  label: HTMLSpanElement;
}

const EDGE_INSET = 46;

export class HudOverlay {
  private readonly root: HTMLDivElement;
  private readonly creditsEl: HTMLSpanElement;
  private readonly badgeEl: HTMLSpanElement;
  private readonly coreHpEl: HTMLSpanElement;
  private readonly coreBarEl: HTMLDivElement;
  private readonly shieldRowEl: HTMLDivElement;
  private readonly shieldEl: HTMLSpanElement;
  private readonly shieldTrackEl: HTMLDivElement;
  private readonly shieldBarEl: HTMLDivElement;
  private readonly heatRowEl: HTMLDivElement;
  private readonly heatEl: HTMLSpanElement;
  private readonly heatTrackEl: HTMLDivElement;
  private readonly heatBarEl: HTMLDivElement;
  private readonly powerEl: HTMLSpanElement;
  private readonly massThrustEl: HTMLSpanElement;
  private readonly cargoEl: HTMLSpanElement;
  private readonly cargoBarEl: HTMLDivElement;
  private readonly warehouseEl: HTMLSpanElement;
  private readonly piratesEl: HTMLSpanElement;
  private readonly speedZoomEl: HTMLSpanElement;
  private readonly airspaceEl: HTMLSpanElement;
  private readonly indicatorLayer: HTMLDivElement;
  private readonly toastStack: HTMLDivElement;
  private readonly newsBanner: HTMLDivElement;
  private readonly dockPrompt: HTMLDivElement;
  private readonly crashOverlay: HTMLDivElement;
  private readonly crashSummaryEl: HTMLParagraphElement;
  private readonly crashEscapeInfoEl: HTMLParagraphElement;
  private readonly crashSaveInfoEl: HTMLParagraphElement;
  private readonly escapeBtn: HTMLButtonElement;
  private readonly loadSaveBtn: HTMLButtonElement;
  private readonly newGamePromptBtn: HTMLButtonElement;
  private readonly restartBtn: HTMLButtonElement;
  private readonly confirmBoxEl: HTMLDivElement;
  private readonly confirmNewGameBtn: HTMLButtonElement;
  private readonly cancelNewGameBtn: HTMLButtonElement;
  private readonly saveMgrBtn: HTMLButtonElement;
  private readonly ambitionsBtn: HTMLButtonElement;
  private readonly mapBtn: HTMLButtonElement;
  private readonly capturePromptEl: HTMLButtonElement;
  private readonly autoAimBtn: HTMLButtonElement;
  private readonly qualityBtn: HTMLButtonElement;
  private readonly controlsBarEl: HTMLDivElement;
  private readonly indicators = new Map<string, StationIndicatorRefs>();
  private readonly unsubscribers: Array<() => void> = [];
  private quality25D: Quality25D = load25DQuality();
  private newsTimer?: number;
  private captureTargetId: string | null = null;

  constructor(mountEl: HTMLElement) {
    this.root = document.createElement('div');
    this.root.className = 'hud-layer';
    this.root.innerHTML = `
      <section class="hud-card" aria-label="飞船状态面板">
        <div class="hud-header">
          <span class="hud-title">星海拾荒客</span>
          <div class="hud-header-actions">
            <span class="hud-badge" data-field="hullBadge">T1</span>
            <button type="button" class="hud-map-btn" data-action="toggleMap">星图(M)</button>
            <button type="button" class="hud-ambition-btn" data-action="toggleAmbitions">霸业</button>
            <button type="button" class="hud-save-btn" data-action="openSaveMgr">存档</button>
          </div>
        </div>
        <div class="hud-grid">
          <div class="hud-row">
            <span class="hud-label">核心耐久</span>
            <span class="hud-value" data-field="coreHp">100 / 100</span>
          </div>
          <div class="hud-bar-track"><div class="hud-core-fill" data-field="coreBar"></div></div>
          <div class="hud-row" data-field="shieldRow" style="display:none">
            <span class="hud-label">能量护盾</span>
            <span class="hud-value is-shield" data-field="shield">0 / 0</span>
          </div>
          <div class="hud-bar-track" data-field="shieldTrack" style="display:none"><div class="hud-shield-fill" data-field="shieldBar"></div></div>
          <div class="hud-row" data-field="heatRow" style="display:none">
            <span class="hud-label">武器热量</span>
            <span class="hud-value" data-field="heat">0 / 100</span>
          </div>
          <div class="hud-bar-track" data-field="heatTrack" style="display:none"><div class="hud-heat-fill" data-field="heatBar"></div></div>
          <div class="hud-row">
            <span class="hud-label">金币</span>
            <span class="hud-value hud-credits" data-field="credits">0 CR</span>
          </div>
          <div class="hud-row">
            <span class="hud-label">电力平衡</span>
            <span class="hud-value" data-field="power">+0</span>
          </div>
          <div class="hud-row">
            <span class="hud-label">质量 / 推力</span>
            <span class="hud-value" data-field="massThrust">0t / 0kN</span>
          </div>
          <div class="hud-row">
            <span class="hud-label">货舱占用</span>
            <span class="hud-value" data-field="cargo">0 / 0</span>
          </div>
          <div class="hud-bar-track"><div class="hud-cargo-fill" data-field="cargoBar"></div></div>
          <div class="hud-row">
            <span class="hud-label">模块仓库 / 附近海盗</span>
            <span class="hud-value"><span data-field="warehouse">0</span> / <span data-field="pirates">0</span></span>
          </div>
        </div>
        <div class="hud-footer"><span data-field="speedZoom">航速 0 · 1.00x</span><span class="hud-airspace is-free" data-field="airspace">自由空域</span></div>
        <div class="hud-quick-toggles">
          <button type="button" class="hud-toggle-pill" data-action="toggleAutoAim">索敌:关</button>
          <button type="button" class="hud-toggle-pill is-active" data-action="cycleQuality">${QUALITY_LABEL[this.quality25D]}</button>
        </div>
      </section>
      <div class="news-banner" data-layer="newsBanner"></div>
      <div class="toast-stack" data-layer="toasts"></div>
      <div class="dock-prompt" data-layer="dockPrompt"></div>
      <button type="button" class="capture-prompt" data-layer="capturePrompt" style="display:none"></button>
      <div class="hud-controls" data-field="controlsBar">
        纯键盘: W/S 推力 · A/D 转向 · J 开火 · Tab 切锁 · Q 自动索敌 · Space 刹车 · E 磁吸 · F 停靠 · M 星图
      </div>
      <div class="station-indicators" data-layer="indicators"></div>
      <div class="crash-modal" data-layer="crashModal" role="dialog" aria-modal="true">
        <div class="crash-card">
          <h2 class="crash-title">飞船坠毁</h2>
          <p class="crash-summary" data-field="crashSummary"></p>
          <p class="crash-escape-info" data-field="crashEscapeInfo" style="display:none"></p>
          <p class="crash-save-info" data-field="crashSaveInfo"></p>
          <div class="crash-actions">
            <button type="button" class="crash-escape-btn" data-action="emergencyEscape" style="display:none">启动紧急逃生舱</button>
            <button type="button" class="crash-load-btn" data-action="loadSave">读取上次存档</button>
            <button type="button" class="crash-new-btn" data-action="newGamePrompt">开启全新存档</button>
            <button type="button" class="crash-restart-btn" data-action="restart">重新开始</button>
          </div>
          <div class="crash-confirm" data-field="confirmBox">
            <span>确认清空旧存档并从初始飞船重新开局？</span>
            <div class="crash-confirm-btns">
              <button type="button" class="crash-confirm-yes" data-action="confirmNewGame">确认开启新档</button>
              <button type="button" class="crash-confirm-no" data-action="cancelNewGame">取消</button>
            </div>
          </div>
        </div>
      </div>
    `;

    mountEl.appendChild(this.root);

    this.creditsEl = this.root.querySelector('[data-field="credits"]')!;
    this.badgeEl = this.root.querySelector('[data-field="hullBadge"]')!;
    this.coreHpEl = this.root.querySelector('[data-field="coreHp"]')!;
    this.coreBarEl = this.root.querySelector('[data-field="coreBar"]')!;
    this.shieldRowEl = this.root.querySelector('[data-field="shieldRow"]')!;
    this.shieldEl = this.root.querySelector('[data-field="shield"]')!;
    this.shieldTrackEl = this.root.querySelector('[data-field="shieldTrack"]')!;
    this.shieldBarEl = this.root.querySelector('[data-field="shieldBar"]')!;
    this.heatRowEl = this.root.querySelector('[data-field="heatRow"]')!;
    this.heatEl = this.root.querySelector('[data-field="heat"]')!;
    this.heatTrackEl = this.root.querySelector('[data-field="heatTrack"]')!;
    this.heatBarEl = this.root.querySelector('[data-field="heatBar"]')!;
    this.powerEl = this.root.querySelector('[data-field="power"]')!;
    this.massThrustEl = this.root.querySelector('[data-field="massThrust"]')!;
    this.cargoEl = this.root.querySelector('[data-field="cargo"]')!;
    this.cargoBarEl = this.root.querySelector('[data-field="cargoBar"]')!;
    this.warehouseEl = this.root.querySelector('[data-field="warehouse"]')!;
    this.piratesEl = this.root.querySelector('[data-field="pirates"]')!;
    this.speedZoomEl = this.root.querySelector('[data-field="speedZoom"]')!;
    this.airspaceEl = this.root.querySelector('[data-field="airspace"]')!;
    this.indicatorLayer = this.root.querySelector('[data-layer="indicators"]')!;
    this.toastStack = this.root.querySelector('[data-layer="toasts"]')!;
    this.newsBanner = this.root.querySelector('[data-layer="newsBanner"]')!;
    this.dockPrompt = this.root.querySelector('[data-layer="dockPrompt"]')!;
    this.crashOverlay = this.root.querySelector('[data-layer="crashModal"]')!;
    this.crashSummaryEl = this.root.querySelector('[data-field="crashSummary"]')!;
    this.crashEscapeInfoEl = this.root.querySelector('[data-field="crashEscapeInfo"]')!;
    this.crashSaveInfoEl = this.root.querySelector('[data-field="crashSaveInfo"]')!;
    this.escapeBtn = this.root.querySelector('[data-action="emergencyEscape"]')!;
    this.loadSaveBtn = this.root.querySelector('[data-action="loadSave"]')!;
    this.newGamePromptBtn = this.root.querySelector('[data-action="newGamePrompt"]')!;
    this.restartBtn = this.root.querySelector('[data-action="restart"]')!;
    this.confirmBoxEl = this.root.querySelector('[data-field="confirmBox"]')!;
    this.confirmNewGameBtn = this.root.querySelector('[data-action="confirmNewGame"]')!;
    this.cancelNewGameBtn = this.root.querySelector('[data-action="cancelNewGame"]')!;
    this.saveMgrBtn = this.root.querySelector('[data-action="openSaveMgr"]')!;
    this.ambitionsBtn = this.root.querySelector('[data-action="toggleAmbitions"]')!;
    this.mapBtn = this.root.querySelector('[data-action="toggleMap"]')!;
    this.capturePromptEl = this.root.querySelector('[data-layer="capturePrompt"]')!;
    this.autoAimBtn = this.root.querySelector('[data-action="toggleAutoAim"]')!;
    this.qualityBtn = this.root.querySelector('[data-action="cycleQuality"]')!;
    this.controlsBarEl = this.root.querySelector('[data-field="controlsBar"]')!;

    const stopBleed = (e: Event): void => e.stopPropagation();
    this.root.querySelector('.hud-card')?.addEventListener('pointerdown', stopBleed);
    this.root.querySelector('.hud-card')?.addEventListener('touchstart', stopBleed, { passive: true });
    this.capturePromptEl.addEventListener('pointerdown', stopBleed);

    this.autoAimBtn.addEventListener('click', () => {
      eventBus.emit('autoaim:toggle', {});
    });
    this.qualityBtn.addEventListener('click', () => {
      this.quality25D = cycle25DQuality(this.quality25D);
      save25DQuality(this.quality25D);
      this.qualityBtn.textContent = QUALITY_LABEL[this.quality25D];
      this.qualityBtn.classList.toggle('is-active', this.quality25D !== 'off');
      eventBus.emit('graphics:quality-changed', { quality: this.quality25D });
      this.pushToast({ message: `画面立体效果已切换：${QUALITY_LABEL[this.quality25D]}`, level: 'info' });
    });
    this.qualityBtn.textContent = QUALITY_LABEL[this.quality25D];
    this.qualityBtn.classList.toggle('is-active', this.quality25D !== 'off');

    this.escapeBtn.addEventListener('click', this.handleEmergencyEscape);
    this.loadSaveBtn.addEventListener('click', this.handleLoadSave);
    this.newGamePromptBtn.addEventListener('click', this.handlePromptNewGame);
    this.confirmNewGameBtn.addEventListener('click', this.handleResetSave);
    this.cancelNewGameBtn.addEventListener('click', () => this.confirmBoxEl.classList.remove('is-open'));
    this.restartBtn.addEventListener('click', this.handleRestart);
    this.saveMgrBtn.addEventListener('click', this.handleOpenSaveMgr);
    this.ambitionsBtn.addEventListener('click', this.handleToggleAmbitions);
    this.mapBtn.addEventListener('click', this.handleToggleMap);
    this.capturePromptEl.addEventListener('click', this.handleConfirmCapture);

    this.unsubscribers.push(
      eventBus.on('hud:update', (payload) => this.render(payload)),
      eventBus.on('ui:toast', (toast) => this.pushToast(toast)),
      eventBus.on('trade:completed', ({ side, totalPrice }) => {
        this.pushToast({
          message: side === 'sell' ? `+${totalPrice} Cr` : `-${totalPrice} Cr`,
          level: side === 'sell' ? 'success' : 'info',
        });
      }),
      eventBus.on('world:news', (news) => this.showWorldNews(news)),
      eventBus.on('player:destroyed', (summary) => this.showCrashModal(summary)),
      eventBus.on('station:capture-prompt', (payload) => this.renderCapturePrompt(payload)),
      eventBus.on('input:mode-changed', ({ mode, autoAim }) => {
        this.autoAimBtn.textContent = autoAim ? '索敌:开' : '索敌:关';
        this.autoAimBtn.classList.toggle('is-active', autoAim);
        this.controlsBarEl.textContent = CONTROLS_BY_MODE[mode];
      }),
    );
  }

  private readonly handleToggleMap = (): void => {
    eventBus.emit('starmap:toggle', undefined);
  };

  private readonly handleToggleAmbitions = (): void => {
    eventBus.emit('ambitions:toggle', undefined);
  };

  private readonly handleOpenSaveMgr = (): void => {
    eventBus.emit('save-manager:open', undefined);
  };

  private readonly handleConfirmCapture = (): void => {
    if (!this.captureTargetId) return;
    eventBus.emit('station:capture-confirm', { stationId: this.captureTargetId });
  };

  private renderCapturePrompt(payload: { stationId: string; stationName: string } | null): void {
    this.captureTargetId = payload?.stationId ?? null;
    if (!payload) {
      this.capturePromptEl.style.display = 'none';
      return;
    }
    this.capturePromptEl.textContent = `⚡ 驻防已清空 · 点击占领【${payload.stationName}】归入我方派系`;
    this.capturePromptEl.style.display = 'block';
  }

  private readonly handleEmergencyEscape = (): void => {
    this.crashOverlay.classList.remove('is-visible');
    this.confirmBoxEl.classList.remove('is-open');
    this.toastStack.innerHTML = '';
    eventBus.emit('game:emergency-escape', undefined);
  };

  private readonly handleLoadSave = (): void => {
    this.crashOverlay.classList.remove('is-visible');
    this.confirmBoxEl.classList.remove('is-open');
    this.toastStack.innerHTML = '';
    eventBus.emit('game:load-save', undefined);
  };

  private readonly handlePromptNewGame = (): void => {
    this.confirmBoxEl.classList.toggle('is-open');
  };

  private readonly handleRestart = (): void => {
    this.crashOverlay.classList.remove('is-visible');
    this.confirmBoxEl.classList.remove('is-open');
    this.toastStack.innerHTML = '';
    eventBus.emit('game:restart', undefined);
  };

  private readonly handleResetSave = (): void => {
    this.crashOverlay.classList.remove('is-visible');
    this.confirmBoxEl.classList.remove('is-open');
    this.toastStack.innerHTML = '';
    eventBus.emit('game:reset-save', undefined);
    this.pushToast({ message: '存档已重置，重新启航', level: 'info' });
  };

  private render(data: HudTelemetryPayload): void {
    const { stats } = data;
    this.badgeEl.textContent = `T${data.hullTier ?? 1}`;
    this.creditsEl.textContent = `${data.credits} CR`;

    this.coreHpEl.textContent = `${data.coreHp} / ${data.coreMaxHp}`;
    const hpPct =
      data.coreMaxHp > 0 ? Math.max(0, Math.min(100, Math.round((data.coreHp / data.coreMaxHp) * 100))) : 0;
    this.coreBarEl.style.width = `${hpPct}%`;
    this.coreHpEl.className = `hud-value ${hpPct <= 35 ? 'is-danger' : 'is-ok'}`;

    const maxShield = data.maxShield ?? 0;
    if (maxShield > 0) {
      const shieldCur = Math.max(0, Math.round(data.shield ?? 0));
      const shieldPct = Math.min(100, Math.round((shieldCur / maxShield) * 100));
      this.shieldRowEl.style.display = 'flex';
      this.shieldTrackEl.style.display = 'block';
      this.shieldEl.textContent = `${shieldCur} / ${maxShield}`;
      this.shieldBarEl.style.width = `${shieldPct}%`;
    } else {
      this.shieldRowEl.style.display = 'none';
      this.shieldTrackEl.style.display = 'none';
    }

    const heatCur = Math.max(0, Math.round(data.heat ?? 0));
    const heatMax = Math.max(60, Math.round(data.maxHeat ?? 100));
    if (heatCur > 0 || data.overheated) {
      const heatPct = Math.min(100, Math.round((heatCur / heatMax) * 100));
      this.heatRowEl.style.display = 'flex';
      this.heatTrackEl.style.display = 'block';
      this.heatEl.textContent = data.overheated ? `过热散热 (${heatPct}%)` : `${heatCur} / ${heatMax}`;
      this.heatEl.className = `hud-value ${data.overheated || heatPct >= 75 ? 'is-danger' : 'is-heat'}`;
      this.heatBarEl.style.width = `${heatPct}%`;
      this.heatBarEl.classList.toggle('is-overheated', Boolean(data.overheated));
    } else {
      this.heatRowEl.style.display = 'none';
      this.heatTrackEl.style.display = 'none';
    }

    const powerSign = stats.powerBalance > 0 ? '+' : '';
    this.powerEl.textContent =
      stats.powerBalance < 0 ? `${stats.powerBalance} (效率50%)` : `${powerSign}${stats.powerBalance}`;
    this.powerEl.className = `hud-value ${stats.powerBalance < 0 ? 'is-danger' : 'is-ok'}`;

    const twr = stats.totalMass > 0 ? (stats.totalThrust / stats.totalMass).toFixed(1) : '0.0';
    this.massThrustEl.textContent = `${stats.totalMass}t / ${stats.totalThrust}kN (${twr})`;

    this.cargoEl.textContent = `${data.usedCargo} / ${stats.cargoCapacity}`;
    const cargoPct =
      stats.cargoCapacity > 0 ? Math.min(100, Math.round((data.usedCargo / stats.cargoCapacity) * 100)) : 0;
    this.cargoBarEl.style.width = `${cargoPct}%`;

    this.warehouseEl.textContent = String(data.warehouseCount);
    this.piratesEl.textContent = String(data.activePirates);
    const droneSuffix = (data.maxDrones ?? 0) > 0 ? ` · 无人机 ${data.activeDrones ?? 0}/${data.maxDrones}` : '';
    this.speedZoomEl.textContent = `航速 ${Math.round(data.speed)} · ${data.zoom.toFixed(2)}x · 商队 ${data.activeConvoys ?? 0}${droneSuffix}`;
    if (data.airspace) {
      this.airspaceEl.textContent = data.airspace.stationName ? `${data.airspace.label} · ${data.airspace.stationName}` : data.airspace.label;
      this.airspaceEl.className = `hud-airspace is-${data.airspace.kind}`;
    }

    this.renderDockPrompt(data.dockHint);
    this.renderStationIndicators(data);
  }

  private renderDockPrompt(hint: DockHint | null): void {
    if (!hint) {
      this.dockPrompt.classList.remove('is-visible', 'is-warn');
      return;
    }
    this.dockPrompt.classList.add('is-visible');
    this.dockPrompt.classList.toggle('is-warn', hint.speedTooHigh || !hint.canDock);
    this.dockPrompt.textContent = hint.canDock
      ? `按 F 键停靠空间站 · ${hint.stationName}`
      : hint.speedTooHigh
        ? `接近 ${hint.stationName} · 请按 Space 减速后再按 F 停靠`
        : `交战警戒中 · 禁止停靠 ${hint.stationName}（需先停战议和）`;
  }

  private showWorldNews(news: WorldNewsEvent): void {
    if (this.newsTimer) window.clearTimeout(this.newsTimer);
    this.newsBanner.textContent = `[星域快讯] ${news.headline}`;
    this.newsBanner.className = `news-banner is-visible is-${news.direction}`;
    this.newsTimer = window.setTimeout(() => {
      this.newsBanner.classList.remove('is-visible');
    }, 7000);
  }

  private pushToast(toast: ToastPayload): void {
    const el = document.createElement('div');
    el.className = `toast-item is-${toast.level ?? 'info'}`;
    el.textContent = toast.message;
    this.toastStack.appendChild(el);
    while (this.toastStack.children.length > 4) this.toastStack.firstElementChild?.remove();
    window.setTimeout(() => {
      el.classList.add('is-fading');
      window.setTimeout(() => el.remove(), 220);
    }, 2200);
  }

  private showCrashModal(summary: PlayerDestroyedPayload): void {
    this.crashSummaryEl.textContent = `击毁海盗 ${summary.destroyedPirates} 艘 · 回收模块 ${summary.collectedModules} 个 · 结余 ${summary.credits} CR`;
    this.confirmBoxEl.classList.remove('is-open');
    if (summary.escapePod) {
      const ep = summary.escapePod;
      const feeText = ep.isPartialFee
        ? `按余额 25% 扣除 ${ep.fee} CR（原价 ${ep.nominalFee} CR）`
        : `扣除救援费 ${ep.fee} CR`;
      this.crashEscapeInfoEl.textContent = `紧急逃生舱：${feeText} · 丢弃货舱未入库货物 ${ep.cargoUnitsLost} 单位 · 保留现金/模块仓库/任务/密钥 · 送回【${ep.destinationName}】`;
      this.crashEscapeInfoEl.style.display = 'block';
      this.escapeBtn.style.display = 'inline-flex';
      this.escapeBtn.textContent = `启动紧急逃生舱 (-${ep.fee} CR)`;
    } else {
      this.crashEscapeInfoEl.style.display = 'none';
      this.escapeBtn.style.display = 'none';
    }
    const save = getSaveSummary();
    if (save.exists) {
      const timeStr = save.savedAt
        ? new Date(save.savedAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' })
        : '未知时间';
      this.crashSaveInfoEl.textContent = `上次存档：${save.stationName ?? '空间站停靠点'} · ${timeStr} · ${save.credits ?? 0} CR`;
      this.crashSaveInfoEl.style.display = 'block';
      this.loadSaveBtn.style.display = 'inline-flex';
      this.newGamePromptBtn.style.display = 'inline-flex';
      this.restartBtn.style.display = 'none';
    } else {
      this.crashSaveInfoEl.style.display = 'none';
      this.loadSaveBtn.style.display = 'none';
      this.newGamePromptBtn.style.display = 'none';
      this.restartBtn.style.display = 'inline-flex';
    }
    this.crashOverlay.classList.add('is-visible');
  }

  private renderStationIndicators(data: HudTelemetryPayload): void {
    const vw = data.viewportWidth;
    const vh = data.viewportHeight;
    if (vw <= EDGE_INSET * 2 || vh <= EDGE_INSET * 2) return;

    const halfW = vw * 0.5;
    const halfH = vh * 0.5;
    const maxOffsetX = halfW - EDGE_INSET;
    const maxOffsetY = halfH - EDGE_INSET;

    const offscreen: Array<{ station: StationBeacon; screenX: number; screenY: number; distance: number }> = [];
    for (const station of data.stations) {
      const refs = this.ensureIndicator(station);
      const screenX = halfW + (station.x - data.cameraCenterX) * data.zoom;
      const screenY = halfH + (station.y - data.cameraCenterY) * data.zoom;
      const distance = Math.round(Math.hypot(station.x - data.shipX, station.y - data.shipY));

      if (
        screenX >= EDGE_INSET &&
        screenX <= vw - EDGE_INSET &&
        screenY >= EDGE_INSET &&
        screenY <= vh - EDGE_INSET
      ) {
        refs.root.style.display = 'none';
        continue;
      }
      offscreen.push({ station, screenX, screenY, distance });
    }

    offscreen.sort((a, b) => a.distance - b.distance);
    offscreen.forEach(({ station, screenX, screenY, distance }, idx) => {
      const refs = this.ensureIndicator(station);
      if (idx >= 4) {
        refs.root.style.display = 'none';
        return;
      }

      const dx = screenX - halfW;
      const dy = screenY - halfH;
      const angle = Math.atan2(dy, dx);
      const cos = Math.cos(angle);
      const sin = Math.sin(angle);
      const edgeDist = Math.min(
        Math.abs(cos) > 1e-5 ? maxOffsetX / Math.abs(cos) : Number.POSITIVE_INFINITY,
        Math.abs(sin) > 1e-5 ? maxOffsetY / Math.abs(sin) : Number.POSITIVE_INFINITY,
      );

      refs.root.style.display = 'flex';
      refs.root.style.transform = `translate3d(${(halfW + cos * edgeDist).toFixed(1)}px, ${(halfH + sin * edgeDist).toFixed(1)}px, 0) translate(-50%, -50%)`;
      refs.arrow.style.transform = `rotate(${((angle * 180) / Math.PI + 90).toFixed(1)}deg)`;
      refs.label.textContent = `${station.name} · ${distance}m`;
    });
  }

  private ensureIndicator(station: StationBeacon): StationIndicatorRefs {
    const existing = this.indicators.get(station.id);
    if (existing) return existing;

    const root = document.createElement('div');
    root.className = 'station-indicator';
    root.style.setProperty('--station-color', station.color);

    const arrow = document.createElement('span');
    arrow.className = 'station-arrow';
    arrow.textContent = '▲';

    const label = document.createElement('span');
    label.className = 'station-label';
    root.append(arrow, label);
    this.indicatorLayer.appendChild(root);

    const refs = { root, arrow, label };
    this.indicators.set(station.id, refs);
    return refs;
  }

  destroy(): void {
    if (this.newsTimer) window.clearTimeout(this.newsTimer);
    this.escapeBtn.removeEventListener('click', this.handleEmergencyEscape);
    this.loadSaveBtn.removeEventListener('click', this.handleLoadSave);
    this.newGamePromptBtn.removeEventListener('click', this.handlePromptNewGame);
    this.confirmNewGameBtn.removeEventListener('click', this.handleResetSave);
    this.restartBtn.removeEventListener('click', this.handleRestart);
    this.saveMgrBtn.removeEventListener('click', this.handleOpenSaveMgr);
    this.ambitionsBtn.removeEventListener('click', this.handleToggleAmbitions);
    this.mapBtn.removeEventListener('click', this.handleToggleMap);
    this.capturePromptEl.removeEventListener('click', this.handleConfirmCapture);
    for (const unsub of this.unsubscribers) unsub();
    this.unsubscribers.length = 0;
    this.root.remove();
    this.indicators.clear();
  }
}
