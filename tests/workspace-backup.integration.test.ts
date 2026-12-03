import { spawn, type ChildProcess } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { mkdtemp, rm, readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { expect, test } from 'vitest';
import { createDatabase } from '../packages/database/src/index.ts';
import { publicationFingerprint } from '../packages/deployments/src/state.ts';
import { CredentialCipher, credentialContext } from '../packages/security/src/index.ts';

const sourceUrl = process.env.TEST_BACKUP_SOURCE_URL;
const destinationUrl = process.env.TEST_BACKUP_DESTINATION_URL;
const redisUrl = process.env.TEST_REDIS_URL;
const adminPassword = 'fixture-admin-password-2026';
const passphrase = '测试备份口令-fixture-2026';
const fakeToken = 'synthetic-migration-test-token';

class FixtureServer {
  readonly db;
  readonly key;
  readonly origin;
  process?: ChildProcess;
  cookie = '';
  workspaceId = '';
  output = '';

  constructor(databaseUrl: string, readonly storage: string, index: number) {
    this.db = createDatabase(databaseUrl);
    this.key = Buffer.alloc(32, index);
    const port = Number(process.env.TEST_BACKUP_PORT ?? '45820') + index;
    this.origin = 'http://127.0.0.1:' + port;
    this.process = spawn(process.execPath, ['--import', 'tsx', 'apps/api/src/main.ts'], {
      env: { ...process.env, DATABASE_URL: databaseUrl, REDIS_URL: redisUrl,
        APP_KEY: this.key.toString('base64'), APP_KEY_VERSION: '1', APP_PREVIOUS_KEYS: '{}',
        PUBLIC_ORIGIN: this.origin, API_PORT: String(port), API_HOST: '127.0.0.1',
        STORAGE_DRIVER: 'local', STORAGE_ROOT: storage,
        BOOTSTRAP_EMAIL: 'backup-admin@deploy.test', BOOTSTRAP_PASSWORD: adminPassword },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    this.process.stdout?.on('data', data => { this.output = (this.output + data).slice(-4096); });
    this.process.stderr?.on('data', data => { this.output = (this.output + data).slice(-4096); });
  }

  async ready() {
    for (let count = 0; count < 60; count++) {
      if (this.process?.exitCode !== null) break;
      const health = await this.call('/system/health').catch(() => undefined);
      if (health?.ok) {
        const login = await this.call('/auth/login', { body: { email: 'backup-admin@deploy.test', password: adminPassword } });
        expect(login.status).toBe(201);
        this.cookie = login.headers.getSetCookie()[0].split(';')[0];
        this.workspaceId = (await login.json()).workspaces[0].id;
        return;
      }
      await sleep(250);
    }
    throw new Error('Backup fixture API did not start: ' + this.output);
  }

  call(path: string, options: { method?: string; body?: unknown; file?: Uint8Array<ArrayBuffer>; password?: string; anonymous?: boolean } = {}) {
    const headers = new Headers({ Origin: this.origin });
    if (this.cookie && !options.anonymous) headers.set('Cookie', this.cookie);
    if (this.workspaceId && !options.anonymous) headers.set('X-Workspace-Id', this.workspaceId);
    if (options.password) headers.set('X-Backup-Passphrase', encodeURIComponent(options.password));
    if (options.file) headers.set('Content-Type', 'application/octet-stream');
    else if (options.body) headers.set('Content-Type', 'application/json');
    return fetch(this.origin + '/api/v1' + path, {
      method: options.method ?? (options.body || options.file ? 'POST' : 'GET'),
      headers, body: options.file ?? (options.body ? JSON.stringify(options.body) : undefined),
      signal: AbortSignal.timeout(15000),
    });
  }

  async json(path: string, options?: Parameters<FixtureServer['call']>[1]) {
    const response = await this.call(path, options);
    const data = await response.json();
    if (!response.ok) throw Error(path + ' returned ' + response.status + ' ' + data.code);
    return data;
  }

  async stop() {
    const child = this.process;
    if (child && child.exitCode === null) {
      const exit = new Promise<void>(resolve => child.once('exit', () => resolve()));
      child.kill();
      await Promise.race([exit, sleep(2000)]);
    }
    await this.db.$disconnect();
  }
}

test.skipIf(!sourceUrl || !destinationUrl || !redisUrl)('encrypted workspace migration restores the original remote project and HTTPS address across independent servers', async () => {
  const sourceStorage = await mkdtemp(join(tmpdir(), '560-backup-source-'));
  const destinationStorage = await mkdtemp(join(tmpdir(), '560-backup-destination-'));
  const source = new FixtureServer(sourceUrl!, sourceStorage, 1);
  const destination = new FixtureServer(destinationUrl!, destinationStorage, 2);
  try {
    await Promise.all([source.ready(), destination.ready()]);
    expect(source.workspaceId).not.toBe(destination.workspaceId);
    const account = await source.json('/provider-accounts', { body: {
      provider: 'vercel', name: 'Migration fixture', accountId: 'team_fixtures1234', token: fakeToken,
    } });
    const project = await source.json('/projects', { body: { name: 'Migration fixture', slug: 'migration-fixture', projectType: '绘本' } });
    const data = Buffer.from('<!doctype html><title>Backup test</title><p>hello</p>');
    const upload = await source.json('/uploads', { body: { filename: 'book.html', size: data.length } });
    expect((await source.call('/uploads/' + upload.id + '/content', { method: 'PUT', file: new Uint8Array(data) })).ok).toBe(true);
    const artifact = await source.json('/uploads/' + upload.id + '/complete', { method: 'POST' });
    const version = await source.json('/projects/' + project.id + '/versions', { body: { artifactId: artifact.id } });
    const target = await source.json('/projects/' + project.id + '/targets', { body: { accountId: account.id } });
    const remoteProjectId = 'prj_fixture_migration';
    const remoteDeploymentId = 'dpl_fixture_migration';
    const url = 'https://migration-fixture.vercel.app/';
    const now = new Date();
    const deploymentId = randomUUID();
    const publicPath = 'migration-fixture';
    await source.db.$transaction(async tx => {
      await tx.projectPublicPath.createMany({ data: [
        { slug: publicPath, projectId: project.id, state: 'ACTIVE' },
        { slug: 'previous-' + publicPath, projectId: project.id, state: 'REDIRECT' },
      ] });
      const batch = await tx.deploymentBatch.create({
        data: { workspaceId: source.workspaceId, projectId: project.id, versionId: version.id, userId: project.creatorId,
          fingerprint: publicationFingerprint(version.id, [target.id], 'PREVIEW'), mode: 'PREVIEW', idempotencyKey: 'fixture-migration' },
      });
      await tx.deployment.create({
        data: { id: deploymentId, batchId: batch.id, workspaceId: source.workspaceId, projectId: project.id, versionId: version.id,
          targetId: target.id, provider: 'vercel', mode: 'PREVIEW', actualMode: 'PRODUCTION', status: 'SUCCESS', remoteProjectId, remoteDeploymentId,
          url, finishedAt: now, verifiedAt: now, writeStarted: true },
      });
      await tx.deploymentTarget.update({ where: { id: target.id }, data: {
        url, currentVersionId: version.id, currentDeploymentId: deploymentId, remoteProjectId,
        remoteIdentity: ['vercel', account.accountId, remoteProjectId].join(':'),
      } });
      await tx.domain.create({ data: { workspaceId: source.workspaceId, targetId: target.id, hostname: 'migration.example.com',
        remoteId: 'fixture_domain', status: 'ACTIVE', dnsStatus: 'ACTIVE', tlsStatus: 'ACTIVE', verifiedAt: now } });
    });

    const accountExport = await source.call('/workspace-backups/accounts/export', { body: { passphrase } });
    const projectExport = await source.call('/workspace-backups/projects/export', { body: { passphrase, projectId: project.id } });
    expect(accountExport.status).toBe(200);
    expect(projectExport.status).toBe(200);
    expect(accountExport.headers.get('content-disposition')).toContain('.560backup');
    const accountFile = new Uint8Array(await accountExport.arrayBuffer());
    const projectFile = new Uint8Array(await projectExport.arrayBuffer());
    expect(Buffer.from(accountFile).includes(fakeToken)).toBe(false);
    expect(Buffer.from(projectFile).includes(data)).toBe(false);

    const anonymous = await source.call('/workspace-backups/accounts/export', { body: { passphrase }, anonymous: true });
    expect(anonymous.status).toBe(401);
    const beforeAccount = await destination.call('/workspace-backups/projects/import', { file: projectFile, password: passphrase });
    expect(beforeAccount.status).toBe(409);
    expect((await beforeAccount.json()).code).toBe('MIGRATION_ACCOUNT_REQUIRED');

    const wrongPassword = await destination.call('/workspace-backups/accounts/import', { file: accountFile, password: 'wrong-backup-password' });
    expect(wrongPassword.status).toBe(400);
    expect((await wrongPassword.json()).code).toBe('BACKUP_AUTH_FAILED');
    expect(await destination.db.providerAccount.count()).toBe(0);
    expect(await destination.db.project.count()).toBe(0);

    for (const [kind, file] of [['accounts', accountFile], ['projects', projectFile]] as const) {
      const path = '/workspace-backups/' + kind + '/import';
      expect(await destination.json(path, { file, password: passphrase })).toEqual({ added: 1, matched: 0 });
      expect(await destination.json(path, { file, password: passphrase })).toEqual({ added: 0, matched: 1 });
    }

    const restored = await destination.db.deploymentTarget.findUniqueOrThrow({
      where: { id: target.id }, include: { account: { include: { credential: true } }, domains: true, deployments: true },
    });
    expect(restored).toMatchObject({
      account: { transferId: account.id, connection: 'UNTESTED' }, workspaceId: destination.workspaceId,
      url, currentVersionId: version.id, currentDeploymentId: deploymentId, remoteProjectId,
      domains: [{ hostname: 'migration.example.com', status: 'ACTIVE', tlsStatus: 'ACTIVE' }],
      deployments: [{ id: deploymentId, remoteDeploymentId, status: 'SUCCESS', actualMode: 'PRODUCTION', verifiedAt: now }],
    });
    expect(restored.account.id).not.toBe(account.id);
    expect(new CredentialCipher(1, destination.key).open(restored.account.credential!, credentialContext(restored.account))).toBe(fakeToken);
    expect(await destination.db.deploymentOutbox.count()).toBe(0);
    const paths = await destination.db.projectPublicPath.findMany({
      where: { projectId: project.id }, select: { slug: true, state: true }, orderBy: { slug: 'asc' },
    });
    expect(paths).toEqual([
      { slug: publicPath, state: 'ACTIVE' }, { slug: 'previous-' + publicPath, state: 'REDIRECT' },
    ]);
    const restoredVersion = await destination.db.projectVersion.findUniqueOrThrow({ where: { id: version.id }, include: { artifact: true } });
    expect(await readFile(join(destinationStorage, restoredVersion.artifact.contentKey, 'index.html'))).toEqual(data);
    expect(await readFile(join(destinationStorage, restoredVersion.artifact.originalKey))).toEqual(data);
  } finally {
    await Promise.allSettled([source.stop(), destination.stop()]);
    await Promise.all([rm(sourceStorage, { recursive: true, force: true }), rm(destinationStorage, { recursive: true, force: true })]);
  }
}, 60000);
