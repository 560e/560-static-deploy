import { randomUUID } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { rm } from 'node:fs/promises';
import { join } from 'node:path';
import type { Request } from 'express';
import { Prisma } from '@560/database';
import { copyBounded, type ManifestV1 } from '@560/validation';
import { ApiError, missing } from './common.ts';
import type { ApiContext, Identity } from './context.ts';
import { lockWorkspace, transferRef } from './workspace-backup-accounts.ts';
import { invalidBackup, type BackupObject, type BackupReader } from './workspace-backup-file.ts';
import { parseProjectBundle, type BackupArtifact } from './workspace-backup-model.ts';

const terminal = new Set(['SUCCESS', 'FAILED', 'CANCELED', 'UNKNOWN']);
const artifactInclude = {
  include: { upload: { select: { size: true } } },
} satisfies Prisma.ArtifactDefaultArgs;

export async function exportProjects(ctx: ApiContext, workspaceId: string, projectId?: string) {
  const source = await ctx.db.$transaction(tx => tx.project.findMany({
    where: { id: projectId, workspaceId, deletedAt: null },
    orderBy: { id: 'asc' },
    include: {
      category: { select: { name: true } },
      backendEndpoints: { select: { environment: true, url: true } },
      publicPaths: { select: { slug: true, state: true, createdAt: true } },
      versions: { where: { deletedAt: null }, include: { artifact: artifactInclude } },
      targets: { include: { domains: true, account: { select: {
        id: true, name: true, accountId: true, region: true, area: true, sourceAccountId: true, transferId: true,
      } } } },
      batches: { include: { deployments: true } },
    },
  }), { isolationLevel: Prisma.TransactionIsolationLevel.RepeatableRead });
  if (projectId && !source.length) throw missing();
  if (source.some(project => project.targets.some(row => row.remoteState === 'DELETING') ||
    project.batches.some(batch => batch.deployments.some(row => !terminal.has(row.status))))) {
    throw new ApiError(409, 'BACKUP_IN_PROGRESS', '所选项目有任务正在执行，请等任务结束后重新导出');
  }

  const shared = new Set(source.flatMap(project => project.targets.flatMap(target => target.account.sourceAccountId ?? [])));
  const origins = new Map(shared.size ? (await ctx.db.providerAccount.findMany({
    where: { id: { in: [...shared] } }, select: { id: true, transferId: true },
  })).map(row => [row.id, row.transferId ?? row.id]) : []);
  const files = new Map<string, Prisma.ArtifactGetPayload<typeof artifactInclude>>();
  const projects = source.map(project => ({
    id: project.id, name: project.name, slug: project.slug, description: project.description, routing: project.routing,
    projectType: project.projectType, coverUrl: project.coverUrl, tags: project.tags, category: project.category?.name ?? null,
    archivedAt: project.archivedAt, createdAt: project.createdAt, updatedAt: project.updatedAt, backends: project.backendEndpoints,
    publicPaths: project.publicPaths,
    versions: project.versions.map(row => {
      files.set(row.artifactId, row.artifact);
      return {
        id: row.id, artifactRef: row.artifactId, number: row.number, routing: row.routing,
        message: row.message, createdAt: row.createdAt, protectedOriginal: Boolean(row.githubSourceKey),
      };
    }),
    targets: project.targets.map(({ account, ...row }) => ({
      id: row.id, provider: row.provider, name: row.name, accountName: account.name,
      accountRef: (account.sourceAccountId && origins.get(account.sourceAccountId)) || transferRef(account),
      accountId: account.accountId, region: account.region, area: account.area, remoteProjectId: row.remoteProjectId,
      remoteState: row.remoteState, currentDeploymentId: row.currentDeploymentId, currentVersionId: row.currentVersionId,
      currentRemoteVersionId: row.currentRemoteVersionId, url: row.url, createdAt: row.createdAt,
      domains: row.domains.map(item => ({
        id: item.id, hostname: item.hostname, remoteId: item.remoteId, status: item.status, dnsStatus: item.dnsStatus,
        tlsStatus: item.tlsStatus, verifiedAt: item.verifiedAt, records: item.records, createdAt: item.createdAt,
      })),
    })),
    batches: project.batches.map(row => ({
      id: row.id, versionId: row.versionId, mode: row.mode, idempotencyKey: row.idempotencyKey, fingerprint: row.fingerprint,
      createdAt: row.createdAt, deployments: row.deployments.map(item => ({
        id: item.id, targetId: item.targetId, provider: item.provider, mode: item.mode, actualMode: item.actualMode, status: item.status,
        writeStarted: item.writeStarted, remoteProjectId: item.remoteProjectId, remoteVersionId: item.remoteVersionId,
        remoteDeploymentId: item.remoteDeploymentId, rollbackRemoteDeploymentId: item.rollbackRemoteDeploymentId,
        rollbackRemoteVersionId: item.rollbackRemoteVersionId, url: item.url, previewUrl: item.previewUrl, errorCode: item.errorCode,
        verifiedAt: item.verifiedAt, createdAt: item.createdAt, updatedAt: item.updatedAt, finishedAt: item.finishedAt,
      })),
    })),
  }));
  const objects: BackupObject[] = [];
  const artifacts = [...files.values()].map(row => {
    const manifest = row.manifest as unknown as ManifestV1;
    objects.push({ size: row.upload.size, open: () => ctx.storage.get(row.originalKey) });
    for (const file of manifest.files) {
      objects.push({ size: file.size, open: () => ctx.storage.get(row.contentKey + '/' + file.path) });
    }
    return { ref: row.id, filename: row.filename, size: row.upload.size, sha256: row.sha256, createdAt: row.createdAt, manifest };
  });
  return { metadata: { kind: 'projects', projects, artifacts }, objects };
}

