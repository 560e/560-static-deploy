import { expect, test, type Page } from '@playwright/test';

const projectId = '77d8539c-4af4-41f3-aa4d-1ebbe878697e';
const projectPath = '**/api/v1/projects/' + projectId;
const coverUrl = 'https://cdn.example.com/demo-cover.gif';

async function login(page: Page) {
  await page.route('**/api/v1/system/site-settings', route => route.fulfill({ json: { title: '静态发布', subtitle: '', copyrightText: '' } }));
  await page.route('**/api/v1/auth/session', route => route.fulfill({ json: {
    user: { id: 'metadata-user', email: 'metadata@deploy.test', globalAdmin: false },
    workspaces: [{ id: 'metadata-workspace', name: '元数据验收空间', role: 'ADMIN' }],
  } }));
}

test('project browsing toggles between views and settings can update or clear the cover', async ({ page }) => {
  await login(page);
  await page.route(coverUrl, route => route.fulfill({ contentType: 'image/gif', body: Buffer.from('R0lGODlhAQABAAAAACwAAAAAAQABAAA=', 'base64') }));
  let project = { id: projectId, name: '产品说明', slug: 'manual', routing: 'STATIC', projectType: '产品文档', coverUrl: coverUrl as string | null };
  await page.route('**/api/v1/projects', route => route.fulfill({ json: { items: [project] } }));
  await page.route(projectPath, route => {
    if (route.request().method() === 'PATCH') project = { ...project, ...route.request().postDataJSON() };
    return route.fulfill({ json: project });
  });
  await page.route(projectPath + '/{targets,versions}', route => route.fulfill({ json: { items: [] } }));
  await page.route(/\/api\/v1\/deployments\?projectId=/, route => route.fulfill({ json: { items: [] } }));

  await page.goto('/projects');
  const card = page.getByRole('link', { name: /产品说明/ });
  await expect(card.getByText('产品文档')).toBeVisible();
  const cover = page.locator(`img[src="${coverUrl}"]`);
  await expect(cover).toHaveAttribute('referrerpolicy', 'no-referrer');
  await page.getByRole('button', { name: '列表视图' }).click();
  await expect(page.getByRole('button', { name: '列表视图' })).toHaveAttribute('aria-pressed', 'true');
  await expect(page.getByRole('list', { name: '项目列表' })).toBeVisible();
  await page.setViewportSize({ width: 390, height: 844 });
  await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
  await card.click();
  await page.getByRole('tab', { name: '设置' }).click();
  await page.getByLabel('项目类型').fill('内部手册');
  await page.getByLabel('封面图片地址').fill('');
  await page.getByRole('button', { name: '保存设置' }).click();
  await expect(page.getByRole('status')).toContainText('项目设置已保存');
  expect(project).toMatchObject({ projectType: '内部手册', coverUrl: null });
});

test('project cards prefer a manual cover, then show scoped homepage artwork or a placeholder', async ({ page }) => {
  await login(page);
  const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+nmSgAAAAASUVORK5CYII=', 'base64');
  const requests: string[] = [];
  await page.route(coverUrl, route => route.fulfill({ contentType: 'image/png', body: png }));
  await page.route('**/api/v1/projects/*/home-image', route => {
    const id = new URL(route.request().url()).pathname.split('/').at(-2)!;
    requests.push(id);
    expect(route.request().headers()['x-workspace-id']).toBe('metadata-workspace');
    return id === 'auto' ? route.fulfill({ contentType: 'image/png', body: png }) : route.fulfill({ status: 204 });
  });
  await page.route('**/api/v1/projects', route => route.fulfill({ json: { items: [
    { id: 'manual', name: '手动封面项目', slug: 'manual', routing: 'STATIC', coverUrl },
    { id: 'auto', name: '首页预览项目', slug: 'auto', routing: 'STATIC' },
    { id: 'none', name: '无封面项目', slug: 'none', routing: 'STATIC' },
  ] } }));
  await page.goto('/projects');
  const cards = page.getByRole('list', { name: '项目卡片' });
  await expect(cards.getByRole('img', { name: '项目封面' })).toHaveAttribute('src', coverUrl);
  const preview = cards.getByRole('img', { name: '首页预览' });
  await expect(preview).toHaveAttribute('src', /^blob:/);
  await expect.poll(() => preview.evaluate(node => (node as HTMLImageElement).naturalWidth)).toBeGreaterThan(0);
  await expect(cards.getByText('暂无首页预览')).toBeVisible();
  expect(requests).toContain('auto');
  expect(requests).not.toContain('manual');
});

test('project overview compares active target versions with the latest saved artifact', async ({ page }) => {
  await login(page);
  await page.route(projectPath, route => route.fulfill({ json: { id: projectId, name: '版本比较', slug: 'version-compare', routing: 'STATIC' } }));
  await page.route(projectPath + '/versions', route => route.fulfill({ json: { items: [{ id: 'older', number: 2 }, { id: 'latest', number: 4 }] } }));
  await page.route(projectPath + '/targets', route => route.fulfill({ json: { items: [
    { id: 'workers', name: '主站', provider: 'cloudflare-workers', currentVersionId: 'latest' },
    { id: 'pages', name: '备用站', provider: 'cloudflare-pages', currentVersionId: 'older' },
    { id: 'vercel', name: '新目标', provider: 'vercel', currentVersionId: null },
  ] } }));
  await page.route(/\/api\/v1\/deployments\?projectId=/, route => route.fulfill({ json: { items: [] } }));
  await page.goto('/projects/' + projectId);
  const comparison = page.getByRole('region', { name: '托管目标版本对比' });
  await expect(comparison).toContainText('最新保存版本 v4');
  await expect(comparison).toContainText('当前版本 v2');
  await expect(comparison).toContainText('有更新版本');
  await expect(comparison).toContainText('暂无已发布版本');
});
