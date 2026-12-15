import { getFactions, getUsedCargoVolume } from '../core/economy';
import { eventBus } from '../core/eventBus';
import { calculateShipStats } from '../core/shipGrid';
import { MAX_WINGMEN } from '../core/tavern';
import type { PlayerState, StationState } from '../core/types';
import { installWarehouseModule, repairAllModules, uninstallModuleToWarehouse } from '../core/workshop';
import { renderBountyTab } from './BountyView';
import { renderMarketTab, renderShopTab } from './MarketView';
import { renderTavernTab } from './TavernView';
import { WorkshopView } from './WorkshopView';

type DockTab = 'market' | 'workshop' | 'shop' | 'tavern' | 'bounty';

export class DockModal {
  private readonly root: HTMLDivElement;
  private readonly stationTitleEl: HTMLHeadingElement;
  private readonly factionBadgeEl: HTMLSpanElement;
  private readonly summaryEl: HTMLDivElement;
  private readonly bodyEl: HTMLDivElement;
  private readonly tabButtons: HTMLButtonElement[] = [];
  private readonly workshopView = new WorkshopView();
  private readonly unsubscribers: Array<() => void> = [];

  private activeTab: DockTab = 'market';
  private stationState: StationState | null = null;
  private playerState: PlayerState | null = null;
  private knownStations: StationState[] = [];
  private simTimeSec = 0;

  constructor(mountEl: HTMLElement) {
    this.root = document.createElement('div');
    this.root.className = 'dock-backdrop';
    this.root.innerHTML = `
      <div class="dock-dialog" role="dialog" aria-modal="true" aria-label="空间站停靠面板">
        <header class="dock-header">
          <div class="dock-title-group">
            <h2 class="dock-station-name" data-field="stationName">空间站</h2>
            <span class="dock-faction-badge" data-field="factionName">派系</span>
          </div>
          <div class="dock-header-right">
            <div class="dock-player-summary" data-field="summary"></div>
            <button type="button" class="dock-close-btn" data-action="close">离站 (自动存档)</button>
          </div>
        </header>
        <nav class="dock-tabs">
          <button type="button" class="dock-tab is-active" data-tab="market">星际市场</button>
          <button type="button" class="dock-tab" data-tab="workshop">拼船工坊</button>
          <button type="button" class="dock-tab" data-tab="shop">配件商店</button>
          <button type="button" class="dock-tab" data-tab="tavern">酒馆雇佣</button>
          <button type="button" class="dock-tab" data-tab="bounty">悬赏大厅</button>
        </nav>
        <main class="dock-body" data-field="body"></main>
      </div>
    `;
    mountEl.appendChild(this.root);

    this.stationTitleEl = this.root.querySelector('[data-field="stationName"]')!;
    this.factionBadgeEl = this.root.querySelector('[data-field="factionName"]')!;
    this.summaryEl = this.root.querySelector('[data-field="summary"]')!;
    this.bodyEl = this.root.querySelector('[data-field="body"]')!;

    this.root.querySelector('[data-action="close"]')?.addEventListener('click', this.close);
    this.root.querySelectorAll<HTMLButtonElement>('[data-tab]').forEach((btn) => {
      this.tabButtons.push(btn);
      btn.addEventListener('click', () => {
        const tab = btn.dataset.tab as DockTab;
        if (tab) {
          this.activeTab = tab;
          this.render();
        }
      });
    });

    window.addEventListener('keydown', this.handleKeyDown);
    this.unsubscribers.push(
      eventBus.on('starmap:update', (snap) => {
        if (snap.stations.length > 0) this.knownStations = snap.stations;
      }),
      eventBus.on('dock:open', ({ stationState, playerState, simTimeSec }) => {
        this.simTimeSec = simTimeSec ?? 0;
        this.stationState = {
          ...stationState,
          inventory: { ...stationState.inventory },
          targetInventory: { ...stationState.targetInventory },
          ...(stationState.hirePool ? { hirePool: stationState.hirePool.map((c) => ({ ...c })) } : {}),
          ...(stationState.missionBoard ? { missionBoard: stationState.missionBoard.map((m) => ({ ...m, reward: { ...m.reward } })) } : {}),
        };
        this.playerState = {
          ...playerState,
          credits: playerState.credits,
          shipCells: playerState.shipCells.map((c) => ({ ...c })),
          cargo: { ...playerState.cargo },
          moduleWarehouse: { ...playerState.moduleWarehouse },
          reputation: { ...playerState.reputation },
          ...(playerState.wingmen
            ? { wingmen: playerState.wingmen.map((w) => ({ ...w, shipCells: w.shipCells.map((c) => ({ ...c })) })) }
            : {}),
          ...(playerState.activeMissions
            ? { activeMissions: playerState.activeMissions.map((m) => ({ ...m, reward: { ...m.reward } })) }
            : {}),
        };
        this.activeTab = 'market';
        this.root.classList.add('is-open');
        this.render();
      }),
      eventBus.on('game:restart', this.forceHide),
      eventBus.on('game:reset-save', this.forceHide),
    );
  }

