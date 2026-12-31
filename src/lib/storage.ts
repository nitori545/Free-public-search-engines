import type { ArchiveEntry, ThemePreference } from '../shared/types.ts';

const STORAGE_PREFIX = 'safelens_workbench:';
const MAX_ARCHIVE_ENTRIES = 60;
const memoryFallback = new Map<string, string>();

function checkLocalStorage(): boolean {
  try {
    const probe = `${STORAGE_PREFIX}__probe__`;
    window.localStorage.setItem(probe, '1');
    window.localStorage.removeItem(probe);
    return true;
  } catch {
    return false;
  }
}

const hasLocalStorage = typeof window !== 'undefined' && checkLocalStorage();

function fullKey(key: string): string {
  return `${STORAGE_PREFIX}${key}`;
}

/**
 * Namespaced storage manager with in-memory fallback and corrupt-entry cleanup
 * (upgraded from modern-empty-template.html).
 */
export const storage = {
  get<T>(key: string, fallback: T): T {
    const fk = fullKey(key);
    try {
      const raw = hasLocalStorage ? window.localStorage.getItem(fk) : (memoryFallback.get(fk) ?? null);
      if (raw === null) return fallback;
      return JSON.parse(raw) as T;
    } catch {
      if (hasLocalStorage) {
        try {
          window.localStorage.removeItem(fk);
        } catch {
          // ignore
        }
      }
      memoryFallback.delete(fk);
      return fallback;
    }
  },

  set<T>(key: string, value: T): boolean {
    const fk = fullKey(key);
    try {
      const serialized = JSON.stringify(value);
      if (hasLocalStorage) {
        window.localStorage.setItem(fk, serialized);
      } else {
        memoryFallback.set(fk, serialized);
      }
      return true;
    } catch {
      try {
        memoryFallback.set(fk, JSON.stringify(value));
      } catch {
        // ignore
      }
      return false;
    }
  },

  remove(key: string): void {
    const fk = fullKey(key);
    memoryFallback.delete(fk);
    if (hasLocalStorage) {
      try {
        window.localStorage.removeItem(fk);
      } catch {
        // ignore
      }
    }
  },
};

export function loadThemePreference(): ThemePreference {
  const saved = storage.get<string>('theme', 'auto');
  return saved === 'light' || saved === 'dark' || saved === 'auto' ? saved : 'auto';
}

export function applyThemePreference(pref: ThemePreference): 'light' | 'dark' {
  const prefersDark =
    typeof window !== 'undefined' &&
    window.matchMedia &&
    window.matchMedia('(prefers-color-scheme: dark)').matches;
  const isDark = pref === 'dark' || (pref === 'auto' && prefersDark);
  const root = document.documentElement;
  root.dataset.theme = isDark ? 'dark' : 'light';
  root.dataset.themePref = pref;
  root.classList.toggle('dark', isDark);
  root.classList.toggle('light', !isDark);
  return isDark ? 'dark' : 'light';
}

export function loadArchive(): ArchiveEntry[] {
  const data = storage.get<unknown>('archive', []);
  if (!Array.isArray(data)) return [];
  return data.filter(
    (entry): entry is ArchiveEntry =>
      Boolean(entry) &&
      typeof entry === 'object' &&
      typeof (entry as ArchiveEntry).id === 'string' &&
      typeof (entry as ArchiveEntry).kind === 'string'
  );
}

export function saveArchive(entries: ArchiveEntry[]): boolean {
  return storage.set('archive', entries.slice(0, MAX_ARCHIVE_ENTRIES));
}
