import { Prisma, type ProviderAccount } from '@560/database';
import type { ApiContext } from './context.ts';

export const usageMaxAgeMs = 15 * 60 * 1000;

export const usageAccountSelect = {
  id: true, name: true, provider: true, enabled: true, connection: true, sourceAccountId: true,
} as const;

type Account = Pick<ProviderAccount, keyof typeof usageAccountSelect>;
type Snapshot = { accountId: string; source: string; metric: string; used: number | null; limit: number | null; observedAt: Date };

export function usageSummary(account: Account, published: number, snapshots: Snapshot[]) {
  const count = snapshots.find(row => row.metric === 'project-usage' && row.source === 'PROVIDER_API');
  const admin = snapshots.find(row => row.metric === 'project-usage' && row.source === 'ADMIN_CONFIG');
  const detected = snapshots.find(row => row.metric === 'project-limit');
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
    observedAt: sourceAccountId ? null : count?.observedAt ?? null,
  };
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
    ctx.db.$queryRaw<Snapshot[]>(Prisma.sql`
      SELECT wanted."accountId", wanted.metric, wanted.source, wanted.used, wanted."limit", wanted."observedAt"
      FROM provider_accounts a
      CROSS JOIN (VALUES ('project-usage', 'PROVIDER_API'), ('project-usage', 'ADMIN_CONFIG'), ('project-limit', NULL)) kind(metric, source)
      CROSS JOIN LATERAL (
        SELECT "accountId", metric, source, used, "limit", "observedAt" FROM provider_quota_snapshots
        WHERE "accountId" = a.id AND metric = kind.metric AND (kind.source IS NULL OR source = kind.source)
        ORDER BY "observedAt" DESC, id DESC LIMIT 1
      ) wanted
      WHERE a."workspaceId" = CAST(${workspaceId} AS uuid) AND a.id IN (${ids}) AND a."sourceAccountId" IS NULL`),
  ]);
  return accounts.map(account => usageSummary(account, published.find(row => row.accountId === account.id)?.count ?? 0,
    snapshots.filter(row => row.accountId === account.id)));
}
