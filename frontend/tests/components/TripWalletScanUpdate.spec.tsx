import { expect, test } from '@playwright/experimental-ct-react';
import { TripWalletView } from '../../src/components/trip-workspace/wallet/TripWalletView';
import type { TripTicket } from '../../src/hooks/useTripTickets';
import { groupScanDrafts, matchScanTicket, planScanUpdates, proposeScanUpdate } from '../../src/lib/wallet/scanTicketUpdate';

const ticket: TripTicket = {
  id: 'alice',
  trip_id: 'scan-update',
  ticket_type: 'flight',
  title: 'Alice’s booking',
  provider: 'Lufthansa',
  holder_name: 'Alice Jones',
  reference_code: 'SHARED',
  start_time: '2026-07-12T06:30:00Z',
  start_tz: 'America/Los_Angeles',
  price: 200,
  status: 'confirmed',
  source: 'manual',
  user_modified: false,
  visibility: 'trip',
  pinned: false,
  drift: false,
  created_at: '2026-01-01T10:00:00Z',
  attachments: [],
  metadata: { flight_number: 'LH 00123', origin_iata: 'LAX', destination_iata: 'FRA', terminal: 'T1' },
  updated_at: '2026-01-01T10:00:00Z',
};

const draft = {
  ticket_type: 'flight' as const,
  title: 'Check-in confirmation',
  status: 'confirmed' as const,
  holder_name: ' Alice  Jones ',
  reference_code: 'shared',
  start_time: '2026-07-11T23:30:00',
  seat_or_room: '9A',
  barcode_value: 'synthetic-test-barcode',
  barcode_format: 'aztec',
  price: 30,
  metadata: { flight_number: 'lh123', gate: 'A15', terminal: 'T2', boarding_time: '23:00' },
  field_confidence: {},
  warnings: [],
};

const hotelTicket: TripTicket = {
  ...ticket,
  trip_id: 'hotel-price',
  ticket_type: 'hotel',
  title: 'Hotel booking',
  provider: 'Grand Hotel',
  reference_code: 'HOTEL-123',
  holder_name: 'Alice Jones',
  start_time: '2026-07-12T15:00:00Z',
  start_tz: 'UTC',
  seat_or_room: 'Room 208',
  price: null,
  currency: 'EUR',
  status: 'confirmed',
  source: 'manual',
  user_modified: false,
  visibility: 'trip',
  pinned: false,
  drift: false,
  created_at: ticket.updated_at,
  attachments: [],
  metadata: {},
};

const hotelDraft = {
  ...draft,
  ticket_type: 'hotel' as const,
  title: 'Grand Hotel confirmation',
  provider: 'Grand Hotel',
  reference_code: 'HOTEL-123',
  holder_name: 'Alice Jones',
  start_time: '2026-07-12T15:00:00',
  seat_or_room: 'Room 208',
  barcode_value: null,
  barcode_format: null,
  price: 125.5,
  currency: 'USD',
  metadata: {},
};

const file = (name: string) => ({ name, mimeType: 'application/pdf', buffer: Buffer.from(`%PDF-${name}`) });

test('requires a unique same-day departure for repeated transit lines', () => {
  const transit: TripTicket = {
    ...ticket,
    ticket_type: 'transit',
    status: 'confirmed',
    start_time: '2026-07-11T08:00:00',
    start_tz: 'Europe/Berlin',
    source: 'manual',
    user_modified: true,
    visibility: 'trip',
    pinned: false,
    drift: false,
    created_at: ticket.updated_at,
    metadata: { train_or_line_number: 'ICE 615' },
  };
  const scan = {
    ...draft,
    ticket_type: 'transit' as const,
    status: 'confirmed' as const,
    start_time: transit.start_time,
    metadata: { train_or_line_number: 'ice 615' },
  };
  const later = { ...transit, id: 'later', start_time: '2026-07-11T11:00:00' };
  expect(matchScanTicket(scan, [later, transit])?.id).toBe(transit.id);
  expect(matchScanTicket(scan, [later])).toBeUndefined();
  expect(matchScanTicket(scan, [transit, { ...transit, id: 'duplicate' }])).toBeUndefined();
});

test('flight holder matching is token-exact and order-independent, including grouped drafts', () => {
  const existing: TripTicket = {
    ...ticket,
    ticket_type: 'flight',
    holder_name: 'MORGAN/ALICE JANE MR',
    reference_code: 'SYNTHETIC-PNR',
    start_time: '2026-07-12T08:30:00Z',
    start_tz: 'UTC',
    source: 'manual',
    user_modified: false,
    visibility: 'trip',
    pinned: false,
    drift: false,
    created_at: ticket.updated_at,
    metadata: { flight_number: 'LH123', origin_iata: 'LAX', destination_iata: 'FRA' },
  };
  const scan = {
    ...draft,
    holder_name: 'MR ALICE JANE MORGAN',
    reference_code: 'SYNTHETIC-PNR',
    start_time: '2026-07-12T08:30:00',
    start_tz: 'UTC',
    metadata: { ...draft.metadata, flight_number: 'LH123' },
  };

  expect(matchScanTicket(scan, [existing])?.id).toBe(existing.id);
  expect(matchScanTicket({ ...scan, holder_name: 'MS ALICE J MORGAN' }, [existing])).toBeUndefined();
  expect(matchScanTicket({ ...scan, holder_name: 'MR ALICE JANE JANE MORGAN' }, [existing])).toBeUndefined();
  expect(matchScanTicket({ ...scan, holder_name: 'BOBBY RIVERA' }, [existing])).toBeUndefined();
  expect(matchScanTicket({ ...scan, holder_name: 'MR MORGAN ALICE JANE' }, [existing])?.id).toBe(existing.id);
  expect(planScanUpdates([
    scan,
    { ...scan, holder_name: 'MORGAN/ALICE JANE MS' },
  ], [existing], 'group-upload').every(Boolean)).toBe(true);
});

