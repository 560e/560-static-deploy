import { expect, test } from '@playwright/test';
import { randomUUID } from 'node:crypto';

const requiresServices = !process.env.TEST_DATABASE_URL || !process.env.TEST_REDIS_URL;

const settingsPath = '/api/v1/system/site-settings';
const admin = { email: 'integration-admin@deploy.test', password: 'integration-only-strong-password' };

test('a saved personal avatar updates both console entries and survives a refresh', async ({ page, baseURL }) => {
  test.skip(requiresServices, 'Requires isolated PostgreSQL and Redis');
  const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+ip1sAAAAASUVORK5CYII=', 'base64');
  const headers = { Origin: baseURL! };
  const path = '/api/v1/auth/account/avatar';
  expect((await page.request.post('/api/v1/auth/login', { headers, data: admin })).status()).toBe(201);
  try {
    await page.goto('/settings/account');
    const panel = page.getByRole('region', { name: '个人头像' });
    await panel.getByLabel('选择并保存').setInputFiles({ name: 'avatar.png', mimeType: 'image/png', buffer: png });
    await expect(panel.getByRole('status')).toHaveText('用户头像已更新。');
    await expect(page.locator('.sidebar .avatar img')).toHaveAttribute('src', /\/auth\/account\/avatar\?v=/);
    await expect(page.locator('.top-actions .user-avatar-image')).toBeVisible();
    await page.reload();
    await expect(panel.getByRole('img')).toHaveAttribute('src', /\/auth\/account\/avatar\?v=/);
    await panel.getByRole('button', { name: '移除头像' }).click();
    await expect(panel.getByRole('status')).toHaveText('用户头像已移除。');
    await expect(page.locator('.sidebar .avatar img')).toHaveCount(0);
  } finally { await page.request.delete(path, { headers }); }
});

test('uploads both branding images through the real Web proxy and reloads them', async ({ page, baseURL }) => {
  test.skip(requiresServices, 'Requires isolated PostgreSQL and Redis');
  const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+ip1sAAAAASUVORK5CYII=', 'base64');
  const headers = { Origin: baseURL! };
  expect((await page.request.post('/api/v1/auth/login', { headers, data: admin })).status()).toBe(201);
  await page.goto('/settings/site');
  try {
    for (const [kind, label] of [['logo', '站点 Logo'], ['icon', '站点图标']]) {
      const group = page.getByRole('group', { name: label, exact: true });
      const saved = page.waitForResponse(response => new URL(response.url()).pathname === `${settingsPath}/assets/${kind}` && response.request().method() === 'PUT', { timeout: 5000 });
      await group.getByLabel('选择并保存').setInputFiles({ name: 'brand.png', mimeType: 'image/png', buffer: png });
      const response = await saved;
      expect(response.status(), await response.text()).toBe(200);
      await expect(group.getByRole('status')).toContainText('已更新');
    }
    await page.reload();
    const logo = page.locator('.sidebar .brand-logo');
    const icon = page.locator('head link[rel="icon"]');
    await expect(logo).toHaveAttribute('src', /\/assets\/logo\?v=[a-f0-9]{64}$/);
    await expect(icon).toHaveAttribute('href', /\/assets\/icon\?v=[a-f0-9]{64}$/);
    for (const url of [await logo.getAttribute('src'), await icon.getAttribute('href')]) {
      const image = await page.request.get(url!);
      expect(image.status()).toBe(200);
      expect(await image.body()).toEqual(png);
    }
  } finally {
    for (const kind of ['logo', 'icon']) await page.request.delete(`${settingsPath}/assets/${kind}`, { headers });
  }
});

test('platform site settings are saved and update the workbench, login, and browser title', async ({ page, browser, baseURL }) => {
  test.skip(requiresServices, 'Requires isolated PostgreSQL and Redis');
  const originalResponse = await page.request.get(settingsPath);
  expect(originalResponse.status()).toBe(200);
  const originalSettings = await originalResponse.json();
  const { title, subtitle, copyrightText } = originalSettings;
  await page.goto('/');
  await page.getByLabel('邮箱').fill(admin.email);
  await page.getByLabel('密码', { exact: true }).fill(admin.password);
  await page.getByRole('button', { name: '登录', exact: true }).click();
  await page.getByRole('link', { name: '系统设置' }).click();
  await page.getByRole('link', { name: '站点与域名' }).click();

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
      expect(settings).toEqual({ ...originalSettings, title: nextTitle, subtitle: nextSubtitle, copyrightText: nextCopyright });
    } finally {
      await publicPage.close();
    }
  } finally {
    const restored = await page.request.put(settingsPath, { headers: { Origin: baseURL! }, data: { title, subtitle, copyrightText } });
    expect(restored.status()).toBe(200);
  }
});

