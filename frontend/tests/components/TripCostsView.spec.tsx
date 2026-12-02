import React from 'react';
import { test, expect } from '@playwright/experimental-ct-react';
import { TripCostsView } from '../../src/components/trip-workspace/TripCostsView';
import { TicketFormModal } from '../../src/components/trip-workspace/wallet/modals/TicketFormModal';
import { AuthProvider } from '../../src/contexts/AuthContext';
import type { TripTicket } from '../../src/hooks/useTripTickets';

test('includes wallet prices once in paid spend and the budget comparison', async ({ mount, page }) => {
  const trip = {
    id: 'test-trip',
    destination: 'Bangkok, Thailand',
    start_date: '2026-12-01',
    end_date: '2026-12-02',
    itinerary_data: { travel_constraints: { budget: 300, currency: 'USD' } },
  };
  const ticket = { trip_id: trip.id, currency: 'EUR' };
  const expense = { payer_id: 'traveler', amount: 60, currency: 'EUR', category: 'other' };

  await page.route('**/api/**', async (route) => {
    const path = new URL(route.request().url()).pathname;
    const responses: Record<string, unknown> = {
      '/api/auth/setup-status': { setup_required: false },
      '/api/trips/': [trip],
      '/api/trips/test-trip/expenses': [
        { ...expense, id: 'flight-payment', description: 'Flight paid by card' },
        { ...expense, id: 'same-amount', description: 'Unrelated dinner' },
      ],
      '/api/trips/test-trip/settlement': { balances: [], transfers: [] },
      '/api/trips/test-trip/tickets': {
        tickets: [
          { ...ticket, id: 'flight-out', title: 'Outbound flight', price: 60, expense_id: 'flight-payment' },
          { ...ticket, id: 'flight-back', title: 'Return flight', price: null },
          { ...ticket, id: 'connecting-flight', title: 'Connecting flight', ticket_type: 'flight', price: 5, start_time: '2026-12-02T01:30:00-08:00', start_tz: 'Invalid/Timezone' },
          { ...ticket, id: 'hotel', title: 'Hotel booking', ticket_type: 'hotel', price: 3600, currency: 'THB', start_time: '2026-12-05T01:30:00-08:00' },
          { ...ticket, id: 'bus', title: 'Bus pass', ticket_type: 'transit', price: 60, start_time: '2026-12-04T00:30:00', start_tz: 'America/Los_Angeles' },
          { ...ticket, id: 'museum', title: 'Museum pass', ticket_type: 'attraction', price: 10, start_time: '2026-12-02T01:30:00Z', start_tz: 'America/Los_Angeles' },
          { ...ticket, id: 'other', title: 'Other ticket', ticket_type: 'other', price: 5, start_time: '2026-12-03', start_tz: 'Pacific/Kiritimati' },
          { ...ticket, id: 'free', title: 'Free pass', ticket_type: 'attraction', price: 0 },
          { ...ticket, id: 'refund', title: 'Ticket refund', ticket_type: 'other', price: -5 },
          { ...ticket, id: 'private', title: 'Private booking', price: 900, visibility: 'private', created_by: 'other-user' },
        ],
      },
      '/api/currency/rates': { rates: { THB: 36, USD: 1.2 } },
    };
    await route.fulfill({ json: responses[path] ?? { rate: 36 } });
  });

  const view = await mount(<AuthProvider><TripCostsView trip={trip} /></AuthProvider>);
  const summary = view.getByText('Total trip spend', { exact: true }).locator('../../../..');
  await expect(summary).toContainText(/295\s*€\s*\/\s*250\s*€/);
  await expect(summary).toContainText(/Paid:\s*295\s*€/);
  await expect(summary).toContainText(/Unpaid:\s*0\s*€/);
  await expect(summary).toContainText(/Tickets:\s*175\s*€/);
  await expect(view.getByText('Unrelated dinner')).toBeVisible();
  await expect(view.getByText('Hotel booking')).toBeVisible();
  await expect(view.getByText('Bus pass')).toBeVisible();
  await expect(view.getByText('Museum pass')).toBeVisible();
  await expect(view.getByText('Other ticket')).toBeVisible();
  await expect(view.getByText('Connecting flight')).toBeVisible();
  await expect(view.getByText('Ticket refund')).toBeVisible();
  await expect(view.getByText('Free pass')).toHaveCount(0);
  await expect(view.getByText('Ticket refund').locator('../../..').getByRole('button', { name: 'Assign' })).toHaveCount(0);
  await expect(view.getByText('2026-12-01', { exact: true })).toHaveCount(2);
  await expect(view.getByText('2026-12-02', { exact: true })).toHaveCount(2);
  await expect(view.getByText('2026-12-03', { exact: true })).toHaveCount(2);
  await expect(view.getByText('2026-12-04', { exact: true })).toHaveCount(2);
  await expect(view.getByText('2026-12-05', { exact: true })).toHaveCount(2);
  await expect(view.getByText('NO DATE')).toBeVisible();
  await expect(view.getByText('Outbound flight')).toHaveCount(0);
  await expect(view.getByText('Return flight')).toHaveCount(0);
  await expect(view.getByText('Private booking')).toHaveCount(0);
  await expect(view.getByText('Wallet · Payer and split missing').first()).toBeVisible();
  await expect(view.getByText('BY CATEGORY')).toBeVisible();
  await expect(view.getByText('Transport', { exact: true }).locator('../..')).toContainText('€60');
  await expect(view.getByText('Accommodation', { exact: true }).locator('../..')).toContainText('€100');
  await expect(view.getByText('Flights', { exact: true }).locator('../..')).toContainText('€5');
  await expect(view.getByText('Activities', { exact: true }).locator('../..')).toContainText('€10');
});

