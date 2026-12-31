import dns from 'node:dns/promises';
import net from 'node:net';

export const RETRY_STATUSES = new Set([429, 500, 502, 503, 504]);
const RETRY_DEFAULT_MS = 1000;
const RETRY_MAX_MS = 10000;
const MAX_REDIRECTS = 5;

export class NetworkError extends Error {
  status: number | null;
  constructor(message: string, status: number | null = null) {
    super(message);
    this.name = 'NetworkError';
    this.status = status;
  }
}

export class UnsafeUrlError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'UnsafeUrlError';
  }
}

/**
 * Checks whether an IPv4 address belongs to loopback, private, link-local,
 * carrier-grade NAT, unspecified, multicast, or metadata ranges.
 */
function isPrivateIpv4(ip: string): boolean {
  const parts = ip.split('.').map((p) => Number(p));
  if (parts.length !== 4 || parts.some((n) => !Number.isInteger(n) || n < 0 || n > 255)) {
    return true;
  }
  const [a, b] = parts;
  if (a === 0) return true; // 0.0.0.0/8
  if (a === 10) return true; // 10.0.0.0/8
  if (a === 127) return true; // 127.0.0.0/8 loopback
  if (a === 169 && b === 254) return true; // 169.254.0.0/16 link-local & cloud metadata
  if (a === 172 && b >= 16 && b <= 31) return true; // 172.16.0.0/12
  if (a === 192 && b === 0 && parts[2] === 0) return true; // 192.0.0.0/24 IETF protocol assignments
  if (a === 192 && b === 168) return true; // 192.168.0.0/16
  if (a === 198 && (b === 18 || b === 19)) return true; // 198.18.0.0/15 benchmarking
  if (a === 100 && b >= 64 && b <= 127) return true; // 100.64.0.0/10 CGNAT
  if (a >= 224) return true; // multicast / reserved
  return false;
}

/**
 * Checks whether an IPv6 address is loopback, unspecified, link-local, ULA,
 * or an IPv4-mapped private address.
 */
function isPrivateIpv6(ip: string): boolean {
  const normalized = ip.toLowerCase().split('%')[0];
  if (normalized === '::' || normalized === '::1') return true;
  if (normalized.startsWith('fc') || normalized.startsWith('fd')) return true; // ULA fc00::/7
  if (
    normalized.startsWith('fe8') ||
    normalized.startsWith('fe9') ||
    normalized.startsWith('fea') ||
    normalized.startsWith('feb')
  ) {
    return true; // link-local fe80::/10
  }
  if (normalized.startsWith('ff')) return true; // multicast
  const mapped = normalized.match(/^::ffff:(\d+\.\d+\.\d+\.\d+)$/);
  if (mapped) return isPrivateIpv4(mapped[1]);
  return false;
}

export function isPrivateIpAddress(ip: string): boolean {
  const version = net.isIP(ip);
  if (version === 4) return isPrivateIpv4(ip);
  if (version === 6) return isPrivateIpv6(ip);
  return true;
}

/**
 * Validates that a user-supplied URL uses http(s) and does not point to
 * localhost, internal hostnames, or private/metadata IP ranges.
 */
export async function assertSafePublicUrl(rawUrl: string): Promise<URL> {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch {
    throw new UnsafeUrlError('Invalid URL format.');
  }

  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new UnsafeUrlError('Only http:// and https:// URLs are allowed.');
  }

  if (parsed.username || parsed.password) {
    throw new UnsafeUrlError('URLs with embedded credentials are not allowed.');
  }

  const host = parsed.hostname.toLowerCase().replace(/^\[|\]$/g, '').replace(/\.+$/, '');
  if (
    !host ||
    host === 'localhost' ||
    host.endsWith('.localhost') ||
    host.endsWith('.local') ||
    host.endsWith('.internal') ||
    host === 'metadata.google.internal'
  ) {
    throw new UnsafeUrlError('Requests to local or internal hosts are blocked.');
  }

  if (net.isIP(host)) {
    if (isPrivateIpAddress(host)) {
      throw new UnsafeUrlError('Requests to private or loopback IP addresses are blocked.');
    }
    return parsed;
  }

  let records: Array<{ address: string }>;
  try {
    records = await dns.lookup(host, { all: true });
  } catch {
    throw new NetworkError(`Could not resolve hostname "${host}".`, null);
  }

  if (records.length === 0) {
    throw new NetworkError(`Hostname "${host}" resolved to no addresses.`, null);
  }

  for (const record of records) {
    if (isPrivateIpAddress(record.address)) {
      throw new UnsafeUrlError('Hostname resolves to a private or restricted IP address.');
    }
  }

  return parsed;
}

