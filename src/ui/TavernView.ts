import { eventBus } from '../core/eventBus';
import { getBlueprintCatalog, getModuleDef } from '../core/shipGrid';
import {
  calculateWingmanRepairQuote,
  dismissWingman,
  ensureStationHirePool,
  getMaxWingmenForPlayer,
  hireWingman,
  repairWingman,
} from '../core/tavern';
import type { PlayerBaseState, PlayerState, StationState, WingmanPersonality } from '../core/types';
import { resolvePlayerHullTier } from '../core/workshop';
import type { MarketSyncCallbacks } from './MarketView';

const PERSONALITY_LABEL: Record<WingmanPersonality, string> = {
  aggressive: '激进突击',
  defensive: '稳健护卫',
  scavenger: '战地拾荒',
};

export function renderTavernTab(
  container: HTMLElement,
  player: PlayerState,
  station: StationState,
  callbacks: MarketSyncCallbacks,
  playerBase?: PlayerBaseState | null,
): void {
  const normalizedStation = ensureStationHirePool(station);
  const wingmen = player.wingmen ?? [];
  const maxWingmen = getMaxWingmenForPlayer(player, playerBase);
  const hullTier = resolvePlayerHullTier(player);
  const pool = normalizedStation.hirePool ?? [];
  const blueprints = new Map(getBlueprintCatalog().map((b) => [b.id, b.name]));

  const wrap = document.createElement('div');
  wrap.className = 'market-list';

  const rosterTitle = document.createElement('h3');
  rosterTitle.style.cssText = 'margin:0 0 6px;font-size:13px;color:#38bdf8;';
  const baseBonusNote = playerBase?.claimed ? `（含母港指挥加成 +${playerBase.level}）` : ' · 占领并升级私人母港或升级船坞执照可继续扩容';
  rosterTitle.textContent = `现役僚机编队 (${wingmen.length} / ${maxWingmen}) · 执照 T${hullTier}${baseBonusNote} · 与当前驾驶船体大小无关`;
  wrap.appendChild(rosterTitle);

  if (wingmen.length === 0) {
    const empty = document.createElement('div');
    empty.className = 'market-desc';
    empty.style.marginBottom = '12px';
    empty.textContent = '暂无现役僚机，可在下方酒馆雇佣池招募飞行员协助护航作战。';
    wrap.appendChild(empty);
  } else {
    for (const wm of wingmen) {
      const quote = calculateWingmanRepairQuote(wm);
      const core = wm.shipCells.find((c) => c.gx === 0 && c.gy === 0);
      const coreMax = core ? (getModuleDef(core.moduleId)?.maxHp ?? 100) : 100;
      const row = document.createElement('div');
      row.className = 'market-row';
      row.innerHTML = `
        <div class="market-info">
          <div class="market-title">
            <strong>${wm.callsign}</strong>
            <span class="trend-badge is-flat">${PERSONALITY_LABEL[wm.personality]}</span>
            <span class="shop-owned">${blueprints.get(wm.blueprintId) ?? wm.blueprintId}</span>
          </div>
          <div class="market-desc">模块 ${wm.shipCells.length} · 核心 ${core?.hp ?? 0}/${coreMax} · 士气 ${Math.round(wm.morale)}% · 周期维护 ${wm.upkeepCost} CR</div>
        </div>
        <div class="market-actions">
          <button type="button" class="action-btn" data-act="repair" ${quote.missingHp === 0 || player.credits < quote.totalCost ? 'disabled' : ''}>
            ${quote.missingHp === 0 ? '完好' : `维修 (-${quote.totalCost} CR)`}
          </button>
          <button type="button" class="action-btn is-sell" data-act="dismiss">解雇</button>
        </div>
      `;
      row.querySelector('[data-act="repair"]')?.addEventListener('click', () => {
        const res = repairWingman(player, wm.id);
        if (!res.success) return callbacks.onError('金币不足或僚机无需维修');
        callbacks.onMutated(res.playerState, normalizedStation, { message: `已修复 ${wm.callsign} (-${res.repairCost} CR)`, level: 'success' });
      });
      row.querySelector('[data-act="dismiss"]')?.addEventListener('click', () => {
        const res = dismissWingman(player, wm.id);
        if (!res.removed) return;
        callbacks.onMutated(res.playerState, normalizedStation, { message: `已解雇僚机 ${wm.callsign}`, level: 'info' });
      });
      wrap.appendChild(row);
    }
  }

  const poolTitle = document.createElement('h3');
  poolTitle.style.cssText = 'margin:12px 0 6px;font-size:13px;color:#fbbf24;';
  poolTitle.textContent = '空间站酒馆雇佣池';
  wrap.appendChild(poolTitle);

  if (pool.length === 0) {
    const emptyPool = document.createElement('div');
    emptyPool.className = 'market-desc';
    emptyPool.textContent = '当前空间站酒馆暂时无人待雇，请稍后再来或前往其他空间站。';
    wrap.appendChild(emptyPool);
  } else {
    for (const cand of pool) {
      const disabled = wingmen.length >= maxWingmen || player.credits < cand.hireCost;
      const row = document.createElement('div');
      row.className = 'market-row';
      row.innerHTML = `
        <div class="market-info">
          <div class="market-title">
            <strong>${cand.callsign}</strong>
            <span class="trend-badge is-flat">${PERSONALITY_LABEL[cand.personality]}</span>
            <span class="shop-owned">${blueprints.get(cand.blueprintId) ?? cand.blueprintId}</span>
          </div>
          <div class="market-desc">雇佣费 ${cand.hireCost} CR · 每周期薪金 ${cand.upkeepCost} CR</div>
        </div>
        <div class="market-actions">
          <button type="button" class="action-btn" data-act="hire" ${disabled ? 'disabled' : ''}>雇佣入队</button>
        </div>
      `;
      row.querySelector('[data-act="hire"]')?.addEventListener('click', () => {
        const res = hireWingman(player, normalizedStation, cand.id, playerBase);
        if (!res.success) {
          const msg = res.reason === 'roster_full' ? `当前指挥编制仅支持最多 ${maxWingmen} 架僚机` : '金币不足，无法雇佣';
          return callbacks.onError(msg);
        }
        if (res.hired) eventBus.emit('wingman:hired', { wingmanId: res.hired.id });
        callbacks.onMutated(res.playerState, res.stationState, { message: `已雇佣 ${cand.callsign} 加入护航编队`, level: 'success' });
      });
      wrap.appendChild(row);
    }
  }

  container.innerHTML = '';
  container.appendChild(wrap);
}
