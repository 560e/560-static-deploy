import { afterAll, beforeAll, expect, test } from 'vitest';
import { spawn, type ChildProcess } from 'node:child_process';
import { createHash, generateKeyPairSync, randomBytes, randomUUID, sign } from 'node:crypto';
import { once } from 'node:events';
import { mkdtemp, rm } from 'node:fs/promises';
import { createServer, type Server } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { text } from 'node:stream/consumers';
import { setTimeout as sleep } from 'node:timers/promises';
import { createDatabase } from '../packages/database/src/index.ts';
import { passwordHash } from '../packages/security/src/index.ts';

const database = process.env.TEST_DATABASE_URL;
const redis = process.env.TEST_REDIS_URL;
const enabled = Boolean(database && redis);
const port = Number(process.env.TEST_SSO_API_PORT ?? '45630');
const origin = 'http://127.0.0.1:' + port;
const api = origin + '/api/v1';
const redirectUri = api + '/auth/sso/callback';
const clientId = 'sso-fixture-client';
const clientSecret = 'sso-fixture-secret';
const provider = 'wechat-identity';
const sessionCookie = 'deploy560_session';
const password = 'local-fixture-password';
const fixtureName = 'sso-' + randomUUID().slice(0, 8);
const email = fixtureName + '@deploy.test';
type IdentityClaims = { nonce?: string; sub?: string; email?: string };
type TokenFixture = { claims?: IdentityClaims; invalidSignature?: boolean };
const codes = new Map<string, TokenFixture & { challenge: string; nonce: string }>();
const qrTransactions = new Map<string, {
  state: string; browser: string; challenge: string; status: string; sub?: string; code?: string;
}>();
let issuer = '';
let issuerServer: Server | undefined;
let exchanges = 0;
let server: ChildProcess | undefined;
let storage: string | undefined;

