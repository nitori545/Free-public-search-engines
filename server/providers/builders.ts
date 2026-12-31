import {
  ANTHROPIC_API_VERSION,
  ANTHROPIC_TOOL_VERSION,
  PERPLEXITY_SONAR_ENDPOINT,
  PROVIDER_MAP,
  appendDomainOperators,
  clampMaxResults,
} from '../../src/shared/providers.ts';
import type { ProviderId } from '../../src/shared/types.ts';
import type { ProviderRuntimeConfig } from '../config.ts';

export interface BuiltRequest {
  method: 'GET' | 'POST';
  url: string;
  headers: Record<string, string>;
  body?: unknown;
}

function resolveEndpoint(id: ProviderId, cfg: ProviderRuntimeConfig): string {
  return cfg.baseUrl?.trim() || PROVIDER_MAP[id].defaultEndpoint;
}

function bearer(cfg: ProviderRuntimeConfig): Record<string, string> {
  return { Authorization: `Bearer ${cfg.apiKey ?? ''}` };
}

function buildGet(
  id: ProviderId,
  cfg: ProviderRuntimeConfig,
  params: Array<[string, string]>,
  headers: Record<string, string> = {}
): BuiltRequest {
  const url = new URL(resolveEndpoint(id, cfg));
  for (const [k, v] of params) {
    url.searchParams.append(k, v);
  }
  return {
    method: 'GET',
    url: url.href,
    headers: { Accept: 'application/json', ...headers },
  };
}

function buildPost(
  id: ProviderId,
  cfg: ProviderRuntimeConfig,
  headers: Record<string, string>,
  body: unknown,
  endpointOverride?: string
): BuiltRequest {
  return {
    method: 'POST',
    url: endpointOverride || resolveEndpoint(id, cfg),
    headers: { 'Content-Type': 'application/json', ...headers },
    body,
  };
}

export type ProviderBuilder = (
  cfg: ProviderRuntimeConfig,
  query: string,
  maxResults: number,
  allowed?: string[],
  blocked?: string[]
) => BuiltRequest;

