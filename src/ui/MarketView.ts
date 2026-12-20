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
import {
  type StandardBlueprintDef,
  buyStandardBlueprint,
  getStandardBlueprintsForStation,
  hasUnlockedStandardBlueprint,
} from '../core/standardBlueprints';
import type { PlayerState, StationState } from '../core/types';
import { buyModuleFromShop, getStationShopModules, resolvePlayerHullTier } from '../core/workshop';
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

function renderStandardMiniPreview(bp: StandardBlueprintDef): string {
  let maxCoord = 2;
  for (const c of bp.cells) maxCoord = Math.max(maxCoord, Math.abs(c.gx), Math.abs(c.gy));
  const r = Math.min(5, Math.max(2, maxCoord));
  const size = r * 2 + 1;
  const map = new Map(bp.cells.map((c) => [`${c.gx},${c.gy}`, c.moduleId]));
  const out: string[] = [];
  for (let gy = -r; gy <= r; gy++) {
    for (let gx = -r; gx <= r; gx++) {
      const mod = map.get(`${gx},${gy}`);
      const cls = !mod ? '' : gx === 0 && gy === 0 ? 'is-core' : mod.startsWith('weapon_') ? 'is-weapon' : mod.startsWith('thruster_') ? 'is-thruster' : 'is-hull';
      out.push(`<span class="bp-shop-cell ${cls}"></span>`);
    }
  }
  return `<div class="bp-shop-mini-grid" style="--bp-size:${size}">${out.join('')}</div>`;
}

export function renderShopTab(
  container: HTMLElement,
  player: PlayerState,
  station: StationState,
  callbacks: MarketSyncCallbacks,
  simTimeSec = 0,
  onJumpToBlueprint?: (blueprintId: string) => void,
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

  const blueprints = getStandardBlueprintsForStation(station.factionId, station.stationType);
  const playerTier = resolvePlayerHullTier(player);
  const bpSection = document.createElement('section');
  bpSection.className = 'bp-shop-section';
  bpSection.innerHTML = `
    <div class="bp-shop-head">
      <strong>📐 制式舰船图纸（懒人一键成型 · 买后可在工坊直接补齐装配）</strong>
      <span>当前船体等级：T${playerTier}</span>
    </div>
  `;
  const bpGrid = document.createElement('div');
  bpGrid.className = 'bp-shop-grid';

  for (const bp of blueprints) {
    const owned = hasUnlockedStandardBlueprint(player, bp.id);
    const unitCost = Math.max(1, Math.round(bp.cost * tradeMods.moduleDiscount));
    const needUpgrade = bp.requiredTier > playerTier;
    const card = document.createElement('div');
    card.className = `bp-shop-card ${owned ? 'is-owned' : ''}`;
    card.innerHTML = `
      <div class="bp-shop-top">
        ${renderStandardMiniPreview(bp)}
        <div class="bp-shop-meta">
          <div class="bp-shop-title">
            <strong>${bp.name}</strong>
            <span class="bp-shop-role">${bp.roleTag}</span>
            <span class="bp-shop-tier ${needUpgrade ? 'is-warn' : ''}">需 T${bp.requiredTier} · ${bp.cells.length} 格</span>
          </div>
          <div class="shop-card-desc">${bp.description}</div>
        </div>
      </div>
      <div class="shop-card-footer">
        <span class="price-val">${owned ? '✓ 已录入蓝图库' : `${unitCost} CR`}${!owned && unitCost < bp.cost ? ` <del style="color:#64748b">${bp.cost}</del>` : ''}</span>
        <button type="button" class="action-btn ${owned ? 'is-bp-owned' : ''}" ${!owned && player.credits < unitCost ? 'disabled' : ''}>
          ${owned ? '前往工坊一键装配 →' : `购买图纸 (${unitCost} CR)`}
        </button>
      </div>
    `;
    card.querySelector('button')?.addEventListener('click', () => {
      if (owned) {
        onJumpToBlueprint?.(bp.id);
        return;
      }
      const res = buyStandardBlueprint(player, bp.id, { discountMultiplier: tradeMods.moduleDiscount });
      if (!res.success || !res.blueprint) {
        return callbacks.onError(res.reason === 'already_owned' ? '已拥有该制式图纸' : '金币不足，无法购买图纸');
      }
      callbacks.onMutated(res.playerState, station, {
        message: `已购买制式图纸「${bp.name}」，可前往拼船工坊一键装配！`,
        level: 'success',
      });
    });
    bpGrid.appendChild(card);
  }
  bpSection.appendChild(bpGrid);

  container.innerHTML = '';
  container.append(banner, grid);
  if (blueprints.length > 0) container.appendChild(bpSection);
}
