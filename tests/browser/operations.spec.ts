import { readFile } from 'node:fs/promises';
import { expect, test, type Page } from '@playwright/test';

async function login(page: Page, globalAdmin = false) {
  await page.route('**/api/v1/system/site-settings', route => route.fulfill({ json: { title: '静态发布', subtitle: '', copyrightText: '' } }));
  await page.route('**/api/v1/auth/session', route => route.fulfill({ json: {
    user: { id: 'operations-user', email: 'operations@deploy.test', globalAdmin },
    workspaces: [{ id: 'operations-workspace', name: '操作验收空间', role: 'ADMIN' }],
  } }));
}

test('platform administrators can create and switch to a workspace without reloading', async ({ page }) => {
  await login(page, true);
  await page.route('**/api/v1/platform/users?*', route => route.fulfill({ json: { items: [], nextCursor: null } }));
  await page.route('**/api/v1/platform/tasks', route => route.fulfill({ json: { counts: [], recent: [] } }));
  await page.route('**/api/v1/system/stats', route => route.fulfill({ json: {} }));
  await page.route('**/api/v1/{projects,deployments,provider-accounts}', route => route.fulfill({ json: { items: [] } }));
  const created = { id: 'product-workspace', name: '产品设计', slug: 'product-design' };
  let attempts = 0;
  await page.route('**/api/v1/auth/session', route => route.fulfill({ json: {
    user: { id: 'operations-user', email: 'operations@deploy.test', globalAdmin: true },
    workspaces: [{ id: 'operations-workspace', name: '操作验收空间', role: 'ADMIN' },
      ...(attempts > 1 ? [{ id: created.id, name: created.name, role: 'ADMIN' }] : [])],
  } }));
  await page.route('**/api/v1/workspaces', route => {
    expect(route.request().method()).toBe('POST');
    expect(route.request().postDataJSON()).toEqual({ name: created.name, slug: created.slug });
    attempts++;
    return attempts === 1
      ? route.fulfill({ status: 409, json: { code: 'CONFLICT', message: '资源与现有记录冲突' } })
      : route.fulfill({ status: 201, json: created });
  });

  await page.goto('/platform');
  const panel = page.getByRole('region', { name: '工作空间管理' });
  await panel.getByRole('button', { name: '新建工作空间' }).click();
  await panel.getByLabel('工作空间名称').fill(created.name);
  await panel.getByLabel('工作空间标识').fill(created.slug);
  await panel.getByRole('button', { name: '创建工作空间', exact: true }).click();
  await expect(panel.getByRole('alert')).toContainText('工作空间标识已被使用');
  await expect(panel.getByLabel('工作空间名称')).toHaveValue(created.name);
  await panel.getByRole('button', { name: '创建工作空间', exact: true }).click();
  await expect(panel.getByRole('status')).toContainText(created.name);
  const picker = page.getByRole('combobox', { name: '切换工作空间' });
  await expect(picker.getByRole('option', { name: created.name })).toHaveCount(1);
  await expect(picker).toHaveValue('operations-workspace');

  const request = page.waitForRequest(request => new URL(request.url()).pathname === '/api/v1/projects'
    && request.headers()['x-workspace-id'] === created.id, { timeout: 8000 });
  await panel.getByRole('button', { name: '切换到 ' + created.name }).click();
  await request;
  await expect(page.getByRole('heading', { name: '工作台概览' })).toBeVisible();
  await expect(picker).toHaveValue(created.id);
});

test('workspace administrators cannot see platform workspace creation', async ({ page }) => {
  await login(page);
  await page.goto('/platform');
  await expect(page.getByText('需要平台管理员权限')).toBeVisible();
  await expect(page.getByRole('button', { name: '新建工作空间' })).toHaveCount(0);
});

