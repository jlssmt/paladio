import type { TravelDocumentDraft, TripTicket } from '@/hooks/useTripTickets';
import { ticketDateTimeForSave, ticketDateTimeToInput } from './ticketDateTime';

const ticketFieldLabels = {
  seat_or_room: 'wallet.field_seat_room',
  access_code: 'wallet.field_door_access_code',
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

const hotelFields = {
  wifi_ssid: 'wallet.field_wifi_ssid',
  wifi_password: 'wallet.field_wifi_password',
} as const;

type ScanMetadataKey = keyof typeof flightFields | keyof typeof transitFields | keyof typeof hotelFields;

const maskedValue = '••••••';
const maskedWifi = '••••••••';
const explicitOffset = /(?:Z|[+-]\d{2}:?\d{2})$/i;

function explicitInstant(value: string) {
  const raw = value.trim();
  if (!explicitOffset.test(raw)) return undefined;
  const instant = Date.parse(raw.replace(' ', 'T'));
  return Number.isFinite(instant) ? instant : undefined;
}

function ticketInstant(value: string | null | undefined, zone: string) {
  if (!value) return undefined;
  const aware = explicitInstant(value);
  if (aware !== undefined) return aware;
  try {
    const wall = ticketDateTimeToInput(value, zone);
    if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/.test(wall)) return undefined;
    const saved = ticketDateTimeForSave(wall, zone);
    return saved ? Date.parse(saved) : undefined;
  } catch {
    return undefined;
  }
}

function wallOffsetLabel(wall: string, zone: string, source?: string | null) {
  const instant = explicitInstant(source ?? '');
  if (instant === undefined) return '';
  if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/.test(wall)) return '';
  if (zone) {
    try {
      new Intl.DateTimeFormat('en-GB', { timeZone: zone });
    } catch {
      return '';
    }
  }
  const wallMinutes = Date.parse(`${wall}Z`);
  if (!Number.isFinite(wallMinutes)) return '';
  const offsetMinutes = (
    wallMinutes - Math.floor(instant / 60_000) * 60_000
  ) / 60_000;
  if (!Number.isInteger(offsetMinutes) || Math.abs(offsetMinutes) > 14 * 60) return '';
  if (offsetMinutes === 0) return ' (UTC)';
  const sign = offsetMinutes > 0 ? '+' : '-';
  const absolute = Math.abs(offsetMinutes);
  const hours = Math.floor(absolute / 60);
  const minutes = absolute % 60;
  return ` (UTC${sign}${String(hours).padStart(2, '0')}:${String(minutes).padStart(2, '0')})`;
}

function timeDisplay(wall: string, zone: string, source?: string | null) {
  return `${[wall.replace('T', ' '), zone].filter(Boolean).join(' · ')}${wallOffsetLabel(wall, zone, source)}`;
}

function currencyCode(value: unknown) {
  const currency = typeof value === 'string' ? value.trim().toUpperCase() : '';
  return /^[A-Z]{3}$/.test(currency) ? currency : undefined;
}

function validPricePair(price: unknown, currency: unknown): price is number {
  return typeof price === 'number' && Number.isFinite(price) && price >= 0
    && price <= 9_999_999_999.99 && Number(price.toFixed(2)) === price
    && Boolean(currencyCode(currency));
}

function validBarcodeFormat(value: unknown): value is NonNullable<TripTicket['barcode_format']> {
  return value === 'qr' || value === 'aztec' || value === 'pdf417'
    || value === 'code128' || value === 'datamatrix';
}

export type ScanTicketFields = Partial<Pick<TripTicket,
  | 'seat_or_room' | 'access_code' | 'barcode_value' | 'barcode_format'
  | 'start_time' | 'end_time' | 'start_tz' | 'end_tz' | 'price' | 'currency'
>> & {
  metadata?: Partial<Record<ScanMetadataKey, string>>;
};

export interface ScanFieldChange {
  key: string;
  label: string;
  oldValue: string;
  newValue: string;
  comparisonValue: string;
  fields: ScanTicketFields;
  overwrite: boolean;
}

export interface ScanTicketUpdate {
  ticket: TripTicket;
  changes: ScanFieldChange[];
}

export interface SelectedScanTicketUpdate {
  ticket: TripTicket;
  fields: ScanTicketFields;
}

function meaningful(value: unknown): value is string | number {
  return typeof value === 'string' ? Boolean(value.trim())
    : typeof value === 'number' && Number.isFinite(value);
}

function display(value: unknown) {
  return meaningful(value) ? String(value).trim() : '—';
}

