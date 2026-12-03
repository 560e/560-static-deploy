import { createHash, randomUUID } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createDatabase, Prisma } from '@560/database';
import { loadCipher, credentialContext, publicHttps, publicUrl } from '@560/security';
import { createStorage } from '@560/storage';
import { copyBounded, limits, normalizeAssetPath, type ManifestV1 } from '@560/validation';
import { getProvider, providerCredentials, ProviderError, needsExternalReconciliation, type RollbackInput, type JobData, type RemoteRelease } from '@560/deployments';

const leaseMs = 90000;
const maxAttempts = 12;
const reconciliationWindow = 24 * 60 * 60 * 1000;
const slowRetrySeconds = 300;
const retryableReconciliation = ['REMOTE_NOT_CONFIRMED', 'REMOTE_PENDING', 'HTTP_VERIFICATION_PENDING', 'UNKNOWN_RESULT', 'UNAVAILABLE', 'RATE_LIMITED'];
const publicSuffixes: Record<string, string[]> = {
  'cloudflare-workers': ['.workers.dev'], 'cloudflare-pages': ['.pages.dev'],
  'tencent-edgeone': ['.edgeone.site', '.edgeone.cool', '.edgeone.app'], vercel: ['.vercel.app'],
};

export class DeploymentRunner {
  readonly db = createDatabase();
  private readonly cipher = loadCipher();
  private readonly storage = createStorage();

  constructor(private readonly resolveProvider = getProvider, private readonly probe = publicHttps) {}

