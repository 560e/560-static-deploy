import { Body, Controller, Delete, Get, Inject, Param, Patch, Post, Put, Query, Req, Res } from '@nestjs/common';
import type { Request, Response } from 'express';
import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import { getProvider, providerCatalog, providerCredentials, ProviderError } from '@560/deployments';
import { Prisma } from '@560/database';
import { credentialContext, publicUrl } from '@560/security';
import { connectionOnlyProviders, isConnectionOnlyProvider } from '../../../packages/provider-account-settings.ts';
import { ApiContext, APP, type Identity } from './context.ts';
import { ApiError, missing, name, page, pageQuery, paginated, parse, routing, slug, uuid } from './common.ts';
import { accountsUsage, latestQuotaSnapshots, usageAccountSelect, usageMaxAgeMs } from './provider-usage.ts';
import { adminUsageMetric, providerRecommendationInput, quotaReadings, quotaRequest, recommendAccounts } from './provider-quota.ts';
import { accountCredentialMask, additionalAccountIds, additionalAccountLabel, additionalAccountTokens, apiToken, verifyAdditionalAccount } from './provider-account-config.ts';
import { projectHomeImage } from './project-home-image.ts';
import { latestPublicRelease, publicAddressBase, publishedPathState, publishingDomain, verifiedPublicBatch } from './public-sites.ts';

const projectType = z.string().trim().min(1).max(60);
const projectCover = z.string().trim().max(2048).transform((value, ctx) => {
  if (!value) return null;
  try {
    const url = publicUrl(value);
    const hostname = url.hostname.replace(/\.$/, '');
    if (url.href.length <= 2048 && hostname.includes('.') &&
      !/\.(localhost|local|internal|lan|home\.arpa)$/i.test(hostname)) return url.href;
  } catch { /* Invalid URLs are reported as a field validation error. */ }
  ctx.addIssue({ code: 'custom', message: '封面图片需要公网 HTTPS 地址' });
  return z.NEVER;
}).nullable().optional();

const projectInput = z.object({
  name, slug, routing: routing.default('STATIC'), description: z.string().max(5000).default(''),
  tags: z.array(z.string().trim().min(1).max(40)).max(20).default([]), categoryId: uuid.nullable().optional(),
  projectType: projectType.default('静态站点'), coverUrl: projectCover,
});
const token = apiToken;
const cloudflareAccountId = z.string().regex(/^[a-fA-F0-9]{32}$/).toLowerCase().describe('Cloudflare Account ID');
const vercelTeamId = z.string().regex(/^team_[A-Za-z0-9]{6,64}$/).describe('Vercel Team ID，保留大小写');
const legacyAccountInput = z.object({
  name, token, accountId: cloudflareAccountId.optional(),
  region: z.enum(['china', 'global']).optional(),
  area: z.enum(['mainland', 'overseas', 'global']).optional(),
});
const cloudflareAccountInput = legacyAccountInput.extend({ provider: z.enum(['cloudflare-workers', 'cloudflare-pages']) });
const edgeOneAccountInput = legacyAccountInput.extend({ provider: z.literal('tencent-edgeone') });
const vercelAccountInput = z.object({ name, token, provider: z.literal('vercel'), accountId: vercelTeamId.optional() });
const additionalAccounts = connectionOnlyProviders.map(provider => z.object({
  provider: z.literal(provider), name, accountId: additionalAccountIds[provider], token: additionalAccountTokens[provider],
}));
const accountInput = z.discriminatedUnion('provider', [cloudflareAccountInput, edgeOneAccountInput, vercelAccountInput, ...additionalAccounts]);
const accountUpdate = z.object({ name: name.optional(), enabled: z.boolean().optional() });

export const providerAccountCreateRequest = z.discriminatedUnion('provider', [
  cloudflareAccountInput.required({ accountId: true }),
  edgeOneAccountInput.required({ region: true }),
  vercelAccountInput.required({ accountId: true }),
  ...additionalAccounts,
]);
export const providerAccountUpdateRequest = accountUpdate.extend({
  token: z.string().min(8).max(24_000).optional(),
  accountId: z.union([cloudflareAccountId, vercelTeamId, ...Object.values(additionalAccountIds)]).optional()
    .describe('按现有托管平台验证标识。已关联发布目标或共享的账户不能更改标识。'),
});

const accountPublic = {
  id: true, workspaceId: true, provider: true, name: true, enabled: true, connection: true, sourceAccountId: true,
  createdAt: true, lastCheckedAt: true, accountId: true, region: true, area: true,
  credential: { select: { masked: true, keyVersion: true } },
} as const;

