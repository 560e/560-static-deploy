import { expect, test, type Locator, type Page } from '@playwright/test';
import { accountFields, connectionOnlyProviders } from '../../packages/provider-account-settings.js';

async function stubWorkspace(page: Page, { globalAdmin = true, role = 'ADMIN' } = {}) {
  await page.route('**/api/v1/**', route => route.fulfill({ json: { items: [] } }));
  await page.route('**/api/v1/auth/session', route => route.fulfill({ json: {
    user: { id: 'layout-admin', email: 'layout-admin@deploy.test', globalAdmin },
    workspaces: [{ id: 'layout-workspace', name: '布局验收', role }],
  } }));
  await page.route('**/api/v1/system/site-settings', route => route.fulfill({ json: {
    title: '静态发布', subtitle: '', copyrightText: '',
  } }));
}

test('settings links show only the selected page and preserve browser history', async ({ page }) => {
  await stubWorkspace(page);
  const auditRequests: string[] = [];
  const scriptErrors: string[] = [];
  page.on('console', message => {
    if (message.type() === 'error' && message.text().includes('script tag while rendering')) scriptErrors.push(message.text());
  });
  page.on('request', request => {
    if (new URL(request.url()).pathname.endsWith('/api/v1/audit-logs')) auditRequests.push(request.url());
  });
  await page.goto('/settings');
  const navigation = page.getByRole('navigation', { name: '设置分区' });
  await expect(navigation.getByRole('link', { name: '账户与工作空间' })).toHaveAttribute('aria-current', 'page');
  await expect(page.getByRole('region', { name: '工作空间', exact: true })).toBeVisible();
  await expect(page.getByRole('region', { name: '外观', exact: true })).toHaveCount(0);
  expect(auditRequests).toHaveLength(0);

  await navigation.getByRole('link', { name: '外观', exact: true }).click();
  await expect(page).toHaveURL(/\/settings\/appearance$/);
  await expect(page.getByRole('region', { name: '外观', exact: true })).toBeVisible();
  await expect(page.getByRole('region', { name: '工作空间', exact: true })).toHaveCount(0);
  expect(auditRequests).toHaveLength(0);
  await navigation.getByRole('link', { name: '操作日志', exact: true }).click();
  await expect(page).toHaveURL(/\/settings\/audit$/);
  await expect(page.getByRole('region', { name: '近期操作日志' })).toBeVisible();
  await expect.poll(() => auditRequests.length).toBeGreaterThan(0);
  await page.reload();
  await expect(navigation.getByRole('link', { name: '操作日志' })).toHaveAttribute('aria-current', 'page');
  await page.goBack();
  await expect(navigation.getByRole('link', { name: '外观', exact: true })).toHaveAttribute('aria-current', 'page');

  await page.goto('/settings#settings-reports');
  await expect(page).toHaveURL(/\/settings\/reports$/);
  await expect(page.getByRole('region', { name: '项目举报' })).toBeVisible();
  expect(scriptErrors).toEqual([]);
});

test('regular members cannot open administrator settings by URL', async ({ page }) => {
  await stubWorkspace(page, { globalAdmin: false, role: 'MEMBER' });
  await page.goto('/settings/quota');
  const navigation = page.getByRole('navigation', { name: '设置分区' });
  await expect(navigation.getByRole('link')).toHaveText(['账户与工作空间', '账号设置', '微信登录', '外观']);
  await expect(page.getByRole('heading', { name: '此设置不可用' })).toBeVisible();
  await expect(page.getByRole('region', { name: '托管账户配额' })).toHaveCount(0);
  await navigation.getByRole('link', { name: '外观', exact: true }).click();
  await expect(page.getByRole('region', { name: '外观' })).toBeVisible();
  await expect(page.getByRole('group', { name: '站点默认显示模式' })).toHaveCount(0);
});

async function expectAligned(primary: Locator, secondary: Locator, wide: boolean) {
  await expect(primary).toBeVisible();
  await expect(secondary).toBeVisible();
  const first = (await primary.boundingBox())!;
  const second = (await secondary.boundingBox())!;
  if (wide) {
    expect(second.x).toBeGreaterThanOrEqual(first.x + first.width);
    expect(second.y).toBe(first.y);
  } else {
    expect(second.x).toBe(first.x);
    expect(second.y).toBeGreaterThanOrEqual(first.y + first.height);
  }
}

