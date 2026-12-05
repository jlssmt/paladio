import { test, expect } from '@playwright/test';
import { mockAuthenticatedUser, getCorsHeaders } from './test-utils';

test.describe('Trips Page - Abort Mission Modal', () => {
  test.beforeEach(async ({ page }) => {
    await mockAuthenticatedUser(page);
  });
  test('clicking ABORT opens modal with visible CONFIRM ABORT button', async ({ page }) => {
    const now = new Date();
    const startDate = new Date(now.getTime() + 7 * 24 * 60 * 60 * 1000).toISOString();
    const endDate = new Date(now.getTime() + 14 * 24 * 60 * 60 * 1000).toISOString();

    await page.route(/.*\/api(\/v1)?\/trips(\/dashboard\/summaries)?\/?(\?.*)?$/, async (route) => {
      if (route.request().method() === 'GET') {
        await route.fulfill({
          status: 200,
          headers: getCorsHeaders(route),
          contentType: 'application/json',
          body: JSON.stringify([
            {
              id: 'trip-madrid-1',
              destination: 'Madrid',
              start_date: startDate,
              end_date: endDate,
              itinerary_data: { days: [] },
            },
          ]),
        });
      } else {
        await route.fallback();
      }
    });

    await page.route(/.*\/api(\/v1)?\/market\/summary.*/, async (route) => {
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({ monitored_routes: 0, deals_detected: 0, ticks_scanned_today: 0, avg_savings_pct: 0 }),
      });
    });

    await page.route(/.*\/api(\/v1)?\/market\/routes.*/, async (route) => {
      await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify([]) });
    });

    await page.route(/.*\/api(\/v1)?\/market\/deals.*/, async (route) => {
      await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify([]) });
    });

    await page.goto('/dashboard');
    const card = page.getByTestId('upcoming-trip-card').first();
    await expect(card).toBeVisible();

    const abortBtn = card.getByRole('button', { name: 'ABORT' });
    await expect(abortBtn).toBeVisible();
    await abortBtn.click();

    // Verify modal is open and has title
    await expect(page.getByText('ABORT MISSION?')).toBeVisible();

    // Verify CONFIRM ABORT button is visible and has correct red styling
    const confirmBtn = page.getByRole('button', { name: 'CONFIRM ABORT' });
    await expect(confirmBtn).toBeVisible();

    const color = await confirmBtn.evaluate((el) => window.getComputedStyle(el).backgroundColor);
    // #B3261E corresponds to rgb(179, 38, 30), legacy #DC2626 corresponds to rgb(220, 38, 38)
    expect(['rgb(179, 38, 30)', 'rgb(220, 38, 38)']).toContain(color);

    const cancelBtn = page.getByRole('button', { name: 'CANCEL' });
    await expect(cancelBtn).toBeVisible();
    await cancelBtn.click();

    await expect(page.getByText('ABORT MISSION?')).not.toBeVisible();
  });
});
