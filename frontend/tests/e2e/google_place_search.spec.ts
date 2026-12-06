import { test, expect } from '@playwright/test';
import { getCorsHeaders, mockAuthenticatedUser } from './test-utils';

const TRIP_ID = 'test-trip-google-place-search';

const TRIP = {
  id: TRIP_ID,
  destination: 'Lisbon',
  start_date: '2027-05-10',
  end_date: '2027-05-14',
  budget_eur: 1500,
  itinerary_data: {
    days: [
      {
        day: 1,
        theme: 'Synthetic arrival',
        itinerary: {
          path: [
            {
              poi: {
                id: 'poi-synthetic-arrival',
                name: 'Synthetic Arrival Point',
                category: 'monument',
                duration_mins: 60,
                cost_eur: 0,
                location: { latitude: 38.7223, longitude: -9.1393 },
              },
            },
            {
              poi: {
                id: 'poi-synthetic-museum',
                name: 'Synthetic Museum',
                category: 'museum',
                duration_mins: 90,
                cost_eur: 10,
                location: { latitude: 38.7139, longitude: -9.1335 },
              },
            },
          ],
        },
      },
      {
        day: 2,
        theme: 'Synthetic second day',
        itinerary: { path: [] },
      },
    ],
  },
};

const GOOGLE_ITEM = {
  id: 'google-ChIJsynthetic-place',
  name: 'Synthetic Cafe',
  category: 'Coffee shop',
  lat: 38.7091,
  lng: -9.134,
  duration_mins: 0,
  cost_eur: 0,
  similarity: 0,
  match_type: 'google_place',
  source: 'google',
  rating: 4.7,
  review_count: 321,
  scoring: { rating: 4.7, reviews: 321 },
  address: '1 Synthetic Square, Lisbon',
  hours: ['Monday: 8 am–5 pm', 'Tuesday: Closed'],
  hours_summary: 'Closed · Opens 8 am Sun',
  cost_known: false,
  duration_known: false,
};

const LOCAL_ITEM = {
  id: 'local-synthetic-cafe',
  name: 'Catalog Synthetic Cafe',
  category: 'cafe',
  lat: 38.71,
  lng: -9.14,
  duration_mins: 60,
  cost_eur: 0,
  similarity: 0.7,
  source: 'catalog',
};

async function mockTripWorkspace(page: import('@playwright/test').Page) {
  await mockAuthenticatedUser(page);
  await page.route(/.*\/api(\/v1)?\/locations\/.*/, async (route) => {
    await route.fulfill({ status: 200, headers: getCorsHeaders(route), contentType: 'application/json', body: '[]' });
  });
  await page.route(new RegExp(`.*/api(/v1)?/trips/${TRIP_ID}/(collections|expenses|tickets).*`), async (route) => {
    await route.fulfill({ status: 200, headers: getCorsHeaders(route), contentType: 'application/json', body: '[]' });
  });
  await page.route(new RegExp(`.*/api(/v1)?/trips/${TRIP_ID}/settlement.*`), async (route) => {
    await route.fulfill({
      status: 200,
      headers: getCorsHeaders(route),
      contentType: 'application/json',
      body: JSON.stringify({ balances: [], settlements: [], total_spent: 0, currency: 'EUR' }),
    });
  });
  await page.route(new RegExp(`.*/api(/v1)?/trips/${TRIP_ID}/?(\\?.*)?$`), async (route) => {
    await route.fulfill({ status: 200, headers: getCorsHeaders(route), contentType: 'application/json', body: JSON.stringify(TRIP) });
  });
}