function normalized(value: unknown) {
  return typeof value === 'string' ? value.trim().replace(/\s+/g, ' ').toUpperCase() : '';
}

function same(a: unknown, b: unknown) {
  return Boolean(normalized(a) && normalized(a) === normalized(b));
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

export interface ScanDraftGroup {
  draft: TravelDocumentDraft;
  sourceDraftIndexes: number[];
}

function batchFlightKey(draft: TravelDocumentDraft) {
  const metadata = draft.metadata;
  const holder = flightHolderKey(draft.holder_name);
  const number = flightNumber(metadata.flight_number);
  const departureDay = departureWallTime(draft.start_time, draft.start_tz).slice(0, 10);
  const origin = normalized(metadata.origin_iata);
  const destination = normalized(metadata.destination_iata);
  const passengerCount = metadata.passenger_count == null ? null : Number(metadata.passenger_count);
  if (draft.ticket_type !== 'flight' || draft.scan_update_eligible === false
    || !draft.upload_id || !holder || !number || !/^\d{4}-\d{2}-\d{2}$/.test(departureDay)
    || !origin || !destination || (passengerCount !== null && passengerCount !== 1)) {
    return undefined;
  }
  return [number, departureDay, origin, destination, holder].join('|');
}

function validDate(value: string) {
  const [year, month, day] = value.split('-').map(Number);
  const date = new Date(0);
  date.setUTCHours(0, 0, 0, 0);
  date.setUTCFullYear(year, month - 1, day);
  return date.getUTCFullYear() === year
    && date.getUTCMonth() === month - 1
    && date.getUTCDate() === day;
}

function timestampKey(value: unknown, zone?: string | null) {
  if (typeof value !== 'string') return undefined;
  const raw = value.trim();
  if (/^\d{4}-\d{2}-\d{2}$/.test(raw)) {
    return validDate(raw) ? `date:${raw}` : undefined;
  }
  const parts = /^(\d{4}-\d{2}-\d{2})[T ](\d{2}):(\d{2})(?::(\d{2})(?:\.\d+)?)?(Z|[+-]\d{2}:?\d{2})?$/i.exec(raw);
  if (!parts || !validDate(parts[1]) || Number(parts[2]) > 23
    || Number(parts[3]) > 59 || Number(parts[4] ?? 0) > 59) return undefined;
  if (parts[5]) {
    const instant = Date.parse(raw.replace(' ', 'T'));
    return Number.isFinite(instant) ? `instant:${Math.floor(instant / 60_000)}` : undefined;
  }
  const wallTime = `${parts[1]}T${parts[2]}:${parts[3]}`;
  // An offsetless value without a named zone stays a wall time, never browser-local time.
  if (!zone?.trim()) return `wall:${wallTime}`;
  try {
    const instant = ticketDateTimeForSave(wallTime, zone.trim());
    return instant ? `instant:${Math.floor(Date.parse(instant) / 60_000)}` : undefined;
  } catch {
    return undefined;
  }
}

function timestampsCompatible(drafts: TravelDocumentDraft[], key: 'start_time' | 'end_time') {
  const zoneKey = key === 'start_time' ? 'start_tz' : 'end_tz';
  const keys = drafts
    .map((draft) => timestampKey(draft[key], draft[zoneKey]))
    .filter((value): value is string => Boolean(value));
  return new Set(keys).size <= 1;
}

function mergeFlightDrafts(drafts: TravelDocumentDraft[]): TravelDocumentDraft {
  const first = drafts[0];
  const merged: TravelDocumentDraft = {
    ...first,
    upload_ids: drafts.map(({ upload_id }) => upload_id!).filter(Boolean),
    source_filenames: drafts.map(({ source_filename }) => source_filename).filter(
      (filename): filename is string => Boolean(filename),
    ),
    metadata: {},
    warnings: [...new Set(drafts.flatMap(({ warnings }) => warnings))],
  };
  let hasConflicts = false;
  const mergeValue = (key: keyof TravelDocumentDraft, normalize = normalized) => {
    const values = drafts.map((draft) => draft[key]).filter(
      (value) => value != null && value !== '',
    );
    if (values.length === 0) return undefined;
    const distinct = new Set(values.map(normalize));
    if (distinct.size > 1) {
      hasConflicts = true;
      return undefined;
    }
    return values[0] as TravelDocumentDraft[typeof key];
  };

  for (const key of [
    'provider', 'reference_code', 'holder_name', 'start_tz', 'end_tz',
    'seat_or_room', 'location_or_venue', 'access_code', 'notes',
  ] as const) {
    merged[key] = mergeValue(key, key === 'holder_name' ? flightHolderKey : normalized) as never;
  }
  for (const key of ['start_time', 'end_time'] as const) {
    const values = drafts.flatMap((draft) => {
      const value = draft[key];
      const canonical = timestampKey(
        value,
        key === 'start_time' ? draft.start_tz : draft.end_tz,
      );
      return canonical && typeof value === 'string' ? [{ value, canonical }] : [];
    });
    if (new Set(values.map(({ canonical }) => canonical)).size > 1) {
      hasConflicts = true;
    } else {
      merged[key] = values[0]?.value;
    }
  }
  merged.title = first.title || drafts.find(({ title }) => title)?.title || '';

  const metadataKeys = new Set(drafts.flatMap(({ metadata }) => Object.keys(metadata)));
  for (const key of metadataKeys) {
    const normalize = key === 'flight_number'
      ? (value: unknown) => flightNumber(value) || normalized(value)
      : (value: unknown) => typeof value === 'string' ? normalized(value) : JSON.stringify(value);
    const values = drafts.map(({ metadata }) => metadata[key]).filter(
      (value) => value != null && value !== '',
    );
    if (new Set(values.map(normalize)).size > 1) {
      hasConflicts = true;
      continue;
    }
    if (values.length) merged.metadata[key] = values[0];
  }

  const barcodeValues = drafts.map(({ barcode_value }) => barcode_value).filter(Boolean);
  const barcodeFormats = drafts.map(({ barcode_format }) => barcode_format).filter(Boolean);
  if (new Set(barcodeValues).size > 1) {
    merged.barcode_value = null;
    merged.barcode_format = null;
    hasConflicts = true;
  } else {
    merged.barcode_value = barcodeValues[0] ?? null;
    merged.barcode_format = new Set(barcodeFormats).size > 1 ? null : barcodeFormats[0] ?? null;
    if (new Set(barcodeFormats).size > 1) hasConflicts = true;
  }

  const priced = drafts.filter(({ price }) => price != null);
  const pricePairs = new Set(priced.map(({ price, currency }) =>
    `${price}:${currencyCode(currency) ?? ''}`,
  ));
  if (priced.some(({ price, currency }) => !validPricePair(price, currency))) {
    merged.price = null;
    merged.currency = null;
    hasConflicts = true;
  } else if (pricePairs.size === 1 && priced.length) {
    merged.price = priced[0].price;
    merged.currency = currencyCode(priced[0].currency);
  } else if (pricePairs.size > 1) {
    merged.price = null;
    merged.currency = null;
    hasConflicts = true;
  } else {
    merged.price = null;
    const currencies = new Set(drafts.map(({ currency }) => normalized(currency)).filter(Boolean));
    merged.currency = currencies.size === 1 ? drafts.find(({ currency }) => currency)?.currency : null;
  }
  if (hasConflicts) merged.warnings.push('wallet.scan_conflicting_fields_omitted');
  return merged;
}

export function groupScanDrafts(
  drafts: TravelDocumentDraft[],
  tickets: TripTicket[],
  suggestedDraftIndexes: ReadonlySet<number> = new Set(),
): ScanDraftGroup[] {
  const byLeg = new Map<string, number[]>();
  drafts.forEach((draft, index) => {
    if (suggestedDraftIndexes.has(index) || tickets.some((ticket) => matches(ticket, draft))) return;
    const key = batchFlightKey(draft);
    if (key) byLeg.set(key, [...(byLeg.get(key) ?? []), index]);
  });

  const grouped = new Map<number, ScanDraftGroup>();
  const consumed = new Set<number>();
  for (const indexes of byLeg.values()) {
    const uploadIds = indexes.map((index) => drafts[index].upload_id);
    if (indexes.length < 2 || new Set(uploadIds).size !== indexes.length || indexes.length > 10) continue;
    const members = indexes.map((index) => drafts[index]);
    if (!timestampsCompatible(members, 'start_time')) continue;
    const references = new Set(members.map(({ reference_code }) => normalized(reference_code)).filter(Boolean));
    if (references.size > 1) continue;
    grouped.set(indexes[0], {
      draft: mergeFlightDrafts(members),
      sourceDraftIndexes: indexes,
    });
    indexes.slice(1).forEach((index) => consumed.add(index));
  }

  return drafts.flatMap((draft, index) => consumed.has(index)
    ? []
    : [grouped.get(index) ?? { draft, sourceDraftIndexes: [index] }]);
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
        proposed: new Map(update.changes.map(({ key, comparisonValue }) => [key, comparisonValue])),
        ambiguous: false,
      });
      return;
    }

    // Multiple documents can enrich a ticket when they name one traveler and agree on overlapping fields.
    if (!holder || holder !== group.holder) group.ambiguous = true;
    for (const { key, comparisonValue } of update.changes) {
      if (group.proposed.has(key) && group.proposed.get(key) !== comparisonValue) group.ambiguous = true;
      group.proposed.set(key, comparisonValue);
    }
  });
  return updates.map((update) => update && !byTicket.get(update.ticket.id)?.ambiguous ? update : undefined);
}

