import { expect, test } from '@playwright/test';

test('overview fits one desktop screen and opens release records within Projects', async ({ page }) => {
  await page.setViewportSize({ width: 1366, height: 768 });
  const date = '2026-12-03T03:00:00.000Z';
  const releases = Array.from({ length: 6 }, (_, i) => ({
    id: 'release-' + i, provider: 'vercel', status: 'SUCCESS', createdAt: date, verifiedAt: date,
    projectId: 'project-' + i, project: { id: 'project-' + i, name: '首页项目 ' + i },
  }));
  const accounts = Array.from({ length: 5 }, (_, i) => ({
    id: 'account-' + i, name: '测试账户 ' + i, provider: 'vercel', enabled: true, connection: 'CONNECTED',
    scope: 'ACCOUNT', published: 1, remoteUsed: 2, limit: 5, remaining: 3,
    observedAt: new Date().toISOString(), limitSource: 'PLAN_REFERENCE', isUnlimited: false,
  }));
  await page.route('**/api/v1/**', route => route.fulfill({ json: { items: [] } }));
  await page.route('**/api/v1/auth/session', route => route.fulfill({ json: {
    user: { id: 'dashboard-user', email: 'dashboard@deploy.test', globalAdmin: true },
    workspaces: [{ id: 'dashboard-workspace', name: '验收空间', role: 'ADMIN' }],
  } }));
  await page.route('**/api/v1/system/site-settings', route => route.fulfill({ json: { title: '静态发布', subtitle: '', copyrightText: '' } }));
  await page.route('**/api/v1/system/stats', route => route.fulfill({ json: { projects: 6, online: 6, connectedAccounts: 5, deployments: 6 } }));
  await page.route('**/api/v1/deployments?limit=4', route => route.fulfill({ json: { items: releases.slice(0, 4) } }));
  await page.route('**/api/v1/deployments', route => route.fulfill({ json: { items: releases } }));
  await page.route('**/api/v1/provider-accounts/usage', route => route.fulfill({ json: { items: accounts } }));

  await page.goto('/');
  const navigation = page.getByRole('navigation', { name: '主导航' });
  await expect(navigation.getByRole('link', { name: '发布记录', exact: true })).toHaveCount(0);
  await expect(navigation.getByRole('link', { name: '成员与权限', exact: true })).toHaveAttribute('href', '/team');
  await expect(navigation.getByRole('link', { name: '开发接入', exact: true })).toHaveAttribute('href', '/developer');
  const recent = page.getByRole('region', { name: '近期发布' });
  await expect(recent.getByRole('listitem')).toHaveCount(4);
  await expect(recent.getByRole('link', { name: /首页项目 0/ })).toHaveAttribute('href', '/deployments/release-0');
  await expect(page.getByRole('heading', { name: /发布趋势|项目速览/ })).toHaveCount(0);
  const usage = page.getByRole('region', { name: '托管账户用量' });
  await expect(usage.getByRole('article')).toHaveCount(3);
  await expect(usage.getByText('剩余名额')).toHaveCount(3);
  for (const [width, height] of [[1366, 768], [1280, 720], [1024, 768], [390, 844]]) {
    await page.setViewportSize({ width, height });
    await expect.poll(() => page.evaluate(() => [
      document.documentElement.scrollWidth, document.documentElement.scrollHeight,
    ])).toEqual([width, height]);
  }
  await page.setViewportSize({ width: 1366, height: 768 });

  await usage.getByRole('link', { name: '全部用量' }).click();
  await expect(page).toHaveURL(/\/accounts\/usage$/);
  await expect(usage.getByRole('article')).toHaveCount(5);
  await expect(usage.getByText('托管方可见项目', { exact: true })).toHaveCount(5);
  await page.goBack();
  await recent.getByRole('link', { name: '全部发布' }).click();
  await expect(page).toHaveURL(/\/projects\/releases$/);
  const tabs = page.getByRole('navigation', { name: '项目页面' });
  await expect(tabs.getByRole('link', { name: '发布记录' })).toHaveAttribute('aria-current', 'page');
  await expect(navigation.getByRole('link', { name: '项目', exact: true })).toHaveAttribute('aria-current', 'page');
  await expect(page.getByRole('row')).toHaveCount(7);
  await page.goto('/deployments');
  await expect(page).toHaveURL(/\/projects\/releases$/);
  await tabs.getByRole('link', { name: '项目列表' }).click();
  await expect(tabs.getByRole('link', { name: '项目列表' })).toHaveAttribute('aria-current', 'page');
});
