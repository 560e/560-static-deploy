import { randomUUID } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Request } from 'express';
import { Prisma } from '@560/database';
import type { StorageAdapter } from '@560/storage';
import { copyBounded, limits, normalizeAssetPath, registerAssetPath } from '@560/validation';
import { z } from 'zod';
import { ApiError, missing, uuid } from './common.ts';
import type { ApiContext, Identity } from './context.ts';
import { ensureArchiveRepository, pushArchiveVersion, verifyArchiveGit } from './github-archive-remote.ts';

export const githubArchiveInput = z.strictObject({
  owner: z.string().trim().toLowerCase().max(39).regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/),
  ownerType: z.enum(['USER', 'ORG']),
  repository: z.string().trim().toLowerCase().min(1).max(100).regex(/^[a-z0-9][a-z0-9_.-]*$/)
    .refine(value => !value.endsWith('.') && !value.endsWith('.git')),
  visibility: z.enum(['PRIVATE', 'PUBLIC']).default('PRIVATE'),
  versionId: uuid,
  token: z.string().trim().min(8).max(512).regex(/^[a-zA-Z0-9_-]+$/).meta({ description: '本次存档使用的 GitHub 写入令牌', writeOnly: true }),
  confirmed: z.literal(true),
  confirmPublic: z.string().trim().toLowerCase().max(142).optional(),
}).refine(value => value.visibility === 'PRIVATE' || value.confirmPublic === `${value.owner}/${value.repository}`, {
  path: ['confirmPublic'], message: '公开存档需确认完整仓库名',
});

const sha256 = z.string().regex(/^[a-f0-9]{64}$/);
const manifestInput = z.object({
  schemaVersion: z.literal(1), entrypoint: z.literal('index.html'), totalBytes: z.number().int().positive().max(limits.total),
  files: z.array(z.object({ path: z.string().max(220), size: z.number().int().nonnegative().max(limits.single), sha256 })).min(1).max(limits.count),
});
const invalidArtifact = () => new ApiError(409, 'GITHUB_ARCHIVE_ARTIFACT_INVALID', '静态版本文件完整性校验失败');
const expired = () => new ApiError(409, 'GITHUB_ARCHIVE_LEASE_LOST', '存档执行状态已变化，请重新检查并重试');
const changed = () => new ApiError(409, 'GITHUB_ARCHIVE_SETTINGS_LOCKED', '请使用已经确认的仓库及可见性继续存档');
const leaseLength = 180_000;

export async function stageArchiveFiles(storage: Pick<StorageAdapter, 'get'>, contentKey: string, input: unknown, directory: string) {
  const result = manifestInput.safeParse(input);
  if (!result.success) throw invalidArtifact();
  const { entrypoint, files, totalBytes } = result.data;
  const paths = new Map<string, { canonical: string; directory: boolean }>();
  const seen = new Set<string>();
  try {
    for (const file of files) {
      if (file.path !== normalizeAssetPath(file.path) || seen.has(file.path)) throw invalidArtifact();
      registerAssetPath(paths, file.path, false);
      seen.add(file.path);
    }
  } catch { throw invalidArtifact(); }
  if (!files.some(file => file.path === entrypoint && file.size > 0) || files.reduce((total, file) => total + file.size, 0) !== totalBytes) {
    throw invalidArtifact();
  }
  for (const file of files) {
    const content = await storage.get(contentKey + '/' + file.path).catch(() => { throw invalidArtifact(); });
    const checked = await copyBounded(content, join(directory, file.path), file.size).catch(() => { throw invalidArtifact(); });
    if (file.size !== checked.size || file.sha256 !== checked.sha256) throw invalidArtifact();
  }
}

type Archive = Prisma.GithubArchiveGetPayload<object>;
type ArchiveRequest = z.infer<typeof githubArchiveInput>;

