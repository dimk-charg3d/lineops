import React, { useEffect, useRef, useState } from 'react';
import { Play, Pause, AlertCircle } from 'lucide-react';
import { formatAudioDuration } from '../services/lineTime';

interface AudioMessagePlayerProps {
  src: string;
  duration?: number | null;
  accentColor?: string;
}

export const AudioMessagePlayer: React.FC<AudioMessagePlayerProps> = ({
  src,
  duration: initialDuration,
  accentColor = 'currentColor'
}) => {
  const [isPlaying, setIsPlaying] = useState(false);
  const [hasError, setHasError] = useState(false);
  const [currentTime, setCurrentTime] = useState(0);
  const [duration, setDuration] = useState(initialDuration || 0);
  const audioRef = useRef<HTMLAudioElement | null>(null);
  const trackRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    setHasError(false);
    const audio = new Audio(src);
    audioRef.current = audio;

    const onLoadedMetadata = () => {
      if (audio.duration && !isNaN(audio.duration) && isFinite(audio.duration)) {
        setDuration(Math.round(audio.duration));
      }
    };

    const onTimeUpdate = () => {
      setCurrentTime(Math.floor(audio.currentTime));
    };

    const onEnded = () => {
      setIsPlaying(false);
      setCurrentTime(0);
    };

    const onPause = () => {
      setIsPlaying(false);
    };

    const onPlay = () => {
      setIsPlaying(true);
    };

    const onError = () => {
      setHasError(true);
      setIsPlaying(false);
    };

    audio.addEventListener('loadedmetadata', onLoadedMetadata);
    audio.addEventListener('timeupdate', onTimeUpdate);
    audio.addEventListener('ended', onEnded);
    audio.addEventListener('pause', onPause);
    audio.addEventListener('play', onPlay);
    audio.addEventListener('error', onError);

    return () => {
      audio.removeEventListener('loadedmetadata', onLoadedMetadata);
      audio.removeEventListener('timeupdate', onTimeUpdate);
      audio.removeEventListener('ended', onEnded);
      audio.removeEventListener('pause', onPause);
      audio.removeEventListener('play', onPlay);
      audio.removeEventListener('error', onError);
      audio.pause();
      audioRef.current = null;
    };
  }, [src]);

  const togglePlay = (e?: React.MouseEvent) => {
    e?.stopPropagation();
    if (!audioRef.current || hasError) return;
    if (isPlaying) {
      audioRef.current.pause();
    } else {
      audioRef.current.play().catch(err => {
        console.warn('Playback error', err);
        setHasError(true);
        setIsPlaying(false);
      });
    }
  };

  const handleTrackClick = (e: React.MouseEvent<HTMLDivElement>) => {
    e.stopPropagation();
    if (!trackRef.current || !audioRef.current || duration <= 0) return;
    const rect = trackRef.current.getBoundingClientRect();
    const clickX = e.clientX - rect.left;
    const ratio = Math.max(0, Math.min(1, clickX / rect.width));
    const seekTime = Math.round(ratio * duration);
    setCurrentTime(seekTime);
    audioRef.current.currentTime = seekTime;
  };

  const progressPercent = duration > 0 ? Math.min(100, (currentTime / duration) * 100) : 0;

  return (
    <div className="flex items-center gap-3 py-1 px-0.5 min-w-[210px] max-w-[280px]" onClick={e => e.stopPropagation()}>
      <button
        type="button"
        className={`w-9 h-9 rounded-full flex items-center justify-center shrink-0 transition-all shadow-sm ${
          hasError
            ? 'bg-rose-500/30 text-rose-200 cursor-not-allowed'
            : 'bg-white/20 hover:bg-white/30 active:scale-95 text-white'
        }`}
        onClick={togglePlay}
        disabled={hasError}
        aria-label={hasError ? 'Ошибка воспроизведения' : isPlaying ? 'Пауза' : 'Воспроизвести голосовое'}
        title={hasError ? 'Не удалось воспроизвести аудио' : undefined}
      >
        {hasError ? (
          <AlertCircle className="w-4 h-4" />
        ) : isPlaying ? (
          <Pause className="w-4 h-4 fill-current" />
        ) : (
          <Play className="w-4 h-4 fill-current ml-0.5" />
        )}
      </button>

      <div className="flex-1 flex flex-col justify-center gap-1.5 min-w-0">
        {/* Кликабельный прогресс-бар без громоздкого системного бегунка */}
        <div
          ref={trackRef}
          onClick={handleTrackClick}
          className="relative w-full h-2 bg-white/20 hover:bg-white/25 rounded-full cursor-pointer flex items-center overflow-hidden transition-colors"
          title="Перемотать"
        >
          <div
            className="h-full bg-white rounded-full transition-all duration-75 ease-out"
            style={{ width: `${progressPercent}%` }}
          />
        </div>

        <div className="flex justify-between items-center text-[10.5px] num opacity-80 leading-none select-none font-mono">
          <span>{isPlaying ? formatAudioDuration(currentTime) : 'Голосовое'}</span>
          <span>{formatAudioDuration(duration)}</span>
        </div>
      </div>
    </div>
  );
};
