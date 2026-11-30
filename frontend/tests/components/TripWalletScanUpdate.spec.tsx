import { expect, test } from '@playwright/experimental-ct-react';
import { TripWalletView } from '../../src/components/trip-workspace/wallet/TripWalletView';
import type { TripTicket } from '../../src/hooks/useTripTickets';
import { matchScanTicket, planScanUpdates } from '../../src/lib/wallet/scanTicketUpdate';

const ticket = {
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
  status: 'confirmed' as const,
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
  barcode_value: 'example-code',
  barcode_format: 'aztec',
  price: 30,
  metadata: { flight_number: 'lh123', gate: 'A15', terminal: 'T2', boarding_time: '23:00' },
  field_confidence: {},
  warnings: [],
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

test.beforeEach(async ({ page }) => {
  await page.addInitScript(() => {
    window.__PALADIO_RUNTIME_CONFIG__ = { apiUrl: window.location.origin };
  });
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
  await expect(review.getByText('9A', { exact: true })).toBeVisible();
  await expect(review.getByText('A15', { exact: true })).toHaveCount(2);
  await expect(review.getByText('23:00', { exact: true })).toBeVisible();
  await expect(review.getByText('example-code', { exact: true })).toBeVisible();
  await expect(review.getByText('T2', { exact: true })).toHaveCount(0);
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
    barcode_value: 'example-code',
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
  await expect(review.getByText('B20', { exact: true })).toBeVisible();
  const applyFields = review.getByRole('checkbox', { name: 'Apply extracted fields to this ticket (draft #1)' });
  await expect(applyFields).toBeChecked();
  await applyFields.uncheck();
  await review.getByRole('button', { name: 'CONFIRM ATTACHMENTS (1)' }).click();
  await expect(review).toHaveCount(0);
  expect(updates).toEqual([{
    path: '/api/trips/scan-update/tickets/manual-target/scan-update',
    body: { upload_id: 'manual-draft-upload', expected_updated_at: ticket.updated_at },
  }]);
  expect(creates).toEqual([]);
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
  await expect(review.getByText('A15', { exact: true })).toBeVisible();
  await expect(review.getByText('Z99', { exact: true })).toHaveCount(0);
  const applyFields = review.getByRole('checkbox', { name: 'Apply extracted fields to this ticket (draft #1)' });
  await expect(applyFields).toBeChecked();
  expect(updates).toHaveLength(0);
  expect(plainFiles).toEqual([]);
  await review.getByRole('button', { name: 'CANCEL' }).click();
  await expect(review).toHaveCount(0);
  expect(updates).toHaveLength(0);
  await attach.setInputFiles(file('segments.pdf'));
  await review.getByRole('checkbox', { name: 'Apply extracted fields to this ticket (draft #1)' }).uncheck();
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