  async process(job: JobData) {
    const id = job.deploymentId;
    const leaseToken = randomUUID();
    const now = new Date();
    const claim = await this.db.deployment.updateMany({
      where: { id, generation: job.generation, finishedAt: null, nextRunAt: { lte: now }, OR: [{ leaseUntil: null }, { leaseUntil: { lte: now } }] },
      data: { leaseToken, leaseUntil: new Date(Date.now() + leaseMs), attempts: { increment: 1 } },
    });
    if (claim.count !== 1) return;
    const refresh = setInterval(() => {
      void this.db.deployment.updateMany({
        where: { id, leaseToken },
        data: { leaseUntil: new Date(Date.now() + leaseMs) },
      }).catch(() => undefined);
    }, leaseMs / 3);
    refresh.unref();
    let directory: string | undefined;
    let mutated = false;
    try {
      const deployment = await this.db.deployment.findUniqueOrThrow({
        where: { id },
        include: { target: { include: { account: { include: { credential: true } }, domains: { where: { status: 'ACTIVE' } } } }, batch: { include: { version: { include: { artifact: true } } } } },
      });
      const { target, batch } = deployment;
      const { account } = target;
      mutated = needsExternalReconciliation(deployment);
      if (!account.enabled || account.deletedAt || !account.credential || target.remoteState !== 'ACTIVE') {
        await this.advance(id, leaseToken, mutated ? 'UNKNOWN' : 'FAILED', 'ACCOUNT_DISABLED', undefined);
        return;
      }
      const provider = this.resolveProvider(deployment.provider);
      const credential = providerCredentials(account, this.cipher.open(account.credential, credentialContext(account)));
      const manifest = batch.version.artifact.manifest as unknown as ManifestV1;
      const entry = manifest.files.find(file => file.path === manifest.entrypoint);
      if (!entry || manifest.schemaVersion !== 1) throw new Error('Manifest is unavailable');
      const allowedHosts = new Set(target.domains.map(domain => domain.hostname));
      const currentRemoteDeployment = target.currentDeploymentId
        ? await this.db.deployment.findUnique({ where: { id: target.currentDeploymentId }, select: { remoteDeploymentId: true } })
        : null;
      const input: RollbackInput = {
        credentials: credential,
        name: target.name, mode: deployment.mode, marker: id, routing: batch.version.routing,
        directory: '',
        remoteProjectId: deployment.remoteProjectId ?? target.remoteProjectId ?? undefined,
        previousVersionId: target.currentRemoteVersionId ?? undefined,
        previousDeploymentId: currentRemoteDeployment?.remoteDeploymentId ?? undefined,
        rollbackRemoteDeploymentId: deployment.rollbackRemoteDeploymentId ?? undefined,
        rollbackRemoteVersionId: deployment.rollbackRemoteVersionId ?? undefined,
        remoteDeploymentId: deployment.remoteDeploymentId ?? undefined,
        remoteVersionId: deployment.remoteVersionId ?? undefined,
        beforeRemoteWrite: async () => {
          await this.log(id, leaseToken, 'DEPLOYING', '开始向托管服务发出远程写入', true);
          mutated = true;
        },
        checkpoint: async release => {
          await this.checkpoint(id, leaseToken, release);
          input.remoteProjectId = release.remoteProjectId ?? input.remoteProjectId;
          input.remoteVersionId = release.remoteVersionId ?? input.remoteVersionId;
          input.remoteDeploymentId = release.remoteDeploymentId ?? input.remoteDeploymentId;
        },
      };
      let release: RemoteRelease | null;
      if (mutated) {
        await this.log(id, leaseToken, 'DEPLOYING', '查询远程发布状态');
        release = await provider.reconcile(input);
      } else {
        if (deployment.mode === 'PREVIEW' && !provider.capabilities.preview) {
          await this.advance(id, leaseToken, 'FAILED', 'PREVIEW_UNSUPPORTED', undefined);
          return;
        }
        await this.log(id, leaseToken, 'PREPARING', '准备校验过的静态资源');
        directory = await mkdtemp(join(tmpdir(), '560-release-'));
        input.directory = directory;
        for (const file of manifest.files) {
          const path = normalizeAssetPath(file.path);
          const stream = await this.storage.get(batch.version.artifact.contentKey + '/' + path);
          const observed = await copyBounded(stream, join(directory, path), file.size);
          if (observed.size !== file.size || observed.sha256 !== file.sha256) throw new Error('Artifact content failed validation');
        }
        await this.log(id, leaseToken, 'UPLOADING', '准备调用托管服务');
        if (provider.rollback && (input.rollbackRemoteDeploymentId || input.rollbackRemoteVersionId)) {
          try {
            release = await provider.rollback(input);
          } catch (error) {
            if (mutated || !(error instanceof ProviderError) || !['NOT_FOUND', 'UNSUPPORTED'].includes(error.code)) throw error;
            await this.db.deployment.update({
              where: { id, leaseToken }, data: { rollbackRemoteDeploymentId: null, rollbackRemoteVersionId: null },
            });
            delete input.rollbackRemoteDeploymentId;
            delete input.rollbackRemoteVersionId;
            release = await provider.deploy(input);
          }
        } else {
          release = await provider.deploy(input);
        }
      }
      const delay = deployment.attempts < maxAttempts ? Math.min(120, 4 * 2 ** Math.min(5, deployment.attempts - 1)) :
        Date.now() - deployment.createdAt.getTime() < reconciliationWindow ? slowRetrySeconds : undefined;
      if (!release) {
        await this.advance(id, leaseToken, 'UNKNOWN', 'REMOTE_NOT_CONFIRMED', delay);
        return;
      }
      await this.checkpoint(id, leaseToken, release);
      if (release.status === 'FAILED') {
        await this.advance(id, leaseToken, 'FAILED', 'REMOTE_FAILED', undefined, true);
        return;
      }
      if (release.status !== 'SUCCESS') {
        await this.advance(id, leaseToken, release.status === 'PENDING' && delay ? 'DEPLOYING' : 'UNKNOWN', 'REMOTE_PENDING', delay);
        return;
      }
      await this.log(id, leaseToken, 'VERIFYING', '远程发布已确认，验证站点 HTTPS 与入口内容');
      const origin = this.accessUrl(release.verificationUrl ?? release.url ?? release.previewUrl, deployment.provider, allowedHosts);
      let verified = origin && await this.verifyEntry(origin, entry.sha256, entry.size) ? origin : undefined;
      if (!verified && (release.actualMode ?? deployment.mode) === 'PRODUCTION') {
        for (const host of allowedHosts) {
          const custom = this.accessUrl(`https://${host}`, deployment.provider, allowedHosts);
          if (custom && custom.href !== origin?.href && await this.verifyEntry(custom, entry.sha256, entry.size)) {
            verified = custom;
            break;
          }
        }
      }
      if (!verified) {
        await this.advance(id, leaseToken, delay ? 'VERIFYING' : 'UNKNOWN', 'HTTP_VERIFICATION_PENDING', delay);
        return;
      }
      const url = this.durableUrl(verified === origin ? release.url : verified.href, deployment.provider, allowedHosts);
      const previewUrl = this.durableUrl(release.previewUrl, deployment.provider, allowedHosts);
      await this.success(id, leaseToken, url, previewUrl, release.actualMode);
    } catch (error) {
      const recognized = error instanceof ProviderError;
      const unambiguous = recognized && ['CONFIGURATION', 'AUTHORIZATION', 'INPUT_REJECTED', 'NOT_FOUND', 'CONFLICT', 'UNSUPPORTED'].includes(error.code);
      const row = await this.db.deployment.findUnique({ where: { id }, select: {
        attempts: true, createdAt: true, remoteDeploymentId: true, remoteVersionId: true,
      } });
      const code = recognized ? error.code : 'DEPLOYMENT_ERROR';
      const outcomeUnknown = mutated && (!unambiguous || Boolean(row?.remoteDeploymentId || row?.remoteVersionId));
      let delay: number | undefined;
      if (row && row.attempts < maxAttempts && (outcomeUnknown || (recognized && error.retryable))) {
        delay = Math.min(120, 5 * 2 ** Math.min(5, row.attempts));
      } else if (row && outcomeUnknown && retryableReconciliation.includes(code) && Date.now() - row.createdAt.getTime() < reconciliationWindow) {
        delay = slowRetrySeconds;
      }
      await this.advance(id, leaseToken, outcomeUnknown ? 'UNKNOWN' : delay ? 'QUEUED' : 'FAILED', code, delay, !outcomeUnknown);
    } finally {
      clearInterval(refresh);
      if (directory) await rm(directory, { recursive: true, force: true });
    }
  }

