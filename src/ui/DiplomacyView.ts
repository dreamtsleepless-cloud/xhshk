import { getCommodityDef, getFactions } from '../core/economy';
import { eventBus } from '../core/eventBus';
import {
  ALLIANCE_COST,
  ALLIANCE_MIN_REP,
  DONATE_COMMODITY_QTY,
  DONATE_COMMODITY_REP,
  DONATE_CREDITS_COST,
  DONATE_CREDITS_REP,
  INSTIGATE_COST,
  INSTIGATE_RELATION_DROP,
  SUPPORT_PATROL_COOLDOWN_SEC,
  SUPPORT_PATROL_COST,
  TRADE_PACT_COST,
  TRADE_PACT_MIN_REP,
  calculatePeaceCost,
  findDonatableShortageCommodity,
  getPlayerFactionDip,
} from '../core/playerDiplomacy';
import type {
  ActiveEventModifier,
  DiplomacyRelation,
  DiplomacyStanding,
  PlayerFactionDiplomacy,
  PlayerState,
} from '../core/types';

export interface DiplomacyViewData {
  playerCredits: number;
  playerReputation: Record<string, number>;
  playerCargo: Record<string, number>;
  playerDiplomacy?: Record<string, PlayerFactionDiplomacy>;
  diplomacyMatrix: Record<string, Record<string, DiplomacyRelation>>;
  simTimeSec: number;
  activeEventModifiers?: ActiveEventModifier[];
}

const STANDING_LABEL: Record<DiplomacyStanding, string> = {
  allied: '同盟',
  neutral: '中立',
  hostile: '敌对',
  war: '交战',
};

export function buildDiplomacyDataFromPlayer(
  player: PlayerState,
  diplomacyMatrix: Record<string, Record<string, DiplomacyRelation>>,
  simTimeSec: number,
): DiplomacyViewData {
  return {
    playerCredits: player.credits,
    playerReputation: player.reputation,
    playerCargo: player.cargo,
    playerDiplomacy: player.playerDiplomacy,
    diplomacyMatrix,
    simTimeSec,
    activeEventModifiers: player.activeEventModifiers,
  };
}

export class DiplomacyView {
  private confirmWarFactionId: string | null = null;