  private readonly handleKeyDown = (e: KeyboardEvent): void => {
    if (e.key === 'Escape' && this.root.classList.contains('is-open')) this.close();
  };

  private readonly forceHide = (): void => {
    this.root.classList.remove('is-open');
    this.stationState = null;
    this.playerState = null;
  };

  private readonly close = (): void => {
    if (!this.stationState) return;
    const stationId = this.stationState.id;
    this.forceHide();
    eventBus.emit('dock:close', { stationId });
  };

  private syncAndRender(toast?: { message: string; level?: 'info' | 'success' | 'warning' }): void {
    if (!this.stationState || !this.playerState) return;
    eventBus.emit('dock:state-sync', { stationState: this.stationState, playerState: this.playerState });
    if (toast) eventBus.emit('ui:toast', toast);
    this.render();
  }

  private render(): void {
    if (!this.stationState || !this.playerState) return;

    const faction = getFactions().find((f) => f.id === this.stationState!.factionId);
    this.stationTitleEl.textContent = this.stationState.name;
    this.factionBadgeEl.textContent = faction?.name ?? this.stationState.factionId;
    this.factionBadgeEl.style.borderColor = faction?.color ?? '#38bdf8';

    const stats = calculateShipStats(this.playerState.shipCells);
    const usedCargo = getUsedCargoVolume(this.playerState.cargo);
    const warehouseTotal = Object.values(this.playerState.moduleWarehouse).reduce((a, b) => a + b, 0);
    const wingmenTotal = this.playerState.wingmen?.length ?? 0;
    this.summaryEl.textContent = `金币 ${this.playerState.credits} CR · 货舱 ${usedCargo}/${stats.cargoCapacity} · 仓库 ${warehouseTotal} · 僚机 ${wingmenTotal}/${MAX_WINGMEN}`;

    for (const btn of this.tabButtons) {
      btn.classList.toggle('is-active', btn.dataset.tab === this.activeTab);
    }

    const marketCallbacks = {
      onMutated: (
        nextPlayer: PlayerState,
        nextStation: StationState,
        toast: { message: string; level: 'info' | 'success' },
      ) => {
        this.playerState = nextPlayer;
        this.stationState = nextStation;
        this.syncAndRender(toast);
      },
      onError: (message: string) => eventBus.emit('ui:toast', { message, level: 'warning' }),
    };

    if (this.activeTab === 'market') {
      renderMarketTab(this.bodyEl, this.playerState, this.stationState, marketCallbacks);
    } else if (this.activeTab === 'shop') {
      renderShopTab(this.bodyEl, this.playerState, this.stationState, marketCallbacks);
    } else if (this.activeTab === 'tavern') {
      renderTavernTab(this.bodyEl, this.playerState, this.stationState, marketCallbacks);
    } else if (this.activeTab === 'bounty') {
      renderBountyTab(this.bodyEl, this.playerState, this.stationState, this.knownStations, this.simTimeSec, marketCallbacks);
    } else {
      this.workshopView.render(this.bodyEl, this.playerState, {
        onInstall: (gx, gy, moduleId) => {
          const res = installWarehouseModule(this.playerState!, gx, gy, moduleId);
          if (!res.success) return eventBus.emit('ui:toast', { message: '无法安装到该格子', level: 'warning' });
          this.playerState = res.playerState;
          eventBus.emit('workshop:installed', { moduleId });
          this.syncAndRender({ message: '模块已安装，舰船属性已更新', level: 'success' });
        },
        onUninstall: (gx, gy) => {
          const res = uninstallModuleToWarehouse(this.playerState!, gx, gy);
          if (!res.success) {
            const msg =
              res.reason === 'cargo_exceeds_capacity'
                ? '当前货舱货物超出拆卸后容量上限，请先清理货物'
                : '该模块不可拆卸';
            return eventBus.emit('ui:toast', { message: msg, level: 'warning' });
          }
          this.playerState = res.playerState;
          this.syncAndRender({ message: `已拆回 ${res.returnedModules?.length ?? 1} 个模块到仓库`, level: 'info' });
        },
        onRepair: () => {
          const res = repairAllModules(this.playerState!);
          if (!res.success) return eventBus.emit('ui:toast', { message: '金币不足或无需维修', level: 'warning' });
          this.playerState = res.playerState;
          this.syncAndRender({ message: `全船维修完成 (-${res.repairCost} CR)`, level: 'success' });
        },
      });
    }
  }

  destroy(): void {
    window.removeEventListener('keydown', this.handleKeyDown);
    for (const unsub of this.unsubscribers) unsub();
    this.unsubscribers.length = 0;
    this.root.remove();
  }
}
