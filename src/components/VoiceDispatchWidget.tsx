/**
 * ============================================================================
 * LINEOPS COPILOT: голосовой помощник начальника смены (VoiceDispatchWidget)
 * ----------------------------------------------------------------------------
 * Кнопка микрофона в левом нижнем углу экрана для начальника смены.
 * Распознает авиационные команды, показывает превью и таймер 3 секунды с
 * возможностью мгновенного подтверждения или отмены.
 * ============================================================================
 */

import React, { useState, useEffect, useRef, useCallback } from 'react';
import { Mic, MicOff, Check, X, Volume2, Sparkles, AlertCircle } from 'lucide-react';
import { VoiceRecognitionSession, isSpeechRecognitionSupported, radioAudio } from '../services/voiceRecognition';
import { VoiceAction } from '../services/voiceCommandParser';
import { resolveVoiceCommand } from '../services/voiceLlmEnhancer';

interface VoiceDispatchWidgetProps {
  knownStandIds: string[];
  onExecuteAction: (action: VoiceAction) => void;
  isShiftLead?: boolean;
}

export function VoiceDispatchWidget({
  knownStandIds,
  onExecuteAction,
  isShiftLead = true
}: VoiceDispatchWidgetProps) {
  const [isListening, setIsListening] = useState(false);
  const [isAiThinking, setIsAiThinking] = useState(false);
  const [interimText, setInterimText] = useState('');
  const [activeAction, setActiveAction] = useState<VoiceAction | null>(null);
  const [countdown, setCountdown] = useState<number>(3.0);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [showHelp, setShowHelp] = useState(false);

  const timerRef = useRef<any>(null);
  const sessionRef = useRef<VoiceRecognitionSession | null>(null);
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
    setActiveAction(null);
  }, []);

  // Запуск обратного отсчета для подтверждения действия
  const triggerConfirmation = useCallback((action: VoiceAction) => {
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

  // Обработка распознанного текста:
  // Приоритет 1: быстрый офлайн-парсер (мгновенно, детерминированно).
  // Приоритет 2: бесплатная нейросеть — только если парсер не понял фразу.
  const handleParsedText = useCallback(async (text: string, alternatives: string[] = []) => {
    const action = await resolveVoiceCommand(
      text,
      knownStandIdsRef.current,
      setIsAiThinking,
      alternatives
    );

    if (action && action.type !== 'UNKNOWN') {
      triggerConfirmation(action);
      return;
    }

    // Не распознано ни через LLM, ни через алгоритм
    setErrorMsg(`Не распознано: «${text}»`);
    radioAudio.playCancel();
    setTimeout(() => setErrorMsg(null), 3500);
  }, [triggerConfirmation]);

  // Стабильная инициализация сессии распознавания речи (один раз на жизненный цикл)
  useEffect(() => {
    sessionRef.current = new VoiceRecognitionSession({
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
    });

    return () => {
      sessionRef.current?.abort();
      if (timerRef.current) {
        clearInterval(timerRef.current);
        timerRef.current = null;
      }
    };
  }, [handleParsedText]);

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
      sessionRef.current?.stop();
    } else {
      if (!isSpeechRecognitionSupported()) {
        setErrorMsg('Распознавание речи работает в браузерах Chrome / Chromium / Edge');
        setTimeout(() => setErrorMsg(null), 4000);
        return;
      }
      setErrorMsg(null);
      sessionRef.current?.start();
    }
  };

  const supported = isSpeechRecognitionSupported();

  return (
    <>
      {/* Кнопка с микрофоном слева внизу, приподнята над нижней легендой карты */}
      <div className="fixed bottom-20 left-6 z-40 flex items-center gap-3">
        <div className="relative">
          <button
            type="button"
            onClick={toggleMic}
            onMouseEnter={() => setShowHelp(true)}
            onMouseLeave={() => setShowHelp(false)}
            title={supported ? 'LineOps Copilot: голосовое управление сменой (нажмите и говорите)' : 'Микрофон поддерживается в Chrome'}
            className={`rounded-full flex items-center justify-center transition-all duration-300 shadow-2xl border ${
              isListening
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
                <li>• «На 104 движок, на 16 шасси»</li>
                <li>• «Вызов на 115, стружка в маслофильтре»</li>
                <li>• «4 Б1 и 2 А на 133» — свой состав</li>
                <li>• «Срочно на 7, течь масла» — это AOG</li>
                <li>• «Борт на 102 объявляю AOG»</li>
                <li>• «Включи метель» / «Погода туман»</li>
                <li>• «Пауза» / «Продолжить»</li>
                <li>• «Сценарий перехват AOG»</li>
              </ul>
            </div>
          )}
        </div>

        {/* Облачко живой речи в процессе записи */}
        {isListening && (
          <div className="flex items-center gap-2 bg-zinc-900/95 border border-rose-500/50 rounded-full px-4 py-2 shadow-2xl backdrop-blur-md animate-in fade-in slide-in-from-left-2 duration-200">
            <Volume2 className="w-4 h-4 text-rose-400 animate-pulse" />
            <span className="text-xs text-zinc-200 font-medium max-w-xs truncate">
              {interimText || 'Говорите...'}
            </span>
          </div>
        )}

        {/* Индикатор AI-обработки (нейросеть) */}
        {isAiThinking && (
          <div className="flex items-center gap-2 bg-zinc-900/95 border border-purple-500/60 rounded-full px-4 py-2 shadow-2xl backdrop-blur-md animate-in fade-in slide-in-from-left-2 duration-200">
            <Sparkles className="w-4 h-4 text-purple-400 animate-spin" />
            <span className="text-xs text-purple-200 font-medium">
              LineOps Copilot уточняет команду...
            </span>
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
                {activeAction.isAiEnhanced && (
                  <span className="ml-1.5 px-2 py-0.5 rounded-full bg-purple-500/20 border border-purple-500/50 text-purple-300 text-[10px] lowercase font-mono font-normal">
                    ✨ Copilot AI
                  </span>
                )}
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
    case 'CREATE_TASK': {
      const crewStr = action.crew ? ` · 👥 ${action.crew.map(c => `${c.count}×${c.categoryCode}`).join(' + ')} (${action.crew.reduce((n, c) => n + c.count, 0)} чел.)` : action.crewCount ? ` · 👥 ${action.crewCount} чел.` : action.teamsCount ? ` · 👥 ${action.teamsCount} бриг.` : '';
      return `${action.priority === 'AOG' ? '🚨 AOG' : action.priority === 'URGENT' ? '🟠 Срочный вызов' : '⚪ Плановый вызов'} · Стоянка ${action.standId} · ${action.defectName}${crewStr}`;
    }
    case 'BATCH_CREATE_TASKS': {
      const standsList = action.tasks.map(t => t.standId.replace('STAND_', '')).join(', ');
      return `📦 Пакетный вызов (${action.tasks.length} ${action.tasks.length < 5 ? 'борта' : 'бортов'}): стоянки [${standsList}]`;
    }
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
    case 'RUN_SCENARIO':
      return `🎬 Сценарий: ${action.scenarioName}`;
    default:
      return 'Неизвестная команда';
  }
}
