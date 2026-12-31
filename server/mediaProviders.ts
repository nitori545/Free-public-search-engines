import {
  DEFAULT_MEDIA_PROVIDERS,
  classifyLicense,
  isLikelyAiGenerated,
  licenseMatchesFilter,
} from '../src/shared/media.ts';
import type {
  MediaItem,
  MediaKind,
  MediaLicenseFilter,
  MediaProviderError,
  MediaProviderId,
  MediaResolveResult,
  MediaSearchPayload,
  MediaSearchRequestInput,
} from '../src/shared/types.ts';
import { decodeHtmlEntities } from './htmlToMarkdown.ts';
import { NetworkError, fetchJsonWithRetry } from './net.ts';

const TIMEOUT_MS = 10000;
const MAX_DOWNLOAD_BYTES = 25 * 1024 * 1024;
const ALLOWED_IMAGE_MIMES = new Set(['image/jpeg', 'image/png', 'image/webp', 'image/gif']);
const ALLOWED_AUDIO_MIMES = new Set([
  'audio/mpeg',
  'audio/mp3',
  'audio/ogg',
  'application/ogg',
  'audio/flac',
  'audio/x-flac',
  'audio/wav',
  'audio/x-wav',
]);

const resolveCache = new Map<string, { at: number; value: MediaResolveResult }>();
const RESOLVE_CACHE_TTL_MS = 10 * 60 * 1000;
const RESOLVE_CACHE_MAX = 200;

function stripTags(raw: string | undefined): string {
  if (!raw) return '';
  return decodeHtmlEntities(raw.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim());
}

function cleanFileTitle(raw: string): string {
  return raw
    .replace(/^File:/i, '')
    .replace(/\.(jpe?g|png|webp|gif|ogg|oga|mp3|flac|wav|opus)$/i, '')
    .replace(/_/g, ' ')
    .trim();
}

function stripTrackingQuery(urlStr: string): string {
  try {
    const parsed = new URL(urlStr);
    parsed.searchParams.delete('utm_source');
    parsed.searchParams.delete('utm_campaign');
    parsed.searchParams.delete('utm_content');
    parsed.searchParams.delete('utm_medium');
    return parsed.href;
  } catch {
    return urlStr;
  }
}

function extFromMime(mime: string, fallback: string): string {
  const m = mime.toLowerCase();
  if (m.includes('jpeg')) return 'jpg';
  if (m.includes('png')) return 'png';
  if (m.includes('webp')) return 'webp';
  if (m.includes('gif')) return 'gif';
  if (m.includes('mpeg') || m.includes('mp3')) return 'mp3';
  if (m.includes('flac')) return 'flac';
  if (m.includes('ogg')) return 'ogg';
  if (m.includes('wav')) return 'wav';
  return fallback;
}

function asString(v: unknown): string {
  if (typeof v === 'string') return v;
  if (Array.isArray(v)) return v.filter((x) => typeof x === 'string').join(', ');
  return '';
}

function asNumber(v: unknown): number | undefined {
  if (typeof v === 'number' && Number.isFinite(v)) return v;
  if (typeof v === 'string') {
    const n = Number(v);
    if (Number.isFinite(n)) return n;
  }
  return undefined;
}

function openverseLicenseParam(filter: MediaLicenseFilter): string {
  if (filter === 'cc0-pd') return 'cc0,pdm';
  if (filter === 'free-commercial') return 'cc0,pdm,by';
  return 'cc0,pdm,by,by-sa,by-nc,by-nc-sa';
}

