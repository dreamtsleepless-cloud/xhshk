import { eventBus } from '../core/eventBus';

const ONBOARDING_STORAGE_KEY = 'xhshk_onboarding_v1';

interface OnboardingState {
  dismissed: boolean;
  collapsed: boolean;
  steps: [boolean, boolean, boolean, boolean];
}

const STEP_LABELS: readonly [string, string, string, string] = [
  '1. 击毁 1 艘海盗并靠近吸取残骸',
  '2. 按 F 停靠空间站，在工坊装上 1 个模块',
  '3. 按 M 看星图，接 1 个悬赏或雇 1 架僚机',
  '4. 查看【星域霸业】选择你的星际道路',
];

export class OnboardingGuide {
  private readonly root: HTMLElement;
  private readonly listEl: HTMLDivElement;
  private readonly collapseBtn: HTMLButtonElement;
  private readonly unsubscribers: Array<() => void> = [];
  private state: OnboardingState;
  private sawPirateKill = false;
  private sawSalvage = false;
  private sawStarMap = false;
  private sawContractOrWingman = false;
  private hideTimer?: number;

  constructor(mountEl: HTMLElement) {
    this.state = this.loadState();

    this.root = document.createElement('section');
    this.root.className = 'onboarding-card';
    this.root.setAttribute('aria-label', '新航线指引');
    this.root.innerHTML = `
      <div class="onboarding-head">
        <span class="onboarding-title">航行指引 (4步上手)</span>
        <div class="onboarding-actions">
          <button type="button" class="onboarding-icon-btn" data-action="collapse" title="折叠/展开">▾</button>
          <button type="button" class="onboarding-icon-btn" data-action="dismiss" title="关闭引导">✕</button>
        </div>
      </div>
      <div class="onboarding-list" data-field="list"></div>
    `;
    mountEl.appendChild(this.root);

    this.listEl = this.root.querySelector('[data-field="list"]')!;
    this.collapseBtn = this.root.querySelector('[data-action="collapse"]')!;

    this.collapseBtn.addEventListener('click', () => {
      this.state.collapsed = !this.state.collapsed;
      this.saveState();
      this.render();
    });
    this.root.querySelector('[data-action="dismiss"]')?.addEventListener('click', () => {
      this.state.dismissed = true;
      this.saveState();
      this.render();
    });

    this.unsubscribers.push(
      eventBus.on('session:started', ({ isNewSave, bossDefeated }) => {
        if (!isNewSave && !this.state.dismissed && this.state.steps.every((s) => !s)) {
          this.state.dismissed = true;
          this.saveState();
        }
        if (bossDefeated) this.markStep(3);
        this.render();
      }),
      eventBus.on('game:reset-save', () => {
        if (this.hideTimer) window.clearTimeout(this.hideTimer);
        this.sawPirateKill = false;
        this.sawSalvage = false;
        this.sawStarMap = false;
        this.sawContractOrWingman = false;
        this.state = { dismissed: false, collapsed: false, steps: [false, false, false, false] };
        this.saveState();
        this.render();
      }),
      eventBus.on('pirate:destroyed', ({ isBoss }) => {
        this.sawPirateKill = true;
        if (this.sawSalvage) this.markStep(0);
        if (isBoss) this.markStep(3);
      }),
      eventBus.on('salvage:collected', () => {
        this.sawSalvage = true;
        if (this.sawPirateKill) this.markStep(0);
      }),
      eventBus.on('workshop:installed', () => this.markStep(1)),
      eventBus.on('starmap:toggle', () => {
        this.sawStarMap = true;
        if (this.sawContractOrWingman) this.markStep(2);
      }),
      eventBus.on('mission:accepted', () => {
        this.sawContractOrWingman = true;
        if (this.sawStarMap) this.markStep(2);
      }),
      eventBus.on('wingman:hired', () => {
        this.sawContractOrWingman = true;
        if (this.sawStarMap) this.markStep(2);
      }),
      eventBus.on('ambitions:viewed', () => this.markStep(3)),
      eventBus.on('ambition:achieved', () => this.markStep(3)),
      eventBus.on('boss:defeated', () => this.markStep(3)),
    );

    this.render();
  }

  private markStep(idx: 0 | 1 | 2 | 3): void {
    if (this.state.dismissed || this.state.steps[idx]) return;
    this.state.steps[idx] = true;
    this.saveState();
    this.render();

    if (this.state.steps.every(Boolean)) {
      if (this.hideTimer) window.clearTimeout(this.hideTimer);
      this.hideTimer = window.setTimeout(() => {
        this.state.dismissed = true;
        this.saveState();
        this.render();
      }, 2200);
    }
  }

  private loadState(): OnboardingState {
    try {
      const raw = window.localStorage.getItem(ONBOARDING_STORAGE_KEY);
      if (raw) {
        const parsed = JSON.parse(raw) as Partial<OnboardingState>;
        if (typeof parsed.dismissed === 'boolean' && Array.isArray(parsed.steps) && parsed.steps.length === 4) {
          return {
            dismissed: parsed.dismissed,
            collapsed: Boolean(parsed.collapsed),
            steps: [Boolean(parsed.steps[0]), Boolean(parsed.steps[1]), Boolean(parsed.steps[2]), Boolean(parsed.steps[3])],
          };
        }
      }
    } catch {
      // ignore storage errors
    }
    return { dismissed: false, collapsed: false, steps: [false, false, false, false] };
  }

  private saveState(): void {
    try {
      window.localStorage.setItem(ONBOARDING_STORAGE_KEY, JSON.stringify(this.state));
    } catch {
      // ignore storage errors
    }
  }

  private render(): void {
    this.root.style.display = this.state.dismissed ? 'none' : 'block';
    if (this.state.dismissed) return;

    this.collapseBtn.textContent = this.state.collapsed ? '▸' : '▾';
    this.listEl.style.display = this.state.collapsed ? 'none' : 'flex';
    this.listEl.innerHTML = STEP_LABELS.map((label, idx) => {
      const done = this.state.steps[idx];
      return `<div class="onboarding-step ${done ? 'is-done' : ''}"><span>${done ? '☑' : '☐'}</span><span>${label}</span></div>`;
    }).join('');
  }

  getElement(): HTMLElement {
    return this.root;
  }

  destroy(): void {
    if (this.hideTimer) window.clearTimeout(this.hideTimer);
    for (const unsub of this.unsubscribers) unsub();
    this.unsubscribers.length = 0;
    this.root.remove();
  }
}