test('only groups same traveler, flight, local day, route and compatible reference across uploads', () => {
  const first = {
    ...draft,
    holder_name: 'MR ALICE JANE MORGAN',
    reference_code: 'SYNTHETIC-PNR',
    start_time: '2026-07-12T08:30:00',
    start_tz: 'UTC',
    upload_id: 'source-one',
    metadata: { flight_number: 'LH 00123', origin_iata: 'LAX', destination_iata: 'FRA' },
  };
  const second = {
    ...first,
    upload_id: 'source-two',
    holder_name: 'MORGAN/ALICE JANE MS',
  };
  const grouped = groupScanDrafts([first, second], []);
  expect(grouped).toHaveLength(1);
  expect(grouped[0].draft.upload_ids).toEqual(['source-one', 'source-two']);
  expect(grouped[0].draft.holder_name).toBe(first.holder_name);
  expect(grouped[0].sourceDraftIndexes).toEqual([0, 1]);
  expect(groupScanDrafts([first, second], [], new Set([0]))).toHaveLength(2);

  for (const other of [
    { ...second, start_time: '2026-07-12T09:30:00Z' },
    { ...second, start_time: '2026-07-12' },
    { ...second, holder_name: 'ALICE MORGAN' },
    { ...second, reference_code: 'OTHER-PNR' },
    { ...second, metadata: { ...second.metadata, flight_number: 'LH124' } },
    { ...second, metadata: { ...second.metadata, origin_iata: null } },
    { ...second, metadata: { ...second.metadata, passenger_count: 2 } },
  ]) {
    expect(groupScanDrafts([first, other], [])).toHaveLength(2);
  }

  const conflictingPrices = groupScanDrafts([
    { ...first, price: 30, currency: 'USD' },
    { ...second, price: 30, currency: 'EUR' },
  ], []);
  expect(conflictingPrices[0].draft.price).toBeNull();
  expect(conflictingPrices[0].draft.warnings).toContain('wallet.scan_conflicting_fields_omitted');
});

test('previews a complete hotel price pair and marks an existing price for confirmation', () => {
  expect(matchScanTicket(hotelDraft, [hotelTicket])?.id).toBe(hotelTicket.id);
  const update = proposeScanUpdate(hotelTicket, hotelDraft);
  expect(update.changes).toContainEqual(expect.objectContaining({
    key: 'price',
    oldValue: '—',
    newValue: '125.50 USD',
    overwrite: false,
    fields: { price: 125.5, currency: 'USD' },
  }));

  expect(proposeScanUpdate(hotelTicket, { ...hotelDraft, price: 0, currency: null }).changes
    .some(({ key }) => key === 'price')).toBe(false);
  expect(proposeScanUpdate(hotelTicket, { ...hotelDraft, price: 0, currency: 'JPY' }).changes)
    .toContainEqual(expect.objectContaining({ key: 'price', fields: { price: 0, currency: 'JPY' } }));

  const replacement = proposeScanUpdate({ ...hotelTicket, price: 200 }, hotelDraft).changes
    .find(({ key }) => key === 'price');
  expect(replacement).toMatchObject({
    oldValue: '200.00 EUR',
    newValue: '125.50 USD',
    overwrite: true,
  });
  expect(proposeScanUpdate({ ...hotelTicket, expense_id: 'expense-1' }, hotelDraft).changes
    .some(({ key }) => key === 'price')).toBe(false);
});

test('groups atomic fields and masks access codes and barcodes', () => {
  const update = proposeScanUpdate({ ...ticket, access_code: 'synthetic-old-access-code' }, {
    ...draft,
    access_code: 'synthetic-access-code',
    start_time: '2026-07-12T06:45:00Z',
    start_tz: 'UTC',
  });

  const accessCode = update.changes.find(({ key }) => key === 'access_code');
  expect(accessCode).toMatchObject({ newValue: '••••••', overwrite: true });
  expect(accessCode?.newValue).not.toContain('synthetic-access-code');

  const barcode = update.changes.find(({ key }) => key === 'barcode');
  expect(barcode?.fields).toEqual({
    barcode_value: 'synthetic-test-barcode',
    barcode_format: 'aztec',
  });
  expect(barcode?.newValue).toBe('•••••• (aztec)');
  expect(barcode?.newValue).not.toContain('synthetic-test-barcode');

  const start = update.changes.find(({ key }) => key === 'start_time');
  expect(start?.fields).toHaveProperty('start_time');
  expect(start?.fields).toHaveProperty('start_tz', 'UTC');
  expect(start).toMatchObject({ overwrite: true });
});

test('skips scanner placeholder times when provenance says date-only and normalizes naive times', () => {
  const withoutStart = { ...ticket, start_time: null, start_tz: null };
  const flightDateOnly = {
    ...draft,
    start_time: '2026-07-12T10:00:00',
    start_tz: null,
    metadata: { ...draft.metadata, flight_departure_hour: null },
  };
  expect(proposeScanUpdate(withoutStart, flightDateOnly).changes
    .some(({ key }) => key === 'start_time')).toBe(false);

  const hotelWithoutStart = { ...hotelTicket, start_time: null, start_tz: null };
  const hotelDateOnly = {
    ...hotelDraft,
    start_time: '2026-07-12T00:00:00',
    start_tz: null,
    metadata: { check_in_date: '2026-07-12' },
  };
  expect(proposeScanUpdate(hotelWithoutStart, hotelDateOnly).changes
    .some(({ key }) => key === 'start_time')).toBe(false);

  const synthesized = proposeScanUpdate(withoutStart, {
    ...flightDateOnly,
    metadata: { ...flightDateOnly.metadata, flight_departure_hour: '10:00' },
    field_confidence: { start_time: 0 },
  });
  expect(synthesized.changes.some(({ key }) => key === 'start_time')).toBe(false);

  const realTime = proposeScanUpdate(withoutStart, {
    ...flightDateOnly,
    metadata: { ...flightDateOnly.metadata, flight_departure_hour: '10:00' },
  });
  expect(realTime.changes.find(({ key }) => key === 'start_time')?.fields.start_time)
    .toBe('2026-07-12T10:00:00.000Z');

  const explicitMidnight = proposeScanUpdate(withoutStart, {
    ...flightDateOnly,
    start_time: '2026-07-12T00:00:00',
    metadata: { ...flightDateOnly.metadata, flight_departure_hour: '00:00' },
  });
  expect(explicitMidnight.changes.find(({ key }) => key === 'start_time')?.fields.start_time)
    .toBe('2026-07-12T00:00:00.000Z');

  const invalidZone = proposeScanUpdate(
    { ...ticket, start_tz: 'Not/A_Zone' },
    { ...draft, start_time: '2026-07-12T06:45:00Z', start_tz: 'UTC' },
  );
  expect(invalidZone.changes.find(({ key }) => key === 'start_time')).toBeDefined();
});

