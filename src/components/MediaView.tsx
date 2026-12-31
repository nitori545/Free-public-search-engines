import { useCallback, useEffect, useMemo, useRef, useState, type FormEvent } from 'react';
import {
  Check,
  Download,
  ExternalLink,
  Image as ImageIcon,
  Loader2,
  Music,
  Pause,
  Play,
  Search,
  Volume2,
  X,
} from 'lucide-react';
import {
  DEFAULT_MEDIA_PROVIDERS,
  buildMediaDownloadUrl,
  buildMediaPreviewUrl,
  formatBytes,
  formatDuration,
  getMediaProviderLabel,
  listMediaProvidersForKind,
  sanitizeDownloadFilename,
} from '../shared/media.ts';
import type {
  MediaItem,
  MediaKind,
  MediaLicenseFilter,
  MediaProviderId,
  MediaResolveResult,
  MediaSearchPayload,
} from '../shared/types.ts';
import { safeHref } from '../shared/url.ts';
import type { ToastTone } from './Toast.tsx';

interface MediaViewProps {
  kind: MediaKind;
  result: MediaSearchPayload | null;
  onResultChange: (payload: MediaSearchPayload | null) => void;
  onToast: (message: string, tone?: ToastTone) => void;
}

interface CleanDownloadStatus {
  state: 'downloading' | 'done' | 'error';
  message: string;
}

const SUGGESTIONS: Record<MediaKind, string[]> = {
  image: ['Landscape', 'Deep space', 'Botanical', 'Architecture'],
  music: ['Piano', 'Ambient', 'Acoustic guitar', 'Classical'],
};

const LICENSE_OPTIONS: Array<{ id: MediaLicenseFilter; label: string }> = [
  { id: 'free-commercial', label: 'PD / CC0 / CC-BY' },
  { id: 'cc0-pd', label: 'CC0 & Public Domain' },
  { id: 'all-cc', label: 'All Creative Commons' },
];

