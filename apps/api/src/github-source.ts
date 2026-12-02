import type { Request } from 'express';
import { randomUUID } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { mkdir, mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Readable } from 'node:stream';
import { z } from 'zod';
import { Prisma } from '@560/database';
import { getProvider } from '@560/deployments';
import { githubSourceCredentialContext, hasPermission, tokenHash } from '@560/security';
import { InvalidArtifact, normalizeAssetPath, prepareGitHubArchive } from '@560/validation';
import type { ApiContext, Identity } from './context.ts';
import { ApiError, missing, uuid } from './common.ts';
import { enqueueDeployment } from './deployments.controller.ts';
import { downloadGitHubArchive, resolveGitHubCommit } from './github-source-files.ts';

const pollAfter = 300000;
const leaseDuration = 90000;
const savedToken = z.object({ ciphertext: z.string(), nonce: z.string(), tag: z.string(), keyVersion: z.number().int().positive() });
export const githubSourceInput = z.object({
  owner: z.string().trim().toLowerCase().max(39).regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/),
  repository: z.string().trim().toLowerCase().min(1).max(100).regex(/^[a-z0-9_.-]+$/)
    .refine(value => !['.', '..'].includes(value) && !value.endsWith('.git')),
  ref: z.string().trim().min(1).max(255).regex(/^[a-zA-Z0-9_./-]+$/)
    .refine(ref => ref.split('/').every(part => part && part !== '.' && part !== '..' && !part.endsWith('.lock')) && !ref.includes('..')).default('main'),
  directory: z.string().trim().min(1).max(220).default('.'),
  targetIds: z.array(uuid).min(1).max(20),
  mode: z.enum(['PRODUCTION', 'PREVIEW']).default('PRODUCTION'),
  autoSync: z.boolean().default(false),
  token: z.string().trim().min(1).max(512).regex(/^[a-zA-Z0-9_-]+$/).nullable().optional(),
  confirmProduction: z.string().max(100).optional(),
});

type Source = Prisma.GithubSourceGetPayload<object>;
type SourceKey = Pick<Source, 'workspaceId' | 'projectId'>;
type Destination = SourceKey & Pick<Source, 'targetIds' | 'mode'>;
type Database = Prisma.TransactionClient;
type LockedProject = { slug: string; routing: 'STATIC' | 'SPA'; archivedAt: Date | null };
type Authorization = Pick<Identity, 'workspaceId' | 'apiTokenId' | 'sessionId'> & { userId: string };
const sourceScope = (workspaceId: string, projectId: string) => ({ workspaceId_projectId: { workspaceId, projectId } });
const permissionDenied = () => new ApiError(403, 'GITHUB_SOURCE_FORBIDDEN', 'GitHub 同步需要当前工作空间的产物和发布写权限');
const busy = () => new ApiError(409, 'GITHUB_SOURCE_BUSY', 'GitHub 同步正在进行，请稍后再试');
const leaseLost = () => new ApiError(409, 'GITHUB_SOURCE_CHANGED', 'GitHub 源已变更或当前同步已失去执行资格，请重试');

function authorizationFor(actor: Identity): Authorization {
  return { workspaceId: actor.workspaceId, userId: actor.user.id, apiTokenId: actor.apiTokenId, sessionId: actor.sessionId };
}

async function checkAuthorization(db: Database, auth: Authorization, lock = false): Promise<Identity> {
  const { workspaceId, userId, apiTokenId, sessionId } = auth;
  if (lock) {
    await db.$queryRawUnsafe('SELECT wm."userId" FROM workspace_members wm JOIN users u ON u.id = wm."userId" WHERE wm."workspaceId" = $1::uuid AND wm."userId" = $2::uuid FOR SHARE OF wm, u', workspaceId, userId);
    if (apiTokenId) await db.$queryRawUnsafe('SELECT id FROM api_tokens WHERE id = $1::uuid FOR SHARE', apiTokenId);
    if (sessionId) await db.$queryRawUnsafe('SELECT id FROM user_sessions WHERE id = $1::uuid FOR SHARE', sessionId);
  }
  const member = await db.workspaceMember.findUnique({
    where: { workspaceId_userId: { workspaceId, userId } },
    include: { user: { select: { id: true, email: true, name: true, globalAdmin: true, active: true } } },
  });
  if (!member?.user.active) throw permissionDenied();
  let scopes: string[] | undefined;
  if (apiTokenId) {
    const token = await db.apiToken.findFirst({
      where: { id: apiTokenId, workspaceId, userId, revokedAt: null, expiresAt: { gt: new Date() } }, select: { scopes: true },
    });
    if (!token) throw permissionDenied();
    scopes = token.scopes;
  }
  if (sessionId && !await db.userSession.findFirst({
    where: { id: sessionId, userId, revokedAt: null, expiresAt: { gt: new Date() } }, select: { id: true },
  })) throw permissionDenied();
  if (!hasPermission(member.role, 'artifacts:write', scopes) || !hasPermission(member.role, 'deployments:write', scopes)) throw permissionDenied();
  return { user: member.user, workspaceId, role: member.role, apiTokenId, tokenScopes: scopes };
}

