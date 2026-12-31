import { countWords, sanitizeText } from '../src/shared/sanitizer.ts';
import type { ExtractRequestInput, ExtractResult } from '../src/shared/types.ts';
import { cleanTrackingUrl, titleFromUrl } from '../src/shared/url.ts';
import { convertHtmlToMarkdown } from './htmlToMarkdown.ts';
import { fetchSafeWebPage } from './net.ts';

export async function extractUrlToMarkdown(input: ExtractRequestInput): Promise<ExtractResult> {
  const preClean = cleanTrackingUrl(input.url);
  if (!preClean.valid) {
    throw new Error(preClean.error || 'Please provide a valid http:// or https:// URL.');
  }

  const t0 = Date.now();
  const fetched = await fetchSafeWebPage(preClean.cleaned);
  const durationMs = Date.now() - t0;

  if (fetched.status >= 400) {
    throw new Error(`Target site responded with HTTP ${fetched.status}.`);
  }

  const lowerType = fetched.contentType.toLowerCase();
  const sanitizeMode = input.sanitizeMode ?? 'redact';
  const stripUnicode = input.stripUnicode ?? true;
  const stripScripts = input.stripScripts ?? true;
  const includeLinks = input.includeLinks ?? true;
  const includeMetaHeader = input.includeMetaHeader ?? true;

  // Handle plain text or markdown directly
  if (lowerType.includes('text/plain') || lowerType.includes('text/markdown')) {
    const title = titleFromUrl(fetched.finalUrl);
    const san = sanitizeText(fetched.body, {
      mode: sanitizeMode,
      stripUnicode,
      stripScripts,
    });
    const { cleaned, ...sanitizeMeta } = san;
    return {
      requestedUrl: input.url,
      finalUrl: fetched.finalUrl,
      cleanedUrl: preClean.cleaned,
      removedUrlParams: preClean.removedParams,
      title,
      description: '',
      markdown: san.blocked ? '' : cleaned,
      wordCount: san.blocked ? 0 : countWords(cleaned),
      charCount: san.blocked ? 0 : cleaned.length,
      fetchedAt: new Date().toISOString(),
      durationMs,
      contentType: fetched.contentType,
      status: fetched.status,
      links: [],
      strippedLinksCount: 0,
      clutterNodesRemoved: 0,
      sanitize: sanitizeMeta,
    };
  }

  const converted = convertHtmlToMarkdown(fetched.body, fetched.finalUrl, {
    includeLinks,
    includeMetaHeader,
  });

  const san = sanitizeText(converted.markdown, {
    mode: sanitizeMode,
    stripUnicode,
    stripScripts,
    stripHtmlComments: true,
  });
  const { cleaned, ...sanitizeMeta } = san;

  return {
    requestedUrl: input.url,
    finalUrl: fetched.finalUrl,
    cleanedUrl: preClean.cleaned,
    removedUrlParams: preClean.removedParams,
    title: converted.title,
    description: converted.description,
    author: converted.author,
    publishedAt: converted.publishedAt,
    siteName: converted.siteName,
    markdown: san.blocked ? '' : cleaned,
    wordCount: san.blocked ? 0 : countWords(cleaned),
    charCount: san.blocked ? 0 : cleaned.length,
    fetchedAt: new Date().toISOString(),
    durationMs,
    contentType: fetched.contentType,
    status: fetched.status,
    links: converted.links,
    strippedLinksCount: converted.strippedLinksCount,
    clutterNodesRemoved: converted.clutterNodesRemoved,
    sanitize: sanitizeMeta,
  };
}
