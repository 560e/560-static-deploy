import { createHash } from 'node:crypto';
import { crc32 } from 'node:zlib';
import type { Request } from 'express';
import { imageSize } from 'image-size';
import { avatarMaxBytes } from '../../../packages/account-profile.ts';
import { siteAssetMaxBytes, type SiteAssetKind } from '../../../packages/site-settings.ts';
import { ApiError } from './common.ts';

export const mediaTypes = { png: 'image/png', jpg: 'image/jpeg', webp: 'image/webp', ico: 'image/x-icon' } as const;

function completePng(bytes: Buffer) {
  let hasPixels = false;
  for (let start = 8; start + 12 <= bytes.length;) {
    const size = bytes.readUInt32BE(start);
    const end = start + 12 + size;
    const type = bytes.toString('ascii', start + 4, start + 8);
    if (end > bytes.length || (start === 8 && (type !== 'IHDR' || size !== 13)) ||
      crc32(bytes.subarray(start + 4, end - 4)) !== bytes.readUInt32BE(end - 4)) return false;
    if (type === 'IEND') return hasPixels && size === 0 && end === bytes.length;
    if (type === 'IDAT' && size > 0) hasPixels = true;
    start = end;
  }
  return false;
}

function completeWebp(bytes: Buffer) {
  if (bytes.length < 20 || bytes.readUInt32LE(4) + 8 !== bytes.length) return false;
  let hasPixels = false;
  let start = 12;
  for (; start + 8 <= bytes.length;) {
    const type = bytes.toString('ascii', start, start + 4);
    const size = bytes.readUInt32LE(start + 4);
    if (size > 0 && ['VP8 ', 'VP8L', 'ANMF'].includes(type)) hasPixels = true;
    start += 8 + size + size % 2;
  }
  return hasPixels && start === bytes.length;
}

function completeImage(bytes: Buffer, type: keyof typeof mediaTypes) {
  if (type === 'png') return completePng(bytes);
  if (type === 'webp') return completeWebp(bytes);
  if (type === 'jpg') return bytes.length > 4 && bytes.readUInt16BE(bytes.length - 2) === 0xffd9;

  if (bytes.length < 22) return false;
  const entriesEnd = 6 + bytes.readUInt16LE(4) * 16;
  if (entriesEnd === 6 || entriesEnd > bytes.length) return false;
  for (let entry = 6; entry < entriesEnd; entry += 16) {
    const length = bytes.readUInt32LE(entry + 8);
    const offset = bytes.readUInt32LE(entry + 12);
    if (offset < entriesEnd || length < 12 || offset + length > bytes.length) return false;
    if (bytes.readUInt32BE(offset) === 0x89504e47 && !completePng(bytes.subarray(offset, offset + length))) return false;
  }
  return true;
}

export async function readImageAsset(request: Request, kind: SiteAssetKind | 'avatar') {
  if (!request.is('application/octet-stream') || (request.get('content-encoding') ?? 'identity').toLowerCase() !== 'identity') {
    throw new ApiError(415, 'SITE_ASSET_CONTENT_TYPE', '请通过图片上传入口提交文件');
  }
  const max = kind === 'avatar' ? avatarMaxBytes : siteAssetMaxBytes[kind];
  const tooLarge = () => new ApiError(413, 'SITE_ASSET_TOO_LARGE', kind === 'avatar' ? '用户头像最大 512 KiB' : kind === 'logo' ? '站点 Logo 最大 1 MiB' : '站点图标最大 256 KiB');
  if (Number(request.get('content-length')) > max) throw tooLarge();
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of request.iterator({ destroyOnReturn: false }) as AsyncIterable<Buffer>) {
    size += chunk.length;
    if (size > max) {
      request.resume();
      throw tooLarge();
    }
    chunks.push(chunk);
  }
  const bytes = Buffer.concat(chunks, size);
  let image;
  try { image = imageSize(bytes); } catch { /* Rejected below using a stable public error. */ }
  const type = image?.type;
  if (!image || (type !== 'png' && type !== 'jpg' && type !== 'webp' && (type !== 'ico' || kind !== 'icon')) || !completeImage(bytes, type)) {
    throw new ApiError(400, 'INVALID_SITE_ASSET', kind !== 'icon' ? '请选择有效的 PNG、JPEG 或 WebP 图片' : '请选择有效的 PNG、JPEG、WebP 或 ICO 图片');
  }
  const dimensionLimit = kind === 'logo' ? 4096 : 1024;
  if (image.width < 1 || image.height < 1 || image.width > dimensionLimit || image.height > dimensionLimit) {
    throw new ApiError(400, 'SITE_ASSET_DIMENSIONS', '图片的宽和高必须在 1 到 ' + dimensionLimit + ' 像素之间');
  }
  return { bytes, contentType: mediaTypes[type], revision: createHash('sha256').update(bytes).digest('hex') };
}
