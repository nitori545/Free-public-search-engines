import {
  DEFAULT_FALLBACK_CHAIN,
  NO_AUTH_PROVIDERS,
  PROVIDERS,
} from '../src/shared/providers.ts';
import type { ProviderId, ProviderMeta, ProviderStatus } from '../src/shared/types.ts';

export interface ProviderRuntimeConfig {
  apiKey?: string;
  searchEngineId?: string;
  baseUrl?: string;
  model?: string;
  searchEngine?: string;
  searchContextSize?: string;
  mode?: string;
  maxUses?: number;
  maxTokens?: number;
  maxToolCalls?: number;
  toolVersion?: string;
  country?: string;
  recency?: string;
}

function firstEnv(keys: readonly string[]): string | undefined {
  for (const k of keys) {
    const val = process.env[k]?.trim();
    if (val) return val;
  }
  return undefined;
}

export function getHttpTimeoutMs(): number {
  const raw = Number(process.env.WEBSEARCH_HTTP_TIMEOUT);
  if (Number.isFinite(raw) && raw >= 3 && raw <= 120) {
    return raw * 1000;
  }
  return 25000;
}

export function getProviderRuntimeConfig(id: ProviderId): ProviderRuntimeConfig {
  const meta = PROVIDERS.find((p) => p.id === id);
  if (!meta) return {};
  const apiKey = firstEnv(meta.envKeys);
  const searchEngineId = meta.extraEnvKeys ? firstEnv(meta.extraEnvKeys) : undefined;
  const envPrefix = id.replace(/-/g, '_').toUpperCase();
  const baseUrl = process.env[`${envPrefix}_BASE_URL`]?.trim() || undefined;
  const model = process.env[`${envPrefix}_MODEL`]?.trim() || undefined;

  return {
    apiKey,
    searchEngineId,
    baseUrl,
    model,
    searchEngine: id === 'z-ai' ? process.env.Z_AI_SEARCH_ENGINE?.trim() || undefined : undefined,
    country: id === 'perplexity' ? process.env.PERPLEXITY_COUNTRY?.trim() || undefined : undefined,
    recency: id === 'perplexity' ? process.env.PERPLEXITY_RECENCY?.trim() || undefined : undefined,
  };
}

export function hasProviderCredentials(id: ProviderId, cfg: ProviderRuntimeConfig): boolean {
  if (NO_AUTH_PROVIDERS.has(id)) return true;
  if (id === 'google-cse') {
    return Boolean(cfg.apiKey && cfg.searchEngineId);
  }
  return Boolean(cfg.apiKey);
}

export function listProviderStatuses(): {
  providers: ProviderStatus[];
  fallbackChain: ProviderId[];
  defaultProvider: ProviderId;
} {
  const providers: ProviderStatus[] = PROVIDERS.map((meta: ProviderMeta) => {
    const cfg = getProviderRuntimeConfig(meta.id);
    const configured = hasProviderCredentials(meta.id, cfg);
    const endpoint = cfg.baseUrl || meta.defaultEndpoint;
    return {
      ...meta,
      configured,
      endpoint,
      baseUrlOverridden: Boolean(cfg.baseUrl),
      activeModel: cfg.model || meta.defaultModel,
    };
  });

  const configuredIds = new Set(providers.filter((p) => p.configured).map((p) => p.id));
  const fallbackChain = DEFAULT_FALLBACK_CHAIN.filter((id) => configuredIds.has(id));
  const defaultProvider: ProviderId = fallbackChain[0] ?? 'duckduckgo';

  return { providers, fallbackChain, defaultProvider };
}
