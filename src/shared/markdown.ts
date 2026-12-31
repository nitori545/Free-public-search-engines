import type { ExtractResult, SearchRunPayload } from './types.ts';

/**
 * Formats a search run into a clean Markdown digest (upgraded from pipelines.md jq recipe).
 */
export function formatSearchDigestMarkdown(payload: SearchRunPayload): string {
  const lines: string[] = [
    `# Search Digest: ${payload.query}`,
    '',
    `- **Run time:** ${payload.ranAt}`,
    `- **Mode:** ${payload.execMode}`,
    `- **Providers:** ${payload.providers.length > 0 ? payload.providers.join(', ') : 'none'}`,
    `- **Results:** ${payload.merged.length}`,
    '',
  ];

  if (payload.answers.length > 0) {
    lines.push('## Synthesized Answers', '');
    for (const ans of payload.answers) {
      lines.push(ans, '');
    }
  }

  lines.push('## Ranked Results', '');
  payload.merged.forEach((item, idx) => {
    const meta: string[] = [`providers: ${item.providers.join(', ')}`];
    meta.push(`RRF: ${item.rrfScore.toFixed(4)}`);
    if (item.publishedAt) meta.push(`date: ${item.publishedAt}`);
    lines.push(`${idx + 1}. [${item.title}](${item.url}) — *${meta.join(' · ')}*`);
    if (item.snippet) {
      lines.push(`   > ${item.snippet.replace(/\s+/g, ' ').trim()}`);
    }
    lines.push('');
  });

  if (payload.errors.length > 0) {
    lines.push('## Provider Notices', '');
    for (const err of payload.errors) {
      lines.push(`- **${err.provider}:** ${err.error}`);
    }
    lines.push('');
  }

  return lines.join('\n');
}

/**
 * Formats search results as TSV (matches pipelines.md spreadsheet recipe).
 */
export function formatSearchTsv(payload: SearchRunPayload): string {
  const esc = (v: string | undefined) => (v ?? '').replace(/[\t\r\n]+/g, ' ').trim();
  const header = ['rank', 'title', 'url', 'providers', 'rrf_score', 'published_at', 'snippet'].join('\t');
  const rows = payload.merged.map((item, idx) =>
    [
      String(idx + 1),
      esc(item.title),
      esc(item.url),
      item.providers.join(','),
      item.rrfScore.toFixed(5),
      esc(item.publishedAt),
      esc(item.snippet),
    ].join('\t')
  );
  return [header, ...rows].join('\n');
}

/**
 * Formats search results as NDJSON for streaming Unix pipelines.
 */
export function formatSearchNdjson(payload: SearchRunPayload): string {
  return payload.merged.map((item) => JSON.stringify(item)).join('\n');
}

/**
 * Converts an extracted page result into a downloadable Markdown file with front-matter.
 */
export function formatExtractDownloadMarkdown(result: ExtractResult): string {
  const meta: string[] = [
    '---',
    `title: "${result.title.replace(/"/g, '\\"')}"`,
    `source_url: "${result.cleanedUrl}"`,
    `fetched_at: "${result.fetchedAt}"`,
  ];
  if (result.author) meta.push(`author: "${result.author.replace(/"/g, '\\"')}"`);
  if (result.publishedAt) meta.push(`published_at: "${result.publishedAt.replace(/"/g, '\\"')}"`);
  if (result.siteName) meta.push(`site: "${result.siteName.replace(/"/g, '\\"')}"`);
  meta.push(`words: ${result.wordCount}`, '---', '');
  return `${meta.join('\n')}\n${result.markdown}`;
}

export function safeFileSlug(title: string, fallback = 'research-export'): string {
  const slug = title
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 48);
  return slug || fallback;
}
