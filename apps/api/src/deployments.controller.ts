import { Body, Controller, Get, Inject, Param, Post, Query, Req, Res } from '@nestjs/common';
import type { Request, Response } from 'express';
import { createHash, randomUUID } from 'node:crypto';
import { setTimeout as sleep } from 'node:timers/promises';
import { z } from 'zod';
import { Prisma, type Deployment } from '@560/database';
import { batchStatus, getProvider, providerCredentials, publicationFingerprint } from '@560/deployments';
import { credentialContext } from '@560/security';
import { isConnectionOnlyProvider } from '../../../packages/provider-account-settings.ts';
import { APP, ApiContext, type Identity } from './context.ts';
import { ApiError, missing, page, pageQuery, paginated, parse, slug, uuid } from './common.ts';
import { accountIn, projectIn } from './project-accounts.controller.ts';
import { adminUsageMetric, projectCapacity, quotaReadings } from './provider-quota.ts';
import { publicSitePath } from './public-sites-routing.ts';
import { activePublicPath, lockPublicPathRule, reservePublicPath } from './public-sites.ts';

const modes = z.enum(['PRODUCTION', 'PREVIEW']);
export const deploymentRequest = z.object({
  versionId: uuid, targetIds: z.array(uuid).min(1).max(20), mode: modes.default('PRODUCTION'), publicPath: publicSitePath.optional(),
});
const publicDeployment = {
  id: true, workspaceId: true, projectId: true, batchId: true, targetId: true, versionId: true, provider: true,
  mode: true, actualMode: true, status: true, remoteDeploymentId: true, remoteVersionId: true, url: true, previewUrl: true, errorCode: true,
  createdAt: true, updatedAt: true, finishedAt: true, verifiedAt: true,
} as const;

export async function targetIn(ctx: ApiContext, actor: Identity, id: string) {
  const target = await ctx.db.deploymentTarget.findFirst({
    where: { id: parse(uuid, id), workspaceId: actor.workspaceId, project: { deletedAt: null } },
  });
  if (!target) throw missing();
  return target;
}

