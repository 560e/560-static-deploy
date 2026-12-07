import { describe, expect, test } from 'vitest';
import { publicSitePath, publicSiteRequest, selectPublicFile, publicRange } from './public-sites-routing.ts';

describe('public site routing', () => {
  test('normalizes project paths and rejects reserved or ambiguous values', () => {
    expect(publicSitePath.parse(' Lighthouse-2026 ')).toBe('lighthouse-2026');
    for (const invalid of ['api', 'p', '//example.com', '../asset', 'foo--']) {
      expect(publicSitePath.safeParse(invalid).success).toBe(false);
    }
  });

  test('dispatches the exact console mount or a known public hostname', () => {
    expect(publicSiteRequest('/k7a9m/docs/?q=1', 'fb.example.com')).toMatchObject({
      slug: 'k7a9m', file: 'docs', mount: '/', sandbox: true, search: '?q=1', directory: true,
    });
    for (const path of ['/api/v1', '/team/', '/accounts/', '/developer/', '/projects/', '/settings/', '/platform/', '/k7a9m/%2fsecret']) {
      expect(publicSiteRequest(path, 'fb.example.com')).toBeNull();
    }
    expect(publicSiteRequest('/p/a8f3-k2m7/?q=1', 'fb.example.com', 'demo.example.com')).toMatchObject({
      slug: 'a8f3-k2m7', file: '', mount: '/p/', sandbox: true, search: '?q=1', directory: true,
    });
    expect(publicSiteRequest('/__published/a8f3-k2m7/%E5%9B%BE.png', 'demo.example.com', 'demo.example.com')).toMatchObject({
      slug: 'a8f3-k2m7', file: '图.png', mount: '/', sandbox: false,
    });
    expect(publicSiteRequest('/__published/a8f3-k2m7/', 'fb.example.com', 'demo.example.com')).toBeNull();
    expect(publicSiteRequest('/p/a8f3-k2m7/%2Fassets', 'fb.example.com')).toBeNull();
    expect(publicSiteRequest('/p/a8f3-k2m7/%2e%2e/secret', 'fb.example.com')).toBeNull();
  });

  test('serves directory landing pages, clean URLs, and navigation-only SPA fallbacks', () => {
    const files = ['index.html', 'docs/index.html', 'about.html', 'assets/site.js'].map(path => ({ path, size: 2, sha256: 'hash' }));
    expect(selectPublicFile(files, 'docs', false, false, true)).toMatchObject({ redirectDirectory: true });
    expect(selectPublicFile(files, 'docs', true, false, true)?.file.path).toBe('docs/index.html');
    expect(selectPublicFile(files, 'about', false, false, true)?.file.path).toBe('about.html');
    expect(selectPublicFile(files, 'deep/route', false, true, true)?.file.path).toBe('index.html');
    expect(selectPublicFile(files, 'assets/missing.js', false, true, true)).toBeUndefined();
    expect(selectPublicFile(files, 'deep/route', false, true, false)).toBeUndefined();
  });

  test('supports bounded byte ranges', () => {
    expect(publicRange('bytes=3-7', 10)).toEqual({ start: 3, end: 7 });
    expect(publicRange('bytes=-3', 10)).toEqual({ start: 7, end: 9 });
    expect(publicRange('bytes=10-', 10)).toBeNull();
    expect(publicRange('bytes=0-1,3-4', 10)).toBeNull();
  });
});
