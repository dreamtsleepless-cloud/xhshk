import { eventBus } from '../core/eventBus';
import { MAX_ACTIVE_MISSIONS } from '../core/missions';
import type { BossDefeatedPayload, HudTelemetryPayload, MissionKind } from '../core/types';
import { FullscreenGuide } from './FullscreenGuide';
import { OnboardingGuide } from './OnboardingGuide';

const KIND_BADGE: Record<MissionKind, string> = {
  bounty_hunt: '通缉',
  urgent_delivery: '加急',
  warzone_clear: '清剿',
};

export class MissionTrackerOverlay {
  private readonly root: HTMLDivElement;
  private readonly audioBtn: HTMLButtonElement;
  private readonly fullscreenGuide: FullscreenGuide;
  private readonly onboarding: OnboardingGuide;
  private readonly trackerBody: HTMLDivElement;
  private readonly trackerCount: HTMLSpanElement;
  private readonly bossPill: HTMLSpanElement;
  private readonly bossBar: HTMLDivElement;
  private readonly bossTitle: HTMLSpanElement;
  private readonly bossShieldText: HTMLSpanElement;
  private readonly bossShieldFill: HTMLDivElement;
  private readonly bossHpText: HTMLSpanElement;
  private readonly bossHpFill: HTMLDivElement;
  private readonly victoryModal: HTMLDivElement;
  private readonly victorySummary: HTMLParagraphElement;
  private readonly unsubscribers: Array<() => void> = [];

  constructor(mountEl: HTMLElement) {
    this.root = document.createElement('div');
    this.root.className = 'mission-overlay-root';
    this.root.innerHTML = `
      <div class="hud-right-stack" data-field="rightStack">
        <div class="hud-top-right-bar">
          <button type="button" class="hud-audio-btn" data-action="toggleAudio">🔊 音效开启</button>
        </div>
        <aside class="mission-tracker" aria-label="悬赏任务追踪">
          <div class="mission-tracker-head">
            <span>悬赏追踪 <strong data-field="count">0/${MAX_ACTIVE_MISSIONS}</strong></span>
            <span class="boss-pill" data-field="bossPill">☠ 失落星冢</span>
          </div>
          <div class="mission-tracker-list" data-field="missionList"></div>
        </aside>
      </div>
      <div class="boss-hud-bar" data-field="bossBar">
        <div class="boss-hud-top">
          <strong data-field="bossTitle">★ 深渊巨鲸号·海盗母舰 ★</strong>
          <span data-field="bossShieldText">盾 0/0</span>
          <span data-field="bossHpText">核 0/0</span>
        </div>
        <div class="boss-bar-track"><div class="boss-shield-fill" data-field="bossShieldFill"></div></div>
        <div class="boss-bar-track"><div class="boss-hp-fill" data-field="bossHpFill"></div></div>
      </div>
      <div class="victory-modal" data-field="victoryModal" role="dialog" aria-modal="true">
        <div class="victory-card">
          <div class="victory-crown">★ 称霸星域 ★</div>
          <h2 class="victory-title">终局旗舰已击溃</h2>
          <p class="victory-summary" data-field="victorySummary"></p>
          <button type="button" class="victory-btn" data-action="continue">继续自由探索</button>
        </div>
      </div>
    `;
    mountEl.appendChild(this.root);

    const rightStack = this.root.querySelector<HTMLDivElement>('[data-field="rightStack"]')!;
    const topRightBar = rightStack.querySelector<HTMLDivElement>('.hud-top-right-bar')!;
    const tracker = rightStack.querySelector('.mission-tracker')!;
    this.fullscreenGuide = new FullscreenGuide(topRightBar, this.root);
    this.onboarding = new OnboardingGuide(rightStack);
    rightStack.insertBefore(this.onboarding.getElement(), tracker);

    this.audioBtn = this.root.querySelector('[data-action="toggleAudio"]')!;
    this.trackerCount = this.root.querySelector('[data-field="count"]')!;
    this.bossPill = this.root.querySelector('[data-field="bossPill"]')!;
    this.trackerBody = this.root.querySelector('[data-field="missionList"]')!;
    this.bossBar = this.root.querySelector('[data-field="bossBar"]')!;
    this.bossTitle = this.root.querySelector('[data-field="bossTitle"]')!;
    this.bossShieldText = this.root.querySelector('[data-field="bossShieldText"]')!;
    this.bossShieldFill = this.root.querySelector('[data-field="bossShieldFill"]')!;
    this.bossHpText = this.root.querySelector('[data-field="bossHpText"]')!;
    this.bossHpFill = this.root.querySelector('[data-field="bossHpFill"]')!;
    this.victoryModal = this.root.querySelector('[data-field="victoryModal"]')!;
    this.victorySummary = this.root.querySelector('[data-field="victorySummary"]')!;

    this.audioBtn.addEventListener('click', () => eventBus.emit('audio:toggle', undefined));
    this.root.querySelector('[data-action="continue"]')?.addEventListener('click', () => {
      this.victoryModal.classList.remove('is-visible');
    });

    this.unsubscribers.push(
      eventBus.on('hud:update', (payload) => this.renderHud(payload)),
      eventBus.on('audio:state', ({ muted }) => this.syncAudioButton(muted)),
      eventBus.on('boss:defeated', (payload) => this.showVictory(payload)),
      eventBus.on('game:restart', this.hideVictory),
      eventBus.on('game:reset-save', this.hideVictory),
    );
  }

