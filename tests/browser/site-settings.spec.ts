import { expect, test } from '@playwright/test';
import { randomUUID } from 'node:crypto';

test.skip(!process.env.TEST_DATABASE_URL || !process.env.TEST_REDIS_URL, 'Requires isolated PostgreSQL and Redis');

const settingsPath = '/api/v1/system/site-settings';
const admin = { email: 'integration-admin@deploy.test', password: 'integration-only-strong-password' };

test('platform site settings are saved and update the workbench, login, and browser title', async ({ page, browser, baseURL }) => {
  const originalResponse = await page.request.get(settingsPath);
  expect(originalResponse.status()).toBe(200);
  const { title, subtitle, copyrightText } = await originalResponse.json();
  await page.goto('/');
  await page.getByLabel('邮箱').fill(admin.email);
  await page.getByLabel('密码', { exact: true }).fill(admin.password);
  await page.getByRole('button', { name: '登录', exact: true }).click();
  await page.getByRole('link', { name: '系统设置' }).click();

  const suffix = randomUUID().slice(0, 8);
  const nextTitle = '验收发布平台 ' + suffix;
  const nextSubtitle = '静态文件发布与管理';
  const nextCopyright = '验收环境版权说明';
  try {
    await page.getByLabel('站点标题').fill(nextTitle);
    await page.getByLabel('站点副标题').fill(nextSubtitle);
    await page.getByLabel('附加版权信息').fill(nextCopyright);
    await page.getByRole('button', { name: '保存站点设置' }).click();
    await expect(page.getByText('站点设置已保存')).toBeVisible();
    await expect(page).toHaveTitle(nextTitle);
    await expect(page.locator('head > title')).toHaveCount(1);
    await expect(page.getByRole('link', { name: nextTitle + ' ' + nextSubtitle })).toBeVisible();
    await expect(page.getByRole('contentinfo')).toContainText('五六零人工智能 · ' + nextCopyright);

    await page.reload();
    await expect(page.getByLabel('站点标题')).toHaveValue(nextTitle);
    await page.getByRole('link', { name: '概览', exact: true }).click();
    await expect(page).toHaveTitle(nextTitle);

    const publicPage = await browser.newPage({ baseURL });
    try {
      const initialDocument = await publicPage.request.get('/');
      expect((await initialDocument.text()).match(/<title>([^<]*)<\/title>/)?.[1]).toBe(nextTitle);
      await publicPage.goto('/');
      await expect(publicPage).toHaveTitle(nextTitle);
      await expect(publicPage.getByText(nextTitle, { exact: true })).toBeVisible();
      await expect(publicPage.getByText(nextSubtitle, { exact: true })).toBeVisible();
      await expect(publicPage.getByRole('contentinfo')).toContainText('五六零人工智能 · ' + nextCopyright);
      const settings = await (await publicPage.request.get(settingsPath)).json();
      expect(settings).toEqual({ title: nextTitle, subtitle: nextSubtitle, copyrightText: nextCopyright });
    } finally {
      await publicPage.close();
    }
  } finally {
    const restored = await page.request.put(settingsPath, { headers: { Origin: baseURL! }, data: { title, subtitle, copyrightText } });
    expect(restored.status()).toBe(200);
  }
});

test('site settings writes require a same-origin platform administrator session', async ({ page, playwright, baseURL }) => {
  const origin = { Origin: baseURL! };
  const before = await page.request.get(settingsPath);
  expect(before.status()).toBe(200);
  const data = await before.json();
  expect((await page.request.put(settingsPath, { headers: origin, data })).status()).toBe(401);
  const signedIn = await page.request.post('/api/v1/auth/login', { headers: origin, data: admin });
  expect(signedIn.status()).toBe(201);
  const { workspaces } = await signedIn.json();
  const headers = { ...origin, 'X-Workspace-Id': workspaces[0].id };
  expect((await page.request.put(settingsPath, { data })).status()).toBe(403);
  expect((await page.request.put(settingsPath, { headers: origin, data: { ...data, title: ' ' } })).status()).toBe(400);
  expect((await page.request.put(settingsPath, { headers: origin, data: { ...data, appKey: 'forbidden field' } })).status()).toBe(400);

  const username = 'workspace-admin-' + randomUUID().slice(0, 8);
  const member = { email: username + '@deploy.test', password: admin.password };
  const added = await page.request.post('/api/v1/members', { headers, data: { ...member, role: 'ADMIN' } });
  expect(added.status()).toBe(201);
  const token = await page.request.post('/api/v1/api-tokens', { headers, data: { name: username, scopes: ['projects:read'] } });
  expect(token.status()).toBe(201);
  const { id: tokenId, token: bearer } = await token.json();

  const request = await playwright.request.newContext({ baseURL });
  try {
    expect((await request.put(settingsPath, { headers: { ...origin, Authorization: 'Bearer ' + bearer }, data })).status()).toBe(403);
    expect((await request.post('/api/v1/auth/login', { headers: origin, data: member })).status()).toBe(201);
    expect((await request.put(settingsPath, { headers, data })).status()).toBe(403);
    expect(await (await request.get(settingsPath)).json()).toEqual(data);
  } finally {
    await request.dispose();
    await page.request.delete('/api/v1/api-tokens/' + tokenId, { headers });
    await page.request.delete('/api/v1/members/' + (await added.json()).id, { headers });
  }
});
