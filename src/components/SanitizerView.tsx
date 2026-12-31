import { useEffect, useMemo, useState } from 'react';
import { Copy, Download, RotateCcw } from 'lucide-react';
import { SAMPLE_UNTRUSTED_TEXT, sanitizeText } from '../shared/sanitizer.ts';
import type { SanitizeMode, SanitizeReport } from '../shared/types.ts';
import { cleanTrackingUrl } from '../shared/url.ts';
import { copyToClipboard, downloadTextFile } from '../lib/exporters.ts';
import type { ToastTone } from './Toast.tsx';

interface SanitizerViewProps {
  inputText: string;
  onInputTextChange: (text: string) => void;
  mode: SanitizeMode;
  onModeChange: (mode: SanitizeMode) => void;
  onReportChange: (report: SanitizeReport) => void;
  onToast: (message: string, tone?: ToastTone) => void;
}

type ToolTab = 'text' | 'urls';

const SAMPLE_DIRTY_URLS = [
  'https://example.com/article?id=42&utm_source=twitter&utm_medium=social&fbclid=IwAR0123abc',
  'https://docs.python.org/3/library/urllib.parse.html?gclid=CjwKCA&msclkid=9988',
  'https://github.com/org/repo?ref_src=email&mc_eid=4f9a21&tab=readme',
].join('\n');

