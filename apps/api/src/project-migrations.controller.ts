import { randomUUID } from 'node:crypto';
import { Body, Controller, Get, Inject, Param, Post, Query, Req } from '@nestjs/common';
import type { Request } from 'express';
import { Prisma } from '@560/database';
import { z } from 'zod';
import { ApiError, hostname, missing, page, pageQuery, paginated, parse, uuid } from './common.ts';
import { APP, ApiContext } from './context.ts';
import { enqueueDeployment } from './deployments.controller.ts';
import { projectIn } from './project-accounts.controller.ts';

export const migrationInput = z.strictObject({ fromTargetId: uuid, toTargetId: uuid, versionId: uuid })
  .refine(input => input.fromTargetId !== input.toTargetId, { path: ['toTargetId'], message: '请选择不同的托管平台' });
export const migrationConfirmation = z.strictObject({
  confirm: z.literal(true), hostname: hostname.optional(), confirmHostname: z.string().max(253).optional(),
}).refine(input => !input.hostname || input.hostname === input.confirmHostname, { path: ['confirmHostname'], message: '请输入完整域名' });
const releaseSelect = { deployments: { select: { id: true, targetId: true, status: true, url: true, verifiedAt: true, mode: true,
  target: { select: { currentDeploymentId: true, remoteState: true } } } } } as const;
const include = { batch: { select: releaseSelect } } as const;

function view({ batch, ...migration }: Prisma.ProjectMigrationGetPayload<{ include: typeof include }>) {
  const release = batch.deployments.find(item => item.targetId === migration.toTargetId);
  const successful = release?.status === 'SUCCESS' && release.verifiedAt !== null;
  const verified = successful && (migration.completedAt || (release.target.currentDeploymentId === release.id && release.target.remoteState === 'ACTIVE'));
  return { ...migration, status: migration.completedAt ? 'COMPLETE' : verified ? 'READY' : successful ? 'OUTDATED' : release?.status ?? 'QUEUED',
    url: verified ? release.url : null, deploymentId: release?.id ?? null, verifiedAt: verified ? release.verifiedAt : null };
}

@Controller('projects/:id/migrations')
export class ProjectMigrationsController {
  constructor(@Inject(APP) private readonly ctx: ApiContext) {}

  @Get()
  async list(@Req() request: Request, @Param('id') id: string, @Query() query: Request['query']) {
    const actor = await this.ctx.identity(request, 'deployments:read');
    const project = await projectIn(this.ctx, actor, id);
    const rows = await this.ctx.db.projectMigration.findMany({ where: { projectId: project.id, workspaceId: actor.workspaceId },
      include, orderBy: [{ createdAt: 'desc' }, { id: 'desc' }], ...pageQuery(query) });
    return paginated(rows.map(view), page(query).limit);
  }

