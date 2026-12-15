import { getFactions } from '../core/economy';
import { eventBus } from '../core/eventBus';
import {
  MAX_ACTIVE_MISSIONS,
  abandonMission,
  acceptMission,
  claimMissionReward,
  ensureStationMissionBoard,
} from '../core/missions';
import { getModuleDef } from '../core/shipGrid';
import type { ActiveMission, MissionKind, MissionOffer, PlayerState, StationState } from '../core/types';
import type { MarketSyncCallbacks } from './MarketView';

const KIND_LABEL: Record<MissionKind, string> = {
  bounty_hunt: '通缉猎杀',
  urgent_delivery: '加急运货',
  warzone_clear: '战区清剿',
};

function formatReward(offer: MissionOffer): string {
  const parts = [`+${offer.reward.credits} CR`, `好感 +${offer.reward.reputation}`];
  if (offer.reward.bonusModuleId) {
    const modName = getModuleDef(offer.reward.bonusModuleId)?.name ?? offer.reward.bonusModuleId;
    parts.push(`模块「${modName}」`);
  }
  return parts.join(' · ');
}

function getClaimLabel(m: ActiveMission, station: StationState, simTimeSec: number): { canClaim: boolean; label: string } {
  if (m.status === 'expired' || (m.kind === 'urgent_delivery' && m.expiresAtSec !== undefined && simTimeSec > m.expiresAtSec)) {
    return { canClaim: false, label: '已超时' };
  }
  if (m.kind === 'urgent_delivery') {
    if (station.id !== m.targetStationId) return { canClaim: false, label: '非目标站' };
    return { canClaim: true, label: '交付领赏' };
  }
  return m.status === 'ready_to_claim' ? { canClaim: true, label: '领取赏金' } : { canClaim: false, label: `进行中 ${m.progress}/${m.goal}` };
}

