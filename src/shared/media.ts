import type {
  MediaItem,
  MediaKind,
  MediaLicenseFilter,
  MediaProviderId,
  MediaProviderMeta,
} from './types.ts';

export const ALLOWED_IMAGE_MIMES = [
  'image/jpeg',
  'image/png',
  'image/webp',
  'image/gif',
] as const;

export const ALLOWED_AUDIO_MIMES = [
  'audio/mpeg',
  'audio/mp3',
  'audio/ogg',
  'application/ogg',
  'audio/flac',
  'audio/x-flac',
  'audio/wav',
  'audio/x-wav',
] as const;

export const ALLOWED_AUDIO_DOWNLOAD_MIMES = [
  ...ALLOWED_AUDIO_MIMES,
  'application/octet-stream',
] as const;

export const MIME_BY_MEDIA_FORMAT: Record<string, string> = {
  jpeg: 'image/jpeg',
  jpg: 'image/jpeg',
  png: 'image/png',
  webp: 'image/webp',
  gif: 'image/gif',
  mp3: 'audio/mpeg',
  flac: 'audio/flac',
  ogg: 'audio/ogg',
  wav: 'audio/wav',
};

export function extFromMime(mime: string, fallback: string): string {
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

export const MEDIA_PROVIDERS: readonly MediaProviderMeta[] = [
  {
    id: 'wikimedia',
    label: 'Wikimedia Commons',
    supportedKinds: ['image', 'music'],
    licenseSummary: 'Public domain & CC',
    summary: 'Human-captured photography, illustrations, classical recordings, and field audio.',
    docsUrl: 'https://commons.wikimedia.org/',
  },
  {
    id: 'cleveland',
    label: 'Cleveland Museum',
    supportedKinds: ['image'],
    licenseSummary: 'CC0 Public Domain',
    summary: 'Open-access paintings, prints, sculpture, and archival photography with direct JPEG files.',
    docsUrl: 'https://openaccess-api.clevelandart.org/',
  },
  {
    id: 'nasa',
    label: 'NASA Library',
    supportedKinds: ['image'],
    licenseSummary: 'US Public Domain',
    summary: 'Authentic space, Earth, astronomy, and aviation photography from NASA missions.',
    docsUrl: 'https://images.nasa.gov/',
  },
  {
    id: 'ccmixter',
    label: 'ccMixter',
    supportedKinds: ['music'],
    licenseSummary: 'CC-BY / CC0 / CC-NC',
    summary: 'Human musicians publishing stems, instrumentals, and full MP3/FLAC songs.',
    docsUrl: 'https://ccmixter.org/',
  },
  {
    id: 'internet-archive',
    label: 'Internet Archive',
    supportedKinds: ['music'],
    licenseSummary: 'Public domain & CC',
    summary: 'Open audio collections, classical archives, and Creative Commons releases.',
    docsUrl: 'https://archive.org/details/audio',
  },
  {
    id: 'openverse',
    label: 'Openverse',
    supportedKinds: ['image', 'music'],
    licenseSummary: 'CC0, PDM & CC-BY',
    summary: 'Cross-catalog search over Flickr, Freesound, Wikimedia, and open museums.',
    docsUrl: 'https://openverse.org/',
  },
];

export const MEDIA_PROVIDER_IDS: readonly MediaProviderId[] = MEDIA_PROVIDERS.map((p) => p.id);

export const DEFAULT_MEDIA_PROVIDERS: Record<MediaKind, MediaProviderId[]> = {
  image: ['wikimedia', 'cleveland', 'nasa', 'openverse'],
  music: ['ccmixter', 'internet-archive', 'wikimedia', 'openverse'],
};

export function listMediaProvidersForKind(kind: MediaKind): MediaProviderMeta[] {
  return MEDIA_PROVIDERS.filter((p) => p.supportedKinds.includes(kind));
}

export function getMediaProviderLabel(id: MediaProviderId): string {
  return MEDIA_PROVIDERS.find((p) => p.id === id)?.label || id;
}

const AI_INDICATOR_PATTERNS: readonly RegExp[] = [
  /\bai[-_\s]?(?:generated|art|artwork|image|photo|illustration|music|audio|track|song|voice|vocals|cover|render|created|made|composed)\b/i,
  /\b(?:generated|created|made|composed|produced)\s+(?:by|with|using)\s+(?:an?\s+)?ai\b/i,
  /\b(?:midjourney|stable\s*diffusion|dall[-_\s]?e\d?|dalle\d?|sdxl|suno(?:\s+ai)?|udio(?:\s+ai)?|adobe\s+firefly|leonardo\.?ai|ideogram|runwayml|flux\.1|dreamstudio|craiyon|nightcafe|bing\s+image\s+creator|gemini\s+imagen|musicgen|audiocraft|boomy|aiva\s+ai|soundraw|mubert)\b/i,
  /\b(?:text[-_\s]to[-_\s](?:image|audio|music)|generative\s+ai|synthetic\s+(?:media|image|audio|music)|neural\s+style\s+transfer)\b/i,
];

/**
 * Returns true if an item's text metadata strongly indicates AI generation.
 * Used as a hard filter so results remain authentic non-AI human works.
 */
export function isLikelyAiGenerated(item: Pick<MediaItem, 'title' | 'creator' | 'description' | 'tags'>): boolean {
  const haystack = [
    item.title,
    item.creator,
    item.description || '',
    ...(item.tags || []),
  ]
    .join(' ')
    .slice(0, 4000);
  if (!haystack.trim()) return false;
  return AI_INDICATOR_PATTERNS.some((re) => re.test(haystack));
}

/**
 * Normalizes a license string or URL into a license tier used for filtering.
 * Uses word boundaries so terms like "license", "and", or "USA" never misclassify.
 */
export function classifyLicense(
  label: string | undefined,
  url: string | undefined
): MediaItem['licenseTier'] {
  const text = `${label || ''} ${url || ''}`.toLowerCase();
  if (!text.trim()) return 'unknown';

  if (
    text.includes('public domain') ||
    text.includes('publicdomain') ||
    /\bpdm\b/.test(text) ||
    /\bcc0\b/.test(text) ||
    text.includes('cc-zero') ||
    text.includes('/zero/') ||
    text.includes('no known copyright') ||
    text.includes('us government') ||
    /\bnasa\b/.test(text)
  ) {
    return 'cc0-pd';
  }

  if (/\b(?:nc|by-nc|non-?commercial)\b/.test(text)) {
    return 'cc-nc-sa';
  }

  if (/\b(?:nd|by-nd|no-?deriv(?:ative)?s?)\b/.test(text)) {
    return 'cc-nc-sa';
  }

  if (/\b(?:sa|by-sa|share-?alike)\b/.test(text)) {
    return 'cc-nc-sa';
  }

  if (
    /\b(?:cc[- ]by|by\/\d(?:\.\d)?|attribution)\b/.test(text) ||
    text.includes('/licenses/by/')
  ) {
    return 'cc-by';
  }

  if (text.includes('creativecommons') || /\bcc\s/.test(text)) {
    return 'cc-nc-sa';
  }

  return 'unknown';
}

export function licenseMatchesFilter(
  tier: MediaItem['licenseTier'],
  filter: MediaLicenseFilter
): boolean {
  if (tier === 'unknown') return false;
  if (filter === 'cc0-pd') return tier === 'cc0-pd';
  if (filter === 'free-commercial') return tier === 'cc0-pd' || tier === 'cc-by';
  return true;
}

export function formatBytes(bytes: number | undefined): string {
  if (!bytes || !Number.isFinite(bytes) || bytes <= 0) return '—';
  if (bytes < 1024) return `${Math.round(bytes)} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

export function formatDuration(seconds: number | undefined): string {
  if (!seconds || !Number.isFinite(seconds) || seconds <= 0) return '—';
  const total = Math.round(seconds);
  const mins = Math.floor(total / 60);
  const secs = total % 60;
  return `${mins}:${String(secs).padStart(2, '0')}`;
}

export function sanitizeDownloadFilename(title: string, ext: string): string {
  const safeExt = ext.replace(/[^a-z0-9]/gi, '').toLowerCase() || 'bin';
  const stem = title
    .toLowerCase()
    .replace(/^file:/i, '')
    .replace(/\.[a-z0-9]{2,5}$/i, '')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 64);
  return `${stem || 'media'}.${safeExt}`;
}

export function buildMediaDownloadUrl(item: MediaItem, overrideUrl?: string, overrideFormat?: string): string {
  const target = overrideUrl || item.downloadUrl;
  const ext =
    overrideFormat ||
    item.format ||
    (item.kind === 'image' ? 'jpg' : 'mp3');
  const filename = sanitizeDownloadFilename(item.title, ext);
  const params = new URLSearchParams({
    url: target,
    filename,
    kind: item.kind,
  });
  return `/api/media/download?${params.toString()}`;
}

export function buildMediaPreviewUrl(url: string, kind: MediaKind): string {
  const params = new URLSearchParams({ url, kind });
  return `/api/media/stream?${params.toString()}`;
}