test('preserves explicit scanned offsets across a repeated DST hour', () => {
  const berlinTicket = {
    ...ticket,
    start_time: '2026-10-25T02:30:00+02:00',
    start_tz: 'Europe/Berlin',
  };
  const scan = {
    ...draft,
    start_time: '2026-10-25T02:30:00+01:00',
    start_tz: 'Europe/Berlin',
    metadata: { ...draft.metadata, flight_departure_hour: '02:30' },
  };

  const change = proposeScanUpdate(berlinTicket, scan).changes
    .find(({ key }) => key === 'start_time');
  expect(change?.fields.start_time).toBe('2026-10-25T01:30:00.000Z');
  expect(change?.oldValue).toBe('2026-10-25 02:30 · Europe/Berlin (UTC+02:00)');
  expect(change?.newValue).toBe('2026-10-25 02:30 · Europe/Berlin (UTC+01:00)');

  const sameInstant = proposeScanUpdate(berlinTicket, {
    ...scan,
    start_time: '2026-10-25T02:30:00+02:00',
  });
  expect(sameInstant.changes.some(({ key }) => key === 'start_time')).toBe(false);

  const offsetlessSame = proposeScanUpdate(berlinTicket, {
    ...scan,
    start_time: '2026-10-25T02:30:00',
  });
  expect(offsetlessSame.changes.some(({ key }) => key === 'start_time')).toBe(false);

  const offsetlessChanged = proposeScanUpdate(berlinTicket, {
    ...scan,
    start_time: '2026-10-25T02:45:00',
  });
  expect(offsetlessChanged.changes.find(({ key }) => key === 'start_time')?.fields.start_time)
    .toBe('2026-10-25T00:45:00.000Z');
});

test('proposes only missing hotel Wi-Fi fields and compares secrets before masking previews', () => {
  const first = {
    ...hotelDraft,
    metadata: { wifi_ssid: 'Synthetic Guest Network', wifi_password: 'TEST_ONLY_WIFI_VALUE' },
  };
  const update = proposeScanUpdate(hotelTicket, first);
  expect(update.changes.find(({ key }) => key === 'metadata.wifi_ssid')?.fields.metadata)
    .toEqual({ wifi_ssid: 'Synthetic Guest Network' });
  expect(update.changes.find(({ key }) => key === 'metadata.wifi_password')?.fields.metadata)
    .toEqual({ wifi_password: 'TEST_ONLY_WIFI_VALUE' });
  expect(update.changes.find(({ key }) => key === 'metadata.wifi_password')?.newValue)
    .toBe('••••••••');
  expect(JSON.stringify(update.changes.map(({ oldValue, newValue }) => ({ oldValue, newValue }))))
    .not.toContain('TEST_ONLY_WIFI_VALUE');
  expect(planScanUpdates([
    first,
    { ...first, metadata: { ...first.metadata, wifi_password: 'OTHER_TEST_ONLY_VALUE' } },
  ], [hotelTicket])).toEqual([undefined, undefined]);

  const occupied = proposeScanUpdate({
    ...hotelTicket,
    metadata: { wifi_ssid: 'Existing Network', wifi_password: 'EXISTING_TEST_VALUE' },
  }, first);
  expect(occupied.changes.some(({ key }) => key.startsWith('metadata.wifi_'))).toBe(false);
});

test.beforeEach(async ({ page }) => {
  await page.addInitScript(() => {
    window.__PALADIO_RUNTIME_CONFIG__ = { apiUrl: window.location.origin };
  });
});

test('raw text scan sends the staged bearer token and text form field', async ({ mount, page }) => {
  const text = 'WLAN-Passwort: TEST_ONLY_WIFI_VALUE';
  let scanAuthorization: string | undefined;
  let scanBody = '';
  await page.evaluate(() => localStorage.setItem('paladio_token', 'TEST_ONLY_BEARER_TOKEN'));
  await page.route('**/api/trips/raw-wallet/tickets**', (route) => {
    const request = route.request();
    const path = new URL(request.url()).pathname;
    if (path.endsWith('/scan')) {
      scanAuthorization = request.headers().authorization;
      scanBody = request.postData() ?? '';
      return route.fulfill({ json: {
        upload_id: 'raw-text-upload',
        drafts: [{
          ticket_type: 'hotel',
          title: 'Hotel Lodging',
          status: 'confirmed',
          metadata: { wifi_password: 'TEST_ONLY_WIFI_VALUE' },
          field_confidence: {},
          warnings: [],
        }],
      } });
    }
    return route.fulfill({ json: [] });
  });

  const wallet = await mount(<TripWalletView tripId="raw-wallet" />);
  await wallet.getByRole('textbox', { name: 'Paste or type booking text' }).fill(text);
  await wallet.getByRole('button', { name: 'Scan and review text' }).click();
  await expect(page.getByRole('dialog')).toBeVisible();
  expect(scanAuthorization).toBe('Bearer TEST_ONLY_BEARER_TOKEN');
  expect(scanBody).toContain('name="raw_text"');
  expect(scanBody).toContain(text);
});

