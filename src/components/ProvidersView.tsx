import { useMemo, useState } from 'react';
import { Copy, Download, ExternalLink, RefreshCw } from 'lucide-react';
import { DEFAULT_FALLBACK_CHAIN } from '../shared/providers.ts';
import type { ProviderId, ProviderStatus } from '../shared/types.ts';
import { safeHref } from '../shared/url.ts';
import { copyToClipboard, downloadTextFile } from '../lib/exporters.ts';
import type { ToastTone } from './Toast.tsx';

interface ProvidersViewProps {
  providers: ProviderStatus[];
  loading: boolean;
  onRefresh: () => void;
  onToast: (message: string, tone?: ToastTone) => void;
}

type FilterKind = 'all' | 'configured' | 'zero-config' | 'rest' | 'llm';

export function ProvidersView({ providers, loading, onRefresh, onToast }: ProvidersViewProps) {
  const [filter, setFilter] = useState<FilterKind>('all');
  const [defaultProvider, setDefaultProvider] = useState<ProviderId>('duckduckgo');
  const [fallbackOrder, setFallbackOrder] = useState<ProviderId[]>([...DEFAULT_FALLBACK_CHAIN]);
  const [maxResults, setMaxResults] = useState(10);
  const [allowedDomains, setAllowedDomains] = useState('');
  const [blockedDomains, setBlockedDomains] = useState('');

  const visible = useMemo(() => {
    if (filter === 'all') return providers;
    if (filter === 'configured') return providers.filter((p) => p.configured);
    return providers.filter((p) => p.kind === filter);
  }, [providers, filter]);

  const toggleFallbackProvider = (id: ProviderId) => {
    setFallbackOrder((prev) =>
      prev.includes(id) ? prev.filter((p) => p !== id) : [...prev, id]
    );
  };

  const generatedConfig = useMemo(() => {
    const parseList = (raw: string) =>
      raw
        .split(',')
        .map((s) => s.trim())
        .filter(Boolean);

    const providerBlocks: Record<string, Record<string, unknown>> = {};
    for (const id of fallbackOrder) {
      const meta = providers.find((p) => p.id === id);
      if (meta && meta.authRequired) {
        providerBlocks[id] = {
          apiKey: `REPLACE_WITH_${meta.envKeys[0] ?? 'API_KEY'}`,
          ...(meta.extraEnvKeys ? { searchEngineId: 'REPLACE_WITH_CSE_ID' } : {}),
          ...(meta.defaultModel ? { model: meta.defaultModel } : {}),
          baseUrl: null,
        };
      }
    }

    return JSON.stringify(
      {
        default: defaultProvider,
        fallback: fallbackOrder.filter((id) => id !== defaultProvider),
        maxResults,
        providers: providerBlocks,
        allowedDomains: parseList(allowedDomains),
        blockedDomains: parseList(blockedDomains),
      },
      null,
      2
    );
  }, [defaultProvider, fallbackOrder, maxResults, allowedDomains, blockedDomains, providers]);

  const handleCopyConfig = async () => {
    const ok = await copyToClipboard(generatedConfig);
    onToast(ok ? 'Copied config.json to clipboard' : 'Could not copy to clipboard', ok ? 'success' : 'error');
  };

  const handleDownloadConfig = () => {
    downloadTextFile('config.json', generatedConfig, 'application/json;charset=utf-8');
    onToast('Downloaded config.json', 'success');
  };

  return (
    <div className="space-y-6">
      {/* Header & filter bar */}
      <section className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 overflow-hidden">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4 border-b border-slate-200 dark:border-slate-800 p-5 sm:p-6">
          <div className="space-y-1">
            <h2 className="text-lg font-semibold tracking-tight text-slate-900 dark:text-slate-50">
              Search provider directory
            </h2>
            <p className="text-sm text-slate-600 dark:text-slate-400">
              API keys are read strictly from server environment variables and never exposed to the browser.
            </p>
          </div>
          <button
            type="button"
            onClick={onRefresh}
            disabled={loading}
            className="inline-flex min-h-[38px] items-center gap-2 self-start rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 px-3.5 py-1.5 text-xs font-medium text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800 disabled:opacity-50 transition-colors whitespace-nowrap shrink-0 cursor-pointer"
          >
            <RefreshCw className={`h-3.5 w-3.5 ${loading ? 'animate-spin' : ''}`} />
            Refresh status
          </button>
        </div>

        <div className="px-5 sm:px-6 py-3 border-b border-slate-200 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-950/40 flex flex-wrap items-center gap-2">
          <div
            className="inline-flex flex-wrap items-center gap-1 rounded-lg bg-slate-200/70 dark:bg-slate-800 p-1"
            role="group"
            aria-label="Filter providers"
          >
            {(
              [
                { id: 'all', label: `All (${providers.length})` },
                { id: 'configured', label: `Ready (${providers.filter((p) => p.configured).length})` },
                { id: 'zero-config', label: 'No key' },
                { id: 'rest', label: 'REST' },
                { id: 'llm', label: 'Model-backed' },
              ] as const
            ).map((opt) => (
              <button
                key={opt.id}
                type="button"
                onClick={() => setFilter(opt.id)}
                className={`min-h-[30px] rounded-md px-3 py-1 text-xs font-medium transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                  filter === opt.id
                    ? 'bg-white dark:bg-slate-900 text-slate-900 dark:text-slate-50 shadow-sm'
                    : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-100'
                }`}
              >
                {opt.label}
              </button>
            ))}
          </div>
        </div>

        <div className="overflow-x-auto">
          <table className="w-full text-sm border-collapse">
            <thead>
              <tr className="border-b border-slate-200 dark:border-slate-800 text-xs text-slate-500 dark:text-slate-400">
                <th className="px-5 py-3 text-left font-medium">Provider</th>
                <th className="px-3 py-3 text-left font-medium">Status</th>
                <th className="px-3 py-3 text-left font-medium">Env variable</th>
                <th className="px-3 py-3 text-left font-medium">Domain filter</th>
                <th className="px-3 py-3 text-right font-medium">Cap</th>
                <th className="px-5 py-3 text-right font-medium">Docs</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-200 dark:divide-slate-800">
              {visible.map((p) => (
                <tr key={p.id} className="hover:bg-slate-50/60 dark:hover:bg-slate-800/30 transition-colors">
                  <td className="px-5 py-3.5 min-w-[220px]">
                    <div className="font-medium text-slate-900 dark:text-slate-100">
                      {p.label}
                      <span className="ml-2 font-mono text-[11px] font-normal text-slate-400">
                        {p.id}
                      </span>
                    </div>
                    <p className="mt-0.5 text-xs text-slate-500 dark:text-slate-400 max-w-sm">
                      {p.summary}
                    </p>
                  </td>
                  <td className="px-3 py-3.5 text-xs whitespace-nowrap">
                    <span
                      className={
                        p.configured
                          ? 'font-medium text-emerald-700 dark:text-emerald-400'
                          : 'text-slate-500 dark:text-slate-400'
                      }
                    >
                      {p.configured ? 'Ready' : 'Key needed'}
                    </span>
                    {p.baseUrlOverridden && (
                      <span className="block text-[11px] text-slate-400">Custom baseUrl</span>
                    )}
                  </td>
                  <td className="px-3 py-3.5 font-mono text-xs text-slate-600 dark:text-slate-400 whitespace-nowrap">
                    {p.envKeys.length > 0 ? p.envKeys[0] : 'None required'}
                    {p.extraEnvKeys && p.extraEnvKeys[0] && (
                      <span className="block text-[11px] text-slate-400">+ {p.extraEnvKeys[0]}</span>
                    )}
                  </td>
                  <td className="px-3 py-3.5 text-xs text-slate-600 dark:text-slate-400 whitespace-nowrap">
                    {p.domainFilterMode === 'native'
                      ? p.domainFilterLimit
                        ? `Native (max ${p.domainFilterLimit})`
                        : 'Native'
                      : p.domainFilterMode === 'single-allow-only'
                        ? 'Single domain'
                        : 'site: operator'}
                  </td>
                  <td className="px-3 py-3.5 text-right font-mono text-xs tabular-nums text-slate-600 dark:text-slate-400">
                    {p.maxResultsCap}
                  </td>
                  <td className="px-5 py-3.5 text-right whitespace-nowrap">
                    <a
                      href={safeHref(p.docsUrl)}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="inline-flex items-center gap-1 text-xs font-medium text-[var(--accent)] hover:underline"
                    >
                      Open
                      <ExternalLink className="h-3 w-3" />
                    </a>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </section>

      {/* CLI config.json builder */}
      <section className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-5 sm:p-6 space-y-5">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div className="space-y-1">
            <h2 className="text-base font-semibold text-slate-900 dark:text-slate-100">
              CLI config.json generator
            </h2>
            <p className="text-sm text-slate-600 dark:text-slate-400">
              Export a clean configuration file for <span className="font-mono text-xs">~/.config/web-search/config.json</span>. Placeholder keys keep exports safe to share.
            </p>
          </div>
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={() => void handleCopyConfig()}
              className="inline-flex min-h-[34px] items-center gap-1.5 rounded-lg border border-slate-200 dark:border-slate-700 px-3 py-1 text-xs font-medium text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800 cursor-pointer"
            >
              <Copy className="h-3.5 w-3.5" />
              Copy
            </button>
            <button
              type="button"
              onClick={handleDownloadConfig}
              className="inline-flex min-h-[34px] items-center gap-1.5 rounded-lg bg-[var(--accent)] px-3.5 py-1 text-xs font-semibold text-[var(--accent-text)] hover:bg-[var(--accent-hover)] cursor-pointer"
            >
              <Download className="h-3.5 w-3.5" />
              Download config.json
            </button>
          </div>
        </div>

        <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
          <div className="space-y-4">
            <div className="grid grid-cols-2 gap-4">
              <div className="space-y-1.5">
                <label
                  htmlFor="cfg-default-provider"
                  className="block text-xs font-medium text-slate-600 dark:text-slate-300"
                >
                  Default provider
                </label>
                <select
                  id="cfg-default-provider"
                  value={defaultProvider}
                  onChange={(e) => setDefaultProvider(e.target.value as ProviderId)}
                  className="w-full min-h-[38px] rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-1.5 text-sm"
                >
                  {providers.map((p) => (
                    <option key={p.id} value={p.id}>
                      {p.label}
                    </option>
                  ))}
                </select>
              </div>
              <div className="space-y-1.5">
                <label
                  htmlFor="cfg-max-results"
                  className="block text-xs font-medium text-slate-600 dark:text-slate-300"
                >
                  Default max results
                </label>
                <input
                  id="cfg-max-results"
                  type="number"
                  min={1}
                  max={50}
                  value={maxResults}
                  onChange={(e) => setMaxResults(Math.max(1, Math.min(50, Number(e.target.value) || 10)))}
                  className="w-full min-h-[38px] rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-1.5 text-sm font-mono tabular-nums"
                />
              </div>
            </div>

            <div className="space-y-1.5">
              <span className="block text-xs font-medium text-slate-600 dark:text-slate-300">
                Include in fallback chain
              </span>
              <div className="flex flex-wrap gap-1.5">
                {providers.map((p) => {
                  const active = fallbackOrder.includes(p.id);
                  return (
                    <button
                      key={p.id}
                      type="button"
                      onClick={() => toggleFallbackProvider(p.id)}
                      className={`min-h-[30px] rounded-md border px-2.5 py-1 text-xs font-medium transition-colors whitespace-nowrap cursor-pointer ${
                        active
                          ? 'border-[var(--accent)] bg-[var(--accent-subtle)] text-[var(--accent)]'
                          : 'border-slate-200 dark:border-slate-700 text-slate-600 dark:text-slate-400'
                      }`}
                    >
                      {p.id}
                    </button>
                  );
                })}
              </div>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
              <div className="space-y-1.5">
                <label
                  htmlFor="cfg-allowed"
                  className="block text-xs font-medium text-slate-600 dark:text-slate-300"
                >
                  Global allowed domains
                </label>
                <input
                  id="cfg-allowed"
                  type="text"
                  value={allowedDomains}
                  onChange={(e) => setAllowedDomains(e.target.value)}
                  placeholder="docs.python.org, mdn.io"
                  className="w-full min-h-[38px] rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-1.5 text-xs font-mono"
                />
              </div>
              <div className="space-y-1.5">
                <label
                  htmlFor="cfg-blocked"
                  className="block text-xs font-medium text-slate-600 dark:text-slate-300"
                >
                  Global blocked domains
                </label>
                <input
                  id="cfg-blocked"
                  type="text"
                  value={blockedDomains}
                  onChange={(e) => setBlockedDomains(e.target.value)}
                  placeholder="spam.example.com"
                  className="w-full min-h-[38px] rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-1.5 text-xs font-mono"
                />
              </div>
            </div>
          </div>

          <div className="rounded-lg border border-slate-200 dark:border-slate-800 bg-slate-950 p-4 overflow-x-auto max-h-[320px]">
            <pre className="font-mono text-xs leading-relaxed text-slate-200">
              {generatedConfig}
            </pre>
          </div>
        </div>
      </section>
    </div>
  );
}
