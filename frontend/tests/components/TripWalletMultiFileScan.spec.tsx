import { expect, test } from '@playwright/experimental-ct-react';
import { TripWalletView } from '../../src/components/trip-workspace/wallet/TripWalletView';

const draft = (title: string) => ({
  ticket_type: 'other',
  title,
  status: 'confirmed',
  metadata: {},
  field_confidence: {},
  warnings: [],
});

test('scans every selected file in order and keeps partial failures and draft upload provenance', async ({ mount, page }) => {
  await page.addInitScript(() => {
    window.__PALADIO_RUNTIME_CONFIG__ = { apiUrl: window.location.origin };
  });

  const scannedFiles: string[] = [];
  const postedTickets: Array<{ title: string; upload_id?: string }> = [];
  const identicalBytes = Buffer.from('%PDF-identical');
  let inFlightScans = 0;
  let maxInFlightScans = 0;

  await page.route('**/api/trips/trip-1/tickets**', async (route) => {
    const request = route.request();
    const path = new URL(request.url()).pathname;

    if (path.endsWith('/scan')) {
      const filename = /filename="([^"]+)"/.exec(request.postData() ?? '')?.[1] ?? '';
      scannedFiles.push(filename);
      inFlightScans += 1;
      maxInFlightScans = Math.max(maxInFlightScans, inFlightScans);
      await new Promise((resolve) => setTimeout(resolve, 10));
      inFlightScans -= 1;

      if (filename === 'unreadable.pdf') {
        return route.fulfill({ status: 422, json: { detail: 'Unreadable PDF' } });
      }

      const response = filename === 'outbound.pdf'
        ? { drafts: [draft('Outbound'), draft('Return')], upload_id: 'outbound-upload' }
        : { drafts: [draft('Hotel')], upload_id: 'hotel-upload' };
      return route.fulfill({ json: response });
    }

    if (request.method() === 'POST') {
      const ticket = request.postDataJSON();
      postedTickets.push(ticket);
      return route.fulfill({
        status: 201,
        json: {
          ...ticket,
          id: `ticket-${postedTickets.length}`,
          trip_id: 'trip-1',
          source: 'scan',
          created_at: new Date().toISOString(),
          updated_at: new Date().toISOString(),
        },
      });
    }

    return route.fulfill({ json: [] });
  });

  await mount(<TripWalletView tripId="trip-1" itinerary={null} />);
  const fileInput = page.locator('input[type="file"]');
  await fileInput.setInputFiles([
    { name: 'outbound.pdf', mimeType: 'application/pdf', buffer: identicalBytes },
    { name: 'outbound-copy.pdf', mimeType: 'application/pdf', buffer: identicalBytes },
    { name: 'unreadable.pdf', mimeType: 'application/pdf', buffer: Buffer.from('%PDF-2') },
    { name: 'hotel.pdf', mimeType: 'application/pdf', buffer: Buffer.from('%PDF-3') },
  ]);

  const review = page.getByRole('dialog');
  await expect(review).toBeVisible();
  await expect(review.getByText('outbound-copy.pdf: Duplicate document skipped.')).toBeVisible();
  await expect(review.getByText('unreadable.pdf: Unreadable PDF')).toBeVisible();
  await expect(review.getByText('outbound.pdf').first()).toBeVisible();
  await expect(review.getByText('hotel.pdf')).toBeVisible();
  expect(scannedFiles).toEqual(['outbound.pdf', 'unreadable.pdf', 'hotel.pdf']);
  expect(maxInFlightScans).toBe(1);
  await expect(fileInput).toHaveValue('');

  await review.getByRole('button', { name: 'CONFIRM & ADD (3)' }).click();
  await expect(review).toHaveCount(0);
  expect(postedTickets.map(({ title, upload_id }) => ({ title, upload_id }))).toEqual([
    { title: 'Outbound', upload_id: 'outbound-upload' },
    { title: 'Return', upload_id: 'outbound-upload' },
    { title: 'Hotel', upload_id: 'hotel-upload' },
  ]);
});