type Staged = { id: string; originalKey: string; contentKey: string; stored: string[] };

async function stageArtifact(ctx: ApiContext, workspaceId: string, artifact: BackupArtifact, backup: BackupReader, directory: string, stage: Staged) {
  const tmp = join(directory, 'object');
  const inputs = [
    { size: artifact.size, sha256: artifact.sha256, key: stage.originalKey },
    ...artifact.manifest.files.map(file => ({ ...file, key: stage.contentKey + '/' + file.path })),
  ];
  for (const item of inputs) {
    try {
      const observed = await copyBounded(backup.take(item.size), tmp, item.size);
      if (observed.size !== item.size || observed.sha256 !== item.sha256) throw invalidBackup();
      stage.stored.push(item.key);
      await ctx.storage.put(item.key, createReadStream(tmp), item.size);
    } finally {
      await rm(tmp, { force: true });
    }
  }
  return {
    id: stage.id, originalKey: stage.originalKey, contentKey: stage.contentKey, workspaceId,
    filename: artifact.filename, sha256: artifact.sha256, fileCount: artifact.manifest.files.length,
    totalBytes: artifact.manifest.totalBytes, manifest: artifact.manifest, createdAt: artifact.createdAt,
  };
}
type StagedArtifact = Awaited<ReturnType<typeof stageArtifact>>;

