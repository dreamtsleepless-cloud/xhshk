import type { BlueprintRestoreMode } from '../core/blueprints';
import { getUsedCargoVolume } from '../core/economy';
import { calculateShipStats, getCellMaxHp, getModuleDef, getPowerEfficiency } from '../core/shipGrid';
import type { HullTier, ModuleDefinition, PlacedModule, PlayerState } from '../core/types';
import {
  HULL_TIER_SPECS,
  calculateRepairQuote,
  getValidPlacementCoords,
  resolvePlayerHullTier,
} from '../core/workshop';
import { WorkshopBlueprintPanel } from './WorkshopBlueprintPanel';
import { getWorkshopModuleIconUrl } from './WorkshopModuleIcon';

export interface WorkshopCallbacks {
  onInstall: (gx: number, gy: number, moduleId: string) => void;
  onUninstall: (gx: number, gy: number) => void;
  onRepair: () => void;
  onUpgradeHull: () => void;
  onSaveBlueprint: (name: string, overwriteId?: string) => void;
  onDeleteBlueprint: (blueprintId: string) => void;
  onRestoreBlueprint: (
    blueprintId: string,
    mode: BlueprintRestoreMode,
    options?: { allowPartialPurchase?: boolean },
  ) => void;
}

export interface WorkshopRenderOptions {
  canUpgradeHull?: boolean;
  stationShopModuleIds?: readonly string[];
}

const CELL_SIZE_BY_TIER: Readonly<Record<HullTier, { lg: number; sm: number }>> = {
  1: { lg: 44, sm: 36 },
  2: { lg: 38, sm: 30 },
  3: { lg: 34, sm: 26 },
  4: { lg: 25, sm: 20 },
};

const CATEGORY_SHORT: Record<ModuleDefinition['category'], string> = {
  core: '核',
  hull: '甲',
  thruster: '推',
  weapon: '炮',
  cargo: '舱',
  reactor: '堆',
  shield: '盾',
  utility: '辅',
};

const CATEGORY_LABEL: Record<ModuleDefinition['category'], string> = {
  core: '核心',
  hull: '船体',
  thruster: '推进',
  weapon: '武器',
  cargo: '货舱',
  reactor: '反应堆',
  shield: '护盾',
  utility: '功能',
};

export function formatModuleCoreStats(def: ModuleDefinition): string {
  const s = def.stats;
  const parts: string[] = [`质量 ${def.mass}t`, `耐久 ${def.maxHp}`];
  if (s.thrust) parts.push(`推力 +${s.thrust}`);
  if (s.turnRateBonus) parts.push(`转向 +${s.turnRateBonus.toFixed(2)}x`);
  if (s.maxSpeedBonus) parts.push(`极速 +${s.maxSpeedBonus}`);
  if (s.damage) {
    parts.push(`伤害 ${s.damage}${s.pelletCount ? `x${s.pelletCount}` : ''}`);
    if (s.fireRateMs) parts.push(`冷却 ${(s.fireRateMs / 1000).toFixed(2)}s`);
    if (s.range) parts.push(`射程 ${s.range}`);
    if (s.piercing) parts.push(`穿透${s.maxPierceCount ?? 4}格(衰减${Math.round((s.pierceDecay ?? 0.28) * 100)}%)`);
    if ((s.turretArcDeg ?? 0) >= 360) parts.push('360°全向自动索敌');
  }
  if (s.blocksPierce) parts.push('阻断磁轨穿透');
  if (s.pierceDamageReduction) parts.push(`穿甲减伤 ${Math.round(s.pierceDamageReduction * 100)}%`);
  if (s.explosionDamage) parts.push(`殉爆 ${s.explosionDamage}`);
  if (s.heatCapacityBonus) parts.push(`热容 +${s.heatCapacityBonus}`);
  if (s.coolingRateBonus) parts.push(`散热 +${s.coolingRateBonus}/s`);
  if (s.shieldMax) parts.push(`护盾 +${s.shieldMax}`, `充能 ${s.shieldRechargeRate ?? 0}/s (脱战${s.shieldRechargeDelaySec ?? 4}s)`);
  if (s.repairAmount) parts.push(`维修 +${s.repairAmount}/${s.repairIntervalSec ?? 2}s`);
  if (s.droneCapacity) parts.push(`无人机 x${s.droneCapacity}`, `射程 ${s.droneRange ?? 440}`);
  if (s.ramDamageBonus) parts.push(`撞击增伤 +${Math.round(s.ramDamageBonus * 100)}%`, `反伤减免 ${Math.round((s.ramRecoilReduction ?? 0) * 100)}%`);
  if (s.cargoCapacity) parts.push(`货舱 +${s.cargoCapacity}`);
  return parts.join(' · ');
}

