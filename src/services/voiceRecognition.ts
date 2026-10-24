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
          // По кнопке тоже говорят «Копилот, на 104 …»: обращение в команду не входит
          const strip = (t: string) => textAfterWakeWord(t) || t;
          this.callbacks.onFinal(strip(final.trim()), alts.map(strip));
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


// ---------------------------------------------------------------------------
// Слова-активаторы «Копилот» и «ЛайнОпс»
// ---------------------------------------------------------------------------

/** «лайнопс», «лайн опс», «лайн-опс», «line ops» и частые искажения Web Speech («лайн обс», «ляйнопс», «лайм опс», «лайна пс») */
const LINEOPS_WORD = String.raw`(?:ла[йи]н|ляйн|лайм|line)\s*-?\s*(?:оп+[сc]?|об[сc]|ops)|лайна\s*пс`;
/** «копилот», «ко-пилот», «копи лот», «copilot» и искажения («капилот», «копайлот», «коппилот»); «копилота», «копилоту» тоже */
const COPILOT_WORD = String.raw`к[оа]\s*-?\s*п+(?:и|ай|а)\s*л[оаеэ]т[ауе]?|co\s*-?\s*pilot`;
const WAKE_RE = new RegExp(String.raw`(?<![а-яёa-z])(?:${LINEOPS_WORD}|${COPILOT_WORD})(?![а-яёa-z])`, 'i');
const LEADING_WAKE_RE = new RegExp(String.raw`^(?:${LINEOPS_WORD}|${COPILOT_WORD})(?![а-яёa-z])`, 'i');
const LEADING_PUNCT_RE = /^[\s,.:;!?-]+/;

/**
 * Если в реплике есть «Копилот» или «ЛайнОпс», возвращает текст после слова (возможно пустой), иначе null.
 * «Копилот, 104 течь масла» → «104 течь масла»; «ЛайнОпс Копилот отмена» → «отмена»; «ЛайнОпс» → «».
 */
export function textAfterWakeWord(text: string): string | null {
  const m = WAKE_RE.exec(text);
  if (!m) return null;
  let rest = text.slice(m.index + m[0].length).replace(LEADING_PUNCT_RE, '');
  // «ЛайнОпс Копилот, …» — полное имя помощника: второе слово тоже не часть команды
  for (let w = LEADING_WAKE_RE.exec(rest); w; w = LEADING_WAKE_RE.exec(rest)) {
    rest = rest.slice(w[0].length).replace(LEADING_PUNCT_RE, '');
  }
  return rest.trim();
}

/** Остаток после слова из основной гипотезы или из любой альтернативной; null — слова нет ни в одной */
function wakeRest(texts: string[]): string | null {
  let found: string | null = null;
  for (const t of texts) {
    const rest = textAfterWakeWord(t);
    if (rest) return rest;
    if (rest !== null) found = '';
  }
  return found;
}

export interface WakeWordCallbacks {
  /** Слово услышано: включить анимацию и сигнал */
  onWake: () => void;
  /** Команда после слова: в той же реплике или в следующей */
  onCommand: (text: string, alternatives: string[]) => void;
  /** Слово было, команды не последовало за отведённое время */
  onTimeout: () => void;
  /** Прослушивание невозможно (нет доступа к микрофону, браузер не умеет): оно выключено */
  onError: (error: string) => void;
}

/** Окно ожидания команды после слова, мс; пока человек говорит, оно продлевается */
export const WAKE_COMMAND_WINDOW_MS = 8000;
/** Без единого события от распознавателя столько времени — он завис, открываем заново */
export const WAKE_STALL_MS = 30_000;
const RESTART_MS = 250;
const MAX_BACKOFF_MS = 5000;

/** Ошибки, после которых слушать бессмысленно: остальные (сеть, микрофон занят) переживаем перезапуском */
const FATAL_ERRORS: Record<string, string> = {
  'not-allowed': 'Доступ к микрофону заблокирован в настройках браузера',
  'service-not-allowed': 'Доступ к микрофону заблокирован в настройках браузера',
  'language-not-supported': 'Браузер не распознаёт русскую речь'
};

/**
 * Постоянное прослушивание в ожидании слова «Копилот» или «ЛайнОпс». Распознавание идёт непрерывно
 * и перезапускается само: когда браузер закрывает сессию, при сбое сети (с нарастающей паузой) и
 * если распознаватель завис без событий. Включается пользователем явно: микрофон открыт всё время.
 * Автомат: ожидание → услышано слово → (команда в той же реплике | команда в следующей | таймаут) → ожидание.
 */
export class WakeWordSession {
  private rec: any = null;
  private enabled = false;
  private restartTimer: any = null;
  private armTimer: any = null;
  private stallTimer: any = null;
  private lastEventAt = 0;
  private failures = 0;
  /** Индексы реплик, уже разобранных в этом сеансе распознавания */
  private woken = new Set<number>();
  private done = new Set<number>();
  /** Реплика, в которой услышано слово; ждём её финал */
  private armedIdx: number | null = null;
  /** Слово было сказано отдельно: командой станет следующая реплика */
  private armedNext = false;

  constructor(
    private cb: WakeWordCallbacks,
    private factory: () => any = () => {
      const R = (window as any).SpeechRecognition || (window as any).webkitSpeechRecognition;
      return new R();
    }
  ) {}

  get isEnabled() { return this.enabled; }

