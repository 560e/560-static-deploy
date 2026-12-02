import { expect, test, type Page } from '@playwright/test';

const id = '54bc0bf3-fae0-4b14-8be3-beabdda43df5';
const projectPath = '**/api/v1/projects/' + id;
const previewUrl = 'https://preview.example.com/api/health';
const productionUrl = 'https://api.example.com/health';

const untested = (url: string | null = null) => ({ url, status: null, httpStatus: null, checkedAt: null });

async function mockProject(page: Page) {
  const project = { id, name: '关联后端验收', slug: 'backend-test', routing: 'STATIC' };
  await page.route('**/api/v1/system/site-settings', route => route.fulfill({ json: { title: '静态发布', subtitle: '', copyrightText: '' } }));
  await page.route('**/api/v1/auth/session', route => route.fulfill({ json: {
    user: { id: 'backend-user', email: 'backend@deploy.test', globalAdmin: false },
    workspaces: [{ id: 'backend-workspace', name: '后端验收空间', role: 'ADMIN' }],
  } }));
  await page.route(projectPath, route => route.fulfill({ json: project }));
  await page.route(projectPath + '/{targets,versions}', route => route.fulfill({ json: { items: [] } }));
  await page.route(/\/api\/v1\/deployments\?projectId=/, route => route.fulfill({ json: { items: [] } }));
  return project;
}

test('CloudBase settings persist and check preview and production independently', async ({ page }) => {
  await mockProject(page);
  let config = { provider: 'cloudbase', preview: untested(), production: untested() };
  const changes: unknown[] = [];
  await page.route(projectPath + '/backend', route => {
    if (route.request().method() === 'PATCH') {
      const body = route.request().postDataJSON();
      changes.push(body);
      config = {
        ...config,
        preview: 'previewUrl' in body ? untested(body.previewUrl) : config.preview,
        production: 'productionUrl' in body ? untested(body.productionUrl) : config.production,
      };
    }
    return route.fulfill({ json: config });
  });
  const checks: string[] = [];
  await page.route(projectPath + '/backend/check', route => {
    const { environment } = route.request().postDataJSON();
    checks.push(environment);
    const field = environment === 'PREVIEW' ? 'preview' : 'production';
    config = {
      ...config,
      [field]: { ...config[field], status: field === 'preview' ? 'REACHABLE' : 'AUTH_REQUIRED',
        httpStatus: field === 'preview' ? 204 : 401, checkedAt: '2026-12-03T04:05:00.000Z' },
    };
    return route.fulfill({ json: config });
  });

  await page.goto('/projects/' + id);
  await page.getByRole('tab', { name: '外部后端', exact: true }).click();
  const preview = page.getByRole('group', { name: '预览环境', exact: true });
  const production = page.getByRole('group', { name: '正式环境', exact: true });
  await preview.getByLabel('预览 API 地址').fill(previewUrl);
  await production.getByLabel('正式 API 地址').fill(productionUrl);
  await expect(preview.getByRole('button', { name: '测试连通性' })).toBeDisabled();
  await page.getByRole('button', { name: '保存后端设置' }).click();
  await preview.getByRole('button', { name: '测试连通性' }).click();
  await expect(preview).toContainText('已连通');
  await expect(preview).toContainText('HTTP 204');
  await expect(production).toContainText('未测试');
  await production.getByRole('button', { name: '测试连通性' }).click();
  await expect(production).toContainText('已到达，需认证');
  await expect(production).toContainText('HTTP 401');
  expect(checks).toEqual(['PREVIEW', 'PRODUCTION']);

  const nextPreview = 'https://preview.example.com/another-health';
  const nextProduction = 'https://api2.example.com/health';
  await preview.getByLabel('预览 API 地址').fill(nextPreview);
  await expect(preview).toContainText('保存地址后可测试');
  await expect(production).toContainText('已到达，需认证');
  config = { ...config, production: { ...config.production, url: nextProduction } };
  await page.getByRole('button', { name: '保存后端设置' }).click();
  await expect(preview).toContainText('未测试');
  await expect(production).toContainText('HTTP 401');
  await expect(production.getByLabel('正式 API 地址')).toHaveValue(nextProduction);
  expect(changes).toEqual([{ previewUrl, productionUrl }, { previewUrl: nextPreview }]);
});

test('new project saves both configured CloudBase addresses and opens backend setup', async ({ page }) => {
  const project = await mockProject(page);
  const submissions: unknown[] = [];
  await page.route('**/api/v1/projects', route => route.fulfill({ json: project }));
  let config = { provider: 'cloudbase', preview: untested(), production: untested() };
  await page.route(projectPath + '/backend', route => {
    if (route.request().method() === 'PUT') {
      const body = route.request().postDataJSON();
      submissions.push(body);
      config = { ...config, preview: untested(body.previewUrl), production: untested(body.productionUrl) };
    }
    return route.fulfill({ json: config });
  });
  await page.goto('/projects/new');
  await page.getByLabel('项目名称').fill(project.name);
  await page.getByLabel('项目标识').fill(project.slug);
  await page.getByText('关联腾讯云 CloudBase', { exact: true }).click();
  await page.getByLabel('预览 API 地址').fill(previewUrl);
  await page.getByLabel('正式 API 地址').fill(productionUrl);
  await page.getByRole('button', { name: '创建项目', exact: true }).click();
  await expect(page.getByRole('tab', { name: '外部后端', exact: true })).toHaveAttribute('aria-selected', 'true');
  await expect(page.getByLabel('预览 API 地址')).toHaveValue(previewUrl);
  await expect(page.getByLabel('正式 API 地址')).toHaveValue(productionUrl);
  expect(submissions).toEqual([{ previewUrl, productionUrl }]);
});