function formatModuleCompact(def: ModuleDefinition): string {
  const parts: string[] = [`${def.mass}t`, `HP ${def.maxHp}`];
  parts.push(`电 ${def.powerDelta > 0 ? `+${def.powerDelta}` : def.powerDelta}`);
  if (def.stats.damage) parts.push(`伤 ${def.stats.damage}${def.stats.pelletCount ? `x${def.stats.pelletCount}` : ''}`);
  if (def.stats.shieldMax) parts.push(`盾 +${def.stats.shieldMax}`);
  if (def.stats.repairAmount) parts.push(`修 +${def.stats.repairAmount}`);
  if (def.stats.droneCapacity) parts.push(`机 x${def.stats.droneCapacity}`);
  if (def.stats.ramDamageBonus) parts.push('撞角');
  if (def.stats.thrust) parts.push(`推 +${def.stats.thrust}`);
  if (def.stats.turnRateBonus) parts.push(`转 +${def.stats.turnRateBonus.toFixed(2)}x`);
  if (def.stats.blocksPierce) parts.push('阻穿');
  if (def.stats.heatCapacityBonus) parts.push(`热容 +${def.stats.heatCapacityBonus}`);
  if (def.stats.coolingRateBonus) parts.push(`散 +${def.stats.coolingRateBonus}`);
  if ((def.stats.turretArcDeg ?? 0) >= 360) parts.push('360°');
  if (def.stats.cargoCapacity) parts.push(`舱 +${def.stats.cargoCapacity}`);
  return parts.join(' · ');
}

export class WorkshopView {
  private selectedModuleId: string | null = null;
  private inspectedPlaced: PlacedModule | null = null;
  private mode: 'install' | 'uninstall' = 'install';
  private readonly blueprintPanel = new WorkshopBlueprintPanel();

  focusBlueprint(blueprintId: string): void {
    this.blueprintPanel.focusBlueprint(blueprintId);
  }

  private updateInspector(el: HTMLElement, moduleId: string | null, placed?: PlacedModule, hullTier?: HullTier): void {
    const def = moduleId ? getModuleDef(moduleId) : undefined;
    if (!def) {
      el.innerHTML = `<div class="inspector-empty">悬停或选中左侧仓库模块 / 网格已装模块，即可查看特殊机制、电力消耗与核心数值。</div>`;
      return;
    }
    const powerCls = def.powerDelta > 0 ? 'is-pos' : def.powerDelta < 0 ? 'is-neg' : 'is-zero';
    const powerText = def.powerDelta > 0 ? `电力 +${def.powerDelta}` : def.powerDelta < 0 ? `耗电 ${def.powerDelta}` : '电力 0';
    const maxHp = placed ? getCellMaxHp(placed, hullTier) : def.maxHp;
    const hpNote = placed ? ` · 当前耐久 ${placed.hp}/${maxHp}` : '';
    el.innerHTML = `
      <div class="inspector-head">
        <img class="mod-thumb" src="${getWorkshopModuleIconUrl(def.id)}" alt="" />
        <strong>${def.name}</strong>
        <span class="inspector-cat">${CATEGORY_LABEL[def.category]}</span>
        <span class="inspector-power ${powerCls}">${powerText}</span>
      </div>
      <div class="inspector-desc">${def.description ?? '标准舰载模块。'}</div>
      <div class="inspector-stats">${formatModuleCoreStats(def)}${hpNote}</div>
    `;
  }

