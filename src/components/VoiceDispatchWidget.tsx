/**
 * ============================================================================
 * LINEOPS COPILOT: голосовой помощник диспетчера и начальника смены (VoiceDispatchWidget)
 * ----------------------------------------------------------------------------
 * Кнопка микрофона в левом нижнем углу экрана за любым пультом.
 * Распознает авиационные команды, показывает превью и таймер 3 секунды с
 * возможностью мгновенного подтверждения или отмены.
 * ============================================================================
 */

import React, { useState, useEffect, useRef, useCallback } from 'react';
import { Mic, MicOff, Check, X, Volume2, Sparkles, AlertCircle, Radio } from 'lucide-react';
import { VoiceRecognitionSession, WakeWordSession, isSpeechRecognitionSupported, radioAudio, SpeechRecognitionCallbacks } from '../services/voiceRecognition';
import { WhisperSession, isWhisperAvailable } from '../services/whisperStt';
import { VoiceAction, VoiceContextCall, resolveVoiceCommand } from '../services/voiceCommandParser';
import { apiFetch } from '../services/serverLink';
import type { FaultCatalogState } from '../constants/faultCatalog';

const WAKE_STORAGE_KEY = 'lineops.voice.wake';

/** Команды без отсчёта подтверждения: ничего не меняют необратимо */
const INSTANT_TYPES = new Set<VoiceAction['type']>(['OPEN_SETTINGS', 'CLOSE_WINDOWS', 'OPEN_SVO', 'OPEN_CUSTOM', 'OPEN_AIRPORT', 'TOGGLE_PAUSE', 'SET_SPEED', 'SET_WEATHER', 'EASTER_EGG']);
const isInstant = (a: VoiceAction): boolean =>
  INSTANT_TYPES.has(a.type) || (a.type === 'RUN_SCENARIO' && a.scenarioId === 'stop');
const readWakePref = (): boolean => { try { return localStorage.getItem(WAKE_STORAGE_KEY) === '1'; } catch { return false; } };
const writeWakePref = (on: boolean) => { try { localStorage.setItem(WAKE_STORAGE_KEY, on ? '1' : '0'); } catch { /* без сохранения */ } };

interface VoiceDispatchWidgetProps {
  knownStandIds: string[];
  onExecuteAction: (action: VoiceAction) => void;
  /** Недавние вызовы, новые первыми: на них ссылаются «ещё один на 16», «теперь тревога», «отмена» */
  recentCalls?: VoiceContextCall[];
  /** Каталог смены: правки и добавленные типы неисправностей */
  catalog?: FaultCatalogState;
}

