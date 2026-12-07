import type { NextFunction, Request, Response } from 'express';
import { posix } from 'node:path';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import type { ManifestV1 } from '@560/validation';
import type { ApiContext } from './context.ts';
import { ingressSitePrefix, publicRange, publicSiteMount, publicSiteRequest, selectPublicFile } from './public-sites-routing.ts';
import { activePublicPath, consolePublicMount, latestPublicRelease, publishedPathState, publishingDomain } from './public-sites.ts';

const media: Record<string, string> = {
  html: 'text/html; charset=utf-8', htm: 'text/html; charset=utf-8', css: 'text/css; charset=utf-8',
  js: 'text/javascript; charset=utf-8', mjs: 'text/javascript; charset=utf-8', cjs: 'text/javascript; charset=utf-8',
  json: 'application/json', webmanifest: 'application/manifest+json', map: 'application/json',
  xml: 'application/xml', csv: 'text/csv; charset=utf-8', md: 'text/plain; charset=utf-8', txt: 'text/plain; charset=utf-8',
  pdf: 'application/pdf', svg: 'image/svg+xml', png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg',
  gif: 'image/gif', webp: 'image/webp', ico: 'image/vnd.microsoft.icon', avif: 'image/avif', bmp: 'image/bmp',
  tif: 'image/tiff', tiff: 'image/tiff', woff: 'font/woff', woff2: 'font/woff2', ttf: 'font/ttf', otf: 'font/otf',
  wasm: 'application/wasm', glb: 'model/gltf-binary', gltf: 'model/gltf+json', mp4: 'video/mp4', m4v: 'video/mp4',
  webm: 'video/webm', ogv: 'video/ogg', ogg: 'audio/ogg', opus: 'audio/ogg', mp3: 'audio/mpeg', wav: 'audio/wav',
  aac: 'audio/aac', m4a: 'audio/mp4', flac: 'audio/flac', vtt: 'text/vtt; charset=utf-8', srt: 'text/plain; charset=utf-8',
};

function siteHeaders(response: Response, sandbox: boolean) {
  response.set({
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff',
    'Referrer-Policy': 'no-referrer',
    'Access-Control-Allow-Origin': '*',
    'Cross-Origin-Resource-Policy': 'cross-origin',
  });
  if (sandbox) response.set('Content-Security-Policy', "sandbox allow-scripts; form-action 'none'; worker-src 'none'; frame-ancestors 'none'");
}

function notFound(response: Response) {
  response.status(404).type('text/plain').send('发布地址或文件不存在');
}

function siteLocation(route: NonNullable<ReturnType<typeof publicSiteRequest>>, slug: string, directory: boolean, mount = route.mount) {
  const file = route.file.split('/').map(segment => encodeURIComponent(segment)).join('/');
  return mount + slug + '/' + file + (file && directory ? '/' : '') + route.search;
}

async function* slice(stream: Readable, start: number, end: number) {
  let offset = 0;
  for await (const chunk of stream) {
    const bytes = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    const from = Math.max(0, start - offset);
    const until = Math.min(bytes.length, end + 1 - offset);
    if (until > from) yield bytes.subarray(from, until);
    offset += bytes.length;
    if (offset > end) return;
  }
}

export function publishedSiteMiddleware(ctx: ApiContext) {
  return async (request: Request, response: Response, next: NextFunction) => {
    const raw = request.originalUrl;
    const mount = publicSiteMount(request.path);
    if (!mount) return next();
    const sandbox = mount !== ingressSitePrefix;
    siteHeaders(response, sandbox);

    try {
      const dedicatedHost = sandbox ? undefined : await publishingDomain(ctx.db);
      const route = publicSiteRequest(raw, request.get('host'), dedicatedHost);
      if (!route) return notFound(response);

      if (request.method === 'OPTIONS') {
        response.set({
          'Access-Control-Allow-Methods': 'GET, HEAD, OPTIONS',
          'Access-Control-Allow-Headers': 'Range',
          'Access-Control-Max-Age': '600',
        }).status(204).end();
        return;
      }
      if (request.method !== 'GET' && request.method !== 'HEAD') {
        response.set('Allow', 'GET, HEAD, OPTIONS').status(405).end();
        return;
      }

      const path = await ctx.db.projectPublicPath.findUnique({
        where: { slug: route.slug },
        select: { state: true, project: { select: { id: true, workspaceId: true, deletedAt: true } } },
      });
      if (!path || path.project.deletedAt || path.state === publishedPathState.retired) return notFound(response);
      const { id, workspaceId } = path.project;
      const release = await latestPublicRelease(ctx.db, id, workspaceId);
      const artifact = release?.version.artifact;
      const manifest = artifact?.manifest as ManifestV1 | undefined;
      if (!artifact || manifest?.schemaVersion !== 1) return notFound(response);

      if (path.state === publishedPathState.redirect) {
        const current = await activePublicPath(ctx.db, id);
        if (!current || current === route.slug) return notFound(response);
        const canonicalMount = sandbox ? consolePublicMount(current) : '/';
        response.set('Location', siteLocation(route, current, route.directory, canonicalMount)).status(307).end();
        return;
      }

      const accept = request.get('accept') ?? '*/*';
      const navigation = request.get('sec-fetch-mode') === 'navigate' || /text\/html|\*\/\*/.test(accept);
      const selected = selectPublicFile(manifest.files, route.file, route.directory, release.version.routing === 'SPA', navigation);
      if (!selected) return notFound(response);
      if (selected.redirectDirectory) {
        response.set('Location', siteLocation(route, route.slug, true)).status(307).end();
        return;
      }

      const { file } = selected;
      const etag = '"' + file.sha256 + '"';
      response.set({
        'Content-Type': media[posix.extname(file.path).slice(1).toLowerCase()] ?? 'application/octet-stream',
        'Cache-Control': 'public, max-age=0, must-revalidate',
        ETag: etag,
        'Accept-Ranges': 'bytes',
      });
      if (request.get('if-none-match')?.split(',').some(value => ['*', etag, 'W/' + etag].includes(value.trim()))) {
        response.status(304).end();
        return;
      }

      const rangeHeader = request.get('range');
      const ifRange = request.get('if-range');
      let range: ReturnType<typeof publicRange> | undefined;
      if (rangeHeader && (!ifRange || ifRange === etag)) {
        range = publicRange(rangeHeader, file.size);
        if (!range) {
          response.set('Content-Range', 'bytes */' + file.size).status(416).end();
          return;
        }
        response.set('Content-Range', 'bytes ' + range.start + '-' + range.end + '/' + file.size).status(206);
      }
      response.set('Content-Length', String(range ? range.end - range.start + 1 : file.size));
      if (request.method === 'HEAD') { response.end(); return; }
      const stream = await ctx.storage.get(artifact.contentKey + '/' + file.path);
      await pipeline(range ? Readable.from(slice(stream, range.start, range.end)) : stream, response);
    } catch {
      if (response.destroyed) return;
      if (response.headersSent) { response.destroy(); return; }
      response.removeHeader('Content-Length');
      response.removeHeader('Content-Range');
      response.removeHeader('ETag');
      response.set('Cache-Control', 'no-store').status(503).type('text/plain').send('发布入口暂时不可用');
    }
  };
}
