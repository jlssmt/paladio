import { test, expect } from '@playwright/experimental-ct-react';
import { TripWalletView } from '../../src/components/trip-workspace/wallet/TripWalletView';
import { ticketDateTimeForSave, ticketDateTimeToInput } from '../../src/lib/wallet/ticketDateTime';

test.use({ timezoneId: 'Pacific/Honolulu' });

const tripId = 'ticket-test';
const ticketsPath = `**/api/trips/${tripId}/tickets`;
const ticket = {
  id: 'flight-1',
  ticket_type: 'flight',
  title: 'Flight to Tokyo',
  status: 'confirmed',
  reference_code: 'ABC123',
  start_time: '2026-10-25T01:30:42.123456Z',
  start_tz: 'Europe/Madrid',
  end_time: '2026-10-25T16:00:00+00:00',
  end_tz: 'Asia/Tokyo',
  metadata: {},
};

test('edits canonical fields in the ticket zones without moving an unchanged time', async ({ mount, page }) => {
  await page.route(`${ticketsPath}?include=suggestions`, (route) => route.fulfill({ json: [ticket] }));
  await page.route(`${ticketsPath}/${ticket.id}`, (route) => route.fulfill({ json: ticket }));
  await mount(<TripWalletView tripId={tripId} />);

  await page.getByRole('button', { name: 'Ticket options' }).click();
  await page.getByRole('button', { name: 'Edit', exact: true }).click();
  const dialog = page.getByRole('dialog');
  const reference = dialog.getByPlaceholder('e.g. ABC123XYZ');
  const zones = dialog.getByPlaceholder('Timezone (e.g. Europe/Madrid)');
  await expect(reference).toHaveValue('ABC123');
  await expect(zones.nth(0)).toHaveValue('Europe/Madrid');
  await expect(zones.nth(1)).toHaveValue('Asia/Tokyo');
  await expect(dialog.getByRole('button', { name: 'Select start time' })).toHaveText('02:30');
  await expect(dialog.getByRole('button', { name: 'Select end time' })).toHaveText('01:00');
  await expect(dialog.getByRole('button', { name: 'Select end date' })).toHaveText('Oct 26, 2026');

  await reference.fill('DEF456');
  await zones.nth(1).fill('Asia/Kathmandu');
  const update = page.waitForRequest((request) => request.method() === 'PUT');
  await dialog.getByRole('button', { name: 'UPDATE PASS' }).click();
  expect((await update).postDataJSON()).toMatchObject({
    reference_code: 'DEF456',
    start_time: ticket.start_time,
    start_tz: 'Europe/Madrid',
    end_time: '2026-10-25T19:15:00.000Z',
    end_tz: 'Asia/Kathmandu',
  });
});

test('reviews and confirms the scanned reference and both zones', async ({ mount, page }) => {
  await page.route(`${ticketsPath}?include=suggestions`, (route) => route.fulfill({ json: [] }));
  await page.route(`${ticketsPath}/scan`, (route) => route.fulfill({
    json: { drafts: [{ ...ticket, field_confidence: { reference_code: 0.9 }, warnings: [] }] },
  }));
  await page.route(ticketsPath, (route) => route.fulfill({ json: ticket }));
  await mount(<TripWalletView tripId={tripId} />);

  await page.locator('input[type=file]').setInputFiles({
    name: 'flight.txt', mimeType: 'text/plain', buffer: Buffer.from('Flight to Tokyo'),
  });
  const dialog = page.getByRole('dialog');
  const reference = dialog.locator('input[value="ABC123"]');
  await expect(reference).toBeVisible();
  await expect(dialog.getByText('90% conf')).toBeVisible();
  await reference.fill('SCAN456');

  const create = page.waitForRequest((request) => request.method() === 'POST' && request.url().endsWith('/tickets'));
  await dialog.getByRole('button', { name: 'CONFIRM & ADD (1)' }).click();
  expect((await create).postDataJSON()).toMatchObject({
    reference_code: 'SCAN456',
    start_tz: 'Europe/Madrid',
    end_tz: 'Asia/Tokyo',
  });
});

test('handles legacy timestamps, the UTC fallback and DST transitions', () => {
  expect(ticketDateTimeToInput('2026-03-29T02:30:12', 'Europe/Madrid')).toBe('2026-03-29T02:30');
  expect(ticketDateTimeForSave('2026-03-29T02:30', 'Europe/Madrid', '2026-03-29T02:30:12', 'Europe/Madrid')).toBeUndefined();
  expect(ticketDateTimeForSave('2026-03-29T03:30', 'Europe/Madrid', '2026-03-29T02:30:12', 'Europe/Madrid')).toBe('2026-03-29T01:30:00.000Z');
  expect(ticketDateTimeForSave('', 'Europe/Madrid', ticket.start_time, ticket.start_tz)).toBeNull();
  expect(ticketDateTimeToInput('2026-11-30T20:30:00+01:00')).toBe('2026-11-30T19:30');
  expect(ticketDateTimeForSave('2026-11-30T19:30', '')).toBe('2026-11-30T19:30:00.000Z');
  expect(ticketDateTimeForSave('2026-10-25T02:30', 'Europe/Madrid')).toBe('2026-10-25T00:30:00.000Z');
  expect(() => ticketDateTimeForSave('2026-03-29T02:30', 'Europe/Madrid')).toThrow(RangeError);
  expect(() => ticketDateTimeForSave('2026-03-29T02:30', 'Invalid/Zone')).toThrow(RangeError);
});