export function VoiceDispatchWidget({
  knownStandIds,
  onExecuteAction,
  recentCalls = [],
  catalog
}: VoiceDispatchWidgetProps) {
  const catalogRef = useRef(catalog);
  catalogRef.current = catalog;
  const [isListening, setIsListening] = useState(false);
  const [interimText, setInterimText] = useState('');
  const [activeAction, setActiveAction] = useState<VoiceAction | null>(null);
  const [countdown, setCountdown] = useState<number>(3.0);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [showHelp, setShowHelp] = useState(false);
  const [wakeEnabled, setWakeEnabled] = useState<boolean>(readWakePref);
  /** Слово «Копилот» или «ЛайнОпс» услышано, ждём команду: идёт анимация */
  const [awake, setAwake] = useState(false);
  const wakeRef = useRef<WakeWordSession | null>(null);
  const recentCallsRef = useRef(recentCalls);
  recentCallsRef.current = recentCalls;
  /** Команда, ожидающая подтверждения: голосом её можно подтвердить или сбросить, пока идёт отсчёт */
  const activeActionRef = useRef<VoiceAction | null>(null);

  const timerRef = useRef<any>(null);
  const sessionRef = useRef<VoiceRecognitionSession | null>(null);
  /** Распознавание на этой машине (whisper.cpp): если запущено, кнопка микрофона идёт через него, без облака */
  const whisperRef = useRef<WhisperSession | null>(null);
  const [localStt, setLocalStt] = useState(false);
  const activeEngineRef = useRef<'browser' | 'local'>('browser');
  useEffect(() => { void isWhisperAvailable().then(setLocalStt); }, []);
  const knownStandIdsRef = useRef<string[]>(knownStandIds);
  knownStandIdsRef.current = knownStandIds;
  const onExecuteActionRef = useRef(onExecuteAction);
  onExecuteActionRef.current = onExecuteAction;

  // Выполнение действия
  const execute = useCallback((action: VoiceAction) => {
    if (timerRef.current) {
      clearInterval(timerRef.current);
      timerRef.current = null;
    }
    radioAudio.playRogerBeep();
    activeActionRef.current = null;
    setActiveAction(null);
    onExecuteActionRef.current(action);
  }, []);

  // Отмена
  const cancel = useCallback(() => {
    if (timerRef.current) {
      clearInterval(timerRef.current);
      timerRef.current = null;
    }
    radioAudio.playCancel();
    activeActionRef.current = null;
    setActiveAction(null);
  }, []);

  // Запуск обратного отсчета для подтверждения действия
  const triggerConfirmation = useCallback((action: VoiceAction) => {
    activeActionRef.current = action;
    setActiveAction(action);
    setCountdown(3.0);

    if (timerRef.current) {
      clearInterval(timerRef.current);
      timerRef.current = null;
    }
    const start = Date.now();
    timerRef.current = setInterval(() => {
      const elapsed = (Date.now() - start) / 1000;
      const rem = Math.max(0, 3.0 - elapsed);
      setCountdown(rem);

      if (rem <= 0.05) {
        clearInterval(timerRef.current);
        timerRef.current = null;
        execute(action);
      }
    }, 50);
  }, [execute]);

  // Обработка распознанного текста: офлайн-парсер, мгновенно и без сети
  const handleParsedText = useCallback((text: string, alternatives: string[] = []) => {
    // Пока команда ждёт подтверждения: «нет» и «отмена» сбрасывают её, «да» выполняет сразу.
    // Любая другая команда не выбрасывает ожидающую молча: та выполняется сразу, и разбор идёт дальше.
    const pending = activeActionRef.current;
    if (pending) {
      const word = text.trim().toLowerCase().replace(/[.,!?;:]+/g, '').trim();
      if (/^(?:нет|не надо|не нужно|отмена|отмени|отменить|отбой|стоп|сброс)$/.test(word)) { cancel(); return; }
      if (/^(?:да|подтверждаю|подтверди|подтвердить|давай|выполняй|выполнить|ок|окей|хорошо|верно|поехали)$/.test(word)) { execute(pending); return; }
      execute(pending);
    }

    const action = resolveVoiceCommand(text, knownStandIdsRef.current, alternatives, { recent: recentCallsRef.current, catalog: catalogRef.current });

    if (action.type !== 'UNKNOWN') {
      // Безобидное (окна, аэропорт, пауза, скорость, погода, сценарий) — сразу; вызовы, отмена и сброс смены — с отсчётом
      if (isInstant(action)) execute(action);
      else triggerConfirmation(action);
      return;
    }

    // Семантический ИИ-фоллбек: если регулярка не совпала, запрашиваем разбор свободной речи у Copilot AI (api/ai/parse-call)
    void apiFetch('api/ai/parse-call', undefined, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ text })
    })
      .then(res => (res.ok ? res.json() : null))
      .then(data => {
        const parsed = data?.parsed;
        if (parsed?.stand) {
          const rawStand = String(parsed.stand).trim();
          const matchedStand =
            knownStandIdsRef.current.find(
              s => s.toLowerCase() === rawStand.toLowerCase() || s.endsWith(rawStand) || s.replace(/^(?:STAND_|St-?)/i, '').toLowerCase() === rawStand.toLowerCase()
            ) || rawStand;

          const aiAction: VoiceAction = {
            type: 'CREATE_TASK',
            standId: matchedStand,
            defectId: parsed.ataChapter ? `ATA_${parsed.ataChapter}` : 'DEF_GEN',
            defectName: parsed.defectName || 'Техническая неисправность ВС',
            priority: (parsed.priority === 'AOG' || parsed.priority === 'URGENT') ? parsed.priority : 'ROUTINE',
            crew: Array.isArray(parsed.crew) && parsed.crew.length > 0
              ? parsed.crew.map((c: any) => ({ categoryCode: (c.category || 'B1') as any, count: Number(c.count) || 1 }))
              : undefined,
            description: `${parsed.defectName || 'Неисправность'} (Copilot AI: ATA ${parsed.ataChapter || '29'})`,
            rawText: text
          };
          triggerConfirmation(aiAction);
          return;
        }
        setErrorMsg(action.reason ? `${action.reason}. Услышано: «${text}»` : `Не распознано: «${text}»`);
        radioAudio.playCancel();
        setTimeout(() => setErrorMsg(null), 3500);
      })
      .catch(() => {
        setErrorMsg(action.reason ? `${action.reason}. Услышано: «${text}»` : `Не распознано: «${text}»`);
        radioAudio.playCancel();
        setTimeout(() => setErrorMsg(null), 3500);
      });
  }, [triggerConfirmation, execute, cancel]);

  // Стабильная инициализация сессии распознавания речи (один раз на жизненный цикл)
  useEffect(() => {
    const callbacks: SpeechRecognitionCallbacks = {
      onStart: () => {
        setIsListening(true);
        setErrorMsg(null);
        setInterimText('Слушаю команду...');
      },
      onInterim: text => {
        setInterimText(text);
      },
      onFinal: (text, alternatives) => {
        setIsListening(false);
        setInterimText('');
        handleParsedText(text, alternatives);
      },
      onError: err => {
        setIsListening(false);
        setInterimText('');
        setErrorMsg(err);
        radioAudio.playCancel();
        setTimeout(() => setErrorMsg(null), 4000);
      },
      onEnd: () => {
        setIsListening(false);
      }
    };
    sessionRef.current = new VoiceRecognitionSession(callbacks);
    whisperRef.current = new WhisperSession(callbacks, () => catalogRef.current?.custom);

    return () => {
      sessionRef.current?.abort();
      whisperRef.current?.abort();
      if (timerRef.current) {
        clearInterval(timerRef.current);
        timerRef.current = null;
      }
    };
  }, [handleParsedText]);

  const handleParsedTextRef = useRef(handleParsedText);
  handleParsedTextRef.current = handleParsedText;

  // Слова «Копилот» и «ЛайнОпс»: непрерывное прослушивание, пока включено и не идёт запись по кнопке (микрофон один)
  useEffect(() => {
    if (!wakeEnabled || isListening || !isSpeechRecognitionSupported()) {
      wakeRef.current?.stop();
      setAwake(false);
      return;
    }
    if (!wakeRef.current) {
      wakeRef.current = new WakeWordSession({
        onWake: () => {
          setAwake(true);
          setErrorMsg(null);
          setInterimText('');
          radioAudio.playMicOpen();
        },
        onCommand: (text, alternatives) => {
          setAwake(false);
          handleParsedTextRef.current(text, alternatives);
        },
        onTimeout: () => {
          setAwake(false);
          setErrorMsg('Копилот услышал вас, но команды не было');
          radioAudio.playCancel();
          setTimeout(() => setErrorMsg(null), 3500);
        },
        onError: err => {
          setAwake(false);
          setWakeEnabled(false);
          writeWakePref(false);
          setErrorMsg(err);
          radioAudio.playCancel();
          setTimeout(() => setErrorMsg(null), 4000);
        }
      });
    }
    wakeRef.current.start();
    return () => wakeRef.current?.stop();
  }, [wakeEnabled, isListening]);

  const toggleWake = () => {
    const next = !wakeEnabled;
    setWakeEnabled(next);
    writeWakePref(next);
  };

  // Клавиатурные сокращения при открытом тосте
  useEffect(() => {
    if (!activeAction) return;

    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') cancel();
      if (e.key === 'Enter' || e.code === 'Space') {
        e.preventDefault();
        execute(activeAction);
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [activeAction, execute, cancel]);

  const toggleMic = () => {
    // Если уже открыт диалог подтверждения, отменяем его
    if (activeAction) {
      cancel();
    }

    if (isListening) {
      if (activeEngineRef.current === 'local') whisperRef.current?.stop();
      else sessionRef.current?.stop();
      return;
    }
    setErrorMsg(null);
    wakeRef.current?.stop();
    // Сначала своя машина (без облака), без неё — браузер
    void isWhisperAvailable().then(local => {
      setLocalStt(local);
      if (local) {
        activeEngineRef.current = 'local';
        void whisperRef.current?.start();
        return;
      }
      if (!isSpeechRecognitionSupported()) {
        setErrorMsg('Распознавание речи: запустите scripts/stt/run.sh или откройте сайт в Chrome');
        setTimeout(() => setErrorMsg(null), 4000);
        return;
      }
      activeEngineRef.current = 'browser';
      sessionRef.current?.start();
    });
  };

  const supported = localStt || isSpeechRecognitionSupported();

  return (
    <>
      {/* Кнопка с микрофоном слева внизу, приподнята над нижней легендой карты */}
      <div className="fixed bottom-20 left-6 z-40 flex items-center gap-3">
        <div className="relative">
          {/* Слово услышано: расходящиеся кольца вокруг микрофона */}
          {awake && (
            <>
              {[0, 0.35, 0.7].map(delay => (
                <span
                  key={delay}
                  aria-hidden
                  className="lineops-wake-ring absolute inset-0 rounded-full border-2 border-cyan-300 pointer-events-none"
                  style={{ animationDelay: `${delay}s` }}
                />
              ))}
            </>
          )}
          <button
            type="button"
            onClick={toggleMic}
            onMouseEnter={() => setShowHelp(true)}
            onMouseLeave={() => setShowHelp(false)}
            title={supported ? 'LineOps Copilot: голосовое управление сменой (нажмите и говорите)' : 'Микрофон поддерживается в Chrome'}
            className={`relative rounded-full flex items-center justify-center transition-all duration-300 shadow-2xl border ${
              awake
                ? 'bg-cyan-500 text-white border-cyan-200 ring-4 ring-cyan-300/60 scale-110 shadow-cyan-400/60'
                : isListening
                ? 'bg-rose-600 text-white border-rose-400 ring-4 ring-rose-500/50 animate-pulse scale-110 shadow-rose-600/50'
                : 'bg-blue-600 hover:bg-blue-500 active:bg-blue-700 text-white border-blue-400/80 shadow-lg shadow-blue-600/40 hover:shadow-blue-500/60 ring-2 ring-blue-400/30 hover:scale-105 active:scale-95'
            }`}
            style={{ width: '52px', height: '52px' }}
          >
            {isListening ? (
              <Mic className="w-6 h-6 text-white animate-bounce" />
            ) : (
              <Mic className="w-6 h-6 text-white drop-shadow-md" />
            )}
          </button>

          {/* Индикатор микрофона */}
          {isListening && (
            <span className="absolute -top-1 -right-1 flex h-3 w-3">
              <span className="animate-ping absolute inline-flex h-full w-full rounded-full bg-rose-400 opacity-75" />
              <span className="relative inline-flex rounded-full h-3 w-3 bg-rose-500" />
            </span>
          )}

          {/* Всплывающая подсказка с примерами фраз */}
          {showHelp && !isListening && !activeAction && (
            <div className="absolute bottom-16 left-0 w-72 bg-zinc-900/95 backdrop-blur-md border border-zinc-700/80 rounded-xl p-3 shadow-2xl text-xs text-zinc-300 pointer-events-none transition-all">
              <div className="flex items-center gap-1.5 font-semibold text-blue-400 mb-1.5">
                <Sparkles className="w-3.5 h-3.5" />
                <span>LineOps Copilot</span>
              </div>
              <p className="text-[11px] text-zinc-400 mb-2 leading-tight">
                Нажмите микрофон и произнесите команду по перрону:
              </p>
              <ul className="space-y-1 text-[11px] text-zinc-300 font-mono bg-black/40 p-2 rounded border border-zinc-800">
                <li>• «104 течь масла, 16 шасси» — два вызова</li>
                <li>• «104 течь масла тревога, 16 шасси» — AOG только на 104</li>
                <li>• «Отмена 104» / «Отмена вызова на 104 и 115»</li>
                <li>• «Ещё один на 16» / «То же на 115» — копия недавнего вызова</li>
                <li>• «104 теперь тревога» / «Отмена» (последний вызов)</li>
                <li>• Скажите «Копилот» (или «ЛайнОпс») и команду, если включена кнопка с радио</li>
                <li>• «На 104 движок, на 16 шасси»</li>
                <li>• «Вызов на 115, стружка в маслофильтре»</li>
                <li>• «4 Б1 и 2 А на 133» / «Два механика и авионщик на 104» — свой состав</li>
                <li>• «На 104, а нет, на 115 шасси» — поправка на ходу</li>
                <li>• «Срочно на 7, течь масла» — это AOG; «не срочно» — плановый</li>
                <li>• «Борт на 102 объявляю AOG»</li>
                <li>• «Включи метель» / «Убери туман»</li>
                <li>• «Пауза» / «Продолжаем» / «Скорость двадцать»</li>
                <li>• «Сценарий перехват AOG»</li>
                <li>• «Открой параметры» / «Закрой окно»</li>
                <li>• «Открой аэропорт Пулково» / «Перейди в Казань» / «Вернись в Шереметьево»</li>
                <li>• «Открой свой полигон»</li>
                <li className="pt-1" style={{ color: localStt ? '#86efac' : undefined }}>
                  Распознавание: {localStt ? 'на этом компьютере (Whisper), без интернета' : 'браузер (облако Google); для работы без сети — scripts/stt/run.sh'}
                </li>
              </ul>
            </div>
          )}
        </div>

        {/* Переключатель слова-активатора: микрофон открыт постоянно, поэтому включается явно */}
        {supported && (
          <button
            type="button"
            onClick={toggleWake}
            aria-pressed={wakeEnabled}
            title={wakeEnabled
              ? 'Слушаю слово «Копилот» или «ЛайнОпс» (микрофон открыт постоянно). Нажмите, чтобы выключить'
              : 'Включить активацию голосом: скажите «Копилот» или «ЛайнОпс» и команду (микрофон будет открыт постоянно)'}
            className={`w-9 h-9 rounded-full flex items-center justify-center border transition-colors ${
              wakeEnabled
                ? 'bg-emerald-600/90 border-emerald-300/70 text-white ring-2 ring-emerald-400/30'
                : 'bg-zinc-900/90 border-zinc-700 text-zinc-400 hover:text-white hover:border-zinc-500'
            }`}
          >
            <Radio className="w-4 h-4" />
          </button>
        )}

        {/* Услышано слово-активатор: ждём команду */}
        {awake && !isListening && (
          <div className="flex items-center gap-2 bg-zinc-900/95 border border-cyan-400/60 rounded-full px-4 py-2 shadow-2xl backdrop-blur-md animate-in fade-in slide-in-from-left-2 duration-200">
            <span className="flex items-end gap-[3px] h-4" aria-hidden>
              {[0, 0.15, 0.3, 0.1].map(delay => (
                <span key={delay} className="lineops-wake-bar w-[3px] h-full rounded-sm bg-cyan-300" style={{ animationDelay: `${delay}s` }} />
              ))}
            </span>
            <span className="text-xs text-cyan-100 font-semibold tracking-wide">Копилот слушает…</span>
          </div>
        )}

        {/* Облачко живой речи в процессе записи */}
        {isListening && (
          <div className="flex flex-col gap-1">
            <div className="flex items-center gap-2 bg-zinc-900/95 border border-rose-500/50 rounded-full px-4 py-2 shadow-2xl backdrop-blur-md animate-in fade-in slide-in-from-left-2 duration-200">
              <Volume2 className="w-4 h-4 text-rose-400 animate-pulse" />
              <span className="text-xs text-zinc-200 font-medium max-w-xs truncate">
                {interimText || 'Говорите...'}
              </span>
            </div>
            <div className="flex items-center gap-1.5 px-2.5 py-0.5 rounded-full bg-emerald-950/80 border border-emerald-600/40 text-[10px] text-emerald-300 font-mono self-start ml-2 shadow-sm">
              <span className="w-1.5 h-1.5 rounded-full bg-emerald-400 animate-pulse" />
              <span>Apron Filter: 300–3400 Hz · AGC · VAD 85–100 dB</span>
            </div>
          </div>
        )}

        {/* Сообщение об ошибке */}
        {errorMsg && (
          <div className="flex items-center gap-2 bg-zinc-900/95 border border-amber-500/50 text-amber-300 rounded-lg px-3 py-2 text-xs shadow-xl backdrop-blur-md">
            <AlertCircle className="w-4 h-4 text-amber-400 flex-shrink-0" />
            <span>{errorMsg}</span>
          </div>
        )}
      </div>

      {/* Плашка подтверждения команды (Toast с таймером 3с) */}
      {activeAction && (
        <div className="fixed bottom-20 left-24 z-50 w-96 bg-zinc-900/95 border border-blue-500/60 rounded-xl p-3.5 shadow-2xl backdrop-blur-md animate-in slide-in-from-bottom-3 duration-200">
          <div className="flex items-start justify-between gap-2 mb-2">
            <div>
              <div className="flex items-center gap-1.5 text-[11px] font-semibold text-blue-400 uppercase tracking-wider">
                <Sparkles className="w-3.5 h-3.5 text-blue-400" />
                <span>Распознана команда</span>
              </div>
              <div className="text-sm font-medium text-white mt-0.5">
                {formatActionDescription(activeAction)}
              </div>
            </div>

            <div className="flex items-center gap-1 flex-shrink-0">
              <button
                type="button"
                onClick={() => execute(activeAction)}
                title="Подтвердить сейчас (Enter)"
                className="p-1.5 rounded-lg bg-cyan-600 hover:bg-cyan-500 text-white transition-colors"
              >
                <Check className="w-4 h-4" />
              </button>
              <button
                type="button"
                onClick={cancel}
                title="Отменить (Esc)"
                className="p-1.5 rounded-lg bg-zinc-800 hover:bg-zinc-700 text-zinc-300 hover:text-white transition-colors"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
          </div>

          {/* Составные шаги цепочки multi-intent */}
          {activeAction.type === 'COMPOSITE_DISPATCH' && (
            <div className="mb-2.5 mt-2 space-y-1.5 p-2 bg-black/50 rounded-lg border border-cyan-800/40 text-[11px]">
              <div className="text-[10px] font-semibold text-cyan-400 uppercase tracking-wider mb-1 flex items-center justify-between">
                <span>Цепочка атомарных действий (Multi-Intent):</span>
                <span className="font-mono text-cyan-300">4/4 готов</span>
              </div>
              {activeAction.atomicSteps.map((step, idx) => (
                <div key={step.id} className="flex items-start gap-1.5 leading-snug">
                  <span className="w-3.5 h-3.5 rounded-full bg-cyan-950 text-cyan-300 border border-cyan-500/50 flex items-center justify-center font-mono text-[9px] shrink-0 mt-0.5 font-bold">
                    {idx + 1}
                  </span>
                  <div className="min-w-0">
                    <span className="text-zinc-200 font-medium">{step.title}: </span>
                    <span className="text-cyan-300 font-mono text-[10.5px]">{step.detail}</span>
                  </div>
                </div>
              ))}
            </div>
          )}

          {/* Полоса таймера обратного отсчета */}
          <div className="w-full bg-zinc-800 rounded-full h-1.5 overflow-hidden">
            <div
              className="bg-cyan-400 h-full transition-all duration-75 ease-linear rounded-full"
              style={{ width: `${(countdown / 3.0) * 100}%` }}
            />
          </div>

          <div className="flex justify-between items-center text-[10px] text-zinc-400 mt-1.5 font-mono">
            <span>Выполнение через {countdown.toFixed(1)} с</span>
            <span>Enter — подтвердить · Esc — отмена</span>
          </div>
        </div>
      )}
    </>
  );
}

function formatActionDescription(action: VoiceAction): string {
  const fixed = action.type === 'CREATE_TASK' || action.type === 'BATCH_CREATE_TASKS'
    ? (action.corrections?.length ? ` · услышано «${action.corrections.map(c => c.heard).join(', ')}», принято ${action.corrections.map(c => c.standId).join(', ')}` : '')
    : '';
  return formatCore(action) + fixed;
}

function formatCore(action: VoiceAction): string {
  switch (action.type) {
    case 'COMPOSITE_DISPATCH': {
      const reg = action.aircraftReg ? ` · ${action.aircraftReg}` : '';
      const vehicle = action.vehicleLabel ? ` + 🚜 ${action.vehicleLabel}` : '';
      const part = action.partName ? ` + 📦 ЗИП: ${action.partName}` : '';
      return `⚡ Цепочка: Стоянка ${action.standId}${reg} · ${action.defectName} [ATA ${action.ataChapter || '29'}] · ${action.priority === 'AOG' ? '🚨 AOG' : action.priority} · 👥 ${action.crew?.map(c => `${c.count}×${c.categoryCode}`).join('+') || 'B1'}${vehicle}${part}`;
    }
    case 'CREATE_TASK': {
      const crewStr = action.crew ? ` · 👥 ${action.crew.map(c => `${c.count}×${c.categoryCode}`).join(' + ')} (${action.crew.reduce((n, c) => n + c.count, 0)} чел.)` : action.crewCount ? ` · 👥 ${action.crewCount} чел.` : action.teamsCount ? ` · 👥 ${action.teamsCount} бриг.` : '';
      return `${action.priority === 'AOG' ? '🚨 AOG' : action.priority === 'URGENT' ? '🟠 Срочный вызов' : '⚪ Плановый вызов'} · Стоянка ${action.standId} · ${action.defectName}${crewStr}`;
    }
    case 'BATCH_CREATE_TASKS': {
      const standsList = action.tasks.map(t => `${t.standId.replace('STAND_', '')}${t.priority === 'AOG' ? ' (AOG)' : t.priority === 'URGENT' ? ' (срочно)' : ''}`).join(', ');
      return `📦 Пакетный вызов (${action.tasks.length} ${action.tasks.length < 5 ? 'борта' : 'бортов'}): стоянки [${standsList}]`;
    }
    case 'CANCEL_TASKS':
      return `🛑 Отмена вызова: стоянк${action.standIds.length > 1 ? 'и' : 'а'} ${action.standIds.map(s => s.replace('STAND_', '')).join(', ')}`;
    case 'PROMOTE_AOG':
      return `🚨 Объявить AOG${action.standId ? ` на стоянке ${action.standId}` : ' для текущего борта'}`;
    case 'SET_WEATHER': {
      const wxLabels: Record<string, string> = {
        CLEAR: 'Ясно',
        RAIN: 'Дождь',
        BLIZZARD: 'Снегопад / метель',
        ICE: 'Гололёд',
        FOG: 'Туман'
      };
      return `🌦 Погода: ${wxLabels[action.mode] || action.mode}`;
    }
    case 'TOGGLE_PAUSE':
      return action.paused ? '⏸ Пауза симуляции' : '▶️ Продолжить симуляцию';
    case 'SET_SPEED':
      return action.speed === 'faster' ? '⏩ Быстрее' : action.speed === 'slower' ? '⏪ Медленнее' : `⏩ Скорость ×${action.speed}`;
    case 'RUN_SCENARIO':
      return `🎬 Сценарий: ${action.scenarioName}`;
    case 'DECLARE_EMERGENCY': {
      const what = { AIR: 'Воздушная опасность', FIRE: 'Пожар или разлив', BOMB: 'Подозрительный предмет', STORM: 'Гроза, шквал' }[action.kind];
      const where = action.standId ? `у стоянки ${action.standId.replace('STAND_', '')}` : action.zone === 'NORTH' ? 'северный комплекс' : action.zone === 'SOUTH' ? 'южный комплекс' : 'весь аэродром';
      return `🚨 ЧС: ${what} · ${where} · ${action.reason}`;
    }
    case 'CLEAR_EMERGENCY':
      return '🛡 Отбой ЧС';
    default:
      return 'Неизвестная команда';
  }
}