  render(
    container: HTMLElement,
    player: PlayerState,
    callbacks: WorkshopCallbacks,
    options: WorkshopRenderOptions = {},
  ): void {
    const hullTier = resolvePlayerHullTier(player);
    const tierSpec = HULL_TIER_SPECS[hullTier];
    const gridRadius = tierSpec.radius;
    const cellSizing = CELL_SIZE_BY_TIER[hullTier];
    const warehouseEntries = Object.entries(player.moduleWarehouse).filter(([, qty]) => qty > 0);
    if (this.selectedModuleId && (player.moduleWarehouse[this.selectedModuleId] ?? 0) <= 0) {
      this.selectedModuleId = null;
    }
    if (!this.selectedModuleId && warehouseEntries.length > 0) {
      this.selectedModuleId = warehouseEntries[0][0];
    }

    const cellMap = new Map<string, PlacedModule>(player.shipCells.map((c) => [`${c.gx},${c.gy}`, c]));
    const validSet = new Set<string>(
      this.selectedModuleId
        ? getValidPlacementCoords(player.shipCells, this.selectedModuleId, gridRadius).map((c) => `${c.gx},${c.gy}`)
        : [],
    );

    const stats = calculateShipStats(player.shipCells);
    const efficiency = getPowerEfficiency(stats.powerBalance);
    const twr = stats.totalMass > 0 ? (stats.totalThrust / stats.totalMass).toFixed(2) : '0.00';
    const usedCargo = getUsedCargoVolume(player.cargo);
    const repairQuote = calculateRepairQuote(player.shipCells, undefined, hullTier);

    container.innerHTML = '';
    this.blueprintPanel.render(
      container,
      player,
      options.stationShopModuleIds ?? [],
      {
        onSaveBlueprint: callbacks.onSaveBlueprint,
        onDeleteBlueprint: callbacks.onDeleteBlueprint,
        onRestoreBlueprint: callbacks.onRestoreBlueprint,
      },
      () => this.render(container, player, callbacks, options),
    );
    const layout = document.createElement('div');
    layout.className = 'workshop-layout';

    const inspector = document.createElement('div');
    inspector.className = 'workshop-inspector';
    const defaultId = this.inspectedPlaced ? this.inspectedPlaced.moduleId : this.selectedModuleId;
    this.updateInspector(inspector, defaultId, this.inspectedPlaced ?? undefined, hullTier);

    // 左栏：模块仓库
    const left = document.createElement('div');
    left.className = 'workshop-panel';
    left.innerHTML = `<h4 class="panel-subtitle">模块仓库 (选中后点绿色格安装)</h4>`;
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
            <img class="mod-thumb" src="${getWorkshopModuleIconUrl(def.id)}" alt="" />
            <span class="mod-name">${def.name}</span>
            <span class="mod-qty">x${qty}</span>
          </div>
          <div class="mod-meta">${formatModuleCompact(def)}</div>
        `;
        btn.addEventListener('mouseenter', () => this.updateInspector(inspector, modId, undefined, hullTier));
        btn.addEventListener('mouseleave', () => {
          const curId = this.inspectedPlaced ? this.inspectedPlaced.moduleId : this.selectedModuleId;
          this.updateInspector(inspector, curId, this.inspectedPlaced ?? undefined, hullTier);
        });
        btn.addEventListener('click', () => {
          this.inspectedPlaced = null;
          this.selectedModuleId = this.selectedModuleId === modId ? null : modId;
          this.mode = 'install';
          this.render(container, player, callbacks, options);
        });
        list.appendChild(btn);
      }
    }
    left.appendChild(list);

    // 中栏：模式切换 + 动态船体拼装网格 + 模块机制详情卡
    const center = document.createElement('div');
    center.className = 'workshop-center';
    const modeBar = document.createElement('div');
    modeBar.className = 'workshop-mode-bar';
    modeBar.innerHTML = `
      <button type="button" class="mode-switch-btn ${this.mode === 'install' ? 'is-active' : ''}" data-mode="install">安装模式</button>
      <button type="button" class="mode-switch-btn ${this.mode === 'uninstall' ? 'is-active is-danger' : ''}" data-mode="uninstall">拆除模式</button>
      <span class="tier-pill">${tierSpec.name} · ${tierSpec.gridSize}×${tierSpec.gridSize}</span>
    `;
    modeBar.querySelectorAll<HTMLButtonElement>('[data-mode]').forEach((btn) => {
      btn.addEventListener('click', () => {
        this.mode = btn.dataset.mode === 'uninstall' ? 'uninstall' : 'install';
        this.render(container, player, callbacks, options);
      });
    });

    const gridHelp = document.createElement('div');
    gridHelp.className = 'grid-help';
    gridHelp.textContent =
      this.mode === 'uninstall'
        ? '拆除模式：点击已装模块即可拆回仓库（核心不可拆）'
        : '点选绿格安装 · 点击已装模块查看详情 · 右键或切拆除模式拆卸';
    const gridScroll = document.createElement('div');
    gridScroll.className = 'workshop-grid-scroll';
    const grid = document.createElement('div');
    grid.className = 'workshop-grid';
    grid.style.setProperty('--grid-size', String(tierSpec.gridSize));
    grid.style.setProperty('--cell-size', `${cellSizing.lg}px`);
    grid.style.setProperty('--cell-size-sm', `${cellSizing.sm}px`);
    grid.addEventListener('contextmenu', (e) => e.preventDefault());

    for (let gy = -gridRadius; gy <= gridRadius; gy++) {
      for (let gx = -gridRadius; gx <= gridRadius; gx++) {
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
          const maxHp = def ? getCellMaxHp(placed, hullTier) : 100;
          const hpPct = def ? Math.round((placed.hp / maxHp) * 100) : 100;
          cellEl.classList.add('is-occupied');
          if (gx === 0 && gy === 0) cellEl.classList.add('is-core');
          else if (this.mode === 'uninstall') cellEl.classList.add('is-removable');
          if (hpPct < 100) cellEl.classList.add('is-damaged');
          cellEl.title = `${def?.name ?? placed.moduleId} (${placed.hp}/${maxHp}) (${gx},${gy})`;
          cellEl.innerHTML = `
            <img class="cell-icon" src="${getWorkshopModuleIconUrl(placed.moduleId)}" alt="${def ? (def.shortCode ?? CATEGORY_SHORT[def.category]) : '?'}" />
            <span class="cell-hp-bar" style="width:${hpPct}%"></span>
          `;
          cellEl.addEventListener('mouseenter', () => this.updateInspector(inspector, placed.moduleId, placed, hullTier));
          cellEl.addEventListener('mouseleave', () => {
            const curId = this.inspectedPlaced ? this.inspectedPlaced.moduleId : this.selectedModuleId;
            this.updateInspector(inspector, curId, this.inspectedPlaced ?? undefined, hullTier);
          });
          cellEl.addEventListener('click', () => {
            if (this.mode === 'uninstall' && (gx !== 0 || gy !== 0)) {
              this.inspectedPlaced = null;
              callbacks.onUninstall(gx, gy);
              return;
            }
            this.inspectedPlaced = placed;
            this.updateInspector(inspector, placed.moduleId, placed, hullTier);
          });
          if (gx !== 0 || gy !== 0) {
            cellEl.addEventListener('contextmenu', (e) => {
              e.preventDefault();
              this.inspectedPlaced = null;
              callbacks.onUninstall(gx, gy);
            });
          }
        } else if (this.mode === 'install' && isValid && this.selectedModuleId) {
          const targetMod = this.selectedModuleId;
          cellEl.classList.add('is-valid');
          cellEl.title = `安装到 (${gx}, ${gy})`;
          cellEl.textContent = '+';
          cellEl.addEventListener('click', () => {
            this.inspectedPlaced = null;
            callbacks.onInstall(gx, gy, targetMod);
          });
        }

        grid.appendChild(cellEl);
      }
    }
    gridScroll.appendChild(grid);
    center.append(modeBar, gridHelp, gridScroll, inspector);

    // 右栏：属性实时预览 & 船体扩容 & 一键维修
    const nextSpec = hullTier < 4 ? HULL_TIER_SPECS[(hullTier + 1) as HullTier] : null;
    const canUpgradeHere = options.canUpgradeHull ?? true;
    const upgradeDisabled = !nextSpec || !canUpgradeHere || player.credits < nextSpec.upgradeCost;
    const upgradeText = !nextSpec
      ? '已达终极无畏规格'
      : !canUpgradeHere
        ? `扩容需停靠主城或私人母港`
        : `扩容至 ${nextSpec.name} (${nextSpec.upgradeCost} CR)`;
    const right = document.createElement('div');
    right.className = 'workshop-panel';
    const extraStats = [
      `<div class="stat-line"><span>机动 / 极速</span><strong>${(stats.turnRateFactor ?? 1).toFixed(2)}x · ${stats.maxSpeed ?? 480}</strong></div>`,
      `<div class="stat-line"><span>热负荷 / 散热</span><strong class="${(stats.weaponHeatMultiplier ?? 1) > 1.2 ? 'text-danger' : 'text-ok'}">${(stats.weaponHeatMultiplier ?? 1).toFixed(2)}x · ${stats.coolingRate ?? 24}/s</strong></div>`,
      stats.maxShield > 0 ? `<div class="stat-line"><span>能量护盾</span><strong class="text-ok">${stats.maxShield} (${stats.shieldRechargeRate}/s)</strong></div>` : '',
      stats.repairPerTick > 0 ? `<div class="stat-line"><span>纳米维修</span><strong class="text-ok">+${stats.repairPerTick} / ${stats.repairIntervalSec}s</strong></div>` : '',
      stats.droneCapacity > 0 ? `<div class="stat-line"><span>无人机编队</span><strong class="text-ok">${Math.min(6, stats.droneCapacity)} 架</strong></div>` : '',
      stats.ramProwCount > 0 ? `<div class="stat-line"><span>重型撞角</span><strong class="text-ok">${stats.ramProwCount} 具 (减伤${Math.round(stats.ramRecoilReduction * 100)}%)</strong></div>` : '',
    ].join('');
    const reactorWarn =
      (stats.adjacentReactorPairs ?? 0) > 0
        ? `<div class="workshop-warn-banner">⚠ 检测到 ${stats.adjacentReactorPairs} 组相邻反应堆，受击可能触发连锁殉爆！建议用装甲隔开</div>`
        : '';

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
        ${extraStats}
      </div>
      ${reactorWarn}
      <div class="repair-box">
        <div class="repair-info">
          <strong>${tierSpec.name}</strong> · ${tierSpec.description}
          ${nextSpec ? `<div style="margin-top:3px;color:#7dd3fc;">下阶：${nextSpec.description}</div>` : ''}
        </div>
        <button type="button" class="action-btn is-upgrade" data-action="upgradeHull" ${upgradeDisabled ? 'disabled' : ''}>
          ${upgradeText}
        </button>
      </div>
      <div class="repair-box">
        <div class="repair-info">
          ${repairQuote.missingHp > 0 ? `受损模块 ${repairQuote.damagedCount} 个（共缺 ${repairQuote.missingHp} 耐久）` : '全船结构完好，无需维修'}
        </div>
        <button type="button" class="action-btn is-repair" data-action="repair" ${repairQuote.missingHp === 0 || player.credits < repairQuote.totalCost ? 'disabled' : ''}>
          ${repairQuote.missingHp > 0 ? `一键维修 (${repairQuote.totalCost} CR)` : '结构完好'}
        </button>
      </div>
    `;
    right.querySelector('[data-action="upgradeHull"]')?.addEventListener('click', callbacks.onUpgradeHull);
    right.querySelector('[data-action="repair"]')?.addEventListener('click', callbacks.onRepair);

    layout.append(left, center, right);
    container.appendChild(layout);
  }
}
