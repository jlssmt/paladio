import { expect, test } from '@playwright/experimental-ct-react';
import { FlightBoardingPassCard } from '../../src/components/trip-workspace/wallet/cards/FlightBoardingPassCard';
import { calculateDuration } from '../../src/lib/wallet/format';
import type { TripTicket } from '../../src/hooks/useTripTickets';
import { useLocaleStore } from '../../src/stores/localeStore';

const ticket: TripTicket = {
  id: 'flight-synthetic',
  trip_id: 'trip-synthetic',
  ticket_type: 'flight',
  title: 'Flight to London',
  status: 'confirmed',
  reference_code: 'ABC123',
  holder_name: 'ALEXANDRA MUSTERMANN',
  start_time: '2026-10-18T08:00:00Z',
  end_time: '2026-10-18T14:30:00Z',
  start_tz: 'Europe/Berlin',
  end_tz: 'Europe/London',
  metadata: {
    origin_iata: 'FRA',
    destination_iata: 'LHR',
    flight_number: 'WY 118',
    terminal: 'T3',
    gate: 'B12',
    cabin_class: 'Economy / R',
  },
  seat_or_room: '41A',
  source: 'manual',
  user_modified: false,
  visibility: 'trip',
  pinned: false,
  drift: false,
  created_at: '2026-01-01T00:00:00Z',
  updated_at: '2026-01-01T00:00:00Z',
  attachments: [
    {
      id: 'attachment-1',
      ticket_id: 'flight-synthetic',
      filename: 'synthetic-boarding-pass-for-london.pdf',
      mime_type: 'application/pdf',
      size_bytes: 1024,
      sha256: 'synthetic',
      created_at: '2026-01-01T00:00:00Z',
    },
    {
      id: 'attachment-2',
      ticket_id: 'flight-synthetic',
      filename: 'synthetic-travel-insurance-policy-2026.pdf',
      mime_type: 'application/pdf',
      size_bytes: 1024,
      sha256: 'synthetic',
      created_at: '2026-01-01T00:00:00Z',
    },
  ],
};

const germanDurationDictionary = {
  wallet: {
    duration_hours: '{hours} Std.',
    duration_hours_minutes: '{hours} Std. {minutes} Min.',
    duration_minutes: '{minutes} Min.',
  },
};

test.beforeEach(() => {
  useLocaleStore.setState({
    currentLocale: 'de',
    dictionaries: {
      ...useLocaleStore.getState().dictionaries,
      de: germanDurationDictionary,
    },
  });
});

async function useGermanLocaleInBrowser(page: import('@playwright/test').Page) {
  await page.evaluate((dictionary) => {
    const store = (window as unknown as {
      __PALADIO_LOCALE_STORE__?: {
        getState: () => { dictionaries: Record<string, unknown> };
        setState: (state: Record<string, unknown>) => void;
      };
    }).__PALADIO_LOCALE_STORE__;
    if (!store) throw new Error('Locale store is not exposed');
    store.setState({
      currentLocale: 'de',
      dictionaries: { ...store.getState().dictionaries, de: dictionary },
    });
  }, germanDurationDictionary);
}

test('formats durations compactly while keeping the localized wording', () => {
  expect(calculateDuration('2026-10-18T08:00:00Z', '2026-10-18T14:30:00Z', 'Europe/Berlin', 'Europe/Berlin', 'de'))
    .toEqual({ compact: '6:30 h', label: '6 Std. 30 Min.' });
  expect(calculateDuration('2026-10-18T10:00:00Z', '2026-10-18T10:45:00Z', 'Europe/Berlin', 'Europe/Berlin', 'de'))
    .toEqual({ compact: '0:45 h', label: '45 Min.' });
  expect(calculateDuration('2026-10-18T08:00:00Z', '2026-10-18T14:00:00Z', 'Europe/Berlin', 'Europe/Berlin', 'de'))
    .toEqual({ compact: '6:00 h', label: '6 Std.' });
});

for (const width of [360, 412, 430, 600]) {
  test(`fits the flight card at ${width}px`, async ({ mount, page }, testInfo) => {
    await page.setViewportSize({ width, height: 900 });
    await useGermanLocaleInBrowser(page);
    await mount(<FlightBoardingPassCard ticket={ticket} onAttachFile={async () => {}} />);

    const card = page.getByRole('article');
    await expect(card).toBeVisible();
    expect(await card.evaluate((el) => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(1);

    const duration = page.locator('span[aria-label="6 Std. 30 Min."]');
    await expect(duration).toHaveText('6:30 h');
    await expect(duration).toHaveCSS('white-space', 'nowrap');
    expect((await duration.boundingBox())!.height).toBeLessThanOrEqual(24);

    const flightNumber = page.getByText('WY 118', { exact: true });
    await expect(flightNumber).toHaveCSS('white-space', 'nowrap');
    expect((await flightNumber.boundingBox())!.height).toBeLessThanOrEqual(24);

    const holder = page.locator('span[title="ALEXANDRA MUSTERMANN"]');
    const copy = page.getByRole('button', { name: /ABC123/ });
    const holderBox = (await holder.boundingBox())!;
    const copyBox = (await copy.boundingBox())!;
    const overlaps =
      holderBox.x < copyBox.x + copyBox.width &&
      copyBox.x < holderBox.x + holderBox.width &&
      holderBox.y < copyBox.y + copyBox.height &&
      copyBox.y < holderBox.y + holderBox.height;
    expect(overlaps).toBe(false);

    await expect(page.getByTitle('Economy / R')).toHaveCSS('white-space', 'nowrap');

    const attachment = page.getByRole('button', { name: 'synthetic-boarding-pass-for-london.pdf' });
    await expect(attachment).toBeVisible();
    expect((await attachment.boundingBox())!.width).toBeGreaterThan(200);

    await page.screenshot({ path: testInfo.outputPath(`wallet-card-${width}.png`), fullPage: true });
  });
}

test('keeps the desktop card layout', async ({ mount, page }, testInfo) => {
  await page.setViewportSize({ width: 1280, height: 900 });
  await useGermanLocaleInBrowser(page);
  await mount(<FlightBoardingPassCard ticket={ticket} onAttachFile={async () => {}} />);

  const card = page.getByRole('article');
  await expect(card).toBeVisible();
  expect(await card.evaluate((el) => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(1);
  await expect(page.locator('span[aria-label="6 Std. 30 Min."]')).toHaveText('6:30 h');
  await expect(page.getByText('WY 118', { exact: true })).toHaveCSS('white-space', 'nowrap');

  const stub = card.locator(':scope > div:last-child');
  const stubBox = (await stub.boundingBox())!;
  expect(stubBox.width).toBeGreaterThanOrEqual(138);
  expect(stubBox.width).toBeLessThanOrEqual(142);

  await page.screenshot({ path: testInfo.outputPath('wallet-card-desktop.png'), fullPage: true });
});
