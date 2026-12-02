import { expect, test, type Page } from '@playwright/test';

const api = '**/api/v1';
const workspaceId = 'new-project-workspace';
const projectId = '77d8539c-4af4-41f3-aa4d-1ebbe878697e';
const targetId = '958d2a05-f853-40e7-a74c-72c873a070fd';
const accountId = '444b2002-90e6-4aa4-a986-14efa5bf4f03';
const projectPath = api + '/projects/' + projectId;
const target = { id: targetId, accountId, provider: 'cloudflare-workers', name: 'product-docs-77d8539c4a', remoteState: 'ACTIVE' };

async function fixture(page: Page, role = 'DEVELOPER') {
  const projectWrites: unknown[] = [];
  let project = {};
  await page.route(api + '/system/site-settings', route => route.fulfill({ json: { title: '五六零静态发布', subtitle: 'Static Deploy', copyrightText: '' } }));
  await page.route(api + '/auth/session', route => route.fulfill({ json: {
    user: { id: 'project-user', email: 'projects@deploy.test', globalAdmin: false },
    workspaces: [{ id: workspaceId, name: '项目验收', role }],
  } }));
  await page.route(api + '/projects', route => {
    if (route.request().method() !== 'POST') return route.fulfill({ json: { items: projectWrites.length ? [project] : [] } });
    expect(route.request().headers()['x-workspace-id']).toBe(workspaceId);
    const values = route.request().postDataJSON();
    projectWrites.push(values);
    project = { id: projectId, ...values };
    return route.fulfill({ json: project });
  });
  await page.route(projectPath, route => route.fulfill({ json: project }));
  await page.route(projectPath + '/{targets,versions}', route => route.fulfill({ json: { items: [] } }));
  await page.route(/\/api\/v1\/deployments\?projectId=/, route => route.fulfill({ json: { items: [] } }));
  return { projectWrites };
}

test('project catalog keeps the release entry and creates an SPA', async ({ page }) => {
  const { projectWrites } = await fixture(page);
  await page.goto('/projects');
  await expect(page.getByRole('link', { name: '新建发布', exact: true })).toHaveAttribute('href', '/deployments/new');
  await page.locator('.page-header').getByRole('link', { name: '新建项目' }).click();
  await expect(page).toHaveURL('/projects/new');
  await page.getByLabel('项目类型').selectOption('SPA');
  await page.getByLabel('项目名称').fill('Product App');
  await page.getByLabel('项目说明').fill('客户自助应用');
  await expect(page.getByLabel('项目标识')).toHaveValue('product-app');
  await page.getByRole('button', { name: '创建项目', exact: true }).click();
  await expect(page).toHaveURL('/projects/' + projectId);
  await expect(page.getByRole('heading', { name: 'Product App' })).toBeVisible();
  expect(projectWrites).toEqual([{ name: 'Product App', slug: 'product-app', description: '客户自助应用', routing: 'SPA', projectType: '单页应用' }]);
});

test('a VuePress project saves as static without requiring a GitHub source', async ({ page }) => {
  const { projectWrites } = await fixture(page);
  await page.goto('/projects/new');
  await page.getByLabel('项目类型').selectOption('VUEPRESS');
  await page.getByLabel('项目名称').fill('Vue Guide');
  await expect(page.getByLabel('产物分支')).toHaveValue('560-docs/vue-guide');
  await expect(page.getByText('docs/.vuepress/dist', { exact: true })).toBeVisible();
  await page.getByRole('button', { name: '创建项目', exact: true }).click();
  await expect(page).toHaveURL('/projects/' + projectId);
  expect(projectWrites).toEqual([{ name: 'Vue Guide', slug: 'vue-guide', description: '', routing: 'STATIC', projectType: 'VuePress' }]);
});

test('a read-only member cannot enter project creation directly', async ({ page }) => {
  const { projectWrites } = await fixture(page, 'VIEWER');
  await page.goto('/projects');
  await expect(page.getByRole('heading', { name: '项目', exact: true })).toBeVisible();
  await expect(page.getByRole('link', { name: '新建项目' })).toHaveCount(0);
  await page.goto('/projects/new');
  await expect(page.getByText('当前角色无法新建项目')).toBeVisible();
  await expect(page.getByRole('button', { name: '创建项目' })).toHaveCount(0);
  expect(projectWrites).toEqual([]);
});