test('site settings writes require a same-origin platform administrator session', async ({ page, playwright, baseURL }) => {
  test.skip(requiresServices, 'Requires isolated PostgreSQL and Redis');
  const origin = { Origin: baseURL! };
  const before = await page.request.get(settingsPath);
  expect(before.status()).toBe(200);
  const originalSettings = await before.json();
  const { title, subtitle, copyrightText } = originalSettings;
  const data = { title, subtitle, copyrightText };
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
    expect(await (await request.get(settingsPath)).json()).toEqual(originalSettings);
  } finally {
    await request.dispose();
    await page.request.delete('/api/v1/api-tokens/' + tokenId, { headers });
    await page.request.delete('/api/v1/members/' + (await added.json()).id, { headers });
  }
});

test('site logo and favicon can be previewed, uploaded independently and removed', async ({ page, browser, baseURL }) => {
  const logoUrl = settingsPath + '/assets/logo?v=logo-fixture';
  const replacedLogoUrl = settingsPath + '/assets/logo?v=replacement-fixture';
  const iconUrl = settingsPath + '/assets/icon?v=icon-fixture';
  let rejectLogoOnce = true;
  let settings: { title: string; subtitle: string; copyrightText: string; logoUrl?: string; iconUrl?: string } = {
    title: '站点图片验收', subtitle: 'Static Deploy', copyrightText: '',
  };
  const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+nmSgAAAAASUVORK5CYII=', 'base64');
  const fixture = { name: 'branding.png', mimeType: 'image/png', buffer: png };
  const session = {
    user: { id: 'asset-admin', email: 'asset-admin@deploy.test', name: '平台管理员', globalAdmin: true },
    workspaces: [{ id: 'asset-workspace', name: '站点图片验收空间', role: 'ADMIN' }],
  };
  await page.route('**/api/v1/auth/session', route => route.fulfill({ json: session }));
  await page.route('**' + settingsPath, route => {
    if (route.request().method() === 'PUT') {
      const textFields = route.request().postDataJSON();
      expect(Object.keys(textFields).sort()).toEqual(['copyrightText', 'subtitle', 'title']);
      settings = { ...settings, ...textFields };
    }
    return route.fulfill({ json: settings });
  });
  await page.route('**/api/v1/system/stats', route => route.fulfill({ json: {} }));
  await page.route('**/api/v1/system/health', route => route.fulfill({ json: {} }));
  await page.route('**/api/v1/{audit-logs,project-reports,provider-accounts}*', route => route.fulfill({ json: { items: [] } }));
  await page.route('**' + settingsPath + '/assets/**', async route => {
    const request = route.request();
    const kind = new URL(request.url()).pathname.endsWith('/logo') ? 'logo' : 'icon';
    const key = kind === 'logo' ? 'logoUrl' : 'iconUrl';
    if (request.method() === 'GET') return route.fulfill({ contentType: 'image/png', body: png });
    if (request.method() === 'PUT') {
      expect(request.headers()['content-type']).toBe('application/octet-stream');
      expect(request.postDataBuffer()).toEqual(png);
      if (kind === 'logo' && rejectLogoOnce) {
        rejectLogoOnce = false;
        return route.fulfill({ status: 503, json: { message: '暂时无法保存图片' } });
      }
      const nextLogoUrl = settings.logoUrl ? replacedLogoUrl : logoUrl;
      settings = { ...settings, [key]: kind === 'logo' ? nextLogoUrl : iconUrl };
    } else if (request.method() === 'DELETE') {
      delete settings[key];
    }
    return route.fulfill({ json: settings });
  });

  await page.goto('/settings/site');
  const logo = page.getByRole('group', { name: '站点 Logo', exact: true });
  const icon = page.getByRole('group', { name: '站点图标', exact: true });
  await logo.getByLabel('选择并保存').setInputFiles({ name: 'invalid.txt', mimeType: 'text/plain', buffer: Buffer.from('rejected') });
  await expect(logo.getByRole('alert')).toContainText('PNG');
  await logo.getByLabel('选择并保存').setInputFiles(fixture);
  await expect(logo.getByRole('img')).toHaveAttribute('src', /^blob:/);
  await expect(logo.getByRole('alert')).toContainText('暂时无法保存图片');
  await logo.getByRole('button', { name: '重试保存' }).click();
  await expect(page.locator('.sidebar .brand-logo')).toHaveAttribute('src', logoUrl);

  await icon.getByLabel('选择并保存').setInputFiles(fixture);
  await expect(page.locator('head link[rel="icon"]')).toHaveAttribute('href', iconUrl);
  await expect(page.locator('.sidebar .brand-logo')).toHaveAttribute('src', logoUrl);
  await logo.getByLabel('选择并保存').setInputFiles(fixture);
  await expect(page.locator('.sidebar .brand-logo')).toHaveAttribute('src', replacedLogoUrl);
  await page.getByLabel('站点标题').fill('站点外观已保存');
  await page.getByRole('button', { name: '保存站点设置' }).click();
  await expect(page).toHaveTitle('站点外观已保存');
  await expect(page.locator('.sidebar .brand-logo')).toHaveAttribute('src', replacedLogoUrl);
  await expect(page.locator('head link[rel="icon"]')).toHaveAttribute('href', iconUrl);

  const guest = await browser.newPage({ baseURL });
  try {
    await guest.route('**/api/v1/auth/session', route => route.fulfill({ status: 401, json: { message: '请登录' } }));
    await guest.route('**' + settingsPath, route => route.fulfill({ json: settings }));
    await guest.route('**' + settingsPath + '/assets/**', route => route.fulfill({ contentType: 'image/png', body: png }));
    await guest.goto('/');
    await expect(guest.locator('.login .brand-logo')).toHaveAttribute('src', replacedLogoUrl);
    await expect(guest.locator('head link[rel="icon"]')).toHaveAttribute('href', iconUrl);
  } finally {
    await guest.close();
  }

  await icon.getByRole('button', { name: '移除图标' }).click();
  await expect(page.locator('head link[rel="icon"]')).not.toHaveAttribute('href', iconUrl);
  await expect(page.locator('.sidebar .brand-logo')).toHaveAttribute('src', replacedLogoUrl);
  await logo.getByRole('button', { name: '移除 Logo' }).click();
  await expect(page.locator('.sidebar .brand-logo')).toHaveCount(0);
});


