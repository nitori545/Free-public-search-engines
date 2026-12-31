import { Check, Download, ExternalLink, Image as ImageIcon, Loader2 } from 'lucide-react';
import { buildMediaPreviewUrl, getMediaProviderLabel } from '../../shared/media.ts';
import type { MediaItem } from '../../shared/types.ts';
import { safeExternalHref } from '../../shared/url.ts';

export interface CleanDownloadStatus {
  state: 'downloading' | 'done' | 'error';
  message: string;
}

interface MediaImageCardProps {
  item: MediaItem;
  broken: boolean;
  downloadStatus?: CleanDownloadStatus;
  onImageError: (id: string) => void;
  onOpenLightbox: (item: MediaItem) => void;
  onDownload: (item: MediaItem) => void;
}

export function MediaImageCard({
  item,
  broken,
  downloadStatus,
  onImageError,
  onOpenLightbox,
  onDownload,
}: MediaImageCardProps) {
  const previewSrc = buildMediaPreviewUrl(item.previewUrl || item.downloadUrl, 'image');
  const href = safeExternalHref(item.sourcePageUrl);

  return (
    <article className="flex flex-col rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 overflow-hidden">
      <button
        type="button"
        onClick={() => onOpenLightbox(item)}
        className="relative aspect-[4/3] w-full overflow-hidden bg-slate-100 dark:bg-slate-800 text-left cursor-pointer group"
      >
        {!broken ? (
          <img
            src={previewSrc}
            alt={item.title}
            loading="lazy"
            referrerPolicy="no-referrer"
            onError={() => onImageError(item.id)}
            className="h-full w-full object-cover transition-transform duration-200 group-hover:scale-[1.02]"
          />
        ) : (
          <div className="flex h-full w-full flex-col items-center justify-center gap-2 p-4 text-center text-slate-500 dark:text-slate-400">
            <ImageIcon className="h-6 w-6" />
            <span className="text-xs line-clamp-2">{item.title}</span>
          </div>
        )}
      </button>

      <div className="flex-1 flex flex-col p-4 gap-2.5">
        <div className="min-w-0 space-y-1">
          <h3
            className="text-sm font-semibold text-slate-900 dark:text-slate-100 line-clamp-1"
            title={item.title}
          >
            {item.title}
          </h3>
          <div className="flex flex-wrap items-center gap-x-1.5 text-xs text-slate-500 dark:text-slate-400">
            <span className="truncate max-w-[140px]">{item.creator}</span>
            <span aria-hidden="true">·</span>
            <span>{getMediaProviderLabel(item.provider)}</span>
          </div>
          <div className="flex flex-wrap items-center gap-x-1.5 text-xs text-slate-500 dark:text-slate-400 tabular-nums">
            <span>{item.license}</span>
            {item.width && item.height && (
              <>
                <span aria-hidden="true">·</span>
                <span>
                  {item.width}×{item.height}
                </span>
              </>
            )}
            {item.format && (
              <>
                <span aria-hidden="true">·</span>
                <span>{item.format.toUpperCase()}</span>
              </>
            )}
          </div>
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

        <div className="mt-auto pt-2 flex items-center gap-2">
          <button
            type="button"
            disabled={downloadStatus?.state === 'downloading'}
            onClick={() => onDownload(item)}
            className="flex-1 inline-flex min-h-[36px] items-center justify-center gap-1.5 rounded-lg bg-[var(--accent)] px-3 py-1.5 text-xs font-semibold text-[var(--accent-text)] hover:bg-[var(--accent-hover)] disabled:opacity-60 transition-colors whitespace-nowrap cursor-pointer"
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
      </div>
    </article>
  );
}
