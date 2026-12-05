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

test('converts destination prices to the profile currency and keeps the dial and pace usable', async ({ mount, page }) => {
  const trip = {
    id: 'currency-trip',
    destination: 'Tokyo, Japan',
    start_date: '2026-12-01',
    end_date: '2026-12-03',
    itinerary_data: {},
    participants: [{ id: 'alice', trip_id: 'currency-trip', name: 'Alice', role: 'organizer', created_at: '' }],
  };
  const user = {
    id: 'alice',
    username: 'alice',
    email: 'alice@paladio.internal',
    role: 'user',
    is_active: true,
    preferences: { default_currency: 'CHF' },
  };

  await page.evaluate(() => localStorage.setItem('paladio_token', 'TEST_ONLY_TOKEN'));
  await page.route('**/api/**', async (route) => {
    const url = new URL(route.request().url());
    const path = url.pathname;
    if (path === '/api/auth/setup-status') return route.fulfill({ json: { setup_required: false } });
    if (path === '/api/users/me') return route.fulfill({ json: user });
    if (path === '/api/trips/') return route.fulfill({ json: [trip] });
    if (path === `/api/trips/${trip.id}/expenses`) return route.fulfill({ json: [] });
    if (path === `/api/trips/${trip.id}/settlement`) return route.fulfill({ json: { currency: 'CHF', balances: [], transfers: [] } });
    if (path === `/api/trips/${trip.id}/tickets`) return route.fulfill({ json: { tickets: [] } });
    if (path === '/api/currency/rates') {
      const base = url.searchParams.get('base');
      return route.fulfill({
        json: {
          rates: base === 'EUR'
            ? { EUR: 1, CHF: 0.94, JPY: 170 }
            : { JPY: 1, CHF: 0.0065, EUR: 0.0062 },
        },
      });
    }
    return route.fulfill({ json: {} });
  });

  const view = await mount(<AuthProvider><TripCostsView trip={trip} /></AuthProvider>);
  const fx = view.getByTestId('costs-currency-converter-card');
  await expect(fx.getByTestId('costs-currency-dial-btn')).toContainText('CHF');
  await expect(fx).toContainText('Japan');
  await expect(fx).toContainText('Switzerland');

  const amount = fx.getByRole('spinbutton', { name: 'Currency amount to convert' });
  await amount.fill('10000');
  await expect(fx.getByTestId('costs-converted-amount')).toHaveText('CHF65.00');
  await expect(fx).toContainText('1 JPY = 0.0065 CHF');
  await expect(fx).toContainText('1 CHF = 153.8462 JPY');
  await expect(fx.getByText('LIVE ECB')).toBeVisible();

  // The dial is the converter output: destination JPY becomes a true 1:1 pair.
  await fx.getByTestId('costs-currency-dial-btn').click();
  let dialog = page.getByRole('dialog');
  await dialog.getByText('Japan', { exact: true }).click();
  await dialog.getByRole('button', { name: /Use Japan/i }).click();
  await expect(fx.getByTestId('costs-currency-dial-btn')).toContainText('JPY');
  await expect(fx.getByTestId('costs-converted-amount')).toHaveText('¥10,000.00');
  await expect(fx).toContainText('1 JPY = 1.0000 JPY');
  await expect(fx.getByText('LIVE ECB')).toHaveCount(0);

  // Switching back keeps the typed amount and the destination -> home direction.
  await fx.getByTestId('costs-currency-dial-btn').click();
  dialog = page.getByRole('dialog');
  await dialog.getByText('Switzerland', { exact: true }).click();
  await dialog.getByRole('button', { name: /Use Switzerland/i }).click();
  await expect(fx.getByTestId('costs-converted-amount')).toHaveText('CHF65.00');
  await expect(amount).toHaveValue('10000');

  // Spending pace remains reachable and the converter can be restored.
  await fx.getByRole('button', { name: 'Pace' }).click();
  await expect(view.getByText('Daily Spending Pace & Runway')).toBeVisible();
  await expect(fx).toHaveCount(0);
  await view.getByRole('button', { name: 'FX' }).click();
  await expect(fx).toBeVisible();
});

test('never shows the previous pair rate while a new converter rate loads', async ({ mount, page }) => {
  const trip = {
    id: 'currency-loading-trip',
    destination: 'Tokyo, Japan',
    start_date: '2026-12-01',
    end_date: '2026-12-03',
    itinerary_data: {},
  };
  let jpyRequests = 0;
  let releaseNewRate!: () => void;
  const newRateGate = new Promise<void>((resolve) => {
    releaseNewRate = resolve;
  });

  await page.route('**/api/**', async (route) => {
    const url = new URL(route.request().url());
    const path = url.pathname;
    if (path === '/api/auth/setup-status') return route.fulfill({ json: { setup_required: false } });
    if (path === '/api/trips/') return route.fulfill({ json: [trip] });
    if (path === `/api/trips/${trip.id}/expenses`) return route.fulfill({ json: [] });
    if (path === `/api/trips/${trip.id}/settlement`) return route.fulfill({ json: { balances: [], transfers: [] } });
    if (path === `/api/trips/${trip.id}/tickets`) return route.fulfill({ json: { tickets: [] } });
    if (path === '/api/currency/destination-currency') {
      return route.fulfill({ json: { currency: 'JPY', country: 'Japan', country_code: 'JP' } });
    }
    if (path === '/api/currency/rates') {
      const base = url.searchParams.get('base');
      if (base === 'JPY') {
        jpyRequests += 1;
        if (jpyRequests > 1) await newRateGate;
        return route.fulfill({ json: { rates: { JPY: 1, EUR: 0.006, USD: 0.0062 } } });
      }
      return route.fulfill({ json: { rates: { EUR: 1, JPY: 170, USD: 1.1 } } });
    }
    return route.fulfill({ json: {} });
  });

  const view = await mount(<AuthProvider><TripCostsView trip={trip} /></AuthProvider>);
  const fx = view.getByTestId('costs-currency-converter-card');
  await expect(fx.getByTestId('costs-converted-amount')).toHaveText('€0.60');
  await expect(fx).toContainText('1 JPY = 0.0060 EUR');

  await fx.getByTestId('costs-currency-dial-btn').click();
  const dialog = page.getByRole('dialog');
  await dialog.getByPlaceholder('Search country or currency...').fill('United States');
  await dialog.getByRole('button', { name: /Use United States/i }).click();
  await expect(fx.getByTestId('costs-currency-dial-btn')).toContainText('USD');
  await expect(fx.getByTestId('costs-converted-amount')).toHaveText('—');
  await expect(fx).not.toContainText('0.0060 EUR');
  await expect(fx.getByText('LIVE ECB')).toHaveCount(0);

  releaseNewRate();
  await expect(fx.getByTestId('costs-converted-amount')).toHaveText('$0.62');
  await expect(fx).toContainText('1 JPY = 0.0062 USD');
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