const connectionMessages: Record<string, string> = {
  AUTHORIZATION: '凭证无效或权限不足，请检查账户和资源授权。',
  NOT_FOUND: '未找到目标资源，请核对配置并确认账户有权访问。',
  INPUT_REJECTED: '目标资源的类型与所选平台不匹配。',
  RATE_LIMITED: '服务商限制了请求频率，请稍后重试。',
};

export async function projectIn(ctx: ApiContext, actor: Identity, id: string) {
  const project = await ctx.db.project.findFirst({ where: { id: parse(uuid, id), workspaceId: actor.workspaceId, deletedAt: null } });
  if (!project) throw missing();
  return project;
}

export async function accountIn(ctx: ApiContext, actor: Identity, id: string) {
  const account = await ctx.db.providerAccount.findFirst({
    where: { id: parse(uuid, id), workspaceId: actor.workspaceId, deletedAt: null }, include: { credential: true },
  });
  if (!account) throw missing();
  return account;
}

function checkAccount(credentials: { provider: string; region?: string | null; accountId?: string | null }) {
  if (isConnectionOnlyProvider(credentials.provider)) return;
  if (credentials.provider === 'vercel' && !credentials.accountId) {
    throw new ApiError(400, 'INCOMPLETE_CREDENTIALS', '请填写 Vercel Team ID');
  }
  if (credentials.provider === 'tencent-edgeone' ? !credentials.region : !credentials.accountId) {
    throw new ApiError(400, 'INCOMPLETE_CREDENTIALS', '请填写托管账户区域或 Cloudflare Account ID');
  }
}

@Controller()
export class ProjectAccountsController {
  constructor(@Inject(APP) private readonly ctx: ApiContext) {}

