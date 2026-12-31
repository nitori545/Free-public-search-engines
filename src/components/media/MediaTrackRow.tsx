import { Check, Download, ExternalLink, Loader2, Pause, Play } from 'lucide-react';
import { formatBytes, formatDuration, getMediaProviderLabel } from '../../shared/media.ts';
import type { MediaItem, MediaResolveResult } from '../../shared/types.ts';
import { safeExternalHref } from '../../shared/url.ts';
import type { CleanDownloadStatus } from './MediaImageCard.tsx';

interface MediaTrackRowProps {
  item: MediaItem;
  isCurrent: boolean;
  isPlaying: boolean;
  busyResolve: boolean;
  resolved?: MediaResolveResult;
  downloadStatus?: CleanDownloadStatus;
  onTogglePlay: (item: MediaItem) => void;
  onDownload: (item: MediaItem) => void;
}

export function MediaTrackRow({
  item,
  isCurrent,
  isPlaying,
  busyResolve,
  resolved,
  downloadStatus,
  onTogglePlay,
  onDownload,
}: MediaTrackRowProps) {
  const href = safeExternalHref(item.sourcePageUrl);
  const displayFormat = (resolved?.format || item.format || 'mp3').toUpperCase();
  const displayDur = resolved?.durationSec || item.durationSec;
  const displaySize = resolved?.fileSizeBytes || item.fileSizeBytes;

  return (
    <article className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 p-4 hover:bg-slate-50/60 dark:hover:bg-slate-800/30 transition-colors">
      <div className="flex items-start sm:items-center gap-3 min-w-0 flex-1">
        <button
          type="button"
          disabled={busyResolve}
          onClick={() => onTogglePlay(item)}
          aria-label={isCurrent && isPlaying ? `Pause ${item.title}` : `Play ${item.title}`}
          className={`inline-flex h-10 w-10 shrink-0 items-center justify-center rounded-lg border transition-colors cursor-pointer disabled:opacity-60 ${
            isCurrent
              ? 'border-[var(--accent)] bg-[var(--accent)] text-[var(--accent-text)]'
              : 'border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 text-slate-700 dark:text-slate-200 hover:border-[var(--accent)] hover:text-[var(--accent)]'
          }`}
        >
          {busyResolve ? (
            <Loader2 className="h-4 w-4 animate-spin" />
          ) : isCurrent && isPlaying ? (
            <Pause className="h-4 w-4" />
          ) : (
            <Play className="h-4 w-4 ml-0.5" />
          )}
        </button>

        <div className="min-w-0 flex-1 space-y-0.5">
          <h3 className="text-sm font-semibold text-slate-900 dark:text-slate-100 truncate">
            {item.title}
          </h3>
          <div className="flex flex-wrap items-center gap-x-1.5 text-xs text-slate-500 dark:text-slate-400 tabular-nums">
            <span className="truncate max-w-[160px]">{item.creator}</span>
            <span aria-hidden="true">·</span>
            <span>{getMediaProviderLabel(item.provider)}</span>
            <span aria-hidden="true">·</span>
            <span>{item.license}</span>
            <span aria-hidden="true">·</span>
            <span>{displayFormat}</span>
            {displayDur ? (
              <>
                <span aria-hidden="true">·</span>
                <span>{formatDuration(displayDur)}</span>
              </>
            ) : null}
            {displaySize ? (
              <>
                <span aria-hidden="true">·</span>
                <span>{formatBytes(displaySize)}</span>
              </>
            ) : null}
          </div>
          {downloadStatus && (
            <p
              className={`text-xs tabular-nums ${
                downloadStatus.state === 'error'
                  ? 'text-rose-600 dark:text-rose-400'
                  : downloadStatus.state === 'done'
                    ? 'text-emerald-700 dark:text-emerald-400'
                    : 'text-slate-500 dark:text-slate-400'
              }`}
            >
              {downloadStatus.message}
            </p>
          )}
        </div>
      </div>

      <div className="flex items-center gap-2 shrink-0 pl-13 sm:pl-0">
        <button
          type="button"
          disabled={downloadStatus?.state === 'downloading' || busyResolve}
          onClick={() => onDownload(item)}
          className="inline-flex min-h-[36px] items-center justify-center gap-1.5 rounded-lg bg-[var(--accent)] px-3.5 py-1.5 text-xs font-semibold text-[var(--accent-text)] hover:bg-[var(--accent-hover)] disabled:opacity-60 transition-colors whitespace-nowrap cursor-pointer"
        >
          {downloadStatus?.state === 'downloading' ? (
            <Loader2 className="h-3.5 w-3.5 animate-spin" />
          ) : downloadStatus?.state === 'done' ? (
            <Check className="h-3.5 w-3.5" />
          ) : (
            <Download className="h-3.5 w-3.5" />
          )}
          {downloadStatus?.state === 'done' ? 'Downloaded clean' : 'Download clean'}
        </button>
        {href && (
          <a
            href={href}
            target="_blank"
            rel="noopener noreferrer"
            aria-label={`Open source page for ${item.title}`}
            title="Open source page"
            className="inline-flex min-h-[36px] min-w-[36px] items-center justify-center rounded-lg border border-slate-200 dark:border-slate-700 text-slate-600 dark:text-slate-300 hover:bg-slate-50 dark:hover:bg-slate-800 transition-colors shrink-0"
          >
            <ExternalLink className="h-3.5 w-3.5" />
          </a>
        )}
      </div>
    </article>
  );
}
