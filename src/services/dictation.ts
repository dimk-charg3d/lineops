/**
 * Диктовка текста (заявка о неисправности голосом).
 * В Android-приложении речь распознаёт система Android через мост LineOpsNative:
 * WebView сам не умеет. В браузере — Web Speech (Chrome, Edge, Яндекс Браузер).
 * Нет ни того, ни другого — кнопки микрофона нет, остаётся ввод текстом.
 */
export interface DictationCallbacks {
  onPartial?: (text: string) => void;
  onFinal: (text: string) => void;
  onError: (message: string) => void;
  onEnd: () => void;
}

interface NativeDictation { canListen?: () => boolean; listen?: () => void; stopListening?: () => void }
type W = Window & {
  LineOpsNative?: NativeDictation;
  __lineopsDictation?: (t: string) => void;
  __lineopsDictationPartial?: (t: string) => void;
  __lineopsDictationError?: (code: string) => void;
  __lineopsDictationState?: (s: string) => void;
  SpeechRecognition?: new () => WebSpeech;
  webkitSpeechRecognition?: new () => WebSpeech;
};
interface WebSpeech {
  lang: string; interimResults: boolean; continuous: boolean; maxAlternatives: number;
  onresult: ((e: { resultIndex: number; results: ArrayLike<ArrayLike<{ transcript: string }> & { isFinal: boolean }> }) => void) | null;
  onerror: ((e: { error: string }) => void) | null;
  onend: (() => void) | null;
  start(): void; stop(): void; abort(): void;
}

const win = (): W | null => (typeof window === 'undefined' ? null : (window as W));

const native = (): NativeDictation | null => {
  const n = win()?.LineOpsNative;
  try { return n?.listen && n.canListen?.() ? n : null; } catch { return null; }
};

const NATIVE_ERRORS: Record<string, string> = {
  no_match: 'Не расслышал. Скажите ещё раз или напишите текстом',
  network: 'Распознавание речи не отвечает: проверьте интернет',
  denied: 'Нет доступа к микрофону: разрешите его в настройках приложения',
  unavailable: 'На телефоне нет распознавания речи: напишите текстом',
  error: 'Не удалось распознать речь'
};
const WEB_ERRORS: Record<string, string> = {
  'no-speech': NATIVE_ERRORS.no_match,
  'not-allowed': 'Нет доступа к микрофону',
  network: NATIVE_ERRORS.network,
  'audio-capture': 'Микрофон не найден'
};

/** Можно ли диктовать на этом устройстве */
export function canDictate(): boolean {
  const w = win();
  return !!native() || !!(w?.SpeechRecognition || w?.webkitSpeechRecognition);
}

/** Начать диктовку; возвращает функцию «стоп» (дослушать и распознать сказанное) */
export function startDictation(cb: DictationCallbacks): () => void {
  const w = win();
  const n = native();
  if (w && n) {
    let done = false;
    const finish = () => {
      if (done) return;
      done = true;
      delete w.__lineopsDictation; delete w.__lineopsDictationPartial; delete w.__lineopsDictationError; delete w.__lineopsDictationState;
      cb.onEnd();
    };
    w.__lineopsDictationPartial = t => cb.onPartial?.(t);
    w.__lineopsDictation = t => { if (t.trim()) cb.onFinal(t.trim()); else cb.onError(NATIVE_ERRORS.no_match); finish(); };
    w.__lineopsDictationError = code => { cb.onError(NATIVE_ERRORS[code] ?? NATIVE_ERRORS.error); finish(); };
    w.__lineopsDictationState = () => undefined;
    n.listen!();
    return () => { try { n.stopListening?.(); } catch { /* оболочка без метода */ } };
  }
  const Ctor = w?.SpeechRecognition || w?.webkitSpeechRecognition;
  if (!Ctor) { cb.onError('Диктовка на этом устройстве недоступна: напишите текстом'); cb.onEnd(); return () => undefined; }
  const rec = new Ctor();
  rec.lang = 'ru-RU';
  rec.interimResults = true;
  rec.continuous = true;
  rec.maxAlternatives = 1;
  let final = '';
  rec.onresult = e => {
    let interim = '';
    for (let i = e.resultIndex; i < e.results.length; i++) {
      const r = e.results[i];
      if (r.isFinal) final += (final ? ' ' : '') + r[0].transcript.trim();
      else interim += (interim ? ' ' : '') + r[0].transcript.trim();
    }
    const current = (final + ' ' + interim).trim();
    if (current) {
      cb.onPartial?.(current);
      cb.onFinal(current);
    }
  };
  rec.onerror = e => { if (e.error !== 'aborted') cb.onError(WEB_ERRORS[e.error] ?? 'Не удалось распознать речь'); };
  rec.onend = () => { if (final.trim()) cb.onFinal(final.trim()); cb.onEnd(); };
  try { rec.start(); } catch { cb.onError('Микрофон занят'); cb.onEnd(); }
  return () => { try { rec.stop(); } catch { /* уже остановлен */ } };
}
