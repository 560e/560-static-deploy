import { createHash } from 'node:crypto';
import { crc32 } from 'node:zlib';
import { Body, Controller, Delete, Get, Inject, Param, Put, Req, Res } from '@nestjs/common';
import { ApiBody, ApiConsumes, ApiCookieAuth, ApiOkResponse, ApiOperation, ApiProduces, type OpenAPIObject } from '@nestjs/swagger';
import { Prisma } from '@560/database';
import type { Request, Response } from 'express';
import { imageSize } from 'image-size';
import { z } from 'zod';
import { accentColorPattern, defaultSiteAppearance, defaultSiteSettings, displayModes, siteAssetMaxBytes, siteSettingsLimits, siteSettingsPath, type SiteAssetKind, type SiteSettings } from '../../../packages/site-settings.ts';
import { ApiError, missing, parse } from './common.ts';
import { APP, ApiContext } from './context.ts';

const key = 'site-branding';
const appearanceKey = 'site-appearance';
const assetKind = z.enum(['logo', 'icon']);
const assetKey = (kind: SiteAssetKind) => key + ':' + kind;
const revision = z.string().regex(/^[a-f0-9]{64}$/);
const mediaTypes = { png: 'image/png', jpg: 'image/jpeg', webp: 'image/webp', ico: 'image/x-icon' } as const;
const assetData = z.object({
  bytes: z.string().min(4).max(Math.ceil(siteAssetMaxBytes.logo / 3) * 4),
  contentType: z.enum(Object.values(mediaTypes)), revision,
});
const singleLine = z.string().trim().regex(/^\P{Cc}*$/u);
const siteSettings = z.strictObject({
  title: singleLine.min(1).max(siteSettingsLimits.title),
  subtitle: singleLine.max(siteSettingsLimits.subtitle),
  copyrightText: singleLine.max(siteSettingsLimits.copyrightText),
});
const appearanceSettings = z.strictObject({
  defaultMode: z.enum(displayModes),
  accentColor: z.string().regex(accentColorPattern).toLowerCase(),
});
type OpenApiSchema = NonNullable<NonNullable<OpenAPIObject['components']>['schemas']>[string];
const schema = z.toJSONSchema(siteSettings, { target: 'openapi-3.0', io: 'input' }) as unknown as OpenApiSchema;
const appearanceSchema = z.toJSONSchema(appearanceSettings, { target: 'openapi-3.0', io: 'input' }) as unknown as OpenApiSchema;
const outputSchema = z.toJSONSchema(siteSettings.extend({
  appearance: appearanceSettings,
  logoUrl: z.string().optional(),
  iconUrl: z.string().optional(),
}),
  { target: 'openapi-3.0' }) as unknown as OpenApiSchema;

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

async function readAsset(request: Request, kind: SiteAssetKind) {
  if (!request.is('application/octet-stream') || (request.get('content-encoding') ?? 'identity').toLowerCase() !== 'identity') {
    throw new ApiError(415, 'SITE_ASSET_CONTENT_TYPE', '请通过图片上传入口提交文件');
  }
  const max = siteAssetMaxBytes[kind];
  const tooLarge = () => new ApiError(413, 'SITE_ASSET_TOO_LARGE', kind === 'logo' ? '站点 Logo 最大 1 MiB' : '站点图标最大 256 KiB');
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
  if (!image || (type !== 'png' && type !== 'jpg' && type !== 'webp' && (type !== 'ico' || kind === 'logo')) || !completeImage(bytes, type)) {
    throw new ApiError(400, 'INVALID_SITE_ASSET', kind === 'logo' ? '请选择有效的 PNG、JPEG 或 WebP 图片' : '请选择有效的 PNG、JPEG、WebP 或 ICO 图片');
  }
  const dimensionLimit = kind === 'logo' ? 4096 : 1024;
  if (image.width < 1 || image.height < 1 || image.width > dimensionLimit || image.height > dimensionLimit) {
    throw new ApiError(400, 'SITE_ASSET_DIMENSIONS', '图片的宽和高必须在 1 到 ' + dimensionLimit + ' 像素之间');
  }
  return { bytes: bytes.toString('base64'), contentType: mediaTypes[type], revision: createHash('sha256').update(bytes).digest('hex') };
}

@Controller(siteSettingsPath)
export class SiteSettingsController {
  constructor(@Inject(APP) private readonly ctx: ApiContext) {}

