import { test, expect, Page } from '@playwright/test';
import { mockAuthenticatedUser } from './test-utils';

const shotPrefix = process.env.GPS_MOBILE_SHOT_PREFIX;

async function shot(page: Page, name: string) {
  if (shotPrefix) {
    await page.screenshot({ path: `${shotPrefix}-${name}.png` });
  }
}

test.describe('Mobile headers at 360x740', () => {
  test.use({
    viewport: { width: 360, height: 740 },
    permissions: ['geolocation'],
    geolocation: { latitude: 35.681, longitude: 139.767 },
  });

  test.beforeEach(async ({ page }) => {
    await mockAuthenticatedUser(page);
    await page.addInitScript(() => {
      localStorage.setItem('paladio-location-notice-seen', '1');
      localStorage.setItem('paladio_taste_seed_dismissed_mock-user-123', '1');
      localStorage.removeItem('paladio-location-enabled');
    });
  });

  test('mobile app header has no location toggle and stays within the viewport', async ({ page }) => {
    await page.goto('/dashboard');
    const header = page.locator('header.mobile-app-header');
    await expect(header).toBeVisible({ timeout: 15000 });
    const dismiss = page.getByRole('button', { name: /Dismiss/i });
    if (await dismiss.isVisible().catch(() => false)) await dismiss.click();
    await shot(page, 'dashboard');
    await expect(header.getByTestId('location-toggle')).toHaveCount(0);
    await expect(header.getByRole('button', { name: /Notifications/i })).toBeVisible();

    const metrics = await header.evaluate((el) => ({
      scrollWidth: el.scrollWidth,
      clientWidth: el.clientWidth,
    }));
    expect(metrics.scrollWidth).toBeLessThanOrEqual(metrics.clientWidth);
  });

  test('trip workspace header keeps the toggle and existing actions usable without adding overflow', async ({ page }) => {
    await page.route(/.*:8000\/api\/trips\/mock-trip-123\/settlement/, async (route) => {
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          trip_id: 'mock-trip-123',
          total_expenses: 0,
          currency: 'EUR',
          balances: [],
          transfers: [],
        }),
      });
    });

    await page.route(/.*:8000\/api\/trips\/mock-trip-123\/expenses/, async (route) => {
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify([]),
      });
    });

    await page.route(/.*:8000\/api\/trips\/mock-trip-123$/, async (route) => {
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          id: 'mock-trip-123',
          destination: 'Tokyo',
          start_date: '2027-05-01',
          end_date: '2027-05-05',
          status: 'confirmed',
          itinerary_data: { days: [] },
          participants: [],
        }),
      });
    });

    await page.goto('/trips/mock-trip-123');
    const header = page.locator('header').first();
    await expect(header).toBeVisible({ timeout: 15000 });
    const toggle = header.getByTestId('location-toggle');
    await expect(toggle).toBeVisible();
    await shot(page, 'trip');

    await expect(toggle).toHaveAttribute('aria-pressed', 'false');
    await toggle.click();
    await expect(toggle).toHaveAttribute('aria-pressed', 'true');
    await toggle.click();
    await expect(toggle).toHaveAttribute('aria-pressed', 'false');

    const toggleBox = await toggle.boundingBox();
    expect(toggleBox).not.toBeNull();
    // Same 32px square as the neighbouring download and share buttons.
    expect(Math.round(toggleBox!.width)).toBe(32);
    expect(Math.round(toggleBox!.height)).toBe(32);

    await expect(header.getByRole('button', { name: /Share/i })).toBeVisible();
    await expect(header.getByRole('link', { name: /DASHBOARD|Control Center/i })).toBeVisible();

    const metrics = await header.evaluate((el) => {
      const toggleEl = el.querySelector<HTMLElement>('[data-testid="location-toggle"]');
      const withToggle = { scrollWidth: el.scrollWidth, clientWidth: el.clientWidth };
      let withoutToggle = withToggle;
      if (toggleEl) {
        const previousDisplay = toggleEl.style.display;
        toggleEl.style.display = 'none';
        withoutToggle = { scrollWidth: el.scrollWidth, clientWidth: el.clientWidth };
        toggleEl.style.display = previousDisplay;
      }
      return { withToggle, withoutToggle };
    });
    await page.evaluate(() => window.scrollTo(0, 0));
    await shot(page, 'trip-without-toggle');

    // The base trip header already overflows on phones; the compact toggle may only
    // add its own width (~48px including the flex gap), never more.
    expect(metrics.withToggle.scrollWidth).toBeLessThanOrEqual(metrics.withoutToggle.scrollWidth + 48);

    await page.mouse.move(0, 0);
    await page.waitForTimeout(250);
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.mouse.move(0, 0);
    await page.waitForTimeout(250);
    const share = header.getByRole('button', { name: /Share/i });
    const readStyle = (locator: typeof toggle) =>
      locator.evaluate((el) => {
        const s = getComputedStyle(el);
        return {
          height: el.getBoundingClientRect().height,
          fontSize: s.fontSize,
          color: s.color,
          border: s.border,
        };
      });
    const toggleDesktop = await readStyle(toggle);
    const shareDesktop = await readStyle(share);
    expect(toggleDesktop.height).toBe(shareDesktop.height);
    expect(toggleDesktop.fontSize).toBe(shareDesktop.fontSize);
    expect(toggleDesktop.color).toBe(shareDesktop.color);
    expect(toggleDesktop.border).toBe(shareDesktop.border);

    await toggle.hover();
    await page.waitForTimeout(250);
    const toggleHoverBorder = await toggle.evaluate((el) => getComputedStyle(el).borderColor);
    await share.hover();
    await page.waitForTimeout(250);
    const shareHoverBorder = await share.evaluate((el) => getComputedStyle(el).borderColor);
    expect(toggleHoverBorder).toBe(shareHoverBorder);
  });
});
