export type ProviderId =
  | 'duckduckgo'
  | 'mwmbl'
  | 'wikipedia'
  | 'wikidata'
  | 'hn-algolia'
  | 'stackexchange'
  | 'mdn'
  | 'github'
  | 'openalex'
  | 'arxiv'
  | 'crossref'
  | 'internet-archive'
  | 'openlibrary'
  | 'npm'
  | 'exa'
  | 'tavily'
  | 'brave'
  | 'serper'
  | 'google-cse'
  | 'z-ai'
  | 'perplexity'
  | 'xai'
  | 'openai'
  | 'anthropic';

export type ExecMode = 'single' | 'parallel' | 'fallback';

export type SanitizeMode = 'redact' | 'block' | 'off';

export type ProviderKind = 'zero-config' | 'rest' | 'llm';

export type ThemePreference = 'auto' | 'light' | 'dark';

export type AppView =
  | 'search'
  | 'images'
  | 'music'
  | 'extractor'
  | 'sanitizer'
  | 'providers'
  | 'archive';

export interface ProviderMeta {
  id: ProviderId;
  label: string;
  kind: ProviderKind;
  authRequired: boolean;
  defaultEndpoint: string;
  maxResultsCap: number;
  envKeys: readonly string[];
  extraEnvKeys?: readonly string[];
  defaultModel?: string;
  domainFilterMode: 'native' | 'query-operator' | 'single-allow-only';
  domainFilterLimit?: number;
  summary: string;
  pricingNote: string;
  docsUrl: string;
}

export interface ProviderStatus extends ProviderMeta {
  configured: boolean;
  endpoint: string;
  baseUrlOverridden: boolean;
  activeModel?: string;
}

export interface SearchResultItem {
  title: string;
  url: string;
  snippet?: string;
  score?: number;
  source?: string;
  publishedAt?: string;
  strippedTrackers?: number;
  sanitizedCount?: number;
}

export interface MergedSearchResult {
  title: string;
  url: string;
  providers: ProviderId[];
  rrfScore: number;
  snippet?: string;
  publishedAt?: string;
  source?: string;
  strippedTrackers?: number;
}

export interface ProviderManifest {
  provider: ProviderId;
  query: string;
  endpoint: string;
  method: 'GET' | 'POST';
  status: number;
  startedAt: string;
  durationMs: number;
  maxResults: number;
  truncated: boolean;
  results: SearchResultItem[];
}

export interface ProviderRunError {
  provider: ProviderId;
  error: string;
  status: number | null;
}

export interface SearchSecuritySummary {
  cleanUrls: boolean;
  sanitizeMode: SanitizeMode;
  trackersStripped: number;
  injectionsNeutralized: number;
  invisibleCharsRemoved: number;
}

export interface SearchRunPayload {
  query: string;
  ranAt: string;
  execMode: ExecMode;
  chain: ProviderId[] | null;
  providers: ProviderId[];
  manifests: ProviderManifest[];
  errors: ProviderRunError[];
  merged: MergedSearchResult[];
  answers: string[];
  rrfK: number;
  security: SearchSecuritySummary;
}

export interface SearchRequestInput {
  query: string;
  mode: ExecMode;
  providers?: ProviderId[];
  maxResults?: number;
  allowedDomains?: string[];
  blockedDomains?: string[];
  cleanUrls?: boolean;
  sanitizeMode?: SanitizeMode;
  rrfK?: number;
}

export interface SanitizeFinding {
  category: 'unicode' | 'injection' | 'script' | 'html-comment';
  label: string;
  count: number;
  samples: string[];
}

export interface SanitizeReport {
  cleaned: string;
  blocked: boolean;
  blockReason?: string;
  originalLength: number;
  cleanedLength: number;
  invisibleCharsRemoved: number;
  injectionsNeutralized: number;
  scriptsRemoved: number;
  commentsRemoved: number;
  wordCount: number;
  findings: SanitizeFinding[];
  warnings: string[];
}

export interface SanitizeOptions {
  mode?: SanitizeMode;
  stripUnicode?: boolean;
  stripScripts?: boolean;
  stripHtmlComments?: boolean;
}