async function searchWikimedia(
  query: string,
  kind: MediaKind,
  limit: number
): Promise<MediaItem[]> {
  const params = new URLSearchParams({
    action: 'query',
    generator: 'search',
    gsrnamespace: '6',
    gsrsearch: kind === 'music' ? `${query} ogg` : query,
    gsrlimit: String(Math.min(30, limit * 2)),
    prop: 'imageinfo',
    iiprop: 'url|size|mime|extmetadata',
    format: 'json',
  });
  if (kind === 'image') {
    params.set('iiurlwidth', '640');
  }

  const res = await fetchJsonWithRetry({
    method: 'GET',
    url: `https://commons.wikimedia.org/w/api.php?${params.toString()}`,
    timeoutMs: TIMEOUT_MS,
  });
  if (res.status >= 400) {
    throw new NetworkError(`Wikimedia Commons returned HTTP ${res.status}.`, res.status);
  }
  const apiError = res.data.error as { code?: string; info?: string } | undefined;
  if (apiError?.code) {
    const msg =
      apiError.code === 'cirrussearch-too-busy-error'
        ? 'Wikimedia Commons search is temporarily busy — try again in a moment.'
        : apiError.info || `Wikimedia Commons error (${apiError.code}).`;
    throw new NetworkError(msg, 503);
  }

  const queryObj = res.data.query as { pages?: Record<string, Record<string, unknown>> } | undefined;
  const pages = Object.values(queryObj?.pages || {});
  const out: MediaItem[] = [];

  for (const page of pages) {
    const infoList = page.imageinfo as Array<Record<string, unknown>> | undefined;
    const info = infoList?.[0];
    if (!info) continue;

    const mime = asString(info.mime).toLowerCase();
    if (kind === 'image' && !ALLOWED_IMAGE_MIMES.has(mime)) continue;
    if (kind === 'music' && !ALLOWED_AUDIO_MIMES.has(mime)) continue;

    const rawUrl = asString(info.url);
    if (!rawUrl || !rawUrl.startsWith('http')) continue;
    const downloadUrl = stripTrackingQuery(rawUrl);
    const thumbRaw = asString(info.thumburl);
    const previewUrl = thumbRaw ? stripTrackingQuery(thumbRaw) : downloadUrl;

    const ext = (info.extmetadata || {}) as Record<string, { value?: string }>;
    const license = stripTags(ext.LicenseShortName?.value) || stripTags(ext.UsageTerms?.value);
    const licenseUrl = stripTags(ext.LicenseUrl?.value) || undefined;
    const creator = stripTags(ext.Artist?.value) || 'Wikimedia contributor';
    const description = stripTags(ext.ImageDescription?.value).slice(0, 320);
    const date = stripTags(ext.DateTimeOriginal?.value).slice(0, 40) || undefined;
    const title = cleanFileTitle(asString(page.title)) || 'Untitled';
    const sourcePageUrl =
      asString(info.descriptionurl) ||
      `https://commons.wikimedia.org/wiki/${encodeURIComponent(asString(page.title))}`;

    out.push({
      id: `wm-${asString(page.pageid) || downloadUrl}`,
      kind,
      provider: 'wikimedia',
      title,
      creator: creator.slice(0, 80),
      license: license || 'Unknown',
      licenseTier: classifyLicense(license, licenseUrl),
      licenseUrl,
      sourcePageUrl,
      previewUrl: kind === 'image' ? previewUrl : undefined,
      downloadUrl,
      mimeType: mime,
      format: extFromMime(mime, kind === 'image' ? 'jpg' : 'ogg'),
      width: asNumber(info.width),
      height: asNumber(info.height),
      fileSizeBytes: asNumber(info.size),
      durationSec: asNumber(info.duration),
      description,
      date,
    });
  }

  return out;
}

async function searchCleveland(query: string, limit: number): Promise<MediaItem[]> {
  const params = new URLSearchParams({
    q: query,
    has_image: '1',
    cc0: '1',
    limit: String(Math.min(20, limit * 2)),
  });

  const res = await fetchJsonWithRetry({
    method: 'GET',
    url: `https://openaccess-api.clevelandart.org/api/artworks/?${params.toString()}`,
    timeoutMs: TIMEOUT_MS,
  });
  if (res.status >= 400) {
    throw new NetworkError(`Cleveland Museum returned HTTP ${res.status}.`, res.status);
  }

  const rows = (res.data.data || []) as Array<Record<string, unknown>>;
  const out: MediaItem[] = [];

  for (const row of rows) {
    const images = row.images as
      | { web?: { url?: string; width?: number | string; height?: number | string; filesize?: number | string } }
      | undefined;
    const web = images?.web;
    if (!web?.url) continue;

    const creators = (row.creators || []) as Array<{ description?: string }>;
    const creator =
      creators.map((c) => c.description).filter(Boolean).join(', ') || 'Unknown artist';

    out.push({
      id: `cma-${asString(row.id) || web.url}`,
      kind: 'image',
      provider: 'cleveland',
      title: stripTags(asString(row.title)) || 'Untitled artwork',
      creator: creator.slice(0, 80),
      license: 'CC0 Public Domain',
      licenseTier: 'cc0-pd',
      licenseUrl: 'https://creativecommons.org/publicdomain/zero/1.0/',
      sourcePageUrl: asString(row.url) || 'https://www.clevelandart.org/art/collection',
      previewUrl: web.url,
      downloadUrl: web.url,
      mimeType: 'image/jpeg',
      format: 'jpg',
      width: asNumber(web.width),
      height: asNumber(web.height),
      fileSizeBytes: asNumber(web.filesize),
      date: asString(row.creation_date) || undefined,
      description: stripTags(asString(row.tombstone)).slice(0, 280),
    });
  }

  return out;
}

