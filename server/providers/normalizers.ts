import type { ProviderId, SearchResultItem } from '../../src/shared/types.ts';
import { isSafeHttpUrl, titleFromUrl } from '../../src/shared/url.ts';
import { decodeHtmlEntities } from '../htmlToMarkdown.ts';

function stripHtmlTags(raw: unknown): string | undefined {
  if (typeof raw !== 'string') return undefined;
  const cleaned = decodeHtmlEntities(raw.replace(/<[^>]+>/g, ' '))
    .replace(/\s+/g, ' ')
    .trim();
  return cleaned || undefined;
}

function reconstructOpenAlexAbstract(inverted: unknown): string | undefined {
  if (!inverted || typeof inverted !== 'object') return undefined;
  const words: Array<[number, string]> = [];
  for (const [word, positions] of Object.entries(inverted as Record<string, unknown>)) {
    if (!Array.isArray(positions)) continue;
    for (const pos of positions) {
      if (typeof pos === 'number' && Number.isInteger(pos) && pos >= 0 && pos < 200) {
        words.push([pos, word]);
      }
    }
  }
  if (words.length === 0) return undefined;
  words.sort((a, b) => a[0] - b[0]);
  return words.map(([, w]) => w).join(' ').slice(0, 420);
}

function extractXmlTag(block: string, tag: string): string | undefined {
  const re = new RegExp(`<${tag}(?:\\s[^>]*)?>([\\s\\S]*?)<\\/${tag}>`, 'i');
  const match = block.match(re);
  if (!match) return undefined;
  return decodeHtmlEntities(match[1].replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, '$1'))
    .replace(/\s+/g, ' ')
    .trim();
}

function asStr(v: unknown): string | undefined {
  return typeof v === 'string' && v.trim() ? v.trim() : undefined;
}

function asNum(v: unknown): number | undefined {
  return typeof v === 'number' && Number.isFinite(v) ? v : undefined;
}

function asDicts(v: unknown): Array<Record<string, unknown>> {
  if (!Array.isArray(v)) return [];
  return v.filter((x): x is Record<string, unknown> => Boolean(x) && typeof x === 'object');
}

function makeResult(
  title: unknown,
  url: unknown,
  extras: { snippet?: unknown; score?: unknown; source?: unknown; publishedAt?: unknown } = {}
): SearchResultItem | null {
  const t = asStr(title);
  const u = asStr(url);
  if (!t || !u || !isSafeHttpUrl(u)) return null;
  const item: SearchResultItem = { title: t, url: u };
  const snippet = asStr(extras.snippet);
  const score = asNum(extras.score);
  const source = asStr(extras.source);
  const publishedAt = asStr(extras.publishedAt);
  if (snippet) item.snippet = snippet;
  if (score !== undefined) item.score = score;
  if (source) item.source = source;
  if (publishedAt) item.publishedAt = publishedAt;
  return item;
}

function collect(
  items: unknown,
  keys: { url?: string; snippet?: string; score?: string; source?: string; date?: string } = {}
): SearchResultItem[] {
  const out: SearchResultItem[] = [];
  for (const raw of asDicts(items)) {
    const item = makeResult(raw.title, raw[keys.url ?? 'url'], {
      snippet: raw[keys.snippet ?? 'snippet'],
      score: keys.score ? raw[keys.score] : undefined,
      source: keys.source ? raw[keys.source] : undefined,
      publishedAt: keys.date ? raw[keys.date] : undefined,
    });
    if (item) out.push(item);
  }
  return out;
}

function joinMwmblSegments(raw: unknown): string {
  if (typeof raw === 'string') return raw.trim();
  if (!Array.isArray(raw)) return '';
  return raw
    .map((seg) => {
      if (typeof seg === 'string') return seg;
      if (seg && typeof seg === 'object' && typeof (seg as { value?: unknown }).value === 'string') {
        return (seg as { value: string }).value;
      }
      return '';
    })
    .join('')
    .trim();
}

