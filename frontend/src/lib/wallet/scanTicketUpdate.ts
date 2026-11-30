import type { TravelDocumentDraft, TripTicket } from '@/hooks/useTripTickets';
import { ticketDateTimeToInput } from './ticketDateTime';

const ticketFieldLabels = {
  seat_or_room: 'wallet.field_seat_room',
  access_code: 'wallet.field_door_access_code',
  barcode_value: 'wallet.field_decoded_barcode',
  barcode_format: 'wallet.scan_barcode_format',
} as const;

const flightFields = {
  gate: 'wallet.gate',
  terminal: 'wallet.terminal_label',
  boarding_time: 'wallet.boarding',
} as const;

const transitFields = {
  coach: 'wallet.scan_coach',
  platform: 'wallet.platform_label',
} as const;

export type ScanTicketFields = Partial<Pick<TripTicket, keyof typeof ticketFieldLabels>> & {
  metadata?: Partial<Record<keyof typeof flightFields | keyof typeof transitFields, string>>;
};

export interface ScanTicketUpdate {
  ticket: TripTicket;
  fields: ScanTicketFields;
  preview: { label: string; value: string }[];
}

function normalized(value: unknown) {
  return typeof value === 'string' ? value.trim().replace(/\s+/g, ' ').toUpperCase() : '';
}

const flightHonorifics = new Set(['MR', 'MRS', 'MS', 'MISS', 'MSTR', 'DR', 'PROF']);

function flightHolderKey(value: unknown) {
  const tokens = (typeof value === 'string' ? value : '')
    .toUpperCase()
    .trim()
    .replace(/[\s,./-]+/g, ' ')
    .split(' ')
    .filter(Boolean);
  while (tokens.length && flightHonorifics.has(tokens[0])) tokens.shift();
  while (tokens.length && flightHonorifics.has(tokens[tokens.length - 1])) tokens.pop();
  return tokens.sort().join(' ');
}

function sameFlightHolder(a: unknown, b: unknown) {
  const holder = flightHolderKey(a);
  return Boolean(holder && holder === flightHolderKey(b));
}

function same(a: unknown, b: unknown) {
  return Boolean(normalized(a) && normalized(a) === normalized(b));
}

function conflict(a: unknown, b: unknown) {
  return Boolean(normalized(a) && normalized(b) && !same(a, b));
}

function flightNumber(value: unknown) {
  const match = /^([A-Z]{2,3}|[A-Z][0-9]|[0-9][A-Z])0*(\d{1,4}[A-Z]?)$/.exec(
    normalized(value).replace(/[\s-]/g, ''),
  );
  return match ? match[1] + match[2] : '';
}

function departureWallTime(value?: string | null, zone?: string | null) {
  // Without a named zone, the date carried by the source offset is the best evidence.
  return zone ? ticketDateTimeToInput(value, zone) : value?.replace(' ', 'T').slice(0, 16) ?? '';
}

function matches(ticket: TripTicket, draft: TravelDocumentDraft) {
  const a = ticket.metadata;
  const b = draft.metadata;
  const flight = ticket.ticket_type === 'flight';
  const holderConflict = flight
    ? Boolean(normalized(ticket.holder_name) && normalized(draft.holder_name)
      && !sameFlightHolder(ticket.holder_name, draft.holder_name))
    : conflict(ticket.holder_name, draft.holder_name);
  const sameHolder = flight
    ? sameFlightHolder(ticket.holder_name, draft.holder_name)
    : same(ticket.holder_name, draft.holder_name);
  if (ticket.ticket_type !== draft.ticket_type || ticket.status === 'cancelled'
    || holderConflict
    || conflict(ticket.reference_code ?? ticket.booking_reference, draft.reference_code)
    || ((ticket.holder_user_id || Number(a.passenger_count) > 1 || Number(b.passenger_count) > 1)
      && !sameHolder)) {
    return false;
  }

  const ticketZone = ticket.start_tz || ticket.departure_tz;
  const ticketTime = departureWallTime(ticket.start_time, ticketZone || draft.start_tz);
  const draftTime = departureWallTime(draft.start_time, draft.start_tz || ticketZone);
  const date = ticketTime.slice(0, 10);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || date !== draftTime.slice(0, 10)) return false;

  if (ticket.ticket_type === 'flight') {
    const number = flightNumber(a.flight_number);
    return Boolean(number && number === flightNumber(b.flight_number)
      && !conflict(a.origin_iata, b.origin_iata) && !conflict(a.destination_iata, b.destination_iata));
  }

  const sameBooking = same(ticket.reference_code ?? ticket.booking_reference, draft.reference_code)
    && same(ticket.provider, draft.provider);
  if (ticket.ticket_type === 'transit') {
    // A line can run many times a day; require the same departure time as well.
    return ticketTime.length === 16 && ticketTime === draftTime
      && !conflict(a.operator || ticket.provider, b.operator || draft.provider)
      && !conflict(a.origin_station, b.origin_station)
      && !conflict(a.destination_station, b.destination_station)
      && !conflict(a.train_or_line_number, b.train_or_line_number)
      && (same(a.train_or_line_number, b.train_or_line_number)
        || (sameBooking && same(a.origin_station, b.origin_station) && same(a.destination_station, b.destination_station)));
  }

  return sameBooking && !conflict(ticket.location_or_venue, draft.location_or_venue);
}

