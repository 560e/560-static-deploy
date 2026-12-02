import { Body, Controller, Delete, Get, Inject, Param, Patch, Post, Query, Req, Res } from '@nestjs/common';
import type { Request, Response } from 'express';
import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import { getProvider, heartbeatKey, providerCatalog, providerCredentials, type RemoteDomain } from '@560/deployments';
import { credentialContext, opaqueToken, passwordHash, publicUrl, scopes, tokenHash } from '@560/security';
import type { ManifestV1 } from '@560/validation';
import { APP, ApiContext, type Identity } from './context.ts';
import { ApiError, email, missing, name, page, pageQuery, paginated, parse, safePassword, slug, uuid } from './common.ts';
import { accountIn, projectIn } from './project-accounts.controller.ts';
import { targetIn } from './deployments.controller.ts';
import { applyManagedDns, dnsZoneKey, managedDnsZone, preflightPagesDns, publicManagedDnsZones, verifyDomainHttps } from './managed-dns.ts';

const role = z.enum(['ADMIN', 'DEVELOPER', 'MEMBER', 'VIEWER']);
const tokenView = { id: true, name: true, prefix: true, scopes: true, expiresAt: true, revokedAt: true, createdAt: true } as const;
const hostname = z.string().trim().toLowerCase().max(253).regex(/^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z][a-z0-9-]{1,62}$/);
const viewWebhook = { id: true, url: true, events: true, enabled: true, createdAt: true } as const;

@Controller()
export class ManagementController {
  constructor(@Inject(APP) private readonly ctx: ApiContext) {}

  @Post('auth/login')
  login(@Req() request: Request, @Res({ passthrough: true }) response: Response, @Body() body: unknown) {
    return this.ctx.signIn(request, response, body);
  }

  @Get('auth/session')
  async session(@Req() request: Request) {
    return this.ctx.sessionPayload(await this.ctx.authenticate(request));
  }

  @Post('auth/logout')
  logout(@Req() request: Request, @Res({ passthrough: true }) response: Response) {
    return this.ctx.logout(request, response);
  }

  @Get('system/health')
  async health(@Res({ passthrough: true }) response: Response) {
    const db = await this.ctx.db.$queryRawUnsafe('SELECT 1').then(() => true, () => false);
    const redis = this.ctx.redis.status === 'ready';
    let worker = false;
    if (redis) {
      const value = await this.ctx.redis.get(heartbeatKey).catch(() => null);
      worker = Number(value) > Date.now() - 30000;
    }
    if (!db || !redis) response.status(503);
    return { status: db && redis ? 'ok' : 'unhealthy', database: db, redis, worker };
  }

  @Get('system/stats')
  async stats(@Req() request: Request) {
    const actor = await this.ctx.identity(request, 'projects:read');
    const workspaceId = actor.workspaceId;
    const [projects, online, deployments, completed, successful, bytes, accounts] = await Promise.all([
      this.ctx.db.project.count({ where: { workspaceId, deletedAt: null } }),
      this.ctx.db.project.count({ where: { workspaceId, deletedAt: null, targets: { some: { currentDeploymentId: { not: null }, url: { not: null } } } } }),
      this.ctx.db.deployment.count({ where: { workspaceId } }),
      this.ctx.db.deployment.count({ where: { workspaceId, finishedAt: { not: null }, status: { in: ['SUCCESS', 'FAILED'] } } }),
      this.ctx.db.deployment.count({ where: { workspaceId, status: 'SUCCESS' } }),
      this.ctx.db.artifact.aggregate({ where: { workspaceId }, _sum: { totalBytes: true } }),
      this.ctx.db.providerAccount.findMany({ where: { workspaceId, deletedAt: null, enabled: true }, select: { provider: true, connection: true } }),
    ]);
    return {
      projects, online, deployments, successRate: completed ? successful / completed * 100 : null,
      storageBytes: bytes._sum.totalBytes ?? 0, providers: providerCatalog().filter(provider => provider.available).length,
      connectedAccounts: accounts.filter(account => account.connection === 'CONNECTED').length,
    };
  }

  @Get('members')
  async members(@Req() request: Request) {
    const actor = await this.ctx.identity(request, 'members:read');
    const rows = await this.ctx.db.workspaceMember.findMany({
      where: { workspaceId: actor.workspaceId }, include: { user: { select: { id: true, email: true, name: true, active: true } } }, orderBy: { createdAt: 'asc' },
    });
    return { items: rows.map(row => ({ ...row.user, role: row.role })) };
  }

