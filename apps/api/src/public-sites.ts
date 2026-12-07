import { randomInt } from 'node:crypto';
import { Prisma, type PrismaClient } from '@560/database';
import { z } from 'zod';
import { isRootPublicSegment, maximumShortCodeLength, minimumShortCodeLength } from '../../../packages/validation/src/public-site-path.ts';
import type { ApiContext } from './context.ts';
import { ApiError, hostname, missing } from './common.ts';
import { consoleSitePrefix } from './public-sites-routing.ts';

export const publishingDomainKey = 'publishing.domain';
export const publishingPathRuleKey = 'publishing.path-rule';
export const publishedPathState = { active: 'ACTIVE', redirect: 'REDIRECT', retired: 'RETIRED' } as const;
const alphabets = {
  alphanumeric: '0123456789abcdefghijklmnopqrstuvwxyz', letters: 'abcdefghijklmnopqrstuvwxyz', digits: '0123456789',
};
export const publicPathRule = z.object({
  length: z.number().int().min(minimumShortCodeLength).max(maximumShortCodeLength),
  alphabet: z.enum(['alphanumeric', 'letters', 'digits']),
});
type PublicPathRule = z.infer<typeof publicPathRule>;
const defaultRule: PublicPathRule = { length: 5, alphabet: 'alphanumeric' };

export async function publishingDomain(db: Pick<PrismaClient, 'systemSetting'>) {
  const configuration = await db.systemSetting.findUnique({ where: { key: publishingDomainKey }, select: { value: true } });
  return hostname.safeParse(configuration?.value).data ?? null;
}

export async function publishingPathRule(db: Pick<PrismaClient, 'systemSetting'>) {
  const setting = await db.systemSetting.findUnique({ where: { key: publishingPathRuleKey }, select: { value: true } });
  return publicPathRule.safeParse(setting?.value).data ?? defaultRule;
}

export function lockPublicPathRule(tx: Prisma.TransactionClient, exclusive = false) {
  // Acquire the rule lock before project locks so a bulk change and a new publication cannot interleave.
  return exclusive ? tx.$executeRaw`SELECT pg_advisory_xact_lock(56002)` : tx.$executeRaw`SELECT pg_advisory_xact_lock_shared(56002)`;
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
  return assignPublicPath(tx, projectId, current, redirectOld, requested === undefined ? await publishingPathRule(tx) : { slug: requested });
}

async function assignPublicPath(tx: Prisma.TransactionClient, projectId: string, current: string | null,
  redirectOld: boolean, assignment: PublicPathRule | { slug: string }) {
  const requested = 'slug' in assignment;
  for (let attempt = 0; attempt < 32; attempt++) {
    const slug = requested ? assignment.slug : randomPublicPath(assignment);
    if (!requested && !isRootPublicSegment(slug)) continue;
    const insertion = await tx.projectPublicPath.createMany({
      data: { slug, projectId, state: publishedPathState.retired }, skipDuplicates: true,
    });
    if (!insertion.count) {
      if (!requested) continue; // Old and retired paths stay reserved, including a project's own aliases.
      const owner = await tx.projectPublicPath.findUnique({ where: { slug }, select: { projectId: true } });
      if (owner?.projectId !== projectId) throw new ApiError(409, 'PUBLIC_PATH_IN_USE', '此发布路径已被占用');
    }
    if (current) await tx.projectPublicPath.update({
      where: { slug: current }, data: { state: redirectOld ? publishedPathState.redirect : publishedPathState.retired },
    });
    await tx.projectPublicPath.update({ where: { slug }, data: { state: publishedPathState.active } });
    return slug;
  }
  throw new ApiError(503, 'PUBLIC_PATH_UNAVAILABLE', '暂时无法分配发布路径，请重试');
}

function randomPublicPath(rule: PublicPathRule) {
  const alphabet = alphabets[rule.alphabet];
  return Array.from({ length: rule.length }, () => alphabet[randomInt(alphabet.length)]).join('');
}

export async function migratePublicPaths(tx: Prisma.TransactionClient, rule: PublicPathRule) {
  const projects = await tx.project.findMany({
    where: { deletedAt: null, publicPaths: { some: { state: publishedPathState.active } } },
    orderBy: { id: 'asc' },
    select: { id: true, workspaceId: true, publicPaths: { where: { state: publishedPathState.active }, select: { slug: true } } },
  });
  const pattern = new RegExp(`^[${alphabets[rule.alphabet]}]{${rule.length}}$`);
  let updated = 0;
  for (const project of projects) {
    const slug = project.publicPaths[0].slug;
    if (pattern.test(slug) && isRootPublicSegment(slug)) continue;
    await lockPublicSiteProject(tx, project.workspaceId, project.id);
    await assignPublicPath(tx, project.id, slug, true, rule);
    updated++;
  }
  return updated;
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

export function consolePublicMount(path: string) {
  return isRootPublicSegment(path) ? '/' : consoleSitePrefix;
}

export function publicAddressBase(ctx: ApiContext, domain: string | null, path?: string | null) {
  return domain ? 'https://' + domain + '/' : new URL(path ? consolePublicMount(path) : '/', ctx.publicOrigin).href;
}

export async function projectPublicLink(ctx: ApiContext, projectId: string, workspaceId: string) {
  const [domain, path] = await Promise.all([publishingDomain(ctx.db), activePublicPath(ctx.db, projectId)]);
  const baseUrl = publicAddressBase(ctx, domain, path);
  const release = path ? await latestPublicRelease(ctx.db, projectId, workspaceId) : null;
  return { baseUrl, path, url: path ? baseUrl + path + '/' : null, version: release?.version.number ?? null, sandbox: !domain };
}
