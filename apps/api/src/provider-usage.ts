import { Prisma, type ProviderAccount } from '@560/database';
import type { ApiContext } from './context.ts';
import { quotaReadings, storedQuotaMetrics, type QuotaSnapshot } from './provider-quota.ts';

export const usageMaxAgeMs = 15 * 60 * 1000;

export const usageAccountSelect = {
  id: true, name: true, provider: true, enabled: true, connection: true, sourceAccountId: true,
} as const;

type Account = Pick<ProviderAccount, keyof typeof usageAccountSelect>;
export function usageSummary(account: Account, published: number, snapshots: QuotaSnapshot[]) {
  const count = snapshots.find(row => row.metric === 'project-usage' && row.source === 'PROVIDER_API');
  const admin = snapshots.find(row => row.metric === 'project-usage' && row.source === 'ADMIN_CONFIG');
  const detected = snapshots.filter(row => row.metric === 'project-limit')
    .sort((a, b) => b.observedAt.getTime() - a.observedAt.getTime() || b.id.localeCompare(a.id))[0];
  const ceiling = detected?.source === 'PROVIDER_API' ? detected
    : admin?.limit != null ? admin : detected?.source === 'PLAN_REFERENCE' ? detected : undefined;
  const { id, name, provider, enabled, connection, sourceAccountId } = account;
  const remoteUsed = sourceAccountId ? null : count?.used ?? null;
  const limit = sourceAccountId ? null : ceiling?.limit ?? null;
  const limitSource = sourceAccountId ? null : ceiling?.source ?? null;
  return {
    id, name, provider, enabled, connection, scope: sourceAccountId ? 'WORKSPACE' as const : 'ACCOUNT' as const, published,
    remoteUsed, limit, limitSource, isUnlimited: limitSource != null && limit == null,
    remaining: remoteUsed != null && limit != null ? Math.max(0, limit - remoteUsed) : null,
    remainingBasis: remoteUsed == null || limit == null ? null :
      limitSource === 'PROVIDER_API' ? 'PROVIDER_API' : 'PROVIDER_COUNT_WITH_REPORTED_CAP',
    observedAt: sourceAccountId ? null : count?.observedAt ?? null,
    metrics: quotaReadings(snapshots),
  };
}

export async function latestQuotaSnapshots(ctx: ApiContext, workspaceId: string, accountIds: string[]) {
  if (!accountIds.length) return [];
  const ids = Prisma.join(accountIds.map(id => Prisma.sql`CAST(${id} AS uuid)`));
  return ctx.db.$queryRaw<QuotaSnapshot[]>(Prisma.sql`
    SELECT DISTINCT ON (s."accountId", s.metric, s.source) s.id, s."accountId", s.metric, s.source, s.used, s."limit", s."observedAt"
    FROM provider_quota_snapshots s JOIN provider_accounts a ON a.id = s."accountId"
    WHERE a."workspaceId" = CAST(${workspaceId} AS uuid) AND a.id IN (${ids}) AND a."deletedAt" IS NULL
      AND s.metric IN (${Prisma.join(storedQuotaMetrics)})
      AND (a."sourceAccountId" IS NULL OR s.source IN ('ADMIN_CONFIG', 'PLATFORM_COUNT'))
    ORDER BY s."accountId", s.metric, s.source, s."observedAt" DESC, s.id DESC`);
}

export async function accountsUsage(ctx: ApiContext, workspaceId: string, accounts: Account[]) {
  if (!accounts.length) return [];
  const ids = Prisma.join(accounts.map(account => Prisma.sql`CAST(${account.id} AS uuid)`));
  const [published, snapshots] = await Promise.all([
    ctx.db.$queryRaw<{ accountId: string; count: number }[]>(Prisma.sql`
      SELECT t."accountId", COUNT(DISTINCT t."projectId")::integer AS count
      FROM deployment_targets t JOIN projects p ON p.id = t."projectId" AND p."workspaceId" = t."workspaceId"
      WHERE t."workspaceId" = CAST(${workspaceId} AS uuid) AND t."accountId" IN (${ids})
        AND t."currentDeploymentId" IS NOT NULL AND t."remoteState" = 'ACTIVE' AND p."deletedAt" IS NULL
      GROUP BY t."accountId"`),
    latestQuotaSnapshots(ctx, workspaceId, accounts.map(account => account.id)),
  ]);
  return accounts.map(account => usageSummary(account, published.find(row => row.accountId === account.id)?.count ?? 0,
    snapshots.filter(row => row.accountId === account.id)));
}