test('explicit Plan search uses Google, stays put on text edits, adds to the trip, and opens the existing inspector', async ({ page }) => {
  await mockTripWorkspace(page);

  type SavedItinerary = {
    days?: Array<{ itinerary?: { path?: Array<{ poi?: Record<string, unknown> }> } }>;
  };
  let savedItinerary: SavedItinerary | null = null;
  await page.route(new RegExp(`.*/api(/v1)?/trips/${TRIP_ID}/?(\\?.*)?$`), async (route) => {
    if (route.request().method() === 'GET') {
      await route.fallback();
      return;
    }
    const body = route.request().postDataJSON() as { itinerary_data?: SavedItinerary };
    savedItinerary = body.itinerary_data ?? null;
    await route.fulfill({
      status: 200,
      headers: getCorsHeaders(route),
      contentType: 'application/json',
      body: JSON.stringify({ ...TRIP, ...body }),
    });
  });

  let googleCalls = 0;
  let localCalls = 0;
  const detailCalls: string[] = [];

  await page.route(/.*\/api(\/v1)?\/pois\/google-search.*/, async (route) => {
    googleCalls += 1;
    expect(route.request().method()).toBe('POST');
    await route.fulfill({
      status: 200,
      headers: getCorsHeaders(route),
      contentType: 'application/json',
      body: JSON.stringify({
        city: 'Lisbon',
        query: 'synthetic cafes',
        search_type: 'google_maps',
        exact_match_found: true,
        results: [GOOGLE_ITEM],
        total: 1,
        search_source: 'google',
      }),
    });
  });

  await page.route(/.*\/api(\/v1)?\/pois\/search.*/, async (route) => {
    localCalls += 1;
    await route.fulfill({
      status: 200,
      headers: getCorsHeaders(route),
      contentType: 'application/json',
      body: JSON.stringify({
        city: 'Lisbon',
        query: '',
        search_type: 'category_browse',
        exact_match_found: true,
        results: [LOCAL_ITEM],
        total: 1,
        city_total_pois: 10,
        search_source: 'catalog',
      }),
    });
  });

  await page.route(/.*\/api(\/v1)?\/pois\/google-(?!search)[^/]+.*/, async (route) => {
    detailCalls.push(route.request().url());
    await route.fulfill({ status: 500, headers: getCorsHeaders(route), body: '{}' });
  });

  await page.goto(`/trips/${TRIP_ID}`);
  await expect(page.getByTestId('trip-unified-sidebar')).toBeVisible({ timeout: 10000 });
  await page.getByTestId('tab-search').click();

  const input = page.getByTestId('unified-search-input');
  const searchButton = page.getByTestId('unified-search-btn');
  await input.fill('synthetic cafes');
  await page.waitForTimeout(500);

  // Typing alone must never send a Google request.
  expect(googleCalls).toBe(0);
  await expect(searchButton).toContainText('Search Google Maps');
  await expect(page.getByTestId('google-search-hint')).toBeVisible();

  await searchButton.click();
  const googleCard = page.getByTestId('poi-card-google-ChIJsynthetic-place');
  await expect(googleCard).toBeVisible({ timeout: 5000 });
  await expect(page.getByTestId('search-source-badge')).toHaveAttribute('data-source', 'google');
  await expect(page.getByTestId('search-source-badge')).toHaveText('Google Maps');
  expect(googleCalls).toBe(1);

  // Editing text without pressing Enter must not replace Google with a debounced local result.
  const localCallsBeforeEdit = localCalls;
  await input.fill('synthetic cafes nearby');
  await page.waitForTimeout(600);
  expect(googleCalls).toBe(1);
  expect(localCalls).toBe(localCallsBeforeEdit);
  await expect(googleCard).toBeVisible();
  await expect(page.getByTestId('search-source-badge')).toHaveText('Google Maps');
  await expect(page.getByText('Results for "synthetic cafes"')).toBeVisible();

  // A client-side filter change must re-filter, not trigger a debounced catalog search.
  await page.getByTestId('sort-order-dropdown').click();
  await page.getByRole('option', { name: 'Top Rated' }).click();
  await page.waitForTimeout(400);
  expect(googleCalls).toBe(1);
  expect(localCalls).toBe(localCallsBeforeEdit);
  await expect(googleCard).toBeVisible();
  await expect(page.getByTestId('search-source-badge')).toHaveText('Google Maps');

  await googleCard.click();
  const inspector = page.getByTestId('trip-poi-inspector-drawer');
  await expect(inspector).toBeVisible({ timeout: 5000 });
  await expect(inspector.getByRole('heading', { name: 'Synthetic Cafe' })).toBeVisible();
  await expect(inspector.getByTestId('poi-source-badge')).toHaveText('Google Maps');
  await expect(inspector).toContainText('4.7');
  await expect(inspector.getByTestId('google-place-hours')).toContainText('Closed · Opens 8 am Sun');
  await expect(inspector.getByTestId('google-place-hours')).toContainText('Monday: 8 am–5 pm');

  await googleCard.evaluate((el) => {
    const dt = new DataTransfer();
    el.dispatchEvent(new DragEvent('dragstart', { bubbles: true, cancelable: true, dataTransfer: dt }));
  });
  await expect(page.getByTestId('tab-route')).toHaveText('Route');
  const connector = page.getByTestId('route-poi-connector').first();
  await expect(connector).toBeVisible();
  await connector.evaluate((el) => {
    const dt = new DataTransfer();
    el.dispatchEvent(new DragEvent('dragover', { bubbles: true, cancelable: true, dataTransfer: dt }));
  });
  await connector.evaluate((el) => {
    const payload = JSON.stringify({
      source: 'search',
      poi: {
        id: 'google-ChIJsynthetic-place',
        name: 'Synthetic Cafe',
        category: 'Coffee shop',
        duration_mins: 0,
        cost_eur: 0,
        location: { latitude: 38.7091, longitude: -9.134 },
      },
    });
    const dt = new DataTransfer();
    dt.setData('application/paladio-poi', payload);
    dt.setData('text/plain', payload);
    el.dispatchEvent(new DragEvent('drop', { bubbles: true, cancelable: true, dataTransfer: dt }));
  });

  const readSaved = () => savedItinerary as SavedItinerary | null;
  await expect
    .poll(() => readSaved()?.days?.[0]?.itinerary?.path?.some((stop) => stop.poi?.name === 'Synthetic Cafe'))
    .toBe(true);
  const savedStop = readSaved()?.days?.[0]?.itinerary?.path?.find(
    (stop) => stop.poi?.name === 'Synthetic Cafe',
  );
  const savedLocation = savedStop?.poi?.location as { latitude?: number; longitude?: number } | undefined;
  expect(savedLocation?.latitude).toBeCloseTo(38.7091, 4);
  expect(savedLocation?.longitude).toBeCloseTo(-9.134, 4);

  await inspector.getByTestId('edit-poi-btn').click();
  await inspector.getByTestId('edit-poi-name-input').fill('Synthetic Cafe Edited');
  await inspector.getByTestId('save-edit-poi-btn').click();
  await expect(inspector.getByRole('heading', { name: 'Synthetic Cafe Edited' })).toBeVisible();
  expect(detailCalls).toEqual([]);
});

