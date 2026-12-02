import { expect, test, type Page } from '@playwright/test';

const projectId = '4b52e24e-57c8-4340-a08f-23c7c2827250';
const pagesId = '958d2a05-f853-40e7-a74c-72c873a070fd';
const workersId = '0bbbeb33-3e37-4d7d-a2b0-c3d0036a6486';
const batchId = '1d2cbaf1-bba0-493c-ac0b-aa33f0521a38';
const versionId = '3a423461-00c8-4afa-909f-304524d0e8ee';
const previousVersionId = '05d4d964-623d-471b-aa3e-b4519bd4c997';
const sourcePath = '**/api/v1/projects/' + projectId + '/github-source';
const archivePath = '**/api/v1/projects/' + projectId + '/github-archive';
const initialSource = {
  id: '3f194ca3-b2bb-4b84-8992-d429a5eaedab', owner: 'example', repository: 'docs', ref: 'main', directory: 'dist',
  mode: 'PREVIEW', targetIds: [pagesId], autoSync: false, hasToken: true, lastStatus: 'NOT_RUN', lastErrorCode: null,
  lastCommitSha: null, lastVersionId: null, lastBatchId: null, lastSyncAt: null, nextSyncAt: null,
};

async function projectFixture(page: Page, role: string, archivedAt?: string) {
  const projectPath = '**/api/v1/projects/' + projectId;
  await page.route('**/api/v1/system/site-settings', route => route.fulfill({ json: { title: '五六零静态发布', subtitle: 'Static Deploy', copyrightText: '' } }));
  await page.route('**/api/v1/auth/session', route => route.fulfill({ json: {
    user: { id: 'source-user', email: 'github-source@deploy.test', globalAdmin: false },
    workspaces: [{ id: 'source-workspace', name: 'GitHub 预览验收', role }],
  } }));
  await page.route(projectPath, route => route.fulfill({ json: { id: projectId, slug: 'documentation', name: '产品文档', routing: 'STATIC', archivedAt } }));
  await page.route(sourcePath, route => route.fulfill({ json: { source: null } }));
  await page.route(archivePath, route => route.fulfill({ json: { archive: null } }));
  await page.route(projectPath + '/targets', route => route.fulfill({ json: { items: [
    { id: pagesId, accountId: 'pages-account', provider: 'cloudflare-pages', name: '文档 Pages', remoteState: 'ACTIVE' },
    { id: workersId, accountId: 'workers-account', provider: 'cloudflare-workers', name: '文档 Workers', remoteState: 'ACTIVE' },
  ] } }));
  await page.route(projectPath + '/versions', route => route.fulfill({ json: { items: [
    { id: versionId, number: 3, githubSourceKey: 'fixture-source-version-key' },
    { id: previousVersionId, number: 2 },
    { id: '4f66ae43-c87f-4c31-903a-f411aaf84237', number: 1, canDownload: false },
  ] } }));
  await page.route(/\/api\/v1\/deployments\?projectId=/, route => route.fulfill({ json: { items: [] } }));
  await page.route('**/api/v1/providers', route => route.fulfill({ json: { items: [
    { id: 'cloudflare-pages', available: true, capabilities: { production: true, preview: true } },
    { id: 'cloudflare-workers', available: true, capabilities: { production: true, preview: false } },
  ] } }));
  await page.route('**/api/v1/provider-accounts', route => route.fulfill({ json: { items: [
    { id: 'pages-account', enabled: true }, { id: 'workers-account', enabled: true },
  ] } }));
}

