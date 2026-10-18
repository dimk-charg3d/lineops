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
  /** alternatives — остальные гипотезы распознавания (до 3 вместе с основной) */
  onFinal: (finalText: string, alternatives?: string[]) => void;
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
  private startRetryTimer: any = null;

  constructor(callbacks: SpeechRecognitionCallbacks) {
    this.callbacks = callbacks;
  }

  start() {
    if (this.isListening) return;

    if (!isSpeechRecognitionSupported()) {
      this.callbacks.onError('Браузер не поддерживает распознавание речи (используйте Chrome, Chromium, Edge)');
      return;
    }

    // Полный сброс предыдущего экземпляра перед запуском нового
    this.abort();

    try {
      const SpeechRecognition = (window as any).SpeechRecognition || (window as any).webkitSpeechRecognition;
      const rec = new SpeechRecognition();
      this.recognition = rec;
      rec.lang = 'ru-RU';
      rec.continuous = false;
      rec.interimResults = true;
      rec.maxAlternatives = 3;

      rec.onstart = () => {
        this.isListening = true;
        radioAudio.playMicOpen();
        this.callbacks.onStart();
      };

      rec.onresult = (event: any) => {
        let interim = '';
        let final = '';
        const alts: string[] = [];

        for (let i = event.resultIndex; i < event.results.length; ++i) {
          const trans = event.results[i]?.[0]?.transcript || '';
          if (event.results[i]?.isFinal) {
            final += trans;
            for (let k = 1; k < (event.results[i].length || 1); k++) {
              const alt = event.results[i][k]?.transcript;
              if (alt && alt.trim()) alts.push(alt.trim());
            }
          } else {
            interim += trans;
          }
        }

        if (interim) this.callbacks.onInterim(interim);
        if (final && final.trim()) {
          this.stop();
          this.callbacks.onFinal(final.trim(), alts);
        }
      };

      rec.onerror = (event: any) => {
        const error = event.error;
        // 'aborted' — штатная отмена сессии браузером при перезапуске, не является ошибкой
        if (error === 'aborted') {
          return;
        }
        this.isListening = false;
        if (error === 'no-speech') {
          this.callbacks.onError('Речь не обнаружена');
        } else if (error === 'not-allowed') {
          this.callbacks.onError('Доступ к микрофону заблокирован в настройках браузера');
        } else {
          this.callbacks.onError(`Ошибка микрофона: ${error}`);
        }
      };

      rec.onend = () => {
        this.isListening = false;
        this.callbacks.onEnd();
      };

      const tryStart = () => {
        try {
          if (this.recognition === rec) {
            rec.start();
          }
        } catch (startErr: any) {
          // Если браузер ещё освобождает микрофон после предыдущей сессии,
          // делаем мягкую попытку запуска через 200мс вместо падения
          this.startRetryTimer = setTimeout(() => {
            try {
              if (this.recognition === rec) {
                rec.start();
              }
            } catch (retryErr: any) {
              this.isListening = false;
              this.callbacks.onError(retryErr?.message || 'Не удалось запустить микрофон');
            }
          }, 200);
        }
      };

      tryStart();
    } catch (err: any) {
      this.isListening = false;
      this.callbacks.onError(err?.message || 'Не удалось запустить микрофон');
    }
  }

  stop() {
    this.isListening = false;
    if (this.startRetryTimer) {
      clearTimeout(this.startRetryTimer);
      this.startRetryTimer = null;
    }
    if (this.recognition) {
      try {
        this.recognition.stop();
      } catch { /* игнорируем */ }
    }
  }

  abort() {
    this.isListening = false;
    if (this.startRetryTimer) {
      clearTimeout(this.startRetryTimer);
      this.startRetryTimer = null;
    }
    if (this.recognition) {
      const old = this.recognition;
      try {
        old.onstart = null;
        old.onresult = null;
        old.onerror = null;
        old.onend = null;
        old.abort();
      } catch { /* игнорируем */ }
      this.recognition = null;
    }
  }
}