export function renderBountyTab(
  container: HTMLElement,
  player: PlayerState,
  station: StationState,
  allStations: readonly StationState[],
  simTimeSec: number,
  callbacks: MarketSyncCallbacks,
): void {
  const normalizedStation = ensureStationMissionBoard(station, allStations.length > 0 ? allStations : [station], undefined, simTimeSec);
  const active = player.activeMissions ?? [];
  const board = normalizedStation.missionBoard ?? [];
  const factionNames = new Map(getFactions().map((f) => [f.id, f.name]));

  const wrap = document.createElement('div');
  wrap.className = 'market-list';

  const activeTitle = document.createElement('h3');
  activeTitle.style.cssText = 'margin:0 0 6px;font-size:13px;color:#38bdf8;';
  activeTitle.textContent = `进行中的悬赏 (${active.length} / ${MAX_ACTIVE_MISSIONS})`;
  wrap.appendChild(activeTitle);

  if (active.length === 0) {
    const empty = document.createElement('div');
    empty.className = 'market-desc';
    empty.style.marginBottom = '12px';
    empty.textContent = '当前未接取悬赏合约，可在下方悬赏大厅选择适合的任务。';
    wrap.appendChild(empty);
  } else {
    for (const m of active) {
      const claim = getClaimLabel(m, normalizedStation, simTimeSec);
      const timeLeft =
        m.kind === 'urgent_delivery' && m.expiresAtSec !== undefined
          ? Math.max(0, Math.ceil(m.expiresAtSec - simTimeSec))
          : null;
      const statusText =
        m.status === 'expired'
          ? '已超时'
          : m.status === 'ready_to_claim'
            ? '已完成 · 可领赏'
            : timeLeft !== null
              ? `剩余 ${timeLeft}s`
              : `进度 ${m.progress}/${m.goal}`;

      const row = document.createElement('div');
      row.className = 'market-row';
      row.innerHTML = `
        <div class="market-info">
          <div class="market-title">
            <span class="mission-kind-badge is-${m.kind}">${KIND_LABEL[m.kind]}</span>
            <strong>${m.title}</strong>
            <span class="shop-owned">${statusText}</span>
          </div>
          <div class="market-desc">${m.description}</div>
        </div>
        <div class="market-numbers">
          <div>发布方 <strong>${factionNames.get(m.factionId) ?? m.factionId}</strong></div>
          <div>报酬 <strong class="price-val">${formatReward(m)}</strong></div>
        </div>
        <div class="market-actions">
          <button type="button" class="action-btn" data-act="claim" ${claim.canClaim ? '' : 'disabled'}>${claim.label}</button>
          <button type="button" class="action-btn is-sell" data-act="abandon">放弃</button>
        </div>
      `;
      row.querySelector('[data-act="claim"]')?.addEventListener('click', () => {
        const res = claimMissionReward(player, normalizedStation, m.id, simTimeSec);
        if (!res.success) {
          const msg =
            res.reason === 'insufficient_cargo'
              ? '货舱对应紧缺商品数量不足'
              : res.reason === 'wrong_station'
                ? '请前往目标空间站交付货物'
                : res.reason === 'expired'
                  ? '该加急悬赏已超时'
                  : '悬赏目标尚未达成';
          return callbacks.onError(msg);
        }
        callbacks.onMutated(res.playerState, res.stationState, {
          message: `悬赏结算完成！获得 +${m.reward.credits} CR`,
          level: 'success',
        });
      });
      row.querySelector('[data-act="abandon"]')?.addEventListener('click', () => {
        const res = abandonMission(player, m.id);
        if (res.removed) {
          callbacks.onMutated(res.playerState, normalizedStation, { message: `已放弃悬赏：${m.title}`, level: 'info' });
        }
      });
      wrap.appendChild(row);
    }
  }

  const boardTitle = document.createElement('h3');
  boardTitle.style.cssText = 'margin:12px 0 6px;font-size:13px;color:#fbbf24;';
  boardTitle.textContent = '空间站悬赏合约板';
  wrap.appendChild(boardTitle);

  if (board.length === 0) {
    const emptyBoard = document.createElement('div');
    emptyBoard.className = 'market-desc';
    emptyBoard.textContent = '当前空间站合约已全部接取，稍后将自动刷新新悬赏。';
    wrap.appendChild(emptyBoard);
  } else {
    for (const offer of board) {
      const limitReached = active.length >= MAX_ACTIVE_MISSIONS;
      const row = document.createElement('div');
      row.className = 'market-row';
      row.innerHTML = `
        <div class="market-info">
          <div class="market-title">
            <span class="mission-kind-badge is-${offer.kind}">${KIND_LABEL[offer.kind]}</span>
            <strong>${offer.title}</strong>
          </div>
          <div class="market-desc">${offer.description}</div>
        </div>
        <div class="market-numbers">
          <div>委托方 <strong>${factionNames.get(offer.factionId) ?? offer.factionId}</strong></div>
          <div>报酬 <strong class="price-val">${formatReward(offer)}</strong></div>
        </div>
        <div class="market-actions">
          <button type="button" class="action-btn" data-act="accept" ${limitReached ? 'disabled' : ''}>接取合约</button>
        </div>
      `;
      row.querySelector('[data-act="accept"]')?.addEventListener('click', () => {
        const res = acceptMission(player, normalizedStation, offer.id, simTimeSec);
        if (!res.success) {
          return callbacks.onError(
            res.reason === 'mission_limit_reached' ? `最多同时接取 ${MAX_ACTIVE_MISSIONS} 个悬赏` : '合约已失效',
          );
        }
        if (res.mission) eventBus.emit('mission:accepted', { missionId: res.mission.id });
        callbacks.onMutated(res.playerState, res.stationState, {
          message: `已接取悬赏：${offer.title}`,
          level: 'success',
        });
      });
      wrap.appendChild(row);
    }
  }

  container.innerHTML = '';
  container.appendChild(wrap);
}
