import { test, expect } from '@playwright/test';
import { resolveInitialTripDay } from '../../src/utils/calendarUtils';
import { getCorsHeaders, mockAuthenticatedUser } from './test-utils';

test.describe('Initial Plan day for the current trip day', () => {
  const daysWithDates = [
    { day: 1, date: '2026-12-01' },
    { day: 2, date: '2026-12-02' },
    { day: 3, date: '2026-12-03' },
  ];

  test('selects the itinerary day matching today', () => {
    expect(
      resolveInitialTripDay(
        '2026-11-30',
        '2026-12-03',
        daysWithDates,
        'UTC',
        new Date('2026-12-02T12:00:00Z')
      )
    ).toBe(2);
  });

  test('prefers explicit day dates over start-date arithmetic', () => {
    expect(
      resolveInitialTripDay(
        '2026-12-02',
        '2026-12-04',
        [
          { day: 1, date: '2026-12-01' },
          { day: 2, date: '2026-12-04' },
        ],
        'UTC',
        new Date('2026-12-04T00:00:00Z')
      )
    ).toBe(2);
  });

  test('derives day dates with calendar arithmetic when dates are missing', () => {
    expect(
      resolveInitialTripDay(
        '2026-12-01',
        '2026-12-03',
        [{ day: 1 }, { day: 2 }, { day: 3 }],
        'UTC',
        new Date('2026-12-03T23:30:00Z')
      )
    ).toBe(3);
  });

  test('uses the destination timezone calendar rather than the host timezone', () => {
    expect(
      resolveInitialTripDay(
        '2026-12-01',
        '2026-12-03',
        daysWithDates,
        'America/Los_Angeles',
        new Date('2026-12-02T01:00:00Z')
      )
    ).toBe(1);
  });

  test('keeps calendar arithmetic stable across a DST change', () => {
    expect(
      resolveInitialTripDay(
        '2026-03-07',
        '2026-03-09',
        [{ day: 1 }, { day: 2 }, { day: 3 }],
        'America/New_York',
        new Date('2026-03-09T16:00:00Z')
      )
    ).toBe(3);
  });

  test('keeps All Days before the trip starts', () => {
    expect(
      resolveInitialTripDay(
        '2026-12-01',
        '2026-12-03',
        daysWithDates,
        'UTC',
        new Date('2026-11-30T12:00:00Z')
      )
    ).toBe('all');
  });

  test('keeps All Days after the trip ends', () => {
    expect(
      resolveInitialTripDay(
        '2026-12-01',
        '2026-12-03',
        daysWithDates,
        'UTC',
        new Date('2026-12-04T12:00:00Z')
      )
    ).toBe('all');
  });

  test('keeps All Days when dates are unknown', () => {
    expect(
      resolveInitialTripDay(
        undefined,
        undefined,
        [{ day: 1 }, { day: 2 }],
        'UTC',
        new Date('2026-12-02T12:00:00Z')
      )
    ).toBe('all');
  });

  test('keeps All Days when today is inside the trip but not an itinerary day', () => {
    expect(
      resolveInitialTripDay(
        '2026-12-01',
        '2026-12-03',
        [
          { day: 1, date: '2026-12-01' },
          { day: 2, date: '2026-12-03' },
        ],
        'UTC',
        new Date('2026-12-02T12:00:00Z')
      )
    ).toBe('all');
  });

  test('ignores a stale explicit date before the trip start', () => {
    expect(
      resolveInitialTripDay(
        '2026-12-03',
        '2026-12-05',
        [{ day: 1, date: '2026-12-02' }],
        'UTC',
        new Date('2026-12-02T12:00:00Z')
      )
    ).toBe('all');
  });

  test('ignores derived days beyond the trip end', () => {
    expect(
      resolveInitialTripDay(
        '2026-11-01',
        '2026-11-30',
        [{ day: 31 }],
        'UTC',
        new Date('2026-12-01T12:00:00Z')
      )
    ).toBe('all');
  });
});

test.describe('Plan day selection lifecycle', () => {
  test.use({ timezoneId: 'UTC' });

  test('opens on today and keeps the user selected day across rerenders', async ({ page }) => {
    await mockAuthenticatedUser(page);

    const tripId = 'trip-current-day-e2e';
    const isoDay = (offset: number) => {
      const date = new Date();
      date.setUTCDate(date.getUTCDate() + offset);
      return date.toISOString().slice(0, 10);
    };
    const mockTrip = {
      id: tripId,
      destination: 'Madrid',
      start_date: isoDay(-1),
      end_date: isoDay(1),
      destination_timezone: 'UTC',
      itinerary_data: {
        days: [-1, 0, 1].map((offset, index) => ({
          day: index + 1,
          date: isoDay(offset),
          itinerary: { path: [] },
        })),
      },
    };

    await page.route(new RegExp(`.*/api(/v1)?/trips/${tripId}/(collections|expenses|tickets).*`), async (route) => {
      await route.fulfill({
        status: 200,
        headers: getCorsHeaders(route),
        contentType: 'application/json',
        body: JSON.stringify([]),
      });
    });
    await page.route(new RegExp(`.*/api(/v1)?/trips/${tripId}/settlement.*`), async (route) => {
      await route.fulfill({
        status: 200,
        headers: getCorsHeaders(route),
        contentType: 'application/json',
        body: JSON.stringify({ balances: [], transfers: [], currency: 'EUR' }),
      });
    });
    await page.route(new RegExp(`.*/api(/v1)?/trips/${tripId}/?(\\?.*)?$`), async (route) => {
      await route.fulfill({
        status: 200,
        headers: getCorsHeaders(route),
        contentType: 'application/json',
        body: JSON.stringify(mockTrip),
      });
    });

    await page.goto(`/trips/${tripId}`);
    await expect(page.getByTestId('trip-unified-sidebar')).toBeVisible({ timeout: 15000 });
    await expect(page.getByTestId('day-tab-2')).toHaveAttribute('aria-current', 'date');

    await page.getByTestId('day-tab-1').click();
    await expect(page.getByTestId('day-tab-1')).toHaveAttribute('aria-current', 'date');

    // A Plan rerender (switching sidebar views) must not steal the manual selection.
    await page.getByTestId('tab-search').click();
    await page.getByTestId('tab-route').click();
    await expect(page.getByTestId('day-tab-1')).toHaveAttribute('aria-current', 'date');
    await expect(page.getByTestId('day-tab-2')).not.toHaveAttribute('aria-current', 'date');

    // Leaving and returning to the Plan workspace tab keeps the manual selection.
    await page.getByRole('button', { name: 'Wallet', exact: true }).click();
    await page.getByRole('button', { name: 'Plan', exact: true }).click();
    await expect(page.getByTestId('day-tab-1')).toHaveAttribute('aria-current', 'date');
  });
});