test('previews two source files together as four flights and creates one ticket per leg', async ({ mount, page }) => {
  const documentIds = new Map([
    ['first-flight-document.pdf', 'first-upload'],
    ['second-flight-document.pdf', 'second-upload'],
  ]);
  const createBodies: Array<Record<string, unknown>> = [];
  const legs = Array.from({ length: 4 }, (_, index) => ({
    ...draft,
    title: `Flight leg ${index + 1}`,
    holder_name: 'MR ALICE JANE MORGAN',
    reference_code: 'SYNTHETIC-PNR',
    start_time: `2026-07-${String(12 + index).padStart(2, '0')}T08:30:00`,
    end_time: `2026-07-${String(12 + index).padStart(2, '0')}T13:30:00`,
    start_tz: 'UTC',
    end_tz: 'UTC',
    price: 50 + index,
    currency: 'EUR',
    barcode_value: index === 1 ? 'FIRST-CODE' : 'SAME-CODE',
    barcode_format: 'aztec',
    metadata: {
      ...draft.metadata,
      flight_number: `LH${123 + index}`,
      origin_iata: 'LAX',
      destination_iata: 'FRA',
      gate: index === 0 ? 'A1' : `A${index + 1}`,
    },
  }));
  await page.route('**/trips/grouped-scan/tickets**', (route) => {
    const request = route.request();
    const path = new URL(request.url()).pathname;
    if (path.endsWith('/scan')) {
      const filename = /filename="([^"]+)"/.exec(request.postData() ?? '')?.[1] ?? '';
      const offset = filename.startsWith('second-') ? 'B' : 'A';
      return route.fulfill({
        json: {
          upload_id: documentIds.get(filename),
          drafts: legs.map((leg, index) => ({
            ...leg,
            start_time: filename.startsWith('second-')
              ? `${leg.start_time?.slice(0, 10)}T10:30+02:00`
              : `${leg.start_time?.slice(0, 10)}T08:30:00Z`,
            end_time: filename.startsWith('second-')
              ? `${leg.end_time?.slice(0, 10)}T15:30+02:00`
              : `${leg.end_time?.slice(0, 10)}T13:30:00Z`,
            barcode_value: index === 1 ? `${offset}-CODE` : 'SAME-CODE',
            metadata: {
              ...leg.metadata,
              gate: index === 0 ? `${offset}1` : `A${index + 1}`,
            },
          })),
        },
      });
    }
    if (request.method() === 'POST') {
      const body = request.postDataJSON();
      createBodies.push(body);
      return route.fulfill({ json: {
        ...body,
        id: `created-${createBodies.length}`,
        trip_id: 'grouped-scan',
        status: 'confirmed',
        source: 'scan',
        created_at: ticket.updated_at,
        updated_at: ticket.updated_at,
        user_modified: false,
        visibility: 'trip',
        pinned: false,
        drift: false,
        attachments: [],
      } });
    }
    return route.fulfill({ json: [] });
  });

  const wallet = await mount(<TripWalletView tripId="grouped-scan" />);
  await wallet.locator('input[type=file]').first().setInputFiles([
    file('first-flight-document.pdf'),
    file('second-flight-document.pdf'),
  ]);
  const review = page.getByRole('dialog');
  await expect(review.locator('input[type=checkbox]')).toHaveCount(4);
  await expect(review.getByText('first-flight-document.pdf')).toHaveCount(4);
  await expect(review.getByText('second-flight-document.pdf')).toHaveCount(4);
  await expect(review.getByText('Conflicting scan details were left blank; review the attached source documents.')).toHaveCount(2);
  expect(createBodies).toEqual([]);

  await review.getByRole('button', { name: 'CONFIRM & ADD (4)' }).click();
  await expect.poll(() => createBodies.length).toBe(4);
  await expect(review).toHaveCount(0);
  expect(createBodies).toHaveLength(4);
  expect(createBodies.map(({ upload_ids }) => upload_ids)).toEqual(
    Array.from({ length: 4 }, () => ['first-upload', 'second-upload']),
  );
  expect(createBodies.map(({ price }) => price)).toEqual([50, 51, 52, 53]);
  expect(createBodies.map(({ start_time }) => start_time)).toEqual(
    Array.from({ length: 4 }, (_, index) => `2026-07-${String(12 + index).padStart(2, '0')}T08:30:00Z`),
  );
  expect(createBodies.map(({ end_time }) => end_time)).toEqual(
    Array.from({ length: 4 }, (_, index) => `2026-07-${String(12 + index).padStart(2, '0')}T13:30:00Z`),
  );
  expect(createBodies.map(({ barcode_value }) => barcode_value)).toEqual([
    'SAME-CODE', undefined, 'SAME-CODE', 'SAME-CODE',
  ]);
  expect((createBodies[0].metadata as Record<string, unknown>).gate).toBeUndefined();
});

