import type { UrlCleanResult } from './types.ts';

/**
 * Unified list of marketing, ad-network, and cross-site tracking query params.
 * Merges SafeLens research_studio.py and web-search output/fusion rules.
 */
export const TRACKER_PARAMS = new Set<string>([
  'fbclid',
  'gclid',
  'gclsrc',
  'dclid',
  'msclkid',
  'yclid',
  'twclid',
  'ttclid',
  'li_fat_id',
  'mc_cid',
  'mc_eid',
  'igshid',
  'igsh',
  'si',
  'spm',
  'ref_src',
  'ref_url',
  '_ga',
  '_gl',
  '_hsenc',
  '_hsmi',
  'hsctatracking',
  'mkt_tok',
  'vero_id',
  'oly_anon_id',
  'oly_enc_id',
]);

export function isTrackerParam(name: string): boolean {
  const lower = name.toLowerCase();
  return lower.startsWith('utm_') || TRACKER_PARAMS.has(lower);
}

/**
 * Safely validates that a string is an http: or https: URL.
 * Rejects javascript:, data:, file:, ftp:, and malformed strings.
 */
export function isSafeHttpUrl(raw: string): boolean {
  try {
    const parsed = new URL(raw.trim());
    return parsed.protocol === 'http:' || parsed.protocol === 'https:';
  } catch {
    return false;
  }
}

/**
 * Returns a safe http(s) href for external anchor tags, or null if invalid/unsafe.
 */
export function safeExternalHref(raw: string | undefined | null): string | null {
  if (!raw) return null;
  try {
    const parsed = new URL(raw.trim());
    if (parsed.protocol === 'http:' || parsed.protocol === 'https:') {
      return parsed.href;
    }
    return null;
  } catch {
    return null;
  }
}

/**
 * Returns a safe href for rendering in anchor tags (http, https, mailto only).
 */
export function safeHref(raw: string): string {
  try {
    const parsed = new URL(raw.trim());
    if (
      parsed.protocol === 'http:' ||
      parsed.protocol === 'https:' ||
      parsed.protocol === 'mailto:'
    ) {
      return parsed.href;
    }
    return '#';
  } catch {
    return '#';
  }
}

/**
 * Strips tracking query parameters from a URL and reports exactly what was removed.
 */
export function cleanTrackingUrl(raw: string): UrlCleanResult {
  const trimmed = raw.trim();
  if (!trimmed) {
    return {
      original: raw,
      cleaned: '',
      valid: false,
      removedParams: [],
      error: 'URL is empty.',
    };
  }

  let candidate = trimmed;
  if (!/^[a-zA-Z][a-zA-Z\d+\-.]*:/.test(candidate)) {
    candidate = `https://${candidate}`;
  }

  let parsed: URL;
  try {
    parsed = new URL(candidate);
  } catch {
    return {
      original: trimmed,
      cleaned: trimmed,
      valid: false,
      removedParams: [],
      error: 'Invalid URL format.',
    };
  }

  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    return {
      original: trimmed,
      cleaned: trimmed,
      valid: false,
      removedParams: [],
      error: `Unsupported protocol: ${parsed.protocol}`,
    };
  }

  const removedParams: string[] = [];
  const kept: Array<[string, string]> = [];
  parsed.searchParams.forEach((value, key) => {
    if (isTrackerParam(key)) {
      removedParams.push(key);
    } else {
      kept.push([key, value]);
    }
  });

  if (removedParams.length === 0) {
    return {
      original: trimmed,
      cleaned: parsed.href,
      valid: true,
      removedParams: [],
    };
  }

  parsed.search = '';
  for (const [k, v] of kept) {
    parsed.searchParams.append(k, v);
  }

  return {
    original: trimmed,
    cleaned: parsed.href,
    valid: true,
    removedParams,
  };
}

/**
 * Canonical deduplication key matching web-search run.py semantics:
 * ignores scheme, `www.`, default ports, fragment, trailing slash, and trackers.
 */
export function canonicalUrlKey(raw: string): string {
  try {
    const parsed = new URL(raw);
    const host = parsed.hostname.toLowerCase().replace(/^www\./, '');
    const port =
      (parsed.protocol === 'http:' && parsed.port === '80') ||
      (parsed.protocol === 'https:' && parsed.port === '443')
        ? ''
        : parsed.port
          ? `:${parsed.port}`
          : '';
    const path = parsed.pathname.replace(/\/+$/, '');
    const params = Array.from(parsed.searchParams.entries())
      .filter(([k]) => !isTrackerParam(k))
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([k, v]) => `${encodeURIComponent(k)}=${encodeURIComponent(v)}`)
      .join('&');
    return `${host}${port}${path}${params ? `?${params}` : ''}`;
  } catch {
    return raw.trim().toLowerCase();
  }
}

export function extractDomain(raw: string): string {
  try {
    return new URL(raw).hostname.replace(/^www\./, '');
  } catch {
    return raw;
  }
}

export function titleFromUrl(url: string): string {
  try {
    const parsed = new URL(url);
    const host = parsed.hostname.replace(/^www\./, '') || url;
    const segments = parsed.pathname.split('/').filter(Boolean);
    const tail = segments[segments.length - 1];
    if (!tail) return host;
    const cleanTail = decodeURIComponent(tail).replace(/[-_]+/g, ' ').slice(0, 64);
    return `${host} — ${cleanTail}`;
  } catch {
    return url;
  }
}