test('production confirmation gates automatic setup and a source retry reuses the project and target', async ({ page }) => {
  const { projectWrites } = await fixture(page);
  const targetWrites: unknown[] = [];
  const sourceWrites: unknown[] = [];
  const releaseWrites: string[] = [];
  await page.route(api + '/providers', route => route.fulfill({ json: { items: [
    { id: 'cloudflare-workers', name: 'Cloudflare Workers', available: true, capabilities: { production: true } },
    { id: 'cloudflare-pages', name: 'Cloudflare Pages', available: true, capabilities: { production: false } },
  ] } }));
  await page.route(api + '/provider-accounts', route => route.fulfill({ json: { items: [
    { id: accountId, name: '正式站点', provider: 'cloudflare-workers', enabled: true },
    { id: 'disabled', name: '已停用账户', provider: 'cloudflare-workers', enabled: false },
    { id: 'preview', name: '仅预览账户', provider: 'cloudflare-pages', enabled: true },
  ] } }));
  await page.route(projectPath + '/targets', route => {
    if (route.request().method() !== 'POST') return route.fulfill({ json: { items: targetWrites.length ? [target] : [] } });
    expect(route.request().headers()['x-workspace-id']).toBe(workspaceId);
    targetWrites.push(route.request().postDataJSON());
    return route.fulfill({ json: target });
  });
  await page.route(projectPath + '/github-source', route => {
    expect(route.request().method()).toBe('PUT');
    expect(route.request().headers()['x-workspace-id']).toBe(workspaceId);
    sourceWrites.push(route.request().postDataJSON());
    if (sourceWrites.length === 1) return route.fulfill({ status: 503, json: { message: 'GitHub 配置暂时无法保存' } });
    return route.fulfill({ json: { source: { id: 'new-source', lastStatus: 'NOT_RUN', hasToken: true } } });
  });
  await page.route(new RegExp('/api/v1/projects/' + projectId + '/(?:deployments|github-source/sync)$'), route => {
    releaseWrites.push(route.request().method());
    return route.fulfill({ status: 500 });
  });

  await page.goto('/projects/new');
  await page.getByLabel('项目类型').selectOption('VITEPRESS');
  await page.getByLabel('项目名称').fill('Product Docs');
  await page.getByLabel('源码分支').fill('docs/main');
  await expect(page.getByLabel('产物分支')).toHaveValue('560-docs/product-docs');
  const workflow = page.getByLabel('工作流 YAML');
  await expect(workflow).toHaveValue(/docs\/\.vitepress\/dist/);
  await expect(workflow).toHaveValue(/560-docs\/product-docs/);

  await page.getByRole('checkbox', { name: '启用自动同步并正式发布' }).check();
  await page.getByLabel('仓库所有者').fill('example-org');
  await page.getByLabel('仓库名称').fill('documentation');
  const token = page.getByLabel('GitHub 只读令牌');
  await expect(token).toHaveAttribute('type', 'password');
  await token.fill('fixture_read_only_token');
  const account = page.getByLabel('托管账户');
  await expect(account.getByRole('option', { name: /已停用账户|仅预览账户/ })).toHaveCount(0);
  await account.selectOption(accountId);
  const submit = page.getByRole('button', { name: '创建项目', exact: true });
  await expect(submit).toBeDisabled();
  await page.getByLabel('正式发布确认').fill('wrong-slug');
  await expect(submit).toBeDisabled();
  expect(projectWrites).toEqual([]);

  await page.getByLabel('正式发布确认').fill('product-docs');
  await submit.click();
  await expect(page.getByRole('main').getByRole('alert')).toContainText('GitHub 配置暂时无法保存');
  await expect(page.getByRole('link', { name: '查看已创建的项目' })).toHaveAttribute('href', '/projects/' + projectId);
  await expect(page.getByRole('group', { name: '基本资料' }).getByLabel('项目标识')).toBeDisabled();
  await page.getByRole('button', { name: '重试 GitHub 配置' }).click();
  await expect(page.getByRole('status')).toContainText('项目已创建，GitHub 自动发布配置已保存');
  await expect(token).toHaveCount(0);
  await expect(workflow).not.toHaveValue(/fixture_read_only_token/);
  const downloaded = page.waitForEvent('download');
  await page.getByRole('button', { name: '下载工作流' }).click();
  expect((await downloaded).suggestedFilename()).toBe('560-docs.yml');
  expect(projectWrites).toEqual([{ name: 'Product Docs', slug: 'product-docs', description: '', routing: 'STATIC', projectType: 'VitePress' }]);
  expect(targetWrites).toEqual([{ accountId }]);
  expect(sourceWrites).toHaveLength(2);
  expect(sourceWrites[1]).toEqual({
    owner: 'example-org', repository: 'documentation', ref: 'refs/heads/560-docs/product-docs', directory: '.',
    targetIds: [targetId], mode: 'PRODUCTION', autoSync: true, confirmProduction: 'product-docs', token: 'fixture_read_only_token',
  });
  expect(releaseWrites).toEqual([]);
});