test('normalized flight names match each existing segment without creating tickets', async ({ mount, page }) => {
  const flights = Array.from({ length: 4 }, (_, index) => {
    const day = String(12 + index).padStart(2, '0');
    return {
      ...ticket,
      id: `existing-flight-${index + 1}`,
      title: `Existing flight ${index + 1}`,
      holder_name: 'MORGAN/ALICE JANE MR',
      reference_code: 'SYNTHETIC-PNR',
      start_time: `2026-07-${day}T08:30:00Z`,
      start_tz: 'UTC',
      metadata: {
        flight_number: `LH${123 + index}`,
        origin_iata: 'LAX',
        destination_iata: 'FRA',
      },
      attachments: [],
    };
  });
  const drafts = flights.map((flight, index) => ({
    ...draft,
    title: `Scanned segment ${index + 1}`,
    holder_name: 'MR ALICE JANE MORGAN',
    reference_code: 'SYNTHETIC-PNR',
    start_time: flight.start_time,
    start_tz: 'UTC',
    metadata: {
      ...flight.metadata,
      gate: `A${index + 1}`,
    },
  }));
  const updates: Array<{ ticketId: string; body: Record<string, unknown> }> = [];
  const creates: Array<Record<string, unknown>> = [];

  await page.route('**/api/trips/scan-update/tickets**', (route) => {
    const request = route.request();
    const path = new URL(request.url()).pathname;
    if (path.endsWith('/scan')) {
      return route.fulfill({ json: { drafts, upload_id: 'second-document-upload' } });
    }
    if (path.endsWith('/scan-update')) {
      const ticketId = path.split('/').at(-2) ?? '';
      updates.push({ ticketId, body: request.postDataJSON() });
      const target = flights.find((flight) => flight.id === ticketId)!;
      return route.fulfill({ json: {
        ...target,
        updated_at: `2026-01-01T10:0${updates.length}:00Z`,
        metadata: { ...target.metadata, ...request.postDataJSON().metadata as object },
      } });
    }
    if (request.method() === 'POST') {
      creates.push(request.postDataJSON());
      return route.fulfill({ status: 500, json: { detail: 'Unexpected ticket creation' } });
    }
    return route.fulfill({ json: flights });
  });

  const wallet = await mount(<TripWalletView tripId={ticket.trip_id} />);
  await wallet.locator('input[type=file]').first().setInputFiles(file('second-flight-document.pdf'));
  const review = page.getByRole('dialog');
  for (const flight of flights) {
    await expect(review.getByText(`Update existing ticket: ${flight.title}`)).toBeVisible();
  }
  await review.getByRole('button', { name: 'CONFIRM UPDATES (4)' }).click();
  await expect(review).toHaveCount(0);
  expect(updates.map(({ ticketId, body }) => [ticketId, body.upload_id])).toEqual(
    flights.map((flight) => [flight.id, 'second-document-upload'])
  );
  expect(creates).toEqual([]);
});

test('previews a local-date flight update, creates unmatched and ambiguous drafts, and retries only failed items', async ({ mount, page }) => {
  const updates: Array<Record<string, unknown>> = [];
  const creates: Array<Record<string, unknown>> = [];
  let persisted = { ...ticket, attachments: [] as { id: string; filename: string }[] };
  let failedCheckIn = false;
  await page.route('**/api/trips/scan-update/tickets**', (route) => {
    const request = route.request();
    const path = new URL(request.url()).pathname;
    if (path.endsWith('/scan')) {
      const filename = /filename="([^"]+)"/.exec(request.postData() ?? '')?.[1];
      if (filename === 'alice.pdf') return route.fulfill({ json: { drafts: [draft], upload_id: 'alice-upload' } });
      if (filename === 'check-in.pdf') return route.fulfill({ json: { upload_id: 'check-in-upload', drafts: [{
        ...draft, title: 'Check-in details', seat_or_room: null, barcode_value: null, metadata: { flight_number: 'LH123', gate: 'A15' },
      }] } });
      return route.fulfill({ json: { upload_id: 'other-upload', drafts: [
        { ...draft, title: 'Unknown traveler', holder_name: null },
        { ...draft, title: 'Other flight', metadata: { flight_number: 'LH127' } },
        { ...draft, title: 'Different traveler', holder_name: 'Carol Jones' },
      ] } });
    }
    if (path.endsWith('/scan-update')) {
      expect(path).toContain('/alice/');
      const body = request.postDataJSON();
      updates.push(body);
      const filename = body.upload_id === 'alice-upload' ? 'alice.pdf' : 'check-in.pdf';
      if (filename === 'check-in.pdf' && !failedCheckIn) {
        failedCheckIn = true;
        return route.fulfill({ status: 503, json: { detail: 'Temporary update failure' } });
      }
      persisted = {
        ...persisted, ...body,
        metadata: { ...persisted.metadata, ...body.metadata },
        updated_at: `2026-01-01T10:0${updates.length}:00Z`,
        attachments: [...persisted.attachments, { id: body.upload_id, filename }],
      };
      return route.fulfill({ json: persisted });
    }
    if (request.method() === 'POST') {
      const body = request.postDataJSON();
      creates.push(body);
      if (creates.length === 2) return route.fulfill({ status: 500, json: { detail: 'Try again' } });
      return route.fulfill({ json: { ...body, id: `draft-${creates.length}`, trip_id: ticket.trip_id } });
    }
    return route.fulfill({ json: [ticket, { ...ticket, id: 'bob', title: 'Bob’s booking', holder_name: 'Bob Jones' }] });
  });

  const wallet = await mount(<TripWalletView tripId={ticket.trip_id} />);
  await expect(wallet.getByRole('article', { name: ticket.title })).toBeVisible();
  await wallet.locator('input[type=file]').first().setInputFiles([file('alice.pdf'), file('check-in.pdf'), file('other.pdf')]);
  const review = page.getByRole('dialog');
  await expect(review.getByText('Update existing ticket: Alice’s booking')).toHaveCount(2);
  await expect(review.getByText('— → 9A', { exact: true })).toBeVisible();
  await expect(review.getByText('— → A15', { exact: true })).toHaveCount(2);
  await expect(review.getByText('— → 23:00', { exact: true })).toBeVisible();
  await expect(review.getByText('— → •••••• (aztec)', { exact: true })).toBeVisible();
  await expect(review.getByText('synthetic-test-barcode', { exact: true })).toHaveCount(0);
  await expect(review.getByText('T1 → T2')).toBeVisible();
  await expect(review.getByRole('checkbox', { name: 'TERMINAL' })).not.toBeChecked();
  expect(updates).toHaveLength(0);
  expect(creates).toHaveLength(0);

  await review.getByRole('button', { name: 'CONFIRM ADDITIONS & UPDATES (5)' }).click();
  await expect(review.getByRole('alert')).toHaveText(/Temporary update failure/);
  await expect(review.getByText('Update existing ticket: Alice’s booking')).toHaveCount(1);
  await review.getByRole('button', { name: 'CONFIRM ADDITIONS & UPDATES (4)' }).click();
  await expect(review.getByRole('alert')).toHaveText('Failed to import drafts to wallet');
  await expect(review.getByText('Update existing ticket: Alice’s booking')).toHaveCount(0);
  await review.getByRole('button', { name: 'CONFIRM & ADD (2)' }).click();
  await expect(review).toHaveCount(0);
  expect(updates).toEqual([{
    upload_id: 'alice-upload',
    expected_updated_at: ticket.updated_at,
    seat_or_room: '9A',
    barcode_value: 'synthetic-test-barcode',
    barcode_format: 'aztec',
    metadata: { gate: 'A15', boarding_time: '23:00' },
  }, {
    upload_id: 'check-in-upload',
    expected_updated_at: '2026-01-01T10:01:00Z',
    metadata: { gate: 'A15' },
  }, {
    upload_id: 'check-in-upload',
    expected_updated_at: '2026-01-01T10:01:00Z',
    metadata: { gate: 'A15' },
  }]);
  expect(creates.map(({ title, upload_id }) => [title, upload_id])).toEqual([
    ['Unknown traveler', 'other-upload'],
    ['Other flight', 'other-upload'],
    ['Other flight', 'other-upload'],
    ['Different traveler', 'other-upload'],
  ]);
  await expect(wallet.getByRole('article', { name: ticket.title }).getByRole('button', { name: 'alice.pdf' })).toBeVisible();
  await expect(wallet.getByRole('article', { name: ticket.title }).getByRole('button', { name: 'check-in.pdf' })).toBeVisible();
});