export async function importProjects(ctx: ApiContext, actor: Identity, request: Request, backup: BackupReader, directory: string) {
  const { projects, artifacts } = parseProjectBundle(backup.metadata, backup.remaining);
  const workspaceId = actor.workspaceId;
  const common = { workspaceId };
  const where = { workspaceId, OR: [{ id: { in: projects.map(row => row.id) } }, { slug: { in: projects.map(row => row.slug) } }] };
  const staged = new Map<string, Staged>();
  const ready = new Map<string, StagedArtifact>();
  const completed = new Set<string>();

  const decide = (rows: { id: string; slug: string; deletedAt: Date | null }[]) => projects.filter(project => {
    const sameId = rows.find(row => row.id === project.id);
    if (sameId && sameId.slug === project.slug && !sameId.deletedAt) return false;
    if (sameId || rows.some(row => !row.deletedAt && row.slug === project.slug)) {
      throw new ApiError(409, 'PROJECT_MIGRATION_CONFLICT', '目标工作空间已存在同标识项目，请检查项目列表');
    }
    return true;
  });

  async function matchAccounts(db: Pick<Prisma.TransactionClient, 'providerAccount'>, rows: typeof projects) {
    const references = [...new Set(rows.flatMap(row => row.targets.map(item => item.accountRef)))];
    const accounts = await db.providerAccount.findMany({
      where: { workspaceId, deletedAt: null, credential: { isNot: null }, OR: [
        { transferId: { in: references } }, { id: { in: references } },
      ] },
    });
    const result = new Map<string, (typeof accounts)[number]>();
    for (const project of rows) {
      for (const target of project.targets) {
        const matches = accounts.filter(account => transferRef(account) === target.accountRef && account.provider === target.provider &&
          account.accountId === target.accountId && account.region === target.region && account.area === target.area);
        if (matches.length !== 1) {
          throw new ApiError(409, 'MIGRATION_ACCOUNT_REQUIRED', '请先导入对应的托管账户「' + target.accountName + '」，然后重新导入项目');
        }
        result.set(target.accountRef, matches[0]);
      }
    }
    return result;
  }

  try {
    const missingProjects = decide(await ctx.db.project.findMany({ where }));
    await matchAccounts(ctx.db, missingProjects);
    const required = new Set(missingProjects.flatMap(row => row.versions.map(item => item.artifactRef)));
    for (const artifact of artifacts) {
      if (!required.has(artifact.ref)) {
        backup.skip(artifact.size + artifact.manifest.totalBytes);
        continue;
      }
      const id = randomUUID();
      const prefix = 'artifacts/' + workspaceId + '/' + id;
      const stage = { id, originalKey: prefix + '/original', contentKey: prefix + '/content', stored: [] };
      staged.set(artifact.ref, stage);
      const data = await stageArtifact(ctx, workspaceId, artifact, backup, directory, stage);
      ready.set(artifact.ref, data);
    }
    backup.assertEnd();

    const outcome = await ctx.db.$transaction(async tx => {
      await lockWorkspace(tx, workspaceId);
      const pending = decide(await tx.project.findMany({ where }));
      const accounts = await matchAccounts(tx, pending);
      const used = new Set(pending.flatMap(row => row.versions.map(item => item.artifactRef)));
      for (const artifact of artifacts) {
        if (!used.has(artifact.ref)) continue;
        const data = ready.get(artifact.ref);
        if (!data) throw new ApiError(409, 'BACKUP_STATE_CHANGED', '项目状态已变化，请重新导入备份');
        const upload = await tx.upload.create({
          data: { ...common, userId: actor.user.id, filename: artifact.filename, size: artifact.size,
            stagedKey: 'backup-restored/' + data.id, expiresAt: new Date(), writtenAt: artifact.createdAt, createdAt: artifact.createdAt },
        });
        await tx.artifact.create({ data: { ...data, uploadId: upload.id } });
      }
      for (const project of pending) {
        const { category, versions, targets, batches, backends, publicPaths, ...properties } = project;
        const projectId = project.id;
        const scoped = { ...common, projectId };
        const categoryId = category ? (await tx.projectCategory.upsert({
          where: { workspaceId_name: { workspaceId, name: category } },
          create: { ...common, name: category }, update: {},
        })).id : null;
        await tx.project.create({ data: { ...properties, ...common, categoryId, creatorId: actor.user.id } });
        if (publicPaths.length) await tx.projectPublicPath.createMany({ data: publicPaths.map(path => ({ ...path, projectId })) });
        if (backends.length) await tx.projectBackendEndpoint.createMany({ data: backends.map(row => ({ ...row, ...scoped })) });
        await tx.projectVersion.createMany({ data: versions.map(({ artifactRef, protectedOriginal, ...row }) => ({
          ...row, ...scoped, artifactId: ready.get(artifactRef)!.id, uploaderId: actor.user.id,
          githubSourceKey: protectedOriginal ? 'restored:' + row.id : undefined,
        })) });
        for (const target of targets) {
          const account = accounts.get(target.accountRef)!;
          await tx.deploymentTarget.create({ data: {
            id: target.id, provider: target.provider, name: target.name, remoteProjectId: target.remoteProjectId, remoteState: target.remoteState,
            currentVersionId: target.currentVersionId,
            currentRemoteVersionId: target.currentRemoteVersionId, url: target.url, createdAt: target.createdAt,
            ...scoped, accountId: account.id,
            identity: [target.provider, account.accountId ?? account.id, target.name].join(':'),
            remoteIdentity: target.remoteProjectId ? [target.provider, account.accountId ?? account.region ?? 'global', target.remoteProjectId].join(':') : null,
          } });
          if (target.domains.length) await tx.domain.createMany({ data: target.domains.map(({ records, ...domain }) => ({
            ...domain, ...common, targetId: target.id, records: records === null ? Prisma.DbNull : records as Prisma.InputJsonValue,
          })) });
        }
        for (const { deployments, ...batch } of batches) {
          await tx.deploymentBatch.create({ data: { ...batch, ...scoped, userId: actor.user.id } });
          await tx.deployment.createMany({ data: deployments.map(row => ({
            ...row, ...scoped, batchId: batch.id, versionId: batch.versionId,
            finishedAt: row.finishedAt ?? row.updatedAt,
          })) });
        }
        for (const target of targets) {
          if (target.currentDeploymentId) await tx.deploymentTarget.update({
            where: { id: target.id }, data: { currentDeploymentId: target.currentDeploymentId },
          });
        }
      }
      await ctx.audit(actor, request, 'backup.projects.import', workspaceId, tx);
      return { used, added: pending.length, matched: projects.length - pending.length };
    }, { timeout: 120_000 });

    for (const ref of outcome.used) completed.add(ref);
    return { added: outcome.added, matched: outcome.matched };
  } finally {
    const unused = [...staged].filter(([ref]) => !completed.has(ref)).map(([, stage]) => stage);
    if (unused.length) {
      const persisted = await ctx.db.artifact.findMany({
        where: { id: { in: unused.map(stage => stage.id) } }, select: { id: true },
      }).catch(() => undefined);
      if (persisted) {
        const ids = new Set(persisted.map(row => row.id));
        await Promise.allSettled(unused.filter(stage => !ids.has(stage.id)).flatMap(stage => stage.stored.map(key => ctx.storage.delete(key))));
      }
    }
  }
}
