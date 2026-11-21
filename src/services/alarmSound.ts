/**
 * ============================================================================
 * ЗВУК И ВИБРАЦИЯ ТРЕВОГИ AOG (ALARM SOUND)
 * ----------------------------------------------------------------------------
 * Сирена синтезируется WebAudio (двухтональная, как у спецслужб), файлов нет.
 * Вибрация — Vibration API, где он есть (Android); iOS вибрацию из браузера
 * не поддерживает.
 *
 * Браузер не даёт странице звучать, пока человек ни разу не нажал на неё.
 * Поэтому звук «разблокируется» кнопкой при входе в смену (unlock), а дальше
 * тревога включается сама.
 * ============================================================================
 */

type AudioCtor = typeof AudioContext;

const VIBRATION_PATTERN = [500, 200, 500, 200, 500];
/** Смена тона сирены, мс */
const TONE_STEP_MS = 450;
const TONES = [760, 1180];

export class AlarmSound {
  private ctx: AudioContext | null = null;
  private osc: OscillatorNode | null = null;
  private gain: GainNode | null = null;
  private toneTimer: ReturnType<typeof setInterval> | null = null;
  private vibrateTimer: ReturnType<typeof setInterval> | null = null;
  private tone = 0;

  private autoResume = () => {
    if (!this.ctx) {
      const Ctor: AudioCtor | undefined = window.AudioContext || (window as unknown as { webkitAudioContext?: AudioCtor }).webkitAudioContext;
      if (Ctor) {
        try { this.ctx = new Ctor(); } catch {}
      }
    }
    if (this.ctx && this.ctx.state === 'suspended') {
      void this.ctx.resume();
    }
  };

  constructor() {
    if (typeof window !== 'undefined') {
      window.addEventListener('pointerdown', this.autoResume, { passive: true });
      window.addEventListener('keydown', this.autoResume, { passive: true });
    }
  }

  /** Звук разрешён браузером */
  get unlocked(): boolean {
    return !!this.ctx && this.ctx.state === 'running';
  }

  get playing(): boolean {
    return this.toneTimer !== null || this.vibrateTimer !== null;
  }

  /** Создаёт и запускает аудиоконтекст */
  async unlock(): Promise<boolean> {
    const Ctor: AudioCtor | undefined = typeof window !== 'undefined'
      ? (window.AudioContext || (window as unknown as { webkitAudioContext?: AudioCtor }).webkitAudioContext)
      : undefined;
    if (!Ctor) return false;
    try {
      if (!this.ctx) this.ctx = new Ctor();
      if (this.ctx.state !== 'running') await this.ctx.resume();
      return this.unlocked;
    } catch {
      return false;
    }
  }

  /** Сирена и вибрация до вызова stop() */
  start(): void {
    if (this.playing) return;
    if (typeof window !== 'undefined') {
      window.addEventListener('pointerdown', this.autoResume, { passive: true });
      window.addEventListener('keydown', this.autoResume, { passive: true });
    }
    if (typeof navigator !== 'undefined' && 'vibrate' in navigator) {
      const vibrate = () => { try { navigator.vibrate(VIBRATION_PATTERN); } catch { /* нет поддержки */ } };
      vibrate();
      this.vibrateTimer = setInterval(vibrate, 2200);
    }
    const Ctor: AudioCtor | undefined = typeof window !== 'undefined'
      ? (window.AudioContext || (window as unknown as { webkitAudioContext?: AudioCtor }).webkitAudioContext)
      : undefined;
    if (Ctor && !this.ctx) {
      try { this.ctx = new Ctor(); } catch {}
    }
    if (this.ctx && this.ctx.state === 'suspended') {
      try { void this.ctx.resume(); } catch {}
    }
    if (!this.unlocked || !this.ctx) return;
    const ctx = this.ctx;
    this.gain = ctx.createGain();
    this.gain.gain.value = 0.18;
    this.gain.connect(ctx.destination);
    this.osc = ctx.createOscillator();
    this.osc.type = 'square';
    this.osc.frequency.value = TONES[0];
    this.osc.connect(this.gain);
    this.osc.start();
    this.toneTimer = setInterval(() => {
      if (!this.osc || !this.ctx) return;
      this.tone = (this.tone + 1) % TONES.length;
      this.osc.frequency.setValueAtTime(TONES[this.tone], this.ctx.currentTime);
    }, TONE_STEP_MS);
  }

  stop(): void {
    if (typeof window !== 'undefined') {
      window.removeEventListener('pointerdown', this.autoResume);
      window.removeEventListener('keydown', this.autoResume);
    }
    if (this.toneTimer) clearInterval(this.toneTimer);
    const wasVibrating = this.vibrateTimer !== null;
    if (this.vibrateTimer) clearInterval(this.vibrateTimer);
    this.toneTimer = null;
    this.vibrateTimer = null;
    try { this.osc?.stop(); } catch { /* уже остановлен */ }
    this.osc?.disconnect();
    this.gain?.disconnect();
    this.osc = null;
    this.gain = null;
    if (wasVibrating && typeof navigator !== 'undefined' && 'vibrate' in navigator) {
      try { navigator.vibrate(0); } catch { /* нет поддержки */ }
    }
  }

  private beep(freq: number, seconds: number) {
    if (!this.ctx) return;
    const g = this.ctx.createGain();
    g.gain.value = 0.12;
    g.connect(this.ctx.destination);
    const o = this.ctx.createOscillator();
    o.frequency.value = freq;
    o.connect(g);
    o.start();
    o.stop(this.ctx.currentTime + seconds);
  }

  /** Мягкий двухтональный сигнал уведомления (для перекомплектации / переназначения — не сирена) */
  notify(): void {
    if (!this.unlocked || !this.ctx) return;
    try {
      const now = this.ctx.currentTime;
      const g = this.ctx.createGain();
      g.gain.setValueAtTime(0.08, now);
      g.gain.exponentialRampToValueAtTime(0.0001, now + 0.32);
      g.connect(this.ctx.destination);
      const o = this.ctx.createOscillator();
      o.type = 'sine';
      o.frequency.setValueAtTime(587.33, now); // D5
      o.frequency.setValueAtTime(880, now + 0.11); // A5
      o.connect(g);
      o.start(now);
      o.stop(now + 0.32);
    } catch {
      // AudioContext interrupted
    }
  }
}

/** Standalone воспроизведение мягкого уведомления (без сирены) */
export function playNotificationChime(): void {
  try {
    const Ctor: AudioCtor | undefined = typeof window !== 'undefined'
      ? (window.AudioContext || (window as unknown as { webkitAudioContext?: AudioCtor }).webkitAudioContext)
      : undefined;
    if (!Ctor) return;
    const ctx = new Ctor();
    const now = ctx.currentTime;
    const g = ctx.createGain();
    g.gain.setValueAtTime(0.08, now);
    g.gain.exponentialRampToValueAtTime(0.0001, now + 0.32);
    g.connect(ctx.destination);
    const o = ctx.createOscillator();
    o.type = 'sine';
    o.frequency.setValueAtTime(587.33, now);
    o.frequency.setValueAtTime(880, now + 0.11);
    o.connect(g);
    o.start(now);
    o.stop(now + 0.32);
    setTimeout(() => { try { void ctx.close(); } catch {} }, 500);
  } catch {
    // audio context blocked by browser policy
  }
}