export async function enqueueDeployment(ctx: ApiContext, request: Request | undefined, actor: Identity, projectId: string, input: {
  versionId: string; targetIds: string[]; mode: 'PRODUCTION' | 'PREVIEW'; publicPath?: string;
}, key?: string, rollback?: { remoteDeploymentId?: string; remoteVersionId?: string }, guard?: (tx: Prisma.TransactionClient) => Promise<void>,
onCreated?: (tx: Prisma.TransactionClient, batchId: string) => Promise<void>) {
  await ctx.throttle('deploy:' + actor.workspaceId, 60, 3600);
  const idempotencyKey = parse(z.string().min(1).max(128).regex(/^[A-Za-z0-9_.:-]+$/), key ?? randomUUID());
  const { versionId, mode, publicPath } = input;
  if (publicPath && mode !== 'PRODUCTION') throw new ApiError(400, 'PUBLIC_PATH_REQUIRES_PRODUCTION', '统一发布路径用于正式发布');
  const targetIds = [...new Set(input.targetIds)].sort();
  const releaseFingerprint = publicationFingerprint(versionId, targetIds, rollback ? 'ROLLBACK' : mode);
  const fingerprint = publicPath ? createHash('sha256').update(JSON.stringify([releaseFingerprint, publicPath])).digest('hex') : releaseFingerprint;
  return ctx.db.$transaction(async tx => {
    if (mode === 'PRODUCTION') await lockPublicPathRule(tx);
    const projectRows = await tx.$queryRaw<{ id: string; archivedAt: Date | null }[]>(Prisma.sql`SELECT id, "archivedAt" FROM projects WHERE id = CAST(${projectId} AS uuid) AND "deletedAt" IS NULL FOR UPDATE`);
    const project = projectRows[0];
    if (!project) throw missing();
    await guard?.(tx);
    const existing = await tx.deploymentBatch.findUnique({
      where: { workspaceId_projectId_idempotencyKey: { workspaceId: actor.workspaceId, projectId, idempotencyKey } },
      include: { deployments: { select: publicDeployment } },
    });
    if (existing) {
      if (existing.fingerprint !== fingerprint) throw new ApiError(409, 'IDEMPOTENCY_CONFLICT', '同一幂等键已用于其他发布请求');
      return { ...existing, status: batchStatus(existing.deployments) };
    }
    if (project.archivedAt) throw new ApiError(409, 'PROJECT_ARCHIVED', '归档项目需恢复后发布');
    await tx.$queryRaw(Prisma.sql`SELECT id FROM project_versions WHERE id = CAST(${versionId} AS uuid) FOR UPDATE`);
    const version = await tx.projectVersion.findFirst({ where: { id: versionId, projectId, workspaceId: actor.workspaceId, deletedAt: null }, include: { artifact: true } });
    if (!version) throw missing();
    const targets = await tx.deploymentTarget.findMany({
      where: { id: { in: targetIds }, workspaceId: actor.workspaceId, projectId, remoteState: 'ACTIVE', account: { enabled: true, deletedAt: null } },
    });
    if (targets.length !== targetIds.length) throw missing();
    if (mode === 'PREVIEW' && targets.some(target => !getProvider(target.provider).capabilities.preview ||
      (['cloudflare-workers', 'tencent-edgeone'].includes(target.provider) && !target.remoteProjectId))) {
      throw new ApiError(409, 'PREVIEW_UNSUPPORTED', '有托管目标尚不能预览，请先完成首次正式发布或选择其他目标');
    }
    const quota = await tx.providerQuotaSnapshot.findMany({
      where: { accountId: { in: targets.map(target => target.accountId) }, source: 'ADMIN_CONFIG' },
      orderBy: { observedAt: 'desc' }, distinct: ['accountId', 'metric'],
    });
    const manifest = version.artifact.manifest as { files?: { size: number }[] };
    if (quota.some(entry => entry.limit != null && (
      (entry.metric === 'max-files' && version.artifact.fileCount > entry.limit) ||
      (entry.metric === 'artifact-bytes' && version.artifact.totalBytes > entry.limit) ||
      (entry.metric === 'max-file-bytes' && manifest.files?.some(file => file.size > entry.limit!))
    ))) throw new ApiError(409, 'QUOTA_EXCEEDED', '静态产物超出托管账户的配置限制');
    const needsProject = targets.filter(target => !target.remoteProjectId);
    if (needsProject.length) {
      const required = new Map<string, number>();
      for (const { accountId } of needsProject) required.set(accountId, (required.get(accountId) ?? 0) + 1);
      const providerUsage = await tx.providerQuotaSnapshot.findMany({
        where: { accountId: { in: [...required.keys()] }, metric: { in: ['project-usage', 'project-limit'] }, source: 'PROVIDER_API' },
        orderBy: [{ observedAt: 'desc' }, { id: 'desc' }], distinct: ['accountId', 'metric'],
      });
      const observations = [...providerUsage, ...quota.filter(row => row.metric === 'project-usage' ||
        row.metric === adminUsageMetric('project-usage'))];
      const exceedsProjects = [...required].some(([accountId, planned]) => {
        const capacity = projectCapacity(quotaReadings(observations.filter(row => row.accountId === accountId)));
        return capacity.enforceableRemaining != null && planned > capacity.enforceableRemaining;
      });
      if (exceedsProjects) throw new ApiError(409, 'QUOTA_EXCEEDED', '新建托管目标会超出账户项目上限');
    }
    const blocked = await tx.deployment.count({ where: { targetId: { in: targetIds }, OR: [{ finishedAt: null }, { status: 'UNKNOWN' }] } });
    if (blocked) throw new ApiError(409, 'TARGET_BUSY', '目标仍有未完成或待对账的部署');
    if (mode === 'PRODUCTION') {
      const assigned = publicPath && await activePublicPath(tx, projectId);
      if (assigned && assigned !== publicPath) throw new ApiError(409, 'PUBLIC_PATH_ALREADY_ASSIGNED', '请在项目域名页修改已分配的发布路径');
      await reservePublicPath(tx, projectId, publicPath);
    }
    const batch = await tx.deploymentBatch.create({
      data: { workspaceId: actor.workspaceId, projectId, versionId, userId: actor.user.id, idempotencyKey, fingerprint, mode },
    });
    await onCreated?.(tx, batch.id);
    const deployments = [];
    for (const target of targets) {
      const deployment = await tx.deployment.create({
        data: { workspaceId: actor.workspaceId, projectId, batchId: batch.id, targetId: target.id, versionId, mode, provider: target.provider,
          rollbackRemoteDeploymentId: rollback?.remoteDeploymentId, rollbackRemoteVersionId: rollback?.remoteVersionId },
        select: publicDeployment,
      });
      await tx.deploymentOutbox.create({ data: { deploymentId: deployment.id, generation: 1 } });
      await tx.deploymentLog.create({ data: { deploymentId: deployment.id, stage: 'QUEUED', level: 'INFO', message: '发布任务已入库' } });
      deployments.push(deployment);
    }
    await ctx.audit(actor, request, 'deploy.batch-create', batch.id, tx);
    return { ...batch, deployments, status: 'PENDING' };
  });
}

