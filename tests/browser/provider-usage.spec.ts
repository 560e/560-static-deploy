import { expect, test, type Page } from '@playwright/test';

const ownAccount = {
  id: 'test-own-account', name: '生产托管账户', provider: 'cloudflare-pages', enabled: true, connection: 'CONNECTED',
  scope: 'ACCOUNT', published: 2, remoteUsed: 15, limit: 100, limitSource: 'PLAN_REFERENCE',
  isUnlimited: false, remaining: 85, observedAt: new Date().toISOString(),
};
const sharedAccount = {
  ...ownAccount, id: 'test-shared-account', name: '共享托管账户', scope: 'WORKSPACE', published: 1,
  remoteUsed: null, limit: null, limitSource: null, remaining: null, observedAt: null,
};

async function setup(page: Page, role: string, account: {
  [Key in keyof typeof ownAccount]: (typeof ownAccount)[Key] | null;
} = ownAccount) {
  await page.route('**/api/v1/auth/session', route => route.fulfill({ json: {
    user: { id: 'usage-user', email: 'provider-usage@deploy.test', globalAdmin: false },
    workspaces: [{ id: 'usage-workspace', name: '配额验收空间', role }],
  } }));
  await page.route('**/api/v1/system/stats', route => route.fulfill({ json: { connectedAccounts: 2 } }));
  await page.route('**/api/v1/{projects,deployments}', route => route.fulfill({ json: { items: [] } }));
  await page.route('**/api/v1/provider-accounts/usage', route => route.fulfill({ json: { items: [account, sharedAccount] } }));
}

test('overview shows account quota alongside workspace usage and preserves the last successful count on failure', async ({ page }) => {
  await setup(page, 'ADMIN');
  const refreshes: unknown[] = [];
  await page.route('**/api/v1/provider-accounts/*/usage/refresh', route => {
    refreshes.push(route.request().postDataJSON());
    if (refreshes.length === 1) return route.fulfill({ status: 502, json: { message: '托管服务暂不可用' } });
    return route.fulfill({ json: { ...ownAccount, remoteUsed: 16, remaining: 84, observedAt: new Date().toISOString() } });
  });
  await page.goto('/');
  const usage = page.getByRole('region', { name: '托管账户用量' });
  const account = usage.getByRole('article', { name: '生产托管账户' });
  const shared = usage.getByRole('article', { name: '共享托管账户' });
  await expect(account.getByText('2', { exact: true })).toBeVisible();
  await expect(account.getByText('15', { exact: true })).toBeVisible();
  await expect(account.getByText('100', { exact: true })).toBeVisible();
  await expect(account.getByText('85', { exact: true })).toBeVisible();
  await expect(account.getByText('套餐参考', { exact: true })).toBeVisible();
  await expect(account.locator('time')).toHaveAttribute('datetime', ownAccount.observedAt);
  await expect(shared.getByText('仅显示本工作空间用量')).toBeVisible();
  await expect(shared.getByText('1', { exact: true })).toBeVisible();
  await expect(shared.getByRole('button')).toHaveCount(0);

  const refresh = account.getByRole('button', { name: '刷新用量' });
  await refresh.click();
  await expect(account.getByRole('alert')).toContainText('刷新失败');
  await expect(account.getByText('15', { exact: true })).toBeVisible();
  await refresh.click();
  await expect(account.getByText('16', { exact: true })).toBeVisible();
  await expect(account.getByText('84', { exact: true })).toBeVisible();
  await expect(account.getByRole('alert')).toHaveCount(0);
  expect(refreshes).toEqual([{ force: true }, { force: true }]);

  await page.setViewportSize({ width: 390, height: 844 });
  await expect(shared.getByText('仅显示本工作空间用量')).toBeVisible();
  await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
});

test('overview automatically refreshes a stale connected account and displays an unlimited quota', async ({ page }) => {
  await setup(page, 'OWNER', { ...ownAccount, observedAt: '2025-01-01T00:00:00Z' });
  const refreshes: { url: string; force: boolean }[] = [];
  await page.route('**/api/v1/provider-accounts/*/usage/refresh', route => {
    refreshes.push({ url: route.request().url(), force: route.request().postDataJSON().force });
    return route.fulfill({ json: {
      ...ownAccount, remoteUsed: 16, limit: null, limitSource: 'PROVIDER_API', isUnlimited: true,
      remaining: null, observedAt: new Date().toISOString(),
    } });
  });
  await page.goto('/');
  const account = page.getByRole('article', { name: '生产托管账户' });
  await expect(account.getByText('无限制', { exact: true }).first()).toBeVisible();
  expect(refreshes).toEqual([{ url: expect.stringContaining('/test-own-account/usage/refresh'), force: false }]);
});

test('overview viewers can see details without triggering a credential refresh', async ({ page }) => {
  await setup(page, 'VIEWER', { ...ownAccount, observedAt: null, remoteUsed: null, remaining: null });
  const refreshes: string[] = [];
  await page.route('**/api/v1/provider-accounts/*/usage/refresh', route => {
    refreshes.push(route.request().url());
    return route.fulfill({ status: 403, json: { message: '当前账号没有此操作权限。' } });
  });
  await page.goto('/');
  const account = page.getByRole('article', { name: '生产托管账户' });
  await expect(account.getByText('尚未查询', { exact: true })).toBeVisible();
  await expect(account.getByText('未知', { exact: true })).toHaveCount(2);
  await expect(account.getByRole('button')).toHaveCount(0);
  expect(refreshes).toEqual([]);
});
