import { useCallback, useEffect, useMemo, useRef, useState, type FormEvent } from 'react';
import { Image as ImageIcon, Loader2, Music, Search } from 'lucide-react';
import { downloadBlobFile } from '../lib/exporters.ts';
import {
  DEFAULT_MEDIA_PROVIDERS,
  buildMediaDownloadUrl,
  buildMediaPreviewUrl,
  formatBytes,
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
import { MediaAudioBar } from './media/MediaAudioBar.tsx';
import { MediaImageCard, type CleanDownloadStatus } from './media/MediaImageCard.tsx';
import { MediaLightbox } from './media/MediaLightbox.tsx';
import { MediaTrackRow } from './media/MediaTrackRow.tsx';
import type { ToastTone } from './Toast.tsx';

interface MediaViewProps {
  kind: MediaKind;
  result: MediaSearchPayload | null;
  onResultChange: (payload: MediaSearchPayload | null) => void;
  onToast: (message: string, tone?: ToastTone) => void;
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

  // Per-kind state maps so switching Images <-> Music preserves filters and searches never reset selections
  const [queryMap, setQueryMap] = useState<Record<MediaKind, string>>({
    image: result?.kind === 'image' ? result.query : '',
    music: result?.kind === 'music' ? result.query : '',
  });
  const [licenseMap, setLicenseMap] = useState<Record<MediaKind, MediaLicenseFilter>>({
    image: result?.kind === 'image' ? result.licenseFilter : 'free-commercial',
    music: result?.kind === 'music' ? result.licenseFilter : 'free-commercial',
  });
  const [providersMap, setProvidersMap] = useState<Record<MediaKind, MediaProviderId[]>>({
    image: [...DEFAULT_MEDIA_PROVIDERS.image],
    music: [...DEFAULT_MEDIA_PROVIDERS.music],
  });
  const [loadingMap, setLoadingMap] = useState<Record<MediaKind, boolean>>({
    image: false,
    music: false,
  });
  const [errorMap, setErrorMap] = useState<Record<MediaKind, string | null>>({
    image: null,
    music: null,
  });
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

  const query = queryMap[kind];
  const licenseFilter = licenseMap[kind];
  const selectedProviders = providersMap[kind];
  const loading = loadingMap[kind];
  const error = errorMap[kind];

  // Sync query/filter when an archived media result is opened externally
  useEffect(() => {
    if (result?.kind === kind) {
      setQueryMap((prev) => (prev[kind] === result.query ? prev : { ...prev, [kind]: result.query }));
      setLicenseMap((prev) =>
        prev[kind] === result.licenseFilter ? prev : { ...prev, [kind]: result.licenseFilter }
      );
    }
  }, [kind, result?.kind, result?.query, result?.licenseFilter]);

  // Clean up transient modals/audio when switching tabs
  useEffect(() => {
    setLightboxItem(null);
    if (kind !== 'music') {
      audioRef.current?.pause();
      setActiveTrack(null);
      setIsPlaying(false);
    }
  }, [kind]);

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
    setProvidersMap((prev) => {
      const current = prev[kind];
      if (current.includes(id)) {
        if (current.length === 1) return prev;
        return { ...prev, [kind]: current.filter((p) => p !== id) };
      }
      return { ...prev, [kind]: [...current, id] };
    });
  };

  const executeSearch = useCallback(
    async (rawQuery: string, overrideLicense?: MediaLicenseFilter) => {
      const trimmed = rawQuery.trim();
      if (!trimmed) return;
      const targetKind = kind;
      setLoadingMap((prev) => ({ ...prev, [targetKind]: true }));
      setErrorMap((prev) => ({ ...prev, [targetKind]: null }));
      if (targetKind === 'image') setBrokenImages({});
      try {
        const res = await fetch('/api/media/search', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            kind: targetKind,
            query: trimmed,
            providers: providersMap[targetKind],
            licenseFilter: overrideLicense || licenseMap[targetKind],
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
        setErrorMap((prev) => ({ ...prev, [targetKind]: msg }));
      } finally {
        setLoadingMap((prev) => ({ ...prev, [targetKind]: false }));
      }
    },
    [kind, providersMap, licenseMap, onResultChange]
  );

  const handleSubmit = (e: FormEvent) => {
    e.preventDefault();
    void executeSearch(query);
  };

  const resolveItemIfNeeded = useCallback(
    async (item: MediaItem): Promise<{ url: string; format: string; durationSec?: number }> => {
      if (!item.needsResolve || !item.resolveId) {
        return {
          url: item.downloadUrl,
          format: item.format || (kind === 'image' ? 'jpg' : 'mp3'),
          durationSec: item.durationSec,
        };
      }
      const existing = resolvedMap[item.id];
      if (existing) {
        return {
          url: existing.downloadUrl,
          format: existing.format,
          durationSec: existing.durationSec,
        };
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
        return {
          url: resolved.downloadUrl,
          format: resolved.format,
          durationSec: resolved.durationSec,
        };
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
        downloadBlobFile(filename, blob);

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
        setDuration(target.durationSec || item.durationSec || 0);
        setActiveTrack({ item, streamUrl });
      } catch (err) {
        const msg = err instanceof Error ? err.message : 'Could not load audio preview.';
        onToast(msg, 'error');
      }
    },
    [activeTrack, isPlaying, resolveItemIfNeeded, onToast]
  );

  const handleImageError = useCallback((id: string) => {
    setBrokenImages((prev) => ({ ...prev, [id]: true }));
  }, []);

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
              onChange={(e) => setQueryMap((prev) => ({ ...prev, [kind]: e.target.value }))}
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
                  setLicenseMap((prev) => ({ ...prev, [kind]: opt.id }));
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
                    setQueryMap((prev) => ({ ...prev, [kind]: term }));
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
          {items.map((item) => (
            <MediaImageCard
              key={item.id}
              item={item}
              broken={Boolean(brokenImages[item.id])}
              downloadStatus={downloadStatus[item.id]}
              onImageError={handleImageError}
              onOpenLightbox={setLightboxItem}
              onDownload={(it) => void handleCleanDownload(it)}
            />
          ))}
        </section>
      )}

      {/* MUSIC TRACK LIST */}
      {!loading && kind === 'music' && items.length > 0 && (
        <section className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 divide-y divide-slate-200 dark:divide-slate-800">
          {items.map((item) => (
            <MediaTrackRow
              key={item.id}
              item={item}
              isCurrent={activeTrack?.item.id === item.id}
              isPlaying={isPlaying}
              busyResolve={resolvingId === item.id}
              resolved={resolvedMap[item.id]}
              downloadStatus={downloadStatus[item.id]}
              onTogglePlay={(it) => void handleTogglePlay(it)}
              onDownload={(it) => void handleCleanDownload(it)}
            />
          ))}
        </section>
      )}

      {/* INLINE AUDIO PLAYER BAR */}
      {kind === 'music' && activeTrack && (
        <MediaAudioBar
          audioRef={audioRef}
          item={activeTrack.item}
          streamUrl={activeTrack.streamUrl}
          isPlaying={isPlaying}
          currentTime={currentTime}
          duration={duration}
          onPlayStateChange={setIsPlaying}
          onTimeUpdate={setCurrentTime}
          onDurationChange={setDuration}
          onTogglePlay={(it) => void handleTogglePlay(it)}
          onSeek={(next) => {
            if (audioRef.current) audioRef.current.currentTime = next;
            setCurrentTime(next);
          }}
          onDownload={(it) => void handleCleanDownload(it)}
          onClose={() => {
            audioRef.current?.pause();
            setActiveTrack(null);
            setIsPlaying(false);
          }}
        />
      )}

      {/* IMAGE LIGHTBOX MODAL */}
      {lightboxItem && (
        <MediaLightbox
          item={lightboxItem}
          downloading={downloadStatus[lightboxItem.id]?.state === 'downloading'}
          onDownload={(it) => void handleCleanDownload(it)}
          onClose={() => setLightboxItem(null)}
        />
      )}
    </div>
  );
}