async function searchNasa(query: string, limit: number): Promise<MediaItem[]> {
  const params = new URLSearchParams({
    q: query,
    media_type: 'image',
    page_size: String(Math.min(20, limit * 2)),
  });

  const res = await fetchJsonWithRetry({
    method: 'GET',
    url: `https://images-api.nasa.gov/search?${params.toString()}`,
    timeoutMs: TIMEOUT_MS,
  });
  if (res.status >= 400) {
    throw new NetworkError(`NASA Image Library returned HTTP ${res.status}.`, res.status);
  }

  const col = res.data.collection as { items?: Array<Record<string, unknown>> } | undefined;
  const items = col?.items || [];
  const out: MediaItem[] = [];

  for (const entry of items) {
    const dataArr = entry.data as Array<Record<string, unknown>> | undefined;
    const linksArr = entry.links as Array<Record<string, unknown>> | undefined;
    const meta = dataArr?.[0];
    const link = linksArr?.find((l) => asString(l.render) === 'image' && asString(l.href));
    if (!meta || !link) continue;

    const href = asString(link.href);
    const nasaId = asString(meta.nasa_id) || href;
    const keywords = Array.isArray(meta.keywords)
      ? meta.keywords.filter((k): k is string => typeof k === 'string')
      : [];

    out.push({
      id: `nasa-${nasaId}`,
      kind: 'image',
      provider: 'nasa',
      title: stripTags(asString(meta.title)) || nasaId,
      creator: asString(meta.photographer) || asString(meta.center) || 'NASA',
      license: 'Public Domain (NASA)',
      licenseTier: 'cc0-pd',
      licenseUrl: 'https://www.nasa.gov/nasa-brand-center/images-and-media/',
      sourcePageUrl: `https://images.nasa.gov/details/${encodeURIComponent(nasaId)}`,
      previewUrl: href,
      downloadUrl: href,
      mimeType: 'image/jpeg',
      format: 'jpg',
      date: asString(meta.date_created).slice(0, 10) || undefined,
      description: stripTags(asString(meta.description)).slice(0, 300),
      tags: keywords,
    });
  }

  return out;
}

async function searchOpenverse(
  query: string,
  kind: MediaKind,
  licenseFilter: MediaLicenseFilter,
  limit: number
): Promise<MediaItem[]> {
  const endpoint =
    kind === 'image'
      ? 'https://api.openverse.org/v1/images/'
      : 'https://api.openverse.org/v1/audio/';
  const params = new URLSearchParams({
    q: query,
    license: openverseLicenseParam(licenseFilter),
    page_size: String(Math.min(20, limit * 2)),
  });

  const res = await fetchJsonWithRetry({
    method: 'GET',
    url: `${endpoint}?${params.toString()}`,
    timeoutMs: TIMEOUT_MS,
  });

  if (res.status === 429) {
    throw new NetworkError(
      'Openverse anonymous rate limit reached — other free sources returned normally.',
      429
    );
  }
  if (res.status >= 400) {
    throw new NetworkError(`Openverse returned HTTP ${res.status}.`, res.status);
  }

  const rows = (res.data.results || []) as Array<Record<string, unknown>>;
  const out: MediaItem[] = [];

  for (const row of rows) {
    const rawUrl = asString(row.url);
    if (!rawUrl || !rawUrl.startsWith('http')) continue;
    const filetype = asString(row.filetype).toLowerCase();
    // Skip SVG or unsupported formats for safe binary stripping & display
    if (kind === 'image' && filetype === 'svg') continue;

    const licenseCode = asString(row.license).toUpperCase();
    const licenseUrl = asString(row.license_url) || undefined;
    const licenseLabel = licenseCode
      ? licenseCode === 'PDM'
        ? 'Public Domain Mark'
        : licenseCode === 'CC0'
          ? 'CC0 Public Domain'
          : `CC ${licenseCode}`
      : 'Unknown';

    const tagObjs = (row.tags || []) as Array<{ name?: string }>;
    const tags = tagObjs.map((t) => t.name || '').filter(Boolean);
    const durMs = asNumber(row.duration);

    out.push({
      id: `ov-${asString(row.id) || rawUrl}`,
      kind,
      provider: 'openverse',
      title: stripTags(asString(row.title)) || 'Untitled',
      creator: asString(row.creator) || asString(row.source) || 'Openverse contributor',
      license: licenseLabel,
      licenseTier: classifyLicense(licenseLabel, licenseUrl),
      licenseUrl,
      sourcePageUrl: asString(row.foreign_landing_url) || rawUrl,
      previewUrl: kind === 'image' ? asString(row.thumbnail) || rawUrl : undefined,
      downloadUrl: rawUrl,
      format: filetype || (kind === 'image' ? 'jpg' : 'mp3'),
      width: asNumber(row.width),
      height: asNumber(row.height),
      durationSec: durMs ? durMs / 1000 : undefined,
      fileSizeBytes: asNumber(row.filesize),
      tags,
      description: `Source: ${asString(row.source) || 'open catalog'}`,
    });
  }

  return out;
}