function parseRetryAfterMs(headerVal: string | null): number | null {
  if (!headerVal) return RETRY_DEFAULT_MS;
  const asNum = Number(headerVal);
  if (Number.isFinite(asNum)) {
    if (asNum <= 0) return 0;
    const ms = asNum * 1000;
    return ms <= RETRY_MAX_MS ? ms : null;
  }
  const asDate = Date.parse(headerVal);
  if (!Number.isNaN(asDate)) {
    const ms = asDate - Date.now();
    if (ms <= 0) return 0;
    return ms <= RETRY_MAX_MS ? ms : null;
  }
  return RETRY_DEFAULT_MS;
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function readBodyWithCap(response: Response, maxBytes: number): Promise<string> {
  if (!response.body) return '';
  const reader = response.body.getReader();
  const decoder = new TextDecoder('utf-8', { fatal: false });
  let total = 0;
  let result = '';

  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > maxBytes) {
      await reader.cancel();
      throw new NetworkError(`Response exceeded size limit (${Math.round(maxBytes / 1024)} KB).`, null);
    }
    result += decoder.decode(value, { stream: true });
  }
  result += decoder.decode();
  return result;
}

export interface JsonRequestOptions {
  method: 'GET' | 'POST';
  url: string;
  headers?: Record<string, string>;
  body?: unknown;
  timeoutMs: number;
  maxBytes?: number;
}

export interface JsonRequestResult {
  status: number;
  data: Record<string, unknown>;
}

/**
 * Executes a JSON HTTP request with retry-once on 429/500/502/503/504,
 * honoring Retry-After up to 10s, matching web-search net.py.
 */
export async function fetchJsonWithRetry(opts: JsonRequestOptions): Promise<JsonRequestResult> {
  const maxBytes = opts.maxBytes ?? 2 * 1024 * 1024;
  const headers: Record<string, string> = {
    'User-Agent': 'safelens-research-workbench/1.0',
    Accept: 'application/json',
    ...opts.headers,
  };
  let bodyStr: string | undefined;
  if (opts.body !== undefined) {
    bodyStr = JSON.stringify(opts.body);
    if (!headers['Content-Type']) {
      headers['Content-Type'] = 'application/json';
    }
  }

  for (let attempt = 1; attempt <= 2; attempt += 1) {
    let res: Response;
    try {
      res = await fetch(opts.url, {
        method: opts.method,
        headers,
        body: bodyStr,
        signal: AbortSignal.timeout(opts.timeoutMs),
      });
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      throw new NetworkError(`Network error contacting upstream: ${msg}`, null);
    }

    if (attempt === 1 && RETRY_STATUSES.has(res.status)) {
      const delayMs = parseRetryAfterMs(res.headers.get('retry-after'));
      if (delayMs !== null) {
        await res.body?.cancel().catch(() => {});
        await sleep(delayMs);
        continue;
      }
    }

    const rawText = await readBodyWithCap(res, maxBytes);
    if (!rawText.trim()) {
      return { status: res.status, data: {} };
    }
    const contentType = (res.headers.get('content-type') || '').toLowerCase();
    if (contentType.includes('xml') || rawText.trimStart().startsWith('<?xml')) {
      return { status: res.status, data: { _xml: rawText } };
    }
    try {
      const parsed: unknown = JSON.parse(rawText);
      if (Array.isArray(parsed)) {
        return { status: res.status, data: { _array: parsed } };
      }
      if (parsed && typeof parsed === 'object') {
        return { status: res.status, data: parsed as Record<string, unknown> };
      }
      return { status: res.status, data: { _raw: String(parsed) } };
    } catch {
      if (res.status >= 400) {
        return { status: res.status, data: { _raw: rawText.slice(0, 500) } };
      }
      throw new NetworkError('Upstream returned invalid JSON.', res.status);
    }
  }

  throw new NetworkError('Request failed after retry.', null);
}

export interface SafeTextFetchResult {
  status: number;
  finalUrl: string;
  contentType: string;
  body: string;
}

/**
 * Shared hop-by-hop redirect follower enforcing public-IP validation on every hop.
 */
async function fetchFollowingSafeRedirects(
  rawUrl: string,
  buildHeaders: (validated: URL) => Record<string, string>,
  timeoutMs: number,
  errorLabel: string
): Promise<{ response: Response; finalUrl: string }> {
  let currentUrl = rawUrl;

  for (let hop = 0; hop <= MAX_REDIRECTS; hop += 1) {
    const validated = await assertSafePublicUrl(currentUrl);
    let res: Response;
    try {
      res = await fetch(validated.href, {
        method: 'GET',
        redirect: 'manual',
        headers: buildHeaders(validated),
        signal: AbortSignal.timeout(timeoutMs),
      });
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      throw new NetworkError(`Failed to fetch ${errorLabel}: ${msg}`, null);
    }

    if (res.status >= 300 && res.status < 400) {
      const loc = res.headers.get('location');
      await res.body?.cancel().catch(() => {});
      if (!loc) {
        throw new NetworkError(`Redirect (${res.status}) missing Location header.`, res.status);
      }
      try {
        currentUrl = new URL(loc, validated.href).href;
      } catch {
        throw new NetworkError(`Redirect (${res.status}) returned an invalid Location URL.`, res.status);
      }
      continue;
    }

    return { response: res, finalUrl: validated.href };
  }

  throw new NetworkError('Too many redirects.', null);
}

