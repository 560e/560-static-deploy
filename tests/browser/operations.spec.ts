import { readFile } from 'node:fs/promises';
import { expect, test, type Page } from '@playwright/test';

async function login(page: Page, globalAdmin = false) {
  await page.route('**/api/v1/system/site-settings', route => route.fulfill({ json: { title: '静态发布', subtitle: '', copyrightText: '' } }));
  await page.route('**/api/v1/auth/session', route => route.fulfill({ json: {
    user: { id: 'operations-user', email: 'operations@deploy.test', globalAdmin },
    workspaces: [{ id: 'operations-workspace', name: '操作验收空间', role: 'ADMIN' }],
  } }));
}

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
