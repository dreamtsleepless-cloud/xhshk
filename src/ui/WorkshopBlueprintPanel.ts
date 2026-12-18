import {
  type BlueprintRestoreMode,
  type BlueprintRestorePlan,
  planBlueprintRestore,
  suggestBlueprintName,
} from '../core/blueprints';
import { getModuleCatalog } from '../core/shipGrid';
import type { PlayerState, SavedBlueprint } from '../core/types';
import { getHullGridRadius, resolvePlayerHullTier } from '../core/workshop';

export interface WorkshopBlueprintCallbacks {
  onSaveBlueprint: (name: string, overwriteId?: string) => void;
  onDeleteBlueprint: (blueprintId: string) => void;
  onRestoreBlueprint: (
    blueprintId: string,
    mode: BlueprintRestoreMode,
    options?: { allowPartialPurchase?: boolean },
  ) => void;
}

function escapeHtml(text: string): string {
  return text
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;');
}

function renderPreviewGrid(bp: SavedBlueprint, plan: BlueprintRestorePlan): string {
  let maxCoord = 2;
  for (const c of bp.cells) {
    maxCoord = Math.max(maxCoord, Math.abs(c.gx), Math.abs(c.gy));
  }
  const radius = Math.min(6, Math.max(2, maxCoord));
  const size = radius * 2 + 1;
  const statusMap = new Map(plan.cellStatuses.map((s) => [`${s.gx},${s.gy}`, s.status]));
  const cellsHtml: string[] = [];

  for (let gy = -radius; gy <= radius; gy++) {
    for (let gx = -radius; gx <= radius; gx++) {
      const st = statusMap.get(`${gx},${gy}`);
      const cls = st ? `bp-mini-cell is-${st}` : 'bp-mini-cell';
      cellsHtml.push(`<span class="${cls}"></span>`);
    }
  }
  return `<div class="bp-preview-grid" style="--bp-size:${size}">${cellsHtml.join('')}</div>`;
}

function computePartialBudgetQuote(
  plan: BlueprintRestorePlan,
  credits: number,
): { affordableCount: number; affordableCost: number } {
  const modCost = new Map(getModuleCatalog().map((m) => [m.id, m.cost]));
  const buyableCells = plan.cellStatuses.filter((c) => c.status === 'buyable');
  let budget = credits;
  let affordableCount = 0;
  let affordableCost = 0;
  for (const cell of buyableCells) {
    const cost = modCost.get(cell.moduleId) ?? 0;
    if (budget >= cost) {
      budget -= cost;
      affordableCount += 1;
      affordableCost += cost;
    }
  }
  return { affordableCount, affordableCost };
}

export class WorkshopBlueprintPanel {
  private selectedBlueprintId: string | null = null;
  private drawerOpen = false;
  private saveFormOpen = false;

  focusBlueprint(blueprintId: string): void {
    this.selectedBlueprintId = blueprintId;
    this.drawerOpen = true;
    this.saveFormOpen = false;
  }

