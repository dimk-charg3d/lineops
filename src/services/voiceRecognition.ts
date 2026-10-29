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
const LINEOPS_WORD = String.raw`(?:ла[йи]н|ляйн|лайм|лаин|лэйн|лайнэ|line|lane|lain)\s*-?\s*(?:[оэ]п+[сcз]?|о?[бп][сcз]|ops?|aps?|oops)|лайна\s*пс|лайн[оэ]п[сз]`;
/** «копилот», «ко-пилот», «копи лот», «copilot» и искажения («капилот», «копайлот», «коппилот»); «копилота», «копилоту» тоже */
const COPILOT_WORD = String.raw`[кк][оае]\s*-?\s*п+(?:и|ай|а|е|ы|о)\s*-?\s*л[оаеэ][тд][ауеом]{0,2}|ком+\s*-?\s*пи\s*-?\s*л[оаеэ][тд][ауе]?|(?:co|ko|cop)\s*-?\s*pilot|ко+\s*-?\s*пай\s*-?\s*лат`;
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
/** Дольше этого после слова команду не ждём, даже если распознаватель всё ещё что-то слышит */
export const WAKE_MAX_ARMED_MS = 20_000;
/** Текст после слова не меняется столько времени — команда сказана, не ждём финала от браузера */
export const WAKE_SETTLE_MS = 2500;
/** Без единого события от распознавателя столько времени — он завис, открываем заново */
export const WAKE_STALL_MS = 15_000;
/** В простое сессия старше этого открывается заново: долгая непрерывная сессия Chrome деградирует */
export const WAKE_MAX_SESSION_MS = 60_000;
const RESTART_MS = 250;
const MAX_BACKOFF_MS = 5000;

/** Ошибки, после которых слушать бессмысленно: остальные (сеть, микрофон занят) переживаем перезапуском */
const FATAL_ERRORS: Record<string, string> = {
  'not-allowed': 'Доступ к микрофону заблокирован в настройках браузера',
  'service-not-allowed': 'Доступ к микрофону заблокирован в настройках браузера',
  'language-not-supported': 'Браузер не распознаёт русскую речь'
};

/**
 * Последние события прослушивания для разбора «почему не отозвался»: в консоли браузера
 * `copy(__lineopsWake.join('\n'))` копирует их в буфер обмена.
 */
export const wakeLog: string[] = [];
function logWake(event: string) {
  const t = new Date();
  wakeLog.push(`${t.toLocaleTimeString('ru-RU', { hour12: false })}.${String(t.getMilliseconds()).padStart(3, '0')} ${event}`);
  if (wakeLog.length > 80) wakeLog.splice(0, wakeLog.length - 80);
}
if (typeof window !== 'undefined') (window as unknown as { __lineopsWake?: string[] }).__lineopsWake = wakeLog;

/**
 * Постоянное прослушивание в ожидании слова «Копилот» или «ЛайнОпс». Распознавание идёт непрерывно
 * и перезапускается само: когда браузер закрывает сессию, при сбое сети (с нарастающей паузой), если
 * распознаватель завис без событий, после каждой команды и раз в минуту простоя. Включается
 * пользователем явно: микрофон открыт всё время.
 * Автомат: ожидание → услышано слово → (команда в той же реплике | команда в следующей | таймаут) → ожидание.
 */
export class WakeWordSession {
  private rec: any = null;
  private enabled = false;
  private restartTimer: any = null;
  private armTimer: any = null;
  private settleTimer: any = null;
  private stallTimer: any = null;
  private lastEventAt = 0;
  private lastResultAt = 0;
  private openedAt = 0;
  private armedAt = 0;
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

  private get armed() { return this.armedIdx !== null || this.armedNext; }

  start() {
    if (this.enabled) return;
    if (!isSpeechRecognitionSupported()) {
      this.cb.onError('Браузер не поддерживает распознавание речи (используйте Chrome, Chromium, Edge)');
      return;
    }
    this.enabled = true;
    this.failures = 0;
    logWake('включено');
    this.open();
    this.stallTimer = setInterval(() => this.watchdog(), WAKE_STALL_MS / 3);
  }

  stop() {
    if (this.enabled) logWake('выключено');
    this.enabled = false;
    this.disarm();
    clearTimeout(this.restartTimer);
    this.restartTimer = null;
    clearInterval(this.stallTimer);
    this.stallTimer = null;
    this.close();
  }

  private watchdog() {
    if (!this.enabled || this.armed) return;
    const now = Date.now();
    if (now - this.lastEventAt > WAKE_STALL_MS) { logWake('завис без событий → заново'); this.open(); return; }
    // Старую сессию меняем в паузе речи, чтобы не обрезать фразу
    if (now - this.openedAt > WAKE_MAX_SESSION_MS && now - this.lastResultAt > 2000) { logWake('плановая смена сессии'); this.open(); }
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
    clearTimeout(this.settleTimer);
    this.armTimer = null;
    this.settleTimer = null;
    this.armedIdx = null;
    this.armedNext = false;
  }

