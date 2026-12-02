import { expect, test } from '@playwright/test';

const projectId = '9c80b521-f639-4c28-9fc0-e5e151f88fca';
const sourceId = 'd58b7560-0626-45e8-bc9d-1296bcd91728';
const destinationId = '648a9b99-3c68-4512-aae9-a88bca48a8f6';
const accountId = '3cfcf55b-7fea-43a9-b234-299323d59e0c';
const versionId = '70c78bff-48e6-4276-bb41-2fb9e2fbadb2';
const oldDeploymentId = 'bb520535-fe29-4d65-b752-6a94c3bbeef5';
const deploymentId = 'b697bc0d-7cf2-4f22-a073-0aba37b9d2d8';
const migrationId = '3670fb7f-7666-400a-860c-0ab80b97509d';
const batchId = '0b3000dc-f62f-4b2f-a215-5d0d7d5a2ad1';
const oldUrl = 'https://project-old.pages.dev/';
const newUrl = 'https://project-new.vercel.app/';
const hostname = 'site.example.com';
const readyAt = '2026-12-02T09:00:00Z';
const projectPath = '**/api/v1/projects/' + projectId;

for (const access of ['durable', 'signed-source', 'signed-destination'] as const) test(`project migration confirms verified HTTPS and an eligible domain (${access})`, async ({ page }) => {
  const sourceUrl = access === 'signed-source' ? null : oldUrl;
  const destinationUrl = access === 'signed-destination' ? null : newUrl;
  const source = { id: sourceId, accountId: 'source-account', provider: sourceUrl ? 'cloudflare-pages' : 'tencent-edgeone', name: '旧站',
    remoteState: 'ACTIVE', currentVersionId: versionId, currentDeploymentId: oldDeploymentId, url: sourceUrl };
  const destination = { id: destinationId, accountId, provider: destinationUrl ? 'vercel' : 'tencent-edgeone', name: 'docs-new', remoteState: 'ACTIVE' };
  const migrations: { key: string | undefined; body: unknown }[] = [];
  const creations: unknown[] = [];
  const completions: unknown[] = [];
  let status = '';
  const view = () => ({ id: migrationId, fromTargetId: sourceId, toTargetId: destinationId, versionId, batchId, deploymentId, status,
    oldUrl: sourceUrl, url: status === 'QUEUED' ? null : destinationUrl, verifiedAt: status === 'QUEUED' ? null : readyAt,
    ...(status === 'COMPLETE' && { domainHostname: hostname, completedAt: readyAt }) });

  await page.route('**/api/v1/system/site-settings', route => route.fulfill({ json: { title: '五六零静态发布', subtitle: 'Static Deploy', copyrightText: '' } }));
  await page.route('**/api/v1/auth/session', route => route.fulfill({ json: {
    user: { id: 'migration-user', email: 'migration@deploy.test', globalAdmin: false },
    workspaces: [{ id: 'migration-workspace', name: '迁移验证空间', role: 'ADMIN' }],
  } }));
  await page.route(projectPath, route => route.fulfill({ json: { id: projectId, slug: 'docs', name: '静态文档', routing: 'STATIC' } }));
  await page.route(projectPath + '/targets', route => {
    if (route.request().method() === 'POST') {
      creations.push(route.request().postDataJSON());
      return route.fulfill({ json: destination });
    }
    return route.fulfill({ json: { items: [source, ...(creations.length ? [destination] : [])] } });
  });
  await page.route(projectPath + '/versions', route => route.fulfill({ json: { items: [{ id: versionId, number: 7 }] } }));
  await page.route(/\/api\/v1\/deployments\?projectId=/, route => route.fulfill({ json: { items: [
    { id: oldDeploymentId, targetId: sourceId, projectId, provider: source.provider, versionId, mode: 'PRODUCTION', status: 'SUCCESS', verifiedAt: '2026-12-01T08:00:00Z', url: sourceUrl },
  ] } }));
  await page.route('**/api/v1/provider-accounts', route => route.fulfill({ json: { items: [
    { id: 'source-account', provider: source.provider, name: '现有托管账户', enabled: true, credential: { masked: '••••' } },
    { id: accountId, provider: destination.provider, name: '目标托管账户', enabled: true, credential: { masked: '••••' } },
  ] } }));
  await page.route('**/api/v1/providers', route => route.fulfill({ json: { items: [
    { id: 'cloudflare-pages', name: 'Cloudflare Pages', available: true, capabilities: { production: true } },
    { id: 'vercel', name: 'Vercel', available: true, capabilities: { production: true } },
    { id: 'tencent-edgeone', name: 'EdgeOne', available: true, capabilities: { production: true } },
  ] } }));
  await page.route(projectPath + '/migrations', route => {
    if (route.request().method() === 'GET') return route.fulfill({ json: { items: status ? [view()] : [] } });
    migrations.push({ key: route.request().headers()['idempotency-key'], body: route.request().postDataJSON() });
    if (migrations.length === 1) return route.fulfill({ status: 503, json: { message: '提交未确认，请重试' } });
    status = 'QUEUED';
    return route.fulfill({ json: view() });
  });
  await page.route(projectPath + '/migrations/' + migrationId + '/complete', route => {
    completions.push(route.request().postDataJSON());
    status = 'COMPLETE';
    return route.fulfill({ json: view() });
  });
  await page.route('**/api/v1/dns-zones', route => route.fulfill({ json: { items: [] } }));
  await page.route('**/api/v1/targets/' + sourceId + '/domains', route => route.fulfill({ json: { items: [] } }));
  await page.route('**/api/v1/targets/' + destinationId + '/domains', route => route.fulfill({ json: { items: [
    { id: 'verified-domain', hostname, status: 'ACTIVE', dnsStatus: 'ACTIVE', tlsStatus: 'ACTIVE', verifiedAt: readyAt },
    { id: 'stale-domain', hostname: 'stale.example.com', status: 'ACTIVE', dnsStatus: 'ACTIVE', tlsStatus: 'ACTIVE', verifiedAt: '2026-12-01T08:00:00Z' },
  ] } }));

  await page.goto('/projects/' + projectId);
  await page.getByRole('tab', { name: '跨平台迁移' }).click();
  const form = page.getByRole('region', { name: '跨平台迁移', exact: true });
  await expect(form.getByLabel('旧站托管目标')).toHaveValue(sourceId);
  if (!sourceUrl) await expect(form.getByRole('link', { name: '查看旧站发布' })).toHaveAttribute('href', '/deployments/' + oldDeploymentId);
  await expect(form.getByText('v7', { exact: true })).toBeVisible();
  await form.getByLabel('新站托管账户').selectOption(accountId);
  const start = form.getByRole('button', { name: '开始迁移' });
  await expect(start).toBeDisabled();
  await form.getByRole('checkbox', { name: '我确认在新目标发布旧站当前版本' }).check();
  await start.click();
  await expect(form.getByRole('alert')).toContainText('提交未确认');
  await expect(form.getByLabel('新站托管目标').getByRole('option', { name: 'docs-new' })).toHaveCount(1);
  await expect(form.getByLabel('新目标标识')).not.toHaveAttribute('required');
  await start.click();
  const progress = page.getByRole('region', { name: '迁移记录' });
  if (sourceUrl) await expect(progress.getByRole('link', { name: '旧站地址' })).toHaveAttribute('href', sourceUrl);
  await expect(progress.getByRole('button', { name: '确认迁移完成' })).toHaveCount(0);
  expect(creations).toEqual([{ accountId }]);
  const input = { fromTargetId: sourceId, toTargetId: destinationId, versionId };
  expect(migrations).toEqual([{ key: expect.any(String), body: input }, { key: migrations[0].key, body: input }]);
  expect(migrations[0].key).toMatch(/^[0-9a-f-]{36}$/);

  status = 'READY';
  await progress.getByRole('button', { name: '刷新迁移状态' }).click();
  await expect(progress.getByRole('status').filter({ hasText: '新站 HTTPS 已验证' })).toBeVisible();
  if (destinationUrl) await expect(progress.getByRole('link', { name: '已验证的新站地址' })).toHaveAttribute('href', destinationUrl);
  const detailsLabel = destinationUrl ? '查看目标发布' : '查看发布与临时访问';
  await expect(progress.getByRole('link', { name: detailsLabel })).toHaveAttribute('href', '/deployments/' + deploymentId);
  await progress.getByRole('button', { name: '前往域名管理' }).click();
  await expect(page.getByRole('tab', { name: '域名' })).toHaveAttribute('aria-selected', 'true');
  await page.getByRole('tab', { name: '跨平台迁移' }).click();
  const domains = progress.getByLabel('关联已验证域名');
  await expect(domains.getByRole('option', { name: 'stale.example.com' })).toHaveCount(0);
  await domains.selectOption(hostname);
  await progress.getByRole('checkbox', { name: '我确认新站可访问并完成迁移' }).check();
  const complete = progress.getByRole('button', { name: '确认迁移完成' });
  await expect(complete).toBeDisabled();
  await progress.getByLabel('域名确认').fill(hostname);
  await complete.click();
  await expect(progress.getByText('迁移已确认', { exact: true })).toBeVisible();
  expect(completions).toEqual([{ confirm: true, hostname, confirmHostname: hostname }]);
});