async function lockProject(tx: Database, keys: SourceKey): Promise<LockedProject> {
  const [project] = await tx.$queryRawUnsafe<LockedProject[]>(
    'SELECT slug, routing::text AS routing, "archivedAt" FROM projects WHERE id = $1::uuid AND "workspaceId" = $2::uuid AND "deletedAt" IS NULL FOR UPDATE',
    keys.projectId, keys.workspaceId,
  );
  if (!project) throw missing();
  return project;
}

function requireActive(project: LockedProject) {
  if (project.archivedAt) throw new ApiError(409, 'PROJECT_ARCHIVED', '归档项目需恢复后才能同步发布');
}

async function checkTargets(db: Database, source: Destination) {
  const targets = await db.deploymentTarget.findMany({
    where: { id: { in: source.targetIds }, workspaceId: source.workspaceId, projectId: source.projectId, remoteState: 'ACTIVE',
      account: { workspaceId: source.workspaceId, enabled: true, deletedAt: null, credential: { isNot: null } } },
    select: { provider: true },
  });
  if (targets.length !== source.targetIds.length) throw new ApiError(409, 'GITHUB_TARGET_UNAVAILABLE', '请选择当前项目中可用的发布目标');
  if (targets.some(target => !getProvider(target.provider).capabilities[source.mode === 'PRODUCTION' ? 'production' : 'preview'])) {
    throw new ApiError(409, 'GITHUB_TARGET_MODE_UNSUPPORTED', '已有目标不支持所选发布模式');
  }
}

export function sourceView(source: Source | null) {
  if (!source) return null;
  const { id, owner, repository, ref, directory, targetIds, mode, autoSync,
    lastCommitSha, lastVersionId, lastBatchId, lastSyncAt, nextSyncAt } = source;
  const expiredLease = source.lastStatus === 'SYNCING' && (!source.leaseUntil || source.leaseUntil <= new Date());
  return {
    id, owner, repository, ref, directory, targetIds, mode, autoSync, hasToken: source.token !== null,
    lastStatus: expiredLease ? 'FAILED' : source.lastStatus,
    lastErrorCode: expiredLease ? 'GITHUB_SYNC_INTERRUPTED' : source.lastErrorCode,
    lastCommitSha, lastVersionId, lastBatchId, lastSyncAt, nextSyncAt,
  };
}

export async function readGitHubSource(ctx: ApiContext, workspaceId: string, projectId: string) {
  return sourceView(await ctx.db.githubSource.findUnique({ where: sourceScope(workspaceId, projectId) }));
}

async function assertEditable(tx: Database, id: string) {
  await tx.$queryRawUnsafe('SELECT id FROM github_sources WHERE id = $1::uuid FOR UPDATE', id);
  if (await tx.githubSource.count({ where: { id, leaseUntil: { gt: new Date() } } })) throw busy();
}