for (const width of [1440, 390]) {
  test(`platform task details do not overlap at ${width}px`, async ({ page }) => {
    await page.setViewportSize({ width, height: 860 });
    await login(page, true);
    const name = '发布验收'.repeat(14);
    await page.route('**/api/v1/platform/users?*', route => route.fulfill({ json: { items: [], nextCursor: null } }));
    await page.route('**/api/v1/platform/tasks', route => route.fulfill({ json: {
      counts: [{ status: 'SUCCESS', count: 1 }],
      recent: [{ id: 'layout-task', provider: 'cloudflare-workers', status: 'SUCCESS', mode: 'PRODUCTION',
        createdAt: '2026-12-02T12:00:00.000Z', finishedAt: '2026-12-02T12:00:01.000Z', errorCode: null,
        project: { name, workspace: { name: '操作验收空间' } } }],
    } }));

    await page.goto('/platform');
    const tasks = page.getByRole('region', { name: '平台任务监控' });
    const title = tasks.getByText(name, { exact: true });
    await expect(title).toBeVisible();
    const providerText = await tasks.getByText('Cloudflare Workers', { exact: true }).evaluate(element => {
      const text = Array.from(element.childNodes).find(node => node.nodeType === Node.TEXT_NODE && node.textContent?.trim())!;
      const range = document.createRange();
      range.selectNodeContents(text);
      const { top, right } = range.getBoundingClientRect();
      return { top, right };
    });
    const projectBounds = (await title.boundingBox())!;
    const statusBounds = (await tasks.getByText('已成功', { exact: true }).last().boundingBox())!;
    expect(providerText.top).toBeGreaterThanOrEqual(projectBounds.y + projectBounds.height);
    expect(providerText.right).toBeLessThanOrEqual(statusBounds.x);
    await expect(tasks.getByText(/操作验收空间.*2026年12月2日/)).toBeVisible();
  });
}

test('platform task filters change the recent list while preserving global totals', async ({ page }) => {
  await login(page, true);
  await page.route('**/api/v1/platform/users?*', route => route.fulfill({ json: { items: [], nextCursor: null } }));
  const createdAt = '2026-12-02T12:00:00.000Z';
  await page.route('**/api/v1/platform/tasks', route => route.fulfill({ json: {
    counts: [{ status: 'SUCCESS', count: 20 }, { status: 'FAILED', count: 3 }],
    recent: [
      { id: 'success', provider: 'cloudflare-pages', status: 'SUCCESS', createdAt,
        project: { name: '已完成的网站', workspace: { name: '验收空间' } } },
      { id: 'failed', provider: 'cloudflare-workers', status: 'FAILED', createdAt,
        project: { name: '待检查的网站', workspace: { name: '验收空间' } } },
    ],
  } }));
  await page.goto('/platform');
  const stats = page.getByRole('region', { name: '全部任务统计' });
  await expect(stats.getByText('23', { exact: true })).toBeVisible({ timeout: 4000 });

  const recent = page.getByRole('region', { name: '平台任务监控' });
  const filter = recent.getByLabel('筛选近期任务状态');
  await expect(recent.getByText('已完成的网站', { exact: true })).toBeVisible();
  await filter.selectOption('FAILED');
  await expect(recent.getByText('待检查的网站', { exact: true })).toBeVisible();
  await expect(recent.getByText('已完成的网站', { exact: true })).toHaveCount(0);
  await expect(stats.getByText('23', { exact: true })).toBeVisible();
  await filter.selectOption('');
  await expect(recent.getByText('已完成的网站', { exact: true })).toBeVisible();
});

test('a refreshed user status requires a new platform confirmation', async ({ page }) => {
  await login(page, true);
  const user = { id: 'status-user', name: '演示用户', email: 'status@deploy.test',
    active: true, globalAdmin: false, _count: { memberships: 1 } };
  await page.route('**/api/v1/platform/tasks', route => route.fulfill({ json: { counts: [], recent: [] } }));
  await page.route('**/api/v1/platform/users?*', route => route.fulfill({ json: { items: [user], nextCursor: null } }));
  let patched: { active: boolean; confirmEmail: string } | undefined;
  await page.route('**/api/v1/platform/users/' + user.id, async route => {
    patched = route.request().postDataJSON();
    if (patched) user.active = patched.active;
    await route.fulfill({ json: user });
  });
  await page.goto('/platform');
  const users = page.getByRole('region', { name: '平台用户管理' });
  await users.getByRole('button', { name: '停用', exact: true }).click();
  await users.getByLabel('确认停用用户').fill(user.email);
  await expect(users.getByRole('button', { name: '确认停用' })).toBeEnabled();

  await page.evaluate(() => window.dispatchEvent(new Event('offline')));
  user.active = false;
  await page.evaluate(() => window.dispatchEvent(new Event('online')));
  await expect(users.getByText('已禁用', { exact: true })).toBeVisible();
  await expect(users.getByRole('alert')).toContainText('用户信息已更新');
  await expect(users.getByRole('button', { name: '确认启用' })).toHaveCount(0);
  expect(patched).toBeUndefined();

  await users.getByRole('button', { name: '启用', exact: true }).click();
  await users.getByLabel('确认启用用户').fill(user.email);
  await users.getByRole('button', { name: '确认启用' }).click();
  await expect(users.getByText('已启用', { exact: true })).toBeVisible();
  expect(patched).toEqual({ active: true, confirmEmail: user.email });
});