function normalizeDuckDuckGo(payload: Record<string, unknown>): SearchResultItem[] {
  const out: SearchResultItem[] = [];
  const seen = new Set<string>();

  const push = (title: unknown, url: unknown, snippet: unknown) => {
    const item = makeResult(title, url, { snippet });
    if (item && !seen.has(item.url)) {
      seen.add(item.url);
      out.push(item);
    }
  };

  if (asStr(payload.AbstractURL)) {
    push(
      asStr(payload.Heading) || payload.AbstractURL,
      payload.AbstractURL,
      asStr(payload.AbstractText) || payload.Abstract
    );
  }

  if (asStr(payload.DefinitionURL)) {
    push(
      asStr(payload.DefinitionSource) || payload.DefinitionURL,
      payload.DefinitionURL,
      payload.Definition
    );
  }

  const answer = asStr(payload.Answer);
  if (answer && out.length === 0) {
    const fallbackUrl =
      asStr(payload.AbstractURL) ||
      `https://duckduckgo.com/?q=${encodeURIComponent(asStr(payload.Heading) ?? '')}`;
    push(asStr(payload.AnswerType) || 'Instant answer', fallbackUrl, answer);
  }

  const walkTopics = (items: unknown) => {
    for (const raw of asDicts(items)) {
      if (Array.isArray(raw.Topics)) {
        walkTopics(raw.Topics);
        continue;
      }
      const url = asStr(raw.FirstURL);
      const text = asStr(raw.Text);
      if (url && text) {
        const dash = text.indexOf(' - ');
        const title = dash > 0 ? text.slice(0, dash) : text.slice(0, 96);
        push(title, url, text);
      }
    }
  };

  walkTopics(payload.RelatedTopics);
  walkTopics(payload.Results);
  return out;
}

function normalizeResponsesApi(payload: Record<string, unknown>): SearchResultItem[] {
  const out: SearchResultItem[] = [];
  const seen = new Set<string>();
  const output = asDicts(payload.output);

  let text = '';
  const annotations: Array<Record<string, unknown>> = [];
  const visited: Array<{ url: string; title?: string }> = [];
  const callSources: Array<Record<string, unknown>> = [];

  for (const item of output) {
    if (item.type === 'web_search_call' && item.action && typeof item.action === 'object') {
      const action = item.action as Record<string, unknown>;
      for (const s of asDicts(action.sources)) callSources.push(s);
      const url = asStr(action.url);
      if (url) visited.push({ url, title: asStr(action.title) });
    } else if (item.type === 'message') {
      for (const c of asDicts(item.content)) {
        if ((c.type === 'output_text' || c.type === 'text') && asStr(c.text)) {
          text = asStr(c.text) ?? '';
        }
        for (const a of asDicts(c.annotations)) annotations.push(a);
      }
    }
  }

  for (const ann of annotations) {
    if (ann.type === 'url_citation' || ann.type === 'web_search_result_location') {
      const item = makeResult(ann.title || ann.url, ann.url, {
        snippet: asStr(ann.cited_text) || text,
      });
      if (item && !seen.has(item.url)) {
        seen.add(item.url);
        out.push(item);
      }
    }
  }
  if (out.length > 0) return out;

  for (const v of visited) {
    const item = makeResult(v.title || titleFromUrl(v.url), v.url, { snippet: text });
    if (item && !seen.has(item.url)) {
      seen.add(item.url);
      out.push(item);
    }
  }
  if (out.length > 0) return out;

  for (const s of callSources) {
    const item = makeResult(s.title || s.url, s.url, { snippet: text });
    if (item && !seen.has(item.url)) {
      seen.add(item.url);
      out.push(item);
    }
  }
  if (out.length > 0) return out;

  if (Array.isArray(payload.citations)) {
    for (const c of payload.citations) {
      const url = typeof c === 'string' ? c : (c as Record<string, unknown>)?.url;
      const title =
        typeof c === 'object' && c ? (c as Record<string, unknown>).title || url : url;
      const item = makeResult(title, url, { snippet: text });
      if (item && !seen.has(item.url)) {
        seen.add(item.url);
        out.push(item);
      }
    }
  }
  if (out.length > 0) return out;

  if (text) {
    for (const match of text.matchAll(/\[([^\]]+)\]\((https?:\/\/[^\s)]+)\)/g)) {
      const url = match[2].replace(/[.,;:]+$/, '');
      const item = makeResult(match[1] || titleFromUrl(url), url, { snippet: text });
      if (item && !seen.has(item.url)) {
        seen.add(item.url);
        out.push(item);
      }
    }
    for (const match of text.matchAll(/https?:\/\/[^\s)>\]]+/g)) {
      const url = match[0].replace(/[.,;:)]+$/, '');
      const item = makeResult(titleFromUrl(url), url, { snippet: text });
      if (item && !seen.has(item.url)) {
        seen.add(item.url);
        out.push(item);
      }
    }
  }
  return out;
}