function statusOf(archive: Archive) {
  return archive.status === 'ARCHIVING' && (!archive.leaseUntil || archive.leaseUntil <= new Date()) ? 'UNKNOWN' : archive.status;
}

export function githubArchiveView(archive: Archive | null) {
  if (!archive) return null;
  const { owner, ownerType, repository, visibility, url, lastVersionId, pendingVersionId, lastError, commit, updatedAt } = archive;
  const status = statusOf(archive);
  return { owner, ownerType, repository, visibility, url, status, lastVersionId, pendingVersionId, lastError, commit, updatedAt,
    locked: archive.repositoryId !== null || status === 'ARCHIVING' || status === 'UNKNOWN' };
}

export async function archiveActor(ctx: ApiContext, request: Request) {
  const actor = await ctx.identity(request, 'artifacts:read');
  if (!actor.sessionId || actor.role !== 'ADMIN') {
    throw new ApiError(403, 'GITHUB_ARCHIVE_FORBIDDEN', '请使用工作空间管理员的浏览器会话创建 GitHub 存档');
  }
  return actor;
}

async function reserveArchive(ctx: ApiContext, request: Request, actor: Identity, projectId: string, input: ArchiveRequest) {
  const { workspaceId } = actor;
  const key = { workspaceId_projectId: { workspaceId, projectId } };
  return ctx.db.$transaction(async tx => {
    const projects = await tx.$queryRaw<{ id: string }[]>(Prisma.sql`
      SELECT id FROM projects WHERE id = CAST(${projectId} AS uuid) AND "workspaceId" = CAST(${workspaceId} AS uuid) AND "deletedAt" IS NULL FOR UPDATE`);
    if (!projects.length) throw missing();
    const version = await tx.projectVersion.findFirst({ where: { id: input.versionId, projectId, workspaceId, deletedAt: null },
      select: { number: true, artifact: { select: { manifest: true, contentKey: true, workspaceId: true } } } });
    if (!version || version.artifact.workspaceId !== workspaceId) throw missing();
    const current = await tx.githubArchive.findUnique({ where: key });
    const status = current ? statusOf(current) : undefined;
    const { owner, ownerType, repository, visibility, versionId } = input;
    if (status === 'ARCHIVING') throw new ApiError(409, 'GITHUB_ARCHIVE_BUSY', '此项目正在存档，请稍后刷新');
    const sameDestination = current && current.owner === owner && current.ownerType === ownerType && current.repository === repository && current.visibility === visibility;
    if (current && (current.repositoryId || status === 'UNKNOWN') && !sameDestination) throw changed();
    if (status === 'UNKNOWN' && current?.pendingVersionId !== versionId) {
      throw new ApiError(409, 'GITHUB_ARCHIVE_RETRY_VERSION', '请先使用同一版本确认上一次存档结果');
    }
    if (current && status === 'SUCCESS' && sameDestination && current.lastVersionId === versionId) {
      return { archive: current, version, alreadyConfirmed: true, recovering: false };
    }
    const data = {
      owner, ownerType, repository, visibility, status: 'ARCHIVING', pendingVersionId: versionId, lastError: null,
      operationId: sameDestination && current.pendingVersionId === versionId ? current.operationId : randomUUID(),
      leaseToken: randomUUID(), leaseUntil: new Date(Date.now() + leaseLength),
    };
    const archive = await tx.githubArchive.upsert({ where: key, create: { workspaceId, projectId, ...data }, update: data });
    await ctx.audit(actor, request, 'github.archive-start', archive.id, tx);
    return { archive, version, alreadyConfirmed: false, recovering: status === 'UNKNOWN' };
  });
}

