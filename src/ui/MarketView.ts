import {
  buyCommodity,
  getCommodityCatalog,
  getCommodityPrice,
  sellCommodity,
} from '../core/economy';
import { getModuleCatalog } from '../core/shipGrid';
import type { PlayerState, StationState } from '../core/types';
import { buyModuleFromShop } from '../core/workshop';

export interface MarketSyncCallbacks {
  onMutated: (
    nextPlayer: PlayerState,
    nextStation: StationState,
    toast: { message: string; level: 'info' | 'success' },
  ) => void;
  onError: (message: string) => void;
}

function translateTradeError(reason?: string): string {
  switch (reason) {
    case 'insufficient_credits':
      return '金币不足';
    case 'insufficient_cargo_space':
      return '货舱剩余空间不足';
    case 'insufficient_station_stock':
      return '空间站库存不足';
    case 'insufficient_player_cargo':
      return '飞船货舱数量不足';
    default:
      return '无法完成交易';
  }
}

export function renderMarketTab(
  container: HTMLElement,
  player: PlayerState,
  station: StationState,
  callbacks: MarketSyncCallbacks,
): void {
  const table = document.createElement('div');
  table.className = 'market-list';

  for (const item of getCommodityCatalog()) {
    const quote = getCommodityPrice(station, item.id);
    const owned = player.cargo[item.id] ?? 0;
    const trend =
      quote.multiplier >= 1.35
        ? { label: '紧缺高价', cls: 'is-surge' }
        : quote.multiplier <= 0.75
          ? { label: '过剩低价', cls: 'is-drop' }
          : { label: '供需平稳', cls: 'is-flat' };

    const row = document.createElement('div');
    row.className = 'market-row';
    row.innerHTML = `
      <div class="market-info">
        <div class="market-title">
          <span class="mod-dot" style="background:${item.color}"></span>
          <strong>${item.name}</strong>
          <span class="trend-badge ${trend.cls}">${trend.label} (${quote.multiplier.toFixed(2)}x)</span>
          ${item.illegal ? '<span class="illegal-tag">违禁</span>' : ''}
        </div>
        <div class="market-desc">${item.description}</div>
      </div>
      <div class="market-numbers">
        <div>库存 <strong>${quote.stationInventory}</strong> / ${quote.targetInventory}</div>
        <div>单价 <strong class="price-val">${quote.unitPrice} CR</strong></div>
        <div>持有 <strong>${owned}</strong></div>
      </div>
      <div class="market-actions">
        <button type="button" class="action-btn" data-act="buy1" ${quote.stationInventory < 1 ? 'disabled' : ''}>买 1</button>
        <button type="button" class="action-btn" data-act="buy5" ${quote.stationInventory < 5 ? 'disabled' : ''}>买 5</button>
        <button type="button" class="action-btn is-sell" data-act="sell1" ${owned < 1 ? 'disabled' : ''}>卖 1</button>
        <button type="button" class="action-btn is-sell" data-act="sellAll" ${owned < 1 ? 'disabled' : ''}>全卖</button>
      </div>
    `;

    const handleBuy = (qty: number) => {
      const res = buyCommodity(player, station, item.id, qty);
      if (!res.success) return callbacks.onError(translateTradeError(res.reason));
      callbacks.onMutated(res.playerState, res.stationState, {
        message: `买入 ${qty} ${item.name} (-${res.totalPrice} CR)`,
        level: 'info',
      });
    };

    const handleSell = (qty: number) => {
      const res = sellCommodity(player, station, item.id, qty);
      if (!res.success) return callbacks.onError(translateTradeError(res.reason));
      callbacks.onMutated(res.playerState, res.stationState, {
        message: `卖出 ${qty} ${item.name} (+${res.totalPrice} CR)`,
        level: 'success',
      });
    };

    row.querySelector('[data-act="buy1"]')?.addEventListener('click', () => handleBuy(1));
    row.querySelector('[data-act="buy5"]')?.addEventListener('click', () => handleBuy(5));
    row.querySelector('[data-act="sell1"]')?.addEventListener('click', () => handleSell(1));
    row.querySelector('[data-act="sellAll"]')?.addEventListener('click', () => handleSell(owned));
    table.appendChild(row);
  }

  container.innerHTML = '';
  container.appendChild(table);
}

export function renderShopTab(
  container: HTMLElement,
  player: PlayerState,
  station: StationState,
  callbacks: MarketSyncCallbacks,
): void {
  const grid = document.createElement('div');
  grid.className = 'shop-grid';

  for (const def of getModuleCatalog()) {
    if (def.category === 'core') continue;
    const owned = player.moduleWarehouse[def.id] ?? 0;
    const card = document.createElement('div');
    card.className = 'shop-card';
    card.innerHTML = `
      <div class="shop-card-top">
        <span class="mod-dot" style="background:${def.color}"></span>
        <strong>${def.name}</strong>
        <span class="shop-owned">仓库 x${owned}</span>
      </div>
      <div class="shop-card-stats">
        质量 ${def.mass}t · 耐久 ${def.maxHp} · 电力 ${def.powerDelta > 0 ? '+' : ''}${def.powerDelta}
        ${def.stats.thrust ? ` · 推力 +${def.stats.thrust}` : ''}
        ${def.stats.damage ? ` · 伤害 ${def.stats.damage}` : ''}
        ${def.stats.cargoCapacity ? ` · 货舱 +${def.stats.cargoCapacity}` : ''}
      </div>
      <div class="shop-card-footer">
        <span class="price-val">${def.cost} CR</span>
        <button type="button" class="action-btn" ${player.credits < def.cost ? 'disabled' : ''}>购买放入仓库</button>
      </div>
    `;
    card.querySelector('button')?.addEventListener('click', () => {
      const res = buyModuleFromShop(player, def.id);
      if (!res.success) return callbacks.onError('金币不足，无法购买模块');
      callbacks.onMutated(res.playerState, station, {
        message: `已购买 ${def.name} 放入仓库`,
        level: 'success',
      });
    });
    grid.appendChild(card);
  }

  container.innerHTML = '';
  container.appendChild(grid);
}