function scannerDateOnly(draft: TravelDocumentDraft, key: 'start_time' | 'end_time') {
  const metadata = draft.metadata;
  if (draft.ticket_type === 'flight' && key === 'start_time') {
    // The flight scanner always emits this key; a missing hour means the clock
    // part of start_time is its synthetic placeholder.
    return Object.prototype.hasOwnProperty.call(metadata, 'flight_departure_hour')
      && !meaningful(metadata.flight_departure_hour);
  }
  const dateKey = key === 'start_time' ? 'check_in_date' : 'check_out_date';
  const hourKey = key === 'start_time' ? 'check_in_hour' : 'check_out_hour';
  return meaningful(metadata[dateKey]) && !meaningful(metadata[hourKey]);
}

function timeChange(
  ticket: TripTicket,
  draft: TravelDocumentDraft,
  key: 'start_time' | 'end_time',
): ScanFieldChange | undefined {
  const zoneKey = key === 'start_time' ? 'start_tz' : 'end_tz';
  const draftTime = draft[key]?.trim();
  if (!draftTime || draft.field_confidence?.[key] === 0 || scannerDateOnly(draft, key)) {
    return undefined;
  }

  const currentZone = ticket[zoneKey]?.trim() || '';
  const draftZone = draft[zoneKey]?.trim() || '';
  const nextZone = draftZone || currentZone;
  const draftInstant = explicitInstant(draftTime);
  if (explicitOffset.test(draftTime) && draftInstant === undefined) return undefined;

  let nextWallTime: string;
  try {
    nextWallTime = ticketDateTimeToInput(draftTime, nextZone);
  } catch {
    return undefined;
  }
  if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/.test(nextWallTime)) return undefined;

  let currentWallTime = '';
  if (ticket[key]) {
    try {
      currentWallTime = ticketDateTimeToInput(ticket[key], currentZone);
    } catch {
      return undefined;
    }
  }
  const zoneChanged = Boolean(draftZone && draftZone !== currentZone);
  if (draftInstant !== undefined) {
    if (ticketInstant(ticket[key], currentZone) === draftInstant && !zoneChanged) {
      return undefined;
    }
  } else if (currentWallTime === nextWallTime && !zoneChanged) {
    return undefined;
  }

  let nextTime: string;
  if (draftInstant !== undefined) {
    // Preserve the scanned instant instead of resolving its wall time in the
    // target zone, which would pick the first occurrence of a repeated hour.
    nextTime = new Date(draftInstant).toISOString();
  } else {
    try {
      const saved = ticketDateTimeForSave(nextWallTime, nextZone, ticket[key], currentZone);
      if (saved == null) return undefined;
      nextTime = saved;
    } catch {
      return undefined;
    }
  }

  const fields: ScanTicketFields = { [key]: nextTime };
  if (zoneChanged) fields[zoneKey] = draftZone;
  const oldValue = ticket[key]
    ? timeDisplay(currentWallTime, currentZone, ticket[key])
    : '—';
  const newValue = timeDisplay(
    nextWallTime,
    nextZone,
    draftInstant !== undefined ? draftTime : null,
  );
  return {
    key,
    label: key === 'start_time'
      ? 'wallet.field_start_departure_checkin'
      : 'wallet.field_end_arrival_checkout',
    oldValue,
    newValue,
    comparisonValue: JSON.stringify(fields),
    fields,
    overwrite: Boolean(ticket[key] || (currentZone && draftZone && currentZone !== draftZone)),
  };
}