test('manual assignment attaches to a same-type ticket without updating it or creating a ticket', async ({ mount, page }) => {
  const target = {
    ...ticket,
    id: 'manual-target',
    title: 'Manually selected flight',
    metadata: { flight_number: 'LH123', origin_iata: 'LAX', destination_iata: 'FRA', terminal: 'T1' },
    attachments: [],
  };
  const updates: Array<{ path: string; body: Record<string, unknown> }> = [];
  const creates: Array<Record<string, unknown>> = [];
  await page.route('**/api/trips/scan-update/tickets**', (route) => {
    const request = route.request();
    const path = new URL(request.url()).pathname;
    if (path.endsWith('/scan')) {
      return route.fulfill({ json: {
        upload_id: 'outer-upload',
        drafts: [{
          ...draft,
          holder_name: 'Different traveler',
          metadata: { flight_number: 'LH999', origin_iata: 'LAX', destination_iata: 'FRA', gate: 'B20' },
          upload_id: 'manual-draft-upload',
        }],
      } });
    }
    if (path.endsWith('/scan-update')) {
      const body = request.postDataJSON();
      updates.push({ path, body });
      return route.fulfill({ json: {
        ...target,
        updated_at: '2026-01-01T10:01:00Z',
        attachments: [{ id: 'manual-draft-upload', filename: 'manual.pdf' }],
      } });
    }
    if (request.method() === 'POST') {
      creates.push(request.postDataJSON());
      return route.fulfill({ status: 500, json: { detail: 'Unexpected ticket creation' } });
    }
    return route.fulfill({ json: [target] });
  });

  const wallet = await mount(<TripWalletView tripId={ticket.trip_id} />);
  await wallet.locator('input[type=file]').first().setInputFiles(file('manual.pdf'));
  const review = page.getByRole('dialog');
  const assignment = review.getByRole('combobox', { name: 'Save draft #1 as' });
  await expect(assignment).toHaveValue('');
  await assignment.selectOption(target.id);
  await expect(review.getByText('Update existing ticket: Manually selected flight')).toBeVisible();
  await expect(review.getByText('— → B20', { exact: true })).toBeVisible();
  await expect(review.getByRole('checkbox', { name: 'SEAT / ROOM' })).toBeChecked();
  await expect(review.getByRole('checkbox', { name: 'GATE' })).toBeChecked();
  for (const name of ['SEAT / ROOM', 'GATE', 'BARCODE / QR PAYLOAD (ENCRYPTED AT REST)']) {
    await review.getByRole('checkbox', { name }).uncheck();
  }
  await review.getByRole('button', { name: 'CONFIRM ATTACHMENTS (1)' }).click();
  await expect(review).toHaveCount(0);
  expect(updates).toEqual([{
    path: '/api/trips/scan-update/tickets/manual-target/scan-update',
    body: { upload_id: 'manual-draft-upload', expected_updated_at: ticket.updated_at },
  }]);
  expect(creates).toEqual([]);
});

