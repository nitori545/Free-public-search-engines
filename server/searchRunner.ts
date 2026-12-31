import { DEFAULT_RRF_K, extractSynthesizedAnswers, mergeResults } from '../src/shared/fusion.ts';
import { DEFAULT_FALLBACK_CHAIN } from '../src/shared/providers.ts';
import { sanitizeText } from '../src/shared/sanitizer.ts';
import type {
  ProviderId,
  ProviderManifest,
  ProviderRunError,
  SanitizeMode,
  SearchRequestInput,
  SearchResultItem,
  SearchRunPayload,
  SearchSecuritySummary,
} from '../src/shared/types.ts';
import { cleanTrackingUrl } from '../src/shared/url.ts';
import { getHttpTimeoutMs, getProviderRuntimeConfig, hasProviderCredentials } from './config.ts';
import { NetworkError, fetchJsonWithRetry } from './net.ts';
import { PROVIDER_BUILDERS } from './providers/builders.ts';
import { PROVIDER_NORMALIZERS } from './providers/normalizers.ts';

function extractErrorMessage(payload: Record<string, unknown>, status: number): string {
  const err = payload.error;
  if (err && typeof err === 'object') {
    const msg = (err as Record<string, unknown>).message ?? (err as Record<string, unknown>).type;
    if (typeof msg === 'string' && msg.trim()) return msg.trim().slice(0, 240);
  }
  if (typeof err === 'string' && err.trim()) return err.trim().slice(0, 240);
  if (typeof payload.message === 'string' && payload.message.trim()) {
    return payload.message.trim().slice(0, 240);
  }
  if (typeof payload._raw === 'string' && payload._raw.trim()) {
    return payload._raw.trim().slice(0, 240);
  }
  return `HTTP ${status}`;
}

function hardenResults(
  items: SearchResultItem[],
  cleanUrls: boolean,
  sanitizeMode: SanitizeMode,
  security: SearchSecuritySummary
): SearchResultItem[] {
  const out: SearchResultItem[] = [];
  for (const item of items) {
    let url = item.url;
    let strippedTrackers = 0;
    if (cleanUrls) {
      const cleaned = cleanTrackingUrl(url);
      if (cleaned.valid) {
        url = cleaned.cleaned;
        strippedTrackers = cleaned.removedParams.length;
        security.trackersStripped += strippedTrackers;
      }
    }

    let title = item.title;
    let snippet = item.snippet;
    let sanitizedCount = 0;

    if (sanitizeMode !== 'off') {
      const titleReport = sanitizeText(title, { mode: sanitizeMode });
      if (titleReport.blocked) {
        security.injectionsNeutralized += titleReport.injectionsNeutralized;
        continue;
      }
      title = titleReport.cleaned;
      sanitizedCount +=
        titleReport.injectionsNeutralized +
        titleReport.invisibleCharsRemoved +
        titleReport.scriptsRemoved;
      security.injectionsNeutralized += titleReport.injectionsNeutralized;
      security.invisibleCharsRemoved += titleReport.invisibleCharsRemoved;

      if (snippet) {
        const snippetReport = sanitizeText(snippet, { mode: sanitizeMode });
        if (snippetReport.blocked) {
          security.injectionsNeutralized += snippetReport.injectionsNeutralized;
          snippet = '[Blocked by SafeLens sanitizer]';
        } else {
          snippet = snippetReport.cleaned;
          sanitizedCount +=
            snippetReport.injectionsNeutralized +
            snippetReport.invisibleCharsRemoved +
            snippetReport.scriptsRemoved;
          security.injectionsNeutralized += snippetReport.injectionsNeutralized;
          security.invisibleCharsRemoved += snippetReport.invisibleCharsRemoved;
        }
      }
    }

    out.push({
      ...item,
      title,
      url,
      snippet,
      strippedTrackers: strippedTrackers > 0 ? strippedTrackers : undefined,
      sanitizedCount: sanitizedCount > 0 ? sanitizedCount : undefined,
    });
  }
  return out;
}