  @Get()
  @ApiOperation({ summary: '读取站点品牌设置' })
  @ApiOkResponse({ schema: outputSchema })
  async read(): Promise<SiteSettings> {
    const [setting, appearance, assets] = await Promise.all([
      this.ctx.db.systemSetting.findUnique({ where: { key }, select: { value: true } }),
      this.ctx.db.systemSetting.findUnique({ where: { key: appearanceKey }, select: { value: true } }),
      this.ctx.db.$queryRaw<{ key: string; revision: string }[]>(Prisma.sql`
        SELECT key, value->>'revision' AS revision FROM system_settings WHERE key IN (${assetKey('logo')}, ${assetKey('icon')})`),
    ]);
    const value: SiteSettings = {
      ...(siteSettings.safeParse(setting?.value).data ?? defaultSiteSettings),
      appearance: appearanceSettings.safeParse(appearance?.value).data ?? defaultSiteAppearance,
    };
    for (const asset of assets) {
      if (!revision.safeParse(asset.revision).success) continue;
      const kind = asset.key === assetKey('logo') ? 'logo' : 'icon';
      value[kind === 'logo' ? 'logoUrl' : 'iconUrl'] = '/api/v1' + siteSettingsPath + '/assets/' + kind + '?v=' + asset.revision;
    }
    return value;
  }

  @Put()
  @ApiOperation({ summary: '保存站点品牌设置', description: '需要同源请求和平台管理员的会话 Cookie。' })
  @ApiCookieAuth()
  @ApiBody({ schema })
  @ApiOkResponse({ schema: outputSchema })
  async update(@Req() request: Request, @Body() body: unknown) {
    const actor = await this.admin(request);
    const value = parse(siteSettings, body);
    await this.ctx.db.$transaction(async tx => {
      await tx.systemSetting.upsert({ where: { key }, create: { key, value }, update: { value } });
      await tx.auditLog.create({
        data: { userId: actor.user.id, action: 'system.site-settings.update', resourceId: key, requestId: request.res?.getHeader('x-request-id')?.toString() },
      });
    });
    return this.read();
  }

  @Put('appearance')
  @ApiOperation({ summary: '保存站点默认外观', description: '需要同源请求和平台管理员的会话 Cookie。' })
  @ApiCookieAuth()
  @ApiBody({ schema: appearanceSchema })
  @ApiOkResponse({ schema: outputSchema })
  async updateAppearance(@Req() request: Request, @Body() body: unknown) {
    const actor = await this.admin(request);
    const value = parse(appearanceSettings, body);
    await this.ctx.db.$transaction(async tx => {
      await tx.systemSetting.upsert({
        where: { key: appearanceKey }, create: { key: appearanceKey, value }, update: { value },
      });
      await tx.auditLog.create({ data: {
        userId: actor.user.id, action: 'system.site-appearance.update', resourceId: appearanceKey,
        requestId: request.res?.getHeader('x-request-id')?.toString(),
      } });
    });
    return this.read();
  }

  @Get('assets/:kind')
  @ApiProduces(...Object.values(mediaTypes))
  @ApiOperation({ summary: '公开读取站点 Logo 或图标' })
  async asset(@Param('kind') kindValue: string, @Res() response: Response) {
    const kind = parse(assetKind, kindValue);
    const setting = await this.ctx.db.systemSetting.findUnique({ where: { key: assetKey(kind) }, select: { value: true } });
    const asset = assetData.safeParse(setting?.value).data;
    if (!asset) throw missing();
    const bytes = Buffer.from(asset.bytes, 'base64');
    response.set({ 'Content-Type': asset.contentType, 'Content-Length': String(bytes.length), 'Content-Security-Policy': "default-src 'none'; sandbox" });
    response.end(bytes);
  }

  @Put('assets/:kind')
  @ApiCookieAuth()
  @ApiConsumes('application/octet-stream')
  @ApiBody({ schema: { type: 'string', format: 'binary' } })
  @ApiOkResponse({ schema: outputSchema })
  async uploadAsset(@Req() request: Request, @Param('kind') kindValue: string) {
    const actor = await this.admin(request);
    const kind = parse(assetKind, kindValue);
    await this.ctx.throttle('site-asset:' + actor.user.id, 30, 60);
    const value = await readAsset(request, kind);
    const key = assetKey(kind);
    await this.ctx.db.$transaction(async tx => {
      await tx.systemSetting.upsert({ where: { key }, create: { key, value }, update: { value } });
      await tx.auditLog.create({ data: { userId: actor.user.id, action: 'system.site-asset.upload', resourceId: key,
        requestId: request.res?.getHeader('x-request-id')?.toString() } });
    });
    return this.read();
  }

  @Delete('assets/:kind')
  @ApiCookieAuth()
  @ApiOkResponse({ schema: outputSchema })
  async removeAsset(@Req() request: Request, @Param('kind') kindValue: string) {
    const actor = await this.admin(request);
    const key = assetKey(parse(assetKind, kindValue));
    await this.ctx.db.$transaction(async tx => {
      const removed = await tx.systemSetting.deleteMany({ where: { key } });
      if (removed.count) await tx.auditLog.create({ data: { userId: actor.user.id, action: 'system.site-asset.remove', resourceId: key,
        requestId: request.res?.getHeader('x-request-id')?.toString() } });
    });
    return this.read();
  }

  private async admin(request: Request) {
    const actor = await this.ctx.authenticate(request);
    if (!actor.user.globalAdmin || !actor.sessionId) throw new ApiError(403, 'FORBIDDEN', '仅平台管理员可编辑站点设置');
    return actor;
  }
}