test('manual hotel assignment previews masked Wi-Fi and confirms only missing fields', async ({ mount, page }) => {
  const target: TripTicket = {
    ...hotelTicket,
    id: 'wifi-target',
    trip_id: 'hotel-wifi-assignment',
    title: 'Synthetic existing stay',
    provider: 'Synthetic Hotel',
    reference_code: 'EXISTING-BOOKING',
    metadata: {},
  };
  const scannedDraft = {
    ...hotelDraft,
    provider: 'Different Hotel',
    reference_code: 'SCAN-ONLY-BOOKING',
    price: null,
    currency: null,
    upload_id: 'wifi-upload',
    metadata: { wifi_ssid: 'Synthetic Guest Network', wifi_password: 'TEST_ONLY_WIFI_VALUE' },
  };
  const updates: Array<Record<string, unknown>> = [];
  await page.route('**/api/trips/hotel-wifi-assignment/tickets**', (route) => {
    const request = route.request();
    const path = new URL(request.url()).pathname;
    if (path.endsWith('/scan')) {
      return route.fulfill({ json: { upload_id: 'outer-upload', drafts: [scannedDraft] } });
    }
    if (path.endsWith('/scan-update')) {
      const body = request.postDataJSON();
      updates.push(body);
      return route.fulfill({ json: {
        ...target,
        updated_at: '2026-01-01T10:01:00Z',
        metadata: { ...target.metadata, ...body.metadata as object },
        attachments: [{ id: 'wifi-upload', filename: 'wifi.txt' }],
      } });
    }
    return route.fulfill({ json: [target] });
  });

  const wallet = await mount(<TripWalletView tripId={target.trip_id} />);
  await wallet.locator('input[type=file]').first().setInputFiles(file('wifi.txt'));
  const review = page.getByRole('dialog');
  const assignment = review.getByRole('combobox', { name: 'Save draft #1 as' });
  await assignment.selectOption(target.id);
  await expect(review.getByText(`Update existing ticket: ${target.title}`)).toBeVisible();
  await expect(review.getByText('Synthetic Guest Network')).toBeVisible();
  await expect(review.getByText('— → ••••••••', { exact: true })).toBeVisible();
  await expect(review.getByText('TEST_ONLY_WIFI_VALUE', { exact: true })).toHaveCount(0);
  await review.getByRole('button', { name: 'CONFIRM UPDATES (1)' }).click();
  await expect(review).toHaveCount(0);
  expect(updates).toEqual([{
    upload_id: 'wifi-upload',
    expected_updated_at: target.updated_at,
    metadata: {
      wifi_ssid: 'Synthetic Guest Network',
      wifi_password: 'TEST_ONLY_WIFI_VALUE',
    },
  }]);
});

test('card attachment previews only the matching segment and retains plain attachment fallback', async ({ mount, page }) => {
  const updates: Array<{ path: string; body: Record<string, unknown> }> = [];
  const creates: Array<Record<string, unknown>> = [];
  const plainFiles: string[] = [];
  let current = ticket;
  await page.route('**/api/trips/scan-update/tickets**', (route) => {
    const request = route.request();
    const path = new URL(request.url()).pathname;
    const filename = /filename="([^"]+)"/.exec(request.postData() ?? '')?.[1] ?? '';
    if (path.endsWith('/scan')) {
      if (filename === 'unreadable.pdf') return route.fulfill({ status: 422, json: { detail: 'Unreadable PDF' } });
      if (filename === 'no-new-details.pdf') return route.fulfill({ json: { upload_id: 'card-upload', drafts: [{
        ...draft, seat_or_room: null, barcode_value: null, metadata: { flight_number: 'LH123' },
      }] } });
      return route.fulfill({ json: { upload_id: 'card-upload', drafts: [
        { ...draft, metadata: { flight_number: 'LH124', gate: 'Z99' } },
        { ...draft, upload_id: 'card-draft-upload' },
      ] } });
    }
    if (path.endsWith('/scan-update')) {
      const body = request.postDataJSON();
      updates.push({ path, body });
      current = { ...current, updated_at: '2026-01-01T10:01:00Z' };
      return route.fulfill({ json: { ...current, attachments: [{ id: 'staged', filename: 'segments.pdf' }] } });
    }
    if (path.endsWith('/attachments')) {
      plainFiles.push(filename);
      return route.fulfill({ status: 201, json: { id: filename, filename } });
    }
    if (request.method() === 'POST') {
      creates.push(request.postDataJSON());
      return route.fulfill({ status: 500, json: { detail: 'Unexpected ticket creation' } });
    }
    return route.fulfill({ json: [current] });
  });

  const wallet = await mount(<TripWalletView tripId={ticket.trip_id} />);
  const card = wallet.getByRole('article', { name: ticket.title });
  const attach = card.getByLabel('+ ATTACH DOC');
  await attach.setInputFiles(file('segments.pdf'));
  const review = page.getByRole('dialog');
  await expect(review.getByText('— → A15', { exact: true })).toBeVisible();
  await expect(review.getByText('Z99', { exact: true })).toHaveCount(0);
  await expect(review.getByRole('checkbox', { name: 'SEAT / ROOM' })).toBeChecked();
  expect(updates).toHaveLength(0);
  expect(plainFiles).toEqual([]);
  await review.getByRole('button', { name: 'CANCEL' }).click();
  await expect(review).toHaveCount(0);
  expect(updates).toHaveLength(0);
  await attach.setInputFiles(file('segments.pdf'));
  for (const name of ['SEAT / ROOM', 'GATE', 'BOARDING', 'BARCODE / QR PAYLOAD (ENCRYPTED AT REST)']) {
    await review.getByRole('checkbox', { name }).uncheck();
  }
  await expect(review.getByText('Attach the document without changing any fields.')).toBeVisible();
  await review.getByRole('button', { name: 'CONFIRM ATTACHMENTS (1)' }).click();
  await expect(card.getByRole('button', { name: 'segments.pdf' })).toBeVisible();
  expect(updates).toEqual([{
    path: '/api/trips/scan-update/tickets/alice/scan-update',
    body: { upload_id: 'card-draft-upload', expected_updated_at: ticket.updated_at },
  }]);
  expect(creates).toEqual([]);

  for (const name of ['unreadable.pdf', 'no-new-details.pdf']) {
    await attach.setInputFiles(file(name));
    await expect(card.getByRole('button', { name })).toBeVisible();
    await expect(review).toHaveCount(0);
  }
  expect(plainFiles).toEqual(['unreadable.pdf', 'no-new-details.pdf']);
  expect(updates).toHaveLength(1);
});