test('GitHub source saves scoped settings and reports a queued deployment without exposing the token', async ({ page }) => {
  await projectFixture(page, 'DEVELOPER');
  let current: object = initialSource;
  const saves: unknown[] = [];
  await page.route(sourcePath, async route => {
    if (route.request().method() === 'PUT') {
      const input = route.request().postDataJSON();
      saves.push(input);
      current = { ...initialSource, ...input };
    }
    return route.fulfill({ json: { source: current } });
  });
  await page.route(sourcePath + '/sync', async route => {
    expect(route.request().method()).toBe('POST');
    current = { ...current, lastStatus: 'QUEUED', lastCommitSha: 'e'.repeat(40), lastVersionId: versionId, lastBatchId: batchId, lastSyncAt: '2026-12-02T12:00:00Z' };
    return route.fulfill({ json: { source: current } });
  });

  await page.goto('/projects/' + projectId);
  await page.getByRole('tab', { name: 'GitHub' }).click();
  await expect(page.getByLabel('Git 引用')).toHaveValue('main');
  await expect(page.getByText('已配置令牌', { exact: true })).toBeVisible();
  await expect(page.getByLabel('GitHub 只读令牌')).toHaveValue('');
  const workers = page.getByRole('checkbox', { name: '文档 Workers', exact: true });
  await expect(workers).toBeDisabled();
  await page.getByLabel('Git 引用').fill('release-2026');
  await page.getByLabel('发布模式').selectOption('PRODUCTION');
  await workers.check();
  await page.getByRole('checkbox', { name: '自动同步并发布' }).check();
  const save = page.getByRole('button', { name: '保存 GitHub 配置' });
  await expect(save).toBeDisabled();
  await page.getByLabel('正式发布确认').fill('documentation');
  await save.click();
  await expect(page.getByRole('status').filter({ hasText: 'GitHub 配置已保存' })).toBeVisible();
  expect(saves).toEqual([{
    owner: 'example', repository: 'docs', ref: 'release-2026', directory: 'dist', targetIds: [pagesId, workersId],
    mode: 'PRODUCTION', autoSync: true, confirmProduction: 'documentation',
  }]);

  await page.getByRole('button', { name: '立即同步' }).click();
  await expect(page.getByText('发布已入队', { exact: true })).toBeVisible();
  await expect(page.getByRole('link', { name: '查看发布批次' })).toHaveAttribute('href', '/deployments/batch/' + batchId);
  await expect(page.getByText('v3', { exact: true })).toBeVisible();
  await page.getByRole('tab', { name: '版本', exact: true }).click();
  const githubVersion = page.locator('.version-row').filter({ hasText: 'GitHub 来源' });
  await expect(githubVersion).toHaveCount(2);
  await expect(githubVersion.getByRole('button', { name: '下载' })).toHaveCount(0);
  await expect(githubVersion.getByRole('link', { name: '发布' })).toHaveCount(2);
  await expect(page.getByRole('button', { name: '下载' })).toHaveCount(1);
});

test('project viewers can inspect GitHub configuration and filtered sync failure', async ({ page }) => {
  await projectFixture(page, 'VIEWER');
  await page.route(sourcePath, route => route.fulfill({ json: { source: { ...initialSource, lastStatus: 'FAILED', lastErrorCode: 'GITHUB_RATE_LIMITED' } } }));
  await page.goto('/projects/' + projectId);
  await page.getByRole('tab', { name: 'GitHub' }).click();
  await expect(page.getByText('example/docs', { exact: true })).toBeVisible();
  await expect(page.getByText('GITHUB_RATE_LIMITED', { exact: true })).toBeVisible();
  await expect(page.getByRole('button', { name: '保存 GitHub 配置' })).toHaveCount(0);
  await expect(page.getByRole('button', { name: '立即同步' })).toHaveCount(0);
  await expect(page.getByLabel('GitHub 只读令牌')).toHaveCount(0);
});

