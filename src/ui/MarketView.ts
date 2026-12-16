import {
  TRADE_CHARTER_COST,
  TYCOON_REQUIRED_CHARTERS,
  buyStationTradeCharter,
} from '../core/ambitions';
import {
  buyCommodity,
  getCommodityCatalog,
  getCommodityPrice,
  getFactions,
  sellCommodity,
} from '../core/economy';
import { eventBus } from '../core/eventBus';
import { PLAYER_BASE_FACTION_ID } from '../core/playerBase';
import { getTradePactModifiers } from '../core/playerDiplomacy';
import type { PlayerState, StationState } from '../core/types';
import { buyModuleFromShop, getStationShopModules } from '../core/workshop';
import { getWorkshopModuleIconUrl } from './WorkshopModuleIcon';
import { formatModuleCoreStats } from './WorkshopView';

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
  simTimeSec = 0,
): void {
  const table = document.createElement('div');
  table.className = 'market-list';
  const tradeMods = getTradePactModifiers(player, station.factionId, simTimeSec);

  for (const item of getCommodityCatalog()) {
    const quote = getCommodityPrice(station, item.id);
    const buyPrice = Math.max(1, Math.round(quote.unitPrice * tradeMods.buyMultiplier));
    const sellPrice = Math.max(1, Math.round(quote.unitPrice * tradeMods.sellMultiplier));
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
        <div>买/卖 <strong class="price-val">${buyPrice}${sellPrice !== buyPrice ? ` / ${sellPrice}` : ''} CR</strong></div>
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
      const res = buyCommodity(player, station, item.id, qty, { simTimeSec });
      if (!res.success) return callbacks.onError(translateTradeError(res.reason));
      eventBus.emit('trade:completed', {
        stationId: station.id, commodityId: item.id, side: 'buy', quantity: qty, totalPrice: res.totalPrice,
      });
      callbacks.onMutated(res.playerState, res.stationState, {
        message: `买入 ${qty} ${item.name} (-${res.totalPrice} CR)`,
        level: 'info',
      });
    };

    const handleSell = (qty: number) => {
      const res = sellCommodity(player, station, item.id, qty, { simTimeSec });
      if (!res.success) return callbacks.onError(translateTradeError(res.reason));
      eventBus.emit('trade:completed', {
        stationId: station.id, commodityId: item.id, side: 'sell', quantity: qty, totalPrice: res.totalPrice,
      });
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
  if (station.factionId !== 'black_market' && station.factionId !== PLAYER_BASE_FACTION_ID) {
    const ownedCharters = player.tradeCharterStationIds ?? [];
    const hasCharter = ownedCharters.includes(station.id);
    const charterBanner = document.createElement('div');
    charterBanner.className = 'shop-faction-banner';
    charterBanner.innerHTML = `
      <div>
        <strong>星域贸易特许权 (${ownedCharters.length}/${TYCOON_REQUIRED_CHARTERS})</strong>
        <span style="margin-left:8px;">${hasCharter ? '已买断本站贸易特许权（星际大财阀路线推进中）' : '商业终局路线：买断 3 座空间站贸易特许权并积累 15,000 CR 总资产'}</span>
      </div>
      <button type="button" class="action-btn" data-act="buyCharter" ${hasCharter || player.credits < TRADE_CHARTER_COST ? 'disabled' : ''}>
        ${hasCharter ? '✓ 已买断特许权' : `购买特许权 (-${TRADE_CHARTER_COST} CR)`}
      </button>
    `;
    charterBanner.querySelector('[data-act="buyCharter"]')?.addEventListener('click', () => {
      const res = buyStationTradeCharter(player, station);
      if (!res.success) return callbacks.onError(res.reason === 'already_owned' ? '本站贸易特许权已买断' : '金币不足，无法购买特许权');
      callbacks.onMutated(res.playerState, station, {
        message: `已买断【${station.name}】贸易特许权 (-${res.cost} CR)`,
        level: 'success',
      });
    });
    container.appendChild(charterBanner);
  }
  if (tradeMods.hasTradePact) {
    const pactBanner = document.createElement('div');
    pactBanner.className = 'shop-faction-banner';
    pactBanner.style.borderColor = '#4ade80';
    pactBanner.innerHTML = `<span><strong>✓ 贸易协定生效中</strong> · 本派系商品买入 -10% / 卖出 +8% · 配件商店享 9 折</span>`;
    container.appendChild(pactBanner);
  }
  container.appendChild(table);
}

export function renderShopTab(
  container: HTMLElement,
  player: PlayerState,
  station: StationState,
  callbacks: MarketSyncCallbacks,
  simTimeSec = 0,
): void {
  const faction = getFactions().find((f) => f.id === station.factionId);
  const { modules, specialtyIds } = getStationShopModules(station.factionId, undefined, undefined, station);
  const tradeMods = getTradePactModifiers(player, station.factionId, simTimeSec);
  const discountPct = Math.round((1 - tradeMods.moduleDiscount) * 100);
  const roleLabel =
    station.stationType === 'outpost' ? '军工军械库' : station.stationType === 'industry' ? '产业补给站' : '主城船坞';

  const banner = document.createElement('div');
  banner.className = 'shop-faction-banner';
  const specialtyNames = modules.filter((m) => specialtyIds.has(m.id)).map((m) => m.name);
  banner.innerHTML = `
    <strong>${faction?.name ?? station.factionId} · ${roleLabel}</strong>
    <span>${specialtyNames.length > 0 ? `本据点特供流派模块：${specialtyNames.join(' · ')}` : '供应基础通用模块（高级特供请前往军工前哨）'}${discountPct > 0 ? ` · 当前享 ${100 - discountPct} 折优惠` : ''}</span>
  `;

  const grid = document.createElement('div');
  grid.className = 'shop-grid';

  for (const def of modules) {
    const owned = player.moduleWarehouse[def.id] ?? 0;
    const isSpec = specialtyIds.has(def.id);
    const unitCost = Math.max(1, Math.round(def.cost * tradeMods.moduleDiscount));
    const powerText = def.powerDelta > 0 ? `+${def.powerDelta}` : String(def.powerDelta);
    const card = document.createElement('div');
    card.className = `shop-card ${isSpec ? 'is-specialty' : ''}`;
    card.innerHTML = `
      <div class="shop-card-top">
        <img class="mod-thumb" src="${getWorkshopModuleIconUrl(def.id)}" alt="" />
        <strong>${def.name}</strong>
        ${isSpec ? '<span class="specialty-tag">派系特供</span>' : ''}
        <span class="shop-owned">仓库 x${owned}</span>
      </div>
      <div class="shop-card-desc">${def.description ?? ''}</div>
      <div class="shop-card-stats">
        电力 ${powerText} · ${formatModuleCoreStats(def)}
      </div>
      <div class="shop-card-footer">
        <span class="price-val">${unitCost} CR${unitCost < def.cost ? ` <del style="color:#64748b">${def.cost}</del>` : ''}</span>
        <button type="button" class="action-btn" ${player.credits < unitCost ? 'disabled' : ''}>购买放入仓库</button>
      </div>
    `;
    card.querySelector('button')?.addEventListener('click', () => {
      const res = buyModuleFromShop(player, def.id, undefined, { discountMultiplier: tradeMods.moduleDiscount });
      if (!res.success) return callbacks.onError('金币不足，无法购买模块');
      callbacks.onMutated(res.playerState, station, {
        message: `已购买 ${def.name} 放入仓库`,
        level: 'success',
      });
    });
    grid.appendChild(card);
  }

  container.innerHTML = '';
  container.append(banner, grid);
}
