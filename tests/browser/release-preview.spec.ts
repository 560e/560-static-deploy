import { expect, test } from '@playwright/test';

test('a saved artifact can be ranked and queued in a separately supported preview mode', async ({ page }) => {
  const workspace = { id: 'preview-workspace', name: '预览验收', role: 'ADMIN' };
  const project = { id: 'preview-site', name: '版本预览站点', slug: 'preview-site', routing: 'STATIC' };
  const version = { id: 'preview-V1', number: 1 };
  const productionOnly = { id: 'workers', provider: 'cloudflare-workers', name: 'Workers 正式账户', enabled: true };
  const previewAccount = { id: 'vercel', provider: 'vercel', name: 'Vercel 预览账户', enabled: true };
  const target = { id: 'preview-target', accountId: previewAccount.id, provider: 'vercel', remoteState: 'ACTIVE' };
  const route = '**/api/v1';
  await page.route(route + '/auth/session', request => request.fulfill({ json: {
    user: { id: 'preview-user', email: 'preview@deploy.test', globalAdmin: false }, workspaces: [workspace],
  } }));
  await page.route(route + '/projects', request => request.fulfill({ json: { items: [project] } }));
  await page.route(route + '/projects/' + project.id, request => request.fulfill({ json: project }));
  await page.route(route + '/projects/' + project.id + '/versions', request => request.fulfill({ json: { items: [version] } }));
  await page.route(route + '/projects/' + project.id + '/targets', request => request.fulfill({ json: { items: [target] } }));
  await page.route(route + '/provider-accounts', request => request.fulfill({ json: { items: [productionOnly, previewAccount] } }));
  await page.route(route + '/providers', request => request.fulfill({ json: { items: [
    { id: productionOnly.provider, available: true, capabilities: { preview: false } },
    { id: previewAccount.provider, available: true, capabilities: { preview: true } },
  ] } }));
  await page.route(route + '/versions/' + version.id, request => request.fulfill({ json: {
    artifact: { totalBytes: 110, fileCount: 2, manifest: { files: [{ size: 30 }, { size: 80 }] } },
  } }));
  let recommended: unknown;
  await page.route(route + '/providers/recommend', request => {
    recommended = request.request().postDataJSON();
    return request.fulfill({ json: { items: [{ ...previewAccount, recommendation: { projectRemaining: 10,
      history: { successRate: 0.75, observed: 4 }, policy: { estimatedMonthlyCostCnyCents: 500 } } }] } });
  });
  let release: unknown;
  await page.route(route + '/projects/' + project.id + '/deployments', request => {
    release = request.request().postDataJSON();
    return request.fulfill({ status: 201, json: { id: 'preview-batch', deployments: [{ id: 'preview-release' }] } });
  });
  await page.goto(`/deployments/new/${project.id}/${version.id}`);
  await page.getByRole('button', { name: '下一步' }).click();
  await page.getByLabel('发布模式').selectOption('PREVIEW');
  await expect(page.getByRole('checkbox', { name: productionOnly.name })).toHaveCount(0);
  await page.getByLabel('月预算（人民币元）').fill('10');
  await page.getByRole('button', { name: '查看推荐' }).click();
  await page.getByRole('button', { name: '选择此账户' }).click();
  expect(recommended).toEqual({ size: 110, fileCount: 2, maxFileSize: 80, mode: 'PREVIEW', providers: ['vercel'], maxMonthlyCostCnyCents: 1000 });
  await expect(page.getByRole('checkbox', { name: previewAccount.name })).toBeChecked();
  await page.getByRole('button', { name: '提交发布' }).click();
  await expect(page).toHaveURL(/\/deployments\/preview-release$/);
  expect(release).toEqual({ versionId: version.id, mode: 'PREVIEW', targetIds: [target.id] });
});
