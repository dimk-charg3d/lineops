import { useCallback, useEffect, useRef, useState } from 'react';
import { startDictation } from '../services/dictation';
import { isWhisperAvailable, sttUrl, cleanWhisperText } from '../services/whisperStt';

export const MAX_RECORDING_SECONDS = 120; // Ограничение 2 минуты на голосовую запись

export interface RecordedVoiceResult {
  audioUrl: string;
  duration: number;
  transcription: string;
}

export function useVoiceRecorder() {
  const [isRecording, setIsRecording] = useState(false);
  const [recordingSeconds, setRecordingSeconds] = useState(0);
  const [transcription, setTranscription] = useState('');
  const [recordedVoice, setRecordedVoice] = useState<RecordedVoiceResult | null>(null);

  const mediaRecorderRef = useRef<MediaRecorder | null>(null);
  const audioChunksRef = useRef<Blob[]>([]);
  const timerIntervalRef = useRef<number | null>(null);
  const stopDictationRef = useRef<(() => void) | null>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const transcriptionRef = useRef('');
  const durationRef = useRef(0);
  const stopRecordingRef = useRef<(() => Promise<RecordedVoiceResult | null>) | null>(null);
  const isMountedRef = useRef(true);

  // Очистка таймеров, диктовки и микрофона при размонтировании компонента
  useEffect(() => {
    isMountedRef.current = true;
    return () => {
      isMountedRef.current = false;
      if (timerIntervalRef.current) {
        clearInterval(timerIntervalRef.current);
        timerIntervalRef.current = null;
      }
      if (stopDictationRef.current) {
        try {
          stopDictationRef.current();
        } catch {}
        stopDictationRef.current = null;
      }
      if (mediaRecorderRef.current && mediaRecorderRef.current.state !== 'inactive') {
        try {
          mediaRecorderRef.current.stop();
        } catch {}
      }
      streamRef.current?.getTracks().forEach(t => t.stop());
      streamRef.current = null;
    };
  }, []);

  const startRecording = useCallback(async (): Promise<boolean> => {
    // Повторный запуск поверх активной записи оставил бы первый микрофон и таймер бесхозными
    if (mediaRecorderRef.current && mediaRecorderRef.current.state !== 'inactive') return false;
    try {
      if (typeof navigator === 'undefined' || !navigator.mediaDevices?.getUserMedia) {
        console.warn('getUserMedia not supported in this environment');
        return false;
      }

      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      // Пока ждали разрешение, компонент могли размонтировать: очистка уже прошла, микрофон нужно выключить здесь
      if (!isMountedRef.current) {
        stream.getTracks().forEach(t => t.stop());
        return false;
      }
      streamRef.current = stream;

      const mimeType = MediaRecorder.isTypeSupported('audio/webm;codecs=opus')
        ? 'audio/webm;codecs=opus'
        : MediaRecorder.isTypeSupported('audio/webm')
        ? 'audio/webm'
        : MediaRecorder.isTypeSupported('audio/mp4')
        ? 'audio/mp4'
        : '';

      const recorder = mimeType ? new MediaRecorder(stream, { mimeType }) : new MediaRecorder(stream);
      mediaRecorderRef.current = recorder;
      audioChunksRef.current = [];

      recorder.ondataavailable = (e: BlobEvent) => {
        if (e.data && e.data.size > 0) {
          audioChunksRef.current.push(e.data);
        }
      };

      recorder.start(100);

      // Запуск распознавания речи (диктовки)
      setTranscription('');
      transcriptionRef.current = '';
      setRecordingSeconds(0);
      durationRef.current = 0;
      setRecordedVoice(null);

      try {
        const stopDict = startDictation({
          onPartial: (text) => {
            transcriptionRef.current = text;
            setTranscription(text);
          },
          onFinal: (text) => {
            transcriptionRef.current = text;
            setTranscription(text);
          },
          onError: () => {
            // Если распознавание недоступно, аудио всё равно записывается
          },
          onEnd: () => {}
        });
        stopDictationRef.current = stopDict;
      } catch {
        // Ошибка инициализации распознавания речи не блокирует запись звука
      }

      // Таймер длительности (с автоостановом по достижении лимита)
      timerIntervalRef.current = window.setInterval(() => {
        setRecordingSeconds(prev => {
          const next = prev + 1;
          durationRef.current = next;
          if (next >= MAX_RECORDING_SECONDS) {
            stopRecordingRef.current?.();
          }
          return next;
        });
      }, 1000);

      setIsRecording(true);
      return true;
    } catch (err) {
      console.warn('Failed to start voice recording', err);
      // Микрофон уже мог быть получен (ошибка конструктора MediaRecorder): не оставляем его включённым
      streamRef.current?.getTracks().forEach(t => t.stop());
      streamRef.current = null;
      return false;
    }
  }, []);

  const stopRecording = useCallback(async (): Promise<RecordedVoiceResult | null> => {
    if (!mediaRecorderRef.current || mediaRecorderRef.current.state === 'inactive') {
      setIsRecording(false);
      return null;
    }

    if (timerIntervalRef.current) {
      clearInterval(timerIntervalRef.current);
      timerIntervalRef.current = null;
    }

    if (stopDictationRef.current) {
      try {
        stopDictationRef.current();
      } catch {}
      stopDictationRef.current = null;
    }

    return new Promise((resolve) => {
      const recorder = mediaRecorderRef.current;
      if (!recorder) {
        setIsRecording(false);
        resolve(null);
        return;
      }

      recorder.onstop = async () => {
        const audioBlob = new Blob(audioChunksRef.current, { type: recorder.mimeType || 'audio/webm' });
        let finalTranscription = transcriptionRef.current.trim();

        // Если Web Speech не вернул текст, пробуем локальный Whisper, если сервис запущен
        if (!finalTranscription && audioBlob.size > 2000) {
          try {
            if (await isWhisperAvailable()) {
              const form = new FormData();
              form.append('file', audioBlob, 'speech.webm');
              form.append('language', 'ru');
              form.append('temperature', '0');
              form.append('response_format', 'json');
              const res = await fetch(`${sttUrl()}/inference`, { method: 'POST', body: form });
              if (res.ok) {
                const data = (await res.json()) as { text?: string };
                finalTranscription = cleanWhisperText(data.text || '');
              }
            }
          } catch {}
        }

        const reader = new FileReader();
        reader.onloadend = () => {
          const base64Audio = reader.result as string;
          const result: RecordedVoiceResult = {
            audioUrl: base64Audio,
            duration: Math.max(1, durationRef.current),
            transcription: finalTranscription
          };
          if (isMountedRef.current) {
            setRecordedVoice(result);
            if (finalTranscription) setTranscription(finalTranscription);
            setIsRecording(false);
          }

          // Останавливаем аудиодорожки микрофона
          streamRef.current?.getTracks().forEach(t => t.stop());
          streamRef.current = null;

          resolve(result);
        };
        reader.onerror = () => {
          if (isMountedRef.current) {
            setIsRecording(false);
          }
          streamRef.current?.getTracks().forEach(t => t.stop());
          streamRef.current = null;
          resolve(null);
        };
        reader.readAsDataURL(audioBlob);
      };

      try {
        recorder.stop();
      } catch {
        setIsRecording(false);
        resolve(null);
      }
    });
  }, []);

  stopRecordingRef.current = stopRecording;

  const cancelRecording = useCallback(() => {
    if (timerIntervalRef.current) {
      clearInterval(timerIntervalRef.current);
      timerIntervalRef.current = null;
    }
    if (stopDictationRef.current) {
      try {
        stopDictationRef.current();
      } catch {}
      stopDictationRef.current = null;
    }
    if (mediaRecorderRef.current && mediaRecorderRef.current.state !== 'inactive') {
      try {
        mediaRecorderRef.current.stop();
      } catch {}
    }
    streamRef.current?.getTracks().forEach(t => t.stop());
    streamRef.current = null;

    setIsRecording(false);
    setRecordingSeconds(0);
    setTranscription('');
    setRecordedVoice(null);
    audioChunksRef.current = [];
  }, []);

  const clearRecordedVoice = useCallback(() => {
    setRecordedVoice(null);
    setTranscription('');
    setRecordingSeconds(0);
  }, []);

  return {
    isRecording,
    recordingSeconds,
    transcription,
    setTranscription,
    recordedVoice,
    startRecording,
    stopRecording,
    cancelRecording,
    clearRecordedVoice
  };
}
