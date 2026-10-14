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

  /** Звук разрешён браузером */
  get unlocked(): boolean {
    return !!this.ctx && this.ctx.state === 'running';
  }

  get playing(): boolean {
    return this.toneTimer !== null || this.vibrateTimer !== null;
  }

  /** Вызывается из обработчика нажатия: создаёт и запускает аудиоконтекст, коротко пикает */
  async unlock(): Promise<boolean> {
    const Ctor: AudioCtor | undefined = typeof window !== 'undefined'
      ? (window.AudioContext || (window as unknown as { webkitAudioContext?: AudioCtor }).webkitAudioContext)
      : undefined;
    if (!Ctor) return false;
    try {
      if (!this.ctx) this.ctx = new Ctor();
      if (this.ctx.state !== 'running') await this.ctx.resume();
      this.beep(880, 0.12);
      return this.unlocked;
    } catch {
      return false;
    }
  }

  /** Сирена и вибрация до вызова stop() */
  start(): void {
    if (this.playing) return;
    if (typeof navigator !== 'undefined' && 'vibrate' in navigator) {
      const vibrate = () => { try { navigator.vibrate(VIBRATION_PATTERN); } catch { /* нет поддержки */ } };
      vibrate();
      this.vibrateTimer = setInterval(vibrate, 2200);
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
    if (this.toneTimer) clearInterval(this.toneTimer);
    if (this.vibrateTimer) clearInterval(this.vibrateTimer);
    this.toneTimer = null;
    this.vibrateTimer = null;
    try { this.osc?.stop(); } catch { /* уже остановлен */ }
    this.osc?.disconnect();
    this.gain?.disconnect();
    this.osc = null;
    this.gain = null;
    if (typeof navigator !== 'undefined' && 'vibrate' in navigator) {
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
}
