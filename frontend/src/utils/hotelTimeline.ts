import type { TripTicket } from '@/hooks/useTripTickets';
import type { RouteItineraryData } from '@/types/domain';
import { formatPoiTime, getScheduledPoiTimes, getTripDayDate } from '@/utils/date';
import { isAirportPoi, isHotelPoi } from '@/utils/poiCategory';

type Translate = (key: string, params?: Record<string, string | number>) => string;
type StopFlags = { locked?: boolean; is_fixed?: boolean };
type HotelPathStop = Parameters<typeof getScheduledPoiTimes>[0] & StopFlags & {
  poi?: NonNullable<Parameters<typeof isHotelPoi>[0]> & StopFlags;
};
type TimelineDay = {
  day?: number;
  date?: string;
  itinerary?: { path?: HotelPathStop[] };
};

function isLockedStop(stop: HotelPathStop): boolean {
  return stop.locked === true || stop.is_fixed === true || stop.poi?.locked === true || stop.poi?.is_fixed === true;
}

function normalizedHotelName(name?: string | null): string {
  return (name || '').replace(/\s*\((?:start|end)\)\s*$/i, '').trim().toLowerCase();
}

function minuteOfDay(time: string): number | undefined {
  const match = /^([01]\d|2[0-3]):([0-5]\d)$/.exec(time);
  return match ? Number(match[1]) * 60 + Number(match[2]) : undefined;
}

/** Generated blank-day anchors are two copies of the same hotel, not a real departure and return. */
export function isSyntheticHotelAnchorPath(path: HotelPathStop[] | undefined): boolean {
  if (!Array.isArray(path) || path.length !== 2) return false;
  const [first, last] = path;
  if (!isHotelPoi(first?.poi) || !isHotelPoi(last?.poi)) return false;
  if (isLockedStop(first) || isLockedStop(last)) return false;
  const firstName = normalizedHotelName(first.poi?.name);
  const lastName = normalizedHotelName(last.poi?.name);
  const firstId = (first.poi?.id || '').trim().toLowerCase();
  const lastId = (last.poi?.id || '').trim().toLowerCase();
  const sameHotel = firstName && lastName ? firstName === lastName : Boolean(firstId) && firstId === lastId;
  if (!sameHotel) return false;
  if (firstId === 'hotel-base' && lastId === 'hotel-base') return true;

  const firstStart = minuteOfDay(getScheduledPoiTimes(first).start);
  const lastStart = minuteOfDay(getScheduledPoiTimes(last).start);
  return firstStart !== undefined && lastStart !== undefined && lastStart - firstStart === 1;
}

/** Read-only views collapse the synthetic pair to the single hotel it represents. */
export function getHotelDisplayPath<T extends HotelPathStop>(path: T[]): T[] {
  return isSyntheticHotelAnchorPath(path) ? path.slice(0, 1) : path;
}

export function getHotelStopTime(
  path: HotelPathStop[],
  index: number,
  { start, end }: { start: string; end: string },
  t: Translate,
): string | undefined {
  if (!isHotelPoi(path[index]?.poi)) return undefined;
  if (isSyntheticHotelAnchorPath(path)) return '';
  const isFirst = index === 0;
  const isLast = index === path.length - 1;
  if (!isFirst && !isLast && start !== end) return undefined;

  const time = start === '--:--' ? end : start;
  if (time === '--:--') return '';
  if (path.length === 1) return time;
  if (isFirst) return t('workspace.hotel_leave_time', { time });
  if (isLast) {
    const key = isAirportPoi(path[0]?.poi) ? 'workspace.hotel_arrive_time' : 'workspace.hotel_back_time';
    return t(key, { time });
  }
  return time;
}

function calendarDate(value?: string | null): string | undefined {
  const date = value?.match(/^\d{4}-\d{2}-\d{2}(?=$|[T ])/u)?.[0];
  return date && !Number.isNaN(Date.parse(date)) ? date : undefined;
}

function bookingTime(value?: string | null): string | undefined {
  if (!value) return undefined;
  const time = formatPoiTime(value);
  return /^(?:[01]\d|2[0-3]):[0-5]\d$/.test(time) ? time : undefined;
}

