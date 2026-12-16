import { canChooseEventOption } from '../core/eventEngine';
import { eventBus } from '../core/eventBus';
import type { NarrativeEventDefinition, PlayerState } from '../core/types';

export class EventModal {
  private readonly root: HTMLDivElement;
  private readonly categoryEl: HTMLSpanElement;
  private readonly senderEl: HTMLSpanElement;
  private readonly titleEl: HTMLHeadingElement;
  private readonly descEl: HTMLParagraphElement;
  private readonly optionsEl: HTMLDivElement;
  private readonly unsubscribers: Array<() => void> = [];
  private currentEvent: NarrativeEventDefinition | null = null;

  constructor(mountEl: HTMLElement) {
    this.root = document.createElement('div');
    this.root.className = 'evmodal-backdrop';
    this.root.innerHTML = `
      <div class="evmodal-dialog" role="dialog" aria-modal="true" aria-label="星域事件通讯">
        <header class="evmodal-header">
          <div class="evmodal-badges">
            <span class="evmodal-cat" data-field="category">星域政局</span>
            <span class="evmodal-sender" data-field="sender">加密通讯频道</span>
          </div>
          <span class="evmodal-pause-pill">⏸ 已暂停太空战斗</span>
        </header>
        <div class="evmodal-body">
          <h2 class="evmodal-title" data-field="title">事件标题</h2>
          <p class="evmodal-desc" data-field="desc"></p>
          <div class="evmodal-options" data-field="options"></div>
        </div>
      </div>
    `;
    mountEl.appendChild(this.root);

    this.categoryEl = this.root.querySelector('[data-field="category"]')!;
    this.senderEl = this.root.querySelector('[data-field="sender"]')!;
    this.titleEl = this.root.querySelector('[data-field="title"]')!;
    this.descEl = this.root.querySelector('[data-field="desc"]')!;
    this.optionsEl = this.root.querySelector('[data-field="options"]')!;
    this.root.addEventListener('pointerdown', (e) => e.stopPropagation());

    this.unsubscribers.push(
      eventBus.on('narrative-event:open', ({ event, playerState }) => this.open(event, playerState)),
      eventBus.on('game:load-save', () => this.hide()),
      eventBus.on('game:restart', () => this.hide()),
      eventBus.on('game:reset-save', () => this.hide()),
    );
  }

  private open(event: NarrativeEventDefinition, player: PlayerState): void {
    this.currentEvent = event;
    this.categoryEl.textContent = event.category === 'faction' ? '星域局势事件' : '深空随机奇遇';
    this.categoryEl.className = `evmodal-cat is-${event.category}`;
    this.senderEl.textContent = `发信源：${event.sender}`;
    this.titleEl.textContent = event.title;
    this.descEl.textContent = event.description;

    this.optionsEl.innerHTML = '';
    for (const opt of event.options) {
      const check = canChooseEventOption(player, opt);
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'evmodal-option-btn';
      btn.disabled = !check.ok;
      btn.innerHTML = `
        <div class="evmodal-opt-label">${opt.label}</div>
        <div class="evmodal-opt-hint">${opt.hint}${!check.ok && check.reason ? ` · [${check.reason}]` : ''}</div>
      `;
      btn.addEventListener('click', () => {
        const activeId = this.currentEvent?.id;
        if (!activeId) return;
        this.hide();
        eventBus.emit('narrative-event:choose', { eventId: activeId, optionId: opt.id });
      });
      this.optionsEl.appendChild(btn);
    }

    this.root.classList.add('is-open');
  }

  private hide(): void {
    this.currentEvent = null;
    this.root.classList.remove('is-open');
  }

  destroy(): void {
    for (const unsub of this.unsubscribers) unsub();
    this.unsubscribers.length = 0;
    this.root.remove();
  }
}