async function runSingleProvider(
  provider: ProviderId,
  query: string,
  maxResults: number,
  allowedDomains: string[] | undefined,
  blockedDomains: string[] | undefined,
  cleanUrls: boolean,
  sanitizeMode: SanitizeMode,
  security: SearchSecuritySummary
): Promise<{ manifest?: ProviderManifest; error?: ProviderRunError }> {
  const cfg = getProviderRuntimeConfig(provider);
  if (!hasProviderCredentials(provider, cfg)) {
    return {
      error: {
        provider,
        error: 'Not configured on server (missing API key environment variable).',
        status: null,
      },
    };
  }

  const startedAt = new Date().toISOString();
  const t0 = Date.now();
  const built = PROVIDER_BUILDERS[provider](cfg, query, maxResults, allowedDomains, blockedDomains);

  try {
    const res = await fetchJsonWithRetry({
      method: built.method,
      url: built.url,
      headers: built.headers,
      body: built.body,
      timeoutMs: getHttpTimeoutMs(),
    });
    const durationMs = Date.now() - t0;

    if (res.status >= 400) {
      return {
        error: {
          provider,
          error: extractErrorMessage(res.data, res.status),
          status: res.status,
        },
      };
    }

    const normalized = PROVIDER_NORMALIZERS[provider](res.data);
    const truncated = normalized.length > maxResults;
    const sliced = normalized.slice(0, maxResults);
    const hardened = hardenResults(sliced, cleanUrls, sanitizeMode, security);

    return {
      manifest: {
        provider,
        query,
        endpoint: built.url.split('?')[0],
        method: built.method,
        status: res.status,
        startedAt,
        durationMs,
        maxResults,
        truncated,
        results: hardened,
      },
    };
  } catch (err) {
    if (err instanceof NetworkError) {
      return {
        error: {
          provider,
          error: err.message,
          status: err.status,
        },
      };
    }
    return {
      error: {
        provider,
        error: err instanceof Error ? err.message : 'Unexpected provider error.',
        status: null,
      },
    };
  }
}

export async function runSearch(input: SearchRequestInput): Promise<SearchRunPayload> {
  const maxResults = Math.max(1, Math.min(30, input.maxResults ?? 10));
  const cleanUrls = input.cleanUrls ?? true;
  const sanitizeMode: SanitizeMode = input.sanitizeMode ?? 'redact';
  const rrfK = input.rrfK ?? DEFAULT_RRF_K;

  // Enforce mutually exclusive domain filters (allowed wins, matching web-search cli.py)
  const allowedDomains =
    input.allowedDomains && input.allowedDomains.length > 0 ? input.allowedDomains : undefined;
  const blockedDomains =
    !allowedDomains && input.blockedDomains && input.blockedDomains.length > 0
      ? input.blockedDomains
      : undefined;

  const requested =
    input.providers && input.providers.length > 0
      ? Array.from(new Set(input.providers))
      : [...DEFAULT_FALLBACK_CHAIN];

  const security: SearchSecuritySummary = {
    cleanUrls,
    sanitizeMode,
    trackersStripped: 0,
    injectionsNeutralized: 0,
    invisibleCharsRemoved: 0,
  };

  const manifests: ProviderManifest[] = [];
  const errors: ProviderRunError[] = [];

  if (input.mode === 'fallback') {
    for (const provider of requested) {
      const cfg = getProviderRuntimeConfig(provider);
      if (!hasProviderCredentials(provider, cfg)) {
        errors.push({
          provider,
          error: 'Skipped: no credentials configured.',
          status: null,
        });
        continue;
      }
      const outcome = await runSingleProvider(
        provider,
        input.query,
        maxResults,
        allowedDomains,
        blockedDomains,
        cleanUrls,
        sanitizeMode,
        security
      );
      if (outcome.error) {
        errors.push(outcome.error);
        continue;
      }
      if (outcome.manifest && outcome.manifest.results.length > 0) {
        manifests.push(outcome.manifest);
        break;
      }
      errors.push({
        provider,
        error: '0 results — fell through to next provider.',
        status: outcome.manifest?.status ?? 200,
      });
    }
  } else {
    const targets = input.mode === 'single' ? requested.slice(0, 1) : requested.slice(0, 14);
    const settled = await Promise.all(
      targets.map((provider) =>
        runSingleProvider(
          provider,
          input.query,
          maxResults,
          allowedDomains,
          blockedDomains,
          cleanUrls,
          sanitizeMode,
          security
        )
      )
    );
    for (const outcome of settled) {
      if (outcome.manifest) manifests.push(outcome.manifest);
      if (outcome.error) errors.push(outcome.error);
    }
  }

  return {
    query: input.query,
    ranAt: new Date().toISOString(),
    execMode: input.mode,
    chain: input.mode === 'fallback' ? requested : null,
    providers: manifests.map((m) => m.provider),
    manifests,
    errors,
    merged: mergeResults(manifests, rrfK),
    answers: extractSynthesizedAnswers(manifests),
    rrfK,
    security,
  };
}
