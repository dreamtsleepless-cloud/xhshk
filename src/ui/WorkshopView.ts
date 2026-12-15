import { getUsedCargoVolume } from '../core/economy';
import { calculateShipStats, getModuleDef, getPowerEfficiency } from '../core/shipGrid';
import type { ModuleDefinition, PlacedModule, PlayerState } from '../core/types';
import { WORKSHOP_GRID_RADIUS, calculateRepairQuote, getValidPlacementCoords } from '../core/workshop';

export interface WorkshopCallbacks {
  onInstall: (gx: number, gy: number, moduleId: string) => void;
  onUninstall: (gx: number, gy: number) => void;
  onRepair: () => void;
}

const CATEGORY_SHORT: Record<ModuleDefinition['category'], string> = {
  core: '核',
  hull: '甲',
  thruster: '推',
  weapon: '炮',
  cargo: '舱',
  reactor: '堆',
};

function formatModuleStat(def: ModuleDefinition): string {
  const parts: string[] = [`质量 ${def.mass}t`, `耐久 ${def.maxHp}`];
  if (def.powerDelta !== 0) parts.push(`电 ${def.powerDelta > 0 ? '+' : ''}${def.powerDelta}`);
  if (def.stats.thrust) parts.push(`推力 +${def.stats.thrust}`);
  if (def.stats.damage) parts.push(`伤害 ${def.stats.damage}`);
  if (def.stats.cargoCapacity) parts.push(`货舱 +${def.stats.cargoCapacity}`);
  return parts.join(' · ');
}

export class WorkshopView {
  private selectedModuleId: string | null = null;