@Controller()
export class DeploymentsController {
  constructor(@Inject(APP) private readonly ctx: ApiContext) {}

  @Get('projects/:id/targets')
  async targets(@Req() request: Request, @Param('id') projectId: string) {
    const actor = await this.ctx.identity(request, 'deployments:read');
    await projectIn(this.ctx, actor, projectId);
    return { items: await this.ctx.db.deploymentTarget.findMany({
      where: { workspaceId: actor.workspaceId, projectId }, orderBy: { createdAt: 'asc' },
    }) };
  }

  @Post('projects/:id/targets')
  async createTarget(@Req() request: Request, @Param('id') projectId: string, @Body() body: unknown) {
    const actor = await this.ctx.identity(request, 'deployments:write');
    const project = await projectIn(this.ctx, actor, projectId);
    const input = parse(z.object({ accountId: uuid, name: slug.optional(), remoteProjectId: z.string().min(1).max(160).optional() }), body);
    const account = await accountIn(this.ctx, actor, input.accountId);
    if (!account.enabled || !account.credential) throw new ApiError(409, 'ACCOUNT_DISABLED', '托管账户未启用');
    if (isConnectionOnlyProvider(account.provider)) throw new ApiError(409, 'DEPLOYMENT_UNAVAILABLE', '此平台支持账户配置和连接验证，发布尚未接入');
    let remoteProjectId: string | undefined;
    let remoteName = input.name || project.slug.slice(0, 35) + '-' + project.id.replaceAll('-', '').slice(0, 10);
    const scope = account.accountId ?? account.region ?? 'global';
    const provider = getProvider(account.provider);
    if (input.remoteProjectId) {
      if (account.sourceAccountId) throw new ApiError(403, 'SHARED_ACCOUNT', '共享账户仅可创建当前空间的托管目标');
      const entries = await provider.listProjects(providerCredentials(account, this.ctx.cipher.open(account.credential, credentialContext(account))));
      const found = entries.find(entry => entry.id === input.remoteProjectId);
      if (!found || found.source !== 'STATIC') throw new ApiError(409, 'IMPORT_UNAVAILABLE', '只能导入当前账户可管理的纯静态资源');
      remoteName = parse(slug, found.name);
      remoteProjectId = found.id;
    }
    const identity = [account.provider, account.accountId ?? account.id, remoteName].join(':');
    return this.ctx.db.$transaction(async tx => {
      await tx.$queryRaw(Prisma.sql`SELECT id FROM provider_accounts WHERE id = CAST(${account.id} AS uuid) FOR UPDATE`);
      const current = await tx.providerAccount.findFirst({
        where: { id: account.id, enabled: true, deletedAt: null }, select: { accountId: true },
      });
      if (!current || current.accountId !== account.accountId) {
        throw new ApiError(409, 'ACCOUNT_CHANGED', '托管账户配置已更新，请重新选择托管目标');
      }
      const existing = await tx.deploymentTarget.findUnique({ where: { identity } });
      if (existing?.projectId === projectId && existing.accountId === account.id) return existing;
      const target = await tx.deploymentTarget.create({ data: {
        workspaceId: actor.workspaceId, projectId, accountId: account.id, provider: account.provider, name: remoteName, identity,
        remoteProjectId, remoteIdentity: remoteProjectId ? [account.provider, scope, remoteProjectId].join(':') : undefined,
      } });
      await this.ctx.audit(actor, request, remoteProjectId ? 'target.import' : 'target.create', target.id, tx);
      return target;
    });
  }