  private accessUrl(value: string | undefined, provider: string, custom: Set<string>) {
    if (!value) return undefined;
    try {
      const url = publicUrl(value);
      if (url.pathname !== '/' || (!custom.has(url.hostname) && !publicSuffixes[provider]?.some(suffix => url.hostname.endsWith(suffix)))) return undefined;
      if (url.search && (provider !== 'tencent-edgeone' || custom.has(url.hostname))) return undefined;
      return url;
    } catch {
      return undefined;
    }
  }

  private durableUrl(value: string | undefined, provider: string, custom: Set<string>) {
    const result = this.accessUrl(value, provider, custom);
    return result && !result.search ? result.href : null;
  }

  private async verifyEntry(url: URL, hash: string, size: number) {
    try {
      const response = await this.probe(url, { maxBytes: Math.min(size + 4096, limits.single) });
      return response.status === 200 && createHash('sha256').update(response.body).digest('hex') === hash;
    } catch {
      return false;
    }
  }

  private async checkpoint(id: string, leaseToken: string, release: Partial<RemoteRelease>) {
    await this.db.$transaction(async tx => {
      const row = await tx.deployment.update({
        where: { id, leaseToken },
        data: { remoteProjectId: release.remoteProjectId, remoteDeploymentId: release.remoteDeploymentId, remoteVersionId: release.remoteVersionId },
        include: { target: { include: { account: true } } },
      });
      if (release.remoteProjectId) {
        if (row.target.remoteProjectId && row.target.remoteProjectId !== release.remoteProjectId) throw new Error('Remote project identity changed');
        const scope = row.target.account.accountId ?? row.target.account.region ?? 'global';
        await tx.deploymentTarget.update({
          where: { id: row.targetId },
          data: { remoteProjectId: release.remoteProjectId, remoteIdentity: [row.provider, scope, release.remoteProjectId].join(':') },
        });
      }
    });
  }

  private async log(id: string, leaseToken: string, stage: 'PREPARING' | 'UPLOADING' | 'DEPLOYING' | 'VERIFYING', message: string, writeStarted?: boolean) {
    await this.db.$transaction(async tx => {
      await tx.deployment.update({ where: { id, leaseToken }, data: { status: stage, writeStarted } });
      await tx.deploymentLog.create({ data: { deploymentId: id, stage, level: 'INFO', message } });
    });
  }

  private async advance(id: string, leaseToken: string, status: 'UNKNOWN' | 'FAILED' | 'VERIFYING' | 'DEPLOYING' | 'QUEUED', errorCode: string, delay?: number, resetWrite = false) {
    const next = new Date(Date.now() + (delay ?? 0) * 1000);
    await this.db.$transaction(async tx => {
      const row = await tx.deployment.findFirst({ where: { id, leaseToken } });
      if (!row) return;
      const generation = row.generation + Number(delay !== undefined);
      await tx.deployment.update({
        where: { id, leaseToken },
        data: { status, errorCode, nextRunAt: next, leaseToken: null, leaseUntil: null, generation, finishedAt: delay ? null : new Date(), writeStarted: resetWrite ? false : undefined },
      });
      if (delay) await tx.deploymentOutbox.create({ data: { deploymentId: id, generation, dueAt: next } });
      await tx.deploymentLog.create({ data: { deploymentId: id, stage: status, level: status === 'FAILED' ? 'ERROR' : 'INFO', message: errorCode } });
    });
  }