test('assigning a Wallet row records and links one expense without changing totals', async ({ mount, page }) => {
  const trip = {
    id: 'assign-trip',
    destination: 'Bangkok, Thailand',
    start_date: '2026-12-01',
    end_date: '2026-12-02',
    itinerary_data: { travel_constraints: { budget: 300, currency: 'USD' } },
    participants: [
      { id: 'alice', trip_id: 'assign-trip', name: 'Alice', role: 'organizer', created_at: '' },
      { id: 'sam', trip_id: 'assign-trip', name: 'Sam', role: 'traveler', created_at: '' },
    ],
  };
  const expenses: Record<string, unknown>[] = [];
  let assignmentRequest: Record<string, unknown> | undefined;
  await page.route('**/api/**', async (route) => {
    const { pathname } = new URL(route.request().url());
    if (pathname === '/api/auth/setup-status') return route.fulfill({ json: { setup_required: false } });
    if (pathname === '/api/trips/') return route.fulfill({ json: [trip] });
    if (pathname === `/api/trips/${trip.id}/tickets`) {
      return route.fulfill({ json: { tickets: [{
        id: 'hotel-ticket',
        trip_id: trip.id,
        title: 'Hotel booking',
        ticket_type: 'hotel',
        price: 3600,
        currency: 'THB',
        start_time: '2026-12-02T01:30:00Z',
        start_tz: 'America/Los_Angeles',
        status: 'confirmed',
        metadata: {},
        source: 'manual',
        visibility: 'trip',
      }] } });
    }
    if (pathname === `/api/trips/${trip.id}/expenses` && route.request().method() === 'POST') {
      assignmentRequest = route.request().postDataJSON();
      const body = assignmentRequest;
      const created = {
        ...body,
        id: 'hotel-expense',
        trip_id: trip.id,
        payer_name: 'Alice',
        created_at: '',
      };
      expenses.push(created);
      return route.fulfill({ status: 201, json: created });
    }
    if (pathname === `/api/trips/${trip.id}/expenses`) return route.fulfill({ json: expenses });
    if (pathname === `/api/trips/${trip.id}/settlement`) {
      const balances = expenses.length ? [
        { participant_id: 'alice', total_paid: 100, total_share: 0, net_balance: 100 },
        { participant_id: 'sam', total_paid: 0, total_share: 100, net_balance: -100 },
      ] : [];
      return route.fulfill({ json: { currency: 'EUR', balances, transfers: [] } });
    }
    if (pathname === '/api/currency/rates') return route.fulfill({ json: { rates: { THB: 36, USD: 1.2 } } });
    return route.fulfill({ json: { rate: 36 } });
  });

  const view = await mount(<AuthProvider><TripCostsView trip={trip} /></AuthProvider>);
  const summary = view.getByText('Total trip spend', { exact: true }).locator('../../../..');
  await expect(summary).toContainText(/100\s*€\s*\/\s*250\s*€/);
  await expect(summary).toContainText(/Tickets:\s*100\s*€/);
  await expect(view.getByText('Hotel booking')).toBeVisible();
  await view.getByRole('button', { name: 'Assign' }).click();
  const dialog = page.getByRole('dialog');
  await expect(dialog.getByRole('heading', { name: 'Edit Expense' })).toBeVisible();
  await expect(dialog.getByRole('button', { name: 'Select expense date' })).toContainText('Dec 1, 2026');
  const save = dialog.getByRole('button', { name: 'Save Expense' });
  await save.click();
  await expect(dialog.getByText('Please select who paid for this expense.')).toBeVisible();
  await dialog.getByRole('button', { name: 'Paid By' }).click();
  await dialog.getByRole('option', { name: 'Alice' }).click();
  await save.click();
  await expect(dialog.getByText('At least one traveler must be included in the split.')).toBeVisible();
  expect(assignmentRequest).toBeUndefined();
  await dialog.getByRole('checkbox', { name: 'Sam' }).check();
  await save.click();

  await expect.poll(() => assignmentRequest).toMatchObject({
    wallet_ticket_id: 'hotel-ticket',
    description: 'Hotel booking',
    amount: 3600,
    currency: 'THB',
    category: 'accommodation',
    expense_date: '2026-12-01',
    payer_id: 'alice',
    splits: [{ participant_id: 'sam', amount: 3600 }],
  });
  await expect(view.getByText('Hotel booking', { exact: true })).toHaveCount(1);
  await expect(view.getByText('Wallet · Payer and split missing')).toHaveCount(0);
  await expect(summary).toContainText(/100\s*€\s*\/\s*250\s*€/);
  await expect(summary).toContainText(/You paid:\s*100\s*€/);
  await expect(summary).not.toContainText('Tickets:');
  expect(expenses).toHaveLength(1);
});

test('allows clearing a ticket price and linking an existing expense', async ({ mount, page }) => {
  await page.route('**/api/trips/test-trip/expenses', (route) => route.fulfill({
    json: [{ id: 'flight-payment', description: 'Flight paid by card', amount: 60, currency: 'EUR' }],
  }));
  const ticket: TripTicket = {
    id: 'return-ticket',
    trip_id: 'test-trip',
    ticket_type: 'flight',
    title: 'Return flight',
    price: 60,
    status: 'confirmed',
    metadata: {},
    source: 'manual',
    user_modified: true,
    visibility: 'trip',
    pinned: false,
    drift: false,
    created_at: '',
    updated_at: '',
  };
  let saved: Record<string, unknown> | undefined;
  await mount(
    <TicketFormModal
      tripId={ticket.trip_id}
      isOpen
      initialTicket={ticket}
      onClose={() => {}}
      onSubmit={async (data) => { saved = data; }}
    />,
  );
  await page.getByRole('spinbutton', { name: 'PRICE (PAID)' }).clear();
  await page.getByLabel('Linked expense').selectOption('flight-payment');
  await page.getByRole('button', { name: /update pass/i }).click();
  await expect.poll(() => saved).toMatchObject({ price: null, expense_id: 'flight-payment' });
});