  private syncAudioButton(muted: boolean): void {
    this.audioBtn.textContent = muted ? '🔇 静音中' : '🔊 音效开启';
    this.audioBtn.classList.toggle('is-muted', muted);
  }

  private readonly hideVictory = (): void => {
    this.victoryModal.classList.remove('is-visible');
  };

  private showVictory(payload: BossDefeatedPayload): void {
    this.victorySummary.textContent = `已摧毁【${payload.bossName}】，获颁终局赏金 +${payload.bountyCredits} CR，掉落高阶模块残骸 ${payload.droppedModules} 件（当前资金 ${payload.totalCredits} CR）。`;
    this.victoryModal.classList.add('is-visible');
  }

  private renderHud(data: HudTelemetryPayload): void {
    const missions = data.activeMissions ?? [];
    const simTime = data.simTimeSec ?? 0;
    this.trackerCount.textContent = `${missions.length}/${MAX_ACTIVE_MISSIONS}`;

    const boss = data.bossStatus;
    if (boss) {
      this.bossPill.textContent = boss.defeated ? '★ 星域霸主' : '☠ 失落星冢';
      this.bossPill.classList.toggle('is-cleared', boss.defeated);
    }

    if (missions.length === 0) {
      this.trackerBody.innerHTML = `<div class="mission-track-empty">停靠空间站“悬赏大厅”接取合约 · 按 M 定位失落星冢</div>`;
    } else {
      this.trackerBody.innerHTML = missions
        .map((m) => {
          const dist = Math.round(Math.hypot(m.targetX - data.shipX, m.targetY - data.shipY));
          let meta = `目标 (${m.targetX}, ${m.targetY}) · ${dist}m`;
          if (m.status === 'ready_to_claim') meta = '目标达成 · 请回站领赏';
          else if (m.status === 'expired') meta = '已超时 · 可在悬赏大厅放弃';
          else if (m.kind === 'urgent_delivery' && m.expiresAtSec !== undefined) {
            meta = `剩余 ${Math.max(0, Math.ceil(m.expiresAtSec - simTime))}s · 距目的 ${dist}m`;
          } else if (m.kind === 'warzone_clear') {
            meta = `击毁 ${m.progress}/${m.goal} · 距战区 ${dist}m`;
          }
          return `
            <div class="mission-track-item is-${m.status}">
              <div class="mission-track-top">
                <span class="mission-kind-badge is-${m.kind}">${KIND_BADGE[m.kind]}</span>
                <span class="mission-track-title">${m.title}</span>
              </div>
              <div class="mission-track-meta">${meta}</div>
            </div>
          `;
        })
        .join('');
    }

    if (boss && boss.active && !boss.defeated) {
      this.bossBar.classList.add('is-visible');
      this.bossTitle.textContent = `★ ${boss.name} ★`;
      const sPct = boss.maxShield > 0 ? Math.min(100, Math.round((boss.shield / boss.maxShield) * 100)) : 0;
      const hPct = boss.coreMaxHp > 0 ? Math.min(100, Math.round((boss.coreHp / boss.coreMaxHp) * 100)) : 0;
      this.bossShieldText.textContent = `护盾 ${boss.shield}/${boss.maxShield}`;
      this.bossHpText.textContent = `核心 ${boss.coreHp}/${boss.coreMaxHp}`;
      this.bossShieldFill.style.width = `${sPct}%`;
      this.bossHpFill.style.width = `${hPct}%`;
    } else {
      this.bossBar.classList.remove('is-visible');
    }
  }

  destroy(): void {
    this.fullscreenGuide.destroy();
    this.onboarding.destroy();
    for (const unsub of this.unsubscribers) unsub();
    this.unsubscribers.length = 0;
    this.root.remove();
  }
}
