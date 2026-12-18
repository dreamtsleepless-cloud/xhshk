import { getDiplomacyBadge, resolvePlayerFactionStanding } from '../core/diplomacy';
import { getFactions } from '../core/economy';
import { eventBus } from '../core/eventBus';
import { PLAYER_BASE_COLOR, PLAYER_BASE_FACTION_ID } from '../core/playerBase';
import { getPoiLabel } from '../core/poiSim';
import { INNER_RING_RADIUS, MID_RING_RADIUS, OUTER_RING_GUIDE_RADIUS } from '../core/sectorZones';
import type { DiplomacyStanding, StarMapSnapshot, WorldNewsEvent } from '../core/types';
import { DiplomacyView } from './DiplomacyView';

type SideTab = 'overview' | 'diplomacy' | 'news';

const STATUS_LABEL: Record<DiplomacyStanding, string> = {
  allied: '结盟',
  neutral: '中立',
  hostile: '敌对',
  war: '交战',
};

export class StarMapModal {
  private readonly root: HTMLDivElement;
  private readonly canvas: HTMLCanvasElement;
  private readonly diplomacyEl: HTMLDivElement;
  private readonly hotspotsEl: HTMLDivElement;
  private readonly missionsEl: HTMLDivElement;
  private readonly overviewWrapEl: HTMLDivElement;
  private readonly diplomacyTabEl: HTMLDivElement;
  private readonly newsTabEl: HTMLDivElement;
  private readonly diplomacyView = new DiplomacyView();
  private readonly newsLog: WorldNewsEvent[] = [];
  private readonly unsubscribers: Array<() => void> = [];
  private latestSnapshot: StarMapSnapshot | null = null;
  private sideTab: SideTab = 'overview';
  private isOpen = false;
  private mapZoom = 1;
  private panX = 0;
  private panY = 0;
  private dragPointerId: number | null = null;
  private dragLastX = 0;
  private dragLastY = 0;

