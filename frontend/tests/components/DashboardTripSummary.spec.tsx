import { test, expect } from '@playwright/experimental-ct-react';
import { UpcomingTripCard } from '../../src/components/dashboard/UpcomingTripCard';
import type { Trip } from '../../src/hooks/useTrips';

const summaryTrip: Trip = {
  id: 'trip-summary-1',
  destination: 'Lisbon',
  start_date: '2027-04-01',
  end_date: '2027-04-05',
  itinerary_data: undefined,
  title: 'Synthetic Lisbon Loop',
  waypoints_count: 4,
  total_trip_cost: 950,
  budget_amount: 1200,
  budget_currency: 'EUR',
  pace: 'balanced',
  cover_photo: 'https://example.invalid/cover.jpg',
  tickets_count: 2,
  participants: [{ id: 'p1', trip_id: 'trip-summary-1', name: 'Kai Edwards', role: 'organizer', created_at: '' }],
};

test('renders a dashboard trip card from summary fields only', async ({ mount }) => {
  const component = await mount(<UpcomingTripCard trip={summaryTrip} />);

  await expect(
    component.getByRole('heading', { level: 3, name: 'Synthetic Lisbon Loop' })
  ).toBeVisible();
  await expect(component.getByText('4 stops')).toBeVisible();
  await expect(component.getByText(/950/)).toBeVisible();
  await expect(component.getByText('Balanced pace')).toBeVisible();
  await expect(component.getByText('KE')).toBeVisible();
  await expect(component.locator('img')).toHaveAttribute(
    'src',
    'https://example.invalid/cover.jpg'
  );
});
