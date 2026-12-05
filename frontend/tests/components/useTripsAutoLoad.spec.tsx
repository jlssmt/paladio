import { test, expect } from '@playwright/experimental-ct-react';
import React from 'react';
import { TripsAutoLoadProbe } from './TripsAutoLoadProbe';

async function mockTripList(page: import('@playwright/test').Page, onRequest: () => void) {
  await page.route('**/api/trips/', async (route) => {
    onRequest();
    await route.fulfill({
      status: 200,
      headers: {
        'access-control-allow-origin': '*',
        'access-control-allow-credentials': 'true',
      },
      contentType: 'application/json',
      body: '[]',
    });
  });
}

test('useTrips autoLoad false skips the trip list request', async ({ mount, page }) => {
  let requests = 0;
  await mockTripList(page, () => {
    requests += 1;
  });

  const probe = await mount(<TripsAutoLoadProbe autoLoad={false} />);
  await expect(probe).toHaveAttribute('data-loading', 'false');
  await page.waitForTimeout(200);
  expect(requests).toBe(0);
});

test('useTrips still loads the trip list by default', async ({ mount, page }) => {
  let requests = 0;
  await mockTripList(page, () => {
    requests += 1;
  });

  const probe = await mount(<TripsAutoLoadProbe />);
  await expect(probe).toHaveAttribute('data-loading', 'false');
  expect(requests).toBe(1);
});
