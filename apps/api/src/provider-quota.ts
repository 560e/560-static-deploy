import { z } from 'zod';

export const consumptionMetrics = ['project-usage', 'monthly-transfer-mib', 'build-count', 'daily-requests', 'storage-mib', 'api-calls'] as const;
const artifactMetrics = ['max-files', 'max-file-bytes', 'artifact-bytes'] as const;
const policyMetrics = ['commercial-use', 'monthly-cost-cny-cents'] as const;
export const quotaMetrics = [...artifactMetrics, ...consumptionMetrics, ...policyMetrics] as const;
export const adminUsageMetric = (metric: string) => 'admin-observed:' + metric;
export const storedQuotaMetrics = [...quotaMetrics, ...consumptionMetrics.map(adminUsageMetric), 'project-limit'];
export type QuotaSnapshot = {
  id: string; accountId: string; metric: string; source: string;
  used: number | null; limit: number | null; observedAt: Date;
};
const count = z.number().int().nonnegative().max(2147483647);
export const quotaRequest = z.strictObject({
  metric: z.enum(quotaMetrics), limit: count.nullable().optional(), used: count.nullable().optional(),
  observedAt: z.iso.datetime({ offset: true }).optional(),
}).superRefine((input, ctx) => {
  if (input.limit === undefined && input.used === undefined) ctx.addIssue({ code: 'custom', path: ['limit'] });
  if (input.used !== undefined && !consumptionMetrics.some(metric => metric === input.metric)) {
    ctx.addIssue({ code: 'custom', path: ['used'] });
  }
  if (input.observedAt && (input.used == null || new Date(input.observedAt).getTime() > Date.now())) {
    ctx.addIssue({ code: 'custom', path: ['observedAt'] });
  }
  if (input.metric === 'commercial-use' && input.limit != null && input.limit > 1) {
    ctx.addIssue({ code: 'custom', path: ['limit'] });
  }
});

export type QuotaReading = {
  id: string; metric: string; source: string; used: number | null; limit: number | null; remaining: number | null;
  observedAt: Date | null; limitObservedAt: Date | null; isUnlimited: boolean;
};

export function quotaReadings(snapshots: readonly QuotaSnapshot[]): QuotaReading[] {
  const latest = new Map<string, QuotaSnapshot>();
  for (const row of snapshots) {
    const key = row.metric + ':' + row.source;
    const prior = latest.get(key);
    if (!prior || row.observedAt > prior.observedAt || (row.observedAt.getTime() === prior.observedAt.getTime() && row.id > prior.id)) {
      latest.set(key, row);
    }
  }
  const sources = [...new Set(snapshots.map(row => row.source))].sort();
  const result: QuotaReading[] = [];
  for (const metric of quotaMetrics) {
    const start = result.length;
    for (const source of sources) {
      const regular = latest.get(metric + ':' + source);
      const usage = source === 'ADMIN_CONFIG' ? latest.get(adminUsageMetric(metric) + ':' + source) : undefined;
      const projectLimit = metric === 'project-usage' ? latest.get('project-limit:' + source) : undefined;
      const ceiling = projectLimit ?? (regular?.limit != null || source === 'ADMIN_CONFIG' ? regular : undefined);
      const actual = usage ?? (regular?.used != null ? regular : undefined);
      if (!regular && !usage && !projectLimit) continue;
      const used = actual?.used ?? null;
      const limit = ceiling?.limit ?? null;
      const sameObservation = !projectLimit || (actual?.observedAt.getTime() === projectLimit.observedAt.getTime());
      result.push({
        id: usage?.id ?? regular?.id ?? projectLimit!.id, metric, source, used, limit,
        remaining: used != null && limit != null && sameObservation ? Math.max(0, limit - used) : null,
        observedAt: actual?.observedAt ?? null, limitObservedAt: ceiling?.observedAt ?? null,
        isUnlimited: projectLimit != null && limit === null && ['PROVIDER_API', 'PLAN_REFERENCE'].includes(source),
      });
    }
    if (result.length === start) result.push({
      id: 'unknown:' + metric, metric, source: 'UNKNOWN', used: null, limit: null, remaining: null,
      observedAt: null, limitObservedAt: null, isUnlimited: false,
    });
  }
  return result;
}

