import { Body, Controller, Get, Inject, Put, Req } from '@nestjs/common';
import { ApiBody, ApiCookieAuth, ApiOkResponse, ApiOperation, type OpenAPIObject } from '@nestjs/swagger';
import type { Request } from 'express';
import { z } from 'zod';
import { defaultSiteSettings, siteSettingsLimits, siteSettingsPath } from '../../../packages/site-settings.ts';
import { ApiError, parse } from './common.ts';
import { APP, ApiContext } from './context.ts';

const key = 'site-branding';
const singleLine = z.string().trim().regex(/^\P{Cc}*$/u);
const siteSettings = z.strictObject({
  title: singleLine.min(1).max(siteSettingsLimits.title),
  subtitle: singleLine.max(siteSettingsLimits.subtitle),
  copyrightText: singleLine.max(siteSettingsLimits.copyrightText),
});
type OpenApiSchema = NonNullable<NonNullable<OpenAPIObject['components']>['schemas']>[string];
const schema = z.toJSONSchema(siteSettings, { target: 'openapi-3.0', io: 'input' }) as unknown as OpenApiSchema;

@Controller(siteSettingsPath)
export class SiteSettingsController {
  constructor(@Inject(APP) private readonly ctx: ApiContext) {}

  @Get()
  @ApiOperation({ summary: '读取站点品牌设置' })
  @ApiOkResponse({ schema })
  async read() {
    const setting = await this.ctx.db.systemSetting.findUnique({ where: { key }, select: { value: true } });
    return siteSettings.safeParse(setting?.value).data ?? defaultSiteSettings;
  }

  @Put()
  @ApiOperation({ summary: '保存站点品牌设置', description: '需要同源请求和平台管理员的会话 Cookie。' })
  @ApiCookieAuth()
  @ApiBody({ schema })
  @ApiOkResponse({ schema })
  async update(@Req() request: Request, @Body() body: unknown) {
    const actor = await this.ctx.authenticate(request);
    if (!actor.user.globalAdmin || !actor.sessionId) throw new ApiError(403, 'FORBIDDEN', '仅平台管理员可编辑站点设置');
    const value = parse(siteSettings, body);
    await this.ctx.db.$transaction(async tx => {
      await tx.systemSetting.upsert({ where: { key }, create: { key, value }, update: { value } });
      await tx.auditLog.create({
        data: { userId: actor.user.id, action: 'system.site-settings.update', resourceId: key, requestId: request.res?.getHeader('x-request-id')?.toString() },
      });
    });
    return value;
  }
}