  @Get('targets/:id')
  async target(@Req() request: Request, @Param('id') id: string) {
    return targetIn(this.ctx, await this.ctx.identity(request, 'deployments:read'), id);
  }

  @Post('targets/:id/delete-remote')
  async deleteRemote(@Req() request: Request, @Param('id') id: string, @Body() body: unknown) {
    const actor = await this.ctx.identity(request, 'accounts:write');
    const target = await targetIn(this.ctx, actor, id);
    const { confirmName } = parse(z.object({ confirmName: slug }), body);
    if (confirmName !== target.name || !target.remoteProjectId) {
      throw new ApiError(400, 'CONFIRMATION_REQUIRED', '请输入远程项目名称以确认删除');
    }
    const account = await accountIn(this.ctx, actor, target.accountId);
    const provider = getProvider(target.provider);
    if (account.sourceAccountId || !account.credential || !account.enabled || !provider.deleteProject) {
      throw new ApiError(409, 'DELETE_UNAVAILABLE', '当前目标不支持远程删除');
    }
    await this.ctx.db.$transaction(async tx => {
      await tx.$queryRaw(Prisma.sql`SELECT id FROM projects WHERE id = CAST(${target.projectId} AS uuid) FOR UPDATE`);
      const unresolved = await tx.deployment.count({ where: { targetId: id, OR: [{ finishedAt: null }, { status: 'UNKNOWN' }] } });
      if (unresolved) throw new ApiError(409, 'TARGET_BUSY', '仍有任务在执行或等待对账');
      const changed = await tx.deploymentTarget.updateMany({
        where: { id, remoteState: 'ACTIVE', remoteProjectId: target.remoteProjectId }, data: { remoteState: 'DELETING' },
      });
      if (!changed.count) throw new ApiError(409, 'TARGET_BUSY', '远程目标已删除或正在处理');
      await this.ctx.audit(actor, request, 'target.delete-remote-requested', id, tx);
    });
    try {
      await provider.deleteProject(providerCredentials(account, this.ctx.cipher.open(account.credential, credentialContext(account))), target.remoteProjectId, target.name);
      await this.ctx.db.deploymentTarget.update({ where: { id }, data: { remoteState: 'DELETED', url: null } });
      await this.ctx.audit(actor, request, 'target.delete-remote-success', id);
      return { success: true };
    } catch (error) {
      await this.ctx.db.deploymentTarget.updateMany({ where: { id, remoteState: 'DELETING' }, data: { remoteState: 'UNKNOWN' } });
      await this.ctx.audit(actor, request, 'target.delete-remote-unknown', id);
      throw error;
    }
  }

  @Get('targets/:id/history')
  async history(@Req() request: Request, @Param('id') id: string) {
    const actor = await this.ctx.identity(request, 'deployments:read');
    const target = await targetIn(this.ctx, actor, id);
    if (!target.remoteProjectId || target.remoteState !== 'ACTIVE') return { items: [] };
    const account = await accountIn(this.ctx, actor, target.accountId);
    const provider = getProvider(target.provider);
    if (!account.enabled || !account.credential || !provider.listDeployments) throw new ApiError(409, 'HISTORY_UNAVAILABLE', '该目标远程历史不可查询');
    const data = await provider.listDeployments(providerCredentials(account, this.ctx.cipher.open(account.credential, credentialContext(account))), target.remoteProjectId, target.name);
    return { items: data.map(item => ({ remoteProjectId: item.remoteProjectId, remoteDeploymentId: item.remoteDeploymentId, remoteVersionId: item.remoteVersionId, status: item.status })) };
  }