export function MediaView({ kind, result, onResultChange, onToast }: MediaViewProps) {
  const availableProviders = useMemo(() => listMediaProvidersForKind(kind), [kind]);
  const [query, setQuery] = useState(result?.kind === kind ? result.query : '');
  const [licenseFilter, setLicenseFilter] = useState<MediaLicenseFilter>(
    result?.kind === kind ? result.licenseFilter : 'free-commercial'
  );
  const [selectedProviders, setSelectedProviders] = useState<MediaProviderId[]>(
    DEFAULT_MEDIA_PROVIDERS[kind]
  );
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [brokenImages, setBrokenImages] = useState<Record<string, boolean>>({});
  const [downloadStatus, setDownloadStatus] = useState<Record<string, CleanDownloadStatus>>({});
  const [resolvedMap, setResolvedMap] = useState<Record<string, MediaResolveResult>>({});
  const [resolvingId, setResolvingId] = useState<string | null>(null);

  // Lightbox (image mode)
  const [lightboxItem, setLightboxItem] = useState<MediaItem | null>(null);

  // Audio player (music mode)
  const audioRef = useRef<HTMLAudioElement | null>(null);
  const [activeTrack, setActiveTrack] = useState<{ item: MediaItem; streamUrl: string } | null>(
    null
  );
  const [isPlaying, setIsPlaying] = useState(false);
  const [currentTime, setCurrentTime] = useState(0);
  const [duration, setDuration] = useState(0);

  // Reset transient state when switching between Images and Music mode
  useEffect(() => {
    setSelectedProviders(DEFAULT_MEDIA_PROVIDERS[kind]);
    setError(null);
    setLightboxItem(null);
    setBrokenImages({});
    if (result?.kind === kind) {
      setQuery(result.query);
      setLicenseFilter(result.licenseFilter);
    } else {
      setQuery('');
    }
    if (kind !== 'music') {
      audioRef.current?.pause();
      setActiveTrack(null);
      setIsPlaying(false);
    }
  }, [kind, result?.kind]);

  // Close lightbox on Escape
  useEffect(() => {
    if (!lightboxItem) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setLightboxItem(null);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [lightboxItem]);

  const toggleProvider = (id: MediaProviderId) => {
    setSelectedProviders((prev) => {
      if (prev.includes(id)) {
        if (prev.length === 1) return prev; // Keep at least one source active
        return prev.filter((p) => p !== id);
      }
      return [...prev, id];
    });
  };

  const executeSearch = useCallback(
    async (rawQuery: string, overrideLicense?: MediaLicenseFilter) => {
      const trimmed = rawQuery.trim();
      if (!trimmed) return;
      setLoading(true);
      setError(null);
      setBrokenImages({});
      try {
        const res = await fetch('/api/media/search', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            kind,
            query: trimmed,
            providers: selectedProviders,
            licenseFilter: overrideLicense || licenseFilter,
            maxResults: 12,
          }),
        });
        const data = await res.json();
        if (!res.ok) {
          throw new Error(data.error || `Search failed (HTTP ${res.status}).`);
        }
        onResultChange(data as MediaSearchPayload);
      } catch (err) {
        const msg = err instanceof Error ? err.message : 'Unable to run media search.';
        setError(msg);
      } finally {
        setLoading(false);
      }
    },
    [kind, selectedProviders, licenseFilter, onResultChange]
  );

  const handleSubmit = (e: FormEvent) => {
    e.preventDefault();
    void executeSearch(query);
  };

  const resolveItemIfNeeded = useCallback(
    async (item: MediaItem): Promise<{ url: string; format: string }> => {
      if (!item.needsResolve || !item.resolveId) {
        return { url: item.downloadUrl, format: item.format || (kind === 'image' ? 'jpg' : 'mp3') };
      }
      const existing = resolvedMap[item.id];
      if (existing) {
        return { url: existing.downloadUrl, format: existing.format };
      }
      setResolvingId(item.id);
      try {
        const res = await fetch(`/api/media/resolve?id=${encodeURIComponent(item.resolveId)}`);
        const data = await res.json();
        if (!res.ok) {
          throw new Error(data.error || 'Could not resolve direct audio file.');
        }
        const resolved = data as MediaResolveResult;
        setResolvedMap((prev) => ({ ...prev, [item.id]: resolved }));
        return { url: resolved.downloadUrl, format: resolved.format };
      } finally {
        setResolvingId(null);
      }
    },
    [kind, resolvedMap]
  );

  const handleCleanDownload = useCallback(
    async (item: MediaItem) => {
      setDownloadStatus((prev) => ({
        ...prev,
        [item.id]: { state: 'downloading', message: 'Stripping metadata...' },
      }));

      try {
        const target = await resolveItemIfNeeded(item);
        const downloadUrl = buildMediaDownloadUrl(item, target.url, target.format);
        const res = await fetch(downloadUrl);
        if (!res.ok) {
          let errMsg = `HTTP ${res.status}`;
          try {
            const errJson = await res.json();
            if (errJson.error) errMsg = errJson.error;
          } catch {
            // Keep default HTTP message
          }
          throw new Error(errMsg);
        }

        const stripped = res.headers.get('X-Metadata-Stripped') === 'true';
        const removedBytes = Number(res.headers.get('X-Metadata-Bytes-Removed') || '0');
        const removedTags = (res.headers.get('X-Metadata-Removed-Tags') || '')
          .split(',')
          .map((s) => s.trim())
          .filter(Boolean);
        const blob = await res.blob();

        const filename = sanitizeDownloadFilename(item.title, target.format);
        const objectUrl = URL.createObjectURL(blob);
        const anchor = document.createElement('a');
        anchor.href = objectUrl;
        anchor.download = filename;
        document.body.appendChild(anchor);
        anchor.click();
        anchor.remove();
        window.setTimeout(() => URL.revokeObjectURL(objectUrl), 1500);

        const summary = stripped
          ? `Stripped ${removedTags.slice(0, 3).join(', ')} (${formatBytes(removedBytes)})`
          : 'No embedded metadata found';

        setDownloadStatus((prev) => ({
          ...prev,
          [item.id]: { state: 'done', message: summary },
        }));
        onToast(`Downloaded ${filename} · ${summary}`, 'success');
      } catch (err) {
        const msg = err instanceof Error ? err.message : 'Download failed.';
        setDownloadStatus((prev) => ({
          ...prev,
          [item.id]: { state: 'error', message: msg },
        }));
        onToast(`Download failed: ${msg}`, 'error');
      }
    },
    [resolveItemIfNeeded, onToast]
  );

  const handleTogglePlay = useCallback(
    async (item: MediaItem) => {
      if (activeTrack?.item.id === item.id && audioRef.current) {
        if (isPlaying) {
          audioRef.current.pause();
        } else {
          void audioRef.current.play().catch(() => {
            onToast('Audio playback could not start.', 'error');
          });
        }
        return;
      }

      try {
        const target = await resolveItemIfNeeded(item);
        const streamUrl = buildMediaPreviewUrl(target.url, 'music');
        setCurrentTime(0);
        setDuration(item.durationSec || resolvedMap[item.id]?.durationSec || 0);
        setActiveTrack({ item, streamUrl });
      } catch (err) {
        const msg = err instanceof Error ? err.message : 'Could not load audio preview.';
        onToast(msg, 'error');
      }
    },
    [activeTrack, isPlaying, resolveItemIfNeeded, resolvedMap, onToast]
  );

  // Auto-play newly selected track
  useEffect(() => {
    if (!activeTrack || !audioRef.current) return;
    const el = audioRef.current;
    el.load();
    void el.play().catch(() => {
      setIsPlaying(false);
    });
  }, [activeTrack]);

  const activeResult = result?.kind === kind ? result : null;
  const items = activeResult?.items || [];

  return (
    <div className="space-y-5">
      {/* Controls */}
      <section className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-5 space-y-4">
        <form onSubmit={handleSubmit} className="flex flex-col sm:flex-row gap-2.5">
          <div className="relative flex-1 min-w-0">
            <Search
              className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 h-4 w-4 text-slate-400"
              aria-hidden="true"
            />
            <input
              type="text"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder={
                kind === 'image'
                  ? 'Search public domain & CC photos, art, space imagery...'
                  : 'Search free non-AI music, piano, ambient, classical, stems...'
              }
              aria-label={kind === 'image' ? 'Search license-free images' : 'Search license-free music'}
              className="w-full min-h-[42px] rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 pl-9 pr-3 py-2 text-sm text-slate-900 dark:text-slate-100 placeholder:text-slate-400 focus:border-[var(--accent)] focus:outline-none"
            />
          </div>
          <button
            type="submit"
            disabled={loading || !query.trim()}
            className="inline-flex min-h-[42px] items-center justify-center gap-2 rounded-lg bg-[var(--accent)] px-5 py-2 text-sm font-semibold text-[var(--accent-text)] hover:bg-[var(--accent-hover)] disabled:opacity-50 disabled:cursor-not-allowed transition-colors whitespace-nowrap shrink-0 cursor-pointer"
          >
            {loading ? (
              <>
                <Loader2 className="h-4 w-4 animate-spin" />
                Searching
              </>
            ) : (
              `Search ${kind === 'image' ? 'images' : 'music'}`
            )}
          </button>
        </form>

        {/* License filter + quick suggestions */}
        <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-3 pt-1">
          <div
            className="inline-flex flex-wrap items-center gap-1 rounded-lg bg-slate-100 dark:bg-slate-800 p-1"
            role="group"
            aria-label="License filter"
          >
            {LICENSE_OPTIONS.map((opt) => (
              <button
                key={opt.id}
                type="button"
                onClick={() => {
                  setLicenseFilter(opt.id);
                  if (query.trim() && activeResult) {
                    void executeSearch(query, opt.id);
                  }
                }}
                className={`min-h-[32px] rounded-md px-3 py-1 text-xs font-medium transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                  licenseFilter === opt.id
                    ? 'bg-white dark:bg-slate-900 text-slate-900 dark:text-slate-50 shadow-sm'
                    : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-100'
                }`}
              >
                {opt.label}
              </button>
            ))}
          </div>

          <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-slate-500 dark:text-slate-400">
            <span>Try:</span>
            {SUGGESTIONS[kind].map((term, idx) => (
              <span key={term} className="inline-flex items-center gap-2">
                {idx > 0 && <span aria-hidden="true">·</span>}
                <button
                  type="button"
                  onClick={() => {
                    setQuery(term);
                    void executeSearch(term);
                  }}
                  className="text-slate-700 dark:text-slate-300 hover:text-[var(--accent)] hover:underline whitespace-nowrap cursor-pointer"
                >
                  {term}
                </button>
              </span>
            ))}
          </div>
        </div>

        {/* Source toggles */}
        <div className="flex flex-wrap items-center gap-2 pt-2 border-t border-slate-100 dark:border-slate-800">
          <span className="text-xs text-slate-500 dark:text-slate-400 mr-1 whitespace-nowrap">
            Sources:
          </span>
          {availableProviders.map((prov) => {
            const active = selectedProviders.includes(prov.id);
            return (
              <button
                key={prov.id}
                type="button"
                onClick={() => toggleProvider(prov.id)}
                title={prov.summary}
                className={`min-h-[32px] rounded-md border px-2.5 py-1 text-xs font-medium transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                  active
                    ? 'border-[var(--accent)] bg-[var(--accent-subtle)] text-[var(--accent)]'
                    : 'border-slate-200 dark:border-slate-700 text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-100'
                }`}
              >
                {prov.label}
              </button>
            );
          })}
        </div>

        <p className="text-xs text-slate-500 dark:text-slate-400">
          Non-AI filter active · Direct downloads strip embedded metadata server-side (
          {kind === 'image' ? 'EXIF, XMP, IPTC, ICC, comments' : 'ID3, APEv2, Vorbis, Opus, cover art, WAV INFO'}
          ) with no site visit needed.
        </p>
      </section>

      {error && (
        <section
          role="alert"
          className="rounded-xl border border-rose-200 dark:border-rose-900 bg-rose-50 dark:bg-rose-950/40 px-5 py-3.5 text-sm text-rose-800 dark:text-rose-200"
        >
          {error}
        </section>
      )}

      {/* Summary & partial provider notices */}
      {activeResult && !loading && (
        <div className="space-y-2">
          <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-slate-500 dark:text-slate-400 px-1">
            <div className="flex flex-wrap items-center gap-x-2 tabular-nums">
              <span className="font-semibold text-slate-800 dark:text-slate-200">
                {items.length} {kind === 'image' ? 'images' : 'tracks'}
              </span>
              <span aria-hidden="true">·</span>
              <span>{activeResult.providers.length} sources queried</span>
              {activeResult.filteredOutAi > 0 && (
                <>
                  <span aria-hidden="true">·</span>
                  <span>{activeResult.filteredOutAi} AI-tagged excluded</span>
                </>
              )}
              {activeResult.filteredOutLicense > 0 && (
                <>
                  <span aria-hidden="true">·</span>
                  <span>{activeResult.filteredOutLicense} outside license filter</span>
                </>
              )}
            </div>
          </div>

          {activeResult.errors.length > 0 && (
            <div className="rounded-lg border border-amber-200 dark:border-amber-900/60 bg-amber-50 dark:bg-amber-950/30 px-4 py-2.5 text-xs text-amber-800 dark:text-amber-200 space-y-0.5">
              {activeResult.errors.map((e) => (
                <div key={e.provider}>
                  <span className="font-semibold">{getMediaProviderLabel(e.provider)}:</span>{' '}
                  {e.error}
                </div>
              ))}
            </div>
          )}
        </div>
      )}

      {/* Loading skeletons */}
      {loading && kind === 'image' && (
        <section className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-4" aria-busy="true">
          {Array.from({ length: 6 }).map((_, i) => (
            <div
              key={i}
              className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 overflow-hidden"
            >
              <div className="aspect-[4/3] bg-slate-100 dark:bg-slate-800 animate-pulse" />
              <div className="p-4 space-y-2">
                <div className="h-4 w-3/4 rounded bg-slate-100 dark:bg-slate-800 animate-pulse" />
                <div className="h-3 w-1/2 rounded bg-slate-100 dark:bg-slate-800 animate-pulse" />
              </div>
            </div>
          ))}
        </section>
      )}

      {loading && kind === 'music' && (
        <section
          className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 divide-y divide-slate-200 dark:divide-slate-800"
          aria-busy="true"
        >
          {Array.from({ length: 6 }).map((_, i) => (
            <div key={i} className="p-4 flex items-center gap-3">
              <div className="h-10 w-10 rounded-lg bg-slate-100 dark:bg-slate-800 animate-pulse shrink-0" />
              <div className="flex-1 space-y-2">
                <div className="h-4 w-2/5 rounded bg-slate-100 dark:bg-slate-800 animate-pulse" />
                <div className="h-3 w-1/3 rounded bg-slate-100 dark:bg-slate-800 animate-pulse" />
              </div>
            </div>
          ))}
        </section>
      )}

      {/* Empty state */}
      {!loading && !activeResult && (
        <section className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-10 text-center space-y-2">
          <div className="mx-auto flex h-10 w-10 items-center justify-center rounded-lg bg-slate-100 dark:bg-slate-800 text-slate-500 dark:text-slate-400">
            {kind === 'image' ? <ImageIcon className="h-5 w-5" /> : <Music className="h-5 w-5" />}
          </div>
          <h3 className="text-base font-semibold text-slate-900 dark:text-slate-100">
            {kind === 'image' ? 'Search license-free images' : 'Search license-free music'}
          </h3>
          <p className="text-sm text-slate-600 dark:text-slate-400 max-w-md mx-auto">
            {kind === 'image'
              ? 'Pull authentic photography, museum paintings, and space imagery from Wikimedia Commons, Cleveland Museum (CC0), NASA, and Openverse. Download directly with EXIF, XMP, and IPTC stripped.'
              : 'Find human-made tracks, instrumentals, and recordings from ccMixter, Internet Archive, Wikimedia Commons, and Openverse. Preview inline and download with ID3, Vorbis, and cover metadata stripped.'}
          </p>
        </section>
      )}

      {/* No results */}
      {!loading && activeResult && items.length === 0 && (
        <section className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-10 text-center space-y-1.5">
          <h3 className="text-base font-semibold text-slate-900 dark:text-slate-100">
            No matching {kind === 'image' ? 'images' : 'tracks'} found
          </h3>
          <p className="text-sm text-slate-600 dark:text-slate-400 max-w-md mx-auto">
            Try a broader keyword or switch the license filter to include more Creative Commons releases.
          </p>
        </section>
      )}

      {/* IMAGE GALLERY */}
      {!loading && kind === 'image' && items.length > 0 && (
        <section className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-4">
          {items.map((item) => {
            const previewSrc = buildMediaPreviewUrl(item.previewUrl || item.downloadUrl, 'image');
            const broken = brokenImages[item.id];
            const dl = downloadStatus[item.id];
            const href = safeHref(item.sourcePageUrl);

            return (
              <article
                key={item.id}
                className="flex flex-col rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 overflow-hidden"
              >
                <button
                  type="button"
                  onClick={() => setLightboxItem(item)}
                  className="relative aspect-[4/3] w-full overflow-hidden bg-slate-100 dark:bg-slate-800 text-left cursor-pointer group"
                >
                  {!broken ? (
                    <img
                      src={previewSrc}
                      alt={item.title}
                      loading="lazy"
                      referrerPolicy="no-referrer"
                      onError={() =>
                        setBrokenImages((prev) => ({ ...prev, [item.id]: true }))
                      }
                      className="h-full w-full object-cover transition-transform duration-200 group-hover:scale-[1.02]"
                    />
                  ) : (
                    <div className="flex h-full w-full flex-col items-center justify-center gap-2 p-4 text-center text-slate-500 dark:text-slate-400">
                      <ImageIcon className="h-6 w-6" />
                      <span className="text-xs line-clamp-2">{item.title}</span>
                    </div>
                  )}
                </button>

                <div className="flex-1 flex flex-col p-4 gap-2.5">
                  <div className="min-w-0 space-y-1">
                    <h3
                      className="text-sm font-semibold text-slate-900 dark:text-slate-100 line-clamp-1"
                      title={item.title}
                    >
                      {item.title}
                    </h3>
                    <div className="flex flex-wrap items-center gap-x-1.5 text-xs text-slate-500 dark:text-slate-400">
                      <span className="truncate max-w-[140px]">{item.creator}</span>
                      <span aria-hidden="true">·</span>
                      <span>{getMediaProviderLabel(item.provider)}</span>
                    </div>
                    <div className="flex flex-wrap items-center gap-x-1.5 text-xs text-slate-500 dark:text-slate-400 tabular-nums">
                      <span>{item.license}</span>
                      {item.width && item.height && (
                        <>
                          <span aria-hidden="true">·</span>
                          <span>
                            {item.width}×{item.height}
                          </span>
                        </>
                      )}
                      {item.format && (
                        <>
                          <span aria-hidden="true">·</span>
                          <span>{item.format.toUpperCase()}</span>
                        </>
                      )}
                    </div>
                  </div>

                  {dl && (
                    <p
                      className={`text-xs tabular-nums ${
                        dl.state === 'error'
                          ? 'text-rose-600 dark:text-rose-400'
                          : dl.state === 'done'
                            ? 'text-emerald-700 dark:text-emerald-400'
                            : 'text-slate-500 dark:text-slate-400'
                      }`}
                    >
                      {dl.message}
                    </p>
                  )}

                  <div className="mt-auto pt-2 flex items-center gap-2">
                    <button
                      type="button"
                      disabled={dl?.state === 'downloading'}
                      onClick={() => void handleCleanDownload(item)}
                      className="flex-1 inline-flex min-h-[36px] items-center justify-center gap-1.5 rounded-lg bg-[var(--accent)] px-3 py-1.5 text-xs font-semibold text-[var(--accent-text)] hover:bg-[var(--accent-hover)] disabled:opacity-60 transition-colors whitespace-nowrap cursor-pointer"
                    >
                      {dl?.state === 'downloading' ? (
                        <Loader2 className="h-3.5 w-3.5 animate-spin" />
                      ) : dl?.state === 'done' ? (
                        <Check className="h-3.5 w-3.5" />
                      ) : (
                        <Download className="h-3.5 w-3.5" />
                      )}
                      {dl?.state === 'done' ? 'Downloaded clean' : 'Download clean'}
                    </button>
                    {href && (
                      <a
                        href={href}
                        target="_blank"
                        rel="noopener noreferrer"
                        aria-label={`Open source page for ${item.title}`}
                        title="Open source page"
                        className="inline-flex min-h-[36px] min-w-[36px] items-center justify-center rounded-lg border border-slate-200 dark:border-slate-700 text-slate-600 dark:text-slate-300 hover:bg-slate-50 dark:hover:bg-slate-800 transition-colors shrink-0"
                      >
                        <ExternalLink className="h-3.5 w-3.5" />
                      </a>
                    )}
                  </div>
                </div>
              </article>
            );
          })}
        </section>
      )}

      {/* MUSIC TRACK LIST */}
      {!loading && kind === 'music' && items.length > 0 && (
        <section className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 divide-y divide-slate-200 dark:divide-slate-800">
          {items.map((item) => {
            const isCurrent = activeTrack?.item.id === item.id;
            const resolved = resolvedMap[item.id];
            const dl = downloadStatus[item.id];
            const busyResolve = resolvingId === item.id;
            const href = safeHref(item.sourcePageUrl);
            const displayFormat = (resolved?.format || item.format || 'mp3').toUpperCase();
            const displayDur = resolved?.durationSec || item.durationSec;
            const displaySize = resolved?.fileSizeBytes || item.fileSizeBytes;

            return (
              <article
                key={item.id}
                className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 p-4 hover:bg-slate-50/60 dark:hover:bg-slate-800/30 transition-colors"
              >
                <div className="flex items-start sm:items-center gap-3 min-w-0 flex-1">
                  <button
                    type="button"
                    disabled={busyResolve}
                    onClick={() => void handleTogglePlay(item)}
                    aria-label={
                      isCurrent && isPlaying ? `Pause ${item.title}` : `Play ${item.title}`
                    }
                    className={`inline-flex h-10 w-10 shrink-0 items-center justify-center rounded-lg border transition-colors cursor-pointer disabled:opacity-60 ${
                      isCurrent
                        ? 'border-[var(--accent)] bg-[var(--accent)] text-[var(--accent-text)]'
                        : 'border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 text-slate-700 dark:text-slate-200 hover:border-[var(--accent)] hover:text-[var(--accent)]'
                    }`}
                  >
                    {busyResolve ? (
                      <Loader2 className="h-4 w-4 animate-spin" />
                    ) : isCurrent && isPlaying ? (
                      <Pause className="h-4 w-4" />
                    ) : (
                      <Play className="h-4 w-4 ml-0.5" />
                    )}
                  </button>

                  <div className="min-w-0 flex-1 space-y-0.5">
                    <h3 className="text-sm font-semibold text-slate-900 dark:text-slate-100 truncate">
                      {item.title}
                    </h3>
                    <div className="flex flex-wrap items-center gap-x-1.5 text-xs text-slate-500 dark:text-slate-400 tabular-nums">
                      <span className="truncate max-w-[160px]">{item.creator}</span>
                      <span aria-hidden="true">·</span>
                      <span>{getMediaProviderLabel(item.provider)}</span>
                      <span aria-hidden="true">·</span>
                      <span>{item.license}</span>
                      <span aria-hidden="true">·</span>
                      <span>{displayFormat}</span>
                      {displayDur && (
                        <>
                          <span aria-hidden="true">·</span>
                          <span>{formatDuration(displayDur)}</span>
                        </>
                      )}
                      {displaySize && (
                        <>
                          <span aria-hidden="true">·</span>
                          <span>{formatBytes(displaySize)}</span>
                        </>
                      )}
                    </div>
                    {dl && (
                      <p
                        className={`text-xs tabular-nums ${
                          dl.state === 'error'
                            ? 'text-rose-600 dark:text-rose-400'
                            : dl.state === 'done'
                              ? 'text-emerald-700 dark:text-emerald-400'
                              : 'text-slate-500 dark:text-slate-400'
                        }`}
                      >
                        {dl.message}
                      </p>
                    )}
                  </div>
                </div>

                <div className="flex items-center gap-2 shrink-0 pl-13 sm:pl-0">
                  <button
                    type="button"
                    disabled={dl?.state === 'downloading' || busyResolve}
                    onClick={() => void handleCleanDownload(item)}
                    className="inline-flex min-h-[36px] items-center justify-center gap-1.5 rounded-lg bg-[var(--accent)] px-3.5 py-1.5 text-xs font-semibold text-[var(--accent-text)] hover:bg-[var(--accent-hover)] disabled:opacity-60 transition-colors whitespace-nowrap cursor-pointer"
                  >
                    {dl?.state === 'downloading' ? (
                      <Loader2 className="h-3.5 w-3.5 animate-spin" />
                    ) : dl?.state === 'done' ? (
                      <Check className="h-3.5 w-3.5" />
                    ) : (
                      <Download className="h-3.5 w-3.5" />
                    )}
                    {dl?.state === 'done' ? 'Downloaded clean' : 'Download clean'}
                  </button>
                  {href && (
                    <a
                      href={href}
                      target="_blank"
                      rel="noopener noreferrer"
                      aria-label={`Open source page for ${item.title}`}
                      title="Open source page"
                      className="inline-flex min-h-[36px] min-w-[36px] items-center justify-center rounded-lg border border-slate-200 dark:border-slate-700 text-slate-600 dark:text-slate-300 hover:bg-slate-50 dark:hover:bg-slate-800 transition-colors shrink-0"
                    >
                      <ExternalLink className="h-3.5 w-3.5" />
                    </a>
                  )}
                </div>
              </article>
            );
          })}
        </section>
      )}

      {/* INLINE AUDIO PLAYER BAR (only when a track is loaded) */}
      {kind === 'music' && activeTrack && (
        <section
          aria-label="Audio preview player"
          className="sticky bottom-3 z-20 rounded-xl border border-slate-200 dark:border-slate-700 bg-white/95 dark:bg-slate-900/95 backdrop-blur p-3.5 shadow-sm flex flex-col sm:flex-row sm:items-center gap-3"
        >
          <audio
            ref={audioRef}
            src={activeTrack.streamUrl}
            preload="metadata"
            onPlay={() => setIsPlaying(true)}
            onPause={() => setIsPlaying(false)}
            onEnded={() => setIsPlaying(false)}
            onTimeUpdate={(e) => setCurrentTime(e.currentTarget.currentTime)}
            onLoadedMetadata={(e) => {
              if (Number.isFinite(e.currentTarget.duration) && e.currentTarget.duration > 0) {
                setDuration(e.currentTarget.duration);
              }
            }}
          />

          <div className="flex items-center gap-3 min-w-0 sm:max-w-[260px]">
            <button
              type="button"
              onClick={() => void handleTogglePlay(activeTrack.item)}
              aria-label={isPlaying ? 'Pause' : 'Play'}
              className="inline-flex h-9 w-9 shrink-0 items-center justify-center rounded-lg bg-[var(--accent)] text-[var(--accent-text)] hover:bg-[var(--accent-hover)] cursor-pointer"
            >
              {isPlaying ? <Pause className="h-4 w-4" /> : <Play className="h-4 w-4 ml-0.5" />}
            </button>
            <div className="min-w-0">
              <div className="text-xs font-semibold text-slate-900 dark:text-slate-100 truncate">
                {activeTrack.item.title}
              </div>
              <div className="text-[11px] text-slate-500 dark:text-slate-400 truncate">
                {activeTrack.item.creator}
              </div>
            </div>
          </div>

          <div className="flex-1 flex items-center gap-2.5 min-w-0">
            <span className="text-[11px] font-mono tabular-nums text-slate-500 dark:text-slate-400 shrink-0 w-9 text-right">
              {formatDuration(currentTime)}
            </span>
            <input
              type="range"
              min={0}
              max={duration > 0 ? duration : 100}
              step={0.5}
              value={Math.min(currentTime, duration > 0 ? duration : 100)}
              onChange={(e) => {
                const next = Number(e.target.value);
                if (audioRef.current) audioRef.current.currentTime = next;
                setCurrentTime(next);
              }}
              aria-label="Seek audio position"
              className="flex-1 accent-[var(--accent)] cursor-pointer h-1.5"
            />
            <span className="text-[11px] font-mono tabular-nums text-slate-500 dark:text-slate-400 shrink-0 w-9">
              {formatDuration(duration)}
            </span>
          </div>

          <div className="flex items-center gap-1.5 shrink-0">
            <Volume2 className="h-3.5 w-3.5 text-slate-400 hidden sm:block" aria-hidden="true" />
            <button
              type="button"
              onClick={() => void handleCleanDownload(activeTrack.item)}
              className="inline-flex min-h-[34px] items-center gap-1.5 rounded-lg border border-slate-200 dark:border-slate-700 px-3 py-1 text-xs font-medium text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800 whitespace-nowrap cursor-pointer"
            >
              <Download className="h-3.5 w-3.5" />
              Clean file
            </button>
            <button
              type="button"
              onClick={() => {
                audioRef.current?.pause();
                setActiveTrack(null);
                setIsPlaying(false);
              }}
              aria-label="Close player"
              className="inline-flex min-h-[34px] min-w-[34px] items-center justify-center rounded-lg text-slate-500 hover:bg-slate-100 dark:hover:bg-slate-800 cursor-pointer"
            >
              <X className="h-4 w-4" />
            </button>
          </div>
        </section>
      )}

      {/* IMAGE LIGHTBOX MODAL */}
      {lightboxItem && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/75 p-4"
          role="dialog"
          aria-modal="true"
          aria-label={lightboxItem.title}
          onClick={() => setLightboxItem(null)}
        >
          <div
            className="w-full max-w-4xl max-h-[90vh] flex flex-col rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 overflow-hidden"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-center justify-between gap-4 px-5 py-3.5 border-b border-slate-200 dark:border-slate-800">
              <div className="min-w-0">
                <h3 className="text-sm font-semibold text-slate-900 dark:text-slate-100 truncate">
                  {lightboxItem.title}
                </h3>
                <p className="text-xs text-slate-500 dark:text-slate-400 truncate tabular-nums">
                  {lightboxItem.creator} · {lightboxItem.license}
                  {lightboxItem.width && lightboxItem.height
                    ? ` · ${lightboxItem.width}×${lightboxItem.height}`
                    : ''}
                </p>
              </div>
              <button
                type="button"
                onClick={() => setLightboxItem(null)}
                aria-label="Close preview"
                className="rounded-lg p-1.5 text-slate-500 hover:bg-slate-100 dark:hover:bg-slate-800 cursor-pointer shrink-0"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            <div className="flex-1 min-h-0 overflow-auto bg-slate-100 dark:bg-slate-950 flex items-center justify-center p-4">
              <img
                src={buildMediaPreviewUrl(lightboxItem.downloadUrl, 'image')}
                alt={lightboxItem.title}
                referrerPolicy="no-referrer"
                className="max-h-[62vh] w-auto object-contain rounded-lg"
              />
            </div>

            <div className="flex flex-wrap items-center justify-between gap-3 px-5 py-3.5 border-t border-slate-200 dark:border-slate-800">
              <p className="text-xs text-slate-500 dark:text-slate-400 max-w-md line-clamp-2">
                {lightboxItem.description ||
                  `Source: ${getMediaProviderLabel(lightboxItem.provider)}. Metadata is stripped automatically on download.`}
              </p>
              <div className="flex items-center gap-2 shrink-0">
                {safeHref(lightboxItem.sourcePageUrl) && (
                  <a
                    href={safeHref(lightboxItem.sourcePageUrl)!}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="inline-flex min-h-[38px] items-center gap-1.5 rounded-lg border border-slate-200 dark:border-slate-700 px-3.5 py-1.5 text-xs font-medium text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800 whitespace-nowrap"
                  >
                    Source
                    <ExternalLink className="h-3.5 w-3.5" />
                  </a>
                )}
                <button
                  type="button"
                  disabled={downloadStatus[lightboxItem.id]?.state === 'downloading'}
                  onClick={() => void handleCleanDownload(lightboxItem)}
                  className="inline-flex min-h-[38px] items-center gap-1.5 rounded-lg bg-[var(--accent)] px-4 py-1.5 text-xs font-semibold text-[var(--accent-text)] hover:bg-[var(--accent-hover)] disabled:opacity-60 whitespace-nowrap cursor-pointer"
                >
                  <Download className="h-3.5 w-3.5" />
                  Download clean file
                </button>
              </div>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