async function searchCcMixter(query: string, limit: number): Promise<MediaItem[]> {
  const params = new URLSearchParams({
    f: 'json',
    limit: String(Math.min(20, limit * 2)),
    search: query,
  });

  const res = await fetchJsonWithRetry({
    method: 'GET',
    url: `https://ccmixter.org/api/query?${params.toString()}`,
    timeoutMs: TIMEOUT_MS,
    headers: { Referer: 'https://ccmixter.org/' },
  });
  if (res.status >= 400) {
    throw new NetworkError(`ccMixter returned HTTP ${res.status}.`, res.status);
  }

  const rows = ((res.data._array as Array<Record<string, unknown>>) || []) as Array<
    Record<string, unknown>
  >;
  const out: MediaItem[] = [];

  for (const row of rows) {
    const files = (row.files || []) as Array<Record<string, unknown>>;
    const preferred =
      files.find((f) => asString(f.file_name).toLowerCase().endsWith('.mp3')) ||
      files.find((f) => asString(f.file_name).toLowerCase().endsWith('.flac')) ||
      files.find((f) => asString(f.file_name).toLowerCase().endsWith('.ogg')) ||
      files[0];

    const downloadUrl = asString(preferred?.download_url);
    if (!downloadUrl || !downloadUrl.startsWith('http')) continue;

    const fileName = asString(preferred?.file_name).toLowerCase();
    const extMatch = fileName.match(/\.(mp3|flac|ogg|wav)$/);
    const format = extMatch ? extMatch[1] : 'mp3';

    const rawTags = asString(row.upload_tags);
    const tags = rawTags
      .split(',')
      .map((t) => t.trim())
      .filter(Boolean);

    const licenseName = asString(row.license_name) || 'Creative Commons';
    const licenseUrl = asString(row.license_url) || undefined;
    const formatInfo = (preferred?.file_format_info || {}) as Record<string, unknown>;
    const rawPs = asString(formatInfo.ps);
    let durationSec: number | undefined;
    const durMatch = rawPs.match(/(\d+):(\d{2})/);
    if (durMatch) {
      durationSec = Number(durMatch[1]) * 60 + Number(durMatch[2]);
    }

    out.push({
      id: `ccm-${asString(row.upload_id) || downloadUrl}`,
      kind: 'music',
      provider: 'ccmixter',
      title: stripTags(asString(row.upload_name)) || 'Untitled track',
      creator:
        asString(row.user_real_name) || asString(row.user_name) || 'ccMixter artist',
      license: licenseName,
      licenseTier: classifyLicense(licenseName, licenseUrl),
      licenseUrl,
      sourcePageUrl: asString(row.file_page_url) || 'https://ccmixter.org/',
      downloadUrl,
      mimeType:
        format === 'flac' ? 'audio/flac' : format === 'ogg' ? 'audio/ogg' : 'audio/mpeg',
      format,
      fileSizeBytes: asNumber(preferred?.file_rawsize),
      durationSec,
      tags,
      date: asString(row.upload_date_format) || undefined,
    });
  }

  return out;
}