  private arm() {
    clearTimeout(this.armTimer);
    const left = WAKE_MAX_ARMED_MS - (Date.now() - this.armedAt);
    this.armTimer = setTimeout(() => {
      logWake('команды не было');
      this.disarm();
      this.cb.onTimeout();
      this.restartSoon();
    }, Math.max(0, Math.min(WAKE_COMMAND_WINDOW_MS, left)));
  }

  private command(text: string, alts: string[]) {
    logWake(`команда: ${text}`);
    this.disarm();
    this.cb.onCommand(text, alts.map(a => textAfterWakeWord(a) ?? a).filter(Boolean));
    // Свежая сессия: счётчик реплик с нуля, а недоделанная «бесконечная» реплика не мешает следующему слову
    this.restartSoon();
  }

  private restartSoon() {
    if (!this.enabled) return;
    clearTimeout(this.restartTimer);
    this.restartTimer = setTimeout(() => { if (this.enabled) this.open(); }, RESTART_MS);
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
    clearTimeout(this.settleTimer);
    this.settleTimer = null;
    this.close();
    this.woken.clear();
    this.done.clear();
    // Новая сессия не помнит индексы реплик прошлой: ожидание команды из той же реплики переносим на следующую
    if (this.armedIdx !== null) { this.armedIdx = null; this.armedNext = true; }
    this.lastEventAt = this.openedAt = Date.now();
    let rec: any;
    try { rec = this.factory(); } catch (e: any) { this.enabled = false; this.cb.onError(e?.message || 'Не удалось запустить микрофон'); return; }
    this.rec = rec;
    rec.lang = 'ru-RU';
    rec.continuous = true;
    rec.interimResults = true;
    rec.maxAlternatives = 3;
    rec.onstart = () => { this.lastEventAt = Date.now(); };
    rec.onresult = (e: any) => { this.lastEventAt = this.lastResultAt = Date.now(); this.failures = 0; this.handle(e); };
    rec.onerror = (e: any) => {
      this.lastEventAt = Date.now();
      const err = e?.error;
      if (err === 'aborted' || err === 'no-speech') return;   // штатно: перезапустится в onend
      logWake(`ошибка ${err}`);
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
    try { rec.start(); } catch { logWake('start не удался'); this.failures++; this.scheduleOpen(); }
  }

  private handle(event: any) {
    for (let i = event.resultIndex; i < event.results.length; i++) {
      const res = event.results[i];
      const text: string = res?.[0]?.transcript ?? '';
      if (!text || this.done.has(i)) continue;
      const hyps: string[] = [text];
      for (let k = 1; k < (res.length || 1); k++) if (res[k]?.transcript?.trim()) hyps.push(res[k].transcript.trim());
      const alts = hyps.slice(1);

      // слово услышали уже в промежуточном результате (в любой из гипотез): анимация сразу, не дожидаясь конца фразы
      if (!this.armed && !this.woken.has(i) && wakeRest(hyps) !== null) {
        this.woken.add(i);
        this.armedIdx = i;
        this.armedAt = Date.now();
        logWake(`слово: ${text}`);
        this.cb.onWake();
      }
      // Пока человек договаривает команду, окно ожидания не истекает (но не дольше WAKE_MAX_ARMED_MS)
      if (this.armedIdx === i || this.armedNext) this.arm();

      if (!res.isFinal) {
        // Браузер может долго не закрывать фразу (шум в помещении): команда принимается, когда текст перестал меняться
        if (this.armedIdx === i || this.armedNext) {
          clearTimeout(this.settleTimer);
          this.settleTimer = setTimeout(() => this.settle(i, hyps, this.armedIdx === i), WAKE_SETTLE_MS);
        }
        continue;
      }
      this.done.add(i);

      if (this.armedIdx === i) {
        // В финале распознаватель мог переписать само слово: тогда команда — реплика без первого слова
        const rest = wakeRest(hyps) ?? text.trim().split(/\s+/).slice(1).join(' ');
        if (rest) this.command(rest, alts);
        else {
          // одно слово: команда придёт следующей репликой
          clearTimeout(this.settleTimer);
          this.armedIdx = null;
          this.armedNext = true;
          this.arm();
        }
      } else if (this.armedNext) {
        // «Копилот… Копилот, отмена 104» — повторённое слово в команду не попадает
        const cmd = textAfterWakeWord(text) ?? text.trim();
        if (cmd) this.command(cmd, alts);
        else this.arm();
      }
    }
  }

  /** Промежуточный текст реплики не менялся WAKE_SETTLE_MS: считаем его окончательным */
  private settle(i: number, hyps: string[], sameUtterance: boolean) {
    if (!this.enabled || this.done.has(i)) return;
    if (sameUtterance ? this.armedIdx !== i : !this.armedNext) return;
    const cmd = sameUtterance ? wakeRest(hyps) : (textAfterWakeWord(hyps[0]) ?? hyps[0].trim());
    if (!cmd) return;   // пока только само слово — ждём продолжения
    logWake('фраза без финала, беру как есть');
    this.done.add(i);
    this.command(cmd, hyps.slice(1));
  }
}
