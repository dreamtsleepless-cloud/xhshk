import { eventBus } from '../core/eventBus';
import { exportSaveString, parseAndValidateSave, saveGameState } from '../core/storage';
import type { SavedGameData } from '../core/types';
import { HULL_TIER_SPECS, resolvePlayerHullTier } from '../core/workshop';

function formatStamp(): string {
  const d = new Date();
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${y}${m}${day}`;
}

export class SaveManagerModal {
  private readonly root: HTMLDivElement;
  private readonly exportPreviewEl: HTMLTextAreaElement;
  private readonly importInputEl: HTMLTextAreaElement;
  private readonly fileInputEl: HTMLInputElement;
  private readonly statusEl: HTMLDivElement;
  private readonly previewEl: HTMLDivElement;
  private readonly resetConfirmEl: HTMLDivElement;
  private readonly unsubscribers: Array<() => void> = [];
  private liveSnapshot: SavedGameData | null = null;
  private pendingImport: SavedGameData | null = null;
  private isOpen = false;

  constructor(mountEl: HTMLElement) {
    this.root = document.createElement('div');
    this.root.className = 'savemgr-backdrop';
    this.root.innerHTML = `
      <div class="savemgr-dialog" role="dialog" aria-modal="true" aria-label="存档管理">
        <header class="starmap-header">
          <h2 class="starmap-title">存档导入 / 导出与重置</h2>
          <button type="button" class="starmap-close-btn" data-action="close">关闭</button>
        </header>
        <div class="savemgr-body">
          <section class="savemgr-section">
            <h3>导出当前实时存档（跨端同步 / 备份）</h3>
            <div class="savemgr-btn-row">
              <button type="button" class="action-btn" data-action="download">下载存档文件 (.json)</button>
              <button type="button" class="action-btn" data-action="copyCode">复制存档码</button>
            </div>
            <textarea class="savemgr-textarea" data-field="exportBox" readonly rows="3" aria-label="导出存档码"></textarea>
          </section>
          <section class="savemgr-section">
            <h3>导入存档（先校验后确认，不损坏现有进度）</h3>
            <div class="savemgr-btn-row">
              <label class="action-btn savemgr-file-label">
                选择 .json 文件导入
                <input type="file" accept=".json,application/json,text/plain" data-field="fileInput" hidden />
              </label>
              <button type="button" class="action-btn" data-action="validatePaste">校验粘贴的存档码</button>
            </div>
            <textarea class="savemgr-textarea" data-field="importBox" rows="3" placeholder="在此粘贴从其他设备复制的存档码，然后点击「校验粘贴的存档码」..."></textarea>
            <div class="savemgr-status" data-field="status"></div>
            <div class="savemgr-preview" data-field="preview" style="display:none"></div>
          </section>
          <section class="savemgr-section is-danger-zone">
            <div class="savemgr-danger-row">
              <span>重置进度：清空本地存档并返回初始 T1 拾荒艇重新开局</span>
              <button type="button" class="crash-new-btn" data-action="promptReset">重置存档</button>
            </div>
            <div class="crash-confirm" data-field="resetConfirm">
              <span>确定彻底清空当前本地存档并重新开始吗？建议先在上方导出备份。</span>
              <div class="crash-confirm-btns">
                <button type="button" class="crash-confirm-yes" data-action="confirmReset">确认清空重置</button>
                <button type="button" class="crash-confirm-no" data-action="cancelReset">取消</button>
              </div>
            </div>
          </section>
        </div>
      </div>
    `;
    mountEl.appendChild(this.root);

    this.exportPreviewEl = this.root.querySelector('[data-field="exportBox"]')!;
    this.importInputEl = this.root.querySelector('[data-field="importBox"]')!;
    this.fileInputEl = this.root.querySelector('[data-field="fileInput"]')!;
    this.statusEl = this.root.querySelector('[data-field="status"]')!;
    this.previewEl = this.root.querySelector('[data-field="preview"]')!;
    this.resetConfirmEl = this.root.querySelector('[data-field="resetConfirm"]')!;

    this.bindActions();
    window.addEventListener('keydown', this.handleKeyDown);
    this.root.addEventListener('pointerdown', (e) => e.stopPropagation());
    this.unsubscribers.push(
      eventBus.on('save-manager:open', () => this.open()),
      eventBus.on('save:snapshot-ready', ({ data }) => {
        this.liveSnapshot = data;
        if (this.isOpen) this.exportPreviewEl.value = exportSaveString(data);
      }),
      eventBus.on('dock:open', () => this.close()),
      eventBus.on('modal:close-active', () => {
        if (this.isOpen) this.close();
      }),
      eventBus.on('game:restart', () => this.close()),
      eventBus.on('game:reset-save', () => this.close()),
    );
  }

  private bindActions(): void {
    this.root.querySelector('[data-action="close"]')?.addEventListener('click', () => this.close());
    this.root.querySelector('[data-action="download"]')?.addEventListener('click', () => this.downloadSave());
    this.root.querySelector('[data-action="copyCode"]')?.addEventListener('click', () => void this.copySaveCode());
    this.root.querySelector('[data-action="validatePaste"]')?.addEventListener('click', () => this.validateImportText(this.importInputEl.value));
    this.fileInputEl.addEventListener('change', () => {
      const file = this.fileInputEl.files?.[0];
      if (!file) return;
      const reader = new FileReader();
      reader.onload = () => {
        const text = typeof reader.result === 'string' ? reader.result : '';
        this.importInputEl.value = text;
        this.validateImportText(text);
      };
      reader.readAsText(file);
      this.fileInputEl.value = '';
    });
    this.root.querySelector('[data-action="promptReset"]')?.addEventListener('click', () => {
      this.resetConfirmEl.classList.toggle('is-open');
    });
    this.root.querySelector('[data-action="cancelReset"]')?.addEventListener('click', () => {
      this.resetConfirmEl.classList.remove('is-open');
    });
    this.root.querySelector('[data-action="confirmReset"]')?.addEventListener('click', () => {
      this.close();
      eventBus.emit('game:reset-save', undefined);
      eventBus.emit('ui:toast', { message: '存档已重置，重新启航', level: 'info' });
    });
  }

  private readonly handleKeyDown = (e: KeyboardEvent): void => {
    if (e.key === 'Escape' && this.isOpen) this.close();
  };

  open(): void {
    this.isOpen = true;
    this.pendingImport = null;
    this.statusEl.textContent = '';
    this.statusEl.className = 'savemgr-status';
    this.previewEl.style.display = 'none';
    this.resetConfirmEl.classList.remove('is-open');
    this.root.classList.add('is-open');
    eventBus.emit('save:snapshot-request', undefined);
  }

  close(): void {
    this.isOpen = false;
    this.root.classList.remove('is-open');
  }

  private getExportText(): string | null {
    if (!this.liveSnapshot) {
      eventBus.emit('save:snapshot-request', undefined);
      return this.exportPreviewEl.value || null;
    }
    const text = exportSaveString(this.liveSnapshot);
    this.exportPreviewEl.value = text;
    return text;
  }

  private downloadSave(): void {
    const text = this.getExportText();
    if (!text) return;
    const blob = new Blob([text], { type: 'application/json;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `starfield-save-${formatStamp()}.json`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    window.setTimeout(() => URL.revokeObjectURL(url), 1000);
    eventBus.emit('ui:toast', { message: '存档文件已开始下载', level: 'success' });
  }

  private async copySaveCode(): Promise<void> {
    const text = this.getExportText();
    if (!text) return;
    let copied = false;
    try {
      if (navigator.clipboard?.writeText) {
        await navigator.clipboard.writeText(text);
        copied = true;
      }
    } catch {
      copied = false;
    }
    if (!copied) {
      this.exportPreviewEl.focus();
      this.exportPreviewEl.select();
      try {
        copied = document.execCommand('copy');
      } catch {
        copied = false;
      }
    }
    eventBus.emit('ui:toast', {
      message: copied ? '已复制存档码到剪贴板' : '已选中上方存档码，请手动复制',
      level: copied ? 'success' : 'info',
    });
  }

  private validateImportText(rawText: string): void {
    const res = parseAndValidateSave(rawText);
    if (!res.ok) {
      this.pendingImport = null;
      this.previewEl.style.display = 'none';
      this.statusEl.className = 'savemgr-status is-error';
      this.statusEl.textContent = `校验失败：${res.error}（未修改当前存档）`;
      return;
    }

    this.pendingImport = res.data;
    const tier = resolvePlayerHullTier(res.data.playerState);
    const spec = HULL_TIER_SPECS[tier];
    const timeStr = new Date(res.data.savedAt).toLocaleString();
    this.statusEl.className = 'savemgr-status is-ok';
    this.statusEl.textContent = '存档校验通过！请核对下方摘要后确认覆盖当前进度：';
    this.previewEl.style.display = 'flex';
    this.previewEl.innerHTML = `
      <div class="savemgr-preview-info">
        <span>金币 <strong>${res.data.playerState.credits} CR</strong></span>
        <span>船体 <strong>${spec.name}</strong></span>
        <span>模块 <strong>${res.data.playerState.shipCells.length} 格</strong></span>
        ${(res.data.playerState.savedBlueprints?.length ?? 0) > 0 ? `<span>蓝图 <strong>${res.data.playerState.savedBlueprints!.length} 套</strong></span>` : ''}
        <span>星站 <strong>${res.data.stations.length} 座</strong></span>
        <span>存档时间 <strong>${timeStr}</strong></span>
      </div>
      <div class="savemgr-btn-row">
        <button type="button" class="action-btn is-repair" data-action="confirmImport">确认导入并无缝重载</button>
        <button type="button" class="crash-confirm-no" data-action="cancelImport">取消</button>
      </div>
    `;
    this.previewEl.querySelector('[data-action="confirmImport"]')?.addEventListener('click', () => this.applyImport());
    this.previewEl.querySelector('[data-action="cancelImport"]')?.addEventListener('click', () => {
      this.pendingImport = null;
      this.previewEl.style.display = 'none';
      this.statusEl.textContent = '';
    });
  }

  private applyImport(): void {
    if (!this.pendingImport) return;
    const saved = saveGameState(this.pendingImport);
    if (!saved) {
      this.statusEl.className = 'savemgr-status is-error';
      this.statusEl.textContent = '写入本地存储失败，请检查浏览器存储权限。';
      return;
    }
    this.pendingImport = null;
    this.close();
    eventBus.emit('game:load-save', undefined);
    eventBus.emit('ui:toast', { message: '存档已导入并无缝载入', level: 'success' });
  }

  destroy(): void {
    window.removeEventListener('keydown', this.handleKeyDown);
    for (const unsub of this.unsubscribers) unsub();
    this.unsubscribers.length = 0;
    this.root.remove();
  }
}