  render(container: HTMLElement, data: DiplomacyViewData, rerender: () => void): void {
    const factions = getFactions();
    const pseudoPlayer = {
      credits: data.playerCredits,
      reputation: data.playerReputation,
      cargo: data.playerCargo,
      playerDiplomacy: data.playerDiplomacy,
      shipCells: [],
      moduleWarehouse: {},
    } as PlayerState;

    const activeMods = (data.activeEventModifiers ?? []).filter((m) => m.expiresAtSec > data.simTimeSec);
    const modStripHtml =
      activeMods.length > 0
        ? `<div class="dip-mod-strip">${activeMods
            .map((m) => `<span class="dip-mod-pill">${m.label} (${Math.max(1, Math.ceil(m.expiresAtSec - data.simTimeSec))}s)</span>`)
            .join('')}</div>`
        : '';

    const factionCardsHtml = factions
      .map((fac) => {
        const rep = Math.round(data.playerReputation[fac.id] ?? 0);
        const dip = getPlayerFactionDip(pseudoPlayer, fac.id);
        const isWar = dip.status === 'war';
        const isHostile = dip.status === 'hostile';
        const iffProtected = !isWar && !isHostile;
        const truceLeft = dip.truceUntilSec !== undefined && dip.truceUntilSec > data.simTimeSec
          ? Math.ceil(dip.truceUntilSec - data.simTimeSec)
          : 0;
        const peaceCost = calculatePeaceCost(pseudoPlayer, fac.id);
        const shortageId = findDonatableShortageCommodity(pseudoPlayer, fac.id);
        const shortageName = shortageId ? (getCommodityDef(shortageId)?.name ?? shortageId) : '紧缺物资';
        const supportLeft =
          dip.lastSupportCallSec !== undefined && data.simTimeSec - dip.lastSupportCallSec < SUPPORT_PATROL_COOLDOWN_SEC
            ? Math.ceil(SUPPORT_PATROL_COOLDOWN_SEC - (data.simTimeSec - dip.lastSupportCallSec))
            : 0;
        const confirmingWar = this.confirmWarFactionId === fac.id;

        const treaties: string[] = [];
        if (dip.tradePact) treaties.push('<span class="dip-treaty is-trade">贸易协定</span>');
        if (dip.militaryAlliance) treaties.push('<span class="dip-treaty is-ally">军事同盟</span>');
        if (truceLeft > 0) treaties.push(`<span class="dip-treaty is-truce">停战保护 ${truceLeft}s</span>`);

        return `
          <div class="dip-faction-card ${isWar ? 'is-war' : ''}">
            <div class="dip-faction-head">
              <div class="dip-faction-title">
                <span class="mod-dot" style="background:${fac.color}"></span>
                <strong>${fac.name}</strong>
                <span class="dip-badge is-${dip.status}">${STANDING_LABEL[dip.status]} (${rep})</span>
              </div>
              <span class="iff-pill ${iffProtected ? 'is-locked' : 'is-unlocked'}">
                ${iffProtected ? '🛡 IFF 保护中' : '⚔ 安全锁已解除'}
              </span>
            </div>
            ${treaties.length > 0 ? `<div class="dip-treaty-row">${treaties.join('')}</div>` : ''}
            <div class="dip-action-grid">
              ${
                !isWar
                  ? `<button type="button" class="dip-btn is-danger" data-dip-prompt-war="${fac.id}" ${truceLeft > 0 ? 'disabled' : ''}>
                      ${truceLeft > 0 ? `停战期 (${truceLeft}s)` : '正式宣战'}
                    </button>`
                  : `<button type="button" class="dip-btn is-peace" data-dip-act="negotiate_peace" data-fid="${fac.id}" ${data.playerCredits < peaceCost ? 'disabled' : ''}>
                      停战议和 (${peaceCost} CR)
                    </button>`
              }
              ${
                isHostile
                  ? `<button type="button" class="dip-btn is-peace" data-dip-act="negotiate_peace" data-fid="${fac.id}" ${data.playerCredits < peaceCost ? 'disabled' : ''}>
                      破冰议和 (${peaceCost} CR)
                    </button>`
                  : ''
              }
              ${
                !isWar
                  ? `<button type="button" class="dip-btn" data-dip-act="donate_credits" data-fid="${fac.id}" ${data.playerCredits < DONATE_CREDITS_COST ? 'disabled' : ''}>
                      捐款 ${DONATE_CREDITS_COST} CR (+${DONATE_CREDITS_REP})
                    </button>
                    <button type="button" class="dip-btn" data-dip-act="donate_commodity" data-fid="${fac.id}" data-cid="${shortageId ?? ''}" ${!shortageId ? 'disabled' : ''}>
                      捐${shortageName}×${DONATE_COMMODITY_QTY} (+${DONATE_COMMODITY_REP})
                    </button>`
                  : ''
              }
              ${
                !isWar && !dip.tradePact
                  ? `<button type="button" class="dip-btn" data-dip-act="sign_trade_pact" data-fid="${fac.id}" ${rep < TRADE_PACT_MIN_REP || data.playerCredits < TRADE_PACT_COST ? 'disabled' : ''}>
                      贸易协定 (${TRADE_PACT_COST} CR · 需≥${TRADE_PACT_MIN_REP})
                    </button>`
                  : ''
              }
              ${
                !isWar && !dip.militaryAlliance
                  ? `<button type="button" class="dip-btn" data-dip-act="form_alliance" data-fid="${fac.id}" ${rep < ALLIANCE_MIN_REP || data.playerCredits < ALLIANCE_COST ? 'disabled' : ''}>
                      军事同盟 (${ALLIANCE_COST} CR · 需≥${ALLIANCE_MIN_REP})
                    </button>`
                  : ''
              }
              ${
                dip.militaryAlliance
                  ? `<button type="button" class="dip-btn is-ally" data-dip-act="call_support" data-fid="${fac.id}" ${supportLeft > 0 || data.playerCredits < SUPPORT_PATROL_COST ? 'disabled' : ''}>
                      ${supportLeft > 0 ? `呼叫协防 (${supportLeft}s)` : `呼叫协防编队 (${SUPPORT_PATROL_COST} CR)`}
                    </button>`
                  : ''
              }
            </div>
            ${
              confirmingWar
                ? `<div class="dip-war-confirm">
                    <div>⚠ 警告：向【${fac.name}】正式宣战后将立即<strong>丧失空间站停靠权</strong>、安全区炮塔将主动开火、解除 IFF 防误伤锁（可劫掠商队与围攻占领基地）。确定宣战吗？</div>
                    <div class="dip-war-confirm-btns">
                      <button type="button" class="dip-btn is-danger" data-dip-confirm-war="${fac.id}">确认宣战</button>
                      <button type="button" class="dip-btn" data-dip-cancel-war="1">取消</button>
                    </div>
                  </div>`
                : ''
            }
          </div>
        `;
      })
      .join('');

    const npcPairsHtml: string[] = [];
    for (let i = 0; i < factions.length; i++) {
      for (let j = i + 1; j < factions.length; j++) {
        const a = factions[i];
        const b = factions[j];
        const rel = data.diplomacyMatrix[a.id]?.[b.id] ?? { relation: 0, status: 'neutral', warExhaustion: 0 };
        npcPairsHtml.push(`
          <div class="dip-npc-row">
            <div class="dip-npc-info">
              <span>${a.name} ↔ ${b.name}</span>
              <span class="dip-badge is-${rel.status}">${STANDING_LABEL[rel.status]} (${Math.round(rel.relation)})</span>
            </div>
            <button type="button" class="dip-btn is-covert" data-dip-instigate-a="${a.id}" data-dip-instigate-b="${b.id}" ${data.playerCredits < INSTIGATE_COST ? 'disabled' : ''}>
              暗中挑拨 (${INSTIGATE_COST} CR · 关系${INSTIGATE_RELATION_DROP})
            </button>
          </div>
        `);
      }
    }

    container.innerHTML = `
      <div class="dip-view">
        ${modStripHtml}
        <div class="dip-section-title">对星域派系外交与 IFF 安全锁（当前资金 ${data.playerCredits} CR）</div>
        <div class="dip-faction-list">${factionCardsHtml}</div>
        <div class="dip-section-title" style="margin-top:10px">NPC 派系关系网与情报挑拨</div>
        <div class="dip-npc-list">${npcPairsHtml.join('')}</div>
      </div>
    `;

    container.querySelectorAll<HTMLElement>('[data-dip-prompt-war]').forEach((btn) => {
      btn.addEventListener('click', () => {
        this.confirmWarFactionId = btn.dataset.dipPromptWar ?? null;
        rerender();
      });
    });
    container.querySelector('[data-dip-cancel-war]')?.addEventListener('click', () => {
      this.confirmWarFactionId = null;
      rerender();
    });
    container.querySelectorAll<HTMLElement>('[data-dip-confirm-war]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const fid = btn.dataset.dipConfirmWar;
        this.confirmWarFactionId = null;
        if (fid) eventBus.emit('diplomacy:action', { action: 'declare_war', factionId: fid });
      });
    });
    container.querySelectorAll<HTMLElement>('[data-dip-act]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const action = btn.dataset.dipAct;
        const fid = btn.dataset.fid;
        if (!action || !fid) return;
        if (action === 'negotiate_peace') eventBus.emit('diplomacy:action', { action: 'negotiate_peace', factionId: fid });
        else if (action === 'donate_credits') eventBus.emit('diplomacy:action', { action: 'donate_credits', factionId: fid });
        else if (action === 'donate_commodity') {
          eventBus.emit('diplomacy:action', {
            action: 'donate_commodity',
            factionId: fid,
            ...(btn.dataset.cid ? { commodityId: btn.dataset.cid } : {}),
          });
        } else if (action === 'sign_trade_pact') eventBus.emit('diplomacy:action', { action: 'sign_trade_pact', factionId: fid });
        else if (action === 'form_alliance') eventBus.emit('diplomacy:action', { action: 'form_alliance', factionId: fid });
        else if (action === 'call_support') eventBus.emit('diplomacy:action', { action: 'call_support', factionId: fid });
      });
    });
    container.querySelectorAll<HTMLElement>('[data-dip-instigate-a]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const factionA = btn.dataset.dipInstigateA;
        const factionB = btn.dataset.dipInstigateB;
        if (factionA && factionB) eventBus.emit('diplomacy:action', { action: 'instigate', factionA, factionB });
      });
    });
  }
}