export async function saveGitHubSource(ctx: ApiContext, request: Request, actor: Identity, projectId: string, input: z.infer<typeof githubSourceInput>) {
  const { workspaceId } = actor;
  const directory = input.directory === '.' ? '.' : normalizeAssetPath(input.directory, true);
  const targetIds = [...new Set(input.targetIds)].sort();
  const keys = { workspaceId, projectId };
  return ctx.db.$transaction(async tx => {
    const project = await lockProject(tx, keys);
    requireActive(project);
    await checkAuthorization(tx, authorizationFor(actor), true);
    if (input.mode === 'PRODUCTION' && input.confirmProduction !== project.slug) {
      throw new ApiError(400, 'GITHUB_PRODUCTION_CONFIRMATION_REQUIRED', '请完整输入项目标识以确认 GitHub 生产发布');
    }
    const current = await tx.githubSource.findUnique({ where: sourceScope(workspaceId, projectId) });
    if (current) await assertEditable(tx, current.id);
    await checkTargets(tx, { ...keys, targetIds, mode: input.mode });
    const { owner, repository, ref, mode, autoSync } = input;
    const id = current?.id ?? randomUUID();
    const replacedRepository = current?.owner !== owner || current?.repository !== repository;
    const token = typeof input.token === 'string' ? ctx.cipher.seal(input.token, githubSourceCredentialContext({ ...keys, id, owner, repository })) :
      input.token === null || replacedRepository ? Prisma.DbNull : undefined;
    const changed = replacedRepository || current?.ref !== ref || current?.directory !== directory || current?.mode !== mode ||
      current?.targetIds.join() !== targetIds.join();
    const config = {
      owner, repository, ref, directory, targetIds, mode, autoSync, token,
      configuredBy: actor.user.id, authorizedTokenId: actor.apiTokenId ?? null,
      nextSyncAt: autoSync ? new Date(Date.now() + pollAfter) : null,
    };
    const source = current ? await tx.githubSource.update({
      where: { id }, data: { ...config, ...(changed ? {
        lastStatus: 'NOT_RUN', lastErrorCode: null, lastCommitSha: null, lastReleaseKey: null,
        lastVersionId: null, lastBatchId: null, lastSyncAt: null, leaseToken: null, leaseUntil: null,
      } : {}) },
    }) : await tx.githubSource.create({ data: { ...keys, id, ...config } });
    await ctx.audit(actor, request, 'github.source-save', id, tx);
    return sourceView(source);
  });
}

export async function deleteGitHubSource(ctx: ApiContext, request: Request, actor: Identity, projectId: string) {
  return ctx.db.$transaction(async tx => {
    const { workspaceId } = actor;
    await lockProject(tx, { workspaceId, projectId });
    await checkAuthorization(tx, authorizationFor(actor), true);
    const current = await tx.githubSource.findUnique({ where: sourceScope(workspaceId, projectId), select: { id: true } });
    if (current) {
      await assertEditable(tx, current.id);
      await tx.githubSource.delete({ where: { id: current.id } });
      await ctx.audit(actor, request, 'github.source-delete', current.id, tx);
    }
    return { success: true };
  });
}

async function guardLease(tx: Database, id: string, leaseToken: string) {
  await tx.$queryRawUnsafe('SELECT id FROM github_sources WHERE id = $1::uuid FOR UPDATE', id);
  if (!await tx.githubSource.count({ where: { id, leaseToken, leaseUntil: { gt: new Date() } } })) {
    throw new ApiError(409, 'GITHUB_SYNC_INTERRUPTED', '当前同步的执行租约已失效，请重试');
  }
}

async function authorizeSync(db: Database, source: Source, manual?: Identity, lock = false) {
  const configured = await checkAuthorization(db, {
    workspaceId: source.workspaceId, userId: source.configuredBy, apiTokenId: source.authorizedTokenId ?? undefined,
  }, lock);
  return manual ? checkAuthorization(db, authorizationFor(manual), lock) : configured;
}

function openToken(ctx: ApiContext, source: Source) {
  if (source.token === null) return undefined;
  try {
    return ctx.cipher.open(savedToken.parse(source.token), githubSourceCredentialContext(source));
  } catch {
    throw new ApiError(409, 'GITHUB_TOKEN_UNAVAILABLE', 'GitHub 凭证无法读取，请重新配置令牌');
  }
}

function checkoutKey(source: Source, sha: string, routing: LockedProject['routing']) {
  return tokenHash(JSON.stringify([source.id, source.owner, source.repository, sha, source.directory, routing]));
}