test('account forms group platform, account identity and the protected credential', async ({ page }) => {
  await stubWorkspace(page);
  await page.route('**/api/v1/providers', route => route.fulfill({ json: { items: [
    { id: 'tencent-edgeone', name: '腾讯云 EdgeOne', available: true },
  ] } }));
  await page.route('**/api/v1/provider-accounts', route => route.fulfill({ json: { items: [
    { id: 'saved-account', name: '测试 EdgeOne', provider: 'tencent-edgeone', region: 'china', area: 'mainland',
      connection: 'CONNECTED', credential: { masked: '••••test' } },
  ] } }));

  await page.goto('/accounts');
  await page.getByRole('button', { name: '查看 测试 EdgeOne' }).click();
  const detail = page.getByRole('region', { name: '账户详情' });
  await expect(detail.getByRole('group', { name: '托管平台' })).toContainText('腾讯云 EdgeOne');
  await expect(detail.getByRole('group', { name: '账户标识' })).toContainText('中国大陆');
  await expect(detail.getByRole('group', { name: '访问凭证' })).toContainText('••••test');
  await expect(detail.getByRole('group', { name: '连接验证' })).toContainText('已连接');

  await page.getByRole('button', { name: '连接账户', exact: true }).click();
  const form = page.getByRole('region', { name: '连接托管账户' });
  await expect(form.getByRole('group', { name: '账户标识' }).getByLabel('账户区域')).toHaveValue('global');
  await expect(form.getByRole('group', { name: '访问凭证' }).getByLabel('API Token')).toHaveAttribute('type', 'password');
});

test('all six additional platform cards open the correct account settings', async ({ page }) => {
  await stubWorkspace(page);
  const names = ['Netlify', 'GitHub Pages', 'Render', 'Firebase Hosting', 'SFTP', '自定义服务商'];
  const providers = connectionOnlyProviders.map((id, index) => ({ id, name: names[index], available: false, configurable: true }));
  await page.route('**/api/v1/providers', route => route.fulfill({ json: { items: providers } }));
  await page.goto('/accounts');
  const form = page.getByRole('region', { name: '连接托管账户' });
  for (const { id, name } of providers) {
    await page.getByRole('button', { name: '配置 ' + name }).click();
    await expect(form.getByLabel('托管平台')).toHaveValue(id);
    await expect(form.getByLabel(accountFields[id].label)).toBeVisible();
    await expect(form.getByRole('group', { name: '访问凭证' }).getByLabel(accountFields[id].tokenLabel)).toBeVisible();
  }
  await page.getByRole('button', { name: '配置 SFTP' }).click();
  await expect(form.getByLabel('SSH 主机指纹')).toBeVisible();
});

test('saving a replacement hosting token uses a method supported by the CDN', async ({ page }) => {
  await stubWorkspace(page);
  const account = { id: 'pages-account', name: '测试 Pages', provider: 'cloudflare-pages',
    accountId: '1234567890abcdef1234567890abcdef', connection: 'INVALID', credential: { masked: '••••old1' } };
  const token = 'fixture-replacement-token';
  let accounts = [account];
  await page.route('**/api/v1/provider-accounts', route => route.fulfill({ json: { items: accounts } }));
  const accountPath = '**/api/v1/provider-accounts/' + account.id;
  await page.route(accountPath, route => {
    if (route.request().method() !== 'PUT') return route.fulfill({ status: 400, body: '' });
    accounts = [{ ...account, connection: 'UNTESTED', credential: { masked: '••••oken' } }];
    return route.fulfill({ json: accounts[0] });
  });

  await page.goto('/accounts');
  await page.getByRole('button', { name: '编辑 测试 Pages' }).click();
  const form = page.getByRole('region', { name: '编辑托管账户' });
  await form.getByLabel('新 API Token').fill(token);
  const save = page.waitForResponse(response => response.url().endsWith('/provider-accounts/' + account.id));
  await form.getByRole('button', { name: '保存修改' }).click();
  const response = await save;
  expect(response.request().method()).toBe('PUT');
  expect(response.request().postDataJSON()).toEqual({ name: account.name, token });
  await expect(page.getByText('托管账户已更新。')).toBeVisible();
  await expect(page.getByRole('region', { name: '账户详情' }).getByText('••••oken')).toBeVisible();
});