  @Post('projects/:id/deployments')
  async createBatch(@Req() request: Request, @Param('id') projectId: string, @Body() body: unknown) {
    const actor = await this.ctx.identity(request, 'deployments:write');
    await projectIn(this.ctx, actor, projectId);
    const input = parse(deploymentRequest, body);
    return enqueueDeployment(this.ctx, request, actor, projectId, input, request.get('idempotency-key'));
  }

  @Get('deployments')
  async deployments(@Req() request: Request, @Query() query: Request['query']) {
    const actor = await this.ctx.identity(request, 'deployments:read');
    const { projectId, status } = parse(z.object({
      projectId: uuid.optional(),
      status: z.enum(['QUEUED','VALIDATING','PREPARING','UPLOADING','DEPLOYING','VERIFYING','SUCCESS','FAILED','CANCELED','UNKNOWN']).optional(),
    }), query);
    const deployments = await this.ctx.db.deployment.findMany({
      where: { workspaceId: actor.workspaceId, projectId, status },
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      select: { ...publicDeployment, batch: { select: { project: { select: { id: true, name: true, deletedAt: true, workspaceId: true } } } } },
      ...pageQuery(query),
    });
    return paginated(deployments.map(({ batch: { project }, ...deployment }) => ({
      ...deployment, ...(!project.deletedAt && project.workspaceId === actor.workspaceId && { project: { id: project.id, name: project.name } }),
    })), page(query).limit);
  }

  @Get('deployment-batches/:id')
  async batch(@Req() request: Request, @Param('id') id: string) {
    const actor = await this.ctx.identity(request, 'deployments:read');
    const batch = await this.ctx.db.deploymentBatch.findFirst({
      where: { id: parse(uuid, id), workspaceId: actor.workspaceId }, include: { deployments: { select: publicDeployment } },
    });
    if (!batch) throw missing();
    return { ...batch, status: batchStatus(batch.deployments) };
  }

  @Get('deployments/:id')
  async deployment(@Req() request: Request, @Param('id') id: string) {
    const actor = await this.ctx.identity(request, 'deployments:read');
    const row = await this.ctx.db.deployment.findFirst({ where: { id: parse(uuid, id), workspaceId: actor.workspaceId }, select: publicDeployment });
    if (!row) throw missing();
    return row;
  }

  @Get('deployments/:id/access')
  async deploymentAccess(@Req() request: Request, @Param('id') id: string) {
    const actor = await this.ctx.identity(request, 'deployments:read');
    const row = await this.ctx.db.deployment.findFirst({
      where: { id: parse(uuid, id), workspaceId: actor.workspaceId, status: 'SUCCESS' },
      include: { target: { include: { account: { include: { credential: true } } } } },
    });
    if (!row) throw missing();
    if (row.url || row.previewUrl) return { url: row.url ?? row.previewUrl, temporary: false };
    const { account } = row.target;
    if (row.provider !== 'tencent-edgeone' || !account.credential || !account.enabled || account.deletedAt) {
      throw new ApiError(409, 'URL_UNAVAILABLE', '当前访问地址不可用');
    }
    await this.ctx.throttle('temporary-url:' + actor.workspaceId, 30, 60);
    const release = await getProvider(row.provider).reconcile({
      credentials: providerCredentials(account, this.ctx.cipher.open(account.credential, credentialContext(account))),
      name: row.target.name, directory: '', mode: row.mode, routing: 'STATIC', marker: row.id,
      remoteProjectId: row.remoteProjectId ?? row.target.remoteProjectId ?? undefined,
      remoteDeploymentId: row.remoteDeploymentId ?? undefined,
      remoteVersionId: row.remoteVersionId ?? undefined,
    });
    if (!release?.verificationUrl) throw new ApiError(409, 'URL_UNAVAILABLE', '暂未获取到有效的预览地址');
    const url = new URL(release.verificationUrl);
    if (url.protocol !== 'https:' || url.username || url.password || url.port || url.hash || url.pathname !== '/' ||
      !['.edgeone.cool', '.edgeone.site', '.edgeone.app'].some(suffix => url.hostname.endsWith(suffix))) {
      throw new ApiError(409, 'URL_UNAVAILABLE', '暂未获取到有效的预览地址');
    }
    return { url: url.href, temporary: Boolean(url.search) };
  }