test('a workspace admin can retry loading, create and disable a webhook without retaining its secret', async ({ page }) => {
  await login(page);
  await page.route('**/api/v1/api-tokens', route => route.fulfill({ json: { items: [] } }));
  const created = { id: 'a62004c9-a539-47fe-9a19-fef730f9aa96', url: 'https://receiver.example.test/deployed', events: ['deployment.success'], enabled: true, createdAt: '2026-12-02T12:00:00Z' };
  const secret = 'wh_fixture_only';
  let callback: typeof created | undefined;
  let listAvailable = false;
  await page.route('**/api/v1/webhooks', route => {
    if (route.request().method() === 'POST') {
      expect(route.request().postDataJSON()).toEqual({ url: created.url, events: ['deployment.success'] });
      callback = created;
      return route.fulfill({ status: 201, json: { ...created, secret } });
    }
    if (!listAvailable) {
      return route.fulfill({ status: 503, json: { message: 'Webhook 列表暂不可用' } });
    }
    return route.fulfill({ json: { items: callback ? [callback] : [] } });
  });
  await page.route('**/api/v1/webhooks/' + created.id, route => {
    expect(route.request().method()).toBe('DELETE');
    callback = { ...created, enabled: false };
    return route.fulfill({ json: { success: true } });
  });
  await page.goto('/developer');
  const webhooks = page.getByRole('region', { name: 'Webhook 管理' });
  await expect(webhooks.getByRole('alert')).toContainText('Webhook 列表暂不可用');
  listAvailable = true;
  await webhooks.getByRole('button', { name: '重试' }).click();
  await expect(webhooks.getByText('暂无 Webhook')).toBeVisible();
  await webhooks.getByRole('button', { name: '创建 Webhook' }).click();
  await webhooks.getByLabel('接收地址').fill(created.url);
  await webhooks.getByRole('button', { name: '保存 Webhook' }).click();
  await expect(webhooks.getByLabel('Webhook 签名密钥', { exact: true })).toHaveValue(secret);
  await webhooks.getByRole('button', { name: '关闭签名密钥' }).click();
  await expect(webhooks.getByLabel('Webhook 签名密钥', { exact: true })).toHaveCount(0);
  await expect(webhooks.getByText(created.url)).toBeVisible();
  await expect(webhooks.getByText('已启用')).toBeVisible();
  await webhooks.getByRole('button', { name: '停用 Webhook ' + created.url }).click();
  await webhooks.getByRole('button', { name: '确认停用' }).click();
  await expect(webhooks.getByText('已禁用')).toBeVisible();
  await page.reload();
  await expect(webhooks.getByText(created.url)).toBeVisible();
  await expect(webhooks.getByLabel('Webhook 签名密钥', { exact: true })).toHaveCount(0);
});

test('copy and download include later pages of the deployment log in order', async ({ page, context }) => {
  await login(page);
  await context.grantPermissions(['clipboard-read', 'clipboard-write']);
  const id = 'f647ad91-7ccc-4aff-8b8d-3f3d0816c125';
  const path = '**/api/v1/deployments/' + id;
  const createdAt = '2026-12-02T12:00:00.000Z';
  const log = { createdAt, level: 'INFO', stage: 'VERIFYING' };
  await page.route(path, route => route.fulfill({ json: { id, provider: 'cloudflare-pages', status: 'SUCCESS', createdAt } }));
  await page.route(path + '/logs', route => route.fulfill({ json: { items: Array.from({ length: 500 }, (_, i) => ({
    ...log, id: i + 1, message: '校验记录 ' + (i + 1),
  })) } }));
  await page.route(new RegExp('/api/v1/deployments/' + id + '/logs\\?after=500$'), route => route.fulfill({ json: { items: [
    { ...log, id: 501, stage: 'SUCCESS', message: '远程状态与 HTTPS 入口内容均已验证' },
  ] } }));

  await page.goto('/deployments/' + id);
  await page.getByRole('button', { name: '复制日志' }).click();
  await expect(page.getByRole('status', { name: '日志复制结果' })).toContainText('已复制');
  const clipboard = (await page.evaluate(() => navigator.clipboard.readText())).replace(/\r\n/g, '\n');
  const lines = clipboard.trimEnd().split('\n');
  expect(lines).toHaveLength(501);
  expect(lines[0]).toBe('[' + createdAt + '] INFO VERIFYING 校验记录 1');
  expect(lines.at(-1)).toBe('[' + createdAt + '] INFO SUCCESS 远程状态与 HTTPS 入口内容均已验证');
  const pendingDownload = page.waitForEvent('download');
  await page.getByRole('button', { name: '下载日志' }).click();
  const download = await pendingDownload;
  expect(download.suggestedFilename()).toBe('deployment-' + id + '.log');
  expect(await readFile(await download.path(), 'utf8')).toBe(clipboard);
});
