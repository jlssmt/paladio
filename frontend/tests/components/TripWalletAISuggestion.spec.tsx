import { expect, test } from '@playwright/experimental-ct-react';
import { TripWalletView } from '../../src/components/trip-workspace/wallet/TripWalletView';

test('AI ticket suggestion is advisory until the user selects it', async ({ mount, page }) => {
  await page.addInitScript(() => {
    window.__PALADIO_RUNTIME_CONFIG__ = { apiUrl: window.location.origin };
  });

  const existingTicket = {
    id: 'ticket-existing',
    trip_id: 'trip-1',
    ticket_type: 'hotel',
    title: 'Grand Hotel Madrid',
    provider: 'Hotel Group',
    holder_name: 'Alex Doe',
    start_time: '2026-07-12T15:00:00',
    status: 'confirmed',
    metadata: {},
    source: 'manual',
    visibility: 'trip',
    pinned: false,
    drift: false,
    user_modified: false,
    created_at: new Date().toISOString(),
    updated_at: new Date().toISOString(),
    attachments: [],
  };
  let createdPayload: Record<string, unknown> | null = null;
  let scanUpdateCalls = 0;

  await page.route('**/trips/trip-1/tickets**', async (route) => {
    const request = route.request();
    const path = new URL(request.url()).pathname;

    if (path.endsWith('/scan')) {
      return route.fulfill({
        json: {
          drafts: [{
            ticket_type: 'hotel',
            title: 'Grand Hotel Madrid',
            provider: 'Hotel Group',
            holder_name: 'Alex Doe',
            start_time: '2026-07-12T15:00:00',
            status: 'confirmed',
            metadata: {},
            field_confidence: {},
            warnings: [],
          }],
          upload_id: 'upload-1',
          ticket_suggestions: [{ draft_index: 0, ticket_id: existingTicket.id }],
        },
      });
    }

    if (path.endsWith('/scan-update')) {
      scanUpdateCalls += 1;
      return route.fulfill({ json: existingTicket });
    }

    if (request.method() === 'POST') {
      createdPayload = request.postDataJSON();
      return route.fulfill({
        status: 201,
        json: {
          ...createdPayload,
          id: 'ticket-new',
          trip_id: 'trip-1',
          source: 'scan',
          created_at: new Date().toISOString(),
          updated_at: new Date().toISOString(),
        },
      });
    }

    return route.fulfill({
      json: { tickets: [existingTicket], suggestions: [], has_drift: false },
    });
  });

  await mount(<TripWalletView tripId="trip-1" itinerary={null} />);
  await page.locator('input[type="file"]').setInputFiles({
    name: 'hotel.pdf',
    mimeType: 'application/pdf',
    buffer: Buffer.from('%PDF hotel'),
  });

  const review = page.getByRole('dialog');
  await expect(review.getByRole('note')).toContainText('Grand Hotel Madrid');
  const assignment = review.getByRole('combobox', { name: 'Save draft #1 as' });
  await expect(assignment).toHaveValue('');
  await expect(assignment.locator('option').first()).toHaveText('Create a new ticket');
  await expect(assignment.locator('option', { hasText: 'Grand Hotel Madrid' })).toHaveCount(1);

  await review.getByRole('button', { name: /confirm & add/i }).click();
  await expect.poll(() => createdPayload).not.toBeNull();
  expect(createdPayload).toMatchObject({
    title: 'Grand Hotel Madrid',
    upload_id: 'upload-1',
  });
  expect(scanUpdateCalls).toBe(0);
});

test('multi-file scans keep AI suggestions attached to the correct draft index', async ({ mount, page }) => {
  await page.addInitScript(() => {
    window.__PALADIO_RUNTIME_CONFIG__ = { apiUrl: window.location.origin };
  });
  const existingTicket = {
    id: 'ticket-existing',
    trip_id: 'trip-1',
    ticket_type: 'hotel',
    title: 'Grand Hotel Madrid',
    status: 'confirmed',
    metadata: {},
    source: 'manual',
    visibility: 'trip',
    pinned: false,
    drift: false,
    user_modified: false,
    created_at: new Date().toISOString(),
    updated_at: new Date().toISOString(),
    attachments: [],
  };
  await page.route('**/trips/trip-1/tickets**', (route) => {
    const request = route.request();
    const path = new URL(request.url()).pathname;
    if (path.endsWith('/scan')) {
      const filename = /filename="([^"]+)"/.exec(request.postData() ?? '')?.[1] ?? '';
      return route.fulfill({ json: {
        upload_id: filename === 'suggested.pdf' ? 'suggested-upload' : 'plain-upload',
        drafts: [{
          ticket_type: 'hotel',
          title: filename,
          status: 'confirmed',
          metadata: {},
          field_confidence: {},
          warnings: [],
        }],
        ...(filename === 'suggested.pdf'
          ? { ticket_suggestions: [{ draft_index: 0, ticket_id: existingTicket.id }] }
          : {}),
      } });
    }
    return route.fulfill({ json: { tickets: [existingTicket], suggestions: [], has_drift: false } });
  });

  await mount(<TripWalletView tripId="trip-1" itinerary={null} />);
  await page.locator('input[type="file"]').first().setInputFiles([
    { name: 'plain.pdf', mimeType: 'application/pdf', buffer: Buffer.from('%PDF plain') },
    { name: 'suggested.pdf', mimeType: 'application/pdf', buffer: Buffer.from('%PDF suggested') },
  ]);
  const review = page.getByRole('dialog');
  await expect(review.locator('input[type="checkbox"]')).toHaveCount(2);
  await expect(review.getByRole('note')).toHaveCount(1);
  await expect(review.getByRole('note')).toContainText('Grand Hotel Madrid');
  await expect(review.getByRole('combobox', { name: 'Save draft #2 as' })).toBeVisible();
});
