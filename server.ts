import dotenv from 'dotenv';
import express, { type Request, type Response } from 'express';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { z } from 'zod';
import { MEDIA_PROVIDER_IDS } from './src/shared/media.ts';
import { PROVIDER_IDS } from './src/shared/providers.ts';
import type { MediaProviderId, ProviderId } from './src/shared/types.ts';
import { listProviderStatuses } from './server/config.ts';
import { extractUrlToMarkdown } from './server/extractor.ts';
import { resolveInternetArchiveAudio, runMediaSearch } from './server/mediaProviders.ts';
import { stripMediaMetadata } from './server/metadataStrip.ts';
import { NetworkError, UnsafeUrlError, fetchSafeBinary } from './server/net.ts';
import { runSearch } from './server/searchRunner.ts';

dotenv.config();

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const providerIdEnum = z.enum(PROVIDER_IDS as [ProviderId, ...ProviderId[]]);
const mediaProviderIdEnum = z.enum(MEDIA_PROVIDER_IDS as [MediaProviderId, ...MediaProviderId[]]);

const searchRequestSchema = z.object({
  query: z.string().trim().min(1, 'Query is required.').max(400),
  mode: z.enum(['single', 'parallel', 'fallback']).default('fallback'),
  providers: z.array(providerIdEnum).max(24).optional(),
  maxResults: z.number().int().min(1).max(30).optional(),
  allowedDomains: z.array(z.string().trim().min(1).max(120)).max(20).optional(),
  blockedDomains: z.array(z.string().trim().min(1).max(120)).max(20).optional(),
  cleanUrls: z.boolean().optional(),
  sanitizeMode: z.enum(['redact', 'block', 'off']).optional(),
  rrfK: z.number().int().min(1).max(500).optional(),
});

const extractRequestSchema = z.object({
  url: z.string().trim().min(1, 'URL is required.').max(2048),
  sanitizeMode: z.enum(['redact', 'block', 'off']).optional(),
  stripUnicode: z.boolean().optional(),
  stripScripts: z.boolean().optional(),
  includeLinks: z.boolean().optional(),
  includeMetaHeader: z.boolean().optional(),
});

const mediaSearchRequestSchema = z.object({
  kind: z.enum(['image', 'music']),
  query: z.string().trim().min(1, 'Search query is required.').max(200),
  providers: z.array(mediaProviderIdEnum).max(6).optional(),
  licenseFilter: z.enum(['cc0-pd', 'free-commercial', 'all-cc']).default('free-commercial'),
  maxResults: z.number().int().min(1).max(20).optional(),
});

const ALLOWED_IMAGE_PREFIXES = ['image/jpeg', 'image/png', 'image/webp', 'image/gif'];
const ALLOWED_AUDIO_PREFIXES = [
  'audio/mpeg',
  'audio/mp3',
  'audio/ogg',
  'application/ogg',
  'audio/flac',
  'audio/x-flac',
  'audio/wav',
  'audio/x-wav',
  'application/octet-stream',
];

function safeHeaderFilename(raw: string, fallbackExt: string): string {
  const cleaned = raw
    .replace(/[^A-Za-z0-9._-]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 80);
  if (!cleaned) return `media.${fallbackExt}`;
  return cleaned.includes('.') ? cleaned : `${cleaned}.${fallbackExt}`;
}