export function projectCapacity(readings: readonly QuotaReading[]) {
  const provider = readings.find(row => row.metric === 'project-usage' && row.source === 'PROVIDER_API');
  const admin = readings.find(row => row.metric === 'project-usage' && row.source === 'ADMIN_CONFIG');
  const providerRemaining = provider?.remaining ?? null;
  const adminRemaining = admin?.remaining ?? null;
  const adminGoverns = adminRemaining != null && (providerRemaining == null || adminRemaining < providerRemaining);
  const remaining = adminGoverns ? adminRemaining : providerRemaining;
  const sameSource = remaining == null ? null : adminGoverns ? 'ADMIN_CONFIG' : 'PROVIDER_API';
  const configuredCap = provider?.used != null && admin?.limit != null ? Math.max(0, admin.limit - provider.used) : null;
  const configuredCapGoverns = configuredCap != null && (remaining == null || configuredCap < remaining);
  return {
    remaining,
    enforceableRemaining: configuredCapGoverns ? configuredCap : remaining,
    enforceableSource: configuredCapGoverns ? 'ADMIN_CAP_AND_PROVIDER_COUNT' : sameSource,
  };
}

export const providerRecommendationInput = z.object({
  size: z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER),
  fileCount: z.number().int().positive().max(Number.MAX_SAFE_INTEGER),
  maxFileSize: z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER).optional(),
  region: z.string().trim().max(30).optional(),
  requireRegion: z.boolean().optional(),
  providers: z.array(z.string().regex(/^[a-z0-9-]{1,40}$/)).min(1).max(12).optional(),
  mode: z.enum(['PRODUCTION', 'PREVIEW']).optional(),
  commercial: z.boolean().optional(),
  maxMonthlyCostCnyCents: count.optional(),
}).refine(input => !input.requireRegion || Boolean(input.region), { path: ['region'] });
type RecommendationRequest = z.infer<typeof providerRecommendationInput>;
type RecommendationAccount = { id: string; name: string; provider: string; area: string | null; region: string | null };
type Platform = { id: string; available: boolean; capabilities: { production?: boolean; preview?: boolean } };
type History = { succeeded: number; failed: number };
type Check = { check: string; status: 'PASS' | 'FAIL' | 'UNKNOWN'; source?: string };
const checkStatus = (value?: boolean) => value === undefined ? 'UNKNOWN' : value ? 'PASS' : 'FAIL';

