import { expect, test, type Page } from '@playwright/test';
import { once } from 'node:events';
import { createServer } from 'node:http';
import { defaultSiteSettings } from '../../packages/site-settings.js';

const memberSession = {
  user: { id: 'sso-member', email: 'sso-member@deploy.test', globalAdmin: false },
  workspaces: [{ id: 'sso-workspace', name: '扫码验收', role: 'MEMBER' }],
};
const authorizationUrl = 'https://sso-provider.test/authorize?state=fixture';

async function stubSso(page: Page, options: { session?: typeof memberSession; enabled?: boolean; linked?: boolean; passwordLoginEnabled?: boolean; browserReuse?: boolean } = {}) {
  await page.route('**/api/v1/**', route => route.fulfill({ json: { items: [] } }));
  await page.route('**/api/v1/system/site-settings', route => route.fulfill({ json: defaultSiteSettings }));
  await page.route('**/api/v1/auth/session', route => options.session
    ? route.fulfill({ json: options.session })
    : route.fulfill({ status: 401 }));
  await page.route('**/api/v1/auth/sso', route => route.fulfill({ json: {
    enabled: options.enabled ?? true, linked: options.linked ?? false, passwordLoginEnabled: options.passwordLoginEnabled ?? true,
    browserReuse: options.browserReuse ?? false,
  } }));
}

async function stubAuthorization(page: Page) {
  await page.route(authorizationUrl, route => route.fulfill({ body: '扫码授权测试页', contentType: 'text/plain; charset=utf-8' }));
  await page.route('**/api/v1/auth/sso/start', route => route.fulfill({ json: { authorizationUrl } }));
}

test('scan login opens the provider authorization page without a password', async ({ page }) => {
  await stubSso(page);
  await stubAuthorization(page);
  await page.goto('/');
  await expect(page.getByRole('button', { name: '登录', exact: true })).toBeEnabled();

  const start = page.waitForRequest('**/api/v1/auth/sso/start');
  await page.getByRole('button', { name: '五六零微信扫码登录' }).click();
  const request = await start;
  expect(request.method()).toBe('POST');
  expect(request.postDataJSON()).toEqual({ mode: 'LOGIN' });
  await expect(page).toHaveURL(authorizationUrl);
  await expect(page.getByText('扫码授权测试页')).toBeVisible();
});

test('local development can open a loopback provider authorization page', async ({ page }) => {
  await stubSso(page);
  const loopbackUrl = 'http://localhost:45794/authorize?state=fixture';
  await page.route(loopbackUrl, route => route.fulfill({ body: '本地扫码授权测试页', contentType: 'text/plain; charset=utf-8' }));
  await page.route('**/api/v1/auth/sso/start', route => route.fulfill({ json: { authorizationUrl: loopbackUrl } }));
  await page.goto('/');
  await page.getByRole('button', { name: '五六零微信扫码登录' }).click();
  await expect(page).toHaveURL(loopbackUrl);
  await expect(page.getByText('本地扫码授权测试页')).toBeVisible();
});

test('password login remains available when scan login is disabled', async ({ page }) => {
  await stubSso(page, { enabled: false });
  await page.route('**/api/v1/auth/login', route => route.fulfill({ json: memberSession }));
  const status = page.waitForResponse('**/api/v1/auth/sso');
  await page.goto('/projects');
  await status;
  await expect(page.getByRole('button', { name: '五六零微信扫码登录' })).toBeHidden();

  await page.getByLabel('邮箱或用户名').fill(memberSession.user.email);
  await page.getByLabel('密码').fill('fixture-password');
  const signIn = page.waitForRequest('**/api/v1/auth/login');
  await page.getByRole('button', { name: '登录', exact: true }).click();
  expect((await signIn).postDataJSON()).toEqual({ email: memberSession.user.email, password: 'fixture-password' });
  await expect(page.getByRole('heading', { name: '项目', exact: true })).toBeVisible();
});

test('a non-HTTPS authorization address leaves password login available', async ({ page }) => {
  await stubSso(page);
  const insecureUrl = 'http://sso-provider.test/authorize';
  await page.route(insecureUrl, route => route.abort());
  await page.route('**/api/v1/auth/sso/start', route => route.fulfill({ json: { authorizationUrl: insecureUrl } }));
  await page.goto('/');
  await page.getByRole('button', { name: '五六零微信扫码登录' }).click();
  await expect(page.getByRole('alert').filter({ hasText: '无法发起五六零授权' })).toBeVisible();
  await expect(page).toHaveURL(/\/$/);
  await expect(page.getByRole('button', { name: '登录', exact: true })).toBeEnabled();
});