export async function archiveGitHubVersion(ctx: ApiContext, request: Request, actor: Identity, projectId: string, input: ArchiveRequest) {
  await ctx.throttle('github-archive:' + actor.workspaceId, 20, 900);
  const { archive, version, recovering, alreadyConfirmed } = await reserveArchive(ctx, request, actor, projectId, input);
  if (alreadyConfirmed) return githubArchiveView(archive);
  const where = { id: archive.id, leaseToken: archive.leaseToken };
  const updateLease = setInterval(() => {
    void ctx.db.githubArchive.updateMany({ where: { ...where, leaseUntil: { gt: new Date() } },
      data: { leaseUntil: new Date(Date.now() + leaseLength) } }).catch(() => undefined);
  }, 30_000);
  updateLease.unref();
  let directory: string | undefined;
  let externalWrite = false;
  let pushStarted = false;
  async function beforeWrite() {
    await archiveActor(ctx, request);
    const active = await ctx.db.githubArchive.count({ where: { ...where, leaseUntil: { gt: new Date() }, project: { deletedAt: null } } });
    if (!active) throw expired();
    externalWrite = true;
  }
  try {
    directory = await mkdtemp(join(tmpdir(), '560-github-archive-'));
    await verifyArchiveGit(directory);
    await stageArchiveFiles(ctx.storage, version.artifact.contentKey, version.artifact.manifest, directory);
    const remote = await ensureArchiveRepository({ owner: input.owner, ownerType: input.ownerType, repository: input.repository,
      visibility: input.visibility, marker: archive.id, token: input.token,
      repositoryId: archive.repositoryId ? Number(archive.repositoryId) : undefined, beforeWrite });
    if (archive.branch && archive.branch !== remote.branch) {
      throw new ApiError(409, 'GITHUB_ARCHIVE_BRANCH_CHANGED', 'GitHub 默认分支已变更，请恢复存档分支后重试');
    }
    const saved = await ctx.db.githubArchive.updateMany({ where, data: { repositoryId: String(remote.id), branch: remote.branch, url: remote.url } });
    if (!saved.count) throw expired();
    const commit = await pushArchiveVersion({ repository: remote, token: input.token, directory, marker: archive.operationId,
      message: 'Archive static version v' + version.number, previousCommit: archive.commit ?? undefined,
      beforeWrite: async () => { await beforeWrite(); pushStarted = true; } });
    return await ctx.db.$transaction(async tx => {
      const [finished] = await tx.githubArchive.updateManyAndReturn({ where, data: { status: 'SUCCESS', lastVersionId: input.versionId,
        commit, lastError: null, leaseToken: null, leaseUntil: null } });
      if (!finished) throw expired();
      await ctx.audit(actor, request, 'github.archive-success', archive.id, tx);
      return githubArchiveView(finished);
    });
  } catch (error) {
    const code = error instanceof ApiError ? error.code : 'GITHUB_ARCHIVE_FAILED';
    const unknown = recovering || code === 'GITHUB_ARCHIVE_CREATE_UNKNOWN' || code === 'GITHUB_ARCHIVE_PUSH_UNKNOWN' ||
      (!(error instanceof ApiError) && externalWrite) || (code === 'GITHUB_ARCHIVE_LEASE_LOST' && (externalWrite || pushStarted));
    const safeCode = unknown && code === 'GITHUB_ARCHIVE_FAILED' ? 'GITHUB_ARCHIVE_RESULT_UNKNOWN' : code;
    await ctx.db.$transaction(async tx => {
      const failed = await tx.githubArchive.updateMany({ where, data: { status: unknown ? 'UNKNOWN' : 'FAILED', lastError: safeCode, leaseToken: null, leaseUntil: null } });
      if (failed.count) await ctx.audit(actor, request, unknown ? 'github.archive-unknown' : 'github.archive-failed', archive.id, tx);
    }).catch(() => undefined);
    if (error instanceof ApiError) throw error;
    throw new ApiError(unknown ? 503 : 500, safeCode, unknown ? 'GitHub 存档结果暂未确认，请用同一版本重试' : 'GitHub 存档未完成');
  } finally {
    clearInterval(updateLease);
    if (directory) await rm(directory, { recursive: true, force: true }).catch(() => undefined);
  }
}