for (const width of [1440, 390]) {
  test(`administration puts related sections in reading order at ${width}px`, async ({ page }) => {
    await page.setViewportSize({ width, height: 900 });
    await stubWorkspace(page);
    await page.route('**/api/v1/members', route => route.fulfill({ json: { items: [
      { id: 'workspace-member', name: '验收成员', email: 'member@deploy.test', role: 'MEMBER' },
      { id: 'workspace-admin', email: 'admin@deploy.test', role: 'ADMIN' },
    ] } }));

    await page.goto('/team');
    const members = page.getByRole('region', { name: '工作空间成员' });
    const roles = page.getByRole('region', { name: '角色分布' });
    await expect(members.getByText('验收成员')).toBeVisible();
    await expect(roles.getByText('管理员', { exact: true })).toBeVisible();
    await expectAligned(members, roles, width > 1000);

    await page.goto('/developer');
    const tokens = page.getByRole('region', { name: 'API 令牌', exact: true });
    const webhooks = page.getByRole('region', { name: 'Webhook 管理' });
    const guide = page.getByRole('region', { name: '接入指南' });
    await expectAligned(tokens, guide, width > 1000);
    if (width <= 1000) await expectAligned(webhooks, guide, false);

    await page.goto('/settings/site');
    const site = page.getByRole('region', { name: '站点设置' });
    await expect(site.getByRole('group', { name: '站点标识' }).getByLabel('站点标题')).toHaveValue('静态发布');
    await expect(site.getByRole('group', { name: '站点图标' }).getByLabel('选择并保存')).toBeVisible();
    await expectAligned(site, page.getByRole('region', { name: '统一发布域名' }), false);
    const settingsNav = page.getByRole('navigation', { name: '设置分区' });
    await expectAligned(settingsNav, site, width > 1100);
    expect(await page.locator('main').evaluate(element => element.scrollWidth)).toBeLessThanOrEqual(width);
  });
}

for (const width of [1440, 390]) {
  test('settings operations use the same edges and keep dense audit rows at ' + width + 'px', async ({ page }) => {
    await page.setViewportSize({ width, height: 900 });
    await stubWorkspace(page);
    await page.route('**/api/v1/audit-logs?*', route => route.fulfill({ json: { items: [
      { id: 'audit-1', action: 'account.sync', requestId: 'a'.repeat(72), createdAt: '2026-12-03T07:13:00Z' },
      { id: 'audit-2', action: 'project.settings.updated', requestId: 'audit-fixture', createdAt: '2026-12-03T07:12:00Z' },
    ] } }));
    await page.route('**/api/v1/provider-accounts', route => route.fulfill({ json: { items: [
      { id: 'quota-account', name: '账目验收账户', provider: 'cloudflare-workers' },
    ] } }));

    await page.goto('/settings/service-status');
    const navigation = page.getByRole('navigation', { name: '设置分区' });
    let first;
    for (const [link, region] of [
      ['服务状态', '服务状态'], ['托管账户配额', '托管账户配额'], ['项目举报', '项目举报'], ['操作日志', '近期操作日志'],
    ]) {
      await navigation.getByRole('link', { name: link, exact: true }).click();
      const panel = page.getByRole('region', { name: region, exact: true });
      await expect(panel).toBeVisible();
      const box = (await panel.boundingBox())!;
      first ??= box;
      expect(box.x).toBe(first.x);
      expect(box.y).toBe(first.y);
      expect(box.width).toBe(first.width);
    }

    const audit = page.getByRole('region', { name: '近期操作日志' });
    const row = audit.getByRole('row').filter({ hasText: 'project.settings.updated' });
    await expect(row).toBeVisible();
    const cells = await row.getByRole('cell').all();
    expect(cells).toHaveLength(3);
    if (width > 620) {
      const [action, time, request] = await Promise.all(cells.map(cell => cell.boundingBox()));
      expect(action!.y).toBe(time!.y);
      expect(time!.y).toBe(request!.y);
      expect((await row.boundingBox())!.height).toBeLessThanOrEqual(38);
    }

    await navigation.getByRole('link', { name: '账户与工作空间' }).click();
    const workspacePanel = page.getByRole('region', { name: '工作空间', exact: true });
    const usagePanel = page.getByRole('region', { name: '资源用量', exact: true });
    await expect(usagePanel.getByText('发布成功率')).toBeVisible();
    const [workspace, usage] = await Promise.all([workspacePanel.boundingBox(), usagePanel.boundingBox()]);
    if (width > 1000) {
      expect(workspace!.width).toBe(usage!.width);
      expect(workspace!.y).toBe(usage!.y);
      expect(workspace!.height).toBe(usage!.height);
      const [workspaceRows, usageRows] = await Promise.all([
        workspacePanel.locator('dl > div').all(), usagePanel.locator('dl > div').all(),
      ]);
      expect(workspaceRows).toHaveLength(3);
      expect(usageRows).toHaveLength(3);
      for (const [index, row] of workspaceRows.entries()) {
        const [left, right] = await Promise.all([row.boundingBox(), usageRows[index].boundingBox()]);
        expect(left!.y).toBe(right!.y);
        expect(left!.height).toBe(right!.height);
      }
    }

    await navigation.getByRole('link', { name: '托管账户配额' }).click();
    const quota = page.getByRole('region', { name: '托管账户配额' });
    const accountPicker = quota.locator('select[name=accountId]');
    const metricPicker = quota.locator('select[name=metric]');
    await accountPicker.selectOption('quota-account', { timeout: 5000 });
    await expect(metricPicker).toBeVisible();
    const account = (await accountPicker.boundingBox())!;
    const metric = (await metricPicker.boundingBox())!;
    const used = (await quota.locator('input[name=used]').boundingBox())!;
    const observed = (await quota.locator('input[name=observedAt]').boundingBox())!;
    if (width > 620) {
      expect(account.y).toBe(metric.y);
      expect(used.y).toBe(observed.y);
      expect(used.height).toBe(observed.height);
    } else {
      expect(metric.y).toBeGreaterThanOrEqual(account.y + account.height);
      expect(observed.y).toBeGreaterThanOrEqual(used.y + used.height);
    }
    expect(await page.locator('main').evaluate(element => element.scrollWidth <= element.clientWidth + 1)).toBe(true);
  });
}

