import { useState, type ReactNode } from 'react';
import {
  Archive,
  Download,
  FileText,
  Image as ImageIcon,
  Layers,
  Menu,
  Monitor,
  Moon,
  Music,
  Search,
  ShieldCheck,
  Sun,
  X,
} from 'lucide-react';
import standaloneHtml from '../assets/safelens-workbench.html?raw';
import { downloadTextFile } from '../lib/exporters.ts';
import type { AppView, ThemePreference } from '../shared/types.ts';

interface LayoutProps {
  activeView: AppView;
  onNavigate: (view: AppView) => void;
  archiveCount: number;
  configuredProviderCount: number;
  themePref: ThemePreference;
  onCycleTheme: () => void;
  onQuickSave: () => void;
  canQuickSave: boolean;
  onStandaloneDownloaded?: () => void;
  children: ReactNode;
}

const NAV_ITEMS: Array<{
  id: AppView;
  label: string;
  description: string;
  icon: typeof Search;
}> = [
  { id: 'search', label: 'Search', description: 'Multi-provider & RRF', icon: Search },
  { id: 'images', label: 'Images', description: 'License-free, non-AI', icon: ImageIcon },
  { id: 'music', label: 'Music', description: 'Free audio & stems', icon: Music },
  { id: 'extractor', label: 'Extractor', description: 'URL to Markdown', icon: FileText },
  { id: 'sanitizer', label: 'Sanitizer', description: 'Text & URL hygiene', icon: ShieldCheck },
  { id: 'providers', label: 'Providers', description: 'Keys & config export', icon: Layers },
  { id: 'archive', label: 'Archive', description: 'Saved research', icon: Archive },
];

const VIEW_TITLES: Record<AppView, string> = {
  search: 'Multi-Provider Search',
  images: 'License-Free Images (Non-AI)',
  music: 'License-Free Music (Non-AI)',
  extractor: 'URL to Markdown Extractor',
  sanitizer: 'Text & URL Sanitizer',
  providers: 'Provider Directory & Config',
  archive: 'Saved Research Archive',
};

