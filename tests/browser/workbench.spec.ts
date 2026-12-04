import { expect, test } from '@playwright/test';
import { randomUUID } from 'node:crypto';

test.skip(!process.env.TEST_DATABASE_URL || !process.env.TEST_REDIS_URL, 'Requires isolated PostgreSQL and Redis');

test('an authenticated refresh renders the current console before browser scripts run', async ({ browser, baseURL }) => {
  const context = await browser.newContext({ baseURL, javaScriptEnabled: false });
  try {
    const login = await context.request.post('/api/v1/auth/login', {
      headers: { Origin: baseURL! },
      data: { email: 'integration-admin@deploy.test', password: 'integration-only-strong-password' },
    });
    expect(login.status()).toBe(201);
    const page = await context.newPage();
    await page.goto('/platform');
    await expect(page.getByRole('heading', { name: '平台管理', exact: true })).toBeVisible();
    await page.reload();
    await expect(page.getByRole('region', { name: '工作空间管理' })).toBeVisible();
    await expect(page.getByText('正在连接工作台', { exact: false })).toHaveCount(0);
  } finally {
    await context.close();
  }
});

test('an administrator can view and edit a saved Cloudflare account', async ({ page, baseURL }) => {
  await page.goto('/');
  await page.getByLabel('邮箱').fill('integration-admin@deploy.test');
  await page.getByLabel('密码', { exact: true }).fill('integration-only-strong-password');
  await page.getByRole('button', { name: '登录', exact: true }).click();
  await expect(page.getByRole('link', { name: '托管账户' })).toBeVisible();
  const session = await (await page.request.get('/api/v1/auth/session')).json();
  const name = 'Pages 编辑验收 ' + randomUUID().slice(0, 8);
  const originalId = 'abcdef0123456789abcdef0123456789';
  const correctedId = '1234567890abcdef1234567890abcdef';
  const originalToken = 'browser-fixture-original-demo';
  const newToken = 'browser-fixture-replacement-safe';
  const created = await page.request.post('/api/v1/provider-accounts', {
    headers: { Origin: baseURL!, 'X-Workspace-Id': session.workspaces[0].id },
    data: { provider: 'cloudflare-pages', name, accountId: originalId, token: originalToken },
  });
  expect(created.status()).toBe(201);

  await page.getByRole('link', { name: '托管账户' }).click();
  await page.getByRole('button', { name: '查看 ' + name, exact: true }).click();
  const details = page.getByRole('region', { name: '账户详情' });
  await expect(details).toContainText(originalId);
  await expect(details).toContainText('••••demo');
  await expect(details).not.toContainText(originalToken);
  await page.getByRole('button', { name: '编辑 ' + name, exact: true }).click();
  await expect(page.getByLabel('新 API Token')).toHaveValue('');
  await page.getByLabel('账户名称').fill(name + ' 已修正');
  await page.getByLabel('Cloudflare Account ID').fill(correctedId);
  await page.getByRole('button', { name: '保存修改' }).click();
  await expect(details).toContainText(correctedId);
  await expect(details).toContainText('••••demo');

  await page.getByRole('button', { name: '编辑 ' + name + ' 已修正', exact: true }).click();
  await page.getByLabel('新 API Token').fill(newToken);
  await page.getByRole('button', { name: '保存修改' }).click();
  await expect(details).toContainText('••••safe');
  await expect(details).not.toContainText(newToken);
});