  render(container: HTMLElement, player: PlayerState, callbacks: WorkshopCallbacks): void {
    const warehouseEntries = Object.entries(player.moduleWarehouse).filter(([, qty]) => qty > 0);
    if (this.selectedModuleId && (player.moduleWarehouse[this.selectedModuleId] ?? 0) <= 0) {
      this.selectedModuleId = null;
    }
    if (!this.selectedModuleId && warehouseEntries.length > 0) {
      this.selectedModuleId = warehouseEntries[0][0];
    }

    const cellMap = new Map<string, PlacedModule>(
      player.shipCells.map((c) => [`${c.gx},${c.gy}`, c]),
    );
    const validSet = new Set<string>(
      this.selectedModuleId
        ? getValidPlacementCoords(player.shipCells, this.selectedModuleId).map((c) => `${c.gx},${c.gy}`)
        : [],
    );

    const stats = calculateShipStats(player.shipCells);
    const efficiency = getPowerEfficiency(stats.powerBalance);
    const twr = stats.totalMass > 0 ? (stats.totalThrust / stats.totalMass).toFixed(2) : '0.00';
    const usedCargo = getUsedCargoVolume(player.cargo);
    const repairQuote = calculateRepairQuote(player.shipCells);

    container.innerHTML = '';
    const layout = document.createElement('div');
    layout.className = 'workshop-layout';

    // 左栏：模块仓库
    const left = document.createElement('div');
    left.className = 'workshop-panel';
    left.innerHTML = `<h4 class="panel-subtitle">模块仓库 (点击选中后点绿色网格安装)</h4>`;
    const list = document.createElement('div');
    list.className = 'warehouse-list';

    if (warehouseEntries.length === 0) {
      const empty = document.createElement('div');
      empty.className = 'empty-hint';
      empty.textContent = '仓库暂无模块，击毁海盗拾荒或在“配件商店”购买。';
      list.appendChild(empty);
    } else {
      for (const [modId, qty] of warehouseEntries) {
        const def = getModuleDef(modId);
        if (!def) continue;
        const btn = document.createElement('button');
        btn.type = 'button';
        btn.className = `warehouse-item ${this.selectedModuleId === modId ? 'is-selected' : ''}`;
        btn.dataset.moduleId = modId;
        btn.innerHTML = `
          <div class="warehouse-item-top">
            <span class="mod-dot" style="background:${def.color}"></span>
            <span class="mod-name">${def.name}</span>
            <span class="mod-qty">x${qty}</span>
          </div>
          <div class="mod-meta">${formatModuleStat(def)}</div>
        `;
        btn.addEventListener('click', () => {
          this.selectedModuleId = this.selectedModuleId === modId ? null : modId;
          this.render(container, player, callbacks);
        });
        list.appendChild(btn);
      }
    }
    left.appendChild(list);

    // 中栏：9x9 拼装网格
    const center = document.createElement('div');
    center.className = 'workshop-center';
    const gridHelp = document.createElement('div');
    gridHelp.className = 'grid-help';
    gridHelp.textContent = '左键绿色高亮格安装 · 右键已装模块拆回仓库（核心不可拆）';
    const grid = document.createElement('div');
    grid.className = 'workshop-grid';
    grid.addEventListener('contextmenu', (e) => e.preventDefault());

    for (let gy = -WORKSHOP_GRID_RADIUS; gy <= WORKSHOP_GRID_RADIUS; gy++) {
      for (let gx = -WORKSHOP_GRID_RADIUS; gx <= WORKSHOP_GRID_RADIUS; gx++) {
        const key = `${gx},${gy}`;
        const placed = cellMap.get(key);
        const isValid = validSet.has(key);
        const cellEl = document.createElement('button');
        cellEl.type = 'button';
        cellEl.className = 'grid-cell';
        cellEl.dataset.gx = String(gx);
        cellEl.dataset.gy = String(gy);

        if (placed) {
          const def = getModuleDef(placed.moduleId);
          const hpPct = def ? Math.round((placed.hp / def.maxHp) * 100) : 100;
          cellEl.classList.add('is-occupied');
          if (gx === 0 && gy === 0) cellEl.classList.add('is-core');
          if (hpPct < 100) cellEl.classList.add('is-damaged');
          cellEl.style.setProperty('--cell-color', def?.color ?? '#64748b');
          cellEl.title = `${def?.name ?? placed.moduleId} (${placed.hp}/${def?.maxHp ?? '?'}) (${gx},${gy})`;
          cellEl.innerHTML = `
            <span class="cell-code">${def ? CATEGORY_SHORT[def.category] : '?'}</span>
            <span class="cell-hp-bar" style="width:${hpPct}%"></span>
          `;
          if (gx !== 0 || gy !== 0) {
            cellEl.addEventListener('contextmenu', (e) => {
              e.preventDefault();
              callbacks.onUninstall(gx, gy);
            });
          }
        } else if (isValid && this.selectedModuleId) {
          const targetMod = this.selectedModuleId;
          cellEl.classList.add('is-valid');
          cellEl.title = `安装到 (${gx}, ${gy})`;
          cellEl.textContent = '+';
          cellEl.addEventListener('click', () => callbacks.onInstall(gx, gy, targetMod));
        }

        grid.appendChild(cellEl);
      }
    }
    center.append(gridHelp, grid);

    // 右栏：属性实时预览 & 一键维修
    const right = document.createElement('div');
    right.className = 'workshop-panel';
    right.innerHTML = `
      <h4 class="panel-subtitle">舰船实时性能</h4>
      <div class="stats-preview">
        <div class="stat-line"><span>已装模块</span><strong>${player.shipCells.length} 格</strong></div>
        <div class="stat-line"><span>总质量</span><strong>${stats.totalMass} t</strong></div>
        <div class="stat-line"><span>总推力</span><strong>${stats.totalThrust} kN</strong></div>
        <div class="stat-line"><span>推重比</span><strong>${twr}</strong></div>
        <div class="stat-line">
          <span>电力平衡</span>
          <strong class="${stats.powerBalance < 0 ? 'text-danger' : 'text-ok'}">
            ${stats.powerBalance > 0 ? '+' : ''}${stats.powerBalance} (${Math.round(efficiency * 100)}%)
          </strong>
        </div>
        <div class="stat-line"><span>武器数量</span><strong>${stats.weaponCells.length} 门</strong></div>
        <div class="stat-line"><span>货舱容量</span><strong>${usedCargo} / ${stats.cargoCapacity}</strong></div>
      </div>
      <div class="repair-box">
        <div class="repair-info">
          ${
            repairQuote.missingHp > 0
              ? `受损模块 ${repairQuote.damagedCount} 个（共缺 ${repairQuote.missingHp} 耐久）`
              : '全船结构完好，无需维修'
          }
        </div>
        <button type="button" class="action-btn is-repair" data-action="repair" ${
          repairQuote.missingHp === 0 || player.credits < repairQuote.totalCost ? 'disabled' : ''
        }>
          ${repairQuote.missingHp > 0 ? `一键维修 (${repairQuote.totalCost} CR)` : '结构完好'}
        </button>
      </div>
    `;
    right.querySelector('[data-action="repair"]')?.addEventListener('click', callbacks.onRepair);

    layout.append(left, center, right);
    container.appendChild(layout);
  }
}