export interface UrlCleanResult {
  original: string;
  cleaned: string;
  valid: boolean;
  removedParams: string[];
  error?: string;
}

export interface ExtractedLink {
  text: string;
  url: string;
  originalUrl: string;
  removedParams: string[];
}

export interface ExtractResult {
  requestedUrl: string;
  finalUrl: string;
  cleanedUrl: string;
  removedUrlParams: string[];
  title: string;
  description: string;
  author?: string;
  publishedAt?: string;
  siteName?: string;
  markdown: string;
  wordCount: number;
  charCount: number;
  fetchedAt: string;
  durationMs: number;
  contentType: string;
  status: number;
  links: ExtractedLink[];
  strippedLinksCount: number;
  clutterNodesRemoved: number;
  sanitize: Omit<SanitizeReport, 'cleaned'>;
}

export interface ExtractRequestInput {
  url: string;
  sanitizeMode?: SanitizeMode;
  stripUnicode?: boolean;
  stripScripts?: boolean;
  includeLinks?: boolean;
  includeMetaHeader?: boolean;
}

export type MediaKind = 'image' | 'music';

export type MediaLicenseFilter = 'cc0-pd' | 'free-commercial' | 'all-cc';

export type MediaProviderId =
  | 'wikimedia'
  | 'cleveland'
  | 'nasa'
  | 'openverse'
  | 'ccmixter'
  | 'internet-archive';

export interface MediaProviderMeta {
  id: MediaProviderId;
  label: string;
  supportedKinds: readonly MediaKind[];
  licenseSummary: string;
  summary: string;
  docsUrl: string;
}

export interface MediaItem {
  id: string;
  kind: MediaKind;
  provider: MediaProviderId;
  title: string;
  creator: string;
  license: string;
  licenseTier: 'cc0-pd' | 'cc-by' | 'cc-nc-sa' | 'unknown';
  licenseUrl?: string;
  sourcePageUrl: string;
  previewUrl?: string;
  downloadUrl: string;
  needsResolve?: boolean;
  resolveId?: string;
  mimeType?: string;
  format?: string;
  width?: number;
  height?: number;
  durationSec?: number;
  fileSizeBytes?: number;
  tags?: string[];
  description?: string;
  date?: string;
}

export interface MediaProviderError {
  provider: MediaProviderId;
  error: string;
  status: number | null;
}

export interface MediaSearchPayload {
  kind: MediaKind;
  query: string;
  licenseFilter: MediaLicenseFilter;
  ranAt: string;
  providers: MediaProviderId[];
  items: MediaItem[];
  errors: MediaProviderError[];
  filteredOutAi: number;
  filteredOutLicense: number;
}

export interface MediaSearchRequestInput {
  kind: MediaKind;
  query: string;
  providers?: MediaProviderId[];
  licenseFilter?: MediaLicenseFilter;
  maxResults?: number;
}

export interface MediaResolveResult {
  id: string;
  downloadUrl: string;
  format: string;
  mimeType: string;
  fileSizeBytes?: number;
  durationSec?: number;
  fileName: string;
}

export type ArchiveEntryKind = 'search' | 'extract' | 'sanitize' | 'media';

export interface ArchiveEntryBase {
  id: string;
  kind: ArchiveEntryKind;
  title: string;
  subtitle: string;
  savedAt: string;
}

export interface SearchArchiveEntry extends ArchiveEntryBase {
  kind: 'search';
  data: SearchRunPayload;
}

export interface ExtractArchiveEntry extends ArchiveEntryBase {
  kind: 'extract';
  data: ExtractResult;
}

export interface SanitizeArchiveEntry extends ArchiveEntryBase {
  kind: 'sanitize';
  data: {
    input: string;
    report: SanitizeReport;
    mode: SanitizeMode;
  };
}

export interface MediaArchiveEntry extends ArchiveEntryBase {
  kind: 'media';
  data: MediaSearchPayload;
}

export type ArchiveEntry =
  | SearchArchiveEntry
  | ExtractArchiveEntry
  | SanitizeArchiveEntry
  | MediaArchiveEntry;
