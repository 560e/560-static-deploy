import { expect, test, type Page } from '@playwright/test';

const session = {
  user: { id: 'ui-admin', email: 'ui@deploy.test', globalAdmin: true },
  workspaces: [{ id: 'ui-workspace', name: '界面验收', role: 'ADMIN' }],
};

async function openProjects(page: Page, signedIn = () => true) {
  await page.route('**/api/v1/auth/session', route => signedIn()
    ? route.fulfill({ json: session })
    : route.fulfill({ status: 401, json: { message: '请先登录' } }));
  await page.route('**/api/v1/projects', route => route.fulfill({ json: { items: [] } }));
  await page.goto('/projects');
  await expect(page.getByRole('heading', { name: '项目', exact: true })).toBeVisible();
}

test('the login form submits a username without requiring an email address', async ({ page }) => {
  await page.route('**/api/v1/auth/session', route => route.fulfill({ status: 401 }));
  await page.route('**/api/v1/auth/login', route => route.fulfill({ json: session }));
  await page.route('**/api/v1/projects', route => route.fulfill({ json: { items: [] } }));
  await page.goto('/projects');
  await page.getByLabel('邮箱').fill('fixture-admin');
  await page.getByLabel('密码').fill('fixture-password');
  const signIn = page.waitForRequest('**/api/v1/auth/login', { timeout: 5000 });
  await page.getByRole('button', { name: '登录', exact: true }).click();
  expect((await signIn).postDataJSON()).toMatchObject({ username: 'fixture-admin' });
  await expect(page.getByRole('heading', { name: '项目', exact: true })).toBeVisible();
});

test('the profile shortcut opens account settings and password changes return to login', async ({ page }) => {
  let signedIn = true;
  let username: string | null = null;
  let passwordRequests = 0;
  await page.route('**/api/v1/auth/account', route => route.fulfill({ json: { email: session.user.email, username } }));
  await page.route('**/api/v1/auth/account/username', route => {
    expect(route.request().postDataJSON()).toEqual({ username: 'new-ui-admin' });
    username = 'new-ui-admin';
    return route.fulfill({ json: { email: session.user.email, username } });
  });
  await page.route('**/api/v1/auth/account/password', route => {
    passwordRequests++;
    const body = route.request().postDataJSON();
    if (body.currentPassword !== 'fixture-account-password') {
      return route.fulfill({ status: 400, json: { message: '原密码不正确' } });
    }
    expect(body).toEqual({ currentPassword: 'fixture-account-password', newPassword: 'fixture-next-password' });
    signedIn = false;
    return route.fulfill({ json: { success: true } });
  });
  await page.setViewportSize({ width: 390, height: 844 });
  await openProjects(page, () => signedIn);
  await page.getByRole('link', { name: '账号设置', exact: true }).click();
  await expect(page).toHaveURL(/\/settings\/account$/);
  await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
  await page.getByLabel('登录用户名', { exact: true }).fill('new-ui-admin');
  await page.getByRole('button', { name: '保存用户名' }).click();
  await expect(page.getByText('用户名已更新')).toBeVisible();

  const password = page.getByRole('region', { name: '修改密码' });
  await password.getByLabel('原密码', { exact: true }).fill('wrong-password');
  await password.getByLabel('新密码', { exact: true }).fill('fixture-next-password');
  await password.getByLabel('确认新密码').fill('fixture-other-password');
  await password.getByRole('button', { name: '保存密码' }).click();
  await expect(password.getByRole('alert')).toHaveText('两次输入的新密码不一致');
  expect(passwordRequests).toBe(0);
  await password.getByLabel('确认新密码').fill('fixture-next-password');
  await password.getByRole('button', { name: '保存密码' }).click();
  await expect(password.getByRole('alert')).toHaveText('原密码不正确');
  await password.getByLabel('原密码', { exact: true }).fill('fixture-account-password');
  await password.getByRole('button', { name: '保存密码' }).click();
  await expect(page.getByRole('heading', { name: '登录工作台' })).toBeVisible();
  await expect(page.getByText('密码已更新，请重新登录')).toBeVisible();
  expect(passwordRequests).toBe(2);
});