  @Post('members')
  async addMember(@Req() request: Request, @Body() body: unknown) {
    const actor = await this.ctx.identity(request, 'members:write');
    const input = parse(z.object({ email, name: name.optional(), password: safePassword.optional(), role }), body);
    const existing = await this.ctx.db.user.findUnique({ where: { email: input.email }, select: { id: true, email: true, name: true } });
    const digest = !existing && input.password ? await passwordHash(input.password) : undefined;
    return this.ctx.db.$transaction(async tx => {
      if (!existing && !digest) throw new ApiError(400, 'PASSWORD_REQUIRED', '新用户需设置初始密码');
      const user = existing ?? await tx.user.create({
        data: { email: input.email, name: input.name ?? input.email.split('@')[0], passwordHash: digest! },
        select: { id: true, email: true, name: true },
      });
      const member = await tx.workspaceMember.create({ data: { userId: user.id, workspaceId: actor.workspaceId, role: input.role } });
      await this.ctx.audit(actor, request, 'member.add', user.id, tx);
      return { ...user, role: member.role };
    });
  }

  @Patch('members/:id')
  async changeMember(@Req() request: Request, @Param('id') id: string, @Body() body: unknown) {
    const actor = await this.ctx.identity(request, 'members:write');
    const { role: target } = parse(z.object({ role }), body);
    parse(uuid, id);
    if (actor.user.id === id) throw new ApiError(409, 'SELF_ROLE', '请由其他管理员调整你的角色');
    const member = await this.ctx.db.workspaceMember.update({
      where: { workspaceId_userId: { workspaceId: actor.workspaceId, userId: id } }, data: { role: target },
      include: { user: { select: { id: true, email: true, name: true } } },
    });
    await this.ctx.audit(actor, request, 'member.role-update', id);
    return { ...member.user, role: member.role };
  }

  @Delete('members/:id')
  async removeMember(@Req() request: Request, @Param('id') id: string) {
    const actor = await this.ctx.identity(request, 'members:write');
    parse(uuid, id);
    if (actor.user.id === id) throw new ApiError(409, 'SELF_REMOVAL', '请由其他管理员移除你的成员资格');
    return this.ctx.db.$transaction(async tx => {
      await tx.apiToken.updateMany({ where: { workspaceId: actor.workspaceId, userId: id, revokedAt: null }, data: { revokedAt: new Date() } });
      await tx.workspaceMember.delete({ where: { workspaceId_userId: { workspaceId: actor.workspaceId, userId: id } } });
      await this.ctx.audit(actor, request, 'member.remove', id, tx);
      return { success: true };
    });
  }

  @Post('workspaces')
  async createWorkspace(@Req() request: Request, @Body() body: unknown) {
    const actor = await this.ctx.authenticate(request);
    if (!actor.user.globalAdmin || !actor.sessionId) throw new ApiError(403, 'FORBIDDEN', '仅平台管理员可创建工作空间');
    const data = parse(z.object({ name, slug }), body);
    return this.ctx.db.workspace.create({ data: { ...data, members: { create: { userId: actor.user.id, role: 'ADMIN' } } } });
  }

  @Get('api-tokens')
  async tokens(@Req() request: Request) {
    const actor = await this.ctx.identity(request, 'tokens:read');
    return { items: await this.ctx.db.apiToken.findMany({ where: { workspaceId: actor.workspaceId }, orderBy: { createdAt: 'desc' }, select: tokenView }) };
  }

  @Post('api-tokens')
  async createToken(@Req() request: Request, @Body() body: unknown) {
    const actor = await this.ctx.identity(request, 'tokens:write');
    const input = parse(z.object({
      name, scopes: z.array(z.enum(scopes)).min(1).max(scopes.length),
      expiresInDays: z.number().int().min(1).max(365).default(30),
    }), body);
    if (input.scopes.some(scope => scope.startsWith('tokens:'))) throw new ApiError(400, 'INVALID_SCOPE', 'API Token 无法管理其他 Token');
    const token = opaqueToken('d560_');
    return this.ctx.db.$transaction(async tx => {
      const row = await tx.apiToken.create({
        data: {
          workspaceId: actor.workspaceId, userId: actor.user.id, name: input.name, scopes: [...new Set(input.scopes)],
          digest: tokenHash(token), prefix: token.slice(0, 10), expiresAt: new Date(Date.now() + input.expiresInDays * 86400000),
        }, select: tokenView,
      });
      await this.ctx.audit(actor, request, 'token.create', row.id, tx);
      return { ...row, token };
    });
  }