async function importVersion(ctx: ApiContext, source: Source, actor: Identity, commit: string, route: LockedProject['routing'],
  authGuard: (tx: Database) => Promise<void>, token: string | undefined, key: string, request?: Request) {
  const existing = await ctx.db.projectVersion.findUnique({ where: { githubSourceKey: key } });
  if (existing) {
    if (existing.deletedAt) throw new ApiError(409, 'GITHUB_VERSION_REMOVED', '此提交导入的版本已删除');
    return existing.id;
  }
  const directory = await mkdtemp(join(tmpdir(), '560-github-source-'));
  const artifactId = randomUUID();
  const original = join(directory, 'original.zip');
  const content = join(directory, 'content');
  const prefix = ['workspaces', source.workspaceId, 'artifacts', artifactId].join('/');
  const filename = 'github-' + commit + '.zip';
  const stored: string[] = [];
  let attemptedCommit = false;
  const cleanup = () => Promise.allSettled(stored.map(key => ctx.storage.delete(key)));
  try {
    const archive = await downloadGitHubArchive(source, commit, token, original);
    await mkdir(content);
    const manifest = await prepareGitHubArchive(createReadStream(original), content, source.directory);
    const put = async (key: string, data: Readable, size: number) => {
      stored.push(key);
      await ctx.storage.put(key, data, size);
    };
    await put(prefix + '/original', createReadStream(original), archive.size);
    for (const file of manifest.files) {
      await put(prefix + '/content/' + file.path, createReadStream(join(content, file.path)), file.size);
    }
    const encoded = Buffer.from(JSON.stringify(manifest));
    await put(prefix + '/manifest.json', Readable.from([encoded]), encoded.length);
    const versionId = await ctx.db.$transaction(async tx => {
      const project = await lockProject(tx, source);
      requireActive(project);
      if (project.routing !== route) throw new ApiError(409, 'GITHUB_ROUTING_CHANGED', '项目路由已变更，请重新同步');
      await authGuard(tx);
      const winner = await tx.projectVersion.findUnique({ where: { githubSourceKey: key } });
      if (winner) {
        if (winner.deletedAt) throw new ApiError(409, 'GITHUB_VERSION_REMOVED', '此提交导入的版本已删除');
        return winner.id;
      }
      const upload = await tx.upload.create({
        data: { workspaceId: source.workspaceId, userId: actor.user.id, filename, size: archive.size,
          stagedKey: prefix + '/github-origin', writtenAt: new Date(), expiresAt: new Date() },
      });
      const artifact = await tx.artifact.create({
        data: { id: artifactId, uploadId: upload.id, workspaceId: source.workspaceId, filename,
          originalKey: prefix + '/original', contentKey: prefix + '/content', sha256: archive.sha256,
          fileCount: manifest.files.length, totalBytes: manifest.totalBytes, manifest },
      });
      const max = await tx.projectVersion.aggregate({ where: { projectId: source.projectId }, _max: { number: true } });
      const version = await tx.projectVersion.create({
        data: { workspaceId: source.workspaceId, projectId: source.projectId, artifactId: artifact.id, uploaderId: actor.user.id,
          number: (max._max.number ?? 0) + 1, routing: route, githubSourceKey: key,
          message: 'GitHub ' + source.owner + '/' + source.repository + '@' + commit + ' · ' + source.directory },
      });
      await ctx.audit(actor, request, 'github.artifact-import', artifact.id, tx);
      await ctx.audit(actor, request, 'github.version-create', version.id, tx);
      attemptedCommit = true;
      return version.id;
    });
    if (!attemptedCommit) await cleanup();
    return versionId;
  } catch (error) {
    if (attemptedCommit) {
      const outcome = await ctx.db.projectVersion.findUnique({ where: { githubSourceKey: key } }).catch(() => undefined);
      if (outcome?.artifactId === artifactId) return outcome.id;
      if (outcome !== undefined) await cleanup();
    } else await cleanup();
    throw error;
  } finally {
    await rm(directory, { recursive: true, force: true }).catch(() => undefined);
  }
}

const released = (now: Date) => ({ OR: [{ leaseUntil: null }, { leaseUntil: { lte: now } }] });

