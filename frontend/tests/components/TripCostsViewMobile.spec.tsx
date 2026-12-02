import React from 'react';
import { test, expect } from '@playwright/experimental-ct-react';
import type { Locator, Page, Route } from '@playwright/test';
import { TripCostsView } from '../../src/components/trip-workspace/TripCostsView';
import { AuthProvider } from '../../src/contexts/AuthContext';
import { LocaleSetter } from './LocaleSetter';

const trip = {
  id: 'costs-mobile-trip',
  destination: 'Lisbon, Portugal',
  start_date: '2026-12-01',
  end_date: '2026-12-03',
  itinerary_data: { travel_constraints: { budget: 300, currency: 'EUR' } },
  participants: [
    { id: 'alice', trip_id: 'costs-mobile-trip', name: 'Alice', role: 'organizer', created_at: '' },
    { id: 'sam', trip_id: 'costs-mobile-trip', name: 'Sam', role: 'traveler', created_at: '' },
  ],
};

const split = (amount: number) => [
  { participant_id: 'alice', amount: amount / 2 },
  { participant_id: 'sam', amount: amount / 2 },
];

const expenses = [
  { id: 'dinner', payer_id: 'alice', payer_name: 'Alice', description: 'Dinner', amount: 194, currency: 'EUR', category: 'food', split_type: 'equal', splits: split(194), expense_date: '2026-12-01' },
  { id: 'museum', payer_id: 'sam', payer_name: 'Sam', description: 'Museum', amount: 43.16, currency: 'EUR', category: 'activities', split_type: 'equal', splits: split(43.16), expense_date: '2026-12-02' },
  { id: 'train', payer_id: 'alice', payer_name: 'Alice', description: 'Train', amount: 27.5, currency: 'EUR', category: 'transport', split_type: 'equal', splits: split(27.5), expense_date: '2026-12-02' },
];

const soloTrip = { ...trip, participants: [trip.participants[0]] };
const soloExpenses = expenses.map((expense) => ({
  ...expense,
  splits: [{ participant_id: 'alice', amount: expense.amount }],
}));

const SCREENSHOT_DIR = '/tmp/claude-1000/-state-home-paladio/0c99eb60-663b-49f0-b1f9-42cbda537f92/scratchpad';

async function mountCosts(mount: (component: React.ReactElement) => Promise<Locator>, page: Page, locale: string, solo = false) {
  const activeTrip = solo ? soloTrip : trip;
  const activeExpenses = solo ? soloExpenses : expenses;
  await page.route('**/api/**', async (route: Route) => {
    const path = new URL(route.request().url()).pathname;
    const responses: Record<string, unknown> = {
      '/api/auth/setup-status': { setup_required: false },
      '/api/trips/': [activeTrip],
      [`/api/trips/${activeTrip.id}/expenses`]: activeExpenses,
      [`/api/trips/${activeTrip.id}/settlement`]: { currency: 'EUR', balances: [], transfers: [] },
      [`/api/trips/${activeTrip.id}/tickets`]: { tickets: [] },
      '/api/currency/rates': { rates: { EUR: 1, USD: 1.2 } },
    };
    await route.fulfill({ json: responses[path] ?? { rate: 1 } });
  });
  const view = await mount(
    <AuthProvider>
      <LocaleSetter locale={locale}>
        <TripCostsView trip={activeTrip} />
      </LocaleSetter>
    </AuthProvider>,
  );
  await expect(view.getByText(locale === 'de' ? 'NACH KATEGORIE' : 'BY CATEGORY', { exact: true })).toBeVisible();
  await expect(view.getByText('Dinner', { exact: true })).toBeVisible();
  await expect(view.getByTestId('costs-category-card')).toBeVisible();
  return view;
}

function overlaps(a: { x: number; y: number; width: number; height: number }, b: typeof a) {
  const x = Math.min(a.x + a.width, b.x + b.width) - Math.max(a.x, b.x);
  const y = Math.min(a.y + a.height, b.y + b.height) - Math.max(a.y, b.y);
  return x > 0.5 && y > 0.5;
}

