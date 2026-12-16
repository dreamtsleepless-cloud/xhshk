import { getCommodityCatalog } from '../core/economy';
import {
  BASE_CLAIM_COST,
  BASE_CONVOY_PAYOUT_BY_LEVEL,
  BASE_MAX_LEVEL,
  BASE_UPGRADE_COSTS,
  claimPlayerBase,
  depositCargoToBase,
  depositModuleToBase,
  renamePlayerBase,
  toggleBaseAutoConvoy,
  upgradePlayerBase,
  withdrawCargoFromBase,
  withdrawModuleFromBase,
} from '../core/playerBase';
import { calculateShipStats, getModuleDef } from '../core/shipGrid';
import type { PlayerBaseState, PlayerState } from '../core/types';

export interface BaseConsoleCallbacks {
  onMutated: (
    nextPlayer: PlayerState,
    nextBase: PlayerBaseState,
    toast: { message: string; level: 'info' | 'success' | 'warning' },
  ) => void;
  onError: (message: string) => void;
}

export function renderBaseConsoleTab(
  container: HTMLElement,
  player: PlayerState,
  base: PlayerBaseState,
  callbacks: BaseConsoleCallbacks,
): void {
  const wrap = document.createElement('div');
  wrap.className = 'market-list';

  if (!base.claimed) {
    const card = document.createElement('div');
    card.className = 'shop-faction-banner';
    card.style.cssText = 'flex-direction:column;align-items:flex-start;gap:10px;';
    const canClaim = base.garrisonCleared && player.credits >= BASE_CLAIM_COST;
    card.innerHTML = `
      <strong>${base.name}（无主废弃前哨）</strong>
      <span>${base.garrisonCleared ? '海盗守军已肃清！可立即注资修复并宣布主权，成为第 4 势力私人母港。' : '警告：附近仍有海盗守军盘踞，请先肃清全部守军后再来占领！'}</span>
      <div style="display:flex;gap:8px;align-items:center;flex-wrap:wrap;width:100%;">
        <input type="text" data-field="claimName" value="星海私人母港" maxlength="18" style="padding:6px 10px;border-radius:6px;border:1px solid rgba(56,189,248,0.4);background:#0f172a;color:#f8fafc;font-size:13px;" />
        <button type="button" class="action-btn" data-act="claim" ${canClaim ? '' : 'disabled'}>修复并占领 (-${BASE_CLAIM_COST} CR)</button>
      </div>
    `;
    card.querySelector('[data-act="claim"]')?.addEventListener('click', () => {
      const input = card.querySelector<HTMLInputElement>('[data-field="claimName"]');
      const res = claimPlayerBase(player, base, input?.value);
      if (!res.success) {
        return callbacks.onError(res.reason === 'garrison_active' ? '请先击毁前哨周围的海盗守军' : '金币不足 3500 CR');
      }
      callbacks.onMutated(res.playerState, res.baseState, { message: `占领成功！【${res.baseState.name}】已接入玩家势力防御网`, level: 'success' });
    });
    wrap.appendChild(card);
    container.innerHTML = '';
    container.appendChild(wrap);
    return;
  }

  const nextCost = BASE_UPGRADE_COSTS[base.level + 1];
  const payout = BASE_CONVOY_PAYOUT_BY_LEVEL[base.level] ?? 480;
  const convoyInfo = base.activeConvoy
    ? base.activeConvoy.distressActive
      ? `⚠ 遭袭求救中（前往 ${base.activeConvoy.targetStationName}）`
      : `${base.activeConvoy.returning ? '返航中' : `前往 ${base.activeConvoy.targetStationName}`}（分红 +${base.activeConvoy.payoutCredits} CR）`
    : base.autoConvoyEnabled
      ? '待命中，即将自动发船'
      : '已暂停派遣';

  const ops = document.createElement('div');
  ops.className = 'shop-faction-banner';
  ops.style.cssText = 'flex-direction:column;align-items:stretch;gap:10px;';
  ops.innerHTML = `
    <div style="display:flex;justify-content:space-between;align-items:center;gap:8px;flex-wrap:wrap;">
      <strong style="color:#5eead4;">★ 运营控制台 · Lv.${base.level}/${BASE_MAX_LEVEL}</strong>
      <span style="color:#fde047;">累计被动分红 ${base.totalDividendEarned} CR · 停靠免费缓慢维修中</span>
    </div>
    <div style="display:flex;gap:8px;align-items:center;flex-wrap:wrap;">
      <input type="text" data-field="rename" value="${base.name}" maxlength="18" style="padding:5px 9px;border-radius:6px;border:1px solid rgba(20,184,166,0.45);background:#0f172a;color:#f8fafc;font-size:12px;" />
      <button type="button" class="action-btn" data-act="rename">基地改名</button>
      ${nextCost ? `<button type="button" class="action-btn" data-act="upgrade" ${player.credits < nextCost ? 'disabled' : ''}>升级 Lv.${base.level + 1} (-${nextCost} CR)</button>` : '<span class="trend-badge is-flat">已满级</span>'}
      <button type="button" class="action-btn" data-act="toggleConvoy">${base.autoConvoyEnabled ? '⏸ 暂停自有商队' : '▶ 派遣自有商队'}</button>
    </div>
    <div class="market-desc">商队状态：${convoyInfo} · 当前每趟分红 ${payout} CR</div>
  `;
  ops.querySelector('[data-act="rename"]')?.addEventListener('click', () => {
    const val = ops.querySelector<HTMLInputElement>('[data-field="rename"]')?.value ?? '';
    const nextBase = renamePlayerBase(base, val);
    callbacks.onMutated(player, nextBase, { message: `母港已更名为【${nextBase.name}】`, level: 'info' });
  });
  ops.querySelector('[data-act="upgrade"]')?.addEventListener('click', () => {
    const res = upgradePlayerBase(player, base);
    if (!res.success) return callbacks.onError('金币不足，无法升级基地');
    callbacks.onMutated(res.playerState, res.baseState, { message: `母港升级至 Lv.${res.baseState.level}！商队分红提升`, level: 'success' });
  });
  ops.querySelector('[data-act="toggleConvoy"]')?.addEventListener('click', () => {
    const nextBase = toggleBaseAutoConvoy(base);
    callbacks.onMutated(player, nextBase, { message: nextBase.autoConvoyEnabled ? '已启用自有商队自动跑商' : '已暂停自有商队派遣', level: 'info' });
  });
  wrap.appendChild(ops);

  const cargoCap = calculateShipStats(player.shipCells).cargoCapacity;
  const cargoHeader = document.createElement('h3');
  cargoHeader.style.cssText = 'margin:10px 0 4px;font-size:13px;color:#5eead4;';
  cargoHeader.textContent = '私人免费仓库 · 商品存取';
  wrap.appendChild(cargoHeader);

  for (const item of getCommodityCatalog()) {
    const onShip = player.cargo[item.id] ?? 0;
    const inBase = base.storedCargo[item.id] ?? 0;
    const row = document.createElement('div');
    row.className = 'market-row';
    row.innerHTML = `
      <div class="market-info"><div class="market-title"><span class="mod-dot" style="background:${item.color}"></span><strong>${item.name}</strong></div></div>
      <div class="market-numbers"><div>船舱 <strong>${onShip}</strong></div><div>基地库存 <strong>${inBase}</strong></div></div>
      <div class="market-actions">
        <button type="button" class="action-btn" data-act="dep1" ${onShip < 1 ? 'disabled' : ''}>存入 1</button>
        <button type="button" class="action-btn" data-act="depAll" ${onShip < 1 ? 'disabled' : ''}>全存</button>
        <button type="button" class="action-btn is-sell" data-act="wd1" ${inBase < 1 ? 'disabled' : ''}>取出 1</button>
      </div>
    `;
    row.querySelector('[data-act="dep1"]')?.addEventListener('click', () => {
      const res = depositCargoToBase(player, base, item.id, 1);
      if (res.success) callbacks.onMutated(res.playerState, res.baseState, { message: `存入 ${item.name} x1`, level: 'info' });
    });
    row.querySelector('[data-act="depAll"]')?.addEventListener('click', () => {
      const res = depositCargoToBase(player, base, item.id, onShip);
      if (res.success) callbacks.onMutated(res.playerState, res.baseState, { message: `已存入全部 ${item.name}`, level: 'info' });
    });
    row.querySelector('[data-act="wd1"]')?.addEventListener('click', () => {
      const res = withdrawCargoFromBase(player, base, item.id, 1, cargoCap);
      if (!res.success) return callbacks.onError('飞船货舱空间不足');
      callbacks.onMutated(res.playerState, res.baseState, { message: `取出 ${item.name} x1`, level: 'info' });
    });
    wrap.appendChild(row);
  }

  const modHeader = document.createElement('h3');
  modHeader.style.cssText = 'margin:10px 0 4px;font-size:13px;color:#fbbf24;';
  modHeader.textContent = '私人免费仓库 · 模块寄存';
  wrap.appendChild(modHeader);
  const allModIds = new Set([...Object.keys(player.moduleWarehouse), ...Object.keys(base.storedModules)]);
  if (allModIds.size === 0) {
    const empty = document.createElement('div');
    empty.className = 'market-desc';
    empty.textContent = '暂无可存取模块。';
    wrap.appendChild(empty);
  } else {
    for (const modId of allModIds) {
      const onShip = player.moduleWarehouse[modId] ?? 0;
      const inBase = base.storedModules[modId] ?? 0;
      if (onShip === 0 && inBase === 0) continue;
      const def = getModuleDef(modId);
      const row = document.createElement('div');
      row.className = 'market-row';
      row.innerHTML = `
        <div class="market-info"><div class="market-title"><strong>${def?.name ?? modId}</strong></div></div>
        <div class="market-numbers"><div>船上仓库 <strong>${onShip}</strong></div><div>基地仓库 <strong>${inBase}</strong></div></div>
        <div class="market-actions">
          <button type="button" class="action-btn" data-act="mdep" ${onShip < 1 ? 'disabled' : ''}>存 1</button>
          <button type="button" class="action-btn is-sell" data-act="mwd" ${inBase < 1 ? 'disabled' : ''}>取 1</button>
        </div>
      `;
      row.querySelector('[data-act="mdep"]')?.addEventListener('click', () => {
        const res = depositModuleToBase(player, base, modId, 1);
        if (res.success) callbacks.onMutated(res.playerState, res.baseState, { message: `模块已存入母港仓库`, level: 'info' });
      });
      row.querySelector('[data-act="mwd"]')?.addEventListener('click', () => {
        const res = withdrawModuleFromBase(player, base, modId, 1);
        if (res.success) callbacks.onMutated(res.playerState, res.baseState, { message: `模块已取回随船仓库`, level: 'info' });
      });
      wrap.appendChild(row);
    }
  }

  container.innerHTML = '';
  container.appendChild(wrap);
}