export function matchScanTicket(draft: TravelDocumentDraft, tickets: TripTicket[]) {
  if (draft.scan_update_eligible === false) return undefined;
  const candidates = tickets.filter((ticket) => matches(ticket, draft));
  return candidates.length === 1 ? candidates[0] : undefined;
}

export function planScanUpdates(drafts: TravelDocumentDraft[], tickets: TripTicket[], uploadId?: string | null) {
  const updates = drafts.map((draft) => {
    const ticket = (draft.upload_id ?? uploadId) && matchScanTicket(draft, tickets);
    return ticket ? proposeScanUpdate(ticket, draft) : undefined;
  });
  const byTicket = new Map<string, { holder: string; proposed: Map<string, string>; ambiguous: boolean }>();
  updates.forEach((update, index) => {
    if (!update) return;
    const holder = update.ticket.ticket_type === 'flight'
      ? flightHolderKey(drafts[index].holder_name)
      : normalized(drafts[index].holder_name);
    const group = byTicket.get(update.ticket.id);
    if (!group) {
      byTicket.set(update.ticket.id, {
        holder,
        proposed: new Map(update.preview.map(({ label, value }) => [label, value])),
        ambiguous: false,
      });
      return;
    }

    // Multiple documents can enrich a ticket when they name one traveler and agree on overlapping fields.
    if (!holder || holder !== group.holder) group.ambiguous = true;
    for (const { label, value } of update.preview) {
      if (group.proposed.has(label) && group.proposed.get(label) !== value) group.ambiguous = true;
      group.proposed.set(label, value);
    }
  });
  return updates.map((update) => update && !byTicket.get(update.ticket.id)?.ambiguous ? update : undefined);
}

export function proposeScanUpdate(ticket: TripTicket, draft: TravelDocumentDraft): ScanTicketUpdate {
  const fields: ScanTicketFields = {};
  const preview: ScanTicketUpdate['preview'] = [];
  for (const key of ['seat_or_room', 'access_code'] as const) {
    const value = draft[key];
    if (!ticket[key] && value?.trim() && (key !== 'seat_or_room' || value.length <= 64)) {
      fields[key] = value;
      preview.push({ label: ticketFieldLabels[key], value });
    }
  }
  const format = draft.barcode_format;
  const barcode = draft.barcode_value;
  const knownFormat = format === 'qr' || format === 'aztec' || format === 'pdf417'
    || format === 'code128' || format === 'datamatrix';
  if (barcode?.trim() && (!ticket.barcode_value || ticket.barcode_value === barcode)
    && (!ticket.barcode_format || (knownFormat && ticket.barcode_format === format))) {
    if (!ticket.barcode_value) {
      fields.barcode_value = barcode;
      preview.push({ label: ticketFieldLabels.barcode_value, value: barcode });
      if (ticket.barcode_format) fields.barcode_format = ticket.barcode_format;
    }
    if (!ticket.barcode_format && knownFormat) {
      // Include the barcode as a guard when adding a format to an existing code.
      fields.barcode_value = barcode;
      fields.barcode_format = format;
      preview.push({ label: ticketFieldLabels.barcode_format, value: format });
    }
  }

  const labels: Record<string, string> = ticket.ticket_type === 'flight'
    ? flightFields
    : ticket.ticket_type === 'transit' ? transitFields : {};
  for (const [key, label] of Object.entries(labels)) {
    const value = draft.metadata[key];
    if (!ticket.metadata[key] && typeof value === 'string' && value.trim()) {
      (fields.metadata ??= {})[key as keyof NonNullable<ScanTicketFields['metadata']>] = value;
      preview.push({ label, value });
    }
  }
  return { ticket, fields, preview };
}
