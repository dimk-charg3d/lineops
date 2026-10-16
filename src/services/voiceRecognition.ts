/**
 * ============================================================================
 * РАСПОЗНАВАНИЕ РЕЧИ И АВИАЦИОННЫЕ ЗВУКОВЫЕ СИГНАЛЫ (Web Speech + Web Audio)
 * ----------------------------------------------------------------------------
 * 100% бесплатно, 0 внешних библиотек и ассетов:
 * - Web Speech API для мгновенного русского распознавания речи
 * - Синтез радио-сигналов (squelch, roger beep) через Web Audio API
 * ============================================================================
 */

export interface SpeechRecognitionCallbacks {
  onStart: () => void;
  onInterim: (interimText: string) => void;
  onFinal: (finalText: string) => void;
  onError: (error: string) => void;
  onEnd: () => void;
}

// Проверка поддержки Web Speech API
export function isSpeechRecognitionSupported(): boolean {
  if (typeof window === 'undefined') return false;
  return 'SpeechRecognition' in window || 'webkitSpeechRecognition' in window;
}

/** Синтез авиационных радио-звуков через Web Audio API */
class RadioAudioSynth {
  private ctx: AudioContext | null = null;

  private getContext(): AudioContext | null {
    if (typeof window === 'undefined') return null;
    if (!this.ctx) {
      const AudioCtx = window.AudioContext || (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
      if (AudioCtx) this.ctx = new AudioCtx();
    }
    if (this.ctx && this.ctx.state === 'suspended') {
      this.ctx.resume().catch(() => {});
    }
    return this.ctx;
  }

  /** Звук нажатия тангенты рации (PTT Open) */
  playMicOpen() {
    const ctx = this.getContext();
    if (!ctx) return;
    try {
      const t = ctx.currentTime;
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();

      osc.type = 'sine';
      osc.frequency.setValueAtTime(800, t);
      osc.frequency.exponentialRampToValueAtTime(1400, t + 0.04);

      gain.gain.setValueAtTime(0.08, t);
      gain.gain.exponentialRampToValueAtTime(0.001, t + 0.05);

      osc.connect(gain);
      gain.connect(ctx.destination);
      osc.start(t);
      osc.stop(t + 0.05);
    } catch { /* без звука */ }
  }

  /** Звук подтверждения команды (Roger Beep) */
  playRogerBeep() {
    const ctx = this.getContext();
    if (!ctx) return;
    try {
      const t = ctx.currentTime;
      // Двухтональный короткий сигнал подтверждения
      [1046.5, 1318.5].forEach((freq, idx) => {
        const osc = ctx.createOscillator();
        const gain = ctx.createGain();
        const start = t + idx * 0.06;

        osc.type = 'triangle';
        osc.frequency.setValueAtTime(freq, start);

        gain.gain.setValueAtTime(0.07, start);
        gain.gain.exponentialRampToValueAtTime(0.001, start + 0.055);

        osc.connect(gain);
        gain.connect(ctx.destination);
        osc.start(start);
        osc.stop(start + 0.06);
      });
    } catch { /* без звука */ }
  }

  /** Звук отмены / ошибки */
  playCancel() {
    const ctx = this.getContext();
    if (!ctx) return;
    try {
      const t = ctx.currentTime;
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();

      osc.type = 'sawtooth';
      osc.frequency.setValueAtTime(260, t);
      osc.frequency.exponentialRampToValueAtTime(180, t + 0.08);

      gain.gain.setValueAtTime(0.05, t);
      gain.gain.exponentialRampToValueAtTime(0.001, t + 0.09);

      osc.connect(gain);
      gain.connect(ctx.destination);
      osc.start(t);
      osc.stop(t + 0.09);
    } catch { /* без звука */ }
  }
}

export const radioAudio = new RadioAudioSynth();

/** Управление распознаванием речи через браузер */
export class VoiceRecognitionSession {
  private recognition: any = null;
  private isListening = false;
  private callbacks: SpeechRecognitionCallbacks;

  constructor(callbacks: SpeechRecognitionCallbacks) {
    this.callbacks = callbacks;
  }

  start() {
    if (this.isListening) return;

    if (!isSpeechRecognitionSupported()) {
      this.callbacks.onError('Браузер не поддерживает распознавание речи (используйте Chrome, Chromium, Edge)');
      return;
    }

    try {
      const SpeechRecognition = (window as any).SpeechRecognition || (window as any).webkitSpeechRecognition;
      this.recognition = new SpeechRecognition();
      this.recognition.lang = 'ru-RU';
      this.recognition.continuous = false;
      this.recognition.interimResults = true;
      this.recognition.maxAlternatives = 1;

      this.recognition.onstart = () => {
        this.isListening = true;
        radioAudio.playMicOpen();
        this.callbacks.onStart();
      };

      this.recognition.onresult = (event: any) => {
        let interim = '';
        let final = '';

        for (let i = event.resultIndex; i < event.results.length; ++i) {
          const trans = event.results[i][0].transcript;
          if (event.results[i].isFinal) {
            final += trans;
          } else {
            interim += trans;
          }
        }

        if (interim) this.callbacks.onInterim(interim);
        if (final) {
          this.callbacks.onFinal(final);
          this.stop();
        }
      };

      this.recognition.onerror = (event: any) => {
        const error = event.error;
        if (error === 'no-speech') {
          this.callbacks.onError('Речь не обнаружена');
        } else if (error === 'not-allowed') {
          this.callbacks.onError('Доступ к микрофону заблокирован в настройках браузера');
        } else {
          this.callbacks.onError(`Ошибка микрофона: ${error}`);
        }
      };

      this.recognition.onend = () => {
        this.isListening = false;
        this.callbacks.onEnd();
      };

      this.recognition.start();
    } catch (err: any) {
      this.callbacks.onError(err?.message || 'Не удалось запустить микрофон');
    }
  }

  stop() {
    if (!this.isListening || !this.recognition) return;
    try {
      this.recognition.stop();
    } catch { /* игнорируем */ }
    this.isListening = false;
  }
}
