import { expect, test } from '@playwright/test';
import { randomUUID } from 'node:crypto';

test.skip(!process.env.TEST_DATABASE_URL || !process.env.TEST_REDIS_URL, 'Requires isolated PostgreSQL and Redis');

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
