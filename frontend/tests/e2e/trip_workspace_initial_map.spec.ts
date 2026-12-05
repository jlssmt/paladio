import { test, expect } from '@playwright/test';
import { getCorsHeaders, mockAuthenticatedUser } from './test-utils';

const tripPath = '/trips/map-defer';

test('direct Agent opens its socket before the map, Plan loads the map', async ({ page }) => {
  test.setTimeout(60000);
  let agentSockets = 0;
  await page.routeWebSocket(/.*\/api\/ws\/trip-agent\/.*/, (ws) => {
    agentSockets += 1;
    ws.onMessage(() => {});
  });

  await page.route(/.*\/api(\/v1)?\/.*/, async (route) => {
    if (route.request().method() === 'OPTIONS') {
      await route.fulfill({ status: 204, headers: getCorsHeaders(route) });
      return;
    }
    await route.fulfill({
      headers: getCorsHeaders(route),
      contentType: 'application/json',
      body: route.request().url().includes('/currency/')
        ? JSON.stringify({ currency: 'EUR', symbol: 'EUR', rate: 1 })
        : '[]',
    });
  });
  await mockAuthenticatedUser(page);
  await page.route(/\/api(\/v1)?\/system\/llm\/config(?:\?.*)?$/, async (route) => {
    await route.fulfill({
      headers: getCorsHeaders(route),
      json: {
        provider: 'synthetic',
        model: 'synthetic',
        supported_providers: {},
        configured_providers: {},
      },
    });
  });
  await page.route(/\/api(\/v1)?\/trips\/map-defer\/?(\?.*)?$/, async (route) => {
    await route.fulfill({
      headers: getCorsHeaders(route),
      json: {
        id: 'map-defer',
        destination: 'Lisbon',
        start_date: '2027-05-01',
        end_date: '2027-05-03',
        status: 'planned',
        itinerary_data: { days: [] },
      },
    });
  });

  await page.goto(`${tripPath}?workspace=1&tab=agent`, { waitUntil: 'domcontentloaded' });
  await expect(page.getByTestId('tab-agent')).toBeVisible();
  await expect.poll(() => agentSockets).toBeGreaterThan(0);
  await page.waitForTimeout(750);
  await expect(page.getByTestId('trip-map')).toHaveCount(0);
  const socketsAfterAgent = agentSockets;

  await page.getByTestId('tab-route').click();
  await expect(page.getByTestId('trip-map')).toBeVisible({ timeout: 15000 });
  expect(agentSockets).toBe(socketsAfterAgent);

  await page.goto(`${tripPath}?workspace=1`, { waitUntil: 'domcontentloaded' });
  await expect(page.getByTestId('trip-map')).toBeVisible({ timeout: 15000 });
  expect(agentSockets).toBe(socketsAfterAgent);
});
