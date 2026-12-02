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
    await expectAligned(site, page.getByRole('region', { name: '外观' }), width > 1000);
    expect(await page.locator('main').evaluate(element => element.scrollWidth)).toBeLessThanOrEqual(width);
  });
}
