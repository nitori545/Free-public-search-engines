import { useMemo, useState } from 'react';
import { ArrowUpRight, Download, Trash2 } from 'lucide-react';
import {
  formatExtractDownloadMarkdown,
  formatSearchDigestMarkdown,
  safeFileSlug,
} from '../shared/markdown.ts';
import type { ArchiveEntry, ArchiveEntryKind } from '../shared/types.ts';
import { downloadTextFile, formatRelativeTime } from '../lib/exporters.ts';
import type { ToastTone } from './Toast.tsx';

interface ArchiveViewProps {
  entries: ArchiveEntry[];
  onOpenEntry: (entry: ArchiveEntry) => void;
  onDeleteEntry: (id: string) => void;
  onRequestClearAll: () => void;
  onToast: (message: string, tone?: ToastTone) => void;
}

const KIND_LABELS: Record<ArchiveEntryKind, string> = {
  search: 'Search run',
  media: 'Media search',
  extract: 'Extracted page',
  sanitize: 'Sanitized text',
};

export function ArchiveView({
  entries,
  onOpenEntry,
  onDeleteEntry,
  onRequestClearAll,
  onToast,
}: ArchiveViewProps) {
  const [kindFilter, setKindFilter] = useState<'all' | ArchiveEntryKind>('all');
  const [query, setQuery] = useState('');

  const filtered = useMemo(() => {
    const needle = query.trim().toLowerCase();
    return entries.filter((entry) => {
      if (kindFilter !== 'all' && entry.kind !== kindFilter) return false;
      if (!needle) return true;
      return (
        entry.title.toLowerCase().includes(needle) ||
        entry.subtitle.toLowerCase().includes(needle)
      );
    });
  }, [entries, kindFilter, query]);

  const exportEntry = (entry: ArchiveEntry) => {
    const slug = safeFileSlug(entry.title, entry.kind);
    if (entry.kind === 'search') {
      downloadTextFile(
        `${slug}.md`,
        formatSearchDigestMarkdown(entry.data),
        'text/markdown;charset=utf-8'
      );
      onToast(`Exported ${slug}.md`, 'success');
    } else if (entry.kind === 'extract') {
      downloadTextFile(
        `${slug}.md`,
        formatExtractDownloadMarkdown(entry.data),
        'text/markdown;charset=utf-8'
      );
      onToast(`Exported ${slug}.md`, 'success');
    } else if (entry.kind === 'media') {
      downloadTextFile(
        `${slug}.media.json`,
        JSON.stringify(entry.data, null, 2),
        'application/json;charset=utf-8'
      );
      onToast(`Exported ${slug}.media.json`, 'success');
    } else {
      downloadTextFile(
        `${slug}.clean.md`,
        entry.data.report.cleaned,
        'text/markdown;charset=utf-8'
      );
      onToast(`Exported ${slug}.clean.md`, 'success');
    }
  };

  const exportAllJson = () => {
    downloadTextFile(
      'safelens-archive.json',
      JSON.stringify(entries, null, 2),
      'application/json;charset=utf-8'
    );
    onToast('Exported full archive JSON', 'success');
  };

  return (
    <div className="space-y-5">
      <section className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-5 flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <div className="flex flex-wrap items-center gap-3">
          <div
            className="inline-flex items-center gap-1 rounded-lg bg-slate-100 dark:bg-slate-800 p-1"
            role="group"
            aria-label="Filter archive"
          >
            {(
              [
                { id: 'all', label: `All (${entries.length})` },
                { id: 'search', label: 'Searches' },
                { id: 'media', label: 'Media' },
                { id: 'extract', label: 'Pages' },
                { id: 'sanitize', label: 'Notes' },
              ] as const
            ).map((opt) => (
              <button
                key={opt.id}
                type="button"
                onClick={() => setKindFilter(opt.id)}
                className={`min-h-[32px] rounded-md px-3 py-1 text-xs font-medium transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                  kindFilter === opt.id
                    ? 'bg-white dark:bg-slate-900 text-slate-900 dark:text-slate-50 shadow-sm'
                    : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-100'
                }`}
              >
                {opt.label}
              </button>
            ))}
          </div>

          <input
            type="text"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Filter archive..."
            aria-label="Filter archive"
            className="min-h-[36px] w-48 sm:w-56 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-1 text-xs text-slate-900 dark:text-slate-100 placeholder:text-slate-400 focus:border-[var(--accent)] focus:outline-none"
          />
        </div>

        <div className="flex items-center gap-2 shrink-0">
          <button
            type="button"
            disabled={entries.length === 0}
            onClick={exportAllJson}
            className="inline-flex min-h-[34px] items-center gap-1.5 rounded-lg border border-slate-200 dark:border-slate-700 px-3 py-1 text-xs font-medium text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800 disabled:opacity-40 whitespace-nowrap cursor-pointer"
          >
            <Download className="h-3.5 w-3.5" />
            Export all
          </button>
          <button
            type="button"
            disabled={entries.length === 0}
            onClick={onRequestClearAll}
            className="inline-flex min-h-[34px] items-center gap-1.5 rounded-lg border border-slate-200 dark:border-slate-700 px-3 py-1 text-xs font-medium text-rose-700 dark:text-rose-400 hover:bg-rose-50 dark:hover:bg-rose-950/40 disabled:opacity-40 whitespace-nowrap cursor-pointer"
          >
            <Trash2 className="h-3.5 w-3.5" />
            Clear all
          </button>
        </div>
      </section>

      {filtered.length === 0 ? (
        <section className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-10 text-center space-y-1.5">
          <h3 className="text-base font-semibold text-slate-900 dark:text-slate-100">
            {entries.length === 0 ? 'No saved items yet' : 'No matching archive entries'}
          </h3>
          <p className="text-sm text-slate-600 dark:text-slate-400 max-w-md mx-auto">
            {entries.length === 0
              ? 'Save any search run, extracted Markdown page, or sanitized note using the "Save to Archive" button or Ctrl+S. Entries persist locally in your browser.'
              : 'Adjust your filter or search query to see other saved items.'}
          </p>
        </section>
      ) : (
        <section className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 divide-y divide-slate-200 dark:divide-slate-800">
          {filtered.map((entry) => (
            <article
              key={entry.id}
              className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 p-5 hover:bg-slate-50/60 dark:hover:bg-slate-800/30 transition-colors"
            >
              <div className="min-w-0 flex-1 space-y-1">
                <div className="flex flex-wrap items-center gap-x-2 text-xs text-slate-500 dark:text-slate-400">
                  <span>{KIND_LABELS[entry.kind]}</span>
                  <span aria-hidden="true">·</span>
                  <span className="tabular-nums">{formatRelativeTime(entry.savedAt)}</span>
                </div>
                <h3 className="text-[15px] font-semibold text-slate-900 dark:text-slate-100 truncate">
                  {entry.title}
                </h3>
                <p className="text-xs font-mono text-slate-500 dark:text-slate-400 truncate">
                  {entry.subtitle}
                </p>
              </div>

              <div className="flex items-center gap-1.5 shrink-0">
                <button
                  type="button"
                  onClick={() => onOpenEntry(entry)}
                  className="inline-flex min-h-[34px] items-center gap-1 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 px-3 py-1 text-xs font-medium text-slate-700 dark:text-slate-200 hover:border-[var(--accent)] hover:text-[var(--accent)] transition-colors whitespace-nowrap cursor-pointer"
                >
                  Open
                  <ArrowUpRight className="h-3.5 w-3.5" />
                </button>
                <button
                  type="button"
                  onClick={() => exportEntry(entry)}
                  aria-label={`Export ${entry.title}`}
                  className="inline-flex min-h-[34px] min-w-[34px] items-center justify-center rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-slate-600 dark:text-slate-300 hover:bg-slate-50 dark:hover:bg-slate-800 cursor-pointer"
                >
                  <Download className="h-3.5 w-3.5" />
                </button>
                <button
                  type="button"
                  onClick={() => onDeleteEntry(entry.id)}
                  aria-label={`Delete ${entry.title}`}
                  className="inline-flex min-h-[34px] min-w-[34px] items-center justify-center rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-slate-500 hover:text-rose-600 hover:bg-rose-50 dark:hover:bg-rose-950/40 cursor-pointer"
                >
                  <Trash2 className="h-3.5 w-3.5" />
                </button>
              </div>
            </article>
          ))}
        </section>
      )}
    </div>
  );
}
