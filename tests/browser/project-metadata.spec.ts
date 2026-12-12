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

test('project cards prefer a manual cover, then scoped homepage artwork or the default image', async ({ page }) => {
  await login(page);
  const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+nmSgAAAAASUVORK5CYII=', 'base64');
  const requests: string[] = [];
  const brokenCover = 'https://cdn.example.com/removed.png';
  await page.route(coverUrl, route => route.fulfill({ contentType: 'image/png', body: png }));
  await page.route(brokenCover, route => route.fulfill({ status: 404 }));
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
    { id: 'broken', name: '失效封面项目', slug: 'broken', routing: 'STATIC', coverUrl: brokenCover },
  ] } }));
  await page.goto('/projects');
  const cards = page.getByRole('list', { name: '项目卡片' });
  await expect(cards.getByRole('listitem').filter({ hasText: '手动封面项目' }).getByRole('img', { name: '项目封面', exact: true })).toHaveAttribute('src', coverUrl);
  const preview = cards.getByRole('img', { name: '首页预览' });
  await expect(preview).toHaveAttribute('src', /^blob:/);
  await expect.poll(() => preview.evaluate(node => (node as HTMLImageElement).naturalWidth)).toBeGreaterThan(0);
  const fallback = cards.getByRole('listitem').filter({ hasText: '无封面项目' }).getByRole('img', { name: '默认项目封面' });
  await expect.poll(() => fallback.evaluate(node => (node as HTMLImageElement).naturalWidth)).toBeGreaterThan(0);
  const unavailable = cards.getByRole('listitem').filter({ hasText: '失效封面项目' });
  await unavailable.scrollIntoViewIfNeeded();
  await expect(unavailable.getByRole('img', { name: '默认项目封面', exact: true })).toBeVisible();
  await expect.poll(() => requests.includes('broken')).toBe(true);
  await expect(cards.getByText('暂无首页预览')).toHaveCount(0);
  expect(requests).toContain('auto');
  expect(requests).not.toContain('manual');
});

test('project cards open deduplicated live addresses in a new tab and keep project details separate', async ({ page, context }) => {
  await login(page);
  const unified = 'https://demo.example.test/lighthouse/';
  const vercel = 'https://lighthouse.vercel.app/';
  await context.route(unified, route => route.fulfill({ body: 'Published homepage' }));
  await page.route('**/api/v1/projects/*/home-image', route => route.fulfill({ status: 204 }));
  await page.route('**/api/v1/projects', route => route.fulfill({ json: { items: [
    {
      id: projectId, name: '小灯塔', slug: 'lighthouse', routing: 'STATIC', unifiedPublicUrl: unified,
      targets: [
        { currentVersionId: 'live', url: vercel, remoteState: 'ACTIVE' },
        { currentVersionId: 'live', url: unified, remoteState: 'ACTIVE' },
        { currentVersionId: 'live', url: 'https://deleted.example.test/', remoteState: 'DELETED' },
        { currentVersionId: 'live', url: 'https://unknown.example.test/', remoteState: 'UNKNOWN' },
        { currentVersionId: 'live', url: 'javascript:alert(1)', remoteState: 'ACTIVE' },
        { url: 'https://preview.example.test/', remoteState: 'ACTIVE' },
      ],
    },
    { id: 'draft', name: '未发布项目', slug: 'draft', routing: 'STATIC' },
  ] } }));
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto('/projects');
  const card = page.getByRole('listitem').filter({ hasText: '小灯塔' });
  const links = card.getByRole('list', { name: '发布地址' }).getByRole('link');
  await expect(links).toHaveCount(2);
  await expect(links.nth(0)).toHaveAttribute('href', unified);
  await expect(links.nth(1)).toHaveAttribute('href', vercel);
  await expect(card.getByRole('link', { name: /小灯塔/ })).toHaveAttribute('href', '/projects/' + projectId);
  await expect(page.getByRole('listitem').filter({ hasText: '未发布项目' }).getByRole('list', { name: '发布地址' })).toHaveCount(0);
  await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
  const [published] = await Promise.all([page.waitForEvent('popup'), links.nth(0).click()]);
  await expect(published).toHaveURL(unified);
  await expect(page).toHaveURL(/\/projects$/);
  await published.close();
});

