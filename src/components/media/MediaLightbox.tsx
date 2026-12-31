import { Download, ExternalLink, X } from 'lucide-react';
import { buildMediaPreviewUrl, getMediaProviderLabel } from '../../shared/media.ts';
import type { MediaItem } from '../../shared/types.ts';
import { safeExternalHref } from '../../shared/url.ts';

interface MediaLightboxProps {
  item: MediaItem;
  downloading: boolean;
  onDownload: (item: MediaItem) => void;
  onClose: () => void;
}

export function MediaLightbox({ item, downloading, onDownload, onClose }: MediaLightboxProps) {
  const sourceHref = safeExternalHref(item.sourcePageUrl);

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/75 p-4"
      role="dialog"
      aria-modal="true"
      aria-label={item.title}
      onClick={onClose}
    >
      <div
        className="w-full max-w-4xl max-h-[90vh] flex flex-col rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 overflow-hidden"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-center justify-between gap-4 px-5 py-3.5 border-b border-slate-200 dark:border-slate-800">
          <div className="min-w-0">
            <h3 className="text-sm font-semibold text-slate-900 dark:text-slate-100 truncate">
              {item.title}
            </h3>
            <p className="text-xs text-slate-500 dark:text-slate-400 truncate tabular-nums">
              {item.creator} · {item.license}
              {item.width && item.height ? ` · ${item.width}×${item.height}` : ''}
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close preview"
            className="rounded-lg p-1.5 text-slate-500 hover:bg-slate-100 dark:hover:bg-slate-800 cursor-pointer shrink-0"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <div className="flex-1 min-h-0 overflow-auto bg-slate-100 dark:bg-slate-950 flex items-center justify-center p-4">
          <img
            src={buildMediaPreviewUrl(item.downloadUrl, 'image')}
            alt={item.title}
            referrerPolicy="no-referrer"
            className="max-h-[62vh] w-auto object-contain rounded-lg"
          />
        </div>

        <div className="flex flex-wrap items-center justify-between gap-3 px-5 py-3.5 border-t border-slate-200 dark:border-slate-800">
          <p className="text-xs text-slate-500 dark:text-slate-400 max-w-md line-clamp-2">
            {item.description ||
              `Source: ${getMediaProviderLabel(item.provider)}. Metadata is stripped automatically on download.`}
          </p>
          <div className="flex items-center gap-2 shrink-0">
            {sourceHref && (
              <a
                href={sourceHref}
                target="_blank"
                rel="noopener noreferrer"
                className="inline-flex min-h-[38px] items-center gap-1.5 rounded-lg border border-slate-200 dark:border-slate-700 px-3.5 py-1.5 text-xs font-medium text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800 whitespace-nowrap"
              >
                Source
                <ExternalLink className="h-3.5 w-3.5" />
              </a>
            )}
            <button
              type="button"
              disabled={downloading}
              onClick={() => onDownload(item)}
              className="inline-flex min-h-[38px] items-center gap-1.5 rounded-lg bg-[var(--accent)] px-4 py-1.5 text-xs font-semibold text-[var(--accent-text)] hover:bg-[var(--accent-hover)] disabled:opacity-60 whitespace-nowrap cursor-pointer"
            >
              <Download className="h-3.5 w-3.5" />
              Download clean file
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
