import { eventBus } from '../core/eventBus';
import type { AmbitionAchievedPayload, AmbitionSnapshot } from '../core/types';

function formatDuration(sec: number): string {
  const s = Math.max(0, Math.round(sec));
  const m = Math.floor(s / 60);
  const rem = s % 60;
  return m > 0 ? `${m}分${rem}秒` : `${rem}秒`;
}

export class AmbitionsModal {
  private readonly root: HTMLDivElement;
  private readonly summaryStripEl: HTMLDivElement;
  private readonly gridEl: HTMLDivElement;
  private readonly celebrateEl: HTMLDivElement;
  private readonly celebrateBodyEl: HTMLDivElement;
  private readonly unsubscribers: Array<() => void> = [];
  private latestSnapshot: AmbitionSnapshot | null = null;
  private isOpen = false;

  constructor(mountEl: HTMLElement) {
    this.root = document.createElement('div');
    this.root.className = 'ambitions-backdrop';
    this.root.innerHTML = `
      <div class="ambitions-dialog" role="dialog" aria-modal="true" aria-label="星域霸业终局路线">
        <header class="starmap-header">
          <div>
            <h2 class="starmap-title">星域霸业 · 四大自由终局路线</h2>
            <div style="font-size:11px;color:#94a3b8;margin-top:2px;">无任何强制主线限制，可自由切换、兼修并在达成后继续无尽沙盒</div>
          </div>
          <button type="button" class="starmap-close-btn" data-action="close">关闭</button>
        </header>
        <div class="ambitions-body">
          <div class="ambitions-summary" data-field="summary"></div>
          <div class="ambitions-grid" data-field="grid"></div>
        </div>
      </div>
      <div class="ambition-celebrate" data-field="celebrate" role="dialog" aria-modal="true">
        <div class="ambition-celebrate-card" data-field="celebrateBody"></div>
      </div>
    `;
    mountEl.appendChild(this.root);

    this.summaryStripEl = this.root.querySelector('[data-field="summary"]')!;
    this.gridEl = this.root.querySelector('[data-field="grid"]')!;
    this.celebrateEl = this.root.querySelector('[data-field="celebrate"]')!;
    this.celebrateBodyEl = this.root.querySelector('[data-field="celebrateBody"]')!;

    this.root.querySelector('[data-action="close"]')?.addEventListener('click', () => this.toggle(false));
    window.addEventListener('keydown', this.handleKeyDown);
    this.root.addEventListener('pointerdown', (e) => e.stopPropagation());

    this.unsubscribers.push(
      eventBus.on('ambitions:update', (snap) => {
        this.latestSnapshot = snap;
        if (this.isOpen) this.render();
      }),
      eventBus.on('ambitions:toggle', () => this.toggle()),
      eventBus.on('modal:close-active', () => {
        if (this.isOpen) this.toggle(false);
      }),
      eventBus.on('ambition:achieved', (payload) => this.showCelebration(payload)),
      eventBus.on('dock:open', () => this.toggle(false)),
      eventBus.on('game:load-save', () => this.hideAll()),
      eventBus.on('game:restart', () => this.hideAll()),
      eventBus.on('game:reset-save', () => this.hideAll()),
    );
  }

  private readonly handleKeyDown = (e: KeyboardEvent): void => {
    if (e.key === 'Escape' && this.isOpen) this.toggle(false);
  };

  private hideAll(): void {
    this.isOpen = false;
    this.root.classList.remove('is-open');
    this.celebrateEl.classList.remove('is-visible');
  }

  toggle(force?: boolean): void {
    this.isOpen = force !== undefined ? force : !this.isOpen;
    this.root.classList.toggle('is-open', this.isOpen);
    if (this.isOpen) {
      eventBus.emit('ambitions:viewed', undefined);
      this.render();
    }
  }

  private render(): void {
    const snap = this.latestSnapshot;
    if (!snap) {
      this.summaryStripEl.innerHTML = '<span>正在同步星域数据...</span>';
      this.gridEl.innerHTML = '';
      return;
    }

    this.summaryStripEl.innerHTML = `
      <span>总资产 <strong>${snap.netWorth} CR</strong></span>
      <span>我方据点 <strong>${snap.playerControlledStations} 座</strong></span>
      <span>贸易特许权 <strong>${snap.tradeCharters}/3</strong></span>
      <span>星门密钥 <strong>${snap.stargateKeys}/3</strong></span>
      <span>击毁敌舰 <strong>${snap.totalKills}</strong></span>
      <span>航行时长 <strong>${formatDuration(snap.playTimeSec)}</strong></span>
    `;

    this.gridEl.innerHTML = snap.routes
      .map((r) => {
        const pct = Math.max(0, Math.min(100, Math.round(r.progress * 100)));
        return `
          <article class="ambition-card ${r.achieved ? 'is-achieved' : ''}">
            <div class="ambition-card-head">
              <div>
                <strong>${r.title}</strong>
                <div class="ambition-sub">${r.subtitle}</div>
              </div>
              <span class="ambition-badge ${r.achieved ? 'is-done' : ''}">${r.achieved ? `★ ${r.epithet}` : `${pct}%`}</span>
            </div>
            <div class="ambition-bar-track"><div class="ambition-bar-fill" style="width:${pct}%"></div></div>
            <div class="ambition-metric">${r.summary}</div>
            <div class="ambition-hint">下一步：${r.nextHint}</div>
          </article>
        `;
      })
      .join('');
  }

  private showCelebration({ ambition, snapshot }: AmbitionAchievedPayload): void {
    this.latestSnapshot = snapshot;
    if (this.isOpen) this.render();
    this.celebrateBodyEl.innerHTML = `
      <div class="victory-crown">★ 星域霸业达成 · ${ambition.epithet} ★</div>
      <h2 class="victory-title">${ambition.title}</h2>
      <p class="victory-summary">${ambition.subtitle} — 星域史册已镌刻你的传奇！</p>
      <div class="ambition-record-grid">
        <div><span>航行时长</span><strong>${formatDuration(snapshot.playTimeSec)}</strong></div>
        <div><span>击毁敌舰</span><strong>${snapshot.totalKills} 艘</strong></div>
        <div><span>净资产</span><strong>${snapshot.netWorth} CR</strong></div>
        <div><span>我方据点</span><strong>${snapshot.playerControlledStations} 座</strong></div>
        <div><span>达成路线</span><strong>${snapshot.achievedIds.length} / 4</strong></div>
        <div><span>获封称号</span><strong>${ambition.epithet}</strong></div>
      </div>
      <div class="ambition-celebrate-actions">
        <button type="button" class="victory-btn" data-act="sandbox">继续无尽自由沙盒</button>
        <button type="button" class="crash-new-btn" data-act="newRun">开启新档挑战其他路线</button>
      </div>
    `;
    this.celebrateBodyEl.querySelector('[data-act="sandbox"]')?.addEventListener('click', () => {
      this.celebrateEl.classList.remove('is-visible');
    });
    this.celebrateBodyEl.querySelector('[data-act="newRun"]')?.addEventListener('click', () => {
      this.celebrateEl.classList.remove('is-visible');
      eventBus.emit('game:reset-save', undefined);
    });
    this.celebrateEl.classList.add('is-visible');
  }

  destroy(): void {
    window.removeEventListener('keydown', this.handleKeyDown);
    for (const unsub of this.unsubscribers) unsub();
    this.unsubscribers.length = 0;
    this.root.remove();
  }
}
