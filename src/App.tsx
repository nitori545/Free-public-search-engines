import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { PROVIDERS } from './shared/providers.ts';
import type {
  AppView,
  ArchiveEntry,
  ExtractResult,
  MediaSearchPayload,
  ProviderStatus,
  SanitizeMode,
  SanitizeReport,
  SearchRunPayload,
  ThemePreference,
} from './shared/types.ts';
import {
  applyThemePreference,
  loadArchive,
  loadThemePreference,
  saveArchive,
  storage,
} from './lib/storage.ts';
import { ArchiveView } from './components/ArchiveView.tsx';
import { ConfirmModal } from './components/ConfirmModal.tsx';
import { ExtractorView } from './components/ExtractorView.tsx';
import { Layout } from './components/Layout.tsx';
import { MediaView } from './components/MediaView.tsx';
import { ProvidersView } from './components/ProvidersView.tsx';
import { SanitizerView } from './components/SanitizerView.tsx';
import { SearchView } from './components/SearchView.tsx';
import { ToastViewport, type ToastItem, type ToastTone } from './components/Toast.tsx';

const FALLBACK_PROVIDER_STATUSES: ProviderStatus[] = PROVIDERS.map((p) => ({
  ...p,
  configured: !p.authRequired,
  endpoint: p.defaultEndpoint,
  baseUrlOverridden: false,
  activeModel: p.defaultModel,
}));

const MAX_TOASTS = 4;