export function recommendAccounts<T extends RecommendationAccount>(
  accounts: T[], evidence: ReadonlyMap<string, QuotaReading[]>, history: ReadonlyMap<string, History>,
  platforms: Platform[], input: RecommendationRequest,
) {
  const excluded: { id: string; provider: string; checks: Check[] }[] = [];
  const candidates = accounts.flatMap(account => {
    const platform = platforms.find(row => row.id === account.provider);
    const readings = evidence.get(account.id) ?? [];
    const configured = (metric: string) => readings.find(row => row.metric === metric && row.source === 'ADMIN_CONFIG');
    const propertyCheck = (metric: string, size: number | undefined): Check => {
      const configuredLimit = configured(metric)?.limit;
      return { check: metric, status: checkStatus(configuredLimit != null && size !== undefined ? size <= configuredLimit : undefined),
        ...(configuredLimit != null ? { source: 'ADMIN_CONFIG' } : {}) };
    };
    const capacity = projectCapacity(readings);
    const commercial = configured('commercial-use');
    const estimatedCost = configured('monthly-cost-cny-cents');
    const regionMatch = !input.region ? 'NOT_REQUESTED' : account.area === input.region ? 'MATCH' :
      account.area ? 'DIFFERENT' : account.region === input.region ? 'ACCOUNT_SITE' : 'UNKNOWN';
    const checks: Check[] = [
      { check: 'platform', status: checkStatus(!!platform?.available && (!input.providers || input.providers.includes(account.provider))) },
      { check: 'mode', status: checkStatus(platform?.capabilities[input.mode === 'PREVIEW' ? 'preview' : 'production']) },
      propertyCheck('max-files', input.fileCount), propertyCheck('max-file-bytes', input.maxFileSize), propertyCheck('artifact-bytes', input.size),
      { check: 'project-usage', status: checkStatus(capacity.enforceableRemaining != null ? capacity.enforceableRemaining > 0 : undefined),
        ...(capacity.enforceableSource ? { source: capacity.enforceableSource } : {}) },
    ];
    if (input.region) checks.push({ check: 'region', status: checkStatus(regionMatch === 'MATCH' ? true : regionMatch === 'DIFFERENT' ? false : undefined) });
    if (input.commercial) checks.push({
      check: 'commercial-use', status: checkStatus(commercial?.limit != null ? commercial.limit === 1 : undefined),
      ...(commercial?.limit != null ? { source: 'ADMIN_CONFIG' } : {}),
    });
    if (input.maxMonthlyCostCnyCents !== undefined) checks.push({
      check: 'monthly-cost-cny-cents',
      status: checkStatus(estimatedCost?.limit != null ? estimatedCost.limit <= input.maxMonthlyCostCnyCents : undefined),
      ...(estimatedCost?.limit != null ? { source: 'ADMIN_CONFIG' } : {}),
    });
    const mandatory = new Set([
      'platform', 'mode', ...(input.requireRegion ? ['region'] : []),
      ...(input.commercial ? ['commercial-use'] : []),
      ...(input.maxMonthlyCostCnyCents !== undefined ? ['monthly-cost-cny-cents'] : []),
    ]);
    if (checks.some(check => mandatory.has(check.check) ? check.status !== 'PASS' : check.check !== 'region' && check.status === 'FAIL')) {
      excluded.push({ id: account.id, provider: account.provider, checks });
      return [];
    }
    const { succeeded, failed } = history.get(account.id) ?? { succeeded: 0, failed: 0 };
    const observed = succeeded + failed;
    const successRate = observed ? succeeded / observed : null;
    return [{
      ...account,
      recommendation: {
        checks, regionMatch, projectRemaining: capacity.remaining,
        history: { succeeded, failed, observed, successRate, source: observed ? 'PLATFORM_COUNT' : 'UNKNOWN' },
        policy: {
          commercialUse: commercial?.limit == null ? null : commercial.limit === 1,
          commercialSource: commercial?.limit == null ? null : 'ADMIN_CONFIG',
          commercialObservedAt: commercial?.limitObservedAt ?? null,
          estimatedMonthlyCostCnyCents: estimatedCost?.limit ?? null,
          monthlyCostSource: estimatedCost?.limit == null ? null : 'ADMIN_CONFIG',
          monthlyCostObservedAt: estimatedCost?.limitObservedAt ?? null,
        },
      },
    }];
  });
  const regionScore = (value: string) => value === 'MATCH' ? 2 : value === 'ACCOUNT_SITE' ? 1 : 0;
  const items = candidates.sort((a, b) => {
    const left = a.recommendation;
    const right = b.recommendation;
    const leftCost = left.policy.estimatedMonthlyCostCnyCents ?? Number.MAX_SAFE_INTEGER;
    const rightCost = right.policy.estimatedMonthlyCostCnyCents ?? Number.MAX_SAFE_INTEGER;
    return regionScore(right.regionMatch) - regionScore(left.regionMatch) ||
      Number(rightCost === 0) - Number(leftCost === 0) ||
      (right.history.successRate ?? -1) - (left.history.successRate ?? -1) ||
      right.history.observed - left.history.observed ||
      (right.projectRemaining ?? -1) - (left.projectRemaining ?? -1) ||
      leftCost - rightCost || a.name.localeCompare(b.name) || a.id.localeCompare(b.id);
  });
  return { items, excluded, cost: 'UNKNOWN' as const };
}