  @Delete('api-tokens/:id')
  async revokeToken(@Req() request: Request, @Param('id') id: string) {
    const actor = await this.ctx.identity(request, 'tokens:write');
    const result = await this.ctx.db.apiToken.updateMany({ where: { id: parse(uuid, id), workspaceId: actor.workspaceId }, data: { revokedAt: new Date() } });
    if (!result.count) throw missing();
    await this.ctx.audit(actor, request, 'token.revoke', id);
    return { success: true };
  }

  @Get('targets/:id/domains')
  async domains(@Req() request: Request, @Param('id') id: string) {
    const actor = await this.ctx.identity(request, 'domains:read');
    await targetIn(this.ctx, actor, id);
    return { items: await this.ctx.db.domain.findMany({ where: { targetId: id, workspaceId: actor.workspaceId }, orderBy: { createdAt: 'asc' } }) };
  }

  @Get('dns-zones')
  async dnsZones(@Req() request: Request) {
    const actor = await this.ctx.identity(request, 'domains:read');
    return { items: publicManagedDnsZones(actor.workspaceId) };
  }

  private async domainContext(actor: Identity, targetId: string) {
    const target = await targetIn(this.ctx, actor, targetId);
    const account = await accountIn(this.ctx, actor, target.accountId);
    if (!target.remoteProjectId || target.remoteState !== 'ACTIVE' || !account.enabled || !account.credential) throw new ApiError(409, 'DOMAIN_UNAVAILABLE', '目标需要已发布，并配置可用托管账户');
    const provider = getProvider(target.provider);
    return { provider, target, remoteProjectId: target.remoteProjectId, credentials: providerCredentials(account, this.ctx.cipher.open(account.credential, credentialContext(account))) };
  }

  @Post('targets/:id/domains')
  async bindDomain(@Req() request: Request, @Param('id') targetId: string, @Body() body: unknown) {
    const actor = await this.ctx.identity(request, 'domains:write');
    const input = parse(z.object({
      hostname, zoneId: z.string().regex(/^[a-f0-9]{32}$/i).optional(),
      dnsZoneId: dnsZoneKey.optional(), confirmHostname: z.string().max(253).optional(),
    }), body);
    if (input.dnsZoneId && input.confirmHostname !== input.hostname) {
      throw new ApiError(400, 'DNS_CONFIRMATION_REQUIRED', '请完整输入要自动配置的域名');
    }
    const { provider, target, remoteProjectId, credentials } = await this.domainContext(actor, targetId);
    if (!provider.bindDomain) throw new ApiError(409, 'NOT_SUPPORTED', '该托管服务暂不支持域名绑定');
    const zone = input.dnsZoneId ? managedDnsZone(actor.workspaceId, input.dnsZoneId, input.hostname, provider.id) : undefined;
    const nativeZoneId = zone?.provider === 'cloudflare-native' ? zone.zoneId : undefined;
    if (zone && input.zoneId && input.zoneId.toLowerCase() !== nativeZoneId?.toLowerCase()) {
      throw new ApiError(400, 'DNS_ZONE_MISMATCH', '请使用所选的托管 DNS 区域');
    }
    const found = await this.ctx.db.domain.findUnique({ where: { hostname: input.hostname } });
    if (found && (found.workspaceId !== actor.workspaceId || found.targetId !== targetId)) {
      throw new ApiError(409, 'DOMAIN_CONFLICT', '域名已被管理');
    }
    if (found && !zone) return found;
    if (!found && zone?.provider === 'cloudflare' && provider.id === 'cloudflare-pages') {
      await preflightPagesDns(zone, input.hostname, target.url);
    }
    const row = found ?? await this.ctx.db.domain.create({ data: { workspaceId: actor.workspaceId, targetId, hostname: input.hostname } });
    let result: RemoteDomain;
    if (found) {
      const current = row.remoteId ? { id: row.remoteId, hostname: row.hostname, status: 'UNKNOWN' as const } :
        (await provider.listDomains?.(credentials, remoteProjectId, target.name))?.find(candidate => candidate.hostname === row.hostname);
      if (!current) throw new ApiError(409, 'DOMAIN_RECONCILIATION_REQUIRED', '尚未确认这次托管绑定，请先核对托管服务的域名状态');
      result = provider.verifyDomain ? await provider.verifyDomain(credentials, remoteProjectId, current, target.name) : current;
    } else {
      try {
        result = await provider.bindDomain(credentials, remoteProjectId, input.hostname, { zoneId: nativeZoneId ?? input.zoneId, name: target.name });
        if (!result.id || result.hostname !== row.hostname) throw new ApiError(502, 'DOMAIN_BIND_UNKNOWN', '托管服务未确认目标域名');
      } catch (error) {
        await this.ctx.db.domain.update({ where: { id: row.id }, data: { status: 'UNKNOWN' } });
        await this.ctx.audit(actor, request, 'domain.bind-unknown', row.id);
        throw error;
      }
    }
    if (!result.id || result.hostname !== row.hostname || (row.remoteId && result.id !== row.remoteId)) {
      throw new ApiError(409, 'DOMAIN_RECONCILIATION_REQUIRED', '托管服务返回的域名与已有记录不一致');
    }
    const saved = await this.ctx.db.domain.update({
      where: { id: row.id }, data: { remoteId: result.id, status: result.status, records: result.dns },
    });
    if (!found) await this.ctx.audit(actor, request, 'domain.bind', row.id);
    if (!zone) return saved;
    if (zone.provider === 'cloudflare-native') return { ...saved, dnsAutomation: { status: 'NATIVE' as const } };
    try {
      await applyManagedDns(zone, row.hostname, result.dns, { vercel: provider.id === 'vercel' });
    } catch (error) {
      await this.ctx.db.domain.update({
        where: { id: row.id },
        data: { dnsStatus: error instanceof ApiError && error.code === 'DNS_WRITE_UNKNOWN' ? 'UNKNOWN' : 'PENDING' },
      });
      await this.ctx.audit(actor, request, 'domain.dns-pending', row.id);
      throw error;
    }
    const updated = await this.ctx.db.domain.update({
      where: { id: row.id }, data: { dnsStatus: result.status === 'ACTIVE' ? 'ACTIVE' : 'PENDING' },
    });
    await this.ctx.audit(actor, request, 'domain.dns-applied', row.id);
    return { ...updated, dnsAutomation: { status: 'APPLIED' as const } };
  }