test('360px touch add saves the Google result to the chosen day and avoids double-add', async ({ page }) => {
  await page.setViewportSize({ width: 360, height: 800 });
  await mockTripWorkspace(page);

  type SavedItinerary = {
    days?: Array<{ day?: number; itinerary?: { path?: Array<{ poi?: Record<string, unknown> }> } }>;
  };
  let savedItinerary: SavedItinerary | null = null;
  const catalogWrites: string[] = [];

  await page.route(new RegExp(`.*/api(/v1)?/trips/${TRIP_ID}/?(\\?.*)?$`), async (route) => {
    if (route.request().method() === 'GET') {
      await route.fallback();
      return;
    }
    const body = route.request().postDataJSON() as { itinerary_data?: SavedItinerary };
    savedItinerary = body.itinerary_data ?? null;
    await route.fulfill({
      status: 200,
      headers: getCorsHeaders(route),
      contentType: 'application/json',
      body: JSON.stringify({ ...TRIP, ...body }),
    });
  });

  await page.route(/.*\/api(\/v1)?\/pois\/google-search.*/, async (route) => {
    await route.fulfill({
      status: 200,
      headers: getCorsHeaders(route),
      contentType: 'application/json',
      body: JSON.stringify({
        city: 'Lisbon',
        query: 'synthetic cafes',
        search_type: 'google_maps',
        exact_match_found: false,
        results: [GOOGLE_ITEM],
        total: 1,
        search_source: 'google',
      }),
    });
  });

  await page.route(/.*\/api(\/v1)?\/pois\/search.*/, async (route) => {
    await route.fulfill({
      status: 200,
      headers: getCorsHeaders(route),
      contentType: 'application/json',
      body: JSON.stringify({
        city: 'Lisbon',
        query: '',
        search_type: 'category_browse',
        exact_match_found: true,
        results: [LOCAL_ITEM],
        total: 1,
        city_total_pois: 10,
        search_source: 'catalog',
      }),
    });
  });

  await page.route(/.*\/api(\/v1)?\/pois\/google-(?!search)[^/]+.*/, async (route) => {
    catalogWrites.push(`${route.request().method()} ${route.request().url()}`);
    await route.fulfill({ status: 500, headers: getCorsHeaders(route), body: '{}' });
  });

  await page.goto(`/trips/${TRIP_ID}`);
  await expect(page.getByTestId('trip-unified-sidebar')).toBeVisible({ timeout: 10000 });
  await page.getByTestId('tab-search').click();

  const input = page.getByTestId('unified-search-input');
  await input.fill('synthetic cafes');
  await input.press('Enter');
  await page.getByTestId('poi-card-google-ChIJsynthetic-place').click();

  const inspector = page.getByTestId('trip-poi-inspector-drawer');
  await expect(inspector).toBeVisible({ timeout: 5000 });
  const daySelect = page.getByTestId('google-add-day-select');
  await expect(daySelect).toBeVisible();
  await daySelect.selectOption('2');

  await page.getByTestId('google-add-to-itinerary-btn').click();

  const readSaved = () => savedItinerary as SavedItinerary | null;
  await expect
    .poll(() =>
      readSaved()?.days?.find((day) => day.day === 2)?.itinerary?.path?.some(
        (stop) => stop.poi?.name === 'Synthetic Cafe',
      ),
    )
    .toBe(true);
  const savedDay = readSaved()?.days?.find((day) => day.day === 2);
  const savedStop = savedDay?.itinerary?.path?.find((stop) => stop.poi?.name === 'Synthetic Cafe');
  const savedLocation = savedStop?.poi?.location as { latitude?: number; longitude?: number } | undefined;
  expect(savedLocation?.latitude).toBeCloseTo(38.7091, 4);
  expect(savedLocation?.longitude).toBeCloseTo(-9.134, 4);

  await expect(page.getByTestId('google-add-to-itinerary-btn')).toHaveCount(0);
  expect(catalogWrites).toEqual([]);
});