  render(
    mount: HTMLElement,
    player: PlayerState,
    stationShopModuleIds: readonly string[],
    callbacks: WorkshopBlueprintCallbacks,
    rerender: () => void,
  ): void {
    const blueprints = player.savedBlueprints ?? [];
    if (this.selectedBlueprintId && !blueprints.some((b) => b.id === this.selectedBlueprintId)) {
      this.selectedBlueprintId = null;
    }
    if (!this.selectedBlueprintId && blueprints.length > 0) {
      this.selectedBlueprintId = blueprints[0].id;
    }

    const selected = blueprints.find((b) => b.id === this.selectedBlueprintId) ?? null;
    const gridRadius = getHullGridRadius(resolvePlayerHullTier(player));
    const plan = selected
      ? planBlueprintRestore(selected, player.shipCells, player.moduleWarehouse, stationShopModuleIds, undefined, gridRadius)
      : null;

    const wrapper = document.createElement('section');
    wrapper.className = 'bp-section';

    const chipsHtml = blueprints
      .map(
        (bp) =>
          `<button type="button" class="bp-chip ${bp.id === this.selectedBlueprintId ? 'is-active' : ''}" data-bp-select="${escapeHtml(bp.id)}">${escapeHtml(bp.name)} (${bp.cells.length})</button>`,
      )
      .join('');

    wrapper.innerHTML = `
      <div class="bp-bar">
        <button type="button" class="mode-switch-btn ${this.drawerOpen ? 'is-active' : ''}" data-bp-act="toggleDrawer">
          蓝图管理 (${blueprints.length}) ${this.drawerOpen ? '▾' : '▸'}
        </button>
        <div class="bp-chip-strip">${chipsHtml || '<span class="bp-empty-inline">尚未保存蓝图</span>'}</div>
        <button type="button" class="action-btn is-bp-save" data-bp-act="openSave">+ 保存当前蓝图</button>
      </div>
    `;

    if (this.saveFormOpen) {
      const form = document.createElement('div');
      form.className = 'bp-save-form';
      const defaultName = suggestBlueprintName(player);
      form.innerHTML = `
        <input type="text" class="bp-name-input" data-bp-field="name" maxlength="24" value="${escapeHtml(defaultName)}" placeholder="输入蓝图名称..." aria-label="蓝图名称" />
        <button type="button" class="action-btn is-bp-owned" data-bp-act="confirmSaveNew">保存为新蓝图</button>
        ${selected ? `<button type="button" class="action-btn" data-bp-act="confirmOverwrite">覆盖「${escapeHtml(selected.name)}」</button>` : ''}
        <button type="button" class="mode-switch-btn" data-bp-act="cancelSave">取消</button>
      `;
      const input = form.querySelector<HTMLInputElement>('[data-bp-field="name"]')!;
      const submitNew = () => {
        const val = input.value.trim();
        if (!val) return;
        this.saveFormOpen = false;
        this.drawerOpen = true;
        callbacks.onSaveBlueprint(val);
      };
      form.querySelector('[data-bp-act="confirmSaveNew"]')?.addEventListener('click', submitNew);
      form.querySelector('[data-bp-act="confirmOverwrite"]')?.addEventListener('click', () => {
        if (!selected) return;
        const val = input.value.trim() || selected.name;
        this.saveFormOpen = false;
        this.drawerOpen = true;
        callbacks.onSaveBlueprint(val, selected.id);
      });
      form.querySelector('[data-bp-act="cancelSave"]')?.addEventListener('click', () => {
        this.saveFormOpen = false;
        rerender();
      });
      input.addEventListener('keydown', (e) => {
        e.stopPropagation();
        if (e.key === 'Enter') submitNew();
        if (e.key === 'Escape') {
          this.saveFormOpen = false;
          rerender();
        }
      });
      wrapper.appendChild(form);
    }

    if (this.drawerOpen) {
      const drawer = document.createElement('div');
      drawer.className = 'bp-drawer';

      const listCol = document.createElement('div');
      listCol.className = 'bp-list';
      if (blueprints.length === 0) {
        listCol.innerHTML = `<div class="empty-hint">点击右上角「+ 保存当前蓝图」，即可记录当前拼装构型并在任意空间站一键还原。</div>`;
      } else {
        for (const bp of blueprints) {
          const item = document.createElement('div');
          item.className = `bp-list-item ${bp.id === this.selectedBlueprintId ? 'is-selected' : ''}`;
          item.innerHTML = `
            <button type="button" class="bp-list-select" data-bp-select="${escapeHtml(bp.id)}">
              <strong>${escapeHtml(bp.name)}</strong>
              <span>${bp.cells.length} 格</span>
            </button>
            <div class="bp-list-tools">
              <button type="button" class="bp-mini-tool" data-bp-overwrite="${escapeHtml(bp.id)}" title="用当前船体覆盖此蓝图">覆盖</button>
              <button type="button" class="bp-mini-tool is-danger" data-bp-delete="${escapeHtml(bp.id)}" title="删除蓝图">删</button>
            </div>
          `;
          listCol.appendChild(item);
        }
      }

      const diagCol = document.createElement('div');
      diagCol.className = 'bp-diag';
      if (!selected || !plan) {
        diagCol.innerHTML = `<div class="empty-hint">选择左侧任意蓝图，即可查看缩略结构与当前停靠空间站补齐诊断。</div>`;
      } else {
        const buyableSummary = plan.buyableAtStation.map((e) => `${escapeHtml(e.name)} ×${e.count}`).join('、');
        const unavailSummary = plan.unavailable.map((e) => `${escapeHtml(e.name)} ×${e.count}`).join('、');
        const hasShop = stationShopModuleIds.length > 0;
        const canAffordAll = plan.buyableCount > 0 && player.credits >= plan.totalBuyCost;
        const partial = !canAffordAll && plan.buyableCount > 0 ? computePartialBudgetQuote(plan, player.credits) : null;
        const skippedList = plan.buyableCount > 0 ? plan.skippedDisconnectedBuyAndFill : plan.skippedDisconnectedOwnedOnly;
        const ownedSkippedNote =
          plan.skippedDisconnectedOwnedOnly.length > 0 && plan.buyableCount > 0
            ? `仅用已有还原将暂存 ${plan.skippedDisconnectedOwnedOnly.length} 件未连通外围模块到仓库`
            : '';

        diagCol.innerHTML = `
          <div class="bp-diag-body">
            ${renderPreviewGrid(selected, plan)}
            <div class="bp-diag-info">
              <div class="bp-diag-title">
                <strong>${escapeHtml(selected.name)}</strong>
                <span>共 ${selected.cells.length} 格（核心 + ${plan.totalTargetNonCore} 模块）</span>
              </div>
              <div class="bp-diag-line bp-diag-ok">● 自有模块就绪 ${plan.ownedUsedCount} 件</div>
              ${
                plan.buyableCount > 0
                  ? `<div class="bp-diag-line bp-diag-warn">● 缺少 ${plan.buyableCount} 件，本站有售（补齐需 ${plan.totalBuyCost} CR）：${buyableSummary}</div>`
                  : ''
              }
              ${
                plan.unavailableCount > 0
                  ? `<div class="bp-diag-line bp-diag-danger">● ${hasShop ? '本站缺货' : '私人母港无配件商店，缺件'} ${plan.unavailableCount} 件（${unavailSummary}，需前往其他港口或拾荒获取）</div>`
                  : ''
              }
              ${
                plan.outOfBounds.length > 0
                  ? `<div class="bp-diag-line bp-diag-warn">● ${plan.outOfBounds.length} 件超出当前船体级数网格，需扩容后才能装配</div>`
                  : ''
              }
              ${
                skippedList.length > 0
                  ? `<div class="bp-diag-line bp-diag-warn">● BFS 安全拦截：${skippedList.length} 件因中间缺件无法连通核心，将暂存仓库</div>`
                  : ownedSkippedNote
                    ? `<div class="bp-diag-line bp-diag-warn">● ${ownedSkippedNote}</div>`
                    : ''
              }
            </div>
          </div>
          <div class="bp-actions">
            <button type="button" class="action-btn is-bp-owned" data-bp-restore="owned_only">
              仅用已有模块还原
            </button>
            <button type="button" class="action-btn is-bp-buy" data-bp-restore="buy_and_fill" ${!canAffordAll ? 'disabled' : ''}>
              ${
                plan.buyableCount === 0
                  ? '无需补购'
                  : canAffordAll
                    ? `一键付款补齐并还原 (${plan.totalBuyCost} CR)`
                    : `一键付款补齐并还原 (${plan.totalBuyCost} CR · 金币不足)`
              }
            </button>
            ${
              partial && partial.affordableCount > 0
                ? `<button type="button" class="action-btn" data-bp-restore="partial_buy">尽力补齐 ${partial.affordableCount} 件 (${partial.affordableCost} CR)</button>`
                : ''
            }
          </div>
        `;
      }

      drawer.append(listCol, diagCol);
      wrapper.appendChild(drawer);
    }

    wrapper.querySelector('[data-bp-act="toggleDrawer"]')?.addEventListener('click', () => {
      this.drawerOpen = !this.drawerOpen;
      rerender();
    });
    wrapper.querySelector('[data-bp-act="openSave"]')?.addEventListener('click', () => {
      this.saveFormOpen = !this.saveFormOpen;
      rerender();
      if (this.saveFormOpen) {
        const input = wrapper.querySelector<HTMLInputElement>('[data-bp-field="name"]');
        input?.focus();
        input?.select();
      }
    });
    wrapper.querySelectorAll<HTMLElement>('[data-bp-select]').forEach((el) => {
      el.addEventListener('click', () => {
        this.selectedBlueprintId = el.dataset.bpSelect ?? null;
        this.drawerOpen = true;
        rerender();
      });
    });
    wrapper.querySelectorAll<HTMLElement>('[data-bp-overwrite]').forEach((el) => {
      el.addEventListener('click', () => {
        const id = el.dataset.bpOverwrite;
        const bp = blueprints.find((b) => b.id === id);
        if (bp) callbacks.onSaveBlueprint(bp.name, bp.id);
      });
    });
    wrapper.querySelectorAll<HTMLElement>('[data-bp-delete]').forEach((el) => {
      el.addEventListener('click', () => {
        const id = el.dataset.bpDelete;
        if (id) callbacks.onDeleteBlueprint(id);
      });
    });
    wrapper.querySelector('[data-bp-restore="owned_only"]')?.addEventListener('click', () => {
      if (selected) callbacks.onRestoreBlueprint(selected.id, 'owned_only');
    });
    wrapper.querySelector('[data-bp-restore="buy_and_fill"]')?.addEventListener('click', () => {
      if (selected) callbacks.onRestoreBlueprint(selected.id, 'buy_and_fill');
    });
    wrapper.querySelector('[data-bp-restore="partial_buy"]')?.addEventListener('click', () => {
      if (selected) callbacks.onRestoreBlueprint(selected.id, 'buy_and_fill', { allowPartialPurchase: true });
    });

    mount.appendChild(wrapper);
  }
}