  @Post()
  async start(@Req() request: Request, @Param('id') id: string, @Body() body: unknown) {
    const actor = await this.ctx.identity(request, 'deployments:write');
    const project = await projectIn(this.ctx, actor, id);
    const { fromTargetId, toTargetId, versionId } = parse(migrationInput, body);
    const idempotency = request.get('idempotency-key') ? parse(uuid, request.get('idempotency-key')) : randomUUID();
    const { workspaceId } = actor;
    const key = 'migration:' + idempotency;
    const where = { workspaceId, projectId: project.id };
    const existing = await this.ctx.db.projectMigration.findFirst({ where: { ...where, batch: { idempotencyKey: key } }, include });
    if (existing) {
      if (existing.versionId !== versionId || existing.fromTargetId !== fromTargetId || existing.toTargetId !== toTargetId) {
        throw new ApiError(409, 'IDEMPOTENCY_CONFLICT', '同一确认已用于其他迁移请求');
      }
      return view(existing);
    }
    let oldUrl: string | null = null;
    const batch = await enqueueDeployment(this.ctx, request, actor, project.id, { versionId, targetIds: [toTargetId], mode: 'PRODUCTION' },
      key, undefined, async tx => {
        const ids = Prisma.join([fromTargetId, toTargetId].sort().map(targetId => Prisma.sql`CAST(${targetId} AS uuid)`));
        await tx.$queryRaw(Prisma.sql`SELECT id FROM deployment_targets WHERE id IN (${ids}) AND "workspaceId" = CAST(${workspaceId} AS uuid) FOR UPDATE`);
        const targets = await tx.deploymentTarget.findMany({ where: { ...where, id: { in: [fromTargetId, toTargetId] }, remoteState: 'ACTIVE' } });
        const source = targets.find(item => item.id === fromTargetId);
        const destination = targets.find(item => item.id === toTargetId);
        if (!source || !destination) throw missing();
        if (source.provider === destination.provider) throw new ApiError(400, 'MIGRATION_PROVIDER_MATCH', '请选择另一个托管平台');
        if (!source.currentDeploymentId || source.currentVersionId !== versionId) {
          throw new ApiError(409, 'MIGRATION_SOURCE_CHANGED', '旧站当前版本已变更，请刷新项目后重试');
        }
        const confirmed = await tx.deployment.findFirst({ where: { id: source.currentDeploymentId, targetId: fromTargetId,
          workspaceId, status: 'SUCCESS', verifiedAt: { not: null } }, select: { id: true } });
        if (!confirmed) throw new ApiError(409, 'MIGRATION_SOURCE_UNVERIFIED', '旧站版本需先通过 HTTPS 验证');
        oldUrl = source.url;
      }, async (tx, batchId) => {
        const migration = await tx.projectMigration.create({ data: { ...where, fromTargetId, toTargetId, versionId, batchId, oldUrl } });
        await this.ctx.audit(actor, request, 'migration.start', migration.id, tx);
      });
    const created = await this.ctx.db.projectMigration.findFirst({ where: { ...where, batchId: batch.id }, include });
    if (!created || created.fromTargetId !== fromTargetId) throw new ApiError(409, 'IDEMPOTENCY_CONFLICT', '同一确认已用于其他发布请求');
    return view(created);
  }

  @Post(':migrationId/complete')
  async complete(@Req() request: Request, @Param('id') id: string, @Param('migrationId') rawMigrationId: string, @Body() body: unknown) {
    const input = parse(migrationConfirmation, body);
    const actor = await this.ctx.identity(request, input.hostname ? 'domains:write' : 'deployments:write');
    const project = await projectIn(this.ctx, actor, id);
    const migrationId = parse(uuid, rawMigrationId);
    return this.ctx.db.$transaction(async tx => {
      await tx.$queryRaw(Prisma.sql`SELECT id FROM project_migrations WHERE id = CAST(${migrationId} AS uuid)
        AND "workspaceId" = CAST(${actor.workspaceId} AS uuid) FOR UPDATE`);
      const row = await tx.projectMigration.findFirst({ where: { id: migrationId, projectId: project.id, workspaceId: actor.workspaceId }, include });
      if (!row) throw missing();
      if (row.completedAt) {
        if (row.domainHostname !== (input.hostname ?? null)) throw new ApiError(409, 'MIGRATION_COMPLETE', '该迁移已确认完成');
        return view(row);
      }
      await tx.$queryRaw(Prisma.sql`SELECT id FROM deployment_targets WHERE id = CAST(${row.toTargetId} AS uuid) FOR SHARE`);
      const release = row.batch.deployments.find(item => item.targetId === row.toTargetId);
      const target = await tx.deploymentTarget.findFirst({ where: { id: row.toTargetId, workspaceId: actor.workspaceId, projectId: project.id, remoteState: 'ACTIVE' } });
      if (!release?.verifiedAt || release.status !== 'SUCCESS' || release.mode !== 'PRODUCTION' || target?.currentDeploymentId !== release.id) {
        throw new ApiError(409, 'MIGRATION_NOT_VERIFIED', '请等待新站当前版本通过 HTTPS 验证');
      }
      if (input.hostname && !await tx.domain.findFirst({ where: { hostname: input.hostname, targetId: row.toTargetId, workspaceId: actor.workspaceId,
        status: 'ACTIVE', dnsStatus: 'ACTIVE', tlsStatus: 'ACTIVE', verifiedAt: { gte: release.verifiedAt } }, select: { id: true } })) {
        throw new ApiError(409, 'MIGRATION_DOMAIN_NOT_VERIFIED', '请在新目标绑定域名并重新验证 DNS 与 HTTPS');
      }
      const saved = await tx.projectMigration.update({ where: { id: row.id }, data: { completedAt: new Date(), domainHostname: input.hostname }, include });
      await this.ctx.audit(actor, request, 'migration.complete', row.id, tx);
      return view(saved);
    });
  }
}