function normalizeAnthropic(payload: Record<string, unknown>): SearchResultItem[] {
  const out: SearchResultItem[] = [];
  const seen = new Set<string>();
  const textParts: string[] = [];
  const citations: Array<Record<string, unknown>> = [];
  const rawResults: Array<Record<string, unknown>> = [];

  for (const block of asDicts(payload.content)) {
    if (block.type === 'text' && asStr(block.text)) {
      textParts.push(asStr(block.text) as string);
      for (const c of asDicts(block.citations)) citations.push(c);
    } else if (block.type === 'web_search_tool_result') {
      for (const r of asDicts(block.content)) {
        if (r.type === 'web_search_result') rawResults.push(r);
      }
    }
  }

  const combinedText = textParts.join('\n\n').trim() || undefined;
  const citeMap = new Map<string, string>();
  for (const c of citations) {
    const u = asStr(c.url);
    const txt = asStr(c.cited_text);
    if (u && txt && !citeMap.has(u)) citeMap.set(u, txt);
  }

  for (const raw of rawResults) {
    const url = asStr(raw.url);
    if (!url || seen.has(url)) continue;
    const item = makeResult(raw.title, url, {
      snippet: citeMap.get(url) || combinedText,
      publishedAt: raw.page_age,
    });
    if (item) {
      seen.add(url);
      out.push(item);
    }
  }

  if (out.length === 0) {
    for (const c of citations) {
      const url = asStr(c.url);
      if (!url || seen.has(url)) continue;
      const item = makeResult(c.title || url, url, {
        snippet: asStr(c.cited_text) || combinedText,
      });
      if (item) {
        seen.add(url);
        out.push(item);
      }
    }
  }
  return out;
}

export type ProviderNormalizer = (payload: Record<string, unknown>) => SearchResultItem[];

