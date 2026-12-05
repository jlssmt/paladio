import { test, expect } from '@playwright/test';
import { getCorsHeaders, mockAuthenticatedUser } from './test-utils';

test('renders trip links from summaries before secondary dashboard content finishes', async ({ page }) => {
  await mockAuthenticatedUser(page);

  const summaries = Array.from({ length: 10 }, (_, index) => ({
    id: `trip-summary-${index}`,
    destination: `Synthetic City ${index}`,
    start_date: '2027-04-01',
    end_date: '2027-04-05',
    status: 'active',
    title: `Synthetic Trip ${index}`,
    waypoints_count: 4 + index,
    total_trip_cost: 900 + index,
    budget_amount: 1200,
    budget_currency: 'EUR',
    pace: 'balanced',
    cover_photo: `https://example.invalid/cover-${index}.jpg`,
    tickets_count: 1,
    participants: [
      { id: `p-${index}`, trip_id: `trip-summary-${index}`, name: 'Kai Edwards', role: 'organizer', created_at: '' },
    ],
  }));

  const requestedPaths: string[] = [];
  page.on('request', (request) => {
    const url = new URL(request.url());
    if (url.pathname.includes('/api/trips')) {
      requestedPaths.push(url.pathname);
    }
  });

  await page.route(/.*\/api(\/v1)?\/trips\/dashboard\/summaries.*/, async (route) => {
    await route.fulfill({
      status: 200,
      headers: getCorsHeaders(route),
      contentType: 'application/json',
      body: JSON.stringify(summaries),
    });
  });

  let releaseRecommendations: () => void = () => {};
  const recommendationsGate = new Promise<void>((resolve) => {
    releaseRecommendations = resolve;
  });
  let recommendationsFinished = false;
  await page.route(/.*\/api(\/v1)?\/trips\/dashboard\/recommendations.*/, async (route) => {
    await recommendationsGate;
    recommendationsFinished = true;
    await route.fulfill({
      status: 200,
      headers: getCorsHeaders(route),
      contentType: 'application/json',
      body: JSON.stringify({ visited_keys: [], recommendations: [] }),
    });
  });

  await page.goto('/dashboard');

  const firstTripLink = page.getByRole('link', { name: /Synthetic Trip 0/ });
  await expect(firstTripLink).toBeVisible({ timeout: 15000 });
  await expect(firstTripLink).toHaveAttribute('href', '/trips/trip-summary-0');
  expect(recommendationsFinished).toBe(false);

  const fullListRequests = requestedPaths.filter(
    (path) => path === '/api/trips/' || path === '/api/trips'
  );
  expect(fullListRequests).toEqual([]);

  releaseRecommendations();
});

test('refreshes dashboard recommendations when the trip set changes', async ({ page }) => {
  await mockAuthenticatedUser(page);

  const trip = (id: string, title: string) => ({
    id,
    destination: 'Lisbon',
    start_date: '2027-04-01',
    end_date: '2027-04-05',
    status: 'active',
    title,
    waypoints_count: 3,
    total_trip_cost: 900,
    budget_amount: 1200,
    budget_currency: 'EUR',
    pace: 'balanced',
    cover_photo: 'https://example.invalid/cover.jpg',
    tickets_count: 1,
    participants: [],
  });
  let summaryVersion = 0;
  const summariesByVersion = [
    [trip('trip-a', 'Trip A')],
    [trip('trip-a', 'Trip A'), trip('trip-b', 'Trip B')],
  ];
  let recommendationRequests = 0;

  await page.route(/.*\/api(\/v1)?\/trips\/dashboard\/summaries.*/, async (route) => {
    await route.fulfill({
      status: 200,
      headers: getCorsHeaders(route),
      contentType: 'application/json',
      body: JSON.stringify(summariesByVersion[summaryVersion]),
    });
  });

  await page.route(/.*\/api(\/v1)?\/trips\/dashboard\/recommendations.*/, async (route) => {
    recommendationRequests += 1;
    await route.fulfill({
      status: 200,
      headers: getCorsHeaders(route),
      contentType: 'application/json',
      body: JSON.stringify({ visited_keys: [], recommendations: [] }),
    });
  });

  await page.goto('/dashboard');
  await expect(page.locator('a[href="/trips/trip-a"]').first()).toBeVisible({
    timeout: 15000,
  });
  await expect.poll(() => recommendationRequests).toBeGreaterThan(0);
  await page.waitForTimeout(250);
  const requestsBeforeTripChange = recommendationRequests;

  summaryVersion = 1;
  await page.evaluate(() => {
    window.dispatchEvent(new Event('paladio:trip_created'));
  });

  await expect(page.locator('a[href="/trips/trip-b"]').first()).toBeVisible();
  await expect
    .poll(() => recommendationRequests)
    .toBeGreaterThan(requestsBeforeTripChange);
});