test('an unlinked scan directs the user to link a local account after password login', async ({ page }) => {
  await stubSso(page);
  await page.goto('/?sso=unlinked');
  await expect(page.getByRole('alert').filter({ hasText: /尚未绑定.*密码登录.*系统设置/ })).toBeVisible();
  await expect(page.getByLabel('邮箱或用户名')).toBeVisible();
});

test('an unbound scan prompts for the existing account and signs in after binding', async ({ page }) => {
  await stubSso(page);
  await page.route('**/api/v1/auth/sso/bind', route => route.fulfill({ json: memberSession }));
  const scan = 'a'.repeat(43);
  await page.goto('/?sso=bind&scan=' + scan);
  await expect(page.getByRole('heading', { name: '绑定微信并登录' })).toBeVisible();
  await page.getByLabel('邮箱或用户名').fill(memberSession.user.email);
  await page.getByLabel('密码').fill('fixture-password');
  const pending = page.waitForRequest('**/api/v1/auth/sso/bind');
  await page.getByRole('button', { name: '绑定并登录' }).click();
  expect((await pending).postDataJSON()).toEqual({ scan, credentials: { email: memberSession.user.email, password: 'fixture-password' } });
  await expect(page).toHaveURL(/\/$/);
  await expect(page.getByRole('heading', { name: '工作台概览' })).toBeVisible();
});

test('the platform administrator can turn WeChat scan login off and back on in settings', async ({ page }) => {
  await stubSso(page, { session: { ...memberSession, user: { ...memberSession.user, globalAdmin: true } } });
  let enabled = true;
  await page.route('**/api/v1/auth/sso/settings', route => {
    if (route.request().method() === 'PUT') ({ enabled } = route.request().postDataJSON());
    return route.fulfill({ json: { configured: true, enabled } });
  });
  await page.goto('/settings');
  await page.getByRole('link', { name: '微信登录', exact: true }).click();
  await page.getByRole('button', { name: '关闭扫码登录' }).click();
  await expect(page.getByRole('region', { name: '微信扫码登录设置' }).getByRole('status')).toHaveText('微信扫码登录已关闭。');
  await page.getByRole('button', { name: '开启扫码登录' }).click();
  await expect(page.getByRole('region', { name: '微信扫码登录设置' }).getByRole('status')).toHaveText('微信扫码登录已开启。');
});

test('a workspace member sends their current password only in the binding request', async ({ page }) => {
  await stubSso(page, { session: memberSession });
  await stubAuthorization(page);
  await page.goto('/settings');
  const panel = page.getByRole('region', { name: '五六零账号' });
  const input = panel.getByLabel('当前密码');
  await expect(input).toHaveAttribute('type', 'password');
  await input.fill('fixture-current-password');

  const start = page.waitForRequest('**/api/v1/auth/sso/start');
  await panel.getByRole('button', { name: '扫码绑定' }).click();
  const request = await start;
  expect(request.method()).toBe('POST');
  expect(request.postDataJSON()).toEqual({ mode: 'LINK', password: 'fixture-current-password' });
  expect(new URL(request.url()).search).toBe('');
  await expect(page).toHaveURL(authorizationUrl);
});

test('members bind from the WeChat settings page and administrators can save configuration there', async ({ page, browser, baseURL }) => {
  await stubSso(page, { session: memberSession });
  await stubAuthorization(page);
  await page.goto('/settings/wechat');
  const binding = page.getByRole('region', { name: '五六零账号' });
  await expect(page.getByRole('region', { name: '微信扫码登录设置' })).toBeHidden();
  await binding.getByLabel('当前密码').fill('fixture-current-password');
  const start = page.waitForRequest('**/api/v1/auth/sso/start');
  await binding.getByRole('button', { name: '扫码绑定' }).click();
  expect((await start).postDataJSON()).toEqual({ mode: 'LINK', password: 'fixture-current-password', returnTo: '/settings/wechat' });

  const admin = await browser.newPage({ baseURL });
  try {
    const config = { configured: true, enabled: true, issuer: 'https://auth.560e.com', provider: 'wechat-identity-production',
      clientId: 'fixture-client', callback: 'https://demo.560e.com/api/v1/auth/sso/callback', secretConfigured: true };
    await stubSso(admin, { session: { ...memberSession, user: { ...memberSession.user, globalAdmin: true } } });
    await admin.route('**/api/v1/auth/sso/settings', route => route.fulfill({ json: config }));
    await admin.route('**/api/v1/auth/sso/settings/config', route => route.fulfill({ json: { ...config, clientId: 'fixture-new-client' } }));
    await admin.goto('/settings/wechat');
    const form = admin.getByRole('region', { name: '微信扫码登录设置' });
    await expect(form.getByLabel('登录回调地址')).toHaveValue(config.callback);
    await expect(form.getByLabel('客户端密钥')).toHaveValue('');
    await form.getByLabel('客户端 ID').fill('fixture-new-client');
    await form.getByLabel('客户端密钥').fill('fixture-new-secret');
    const save = admin.waitForRequest('**/api/v1/auth/sso/settings/config');
    await form.getByRole('button', { name: '保存微信登录配置' }).click();
    expect((await save).postDataJSON()).toEqual({ issuer: config.issuer, clientId: 'fixture-new-client', provider: config.provider, clientSecret: 'fixture-new-secret' });
    await expect(form.getByRole('status')).toHaveText('微信登录配置已保存。');
    await expect(form.getByLabel('客户端密钥')).toHaveValue('');
  } finally { await admin.close(); }
});