export const PROVIDER_NORMALIZERS: Record<ProviderId, ProviderNormalizer> = {
  duckduckgo: normalizeDuckDuckGo,

  mwmbl: (payload) => {
    const list = Array.isArray(payload._array)
      ? payload._array
      : Array.isArray(payload.results)
        ? payload.results
        : [];
    const out: SearchResultItem[] = [];
    for (const raw of asDicts(list)) {
      const item = makeResult(joinMwmblSegments(raw.title), raw.url, {
        snippet: joinMwmblSegments(raw.extract),
        source: raw.source,
      });
      if (item) out.push(item);
    }
    return out;
  },

  wikipedia: (payload) => {
    const queryObj =
      payload.query && typeof payload.query === 'object'
        ? (payload.query as Record<string, unknown>)
        : {};
    const out: SearchResultItem[] = [];
    for (const raw of asDicts(queryObj.search)) {
      const title = asStr(raw.title);
      if (!title) continue;
      const url = `https://en.wikipedia.org/wiki/${encodeURIComponent(title.replace(/ /g, '_'))}`;
      const item = makeResult(title, url, {
        snippet: stripHtmlTags(raw.snippet),
        publishedAt: typeof raw.timestamp === 'string' ? raw.timestamp.slice(0, 10) : undefined,
        source: 'wikipedia.org',
      });
      if (item) out.push(item);
    }
    return out;
  },

  wikidata: (payload) => {
    const out: SearchResultItem[] = [];
    for (const raw of asDicts(payload.search)) {
      const id = asStr(raw.id);
      const label = asStr(raw.label) || id;
      const url = asStr(raw.concepturi) || (id ? `https://www.wikidata.org/wiki/${id}` : undefined);
      const item = makeResult(label, url, {
        snippet: asStr(raw.description) || (id ? `Wikidata entity ${id}` : undefined),
        source: 'wikidata.org',
      });
      if (item) out.push(item);
    }
    return out;
  },

  'hn-algolia': (payload) => {
    const out: SearchResultItem[] = [];
    for (const raw of asDicts(payload.hits)) {
      const objectId = asStr(raw.objectID);
      const title = asStr(raw.title) || asStr(raw.story_title);
      const url =
        asStr(raw.url) ||
        asStr(raw.story_url) ||
        (objectId ? `https://news.ycombinator.com/item?id=${objectId}` : undefined);
      const points = asNum(raw.points);
      const comments = asNum(raw.num_comments);
      const parts: string[] = [];
      if (points !== undefined) parts.push(`${points} points`);
      if (comments !== undefined) parts.push(`${comments} comments`);
      if (asStr(raw.author)) parts.push(`by ${asStr(raw.author)}`);
      const commentText = stripHtmlTags(raw.comment_text);
      const snippet = commentText || (parts.length > 0 ? parts.join(' · ') : undefined);
      const item = makeResult(title, url, {
        snippet,
        publishedAt: typeof raw.created_at === 'string' ? raw.created_at.slice(0, 10) : undefined,
        source: 'news.ycombinator.com',
      });
      if (item) out.push(item);
    }
    return out;
  },

  stackexchange: (payload) => {
    const out: SearchResultItem[] = [];
    for (const raw of asDicts(payload.items)) {
      const title = stripHtmlTags(raw.title);
      const url = asStr(raw.link);
      const score = asNum(raw.score);
      const answers = asNum(raw.answer_count);
      const tags = Array.isArray(raw.tags)
        ? raw.tags.filter((t): t is string => typeof t === 'string').slice(0, 4)
        : [];
      const metaParts: string[] = [];
      if (score !== undefined) metaParts.push(`Score ${score}`);
      if (answers !== undefined) metaParts.push(`${answers} answer${answers === 1 ? '' : 's'}`);
      if (raw.is_answered === true) metaParts.push('Answered');
      if (tags.length > 0) metaParts.push(`Tags: ${tags.join(', ')}`);
      const created = asNum(raw.creation_date);
      const item = makeResult(title, url, {
        snippet: metaParts.join(' · ') || undefined,
        publishedAt: created ? new Date(created * 1000).toISOString().slice(0, 10) : undefined,
        source: 'stackoverflow.com',
      });
      if (item) out.push(item);
    }
    return out;
  },

  mdn: (payload) => {
    const out: SearchResultItem[] = [];
    for (const raw of asDicts(payload.documents)) {
      const mdnPath = asStr(raw.mdn_url);
      const url = mdnPath
        ? mdnPath.startsWith('http')
          ? mdnPath
          : `https://developer.mozilla.org${mdnPath}`
        : undefined;
      const item = makeResult(raw.title, url, {
        snippet: stripHtmlTags(raw.summary),
        score: asNum(raw.score),
        source: 'developer.mozilla.org',
      });
      if (item) out.push(item);
    }
    return out;
  },

  github: (payload) => {
    const out: SearchResultItem[] = [];
    for (const raw of asDicts(payload.items)) {
      const name = asStr(raw.full_name) || asStr(raw.name);
      const desc = asStr(raw.description);
      const stars = asNum(raw.stargazers_count);
      const lang = asStr(raw.language);
      const extras: string[] = [];
      if (stars !== undefined) extras.push(`${stars.toLocaleString()} stars`);
      if (lang) extras.push(lang);
      const snippet = [desc, extras.join(' · ')].filter(Boolean).join(' — ') || undefined;
      const item = makeResult(name, raw.html_url, {
        snippet,
        publishedAt: typeof raw.pushed_at === 'string' ? raw.pushed_at.slice(0, 10) : undefined,
        source: 'github.com',
      });
      if (item) out.push(item);
    }
    return out;
  },

  openalex: (payload) => {
    const out: SearchResultItem[] = [];
    for (const raw of asDicts(payload.results)) {
      const title = asStr(raw.display_name) || asStr(raw.title);
      const primaryLoc =
        raw.primary_location && typeof raw.primary_location === 'object'
          ? (raw.primary_location as Record<string, unknown>)
          : undefined;
      const landingUrl = primaryLoc ? asStr(primaryLoc.landing_page_url) : undefined;
      const url = landingUrl || asStr(raw.doi) || asStr(raw.id);
      const abstract = reconstructOpenAlexAbstract(raw.abstract_inverted_index);
      const cited = asNum(raw.cited_by_count);
      const year = asNum(raw.publication_year);
      const metaPrefix = [
        year ? String(year) : undefined,
        cited !== undefined ? `${cited.toLocaleString()} citations` : undefined,
      ]
        .filter(Boolean)
        .join(' · ');
      const snippet = [metaPrefix, abstract].filter(Boolean).join(' — ') || undefined;
      const item = makeResult(title, url, {
        snippet,
        publishedAt: asStr(raw.publication_date) || (year ? String(year) : undefined),
        source: 'openalex.org',
      });
      if (item) out.push(item);
    }
    return out;
  },

  arxiv: (payload) => {
    const xml = typeof payload._xml === 'string' ? payload._xml : '';
    if (!xml) return [];
    const out: SearchResultItem[] = [];
    const entries = xml.match(/<entry>[\s\S]*?<\/entry>/gi) || [];
    for (const entry of entries) {
      const title = extractXmlTag(entry, 'title');
      const idUrl = extractXmlTag(entry, 'id');
      const summary = extractXmlTag(entry, 'summary');
      const published = extractXmlTag(entry, 'published');
      const item = makeResult(title, idUrl, {
        snippet: summary ? summary.slice(0, 360) : undefined,
        publishedAt: published ? published.slice(0, 10) : undefined,
        source: 'arxiv.org',
      });
      if (item) out.push(item);
    }
    return out;
  },

  crossref: (payload) => {
    const message =
      payload.message && typeof payload.message === 'object'
        ? (payload.message as Record<string, unknown>)
        : {};
    const out: SearchResultItem[] = [];
    for (const raw of asDicts(message.items)) {
      const titleArr = Array.isArray(raw.title) ? raw.title : [];
      const title = typeof titleArr[0] === 'string' ? titleArr[0] : undefined;
      const doi = asStr(raw.DOI);
      const url = asStr(raw.URL) || (doi ? `https://doi.org/${doi}` : undefined);
      const containerArr = Array.isArray(raw['container-title']) ? raw['container-title'] : [];
      const venue = typeof containerArr[0] === 'string' ? containerArr[0] : undefined;
      const citations = asNum(raw['is-referenced-by-count']);
      const abstract = stripHtmlTags(raw.abstract);
      const issued = raw.issued as { 'date-parts'?: number[][] } | undefined;
      const year = issued?.['date-parts']?.[0]?.[0];
      const meta = [
        venue,
        citations !== undefined ? `${citations.toLocaleString()} citations` : undefined,
        doi ? `DOI: ${doi}` : undefined,
      ]
        .filter(Boolean)
        .join(' · ');
      const item = makeResult(title, url, {
        snippet: [meta, abstract].filter(Boolean).join(' — ') || undefined,
        publishedAt: year ? String(year) : undefined,
        source: 'crossref.org',
      });
      if (item) out.push(item);
    }
    return out;
  },

  'internet-archive': (payload) => {
    const response =
      payload.response && typeof payload.response === 'object'
        ? (payload.response as Record<string, unknown>)
        : {};
    const out: SearchResultItem[] = [];
    for (const raw of asDicts(response.docs)) {
      const identifier = asStr(raw.identifier);
      if (!identifier) continue;
      const rawTitle = Array.isArray(raw.title) ? raw.title[0] : raw.title;
      const rawDesc = Array.isArray(raw.description) ? raw.description[0] : raw.description;
      const rawCreator = Array.isArray(raw.creator) ? raw.creator[0] : raw.creator;
      const creator = asStr(rawCreator);
      const desc = stripHtmlTags(rawDesc);
      const snippet = [creator ? `By ${creator}` : undefined, desc]
        .filter(Boolean)
        .join(' · ')
        .slice(0, 320);
      const dateStr = asStr(raw.date);
      const item = makeResult(rawTitle || identifier, `https://archive.org/details/${identifier}`, {
        snippet: snippet || undefined,
        publishedAt: dateStr ? dateStr.slice(0, 10) : undefined,
        source: 'archive.org',
      });
      if (item) out.push(item);
    }
    return out;
  },

  openlibrary: (payload) => {
    const out: SearchResultItem[] = [];
    for (const raw of asDicts(payload.docs)) {
      const key = asStr(raw.key);
      const title = asStr(raw.title);
      if (!key || !title) continue;
      const authors = Array.isArray(raw.author_name)
        ? raw.author_name.filter((a): a is string => typeof a === 'string').slice(0, 3)
        : [];
      const year = asNum(raw.first_publish_year);
      const subjects = Array.isArray(raw.subject)
        ? raw.subject.filter((s): s is string => typeof s === 'string').slice(0, 4)
        : [];
      const parts: string[] = [];
      if (authors.length > 0) parts.push(`By ${authors.join(', ')}`);
      if (year) parts.push(`First published ${year}`);
      if (subjects.length > 0) parts.push(subjects.join(', '));
      const item = makeResult(title, `https://openlibrary.org${key}`, {
        snippet: parts.join(' · ') || undefined,
        publishedAt: year ? String(year) : undefined,
        source: 'openlibrary.org',
      });
      if (item) out.push(item);
    }
    return out;
  },

  npm: (payload) => {
    const out: SearchResultItem[] = [];
    for (const raw of asDicts(payload.objects)) {
      const pkg =
        raw.package && typeof raw.package === 'object'
          ? (raw.package as Record<string, unknown>)
          : {};
      const links =
        pkg.links && typeof pkg.links === 'object' ? (pkg.links as Record<string, unknown>) : {};
      const name = asStr(pkg.name);
      const version = asStr(pkg.version);
      const url = asStr(links.npm) || (name ? `https://www.npmjs.com/package/${name}` : undefined);
      const desc = asStr(pkg.description);
      const scoreObj =
        raw.score && typeof raw.score === 'object' ? (raw.score as Record<string, unknown>) : {};
      const snippet = [version ? `v${version}` : undefined, desc].filter(Boolean).join(' · ');
      const item = makeResult(name, url, {
        snippet: snippet || undefined,
        score: asNum(scoreObj.final),
        publishedAt: typeof pkg.date === 'string' ? pkg.date.slice(0, 10) : undefined,
        source: 'npmjs.com',
      });
      if (item) out.push(item);
    }
    return out;
  },

  exa: (payload) => {
    const list = asDicts(payload.results).map((r) => ({
      ...r,
      snippet: r.text || r.snippet,
    }));
    return collect(list, { score: 'score', date: 'publishedDate' });
  },

  tavily: (payload) =>
    collect(payload.results, { snippet: 'content', score: 'score', date: 'published_date' }),

  brave: (payload) => {
    const web = payload.web && typeof payload.web === 'object' ? (payload.web as Record<string, unknown>) : {};
    return collect(web.results, { snippet: 'description', date: 'page_age' });
  },

  serper: (payload) => collect(payload.organic, { url: 'link', date: 'date' }),

  'google-cse': (payload) => collect(payload.items, { url: 'link' }),

  'z-ai': (payload) =>
    collect(payload.search_result, {
      url: 'link',
      snippet: 'content',
      source: 'media',
      date: 'publish_date',
    }),

  perplexity: (payload) => {
    if (Array.isArray(payload.results)) {
      const list = asDicts(payload.results).map((r) => ({
        ...r,
        date: r.date || r.last_updated,
      }));
      const out = collect(list, { date: 'date' });
      if (out.length > 0) return out;
    }
    if (Array.isArray(payload.search_results)) {
      const out = collect(payload.search_results, { date: 'date', source: 'source' });
      if (out.length > 0) return out;
    }
    const cites = Array.isArray(payload.citations) ? payload.citations : [];
    return cites
      .map((u) => makeResult(u, u))
      .filter((x): x is SearchResultItem => x !== null);
  },

  xai: normalizeResponsesApi,
  openai: normalizeResponsesApi,
  anthropic: normalizeAnthropic,
};