test('the project list shows a live site alongside individual hosting results', async ({ page }) => {
  await login(page);
  const unified = 'https://demo.example.test/vitep/';
  await page.route('**/api/v1/projects/*/home-image', route => route.fulfill({ status: 204 }));
  await page.route('**/api/v1/projects', route => route.fulfill({ json: { items: [
    {
      id: projectId, name: 'VitePress 文档验收', slug: 'vitepress', routing: 'STATIC', unifiedPublicUrl: unified,
      targets: [
        { provider: 'cloudflare-pages', deployments: [{ status: 'UNKNOWN', finishedAt: null }] },
        { provider: 'cloudflare-workers', deployments: [{ status: 'VERIFYING' }] },
        { provider: 'vercel', deployments: [{ status: 'FAILED' }] },
        { provider: 'tencent-edgeone', currentVersionId: 'live', deployments: [{ status: 'SUCCESS' }] },
      ],
    },
    {
      id: 'failed', name: '仅发布失败的站点', slug: 'failed', routing: 'STATIC',
      targets: [{ provider: 'vercel', deployments: [{ status: 'FAILED' }] }],
    },
  ] } }));

  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto('/projects');
  const project = page.getByRole('link', { name: /VitePress 文档验收/ });
  const card = page.getByRole('list', { name: '项目卡片' }).getByRole('listitem').filter({ has: project });
  const platforms = card.getByRole('list', { name: '发布平台' });
  await expect(project.getByText('已上线', { exact: true })).toBeVisible();
  await expect(project.getByText('发布失败', { exact: true })).toHaveCount(0);
  await expect(platforms.getByRole('listitem').filter({ hasText: 'Vercel' })).toContainText('发布失败');
  await expect(platforms.getByRole('listitem').filter({ hasText: '腾讯云 EdgeOne' })).toContainText('发布成功');
  await expect(platforms.getByRole('listitem').filter({ hasText: 'Cloudflare Pages' })).toContainText('自动核对中');
  await expect(platforms.getByRole('listitem').filter({ hasText: 'Cloudflare Workers' })).toContainText('验证中');
  await expect(card.getByRole('list', { name: '发布地址' }).getByRole('link')).toHaveAttribute('href', unified);
  await expect(page.getByRole('link', { name: /仅发布失败的站点/ }).getByText('发布失败', { exact: true })).toBeVisible();
  await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);

  await page.getByRole('button', { name: '列表视图' }).click();
  const row = page.getByRole('list', { name: '项目列表' }).getByRole('listitem').filter({ has: project });
  await expect(project.getByText('已上线', { exact: true })).toBeVisible();
  await expect(row.getByRole('list', { name: '发布平台' })).toContainText('Vercel');
  await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
});

test('the project grid fits four compact previews per desktop row and stacks on mobile', async ({ page }) => {
  await login(page);
  await page.route('**/api/v1/projects/*/home-image', route => route.fulfill({ status: 204 }));
  const projects = Array.from({ length: 8 }, (_, index) => ({
    id: String(index), name: `发布项目 ${index + 1}`, slug: `project-${index + 1}`, routing: 'STATIC',
    description: '项目说明，用来验证标题和链接在紧凑卡片里仍然能查看。',
    unifiedPublicUrl: `https://demo.example.test/project-${index + 1}/`,
    updatedAt: '2026-12-12T04:00:00Z',
    targets: [{ provider: 'cloudflare-pages', currentVersionId: 'live', remoteState: 'ACTIVE',
      url: `https://project-${index + 1}.pages.dev/`, deployments: [{ status: 'SUCCESS' }] }],
  }));
  await page.route('**/api/v1/projects', route => route.fulfill({ json: { items: projects } }));
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto('/projects');
  const grid = page.getByRole('list', { name: '项目卡片' });
  await expect(grid.getByRole('heading', { name: '发布项目 8' })).toBeVisible();
  const cards = grid.locator(':scope > li');
  const preview = cards.first().getByRole('img', { name: '默认项目封面' });
  expect((await preview.boundingBox())!.height).toBeLessThanOrEqual(52);
  const box = async (index: number) => (await cards.nth(index).boundingBox())!;
  expect((await box(3)).y).toBe((await box(0)).y);
  expect((await box(4)).y).toBeGreaterThan((await box(0)).y);
  expect((await box(7)).y + (await box(7)).height).toBeLessThan(900);
  await expect(cards.first().getByRole('list', { name: '发布地址' }).getByRole('link')).toHaveCount(2);

  await page.setViewportSize({ width: 390, height: 844 });
  expect((await box(1)).x).toBe((await box(0)).x);
  expect((await box(1)).y).toBeGreaterThan((await box(0)).y);
  await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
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
