import { afterAll, beforeAll, expect, test, vi } from 'vitest';
import type { HostingProvider } from '../packages/provider-sdk/src/index.ts';
import { createDatabase } from '../packages/database/src/index.ts';
import { passwordHash } from '../packages/security/src/index.ts';
import { spawn, type ChildProcess } from 'node:child_process';
import { generateKeyPairSync, randomUUID } from 'node:crypto';
import { get as httpGet } from 'node:http';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';

const database = process.env.TEST_DATABASE_URL;
const redis = process.env.TEST_REDIS_URL;
const enabled = Boolean(database && redis);
const port = Number(process.env.TEST_API_PORT ?? '45610');
const origin = 'http://127.0.0.1:' + port;
let server: ChildProcess | undefined;
let storage: string | undefined;
let diagnostics = '';
let cookie = '';
let workspace = '';
let bearer = '';
const unique = () => randomUUID().slice(0, 8);

async function call(path: string, input: {
  method?: string; body?: unknown; workspace?: string; auth?: string; binary?: Buffer; idempotency?: string; sendOrigin?: boolean;
} = {}) {
  input ??= {};
  const headers: Record<string, string> = {};
  if (input.auth?.startsWith('Bearer ')) headers.Authorization = input.auth;
  else if (input.auth || cookie) headers.Cookie = input.auth ?? cookie;
  if (input.sendOrigin !== false) headers.Origin = origin;
  if (input.workspace || workspace) headers['X-Workspace-Id'] = input.workspace ?? workspace;
  if (input.idempotency) headers['Idempotency-Key'] = input.idempotency;
  if (input.body !== undefined) headers['Content-Type'] = 'application/json';
  if (input.binary) headers['Content-Type'] = 'application/octet-stream';
  const response = await fetch(origin + '/api/v1' + path, {
    method: input.method ?? 'GET', headers,
    body: input.binary ? new Uint8Array(input.binary) : input.body === undefined ? undefined : JSON.stringify(input.body),
  });
  const type = response.headers.get('Content-Type') ?? '';
  const data = type.startsWith('application/json') ? await response.json() : await response.text();
  return { response, data };
}

