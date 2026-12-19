import { expect, test, type Locator } from '@playwright/test';
import { defaultSiteSettings } from '../../packages/site-settings.js';

async function expectArtwork(element: Locator) {
  await expect(element).toBeVisible();
  const width = await element.evaluate(async node => {
    const source = getComputedStyle(node).backgroundImage.match(/url\("([^"]+\.webp(?:\?[^"]*)?)"\)/i)?.[1];
    if (!source) return 0;
    const image = new Image();
    image.src = source;
    await image.decode();
    return image.naturalWidth;
  });
  expect(width).toBeGreaterThan(0);
}

for (const [width, theme] of [[1440, 'light'], [320, 'dark']] as const) {
  test('login and overview artwork loads at ' + width + 'px in ' + theme + ' mode', async ({ page }) => {
    await page.setViewportSize({ width, height: 800 });
    await page.addInitScript(mode => localStorage.setItem('560deploy-theme', mode), theme);
    await page.route('**/api/v1/**', route => route.fulfill({ json: { items: [] } }));
    const settings = width === 320
      ? { ...defaultSiteSettings, copyrightText: '五六零人工智能科技（北海）有限公司' }
      : defaultSiteSettings;
    await page.route('**/api/v1/system/site-settings', route => route.fulfill({ json: settings }));
    await page.route('**/api/v1/auth/sso', route => route.fulfill({ json: { enabled: false, passwordLoginEnabled: true } }));
    const session = {
      user: { id: 'coast', email: 'coast@deploy.test', globalAdmin: false },
      workspaces: [{ id: 'coast', name: '北海工作空间', role: 'ADMIN' }],
    };
    let signedIn = false;
    await page.route('**/api/v1/auth/session', route => route.fulfill(signedIn ? { json: session } : { status: 401 }));
    await page.route('**/api/v1/auth/login', route => {
      signedIn = true;
      return route.fulfill({ json: session });
    });
    await page.route('**/api/v1/system/stats', route => route.fulfill({ json: {
      projects: 12, online: 8, connectedAccounts: 3, deployments: 24,
    } }));

    await page.goto('/');
    await page.getByLabel('邮箱或用户名').fill('coast@deploy.test');
    await page.getByLabel('密码', { exact: true }).fill('fixture-password');
    await expect(page.locator('html')).toHaveAttribute('data-theme', theme);
    const controls = page.getByRole('group', { name: '切换北海风景' });
    const footer = page.getByRole('contentinfo');
    if (settings.copyrightText) await expect(footer).toContainText(settings.copyrightText);
    const [nextButton, copyright] = await Promise.all([
      controls.getByRole('button', { name: '下一张背景' }).boundingBox(), footer.boundingBox(),
    ]);
    expect(nextButton!.x + nextButton!.width).toBeLessThanOrEqual(copyright!.x);
    await expectArtwork(page.locator('.login-art'));
    await page.getByRole('button', { name: '上一张背景' }).press('Enter');
    await expect(page.locator('.login')).toHaveAttribute('data-scene', '2');
    await expectArtwork(page.locator('.login-art'));
    await page.getByRole('button', { name: '下一张背景' }).click();
    await expect(page.locator('.login')).toHaveAttribute('data-scene', '0');
    await page.getByRole('button', { name: '发布流程' }).click();
    const guide = page.getByRole('complementary', { name: '发布流程' });
    await expect(guide).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(guide).toBeHidden();
    const password = page.getByLabel('密码', { exact: true });
    await page.getByRole('button', { name: '显示密码' }).click();
    await expect(password).toHaveAttribute('type', 'text');
    await page.getByRole('button', { name: '隐藏密码' }).click();
    await expect(password).toHaveAttribute('type', 'password');
    await expect(password).toHaveValue('fixture-password');
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
    await page.getByRole('button', { name: '登录', exact: true }).click();

    await expectArtwork(page.locator('.project-dashboard .page-header'));
    const stats = page.locator('.dashboard-stat');
    await expect(stats).toHaveCount(4);
    await Promise.all((await stats.all()).map(expectArtwork));
    await expect(page.locator('html')).toHaveAttribute('data-theme', theme);
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
    await page.getByRole('link', { name: '开始发布' }).click();
    await expect(page.getByRole('heading', { name: '新建发布', exact: true })).toBeVisible();
  });
}
