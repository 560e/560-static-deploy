import { randomBytes } from 'node:crypto';
import { Prisma, type PrismaClient } from '@560/database';
import type { ApiContext } from './context.ts';
import { ApiError, hostname, missing } from './common.ts';

export const publishingDomainKey = 'publishing.domain';
export const publishedPathState = { active: 'ACTIVE', redirect: 'REDIRECT', retired: 'RETIRED' } as const;

export async function publishingDomain(db: Pick<PrismaClient, 'systemSetting'>) {
  const configuration = await db.systemSetting.findUnique({ where: { key: publishingDomainKey }, select: { value: true } });
  return hostname.safeParse(configuration?.value).data ?? null;
}

export async function lockPublicSiteProject(tx: Prisma.TransactionClient, workspaceId: string, projectId: string) {
  const rows = await tx.$queryRaw<{ id: string }[]>(Prisma.sql`
    SELECT id FROM projects WHERE id = CAST(${projectId} AS uuid)
    AND "workspaceId" = CAST(${workspaceId} AS uuid) AND "deletedAt" IS NULL FOR UPDATE`);
  if (!rows.length) throw missing();
}

export async function activePublicPath(db: Pick<PrismaClient, 'projectPublicPath'>, projectId: string) {
  const path = await db.projectPublicPath.findFirst({
    where: { projectId, state: publishedPathState.active }, select: { slug: true },
  });
  return path?.slug ?? null;
}

export async function reservePublicPath(tx: Prisma.TransactionClient, projectId: string, requested?: string, redirectOld = true) {
  const current = await activePublicPath(tx, projectId);
  if (current && (!requested || requested === current)) return current;

  for (let attempt = 0; attempt < 8; attempt++) {
    const random = randomBytes(6).toString('hex');
    const slug = requested ?? (random.slice(0, 6) + '-' + random.slice(6));
    const insertion = await tx.projectPublicPath.createMany({
      data: { slug, projectId, state: publishedPathState.retired }, skipDuplicates: true,
    });
    if (!insertion.count) {
      const owner = await tx.projectPublicPath.findUnique({ where: { slug }, select: { projectId: true } });
      if (owner?.projectId !== projectId) {
        if (requested) throw new ApiError(409, 'PUBLIC_PATH_IN_USE', '此发布路径已被占用');
        continue;
      }
    }
    if (current) await tx.projectPublicPath.update({
      where: { slug: current }, data: { state: redirectOld ? publishedPathState.redirect : publishedPathState.retired },
    });
    await tx.projectPublicPath.update({ where: { slug }, data: { state: publishedPathState.active } });
    return slug;
  }
  throw new ApiError(503, 'PUBLIC_PATH_UNAVAILABLE', '暂时无法分配发布路径，请重试');
}

export const verifiedPublicBatch = {
  mode: 'PRODUCTION',
  version: { deletedAt: null, project: { deletedAt: null } },
  deployments: { some: { mode: 'PRODUCTION', status: 'SUCCESS', verifiedAt: { not: null } } },
} as const satisfies Prisma.DeploymentBatchWhereInput;

export async function latestPublicRelease(db: Pick<PrismaClient, 'deploymentBatch'>, projectId: string, workspaceId: string) {
  // Batch submission order determines which verified version is current, including rollbacks.
  return db.deploymentBatch.findFirst({
    where: { projectId, workspaceId, ...verifiedPublicBatch },
    orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
    select: { version: { select: { number: true, routing: true, artifact: { select: { contentKey: true, manifest: true } } } } },
  });
}

export function publicAddressBase(ctx: ApiContext, domain: string | null) {
  return domain ? 'https://' + domain + '/' : new URL('/p/', ctx.publicOrigin).href;
}

export async function projectPublicLink(ctx: ApiContext, projectId: string, workspaceId: string) {
  const [domain, path] = await Promise.all([publishingDomain(ctx.db), activePublicPath(ctx.db, projectId)]);
  const baseUrl = publicAddressBase(ctx, domain);
  const release = path ? await latestPublicRelease(ctx.db, projectId, workspaceId) : null;
  return { baseUrl, path, url: path ? baseUrl + path + '/' : null, version: release?.version.number ?? null, sandbox: !domain };
}