export default function App() {
  const [activeView, setActiveView] = useState<AppView>('search');
  const [themePref, setThemePref] = useState<ThemePreference>(() => loadThemePreference());
  const [providers, setProviders] = useState<ProviderStatus[]>(FALLBACK_PROVIDER_STATUSES);
  const [providersLoading, setProvidersLoading] = useState(false);

  const [searchResult, setSearchResult] = useState<SearchRunPayload | null>(null);
  const [imageResult, setImageResult] = useState<MediaSearchPayload | null>(null);
  const [musicResult, setMusicResult] = useState<MediaSearchPayload | null>(null);
  const [extractResult, setExtractResult] = useState<ExtractResult | null>(null);
  const [pendingExtractUrl, setPendingExtractUrl] = useState<string | null>(null);

  const [sanitizerInput, setSanitizerInput] = useState('');
  const [sanitizerMode, setSanitizerMode] = useState<SanitizeMode>('redact');
  const latestSanitizeReportRef = useRef<SanitizeReport | null>(null);

  const [archive, setArchive] = useState<ArchiveEntry[]>(() => loadArchive());
  const [confirmClearOpen, setConfirmClearOpen] = useState(false);
  const [toasts, setToasts] = useState<ToastItem[]>([]);

  const dismissToast = useCallback((id: string) => {
    setToasts((prev) => prev.filter((t) => t.id !== id));
  }, []);

  const pushToast = useCallback((message: string, tone: ToastTone = 'info') => {
    const id = `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
    setToasts((prev) => [...prev.slice(-(MAX_TOASTS - 1)), { id, message, tone }]);
    window.setTimeout(() => {
      setToasts((prev) => prev.filter((t) => t.id !== id));
    }, 3200);
  }, []);

  // Theme initialization & OS preference listener
  useEffect(() => {
    applyThemePreference(themePref);
    storage.set('theme', themePref);
    if (themePref !== 'auto' || !window.matchMedia) return;
    const mq = window.matchMedia('(prefers-color-scheme: dark)');
    const onChange = () => applyThemePreference('auto');
    mq.addEventListener('change', onChange);
    return () => mq.removeEventListener('change', onChange);
  }, [themePref]);

  const cycleTheme = useCallback(() => {
    setThemePref((prev) => {
      const next = prev === 'light' ? 'dark' : prev === 'dark' ? 'auto' : 'light';
      pushToast(`Theme set to ${next}`, 'info');
      return next;
    });
  }, [pushToast]);

  // Fetch safe provider status from server
  const fetchProviders = useCallback(async () => {
    setProvidersLoading(true);
    try {
      const res = await fetch('/api/providers');
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const data = await res.json();
      if (Array.isArray(data.providers)) {
        setProviders(data.providers as ProviderStatus[]);
      }
    } catch {
      pushToast('Using default zero-config provider list', 'warning');
    } finally {
      setProvidersLoading(false);
    }
  }, [pushToast]);

  useEffect(() => {
    void fetchProviders();
  }, [fetchProviders]);

  // Persist archive on changes
  useEffect(() => {
    saveArchive(archive);
  }, [archive]);

  const canQuickSave = useMemo(() => {
    if (activeView === 'search') return Boolean(searchResult);
    if (activeView === 'images') return Boolean(imageResult);
    if (activeView === 'music') return Boolean(musicResult);
    if (activeView === 'extractor') return Boolean(extractResult);
    if (activeView === 'sanitizer') return Boolean(sanitizerInput.trim());
    return false;
  }, [activeView, searchResult, imageResult, musicResult, extractResult, sanitizerInput]);

  const handleQuickSave = useCallback(() => {
    const id = `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
    const savedAt = new Date().toISOString();

    if (activeView === 'search' && searchResult) {
      const entry: ArchiveEntry = {
        id,
        kind: 'search',
        title: searchResult.query,
        subtitle: `${searchResult.merged.length} results · ${searchResult.providers.join(', ') || 'none'}`,
        savedAt,
        data: searchResult,
      };
      setArchive((prev) => [entry, ...prev]);
      pushToast('Saved search run to Archive', 'success');
      return;
    }

    if ((activeView === 'images' && imageResult) || (activeView === 'music' && musicResult)) {
      const media = activeView === 'images' ? imageResult! : musicResult!;
      const entry: ArchiveEntry = {
        id,
        kind: 'media',
        title: `${media.kind === 'image' ? 'Images' : 'Music'}: ${media.query}`,
        subtitle: `${media.items.length} items · ${media.providers.join(', ')}`,
        savedAt,
        data: media,
      };
      setArchive((prev) => [entry, ...prev]);
      pushToast('Saved media results to Archive', 'success');
      return;
    }

    if (activeView === 'extractor' && extractResult) {
      const entry: ArchiveEntry = {
        id,
        kind: 'extract',
        title: extractResult.title,
        subtitle: `${extractResult.wordCount} words · ${extractResult.cleanedUrl}`,
        savedAt,
        data: extractResult,
      };
      setArchive((prev) => [entry, ...prev]);
      pushToast('Saved extracted page to Archive', 'success');
      return;
    }

    if (activeView === 'sanitizer' && sanitizerInput.trim() && latestSanitizeReportRef.current) {
      const report = latestSanitizeReportRef.current;
      const firstLine = sanitizerInput.trim().split('\n')[0].slice(0, 64);
      const entry: ArchiveEntry = {
        id,
        kind: 'sanitize',
        title: firstLine || 'Sanitized note',
        subtitle: `${report.injectionsNeutralized} injections · ${report.invisibleCharsRemoved} invisible chars`,
        savedAt,
        data: {
          input: sanitizerInput,
          report,
          mode: sanitizerMode,
        },
      };
      setArchive((prev) => [entry, ...prev]);
      pushToast('Saved sanitized note to Archive', 'success');
      return;
    }

    pushToast('Run a search, extract a page, or paste text first', 'warning');
  }, [
    activeView,
    searchResult,
    imageResult,
    musicResult,
    extractResult,
    sanitizerInput,
    sanitizerMode,
    pushToast,
  ]);

  // Ctrl+S / Cmd+S shortcut
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 's') {
        e.preventDefault();
        if (canQuickSave) handleQuickSave();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [canQuickSave, handleQuickSave]);

  const handleExtractFromSearch = useCallback((url: string) => {
    setPendingExtractUrl(url);
    setActiveView('extractor');
  }, []);

  const handleSendToSanitizer = useCallback((text: string) => {
    setSanitizerInput(text);
    setActiveView('sanitizer');
  }, []);

  const handleOpenArchiveEntry = useCallback((entry: ArchiveEntry) => {
    if (entry.kind === 'search') {
      setSearchResult(entry.data);
      setActiveView('search');
    } else if (entry.kind === 'media') {
      if (entry.data.kind === 'image') {
        setImageResult(entry.data);
        setActiveView('images');
      } else {
        setMusicResult(entry.data);
        setActiveView('music');
      }
    } else if (entry.kind === 'extract') {
      setExtractResult(entry.data);
      setActiveView('extractor');
    } else {
      setSanitizerInput(entry.data.input);
      setSanitizerMode(entry.data.mode);
      setActiveView('sanitizer');
    }
  }, []);

  const handleDeleteArchiveEntry = useCallback(
    (id: string) => {
      setArchive((prev) => prev.filter((e) => e.id !== id));
      pushToast('Removed item from Archive', 'info');
    },
    [pushToast]
  );

  const handleConfirmClearArchive = useCallback(() => {
    setArchive([]);
    setConfirmClearOpen(false);
    pushToast('Cleared all archived items', 'info');
  }, [pushToast]);

  const configuredProviderCount = useMemo(
    () => providers.filter((p) => p.configured).length,
    [providers]
  );

  return (
    <>
      <Layout
        activeView={activeView}
        onNavigate={setActiveView}
        archiveCount={archive.length}
        configuredProviderCount={configuredProviderCount}
        themePref={themePref}
        onCycleTheme={cycleTheme}
        onQuickSave={handleQuickSave}
        canQuickSave={canQuickSave}
        onStandaloneDownloaded={() => pushToast('Downloaded safelens-workbench.html', 'success')}
      >
        {activeView === 'search' && (
          <SearchView
            providers={providers}
            result={searchResult}
            onResultChange={setSearchResult}
            onExtractUrl={handleExtractFromSearch}
            onToast={pushToast}
          />
        )}

        {activeView === 'images' && (
          <MediaView
            kind="image"
            result={imageResult}
            onResultChange={setImageResult}
            onToast={pushToast}
          />
        )}

        {activeView === 'music' && (
          <MediaView
            kind="music"
            result={musicResult}
            onResultChange={setMusicResult}
            onToast={pushToast}
          />
        )}

        {activeView === 'extractor' && (
          <ExtractorView
            pendingUrl={pendingExtractUrl}
            onPendingUrlConsumed={() => setPendingExtractUrl(null)}
            result={extractResult}
            onResultChange={setExtractResult}
            onSendToSanitizer={handleSendToSanitizer}
            onToast={pushToast}
          />
        )}

        {activeView === 'sanitizer' && (
          <SanitizerView
            inputText={sanitizerInput}
            onInputTextChange={setSanitizerInput}
            mode={sanitizerMode}
            onModeChange={setSanitizerMode}
            onReportChange={(r) => {
              latestSanitizeReportRef.current = r;
            }}
            onToast={pushToast}
          />
        )}

        {activeView === 'providers' && (
          <ProvidersView
            providers={providers}
            loading={providersLoading}
            onRefresh={() => void fetchProviders()}
            onToast={pushToast}
          />
        )}

        {activeView === 'archive' && (
          <ArchiveView
            entries={archive}
            onOpenEntry={handleOpenArchiveEntry}
            onDeleteEntry={handleDeleteArchiveEntry}
            onRequestClearAll={() => setConfirmClearOpen(true)}
            onToast={pushToast}
          />
        )}
      </Layout>

      <ToastViewport toasts={toasts} onDismiss={dismissToast} />

      <ConfirmModal
        open={confirmClearOpen}
        title="Clear local archive?"
        message={`This permanently removes all ${archive.length} saved item(s) from browser storage. Export a backup first if you need to keep them.`}
        confirmLabel="Clear archive"
        destructive
        onConfirm={handleConfirmClearArchive}
        onCancel={() => setConfirmClearOpen(false)}
      />
    </>
  );
}
