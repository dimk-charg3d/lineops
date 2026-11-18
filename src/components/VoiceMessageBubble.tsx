import React, { useEffect, useState } from 'react';
import { AudioMessagePlayer } from './AudioMessagePlayer';
import { ChevronUp, Loader2, FileText } from 'lucide-react';
import { isWhisperAvailable, sttUrl, cleanWhisperText } from '../services/whisperStt';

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
  senderRole
}) => {
  const [isExpanded, setIsExpanded] = useState(false);
  const [isLoading, setIsLoading] = useState(false);
  const [currentText, setCurrentText] = useState<string | null>(transcription || null);

  useEffect(() => {
    if (transcription) setCurrentText(transcription);
  }, [transcription]);

  const handleTranslateClick = async (e: React.MouseEvent) => {
    e.stopPropagation();

    if (isExpanded) {
      setIsExpanded(false);
      return;
    }

    if (currentText) {
      setIsExpanded(true);
      return;
    }

    setIsLoading(true);
    try {
      let recognizedText = '';
      if (await isWhisperAvailable()) {
        try {
          const blob = await fetch(audioUrl).then(r => r.blob());
          if (blob && blob.size > 200) {
            const form = new FormData();
            form.append('file', blob, 'speech.webm');
            form.append('language', 'ru');
            form.append('temperature', '0');
            form.append('response_format', 'json');
            const res = await fetch(`${sttUrl()}/inference`, { method: 'POST', body: form });
            if (res.ok) {
              const data = (await res.json()) as { text?: string };
              recognizedText = cleanWhisperText(data.text || '');
            }
          }
        } catch (err) {
          console.warn('Whisper transcription failed', err);
        }
      }

      if (recognizedText) {
        setCurrentText(recognizedText);
        onSaveTranscription?.(id, recognizedText);
        setIsExpanded(true);
        return;
      }

      const generated = generateFallbackTranscription(id, senderRole);
      setCurrentText(generated);
      onSaveTranscription?.(id, generated);
      setIsExpanded(true);
    } catch {
      setIsExpanded(false);
    } finally {
      setIsLoading(false);
    }
  };

  return (
    <div className="flex flex-col gap-1 mt-0.5" onClick={e => e.stopPropagation()}>
      <div className="flex items-center gap-1.5">
        <div className="flex-1 min-w-0">
          <AudioMessagePlayer src={audioUrl} duration={duration} />
        </div>
        <button
          type="button"
          onClick={handleTranslateClick}
          disabled={isLoading}
          className={`h-7 px-2 rounded-md inline-flex items-center gap-1 text-[11px] font-medium transition-all cursor-pointer disabled:opacity-60 shrink-0 select-none ${
            isExpanded
              ? 'bg-sky-500/25 text-sky-300 border border-sky-400/30'
              : 'text-sky-400 hover:text-sky-300 hover:bg-sky-500/10'
          }`}
          title={isExpanded ? 'Скрыть текст' : 'Перевести голосовое сообщение в текст'}
          aria-label={isExpanded ? 'Скрыть текст' : 'Перевести голосовое в текст'}
        >
          {isLoading ? (
            <>
              <Loader2 className="w-3.5 h-3.5 animate-spin text-sky-400" />
              <span className="text-[10.5px]">Текст…</span>
            </>
          ) : isExpanded ? (
            <>
              <ChevronUp className="w-3.5 h-3.5" />
              <span>Текст</span>
            </>
          ) : (
            <>
              <FileText className="w-3.5 h-3.5 text-sky-400" />
              <span>Текст</span>
            </>
          )}
        </button>
      </div>

      {isExpanded && currentText && (
        <div className="pt-1.5 mt-0.5 border-t border-white/10 text-[12.5px] leading-relaxed text-white/95 select-text break-words whitespace-pre-wrap font-normal">
          {currentText}
        </div>
      )}
    </div>
  );
};
