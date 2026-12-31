import { useEffect, useMemo, useState, type FormEvent } from 'react';
import { Copy, Download, ExternalLink, ShieldCheck } from 'lucide-react';
import { formatExtractDownloadMarkdown, safeFileSlug } from '../shared/markdown.ts';
import type { ExtractResult, SanitizeMode } from '../shared/types.ts';
import { cleanTrackingUrl, safeHref } from '../shared/url.ts';
import { copyToClipboard, downloadTextFile } from '../lib/exporters.ts';
import { SafeMarkdown } from './SafeMarkdown.tsx';
import type { ToastTone } from './Toast.tsx';

interface ExtractorViewProps {
  pendingUrl: string | null;
  onPendingUrlConsumed: () => void;
  result: ExtractResult | null;
  onResultChange: (result: ExtractResult | null) => void;
  onSendToSanitizer: (text: string) => void;
  onToast: (message: string, tone?: ToastTone) => void;
}

type ExtractTab = 'preview' | 'source' | 'security' | 'links';

const EXAMPLE_URLS = [
  'https://example.com/?utm_source=newsletter&fbclid=demo123',
  'https://www.ietf.org/rfc/rfc9110.txt',
];

export function ExtractorView({
  pendingUrl,
  onPendingUrlConsumed,
  result,
  onResultChange,
  onSendToSanitizer,
  onToast,
}: ExtractorViewProps) {
  const [url, setUrl] = useState(result?.requestedUrl ?? '');
  const [sanitizeMode, setSanitizeMode] = useState<SanitizeMode>('redact');
  const [stripUnicode, setStripUnicode] = useState(true);
  const [includeLinks, setIncludeLinks] = useState(true);
  const [includeMetaHeader, setIncludeMetaHeader] = useState(true);
  const [activeTab, setActiveTab] = useState<ExtractTab>('preview');
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const previewClean = useMemo(() => (url.trim() ? cleanTrackingUrl(url) : null), [url]);

  const runExtract = async (targetUrl: string) => {
    const trimmed = targetUrl.trim();
    if (!trimmed) {
      setError('Enter an http:// or https:// URL to extract.');
      return;
    }
    setError(null);
    setLoading(true);
    try {
      const res = await fetch('/api/extract', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          url: trimmed,
          sanitizeMode,
          stripUnicode,
          stripScripts: true,
          includeLinks,
          includeMetaHeader,
        }),
      });
      const data = await res.json();
      if (!res.ok) {
        throw new Error(data.error || `Extraction failed (HTTP ${res.status})`);
      }
      onResultChange(data as ExtractResult);
      setActiveTab((data as ExtractResult).sanitize.blocked ? 'security' : 'preview');
    } catch (err) {
      const message = err instanceof Error ? err.message : 'Unable to extract page.';
      setError(message);
      onToast(message, 'error');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    if (!pendingUrl) return;
    setUrl(pendingUrl);
    onPendingUrlConsumed();
    void runExtract(pendingUrl);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [pendingUrl]);

  const handleSubmit = (e: FormEvent) => {
    e.preventDefault();
    void runExtract(url);
  };

  const handleCopyMarkdown = async () => {
    if (!result) return;
    const ok = await copyToClipboard(formatExtractDownloadMarkdown(result));
    onToast(ok ? 'Copied Markdown to clipboard' : 'Could not copy to clipboard', ok ? 'success' : 'error');
  };

  const handleDownloadMarkdown = () => {
    if (!result) return;
    const filename = `${safeFileSlug(result.title, 'archived-page')}.md`;
    downloadTextFile(filename, formatExtractDownloadMarkdown(result), 'text/markdown;charset=utf-8');
    onToast(`Downloaded ${filename}`, 'success');
  };

  return (
    <div className="space-y-6">
      {/* URL Input Card */}
      <section className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-5 sm:p-6 space-y-4">
        <div className="space-y-1">
          <h2 className="text-lg font-semibold tracking-tight text-slate-900 dark:text-slate-50">
            Extract any public webpage to clean Markdown
          </h2>
          <p className="text-sm text-slate-600 dark:text-slate-400 max-w-[68ch]">
            Strips tracking parameters before fetching, removes clutter (scripts, navs, ads, footers), neutralizes prompt injections and invisible Unicode characters, and converts content into structured Markdown.
          </p>
        </div>

        <form onSubmit={handleSubmit} className="flex flex-col sm:flex-row gap-3">
          <input
            type="text"
            value={url}
            onChange={(e) => setUrl(e.target.value)}
            placeholder="https://example.com/article?utm_source=..."
            aria-label="Target webpage URL"
            className="flex-1 min-w-0 min-h-[42px] rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-4 py-2 text-sm font-mono text-slate-900 dark:text-slate-100 placeholder:text-slate-400 focus:border-[var(--accent)] focus:outline-none"
          />
          <button
            type="submit"
            disabled={loading}
            className="min-h-[42px] rounded-lg bg-[var(--accent)] px-6 py-2 text-sm font-semibold text-[var(--accent-text)] hover:bg-[var(--accent-hover)] disabled:opacity-60 disabled:cursor-not-allowed transition-colors whitespace-nowrap shrink-0 cursor-pointer"
          >
            {loading ? 'Extracting...' : 'Extract'}
          </button>
        </form>

        {/* Live pre-fetch tracking parameter preview */}
        {previewClean && previewClean.valid && previewClean.removedParams.length > 0 && (
          <div className="rounded-lg border border-amber-200 dark:border-amber-900/70 bg-amber-50 dark:bg-amber-950/40 px-4 py-2.5 text-xs text-amber-900 dark:text-amber-200 space-y-1">
            <p className="font-medium">
              Pre-fetch cleaner will strip {previewClean.removedParams.length} tracking parameter
              {previewClean.removedParams.length === 1 ? '' : 's'}:{' '}
              <span className="font-mono">{previewClean.removedParams.join(', ')}</span>
            </p>
            <p className="font-mono text-[11px] opacity-85 truncate">
              Clean target: {previewClean.cleaned}
            </p>
          </div>
        )}

        {/* Options row */}
        <div className="flex flex-wrap items-center gap-x-6 gap-y-3 pt-2 border-t border-slate-200 dark:border-slate-800 text-sm">
          <div className="flex items-center gap-2">
            <label htmlFor="extract-sanitize-mode" className="text-xs font-medium text-slate-500 dark:text-slate-400">
              Sanitizer
            </label>
            <select
              id="extract-sanitize-mode"
              value={sanitizeMode}
              onChange={(e) => setSanitizeMode(e.target.value as SanitizeMode)}
              className="min-h-[34px] rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-2.5 py-1 text-xs"
            >
              <option value="redact">Redact threats</option>
              <option value="block">Block page on threat</option>
              <option value="off">Off</option>
            </select>
          </div>
          <label className="inline-flex items-center gap-2 text-xs text-slate-700 dark:text-slate-300 cursor-pointer">
            <input
              type="checkbox"
              checked={stripUnicode}
              onChange={(e) => setStripUnicode(e.target.checked)}
              className="h-4 w-4 rounded border-slate-300 accent-[var(--accent)]"
            />
            <span>Strip hidden Unicode</span>
          </label>
          <label className="inline-flex items-center gap-2 text-xs text-slate-700 dark:text-slate-300 cursor-pointer">
            <input
              type="checkbox"
              checked={includeLinks}
              onChange={(e) => setIncludeLinks(e.target.checked)}
              className="h-4 w-4 rounded border-slate-300 accent-[var(--accent)]"
            />
            <span>Preserve Markdown links</span>
          </label>
          <label className="inline-flex items-center gap-2 text-xs text-slate-700 dark:text-slate-300 cursor-pointer">
            <input
              type="checkbox"
              checked={includeMetaHeader}
              onChange={(e) => setIncludeMetaHeader(e.target.checked)}
              className="h-4 w-4 rounded border-slate-300 accent-[var(--accent)]"
            />
            <span>Include title header</span>
          </label>
        </div>

        {error && (
          <div
            role="alert"
            className="rounded-lg border border-rose-200 dark:border-rose-900 bg-rose-50 dark:bg-rose-950/50 px-4 py-3 text-sm text-rose-800 dark:text-rose-200"
          >
            {error}
          </div>
        )}
      </section>

      {/* Loading skeleton */}
      {loading && (
        <section className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-6 space-y-4 animate-pulse">
          <div className="h-6 w-2/5 rounded bg-slate-200 dark:bg-slate-800" />
          <div className="h-4 w-full rounded bg-slate-100 dark:bg-slate-800/70" />
          <div className="h-4 w-11/12 rounded bg-slate-100 dark:bg-slate-800/70" />
          <div className="h-4 w-4/5 rounded bg-slate-100 dark:bg-slate-800/70" />
        </section>
      )}

      {/* Empty state */}
      {!loading && !result && (
        <section className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-8 text-center space-y-4">
          <div className="space-y-1.5">
            <h3 className="text-base font-semibold text-slate-900 dark:text-slate-100">
              No page extracted yet
            </h3>
            <p className="text-sm text-slate-600 dark:text-slate-400 max-w-md mx-auto">
              Paste a URL above or click "Extract MD" on any result in the Search tab to archive clean Markdown.
            </p>
          </div>
          <div className="flex flex-wrap items-center justify-center gap-2">
            {EXAMPLE_URLS.map((ex) => (
              <button
                key={ex}
                type="button"
                onClick={() => {
                  setUrl(ex);
                  void runExtract(ex);
                }}
                className="min-h-[36px] rounded-lg border border-slate-200 dark:border-slate-700 px-3.5 py-1.5 text-xs font-mono text-slate-700 dark:text-slate-300 hover:border-[var(--accent)] hover:text-[var(--accent)] transition-colors cursor-pointer"
              >
                {ex}
              </button>
            ))}
          </div>
        </section>
      )}

      {/* Extracted Result */}
      {!loading && result && (
        <section className="space-y-4">
          {/* Metrics row */}
          <div className="grid grid-cols-2 lg:grid-cols-4 rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 divide-y lg:divide-y-0 lg:divide-x divide-slate-200 dark:divide-slate-800">
            <div className="px-5 py-3.5">
              <p className="text-xs text-slate-500 dark:text-slate-400">Words extracted</p>
              <p className="mt-1 text-xl font-semibold font-mono tabular-nums text-slate-900 dark:text-slate-50">
                {result.wordCount.toLocaleString()}
              </p>
            </div>
            <div className="px-5 py-3.5">
              <p className="text-xs text-slate-500 dark:text-slate-400">Clutter nodes stripped</p>
              <p className="mt-1 text-xl font-semibold font-mono tabular-nums text-slate-900 dark:text-slate-50">
                {result.clutterNodesRemoved}
              </p>
            </div>
            <div className="px-5 py-3.5">
              <p className="text-xs text-slate-500 dark:text-slate-400">Clean links</p>
              <p className="mt-1 text-xl font-semibold font-mono tabular-nums text-slate-900 dark:text-slate-50">
                {result.links.length}
                {result.strippedLinksCount > 0 && (
                  <span className="ml-1.5 text-xs font-normal text-slate-500">
                    ({result.strippedLinksCount} cleaned)
                  </span>
                )}
              </p>
            </div>
            <div className="px-5 py-3.5">
              <p className="text-xs text-slate-500 dark:text-slate-400">Fetch time</p>
              <p className="mt-1 text-xl font-semibold font-mono tabular-nums text-slate-900 dark:text-slate-50">
                {result.durationMs}
                <span className="ml-1 text-xs font-normal text-slate-500">ms</span>
              </p>
            </div>
          </div>

          {/* Toolbar */}
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
            <div
              className="inline-flex items-center gap-1 rounded-lg bg-slate-100 dark:bg-slate-800 p-1 self-start"
              role="tablist"
              aria-label="Extraction view"
            >
              {(
                [
                  { id: 'preview', label: 'Preview' },
                  { id: 'source', label: 'Markdown' },
                  { id: 'security', label: `Security (${result.sanitize.findings.length})` },
                  { id: 'links', label: `Links (${result.links.length})` },
                ] as const
              ).map((t) => (
                <button
                  key={t.id}
                  type="button"
                  role="tab"
                  aria-selected={activeTab === t.id}
                  onClick={() => setActiveTab(t.id)}
                  className={`min-h-[32px] rounded-md px-3 py-1 text-xs font-medium transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                    activeTab === t.id
                      ? 'bg-white dark:bg-slate-900 text-slate-900 dark:text-slate-50 shadow-sm'
                      : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-100'
                  }`}
                >
                  {t.label}
                </button>
              ))}
            </div>

            <div className="flex flex-wrap items-center gap-1.5">
              <button
                type="button"
                onClick={() => onSendToSanitizer(result.markdown)}
                className="inline-flex min-h-[34px] items-center gap-1.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 px-3 py-1 text-xs font-medium text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800 transition-colors whitespace-nowrap shrink-0 cursor-pointer"
              >
                <ShieldCheck className="h-3.5 w-3.5" />
                Inspect in Sanitizer
              </button>
              <button
                type="button"
                onClick={() => void handleCopyMarkdown()}
                className="inline-flex min-h-[34px] items-center gap-1.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 px-3 py-1 text-xs font-medium text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800 transition-colors whitespace-nowrap shrink-0 cursor-pointer"
              >
                <Copy className="h-3.5 w-3.5" />
                Copy
              </button>
              <button
                type="button"
                onClick={handleDownloadMarkdown}
                className="inline-flex min-h-[34px] items-center gap-1.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 px-3 py-1 text-xs font-medium text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800 transition-colors whitespace-nowrap shrink-0 cursor-pointer"
              >
                <Download className="h-3.5 w-3.5" />
                Download .md
              </button>
            </div>
          </div>

          {/* Content panels */}
          {activeTab === 'preview' && (
            <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-6 sm:p-8 space-y-5">
              <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-slate-500 dark:text-slate-400 border-b border-slate-200 dark:border-slate-800 pb-4">
                <a
                  href={safeHref(result.cleanedUrl)}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="inline-flex items-center gap-1 font-mono text-[var(--accent)] hover:underline truncate max-w-full"
                >
                  {result.cleanedUrl}
                  <ExternalLink className="h-3 w-3 shrink-0" />
                </a>
                {result.author && (
                  <>
                    <span aria-hidden="true">·</span>
                    <span>{result.author}</span>
                  </>
                )}
                {result.publishedAt && (
                  <>
                    <span aria-hidden="true">·</span>
                    <span>{result.publishedAt}</span>
                  </>
                )}
              </div>
              {result.sanitize.blocked ? (
                <div className="rounded-lg border border-rose-200 dark:border-rose-900 bg-rose-50 dark:bg-rose-950/50 p-4 text-sm text-rose-800 dark:text-rose-200">
                  {result.sanitize.blockReason || 'Content was blocked by SafeLens sanitization.'}
                </div>
              ) : (
                <SafeMarkdown content={result.markdown} />
              )}
            </div>
          )}

          {activeTab === 'source' && (
            <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-slate-950 p-5 overflow-x-auto">
              <pre className="font-mono text-xs leading-relaxed text-slate-200 whitespace-pre-wrap break-words">
                {formatExtractDownloadMarkdown(result)}
              </pre>
            </div>
          )}

          {activeTab === 'security' && (
            <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-6 space-y-5">
              <div className="grid grid-cols-2 sm:grid-cols-4 gap-4 pb-4 border-b border-slate-200 dark:border-slate-800">
                <div>
                  <p className="text-xs text-slate-500">URL trackers stripped</p>
                  <p className="mt-1 text-lg font-mono font-semibold tabular-nums">
                    {result.removedUrlParams.length}
                  </p>
                </div>
                <div>
                  <p className="text-xs text-slate-500">Invisible Unicode removed</p>
                  <p className="mt-1 text-lg font-mono font-semibold tabular-nums">
                    {result.sanitize.invisibleCharsRemoved}
                  </p>
                </div>
                <div>
                  <p className="text-xs text-slate-500">Injections neutralized</p>
                  <p className="mt-1 text-lg font-mono font-semibold tabular-nums">
                    {result.sanitize.injectionsNeutralized}
                  </p>
                </div>
                <div>
                  <p className="text-xs text-slate-500">Scripts & comments</p>
                  <p className="mt-1 text-lg font-mono font-semibold tabular-nums">
                    {result.sanitize.scriptsRemoved + result.sanitize.commentsRemoved}
                  </p>
                </div>
              </div>

              {result.sanitize.findings.length === 0 && result.removedUrlParams.length === 0 ? (
                <p className="text-sm text-emerald-700 dark:text-emerald-400">
                  No prompt injection patterns, invisible Unicode characters, or tracking parameters were detected.
                </p>
              ) : (
                <div className="space-y-3">
                  {result.removedUrlParams.length > 0 && (
                    <div className="text-sm">
                      <span className="font-medium text-slate-900 dark:text-slate-100">
                        Removed query parameters:
                      </span>{' '}
                      <span className="font-mono text-xs text-slate-600 dark:text-slate-400">
                        {result.removedUrlParams.join(', ')}
                      </span>
                    </div>
                  )}
                  {result.sanitize.findings.map((f, idx) => (
                    <div
                      key={idx}
                      className="rounded-lg border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-950/60 p-4 space-y-1.5"
                    >
                      <div className="flex items-center justify-between gap-2 text-sm">
                        <span className="font-medium text-slate-900 dark:text-slate-100">
                          {f.label}
                        </span>
                        <span className="font-mono text-xs tabular-nums text-slate-500">
                          {f.count} match{f.count === 1 ? '' : 'es'}
                        </span>
                      </div>
                      <p className="font-mono text-xs text-slate-600 dark:text-slate-400 break-all">
                        {f.samples.join(' · ')}
                      </p>
                    </div>
                  ))}
                </div>
              )}
            </div>
          )}

          {activeTab === 'links' && (
            <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 overflow-hidden">
              {result.links.length === 0 ? (
                <div className="p-8 text-center text-sm text-slate-500">
                  No outbound HTTP links found on this page.
                </div>
              ) : (
                <div className="overflow-x-auto">
                  <table className="w-full text-sm border-collapse">
                    <thead>
                      <tr className="border-b border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-950/60 text-xs text-slate-500">
                        <th className="px-5 py-2.5 text-left font-medium">Label</th>
                        <th className="px-3 py-2.5 text-left font-medium">Clean URL</th>
                        <th className="px-5 py-2.5 text-right font-medium w-28">Stripped</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-200 dark:divide-slate-800">
                      {result.links.map((link, idx) => (
                        <tr key={`${link.url}-${idx}`}>
                          <td className="px-5 py-3 text-slate-900 dark:text-slate-100 max-w-xs truncate">
                            {link.text}
                          </td>
                          <td className="px-3 py-3 font-mono text-xs max-w-md truncate">
                            <a
                              href={safeHref(link.url)}
                              target="_blank"
                              rel="noopener noreferrer"
                              className="text-[var(--accent)] hover:underline"
                            >
                              {link.url}
                            </a>
                          </td>
                          <td className="px-5 py-3 text-right font-mono text-xs tabular-nums text-slate-500">
                            {link.removedParams.length > 0 ? link.removedParams.length : '—'}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </div>
          )}
        </section>
      )}
    </div>
  );
}