for (const width of [1440, 1024, 390, 320]) {
  test('settings controls and upload rows stay compact and aligned at ' + width + 'px', async ({ page }) => {
    await page.setViewportSize({ width, height: 900 });
    await stubWorkspace(page);
    await page.route('**/api/v1/system/publishing-domain', route => route.fulfill({ json: {
      hostname: 'demo.560e.com', baseUrl: 'https://demo.560e.com/',
    } }));
    await page.goto('/settings/site');

    const title = page.getByLabel('站点标题', { exact: true });
    const domain = page.getByRole('region', { name: '统一发布域名' });
    await expect(domain.getByLabel('发布域名', { exact: true })).toHaveValue('demo.560e.com');
    const field = (await domain.getByLabel('发布域名', { exact: true }).boundingBox())!;
    const save = (await domain.getByRole('button', { name: '保存发布域名' }).boundingBox())!;
    const titleBox = (await title.boundingBox())!;
    expect(field.height).toBe(titleBox.height);
    expect(field.height).toBeLessThanOrEqual(width <= 620 ? 42 : 38);
    if (save.x > field.x) {
      expect(Math.abs(save.y + save.height - field.y - field.height)).toBeLessThanOrEqual(1);
    } else {
      expect(save.y).toBeGreaterThanOrEqual(field.y + field.height);
    }

    const logo = page.getByRole('group', { name: '站点 Logo', exact: true });
    const fileName = '超长的品牌图片名称'.repeat(8) + '.png';
    // Auto-save clears the draft on success. Verify long names and the retry row on failure.
    await page.route('**/api/v1/system/site-settings/assets/logo', route =>
      route.fulfill({ status: 503, json: { message: '暂时无法保存图片' } }));
    await logo.getByLabel('选择并保存', { exact: true }).setInputFiles({
      name: fileName, mimeType: 'image/png', buffer: Buffer.from('layout-fixture'),
    });
    await expect(logo.getByText(fileName, { exact: true })).toBeVisible();
    await expect(logo.getByRole('button', { name: '重试保存' })).toBeEnabled();
    expect(await page.locator('main').evaluate(element => element.scrollWidth <= element.clientWidth + 1)).toBe(true);
  });
}
