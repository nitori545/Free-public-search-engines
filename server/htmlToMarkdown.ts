import type { ExtractedLink } from '../src/shared/types.ts';
import { cleanTrackingUrl, isSafeHttpUrl, titleFromUrl } from '../src/shared/url.ts';

export interface HtmlConversionResult {
  title: string;
  description: string;
  author?: string;
  publishedAt?: string;
  siteName?: string;
  markdown: string;
  links: ExtractedLink[];
  strippedLinksCount: number;
  clutterNodesRemoved: number;
}

const VOID_TAGS = new Set([
  'area',
  'base',
  'br',
  'col',
  'embed',
  'hr',
  'img',
  'input',
  'link',
  'meta',
  'param',
  'source',
  'track',
  'wbr',
]);

const CLUTTER_TAGS = new Set([
  'script',
  'style',
  'noscript',
  'iframe',
  'nav',
  'footer',
  'header',
  'aside',
  'svg',
  'canvas',
  'form',
  'dialog',
  'select',
  'button',
  'template',
]);

const RAW_TEXT_TAGS = new Set(['script', 'style', 'noscript', 'textarea', 'xmp']);

const NAMED_ENTITIES: Readonly<Record<string, string>> = {
  amp: '&',
  lt: '<',
  gt: '>',
  quot: '"',
  apos: "'",
  nbsp: ' ',
  ndash: '–',
  mdash: '—',
  hellip: '…',
  copy: '©',
  reg: '®',
  trade: '™',
  lsquo: '‘',
  rsquo: '’',
  ldquo: '“',
  rdquo: '”',
  middot: '·',
  bull: '•',
};

export function decodeHtmlEntities(input: string): string {
  return input.replace(/&(#x[0-9a-fA-F]+|#\d+|[a-zA-Z]+);/g, (full, entity: string) => {
    if (entity.startsWith('#x') || entity.startsWith('#X')) {
      const code = parseInt(entity.slice(2), 16);
      return Number.isFinite(code) && code > 0 && code <= 0x10ffff
        ? String.fromCodePoint(code)
        : full;
    }
    if (entity.startsWith('#')) {
      const code = parseInt(entity.slice(1), 10);
      return Number.isFinite(code) && code > 0 && code <= 0x10ffff
        ? String.fromCodePoint(code)
        : full;
    }
    return NAMED_ENTITIES[entity.toLowerCase()] ?? full;
  });
}

function parseAttributes(raw: string): Record<string, string> {
  const attrs: Record<string, string> = {};
  let i = 0;
  const len = raw.length;
  while (i < len) {
    while (i < len && /\s/.test(raw[i])) i += 1;
    if (i >= len || raw[i] === '/') break;
    const nameStart = i;
    while (i < len && !/[\s=/>]/.test(raw[i])) i += 1;
    const name = raw.slice(nameStart, i).toLowerCase();
    if (!name) {
      i += 1;
      continue;
    }
    while (i < len && /\s/.test(raw[i])) i += 1;
    let value = '';
    if (i < len && raw[i] === '=') {
      i += 1;
      while (i < len && /\s/.test(raw[i])) i += 1;
      if (i < len && (raw[i] === '"' || raw[i] === "'")) {
        const quote = raw[i];
        i += 1;
        const valStart = i;
        while (i < len && raw[i] !== quote) i += 1;
        value = decodeHtmlEntities(raw.slice(valStart, i));
        if (i < len) i += 1;
      } else {
        const valStart = i;
        while (i < len && !/[\s>]/.test(raw[i])) i += 1;
        value = decodeHtmlEntities(raw.slice(valStart, i));
      }
    }
    attrs[name] = value;
  }
  return attrs;
}

function collapseWs(text: string): string {
  return text.replace(/[ \t\r\f]+/g, ' ').replace(/\n{3,}/g, '\n\n');
}

/**
 * Iterative O(n) HTML-to-Markdown converter with zero external dependencies,
 * strict clutter removal, metadata extraction, and tracking-stripped links.
 */