test('mobile navigation exposes the active route and returns keyboard focus when the menu closes', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await openProjects(page);
  const dock = page.getByRole('navigation', { name: '移动导航' });
  const project = dock.getByRole('link', { name: '项目', exact: true });
  await expect(project).toHaveAttribute('aria-current', 'page');
  expect((await project.boundingBox())!.height).toBeGreaterThanOrEqual(44);

  const open = dock.getByRole('button', { name: /更多.*打开导航/ });
  const menu = page.getByRole('navigation', { name: '主导航' });
  await expect(menu).toBeHidden();
  await expect(open).toBeVisible();
  await open.click();
  await expect(menu.getByRole('link', { name: '系统设置' })).toBeVisible();
  await expect(page.getByRole('combobox', { name: '切换工作空间' })).toHaveCount(0);
  await expect(page.getByRole('button', { name: '关闭导航', exact: true })).toBeFocused();
  await page.keyboard.press('Escape');
  await expect(menu).toBeHidden();
  await expect(open).toBeFocused();

  await open.click();
  await menu.getByRole('link', { name: '系统设置' }).click();
  await expect(page).toHaveURL(/\/settings$/);
  await expect(menu).toBeHidden();
  await expect(dock).toBeVisible();
});

test('a single workspace has no sidebar picker and still scopes project requests', async ({ page }) => {
  const projects = page.waitForRequest('**/api/v1/projects');
  await openProjects(page);
  expect((await projects).headers()['x-workspace-id']).toBe(session.workspaces[0].id);
  await expect(page.getByRole('navigation', { name: '主导航' })).toBeVisible();
  await expect(page.getByRole('combobox', { name: '切换工作空间' })).toHaveCount(0);
});

test('the workspace picker switches scope when more than one workspace is available', async ({ page }) => {
  const second = { id: 'other-workspace', name: '另一工作空间', role: 'MEMBER' };
  await page.route('**/api/v1/{projects,deployments,provider-accounts}', route => route.fulfill({ json: { items: [] } }));
  await page.route('**/api/v1/system/stats', route => route.fulfill({ json: {} }));
  await page.route('**/api/v1/auth/session', route => route.fulfill({ json: {
    ...session, workspaces: [...session.workspaces, second],
  } }));
  await page.goto('/projects');
  const picker = page.getByRole('combobox', { name: '切换工作空间' });
  await expect(picker).toHaveValue(session.workspaces[0].id);
  const secondStats = page.waitForRequest(request =>
    new URL(request.url()).pathname === '/api/v1/system/stats' && request.headers()['x-workspace-id'] === second.id, { timeout: 8000 });
  await picker.selectOption(second.id);
  await secondStats;
  await expect(page.getByRole('heading', { name: '工作台概览' })).toBeVisible();
  await expect(picker).toHaveValue(second.id);
  await page.reload();
  await expect(picker).toHaveValue(second.id);
});

test('the first keyboard stop can skip desktop navigation', async ({ page }) => {
  await openProjects(page);
  await page.addStyleTag({ content: 'nextjs-portal { display: none; }' });
  await page.keyboard.press('Tab');
  await expect(page.getByRole('link', { name: '跳到主要内容' })).toBeFocused();
  await page.keyboard.press('Enter');
  await expect(page.getByRole('main')).toBeFocused();
});

test('a rejected mobile logout is readable and a later login starts with the drawer closed', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  let rejectLogout = true;
  let signedIn = true;
  await page.route('**/api/v1/auth/logout', route => {
    if (rejectLogout) return route.fulfill({ status: 503, json: { message: '暂时无法退出，请重试' } });
    signedIn = false;
    return route.fulfill({ json: { success: true } });
  });
  await page.route('**/api/v1/auth/login', route => {
    signedIn = true;
    return route.fulfill({ json: session });
  });
  await openProjects(page, () => signedIn);
  const more = page.getByRole('button', { name: /打开导航/ });
  await more.click();
  await page.getByRole('button', { name: '退出登录' }).click();
  await expect(more).toBeFocused();
  await expect(page.getByRole('alert').filter({ hasText: '暂时无法退出，请重试' })).toBeVisible();
  rejectLogout = false;
  await more.click();
  await page.getByRole('button', { name: '退出登录' }).click();
  await expect(page).toHaveURL(/\/$/);
  await page.getByLabel('邮箱').fill(session.user.email);
  await page.getByLabel('密码').fill('fixture-password');
  await page.getByRole('button', { name: '登录', exact: true }).click();
  await expect(more).toHaveAttribute('aria-expanded', 'false');
});


test('the saved display mode is applied before Next.js hydration', async ({ page }) => {
  await page.addInitScript(() => localStorage.setItem('560deploy-theme', 'dark'));
  await page.route('**/_next/static/**', route =>
    route.request().resourceType() === 'script' ? route.abort() : route.continue());
  await page.goto('/platform', { waitUntil: 'domcontentloaded' });
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark');
});