export function selectScanTicketFields(
  update: ScanTicketUpdate,
  selectedKeys: readonly string[],
): SelectedScanTicketUpdate {
  const fields: ScanTicketFields = {};
  for (const change of update.changes) {
    if (!selectedKeys.includes(change.key)) continue;
    const { metadata, ...topLevel } = change.fields;
    Object.assign(fields, topLevel);
    if (metadata) fields.metadata = { ...fields.metadata, ...metadata };
  }
  return { ticket: update.ticket, fields };
}

export function proposeScanUpdate(ticket: TripTicket, draft: TravelDocumentDraft): ScanTicketUpdate {
  const changes: ScanFieldChange[] = [];

  const simpleFields = [
    ['seat_or_room', ticketFieldLabels.seat_or_room],
    ['access_code', ticketFieldLabels.access_code],
  ] as const;
  for (const [key, label] of simpleFields) {
    const next = draft[key]?.trim();
    if (!next || (key === 'seat_or_room' && next.length > 64)) continue;
    const current = ticket[key]?.trim();
    if (current === next) continue;
    const sensitive = key === 'access_code';
    changes.push({
      key,
      label,
      oldValue: current ? (sensitive ? maskedValue : display(current)) : '—',
      newValue: sensitive ? maskedValue : display(next),
      comparisonValue: JSON.stringify({ [key]: next }),
      fields: { [key]: next },
      overwrite: Boolean(current),
    });
  }

  const barcode = draft.barcode_value?.trim() || '';
  const format = validBarcodeFormat(draft.barcode_format) ? draft.barcode_format : undefined;
  const currentBarcode = ticket.barcode_value?.trim() || '';
  const currentFormat = ticket.barcode_format ?? undefined;
  const nextBarcode = barcode || currentBarcode;
  const nextFormat = format || currentFormat;
  const barcodeChanged = Boolean(barcode && barcode !== currentBarcode);
  const formatChanged = Boolean(format && format !== currentFormat);
  if (nextBarcode && (barcodeChanged || formatChanged)) {
    const fields: ScanTicketFields = { barcode_value: nextBarcode };
    if (nextFormat) fields.barcode_format = nextFormat;
    changes.push({
      key: 'barcode',
      label: 'wallet.field_barcode_payload',
      oldValue: currentBarcode
        ? `${maskedValue}${currentFormat ? ` (${currentFormat})` : ''}`
        : '—',
      newValue: `${maskedValue}${nextFormat ? ` (${nextFormat})` : ''}`,
      comparisonValue: JSON.stringify(fields),
      fields,
      overwrite: Boolean(
        (currentBarcode && barcodeChanged) || (currentFormat && formatChanged),
      ),
    });
  }

  const labels: Record<string, string> = ticket.ticket_type === 'flight'
    ? flightFields
    : ticket.ticket_type === 'transit' ? transitFields
      : ticket.ticket_type === 'hotel' ? hotelFields : {};
  for (const [key, label] of Object.entries(labels)) {
    const value = draft.metadata[key];
    if (typeof value !== 'string' || !value.trim()) continue;
    const next = value.trim();
    const current = ticket.metadata[key];
    const sensitive = key === 'wifi_password';
    // Prod Wi-Fi review is additive only; existing credentials stay manual edits.
    if ((key === 'wifi_ssid' || key === 'wifi_password') && meaningful(current)) continue;
    const sameValue = (key === 'wifi_ssid' || key === 'wifi_password')
      ? typeof current === 'string' && current.trim() === next
      : same(current, next);
    if (sameValue) continue;
    changes.push({
      key: `metadata.${key}`,
      label,
      oldValue: meaningful(current) ? (sensitive ? maskedWifi : display(current)) : '—',
      newValue: sensitive ? maskedWifi : next,
      comparisonValue: JSON.stringify({ metadata: { [key]: next } }),
      fields: { metadata: { [key as ScanMetadataKey]: next } },
      overwrite: meaningful(current),
    });
  }

  const currency = currencyCode(draft.currency);
  // A linked expense owns the counted amount; never offer a second price edit from a scan.
  if (!ticket.expense_id && validPricePair(draft.price, currency)) {
    const samePrice = ticket.price != null && ticket.price === draft.price
      && currencyCode(ticket.currency) === currency;
    if (!samePrice) {
      const fields: ScanTicketFields = { price: draft.price, currency };
      const oldCurrency = currencyCode(ticket.currency);
      changes.push({
        key: 'price',
        label: 'wallet.field_price_paid',
        oldValue: ticket.price == null
          ? '—'
          : `${ticket.price.toFixed(2)}${oldCurrency ? ` ${oldCurrency}` : ''}`,
        newValue: `${draft.price.toFixed(2)} ${currency}`,
        comparisonValue: JSON.stringify(fields),
        fields,
        overwrite: ticket.price != null,
      });
    }
  }

  for (const key of ['start_time', 'end_time'] as const) {
    const change = timeChange(ticket, draft, key);
    if (change) changes.push(change);
  }

  return { ticket, changes };
}