export function convertHtmlToMarkdown(
  html: string,
  baseUrl: string,
  options: { includeLinks: boolean; includeMetaHeader: boolean }
): HtmlConversionResult {
  const meta: Record<string, string> = {};
  let pageTitle = '';
  let firstH1 = '';
  let publishedTimeAttr = '';
  let clutterNodesRemoved = 0;

  const links: ExtractedLink[] = [];
  const seenLinkUrls = new Set<string>();
  let strippedLinksCount = 0;

  const blocks: string[] = [];
  let currentBlock = '';
  let blockPrefix = '';
  let inTitle = false;
  let inH1 = false;
  let inPre = false;
  let preLang = '';
  let preBuf = '';
  let inCode = false;
  let inAnchor = false;
  let anchorHref = '';
  let anchorText = '';
  let listStack: Array<{ tag: 'ul' | 'ol'; count: number }> = [];
  let tableRows: string[][] = [];
  let currentRow: string[] | null = null;
  let currentCell: string | null = null;
  let inTable = false;
  let clutterStack: string[] = [];
  let bodySeen = false;

  const flushBlock = () => {
    if (inPre) return;
    const trimmed = collapseWs(currentBlock).trim();
    if (trimmed) {
      blocks.push(blockPrefix ? `${blockPrefix}${trimmed}` : trimmed);
    }
    currentBlock = '';
    blockPrefix = '';
  };

  const appendText = (rawText: string) => {
    if (clutterStack.length > 0) return;
    const text = decodeHtmlEntities(rawText);
    if (inTitle) {
      pageTitle += text;
      return;
    }
    if (inPre) {
      preBuf += text;
      return;
    }
    if (inH1) {
      firstH1 += text;
    }
    const clean = text.replace(/\s+/g, ' ');
    if (inAnchor) {
      anchorText += clean;
      return;
    }
    if (currentCell !== null) {
      currentCell += clean;
      return;
    }
    currentBlock += clean;
  };

  const finalizeAnchor = () => {
    if (!inAnchor) return;
    const label = anchorText.replace(/\s+/g, ' ').trim();
    let rendered = label;
    if (anchorHref) {
      try {
        const resolved = new URL(anchorHref, baseUrl).href;
        if (isSafeHttpUrl(resolved)) {
          const cleaned = cleanTrackingUrl(resolved);
          if (cleaned.removedParams.length > 0) strippedLinksCount += 1;
          if (!seenLinkUrls.has(cleaned.cleaned) && links.length < 150) {
            seenLinkUrls.add(cleaned.cleaned);
            links.push({
              text: label || titleFromUrl(cleaned.cleaned),
              url: cleaned.cleaned,
              originalUrl: resolved,
              removedParams: cleaned.removedParams,
            });
          }
          if (options.includeLinks && label) {
            rendered = `[${label}](${cleaned.cleaned})`;
          }
        }
      } catch {
        // leave plain label
      }
    }
    inAnchor = false;
    anchorHref = '';
    anchorText = '';
    if (currentCell !== null) {
      currentCell += rendered;
    } else {
      currentBlock += rendered;
    }
  };

  const handleOpenTag = (tag: string, attrs: Record<string, string>, selfClosing: boolean) => {
    if (tag === 'meta') {
      const key = (attrs.property || attrs.name || '').toLowerCase();
      if (key && attrs.content && !meta[key]) {
        meta[key] = attrs.content.trim();
      }
      return;
    }
    if (tag === 'title') {
      inTitle = true;
      return;
    }
    if (tag === 'body') {
      bodySeen = true;
      return;
    }

    if (clutterStack.length > 0) {
      if (CLUTTER_TAGS.has(tag) && !VOID_TAGS.has(tag) && !selfClosing) {
        clutterStack.push(tag);
      }
      return;
    }

    if (
      CLUTTER_TAGS.has(tag) ||
      attrs['aria-hidden'] === 'true' ||
      attrs.role === 'navigation' ||
      attrs.role === 'banner' ||
      attrs.role === 'contentinfo'
    ) {
      clutterNodesRemoved += 1;
      if (!VOID_TAGS.has(tag) && !selfClosing) {
        clutterStack.push(tag);
      }
      return;
    }

    if (tag === 'time' && attrs.datetime && !publishedTimeAttr) {
      publishedTimeAttr = attrs.datetime.trim();
    }

    if (!bodySeen && !/^(h[1-6]|p|pre|ul|ol|blockquote|table|article|main)$/.test(tag)) {
      return;
    }

    if (tag === 'br') {
      if (currentCell !== null) currentCell += ' ';
      else if (inPre) preBuf += '\n';
      else currentBlock += '\n';
      return;
    }
    if (tag === 'hr') {
      flushBlock();
      blocks.push('---');
      return;
    }
    if (/^h[1-6]$/.test(tag)) {
      flushBlock();
      if (tag === 'h1') inH1 = true;
      blockPrefix = `${'#'.repeat(Number(tag[1]))} `;
      return;
    }
    if (tag === 'p' || tag === 'div' || tag === 'section' || tag === 'article' || tag === 'main') {
      flushBlock();
      return;
    }
    if (tag === 'blockquote') {
      flushBlock();
      blockPrefix = '> ';
      return;
    }
    if (tag === 'pre') {
      flushBlock();
      inPre = true;
      preBuf = '';
      preLang = '';
      return;
    }
    if (tag === 'code') {
      if (inPre) {
        const match = (attrs.class || '').match(/language-([a-z0-9_+-]+)/i);
        if (match) preLang = match[1];
      } else {
        inCode = true;
        if (currentCell !== null) currentCell += '`';
        else currentBlock += '`';
      }
      return;
    }
    if (tag === 'strong' || tag === 'b') {
      if (currentCell !== null) currentCell += '**';
      else if (inAnchor) anchorText += '**';
      else currentBlock += '**';
      return;
    }
    if (tag === 'em' || tag === 'i') {
      if (currentCell !== null) currentCell += '*';
      else if (inAnchor) anchorText += '*';
      else currentBlock += '*';
      return;
    }
    if (tag === 'a') {
      finalizeAnchor();
      inAnchor = true;
      anchorHref = attrs.href?.trim() || '';
      anchorText = '';
      return;
    }
    if (tag === 'ul' || tag === 'ol') {
      flushBlock();
      listStack.push({ tag, count: 0 });
      return;
    }
    if (tag === 'li') {
      flushBlock();
      const top = listStack[listStack.length - 1];
      if (top) {
        top.count += 1;
        blockPrefix = top.tag === 'ol' ? `${top.count}. ` : '- ';
      } else {
        blockPrefix = '- ';
      }
      return;
    }
    if (tag === 'table') {
      flushBlock();
      inTable = true;
      tableRows = [];
      return;
    }
    if (inTable && tag === 'tr') {
      currentRow = [];
      return;
    }
    if (inTable && (tag === 'td' || tag === 'th')) {
      currentCell = '';
    }
  };

  const handleCloseTag = (tag: string) => {
    if (tag === 'title') {
      inTitle = false;
      return;
    }
    if (clutterStack.length > 0) {
      const idx = clutterStack.lastIndexOf(tag);
      if (idx !== -1) {
        clutterStack = clutterStack.slice(0, idx);
      }
      return;
    }
    if (tag === 'h1') {
      inH1 = false;
      flushBlock();
      return;
    }
    if (/^h[2-6]$/.test(tag) || tag === 'p' || tag === 'blockquote' || tag === 'li') {
      finalizeAnchor();
      flushBlock();
      return;
    }
    if (tag === 'pre') {
      if (inPre) {
        const code = preBuf.replace(/\n$/, '');
        if (code.trim()) {
          blocks.push(`\`\`\`${preLang}\n${code}\n\`\`\``);
        }
        inPre = false;
        preBuf = '';
        preLang = '';
      }
      return;
    }
    if (tag === 'code' && !inPre && inCode) {
      inCode = false;
      if (currentCell !== null) currentCell += '`';
      else currentBlock += '`';
      return;
    }
    if (tag === 'strong' || tag === 'b') {
      if (currentCell !== null) currentCell += '**';
      else if (inAnchor) anchorText += '**';
      else currentBlock += '**';
      return;
    }
    if (tag === 'em' || tag === 'i') {
      if (currentCell !== null) currentCell += '*';
      else if (inAnchor) anchorText += '*';
      else currentBlock += '*';
      return;
    }
    if (tag === 'a') {
      finalizeAnchor();
      return;
    }
    if (tag === 'ul' || tag === 'ol') {
      flushBlock();
      if (listStack.length > 0) listStack.pop();
      return;
    }
    if (inTable && (tag === 'td' || tag === 'th')) {
      if (currentRow && currentCell !== null) {
        currentRow.push(currentCell.replace(/\s+/g, ' ').replace(/\|/g, '\\|').trim());
      }
      currentCell = null;
      return;
    }
    if (inTable && tag === 'tr') {
      if (currentRow && currentRow.length > 0) {
        tableRows.push(currentRow);
      }
      currentRow = null;
      return;
    }
    if (inTable && tag === 'table') {
      if (tableRows.length > 0) {
        const cols = Math.max(...tableRows.map((r) => r.length));
        const pad = (r: string[]) =>
          Array.from({ length: cols }, (_, i) => r[i] ?? '').join(' | ');
        const header = `| ${pad(tableRows[0])} |`;
        const sep = `| ${Array.from({ length: cols }, () => '---').join(' | ')} |`;
        const bodyRows = tableRows.slice(1).map((r) => `| ${pad(r)} |`);
        blocks.push([header, sep, ...bodyRows].join('\n'));
      }
      inTable = false;
      tableRows = [];
      currentRow = null;
      currentCell = null;
    }
  };

  // Iterative single-pass scanner
  let i = 0;
  const len = html.length;
  while (i < len) {
    const lt = html.indexOf('<', i);
    if (lt === -1) {
      appendText(html.slice(i));
      break;
    }
    if (lt > i) {
      appendText(html.slice(i, lt));
    }

    // HTML comment
    if (html.startsWith('<!--', lt)) {
      const end = html.indexOf('-->', lt + 4);
      i = end === -1 ? len : end + 3;
      continue;
    }

    // Doctype / PI
    if (html.startsWith('<!', lt) || html.startsWith('<?', lt)) {
      const end = html.indexOf('>', lt + 2);
      i = end === -1 ? len : end + 1;
      continue;
    }

    const gt = html.indexOf('>', lt + 1);
    if (gt === -1) break;

    const rawTag = html.slice(lt + 1, gt).trim();
    i = gt + 1;
    if (!rawTag) continue;

    if (rawTag.startsWith('/')) {
      const closeName = rawTag.slice(1).trim().split(/\s+/)[0]?.toLowerCase() || '';
      if (closeName) handleCloseTag(closeName);
      continue;
    }

    const selfClosing = rawTag.endsWith('/');
    const cleanedTag = selfClosing ? rawTag.slice(0, -1).trim() : rawTag;
    const wsIdx = cleanedTag.search(/\s/);
    const tagName = (wsIdx === -1 ? cleanedTag : cleanedTag.slice(0, wsIdx)).toLowerCase();
    if (!/^[a-z][a-z0-9-]*$/.test(tagName)) continue;

    const attrsStr = wsIdx === -1 ? '' : cleanedTag.slice(wsIdx + 1);
    const attrs = attrsStr ? parseAttributes(attrsStr) : {};
    handleOpenTag(tagName, attrs, selfClosing);

    // Skip raw text content inside <script>, <style>, <noscript>, etc.
    if (RAW_TEXT_TAGS.has(tagName) && !selfClosing) {
      const closeRegex = new RegExp(`<\\s*\\/\\s*${tagName}\\s*>`, 'ig');
      closeRegex.lastIndex = i;
      const closeMatch = closeRegex.exec(html);
      if (closeMatch) {
        i = closeMatch.index + closeMatch[0].length;
        handleCloseTag(tagName);
      } else {
        i = len;
      }
    }
  }

  finalizeAnchor();
  flushBlock();

  const resolvedTitle = (
    meta['og:title'] ||
    decodeHtmlEntities(pageTitle) ||
    firstH1 ||
    titleFromUrl(baseUrl)
  )
    .replace(/\s+/g, ' ')
    .trim();

  const description = (meta['og:description'] || meta.description || '').replace(/\s+/g, ' ').trim();
  const headerParts: string[] = [];
  if (options.includeMetaHeader) {
    headerParts.push(`# ${resolvedTitle}`);
    if (description) headerParts.push(`> ${description}`);
  }

  const markdown = [...headerParts, ...blocks].join('\n\n').replace(/\n{3,}/g, '\n\n').trim();

  return {
    title: resolvedTitle,
    description,
    author: meta.author || meta['article:author'] || undefined,
    publishedAt: meta['article:published_time'] || publishedTimeAttr || undefined,
    siteName: meta['og:site_name'] || undefined,
    markdown,
    links,
    strippedLinksCount,
    clutterNodesRemoved,
  };
}
