import 'reflect-metadata';
import { expect, test, vi } from 'vitest';
import type { ApiContext, Identity } from './context.ts';
import { enqueueDeployment } from './deployments.controller.ts';
import { adminUsageMetric, projectCapacity, quotaReadings, quotaRequest, recommendAccounts, type QuotaSnapshot } from './provider-quota.ts';

const older = new Date('2026-11-29T10:00:00Z');
const later = new Date('2026-12-01T10:00:00Z');
function reading(metric: string, source: string, used: number | null, limit: number | null, observedAt = older): QuotaSnapshot {
  return { id: metric + ':' + source, accountId: 'account', metric, source, used, limit, observedAt };
}

test('quota balances only combine records from the same source and retain separate observation times', () => {
  const result = quotaReadings([
    reading('monthly-transfer-mib', 'ADMIN_CONFIG', null, 100, later),
    reading(adminUsageMetric('monthly-transfer-mib'), 'ADMIN_CONFIG', 35, null),
    reading('monthly-transfer-mib', 'PROVIDER_API', 20, null),
    reading('project-usage', 'PROVIDER_API', 10, null),
    reading('project-limit', 'PLAN_REFERENCE', null, 30),
  ]);
  expect(result).toContainEqual(expect.objectContaining({
    metric: 'monthly-transfer-mib', source: 'ADMIN_CONFIG', used: 35, limit: 100, remaining: 65,
    observedAt: older, limitObservedAt: later,
  }));
  expect(result).toContainEqual(expect.objectContaining({
    metric: 'monthly-transfer-mib', source: 'PROVIDER_API', used: 20, limit: null, remaining: null,
  }));
  expect(result.filter(row => row.metric === 'project-usage').every(row => row.remaining === null)).toBe(true);
  expect(result).toContainEqual(expect.objectContaining({ metric: 'daily-requests', source: 'UNKNOWN', used: null, remaining: null }));
});

test('quota accepts genuine zero usage and rejects dates without usage, unstated currency and nonbinary commercial permission', () => {
  expect(quotaRequest.safeParse({ metric: 'daily-requests', used: 0, observedAt: older.toISOString() }).success).toBe(true);
  expect(quotaRequest.safeParse({ metric: 'monthly-transfer-mib', limit: 45, observedAt: older.toISOString() }).success).toBe(false);
  expect(quotaRequest.safeParse({ metric: 'monthly-cost-cny-cents', limit: 100, used: 10 }).success).toBe(false);
  expect(quotaRequest.safeParse({ metric: 'commercial-use', limit: 2 }).success).toBe(false);
  expect(quotaRequest.safeParse({ metric: 'project-usage', limit: 12 }).success).toBe(true);
});

test('new-project capacity uses matched observations, applies operator cap to verified counts, and ignores plan references', () => {
  const forCapacity = (...rows: QuotaSnapshot[]) => projectCapacity(quotaReadings(rows));
  const providerCount = reading('project-usage', 'PROVIDER_API', 9, null);
  expect(forCapacity(providerCount, reading('project-limit', 'PROVIDER_API', null, 10)).enforceableRemaining).toBe(1);
  expect(forCapacity(providerCount, reading('project-limit', 'PROVIDER_API', null, 10, later)).enforceableRemaining).toBeNull();
  expect(forCapacity(providerCount, reading('project-limit', 'PLAN_REFERENCE', null, 10)).enforceableRemaining).toBeNull();
  expect(forCapacity(providerCount, reading('project-usage', 'ADMIN_CONFIG', null, 9))).toMatchObject({
    remaining: null, enforceableRemaining: 0, enforceableSource: 'ADMIN_CAP_AND_PROVIDER_COUNT',
  });
  expect(forCapacity(reading('project-usage', 'ADMIN_CONFIG', null, 2),
    reading(adminUsageMetric('project-usage'), 'ADMIN_CONFIG', 2, null))).toMatchObject({
    remaining: 0, enforceableRemaining: 0, enforceableSource: 'ADMIN_CONFIG',
  });
});