  private async success(id: string, leaseToken: string, url: string | null, previewUrl: string | null, actualMode?: RemoteRelease['actualMode']) {
    await this.db.$transaction(async tx => {
      const now = new Date();
      const row = await tx.deployment.update({
        where: { id, leaseToken },
        data: { status: 'SUCCESS', finishedAt: now, verifiedAt: now, leaseToken: null, leaseUntil: null, errorCode: null, url, previewUrl, actualMode },
      });
      if ((row.actualMode ?? row.mode) === 'PRODUCTION') await tx.deploymentTarget.update({
        where: { id: row.targetId }, data: { currentDeploymentId: id, currentVersionId: row.versionId, currentRemoteVersionId: row.remoteVersionId, url },
      });
      await tx.deploymentLog.create({ data: { deploymentId: id, stage: 'SUCCESS', level: 'INFO', message: '远程状态与 HTTPS 入口内容均已验证' } });
      for (const endpoint of await tx.webhookEndpoint.findMany({
        where: { workspaceId: row.workspaceId, enabled: true, events: { has: 'deployment.success' } },
        select: { id: true },
      })) await tx.webhookDelivery.create({ data: { endpointId: endpoint.id, event: 'deployment.success', deploymentId: id } });
    });
  }

  async cleanupUploads() {
    const cutoff = new Date(Date.now() - 600000);
    const expired = await this.db.upload.findMany({
      where: { expiresAt: { lt: cutoff }, artifact: null },
      select: { id: true, stagedKey: true, writtenAt: true }, take: 50,
    });
    for (const row of expired) {
      if (row.writtenAt) await this.storage.delete(row.stagedKey);
      await this.db.upload.deleteMany({ where: { id: row.id, artifact: null, expiresAt: { lt: cutoff } } });
    }
  }

  async recover() {
    const before = new Date(Date.now() - 180000);
    const candidates = await this.db.deploymentOutbox.findMany({
      where: { sentAt: { lt: before }, deployment: { finishedAt: null, nextRunAt: { lte: before }, OR: [{ leaseUntil: null }, { leaseUntil: { lte: new Date() } }] } },
      orderBy: { dueAt: 'asc' }, select: { deploymentId: true, generation: true, deployment: { select: { generation: true } } }, take: 100,
    });
    for (const row of candidates) {
      if (row.generation !== row.deployment.generation) {
        await this.db.deploymentOutbox.deleteMany({ where: { deploymentId: row.deploymentId, generation: row.generation } });
        continue;
      }
      await this.db.$transaction(async tx => {
        const result = await tx.deployment.updateMany({
          where: { id: row.deploymentId, generation: row.generation, finishedAt: null, OR: [{ leaseUntil: null }, { leaseUntil: { lte: new Date() } }] },
          data: { generation: { increment: 1 }, leaseUntil: null, leaseToken: null },
        });
        if (result.count) await tx.deploymentOutbox.create({ data: { deploymentId: row.deploymentId, generation: row.generation + 1 } });
        await tx.deploymentOutbox.deleteMany({ where: { deploymentId: row.deploymentId, generation: row.generation } });
      }, { isolationLevel: Prisma.TransactionIsolationLevel.ReadCommitted });
    }
    await this.resumeReconciliation();
  }

  private async resumeReconciliation() {
    const now = new Date();
    const eligible = {
      status: 'UNKNOWN', finishedAt: { not: null }, errorCode: { in: retryableReconciliation },
      createdAt: { gt: new Date(now.getTime() - reconciliationWindow) },
      OR: [{ writeStarted: true }, { remoteDeploymentId: { not: null } }],
      leaseUntil: null,
      target: { remoteState: 'ACTIVE', account: { enabled: true, deletedAt: null } },
      outbox: { some: {} },
    } satisfies Prisma.DeploymentWhereInput;
    const candidates = await this.db.deployment.findMany({
      where: eligible, select: { id: true, generation: true }, orderBy: { finishedAt: 'asc' }, take: 20,
    });
    for (const { id, generation } of candidates) {
      await this.db.$transaction(async tx => {
        const resumed = await tx.deployment.updateMany({
          where: { id, generation, ...eligible },
          data: { generation: { increment: 1 }, finishedAt: null, nextRunAt: now },
        });
        if (resumed.count) await tx.deploymentOutbox.create({ data: { deploymentId: id, generation: generation + 1, dueAt: now } });
      });
    }
  }
}
