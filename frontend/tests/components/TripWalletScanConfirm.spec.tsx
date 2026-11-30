import { test, expect } from '@playwright/experimental-ct-react';
import { TripWalletView } from '../../src/components/trip-workspace/wallet/TripWalletView';

test('scan confirm sends price, currency and notes to the ticket API', async ({ mount, page }) => {
  let createdPayload: Record<string, unknown> | null = null;

  // Registered first so the scan route below wins for the scan URL.
  await page.route('**/trips/trip-1/tickets**', (route) => {
    if (route.request().method() === 'POST') {
      createdPayload = route.request().postDataJSON();
      return route.fulfill({
        json: {
          id: 't-1',
          trip_id: 'trip-1',
          ticket_type: 'hotel',
          title: 'Hotel Test',
          status: 'confirmed',
          metadata: {},
          source: 'scan',
          created_at: new Date().toISOString(),
        },
      });
    }
    return route.fulfill({ json: [] });
  });
  await page.route('**/trips/trip-1/tickets/scan', (route) =>
    route.fulfill({
      json: {
        drafts: [
          {
            ticket_type: 'hotel',
            title: 'Hotel Test',
            status: 'confirmed',
            metadata: {},
            field_confidence: {},
            warnings: [],
            price: 380.5,
            currency: 'EUR',
            notes: 'Breakfast included',
          },
        ],
        upload_id: 'upload-1',
        raw_text_excerpt: null,
      },
    })
  );

  await mount(<TripWalletView tripId="trip-1" itinerary={null} />);
  await page.locator('input[type="file"]').setInputFiles({
    name: 'hotel.txt',
    mimeType: 'text/plain',
    buffer: Buffer.from('Hotel Test'),
  });

  await expect(page.locator('input[type="number"]')).toHaveValue('380.5');
  await expect(page.locator('input[maxlength="3"]')).toHaveValue('EUR');
  await page.getByRole('button', { name: /confirm & add/i }).click();

  await expect.poll(() => createdPayload).not.toBeNull();
  expect(createdPayload).toMatchObject({
    price: 380.5,
    currency: 'EUR',
    notes: 'Breakfast included',
  });
});
