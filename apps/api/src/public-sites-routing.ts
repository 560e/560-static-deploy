import { posix } from 'node:path';
import { normalizeAssetPath, type ManifestFile } from '@560/validation';
import { z } from 'zod';
import { rootPublicSegment } from '../../../packages/validation/src/public-site-path.ts';

export const consoleSitePrefix = '/p/';
export const ingressSitePrefix = '/__published/';
const reserved = new Set(['api', 'p', 'admin', 'assets', 'health', 'login', 'projects', 'settings']);
export const publicSitePath = z.string().trim().toLowerCase()
  .regex(/^[a-z0-9][a-z0-9-]{1,46}[a-z0-9]$/, '路径需为 3–48 个小写字母、数字或连字符')
  .refine(value => !reserved.has(value), '此路径由平台保留');

export function publicSiteMount(path: string) {
  if (path === '/p' || path.startsWith(consoleSitePrefix)) return consoleSitePrefix;
  if (path === '/__published' || path.startsWith(ingressSitePrefix)) return ingressSitePrefix;
  if (rootPublicSegment(path)) return '/';
}

export function publicSiteRequest(raw: string, host?: string, dedicatedHost?: string | null) {
  const query = raw.indexOf('?');
  const pathname = query === -1 ? raw : raw.slice(0, query);
  const search = query === -1 ? '' : raw.slice(query);
  const prefix = publicSiteMount(pathname);
  if (!prefix) return null;
  const sandbox = prefix !== ingressSitePrefix;
  if (!sandbox && (!dedicatedHost || host?.toLowerCase().replace(/:\d+$/, '') !== dedicatedHost)) return null;

  const segments = pathname.slice(prefix.length).split('/');
  const slug = segments.shift() ?? '';
  const canonical = publicSitePath.safeParse(slug);
  if (!canonical.success || canonical.data !== slug) return null;
  const directory = pathname.endsWith('/');
  if (directory) segments.pop();
  let file: string;
  try {
    const decoded = segments.map(segment => decodeURIComponent(segment));
    if (decoded.some(segment => !segment || segment.includes('/') || segment.includes('\\'))) return null;
    file = decoded.length ? normalizeAssetPath(decoded.join('/'), true) : '';
  } catch { return null; }
  return { slug, file, sandbox, mount: prefix === ingressSitePrefix ? '/' : prefix, search, directory };
}

export function selectPublicFile(files: readonly ManifestFile[], path: string, directory: boolean, spa: boolean, navigation: boolean) {
  const get = (key: string) => files.find(file => file.path === key);
  if (!path) {
    const file = get('index.html');
    return file && { file, redirectDirectory: !directory };
  }
  const exact = !directory && get(path);
  if (exact) return { file: exact, redirectDirectory: false };
  const index = get(path + '/index.html');
  if (index) return { file: index, redirectDirectory: !directory };
  if (!posix.extname(path)) {
    const file = (!directory && get(path + '.html')) || (spa && navigation && get('index.html'));
    if (file) return { file, redirectDirectory: false };
  }
}

export function publicRange(header: string, size: number) {
  const range = /^bytes=(\d*)-(\d*)$/.exec(header);
  if (!range || (!range[1] && !range[2]) || size === 0) return null;
  const start = range[1] ? Number(range[1]) : Math.max(0, size - Number(range[2]));
  const end = range[1] && range[2] ? Math.min(Number(range[2]), size - 1) : size - 1;
  if (!Number.isSafeInteger(start) || !Number.isSafeInteger(end) || start >= size || start > end) return null;
  return { start, end };
}