test('GitHub archival of archived projects defaults to private and confirms public versions for the same destination', async ({ page }) => {
  await projectFixture(page, 'ADMIN', '2026-12-01T06:00:00Z');
  let current: object | null = null;
  const writes: unknown[] = [];
  const repositoryUrl = 'https://github.com/example-org/documentation';
  await page.route(archivePath, async route => {
    if (route.request().method() === 'POST') {
      const input = route.request().postDataJSON();
      writes.push(input);
      current = { owner: input.owner, ownerType: input.ownerType, repository: input.repository, visibility: input.visibility,
        status: 'SUCCESS', locked: true, url: repositoryUrl, lastVersionId: input.versionId, commit: 'd'.repeat(40) };
    }
    return route.fulfill({ json: { archive: current } });
  });
  await page.goto('/projects/' + projectId);
  await page.getByRole('tab', { name: 'GitHub', exact: true }).click();
  const panel = page.getByRole('region', { name: '归档到 GitHub' });
  await expect(panel.getByLabel('归档版本')).toHaveValue(versionId);
  await expect(panel.getByLabel('仓库可见性')).toHaveValue('PRIVATE');
  await expect(panel.getByLabel('归档仓库名称')).toHaveValue('documentation');
  await panel.getByLabel('归档版本').selectOption(previousVersionId);
  await panel.getByLabel('所有者类型').selectOption('ORG');
  await panel.getByLabel('归档所有者').fill('example-org');
  await panel.getByLabel('仓库可见性').selectOption('PUBLIC');
  const token = panel.getByLabel('GitHub 归档令牌');
  await expect(token).toHaveAttribute('type', 'password');
  await token.fill('browser-fixture-first-pat');
  await panel.getByRole('checkbox', { name: '我确认归档所选版本' }).check();
  const submit = panel.getByRole('button', { name: '归档所选版本' });
  await expect(submit).toBeDisabled();
  await panel.getByLabel('公开仓库确认').fill('example-org/documentation');
  await submit.click();
  await expect(panel.getByRole('link', { name: 'example-org/documentation' })).toHaveAttribute('href', repositoryUrl);
  await expect(panel.getByText('归档成功', { exact: true })).toBeVisible();
  await expect(panel.getByTitle(previousVersionId)).toHaveText('v2');
  await expect(token).toHaveValue('');
  await expect(panel.getByLabel('归档仓库名称')).toHaveCount(0);
  await expect(panel.getByLabel('仓库可见性')).toHaveCount(0);
  await expect(panel.getByLabel('公开仓库确认')).toHaveValue('');

  await panel.getByLabel('归档版本').selectOption(versionId);
  await token.fill('browser-fixture-second-pat');
  await panel.getByRole('checkbox', { name: '我确认归档所选版本' }).check();
  await expect(submit).toBeDisabled();
  await panel.getByLabel('公开仓库确认').fill('example-org/documentation');
  await submit.click();
  await expect(panel.getByTitle(versionId)).toHaveText('v3');
  await expect(token).toHaveValue('');
  const destination = { owner: 'example-org', ownerType: 'ORG', repository: 'documentation', visibility: 'PUBLIC', confirmed: true, confirmPublic: 'example-org/documentation' };
  expect(writes).toEqual([
    { ...destination, versionId: previousVersionId, token: 'browser-fixture-first-pat' },
    { ...destination, versionId, token: 'browser-fixture-second-pat' },
  ]);
});

test('GitHub archive viewers can see a private repository without access to archive credentials', async ({ page }) => {
  await projectFixture(page, 'VIEWER');
  await page.route(archivePath, route => route.fulfill({ json: { archive: {
    owner: 'archive-owner', ownerType: 'USER', repository: 'documentation', visibility: 'PRIVATE', status: 'SUCCESS', locked: true,
    url: 'https://github.com/archive-owner/documentation', lastVersionId: previousVersionId, commit: 'e'.repeat(40),
  } } }));
  await page.goto('/projects/' + projectId);
  await page.getByRole('tab', { name: 'GitHub', exact: true }).click();
  const panel = page.getByRole('region', { name: '归档到 GitHub' });
  await expect(panel.getByRole('link', { name: 'archive-owner/documentation' })).toBeVisible();
  await expect(panel.getByText('私有', { exact: true })).toBeVisible();
  await expect(panel.getByText('e'.repeat(40), { exact: true })).toBeVisible();
  await expect(panel.getByLabel('GitHub 归档令牌')).toHaveCount(0);
  await expect(panel.getByRole('button', { name: '归档所选版本' })).toHaveCount(0);
});

test('an unknown GitHub archive result retries only the pending immutable version', async ({ page }) => {
  await projectFixture(page, 'ADMIN');
  const destination = { owner: 'archive-owner', ownerType: 'USER', repository: 'documentation', visibility: 'PRIVATE' };
  const calls: unknown[] = [];
  await page.route(archivePath, route => {
    if (route.request().method() === 'POST') {
      calls.push(route.request().postDataJSON());
      return route.fulfill({ json: { archive: { ...destination, locked: true, lastVersionId: previousVersionId, status: 'SUCCESS' } } });
    }
    return route.fulfill({ json: { archive: { ...destination, locked: true, pendingVersionId: previousVersionId, status: 'UNKNOWN' } } });
  });
  await page.goto('/projects/' + projectId);
  await page.getByRole('tab', { name: 'GitHub', exact: true }).click();
  const panel = page.getByRole('region', { name: '归档到 GitHub' });
  const version = panel.getByLabel('归档版本');
  await expect(version).toHaveValue(previousVersionId);
  await expect(version).toBeDisabled();
  await expect(panel.getByLabel('归档仓库名称')).toHaveCount(0);
  await panel.getByLabel('GitHub 归档令牌').fill('browser-fixture-retry-pat');
  await panel.getByRole('checkbox', { name: '我确认归档所选版本' }).check();
  await panel.getByRole('button', { name: '归档所选版本' }).click();
  await expect(panel.getByText('归档成功', { exact: true })).toBeVisible();
  expect(calls).toEqual([{ ...destination, versionId: previousVersionId, confirmed: true, token: 'browser-fixture-retry-pat' }]);
});
