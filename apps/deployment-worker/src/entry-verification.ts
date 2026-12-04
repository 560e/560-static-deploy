import { createHash } from 'node:crypto';
import { publicHttps } from '@560/security';
import { limits, type ManifestV1 } from '@560/validation';

const edgeOneScript = '<script defer src="https://cdnstatic.tencentcs.com/edgeone/pages/assets/unified.js" data-set=""></script>';
const edgeOneHead = Buffer.from(edgeOneScript + '</head>');
const edgeOneHosts = ['.edgeone.site', '.edgeone.cool', '.edgeone.app'];
const edgeOneCookies = ['eo_token', 'eo_time'];
type Entry = Pick<ManifestV1['files'][number], 'sha256' | 'size'>;

function previewCookie(headers: readonly string[]) {
  const pairs = headers.map(value => value.split(';', 1)[0].trim());
  const cookies = edgeOneCookies.map(name => pairs.find(pair => pair.startsWith(name + '=')));
  if (cookies.some((pair, index) => !pair || !/^[a-z0-9._~%+/=-]+$/i.test(pair.slice(edgeOneCookies[index].length + 1)))) {
    return undefined;
  }
  return cookies.join('; ');
}

function matchesEntry(body: Buffer, entry: Entry, edgeOne: boolean) {
  if (body.length === entry.size) return createHash('sha256').update(body).digest('hex') === entry.sha256;
  if (!edgeOne || body.length !== entry.size + edgeOneScript.length) return false;
  // EdgeOne Pages can insert this exact platform script immediately before the closing head.
  const offset = body.indexOf(edgeOneHead);
  if (offset < 0) return false;
  return createHash('sha256').update(body.subarray(0, offset))
    .update(body.subarray(offset + edgeOneScript.length)).digest('hex') === entry.sha256;
}

export async function verifyDeploymentEntry(provider: string, url: URL, entry: Entry, probe = publicHttps) {
  try {
    const edgeOne = provider === 'tencent-edgeone';
    const maxBytes = Math.min(entry.size + 4096, limits.single + (edgeOne ? edgeOneScript.length : 0));
    let response = await probe(url, { maxBytes });
    const signedPreview = edgeOne && edgeOneHosts.some(suffix => url.hostname.endsWith(suffix))
      && url.pathname === '/' && url.searchParams.size === edgeOneCookies.length
      && edgeOneCookies.every(name => !!url.searchParams.get(name));
    if (response.status === 302 && signedPreview && response.location && response.setCookies) {
      const destination = new URL(response.location, url);
      if (destination.href !== new URL('/', url).href) return false;
      const cookie = previewCookie(response.setCookies);
      if (!cookie) return false;
      response = await probe(destination, { maxBytes, headers: { Cookie: cookie } });
    }
    return response.status === 200 && matchesEntry(response.body, entry, edgeOne);
  } catch {
    return false;
  }
}
