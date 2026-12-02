import { test, expect, Page } from '@playwright/test';
import { mockAuthenticatedUser } from './test-utils';

async function mockTrip(page: Page) {
  await page.route(/.*:8000\/api\/trips\/mock-trip-123\/settlement/, async (route) => {
    await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ trip_id: 'mock-trip-123', total_expenses: 0, currency: 'EUR', balances: [], transfers: [] }) });
  });
  await page.route(/.*:8000\/api\/trips\/mock-trip-123\/expenses/, async (route) => {
    await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify([]) });
  });
  await page.route(/.*:8000\/api\/trips\/mock-trip-123\/collections.*/, async (route) => {
    await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify([]) });
  });
  await page.route(/.*:8000\/api\/pois\/poi-sensoji.*/, async (route) => {
    await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ id: 'poi-sensoji', name: 'Senso-ji Temple', category: 'monument', location: { latitude: 35.7148, longitude: 139.7967 } }) });
  });
  await page.route(/.*:8000\/api\/trips\/mock-trip-123$/, async (route) => {
    await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({
      id: 'mock-trip-123', destination: 'Tokyo', start_date: '2027-05-01', end_date: '2027-05-05', status: 'confirmed', participants: [],
      itinerary_data: { days: [{ day: 1, itinerary: { path: [{ poi: { id: 'poi-sensoji', name: 'Senso-ji Temple', category: 'monument', duration_mins: 90, cost_eur: 0, location: { latitude: 35.7148, longitude: 139.7967 } }, arrival_time: 600, departure_time: 690 }] } }] },
    }) });
  });
}

type Box = { x: number; y: number; width: number; height: number };

async function box(page: Page, testId: string): Promise<Box> {
  const loc = page.getByTestId(testId);
  await expect(loc).toBeVisible();
  const b = await loc.boundingBox();
  if (!b) throw new Error(`${testId} has no box`);
  return b;
}

async function iconBox(page: Page, testId: string): Promise<Box> {
  const loc = page.getByTestId(testId).locator('svg');
  const b = await loc.boundingBox();
  if (!b) throw new Error(`${testId} has no icon box`);
  return b;
}

function near(actual: number, expected: number, message: string) {
  expect(Math.abs(actual - expected), message).toBeLessThanOrEqual(1);
}

for (const [name, viewport] of [
  ['desktop', { width: 1440, height: 900 }],
  ['360px', { width: 360, height: 740 }],
] as const) {
  test(`collapse arrows align with their panel edges at ${name}`, async ({ page }) => {
    test.setTimeout(60000);
    await page.setViewportSize(viewport);
    await mockAuthenticatedUser(page);
    await page.routeWebSocket(/.*\/api\/ws\/trip-agent.*/, () => {});
    await mockTrip(page);
    await page.goto('/trips/mock-trip-123');
    await expect(page.getByTestId('trip-unified-sidebar')).toBeVisible({ timeout: 20000 });

    await page.getByTestId('tab-agent').click();
    await page.waitForTimeout(500);

    const panel = await box(page, 'trip-unified-sidebar');
    const collapse = await box(page, 'sidebar-collapse-btn');
    const collapseIcon = await iconBox(page, 'sidebar-collapse-btn');

    near(collapse.x, panel.x + panel.width - 1, 'collapse arrow overlaps its panel edge');
    near(collapse.y, panel.y + 16, 'collapse arrow vertical offset');
    expect(collapse.x, 'collapse arrow is clipped on the left').toBeGreaterThanOrEqual(0);
    expect(collapse.x + collapse.width, 'collapse arrow is clipped on the right').toBeLessThanOrEqual(viewport.width - 16 + 1);
    expect(collapseIcon.width, 'collapse icon width').toBeCloseTo(16, 0);

    await page.getByTestId('sidebar-collapse-btn').click();
    await page.waitForTimeout(700);
    const expand = await box(page, 'sidebar-expand-btn');
    const expandIcon = await iconBox(page, 'sidebar-expand-btn');

    near(expand.y, collapse.y, 'expand and collapse arrows are not vertically aligned');
    near(expand.width, collapse.width, 'expand and collapse arrow widths differ');
    near(expand.height, collapse.height, 'expand and collapse arrow heights differ');
    near(expandIcon.width, collapseIcon.width, 'expand and collapse icon widths differ');
    expect(expand.x, 'expand arrow is clipped on the left').toBeGreaterThanOrEqual(0);
    expect(expand.x + expand.width, 'expand arrow is clipped on the right').toBeLessThanOrEqual(viewport.width);

    await page.getByTestId('sidebar-expand-btn').click();
    await page.waitForTimeout(700);
    await page.getByTestId('tab-route').click();
    await page.waitForTimeout(400);
    await page.getByTestId('poi-stop-card-poi-sensoji').click();
    await page.waitForTimeout(900);

    const drawer = await box(page, 'trip-poi-inspector-drawer');
    const close = await box(page, 'poi-inspector-close-arrow');
    const closeIcon = await iconBox(page, 'poi-inspector-close-arrow');

    near(close.x + close.width, drawer.x + 1, 'inspector close arrow overlaps its panel edge');
    near(close.y, collapse.y, 'sidebar and inspector arrows are not vertically aligned');
    near(close.width, collapse.width, 'sidebar and inspector arrow widths differ');
    near(close.height, collapse.height, 'sidebar and inspector arrow heights differ');
    near(closeIcon.width, collapseIcon.width, 'sidebar and inspector icon widths differ');
    near(closeIcon.height, collapseIcon.height, 'sidebar and inspector icon heights differ');
    expect(close.x + close.width, 'inspector close arrow is clipped on the right').toBeLessThanOrEqual(viewport.width - 16 + 1);

    await page.getByTestId('poi-inspector-close-arrow').click();
    await page.waitForTimeout(800);
    const reopen = await box(page, 'poi-inspector-reopen-arrow');
    near(reopen.width, expand.width, 'closed inspector tab width differs from the sidebar tab');
    near(reopen.height, expand.height, 'closed inspector tab height differs from the sidebar tab');
    near(reopen.y, expand.y, 'closed inspector tab is not aligned with the sidebar tab');
    expect(reopen.x + reopen.width, 'closed inspector tab is clipped on the right').toBeLessThanOrEqual(viewport.width);
  });
}
