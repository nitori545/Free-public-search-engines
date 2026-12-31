import { useMemo, useState, type FormEvent } from 'react';
import {
  ChevronDown,
  ChevronUp,
  Copy,
  Download,
  ExternalLink,
  FileText,
  Search,
} from 'lucide-react';
import { DEFAULT_RRF_K, mergeResults } from '../shared/fusion.ts';
import {
  formatSearchDigestMarkdown,
  formatSearchNdjson,
  formatSearchTsv,
  safeFileSlug,
} from '../shared/markdown.ts';
import { PROVIDER_PRESETS } from '../shared/providers.ts';
import type {
  ExecMode,
  ProviderId,
  ProviderStatus,
  SanitizeMode,
  SearchRunPayload,
} from '../shared/types.ts';
import { extractDomain, safeHref } from '../shared/url.ts';
import { copyToClipboard, downloadTextFile } from '../lib/exporters.ts';
import type { ToastTone } from './Toast.tsx';

interface SearchViewProps {
  providers: ProviderStatus[];
  result: SearchRunPayload | null;
  onResultChange: (payload: SearchRunPayload | null) => void;
  onExtractUrl: (url: string) => void;
  onToast: (message: string, tone?: ToastTone) => void;
}

type ResultTab = 'ranked' | 'providers' | 'raw';

const SUGGESTED_QUERIES = [
  'WebAssembly component model overview',
  'Reciprocal rank fusion information retrieval',
  'HTTP Retry-After header specification',
];

