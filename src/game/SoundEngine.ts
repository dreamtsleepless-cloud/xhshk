import { eventBus } from '../core/eventBus';
import type { SoundKind } from '../core/types';

const MUTE_STORAGE_KEY = 'xhshk_sound_muted';
const MASTER_VOLUME = 0.18;

export class SoundEngine {
  private ctx: AudioContext | null = null;
  private noiseBuffer: AudioBuffer | null = null;
  private muted = false;
  private readonly lastPlayedMs = new Map<SoundKind, number>();
  private readonly unsubscribers: Array<() => void> = [];

  constructor() {
    this.muted = this.readStoredMute();
    window.addEventListener('touchstart', this.unlockContext, { passive: true });
    window.addEventListener('touchend', this.unlockContext, { passive: true });
    window.addEventListener('pointerdown', this.unlockContext, { passive: true });
    window.addEventListener('keydown', this.unlockContext, { passive: true });

    this.unsubscribers.push(
      eventBus.on('sfx:play', ({ kind }) => this.play(kind)),
      eventBus.on('salvage:collected', () => this.play('salvage')),
      eventBus.on('dock:open', () => this.play('dock')),
      eventBus.on('dock:close', () => this.play('dock')),
      eventBus.on('trade:completed', () => this.play('trade')),
      eventBus.on('audio:toggle', () => {
        this.muted = !this.muted;
        this.writeStoredMute(this.muted);
        if (!this.muted) this.unlockContext();
        eventBus.emit('audio:state', { muted: this.muted });
      }),
    );

    eventBus.emit('audio:state', { muted: this.muted });
  }

  isMuted(): boolean {
    return this.muted;
  }

  private readStoredMute(): boolean {
    try {
      return window.localStorage.getItem(MUTE_STORAGE_KEY) === '1';
    } catch {
      return false;
    }
  }

  private writeStoredMute(value: boolean): void {
    try {
      window.localStorage.setItem(MUTE_STORAGE_KEY, value ? '1' : '0');
    } catch {
      // ignore storage errors
    }
  }

  private readonly unlockContext = (): void => {
    try {
      const Ctor =
        window.AudioContext || (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
      if (!Ctor) return;
      const isNew = !this.ctx;
      if (!this.ctx) {
        this.ctx = new Ctor();
        this.noiseBuffer = this.buildNoiseBuffer(this.ctx);
      }
      if (this.ctx.state === 'suspended') {
        void this.ctx.resume().catch(() => {});
      }
      if (isNew || this.ctx.state !== 'running') {
        const silent = this.ctx.createBuffer(1, 1, 22050);
        const src = this.ctx.createBufferSource();
        src.buffer = silent;
        src.connect(this.ctx.destination);
        src.start(0);
      }
    } catch {
      // ignore in restricted environments
    }
  };

  private buildNoiseBuffer(ctx: AudioContext): AudioBuffer {
    const length = Math.floor(ctx.sampleRate * 0.6);
    const buffer = ctx.createBuffer(1, length, ctx.sampleRate);
    const data = buffer.getChannelData(0);
    for (let i = 0; i < length; i++) {
      data[i] = Math.random() * 2 - 1;
    }
    return buffer;
  }

  play(kind: SoundKind): void {
    if (this.muted) return;
    if (!this.ctx) this.unlockContext();
    const ctx = this.ctx;
    if (!ctx || ctx.state !== 'running') return;

    const nowMs = performance.now();
    const minGap = kind === 'core_explosion' ? 80 : 35;
    if (nowMs - (this.lastPlayedMs.get(kind) ?? 0) < minGap) return;
    this.lastPlayedMs.set(kind, nowMs);

    const t = ctx.currentTime;
    switch (kind) {
      case 'pulse':
        this.playTone(ctx, t, 'triangle', 780, 240, 0.085, 0.45);
        break;
      case 'railgun':
        this.playTone(ctx, t, 'sawtooth', 160, 42, 0.25, 0.8);
        this.playTone(ctx, t, 'square', 1350, 320, 0.14, 0.4);
        break;
      case 'scatter':
        this.playNoise(ctx, t, 'lowpass', 950, 0.15, 0.65);
        this.playTone(ctx, t, 'sawtooth', 220, 75, 0.14, 0.55);
        break;
      case 'module_break':
        this.playNoise(ctx, t, 'bandpass', 1100, 0.14, 0.6);
        this.playTone(ctx, t, 'square', 420, 120, 0.13, 0.4);
        break;
      case 'core_explosion':
        this.playTone(ctx, t, 'sine', 95, 26, 0.52, 0.95);
        this.playNoise(ctx, t, 'lowpass', 520, 0.5, 0.85);
        break;
      case 'salvage':
        this.playTone(ctx, t, 'sine', 660, 880, 0.06, 0.45);
        this.playTone(ctx, t + 0.055, 'sine', 880, 990, 0.07, 0.4);
        break;
      case 'dock':
        this.playNoise(ctx, t, 'bandpass', 700, 0.24, 0.4);
        this.playTone(ctx, t + 0.08, 'triangle', 180, 110, 0.18, 0.5);
        break;
      case 'trade':
        this.playTone(ctx, t, 'triangle', 880, 880, 0.055, 0.42);
        this.playTone(ctx, t + 0.05, 'triangle', 1175, 1175, 0.055, 0.42);
        this.playTone(ctx, t + 0.1, 'triangle', 1568, 1568, 0.075, 0.48);
        break;
    }
  }

  private playTone(
    ctx: AudioContext,
    startTime: number,
    type: OscillatorType,
    startFreq: number,
    endFreq: number,
    durationSec: number,
    level: number,
  ): void {
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = type;
    osc.frequency.setValueAtTime(Math.max(20, startFreq), startTime);
    osc.frequency.exponentialRampToValueAtTime(Math.max(20, endFreq), startTime + durationSec);

    gain.gain.setValueAtTime(0.0001, startTime);
    gain.gain.linearRampToValueAtTime(MASTER_VOLUME * level, startTime + 0.008);
    gain.gain.exponentialRampToValueAtTime(0.0001, startTime + durationSec);

    osc.connect(gain);
    gain.connect(ctx.destination);
    osc.start(startTime);
    osc.stop(startTime + durationSec + 0.01);
  }

  private playNoise(
    ctx: AudioContext,
    startTime: number,
    filterType: BiquadFilterType,
    cutoffHz: number,
    durationSec: number,
    level: number,
  ): void {
    if (!this.noiseBuffer) return;
    const src = ctx.createBufferSource();
    src.buffer = this.noiseBuffer;

    const filter = ctx.createBiquadFilter();
    filter.type = filterType;
    filter.frequency.setValueAtTime(cutoffHz, startTime);

    const gain = ctx.createGain();
    gain.gain.setValueAtTime(MASTER_VOLUME * level, startTime);
    gain.gain.exponentialRampToValueAtTime(0.0001, startTime + durationSec);

    src.connect(filter);
    filter.connect(gain);
    gain.connect(ctx.destination);
    src.start(startTime);
    src.stop(startTime + durationSec + 0.01);
  }

  destroy(): void {
    window.removeEventListener('touchstart', this.unlockContext);
    window.removeEventListener('touchend', this.unlockContext);
    window.removeEventListener('pointerdown', this.unlockContext);
    window.removeEventListener('keydown', this.unlockContext);
    for (const unsub of this.unsubscribers) unsub();
    this.unsubscribers.length = 0;
    if (this.ctx) {
      void this.ctx.close().catch(() => {});
      this.ctx = null;
    }
  }
}
