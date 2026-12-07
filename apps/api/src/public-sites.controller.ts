import { Body, Controller, Get, Inject, Param, Put, Req } from '@nestjs/common';
import type { Request } from 'express';
import { z } from 'zod';
import { ApiError, hostname, parse } from './common.ts';
import { APP, ApiContext } from './context.ts';
import { projectIn } from './project-accounts.controller.ts';
import { publicSitePath } from './public-sites-routing.ts';
import { lockPublicPathRule, lockPublicSiteProject, migratePublicPaths, projectPublicLink, publicAddressBase, publicPathRule,
  publishingDomain, publishingDomainKey, publishingPathRule, publishingPathRuleKey, reservePublicPath } from './public-sites.ts';

export const publishingDomainInput = z.strictObject({ hostname: hostname.nullable() });
export const publicLinkInput = z.strictObject({ path: publicSitePath.optional(), redirectOld: z.boolean().default(true) });
export const publishingPathRuleInput = publicPathRule.strict().extend({ applyToExisting: z.boolean().default(false) });

@Controller()
export class PublicSitesController {
  constructor(@Inject(APP) private readonly ctx: ApiContext) {}

  @Get('system/publishing-domain')
  async readDomain(@Req() request: Request) {
    await this.ctx.authenticate(request);
    const hostname = await publishingDomain(this.ctx.db);
    return { hostname, baseUrl: publicAddressBase(this.ctx, hostname) };
  }

  @Put('system/publishing-domain')
  async updateDomain(@Req() request: Request, @Body() body: unknown) {
    const actor = await this.ctx.authenticate(request);
    if (!actor.sessionId || !actor.user.globalAdmin) {
      throw new ApiError(403, 'FORBIDDEN', '仅平台管理员可编辑统一发布域名');
    }
    const input = parse(publishingDomainInput, body);
    if (input.hostname === this.ctx.publicOrigin.hostname) {
      throw new ApiError(400, 'PUBLISHING_DOMAIN_IS_CONSOLE', '留空即可使用控制台域名的隔离地址');
    }
    await this.ctx.db.$transaction(async tx => {
      if (input.hostname) await tx.systemSetting.upsert({
        where: { key: publishingDomainKey }, create: { key: publishingDomainKey, value: input.hostname }, update: { value: input.hostname },
      });
      else await tx.systemSetting.deleteMany({ where: { key: publishingDomainKey } });
      await tx.auditLog.create({ data: {
        userId: actor.user.id, action: 'system.publishing-domain.update', resourceId: publishingDomainKey,
        requestId: request.res?.getHeader('x-request-id')?.toString(),
      } });
    });
    return input;
  }

  @Get('system/publishing-path-rule')
  async readPathRule(@Req() request: Request) {
    await this.ctx.authenticate(request);
    return publishingPathRule(this.ctx.db);
  }

  @Put('system/publishing-path-rule')
  async updatePathRule(@Req() request: Request, @Body() body: unknown) {
    const actor = await this.ctx.authenticate(request);
    if (!actor.sessionId || !actor.user.globalAdmin) throw new ApiError(403, 'FORBIDDEN', '仅平台管理员可编辑发布短码规则');
    const { applyToExisting, ...rule } = parse(publishingPathRuleInput, body);
    return this.ctx.db.$transaction(async tx => {
      await lockPublicPathRule(tx, true);
      const updated = applyToExisting ? await migratePublicPaths(tx, rule) : 0;
      await tx.systemSetting.upsert({
        where: { key: publishingPathRuleKey }, create: { key: publishingPathRuleKey, value: rule }, update: { value: rule },
      });
      await tx.auditLog.create({ data: {
        userId: actor.user.id, action: 'system.publishing-path-rule.update', resourceId: publishingPathRuleKey,
        requestId: request.res?.getHeader('x-request-id')?.toString(),
      } });
      return { ...rule, updated };
    }, { timeout: 60_000 });
  }

  @Get('projects/:id/public-link')
  async readLink(@Req() request: Request, @Param('id') id: string) {
    const actor = await this.ctx.identity(request, 'projects:read');
    const project = await projectIn(this.ctx, actor, id);
    return projectPublicLink(this.ctx, project.id, actor.workspaceId);
  }

  @Put('projects/:id/public-link')
  async changeLink(@Req() request: Request, @Param('id') id: string, @Body() body: unknown) {
    const actor = await this.ctx.identity(request, 'projects:write');
    const project = await projectIn(this.ctx, actor, id);
    const input = parse(publicLinkInput, body);
    await this.ctx.db.$transaction(async tx => {
      await lockPublicPathRule(tx);
      await lockPublicSiteProject(tx, actor.workspaceId, project.id);
      await reservePublicPath(tx, project.id, input.path, input.redirectOld);
      await this.ctx.audit(actor, request, 'project.public-path.update', project.id, tx);
    });
    return projectPublicLink(this.ctx, project.id, actor.workspaceId);
  }
}