function parseDomainCsv(raw: string): string[] {
  return raw
    .split(',')
    .map((s) => s.trim().toLowerCase().replace(/^https?:\/\//, '').replace(/\/.*$/, ''))
    .filter(Boolean);
}

export function SearchView({
  providers,
  result,
  onResultChange,
  onExtractUrl,
  onToast,
}: SearchViewProps) {
  const configuredProviders = useMemo(
    () => providers.filter((p) => p.configured),
    [providers]
  );

  const [query, setQuery] = useState(result?.query ?? '');
  const [mode, setMode] = useState<ExecMode>(result?.execMode ?? 'parallel');
  const [selectedProviders, setSelectedProviders] = useState<ProviderId[]>([
    'mwmbl',
    'duckduckgo',
    'wikipedia',
    'hn-algolia',
  ]);
  const [maxResults, setMaxResults] = useState(10);
  const [allowedInput, setAllowedInput] = useState('');
  const [blockedInput, setBlockedInput] = useState('');
  const [cleanUrls, setCleanUrls] = useState(true);
  const [sanitizeMode, setSanitizeMode] = useState<SanitizeMode>('redact');
  const [rrfK, setRrfK] = useState(DEFAULT_RRF_K);
  const [showOptions, setShowOptions] = useState(false);
  const [activeTab, setActiveTab] = useState<ResultTab>('ranked');
  const [filterText, setFilterText] = useState('');
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const effectiveSelection = useMemo(() => {
    const valid = selectedProviders.filter((id) =>
      configuredProviders.some((p) => p.id === id)
    );
    if (valid.length > 0) return valid;
    return configuredProviders.slice(0, 2).map((p) => p.id);
  }, [selectedProviders, configuredProviders]);

  const toggleProvider = (id: ProviderId) => {
    if (mode === 'single') {
      setSelectedProviders([id]);
      return;
    }
    setSelectedProviders((prev) => {
      if (prev.includes(id)) {
        return prev.length > 1 ? prev.filter((p) => p !== id) : prev;
      }
      return [...prev, id];
    });
  };

  // Client-side live RRF re-ranking when user adjusts rrfK after a run
  const liveMerged = useMemo(() => {
    if (!result) return [];
    return mergeResults(result.manifests, rrfK);
  }, [result, rrfK]);

  const filteredMerged = useMemo(() => {
    const needle = filterText.trim().toLowerCase();
    if (!needle) return liveMerged;
    return liveMerged.filter(
      (item) =>
        item.title.toLowerCase().includes(needle) ||
        item.url.toLowerCase().includes(needle) ||
        (item.snippet ?? '').toLowerCase().includes(needle) ||
        item.providers.some((p) => p.toLowerCase().includes(needle))
    );
  }, [liveMerged, filterText]);

  const runQuery = async (overrideQuery?: string) => {
    const trimmed = (overrideQuery ?? query).trim();
    if (!trimmed) {
      setError('Enter a search query to run.');
      return;
    }
    setError(null);
    setLoading(true);
    try {
      const allowedDomains = parseDomainCsv(allowedInput);
      const blockedDomains = parseDomainCsv(blockedInput);
      const res = await fetch('/api/search', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          query: trimmed,
          mode,
          providers: effectiveSelection,
          maxResults,
          allowedDomains: allowedDomains.length > 0 ? allowedDomains : undefined,
          blockedDomains:
            allowedDomains.length === 0 && blockedDomains.length > 0
              ? blockedDomains
              : undefined,
          cleanUrls,
          sanitizeMode,
          rrfK,
        }),
      });
      const data = await res.json();
      if (!res.ok) {
        throw new Error(data.error || `Search failed (HTTP ${res.status})`);
      }
      onResultChange(data as SearchRunPayload);
      setActiveTab('ranked');
      setFilterText('');
      if ((data as SearchRunPayload).merged.length === 0) {
        onToast('No results returned — try another provider or query.', 'warning');
      }
    } catch (err) {
      const message = err instanceof Error ? err.message : 'Unable to complete search.';
      setError(message);
      onToast(message, 'error');
    } finally {
      setLoading(false);
    }
  };

  const handleSubmit = (e: FormEvent) => {
    e.preventDefault();
    void runQuery();
  };

  const exportDigest = async (format: 'md' | 'json' | 'tsv' | 'ndjson', copy = false) => {
    if (!result) return;
    const updatedPayload: SearchRunPayload = { ...result, merged: liveMerged, rrfK };
    const slug = safeFileSlug(result.query, 'search-results');
    const content =
      format === 'md'
        ? formatSearchDigestMarkdown(updatedPayload)
        : format === 'tsv'
          ? formatSearchTsv(updatedPayload)
          : format === 'ndjson'
            ? formatSearchNdjson(updatedPayload)
            : JSON.stringify(updatedPayload, null, 2);
    const mime =
      format === 'json'
        ? 'application/json;charset=utf-8'
        : format === 'md'
          ? 'text/markdown;charset=utf-8'
          : 'text/plain;charset=utf-8';

    if (copy) {
      const ok = await copyToClipboard(content);
      onToast(
        ok ? `Copied ${format.toUpperCase()} digest to clipboard` : 'Could not copy to clipboard',
        ok ? 'success' : 'error'
      );
    } else {
      downloadTextFile(`${slug}.${format}`, content, mime);
      onToast(`Downloaded ${slug}.${format}`, 'success');
    }
  };

  return (
    <div className="space-y-6">
      {/* Search Controls Card */}
      <section className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-5 sm:p-6 space-y-5">
        <div className="space-y-1">
          <h2 className="text-lg font-semibold tracking-tight text-slate-900 dark:text-slate-50">
            Search across providers with rank fusion
          </h2>
          <p className="text-sm text-slate-600 dark:text-slate-400 max-w-[68ch]">
            Query one provider, run a sequential fallback chain, or fan out in parallel and merge results using Reciprocal Rank Fusion. Every result is cleaned of tracking parameters and sanitized before display.
          </p>
        </div>

        <form onSubmit={handleSubmit} className="flex flex-col sm:flex-row gap-3">
          <div className="relative flex-1 min-w-0">
            <Search
              className="pointer-events-none absolute left-3.5 top-1/2 -translate-y-1/2 h-4 w-4 text-slate-400"
              aria-hidden="true"
            />
            <input
              type="text"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="Enter a search query..."
              aria-label="Search query"
              className="w-full min-h-[42px] rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 pl-10 pr-4 py-2 text-sm text-slate-900 dark:text-slate-100 placeholder:text-slate-400 focus:border-[var(--accent)] focus:outline-none"
            />
          </div>
          <button
            type="submit"
            disabled={loading}
            className="min-h-[42px] rounded-lg bg-[var(--accent)] px-6 py-2 text-sm font-semibold text-[var(--accent-text)] hover:bg-[var(--accent-hover)] disabled:opacity-60 disabled:cursor-not-allowed transition-colors whitespace-nowrap shrink-0 cursor-pointer"
          >
            {loading ? 'Searching...' : 'Search'}
          </button>
        </form>

        {/* Mode selector + presets + active provider buttons */}
        <div className="space-y-4 pt-3 border-t border-slate-200 dark:border-slate-800">
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
            <div className="flex flex-wrap items-center gap-3">
              <span className="text-xs font-medium text-slate-500 dark:text-slate-400">Mode</span>
              <div
                className="inline-flex items-center gap-1 rounded-lg bg-slate-100 dark:bg-slate-800 p-1"
                role="group"
                aria-label="Execution mode"
              >
                {(
                  [
                    { id: 'parallel', label: 'Parallel' },
                    { id: 'fallback', label: 'Fallback' },
                    { id: 'single', label: 'Single' },
                  ] as const
                ).map((opt) => (
                  <button
                    key={opt.id}
                    type="button"
                    onClick={() => {
                      setMode(opt.id);
                      if (opt.id === 'single' && effectiveSelection.length > 1) {
                        setSelectedProviders([effectiveSelection[0]]);
                      }
                    }}
                    className={`min-h-[32px] rounded-md px-3 py-1 text-xs font-medium transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                      mode === opt.id
                        ? 'bg-white dark:bg-slate-900 text-slate-900 dark:text-slate-50 shadow-sm'
                        : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-100'
                    }`}
                  >
                    {opt.label}
                  </button>
                ))}
              </div>
            </div>

            {mode !== 'single' && (
              <div className="flex flex-wrap items-center gap-1.5">
                <span className="text-xs font-medium text-slate-500 dark:text-slate-400 mr-1">
                  Presets
                </span>
                {PROVIDER_PRESETS.map((preset) => (
                  <button
                    key={preset.id}
                    type="button"
                    onClick={() =>
                      setSelectedProviders(
                        preset.providers.filter((id) =>
                          configuredProviders.some((p) => p.id === id)
                        )
                      )
                    }
                    className="min-h-[30px] rounded-md px-2.5 py-1 text-xs font-medium text-slate-600 dark:text-slate-400 hover:bg-slate-100 dark:hover:bg-slate-800 hover:text-slate-900 dark:hover:text-slate-100 transition-colors whitespace-nowrap shrink-0 cursor-pointer"
                  >
                    {preset.label}
                  </button>
                ))}
                <button
                  type="button"
                  onClick={() =>
                    setSelectedProviders(
                      configuredProviders
                        .filter((p) => !p.authRequired)
                        .map((p) => p.id)
                    )
                  }
                  className="min-h-[30px] rounded-md px-2.5 py-1 text-xs font-medium text-[var(--accent)] hover:bg-[var(--accent-subtle)] transition-colors whitespace-nowrap shrink-0 cursor-pointer"
                >
                  All free ({configuredProviders.filter((p) => !p.authRequired).length})
                </button>
              </div>
            )}
          </div>

          <div className="flex flex-wrap items-center gap-1.5">
            {configuredProviders.map((p) => {
              const active = effectiveSelection.includes(p.id);
              return (
                <button
                  key={p.id}
                  type="button"
                  onClick={() => toggleProvider(p.id)}
                  className={`min-h-[32px] rounded-md border px-2.5 py-1 text-xs font-medium transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                    active
                      ? 'border-[var(--accent)] bg-[var(--accent-subtle)] text-[var(--accent)]'
                      : 'border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-100'
                  }`}
                >
                  {p.label}
                </button>
              );
            })}
          </div>
        </div>

        {/* Collapsible advanced options */}
        <div>
          <button
            type="button"
            onClick={() => setShowOptions((prev) => !prev)}
            className="inline-flex items-center gap-1.5 text-xs font-medium text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-100 transition-colors cursor-pointer"
          >
            {showOptions ? <ChevronUp className="h-3.5 w-3.5" /> : <ChevronDown className="h-3.5 w-3.5" />}
            <span>{showOptions ? 'Hide search options' : 'Domain filters, RRF tuning & hygiene options'}</span>
          </button>

          {showOptions && (
            <div className="mt-4 grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4 pt-4 border-t border-slate-200 dark:border-slate-800">
              <div className="space-y-1.5">
                <label
                  htmlFor="search-max-results"
                  className="block text-xs font-medium text-slate-600 dark:text-slate-300"
                >
                  Max results per provider
                </label>
                <input
                  id="search-max-results"
                  type="number"
                  min={1}
                  max={30}
                  value={maxResults}
                  onChange={(e) => setMaxResults(Math.max(1, Math.min(30, Number(e.target.value) || 10)))}
                  className="w-full min-h-[38px] rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-1.5 text-sm font-mono tabular-nums"
                />
              </div>

              <div className="space-y-1.5">
                <label
                  htmlFor="search-rrf-k"
                  className="block text-xs font-medium text-slate-600 dark:text-slate-300"
                >
                  RRF smoothing constant (k)
                </label>
                <input
                  id="search-rrf-k"
                  type="number"
                  min={1}
                  max={200}
                  value={rrfK}
                  onChange={(e) => setRrfK(Math.max(1, Math.min(200, Number(e.target.value) || DEFAULT_RRF_K)))}
                  className="w-full min-h-[38px] rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-1.5 text-sm font-mono tabular-nums"
                />
              </div>

              <div className="space-y-1.5">
                <label
                  htmlFor="search-sanitize-mode"
                  className="block text-xs font-medium text-slate-600 dark:text-slate-300"
                >
                  Snippet sanitization
                </label>
                <select
                  id="search-sanitize-mode"
                  value={sanitizeMode}
                  onChange={(e) => setSanitizeMode(e.target.value as SanitizeMode)}
                  className="w-full min-h-[38px] rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-1.5 text-sm"
                >
                  <option value="redact">Redact threats</option>
                  <option value="block">Block threatened snippets</option>
                  <option value="off">Off</option>
                </select>
              </div>

              <div className="flex items-end pb-1.5">
                <label className="inline-flex items-center gap-2 text-sm text-slate-700 dark:text-slate-300 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={cleanUrls}
                    onChange={(e) => setCleanUrls(e.target.checked)}
                    className="h-4 w-4 rounded border-slate-300 accent-[var(--accent)]"
                  />
                  <span>Strip tracking parameters</span>
                </label>
              </div>

              <div className="space-y-1.5 sm:col-span-1 lg:col-span-2">
                <label
                  htmlFor="search-allow-domains"
                  className="block text-xs font-medium text-slate-600 dark:text-slate-300"
                >
                  Include domains (comma-separated, overrides exclude)
                </label>
                <input
                  id="search-allow-domains"
                  type="text"
                  value={allowedInput}
                  onChange={(e) => setAllowedInput(e.target.value)}
                  placeholder="wikipedia.org, docs.python.org"
                  className="w-full min-h-[38px] rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-1.5 text-sm font-mono"
                />
              </div>

              <div className="space-y-1.5 sm:col-span-1 lg:col-span-2">
                <label
                  htmlFor="search-block-domains"
                  className="block text-xs font-medium text-slate-600 dark:text-slate-300"
                >
                  Exclude domains (comma-separated)
                </label>
                <input
                  id="search-block-domains"
                  type="text"
                  value={blockedInput}
                  onChange={(e) => setBlockedInput(e.target.value)}
                  placeholder="pinterest.com, example-spam.com"
                  className="w-full min-h-[38px] rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-1.5 text-sm font-mono"
                />
              </div>
            </div>
          )}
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
        <section
          aria-busy="true"
          className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 divide-y divide-slate-200 dark:divide-slate-800"
        >
          {Array.from({ length: 5 }).map((_, i) => (
            <div key={i} className="p-5 space-y-2.5 animate-pulse">
              <div className="h-4 w-2/5 rounded bg-slate-200 dark:bg-slate-800" />
              <div className="h-3 w-3/5 rounded bg-slate-100 dark:bg-slate-800/70" />
              <div className="h-3 w-4/5 rounded bg-slate-100 dark:bg-slate-800/70" />
            </div>
          ))}
        </section>
      )}

      {/* Empty state */}
      {!loading && !result && (
        <section className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-8 sm:p-10 text-center space-y-4">
          <div className="space-y-1.5">
            <h3 className="text-base font-semibold text-slate-900 dark:text-slate-100">
              Ready to search
            </h3>
            <p className="text-sm text-slate-600 dark:text-slate-400 max-w-md mx-auto">
              14 free providers work with zero API keys — covering web links, Wikipedia, Wikidata, Hacker News, Stack Overflow, MDN, GitHub, OpenAlex, arXiv, Crossref, Internet Archive, Open Library, and npm.
            </p>
          </div>
          <div className="flex flex-wrap items-center justify-center gap-2 pt-1">
            {SUGGESTED_QUERIES.map((sq) => (
              <button
                key={sq}
                type="button"
                onClick={() => {
                  setQuery(sq);
                  void runQuery(sq);
                }}
                className="min-h-[36px] rounded-lg border border-slate-200 dark:border-slate-700 px-3.5 py-1.5 text-xs font-medium text-slate-700 dark:text-slate-300 hover:border-[var(--accent)] hover:text-[var(--accent)] transition-colors cursor-pointer"
              >
                {sq}
              </button>
            ))}
          </div>
        </section>
      )}

      {/* Results View */}
      {!loading && result && (
        <section className="space-y-4">
          {/* Summary metrics strip (unboxed hairline dividers) */}
          <div className="grid grid-cols-2 lg:grid-cols-4 rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 divide-y lg:divide-y-0 lg:divide-x divide-slate-200 dark:divide-slate-800">
            <div className="px-5 py-3.5">
              <p className="text-xs text-slate-500 dark:text-slate-400">Merged results</p>
              <p className="mt-1 text-xl font-semibold font-mono tabular-nums text-slate-900 dark:text-slate-50">
                {liveMerged.length}
              </p>
            </div>
            <div className="px-5 py-3.5">
              <p className="text-xs text-slate-500 dark:text-slate-400">Providers succeeded</p>
              <p className="mt-1 text-xl font-semibold font-mono tabular-nums text-slate-900 dark:text-slate-50">
                {result.manifests.length}
                <span className="ml-1.5 text-xs font-normal text-slate-500 dark:text-slate-400">
                  {result.execMode}
                </span>
              </p>
            </div>
            <div className="px-5 py-3.5">
              <p className="text-xs text-slate-500 dark:text-slate-400">Trackers stripped</p>
              <p className="mt-1 text-xl font-semibold font-mono tabular-nums text-slate-900 dark:text-slate-50">
                {result.security.trackersStripped}
              </p>
            </div>
            <div className="px-5 py-3.5">
              <p className="text-xs text-slate-500 dark:text-slate-400">Sanitized threats</p>
              <p className="mt-1 text-xl font-semibold font-mono tabular-nums text-slate-900 dark:text-slate-50">
                {result.security.injectionsNeutralized + result.security.invisibleCharsRemoved}
              </p>
            </div>
          </div>

          {/* Model synthesized answers if present */}
          {result.answers.length > 0 && (
            <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-5 space-y-2">
              <h3 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
                Synthesized answer
              </h3>
              {result.answers.map((ans, idx) => (
                <p key={idx} className="text-sm leading-relaxed text-slate-700 dark:text-slate-300 max-w-[76ch]">
                  {ans}
                </p>
              ))}
            </div>
          )}

          {/* Toolbar: view tabs, filter, export */}
          <div className="flex flex-col md:flex-row md:items-center justify-between gap-3">
            <div className="flex flex-wrap items-center gap-3">
              <div
                className="inline-flex items-center gap-1 rounded-lg bg-slate-100 dark:bg-slate-800 p-1"
                role="tablist"
                aria-label="Result view"
              >
                {(
                  [
                    { id: 'ranked', label: 'Ranked (RRF)' },
                    { id: 'providers', label: 'By provider' },
                    { id: 'raw', label: 'Raw JSON' },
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

              {activeTab === 'ranked' && liveMerged.length > 0 && (
                <input
                  type="text"
                  value={filterText}
                  onChange={(e) => setFilterText(e.target.value)}
                  placeholder="Filter results..."
                  aria-label="Filter results"
                  className="min-h-[36px] w-48 sm:w-56 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-1 text-xs text-slate-900 dark:text-slate-100 placeholder:text-slate-400 focus:border-[var(--accent)] focus:outline-none"
                />
              )}
            </div>

            <div className="flex flex-wrap items-center gap-1.5">
              <button
                type="button"
                onClick={() => void exportDigest('md', true)}
                className="inline-flex min-h-[34px] items-center gap-1.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 px-3 py-1 text-xs font-medium text-slate-700 dark:text-slate-300 hover:bg-slate-50 dark:hover:bg-slate-800 transition-colors whitespace-nowrap shrink-0 cursor-pointer"
              >
                <Copy className="h-3.5 w-3.5" />
                Copy MD
              </button>
              <button
                type="button"
                onClick={() => void exportDigest('md')}
                className="inline-flex min-h-[34px] items-center gap-1.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 px-3 py-1 text-xs font-medium text-slate-700 dark:text-slate-300 hover:bg-slate-50 dark:hover:bg-slate-800 transition-colors whitespace-nowrap shrink-0 cursor-pointer"
              >
                <Download className="h-3.5 w-3.5" />
                .md
              </button>
              <button
                type="button"
                onClick={() => void exportDigest('json')}
                className="inline-flex min-h-[34px] items-center gap-1.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 px-3 py-1 text-xs font-medium text-slate-700 dark:text-slate-300 hover:bg-slate-50 dark:hover:bg-slate-800 transition-colors whitespace-nowrap shrink-0 cursor-pointer"
              >
                .json
              </button>
              <button
                type="button"
                onClick={() => void exportDigest('tsv')}
                className="inline-flex min-h-[34px] items-center gap-1.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 px-3 py-1 text-xs font-medium text-slate-700 dark:text-slate-300 hover:bg-slate-50 dark:hover:bg-slate-800 transition-colors whitespace-nowrap shrink-0 cursor-pointer"
              >
                .tsv
              </button>
              <button
                type="button"
                onClick={() => void exportDigest('ndjson')}
                className="inline-flex min-h-[34px] items-center gap-1.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 px-3 py-1 text-xs font-medium text-slate-700 dark:text-slate-300 hover:bg-slate-50 dark:hover:bg-slate-800 transition-colors whitespace-nowrap shrink-0 cursor-pointer"
              >
                .ndjson
              </button>
            </div>
          </div>

          {/* Ranked tab */}
          {activeTab === 'ranked' && (
            <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 divide-y divide-slate-200 dark:divide-slate-800">
              {filteredMerged.length === 0 ? (
                <div className="p-8 text-center text-sm text-slate-500 dark:text-slate-400">
                  {liveMerged.length === 0
                    ? 'No results were returned by the selected providers.'
                    : 'No results match your filter text.'}
                </div>
              ) : (
                filteredMerged.map((item, idx) => (
                  <article key={item.url} className="p-5 hover:bg-slate-50/70 dark:hover:bg-slate-800/30 transition-colors">
                    <div className="flex flex-col sm:flex-row sm:items-start justify-between gap-3">
                      <div className="min-w-0 flex-1 space-y-1.5">
                        <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-xs text-slate-500 dark:text-slate-400">
                          <span className="font-mono tabular-nums">#{idx + 1}</span>
                          <span aria-hidden="true">·</span>
                          <span>{extractDomain(item.url)}</span>
                          <span aria-hidden="true">·</span>
                          <span>{item.providers.join(', ')}</span>
                          <span aria-hidden="true">·</span>
                          <span className="font-mono tabular-nums">
                            RRF {item.rrfScore.toFixed(4)}
                          </span>
                          {item.publishedAt && (
                            <>
                              <span aria-hidden="true">·</span>
                              <span>{item.publishedAt}</span>
                            </>
                          )}
                          {(item.strippedTrackers ?? 0) > 0 && (
                            <>
                              <span aria-hidden="true">·</span>
                              <span className="tabular-nums">
                                {item.strippedTrackers} tracker{item.strippedTrackers === 1 ? '' : 's'} removed
                              </span>
                            </>
                          )}
                        </div>
                        <h3 className="text-[15px] font-semibold leading-snug text-slate-900 dark:text-slate-50">
                          <a
                            href={safeHref(item.url)}
                            target="_blank"
                            rel="noopener noreferrer"
                            className="hover:text-[var(--accent)] transition-colors"
                          >
                            {item.title}
                          </a>
                        </h3>
                        {item.snippet && (
                          <p className="text-sm leading-relaxed text-slate-600 dark:text-slate-300 max-w-[78ch]">
                            {item.snippet}
                          </p>
                        )}
                        <p className="text-xs font-mono text-slate-400 dark:text-slate-500 truncate">
                          {item.url}
                        </p>
                      </div>

                      <div className="flex sm:flex-col items-center sm:items-end gap-2 shrink-0">
                        <button
                          type="button"
                          onClick={() => onExtractUrl(item.url)}
                          className="inline-flex min-h-[34px] items-center gap-1.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 px-3 py-1 text-xs font-medium text-slate-700 dark:text-slate-200 hover:border-[var(--accent)] hover:text-[var(--accent)] transition-colors whitespace-nowrap cursor-pointer"
                        >
                          <FileText className="h-3.5 w-3.5" />
                          Extract MD
                        </button>
                        <a
                          href={safeHref(item.url)}
                          target="_blank"
                          rel="noopener noreferrer"
                          className="inline-flex min-h-[34px] items-center gap-1 px-2 text-xs text-slate-500 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-100 whitespace-nowrap"
                        >
                          Open
                          <ExternalLink className="h-3 w-3" />
                        </a>
                      </div>
                    </div>
                  </article>
                ))
              )}
            </div>
          )}

          {/* By provider tab */}
          {activeTab === 'providers' && (
            <div className="space-y-4">
              {result.manifests.map((m) => (
                <div
                  key={m.provider}
                  className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 overflow-hidden"
                >
                  <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-950/60 px-5 py-3">
                    <div className="flex items-center gap-2 text-sm">
                      <span className="font-semibold text-slate-900 dark:text-slate-100">
                        {m.provider}
                      </span>
                      <span className="text-slate-400" aria-hidden="true">
                        ·
                      </span>
                      <span className="text-xs text-slate-600 dark:text-slate-400 tabular-nums">
                        {m.results.length} results
                      </span>
                      <span className="text-slate-400" aria-hidden="true">
                        ·
                      </span>
                      <span className="text-xs font-mono tabular-nums text-slate-600 dark:text-slate-400">
                        {m.durationMs}ms
                      </span>
                    </div>
                    <span className="text-xs font-mono text-slate-400 truncate max-w-full">
                      {m.method} {m.endpoint}
                    </span>
                  </div>
                  <div className="overflow-x-auto">
                    <table className="w-full text-sm border-collapse">
                      <thead>
                        <tr className="border-b border-slate-200 dark:border-slate-800 text-xs text-slate-500 dark:text-slate-400">
                          <th className="px-5 py-2.5 text-left font-medium w-12">Rank</th>
                          <th className="px-3 py-2.5 text-left font-medium">Title & URL</th>
                          <th className="px-5 py-2.5 text-right font-medium w-28">Action</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-slate-200 dark:divide-slate-800">
                        {m.results.map((r, i) => (
                          <tr key={`${m.provider}-${r.url}-${i}`}>
                            <td className="px-5 py-3 font-mono text-xs tabular-nums text-slate-500">
                              {i + 1}
                            </td>
                            <td className="px-3 py-3 min-w-0">
                              <a
                                href={safeHref(r.url)}
                                target="_blank"
                                rel="noopener noreferrer"
                                className="font-medium text-slate-900 dark:text-slate-100 hover:text-[var(--accent)]"
                              >
                                {r.title}
                              </a>
                              <p className="text-xs font-mono text-slate-400 truncate max-w-xl">
                                {r.url}
                              </p>
                            </td>
                            <td className="px-5 py-3 text-right">
                              <button
                                type="button"
                                onClick={() => onExtractUrl(r.url)}
                                className="text-xs font-medium text-[var(--accent)] hover:underline whitespace-nowrap cursor-pointer"
                              >
                                Extract MD
                              </button>
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                </div>
              ))}
            </div>
          )}

          {/* Raw JSON tab */}
          {activeTab === 'raw' && (
            <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-slate-950 p-5 overflow-x-auto">
              <pre className="font-mono text-xs leading-relaxed text-slate-200">
                {JSON.stringify({ ...result, merged: liveMerged, rrfK }, null, 2)}
              </pre>
            </div>
          )}

          {/* Provider notices / fallthroughs */}
          {result.errors.length > 0 && (
            <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-4 space-y-1.5">
              <h3 className="text-xs font-semibold text-slate-700 dark:text-slate-300">
                Provider notices
              </h3>
              <ul className="space-y-1 text-xs text-slate-600 dark:text-slate-400">
                {result.errors.map((err, idx) => (
                  <li key={idx}>
                    <span className="font-mono font-medium text-slate-800 dark:text-slate-200">
                      {err.provider}
                    </span>
                    <span className="mx-1.5" aria-hidden="true">
                      ·
                    </span>
                    <span>{err.error}</span>
                  </li>
                ))}
              </ul>
            </div>
          )}
        </section>
      )}
    </div>
  );
}
