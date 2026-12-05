import { test, expect } from '@playwright/experimental-ct-react';
import { TripUnifiedSidebar } from '../../src/components/trip-workspace/TripUnifiedSidebar';
import { DayOutput } from '../../src/types/domain';
import { getTripDayCalendarDate } from '../../src/utils/date';
import deDict from '../../public/locales/de.json';

const days: DayOutput[] = [
  { day: 1, theme: 'Arrival', itinerary: { path: [] } },
  { day: 14, theme: 'Museum day', itinerary: { path: [] } },
  { day: 32, theme: 'Month crossover', itinerary: { path: [] } },
];

test.describe('Plan day dates', () => {
  test.use({ timezoneId: 'Pacific/Kiritimati', viewport: { width: 360, height: 740 } });

  test('shows calendar dates in day tabs and headings without overflowing narrow layouts', async ({
    mount,
    page,
  }) => {
    const component = await mount(
      <TripUnifiedSidebar
        isOpen={true}
        onToggle={() => {}}
        destinationCity="Barcelona"
        tripStartDate="2026-01-01"
        days={days}
        selectedDay={14}
        onSelectDay={() => {}}
      />
    );

    await expect(component.getByTestId('day-tab-14')).toHaveText(/DAY 14.*Jan 14/);
    await expect(component.getByTestId('day-tab-all')).toHaveText('ALL DAYS');
    await expect(component.getByText(/Day 14.*Jan 14.*Museum day/)).toBeVisible();

    const tabs = component.getByTestId('day-selector-tabs');
    const metrics = await tabs.evaluate((el) => ({
      overflowX: getComputedStyle(el).overflowX,
      scrollWidth: el.scrollWidth,
      clientWidth: el.clientWidth,
    }));
    expect(metrics.overflowX).toBe('auto');
    expect(metrics.scrollWidth).toBeGreaterThan(metrics.clientWidth);
    const layout = await page.evaluate(() => {
      const panel = document.querySelector('[data-testid="trip-unified-sidebar"]') as HTMLElement;
      const rect = panel.getBoundingClientRect();
      return {
        viewport: window.innerWidth,
        panel: { left: rect.left, right: rect.right },
      };
    });
    expect(layout.panel.left).toBeGreaterThanOrEqual(0);
    expect(layout.panel.right).toBeLessThanOrEqual(layout.viewport);
  });

  test('shows dates on every section in All Days and in edit labels', async ({ mount }) => {
    const component = await mount(
      <TripUnifiedSidebar
        isOpen={true}
        onToggle={() => {}}
        destinationCity="Barcelona"
        tripStartDate="2026-01-01"
        days={days}
        selectedDay="all"
        onSelectDay={() => {}}
      />
    );

    await expect(component.getByText(/Day 1.*Jan 1.*Arrival/)).toBeVisible();
    await expect(component.getByText(/Day 32.*Feb 1.*Month crossover/)).toBeVisible();
    await expect(component.getByText(/Day 14.*Jan 14.*Museum day/)).toBeVisible();

    await component.update(
      <TripUnifiedSidebar
        isOpen={true}
        onToggle={() => {}}
        destinationCity="Barcelona"
        tripStartDate="2026-01-01"
        days={days}
        selectedDay="all"
        onSelectDay={() => {}}
        isEditMode={true}
        onRenameDay={() => {}}
      />
    );

    await expect(component.getByTestId('edit-day-name-input-14')).toBeVisible();
    await expect(component.getByTestId('edit-day-name-input-14')).toHaveAttribute(
      'aria-label',
      /Day 14.*Jan 14/
    );
    await expect(component.getByText(/Day 14.*Jan 14/)).toBeVisible();
  });

  test('keeps the numbered slot when start date is valid and falls back to day.date only without it', async ({
    mount,
  }) => {
    const withConflict: DayOutput[] = [
      { day: 1, theme: 'Arrival', itinerary: { path: [] } },
      { day: 2, date: '2026-04-20', theme: 'Stored date', itinerary: { path: [] } },
    ];
    const component = await mount(
      <TripUnifiedSidebar
        isOpen={true}
        onToggle={() => {}}
        destinationCity="Barcelona"
        tripStartDate="2026-01-01"
        days={withConflict}
        selectedDay={2}
        onSelectDay={() => {}}
      />
    );

    await expect(component.getByTestId('day-tab-2')).toHaveText(/DAY 2.*Jan 2/);
    await expect(component.getByTestId('day-tab-2')).not.toContainText('Apr 20');

    await component.update(
      <TripUnifiedSidebar
        isOpen={true}
        onToggle={() => {}}
        destinationCity="Barcelona"
        days={[
          { day: 1, date: '2026-03-05', theme: 'Stored date', itinerary: { path: [] } },
          { day: 2, theme: 'No date', itinerary: { path: [] } },
          { day: 3, date: '2026-02-30', theme: 'Impossible date', itinerary: { path: [] } },
        ]}
        selectedDay="all"
        onSelectDay={() => {}}
      />
    );

    await expect(component.getByTestId('day-tab-1')).toHaveText(/DAY 1.*Mar 5/);
    await expect(component.getByTestId('day-tab-2')).toHaveText(/^DAY 2$/);
    await expect(component.getByTestId('day-tab-3')).toHaveText(/^DAY 3$/);
    await expect(component.getByText(/^Day 2 — No date$/)).toBeVisible();
    await expect(component.getByText(/^Day 3 — Impossible date$/)).toBeVisible();
  });

  test('rejects non-integer and out-of-range day numbers without throwing', () => {
    expect(getTripDayCalendarDate('2026-01-01', 14)).toBe('2026-01-14');
    expect(getTripDayCalendarDate('2026-01-01', 1.5)).toBeNull();
    expect(() => getTripDayCalendarDate('2026-01-01', Number.MAX_SAFE_INTEGER)).not.toThrow();
    expect(getTripDayCalendarDate('2026-01-01', Number.MAX_SAFE_INTEGER)).toBeNull();
  });

  test('localizes dates and leaves the All Days label unchanged', async ({ mount, page }) => {
    const component = await mount(
      <TripUnifiedSidebar
        isOpen={true}
        onToggle={() => {}}
        destinationCity="Barcelona"
        tripStartDate="2026-01-01"
        days={days.slice(0, 2)}
        selectedDay={14}
        onSelectDay={() => {}}
      />
    );

    await page.route('**/locales/de.json', async (route) => {
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify(deDict),
      });
    });
    await page.evaluate(async () => {
      const store = (
        window as unknown as {
          __PALADIO_LOCALE_STORE__: { getState: () => { setLocale: (code: string) => Promise<void> } };
        }
      ).__PALADIO_LOCALE_STORE__;
      await store.getState().setLocale('de');
    });

    await expect(component.getByTestId('day-tab-14')).toHaveText(/TAG 14.*14\. Jan\./);
    await expect(component.getByTestId('day-tab-all')).toHaveText('ALLE TAGE');
    await expect(component.getByText(/Tag 14.*14\. Jan\..*Museum day/)).toBeVisible();
  });
});

test.describe('Plan day dates at a negative timezone offset', () => {
  test.use({ timezoneId: 'America/Los_Angeles', viewport: { width: 360, height: 740 } });

  test('keeps the same UTC calendar dates', async ({ mount }) => {
    const component = await mount(
      <TripUnifiedSidebar
        isOpen={true}
        onToggle={() => {}}
        destinationCity="Barcelona"
        tripStartDate="2026-01-01"
        days={days}
        selectedDay={14}
        onSelectDay={() => {}}
      />
    );

    await expect(component.getByTestId('day-tab-14')).toHaveText(/DAY 14.*Jan 14/);
    await expect(component.getByTestId('day-tab-32')).toHaveText(/DAY 32.*Feb 1/);
    await expect(component.getByText(/Day 14.*Jan 14.*Museum day/)).toBeVisible();
  });
});