async function searchInternetArchiveMusic(query: string, limit: number): Promise<MediaItem[]> {
  const safeQuery = query.replace(/[()]/g, ' ').trim();
  const lucene = `(${safeQuery}) AND mediatype:audio AND (collection:audio_music OR collection:opensource_audio OR collection:jamendo OR collection:musopen) AND licenseurl:http*`;
  const params = new URLSearchParams({
    q: lucene,
    'sort[]': 'downloads desc',
    rows: String(Math.min(20, limit * 2)),
    output: 'json',
  });
  for (const field of ['identifier', 'title', 'creator', 'licenseurl', 'date', 'subject']) {
    params.append('fl[]', field);
  }

  const res = await fetchJsonWithRetry({
    method: 'GET',
    url: `https://archive.org/advancedsearch.php?${params.toString()}`,
    timeoutMs: TIMEOUT_MS,
  });
  if (res.status >= 400) {
    throw new NetworkError(`Internet Archive returned HTTP ${res.status}.`, res.status);
  }

  const responseObj = res.data.response as { docs?: Array<Record<string, unknown>> } | undefined;
  const docs = responseObj?.docs || [];
  const out: MediaItem[] = [];

  for (const doc of docs) {
    const id = asString(doc.identifier);
    if (!id) continue;
    const licenseUrl = asString(doc.licenseurl) || undefined;
    const tier = classifyLicense('', licenseUrl);
    const licenseLabel =
      tier === 'cc0-pd'
        ? 'Public Domain / CC0'
        : licenseUrl?.includes('/by/')
          ? 'CC BY'
          : licenseUrl?.includes('creativecommons')
            ? 'Creative Commons'
            : 'Unknown';

    const subject = doc.subject;
    const tags = Array.isArray(subject)
      ? subject.filter((s): s is string => typeof s === 'string')
      : typeof subject === 'string'
        ? subject.split(';').map((s) => s.trim())
        : [];

    out.push({
      id: `ia-${id}`,
      kind: 'music',
      provider: 'internet-archive',
      title: stripTags(asString(doc.title)) || id,
      creator: asString(doc.creator) || 'Internet Archive contributor',
      license: licenseLabel,
      licenseTier: tier,
      licenseUrl,
      sourcePageUrl: `https://archive.org/details/${encodeURIComponent(id)}`,
      downloadUrl: `https://archive.org/details/${encodeURIComponent(id)}`,
      needsResolve: true,
      resolveId: id,
      format: 'mp3',
      date: asString(doc.date).slice(0, 10) || undefined,
      tags,
    });
  }

  return out;
}

/**
 * Resolves an Internet Archive audio item identifier to its best direct MP3/OGG/FLAC URL.
 */
export async function resolveInternetArchiveAudio(identifier: string): Promise<MediaResolveResult> {
  const safeId = identifier.trim();
  if (!safeId || !/^[A-Za-z0-9._-]+$/.test(safeId)) {
    throw new NetworkError('Invalid Internet Archive identifier.', 400);
  }

  const cached = resolveCache.get(safeId);
  if (cached && Date.now() - cached.at < RESOLVE_CACHE_TTL_MS) {
    return cached.value;
  }

  const res = await fetchJsonWithRetry({
    method: 'GET',
    url: `https://archive.org/metadata/${encodeURIComponent(safeId)}`,
    timeoutMs: TIMEOUT_MS,
  });
  if (res.status >= 400) {
    throw new NetworkError(`Internet Archive metadata returned HTTP ${res.status}.`, res.status);
  }

  const files = (res.data.files || []) as Array<Record<string, unknown>>;
  const candidates = files
    .filter((f) => {
      const name = asString(f.name).toLowerCase();
      if (!/\.(mp3|ogg|flac|wav)$/.test(name)) return false;
      const size = asNumber(f.size) ?? 0;
      return size === 0 || size <= MAX_DOWNLOAD_BYTES;
    })
    .map((f) => {
      const name = asString(f.name);
      const lower = name.toLowerCase();
      const format = lower.endsWith('.mp3')
        ? 'mp3'
        : lower.endsWith('.ogg')
          ? 'ogg'
          : lower.endsWith('.flac')
            ? 'flac'
            : 'wav';
      const priority =
        (f.source === 'original' ? 10 : 0) +
        (format === 'mp3' ? 5 : format === 'ogg' ? 3 : format === 'flac' ? 2 : 1);
      return {
        name,
        format,
        size: asNumber(f.size),
        duration: asNumber(f.length),
        priority,
      };
    })
    .sort((a, b) => b.priority - a.priority);

  const chosen = candidates[0];
  if (!chosen) {
    throw new NetworkError(
      'No direct audio file under 25 MB found in this Internet Archive item.',
      404
    );
  }

  const encodedPath = chosen.name
    .split('/')
    .map((seg) => encodeURIComponent(seg))
    .join('/');
  const mimeType =
    chosen.format === 'mp3'
      ? 'audio/mpeg'
      : chosen.format === 'ogg'
        ? 'audio/ogg'
        : chosen.format === 'flac'
          ? 'audio/flac'
          : 'audio/wav';

  const result: MediaResolveResult = {
    id: safeId,
    downloadUrl: `https://archive.org/download/${encodeURIComponent(safeId)}/${encodedPath}`,
    format: chosen.format,
    mimeType,
    fileSizeBytes: chosen.size,
    durationSec: chosen.duration,
    fileName: chosen.name.split('/').pop() || `${safeId}.${chosen.format}`,
  };

  if (resolveCache.size >= RESOLVE_CACHE_MAX) {
    const oldest = resolveCache.keys().next().value;
    if (oldest) resolveCache.delete(oldest);
  }
  resolveCache.set(safeId, { at: Date.now(), value: result });
  return result;
}

