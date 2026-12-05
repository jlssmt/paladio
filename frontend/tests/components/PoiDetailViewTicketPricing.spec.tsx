import { test, expect } from '@playwright/experimental-ct-react';
import { PoiDetailView } from '../../src/components/trip-workspace/PoiDetailView';

test.describe('PoiDetailView Ticket Pricing & Currency', () => {
  test('converts hotel ticket total from THB to EUR and divides by stay nights', async ({ mount, page }) => {
    await page.route('**/api/currency/rates*', async (route) => {
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          base: 'EUR',
          rates: { EUR: 1, THB: 40, USD: 1.08 },
        }),
      });
    });

    await page.route('**/api/trips/trip-thb-1/tickets*', async (route) => {
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify([
          {
            id: 'tkt-hotel-1',
            trip_id: 'trip-thb-1',
            ticket_type: 'hotel',
            title: 'Bangkok Riverside Hotel',
            provider: 'Bangkok Riverside Hotel',
            price: 16000,
            currency: 'THB',
            start_time: '2026-12-01T15:00:00',
            end_time: '2026-12-11T11:00:00',
            metadata: {},
          },
        ]),
      });
    });

    await page.route('**/api/pois/hotel-poi-1*', async (route) => {
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          id: 'hotel-poi-1',
          name: 'Bangkok Riverside Hotel',
          category: 'hotel',
          city: 'Bangkok',
          lat: 13.72,
          lng: 100.51,
          duration_mins: 60,
          cost_eur: 0,
          cost_is_estimated: false,
          scoring: {},
          photos: [],
        }),
      });
    });

    const component = await mount(
      <PoiDetailView
        poiId="hotel-poi-1"
        tripId="trip-thb-1"
        city="Madrid"
        onClose={() => {}}
      />
    );

    // 16000 THB / 40 = 400 EUR total; 10 nights => €40 / night
    await expect(component.getByText('€40')).toBeVisible();
    await expect(component.getByText('/ night')).toBeVisible();
  });

  test('keeps the source currency and total-stay label until rates are available', async ({ mount, page }) => {
    let releaseRates!: () => void;
    const ratesGate = new Promise<void>((resolve) => {
      releaseRates = resolve;
    });

    await page.route('**/api/currency/rates*', async (route) => {
      await ratesGate;
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({ base: 'EUR', rates: { EUR: 1, THB: 40 } }),
      });
    });

    await page.route('**/api/trips/trip-thb-total/tickets*', async (route) => {
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify([
          {
            id: 'tkt-hotel-total',
            trip_id: 'trip-thb-total',
            ticket_type: 'hotel',
            title: 'Bangkok Riverside Hotel',
            provider: 'Bangkok Riverside Hotel',
            price: 16000,
            currency: 'THB',
            metadata: {},
          },
        ]),
      });
    });

    await page.route('**/api/pois/hotel-poi-total*', async (route) => {
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          id: 'hotel-poi-total',
          name: 'Bangkok Riverside Hotel',
          category: 'hotel',
          city: 'Bangkok',
          lat: 13.72,
          lng: 100.51,
          duration_mins: 60,
          cost_eur: 0,
          cost_is_estimated: false,
          scoring: {},
          photos: [],
        }),
      });
    });

    const component = await mount(
      <PoiDetailView
        poiId="hotel-poi-total"
        tripId="trip-thb-total"
        city="Madrid"
        onClose={() => {}}
      />
    );

    // No stay dates => total-stay fallback, and no rates yet => show THB, not a fake EUR amount.
    await expect(component.getByText('฿16000')).toBeVisible();
    await expect(component.getByText('total stay')).toBeVisible();
    await expect(component.getByText('€16000')).toHaveCount(0);

    releaseRates();

    // 16000 THB / 40 = 400 EUR total, still labelled as the total stay.
    await expect(component.getByText('€400')).toBeVisible();
    await expect(component.getByText('total stay')).toBeVisible();
  });

  test('does not display flight ticket price on an airport POI', async ({ mount, page }) => {
    await page.route('**/api/trips/trip-flt-1/tickets*', async (route) => {
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify([
          {
            id: 'tkt-flight-1',
            trip_id: 'trip-flt-1',
            ticket_type: 'flight',
            title: 'MAD -> BKK',
            provider: 'Iberia',
            price: 950,
            currency: 'EUR',
            start_time: '2026-12-01T12:00:00',
            end_time: '2026-12-02T07:00:00',
            metadata: {},
          },
        ]),
      });
    });

    await page.route('**/api/pois/airport-poi-1*', async (route) => {
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          id: 'airport-poi-1',
          name: 'Suvarnabhumi Airport',
          category: 'airport',
          city: 'Bangkok',
          lat: 13.69,
          lng: 100.75,
          duration_mins: 60,
          cost_eur: 0,
          cost_is_estimated: false,
          scoring: {},
          photos: [],
        }),
      });
    });

    const component = await mount(
      <PoiDetailView
        poiId="airport-poi-1"
        tripId="trip-flt-1"
        city="Madrid"
        onClose={() => {}}
      />
    );

    await expect(component.getByRole('heading', { name: 'Suvarnabhumi Airport' })).toBeVisible();
    await expect(component.getByText('€950')).toHaveCount(0);
  });
});