test('managed domain binding confirms the DNS zone and preserves retries', async ({ page }) => {
  const projectId = randomUUID();
  const targetId = randomUUID();
  const zoneId = randomUUID();
  const slug = 'managed-dns-test';
  const projectPath = '**/api/v1/projects/' + projectId;
  const domainsPath = '**/api/v1/targets/' + targetId + '/domains';
  const hostname = 'www.example.com';
  const posts: unknown[] = [];
  const domain = { id: randomUUID(), hostname, status: 'PENDING', dnsStatus: 'PENDING', tlsStatus: 'PENDING' };
  await page.route('**/api/v1/auth/session', route => route.fulfill({ json: {
    user: { id: randomUUID(), email: 'dns-browser-fixture@deploy.test', globalAdmin: false },
    workspaces: [{ id: randomUUID(), name: 'DNS 浏览器测试', role: 'ADMIN' }],
  } }));
  await page.route(projectPath, route => route.fulfill({ json: { id: projectId, slug, name: '自动 DNS 验收', routing: 'STATIC' } }));
  await page.route(projectPath + '/targets', route => route.fulfill({ json: { items: [{ id: targetId, provider: 'vercel', remoteProjectId: 'fixture-project' }] } }));
  await page.route(projectPath + '/versions', route => route.fulfill({ json: { items: [] } }));
  await page.route(/\/api\/v1\/deployments\?projectId=/, route => route.fulfill({ json: { items: [] } }));
  await page.route('**/api/v1/dns-zones', route => route.fulfill({ json: { items: [
    { id: zoneId, provider: 'aliyun', zone: 'example.com' },
    { id: randomUUID(), provider: 'cloudflare', zone: 'ample.com' },
  ] } }));
  await page.route(domainsPath, async route => {
    if (route.request().method() === 'GET') return route.fulfill({ json: { items: posts.length ? [domain] : [] } });
    posts.push(route.request().postDataJSON());
    if (posts.length === 1) return route.fulfill({ status: 409, json: { code: 'DNS_RECORD_CONFLICT', message: 'DNS 记录冲突' } });
    return route.fulfill({ json: { ...domain, dnsAutomation: { status: 'APPLIED' } } });
  });
  await page.goto('/projects/' + projectId);
  await page.getByRole('tab', { name: '域名' }).click();
  await page.getByLabel('自定义域名').fill(hostname.toUpperCase());
  const dns = page.getByLabel('DNS 配置');
  await expect(dns).toHaveValue('');
  await expect(dns.getByRole('option')).toHaveCount(2);
  await dns.selectOption(zoneId);
  await page.getByRole('button', { name: '添加域名' }).click();
  const confirmation = page.getByRole('group', { name: '确认绑定域名' });
  await expect(confirmation).toContainText(hostname);
  await expect(confirmation).toContainText('阿里云 DNS');
  expect(posts).toEqual([]);
  await confirmation.getByRole('button', { name: '确认绑定' }).click();
  await expect(page.getByRole('alert').filter({ hasText: 'DNS 记录冲突' })).toBeVisible();
  await expect(page.getByText(hostname, { exact: true })).toBeVisible();
  await confirmation.getByRole('button', { name: '重试 DNS 配置' }).click();
  await expect(page.getByRole('status').filter({ hasText: 'DNS 服务商已确认记录' })).toBeVisible();
  expect(posts).toEqual(Array(2).fill({ hostname, dnsZoneId: zoneId, confirmHostname: hostname }));
});

test('the management console queues a real database-backed HTML release', async ({ page, baseURL }) => {
  await page.goto('/');
  await page.getByLabel('邮箱').fill('integration-admin@deploy.test');
  await page.getByLabel('密码', { exact: true }).fill('integration-only-strong-password');
  await page.getByRole('button', { name: '登录', exact: true }).click();
  await expect(page.getByRole('link', { name: '发布记录' }).first()).toBeVisible();
  const session = await (await page.request.get('/api/v1/auth/session')).json();
  const id = randomUUID().slice(0, 8);
  const account = '浏览器验收账户 ' + id;
  const response = await page.request.post('/api/v1/provider-accounts', {
    headers: { Origin: baseURL!, 'X-Workspace-Id': session.workspaces[0].id },
    data: {
      provider: 'cloudflare-workers', name: account,
      accountId: 'abcdef0123456789abcdef0123456789', token: 'browser-fixture-no-provider-network',
    },
  });
  expect(response.status()).toBe(201);

  await page.goto('/deployments/new');
  await page.getByLabel('项目名称').fill('浏览器验收');
  await page.getByLabel('项目标识').fill('browser-' + id);
  await page.getByRole('button', { name: '下一步' }).click();
  await page.getByLabel('选择文件').setInputFiles('examples/single-html/v1.html');
  await page.getByRole('button', { name: '下一步' }).click();
  await page.getByRole('checkbox', { name: account, exact: true }).check();
  const published = page.waitForResponse(result => result.request().method() === 'POST' && /\/api\/v1\/projects\/[^/]+\/deployments$/.test(result.url()));
  await page.getByRole('button', { name: '提交发布' }).click();
  const batch = await published;
  expect(batch.status()).toBe(201);
  const { deployments } = await batch.json();
  expect(deployments[0].status).toBe('QUEUED');
  await expect(page).toHaveURL(new RegExp('/deployments/' + deployments[0].id + '$'));
  await page.setViewportSize({ width: 390, height: 844 });
  await expect(page.getByRole('button', { name: '打开导航' })).toBeVisible();
  await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
});