test('a rejected binding password is cleared so the member can retry', async ({ page }) => {
  await stubSso(page, { session: memberSession });
  await page.route('**/api/v1/auth/sso/start', route => route.fulfill({ status: 401, json: { code: 'INVALID_LOGIN' } }));
  await page.goto('/settings');
  const panel = page.getByRole('region', { name: '五六零账号' });
  const input = panel.getByLabel('当前密码');
  await input.fill('fixture-wrong-password');
  await panel.getByRole('button', { name: '扫码绑定' }).click();
  await expect(panel.getByRole('alert')).toContainText('无法验证当前密码');
  await expect(input).toHaveValue('');
  await expect(panel.getByRole('button', { name: '扫码绑定' })).toBeEnabled();
});

test('binding conflict is announced and leaves the member able to try again', async ({ page }) => {
  await stubSso(page, { session: memberSession });
  await page.goto('/settings?sso=conflict');
  const panel = page.getByRole('region', { name: '五六零账号' });
  await expect(panel.getByRole('alert')).toContainText('绑定冲突');
  await expect(panel.getByRole('button', { name: '扫码绑定' })).toBeEnabled();
});

test('binding success is visible even without a workspace', async ({ page }) => {
  await stubSso(page, { session: { ...memberSession, workspaces: [] }, linked: true });
  await page.goto('/settings?sso=linked');
  const panel = page.getByRole('region', { name: '五六零账号' });
  await expect(panel.getByRole('status')).toContainText('已绑定');
  await expect(panel.getByLabel('当前密码')).toBeHidden();
});

test('scan-only hides the password form even for a previous bind URL', async ({ page }) => {
  await stubSso(page, { passwordLoginEnabled: false });
  await page.goto('/?sso=bind&scan=' + 'a'.repeat(43));
  await expect(page.getByRole('alert').filter({ hasText: '请联系平台管理员' })).toBeVisible();
  await expect(page.getByLabel('邮箱或用户名')).toHaveCount(0);
  await expect(page.getByLabel('密码')).toHaveCount(0);
  await expect(page.getByRole('region', { name: '微信公众号扫码登录' })).toBeVisible();
});

test('scan-only keeps the QR to the right of the artwork and signs in without reloading', async ({ page, baseURL }) => {
  const options = { passwordLoginEnabled: false, session: undefined as typeof memberSession | undefined };
  await stubSso(page, options);
  let expired = false;
  const requests: string[] = [];
  const documentRequests: string[] = [];
  page.on('request', request => {
    if (request.isNavigationRequest() && request.frame() === page.mainFrame()) documentRequests.push(request.url());
  });
  await page.route('**/api/v1/auth/sso/start', route => {
    requests.push('redirect');
    return route.fulfill({ json: { authorizationUrl } });
  });
  const image = 'https://mp.weixin.qq.com/cgi-bin/showqrcode?ticket=fixture-';
  await page.route(image + '*', route => route.fulfill({
    body: '<svg xmlns="http://www.w3.org/2000/svg" width="200" height="200"/>', contentType: 'image/svg+xml',
  }));
  await page.route('**/api/v1/auth/sso/qr', route => {
    const index = expired ? 2 : 1;
    return route.fulfill({ json: { state: 'qr-' + index, imageUrl: image + index, expiresIn: 300 } });
  });
  let authorized = false;
  let allowExpiry = false;
  await page.route('**/api/v1/auth/sso/qr/status', route => {
    const state = route.request().postDataJSON().state;
    requests.push(state);
    if (state === 'qr-1') {
      expired = allowExpiry;
      return route.fulfill({ json: { status: expired ? 'expired' : 'waiting' } });
    }
    if (!authorized) return route.fulfill({ json: { status: 'awaiting_authorization' } });
    options.session = memberSession;
    return route.fulfill({ json: { status: 'signed_in' } });
  });
  await page.goto('/');
  const qr = page.getByRole('img', { name: '五六零人工智能微信公众号登录二维码' });
  await expect(qr).toHaveAttribute('src', image + '1');
  const panel = page.getByRole('region', { name: '微信公众号扫码登录' });
  await expect(panel.getByText('五六零人工智能', { exact: true })).toBeVisible();
  const [qrBox, artBox] = await Promise.all([qr.boundingBox(), page.getByRole('img', { name: '潮起北海' }).boundingBox()]);
  expect(artBox!.x + artBox!.width).toBeLessThan(qrBox!.x);
  await expect(page.getByLabel('邮箱或用户名')).toHaveCount(0);
  await expect(page.getByLabel('密码')).toHaveCount(0);
  allowExpiry = true;
  await expect(qr).toHaveAttribute('src', image + '2');
  await expect(page.getByRole('status').filter({ hasText: '请打开公众号消息里的授权链接' })).toBeVisible();
  authorized = true;
  await expect(page.getByRole('navigation', { name: '主导航' })).toBeVisible();
  await expect(page).toHaveURL(new URL('/', baseURL).href);
  expect(documentRequests).toEqual([new URL('/', baseURL).href]);
  expect(requests).not.toContain('redirect');
  expect(requests).toContain('qr-1');
  expect(requests.filter(state => state === 'qr-2').length).toBeGreaterThanOrEqual(2);
});