export function SanitizerView({
  inputText,
  onInputTextChange,
  mode,
  onModeChange,
  onReportChange,
  onToast,
}: SanitizerViewProps) {
  const [tab, setTab] = useState<ToolTab>('text');
  const [stripUnicode, setStripUnicode] = useState(true);
  const [stripScripts, setStripScripts] = useState(true);
  const [stripHtmlComments, setStripHtmlComments] = useState(true);
  const [urlInput, setUrlInput] = useState('');

  const report = useMemo(
    () =>
      sanitizeText(inputText, {
        mode,
        stripUnicode,
        stripScripts,
        stripHtmlComments,
      }),
    [inputText, mode, stripUnicode, stripScripts, stripHtmlComments]
  );

  useEffect(() => {
    onReportChange(report);
  }, [report, onReportChange]);

  const cleanedUrls = useMemo(() => {
    return urlInput
      .split(/\r?\n/)
      .map((line) => line.trim())
      .filter(Boolean)
      .map((line) => cleanTrackingUrl(line));
  }, [urlInput]);

  const totalRemovedParams = useMemo(
    () => cleanedUrls.reduce((sum, u) => sum + u.removedParams.length, 0),
    [cleanedUrls]
  );

  const handleCopyCleanText = async () => {
    const ok = await copyToClipboard(report.cleaned);
    onToast(ok ? 'Copied sanitized text' : 'Could not copy to clipboard', ok ? 'success' : 'error');
  };

  const handleDownloadCleanText = () => {
    downloadTextFile('sanitized-output.clean.md', report.cleaned, 'text/markdown;charset=utf-8');
    onToast('Downloaded sanitized-output.clean.md', 'success');
  };

  const handleCopyCleanUrls = async () => {
    const content = cleanedUrls.map((u) => u.cleaned).join('\n');
    const ok = await copyToClipboard(content);
    onToast(ok ? 'Copied cleaned URLs' : 'Could not copy to clipboard', ok ? 'success' : 'error');
  };

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div
          className="inline-flex items-center gap-1 rounded-lg bg-slate-100 dark:bg-slate-800 p-1"
          role="tablist"
          aria-label="Hygiene tool"
        >
          <button
            type="button"
            role="tab"
            aria-selected={tab === 'text'}
            onClick={() => setTab('text')}
            className={`min-h-[34px] rounded-md px-3.5 py-1 text-xs font-medium transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
              tab === 'text'
                ? 'bg-white dark:bg-slate-900 text-slate-900 dark:text-slate-50 shadow-sm'
                : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-100'
            }`}
          >
            Text & Prompt Sanitizer
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={tab === 'urls'}
            onClick={() => setTab('urls')}
            className={`min-h-[34px] rounded-md px-3.5 py-1 text-xs font-medium transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
              tab === 'urls'
                ? 'bg-white dark:bg-slate-900 text-slate-900 dark:text-slate-50 shadow-sm'
                : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-100'
            }`}
          >
            Batch URL Cleaner
          </button>
        </div>
      </div>

      {tab === 'text' ? (
        <div className="space-y-5">
          {/* Options & live metrics */}
          <div className="grid grid-cols-2 lg:grid-cols-4 rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 divide-y lg:divide-y-0 lg:divide-x divide-slate-200 dark:divide-slate-800">
            <div className="px-5 py-3.5">
              <p className="text-xs text-slate-500 dark:text-slate-400">Invisible Unicode</p>
              <p className="mt-1 text-xl font-semibold font-mono tabular-nums text-slate-900 dark:text-slate-50">
                {report.invisibleCharsRemoved}
              </p>
            </div>
            <div className="px-5 py-3.5">
              <p className="text-xs text-slate-500 dark:text-slate-400">Prompt injections</p>
              <p className="mt-1 text-xl font-semibold font-mono tabular-nums text-slate-900 dark:text-slate-50">
                {report.injectionsNeutralized}
              </p>
            </div>
            <div className="px-5 py-3.5">
              <p className="text-xs text-slate-500 dark:text-slate-400">Scripts & comments</p>
              <p className="mt-1 text-xl font-semibold font-mono tabular-nums text-slate-900 dark:text-slate-50">
                {report.scriptsRemoved + report.commentsRemoved}
              </p>
            </div>
            <div className="px-5 py-3.5">
              <p className="text-xs text-slate-500 dark:text-slate-400">Output words</p>
              <p className="mt-1 text-xl font-semibold font-mono tabular-nums text-slate-900 dark:text-slate-50">
                {report.wordCount}
              </p>
            </div>
          </div>

          <section className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-5 space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div className="flex flex-wrap items-center gap-x-5 gap-y-2 text-xs">
                <div className="flex items-center gap-2">
                  <span className="font-medium text-slate-500 dark:text-slate-400">Mode</span>
                  <select
                    aria-label="Sanitization mode"
                    value={mode}
                    onChange={(e) => onModeChange(e.target.value as SanitizeMode)}
                    className="min-h-[34px] rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-2.5 py-1 text-xs"
                  >
                    <option value="redact">Redact</option>
                    <option value="block">Block (quarantine)</option>
                  </select>
                </div>
                <label className="inline-flex items-center gap-1.5 text-slate-700 dark:text-slate-300 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={stripUnicode}
                    onChange={(e) => setStripUnicode(e.target.checked)}
                    className="h-4 w-4 rounded border-slate-300 accent-[var(--accent)]"
                  />
                  <span>Zero-width & bidi</span>
                </label>
                <label className="inline-flex items-center gap-1.5 text-slate-700 dark:text-slate-300 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={stripScripts}
                    onChange={(e) => setStripScripts(e.target.checked)}
                    className="h-4 w-4 rounded border-slate-300 accent-[var(--accent)]"
                  />
                  <span>Script tags</span>
                </label>
                <label className="inline-flex items-center gap-1.5 text-slate-700 dark:text-slate-300 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={stripHtmlComments}
                    onChange={(e) => setStripHtmlComments(e.target.checked)}
                    className="h-4 w-4 rounded border-slate-300 accent-[var(--accent)]"
                  />
                  <span>HTML comments</span>
                </label>
              </div>

              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={() => onInputTextChange(SAMPLE_UNTRUSTED_TEXT)}
                  className="min-h-[34px] rounded-lg border border-slate-200 dark:border-slate-700 px-3 py-1 text-xs font-medium text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800 transition-colors whitespace-nowrap cursor-pointer"
                >
                  Load sample
                </button>
                <button
                  type="button"
                  onClick={() => onInputTextChange('')}
                  className="inline-flex min-h-[34px] items-center gap-1 rounded-lg px-2.5 py-1 text-xs text-slate-500 hover:text-slate-900 dark:hover:text-slate-100 cursor-pointer"
                >
                  <RotateCcw className="h-3.5 w-3.5" />
                  Clear
                </button>
              </div>
            </div>

            <div className="grid grid-cols-1 lg:grid-cols-2 gap-4 items-stretch">
              <div className="flex flex-col space-y-1.5">
                <label
                  htmlFor="sanitizer-input"
                  className="text-xs font-medium text-slate-600 dark:text-slate-300"
                >
                  Untrusted input
                </label>
                <textarea
                  id="sanitizer-input"
                  value={inputText}
                  onChange={(e) => onInputTextChange(e.target.value)}
                  placeholder="Paste scraped webpage text, emails, or documents to scan for prompt injections and hidden Unicode traps..."
                  className="min-h-[280px] flex-1 w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 p-3.5 font-mono text-xs leading-relaxed text-slate-900 dark:text-slate-100 placeholder:text-slate-400 focus:border-[var(--accent)] focus:outline-none resize-y"
                />
              </div>

              <div className="flex flex-col space-y-1.5">
                <div className="flex items-center justify-between gap-2">
                  <span className="text-xs font-medium text-slate-600 dark:text-slate-300">
                    Sanitized output
                  </span>
                  <div className="flex items-center gap-1.5">
                    <button
                      type="button"
                      disabled={!report.cleaned}
                      onClick={() => void handleCopyCleanText()}
                      className="inline-flex items-center gap-1 text-xs font-medium text-[var(--accent)] hover:underline disabled:opacity-40 cursor-pointer"
                    >
                      <Copy className="h-3 w-3" />
                      Copy
                    </button>
                    <button
                      type="button"
                      disabled={!report.cleaned}
                      onClick={handleDownloadCleanText}
                      className="inline-flex items-center gap-1 text-xs font-medium text-[var(--accent)] hover:underline disabled:opacity-40 cursor-pointer"
                    >
                      <Download className="h-3 w-3" />
                      .clean.md
                    </button>
                  </div>
                </div>
                {report.blocked ? (
                  <div className="min-h-[280px] flex-1 rounded-lg border border-rose-300 dark:border-rose-900 bg-rose-50 dark:bg-rose-950/50 p-4 text-sm text-rose-800 dark:text-rose-200 flex items-center justify-center text-center">
                    <div className="space-y-1.5 max-w-sm">
                      <p className="font-semibold">Quarantined in block mode</p>
                      <p className="text-xs opacity-90">{report.blockReason}</p>
                    </div>
                  </div>
                ) : (
                  <textarea
                    readOnly
                    aria-label="Sanitized output"
                    value={report.cleaned}
                    placeholder="Cleaned text appears here live..."
                    className="min-h-[280px] flex-1 w-full rounded-lg border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-950/70 p-3.5 font-mono text-xs leading-relaxed text-slate-800 dark:text-slate-200 resize-y"
                  />
                )}
              </div>
            </div>
          </section>

          {/* Findings table */}
          {report.findings.length > 0 && (
            <section className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 overflow-hidden">
              <div className="border-b border-slate-200 dark:border-slate-800 px-5 py-3">
                <h3 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
                  Detected findings
                </h3>
              </div>
              <div className="overflow-x-auto">
                <table className="w-full text-sm border-collapse">
                  <thead>
                    <tr className="border-b border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-950/60 text-xs text-slate-500">
                      <th className="px-5 py-2.5 text-left font-medium">Pattern</th>
                      <th className="px-3 py-2.5 text-left font-medium">Category</th>
                      <th className="px-3 py-2.5 text-left font-medium">Samples</th>
                      <th className="px-5 py-2.5 text-right font-medium">Count</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-200 dark:divide-slate-800">
                    {report.findings.map((f, idx) => (
                      <tr key={idx}>
                        <td className="px-5 py-3 text-slate-900 dark:text-slate-100">{f.label}</td>
                        <td className="px-3 py-3 text-xs text-slate-500">{f.category}</td>
                        <td className="px-3 py-3 font-mono text-xs text-slate-600 dark:text-slate-400 max-w-sm truncate">
                          {f.samples.join(' · ')}
                        </td>
                        <td className="px-5 py-3 text-right font-mono text-xs tabular-nums text-slate-900 dark:text-slate-100">
                          {f.count}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </section>
          )}
        </div>
      ) : (
        <section className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-5 sm:p-6 space-y-5">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="space-y-1">
              <h2 className="text-base font-semibold text-slate-900 dark:text-slate-100">
                Batch anti-tracking URL cleaner
              </h2>
              <p className="text-sm text-slate-600 dark:text-slate-400">
                Strips <span className="font-mono text-xs">utm_*</span>,{' '}
                <span className="font-mono text-xs">fbclid</span>,{' '}
                <span className="font-mono text-xs">gclid</span>,{' '}
                <span className="font-mono text-xs">msclkid</span>,{' '}
                <span className="font-mono text-xs">mc_eid</span>, and 20+ other tracking parameters.
              </p>
            </div>
            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={() => setUrlInput(SAMPLE_DIRTY_URLS)}
                className="min-h-[34px] rounded-lg border border-slate-200 dark:border-slate-700 px-3 py-1 text-xs font-medium text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800 cursor-pointer"
              >
                Load sample URLs
              </button>
              <button
                type="button"
                disabled={cleanedUrls.length === 0}
                onClick={() => void handleCopyCleanUrls()}
                className="inline-flex min-h-[34px] items-center gap-1.5 rounded-lg bg-[var(--accent)] px-3.5 py-1 text-xs font-semibold text-[var(--accent-text)] hover:bg-[var(--accent-hover)] disabled:opacity-40 cursor-pointer"
              >
                <Copy className="h-3.5 w-3.5" />
                Copy clean URLs
              </button>
            </div>
          </div>

          <textarea
            value={urlInput}
            onChange={(e) => setUrlInput(e.target.value)}
            placeholder="Paste one URL per line..."
            aria-label="URLs to clean"
            rows={5}
            className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 p-3.5 font-mono text-xs leading-relaxed text-slate-900 dark:text-slate-100 placeholder:text-slate-400 focus:border-[var(--accent)] focus:outline-none"
          />

          {cleanedUrls.length > 0 && (
            <div className="space-y-2">
              <p className="text-xs text-slate-500 dark:text-slate-400 tabular-nums">
                Processed {cleanedUrls.length} URL{cleanedUrls.length === 1 ? '' : 's'} · Removed{' '}
                {totalRemovedParams} tracking parameter{totalRemovedParams === 1 ? '' : 's'}
              </p>
              <div className="overflow-x-auto rounded-lg border border-slate-200 dark:border-slate-800">
                <table className="w-full text-xs border-collapse">
                  <thead>
                    <tr className="border-b border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-950/60 text-slate-500">
                      <th className="px-4 py-2.5 text-left font-medium">Cleaned URL</th>
                      <th className="px-4 py-2.5 text-left font-medium">Removed parameters</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-200 dark:divide-slate-800">
                    {cleanedUrls.map((u, idx) => (
                      <tr key={idx}>
                        <td className="px-4 py-2.5 font-mono text-slate-900 dark:text-slate-100 break-all">
                          {u.valid ? u.cleaned : `Invalid: ${u.original}`}
                        </td>
                        <td className="px-4 py-2.5 font-mono text-slate-600 dark:text-slate-400">
                          {u.valid
                            ? u.removedParams.length > 0
                              ? u.removedParams.join(', ')
                              : 'Already clean'
                            : u.error}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
          )}
        </section>
      )}
    </div>
  );
}
