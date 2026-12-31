import { LLM_BACKED_PROVIDERS, PROVIDER_IDS } from './providers.ts';
import type { MergedSearchResult, ProviderId, ProviderManifest } from './types.ts';
import { canonicalUrlKey } from './url.ts';

export const DEFAULT_RRF_K = 60;

/**
 * Reciprocal Rank Fusion across multiple provider manifests.
 * Deterministic ordering by canonical PROVIDER_IDS list breaks ties cleanly.
 */
export function mergeResults(
  manifests: ProviderManifest[],
  rrfK: number = DEFAULT_RRF_K
): MergedSearchResult[] {
  const k = Number.isFinite(rrfK) && rrfK >= 1 ? rrfK : DEFAULT_RRF_K;
  const order = (id: ProviderId) => {
    const idx = PROVIDER_IDS.indexOf(id);
    return idx === -1 ? 999 : idx;
  };

  const merged = new Map<string, MergedSearchResult>();

  const sorted = [...manifests].sort((a, b) => order(a.provider) - order(b.provider));
  for (const manifest of sorted) {
    const provider = manifest.provider;
    manifest.results.forEach((item, index) => {
      const rank = index + 1;
      const key = canonicalUrlKey(item.url);
      let entry = merged.get(key);
      if (!entry) {
        entry = {
          title: item.title,
          url: item.url,
          providers: [],
          rrfScore: 0,
          strippedTrackers: item.strippedTrackers ?? 0,
        };
        merged.set(key, entry);
      }
      if (entry.providers.includes(provider)) return;
      entry.providers.push(provider);
      entry.rrfScore += 1 / (k + rank);

      if (item.snippet && (!entry.snippet || item.snippet.length > entry.snippet.length)) {
        entry.snippet = item.snippet;
      }
      if (item.publishedAt && !entry.publishedAt) {
        entry.publishedAt = item.publishedAt;
      }
      if (item.source && !entry.source) {
        entry.source = item.source;
      }
      if (item.strippedTrackers) {
        entry.strippedTrackers = Math.max(entry.strippedTrackers ?? 0, item.strippedTrackers);
      }
    });
  }

  return Array.from(merged.values()).sort((a, b) => {
    if (b.rrfScore !== a.rrfScore) return b.rrfScore - a.rrfScore;
    if (b.providers.length !== a.providers.length) return b.providers.length - a.providers.length;
    return a.title.localeCompare(b.title);
  });
}

/**
 * Extracts synthesized answers emitted by model-backed providers
 * (snippets repeated across multiple citation entries).
 */
export function extractSynthesizedAnswers(manifests: ProviderManifest[]): string[] {
  const found: string[] = [];
  for (const manifest of manifests) {
    if (!LLM_BACKED_PROVIDERS.has(manifest.provider)) continue;
    const counts = new Map<string, number>();
    for (const r of manifest.results) {
      if (r.snippet) {
        counts.set(r.snippet, (counts.get(r.snippet) ?? 0) + 1);
      }
    }
    for (const [text, count] of counts.entries()) {
      if (count > 1 && !found.includes(text)) {
        found.push(text);
      }
    }
  }
  return found;
}
