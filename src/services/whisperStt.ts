/**
 * Распознавание речи копилота на своей машине: whisper.cpp (scripts/stt/run.sh),
 * без облака. Запись — с микрофона через MediaRecorder; конец фразы — по тишине
 * (уровень звука ниже фона 0,8 с после речи) или по второму нажатию кнопки.
 * Если локального распознавания нет, копилот работает через Web Speech браузера.
 *
 * Интерфейс тот же, что у VoiceRecognitionSession: start / stop / abort и те же
 * колбэки, поэтому виджету всё равно, кто распознаёт.
 */
import type { SpeechRecognitionCallbacks } from './voiceRecognition';
import { ApronNoiseFilter } from './voiceAudioFilter';

const URL_KEY = 'lineops.stt.url';
export const DEFAULT_STT_URL = 'http://127.0.0.1:8178';

export const sttUrl = (): string => {
  try { return localStorage.getItem(URL_KEY) || DEFAULT_STT_URL; } catch { return DEFAULT_STT_URL; }
};

/**
 * Подсказка модели: слова, которые диспетчер говорит чаще всего. Whisper склонен писать
 * их правильно, если видел в начале текста: «AOG», номера стоянок, названия аэропортов.
 */
export const BASE_PROMPT = 'Копилот. Вызов на стоянку 104, течь масла, стружка в маслофильтре, шасси. Срочно, AOG, тревога. '
  + 'Отмена 115. Открой параметры. Открой аэропорт Пулково. Вернись в Шереметьево. Пауза. Метель. Сценарий показ с телефоном.';

/** Формирует подсказку для Whisper с автоматическим подтягиванием добавленных типов заявок */
export function whisperPrompt(customFaults?: Array<{ name: string }>): string {
  if (!customFaults || customFaults.length === 0) return BASE_PROMPT;
  const names = customFaults.map(c => c.name.trim()).filter(Boolean);
  if (!names.length) return BASE_PROMPT;
  return `${BASE_PROMPT} Заявки: ${names.join(', ')}.`;
}

let probe: { at: number; ok: boolean } | null = null;

/** Есть ли локальное распознавание; ответ помнится 30 с */
export async function isWhisperAvailable(force = false): Promise<boolean> {
  if (typeof window === 'undefined' || typeof MediaRecorder === 'undefined') return false;
  if (!force && probe && Date.now() - probe.at < 30_000) return probe.ok;
  let ok = false;
  try {
    const ctrl = new AbortController();
    const t = setTimeout(() => ctrl.abort(), 1200);
    const res = await fetch(`${sttUrl()}/`, { signal: ctrl.signal });
    clearTimeout(t);
    ok = res.ok;
  } catch { ok = false; }
  probe = { at: Date.now(), ok };
  return ok;
}

/** Служебные пометки Whisper вместо речи: «[BLANK_AUDIO]», «(музыка)» */
export const cleanWhisperText = (s: string): string =>
  s.replace(/\[[^\]]*\]|\([^)]*\)|\*[^*]*\*/g, ' ').replace(/\s+/g, ' ').trim();

export class WhisperSession {
  private stream: MediaStream | null = null;
  private rawStream: MediaStream | null = null;
  private apronFilter: ApronNoiseFilter | null = null;
  private recorder: MediaRecorder | null = null;
  private audio: AudioContext | null = null;
  private timer: ReturnType<typeof setInterval> | null = null;
  private chunks: Blob[] = [];
  private aborted = false;

  constructor(
    private readonly cb: SpeechRecognitionCallbacks,
    private readonly getCustomFaults?: () => Array<{ name: string }> | undefined
  ) {}

  async start(): Promise<void> {
    this.aborted = false;
    try {
      this.rawStream = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true } });
      this.apronFilter = new ApronNoiseFilter();
      this.stream = this.apronFilter.processStream(this.rawStream);
    } catch {
      this.cb.onError('Нет доступа к микрофону');
      this.cb.onEnd();
      return;
    }
    const mime = MediaRecorder.isTypeSupported('audio/webm;codecs=opus') ? 'audio/webm;codecs=opus' : '';
    this.recorder = new MediaRecorder(this.stream, mime ? { mimeType: mime } : undefined);
    this.chunks = [];
    this.recorder.ondataavailable = e => { if (e.data.size > 0) this.chunks.push(e.data); };
    this.recorder.onstop = () => { void this.finish(); };
    this.recorder.start();
    this.cb.onStart();
    this.watchSilence();
  }

  /** Конец фразы: тишина 0,8 с после речи; молчание 6 с — не услышали; не дольше 10 с */
  private watchSilence() {
    if (!this.stream) return;
    this.audio = new AudioContext();
    const analyser = this.audio.createAnalyser();
    analyser.fftSize = 1024;
    this.audio.createMediaStreamSource(this.stream).connect(analyser);
    const buf = new Float32Array(analyser.fftSize);
    const started = performance.now();
    let floor = 0.01;
    let spokeAt = 0;
    let lastVoice = 0;
    this.timer = setInterval(() => {
      analyser.getFloatTimeDomainData(buf);
      let sum = 0;
      for (const v of buf) sum += v * v;
      const rms = Math.sqrt(sum / buf.length);
      const now = performance.now();
      // Первые 300 мс — фон зала: порог речи от него, не ниже 0,015
      if (now - started < 300) { floor = Math.max(floor, rms); return; }
      const threshold = Math.max(0.015, floor * 2.5);
      if (rms > threshold) { lastVoice = now; if (!spokeAt) spokeAt = now; }
      const silentAfterSpeech = spokeAt && now - lastVoice > 800;
      const neverSpoke = !spokeAt && now - started > 6000;
      if (silentAfterSpeech || neverSpoke || now - started > 10_000) this.stop();
    }, 50);
  }

  /** Закончить запись и распознать сказанное */
  stop() {
    if (this.timer) { clearInterval(this.timer); this.timer = null; }
    if (this.recorder && this.recorder.state !== 'inactive') this.recorder.stop();
  }

  /** Бросить запись без распознавания */
  abort() {
    this.aborted = true;
    this.stop();
    this.release();
  }

  private release() {
    this.rawStream?.getTracks().forEach(t => t.stop());
    this.rawStream = null;
    this.stream?.getTracks().forEach(t => t.stop());
    this.stream = null;
    this.apronFilter?.destroy();
    this.apronFilter = null;
    void this.audio?.close().catch(() => undefined);
    this.audio = null;
  }

  private async finish() {
    this.release();
    if (this.aborted) { this.cb.onEnd(); return; }
    const blob = new Blob(this.chunks, { type: this.recorder?.mimeType || 'audio/webm' });
    if (blob.size < 2000) { this.cb.onError('Не услышал команду'); this.cb.onEnd(); return; }
    this.cb.onInterim('Распознаю на этом компьютере…');
    const form = new FormData();
    form.append('file', blob, 'speech.webm');
    form.append('language', 'ru');
    form.append('temperature', '0');
    form.append('response_format', 'json');
    form.append('prompt', whisperPrompt(this.getCustomFaults?.()));
    try {
      const res = await fetch(`${sttUrl()}/inference`, { method: 'POST', body: form });
      if (!res.ok) throw new Error(String(res.status));
      const text = cleanWhisperText(((await res.json()) as { text?: string }).text ?? '');
      if (text) this.cb.onFinal(text, []);
      else this.cb.onError('Не услышал команду');
    } catch {
      probe = { at: Date.now(), ok: false };
      this.cb.onError('Локальное распознавание не ответило: запустите scripts/stt/run.sh');
    }
    this.cb.onEnd();
  }
}
