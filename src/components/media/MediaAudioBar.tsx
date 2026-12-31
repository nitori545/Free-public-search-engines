import type { RefObject } from 'react';
import { Download, Pause, Play, Volume2, X } from 'lucide-react';
import { formatDuration } from '../../shared/media.ts';
import type { MediaItem } from '../../shared/types.ts';

interface MediaAudioBarProps {
  audioRef: RefObject<HTMLAudioElement | null>;
  item: MediaItem;
  streamUrl: string;
  isPlaying: boolean;
  currentTime: number;
  duration: number;
  onPlayStateChange: (playing: boolean) => void;
  onTimeUpdate: (time: number) => void;
  onDurationChange: (duration: number) => void;
  onTogglePlay: (item: MediaItem) => void;
  onSeek: (time: number) => void;
  onDownload: (item: MediaItem) => void;
  onClose: () => void;
}

export function MediaAudioBar({
  audioRef,
  item,
  streamUrl,
  isPlaying,
  currentTime,
  duration,
  onPlayStateChange,
  onTimeUpdate,
  onDurationChange,
  onTogglePlay,
  onSeek,
  onDownload,
  onClose,
}: MediaAudioBarProps) {
  return (
    <section
      aria-label="Audio preview player"
      className="sticky bottom-3 z-20 rounded-xl border border-slate-200 dark:border-slate-700 bg-white/95 dark:bg-slate-900/95 backdrop-blur p-3.5 shadow-sm flex flex-col sm:flex-row sm:items-center gap-3"
    >
      <audio
        ref={audioRef}
        src={streamUrl}
        preload="metadata"
        onPlay={() => onPlayStateChange(true)}
        onPause={() => onPlayStateChange(false)}
        onEnded={() => onPlayStateChange(false)}
        onTimeUpdate={(e) => onTimeUpdate(e.currentTarget.currentTime)}
        onLoadedMetadata={(e) => {
          if (Number.isFinite(e.currentTarget.duration) && e.currentTarget.duration > 0) {
            onDurationChange(e.currentTarget.duration);
          }
        }}
      />

      <div className="flex items-center gap-3 min-w-0 sm:max-w-[260px]">
        <button
          type="button"
          onClick={() => onTogglePlay(item)}
          aria-label={isPlaying ? 'Pause' : 'Play'}
          className="inline-flex h-9 w-9 shrink-0 items-center justify-center rounded-lg bg-[var(--accent)] text-[var(--accent-text)] hover:bg-[var(--accent-hover)] cursor-pointer"
        >
          {isPlaying ? <Pause className="h-4 w-4" /> : <Play className="h-4 w-4 ml-0.5" />}
        </button>
        <div className="min-w-0">
          <div className="text-xs font-semibold text-slate-900 dark:text-slate-100 truncate">
            {item.title}
          </div>
          <div className="text-[11px] text-slate-500 dark:text-slate-400 truncate">
            {item.creator}
          </div>
        </div>
      </div>

      <div className="flex-1 flex items-center gap-2.5 min-w-0">
        <span className="text-[11px] font-mono tabular-nums text-slate-500 dark:text-slate-400 shrink-0 w-9 text-right">
          {formatDuration(currentTime)}
        </span>
        <input
          type="range"
          min={0}
          max={duration > 0 ? duration : 100}
          step={0.5}
          value={Math.min(currentTime, duration > 0 ? duration : 100)}
          onChange={(e) => onSeek(Number(e.target.value))}
          aria-label="Seek audio position"
          className="flex-1 accent-[var(--accent)] cursor-pointer h-1.5"
        />
        <span className="text-[11px] font-mono tabular-nums text-slate-500 dark:text-slate-400 shrink-0 w-9">
          {formatDuration(duration)}
        </span>
      </div>

      <div className="flex items-center gap-1.5 shrink-0">
        <Volume2 className="h-3.5 w-3.5 text-slate-400 hidden sm:block" aria-hidden="true" />
        <button
          type="button"
          onClick={() => onDownload(item)}
          className="inline-flex min-h-[34px] items-center gap-1.5 rounded-lg border border-slate-200 dark:border-slate-700 px-3 py-1 text-xs font-medium text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800 whitespace-nowrap cursor-pointer"
        >
          <Download className="h-3.5 w-3.5" />
          Clean file
        </button>
        <button
          type="button"
          onClick={onClose}
          aria-label="Close player"
          className="inline-flex min-h-[34px] min-w-[34px] items-center justify-center rounded-lg text-slate-500 hover:bg-slate-100 dark:hover:bg-slate-800 cursor-pointer"
        >
          <X className="h-4 w-4" />
        </button>
      </div>
    </section>
  );
}
