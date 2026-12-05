import { test, expect } from '@playwright/experimental-ct-react';
import { TripSnapshotPreview } from '../../src/components/trip-workspace/TripSnapshotPreview';

const trip = {
  id: 'trip-offline-159',
  destination: 'Snapshot Paris',
  start_date: '2027-05-10',
  end_date: '2027-05-14',
  itinerary_data: {
    days: [
      {
        day: 1,
        theme: 'Arrival',
        itinerary: {
          path: [{ poi: { id: 'poi-louvre', name: 'Louvre Museum' } }],
        },
      },
    ],
  },
};

test('renders a read-only snapshot with its saved timestamp', async ({ mount }) => {
  const component = await mount(
    <TripSnapshotPreview
      trip={trip}
      syncedAt="2026-11-20T08:15:00.000Z"
      refreshing={false}
      refreshError={null}
      onRetry={() => {}}
    />
  );

  await expect(component.getByText('Snapshot Paris')).toBeVisible();
  await expect(component.getByText('OFFLINE SNAPSHOT')).toBeVisible();
  await expect(component.getByText(/Saved /)).toBeVisible();
  await expect(component.getByText(/Read-only snapshot/)).toBeVisible();
  await expect(component.getByText('DAY 1 · May 10')).toBeVisible();
  await expect(component.getByText('Louvre Museum')).toBeVisible();
  await expect(component.getByRole('button')).toHaveCount(0);
});

test('shows refresh failure and retries without exposing edit controls', async ({ mount }) => {
  let retries = 0;
  const component = await mount(
    <TripSnapshotPreview
      trip={trip}
      syncedAt="2026-11-20T08:15:00.000Z"
      refreshing={false}
      refreshError="Failed to fetch"
      onRetry={() => {
        retries += 1;
      }}
    />
  );

  await expect(component.getByText(/Could not refresh the live trip/)).toBeVisible();
  await expect(component.getByRole('button', { name: 'Retry' })).toBeVisible();
  await component.getByRole('button', { name: 'Retry' }).click();
  expect(retries).toBe(1);
  await expect(component.getByText('EDIT ROUTE')).toHaveCount(0);
  await expect(component.getByTestId('tab-agent')).toHaveCount(0);
});

test('handles numeric days and date-only dates without write controls', async ({ mount }) => {
  const component = await mount(
    <TripSnapshotPreview
      trip={{
        ...trip,
        start_date: '2027-05-10',
        end_date: '2027-05-14',
        itinerary_data: { days: 3 },
      }}
      syncedAt="2026-11-20T08:15:00.000Z"
      refreshing={false}
      refreshError={null}
      onRetry={() => {}}
    />
  );

  await expect(component.getByText('May 10, 2027 — May 14, 2027')).toBeVisible();
  await expect(component.getByText('DAY 1')).toHaveCount(0);
  await expect(component.getByRole('button')).toHaveCount(0);
  await expect(component.getByTestId('tab-agent')).toHaveCount(0);
});