async function assertNoOverflow(page: Page, view: Locator) {
  const { scrollWidth, clientWidth } = await page.evaluate(() => ({
    scrollWidth: document.documentElement.scrollWidth,
    clientWidth: document.documentElement.clientWidth,
  }));
  expect(scrollWidth).toBeLessThanOrEqual(clientWidth);

  const outside = await page.evaluate(() => {
    const clipped: string[] = [];
    for (const el of Array.from(document.querySelectorAll('body *'))) {
      const text = (el as HTMLElement).innerText || '';
      if (!/[€$£]/.test(text) || el.childElementCount > 0) continue;
      const rect = el.getBoundingClientRect();
      if (rect.width > 0 && (rect.left < -0.5 || rect.right > document.documentElement.clientWidth + 0.5)) {
        clipped.push(`${el.tagName}:${text.trim()}`);
      }
    }
    return clipped;
  });
  expect(outside).toEqual([]);

  const card = await view.getByTestId('costs-category-card').boundingBox();
  expect(card).not.toBeNull();
  expect(card!.x).toBeGreaterThanOrEqual(0);
  expect(card!.x + card!.width).toBeLessThanOrEqual(clientWidth + 0.5);
}

async function assertStacked(page: Page, view: Locator) {
  const card = await view.getByTestId('costs-category-card').boundingBox();
  const filters = await view.getByTestId('costs-filter-toolbar').boundingBox();
  const rows = view.getByTestId('costs-expense-row');
  expect(await rows.count()).toBeGreaterThan(0);
  expect(card && filters).toBeTruthy();
  expect(overlaps(card!, filters!)).toBe(false);
  for (let i = 0; i < await rows.count(); i += 1) {
    const row = await rows.nth(i).boundingBox();
    expect(row).not.toBeNull();
    expect(overlaps(card!, row!)).toBe(false);
    const escaped = await rows.nth(i).evaluate((element) => {
      const box = element.getBoundingClientRect();
      return Array.from(element.querySelectorAll('button, span, div')).some((child: Element) => {
        const rect = child.getBoundingClientRect();
        return rect.width > 0 && (rect.left < box.left - 0.5 || rect.right > box.right + 0.5);
      });
    });
    expect(escaped).toBe(false);
  }
  // Stacked means the category card sits below the whole expense feed.
  const lastRow = await rows.last().boundingBox();
  expect(card!.y).toBeGreaterThan(lastRow!.y + lastRow!.height);
  await assertNoOverflow(page, view);
}

for (const { locale, width, height } of [
  { locale: 'de', width: 360, height: 740 },
  { locale: 'de', width: 390, height: 844 },
  { locale: 'de', width: 768, height: 1024 },
  { locale: 'en', width: 360, height: 740 },
  { locale: 'en', width: 390, height: 844 },
]) {
  test.describe(`costs ${width}x${height} (${locale})`, () => {
    test.use({ viewport: { width, height } });

    test('stacks without overlap or overflow', async ({ mount, page }) => {
      const view = await mountCosts(mount, page, locale);
      await assertStacked(page, view);
      await page.screenshot({
        path: `${SCREENSHOT_DIR}/costs-mobile-${locale}-${width}x${height}.png`,
        fullPage: true,
      });
    });
  });
}

test.describe('costs 360x740 solo (de)', () => {
  test.use({ viewport: { width: 360, height: 740 } });

  test('stacks solo expenses without overlap or overflow', async ({ mount, page }) => {
    const view = await mountCosts(mount, page, 'de', true);
    await assertStacked(page, view);
    await page.screenshot({
      path: `${SCREENSHOT_DIR}/costs-mobile-de-360x740-solo.png`,
      fullPage: true,
    });
  });
});

test.describe('costs desktop', () => {
  test.use({ viewport: { width: 1280, height: 900 } });

  test('keeps the two-column layout', async ({ mount, page }) => {
    const view = await mountCosts(mount, page, 'en');
    const card = await view.getByTestId('costs-category-card').boundingBox();
    const filters = await view.getByTestId('costs-filter-toolbar').boundingBox();
    expect(card && filters).toBeTruthy();
    expect(overlaps(card!, filters!)).toBe(false);
    expect(card!.x).toBeGreaterThan(filters!.x + filters!.width);
    await assertNoOverflow(page, view);
    await page.screenshot({
      path: `${SCREENSHOT_DIR}/costs-mobile-desktop-1280x900.png`,
      fullPage: true,
    });
  });
});