test('clearing a pending Google search aborts it without showing a stale result', async ({ page }) => {
  await mockTripWorkspace(page);

  await page.route(/.*\/api(\/v1)?\/pois\/google-search.*/, async (route) => {
    await new Promise((resolve) => setTimeout(resolve, 600));
    await route.fulfill({
      status: 200,
      headers: getCorsHeaders(route),
      contentType: 'application/json',
      body: JSON.stringify({
        city: 'Lisbon',
        query: 'synthetic cafes',
        search_type: 'google_maps',
        exact_match_found: true,
        results: [GOOGLE_ITEM],
        total: 1,
        search_source: 'google',
      }),
    });
  });

  await page.route(/.*\/api(\/v1)?\/pois\/search.*/, async (route) => {
    await route.fulfill({
      status: 200,
      headers: getCorsHeaders(route),
      contentType: 'application/json',
      body: JSON.stringify({
        city: 'Lisbon',
        query: '',
        search_type: 'category_browse',
        exact_match_found: true,
        results: [LOCAL_ITEM],
        total: 1,
        city_total_pois: 10,
        search_source: 'catalog',
      }),
    });
  });

  await page.goto(`/trips/${TRIP_ID}`);
  await expect(page.getByTestId('trip-unified-sidebar')).toBeVisible({ timeout: 10000 });
  await page.getByTestId('tab-search').click();

  const input = page.getByTestId('unified-search-input');
  await input.fill('synthetic cafes');
  await input.press('Enter');
  await page.waitForTimeout(100);
  await page.getByTestId('clear-search-btn').click();

  await expect(page.getByTestId('poi-card-local-synthetic-cafe')).toBeVisible({ timeout: 5000 });
  await page.waitForTimeout(700);
  await expect(page.getByTestId('poi-card-google-ChIJsynthetic-place')).toHaveCount(0);
  await expect(page.getByTestId('search-source-badge')).toHaveAttribute('data-source', 'catalog');
});