  @Get('projects')
  async projects(@Req() request: Request, @Query() query: Request['query']) {
    const actor = await this.ctx.identity(request, 'projects:read');
    const filters = parse(z.object({ search: z.string().max(120).optional(), archived: z.enum(['true', 'false']).optional() }), query);
    const items = await this.ctx.db.project.findMany({
      where: {
        workspaceId: actor.workspaceId, deletedAt: null,
        ...(filters.archived ? { archivedAt: filters.archived === 'true' ? { not: null } : null } : {}),
        ...(filters.search ? { OR: [
          { name: { contains: filters.search, mode: 'insensitive' } }, { slug: { contains: filters.search, mode: 'insensitive' } },
        ] } : {}),
      },
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }], ...pageQuery(query),
      include: {
        targets: { select: {
          provider: true, currentVersionId: true, url: true, remoteState: true,
          deployments: { orderBy: [{ createdAt: 'desc' }, { id: 'desc' }], take: 1, select: { status: true, finishedAt: true } },
        } },
        favorites: { where: { userId: actor.user.id } },
        publicPaths: { where: { state: publishedPathState.active }, take: 1, select: { slug: true } },
        batches: { where: { workspaceId: actor.workspaceId, ...verifiedPublicBatch }, take: 1, select: { id: true } },
      },
    });
    const visible = paginated(items, page(query).limit);
    const domain = visible.items.some(item => item.publicPaths.length && item.batches.length)
      ? await publishingDomain(this.ctx.db) : null;
    return { ...visible, items: visible.items.map(({ publicPaths, batches, ...project }) => ({
      ...project, ...(publicPaths[0] && batches.length ? {
        unifiedPublicUrl: publicAddressBase(this.ctx, domain, publicPaths[0].slug) + publicPaths[0].slug + '/',
      } : {}),
    })) };
  }

  @Post('projects')
  async createProject(@Req() request: Request, @Body() body: unknown) {
    const actor = await this.ctx.identity(request, 'projects:write');
    const data = parse(projectInput, body);
    if (data.categoryId && !await this.ctx.db.projectCategory.findFirst({ where: { id: data.categoryId, workspaceId: actor.workspaceId } })) throw missing();
    return this.ctx.db.$transaction(async tx => {
      const project = await tx.project.create({ data: { ...data, workspaceId: actor.workspaceId, creatorId: actor.user.id } });
      await this.ctx.audit(actor, request, 'project.create', project.id, tx);
      return project;
    });
  }

  @Get('projects/:id')
  async project(@Req() request: Request, @Param('id') id: string) {
    return projectIn(this.ctx, await this.ctx.identity(request, 'projects:read'), id);
  }

  @Get('projects/:id/home-image')
  async homeImage(@Req() request: Request, @Param('id') id: string, @Res() response: Response) {
    const actor = await this.ctx.identity(request, 'projects:read');
    const project = await projectIn(this.ctx, actor, id);
    const published = await latestPublicRelease(this.ctx.db, project.id, actor.workspaceId);
    const version = published?.version ?? await this.ctx.db.projectVersion.findFirst({
      where: { workspaceId: actor.workspaceId, projectId: project.id, deletedAt: null, project: { deletedAt: null } },
      orderBy: { number: 'desc' },
      select: { artifact: { select: { contentKey: true, manifest: true } } },
    });
    const image = version && await projectHomeImage(this.ctx.storage, version.artifact);
    response.set('Cache-Control', 'private, no-store');
    if (!image) { response.status(204).end(); return; }
    response.set({
      'Content-Type': image.type,
      'Content-Length': String(image.bytes.length),
      'X-Content-Type-Options': 'nosniff',
      'Content-Security-Policy': "default-src 'none'; sandbox",
    }).status(200).end(image.bytes);
  }

  @Patch('projects/:id')
  async updateProject(@Req() request: Request, @Param('id') id: string, @Body() body: unknown) {
    const actor = await this.ctx.identity(request, 'projects:write');
    await projectIn(this.ctx, actor, id);
    const { archived, favorite, ...data } = parse(z.object({
      name: name.optional(), slug: slug.optional(), routing: routing.optional(), description: z.string().max(5000).optional(),
      tags: z.array(z.string().trim().min(1).max(40)).max(20).optional(), categoryId: uuid.nullable().optional(),
      projectType: projectType.optional(), coverUrl: projectCover, archived: z.boolean().optional(), favorite: z.boolean().optional(),
    }), body);
    if (data.categoryId && !await this.ctx.db.projectCategory.findFirst({ where: { id: data.categoryId, workspaceId: actor.workspaceId } })) throw missing();
    return this.ctx.db.$transaction(async tx => {
      const project = await tx.project.update({ where: { id, deletedAt: null }, data: { ...data, ...(archived !== undefined ? { archivedAt: archived ? new Date() : null } : {}) } });
      if (favorite === true) await tx.projectFavorite.upsert({ where: { projectId_userId: { projectId: id, userId: actor.user.id } }, create: { projectId: id, userId: actor.user.id }, update: {} });
      if (favorite === false) await tx.projectFavorite.deleteMany({ where: { projectId: id, userId: actor.user.id } });
      await this.ctx.audit(actor, request, 'project.update', id, tx);
      return project;
    });
  }

  @Post('projects/:id/copy')
  async copyProject(@Req() request: Request, @Param('id') id: string, @Body() body: unknown) {
    const actor = await this.ctx.identity(request, 'projects:write');
    const source = await projectIn(this.ctx, actor, id);
    const input = parse(z.object({ name, slug, includeVersions: z.boolean().default(true) }), body);
    return this.ctx.db.$transaction(async tx => {
      const project = await tx.project.create({ data: {
        workspaceId: actor.workspaceId, creatorId: actor.user.id, name: input.name, slug: input.slug,
        description: source.description, routing: source.routing, tags: source.tags, categoryId: source.categoryId,
        projectType: source.projectType, coverUrl: source.coverUrl,
      } });
      if (input.includeVersions) {
        const rows = await tx.projectVersion.findMany({
          where: { projectId: source.id, workspaceId: actor.workspaceId, deletedAt: null }, orderBy: { number: 'asc' },
          select: { artifactId: true, routing: true, message: true, number: true },
        });
        if (rows.length) await tx.projectVersion.createMany({
          data: rows.map(row => ({ ...row, workspaceId: actor.workspaceId, projectId: project.id, uploaderId: actor.user.id })),
        });
      }
      await this.ctx.audit(actor, request, 'project.copy', project.id, tx);
      return project;
    });
  }

  @Delete('projects/:id')
  async deleteProject(@Req() request: Request, @Param('id') id: string) {
    const actor = await this.ctx.identity(request, 'projects:write');
    await projectIn(this.ctx, actor, id);
    return this.ctx.db.$transaction(async tx => {
      await tx.project.update({ where: { id }, data: { deletedAt: new Date() } });
      await this.ctx.audit(actor, request, 'project.delete-local', id, tx);
      return { success: true };
    });
  }

  @Get('project-categories')
  async categories(@Req() request: Request) {
    const actor = await this.ctx.identity(request, 'projects:read');
    return { items: await this.ctx.db.projectCategory.findMany({ where: { workspaceId: actor.workspaceId }, orderBy: { name: 'asc' } }) };
  }

  @Post('project-categories')
  async createCategory(@Req() request: Request, @Body() body: unknown) {
    const actor = await this.ctx.identity(request, 'projects:write');
    const data = parse(z.object({ name }), body);
    return this.ctx.db.projectCategory.create({ data: { ...data, workspaceId: actor.workspaceId } });
  }

  @Get('providers')
  async providers(@Req() request: Request) {
    await this.ctx.identity(request, 'accounts:read');
    return { items: providerCatalog() };
  }

  @Get('providers/:id/capabilities')
  async capabilities(@Req() request: Request, @Param('id') id: string) {
    await this.ctx.identity(request, 'accounts:read');
    const provider = providerCatalog().find(candidate => candidate.id === id);
    if (!provider) throw missing();
    return provider;
  }

  @Post('providers/recommend')
  async recommend(@Req() request: Request, @Body() body: unknown) {
    const actor = await this.ctx.identity(request, 'accounts:read');
    const data = parse(providerRecommendationInput, body);
    const accounts = await this.ctx.db.providerAccount.findMany({
      where: { workspaceId: actor.workspaceId, enabled: true, deletedAt: null, connection: 'CONNECTED', credential: { isNot: null } },
      select: accountPublic,
    });
    if (!accounts.length) return { items: [], excluded: [], cost: 'UNKNOWN' };
    const accountIds = accounts.map(account => account.id);
    const ids = Prisma.join(accountIds.map(accountId => Prisma.sql`CAST(${accountId} AS uuid)`));
    const [snapshots, attempts] = await Promise.all([
      latestQuotaSnapshots(this.ctx, actor.workspaceId, accountIds),
      this.ctx.db.$queryRaw<{ accountId: string; succeeded: number; failed: number }[]>(Prisma.sql`
        SELECT t."accountId", COUNT(*) FILTER (WHERE d.status = 'SUCCESS')::integer AS succeeded,
          COUNT(*) FILTER (WHERE d.status = 'FAILED')::integer AS failed
        FROM deployments d JOIN deployment_targets t ON t.id = d."targetId" AND t."workspaceId" = d."workspaceId"
        WHERE d."workspaceId" = CAST(${actor.workspaceId} AS uuid) AND t."accountId" IN (${ids})
          AND d."finishedAt" IS NOT NULL AND d.status IN ('SUCCESS', 'FAILED')
          ${data.mode ? Prisma.sql`AND d.mode = CAST(${data.mode} AS "DeploymentMode")` : Prisma.empty}
        GROUP BY t."accountId"`),
    ]);
    const evidence = new Map(accounts.map(account => [account.id, quotaReadings(snapshots.filter(row => row.accountId === account.id))]));
    const legacyMetrics = new Set(['max-file-bytes', 'max-files', 'project-usage', 'artifact-bytes']);
    const enriched = accounts.map(account => ({
      ...account, quotaSnapshots: snapshots.filter(row => row.accountId === account.id && legacyMetrics.has(row.metric) &&
        (row.source === 'ADMIN_CONFIG' || row.source === 'PROVIDER_API')),
    }));
    return recommendAccounts(enriched, evidence, new Map(attempts.map(row => [row.accountId, row])), providerCatalog(), data);
  }

  @Get('provider-accounts')
  async accounts(@Req() request: Request, @Query() query: Request['query']) {
    const actor = await this.ctx.identity(request, 'accounts:read');
    const result = paginated(await this.ctx.db.providerAccount.findMany({
      where: { workspaceId: actor.workspaceId, deletedAt: null },
      select: { ...accountPublic, _count: { select: { targets: true } } },
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }], ...pageQuery(query),
    }), page(query).limit);
    const editableIds = new Set(result.items.filter(account =>
      account.provider !== 'tencent-edgeone' && !account.sourceAccountId && account._count.targets === 0,
    ).map(account => account.id));
    if (editableIds.size) {
      const grants = await this.ctx.db.providerAccount.findMany({
        where: { sourceAccountId: { in: [...editableIds] }, deletedAt: null }, select: { sourceAccountId: true },
      });
      for (const { sourceAccountId } of grants) {
        if (sourceAccountId) editableIds.delete(sourceAccountId);
      }
    }
    return { ...result, items: result.items.map(account => ({ ...account, accountIdEditable: editableIds.has(account.id) })) };
  }

  @Get('provider-accounts/usage')
  async providerUsage(@Req() request: Request) {
    const actor = await this.ctx.identity(request, 'accounts:read');
    const accounts = await this.ctx.db.providerAccount.findMany({
      where: { workspaceId: actor.workspaceId, deletedAt: null }, select: usageAccountSelect,
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
    });
    return { items: await accountsUsage(this.ctx, actor.workspaceId, accounts) };
  }

  @Post('provider-accounts/:id/usage/refresh')
  async refreshProviderUsage(@Req() request: Request, @Param('id') id: string, @Body() body: unknown) {
    const actor = await this.ctx.identity(request, 'accounts:write');
    const account = await accountIn(this.ctx, actor, id);
    const { force } = parse(z.object({ force: z.boolean().optional() }), body ?? {});
    if (account.sourceAccountId) throw new ApiError(409, 'SHARED_ACCOUNT', '共享账户的远程用量仅对所有者可见');
    if (!account.enabled || !account.credential || account.connection !== 'CONNECTED') {
      throw new ApiError(409, 'ACCOUNT_DISABLED', '请启用托管账户并验证连接');
    }
    const [previous] = await accountsUsage(this.ctx, actor.workspaceId, [account]);
    if (!force && previous.observedAt && Date.now() - previous.observedAt.getTime() < usageMaxAgeMs) return previous;
    await this.ctx.throttle('provider-usage:' + actor.workspaceId, 120, 60);
    const key = 'deploy560:provider-usage:' + id;
    const lease = randomUUID();
    if (!await this.ctx.redis.set(key, lease, 'PX', 120_000, 'NX')) {
      throw new ApiError(409, 'USAGE_REFRESH_BUSY', '正在刷新此账户的用量，请稍后查看');
    }
    try {
      await this.collectAccountUsage(actor, request, account);
    } catch (error) {
      if (error instanceof ProviderError) {
        throw new ApiError(error.code === 'RATE_LIMITED' ? 429 : 502, error.code, '服务商用量暂时无法读取，请检查账户权限或稍后刷新');
      }
      throw error;
    } finally {
      await this.ctx.redis.eval("if redis.call('GET', KEYS[1]) == ARGV[1] then return redis.call('DEL', KEYS[1]) end", 1, key, lease)
        .catch(() => undefined);
    }
    const [updated] = await accountsUsage(this.ctx, actor.workspaceId, [account]);
    return updated;
  }

  @Post('provider-accounts')
  async createAccount(@Req() request: Request, @Body() body: unknown) {
    const actor = await this.ctx.identity(request, 'accounts:write');
    const { token, ...details } = parse(accountInput, body);
    checkAccount(details);
    const identity = { id: randomUUID(), workspaceId: actor.workspaceId, provider: details.provider };
    return this.ctx.db.$transaction(async tx => {
      const account = await tx.providerAccount.create({
        data: {
          ...details, ...identity,
          credential: { create: { ...this.ctx.cipher.seal(token, credentialContext(identity)), masked: accountCredentialMask(token) } },
        },
        select: accountPublic,
      });
      await this.ctx.audit(actor, request, 'account.create', account.id, tx);
      return account;
    });
  }

  @Put('provider-accounts/:id')
  putAccount(@Req() request: Request, @Param('id') id: string, @Body() body: unknown) {
    return this.updateAccount(request, id, body);
  }

  @Patch('provider-accounts/:id')
  async updateAccount(@Req() request: Request, @Param('id') id: string, @Body() body: unknown) {
    const actor = await this.ctx.identity(request, 'accounts:write');
    const account = await accountIn(this.ctx, actor, id);
    const provider = account.provider;
    const idSchema = isConnectionOnlyProvider(provider) ? additionalAccountIds[provider] : provider === 'vercel' ? vercelTeamId : cloudflareAccountId;
    const tokenSchema = isConnectionOnlyProvider(provider) ? additionalAccountTokens[provider] : apiToken;
    const { token, accountId, name: accountName, enabled } = parse(accountUpdate.extend({
      provider: z.never().optional(),
      token: tokenSchema.optional(),
      accountId: idSchema.optional(),
    }), body);
    if (account.sourceAccountId && (token || enabled === true)) throw new ApiError(409, 'SHARED_ACCOUNT', '共享账户的凭证与启用状态由所有者维护');
    const credential = token ? { ...this.ctx.cipher.seal(token, credentialContext(account)), masked: accountCredentialMask(token) } : undefined;
    return this.ctx.db.$transaction(async tx => {
      if (accountId !== undefined || credential) {
        await tx.$queryRaw(Prisma.sql`SELECT id FROM provider_accounts WHERE id = CAST(${account.id} AS uuid) FOR UPDATE`);
      }
      let accountIdChanged = false;
      if (accountId !== undefined) {
        if (account.provider === 'tencent-edgeone') throw new ApiError(400, 'INVALID_INPUT', '此托管平台使用账户区域');
        const current = await tx.providerAccount.findFirst({
          where: { id: account.id, deletedAt: null }, select: { accountId: true, _count: { select: { targets: true } } },
        });
        if (!current) throw missing();
        accountIdChanged = current.accountId !== accountId;
        if (accountIdChanged) {
          const shared = account.sourceAccountId || await tx.providerAccount.findFirst({
            where: { sourceAccountId: account.id, deletedAt: null }, select: { id: true },
          });
          if (shared || current._count.targets) {
            const label = isConnectionOnlyProvider(provider) ? additionalAccountLabel(provider) : provider === 'vercel' ? 'Vercel Team ID' : 'Cloudflare Account ID';
            throw new ApiError(409, 'ACCOUNT_ID_IN_USE', '已关联发布目标或共享的账户不能更改 ' + label);
          }
        }
      }
      if (!account.sourceAccountId && (accountIdChanged || credential)) {
        await tx.providerQuotaSnapshot.deleteMany({ where: { accountId: account.id, OR: [
          { source: 'PROVIDER_API' }, { metric: 'project-limit' },
        ] } });
      }
      const result = await tx.providerAccount.update({
        where: { id: account.id, deletedAt: null },
        data: {
          name: accountName, enabled,
          ...(accountIdChanged ? { accountId } : {}),
          ...(credential || accountIdChanged ? { connection: 'UNTESTED', lastCheckedAt: null } : {}),
          ...(credential ? { credential: { upsert: { create: credential, update: credential } } } : {}),
        },
        select: accountPublic,
      });
      if (!account.sourceAccountId && (enabled === false || token)) {
        const linked = await tx.providerAccount.findMany({ where: { sourceAccountId: id, deletedAt: null } });
        for (const grant of linked) {
          const reencrypted = token ? { ...this.ctx.cipher.seal(token, credentialContext(grant)), masked: accountCredentialMask(token) } : undefined;
          await tx.providerAccount.update({
            where: { id: grant.id }, data: {
              ...(enabled === false ? { enabled: false } : {}),
              ...(reencrypted ? { connection: 'UNTESTED', lastCheckedAt: null, credential: { upsert: { create: reencrypted, update: reencrypted } } } : {}),
            },
          });
        }
      }
      await this.ctx.audit(actor, request, 'account.update', id, tx);
      return result;
    });
  }

  @Delete('provider-accounts/:id')
  async deleteAccount(@Req() request: Request, @Param('id') id: string) {
    const actor = await this.ctx.identity(request, 'accounts:write');
    await accountIn(this.ctx, actor, id);
    return this.ctx.db.$transaction(async tx => {
      await tx.$queryRaw(Prisma.sql`SELECT id FROM provider_accounts WHERE id = CAST(${id} AS uuid) FOR UPDATE`);
      const copies = await tx.providerAccount.findMany({ where: { sourceAccountId: id }, select: { id: true } });
      const ids = [id, ...copies.map(copy => copy.id)];
      await tx.providerAccount.updateMany({ where: { id: { in: ids } }, data: { enabled: false, deletedAt: new Date() } });
      await tx.providerCredential.deleteMany({ where: { accountId: { in: ids } } });
      await this.ctx.audit(actor, request, 'account.delete-local', id, tx);
      return { success: true };
    });
  }

  @Post('provider-accounts/:id/share')
  async share(@Req() request: Request, @Param('id') id: string, @Body() body: unknown) {
    const actor = await this.ctx.identity(request, 'accounts:write');
    if (!actor.user.globalAdmin || !actor.sessionId) throw new ApiError(403, 'FORBIDDEN', '共享账户仅由平台管理员配置');
    parse(uuid, id);
    const { workspaceId } = parse(z.object({ workspaceId: uuid, confirmTerms: z.literal(true) }), body);
    if (workspaceId === actor.workspaceId) throw new ApiError(400, 'INVALID_INPUT', '请选择另一工作空间');
    if (!await this.ctx.db.workspace.findUnique({ where: { id: workspaceId }, select: { id: true } })) throw missing();
    return this.ctx.db.$transaction(async tx => {
      await tx.$queryRaw(Prisma.sql`SELECT id FROM provider_accounts WHERE id = CAST(${id} AS uuid) AND "workspaceId" = CAST(${actor.workspaceId} AS uuid) FOR UPDATE`);
      const source = await tx.providerAccount.findFirst({
        where: { id, workspaceId: actor.workspaceId, enabled: true, deletedAt: null, sourceAccountId: null },
        include: { credential: true },
      });
      if (!source?.credential) throw missing();
      const existing = await tx.providerAccount.findUnique({ where: { workspaceId_sourceAccountId: { workspaceId, sourceAccountId: id } } });
      const context = { id: existing?.id ?? randomUUID(), workspaceId, provider: source.provider };
      const token = this.ctx.cipher.open(source.credential, credentialContext(source));
      const credential = { ...this.ctx.cipher.seal(token, credentialContext(context)), masked: accountCredentialMask(token) };
      const details = {
        name: source.name, accountId: source.accountId, region: source.region, area: source.area,
        enabled: true, deletedAt: null, connection: source.connection,
      };
      const result = await tx.providerAccount.upsert({
        where: { workspaceId_sourceAccountId: { workspaceId, sourceAccountId: id } },
        create: { ...details, ...context, sourceAccountId: id, credential: { create: credential } },
        update: { ...details, credential: { upsert: { create: credential, update: credential } } },
        select: accountPublic,
      });
      await this.ctx.audit(actor, request, 'account.share', result.id, tx);
      return result;
    });
  }

  @Delete('provider-accounts/:id/share/:workspaceId')
  async revokeGrant(@Req() request: Request, @Param('id') id: string, @Param('workspaceId') workspaceId: string) {
    const actor = await this.ctx.identity(request, 'accounts:write');
    if (!actor.user.globalAdmin || !actor.sessionId) throw new ApiError(403, 'FORBIDDEN', '共享账户仅由平台管理员配置');
    await accountIn(this.ctx, actor, id);
    parse(uuid, workspaceId);
    return this.ctx.db.$transaction(async tx => {
      const grant = await tx.providerAccount.update({
        where: { workspaceId_sourceAccountId: { workspaceId, sourceAccountId: id } }, data: { enabled: false, deletedAt: new Date() },
      });
      await tx.providerCredential.deleteMany({ where: { accountId: grant.id } });
      await this.ctx.audit(actor, request, 'account.share-revoke', grant.id, tx);
      return { success: true };
    });
  }

  @Post('provider-accounts/:id/test')
  async testAccount(@Req() request: Request, @Param('id') id: string) {
    const actor = await this.ctx.identity(request, 'accounts:write');
    const account = await accountIn(this.ctx, actor, id);
    await this.ctx.throttle('account-test:' + actor.workspaceId, 30, 60);
    const lastCheckedAt = new Date();
    let code: string | undefined;
    try {
      if (!account.credential) throw missing();
      const token = this.ctx.cipher.open(account.credential, credentialContext(account));
      if (isConnectionOnlyProvider(account.provider)) {
        await verifyAdditionalAccount(account.provider, account.accountId, token);
      } else {
        const result = await getProvider(account.provider).test(providerCredentials(account, token));
        if (result && typeof result === 'object' && 'ok' in result && result.ok === false) code = 'AUTHORIZATION';
      }
    } catch (error) {
      code = error instanceof ProviderError ? error.code : 'CONNECTION_ERROR';
    }
    const connection = code ? 'ERROR' : 'CONNECTED';
    const applied = await this.ctx.db.providerAccount.updateMany({
      where: { id, deletedAt: null, accountId: account.accountId, credential: { updatedAt: account.credential?.updatedAt } },
      data: { connection, lastCheckedAt },
    });
    if (!applied.count) throw new ApiError(409, 'ACCOUNT_CHANGED', '账户配置已更新，请重新验证连接');
    await this.ctx.audit(actor, request, code ? 'account.test-failed' : 'account.test-passed', id);
    return { id, connection, lastCheckedAt, code,
      ...(code && isConnectionOnlyProvider(account.provider) && {
        message: connectionMessages[code] ?? (account.provider === 'sftp-hosting'
          ? 'SFTP 连接失败，请检查服务器地址、端口和主机指纹。'
          : '无法连接服务商，请检查目标配置和网络后重试。'),
      }),
    };
  }

  @Get('provider-accounts/:id/remote-projects')
  async remoteProjects(@Req() request: Request, @Param('id') id: string) {
    const actor = await this.ctx.identity(request, 'accounts:read');
    const account = await accountIn(this.ctx, actor, id);
    if (!account.enabled || !account.credential) throw new ApiError(409, 'ACCOUNT_DISABLED', '该账户目前不可用');
    if (isConnectionOnlyProvider(account.provider)) throw new ApiError(409, 'IMPORT_UNAVAILABLE', '此平台暂未接入远程项目导入');
    if (account.sourceAccountId) {
      const targets = await this.ctx.db.deploymentTarget.findMany({
        where: { workspaceId: actor.workspaceId, accountId: id, remoteProjectId: { not: null }, remoteState: 'ACTIVE' },
      });
      return { items: targets.map(target => ({ id: target.remoteProjectId!, name: target.name, source: 'STATIC' as const, url: target.url ?? undefined })) };
    }
    return { items: await getProvider(account.provider).listProjects(providerCredentials(account, this.ctx.cipher.open(account.credential, credentialContext(account)))) };
  }

  @Post('provider-accounts/:id/sync')
  async syncAccount(@Req() request: Request, @Param('id') id: string) {
    const actor = await this.ctx.identity(request, 'accounts:write');
    const account = await accountIn(this.ctx, actor, id);
    if (!account.sourceAccountId) return { items: await this.collectAccountUsage(actor, request, account) };
    const { items } = await this.remoteProjects(request, id);
    await this.ctx.db.providerQuotaSnapshot.create({ data: { accountId: id, metric: 'project-usage', source: 'PLATFORM_COUNT', used: items.length } });
    await this.ctx.audit(actor, request, 'account.sync', id);
    return { items };
  }

  private async collectAccountUsage(actor: Identity, request: Request, account: Awaited<ReturnType<typeof accountIn>>) {
    if (!account.enabled || !account.credential) throw new ApiError(409, 'ACCOUNT_DISABLED', '该账户目前不可用');
    if (isConnectionOnlyProvider(account.provider)) throw new ApiError(409, 'USAGE_UNAVAILABLE', '此平台暂未接入远程用量');
    const provider = getProvider(account.provider);
    const credentials = providerCredentials(account, this.ctx.cipher.open(account.credential, credentialContext(account)));
    const observedAt = new Date();
    const [items, ceiling] = await Promise.all([
      provider.listProjects(credentials), provider.projectLimit?.(credentials).catch(() => undefined),
    ]);
    const { id: accountId, credential } = account;
    await this.ctx.db.$transaction(async tx => {
      await tx.$queryRaw(Prisma.sql`SELECT id FROM provider_accounts WHERE id = CAST(${accountId} AS uuid) FOR UPDATE`);
      const current = await tx.providerAccount.findFirst({
        where: { id: accountId, workspaceId: actor.workspaceId, deletedAt: null, enabled: true, accountId: account.accountId,
          credential: { updatedAt: credential.updatedAt } }, select: { id: true },
      });
      if (!current) throw new ApiError(409, 'ACCOUNT_CHANGED', '账户配置已更新，请重新刷新用量');
      await tx.providerQuotaSnapshot.createMany({ data: [
        { accountId, metric: 'project-usage', source: 'PROVIDER_API', used: new Set(items.map(item => item.id)).size, observedAt },
        ...(provider.projectLimit ? [{ accountId, metric: 'project-limit', source: ceiling?.source ?? 'UNKNOWN', limit: ceiling?.limit, observedAt }] : []),
      ] });
      await this.ctx.audit(actor, request, 'account.sync', accountId, tx);
    });
    return items;
  }

  @Patch('provider-accounts/:id/quota')
  async configureQuota(@Req() request: Request, @Param('id') id: string, @Body() body: unknown) {
    const actor = await this.ctx.identity(request, 'accounts:write');
    const input = parse(quotaRequest, body);
    parse(uuid, id);
    const measuredMetric = adminUsageMetric(input.metric);
    return this.ctx.db.$transaction(async tx => {
      await tx.$queryRaw(Prisma.sql`SELECT id FROM provider_accounts WHERE id = CAST(${id} AS uuid)
        AND "workspaceId" = CAST(${actor.workspaceId} AS uuid) AND "deletedAt" IS NULL FOR UPDATE`);
      const account = await tx.providerAccount.findFirst({
        where: { id, workspaceId: actor.workspaceId, deletedAt: null }, select: { sourceAccountId: true },
      });
      if (!account) throw missing();
      if (account.sourceAccountId && input.used != null) {
        throw new ApiError(409, 'SHARED_ACCOUNT', '共享账户不能录入账户级使用量');
      }
      const now = new Date();
      const source = 'ADMIN_CONFIG';
      const data: Prisma.ProviderQuotaSnapshotCreateManyInput[] = [];
      if (input.limit !== undefined) data.push({ accountId: id, metric: input.metric, source, limit: input.limit, observedAt: now });
      if (input.used !== undefined) data.push({
        accountId: id, metric: measuredMetric, source, used: input.used, observedAt: input.observedAt ? new Date(input.observedAt) : now,
      });
      await tx.providerQuotaSnapshot.createMany({ data });
      const [ceiling, observation] = await Promise.all([input.metric, measuredMetric].map(metric =>
        tx.providerQuotaSnapshot.findFirst({ where: { accountId: id, metric, source }, orderBy: [{ observedAt: 'desc' }, { id: 'desc' }] })));
      const result = quotaReadings([ceiling, observation].filter(row => row != null))
        .find(row => row.metric === input.metric && row.source === source);
      await this.ctx.audit(actor, request, 'account.quota-update', id, tx);
      return { ...result, accountId: id, observedAt: result?.observedAt ?? result?.limitObservedAt ?? now };
    });
  }

  @Get('provider-accounts/:id/quota')
  async quota(@Req() request: Request, @Param('id') id: string) {
    const actor = await this.ctx.identity(request, 'accounts:read');
    await accountIn(this.ctx, actor, id);
    const snapshots = await latestQuotaSnapshots(this.ctx, actor.workspaceId, [id]);
    const items = snapshots.filter(row => row.metric !== 'project-limit' && !row.metric.startsWith(adminUsageMetric('')))
      .sort((a, b) => b.observedAt.getTime() - a.observedAt.getTime() || b.id.localeCompare(a.id));
    return { items, metrics: quotaReadings(snapshots), source: snapshots.length ? undefined : 'UNKNOWN' };
  }
}