function ticketDateTime(value?: string | null, zone?: string | null) {
  const date = calendarDate(value);
  if (!value || !date || !/[T ]\d{2}:\d{2}/.test(value)) return undefined;
  if (zone && /(?:Z|[+-]\d{2}:\d{2})$/.test(value)) {
    try {
      const local = new Date(value).toLocaleString('sv-SE', { timeZone: zone, hourCycle: 'h23' });
      return { date: calendarDate(local), time: bookingTime(local) };
    } catch {
      // Keep the time as stored if the ticket has an unrecognized timezone.
    }
  }
  return { date, time: bookingTime(value) };
}

export function getHotelStayLabels(
  itinerary: RouteItineraryData | null | undefined,
  days: TimelineDay[],
  startDate: string | undefined,
  tickets: TripTicket[],
  t: Translate,
): Map<number, string[]> {
  const stays = [itinerary?.hotel, itinerary?.travel_constraints?.hotel, itinerary?.travel_constraints?.booking_anchors?.hotel];
  const hotelDays = days.filter(({ itinerary }) =>
    Array.isArray(itinerary?.path) && itinerary.path.some((stop) => isHotelPoi(stop.poi))
  );
  const configuredName = stays.find((stay) => stay?.name)?.name;
  const routeName = hotelDays[0]?.itinerary?.path?.find((stop) => isHotelPoi(stop.poi))?.poi?.name;
  const hotelName = normalizedHotelName(configuredName || routeName);
  // A generic "Hotel" stop does not identify which hotel the wallet ticket belongs to.
  const identifiedHotel = Boolean(hotelName) && hotelName !== 'hotel';
  const bookings = tickets.filter((ticket) =>
    ticket.ticket_type === 'hotel' && ticket.status !== 'cancelled' &&
    // Automatically seeded itinerary tickets may contain unconfigured default times.
    (ticket.source !== 'itinerary' || ticket.user_modified)
  );
  const matches = bookings.filter((ticket) => identifiedHotel &&
    [ticket.provider, ticket.title, ticket.location_or_venue].some((name) => name?.toLowerCase().includes(hotelName)));
  const booking = matches.length === 1
    ? matches[0]
    : !configuredName && !identifiedHotel && bookings.length === 1 ? bookings[0] : undefined;

  const baseDate = calendarDate(startDate) || calendarDate(itinerary?.travel_constraints?.start_date);
  const applicableDays = hotelDays.length ? hotelDays : days;
  const labels = new Map<number, string[]>();
  const dayNumber = (day: TimelineDay) => day.day ?? days.indexOf(day) + 1;

  for (const [dateField, timeField, hourField, ticketTime, ticketZone, fallbackDay, key] of [
    ['check_in_date', 'check_in_time', 'check_in_hour', booking?.start_time, booking?.start_tz, applicableDays[0], 'poi_detail.checkin_colon'],
    ['check_out_date', 'check_out_time', 'check_out_hour', booking?.end_time, booking?.end_tz, applicableDays.at(-1), 'poi_detail.checkout_colon'],
  ] as const) {
    const booked = ticketDateTime(ticketTime, ticketZone);
    const scanMeta = booking?.source === 'scan' && !booking.user_modified ? booking.metadata : undefined;
    const scanDate = scanMeta?.[dateField];
    const scanHour = scanMeta?.[hourField];
    const scannedDate = typeof scanDate === 'string' ? calendarDate(scanDate) : undefined;
    const scannedTime = typeof scanHour === 'string' ? bookingTime(scanHour) : undefined;
    const bookedDate = scannedDate || booked?.date;
    // Older scanned passes may persist a date-only booking as a midnight timestamp.
    const bookedTime = scannedTime || (scannedDate && booked?.time === '00:00' ? undefined : booked?.time);
    const configuredDate = stays.map((stay) => calendarDate(stay?.[dateField])).find(Boolean);
    const configuredTime = stays.map((stay) => bookingTime(stay?.[timeField])).find(Boolean);
    const time = configuredTime || (!configuredDate || configuredDate === bookedDate ? bookedTime : undefined);
    if (!time) continue;

    const date = configuredDate || bookedDate;
    const day = date
      ? days.find((day) => date === (baseDate ? getTripDayDate(baseDate, dayNumber(day)) : calendarDate(day.date)))
      : fallbackDay;
    if (day) {
      const number = dayNumber(day);
      labels.set(number, [...(labels.get(number) || []), `${t(key)} ${time}`]);
    }
  }
  return labels;
}