test('category-filtered explicit search uses Google and keyboard-clearing hides it', async ({ page }) => {
  await mockTripWorkspace(page);

  let googleCalls = 0;
  await page.route(/.*\/api(\/v1)?\/pois\/google-search.*/, async (route) => {
    googleCalls += 1;
    await route.fulfill({
      status: 200,
      headers: getCorsHeaders(route),
      contentType: 'application/json',
      body: JSON.stringify({
        city: 'Lisbon',
        query: 'synthetic cafes',
        search_type: 'google_maps',
        exact_match_found: false,
        results: [GOOGLE_ITEM],
        total: 1,
        search_source: 'google',
      }),
    });
  });

  await page.route(/.*\/api(\/v1)?\/pois\/search.*/, async (route) => {
    await route.fulfill({
      status: 200,
      headers: getCorsHeaders(route),
      contentType: 'application/json',
      body: JSON.stringify({
        city: 'Lisbon',
        query: '',
        search_type: 'category_browse',
        exact_match_found: true,
        results: [LOCAL_ITEM],
        total: 1,
        city_total_pois: 10,
        search_source: 'catalog',
      }),
    });
  });

  await page.goto(`/trips/${TRIP_ID}`);
  await expect(page.getByTestId('trip-unified-sidebar')).toBeVisible({ timeout: 10000 });
  await page.getByTestId('tab-search').click();
  await page.getByTestId('category-tab-cafe').click();

  const input = page.getByTestId('unified-search-input');
  await input.fill('synthetic cafes');
  await input.press('Enter');
  await expect(page.getByTestId('poi-card-google-ChIJsynthetic-place')).toBeVisible({ timeout: 5000 });
  await expect(page.getByTestId('search-source-badge')).toHaveText('Google Maps');
  expect(googleCalls).toBe(1);

  await input.press('Control+a');
  await input.press('Backspace');
  await expect(page.getByTestId('poi-card-local-synthetic-cafe')).toBeVisible({ timeout: 5000 });
  await expect(page.getByTestId('poi-card-google-ChIJsynthetic-place')).toHaveCount(0);
  await expect(page.getByTestId('search-source-badge')).toHaveAttribute('data-source', 'catalog');
  expect(googleCalls).toBe(1);
});

test('explicit Plan search falls back to the local catalog when Google is unavailable', async ({ page }) => {
  await mockTripWorkspace(page);

  let googleCalls = 0;

  await page.route(/.*\/api(\/v1)?\/pois\/google-search.*/, async (route) => {
    googleCalls += 1;
    await route.fulfill({
      status: 200,
      headers: getCorsHeaders(route),
      contentType: 'application/json',
      body: JSON.stringify({
        city: 'Lisbon',
        query: 'synthetic cafes',
        search_type: 'google_maps_empty',
        exact_match_found: false,
        results: [],
        total: 0,
        search_source: 'google',
      }),
    });
  });

  await page.route(/.*\/api(\/v1)?\/pois\/search.*/, async (route) => {
    await route.fulfill({
      status: 200,
      headers: getCorsHeaders(route),
      contentType: 'application/json',
      body: JSON.stringify({
        city: 'Lisbon',
        query: 'synthetic cafes',
        search_type: 'semantic_rag',
        exact_match_found: false,
        results: [LOCAL_ITEM],
        total: 1,
        city_total_pois: 10,
        search_source: 'catalog',
      }),
    });
  });

  await page.goto(`/trips/${TRIP_ID}`);
  await expect(page.getByTestId('trip-unified-sidebar')).toBeVisible({ timeout: 10000 });
  await page.getByTestId('tab-search').click();

  const input = page.getByTestId('unified-search-input');
  await input.fill('synthetic cafes');
  await page.waitForTimeout(500);
  expect(googleCalls).toBe(0);

  await input.press('Enter');
  await expect(page.getByTestId('poi-card-local-synthetic-cafe')).toBeVisible({ timeout: 5000 });
  await expect(page.getByTestId('search-source-badge')).toHaveAttribute('data-source', 'catalog');
  await expect(page.getByTestId('search-source-badge')).toHaveText('Paladio catalog');
  expect(googleCalls).toBe(1);
});
