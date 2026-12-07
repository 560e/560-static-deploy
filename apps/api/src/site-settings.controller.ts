import { Body, Controller, Delete, Get, Inject, Param, Put, Req, Res } from '@nestjs/common';
import { ApiBody, ApiConsumes, ApiCookieAuth, ApiOkResponse, ApiOperation, ApiProduces, type OpenAPIObject } from '@nestjs/swagger';
import { Prisma } from '@560/database';
import type { Request, Response } from 'express';
import { mediaTypes, readImageAsset } from './image-assets.ts';
import { z } from 'zod';
import { accentColorPattern, defaultSiteAppearance, defaultSiteSettings, displayModes, siteAssetMaxBytes, siteSettingsLimits, siteSettingsPath, type SiteAssetKind, type SiteSettings } from '../../../packages/site-settings.ts';
import { ApiError, missing, parse } from './common.ts';
import { APP, ApiContext } from './context.ts';

const key = 'site-branding';
const appearanceKey = 'site-appearance';
const assetKind = z.enum(['logo', 'icon']);
const assetKey = (kind: SiteAssetKind) => key + ':' + kind;
const revision = z.string().regex(/^[a-f0-9]{64}$/);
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
    const asset = await readImageAsset(request, kind);
    const value = { ...asset, bytes: asset.bytes.toString('base64') };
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