export async function runMediaSearch(input: MediaSearchRequestInput): Promise<MediaSearchPayload> {
  const kind = input.kind;
  const query = input.query.trim();
  const licenseFilter: MediaLicenseFilter = input.licenseFilter || 'free-commercial';
  const maxPerProvider = Math.min(20, Math.max(4, input.maxResults ?? 10));

  const defaults = DEFAULT_MEDIA_PROVIDERS[kind];
  const requested: MediaProviderId[] =
    input.providers && input.providers.length > 0
      ? input.providers.filter((id) => defaults.includes(id))
      : defaults;
  const activeProviders = requested.length > 0 ? requested : defaults;

  const errors: MediaProviderError[] = [];
  const rawItems: MediaItem[] = [];

  await Promise.all(
    activeProviders.map(async (provider) => {
      try {
        let items: MediaItem[] = [];
        if (provider === 'wikimedia') {
          items = await searchWikimedia(query, kind, maxPerProvider);
        } else if (provider === 'cleveland' && kind === 'image') {
          items = await searchCleveland(query, maxPerProvider);
        } else if (provider === 'nasa' && kind === 'image') {
          items = await searchNasa(query, maxPerProvider);
        } else if (provider === 'openverse') {
          items = await searchOpenverse(query, kind, licenseFilter, maxPerProvider);
        } else if (provider === 'ccmixter' && kind === 'music') {
          items = await searchCcMixter(query, maxPerProvider);
        } else if (provider === 'internet-archive' && kind === 'music') {
          items = await searchInternetArchiveMusic(query, maxPerProvider);
        }
        rawItems.push(...items);
      } catch (err) {
        const message = err instanceof Error ? err.message : 'Provider request failed.';
        const status = err instanceof NetworkError ? err.status : null;
        errors.push({ provider, error: message, status });
      }
    })
  );

  // Deduplicate, enforce non-AI filter, and enforce license filter
  const seenUrls = new Set<string>();
  const kept: MediaItem[] = [];
  let filteredOutAi = 0;
  let filteredOutLicense = 0;

  for (const item of rawItems) {
    const key = item.downloadUrl.toLowerCase();
    if (seenUrls.has(key)) continue;
    seenUrls.add(key);

    if (isLikelyAiGenerated(item)) {
      filteredOutAi += 1;
      continue;
    }

    if (!licenseMatchesFilter(item.licenseTier, licenseFilter)) {
      filteredOutLicense += 1;
      continue;
    }

    kept.push(item);
  }

  // Round-robin interleave across providers so every source appears near the top
  const buckets = new Map<MediaProviderId, MediaItem[]>();
  for (const item of kept) {
    const list = buckets.get(item.provider) || [];
    list.push(item);
    buckets.set(item.provider, list);
  }

  const interleaved: MediaItem[] = [];
  const cap = maxPerProvider * activeProviders.length;
  let round = 0;
  let added = true;
  while (added && interleaved.length < cap) {
    added = false;
    for (const pid of activeProviders) {
      const list = buckets.get(pid);
      if (list && round < list.length) {
        interleaved.push(list[round]);
        added = true;
      }
    }
    round += 1;
  }

  return {
    kind,
    query,
    licenseFilter,
    ranAt: new Date().toISOString(),
    providers: activeProviders,
    items: interleaved,
    errors,
    filteredOutAi,
    filteredOutLicense,
  };
}