  start() {
    if (this.enabled) return;
    if (!isSpeechRecognitionSupported()) {
      this.cb.onError('Браузер не поддерживает распознавание речи (используйте Chrome, Chromium, Edge)');
      return;
    }
    this.enabled = true;
    this.failures = 0;
    this.open();
    this.stallTimer = setInterval(() => {
      if (this.enabled && this.armedIdx === null && !this.armedNext && Date.now() - this.lastEventAt > WAKE_STALL_MS) this.open();
    }, WAKE_STALL_MS / 3);
  }

  stop() {
    this.enabled = false;
    this.disarm();
    clearTimeout(this.restartTimer);
    this.restartTimer = null;
    clearInterval(this.stallTimer);
    this.stallTimer = null;
    this.close();
  }

  private close() {
    const old = this.rec;
    this.rec = null;
    if (!old) return;
    try {
      old.onstart = old.onresult = old.onerror = old.onend = null;
      old.abort();
    } catch { /* уже закрыто */ }
  }

  private disarm() {
    clearTimeout(this.armTimer);
    this.armTimer = null;
    this.armedIdx = null;
    this.armedNext = false;
  }

  private arm() {
    clearTimeout(this.armTimer);
    this.armTimer = setTimeout(() => {
      this.disarm();
      this.cb.onTimeout();
    }, WAKE_COMMAND_WINDOW_MS);
  }

  private scheduleOpen() {
    clearTimeout(this.restartTimer);
    // После сбоев пауза растёт (0,25 → 0,5 → 1 → … 5 с), чтобы не долбить упавший сервис распознавания
    const delay = Math.min(MAX_BACKOFF_MS, RESTART_MS * 2 ** Math.min(this.failures, 5));
    this.restartTimer = setTimeout(() => { if (this.enabled) this.open(); }, delay);
  }

  private open() {
    clearTimeout(this.restartTimer);
    this.restartTimer = null;
    this.close();
    this.woken.clear();
    this.done.clear();
    // Новая сессия не помнит индексы реплик прошлой: ожидание команды из той же реплики переносим на следующую
    if (this.armedIdx !== null) { this.armedIdx = null; this.armedNext = true; }
    this.lastEventAt = Date.now();
    let rec: any;
    try { rec = this.factory(); } catch (e: any) { this.enabled = false; this.cb.onError(e?.message || 'Не удалось запустить микрофон'); return; }
    this.rec = rec;
    rec.lang = 'ru-RU';
    rec.continuous = true;
    rec.interimResults = true;
    rec.maxAlternatives = 3;
    rec.onstart = () => { this.lastEventAt = Date.now(); };
    rec.onresult = (e: any) => { this.lastEventAt = Date.now(); this.failures = 0; this.handle(e); };
    rec.onerror = (e: any) => {
      this.lastEventAt = Date.now();
      const err = e?.error;
      if (err === 'aborted' || err === 'no-speech') return;   // штатно: перезапустится в onend
      const fatal = FATAL_ERRORS[err];
      if (fatal) {
        // Браузер сам закроет сессию; onend увидит enabled = false и не перезапустит
        this.enabled = false;
        this.disarm();
        clearInterval(this.stallTimer);
        this.stallTimer = null;
        this.cb.onError(fatal);
        return;
      }
      // network, audio-capture и прочее: не выключаемся, а пробуем снова с паузой
      this.failures++;
    };
    rec.onend = () => {
      // Chrome закрывает непрерывную сессию по тишине, по времени и при сбое: открываем заново, пока включено
      if (!this.enabled || this.rec !== rec) return;
      this.scheduleOpen();
    };
    try { rec.start(); } catch { this.failures++; this.scheduleOpen(); }
  }

  private handle(event: any) {
    for (let i = event.resultIndex; i < event.results.length; i++) {
      const res = event.results[i];
      const text: string = res?.[0]?.transcript ?? '';
      if (!text) continue;
      const hyps: string[] = [text];
      for (let k = 1; k < (res.length || 1); k++) if (res[k]?.transcript?.trim()) hyps.push(res[k].transcript.trim());

      // слово услышали уже в промежуточном результате (в любой из гипотез): анимация сразу, не дожидаясь конца фразы
      if (this.armedIdx === null && !this.armedNext && !this.woken.has(i) && wakeRest(hyps) !== null) {
        this.woken.add(i);
        this.armedIdx = i;
        this.cb.onWake();
      }
      // Пока человек договаривает команду, окно ожидания не истекает
      if ((this.armedIdx === i || this.armedNext) && !this.done.has(i)) this.arm();

      if (!res.isFinal || this.done.has(i)) continue;
      this.done.add(i);
      const alts = hyps.slice(1);

      if (this.armedIdx === i) {
        // В финале распознаватель мог переписать само слово: тогда команда — реплика без первого слова
        const rest = wakeRest(hyps) ?? text.trim().split(/\s+/).slice(1).join(' ');
        if (rest) {
          this.disarm();
          this.cb.onCommand(rest, alts.map(a => textAfterWakeWord(a) ?? a).filter(Boolean));
        } else {
          // одно слово: команда придёт следующей репликой
          this.armedIdx = null;
          this.armedNext = true;
          this.arm();
        }
      } else if (this.armedNext) {
        // «Копилот… Копилот, отмена 104» — повторённое слово в команду не попадает
        const command = textAfterWakeWord(text) ?? text.trim();
        if (!command) { this.arm(); continue; }
        this.disarm();
        this.cb.onCommand(command, alts.map(a => textAfterWakeWord(a) ?? a).filter(Boolean));
      }
    }
  }
}
