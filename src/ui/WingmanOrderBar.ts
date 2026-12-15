import { eventBus } from '../core/eventBus';
import type { WingmanOrder } from '../core/types';

export class WingmanOrderBar {
  private readonly root: HTMLDivElement;
  private readonly countEl: HTMLSpanElement;
  private readonly buttons: HTMLButtonElement[] = [];
  private readonly unsubscribers: Array<() => void> = [];
  private activeOrder: WingmanOrder = 'escort';

  constructor(mountEl: HTMLElement) {
    this.root = document.createElement('div');
    this.root.className = 'wingman-bar';
    this.root.innerHTML = `
      <span class="wingman-count" data-field="count">僚机 0</span>
      <button type="button" class="wingman-btn is-active" data-order="escort">1 护航</button>
      <button type="button" class="wingman-btn" data-order="focus">2 集火</button>
      <button type="button" class="wingman-btn" data-order="guard">3 原地警戒</button>
    `;
    mountEl.appendChild(this.root);

    this.countEl = this.root.querySelector('[data-field="count"]')!;
    this.root.querySelectorAll<HTMLButtonElement>('[data-order]').forEach((btn) => {
      this.buttons.push(btn);
      btn.addEventListener('click', () => {
        const order = btn.dataset.order as WingmanOrder;
        if (order) this.issueOrder(order);
      });
    });

    window.addEventListener('keydown', this.handleKeyDown);
    this.unsubscribers.push(
      eventBus.on('hud:update', (payload) => {
        const count = payload.wingmanCount ?? 0;
        const order = payload.wingmanOrder ?? this.activeOrder;
        this.countEl.textContent = `僚机 ${count}`;
        this.activeOrder = order;
        for (const btn of this.buttons) {
          btn.classList.toggle('is-active', btn.dataset.order === order);
        }
      }),
    );
  }

  private readonly handleKeyDown = (e: KeyboardEvent): void => {
    if (document.querySelector('.dock-backdrop.is-open, .starmap-backdrop.is-open')) return;
    if (e.key === '1') this.issueOrder('escort');
    else if (e.key === '2') this.issueOrder('focus');
    else if (e.key === '3') this.issueOrder('guard');
  };

  private issueOrder(order: WingmanOrder): void {
    this.activeOrder = order;
    for (const btn of this.buttons) {
      btn.classList.toggle('is-active', btn.dataset.order === order);
    }
    eventBus.emit('wingman:order', { order });
  }

  destroy(): void {
    window.removeEventListener('keydown', this.handleKeyDown);
    for (const unsub of this.unsubscribers) unsub();
    this.unsubscribers.length = 0;
    this.root.remove();
  }
}
