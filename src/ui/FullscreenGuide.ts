const SESSION_DISMISS_KEY = 'xhshk_env_hint_dismissed';

interface FullscreenDocument extends Document {
  webkitFullscreenEnabled?: boolean;
  webkitFullscreenElement?: Element | null;
  webkitExitFullscreen?: () => Promise<void> | void;
}

interface FullscreenElement extends HTMLElement {
  webkitRequestFullscreen?: () => Promise<void> | void;
}

interface ScreenOrientationWithLock {
  lock?: (orientation: string) => Promise<void>;
}

export class FullscreenGuide {
  private fsBtn: HTMLButtonElement | null = null;
  private bannerEl: HTMLDivElement | null = null;

  constructor(topRightBar: HTMLElement, rootMount: HTMLElement) {
    this.mountFullscreenButton(topRightBar);
    this.mountEnvironmentBanner(rootMount);
  }

  private mountFullscreenButton(topRightBar: HTMLElement): void {
    const doc = document as FullscreenDocument;
    const supported = Boolean(doc.fullscreenEnabled || doc.webkitFullscreenEnabled);
    if (!supported) return;

    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'hud-fullscreen-btn';
    btn.dataset.action = 'toggleFullscreen';
    btn.addEventListener('click', this.handleToggleFullscreen);
    topRightBar.insertBefore(btn, topRightBar.firstChild);
    this.fsBtn = btn;

    document.addEventListener('fullscreenchange', this.syncFullscreenLabel);
    document.addEventListener('webkitfullscreenchange', this.syncFullscreenLabel);
    this.syncFullscreenLabel();
  }

  private isFullscreen(): boolean {
    const doc = document as FullscreenDocument;
    return Boolean(doc.fullscreenElement || doc.webkitFullscreenElement);
  }

  private readonly syncFullscreenLabel = (): void => {
    if (!this.fsBtn) return;
    const active = this.isFullscreen();
    this.fsBtn.textContent = active ? '✕ 退出全屏' : '⛶ 全屏';
    this.fsBtn.classList.toggle('is-active', active);
  };

  private readonly handleToggleFullscreen = async (): Promise<void> => {
    const doc = document as FullscreenDocument;
    const rootEl = document.documentElement as FullscreenElement;
    try {
      if (this.isFullscreen()) {
        if (doc.exitFullscreen) await doc.exitFullscreen();
        else if (doc.webkitExitFullscreen) await doc.webkitExitFullscreen();
      } else {
        if (rootEl.requestFullscreen) await rootEl.requestFullscreen();
        else if (rootEl.webkitRequestFullscreen) await rootEl.webkitRequestFullscreen();
        try {
          const orientation = window.screen?.orientation as unknown as ScreenOrientationWithLock | undefined;
          await orientation?.lock?.('landscape');
        } catch {
          // 忽略不支持方向锁定的浏览器
        }
      }
    } catch {
      // 忽略受限环境全屏拒绝
    } finally {
      this.syncFullscreenLabel();
    }
  };

  private mountEnvironmentBanner(rootMount: HTMLElement): void {
    try {
      if (window.sessionStorage.getItem(SESSION_DISMISS_KEY) === '1') return;
    } catch {
      // ignore storage errors
    }

    const ua = navigator.userAgent || '';
    const isInAppWebView = /MicroMessenger|QQ\/|Weibo|DingTalk/i.test(ua);
    const isIosDevice =
      /iPad|iPhone|iPod/i.test(ua) || (navigator.platform === 'MacIntel' && (navigator.maxTouchPoints ?? 0) > 1);
    const isIosStandalone =
      (navigator as Navigator & { standalone?: boolean }).standalone === true ||
      window.matchMedia?.('(display-mode: standalone)').matches === true;

    let message = '';
    if (isInAppWebView) {
      message = '当前内置浏览器限制全屏，建议点击右上角「··· → 在默认浏览器中打开」获得最佳体验';
    } else if (isIosDevice && !isIosStandalone) {
      message = 'iPhone 点击浏览器底部「分享图标 → 添加到主屏幕」，从桌面打开即可全屏无地址栏游玩';
    } else {
      return;
    }

    const banner = document.createElement('div');
    banner.className = 'env-hint-banner';
    banner.innerHTML = `
      <span class="env-hint-text">${message}</span>
      <button type="button" class="env-hint-close" data-action="dismissEnvHint">我知道了</button>
    `;
    banner.querySelector('[data-action="dismissEnvHint"]')?.addEventListener('click', () => {
      try {
        window.sessionStorage.setItem(SESSION_DISMISS_KEY, '1');
      } catch {
        // ignore storage errors
      }
      banner.remove();
      this.bannerEl = null;
    });

    rootMount.appendChild(banner);
    this.bannerEl = banner;
  }

  destroy(): void {
    if (this.fsBtn) {
      this.fsBtn.removeEventListener('click', this.handleToggleFullscreen);
      this.fsBtn.remove();
      this.fsBtn = null;
    }
    document.removeEventListener('fullscreenchange', this.syncFullscreenLabel);
    document.removeEventListener('webkitfullscreenchange', this.syncFullscreenLabel);
    this.bannerEl?.remove();
    this.bannerEl = null;
  }
}