test('a full administrator-observed project quota prevents creating a deployment batch', async () => {
  const create = vi.fn();
  const accountId = 'account';
  const tx = {
    $executeRaw: vi.fn().mockResolvedValue(0),
    $queryRaw: vi.fn().mockResolvedValueOnce([{ id: 'project', archivedAt: null }]).mockResolvedValueOnce([]),
    deploymentBatch: { findUnique: vi.fn().mockResolvedValue(null), create },
    projectVersion: { findFirst: vi.fn().mockResolvedValue({ artifact: { fileCount: 1, totalBytes: 20, manifest: { files: [{ size: 20 }] } } }) },
    deploymentTarget: { findMany: vi.fn().mockResolvedValue([{ accountId, remoteProjectId: null }]) },
    providerQuotaSnapshot: { findMany: vi.fn()
      .mockResolvedValueOnce([
        reading('project-usage', 'ADMIN_CONFIG', null, 2),
        reading(adminUsageMetric('project-usage'), 'ADMIN_CONFIG', 2, null),
      ])
      .mockResolvedValueOnce([]) },
  };
  const ctx = {
    throttle: vi.fn(), db: { $transaction: (run: (value: typeof tx) => Promise<unknown>) => run(tx) },
  } as unknown as ApiContext;
  const actor: Identity = {
    workspaceId: 'workspace', role: 'ADMIN',
    user: { id: 'user', email: 'user@example.test', name: 'Quota admin', globalAdmin: false, active: true },
  };
  await expect(enqueueDeployment(ctx, undefined, actor, 'project', { mode: 'PRODUCTION', versionId: 'version', targetIds: ['target'] }))
    .rejects.toMatchObject({ code: 'QUOTA_EXCEEDED' });
  expect(create).not.toHaveBeenCalled();
});

const account = { id: 'account', name: '静态托管', provider: 'vercel', zone: null, area: 'overseas', region: 'global' };
const platform = { id: 'vercel', available: true, capabilities: { production: true, preview: true } };
const checks = { size: 25, fileCount: 2, maxFileSize: 20 };

test('recommendation rejects known artifact caps, explicit policy unknowns and unavailable providers', () => {
  const evidence = new Map([['account', quotaReadings([
    reading('artifact-bytes', 'ADMIN_CONFIG', null, 24),
    reading('commercial-use', 'ADMIN_CONFIG', null, 1),
  ])]]);
  const result = recommendAccounts([account], evidence, new Map(), [platform], { ...checks, commercial: true, maxMonthlyCostCnyCents: 100 });
  expect(result.items).toEqual([]);
  expect(result.excluded[0].checks).toEqual(expect.arrayContaining([
    expect.objectContaining({ check: 'artifact-bytes', status: 'FAIL' }),
    expect.objectContaining({ check: 'commercial-use', status: 'PASS' }),
    expect.objectContaining({ check: 'monthly-cost-cny-cents', status: 'UNKNOWN' }),
  ]));
});

test('recommendation prefers confirmed free candidates and returns local terminal history counts', () => {
  const free = { ...account, id: 'free', name: '免费上限已登记' };
  const evidence = new Map([[free.id, quotaReadings([reading('monthly-cost-cny-cents', 'ADMIN_CONFIG', null, 0)])]]);
  const history = new Map([[free.id, { succeeded: 6, failed: 2 }], [account.id, { succeeded: 8, failed: 0 }]]);
  const result = recommendAccounts([account, free], evidence, history, [platform], checks);
  expect(result.items.map(item => item.id)).toEqual([free.id, account.id]);
  expect(result.items[0].recommendation).toMatchObject({
    history: { succeeded: 6, failed: 2, observed: 8, successRate: 0.75 },
    policy: { estimatedMonthlyCostCnyCents: 0, monthlyCostSource: 'ADMIN_CONFIG' },
  });
  expect(result.items[1].recommendation.policy.estimatedMonthlyCostCnyCents).toBeNull();
});