  @Get('deployments/:id/logs')
  async logs(@Req() request: Request, @Param('id') id: string, @Query() query: Request['query']) {
    await this.deployment(request, id);
    const { after } = parse(z.object({ after: z.coerce.number().int().nonnegative().max(2147483647).default(0) }), query);
    return { items: await this.ctx.db.deploymentLog.findMany({
      where: { deploymentId: id, id: { gt: after } }, orderBy: { id: 'asc' }, take: 500,
    }) };
  }

  @Get('deployments/:id/events')
  async events(@Req() request: Request, @Res() response: Response, @Param('id') id: string) {
    await this.deployment(request, id);
    let last = parse(z.coerce.number().int().nonnegative().max(2147483647), request.get('last-event-id') ?? request.query.after ?? 0);
    response.set({ 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-store', 'X-Accel-Buffering': 'no' });
    response.flushHeaders();
    let spent = 0;
    try {
      while (!response.destroyed && spent < 25000) {
        const logs = await this.ctx.db.deploymentLog.findMany({ where: { deploymentId: id, id: { gt: last } }, orderBy: { id: 'asc' }, take: 500 });
        for (const log of logs) {
          last = log.id;
          if (!response.write('id: ' + log.id + '\ndata: ' + JSON.stringify(log) + '\n\n')) return;
        }
        const snapshot = await this.ctx.db.deployment.findUnique({ where: { id }, select: publicDeployment });
        if (snapshot) response.write('event: deployment\ndata: ' + JSON.stringify(snapshot) + '\n\n');
        response.write(': heartbeat\n\n');
        await sleep(1500);
        spent += 1500;
      }
    } finally {
      response.end();
    }
  }

  private async requeue(request: Request, actor: Identity, id: string, allowed: Deployment['status'][]) {
    return this.ctx.db.$transaction(async tx => {
      const rows = await tx.$queryRaw<{ targetId: string }[]>(Prisma.sql`SELECT "targetId" FROM deployments WHERE id = CAST(${id} AS uuid) AND "workspaceId" = CAST(${actor.workspaceId} AS uuid) FOR UPDATE`);
      if (!rows.length) throw missing();
      await tx.$queryRaw(Prisma.sql`SELECT id FROM deployment_targets WHERE id = CAST(${rows[0].targetId} AS uuid) FOR UPDATE`);
      const busy = await tx.deployment.count({ where: { targetId: rows[0].targetId, id: { not: id }, OR: [{ finishedAt: null }, { status: 'UNKNOWN' }] } });
      if (busy) throw new ApiError(409, 'TARGET_BUSY', '目标仍有未完成部署');
      const current = await tx.deployment.findFirst({ where: { id, workspaceId: actor.workspaceId } });
      if (!current) throw missing();
      if (!allowed.includes(current.status) || (current.leaseUntil && current.leaseUntil > new Date())) {
        throw new ApiError(409, 'DEPLOYMENT_NOT_READY', '当前状态下不可重试，发布结果不明时请先同步');
      }
      const deployment = await tx.deployment.update({
        where: { id },
        data: {
          status: 'UNKNOWN', generation: { increment: 1 }, finishedAt: null, nextRunAt: new Date(), attempts: 0,
          leaseUntil: null, leaseToken: null, errorCode: null,
        },
        select: { ...publicDeployment, generation: true },
      });
      await tx.deploymentOutbox.create({ data: { deploymentId: id, generation: deployment.generation } });
      await this.ctx.audit(actor, request, 'deploy.sync', id, tx);
      return deployment;
    });
  }

  @Post('deployments/:id/cancel')
  async cancel(@Req() request: Request, @Param('id') id: string) {
    const actor = await this.ctx.identity(request, 'deployments:write');
    const current = await this.ctx.db.deployment.findFirst({
      where: { id: parse(uuid, id), workspaceId: actor.workspaceId }, select: { id: true },
    });
    if (!current) throw missing();
    return this.ctx.db.$transaction(async tx => {
      const result = await tx.deployment.updateMany({
        where: { id, workspaceId: actor.workspaceId, status: 'QUEUED', writeStarted: false, leaseToken: null, finishedAt: null },
        data: { status: 'CANCELED', finishedAt: new Date() },
      });
      if (!result.count) throw new ApiError(409, 'DEPLOYMENT_NOT_READY', '任务已开始或已完成');
      await tx.deploymentLog.create({ data: { deploymentId: id, stage: 'CANCELED', level: 'INFO', message: '已取消尚未执行的发布' } });
      await this.ctx.audit(actor, request, 'deploy.cancel', id, tx);
      return tx.deployment.findUniqueOrThrow({ where: { id }, select: publicDeployment });
    });
  }

  @Post('deployments/:id/retry')
  async retry(@Req() request: Request, @Param('id') id: string) {
    const actor = await this.ctx.identity(request, 'deployments:write');
    const current = await this.ctx.db.deployment.findFirst({ where: { id: parse(uuid, id), workspaceId: actor.workspaceId } });
    if (!current) throw missing();
    if (current.status !== 'FAILED' || !current.finishedAt) throw new ApiError(409, 'DEPLOYMENT_NOT_READY', '仅可重试已经确认失败的任务');
    const batch = await enqueueDeployment(this.ctx, request, actor, current.projectId, {
      versionId: current.versionId, targetIds: [current.targetId], mode: current.mode,
    }, request.get('idempotency-key') ?? 'retry-' + current.id);
    return batch.deployments[0];
  }

  @Post('deployments/:id/sync')
  async sync(@Req() request: Request, @Param('id') id: string) {
    const actor = await this.ctx.identity(request, 'deployments:write');
    return this.requeue(request, actor, parse(uuid, id), ['UNKNOWN', 'VERIFYING']);
  }

  @Post('deployments/:id/rollback')
  async rollback(@Req() request: Request, @Param('id') id: string, @Body() body: unknown) {
    const actor = await this.ctx.identity(request, 'deployments:write');
    const { versionId } = parse(z.object({ versionId: uuid.optional() }), body ?? {});
    const current = await this.ctx.db.deployment.findFirst({ where: { id: parse(uuid, id), workspaceId: actor.workspaceId } });
    if (!current) throw missing();
    const previous = await this.ctx.db.deployment.findFirst({
      where: { targetId: current.targetId, status: 'SUCCESS', OR: [{ actualMode: 'PRODUCTION' }, { actualMode: null, mode: 'PRODUCTION' }],
        ...(versionId ? { versionId } : { id: { not: id }, createdAt: { lt: current.createdAt } }),
      },
      orderBy: { createdAt: 'desc' }, select: { versionId: true, remoteDeploymentId: true, remoteVersionId: true },
    });
    const destination = previous?.versionId ?? versionId;
    if (!destination) throw new ApiError(409, 'NO_ROLLBACK_VERSION', '没有可回滚的历史版本');
    return enqueueDeployment(this.ctx, request, actor, current.projectId, { versionId: destination, targetIds: [current.targetId], mode: 'PRODUCTION' },
      request.get('idempotency-key'), { remoteDeploymentId: previous?.remoteDeploymentId ?? undefined, remoteVersionId: previous?.remoteVersionId ?? undefined });
  }
}