  private async domainRow(actor: Identity, id: string) {
    const row = await this.ctx.db.domain.findFirst({ where: { id: parse(uuid, id), workspaceId: actor.workspaceId } });
    if (!row) throw missing();
    return row;
  }

  @Post('domains/:id/verify')
  async verifyDomain(@Req() request: Request, @Param('id') id: string) {
    const actor = await this.ctx.identity(request, 'domains:write');
    const row = await this.domainRow(actor, id);
    const { provider, target, remoteProjectId, credentials } = await this.domainContext(actor, row.targetId);
    const current = row.remoteId ? { id: row.remoteId, hostname: row.hostname, status: 'UNKNOWN' as const } :
      (await provider.listDomains?.(credentials, remoteProjectId, target.name))?.find(candidate => candidate.hostname === row.hostname);
    if (!current || !provider.verifyDomain) throw new ApiError(409, 'VERIFY_UNAVAILABLE', '暂未找到可验证的远程域名');
    const result = await provider.verifyDomain(credentials, remoteProjectId, current, target.name);
    if (!result.id || result.hostname !== row.hostname || result.id !== current.id) {
      throw new ApiError(409, 'DOMAIN_RECONCILIATION_REQUIRED', '托管服务返回的域名与已有记录不一致');
    }
    let tlsStatus = 'UNKNOWN';
    if (result.status === 'ACTIVE') {
      const version = target.currentVersionId ? await this.ctx.db.projectVersion.findFirst({
        where: { id: target.currentVersionId, workspaceId: actor.workspaceId, projectId: target.projectId },
        select: { artifact: { select: { manifest: true } } },
      }) : undefined;
      const manifest = version?.artifact.manifest as ManifestV1 | undefined;
      const entry = manifest?.schemaVersion === 1 && Array.isArray(manifest.files) ?
        manifest.files.find(file => file.path === manifest.entrypoint) : undefined;
      const available = (!target.currentVersionId || entry) && await verifyDomainHttps(row.hostname, entry);
      tlsStatus = available ? 'ACTIVE' : 'PENDING';
    }
    return this.ctx.db.domain.update({
      where: { id }, data: {
        remoteId: result.id, status: result.status, dnsStatus: result.status === 'ACTIVE' ? 'ACTIVE' : 'PENDING',
        tlsStatus, records: result.dns,
      },
    });
  }