beforeAll(async () => {
  if (!enabled) return;
  storage = await mkdtemp(join(tmpdir(), '560-api-test-'));
  server = spawn(process.execPath, ['--import', 'tsx', 'apps/api/src/main.ts'], {
    env: {
      ...process.env, DATABASE_URL: database, REDIS_URL: redis,
      APP_KEY: Buffer.alloc(32, 7).toString('base64'), APP_KEY_VERSION: '1', PUBLIC_ORIGIN: origin,
      API_PORT: String(port), API_HOST: '127.0.0.1', STORAGE_DRIVER: 'local', STORAGE_ROOT: storage,
      BOOTSTRAP_EMAIL: 'integration-admin@deploy.test', BOOTSTRAP_PASSWORD: 'integration-only-strong-password',
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  server.stdout?.on('data', data => { diagnostics = (diagnostics + data).slice(-10000); });
  server.stderr?.on('data', data => { diagnostics = (diagnostics + data).slice(-10000); });
  for (let attempt = 0; attempt < 60; attempt++) {
    if (server.exitCode !== null) throw new Error('API exited: ' + diagnostics);
    try {
      const health = await call('/system/health');
      if (health.response.ok) return;
    } catch { /* still starting */ }
    await sleep(250);
  }
  throw new Error('API could not reach ready state: ' + diagnostics);
}, 20000);

afterAll(async () => {
  if (server && server.exitCode === null) {
    const child = server;
    const exit = new Promise<void>(resolve => child.once('exit', () => resolve()));
    child.kill();
    await Promise.race([exit, sleep(2000)]);
  }
  if (storage) await rm(storage, { recursive: true, force: true });
});

test.skipIf(!enabled)('a username replaces the email as the login for the same user', async () => {
  const db = createDatabase(database);
  const username = 'fixture-admin-' + unique();
  const email = username + '@deploy.test';
  const password = 'fixture-user-password';
  let userId: string | undefined;
  try {
    const user = await db.user.create({
      data: { email, username, name: 'Username fixture', passwordHash: await passwordHash(password), globalAdmin: true },
    });
    userId = user.id;
    const login = await call('/auth/login', { method: 'POST', body: { username: ' ' + username.toUpperCase() + ' ', password } });
    expect(login.response.status).toBe(201);
    expect(login.data.user).toMatchObject({ id: user.id, email, globalAdmin: true });
    expect(login.response.headers.get('set-cookie')).toContain('HttpOnly');
    for (const body of [{ email, password }, { username, password: 'wrong-password' }]) {
      const denied = await call('/auth/login', { method: 'POST', body });
      expect(denied.response.status).toBe(401);
      expect(denied.data.code).toBe('INVALID_LOGIN');
    }
  } finally {
    if (userId) {
      await db.userSession.deleteMany({ where: { userId } });
      await db.user.delete({ where: { id: userId } });
    }
    await db.$disconnect();
  }
});

test.skipIf(!enabled)('a platform administrator can change their own login and password safely', async () => {
  const db = createDatabase(database);
  const email = 'settings-admin-' + unique() + '@deploy.test';
  const username = 'settings-' + unique();
  const taken = 'taken-' + unique();
  const password = 'fixture-account-password';
  const nextPassword = 'fixture-next-password';
  const users: string[] = [];
  const login = (body: { email?: string; username?: string; password: string }) => call('/auth/login', { method: 'POST', body });
  const getCookie = (response: Response) => response.headers.getSetCookie()[0].split(';')[0];
  try {
    const passwordDigest = await passwordHash(password);
    const admin = await db.user.create({ data: { email, name: '账号设置', passwordHash: passwordDigest, globalAdmin: true } });
    users.push(admin.id);
    const member = await db.user.create({ data: { email: taken + '@deploy.test', username: taken, name: '普通用户', passwordHash: passwordDigest } });
    users.push(member.id);
    const memberAuth = getCookie((await login({ username: taken, password })).response);
    const auth = getCookie((await login({ email, password })).response);
    const secondAuth = getCookie((await login({ email, password })).response);

    expect((await call('/auth/account', { auth })).data).toEqual({ email, username: null });
    expect((await call('/auth/account', { auth: memberAuth })).response.status).toBe(403);
    const rename = (value: string, sendOrigin = true) => call('/auth/account/username', { method: 'PATCH', auth, sendOrigin, body: { username: value } });
    expect((await rename(username, false)).response.status).toBe(403);
    expect((await rename(taken.toUpperCase())).data.code).toBe('USERNAME_TAKEN');
    expect((await rename(' ' + username.toUpperCase() + ' ')).data).toEqual({ email, username });
    expect((await login({ email, password })).response.status).toBe(401);
    expect((await login({ username, password })).response.status).toBe(201);

    const changePassword = (currentPassword: string) => call('/auth/account/password', {
      method: 'PATCH', auth, body: { currentPassword, newPassword: nextPassword },
    });
    expect((await changePassword('wrong-fixture-password')).data.code).toBe('CURRENT_PASSWORD_INVALID');
    expect((await login({ username, password })).response.status).toBe(201);
    const changed = await changePassword(password);
    expect(changed.response.status).toBe(200);
    expect(changed.response.headers.get('set-cookie')).toContain('deploy560_session=;');
    expect((await call('/auth/session', { auth })).response.status).toBe(401);
    expect((await call('/auth/session', { auth: secondAuth })).response.status).toBe(401);
    expect((await login({ username, password })).response.status).toBe(401);
    expect((await login({ username, password: nextPassword })).data.user).toMatchObject({ id: admin.id, email, globalAdmin: true });
    const audit = await db.auditLog.findMany({ where: { userId: admin.id }, select: { action: true }, orderBy: { createdAt: 'asc' } });
    expect(audit.map(row => row.action)).toEqual(['account.username.change', 'account.password.change']);
  } finally {
    await db.auditLog.deleteMany({ where: { userId: { in: users } } });
    await db.userSession.deleteMany({ where: { userId: { in: users } } });
    await db.user.deleteMany({ where: { id: { in: users } } });
    await db.$disconnect();
  }
});

test.skipIf(!enabled)('backend association routes are documented and scoped to project readers and writers', async () => {
  const login = await call('/auth/login', { method: 'POST', body: {
    email: 'integration-admin@deploy.test', password: 'integration-only-strong-password',
  } });
  const auth = login.response.headers.get('set-cookie')!.split(';')[0];
  const project = await call('/projects', { method: 'POST', auth, body: { name: 'Backend fixture', slug: 'backend-' + unique() } });
  expect(project.response.status).toBe(201);
  const backend = '/projects/' + project.data.id + '/backend';
  const empty = { url: null, status: null, httpStatus: null, checkedAt: null };
  const unconfigured = { provider: 'cloudbase', preview: empty, production: empty };
  expect((await call(backend, { auth })).data).toEqual(unconfigured);
  const previewUrl = 'https://backend.example.com/api';
  const saved = await call(backend, { method: 'PUT', auth, body: { previewUrl, productionUrl: null } });
  expect(saved.response.status).toBe(200);
  expect(saved.data).toEqual({ ...unconfigured, preview: { ...empty, url: previewUrl } });
  const productionUrl = 'https://production.example.com/api';
  const patched = await call(backend, { method: 'PATCH', auth, body: { productionUrl } });
  expect(patched.response.status).toBe(200);
  expect(patched.data).toEqual({ ...saved.data, production: { ...empty, url: productionUrl } });
  const invalidPatch = await call(backend, { method: 'PATCH', auth, body: {} });
  expect(invalidPatch.response.status).toBe(400);
  const removedProduction = await call(backend, { method: 'PATCH', auth, body: { productionUrl: null } });
  expect(removedProduction.data).toEqual(saved.data);
  const absent = await call(backend + '/check', { method: 'POST', auth, body: { environment: 'PRODUCTION' } });
  expect(absent.response.status).toBe(400);
  expect(absent.data.code).toBe('BACKEND_ENDPOINT_NOT_CONFIGURED');
  const cleared = await call(backend, { method: 'PUT', auth, body: { previewUrl: null, productionUrl: null } });
  expect(cleared.data).toEqual(unconfigured);

  const spec = await (await fetch(origin + '/api/docs-json')).json();
  const path = '/api/v1/projects/{id}/backend';
  expect(spec.paths[path].put.requestBody.content['application/json'].schema.required).toEqual(['previewUrl', 'productionUrl']);
  expect(spec.paths[path].patch.requestBody.content['application/json'].schema.minProperties).toBe(1);
  expect(spec.paths[path + '/check'].post.requestBody.content['application/json'].schema.required).toEqual(['environment']);
  expect(spec.paths[path + '/check'].post.responses['200'].content['application/json'].schema.properties.provider.enum).toContain('cloudbase');
});

test.skipIf(!enabled)('PUT rotates the hosting token and preserves PATCH compatibility', async () => {
  const login = await call('/auth/login', { method: 'POST', body: {
    email: 'integration-admin@deploy.test', password: 'integration-only-strong-password',
  } });
  expect(login.response.status).toBe(201);
  const auth = login.response.headers.get('set-cookie')!.split(';')[0];
  const options = { auth, workspace: login.data.workspaces[0].id };
  const account = { name: 'Pages rotation ' + unique(), provider: 'cloudflare-pages',
    accountId: '1234567890abcdef1234567890abcdef', token: 'fixture-initial-token-old1' };
  const created = await call('/provider-accounts', { ...options, method: 'POST', body: account });
  expect(created.response.status).toBe(201);
  const path = '/provider-accounts/' + created.data.id;
  const token = 'fixture-replacement-token-new2';
  const saved = await call(path, { ...options, method: 'PUT', body: { token } });
  expect(saved.response.status).toBe(200);
  expect(saved.data).toMatchObject({ id: created.data.id, accountId: account.accountId, connection: 'UNTESTED',
    credential: { masked: expect.stringMatching(/new2$/) } });
  expect(JSON.stringify(saved.data)).not.toContain(token);

  const legacySave = await call(path, { ...options, method: 'PATCH', body: { name: account.name + ' updated' } });
  expect(legacySave.response.status).toBe(200);
  expect(legacySave.data).toMatchObject({ name: account.name + ' updated', credential: saved.data.credential });
});

test.skipIf(!enabled)('all listed platforms can save and rotate account credentials without exposing them', async () => {
  const login = await call('/auth/login', { method: 'POST', body: {
    email: 'integration-admin@deploy.test', password: 'integration-only-strong-password',
  } });
  expect(login.response.status).toBe(201);
  const auth = login.response.headers.get('set-cookie')!.split(';')[0];
  const request = (path: string, options: Parameters<typeof call>[1] = {}) =>
    call(path, { auth, workspace: login.data.workspaces[0].id, ...options });
  const { privateKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
  const firebaseKey = privateKey.export({ type: 'pkcs8', format: 'pem' });
  const sshKey = privateKey.export({ type: 'pkcs1', format: 'pem' });
  const cases = [
    ['netlify', randomUUID(), 'netlify-fixture-token'],
    ['github-pages', 'Fixture-Org/StaticSite', 'github-fixture-token'],
    ['render', 'srv-fixture123456', 'render-fixture-token'],
    ['firebase-hosting', 'fixture-hosting', JSON.stringify({ type: 'service_account', client_email: 'fixture@example.test', private_key: firebaseKey })],
    ['sftp-hosting', 'sftp://deploy@files.example.test:2222/Sites/Static', JSON.stringify({ privateKey: sshKey, fingerprint: 'SHA256:' + 'A'.repeat(43) })],
    ['custom-provider', 'https://publisher.example.test/Check', 'custom-fixture-token'],
  ];
  const providers = await request('/providers');
  const project = await request('/projects', { method: 'POST', body: { name: 'Account configuration scope', slug: 'account-scope-' + unique() } });
  expect(project.response.status).toBe(201);
  try {
    for (const [provider, accountId, token] of cases) {
      expect(providers.data.items).toContainEqual(expect.objectContaining({ id: provider, configurable: true, available: false }));
      const account = await request('/provider-accounts', { method: 'POST', body: { provider, name: 'Account fixture ' + provider, accountId, token } });
      expect(account.response.status, provider).toBe(201);
      expect(account.data).toMatchObject({ provider, accountId, connection: 'UNTESTED' });
      expect(JSON.stringify(account.data)).not.toContain(token);
      const path = '/provider-accounts/' + account.data.id;
      const replacement = token.startsWith('{') ? token : token + '-new';
      const saved = await request(path, { method: 'PUT', body: { token: replacement, name: 'Updated fixture' } });
      expect(saved.response.status, provider).toBe(200);
      expect(saved.data).toMatchObject({ name: 'Updated fixture', accountId, connection: 'UNTESTED' });
      expect(saved.data.credential.masked).toBe(replacement.startsWith('{') ? '••••' : '••••-new');
      expect((await request('/projects/' + project.data.id + '/targets', {
        method: 'POST', body: { accountId: account.data.id },
      })).data.code).toBe('DEPLOYMENT_UNAVAILABLE');
      expect((await request(path, { method: 'DELETE' })).response.ok).toBe(true);
    }
  } finally {
    await request('/projects/' + project.data.id, { method: 'DELETE' });
  }
});

test.skipIf(!enabled)('Vercel Team IDs preserve case and become fixed when shared or bound', async () => {
  const login = await call('/auth/login', { method: 'POST', body: {
    email: 'integration-admin@deploy.test', password: 'integration-only-strong-password',
  } });
  expect(login.response.status).toBe(201);
  const auth = login.response.headers.get('set-cookie')!.split(';')[0];
  const workspace = login.data.workspaces[0].id;
  const request = (path: string, options: Parameters<typeof call>[1] = {}) => call(path, { auth, workspace, ...options });
  const input = { provider: 'vercel', name: 'Vercel integration credential', token: 'vercel-fixture-credential-only' };
  const teamId = 'team_ABCdef123';
  expect((await request('/provider-accounts', { method: 'POST', body: input })).data.code).toBe('INCOMPLETE_CREDENTIALS');
  expect((await request('/provider-accounts', {
    method: 'POST', body: { ...input, accountId: 'abcdef0123456789abcdef0123456789' },
  })).response.status).toBe(400);
  const created = await request('/provider-accounts', { method: 'POST', body: { ...input, accountId: teamId } });
  expect(created.response.status, JSON.stringify(created.data)).toBe(201);
  expect(created.data.accountId).toBe(teamId);
  expect(created.data.credential.masked).toBe('••••only');
  expect(JSON.stringify(created.data)).not.toContain(input.token);

  const account = '/provider-accounts/' + created.data.id;
  const update = (body: unknown) => request(account, { method: 'PATCH', body });
  expect((await update({ provider: 'cloudflare-workers' })).response.status).toBe(400);
  expect((await update({ accountId: 'team_short' })).response.status).toBe(400);
  const corrected = await update({ accountId: teamId.toLowerCase() });
  expect(corrected.response.status).toBe(200);
  expect(corrected.data.accountId).toBe(teamId.toLowerCase());
  expect(corrected.data.credential.masked).toBe(created.data.credential.masked);

  const space = await request('/workspaces', { method: 'POST', body: { name: 'Vercel integration space', slug: 's-' + unique() } });
  expect(space.response.status).toBe(201);
  const grant = await request(account + '/share', { method: 'POST', body: { workspaceId: space.data.id, confirmTerms: true } });
  expect(grant.response.status).toBe(201);
  expect((await update({ accountId: teamId })).data.code).toBe('ACCOUNT_ID_IN_USE');
  expect((await request('/provider-accounts/' + grant.data.id, {
    method: 'PATCH', workspace: space.data.id, body: { accountId: teamId },
  })).data.code).toBe('ACCOUNT_ID_IN_USE');
  expect((await request(account + '/share/' + space.data.id, { method: 'DELETE' })).response.status).toBe(200);

  const project = await request('/projects', { method: 'POST', body: { name: 'Vercel identity protection', slug: 've-' + unique() } });
  expect(project.response.status).toBe(201);
  const target = await request('/projects/' + project.data.id + '/targets', { method: 'POST', body: { accountId: created.data.id } });
  expect(target.response.status, JSON.stringify(target.data)).toBe(201);
  expect((await update({ accountId: teamId })).data.code).toBe('ACCOUNT_ID_IN_USE');
});

test.skipIf(!enabled)('signed-in users can upload, read and remove only their own avatar', async () => {
  const db = createDatabase(database);
  const password = 'avatar-fixture-password';
  const passwordDigest = await passwordHash(password);
  const users = await Promise.all([1, 2].map(index => db.user.create({ data: {
    email: `avatar-${index}-${unique()}@deploy.test`, name: 'Avatar test', passwordHash: passwordDigest,
  } })));
  try {
    const [auth, other] = await Promise.all(users.map(async user => {
      const login = await call('/auth/login', { method: 'POST', body: { email: user.email, password } });
      return login.response.headers.getSetCookie()[0].split(';')[0];
    }));
    const path = '/auth/account/avatar';
    const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+ip1sAAAAASUVORK5CYII=', 'base64');
    expect((await call(path, { method: 'PUT', binary: png })).response.status).toBe(401);
    expect((await call(path, { method: 'PUT', binary: png, auth, sendOrigin: false })).response.status).toBe(403);
    expect((await call(path, { method: 'PUT', binary: Buffer.from('<svg/>'), auth })).response.status).toBe(400);
    const saved = await call(path, { method: 'PUT', binary: png, auth });
    expect(saved.response.status).toBe(200);
    const { avatarUrl } = saved.data;
    expect(avatarUrl).toMatch(/^\/api\/v1\/auth\/account\/avatar\?v=[a-f0-9]{64}$/);
    expect((await call('/auth/session', { auth })).data.user.avatarUrl).toBe(avatarUrl);
    expect((await call('/auth/session', { auth: other })).data.user.avatarUrl).toBeUndefined();
    expect((await call(path, { auth: other })).response.status).toBe(404);
    const image = await fetch(origin + avatarUrl, { headers: { Cookie: auth } });
    expect(image.headers.get('content-type')).toBe('image/png');
    expect(Buffer.from(await image.arrayBuffer())).toEqual(png);
    expect((await call(path, { method: 'DELETE', auth })).data.avatarUrl).toBeNull();
    expect((await call(path, { auth })).response.status).toBe(404);
  } finally {
    const userId = { in: users.map(user => user.id) };
    await db.auditLog.deleteMany({ where: { userId } });
    await db.userSession.deleteMany({ where: { userId } });
    await db.user.deleteMany({ where: { id: userId } });
    await db.$disconnect();
  }
});

test.skipIf(!enabled)('site assets use verified image types, show publicly, and preserve the other settings', async () => {
  const login = await call('/auth/login', { method: 'POST', body: {
    email: 'integration-admin@deploy.test', password: 'integration-only-strong-password',
  } });
  const auth = login.response.headers.get('set-cookie')!.split(';')[0];
  const settingsPath = '/system/site-settings';
  const logo = settingsPath + '/assets/logo';
  const icon = settingsPath + '/assets/icon';
  const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+ip1sAAAAASUVORK5CYII=', 'base64');
  try {
    expect((await call(logo, { method: 'PUT', binary: png, auth, sendOrigin: false })).response.status).toBe(403);
    expect((await call(logo, { method: 'PUT', binary: Buffer.from('<svg></svg>'), auth })).response.status).toBe(400);
    expect((await call(logo, { method: 'PUT', binary: png.subarray(0, 24), auth })).response.status).toBe(400);
    expect((await call(icon, { method: 'PUT', binary: Buffer.alloc(256 * 1024 + 1), auth })).response.status).toBe(413);
    const savedLogo = await call(logo, { method: 'PUT', binary: png, auth });
    expect(savedLogo.response.status, JSON.stringify(savedLogo.data)).toBe(200);
    const savedIcon = await call(icon, { method: 'PUT', binary: png, auth });
    expect(savedIcon.data.logoUrl).toBe(savedLogo.data.logoUrl);
    expect(savedIcon.data.iconUrl).toMatch(/\/assets\/icon\?v=/);
    for (const url of [savedIcon.data.logoUrl, savedIcon.data.iconUrl]) {
      const image = await fetch(origin + url);
      expect(image.status).toBe(200);
      expect(image.headers.get('content-type')).toBe('image/png');
      expect(image.headers.get('x-content-type-options')).toBe('nosniff');
      expect(Buffer.from(await image.arrayBuffer())).toEqual(png);
    }
    const { title, subtitle, copyrightText } = savedIcon.data;
    const sameText = await call(settingsPath, { method: 'PUT', body: { title, subtitle, copyrightText }, auth });
    expect(sameText.data.iconUrl).toBe(savedIcon.data.iconUrl);
    const removed = await call(logo, { method: 'DELETE', auth });
    expect(removed.data.logoUrl).toBeUndefined();
    expect(removed.data.iconUrl).toBe(savedIcon.data.iconUrl);
    expect((await fetch(origin + savedIcon.data.logoUrl)).status).toBe(404);
  } finally {
    await call(logo, { method: 'DELETE', auth });
    await call(icon, { method: 'DELETE', auth });
  }
});

test.skipIf(!enabled)('real HTTP sessions, scoped access, immutable upload, and durable idempotent batch', async () => {
  const openapi = await (await fetch(origin + '/api/docs-json')).json();
  expect(openapi.paths['/api/v1/uploads/{id}/content'].put.requestBody.content['application/octet-stream'].schema.format).toBe('binary');
  expect(openapi.paths['/api/v1/projects/{id}/deployments'].post.requestBody.content['application/json'].schema.required).toContain('versionId');
  const login = await call('/auth/login', { method: 'POST', body: {
    email: 'integration-admin@deploy.test', password: 'integration-only-strong-password',
  } });
  expect(login.response.status, JSON.stringify(login.data)).toBe(201);
  cookie = login.response.headers.get('set-cookie')!.split(';')[0];
  workspace = login.data.workspaces[0].id;
  expect(login.response.headers.get('set-cookie')).toContain('HttpOnly');
  const badOrigin = await call('/projects', { method: 'POST', body: { name: 'blocked', slug: 'blocked' }, sendOrigin: false });
  expect(badOrigin.response.status).toBe(403);

  const space = await call('/workspaces', { method: 'POST', body: { name: 'Integration space', slug: 's-' + unique() } });
  expect(space.response.status).toBe(201);
  const project = await call('/projects', { method: 'POST', body: { name: 'Test project', slug: 'p-' + unique(), description: 'Keep my description' } });
  expect(project.response.status, JSON.stringify(project.data)).toBe(201);
  const privateId = project.data.id;
  expect((await call('/projects/' + privateId, { workspace: space.data.id })).response.status).toBe(404);
  const changed = await call('/projects/' + privateId, { method: 'PATCH', body: { name: 'Renamed' } });
  expect(changed.data.description).toBe('Keep my description');
  const report = await call('/projects/' + privateId + '/reports', { method: 'POST', body: { reason: 'Synthetic content review fixture' } });
  expect(report.response.status).toBe(201);
  const resolved = await call('/project-reports/' + report.data.id, { method: 'PATCH', body: { status: 'CLOSED', resolution: 'Reviewed in test' } });
  expect(resolved.data.status).toBe('CLOSED');


  const account = await call('/provider-accounts', { method: 'POST', body: {
    name: 'Integration credential', provider: 'cloudflare-workers',
    accountId: 'abcdef0123456789abcdef0123456789', token: 'test-fixture-credential-only',
  } });
  expect(account.response.status).toBe(201);
  expect(JSON.stringify(account.data)).not.toContain('test-fixture-credential-only');
  expect(account.data.credential.masked).toContain('only');
  const share = await call('/provider-accounts/' + account.data.id + '/share', { method: 'POST', body: { workspaceId: space.data.id, confirmTerms: true } });
  expect(share.response.status, JSON.stringify(share.data)).toBe(201);
  expect(share.data.id).not.toBe(account.data.id);
  const differentAccountId = { accountId: '1234567890abcdef1234567890abcdef' };
  const sharedEdit = await call('/provider-accounts/' + account.data.id, { method: 'PATCH', body: differentAccountId });
  expect(sharedEdit.response.status).toBe(409);
  const recipient = await call('/provider-accounts', { workspace: space.data.id });
  expect(recipient.data.items.map((item: { id: string }) => item.id)).toContain(share.data.id);
  const localDb = createDatabase(database);
  try {
    await localDb.providerQuotaSnapshot.createMany({ data: [account.data.id, share.data.id].map(accountId => ({
      accountId, metric: 'project-usage', source: 'PROVIDER_API', used: 8,
    })) });
  } finally { await localDb.$disconnect(); }
  const configured = await call('/provider-accounts/' + account.data.id + '/quota', { method: 'PATCH', body: { metric: 'project-usage', limit: 12 } });
  expect(configured.response.status).toBe(200);
  const usage = await call('/provider-accounts/usage');
  expect(usage.response.status, JSON.stringify(usage.data)).toBe(200);
  expect(usage.data.items).toContainEqual(expect.objectContaining({ id: account.data.id, scope: 'ACCOUNT', published: 0,
    remoteUsed: 8, limit: 12, limitSource: 'ADMIN_CONFIG', remaining: 4, observedAt: expect.any(String) }));
  expect(JSON.stringify(usage.data)).not.toMatch(/"(credential|ciphertext|accountId)":/);
  const sharedUsage = await call('/provider-accounts/usage', { workspace: space.data.id });
  expect(sharedUsage.data.items).toEqual([expect.objectContaining({ id: share.data.id, scope: 'WORKSPACE',
    remoteUsed: null, limit: null, remaining: null, observedAt: null })]);
  expect((await call('/provider-accounts/' + share.data.id + '/usage/refresh', { method: 'POST', workspace: space.data.id })).data.code)
    .toBe('SHARED_ACCOUNT');
  const remote = await call('/provider-accounts/' + share.data.id + '/remote-projects', { workspace: space.data.id });
  expect(remote.data.items).toEqual([]);
  const revoked = await call('/provider-accounts/' + account.data.id + '/share/' + space.data.id, { method: 'DELETE' });
  expect(revoked.response.status).toBe(200);
  expect((await call('/provider-accounts', { workspace: space.data.id })).data.items).toEqual([]);


  const bytes = Buffer.from('<!doctype html><title>Integration</title><p>版本一</p>');
  const upload = await call('/uploads', { method: 'POST', body: { filename: 'version-1.html', size: bytes.length } });
  expect(upload.response.status).toBe(201);
  expect((await call('/uploads/' + upload.data.id + '/content', { method: 'PUT', binary: bytes })).response.status).toBe(200);
  const [finished, repeated] = await Promise.all(Array.from({ length: 2 }, () =>
    call('/uploads/' + upload.data.id + '/complete', { method: 'POST', body: {} })));
  expect(finished.response.status, JSON.stringify(finished.data)).toBe(201);
  expect(repeated.response.status, JSON.stringify(repeated.data)).toBe(201);
  expect(repeated.data.id).toBe(finished.data.id);
  const release = await call('/projects/' + privateId + '/versions', { method: 'POST', body: { artifactId: finished.data.id } });
  expect(release.response.status, JSON.stringify(release.data)).toBe(201);
  expect(release.data.number).toBe(1);
  const copied = await call('/projects/' + privateId + '/copy', {
    method: 'POST', body: { name: 'Copied version', slug: 'p-' + unique(), includeVersions: true },
  });
  expect(copied.response.status, JSON.stringify(copied.data)).toBe(201);
  const copyVersions = await call('/projects/' + copied.data.id + '/versions');
  expect(copyVersions.data.items[0].artifactId).toBe(finished.data.id);
  expect((await call('/projects/' + copied.data.id + '/targets')).data.items).toEqual([]);

  const downloaded = await call('/versions/' + release.data.id + '/download');
  expect(downloaded.data).toBe(bytes.toString('utf8'));
  expect(downloaded.response.headers.get('content-disposition')).toContain('attachment');
  const signed = await call('/versions/' + release.data.id + '/download-link', { method: 'POST' });
  expect(signed.response.status).toBe(201);
  expect(await (await fetch(origin + signed.data.url)).text()).toBe(bytes.toString('utf8'));
  expect((await fetch(origin + signed.data.url + 'changed')).status).toBe(404);

  expect((await call('/versions/' + release.data.id, { workspace: space.data.id })).response.status).toBe(404);

  const target = await call('/projects/' + privateId + '/targets', { method: 'POST', body: { accountId: account.data.id } });
  expect(target.response.status, JSON.stringify(target.data)).toBe(201);
  const boundEdit = await call('/provider-accounts/' + account.data.id, { method: 'PATCH', body: differentAccountId });
  expect(boundEdit.response.status).toBe(409);
  const request = { versionId: release.data.id, targetIds: [target.data.id] };
  const idempotency = unique();
  const batchPath = '/projects/' + privateId + '/deployments';
  const quotaPath = '/provider-accounts/' + account.data.id + '/quota';
  expect((await call(quotaPath, { method: 'PATCH', body: { metric: 'max-file-bytes', limit: 1 } })).response.status).toBe(200);
  expect((await call(batchPath, { method: 'POST', body: request, idempotency })).data.code).toBe('QUOTA_EXCEEDED');
  expect((await call(quotaPath, { method: 'PATCH', body: { metric: 'max-file-bytes', limit: 1000 } })).response.status).toBe(200);
  const batch = await call(batchPath, { method: 'POST', body: request, idempotency });
  expect(batch.response.status, JSON.stringify(batch.data)).toBe(201);
  expect(batch.data.deployments[0].status).toBe('QUEUED');
  expect((await call(batchPath, { method: 'POST', body: request, idempotency })).data.id).toBe(batch.data.id);
  expect((await call(batchPath, { method: 'POST', body: { ...request, mode: 'PREVIEW' }, idempotency })).response.status).toBe(409);
  expect((await call(batchPath, { method: 'POST', body: request })).response.status).toBe(409);
  expect((await call('/versions/' + release.data.id, { method: 'DELETE' })).response.status).toBe(409);

  vi.stubEnv('DATABASE_URL', database!);
  vi.stubEnv('APP_KEY', Buffer.alloc(32, 7).toString('base64'));
  vi.stubEnv('STORAGE_DRIVER', 'local');
  vi.stubEnv('STORAGE_ROOT', storage!);
  const { DeploymentRunner } = await import('../apps/deployment-worker/src/release.ts');
  const { ProviderError } = await import('../packages/provider-sdk/src/index.ts');
  const deploymentId = batch.data.deployments[0].id;
  const receipt = {
    status: 'SUCCESS' as const,
    remoteProjectId: 'fixture-project-' + deploymentId, remoteDeploymentId: 'fixture-remote-' + deploymentId,
    remoteVersionId: 'fixture-version', url: 'https://fixture.workers.dev/',
  };
  let writes = 0;
  let reads = 0;
  let preflightAttempts = 0;
  const fake: HostingProvider = {
    id: 'cloudflare-workers',
    capabilities: { production: true, preview: false, history: true, import: false, domains: false, nativeRollback: false },
    test: async () => ({ ok: true }),
    listProjects: async () => [],
    deploy: async input => {
      preflightAttempts++;
      if (preflightAttempts === 1) throw new ProviderError('UNAVAILABLE', 'transient preflight read failure');
      await input.beforeRemoteWrite?.();
      writes++;
      await input.checkpoint?.(receipt);
      throw new ProviderError('UNKNOWN_RESULT', 'provider received the request but the response was lost');
    },
    reconcile: async input => {
      reads++;
      expect(input.remoteDeploymentId).toBe(receipt.remoteDeploymentId);
      return receipt;
    },
  };
  const customHost = 'release-' + unique() + '.example.com';
  const probed: string[] = [];
  const runner = new DeploymentRunner(() => fake, async url => {
    probed.push(url.hostname);
    return { status: url.hostname === customHost ? 200 : 522, body: bytes };
  });
  try {
    await runner.db.domain.create({ data: { workspaceId: workspace, targetId: target.data.id, hostname: customHost, status: 'ACTIVE' } });
    await Promise.all([runner.process({ deploymentId, generation: 1 }), runner.process({ deploymentId, generation: 1 })]);
    const queued = await runner.db.deployment.findUniqueOrThrow({ where: { id: deploymentId } });
    expect(queued.status).toBe('QUEUED');
    expect(queued.writeStarted).toBe(false);
    expect(writes).toBe(0);
    await runner.db.deployment.update({ where: { id: deploymentId }, data: { nextRunAt: new Date() } });

    await runner.process({ deploymentId, generation: 2 });
    const unknown = await runner.db.deployment.findUniqueOrThrow({ where: { id: deploymentId } });
    expect(unknown.status).toBe('UNKNOWN');
    expect(writes).toBe(1);
    expect(unknown.remoteDeploymentId).toBe(receipt.remoteDeploymentId);
    expect(unknown.generation).toBe(3);
    await runner.db.deployment.update({ where: { id: deploymentId }, data: { nextRunAt: new Date() } });
    await runner.process({ deploymentId, generation: 3 });
    const verified = await call('/deployments/' + deploymentId);
    expect(reads).toBe(1);
    expect(writes).toBe(1);
    expect(verified.data.status).toBe('SUCCESS');
    expect(verified.data.url).toBe(`https://${customHost}/`);
    expect(probed).toEqual(['fixture.workers.dev', customHost]);
    expect(verified.data.remoteVersionId).toBe(receipt.remoteVersionId);
    expect(verified.data.remoteDeploymentId).toBe(receipt.remoteDeploymentId);
    const updated = await call('/targets/' + target.data.id);
    expect(updated.data.currentVersionId).toBe(release.data.id);
    const logs = await call('/deployments/' + deploymentId + '/logs');
    expect(logs.data.items.some((line: { stage: string }) => line.stage === 'VERIFYING')).toBe(true);
    expect(JSON.stringify(logs.data)).not.toContain('test-fixture-credential-only');
  } finally {
    await runner.db.$disconnect();
    vi.unstubAllEnvs();
  }

  const archivePath = '/projects/' + privateId + '/github-archive';
  const archiveInput = { versionId: release.data.id, owner: 'synthetic-org', ownerType: 'ORG', repository: 'synthetic-site',
    token: 'github_pat_synthetic_fixture', confirmed: true };
  expect((await call(archivePath)).data).toEqual({ archive: null });
  expect((await call(archivePath, { workspace: space.data.id })).response.status).toBe(404);
  expect((await call(archivePath, { method: 'POST', body: { ...archiveInput, visibility: 'PUBLIC' } })).response.status).toBe(400);
  expect((await call(archivePath, { method: 'POST', body: { ...archiveInput, versionId: copyVersions.data.items[0].id } })).response.status).toBe(404);
  const archiveApiToken = await call('/api-tokens', { method: 'POST', body: { name: 'Archive permission fixture', scopes: ['artifacts:read'] } });
  expect((await call(archivePath, { method: 'POST', auth: 'Bearer ' + archiveApiToken.data.token, body: archiveInput })).data.code).toBe('GITHUB_ARCHIVE_FORBIDDEN');

  const destinationAccount = await call('/provider-accounts', { method: 'POST', body: {
    name: 'Migration integration destination', provider: 'cloudflare-pages', accountId: '99999999999999999999999999999999', token: 'fake-pages-fixture-only',
  } });
  const destination = await call('/projects/' + privateId + '/targets', { method: 'POST', body: { accountId: destinationAccount.data.id } });
  expect(destination.response.status, JSON.stringify(destination.data)).toBe(201);
  const migrationPath = '/projects/' + privateId + '/migrations';
  const migrationInput = { fromTargetId: target.data.id, toTargetId: destination.data.id, versionId: release.data.id };
  const migrationKey = randomUUID();
  const migration = await call(migrationPath, { method: 'POST', body: migrationInput, idempotency: migrationKey });
  expect(migration.response.status, JSON.stringify(migration.data)).toBe(201);
  expect(migration.data).toMatchObject({ status: 'QUEUED', versionId: release.data.id, oldUrl: `https://${customHost}/` });
  expect((await call(migrationPath, { method: 'POST', body: migrationInput, idempotency: migrationKey })).data.id).toBe(migration.data.id);
  expect((await call(migrationPath, { workspace: space.data.id })).response.status).toBe(404);
  const completePath = migrationPath + '/' + migration.data.id + '/complete';
  expect((await call(completePath, { method: 'POST', body: { confirm: true } })).data.code).toBe('MIGRATION_NOT_VERIFIED');
  const migrationDb = createDatabase(database);
  const movedHost = 'move-' + unique() + '.example.com';
  try {
    await migrationDb.$transaction([
      migrationDb.deployment.update({ where: { id: migration.data.deploymentId }, data: {
        status: 'SUCCESS', finishedAt: new Date(), verifiedAt: new Date(), url: 'https://fixture.pages.dev/',
      } }),
      migrationDb.deploymentTarget.update({ where: { id: destination.data.id }, data: {
        currentDeploymentId: migration.data.deploymentId, currentVersionId: release.data.id, url: 'https://fixture.pages.dev/',
      } }),
    ]);
    expect((await call(migrationPath)).data.items[0]).toMatchObject({ status: 'READY', url: 'https://fixture.pages.dev/' });
    await migrationDb.deploymentTarget.update({ where: { id: destination.data.id }, data: { currentDeploymentId: null } });
    expect((await call(migrationPath)).data.items[0]).toMatchObject({ status: 'OUTDATED', url: null });
    await migrationDb.deploymentTarget.update({ where: { id: destination.data.id }, data: { currentDeploymentId: migration.data.deploymentId } });
    const confirmation = { confirm: true, hostname: movedHost, confirmHostname: movedHost };
    expect((await call(completePath, { method: 'POST', body: confirmation })).data.code).toBe('MIGRATION_DOMAIN_NOT_VERIFIED');
    await migrationDb.domain.create({ data: { workspaceId: workspace, targetId: destination.data.id, hostname: movedHost,
      status: 'ACTIVE', dnsStatus: 'ACTIVE', tlsStatus: 'ACTIVE', verifiedAt: new Date() } });
    expect((await call(completePath, { method: 'POST', body: confirmation })).data).toMatchObject({ status: 'COMPLETE', domainHostname: movedHost });
    expect((await call('/targets/' + target.data.id)).data.currentDeploymentId).toBe(deploymentId);
  } finally { await migrationDb.$disconnect(); }

  const secondTarget = await call('/projects/' + privateId + '/targets', { method: 'POST', body: { accountId: account.data.id, name: 'cancel-' + unique() } });
  expect(secondTarget.response.status).toBe(201);
  const queuedAgain = await call(batchPath, { method: 'POST', body: { versionId: release.data.id, targetIds: [secondTarget.data.id] } });
  expect(queuedAgain.response.status).toBe(201);
  const canceled = await call('/deployments/' + queuedAgain.data.deployments[0].id + '/cancel', { method: 'POST' });
  expect(canceled.data.status).toBe('CANCELED');
  const platformTaskList = await call('/platform/tasks');
  expect(platformTaskList.response.status, JSON.stringify(platformTaskList.data)).toBe(200);
  expect(platformTaskList.data.recent).toContainEqual(expect.objectContaining({ id: queuedAgain.data.deployments[0].id, status: 'CANCELED',
    project: expect.objectContaining({ name: 'Renamed' }) }));
  const fixtureEmail = `member-${unique()}@deploy.test`;
  const memberLoginBody = { email: fixtureEmail, password: 'member-integration-strong-password' };
  const member = await call('/members', { method: 'POST', body: { ...memberLoginBody, role: 'VIEWER' } });
  const memberLogin = await call('/auth/login', { method: 'POST', body: memberLoginBody });
  expect(memberLogin.response.status).toBe(201);
  const memberAuth = memberLogin.response.headers.get('set-cookie')!.split(';')[0];
  expect((await call('/platform/users', { auth: memberAuth })).response.status).toBe(403);
  expect((await call('/platform/users?search=' + encodeURIComponent(fixtureEmail))).data.items).toEqual([
    expect.objectContaining({ id: member.data.id, active: true, email: fixtureEmail }),
  ]);
  const accountPath = '/platform/users/' + member.data.id;
  expect((await call(accountPath, { method: 'PATCH', body: { active: false, confirmEmail: 'wrong@deploy.test' } })).response.status).toBe(400);
  expect((await call(accountPath, { method: 'PATCH', body: { active: false, confirmEmail: fixtureEmail } })).data.active).toBe(false);
  expect((await call('/auth/session', { auth: memberAuth })).response.status).toBe(401);
  expect((await call(accountPath, { method: 'PATCH', body: { active: true, confirmEmail: fixtureEmail } })).data.active).toBe(true);
  const token = await call('/api-tokens', { method: 'POST', body: { name: 'Read integration', scopes: ['projects:read'] } });
  expect(token.response.status).toBe(201);
  bearer = 'Bearer ' + token.data.token;
  expect((await call('/projects/' + privateId, { auth: bearer })).response.status).toBe(200);
  expect((await call('/projects/' + privateId, { method: 'PATCH', body: { name: 'blocked' }, auth: bearer })).response.status).toBe(403);
  expect((await call('/projects/' + privateId, { workspace: space.data.id, auth: bearer })).response.status).toBe(404);
  expect((await call('/api-tokens/' + token.data.id, { method: 'DELETE' })).response.status).toBe(200);
  expect((await call('/projects/' + privateId, { auth: bearer })).response.status).toBe(401);
  expect((await call('/auth/logout', { method: 'POST' })).response.status).toBe(201);
  expect((await call('/projects/' + privateId)).response.status).toBe(401);
}, 25000);

test.skipIf(!enabled)('unified publishing uses stable paths, eligible versions and an isolated console mount', async () => {
  const login = await call('/auth/login', { method: 'POST', body: {
    email: 'integration-admin@deploy.test', password: 'integration-only-strong-password',
  } });
  expect(login.response.status, JSON.stringify(login.data)).toBe(201);
  const auth = login.response.headers.get('set-cookie')!.split(';')[0];
  const workspaceId = login.data.workspaces[0].id;
  const request = (path: string, options: Parameters<typeof call>[1] = {}) => call(path, { auth, workspace: workspaceId, ...options });
  const v1 = process.env.TEST_PUBLIC_SITE_HTML ? await readFile(process.env.TEST_PUBLIC_SITE_HTML) :
    Buffer.from('<!doctype html><title>Published test project</title><main>first version</main>');
  const v2 = Buffer.from('<!doctype html><title>Published test project</title><main>second version</main>');
  const project = (await request('/projects', { method: 'POST', body: { name: 'Unified publishing fixture', slug: 'unified-' + unique() } })).data;
  const projectPath = '/projects/' + project.id;
  const settings = '/system/publishing-domain';
  const pathRule = '/system/publishing-path-rule';
  const account = (await request('/provider-accounts', { method: 'POST', body: {
    provider: 'vercel', name: 'Unified publishing fixture account', accountId: 'team_fixtureUnified', token: 'synthetic-unified-fixture-token',
  } })).data;
  const target = (await request(projectPath + '/targets', { method: 'POST', body: { accountId: account.id } })).data;
  const db = createDatabase(database);
  const submit = (versionId: string, mode: 'PRODUCTION' | 'PREVIEW', publicPath?: string) => request(projectPath + '/deployments', {
    method: 'POST', idempotency: unique(), body: { versionId, targetIds: [target.id], mode, publicPath },
  });
  async function upload(binary: Buffer) {
    const session = (await request('/uploads', { method: 'POST', body: { filename: 'site.html', size: binary.length } })).data;
    expect((await request('/uploads/' + session.id + '/content', { method: 'PUT', binary })).response.ok).toBe(true);
    const artifact = (await request('/uploads/' + session.id + '/complete', { method: 'POST' })).data;
    const version = await request(projectPath + '/versions', { method: 'POST', body: { artifactId: artifact.id } });
    expect(version.response.status).toBe(201);
    return version.data.id as string;
  }
  async function confirmFixture(deploymentId: string) {
    const now = new Date();
    await db.deployment.update({ where: { id: deploymentId }, data: { status: 'SUCCESS', finishedAt: now, verifiedAt: now } });
  }
  function withHost(url: string, host: string) {
    return new Promise<{ status?: number; headers: Readonly<Record<string, unknown>>; bytes: Buffer }>((resolve, reject) => {
      httpGet(url, { headers: { Host: host } }, async response => {
        try {
          const chunks: Buffer[] = [];
          for await (const chunk of response) chunks.push(chunk);
          resolve({ status: response.statusCode, headers: response.headers, bytes: Buffer.concat(chunks) });
        } catch (error) { reject(error); }
      }).on('error', reject);
    });
  }
  try {
    const originalSettings = (await request(settings)).data;
    expect((await request(pathRule)).data).toEqual({ length: 5, alphabet: 'alphanumeric' });
    expect((await request(pathRule, { method: 'PUT', body: { length: 2, alphabet: 'digits' } })).response.status).toBe(400);
    expect((await request(settings, { method: 'PUT', body: { hostname: null } })).response.status).toBe(200);
    const versionOne = await upload(v1);
    const versionTwo = await upload(v2);
    const preview = await submit(versionTwo, 'PREVIEW');
    expect(preview.response.status).toBe(201);
    await confirmFixture(preview.data.deployments[0].id);
    expect((await request(projectPath + '/public-link')).data.path).toBeNull();
    const first = await submit(versionOne, 'PRODUCTION');
    expect(first.response.status, JSON.stringify(first.data)).toBe(201);
    const initial = (await request(projectPath + '/public-link')).data;
    expect(initial.path).toMatch(/^[a-z0-9]{5}$/);
    expect(initial.url).toBe(origin + '/' + initial.path + '/');
    expect(initial.version).toBeNull();
    expect((await fetch(initial.url)).status).toBe(404);

    await confirmFixture(first.data.deployments[0].id);
    const response = await fetch(initial.url);
    expect(response.status).toBe(200);
    expect(response.headers.get('content-security-policy')).toContain('sandbox allow-scripts');
    expect(response.headers.get('content-security-policy')).not.toContain('allow-same-origin');
    expect(response.headers.get('set-cookie')).toBeNull();
    expect(Buffer.from(await response.arrayBuffer())).toEqual(v1);
    const partial = await fetch(initial.url, { headers: { Range: 'bytes=3-6' } });
    expect(partial.status).toBe(206);
    expect(Buffer.from(await partial.arrayBuffer())).toEqual(v1.subarray(3, 7));
    expect((await fetch(initial.url, { method: 'HEAD', headers: { 'If-None-Match': response.headers.get('etag')! } })).status).toBe(304);

    const second = await submit(versionTwo, 'PRODUCTION');
    expect(second.response.status).toBe(201);
    expect(Buffer.from(await (await fetch(initial.url)).arrayBuffer())).toEqual(v1);
    await confirmFixture(second.data.deployments[0].id);
    expect(Buffer.from(await (await fetch(initial.url)).arrayBuffer())).toEqual(v2);
    const rolledBack = await submit(versionOne, 'PRODUCTION');
    expect(rolledBack.response.status).toBe(201);
    await confirmFixture(rolledBack.data.deployments[0].id);
    expect(Buffer.from(await (await fetch(initial.url)).arrayBuffer())).toEqual(v1);

    const renamed = 'light-' + unique();
    const rename = await request(projectPath + '/public-link', { method: 'PUT', body: { path: renamed, redirectOld: true } });
    expect(rename.data).toMatchObject({ path: renamed, version: 1 });
    const old = await fetch(initial.url + '?from=old', { redirect: 'manual' });
    expect(old.status).toBe(307);
    expect(old.headers.get('location')).toBe('/p/' + renamed + '/?from=old');
    const another = (await request('/projects', { method: 'POST', body: { name: 'Conflicting path fixture', slug: 'conflict-' + unique() } })).data;
    const collision = await request('/projects/' + another.id + '/public-link', { method: 'PUT', body: { path: renamed } });
    expect(collision.data.code).toBe('PUBLIC_PATH_IN_USE');

    const domain = 'demo.example.com';
    expect((await request(settings, { method: 'PUT', body: { hostname: domain } })).response.status).toBe(200);
    expect((await request(projectPath + '/public-link')).data.url).toBe('https://' + domain + '/' + renamed + '/');
    const publicEndpoint = origin + '/__published/' + renamed + '/';
    expect((await fetch(publicEndpoint)).status).toBe(404);
    const direct = await withHost(publicEndpoint, domain);
    expect(direct.status).toBe(200);
    expect(direct.headers['content-security-policy']).toBeUndefined();
    expect(direct.bytes).toEqual(v1);
    expect((await withHost(origin + '/__published/api/v1/auth/session', domain)).status).toBe(404);
    expect((await fetch(rename.data.url)).headers.get('content-security-policy')).toContain('sandbox');
    expect((await request(settings, { method: 'PUT', body: { hostname: null } })).response.ok).toBe(true);
    const rule = { length: 6, alphabet: 'digits' };
    const saveRule = (applyToExisting: boolean) => request(pathRule, { method: 'PUT', body: { ...rule, applyToExisting } });
    expect((await saveRule(false)).data).toEqual({ ...rule, updated: 0 });
    expect((await request(projectPath + '/public-link')).data.path).toBe(renamed);
    const fresh = await request('/projects/' + another.id + '/public-link', { method: 'PUT', body: {} });
    expect(fresh.data.path).toMatch(/^\d{6}$/);
    const migrated = await saveRule(true);
    expect(migrated.data.updated).toBeGreaterThanOrEqual(1);
    const current = (await request(projectPath + '/public-link')).data;
    expect(current.path).toMatch(/^\d{6}$/);
    expect(current.url).toBe(origin + '/' + current.path + '/');
    expect(current.path).not.toBe(fresh.data.path);
    const deep = await fetch(rename.data.url + 'assets/icon.png?v=1', { redirect: 'manual' });
    expect(deep.status).toBe(307);
    expect(deep.headers.get('location')).toBe('/' + current.path + '/assets/icon.png?v=1');
    const throughOld = await fetch(rename.data.url);
    expect(throughOld.url).toBe(current.url);
    expect(throughOld.headers.get('content-security-policy')).toContain('sandbox allow-scripts');
    expect(Buffer.from(await throughOld.arrayBuffer())).toEqual(v1);
    expect((await saveRule(true)).data.updated).toBe(0);
    expect((await request('/projects/' + another.id + '/public-link')).data.path).toBe(fresh.data.path);
    expect((await request(settings, { method: 'PUT', body: { hostname: originalSettings.hostname } })).response.status).toBe(200);
  } finally {
    await db.systemSetting.deleteMany({ where: { key: 'publishing.path-rule' } });
    await db.$disconnect();
  }
}, 30000);