test('site appearance persists across sessions and a browser override can return to the default', async ({ page, browser, baseURL }) => {
  let appearance: { accentColor: string; defaultMode: 'system' | 'light' | 'dark' } | undefined;
  const user = { id: 'theme-admin', email: 'theme@deploy.test', globalAdmin: true };
  const workspaces = [{ id: 'theme-workspace', name: '外观验收', role: 'ADMIN' }];
  const read = () => ({ title: '主题验收', subtitle: '', copyrightText: '', appearance });
  await page.route('**/api/v1/**', route => route.fulfill({ json: { items: [] } }));
  await page.route('**/api/v1/auth/session', route => route.fulfill({ json: { user, workspaces } }));
  await page.route('**' + settingsPath, route => route.fulfill({ json: read() }));
  await page.route('**' + settingsPath + '/appearance', route => {
    expect(route.request().method()).toBe('PUT');
    appearance = route.request().postDataJSON();
    return route.fulfill({ json: read() });
  });
  await page.goto('/settings/appearance');
  const panel = page.getByRole('region', { name: '外观', exact: true });
  const siteMode = panel.getByRole('group', { name: '站点默认显示模式' });
  await siteMode.getByRole('button', { name: '夜晚', exact: true }).click();
  await panel.getByLabel('主题颜色 HEX').fill('#ffffff');
  await panel.getByRole('button', { name: '保存外观' }).click();
  await expect(panel.getByRole('status')).toHaveText('站点外观已保存');
  expect(appearance).toEqual({ accentColor: '#ffffff', defaultMode: 'dark' });
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark');
  await expect(page.locator('html')).toHaveCSS('--theme-color', '#ffffff');

  await page.getByRole('button', { name: '切换显示主题' }).click();
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'light');
  await page.reload();
  await expect(siteMode.getByRole('button', { name: '夜晚', exact: true })).toHaveAttribute('aria-pressed', 'true');
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'light');
  await panel.getByRole('button', { name: '使用站点默认' }).click();
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark');

  const guest = await browser.newPage({ baseURL, colorScheme: 'light' });
  try {
    await guest.route('**' + settingsPath, route => route.fulfill({ json: read() }));
    await guest.route('**/api/v1/auth/session', route => route.fulfill({ status: 401, json: {} }));
    await guest.goto('/');
    await expect(guest.getByRole('heading', { name: '登录工作台' })).toBeVisible();
    await expect(guest.locator('html')).toHaveAttribute('data-theme', 'dark');
    await expect(guest.locator('html')).toHaveCSS('--theme-color', '#ffffff');
  } finally {
    await guest.close();
  }
});

test('appearance API validates writes and leaves branding independent', async ({ page, baseURL }) => {
  test.skip(requiresServices, 'Requires isolated PostgreSQL and Redis');
  const path = settingsPath + '/appearance';
  const headers = { Origin: baseURL! };
  const before = await (await page.request.get(settingsPath)).json();
  const data = { defaultMode: 'dark', accentColor: '#BA245F' };
  expect((await page.request.put(path, { headers, data })).status()).toBe(401);
  expect((await page.request.post('/api/v1/auth/login', { headers, data: admin })).status()).toBe(201);
  expect((await page.request.put(path, { data })).status()).toBe(403);
  expect((await page.request.put(path, { headers, data: { ...data, accentColor: 'red' } })).status()).toBe(400);
  expect((await page.request.put(path, { headers, data: { ...data, defaultMode: 'sepia' } })).status()).toBe(400);

  try {
    const updated = await page.request.put(path, { headers, data });
    expect(updated.status()).toBe(200);
    expect(await updated.json()).toEqual({ ...before, appearance: { ...data, accentColor: '#ba245f' } });
    const { title, subtitle, copyrightText } = before;
    expect((await page.request.put(settingsPath, { headers, data: { title, subtitle, copyrightText } })).status()).toBe(200);
    expect((await (await page.request.get(settingsPath)).json()).appearance).toEqual({ ...data, accentColor: '#ba245f' });
  } finally {
    expect((await page.request.put(path, { headers, data: before.appearance })).status()).toBe(200);
  }
});
