import { expect, test, type Locator, type Page } from '@playwright/test';

async function stubWorkspace(page: Page) {
  await page.route('**/api/v1/**', route => route.fulfill({ json: { items: [] } }));
  await page.route('**/api/v1/auth/session', route => route.fulfill({ json: {
    user: { id: 'layout-admin', email: 'layout-admin@deploy.test', globalAdmin: true },
    workspaces: [{ id: 'layout-workspace', name: '布局验收', role: 'ADMIN' }],
  } }));
  await page.route('**/api/v1/system/site-settings', route => route.fulfill({ json: {
    title: '静态发布', subtitle: '', copyrightText: '',
  } }));
}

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

    await page.goto('/settings');
    const site = page.getByRole('region', { name: '站点设置' });
    await expect(site.getByRole('group', { name: '站点标识' }).getByLabel('站点标题')).toHaveValue('静态发布');
    await expect(site.getByRole('group', { name: '站点图标' }).getByLabel('选择文件')).toBeVisible();
    await expectAligned(page.getByRole('region', { name: '外观' }),
      page.getByRole('region', { name: '统一发布域名' }), width > 1000);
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

    await page.goto('/settings');
    const panels = ['服务状态', '托管账户配额', '项目举报', '近期操作日志'].map(name =>
      page.getByRole('region', { name, exact: true }));
    const edges = [];
    for (const panel of panels) {
      await expect(panel).toBeVisible();
      edges.push((await panel.boundingBox())!);
    }
    for (const [index, box] of edges.entries()) {
      expect(box.x).toBe(edges[0].x);
      expect(box.width).toBe(edges[0].width);
      if (index > 0) expect(box.y).toBeGreaterThanOrEqual(edges[index - 1].y + edges[index - 1].height);
    }

    const workspacePanel = page.getByRole('region', { name: '工作空间', exact: true });
    const usagePanel = page.getByRole('region', { name: '资源用量', exact: true });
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

    const row = panels[3].getByRole('row').filter({ hasText: 'project.settings.updated' });
    const cells = await row.getByRole('cell').all();
    expect(cells).toHaveLength(3);
    if (width > 620) {
      const [action, time, request] = await Promise.all(cells.map(cell => cell.boundingBox()));
      expect(action!.y).toBe(time!.y);
      expect(time!.y).toBe(request!.y);
      expect((await row.boundingBox())!.height).toBeLessThanOrEqual(38);
    }

    const accountPicker = panels[1].locator('select[name=accountId]');
    const metricPicker = panels[1].locator('select[name=metric]');
    await accountPicker.selectOption('quota-account', { timeout: 5000 });
    await expect(metricPicker).toBeVisible();
    const account = (await accountPicker.boundingBox())!;
    const metric = (await metricPicker.boundingBox())!;
    const used = (await panels[1].locator('input[name=used]').boundingBox())!;
    const observed = (await panels[1].locator('input[name=observedAt]').boundingBox())!;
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
    await page.goto('/settings');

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
    await logo.getByLabel('选择文件', { exact: true }).setInputFiles({
      name: fileName, mimeType: 'image/png', buffer: Buffer.from('layout-fixture'),
    });
    await expect(logo.getByText(fileName, { exact: true })).toBeVisible();
    await expect(logo.getByRole('button', { name: '上传 Logo' })).toBeEnabled();
    expect(await page.locator('main').evaluate(element => element.scrollWidth <= element.clientWidth + 1)).toBe(true);
  });
}