async function runSync(ctx: ApiContext, sourceId: string, keys: SourceKey, manual?: Identity, request?: Request) {
  const now = new Date();
  const leaseToken = randomUUID();
  const [source] = await ctx.db.githubSource.updateManyAndReturn({
    where: { id: sourceId, ...keys, ...released(now), ...(manual ? {} : { autoSync: true, nextSyncAt: { lte: now } }) },
    data: { leaseToken, leaseUntil: new Date(now.getTime() + leaseDuration), lastStatus: 'SYNCING', lastErrorCode: null },
  });
  if (!source) {
    if (manual) throw busy();
    return null;
  }
  const renew = setInterval(() => {
    void ctx.db.githubSource.updateMany({
      where: { id: source.id, leaseToken, leaseUntil: { gt: new Date() } },
      data: { leaseUntil: new Date(Date.now() + leaseDuration) },
    }).catch(() => undefined);
  }, leaseDuration / 3);
  renew.unref();
  const finish = async (status: Prisma.GithubSourceUpdateManyMutationInput, actor?: Identity) =>
    ctx.db.$transaction(async tx => {
      const [saved] = await tx.githubSource.updateManyAndReturn({
        where: { id: source.id, leaseToken },
        data: { ...status, lastSyncAt: new Date(), nextSyncAt: source.autoSync ? new Date(Date.now() + pollAfter) : null, leaseToken: null, leaseUntil: null },
      });
      if (saved && actor) await ctx.audit(actor, request, 'github.sync-' + saved.lastStatus.toLowerCase(), saved.lastBatchId ?? saved.id, tx);
      return saved ?? null;
    });
  let actor: Identity | undefined;
  try {
    actor = await authorizeSync(ctx.db, source, manual);
    const project = await ctx.db.project.findFirst({
      where: { id: source.projectId, workspaceId: source.workspaceId, deletedAt: null },
      select: { slug: true, routing: true, archivedAt: true },
    });
    if (!project) throw missing();
    requireActive(project);
    await checkTargets(ctx.db, source);
    const token = openToken(ctx, source);
    const sha = await resolveGitHubCommit(source, token);
    const key = checkoutKey(source, sha, project.routing);
    const releaseKey = 'github:' + tokenHash(JSON.stringify([key, source.mode, source.targetIds]));
    const guard = async (tx: Database) => {
      await guardLease(tx, source.id, leaseToken);
      await authorizeSync(tx, source, manual, true);
      await checkTargets(tx, source);
    };
    const existing = await ctx.db.deploymentBatch.findUnique({
      where: { workspaceId_projectId_idempotencyKey: { ...keys, idempotencyKey: releaseKey } },
      select: { id: true, versionId: true },
    });
    if (existing) {
      return sourceView(await finish({ lastStatus: 'UNCHANGED', lastCommitSha: sha, lastReleaseKey: releaseKey,
        lastVersionId: existing.versionId, lastBatchId: existing.id }, manual ? actor : undefined));
    }
    const versionId = await importVersion(ctx, source, actor, sha, project.routing, guard, token, key, request);
    const batch = await enqueueDeployment(ctx, request, actor, keys.projectId, { versionId, targetIds: source.targetIds, mode: source.mode },
      releaseKey, undefined, guard);
    return sourceView(await finish({ lastStatus: 'QUEUED', lastCommitSha: sha, lastReleaseKey: releaseKey,
      lastVersionId: versionId, lastBatchId: batch.id }, actor));
  } catch (error) {
    const code = error instanceof ApiError ? error.code : error instanceof InvalidArtifact ? 'INVALID_ARTIFACT' : 'GITHUB_SYNC_FAILED';
    await finish({ lastStatus: 'FAILED', lastErrorCode: code }, actor).catch(() => undefined);
    if (manual) throw error;
    return null;
  } finally {
    clearInterval(renew);
  }
}

export async function syncGitHubSource(ctx: ApiContext, request: Request, actor: Identity, projectId: string) {
  const { workspaceId } = actor;
  const source = await ctx.db.githubSource.findUnique({ where: sourceScope(workspaceId, projectId), select: { id: true } });
  if (!source) throw missing();
  await ctx.throttle('github-sync:' + workspaceId, 30, 300);
  const result = await runSync(ctx, source.id, { workspaceId, projectId }, actor, request);
  if (!result) throw leaseLost();
  return result;
}

export function startGitHubPolling(ctx: ApiContext) {
  let active: Promise<void> | undefined;
  const tick = () => {
    if (active) return;
    active = (async () => {
      const now = new Date();
      const due = await ctx.db.githubSource.findMany({
        where: { autoSync: true, nextSyncAt: { lte: now }, ...released(now), project: { archivedAt: null, deletedAt: null } },
        select: { id: true, projectId: true, workspaceId: true },
        orderBy: { nextSyncAt: 'asc' }, take: 10,
      });
      await Promise.allSettled(due.map(({ id, ...keys }) => runSync(ctx, id, keys)));
    })().catch(() => { console.error('GitHub source polling could not read the queue.'); })
      .finally(() => { active = undefined; });
  };
  const timer = setInterval(tick, 15000);
  timer.unref();
  return async () => { clearInterval(timer); await active; };
}