for (const scenario of ['reuse', 'no-session', 'legacy', 'disabled'] as const) {
  test('browser reuse preserves the original page with ' + scenario, async ({ page, context, baseURL }) => {
    const location = new URL('/projects', baseURL);
    const callback = new URL('/api/v1/auth/sso/callback', location);
    const state = 's'.repeat(43);
    const issuerSawSession: boolean[] = [];
    const issuer = createServer((request, response) => {
      if (request.url === '/result') return response.writeHead(204).end();
      issuerSawSession.push(Boolean(request.headers.cookie?.includes('fixture-sso=present')));
      if (scenario === 'legacy') return response.writeHead(200, { 'Content-Type': 'text/html', 'X-Frame-Options': 'DENY' })
        .end('<h1>Legacy login</h1>');
      return response.writeHead(303, { Location: '/result' }).end();
    }).listen(0, '127.0.0.1');
    await once(issuer, 'listening');
    try {
      const address = issuer.address();
      if (!address || typeof address === 'string') throw new Error('Missing fixture issuer');
      const origin = 'http://127.0.0.1:' + address.port;
      const start = origin + '/login/oauth/authorize?' + new URLSearchParams({ state, prompt: 'none', redirect_uri: callback.href });
      const options = { passwordLoginEnabled: false, browserReuse: scenario !== 'disabled', session: undefined as typeof memberSession | undefined };
      if (scenario === 'reuse') await context.addCookies([{ name: 'fixture-sso', value: 'present', url: origin, httpOnly: true, sameSite: 'Lax' }]);
      await stubSso(page, options);
      const attempts: string[] = [];
      const navigations: string[] = [];
      page.on('request', request => {
        if (request.isNavigationRequest() && request.frame() === page.mainFrame()) navigations.push(request.url());
      });
      await page.route('**/api/v1/auth/sso/start', route => {
        attempts.push(route.request().postDataJSON().mode);
        return route.fulfill({ json: { authorizationUrl: start, state } });
      });
      await page.route('**/api/v1/auth/sso/silent/complete', route => {
        expect(route.request().postDataJSON()).toEqual({ state });
        attempts.push('complete');
        if (!issuerSawSession.includes(true)) return route.fulfill({ json: { status: 'scan' } });
        options.session = memberSession;
        return route.fulfill({ json: { status: 'signed_in' } });
      });
      const image = 'https://mp.weixin.qq.com/cgi-bin/showqrcode?ticket=fixture';
      await page.route(image, route => route.fulfill({ body: '<svg xmlns="http://www.w3.org/2000/svg" width="200" height="200"/>', contentType: 'image/svg+xml' }));
      await page.route('**/api/v1/auth/sso/qr', route => {
        attempts.push('qr');
        return route.fulfill({ json: { state, imageUrl: image, expiresIn: 300 } });
      });
      await page.route('**/api/v1/auth/sso/qr/status', route => route.fulfill({ json: { status: 'waiting' } }));
      await page.goto(location.href);
      if (scenario === 'reuse') {
        await expect(page.getByRole('navigation', { name: '主导航' })).toBeVisible({ timeout: 12000 });
        expect(attempts).toEqual(['SILENT', 'complete']);
        expect(issuerSawSession).toEqual([true]);
      } else {
        await expect(page.getByRole('img', { name: '五六零人工智能微信公众号登录二维码' })).toBeVisible({ timeout: 12000 });
        expect(attempts.filter(value => value === 'SILENT')).toHaveLength(scenario === 'disabled' ? 0 : 1);
        expect(issuerSawSession).toEqual(scenario === 'disabled' ? [] : [false]);
      }
      await expect(page).toHaveURL(location.href);
      expect(navigations).toEqual([location.href]);
    } finally {
      issuer.close();
      issuer.closeAllConnections();
    }
  });
}