/**
 * Fetches an external web page for Markdown extraction with hop-by-hop
 * redirect validation, private-IP blocking, timeout, and size cap.
 */
export async function fetchSafeWebPage(
  rawUrl: string,
  timeoutMs = 15000,
  maxBytes = 4 * 1024 * 1024
): Promise<SafeTextFetchResult> {
  const { response: res, finalUrl } = await fetchFollowingSafeRedirects(
    rawUrl,
    () => ({
      'User-Agent':
        'Mozilla/5.0 (compatible; SafeLensResearch/1.0; +https://example.invalid/bot)',
      Accept: 'text/html,application/xhtml+xml,text/plain,text/markdown;q=0.9,*/*;q=0.5',
      'Accept-Language': 'en-US,en;q=0.9',
    }),
    timeoutMs,
    'page'
  );

  const contentType = res.headers.get('content-type') || 'text/html';
  const lowerType = contentType.toLowerCase();
  const isTextual =
    lowerType.includes('text/') ||
    lowerType.includes('application/xhtml') ||
    lowerType.includes('application/json') ||
    lowerType.includes('application/xml');
  if (!isTextual) {
    await res.body?.cancel().catch(() => {});
    throw new NetworkError(`Unsupported content type: ${contentType}`, res.status);
  }

  const body = await readBodyWithCap(res, maxBytes);
  return {
    status: res.status,
    finalUrl,
    contentType,
    body,
  };
}

export interface SafeBinaryFetchOptions {
  url: string;
  allowedMimePrefixes: string[];
  deniedMimes?: string[];
  timeoutMs?: number;
  maxBytes?: number;
  rangeHeader?: string;
}

export interface SafeBinaryFetchResult {
  status: number;
  finalUrl: string;
  contentType: string;
  contentRange?: string | null;
  acceptRanges?: string | null;
  buffer: Buffer;
}

function defaultRefererForHost(host: string): string | undefined {
  const h = host.toLowerCase();
  if (h === 'ccmixter.org' || h.endsWith('.ccmixter.org')) return 'https://ccmixter.org/';
  if (h === 'archive.org' || h.endsWith('.archive.org')) return 'https://archive.org/';
  return undefined;
}

async function readBinaryWithCap(response: Response, maxBytes: number): Promise<Buffer> {
  const contentLength = Number(response.headers.get('content-length') || '0');
  if (Number.isFinite(contentLength) && contentLength > maxBytes) {
    await response.body?.cancel().catch(() => {});
    throw new NetworkError(
      `File exceeded size limit (${Math.round(maxBytes / (1024 * 1024))} MB).`,
      null
    );
  }
  if (!response.body) return Buffer.alloc(0);

  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;

  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > maxBytes) {
      await reader.cancel();
      throw new NetworkError(
        `File exceeded size limit (${Math.round(maxBytes / (1024 * 1024))} MB).`,
        null
      );
    }
    chunks.push(value);
  }

  return Buffer.concat(chunks, total);
}

/**
 * Fetches binary media (images/audio) with hop-by-hop redirect safety,
 * private-IP blocking, strict MIME checks, timeout, and size cap.
 */
export async function fetchSafeBinary(
  opts: SafeBinaryFetchOptions
): Promise<SafeBinaryFetchResult> {
  const timeoutMs = opts.timeoutMs ?? 25000;
  const maxBytes = opts.maxBytes ?? 25 * 1024 * 1024;
  const denied = new Set((opts.deniedMimes || []).map((m) => m.toLowerCase()));

  const { response: res, finalUrl } = await fetchFollowingSafeRedirects(
    opts.url,
    (validated) => {
      const headers: Record<string, string> = {
        'User-Agent': 'safelens-research-workbench/1.0 (https://example.invalid)',
        Accept: '*/*',
      };
      const referer = defaultRefererForHost(validated.hostname);
      if (referer) headers.Referer = referer;
      if (opts.rangeHeader) headers.Range = opts.rangeHeader;
      return headers;
    },
    timeoutMs,
    'media'
  );

  if (res.status >= 400) {
    await res.body?.cancel().catch(() => {});
    throw new NetworkError(`Media host returned HTTP ${res.status}.`, res.status);
  }

  const rawType = res.headers.get('content-type') || 'application/octet-stream';
  const baseMime = rawType.split(';')[0].trim().toLowerCase();

  if (denied.has(baseMime)) {
    await res.body?.cancel().catch(() => {});
    throw new NetworkError(`Blocked media content type: ${baseMime}`, res.status);
  }

  const mimeAllowed = opts.allowedMimePrefixes.some((prefix) =>
    baseMime.startsWith(prefix.toLowerCase())
  );
  if (!mimeAllowed) {
    await res.body?.cancel().catch(() => {});
    throw new NetworkError(`Unsupported media content type: ${baseMime}`, res.status);
  }

  const buffer = await readBinaryWithCap(res, maxBytes);
  return {
    status: res.status,
    finalUrl,
    contentType: baseMime,
    contentRange: res.headers.get('content-range'),
    acceptRanges: res.headers.get('accept-ranges'),
    buffer,
  };
}