test('per-field review preselects missing details, leaves existing changes unchecked, and masks secrets', async ({ mount, page }) => {
  const target: TripTicket = {
    ...ticket,
    source: 'manual',
    user_modified: false,
    visibility: 'trip',
    pinned: false,
    drift: false,
    created_at: ticket.updated_at,
    attachments: [],
    access_code: 'synthetic-old-access-code',
    barcode_value: 'synthetic-old-barcode',
    barcode_format: 'qr',
    metadata: { ...ticket.metadata, terminal: 'T1' },
  };
  const scan = {
    ...draft,
    access_code: 'synthetic-new-access-code',
    barcode_value: 'synthetic-new-barcode',
    barcode_format: 'aztec',
    metadata: { ...draft.metadata, terminal: 'T2' },
  };
  const updates: Array<Record<string, unknown>> = [];
  await page.route('**/api/trips/field-review/tickets**', (route) => {
    const request = route.request();
    const path = new URL(request.url()).pathname;
    if (path.endsWith('/scan')) {
      return route.fulfill({ json: { upload_id: 'field-upload', drafts: [scan] } });
    }
    if (path.endsWith('/scan-update')) {
      const body = request.postDataJSON();
      updates.push(body);
      return route.fulfill({ json: {
        ...target,
        barcode_value: body.barcode_value ?? target.barcode_value,
        barcode_format: body.barcode_format ?? target.barcode_format,
        updated_at: '2026-01-01T10:01:00Z',
      } });
    }
    return route.fulfill({ json: [target] });
  });

  const wallet = await mount(<TripWalletView tripId="field-review" />);
  await wallet.locator('input[type=file]').first().setInputFiles(file('field-review.pdf'));
  const review = page.getByRole('dialog');
  await expect(review.getByRole('checkbox', { name: 'SEAT / ROOM' })).toBeChecked();
  await expect(review.getByRole('checkbox', { name: 'GATE' })).toBeChecked();
  await expect(review.getByRole('checkbox', { name: 'DOOR ACCESS CODE / PIN' })).not.toBeChecked();
  await expect(review.getByRole('checkbox', { name: 'BARCODE / QR PAYLOAD (ENCRYPTED AT REST)' })).not.toBeChecked();
  await expect(review.getByRole('checkbox', { name: 'TERMINAL' })).not.toBeChecked();
  await expect(review.getByText('•••••• (qr) → •••••• (aztec)')).toBeVisible();
  await expect(review.getByText('synthetic-new-barcode')).toHaveCount(0);
  await expect(review.getByText('synthetic-new-access-code')).toHaveCount(0);

  await review.getByRole('checkbox', { name: 'SEAT / ROOM' }).uncheck();
  await review.getByRole('checkbox', { name: 'GATE' }).uncheck();
  await review.getByRole('checkbox', { name: 'BOARDING' }).uncheck();
  await review.getByRole('checkbox', { name: 'BARCODE / QR PAYLOAD (ENCRYPTED AT REST)' }).check();
  await review.getByRole('button', { name: 'CONFIRM UPDATES (1)' }).click();
  await expect(review).toHaveCount(0);
  expect(updates).toEqual([{
    upload_id: 'field-upload',
    expected_updated_at: target.updated_at,
    barcode_value: 'synthetic-new-barcode',
    barcode_format: 'aztec',
  }]);
});

test('hotel scan previews amount and currency, supports attachment-only, and fills a missing price', async ({ mount, page }) => {
  const updates: Array<Record<string, unknown>> = [];
  let current: TripTicket = { ...hotelTicket };
  await page.route('**/api/trips/hotel-price/tickets**', (route) => {
    const request = route.request();
    const path = new URL(request.url()).pathname;
    if (path.endsWith('/scan')) {
      const filename = /filename="([^"]+)"/.exec(request.postData() ?? '')?.[1] ?? '';
      return route.fulfill({ json: {
        upload_id: filename === 'attach-only.pdf' ? 'hotel-attach-upload' : 'hotel-price-upload',
        drafts: [hotelDraft],
      } });
    }
    if (path.endsWith('/scan-update')) {
      const body = request.postDataJSON();
      updates.push(body);
      current = {
        ...current,
        ...(body.price === undefined ? {} : { price: Number(body.price), currency: String(body.currency) }),
        updated_at: `2026-01-01T10:0${updates.length}:00Z`,
      };
      return route.fulfill({ json: current });
    }
    if (request.method() === 'POST') {
      return route.fulfill({ status: 500, json: { detail: 'Unexpected ticket creation' } });
    }
    return route.fulfill({ json: [current] });
  });

  const wallet = await mount(<TripWalletView tripId="hotel-price" />);
  await wallet.locator('input[type=file]').first().setInputFiles(file('attach-only.pdf'));
  const review = page.getByRole('dialog');
  await expect(review.getByText('Update existing ticket: Hotel booking')).toBeVisible();
  await expect(review.getByText('— → 125.50 USD', { exact: true })).toBeVisible();
  await review.getByRole('checkbox', { name: 'PRICE (PAID)' }).uncheck();
  await review.getByRole('button', { name: 'CONFIRM ATTACHMENTS (1)' }).click();
  await expect(review).toHaveCount(0);
  expect(updates[0]).toEqual({
    upload_id: 'hotel-attach-upload',
    expected_updated_at: hotelTicket.updated_at,
  });
  expect(current.price).toBeNull();

  await wallet.locator('input[type=file]').first().setInputFiles(file('hotel-price.pdf'));
  const priceReview = page.getByRole('dialog');
  await expect(priceReview.getByText('— → 125.50 USD', { exact: true })).toBeVisible();
  await priceReview.getByRole('button', { name: 'CONFIRM UPDATES (1)' }).click();
  await expect(priceReview).toHaveCount(0);
  expect(updates[1]).toEqual({
    upload_id: 'hotel-price-upload',
    expected_updated_at: '2026-01-01T10:01:00Z',
    price: 125.5,
    currency: 'USD',
  });
  expect(current.price).toBe(125.5);
  expect(current.currency).toBe('USD');
});
