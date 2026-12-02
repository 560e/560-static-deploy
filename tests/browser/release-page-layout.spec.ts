import { expect, test, type Page } from '@playwright/test';

const api = '**/api/v1';
const workspace = { id: 'release-layout-workspace', name: '发布验收', role: 'ADMIN' };
const project = { id: 'release-layout-project', name: '发布验收项目', slug: 'release-layout', routing: 'SPA' };
const version = { id: 'release-layout-version', number: 7, routing: 'STATIC', artifact: { originalName: 'docs.zip' } };
const account = { id: 'release-layout-account', name: '文档托管账户', provider: 'vercel', connection: 'CONNECTED' };

async function mockWorkspace(page: Page, projects = [project]) {
  await page.route(api + '/auth/session', route => route.fulfill({ json: {
    user: { id: 'release-layout-user', email: 'release-layout@deploy.test', globalAdmin: false }, workspaces: [workspace],
  } }));
  await page.route(api + '/system/site-settings', route => route.fulfill({ json: { title: '静态发布', subtitle: '', copyrightText: '' } }));
  await page.route(api + '/projects', route => route.fulfill({ json: { items: projects } }));
}

test('the release summary follows the active form alongside desktop and below mobile', async ({ page }) => {
  await mockWorkspace(page);
  await page.route(api + '/projects/' + project.id, route => route.fulfill({ json: project }));
  await page.route(api + '/projects/' + project.id + '/versions', route => route.fulfill({ json: { items: [version] } }));
  await page.route(api + '/projects/' + project.id + '/targets', route => route.fulfill({ json: { items: [] } }));
  await page.route(api + '/provider-accounts', route => route.fulfill({ json: { items: [account] } }));
  await page.route(api + '/providers', route => route.fulfill({ json: { items: [{ id: account.provider, available: true, capabilities: { preview: true } }] } }));

  await page.setViewportSize({ width: 1440, height: 1000 });
  await page.goto(`/deployments/new/${project.id}/${version.id}`);
  const summary = page.getByRole('complementary', { name: '发布概览' });
  const form = page.locator('.wizard-form');
  await expect(summary).toContainText(project.name);
  await expect(summary).toContainText('v7');
  await expect(summary).toContainText('docs.zip');
  await expect(summary).toContainText('静态文件');
  await expect(summary).not.toContainText('单页应用');
  const desktopForm = (await form.boundingBox())!;
  expect((await summary.boundingBox())!.x).toBeGreaterThan(desktopForm.x + desktopForm.width);

  await page.getByRole('button', { name: '下一步' }).click();
  await page.getByRole('checkbox', { name: account.name }).check();
  await expect(summary).toContainText(account.name);
  await expect(summary).toContainText('1 个目标');
  await page.getByLabel('发布模式').selectOption('PREVIEW');
  await expect(summary).toContainText('预览发布');
  await expect(summary).not.toContainText(account.name);
  await expect(page.getByRole('button', { name: '提交发布' })).toBeDisabled();

  await page.setViewportSize({ width: 390, height: 844 });
  const mobileForm = (await form.boundingBox())!;
  expect((await summary.boundingBox())!.y).toBeGreaterThan(mobileForm.y + mobileForm.height);
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
});

test('records filter their results and detail groups verified access with its target', async ({ page }) => {
  const otherProject = { ...project, id: 'failed-project', name: '另一个项目' };
  await mockWorkspace(page, [project, otherProject]);
  const createdAt = '2026-12-01T08:00:00Z';
  const batchId = 'release-layout-batch';
  const site = 'https://verified-release.example.test/';
  const knownTarget = { id: 'layout-known-target', name: '文档站', provider: 'vercel' };
  const unknownTargetId = 'layout-unknown-target';
  const verified = {
    id: 'layout-verified', projectId: project.id, targetId: knownTarget.id, provider: 'vercel',
    batchId, versionId: version.id, createdAt, verifiedAt: createdAt, status: 'SUCCESS', mode: 'PRODUCTION', url: site,
  };
  const failed = {
    id: 'layout-failed', projectId: otherProject.id, targetId: 'other-project-target',
    versionId: 'other-project-version', provider: 'cloudflare-pages', createdAt, status: 'FAILED',
  };
  const unresolved = { ...verified, id: 'layout-unresolved', targetId: unknownTargetId, url: null, verifiedAt: null, status: 'FAILED' };
  await page.route(api + '/deployments', route => route.fulfill({ json: { items: [verified, failed] } }));
  await page.route(api + '/deployment-batches/' + batchId, route => route.fulfill({ json: {
    id: batchId, projectId: project.id, versionId: version.id, status: 'PARTIAL_SUCCESS', deployments: [verified, unresolved],
  } }));
  let targetRequests = 0;
  await page.route(api + '/projects/' + project.id + '/targets', route => {
    expect(route.request().headers()['x-workspace-id']).toBe(workspace.id);
    targetRequests += 1;
    return route.fulfill({ json: { items: [knownTarget] } });
  });
  await page.route(api + '/deployments/' + verified.id, route => route.fulfill({ json: verified }));
  await page.route(api + '/deployments/' + verified.id + '/logs', route => route.fulfill({ json: { items: [{ id: 1, level: 'INFO', message: 'HTTPS 验证完成', createdAt }] } }));

  await page.goto('/deployments');
  const statusFilters = page.getByRole('group', { name: '发布状态' });
  const succeeded = statusFilters.getByRole('button', { name: '已成功' });
  await expect(succeeded).toHaveText('已成功1');
  await succeeded.click();
  await expect(succeeded).toHaveAttribute('aria-pressed', 'true');
  await expect(page.getByRole('link', { name: otherProject.name, exact: true })).toHaveCount(0);
  await page.getByLabel('发布平台').selectOption(failed.provider);
  await expect(page.getByText('没有匹配的发布任务')).toBeVisible();
  await page.getByRole('button', { name: '清除筛选' }).click();
  await expect(page.getByRole('link', { name: otherProject.name, exact: true })).toBeVisible();
  await page.getByRole('link', { name: project.name, exact: true }).click();

  await expect(page.getByRole('heading', { name: '发布已验证' })).toBeVisible();
  await expect(page.getByRole('list', { name: '发布日志' })).toContainText('HTTPS 验证完成');
  const details = page.getByRole('complementary', { name: '托管和任务信息' });
  await expect(details.getByRole('link', { name: '访问站点' })).toHaveAttribute('href', site);
  await expect(details.getByText(knownTarget.id, { exact: true })).toBeVisible();
  await expect(details.getByRole('button', { name: '回滚到此版本' })).toBeVisible();
  await details.getByRole('link', { name: '查看批次' }).click();
  await expect(page.getByRole('progressbar', { name: '已验证目标' })).toHaveAttribute('value', '1');
  const targetLink = page.getByRole('link', { name: knownTarget.name, exact: true });
  await expect(targetLink).toBeVisible();
  await expect(targetLink.locator('..')).toContainText(version.id);
  await expect(page.getByRole('link', { name: '目标 ' + unknownTargetId, exact: true })).toBeVisible();
  await expect(page.getByText(verified.id.slice(0, 12), { exact: true })).toHaveCount(0);
  expect(targetRequests).toBe(1);
});