async function startServer() {
  const app = express();
  app.disable('x-powered-by');
  app.use(express.json({ limit: '128kb' }));

  // Basic security headers (no X-Frame-Options so AI Studio iframe works cleanly)
  app.use((_req, res, next) => {
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Referrer-Policy', 'no-referrer');
    next();
  });

  app.get('/api/health', (_req: Request, res: Response) => {
    res.json({ ok: true });
  });

  app.get('/api/providers', (_req: Request, res: Response) => {
    res.json(listProviderStatuses());
  });

  app.post('/api/search', async (req: Request, res: Response) => {
    const parsed = searchRequestSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({
        error: parsed.error.issues[0]?.message || 'Invalid search request.',
      });
      return;
    }

    try {
      const payload = await runSearch(parsed.data);
      res.json(payload);
    } catch (err) {
      const message = err instanceof Error ? err.message : 'Search execution failed.';
      res.status(502).json({ error: message });
    }
  });

  app.post('/api/extract', async (req: Request, res: Response) => {
    const parsed = extractRequestSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({
        error: parsed.error.issues[0]?.message || 'Invalid extraction request.',
      });
      return;
    }

    try {
      const result = await extractUrlToMarkdown(parsed.data);
      res.json(result);
    } catch (err) {
      if (err instanceof UnsafeUrlError) {
        res.status(400).json({ error: err.message });
        return;
      }
      if (err instanceof NetworkError) {
        res.status(502).json({ error: err.message });
        return;
      }
      const message = err instanceof Error ? err.message : 'Could not extract page.';
      res.status(400).json({ error: message });
    }
  });

  app.post('/api/media/search', async (req: Request, res: Response) => {
    const parsed = mediaSearchRequestSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({
        error: parsed.error.issues[0]?.message || 'Invalid media search request.',
      });
      return;
    }

    try {
      const payload = await runMediaSearch(parsed.data);
      res.json(payload);
    } catch (err) {
      const message = err instanceof Error ? err.message : 'Media search failed.';
      res.status(502).json({ error: message });
    }
  });

  app.get('/api/media/resolve', async (req: Request, res: Response) => {
    const id = typeof req.query.id === 'string' ? req.query.id : '';
    if (!id) {
      res.status(400).json({ error: 'Item identifier is required.' });
      return;
    }

    try {
      const resolved = await resolveInternetArchiveAudio(id);
      res.json(resolved);
    } catch (err) {
      const message = err instanceof Error ? err.message : 'Could not resolve audio file.';
      const status = err instanceof NetworkError && err.status === 404 ? 404 : 502;
      res.status(status).json({ error: message });
    }
  });

  app.get('/api/media/stream', async (req: Request, res: Response) => {
    const url = typeof req.query.url === 'string' ? req.query.url : '';
    const kind = req.query.kind === 'music' ? 'music' : 'image';
    if (!url || url.length > 2048) {
      res.status(400).json({ error: 'Valid media URL is required.' });
      return;
    }

    try {
      const rangeHeader = typeof req.headers.range === 'string' ? req.headers.range : undefined;
      const result = await fetchSafeBinary({
        url,
        allowedMimePrefixes: kind === 'image' ? ALLOWED_IMAGE_PREFIXES : ALLOWED_AUDIO_PREFIXES,
        deniedMimes: ['image/svg+xml', 'text/html', 'application/xhtml+xml'],
        timeoutMs: 20000,
        maxBytes: kind === 'image' ? 10 * 1024 * 1024 : 25 * 1024 * 1024,
        rangeHeader: kind === 'music' ? rangeHeader : undefined,
      });

      res.status(result.status === 206 ? 206 : 200);
      res.setHeader('Content-Type', result.contentType);
      res.setHeader('Cache-Control', 'private, max-age=600');
      if (result.contentRange) res.setHeader('Content-Range', result.contentRange);
      if (result.acceptRanges) res.setHeader('Accept-Ranges', result.acceptRanges);
      res.setHeader('Content-Length', String(result.buffer.length));
      res.send(result.buffer);
    } catch (err) {
      if (err instanceof UnsafeUrlError) {
        res.status(400).json({ error: err.message });
        return;
      }
      const message = err instanceof Error ? err.message : 'Unable to stream media.';
      res.status(502).json({ error: message });
    }
  });

  app.get('/api/media/download', async (req: Request, res: Response) => {
    const url = typeof req.query.url === 'string' ? req.query.url : '';
    const kind = req.query.kind === 'music' ? 'music' : 'image';
    const requestedName = typeof req.query.filename === 'string' ? req.query.filename : '';
    if (!url || url.length > 2048) {
      res.status(400).json({ error: 'Valid media URL is required.' });
      return;
    }

    try {
      const fetched = await fetchSafeBinary({
        url,
        allowedMimePrefixes: kind === 'image' ? ALLOWED_IMAGE_PREFIXES : ALLOWED_AUDIO_PREFIXES,
        deniedMimes: ['image/svg+xml', 'text/html', 'application/xhtml+xml'],
        timeoutMs: 30000,
        maxBytes: 25 * 1024 * 1024,
      });

      const strip = stripMediaMetadata(fetched.buffer, fetched.contentType, requestedName);
      const fallbackExt =
        strip.format !== 'unknown'
          ? strip.format === 'jpeg'
            ? 'jpg'
            : strip.format
          : kind === 'image'
            ? 'jpg'
            : 'mp3';
      const filename = safeHeaderFilename(requestedName, fallbackExt);

      const mimeByFormat: Record<string, string> = {
        jpeg: 'image/jpeg',
        png: 'image/png',
        webp: 'image/webp',
        gif: 'image/gif',
        mp3: 'audio/mpeg',
        flac: 'audio/flac',
        ogg: 'audio/ogg',
        wav: 'audio/wav',
      };
      const finalMime =
        strip.format !== 'unknown' ? mimeByFormat[strip.format] || fetched.contentType : fetched.contentType;

      res.setHeader('Content-Type', finalMime);
      res.setHeader('Content-Disposition', `attachment; filename="${filename}"`);
      res.setHeader('Content-Length', String(strip.buffer.length));
      res.setHeader('Cache-Control', 'no-store');
      res.setHeader('X-Metadata-Stripped', strip.stripped ? 'true' : 'false');
      res.setHeader('X-Metadata-Format', strip.format);
      res.setHeader('X-Metadata-Bytes-Removed', String(strip.bytesRemoved));
      res.setHeader('X-Metadata-Removed-Tags', strip.removedTags.join(','));
      res.setHeader('X-Original-Bytes', String(strip.originalBytes));
      res.setHeader('X-Clean-Bytes', String(strip.cleanBytes));
      res.send(strip.buffer);
    } catch (err) {
      if (err instanceof UnsafeUrlError) {
        res.status(400).json({ error: err.message });
        return;
      }
      const message = err instanceof Error ? err.message : 'Unable to download media.';
      res.status(502).json({ error: message });
    }
  });

  const isProd = process.env.NODE_ENV === 'production';
  const distDir = path.resolve(__dirname, 'dist');

  if (!isProd) {
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else if (fs.existsSync(distDir)) {
    app.use(express.static(distDir));
    app.get('*', (_req: Request, res: Response) => {
      res.sendFile(path.join(distDir, 'index.html'));
    });
  }

  const port = Number(process.env.PORT) || 3000;
  app.listen(port, '0.0.0.0', () => {
    console.log(`SafeLens Research Workbench listening on http://localhost:${port}`);
  });
}

startServer().catch((err) => {
  console.error('Failed to start server:', err);
  process.exit(1);
});