async function startIssuer() {
  const { privateKey, publicKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
  const kid = 'fixture-key';
  const jwk = { ...publicKey.export({ format: 'jwk' }), kid, alg: 'RS256', use: 'sig' };
  issuerServer = createServer(async (req, res) => {
    const json = (status: number, body: unknown) => res.writeHead(status, { 'Content-Type': 'application/json' }).end(JSON.stringify(body));
    const url = new URL(req.url ?? '/', issuer);
    const params = url.searchParams;
    const path = '/wechat-prod/oauth';
    if (url.pathname === '/api/get-app-login' && params.get('clientId') === clientId && params.get('redirectUri') === redirectUri) {
      return json(200, { status: 'ok', data: { name: 'fixture-app', providers: [{ name: provider, canSignIn: true,
        provider: { name: provider, type: 'Custom', clientId: 'adapter-client', scopes: 'profile', enablePkce: true,
          customAuthUrl: issuer + path + '/authorize' } }] } });
    }
    if (url.pathname === path + '/authorize' && params.get('client_id') === 'adapter-client' &&
        params.get('redirect_uri') === issuer + '/callback' && params.get('code_challenge_method') === 'S256') {
      const tx = randomBytes(32).toString('base64url');
      const browser = randomBytes(32).toString('base64url');
      qrTransactions.set(tx, { state: params.get('state')!, browser, challenge: params.get('code_challenge')!, status: 'waiting' });
      return res.writeHead(303, { Location: path + '/login?tx=' + tx, 'Set-Cookie': '__Host-wx_sso_prod_' + tx + '=' + browser + '; Secure; HttpOnly; Path=/' }).end();
    }
    if (url.pathname.startsWith(path + '/')) {
      const tx = (req.method === 'POST' ? new URLSearchParams(await text(req)) : params).get('tx') ?? '';
      const record = qrTransactions.get(tx);
      if (!record || req.headers.cookie !== '__Host-wx_sso_prod_' + tx + '=' + record.browser || record.status === 'expired') return json(404, {});
      if (url.pathname === path + '/login') return res.writeHead(200, { 'Content-Type': 'text/html' }).end(
        '<img alt="微信公众号登录二维码" src="https://mp.weixin.qq.com/cgi-bin/showqrcode?ticket=fixture-qr">');
      if (req.headers.origin !== issuer) return json(403, {});
      if (url.pathname === path + '/scan/status') return json(200, { status: record.status });
      if (url.pathname === path + '/scan/finish' && record.status === 'scanned' && !record.code) {
        record.code = randomUUID();
        return res.writeHead(303, { Location: issuer + '/callback?' + new URLSearchParams({ code: record.code, state: record.state }) }).end();
      }
      return json(409, {});
    }
    if (url.pathname === '/api/login' && req.method === 'POST') {
      const body = JSON.parse(await text(req));
      const record = [...qrTransactions.values()].find(record => record.code && record.code === body.code);
      const state = record && new URLSearchParams(Buffer.from(record.state, 'base64').toString());
      if (!record || !state || params.get('clientId') !== clientId || params.get('redirectUri') !== redirectUri ||
        params.get('state') !== state.get('state') || params.get('nonce') !== state.get('nonce') ||
        params.get('code_challenge') !== state.get('code_challenge') || body.application !== state.get('application') ||
        body.provider !== state.get('provider') || body.method !== state.get('method') || body.redirectUri !== issuer + '/callback' ||
        body.callbackState !== record.state ||
        createHash('sha256').update(String(body.codeVerifier)).digest('base64url') !== record.challenge) return json(400, {});
      record.code = undefined;
      const authorizationCode = randomUUID();
      codes.set(authorizationCode, { challenge: params.get('code_challenge')!, nonce: params.get('nonce')!, claims: { sub: record.sub } });
      return json(200, { status: 'ok', data: authorizationCode });
    }
    if (req.method === 'GET' && req.url === '/.well-known/openid-configuration') {
      return json(200, {
        issuer, authorization_endpoint: issuer + '/login/oauth/authorize', token_endpoint: issuer + '/api/login/oauth/access_token',
        jwks_uri: issuer + '/.well-known/jwks', response_types_supported: ['code'], subject_types_supported: ['public'],
        id_token_signing_alg_values_supported: ['RS256'], token_endpoint_auth_methods_supported: ['client_secret_post'],
        code_challenge_methods_supported: ['S256'], scopes_supported: ['openid'],
      });
    }
    if (req.method === 'GET' && req.url === '/.well-known/jwks') return json(200, { keys: [jwk] });
    if (req.method !== 'POST' || req.url !== '/api/login/oauth/access_token') return json(404, {});

    exchanges++;
    const form = new URLSearchParams(await text(req));
    if (!req.headers['content-type']?.startsWith('application/x-www-form-urlencoded') || req.headers.authorization ||
      form.get('client_id') !== clientId || form.get('client_secret') !== clientSecret ||
      form.get('grant_type') !== 'authorization_code' || form.get('redirect_uri') !== redirectUri) {
      return json(400, { error: 'invalid_request' });
    }
    const code = form.get('code') ?? '';
    const exchange = codes.get(code);
    const verifier = form.get('code_verifier') ?? '';
    if (!exchange || !/^[A-Za-z0-9._~-]{43,128}$/.test(verifier) ||
      createHash('sha256').update(verifier).digest('base64url') !== exchange.challenge) {
      return json(400, { error: 'invalid_grant' });
    }
    codes.delete(code);
    const now = Math.floor(Date.now() / 1000);
    const encode = (value: unknown) => Buffer.from(JSON.stringify(value)).toString('base64url');
    const signingInput = encode({ alg: 'RS256', kid }) + '.' + encode({
      iss: issuer, sub: 'wechat-' + fixtureName, aud: clientId, nonce: exchange.nonce, iat: now, exp: now + 300,
      email, email_verified: true, roles: ['ADMIN'], ...exchange.claims,
    });
    const signature = sign('RSA-SHA256', Buffer.from(signingInput), privateKey);
    if (exchange.invalidSignature) signature[0] ^= 1;
    return json(200, {
      token_type: 'Bearer', access_token: 'fixture-access-token', expires_in: 300,
      id_token: signingInput + '.' + signature.toString('base64url'),
    });
  });
  issuerServer.listen(0, '127.0.0.1');
  await once(issuerServer, 'listening');
  const address = issuerServer.address();
  if (!address || typeof address === 'string') throw new Error('Could not resolve fixture issuer port');
  issuer = 'http://127.0.0.1:' + address.port;
}

function request(path: string, options: { body?: unknown; cookie?: string; requestOrigin?: string; method?: string } = {}) {
  const { body, cookie, requestOrigin = body === undefined ? '' : origin } = options;
  const headers = new Headers();
  if (requestOrigin) headers.set('Origin', requestOrigin);
  if (cookie) headers.set('Cookie', cookie);
  if (body !== undefined) headers.set('Content-Type', 'application/json');
  return fetch(api + path, {
    headers,
    method: options.method ?? (body === undefined ? 'GET' : 'POST'),
    body: body === undefined ? undefined : JSON.stringify(body),
    redirect: 'manual',
    signal: AbortSignal.timeout(5000),
  });
}

function browserCookie(response: Response, name?: string) {
  const cookie = response.headers.getSetCookie().find(value => !name || value.startsWith(name + '='));
  expect(cookie).toMatch(/; HttpOnly(?:;|$)/i);
  return cookie!.split(';')[0];
}

async function begin(mode: 'LOGIN' | 'LINK' | 'SILENT', cookie?: string, token?: TokenFixture, returnTo?: '/settings/wechat') {
  const body = mode === 'LINK' ? { mode, password, returnTo } : { mode };
  const response = await request('/auth/sso/start', { body, cookie });
  expect(response.status).toBe(200);
  const { authorizationUrl } = await response.json();
  const authorization = new URL(authorizationUrl);
  const params = authorization.searchParams;
  expect(authorization.origin + authorization.pathname).toBe(issuer + '/login/oauth/authorize');
  expect(Object.fromEntries(params)).toMatchObject({
    response_type: 'code', client_id: clientId, redirect_uri: redirectUri,
    provider_hint: provider, code_challenge_method: 'S256',
  });
  expect(params.get('prompt')).toBe(mode === 'SILENT' ? 'none' : 'login');
  const state = params.get('state');
  const nonce = params.get('nonce');
  const challenge = params.get('code_challenge');
  expect(state).toBeTruthy();
  expect(nonce).toBeTruthy();
  expect(nonce?.startsWith('sso1_')).toBe(mode === 'SILENT');
  expect(challenge).toMatch(/^[A-Za-z0-9_-]{43}$/);
  const code = randomUUID();
  codes.set(code, { challenge: challenge!, nonce: nonce!, ...token });
  return {
    flowCookie: browserCookie(response),
    state: state!,
    path: '/auth/sso/callback?' + new URLSearchParams({ code, state: state!, ...(mode === 'SILENT' && { iss: issuer }) }),
  };
}

function expectRedirect(response: Response, destination: string) {
  expect(response.status).toBe(303);
  expect(response.headers.get('location')).toBe(destination);
}

beforeAll(async () => {
  if (!enabled) return;
  await startIssuer();
  storage = await mkdtemp(join(tmpdir(), '560-sso-test-'));
  server = spawn(process.execPath, ['--import', 'tsx', 'apps/api/src/main.ts'], {
    env: {
      ...process.env, DATABASE_URL: database, REDIS_URL: redis,
      APP_KEY: Buffer.alloc(32, 3).toString('base64'), APP_KEY_VERSION: '1', PUBLIC_ORIGIN: origin,
      API_PORT: String(port), API_HOST: '127.0.0.1', STORAGE_DRIVER: 'local', STORAGE_ROOT: storage,
      BOOTSTRAP_EMAIL: '', BOOTSTRAP_PASSWORD: '',
      SSO_ISSUER: issuer, SSO_CLIENT_ID: clientId,
      SSO_CLIENT_SECRET: clientSecret, SSO_WECHAT_PROVIDER: provider, SSO_ALLOW_HTTP_LOOPBACK: 'true',
      SSO_BROWSER_REUSE_ENABLED: 'true',
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let diagnostics = '';
  for (const stream of [server.stdout, server.stderr]) {
    stream?.on('data', data => { diagnostics = (diagnostics + data).slice(-6000); });
  }
  for (let attempt = 0; attempt < 60 && server.exitCode === null; attempt++) {
    try {
      const health = await fetch(api + '/system/health', { signal: AbortSignal.timeout(1000) });
      if (health.ok) return;
    } catch { /* API is starting */ }
    await sleep(200);
  }
  throw new Error('SSO test API failed to start: ' + diagnostics);
}, 20000);

afterAll(async () => {
  if (server && server.exitCode === null) {
    const exit = once(server, 'exit');
    server.kill();
    await Promise.race([exit, sleep(2000)]);
  }
  if (issuerServer?.listening) {
    const closed = once(issuerServer, 'close');
    issuerServer.close();
    issuerServer.closeAllConnections();
    await closed;
  }
  if (storage) await rm(storage, { recursive: true, force: true });
});

test.skipIf(!enabled)('public SSO status and same-origin flow initiation', async () => {
  const status = await request('/auth/sso');
  expect(status.status).toBe(200);
  expect(await status.json()).toEqual({ enabled: true, linked: false, passwordLoginEnabled: true, browserReuse: true });
  const body = { mode: 'LOGIN' };
  for (const requestOrigin of ['', 'https://other.example.test']) {
    expect((await request('/auth/sso/start', { body, requestOrigin })).status).toBe(403);
  }
});

test.skipIf(!enabled)('silent login is restricted to an active linked ordinary user and consumes browser-bound proof once', async () => {
  const db = createDatabase(database);
  const { tokenHash } = await import('../packages/security/src/index.ts');
  const fixture = 'reuse-' + randomUUID().slice(0, 8);
  const workspace = await db.workspace.create({ data: { name: 'Reuse fixture', slug: fixture } });
  const subjects = ['ordinary', 'global-admin', 'workspace-admin', 'disabled'];
  const users: string[] = [];
  async function verify(path: string, flowCookie: string) {
    const callback = await request(path, { cookie: flowCookie });
    expect(callback.status).toBe(204);
    expect(callback.headers.get('cache-control')).toBe('no-store');
    expect(callback.headers.getSetCookie().every(cookie => !cookie.startsWith(sessionCookie + '='))).toBe(true);
  }
  const complete = (flow: Awaited<ReturnType<typeof begin>>, cookie = flow.flowCookie, requestOrigin?: string) =>
    request('/auth/sso/silent/complete', { body: { state: flow.state }, cookie, requestOrigin });
  try {
    for (const subject of subjects) {
      const user = await db.user.create({ data: {
        email: subject + '-' + fixture + '@deploy.test', name: subject, passwordHash: await passwordHash(password),
        globalAdmin: subject === 'global-admin', active: subject !== 'disabled',
        memberships: { create: { workspaceId: workspace.id, role: subject === 'workspace-admin' ? 'ADMIN' : 'MEMBER' } },
      } });
      users.push(user.id);
      await db.ssoIdentity.create({ data: {
        identityHash: tokenHash(issuer + '\0' + subject + fixture), issuer, userId: user.id,
      } });
    }
    for (const subject of [...subjects.slice(1), 'unbound']) {
      const flow = await begin('SILENT', undefined, { claims: { sub: subject + fixture } });
      await verify(flow.path, flow.flowCookie);
      expect(await (await complete(flow)).json()).toEqual({ status: 'scan' });
    }
    const none = await begin('SILENT');
    const before = exchanges;
    await verify('/auth/sso/callback?' + new URLSearchParams({ state: none.state, error: 'login_required', iss: issuer }), none.flowCookie);
    expect(exchanges).toBe(before);
    expect(await (await complete(none)).json()).toEqual({ status: 'scan' });
    const claims = { sub: 'ordinary' + fixture };
    for (const invalid of [{ invalidSignature: true }, { claims: { ...claims, nonce: 'wrong-nonce' } }]) {
      const flow = await begin('SILENT', undefined, { claims, ...invalid });
      await verify(flow.path, flow.flowCookie);
      expect(await (await complete(flow)).json()).toEqual({ status: 'scan' });
    }
    const flow = await begin('SILENT', undefined, { claims });
    await verify(flow.path, flow.flowCookie);
    expect(await (await complete(flow, '')).json()).toEqual({ status: 'scan' });
    expect((await complete(flow, flow.flowCookie, 'https://outside.example.test')).status).toBe(403);
    const signed = await complete(flow);
    expect(await signed.json()).toEqual({ status: 'signed_in' });
    const cookie = browserCookie(signed, sessionCookie);
    expect(await (await request('/auth/session', { cookie })).json()).toMatchObject({ user: { id: users[0] } });
    const sessions = await db.userSession.findMany({ where: { userId: users[0] } });
    expect(sessions).toEqual([expect.objectContaining({ ssoRevision: null })]);
    expect(await (await complete(flow)).json()).toEqual({ status: 'scan' });
    expect((await request('/auth/sso/start', { cookie, body: { mode: 'SILENT' } })).status).toBe(409);

    const promoted = await begin('SILENT', undefined, { claims });
    await verify(promoted.path, promoted.flowCookie);
    const logout = await request('/auth/logout', { cookie, body: {} });
    const manual = browserCookie(logout, 'deploy560_manual_login');
    expect((await (await request('/auth/sso', { cookie: manual })).json()).browserReuse).toBeUndefined();
    expect((await request('/auth/sso/start', { cookie: manual, body: { mode: 'SILENT' } })).status).toBe(409);
    expect(await (await complete(promoted, manual + '; ' + promoted.flowCookie)).json()).toEqual({ status: 'scan' });
    const manualFlow = await begin('LOGIN', manual, { claims });
    const login = await request(manualFlow.path, { cookie: manual + '; ' + manualFlow.flowCookie });
    expectRedirect(login, '/');
    expect(login.headers.getSetCookie().some(value => value.startsWith('deploy560_manual_login=;'))).toBe(true);

    await db.user.update({ where: { id: users[0] }, data: { globalAdmin: true } });
    expect(await (await complete(promoted)).json()).toEqual({ status: 'scan' });
  } finally {
    await db.userSession.deleteMany({ where: { userId: { in: users } } });
    await db.ssoIdentity.deleteMany({ where: { userId: { in: users } } });
    await db.workspaceMember.deleteMany({ where: { workspaceId: workspace.id } });
    await db.user.deleteMany({ where: { id: { in: users } } });
    await db.workspace.delete({ where: { id: workspace.id } });
    await db.$disconnect();
  }
});

test.skipIf(!enabled)('only a verified identity linked by the current password and browser session can sign in', async () => {
  const db = createDatabase(database);
  let userId: string | undefined;
  try {
    const user = await db.user.create({
      data: {
        email, name: 'SSO fixture', passwordHash: await passwordHash(password),
        memberships: { create: { role: 'VIEWER', workspace: { create: { slug: fixtureName, name: 'SSO workspace' } } } },
      },
    });
    userId = user.id;

    const unknownEmail = fixtureName + '-unknown@deploy.test';
    for (const claims of [undefined, { sub: 'unknown-' + fixtureName, email: unknownEmail }]) {
      const unbound = await begin('LOGIN', undefined, { claims });
      const denied = await request(unbound.path, { cookie: unbound.flowCookie });
      expect(denied.headers.get('location')).toMatch(/^\/\?sso=bind&scan=[A-Za-z0-9_-]{43}$/);
      expect(denied.headers.getSetCookie().some(value => value.startsWith(sessionCookie + '='))).toBe(false);
    }
    expect(await db.user.findUnique({ where: { email: unknownEmail } })).toBeNull();

    const login = () => request('/auth/login', { body: { email, password } });
    const passwordSession = await login();
    expect(passwordSession.status).toBe(201);
    const local = await passwordSession.json();
    expect(local.user).toMatchObject({ id: user.id, globalAdmin: false });
    expect(local.workspaces).toEqual([expect.objectContaining({ role: 'VIEWER' })]);
    const cookie = browserCookie(passwordSession, sessionCookie);
    const assertLinkStatus = async (linked: boolean) =>
      expect(await (await request('/auth/sso', { cookie })).json()).toEqual({ enabled: true, linked, passwordLoginEnabled: true });
    await assertLinkStatus(false);
    expect((await request('/auth/sso/start', { body: { mode: 'LINK', password } })).status).toBe(401);
    expect((await request('/auth/sso/start', { body: { mode: 'LINK', password: 'incorrect-fixture-password' }, cookie })).status).toBe(401);

    const otherSession = browserCookie(await login(), sessionCookie);
    const wrongSession = await begin('LINK', cookie);
    expectRedirect(await request(wrongSession.path, { cookie: otherSession + '; ' + wrongSession.flowCookie }), '/settings?sso=failed');
    await assertLinkStatus(false);

    const link = await begin('LINK', cookie, undefined, '/settings/wechat');
    expectRedirect(await request(link.path, { cookie: cookie + '; ' + link.flowCookie }), '/settings/wechat?sso=linked');
    await assertLinkStatus(true);

    const replayExchanges = exchanges;
    const replay = await request(link.path, { cookie: cookie + '; ' + link.flowCookie });
    expect(replay.status).toBe(303);
    expect(replay.headers.get('location')).toMatch(/[?&]sso=failed$/);
    expect(exchanges).toBe(replayExchanges);

    const wrongBrowser = await begin('LOGIN');
    expectRedirect(await request(wrongBrowser.path), '/?sso=failed');
    expect(exchanges).toBe(replayExchanges);

    for (const token of [{ claims: { nonce: 'mismatched-fixture-nonce' } }, { invalidSignature: true }]) {
      const exchangesBefore = exchanges;
      const invalid = await begin('LOGIN', undefined, token);
      const badProof = await request(invalid.path, { cookie: invalid.flowCookie });
      expectRedirect(badProof, '/?sso=failed');
      expect(exchanges).toBe(exchangesBefore + 1);
      expect(badProof.headers.getSetCookie().some(value => value.startsWith(sessionCookie + '='))).toBe(false);
    }

    const [fresh, anotherTab] = await Promise.all([begin('LOGIN'), begin('LOGIN')]);
    expect(fresh.flowCookie.split('=')[0]).not.toBe(anotherTab.flowCookie.split('=')[0]);
    const browser = fresh.flowCookie + '; ' + anotherTab.flowCookie;
    const sso = await request(fresh.path, { cookie: browser });
    expectRedirect(await request(anotherTab.path, { cookie: browser }), '/');
    expectRedirect(sso, '/');
    const ssoCookie = browserCookie(sso, sessionCookie);
    expect(ssoCookie).not.toBe(cookie);
    const ssoSession = await request('/auth/session', { cookie: ssoCookie });
    expect(ssoSession.status).toBe(200);
    expect(await ssoSession.json()).toEqual(local);
    expect(await (await login()).json()).toEqual(local);
  } finally {
    if (userId) {
      await db.$transaction([
        db.auditLog.deleteMany({ where: { action: 'user.sso.link', userId } }),
        db.userSession.deleteMany({ where: { userId } }),
        db.workspaceMember.deleteMany({ where: { userId } }),
        db.user.delete({ where: { id: userId } }),
        db.workspace.delete({ where: { slug: fixtureName } }),
      ]);
    }
    await db.$disconnect();
  }
});

test.skipIf(!enabled)('an unlinked scan can bind only after password verification in the initiating browser', async () => {
  const db = createDatabase(database);
  const username = 'bind-' + fixtureName;
  const user = await db.user.create({ data: { email: username + '@deploy.test', username, name: 'Bind fixture', passwordHash: await passwordHash(password) } });
  try {
    const fresh = await begin('LOGIN', undefined, { claims: { sub: 'bind-' + fixtureName } });
    const callback = await request(fresh.path, { cookie: fresh.flowCookie });
    const location = new URL(callback.headers.get('location')!, origin);
    expect(location.searchParams.get('sso')).toBe('bind');
    const scan = location.searchParams.get('scan');
    const pending = browserCookie(callback, 'deploy560_sso_bind_' + scan);
    const bind = (secret: string, cookie?: string) => request('/auth/sso/bind', { body: { scan, credentials: { username, password: secret } }, cookie });
    expect((await bind(password)).status).toBe(410);
    expect((await bind('wrong-fixture-password', pending)).status).toBe(401);
    expect(await db.ssoIdentity.count({ where: { userId: user.id } })).toBe(0);
    const [first, second] = await Promise.all([bind(password, pending), bind(password, pending)]);
    expect([first.status, second.status].sort()).toEqual([200, 410]);
    const successful = first.ok ? first : second;
    expect((await successful.json()).user).toMatchObject({ id: user.id, globalAdmin: false });
    expect((await (await request('/auth/session', { cookie: browserCookie(successful, sessionCookie) })).json()).user.id).toBe(user.id);
    expect(await db.ssoIdentity.count({ where: { userId: user.id } })).toBe(1);
    const conflict = await begin('LOGIN', undefined, { claims: { sub: 'conflict-' + fixtureName } });
    const conflictCallback = await request(conflict.path, { cookie: conflict.flowCookie });
    const conflictScan = new URL(conflictCallback.headers.get('location')!, origin).searchParams.get('scan');
    const conflictCookie = browserCookie(conflictCallback, 'deploy560_sso_bind_' + conflictScan);
    const response = await request('/auth/sso/bind', { body: { scan: conflictScan, credentials: { username, password } }, cookie: conflictCookie });
    expect(response.status).toBe(409);
    expect(response.headers.getSetCookie().some(value => value.startsWith(sessionCookie + '='))).toBe(false);
  } finally {
    await db.auditLog.deleteMany({ where: { userId: user.id } });
    await db.userSession.deleteMany({ where: { userId: user.id } });
    await db.user.delete({ where: { id: user.id } });
    await db.$disconnect();
  }
});

test.skipIf(!enabled)('only a platform administrator can switch scan login off and password login remains available', async () => {
  const db = createDatabase(database);
  const names = ['admin', 'member'].map(role => role + '-' + fixtureName);
  try {
    for (const [index, username] of names.entries()) await db.user.create({ data: {
      email: username + '@deploy.test', username, name: username, passwordHash: await passwordHash(password), globalAdmin: index === 0,
    } });
    const login = (username: string) => request('/auth/login', { body: { username, password } });
    const [admin, member] = await Promise.all(names.map(async username => browserCookie(await login(username), sessionCookie)));
    const path = '/auth/sso/settings';
    const change = (enabled: boolean, cookie: string) => request(path, { method: 'PUT', body: { enabled }, cookie });
    const flow = await begin('LOGIN');
    expect((await change(false, member)).status).toBe(403);
    expect(await (await change(false, admin)).json()).toMatchObject({ configured: true, enabled: false, passwordLoginEnabled: true });
    expect(await (await request('/auth/sso')).json()).toEqual({ enabled: false, linked: false, passwordLoginEnabled: true });
    expect((await request('/auth/sso/start', { body: { mode: 'LOGIN' } })).status).toBe(503);
    expectRedirect(await request(flow.path, { cookie: flow.flowCookie }), '/?sso=failed');
    expect((await login(names[0])).status).toBe(201);
    expect(await (await change(true, admin)).json()).toMatchObject({ configured: true, enabled: true, passwordLoginEnabled: true });
  } finally {
    await db.systemSetting.deleteMany({ where: { key: 'auth.sso.enabled' } });
    const users = { username: { in: names } };
    const ids = (await db.user.findMany({ where: users, select: { id: true } })).map(user => user.id);
    await db.auditLog.deleteMany({ where: { userId: { in: ids } } });
    await db.userSession.deleteMany({ where: { user: users } });
    await db.user.deleteMany({ where: users });
    await db.$disconnect();
  }
});

test.skipIf(!enabled)('platform administrators can save trusted SSO configuration without exposing the secret', async () => {
  const db = createDatabase(database);
  const passwordDigest = await passwordHash(password);
  const users = await Promise.all([true, false].map(globalAdmin => db.user.create({ data: {
    email: 'config-' + globalAdmin + '-' + email, name: 'SSO configuration test', passwordHash: passwordDigest, globalAdmin,
  } })));
  try {
    const [admin, member] = await Promise.all(users.map(async user => browserCookie(await request('/auth/login', { body: { email: user.email, password } }), sessionCookie)));
    const path = '/auth/sso/settings/config';
    const value = { issuer, clientId, provider: 'updated-wechat-provider', clientSecret: 'updated-fixture-secret' };
    const save = (body: unknown, cookie = admin) => request(path, { method: 'PUT', body, cookie });
    expect((await save(value, member)).status).toBe(403);
    expect((await save({ ...value, issuer: 'https://other.example.test' })).status).toBe(400);
    expect((await save({ issuer, clientId: 'other-client', provider })).status).toBe(400);
    const outstanding = await begin('LOGIN');
    expect((await save(value)).status).toBe(200);
    const settings = await (await request('/auth/sso/settings', { cookie: admin })).json();
    expect(settings).toMatchObject({ configured: true, enabled: true, issuer, clientId, provider: value.provider, callback: redirectUri, secretConfigured: true });
    expect(JSON.stringify(settings)).not.toContain(value.clientSecret);
    const stored = await db.systemSetting.findUnique({ where: { key: 'auth.sso.config' } });
    expect(stored?.value).toHaveProperty('ciphertext');
    expect(JSON.stringify(stored?.value)).not.toContain(value.clientSecret);
    const exchangesBefore = exchanges;
    expectRedirect(await request(outstanding.path, { cookie: outstanding.flowCookie }), '/?sso=failed');
    expect(exchanges).toBe(exchangesBefore);
    const start = await request('/auth/sso/start', { body: { mode: 'LOGIN' } });
    expect(start.status).toBe(200);
    expect(new URL((await start.json()).authorizationUrl).searchParams.get('provider_hint')).toBe(value.provider);
    expect((await save({ issuer, clientId, provider })).status).toBe(200);
  } finally {
    await db.systemSetting.deleteMany({ where: { key: 'auth.sso.config' } });
    const userId = { in: users.map(user => user.id) };
    await db.auditLog.deleteMany({ where: { userId } });
    await db.userSession.deleteMany({ where: { userId } });
    await db.user.deleteMany({ where: { id: userId } });
    await db.$disconnect();
  }
});

test.skipIf(!enabled)('scan-only admits a linked SSO login and rejects both password session entry points', async () => {
  const db = createDatabase(database);
  const account = 'password-toggle-' + email;
  const subject = 'password-toggle-' + fixtureName;
  const user = await db.user.create({ data: {
    email: account, name: 'Login policy administrator', passwordHash: await passwordHash(password), globalAdmin: true,
  } });
  const login = () => request('/auth/login', { body: { email: account, password } });
  const settings = '/auth/sso/settings';
  const update = (cookie: string, passwordLoginEnabled: boolean, enabled = true) =>
    request(settings, { cookie, method: 'PUT', body: { enabled, passwordLoginEnabled } });
  try {
    const passwordCookie = browserCookie(await login(), sessionCookie);
    expect((await update(passwordCookie, false)).status).toBe(409);
    const link = await begin('LINK', passwordCookie, { claims: { sub: subject } }, '/settings/wechat');
    expectRedirect(await request(link.path, { cookie: passwordCookie + '; ' + link.flowCookie }), '/settings/wechat?sso=linked');
    expect((await update(passwordCookie, false)).status).toBe(409);

    const unbound = await begin('LOGIN', undefined, { claims: { sub: 'unbound-' + fixtureName } });
    const bindResponse = await request(unbound.path, { cookie: unbound.flowCookie });
    const scan = new URL(bindResponse.headers.get('location')!, origin).searchParams.get('scan');
    const scanCookie = browserCookie(bindResponse, 'deploy560_sso_bind_' + scan);
    const fresh = await begin('LOGIN', undefined, { claims: { sub: subject } });
    const ssoCookie = browserCookie(await request(fresh.path, { cookie: fresh.flowCookie }), sessionCookie);
    expect(await (await request(settings, { cookie: ssoCookie })).json()).toMatchObject({ canDisablePasswordLogin: true });
    expect((await request('/auth/sso/qr', { body: {} })).status).toBe(409);
    expect(await (await update(ssoCookie, false)).json()).toMatchObject({ enabled: true, passwordLoginEnabled: false });
    expect(await (await request('/auth/sso')).json()).toMatchObject({ enabled: true, passwordLoginEnabled: false });
    const denied = await login();
    expect(denied.status).toBe(403);
    expect(await denied.json()).toMatchObject({ code: 'PASSWORD_LOGIN_DISABLED' });
    expect(denied.headers.getSetCookie()).toEqual([]);
    const stale = await request('/auth/sso/bind', { cookie: scanCookie, body: { scan, credentials: { email: account, password } } });
    expect(stale.status).toBe(403);
    expect(await stale.json()).toMatchObject({ code: 'PASSWORD_LOGIN_DISABLED' });
    expect((await update(ssoCookie, false, false)).status).toBe(409);
    expect((await request('/auth/sso/settings/config', { cookie: ssoCookie, method: 'PUT', body: {
      issuer, clientId, provider: 'different-provider', clientSecret,
    } })).status).toBe(409);

    const unavailable = await begin('LOGIN', undefined, { claims: { sub: 'unbound-' + fixtureName } });
    expectRedirect(await request(unavailable.path, { cookie: unavailable.flowCookie }), '/?sso=unlinked');
    const allowed = await begin('LOGIN', undefined, { claims: { sub: subject } });
    expectRedirect(await request(allowed.path, { cookie: allowed.flowCookie }), '/');

    expect((await request('/auth/sso/qr', { body: {}, requestOrigin: 'https://other.example.test' })).status).toBe(403);
    const newQr = async () => {
      const response = await request('/auth/sso/qr', { body: {} });
      expect(response.status).toBe(200);
      expect(response.headers.get('cache-control')).toBe('no-store');
      const issued = await response.json();
      expect(Object.keys(issued).sort()).toEqual(['expiresIn', 'imageUrl', 'state']);
      expect(issued.imageUrl).toBe('https://mp.weixin.qq.com/cgi-bin/showqrcode?ticket=fixture-qr');
      const cookie = browserCookie(response);
      const record = [...qrTransactions.values()].at(-1)!;
      return { record, cookie, poll: (browser = cookie) => request('/auth/sso/qr/status', { body: { state: issued.state }, cookie: browser }) };
    };
    const expired = await newQr();
    expired.record.status = 'expired';
    expect(await (await expired.poll()).json()).toEqual({ status: 'expired' });
    const unknown = await newQr();
    Object.assign(unknown.record, { status: 'scanned', sub: 'unbound-' + fixtureName });
    const unlinked = await unknown.poll();
    expect(await unlinked.json()).toEqual({ status: 'unlinked' });
    expect(unlinked.headers.getSetCookie().every(cookie => !cookie.startsWith(sessionCookie + '='))).toBe(true);
    const inline = await newQr();
    expect(await (await inline.poll(expired.cookie)).json()).toEqual({ status: 'expired' });
    expect(await (await inline.poll()).json()).toEqual({ status: 'waiting' });
    inline.record.status = 'awaiting_authorization';
    expect(await (await inline.poll()).json()).toEqual({ status: 'awaiting_authorization' });
    Object.assign(inline.record, { status: 'scanned', sub: subject });
    const before = exchanges;
    const attempts = await Promise.all([inline.poll(), inline.poll()]);
    const statuses = await Promise.all(attempts.map(async response => (await response.json()).status));
    expect(statuses.toSorted()).toEqual(['expired', 'signed_in']);
    expect(exchanges).toBe(before + 1);
    const inlineCookie = browserCookie(attempts[statuses.indexOf('signed_in')], sessionCookie);
    expect(await (await request('/auth/session', { cookie: inlineCookie })).json()).toMatchObject({ user: { id: user.id } });
    expect(await (await request(settings, { cookie: inlineCookie })).json()).toMatchObject({ canDisablePasswordLogin: true });
    expect((await update(ssoCookie, true)).status).toBe(200);
    expect((await login()).status).toBe(201);
  } finally {
    await db.systemSetting.deleteMany({ where: { key: { in: ['auth.password.enabled', 'auth.sso.enabled'] } } });
    await db.auditLog.deleteMany({ where: { userId: user.id } });
    await db.userSession.deleteMany({ where: { userId: user.id } });
    await db.user.delete({ where: { id: user.id } });
    await db.$disconnect();
  }
});
