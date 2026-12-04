import type { StorageAdapter } from '@560/storage';
import type { ManifestV1 } from '@560/validation';
import { imageSize } from 'image-size';
import { parse, type DefaultTreeAdapterTypes } from 'parse5';

const htmlLimit = 6 * 1024 * 1024;
const imageLimit = 2 * 1024 * 1024;
const types: Record<string, string> = {
  png: 'image/png', jpg: 'image/jpeg', gif: 'image/gif', webp: 'image/webp', avif: 'image/avif',
};

async function readBounded(storage: Pick<StorageAdapter, 'get'>, key: string, limit: number) {
  const chunks: Buffer[] = [];
  let size = 0;
  try {
    for await (const chunk of await storage.get(key)) {
      const bytes = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
      size += bytes.length;
      if (size > limit) return null;
      chunks.push(bytes);
    }
    return Buffer.concat(chunks, size);
  } catch {
    return null;
  }
}

function imageSources(html: string) {
  const social = new Set<string>();
  const images = new Set<string>();
  const backgrounds = new Set<string>();
  function add(sources: Set<string>, candidate?: string) {
    const value = candidate?.trim();
    if (value && sources.size < 12) sources.add(value);
  }
  function css(text: string) {
    for (const match of text.matchAll(/\burl\(\s*(?:"([^"]*)"|'([^']*)'|([^\s)'"]+))\s*\)/gi)) {
      add(backgrounds, match[1] ?? match[2] ?? match[3]);
      if (backgrounds.size >= 12) break;
    }
  }
  const pending: DefaultTreeAdapterTypes.Node[] = [parse(html)];
  while (pending.length) {
    const node = pending.pop()!;
    if ('tagName' in node) {
      const attr = (name: string) => node.attrs.find(item => item.name === name)?.value;
      if (node.tagName === 'meta' && /^(?:og:image(?::url|:secure_url)?|twitter:image(?::src)?)$/i.test(attr('property') ?? attr('name') ?? '')) {
        add(social, attr('content'));
      }
      if (node.tagName === 'img') {
        add(images, attr('data-src'));
        add(images, attr('src'));
      }
      if (node.tagName === 'video') add(images, attr('poster'));
      const style = attr('style');
      if (style) css(style);
      if (node.tagName === 'style') {
        for (const child of node.childNodes) if ('value' in child) css(child.value);
      }
    }
    if ('childNodes' in node) {
      for (let index = node.childNodes.length - 1; index >= 0; index--) pending.push(node.childNodes[index]);
    }
  }
  return [...new Set([...social, ...images, ...backgrounds])];
}

function artifactImagePath(source: string) {
  if (/^[a-z][a-z0-9+.-]*:|^[/\\]{2}|\\/i.test(source)) return null;
  try {
    return new URL(source, 'https://artifact.invalid/').pathname.slice(1).split('/').map(decodeURIComponent).join('/');
  } catch {
    return null;
  }
}

export async function projectHomeImage(storage: Pick<StorageAdapter, 'get'>, artifact: { contentKey: string; manifest: unknown }) {
  const manifest = artifact.manifest as ManifestV1 | null;
  if (manifest?.schemaVersion !== 1) return null;
  const files = new Map(manifest.files.map(file => [file.path, file]));
  const index = files.get('index.html') ?? files.get('index.htm');
  if (!index || index.size > htmlLimit) return null;
  const html = await readBounded(storage, artifact.contentKey + '/' + index.path, htmlLimit);
  if (!html) return null;
  let read = 0;
  for (const source of imageSources(html.toString('utf8'))) {
    let bytes: Buffer | null = null;
    if (/^data:image\/(?:png|jpeg|webp|gif|avif);base64,/i.test(source)) {
      const encoded = source.slice(source.indexOf(',') + 1);
      if (encoded.length <= Math.ceil(imageLimit / 3) * 4 && /^[\da-z+/]+={0,2}$/i.test(encoded)) bytes = Buffer.from(encoded, 'base64');
    } else {
      const path = artifactImagePath(source);
      const file = path ? files.get(path) : undefined;
      if (!file || file.size > imageLimit || read + file.size > 6 * 1024 * 1024 || !/\.(png|jpe?g|webp|gif|avif)$/i.test(file.path)) continue;
      read += file.size;
      bytes = await readBounded(storage, artifact.contentKey + '/' + file.path, imageLimit);
    }
    if (!bytes?.length || bytes.length > imageLimit) continue;
    try {
      const image = imageSize(bytes);
      const type = image.type && types[image.type];
      if (type && image.width > 0 && image.height > 0 && image.width * image.height <= 24_000_000) return { bytes, type };
    } catch { /* Try the next image candidate. */ }
  }
  return null;
}