  @Delete('domains/:id')
  async removeDomain(@Req() request: Request, @Param('id') id: string) {
    const actor = await this.ctx.identity(request, 'domains:write');
    const row = await this.domainRow(actor, id);
    const { provider, target, remoteProjectId, credentials } = await this.domainContext(actor, row.targetId);
    const remote: RemoteDomain | undefined = row.remoteId ? { id: row.remoteId, hostname: row.hostname, status: 'UNKNOWN' } :
      (await provider.listDomains?.(credentials, remoteProjectId, target.name))?.find(candidate => candidate.hostname === row.hostname);
    if (remote && !provider.removeDomain) throw new ApiError(409, 'NOT_SUPPORTED', '该托管平台暂不支持解绑');
    if (remote) await provider.removeDomain!(credentials, remoteProjectId, remote, target.name);
    await this.ctx.db.domain.delete({ where: { id } });
    await this.ctx.audit(actor, request, 'domain.remove', id);
    return { success: true };
  }

  @Get('webhooks')
  async webhooks(@Req() request: Request) {
    const actor = await this.ctx.identity(request, 'system:read');
    return { items: await this.ctx.db.webhookEndpoint.findMany({ where: { workspaceId: actor.workspaceId }, select: viewWebhook }) };
  }

  @Post('webhooks')
  async createWebhook(@Req() request: Request, @Body() body: unknown) {
    const actor = await this.ctx.identity(request, 'system:write');
    const { url, events } = parse(z.object({
      url: z.url().max(1024), events: z.array(z.literal('deployment.success')).length(1).default(['deployment.success']),
    }), body);
    try {
      if (publicUrl(url).search) throw new Error('Webhook URL includes a query');
    } catch {
      throw new ApiError(400, 'INVALID_WEBHOOK_URL', 'Webhook 需要公网 HTTPS URL');
    }
    const id = randomUUID();
    const secret = opaqueToken('wh_');
    const result = await this.ctx.db.webhookEndpoint.create({
      data: { id, workspaceId: actor.workspaceId, url, events, secret: this.ctx.cipher.seal(secret, 'webhook:' + id) }, select: viewWebhook,
    });
    await this.ctx.audit(actor, request, 'webhook.create', id);
    return { ...result, secret };
  }

  @Delete('webhooks/:id')
  async stopWebhook(@Req() request: Request, @Param('id') id: string) {
    const actor = await this.ctx.identity(request, 'system:write');
    const result = await this.ctx.db.webhookEndpoint.updateMany({ where: { id: parse(uuid, id), workspaceId: actor.workspaceId }, data: { enabled: false } });
    if (!result.count) throw missing();
    await this.ctx.audit(actor, request, 'webhook.disable', id);
    return { success: true };
  }

  @Post('projects/:id/reports')
  async report(@Req() request: Request, @Param('id') id: string, @Body() body: unknown) {
    const actor = await this.ctx.identity(request, 'projects:read');
    await projectIn(this.ctx, actor, id);
    await this.ctx.throttle('report:' + actor.user.id, 15, 3600);
    const { reason } = parse(z.object({ reason: z.string().trim().min(5).max(2000) }), body);
    const report = await this.ctx.db.projectReport.create({
      data: { projectId: id, workspaceId: actor.workspaceId, reporterId: actor.user.id, reason },
    });
    await this.ctx.audit(actor, request, 'report.create', report.id);
    return report;
  }

  @Get('project-reports')
  async reports(@Req() request: Request, @Query() query: Request['query']) {
    const actor = await this.ctx.identity(request, 'system:read');
    return paginated(await this.ctx.db.projectReport.findMany({
      where: { workspaceId: actor.workspaceId }, orderBy: [{ createdAt: 'desc' }, { id: 'desc' }], ...pageQuery(query),
    }), page(query).limit);
  }

  @Patch('project-reports/:id')
  async resolveReport(@Req() request: Request, @Param('id') id: string, @Body() body: unknown) {
    const actor = await this.ctx.identity(request, 'system:write');
    const { status, resolution } = parse(z.object({
      status: z.enum(['REVIEWING', 'CLOSED']), resolution: z.string().trim().min(5).max(2000),
    }), body);
    const report = await this.ctx.db.projectReport.update({
      where: { id: parse(uuid, id), workspaceId: actor.workspaceId }, data: { status, resolution, resolvedAt: status === 'CLOSED' ? new Date() : null },
    });
    await this.ctx.audit(actor, request, 'report.update', id);
    return report;
  }

  @Get('audit-logs')
  async auditLog(@Req() request: Request, @Query() query: Request['query']) {
    const actor = await this.ctx.identity(request, 'system:read');
    return paginated(await this.ctx.db.auditLog.findMany({
      where: { workspaceId: actor.workspaceId }, orderBy: [{ createdAt: 'desc' }, { id: 'desc' }], ...pageQuery(query),
    }), page(query).limit);
  }
}
