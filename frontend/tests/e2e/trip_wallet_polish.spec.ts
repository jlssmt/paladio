import { expect, test } from '@playwright/test';
import { getCorsHeaders, mockAuthenticatedUser } from './test-utils';

const tripPath = '/trips/wallet-polish';

test.beforeEach(async ({ page }) => {
  await mockAuthenticatedUser(page);
  await page.route(/\/api(\/v1)?\/trips\/wallet-polish\/?(\?.*)?$/, async (route) => {
    await route.fulfill({
      headers: getCorsHeaders(route),
      json: {
        id: 'wallet-polish',
        destination: 'Tokyo',
        end_date: '2020-01-03',
        itinerary_data: { days: [] },
      },
    });
  });
});

test('reload restores the workspace tab and preserves existing deep-link parameters', async ({ page }) => {
  const deepLink = `${tripPath}?workspace=1&tab=collections#trip`;
  await page.goto(deepLink, { waitUntil: 'domcontentloaded' });
  const tabs = page.getByRole('tablist', { name: 'Trip views' });
  const sidebar = page.getByTestId('trip-unified-sidebar');
  await expect(sidebar.getByTestId('tab-saved')).toHaveText('Collections');

  const historyLength = await page.evaluate(() => history.length);
  const wallet = tabs.getByRole('button', { name: 'Wallet', exact: true });
  await wallet.press('Enter');
  await expect(page).toHaveURL(`${tripPath}?workspace=1&tab=collections&workspaceTab=wallet#trip`);
  expect(await page.evaluate(() => history.length)).toBe(historyLength);

  await page.reload({ waitUntil: 'domcontentloaded' });
  await expect(page).toHaveURL(`${tripPath}?workspace=1&tab=collections&workspaceTab=wallet#trip`);
  await expect(page.getByRole('heading', { name: 'Wallet', level: 2, exact: true })).toBeVisible();
  await tabs.getByRole('button', { name: 'Plan', exact: true }).click();
  await expect(page).toHaveURL(deepLink);
  await expect(sidebar.getByTestId('tab-saved')).toHaveText('Collections');

  await page.goto(`${tripPath}?workspace=1&workspaceTab=invalid`, { waitUntil: 'domcontentloaded' });
  await expect(sidebar.getByTestId('tab-route')).toHaveText('Route');
  await expect(page.locator('.trip-workspace-screen > div > .animate-tab-pane')).toHaveCount(0);
});

for (const width of [1600, 390]) {
  test(`Wallet heading matches Photos at ${width}px`, async ({ page }) => {
    await page.setViewportSize({ width, height: 800 });
    await page.goto(`${tripPath}?workspace=1`, { waitUntil: 'domcontentloaded' });
    const tabs = page.getByRole('tablist', { name: 'Trip views' });
    const readHeading = async (tabName: 'Wallet' | 'Photos') => {
      await tabs.getByRole('button', { name: tabName, exact: true }).click();
      const pane = page.locator('.trip-workspace-screen > div > .animate-tab-pane');
      await expect(pane).toBeVisible();
      const heading = pane.locator('h2').first();
      await expect(heading).toHaveText(tabName === 'Wallet' ? 'Wallet' : 'MEDIA VAULT & MOSAIC');
      await heading.evaluate(async (el) => {
        const pane = el.closest<HTMLElement>('.animate-tab-pane');
        if (!pane) throw new Error('Heading is outside its animated tab pane');
        const nextFrame = () => new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));
        await nextFrame();
        await Promise.all(pane.getAnimations().map((animation) => animation.finished));
        await nextFrame();
        await nextFrame();
      });
      await expect(heading).toBeVisible();
      return heading.evaluate((el) => {
        const rect = el.getBoundingClientRect();
        const style = getComputedStyle(el);
        return {
          text: el.textContent?.trim(),
          x: rect.x,
          y: rect.y,
          fontFamily: style.fontFamily,
          fontSize: style.fontSize,
          fontWeight: style.fontWeight,
          color: style.color,
          lineHeight: style.lineHeight,
          textTransform: style.textTransform,
        };
      });
    };

    const wallet = await readHeading('Wallet');
    const photos = await readHeading('Photos');
    expect(wallet.text).toBe('Wallet');
    expect(wallet.textTransform).toBe('uppercase');
    expect(wallet.x).toBeCloseTo(photos.x, 1);
    expect(wallet.y).toBeCloseTo(photos.y, 1);
    expect({
      fontFamily: wallet.fontFamily,
      fontSize: wallet.fontSize,
      fontWeight: wallet.fontWeight,
      color: wallet.color,
      lineHeight: wallet.lineHeight,
    }).toEqual({
      fontFamily: photos.fontFamily,
      fontSize: photos.fontSize,
      fontWeight: photos.fontWeight,
      color: photos.color,
      lineHeight: photos.lineHeight,
    });

    if (width === 390) {
      const pane = page.locator('.trip-workspace-screen > div > .animate-tab-pane');
      await expect.poll(() => pane.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true);
    }
  });

  test(`Wallet scrolls from the center and both sides at ${width}px`, async ({ page }) => {
    await page.setViewportSize({ width, height: 600 });
    await page.goto(`${tripPath}?workspace=1`, { waitUntil: 'domcontentloaded' });
    const sidebar = page.getByTestId('trip-unified-sidebar');
    await expect(sidebar.getByTestId('tab-route')).toHaveText('Route');
    await page.getByRole('tablist', { name: 'Trip views' }).getByRole('button', { name: 'Wallet', exact: true }).click();

    const pane = page.locator('.trip-workspace-screen > div > .animate-tab-pane');
    await expect(pane).toBeVisible();
    await pane.evaluate(async (el) => {
      await Promise.all(el.getAnimations().map((animation) => animation.finished));
    });
    const y = 110;
    const scrollPoints = width === 1600 ? [48, width / 2, width - 8] : [width - 8, 5, width / 2];
    for (const x of scrollPoints) {
      const hitsWallet = await pane.evaluate((el, point) => el.contains(document.elementFromPoint(point.x, point.y)), { x, y });
      expect(hitsWallet, `Wallet should receive pointer input at (${x}, ${y})`).toBe(true);
      await pane.evaluate((el) => { el.scrollTop = 0; });
      await page.mouse.move(x, y);
      await page.mouse.wheel(0, 320);
      await expect.poll(() => pane.evaluate((el) => el.scrollTop), {
        message: `Wallet should scroll at (${x}, ${y})`,
      }).toBeGreaterThan(0);
    }
  });
}
