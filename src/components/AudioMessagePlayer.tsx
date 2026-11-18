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
  const [progress, setProgress] = useState(0);
  const [duration, setDuration] = useState(initialDuration || 0);
  const audioRef = useRef<HTMLAudioElement | null>(null);
  const trackRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    setHasError(false);
    setProgress(0);
    setCurrentTime(0);
    const audio = new Audio(src);
    audioRef.current = audio;

    const onLoadedMetadata = () => {
      if (audio.duration && !isNaN(audio.duration) && isFinite(audio.duration)) {
        setDuration(Math.round(audio.duration));
      }
    };

    const onEnded = () => {
      setIsPlaying(false);
      setProgress(0);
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
    audio.addEventListener('ended', onEnded);
    audio.addEventListener('pause', onPause);
    audio.addEventListener('play', onPlay);
    audio.addEventListener('error', onError);

    return () => {
      audio.removeEventListener('loadedmetadata', onLoadedMetadata);
      audio.removeEventListener('ended', onEnded);
      audio.removeEventListener('pause', onPause);
      audio.removeEventListener('play', onPlay);
      audio.removeEventListener('error', onError);
      audio.pause();
      audioRef.current = null;
    };
  }, [src]);

  // Плавное обновление шкалы воспроизведения через 60fps requestAnimationFrame
  useEffect(() => {
    if (!isPlaying) return;
    let animId: number;

    const tick = () => {
      const audio = audioRef.current;
      if (audio && !audio.paused) {
        const d = (isFinite(audio.duration) && audio.duration > 0) ? audio.duration : (duration || initialDuration || 1);
        const cur = Math.max(0, Math.min(d, audio.currentTime));
        setCurrentTime(cur);
        setProgress(Math.min(1, Math.max(0, cur / d)));
        animId = requestAnimationFrame(tick);
      }
    };

    animId = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(animId);
  }, [isPlaying, duration, initialDuration]);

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
    if (!trackRef.current || !audioRef.current) return;
    const rect = trackRef.current.getBoundingClientRect();
    const clickX = e.clientX - rect.left;
    const ratio = Math.max(0, Math.min(1, clickX / rect.width));
    const audio = audioRef.current;
    const d = (isFinite(audio.duration) && audio.duration > 0) ? audio.duration : (duration || initialDuration || 1);
    const seekTime = ratio * d;
    audio.currentTime = seekTime;
    setCurrentTime(seekTime);
    setProgress(ratio);
  };

  const pct = Math.min(100, Math.max(0, progress * 100));

  return (
    <div className="flex items-center gap-2.5 py-1 px-0.5 min-w-[210px] max-w-[280px]" onClick={e => e.stopPropagation()}>
      <button
        type="button"
        className={`w-8 h-8 rounded-full flex items-center justify-center shrink-0 transition-all shadow-sm ${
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
          <Pause className="w-3.5 h-3.5 fill-current" />
        ) : (
          <Play className="w-3.5 h-3.5 fill-current ml-0.5" />
        )}
      </button>

      <div className="flex-1 flex flex-col justify-center gap-1 min-w-0">
        {/* Плавный кликабельный прогресс-бар со скользящей точкой-бегунком */}
        <div
          ref={trackRef}
          onClick={handleTrackClick}
          className="group relative w-full h-3 cursor-pointer flex items-center select-none"
          title="Перемотать"
        >
          <div className="w-full h-1.5 bg-white/25 group-hover:bg-white/35 rounded-full overflow-hidden transition-colors">
            <div
              className="h-full bg-white rounded-full"
              style={{ width: `${pct.toFixed(2)}%` }}
            />
          </div>
          <div
            className="absolute top-1/2 -translate-y-1/2 -ml-1.5 w-3 h-3 bg-white rounded-full shadow pointer-events-none transition-transform group-hover:scale-125"
            style={{ left: `${pct.toFixed(2)}%` }}
          />
        </div>

        <div className="flex justify-between items-center text-[10.5px] num opacity-80 leading-none select-none font-mono">
          <span>{isPlaying ? formatAudioDuration(Math.floor(currentTime)) : 'Голосовое'}</span>
          <span>{formatAudioDuration(duration)}</span>
        </div>
      </div>
    </div>
  );
};