  constructor(mountEl: HTMLElement) {
    this.root = document.createElement('div');
    this.root.className = 'starmap-backdrop';
    this.root.innerHTML = `
      <div class="starmap-dialog" role="dialog" aria-modal="true" aria-label="战略星图面板">
        <header class="starmap-header">
          <h2 class="starmap-title">战略星图与派系外交</h2>
          <div class="starmap-legend">
            <span>◆ 商队航线</span>
            <span style="color:#f87171">▲ 远征军 / 交战</span>
            <span style="color:#34d399">★同盟</span>
            <span style="color:#cbd5e1">◈中立</span>
            <span style="color:#fb923c">☠敌对</span>
            <span style="color:#f87171">⚔交战</span>
            <span style="color:#c084fc">？ 未知信号</span>
            <span style="color:#fb7185">☠ 失落星冢</span>
            <span style="color:#38bdf8">● 玩家</span>
          </div>
          <div class="starmap-header-actions">
            <button type="button" class="starmap-zoom-btn" data-action="openAmbitions">星域霸业</button>
            <button type="button" class="starmap-zoom-btn" data-action="zoomIn" title="放大">＋</button>
            <button type="button" class="starmap-zoom-btn" data-action="zoomOut" title="缩小">－</button>
            <button type="button" class="starmap-zoom-btn" data-action="resetView" title="重置视图">居中</button>
            <button type="button" class="starmap-close-btn" data-action="close">关闭 (M)</button>
          </div>
        </header>
        <div class="starmap-body">
          <div class="starmap-canvas-wrap">
            <canvas class="starmap-canvas" width="560" height="440"></canvas>
          </div>
          <aside class="starmap-side">
            <div class="starmap-side-tabs">
              <button type="button" class="starmap-side-tab is-active" data-side-tab="overview">态势总览</button>
              <button type="button" class="starmap-side-tab" data-side-tab="diplomacy">星域外交</button>
              <button type="button" class="starmap-side-tab" data-side-tab="news">快讯日志</button>
            </div>
            <div data-side-panel="overview" class="starmap-side-stack">
              <section class="starmap-panel">
                <h3>派系外交矩阵</h3>
                <div data-field="diplomacy">暂无外交数据</div>
              </section>
              <section class="starmap-panel">
                <h3>星域物价热点</h3>
                <div data-field="hotspots">暂无异常波动</div>
              </section>
              <section class="starmap-panel">
                <h3>终局禁区与悬赏目标</h3>
                <div data-field="missions">暂无悬赏目标</div>
              </section>
            </div>
            <div data-side-panel="diplomacy" class="starmap-side-stack" style="display:none"></div>
            <div data-side-panel="news" class="starmap-side-stack" style="display:none"></div>
          </aside>
        </div>
      </div>
    `;
    mountEl.appendChild(this.root);

    this.canvas = this.root.querySelector('canvas')!;
    this.diplomacyEl = this.root.querySelector('[data-field="diplomacy"]')!;
    this.hotspotsEl = this.root.querySelector('[data-field="hotspots"]')!;
    this.missionsEl = this.root.querySelector('[data-field="missions"]')!;
    this.overviewWrapEl = this.root.querySelector('[data-side-panel="overview"]')!;
    this.diplomacyTabEl = this.root.querySelector('[data-side-panel="diplomacy"]')!;
    this.newsTabEl = this.root.querySelector('[data-side-panel="news"]')!;

    this.root.querySelectorAll<HTMLButtonElement>('[data-side-tab]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const nextTab = btn.dataset.sideTab as SideTab;
        if (nextTab) {
          this.sideTab = nextTab;
          this.render();
        }
      });
    });

    this.root.querySelector('[data-action="close"]')?.addEventListener('click', () => this.toggle(false));
    this.root.querySelector('[data-action="openAmbitions"]')?.addEventListener('click', () => {
      this.toggle(false);
      eventBus.emit('ambitions:toggle', undefined);
    });
    this.root.querySelector('[data-action="zoomIn"]')?.addEventListener('click', () => this.adjustZoom(0.25));
    this.root.querySelector('[data-action="zoomOut"]')?.addEventListener('click', () => this.adjustZoom(-0.25));
    this.root.querySelector('[data-action="resetView"]')?.addEventListener('click', () => {
      this.mapZoom = 1;
      this.panX = 0;
      this.panY = 0;
      this.render();
    });
    this.bindCanvasGestures();
    window.addEventListener('keydown', this.handleKeyDown);
    this.root.addEventListener('pointerdown', (e) => e.stopPropagation());
    this.unsubscribers.push(
      eventBus.on('starmap:update', (snap) => {
        this.latestSnapshot = snap;
        if (this.isOpen) this.render();
      }),
      eventBus.on('world:news', (news) => {
        this.newsLog.unshift(news);
        if (this.newsLog.length > 20) this.newsLog.length = 20;
        if (this.isOpen && this.sideTab === 'news') this.renderNewsPanel();
      }),
      eventBus.on('narrative-event:open', () => this.toggle(false)),
      eventBus.on('starmap:toggle', () => this.toggle()),
      eventBus.on('modal:close-active', () => {
        if (this.isOpen) this.toggle(false);
      }),
      eventBus.on('dock:open', () => this.toggle(false)),
      eventBus.on('game:load-save', () => this.toggle(false)),
      eventBus.on('game:restart', () => this.toggle(false)),
      eventBus.on('game:reset-save', () => this.toggle(false)),
    );
  }

  private readonly handleKeyDown = (e: KeyboardEvent): void => {
    if (e.key === 'm' || e.key === 'M') {
      if (document.querySelector('.dock-backdrop.is-open')) return;
      e.preventDefault();
      this.toggle();
    } else if (e.key === 'Escape' && this.isOpen) {
      this.toggle(false);
    }
  };

  private adjustZoom(delta: number): void {
    this.mapZoom = Math.max(0.7, Math.min(2.6, this.mapZoom + delta));
    this.render();
  }

  private bindCanvasGestures(): void {
    this.canvas.addEventListener('pointerdown', (e) => {
      if (this.dragPointerId !== null) return;
      this.dragPointerId = e.pointerId;
      this.dragLastX = e.clientX;
      this.dragLastY = e.clientY;
      this.canvas.setPointerCapture?.(e.pointerId);
    });
    this.canvas.addEventListener('pointermove', (e) => {
      if (e.pointerId !== this.dragPointerId) return;
      const rect = this.canvas.getBoundingClientRect();
      const scaleX = this.canvas.width / Math.max(1, rect.width);
      const scaleY = this.canvas.height / Math.max(1, rect.height);
      this.panX += (e.clientX - this.dragLastX) * scaleX;
      this.panY += (e.clientY - this.dragLastY) * scaleY;
      this.dragLastX = e.clientX;
      this.dragLastY = e.clientY;
      this.render();
    });
    const endDrag = (e: PointerEvent): void => {
      if (e.pointerId === this.dragPointerId) this.dragPointerId = null;
    };
    this.canvas.addEventListener('pointerup', endDrag);
    this.canvas.addEventListener('pointercancel', endDrag);
    this.canvas.addEventListener('wheel', (e) => {
      e.preventDefault();
      this.adjustZoom(e.deltaY > 0 ? -0.15 : 0.15);
    }, { passive: false });
  }

  toggle(force?: boolean): void {
    this.isOpen = force !== undefined ? force : !this.isOpen;
    this.root.classList.toggle('is-open', this.isOpen);
    if (this.isOpen && this.latestSnapshot) this.render();
  }

  private render(): void {
    if (!this.latestSnapshot) return;
    this.renderCanvas(this.latestSnapshot);
    this.renderSidePanels(this.latestSnapshot);
  }

  private renderCanvas(snap: StarMapSnapshot): void {
    const ctx = this.canvas.getContext('2d');
    if (!ctx) return;
    const w = this.canvas.width;
    const h = this.canvas.height;
    ctx.clearRect(0, 0, w, h);
    ctx.fillStyle = '#050814';
    ctx.fillRect(0, 0, w, h);

    ctx.strokeStyle = 'rgba(148, 163, 184, 0.1)';
    ctx.lineWidth = 1;
    for (let x = 40; x < w; x += 60) { ctx.beginPath(); ctx.moveTo(x, 0); ctx.lineTo(x, h); ctx.stroke(); }
    for (let y = 40; y < h; y += 60) { ctx.beginPath(); ctx.moveTo(0, y); ctx.lineTo(w, y); ctx.stroke(); }

    const xs = [...snap.stations.map((s) => s.x), snap.playerX, ...(snap.missions?.map((m) => m.targetX) ?? []), ...(snap.bossZone ? [snap.bossZone.x] : [])];
    const ys = [...snap.stations.map((s) => s.y), snap.playerY, ...(snap.missions?.map((m) => m.targetY) ?? []), ...(snap.bossZone ? [snap.bossZone.y] : [])];
    const minX = Math.min(-3400, ...xs) - 350;
    const maxX = Math.max(3400, ...xs) + 350;
    const minY = Math.min(-3100, ...ys) - 350;
    const maxY = Math.max(3100, ...ys) + 350;
    const baseScale = Math.min((w - 80) / Math.max(1, maxX - minX), (h - 80) / Math.max(1, maxY - minY));
    const scale = baseScale * this.mapZoom;
    const toPx = (wx: number, wy: number) => ({
      x: w * 0.5 + this.panX + (wx - (minX + maxX) * 0.5) * scale,
      y: h * 0.5 + this.panY + (wy - (minY + maxY) * 0.5) * scale,
    });

    // 三层风险同心圆梯度辅助标示
    const originPx = toPx(0, 0);
    const rings: Array<{ r: number; label: string; color: string }> = [
      { r: INNER_RING_RADIUS, label: '内环 · 文明区', color: 'rgba(56, 189, 248, 0.22)' },
      { r: MID_RING_RADIUS, label: '中环 · 摩擦带', color: 'rgba(251, 191, 36, 0.2)' },
      { r: OUTER_RING_GUIDE_RADIUS, label: '外环 · 深空禁区', color: 'rgba(248, 113, 113, 0.18)' },
    ];
    ctx.save();
    ctx.setLineDash([4, 6]);
    ctx.font = '10px system-ui, sans-serif';
    ctx.textAlign = 'center';
    for (const ring of rings) {
      const rPx = ring.r * scale;
      ctx.strokeStyle = ring.color;
      ctx.lineWidth = 1.1;
      ctx.beginPath();
      ctx.arc(originPx.x, originPx.y, rPx, 0, Math.PI * 2);
      ctx.stroke();
      ctx.fillStyle = ring.color.replace(/0\.\d+\)$/, '0.7)');
      ctx.fillText(ring.label, originPx.x, originPx.y - rPx + 12);
    }
    ctx.restore();

    const factions = new Map(getFactions().map((f) => [f.id, f]));
    const stationMap = new Map(snap.stations.map((s) => [s.id, s]));

    // 交战派系空间站红线
    ctx.save();
    ctx.setLineDash([6, 5]);
    for (let i = 0; i < snap.stations.length; i++) {
      for (let j = i + 1; j < snap.stations.length; j++) {
        const a = snap.stations[i];
        const b = snap.stations[j];
        if (snap.diplomacyMatrix[a.factionId]?.[b.factionId]?.status === 'war') {
          const pa = toPx(a.x, a.y);
          const pb = toPx(b.x, b.y);
          ctx.strokeStyle = 'rgba(239, 68, 68, 0.72)';
          ctx.lineWidth = 2;
          ctx.beginPath(); ctx.moveTo(pa.x, pa.y); ctx.lineTo(pb.x, pb.y); ctx.stroke();
        }
      }
    }
    ctx.restore();

    // 商队与远征军航线
    for (const fleet of snap.fleets) {
      const target = stationMap.get(fleet.targetStationId);
      const pf = toPx(fleet.x, fleet.y);
      if (target) {
        const pt = toPx(target.x, target.y);
        ctx.save();
        ctx.setLineDash([4, 4]);
        ctx.strokeStyle = fleet.role === 'invasion' ? 'rgba(248, 113, 113, 0.78)' : 'rgba(251, 191, 36, 0.55)';
        ctx.lineWidth = fleet.role === 'invasion' ? 1.8 : 1.3;
        ctx.beginPath(); ctx.moveTo(pf.x, pf.y); ctx.lineTo(pt.x, pt.y); ctx.stroke();
        ctx.restore();
      }
      ctx.fillStyle = fleet.role === 'invasion' ? '#ef4444' : '#fbbf24';
      ctx.beginPath();
      if (fleet.role === 'invasion') {
        ctx.moveTo(pf.x, pf.y - 6); ctx.lineTo(pf.x + 5, pf.y + 4); ctx.lineTo(pf.x - 5, pf.y + 4);
      } else {
        ctx.moveTo(pf.x, pf.y - 5); ctx.lineTo(pf.x + 5, pf.y); ctx.lineTo(pf.x, pf.y + 5); ctx.lineTo(pf.x - 5, pf.y);
      }
      ctx.closePath(); ctx.fill();
    }

    // 空间站节点（含规模区分与驻防/补给微条）
    for (const st of snap.stations) {
      const p = toPx(st.x, st.y);
      const isPlayerFac = st.factionId === PLAYER_BASE_FACTION_ID;
      const fac = factions.get(st.factionId);
      const color = isPlayerFac ? PLAYER_BASE_COLOR : (fac?.color ?? '#38bdf8');
      const facLabel = isPlayerFac ? '玩家势力' : (fac?.name ?? st.factionId);
      const role = st.stationType ?? 'capital';
      const nodeR = role === 'capital' ? 11 : role === 'outpost' ? 9 : 8;
      ctx.fillStyle = '#0f172a';
      ctx.strokeStyle = color;
      ctx.lineWidth = role === 'capital' ? 2.6 : 2;
      ctx.beginPath();
      if (role === 'outpost') {
        ctx.moveTo(p.x, p.y - nodeR); ctx.lineTo(p.x + nodeR, p.y);
        ctx.lineTo(p.x, p.y + nodeR); ctx.lineTo(p.x - nodeR, p.y); ctx.closePath();
      } else {
        ctx.arc(p.x, p.y, nodeR, 0, Math.PI * 2);
      }
      ctx.fill(); ctx.stroke();
      ctx.fillStyle = color;
      ctx.beginPath(); ctx.arc(p.x, p.y, role === 'capital' ? 4.5 : 3, 0, Math.PI * 2); ctx.fill();

      const garPct = Math.max(0, Math.min(1, (st.garrisonStrength ?? 100) / Math.max(1, st.maxGarrison ?? 100)));
      const supPct = Math.max(0, Math.min(1, st.supplyRatio ?? 1));
      ctx.fillStyle = 'rgba(15, 23, 42, 0.9)';
      ctx.fillRect(p.x - 16, p.y + 14, 32, 6);
      ctx.fillStyle = '#38bdf8';
      ctx.fillRect(p.x - 16, p.y + 14, 32 * garPct, 2.5);
      ctx.fillStyle = supPct < 0.45 ? '#ef4444' : '#22c55e';
      ctx.fillRect(p.x - 16, p.y + 17.5, 32 * supPct, 2.5);

      const standing = resolvePlayerFactionStanding(st.factionId, snap.playerReputation, snap.playerDiplomacy);
      const badge = getDiplomacyBadge(standing);
      ctx.fillStyle = isPlayerFac ? PLAYER_BASE_COLOR : '#f8fafc';
      ctx.font = '11px system-ui, sans-serif';
      ctx.textAlign = 'center';
      ctx.fillText(`${badge.symbol} ${st.name} [${facLabel}]`, p.x, p.y - 16);
    }

    // 太空未知兴趣点（POI）
    for (const poi of snap.pois ?? []) {
      if (poi.cleared) continue;
      const ppPoi = toPx(poi.x, poi.y);
      ctx.fillStyle = poi.discovered ? '#22d3ee' : '#c084fc';
      ctx.font = 'bold 13px system-ui, sans-serif';
      ctx.textAlign = 'center';
      ctx.fillText(poi.discovered ? '✦' : '？', ppPoi.x, ppPoi.y + 4);
      ctx.font = '10px system-ui, sans-serif';
      ctx.fillText(poi.discovered ? getPoiLabel(poi.kind) : '未知信号', ppPoi.x, ppPoi.y - 10);
    }

    // 玩家私人基地与自有商队
    if (snap.playerBase) {
      const b = snap.playerBase;
      const pb = toPx(b.x, b.y);
      ctx.fillStyle = b.claimed ? '#14b8a6' : '#64748b';
      ctx.strokeStyle = b.claimed ? '#facc15' : '#cbd5e1';
      ctx.lineWidth = 2;
      ctx.beginPath(); ctx.arc(pb.x, pb.y, 10, 0, Math.PI * 2); ctx.fill(); ctx.stroke();
      ctx.fillStyle = b.claimed ? '#5eead4' : '#cbd5e1';
      ctx.font = 'bold 11px system-ui, sans-serif';
      ctx.textAlign = 'center';
      ctx.fillText(b.claimed ? `★ ${b.name} Lv.${b.level}` : `${b.name} [无主]`, pb.x, pb.y - 15);
      if (b.activeConvoy) {
        const pc = toPx(b.activeConvoy.x, b.activeConvoy.y);
        ctx.fillStyle = b.activeConvoy.distressActive ? '#ef4444' : '#5eead4';
        ctx.beginPath(); ctx.arc(pc.x, pc.y, 4.5, 0, Math.PI * 2); ctx.fill();
      }
    }

    // 终局禁区：失落星冢 & Boss 坐标
    if (snap.bossZone) {
      const bz = snap.bossZone;
      const pb = toPx(bz.x, bz.y);
      const rPx = Math.max(18, bz.radius * scale);
      ctx.save();
      ctx.setLineDash([5, 4]);
      ctx.strokeStyle = bz.defeated ? 'rgba(74, 222, 128, 0.7)' : 'rgba(244, 63, 94, 0.85)';
      ctx.lineWidth = 2;
      ctx.beginPath(); ctx.arc(pb.x, pb.y, rPx, 0, Math.PI * 2); ctx.stroke();
      ctx.restore();
      ctx.fillStyle = bz.defeated ? 'rgba(34, 197, 94, 0.14)' : 'rgba(239, 68, 68, 0.16)';
      ctx.beginPath(); ctx.arc(pb.x, pb.y, rPx, 0, Math.PI * 2); ctx.fill();
      ctx.fillStyle = bz.defeated ? '#4ade80' : '#fb7185';
      ctx.font = 'bold 14px system-ui, sans-serif';
      ctx.textAlign = 'center';
      ctx.fillText(bz.defeated ? '★' : '☠', pb.x, pb.y + 5);
      ctx.font = 'bold 11px system-ui, sans-serif';
      ctx.fillText(bz.defeated ? `${bz.name} [已肃清]` : `${bz.name} · Boss`, pb.x, pb.y - rPx - 6);
    }

    // 悬赏目标点标记
    const pp = toPx(snap.playerX, snap.playerY);
    for (const m of snap.missions ?? []) {
      const pm = toPx(m.targetX, m.targetY);
      const color = m.status === 'ready_to_claim' ? '#4ade80' : m.kind === 'urgent_delivery' ? '#38bdf8' : '#f59e0b';
      ctx.save();
      ctx.setLineDash([3, 3]);
      ctx.strokeStyle = color;
      ctx.globalAlpha = 0.45;
      ctx.beginPath(); ctx.moveTo(pp.x, pp.y); ctx.lineTo(pm.x, pm.y); ctx.stroke();
      ctx.restore();
      ctx.fillStyle = color;
      ctx.beginPath();
      ctx.moveTo(pm.x, pm.y - 7); ctx.lineTo(pm.x + 7, pm.y); ctx.lineTo(pm.x, pm.y + 7); ctx.lineTo(pm.x - 7, pm.y);
      ctx.closePath(); ctx.fill();
      ctx.fillStyle = '#fef3c7';
      ctx.font = '10px system-ui, sans-serif';
      ctx.textAlign = 'center';
      ctx.fillText(m.kind === 'bounty_hunt' ? '通缉目标' : m.kind === 'urgent_delivery' ? '加急交付' : '战区清剿', pm.x, pm.y - 11);
    }

    // 玩家标记
    ctx.fillStyle = '#38bdf8';
    ctx.strokeStyle = '#f8fafc';
    ctx.lineWidth = 1.5;
    ctx.beginPath(); ctx.arc(pp.x, pp.y, 5, 0, Math.PI * 2); ctx.fill(); ctx.stroke();
  }

  private renderSidePanels(snap: StarMapSnapshot): void {
    const factions = getFactions();
    const dipRows: string[] = [];
    for (let i = 0; i < factions.length; i++) {
      for (let j = i + 1; j < factions.length; j++) {
        const a = factions[i];
        const b = factions[j];
        const rel = snap.diplomacyMatrix[a.id]?.[b.id] ?? { relation: 0, status: 'neutral', warExhaustion: 0 };
        dipRows.push(`
          <div class="dip-row">
            <div class="dip-top">
              <span>${a.name} ↔ ${b.name}</span>
              <span class="dip-badge is-${rel.status}">${STATUS_LABEL[rel.status]} (${Math.round(rel.relation)})</span>
            </div>
            ${rel.status === 'war' ? `<div class="exh-track"><div class="exh-fill" style="width:${Math.min(100, Math.round(rel.warExhaustion))}%"></div></div>` : ''}
          </div>
        `);
      }
    }
    const repChips = factions.map((f) => {
      const st = resolvePlayerFactionStanding(f.id, snap.playerReputation, snap.playerDiplomacy);
      return `<span class="dip-rep-chip is-${st}">${f.name}: ${STATUS_LABEL[st]} (${Math.round(snap.playerReputation[f.id] ?? 0)})</span>`;
    }).join('');
    this.diplomacyEl.innerHTML = `${dipRows.join('')}<div class="rep-strip">${repChips}</div>`;

    this.root.querySelectorAll<HTMLButtonElement>('[data-side-tab]').forEach((btn) => {
      btn.classList.toggle('is-active', btn.dataset.sideTab === this.sideTab);
    });
    this.overviewWrapEl.style.display = this.sideTab === 'overview' ? 'flex' : 'none';
    this.diplomacyTabEl.style.display = this.sideTab === 'diplomacy' ? 'flex' : 'none';
    this.newsTabEl.style.display = this.sideTab === 'news' ? 'flex' : 'none';

    if (this.sideTab === 'diplomacy') {
      this.diplomacyView.render(
        this.diplomacyTabEl,
        {
          playerCredits: snap.playerCredits ?? 0,
          playerReputation: snap.playerReputation,
          playerCargo: snap.playerCargo ?? {},
          playerDiplomacy: snap.playerDiplomacy,
          diplomacyMatrix: snap.diplomacyMatrix,
          simTimeSec: snap.simTimeSec ?? 0,
          activeEventModifiers: snap.activeEventModifiers,
        },
        () => this.render(),
      );
    } else if (this.sideTab === 'news') {
      this.renderNewsPanel();
    }

    this.hotspotsEl.innerHTML =
      snap.hotspots.length === 0
        ? '<div>各站物价暂处于平稳区间</div>'
        : snap.hotspots
            .map(
              (h) => `
          <div class="hotspot-row">
            <div class="hotspot-top">
              <span>${h.stationName} · ${h.commodityName}</span>
              <strong style="color:${h.direction === 'surge' ? '#f87171' : '#4ade80'}">${h.unitPrice} CR (${h.multiplier.toFixed(2)}x)</strong>
            </div>
          </div>`,
            )
            .join('');

    const bz = snap.bossZone;
    const bossRow = bz
      ? `<div class="hotspot-row"><div class="hotspot-top"><span style="color:${bz.defeated ? '#4ade80' : '#fb7185'}">☠ ${bz.name} (${bz.x}, ${bz.y})</span><strong>${bz.defeated ? '已肃清' : 'Boss 驻守'}</strong></div></div>`
      : '';
    const mRows = (snap.missions ?? [])
      .map((m) => `<div class="hotspot-row"><div class="hotspot-top"><span>✦ ${m.title}</span><strong>(${m.targetX}, ${m.targetY})</strong></div></div>`)
      .join('');
    this.missionsEl.innerHTML = `${bossRow}${mRows || '<div class="hotspot-row">暂无已接悬赏（停靠空间站“悬赏大厅”接取）</div>'}`;
  }

  private renderNewsPanel(): void {
    const itemsHtml =
      this.newsLog.length === 0
        ? '<div class="empty-hint">暂无星域快讯记录。航行途中触发政局或随机事件时将记录在此。</div>'
        : this.newsLog
            .map(
              (n) => `
          <div class="news-log-item is-${n.direction}">
            <div class="news-log-head"><strong>[${n.stationName}] ${n.title}</strong></div>
            <div class="news-log-body">${n.headline}</div>
          </div>`,
            )
            .join('');
    this.newsTabEl.innerHTML = `
      <div class="starmap-panel">
        <div class="news-scan-row">
          <span>深空加密频段侦测</span>
          <button type="button" class="dip-btn is-ally" data-act="scanEvent">📡 扫描加密频段</button>
        </div>
      </div>
      <div class="starmap-panel news-log-list">${itemsHtml}</div>
    `;
    this.newsTabEl.querySelector('[data-act="scanEvent"]')?.addEventListener('click', () => {
      this.toggle(false);
      eventBus.emit('narrative-event:scan-request', undefined);
    });
  }

  destroy(): void {
    window.removeEventListener('keydown', this.handleKeyDown);
    for (const unsub of this.unsubscribers) unsub();
    this.unsubscribers.length = 0;
    this.root.remove();
  }
}
