import React from 'react';
import { expect, test } from '@playwright/experimental-ct-react';
import { TripCostsView } from '../../src/components/trip-workspace/TripCostsView';
import { TripPrintDossier } from '../../src/components/trip-workspace/TripPrintDossier';
import { AuthProvider } from '../../src/contexts/AuthContext';

const rates = { EUR: 1, USD: 1.25, GBP: 0.8 };

for (const [label, itinerary, expectedEur, expectedCurrency] of [
  ['EUR trip', { travel_constraints: { budget: 2000, currency: 'EUR' } }, '2,000€', 'EUR'],
  ['GBP trip', { travel_constraints: { budget: 2000, currency: 'GBP' } }, '2,500€', 'GBP'],
  ['USD trip', { travel_constraints: { budget: 2000, currency: 'USD' } }, '1,600€', 'USD'],
  ['default EUR trip', { travel_constraints: { budget: 2000 } }, '2,000€', 'EUR'],
] as const) {
  test(`${label} uses its stored currency in Costs and the print dossier`, async ({ mount, page }) => {
    const trip = {
      destination: 'Paris',
      start_date: '2027-01-01',
      end_date: '2027-01-03',
      itinerary_data: itinerary,
    };
    await page.route(/\/currency\/rates\?base=EUR$/, (route) => route.fulfill({ json: { rates } }));
    const rateResponse = page.waitForResponse(/\/currency\/rates\?base=EUR$/);
    const view = await mount(
      <AuthProvider>
        <div>
          <TripCostsView trip={trip} />
          <TripPrintDossier trip={trip} />
        </div>
      </AuthProvider>
    );
    await rateResponse;
    await expect(view.getByText(`/ ${expectedEur}`, { exact: true })).toBeVisible();
    await expect(view.locator('#trip-print-dossier')).toContainText(`2000.00 ${expectedCurrency}`);
  });
}