export const PROVIDER_BUILDERS: Record<ProviderId, ProviderBuilder> = {
  duckduckgo: (cfg, query, _maxResults, allowed, blocked) =>
    buildGet('duckduckgo', cfg, [
      ['q', appendDomainOperators(query, allowed, blocked)],
      ['format', 'json'],
      ['no_html', '1'],
      ['skip_disambig', '1'],
      ['no_redirect', '1'],
    ]),

  mwmbl: (cfg, query, _maxResults, allowed, blocked) =>
    buildGet('mwmbl', cfg, [['s', appendDomainOperators(query, allowed, blocked)]]),

  wikipedia: (cfg, query, maxResults) =>
    buildGet('wikipedia', cfg, [
      ['action', 'query'],
      ['list', 'search'],
      ['format', 'json'],
      ['utf8', '1'],
      ['srlimit', String(clampMaxResults('wikipedia', maxResults))],
      ['srsearch', query.trim()],
    ]),

  wikidata: (cfg, query, maxResults) =>
    buildGet('wikidata', cfg, [
      ['action', 'wbsearchentities'],
      ['format', 'json'],
      ['language', 'en'],
      ['uselang', 'en'],
      ['limit', String(clampMaxResults('wikidata', maxResults))],
      ['search', query.trim()],
    ]),

  'hn-algolia': (cfg, query, maxResults) =>
    buildGet('hn-algolia', cfg, [
      ['query', query.trim()],
      ['hitsPerPage', String(clampMaxResults('hn-algolia', maxResults))],
    ]),

  stackexchange: (cfg, query, maxResults) =>
    buildGet('stackexchange', cfg, [
      ['order', 'desc'],
      ['sort', 'relevance'],
      ['site', 'stackoverflow'],
      ['pagesize', String(clampMaxResults('stackexchange', maxResults))],
      ['q', query.trim()],
    ]),

  mdn: (cfg, query, maxResults) =>
    buildGet('mdn', cfg, [
      ['q', query.trim()],
      ['locale', 'en-US'],
      ['size', String(clampMaxResults('mdn', maxResults))],
    ]),

  github: (cfg, query, maxResults) =>
    buildGet(
      'github',
      cfg,
      [
        ['q', query.trim()],
        ['sort', 'stars'],
        ['order', 'desc'],
        ['per_page', String(clampMaxResults('github', maxResults))],
      ],
      { Accept: 'application/vnd.github+json' }
    ),

  openalex: (cfg, query, maxResults) =>
    buildGet('openalex', cfg, [
      ['search', query.trim()],
      ['per-page', String(clampMaxResults('openalex', maxResults))],
    ]),

  arxiv: (cfg, query, maxResults) =>
    buildGet(
      'arxiv',
      cfg,
      [
        ['search_query', `all:${query.trim()}`],
        ['start', '0'],
        ['max_results', String(clampMaxResults('arxiv', maxResults))],
      ],
      { Accept: 'application/atom+xml,application/xml,text/xml' }
    ),

  crossref: (cfg, query, maxResults) =>
    buildGet('crossref', cfg, [
      ['query', query.trim()],
      ['rows', String(clampMaxResults('crossref', maxResults))],
    ]),

  'internet-archive': (cfg, query, maxResults) =>
    buildGet('internet-archive', cfg, [
      ['q', query.trim()],
      ['output', 'json'],
      ['rows', String(clampMaxResults('internet-archive', maxResults))],
      ['fl[]', 'identifier'],
      ['fl[]', 'title'],
      ['fl[]', 'description'],
      ['fl[]', 'creator'],
      ['fl[]', 'date'],
    ]),

  openlibrary: (cfg, query, maxResults) =>
    buildGet('openlibrary', cfg, [
      ['q', query.trim()],
      ['limit', String(clampMaxResults('openlibrary', maxResults))],
      ['fields', 'key,title,author_name,first_publish_year,subject'],
    ]),

  npm: (cfg, query, maxResults) =>
    buildGet('npm', cfg, [
      ['text', query.trim()],
      ['size', String(clampMaxResults('npm', maxResults))],
    ]),

  exa: (cfg, query, maxResults, allowed, blocked) => {
    const body: Record<string, unknown> = {
      query,
      numResults: clampMaxResults('exa', maxResults),
    };
    if (allowed && allowed.length > 0) body.includeDomains = allowed;
    else if (blocked && blocked.length > 0) body.excludeDomains = blocked;
    return buildPost('exa', cfg, { 'x-api-key': cfg.apiKey ?? '' }, body);
  },

  tavily: (cfg, query, maxResults, allowed, blocked) => {
    const body: Record<string, unknown> = {
      query,
      max_results: clampMaxResults('tavily', maxResults),
    };
    if (allowed && allowed.length > 0) body.include_domains = allowed;
    else if (blocked && blocked.length > 0) body.exclude_domains = blocked;
    return buildPost('tavily', cfg, bearer(cfg), body);
  },

  brave: (cfg, query, maxResults, allowed, blocked) =>
    buildGet(
      'brave',
      cfg,
      [
        ['q', appendDomainOperators(query, allowed, blocked)],
        ['count', String(clampMaxResults('brave', maxResults))],
      ],
      { 'X-Subscription-Token': cfg.apiKey ?? '' }
    ),

  serper: (cfg, query, maxResults, allowed, blocked) =>
    buildPost(
      'serper',
      cfg,
      { 'X-API-KEY': cfg.apiKey ?? '' },
      {
        q: appendDomainOperators(query, allowed, blocked),
        num: clampMaxResults('serper', maxResults),
      }
    ),

  'google-cse': (cfg, query, maxResults, allowed, blocked) =>
    buildGet('google-cse', cfg, [
      ['q', appendDomainOperators(query, allowed, blocked)],
      ['key', cfg.apiKey ?? ''],
      ['cx', cfg.searchEngineId ?? ''],
      ['num', String(clampMaxResults('google-cse', maxResults))],
    ]),

  'z-ai': (cfg, query, maxResults, allowed) => {
    const body: Record<string, unknown> = {
      search_engine: cfg.searchEngine || 'search-prime',
      search_query: query,
      count: clampMaxResults('z-ai', maxResults),
    };
    if (allowed && allowed.length > 0) {
      body.search_domain_filter = allowed[0];
    }
    return buildPost('z-ai', cfg, bearer(cfg), body);
  },

  perplexity: (cfg, query, maxResults, allowed, blocked) => {
    if (cfg.model) {
      const body: Record<string, unknown> = {
        model: cfg.model,
        messages: [{ role: 'user', content: query }],
      };
      if (allowed && allowed.length > 0) body.search_domain_filter = allowed;
      else if (blocked && blocked.length > 0) {
        body.search_domain_filter = blocked.map((d) => `-${d}`);
      }
      return buildPost(
        'perplexity',
        cfg,
        bearer(cfg),
        body,
        cfg.baseUrl?.trim() || PERPLEXITY_SONAR_ENDPOINT
      );
    }

    const body: Record<string, unknown> = {
      query,
      max_results: clampMaxResults('perplexity', maxResults),
    };
    if (allowed && allowed.length > 0) body.search_domain_filter = allowed;
    else if (blocked && blocked.length > 0) {
      body.search_domain_filter = blocked.map((d) => `-${d}`);
    }
    if (cfg.country) body.country = cfg.country;
    if (cfg.recency) body.search_recency_filter = cfg.recency;
    return buildPost('perplexity', cfg, bearer(cfg), body);
  },

  xai: (cfg, query, _maxResults, allowed, blocked) => {
    const tool: Record<string, unknown> = { type: 'web_search' };
    if (allowed && allowed.length > 0) tool.filters = { allowed_domains: allowed.slice(0, 5) };
    else if (blocked && blocked.length > 0) {
      tool.filters = { excluded_domains: blocked.slice(0, 5) };
    }
    return buildPost('xai', cfg, bearer(cfg), {
      model: cfg.model || PROVIDER_MAP.xai.defaultModel,
      input: query,
      tools: [tool],
      tool_choice: 'required',
    });
  },

  openai: (cfg, query, _maxResults, allowed, blocked) => {
    const tool: Record<string, unknown> = {
      type: 'web_search',
      external_web_access: (cfg.mode || 'live').toLowerCase() !== 'cached',
    };
    if (cfg.searchContextSize) tool.search_context_size = cfg.searchContextSize;
    if (allowed && allowed.length > 0) tool.filters = { allowed_domains: allowed.slice(0, 100) };
    else if (blocked && blocked.length > 0) {
      tool.filters = { blocked_domains: blocked.slice(0, 100) };
    }
    const body: Record<string, unknown> = {
      model: cfg.model || PROVIDER_MAP.openai.defaultModel,
      input: query,
      tools: [tool],
      tool_choice: 'required',
    };
    if (cfg.maxToolCalls) body.max_tool_calls = cfg.maxToolCalls;
    return buildPost('openai', cfg, bearer(cfg), body);
  },

  anthropic: (cfg, query, _maxResults, allowed, blocked) => {
    const tool: Record<string, unknown> = {
      type: cfg.toolVersion || ANTHROPIC_TOOL_VERSION,
      name: 'web_search',
      max_uses: cfg.maxUses ?? 5,
    };
    if (allowed && allowed.length > 0) tool.allowed_domains = allowed;
    else if (blocked && blocked.length > 0) tool.blocked_domains = blocked;
    return buildPost(
      'anthropic',
      cfg,
      {
        'x-api-key': cfg.apiKey ?? '',
        'anthropic-version': ANTHROPIC_API_VERSION,
      },
      {
        model: cfg.model || PROVIDER_MAP.anthropic.defaultModel,
        max_tokens: cfg.maxTokens ?? 2048,
        messages: [{ role: 'user', content: query }],
        tools: [tool],
      }
    );
  },
};
