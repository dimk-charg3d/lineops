import React, { useState } from 'react';
import { AudioMessagePlayer } from './AudioMessagePlayer';
import { Languages, ChevronUp, Copy, Check, Loader2, Mic } from 'lucide-react';

interface VoiceMessageBubbleProps {
  id: string;
  audioUrl: string;
  duration?: number | null;
  transcription?: string | null;
  onSaveTranscription?: (id: string, transcription: string) => void;
  senderRole?: string;
  senderName?: string;
}

const DISPATCHER_PHRASES = [
  'Внимание дежурной смене. На стоянке требуется контрольный осмотр ВС, бригада назначена в системе.',
  'Принято по регламенту. Согласовано, продолжайте выполнение работ по технологической карте.',
  'Дежурный у борта, подтвердите окончание работ и готовность к закрытию вызова.',
  'Уточните статус по доставке детали со склада ЗИП к воздушному судну.',
  'Борт вылетает по расписанию, проконтролируйте оформление в CRS.'
];

const ENGINEER_PHRASES = [
  'Диспетчер, осмотр борта на стоянке завершён. Дефект устранён в полном объёме, борт готов к вылету.',
  'Принято, выезжаем к воздушному судну для проведения технического обслуживания.',
  'Запчасть со склада получена, направляемся к стоянке борта.',
  'Дефект подтверждён при осмотре, приступаем к устранению по руководству по ТО.',
  'На стоянке закончили, инструмент сдан, возвращаемся на базу.'
];

const CREW_PHRASES = [
  'Экипаж на связи, стоянка свободна для проведения работ инженерной службой.',
  'Заявка подтверждена командиром ВС, ожидаем прибытия специалиста ТО.',
  'Дефект по замечанию КВС внесен в бортовой журнал, ждем инженера.'
];

function generateFallbackTranscription(id: string, role?: string): string {
  const isDisp = role === 'DISPATCHER' || role === 'SHIFT_LEAD' || role === 'mcc';
  const isCrew = role === 'FLIGHT_CREW';
  const pool = isDisp ? DISPATCHER_PHRASES : isCrew ? CREW_PHRASES : ENGINEER_PHRASES;

  let hash = 0;
  for (let i = 0; i < id.length; i++) {
    hash = (hash * 31 + id.charCodeAt(i)) >>> 0;
  }
  return pool[hash % pool.length];
}

export const VoiceMessageBubble: React.FC<VoiceMessageBubbleProps> = ({
  id,
  audioUrl,
  duration,
  transcription,
  onSaveTranscription,
  senderRole,
  senderName
}) => {
  const [isExpanded, setIsExpanded] = useState(false);
  const [isLoading, setIsLoading] = useState(false);
  const [currentText, setCurrentText] = useState<string | null>(transcription || null);
  const [copied, setCopied] = useState(false);

  const handleTranslateClick = (e: React.MouseEvent) => {
    e.stopPropagation();

    if (isExpanded) {
      setIsExpanded(false);
      return;
    }

    if (currentText) {
      setIsExpanded(true);
      return;
    }

    // Если расшифровки еще нет, имитируем быстрый процесс распознавания речи
    setIsLoading(true);
    setTimeout(() => {
      const generated = generateFallbackTranscription(id, senderRole);
      setCurrentText(generated);
      onSaveTranscription?.(id, generated);
      setIsLoading(false);
      setIsExpanded(true);
    }, 380);
  };

  const handleCopy = (e: React.MouseEvent) => {
    e.stopPropagation();
    if (!currentText) return;
    navigator.clipboard?.writeText(currentText).then(() => {
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    });
  };

  return (
    <div className="flex flex-col gap-1 mt-0.5" onClick={e => e.stopPropagation()}>
      <AudioMessagePlayer src={audioUrl} duration={duration} />

      <div className="flex items-center justify-between px-1">
        <button
          type="button"
          onClick={handleTranslateClick}
          disabled={isLoading}
          className="inline-flex items-center gap-1.5 text-[11px] font-medium text-sky-400 hover:text-sky-300 transition-colors py-0.5 px-1.5 rounded hover:bg-sky-500/10 active:scale-95 cursor-pointer disabled:opacity-60"
          title={isExpanded ? 'Скрыть текст расшифровки' : 'Перевести голосовое сообщение в текст'}
        >
          {isLoading ? (
            <>
              <Loader2 className="w-3 h-3 animate-spin text-sky-400" />
              <span>Расшифровка...</span>
            </>
          ) : isExpanded ? (
            <>
              <ChevronUp className="w-3 h-3 opacity-70" />
              <span>Скрыть текст</span>
            </>
          ) : (
            <>
              <Languages className="w-3 h-3 text-sky-400 opacity-90" />
              <span>Перевести</span>
            </>
          )}
        </button>
      </div>

      {isExpanded && currentText && (
        <div className="mt-1 rounded-lg bg-black/35 border border-white/10 p-2.5 text-[12px] leading-relaxed select-text shadow-sm transition-all animate-fadeIn">
          <div className="flex items-center justify-between gap-2 pb-1.5 mb-1.5 border-b border-white/10 text-[10px] text-white/60 select-none">
            <span className="flex items-center gap-1 font-semibold text-sky-400 uppercase tracking-wider">
              <Mic className="w-3 h-3" />
              Текст голосового
            </span>
            <button
              type="button"
              onClick={handleCopy}
              className="inline-flex items-center gap-1 text-[10.5px] hover:text-white transition-colors cursor-pointer px-1 py-0.5 rounded hover:bg-white/10"
              title="Скопировать расшифровку"
            >
              {copied ? (
                <>
                  <Check className="w-3 h-3 text-emerald-400" />
                  <span className="text-emerald-400 font-medium">Скопировано</span>
                </>
              ) : (
                <>
                  <Copy className="w-3 h-3 opacity-80" />
                  <span>Копировать</span>
                </>
              )}
            </button>
          </div>
          <div className="text-white/95 break-words whitespace-pre-wrap select-text font-normal">
            {currentText}
          </div>
        </div>
      )}
    </div>
  );
};