export function Layout({
  activeView,
  onNavigate,
  archiveCount,
  configuredProviderCount,
  themePref,
  onCycleTheme,
  onQuickSave,
  canQuickSave,
  onStandaloneDownloaded,
  children,
}: LayoutProps) {
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);

  const ThemeIcon = themePref === 'dark' ? Moon : themePref === 'light' ? Sun : Monitor;
  const themeLabel =
    themePref === 'dark' ? 'Dark' : themePref === 'light' ? 'Light' : 'Auto';

  const handleSelect = (view: AppView) => {
    onNavigate(view);
    setMobileMenuOpen(false);
  };

  return (
    <div className="min-h-screen flex bg-[var(--canvas)] text-[var(--text-primary)]">
      {/* Mobile backdrop */}
      {mobileMenuOpen && (
        <div
          className="fixed inset-0 z-30 bg-slate-950/50 lg:hidden"
          onClick={() => setMobileMenuOpen(false)}
          aria-hidden="true"
        />
      )}

      {/* Sidebar */}
      <aside
        className={`fixed inset-y-0 left-0 z-40 flex w-[248px] flex-col border-r border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 transition-transform duration-200 lg:sticky lg:top-0 lg:h-screen lg:translate-x-0 ${
          mobileMenuOpen ? 'translate-x-0' : '-translate-x-full'
        }`}
      >
        <div className="flex h-14 items-center justify-between px-5 border-b border-slate-200 dark:border-slate-800">
          <button
            type="button"
            onClick={() => handleSelect('search')}
            className="flex items-center gap-2.5 text-left whitespace-nowrap shrink-0 cursor-pointer"
          >
            <span className="text-[15px] font-bold tracking-tight text-slate-900 dark:text-slate-50">
              SafeLens Workbench
            </span>
          </button>
          <button
            type="button"
            onClick={() => setMobileMenuOpen(false)}
            aria-label="Close navigation"
            className="rounded-md p-1.5 text-slate-500 hover:bg-slate-100 dark:hover:bg-slate-800 lg:hidden cursor-pointer"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <nav className="flex-1 overflow-y-auto px-3 py-4 space-y-1" aria-label="Workspace tools">
          {NAV_ITEMS.map((item) => {
            const Icon = item.icon;
            const active = activeView === item.id;
            const metaText =
              item.id === 'archive'
                ? `${archiveCount} saved`
                : item.id === 'providers'
                  ? `${configuredProviderCount} ready`
                  : item.description;
            return (
              <button
                key={item.id}
                type="button"
                onClick={() => handleSelect(item.id)}
                aria-current={active ? 'page' : undefined}
                className={`w-full flex items-center gap-3 rounded-lg px-3 py-2.5 text-left transition-colors cursor-pointer min-h-[44px] ${
                  active
                    ? 'bg-[var(--accent-subtle)] text-[var(--accent)]'
                    : 'text-slate-700 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800/70'
                }`}
              >
                <Icon className="h-4 w-4 shrink-0" />
                <span className="min-w-0 flex-1">
                  <span className="block text-sm font-semibold leading-tight whitespace-nowrap truncate">
                    {item.label}
                  </span>
                  <span className="block text-xs text-slate-500 dark:text-slate-400 leading-tight mt-0.5 whitespace-nowrap truncate tabular-nums">
                    {metaText}
                  </span>
                </span>
              </button>
            );
          })}
        </nav>

        <div className="border-t border-slate-200 dark:border-slate-800 px-3 py-3 space-y-1">
          <button
            type="button"
            onClick={onCycleTheme}
            className="w-full flex items-center justify-between gap-2 rounded-lg px-3 py-2 text-sm text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800 transition-colors cursor-pointer min-h-[40px]"
          >
            <span className="flex items-center gap-2.5 whitespace-nowrap">
              <ThemeIcon className="h-4 w-4 shrink-0" />
              <span>Theme</span>
            </span>
            <span className="text-xs font-medium text-slate-500 dark:text-slate-400 whitespace-nowrap">
              {themeLabel}
            </span>
          </button>
          <button
            type="button"
            onClick={() => {
              downloadTextFile('safelens-workbench.html', standaloneHtml, 'text/html;charset=utf-8');
              onStandaloneDownloaded?.();
            }}
            className="w-full flex items-center justify-between gap-2 rounded-lg px-3 py-2 text-sm text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800 transition-colors cursor-pointer min-h-[40px]"
          >
            <span className="flex items-center gap-2.5 whitespace-nowrap">
              <Download className="h-4 w-4 shrink-0" />
              <span>Standalone HTML</span>
            </span>
            <span className="text-xs font-medium text-slate-500 dark:text-slate-400 whitespace-nowrap">
              .html
            </span>
          </button>
          <p className="px-3 pt-1 pb-0.5 text-[11px] text-slate-400 dark:text-slate-500">
            Ctrl+S saves active result locally.
          </p>
        </div>
      </aside>

      {/* Main Column */}
      <div className="flex-1 min-w-0 flex flex-col">
        <header className="sticky top-0 z-20 flex h-14 items-center justify-between gap-4 border-b border-slate-200 dark:border-slate-800 bg-white/95 dark:bg-slate-900/95 backdrop-blur px-4 sm:px-6 lg:px-8">
          <div className="flex items-center gap-3 min-w-0">
            <button
              type="button"
              onClick={() => setMobileMenuOpen(true)}
              aria-label="Open navigation"
              className="rounded-lg p-2 text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800 lg:hidden cursor-pointer shrink-0"
            >
              <Menu className="h-4 w-4" />
            </button>
            <div className="flex items-center gap-2 text-sm min-w-0">
              <span className="hidden sm:inline text-slate-500 dark:text-slate-400 whitespace-nowrap">
                Workspace
              </span>
              <span className="hidden sm:inline text-slate-300 dark:text-slate-700" aria-hidden="true">
                /
              </span>
              <h1 className="font-semibold text-slate-900 dark:text-slate-50 truncate">
                {VIEW_TITLES[activeView]}
              </h1>
            </div>
          </div>

          <div className="flex items-center gap-2 shrink-0">
            <button
              type="button"
              onClick={onQuickSave}
              disabled={!canQuickSave}
              className="min-h-[36px] rounded-lg bg-[var(--accent)] px-4 py-1.5 text-xs font-semibold text-[var(--accent-text)] hover:bg-[var(--accent-hover)] disabled:opacity-40 disabled:cursor-not-allowed transition-colors whitespace-nowrap shrink-0 cursor-pointer"
            >
              Save to Archive
            </button>
          </div>
        </header>

        <main className="flex-1 w-full max-w-[1160px] mx-auto px-4 sm:px-6 lg:px-8 py-6 lg:py-8">
          {children}
        </main>
      </div>
    </div>
  );
}
