import { Trip } from '@/hooks/useTrips';
import { isTripCompleted } from '@/utils/tripParser';

export type TripStatus = 'COMPLETED' | 'ACTIVE' | 'UPCOMING';

export interface PaletteColor {
  id: string;
  name: string;
  bg: string;
  border: string;
  text: string;
  hoverBg: string;
}

export const PALADIO_TRIP_PALETTE: PaletteColor[] = [
  { id: 'petrol', name: 'Deep Sea', bg: 'var(--color-deep-sea, #0F4C5C)', border: '#0A3642', text: '#FFFFFF', hoverBg: '#13586b' },
  { id: 'gold', name: 'Amber Gold', bg: 'var(--color-gold, #E2B33C)', border: '#C99E32', text: '#2A2000', hoverBg: '#ebbd48' },
  { id: 'ocean', name: 'Ocean Teal', bg: 'var(--color-ocean, #1B8FA6)', border: '#147589', text: '#FFFFFF', hoverBg: '#209eb8' },
  { id: 'sun', name: 'Sun Coral', bg: 'var(--color-sun, #D42A2F)', border: '#B52328', text: '#FFFFFF', hoverBg: '#de3c41' },
  { id: 'pine', name: 'Forest Pine', bg: 'var(--color-success, #1F7A4D)', border: '#175e3b', text: '#FFFFFF', hoverBg: '#258f5b' },
  { id: 'sky', name: 'Cerulean Sky', bg: 'var(--color-sky, #7CC4D1)', border: '#5daec0', text: '#0A3642', hoverBg: '#8eccd8' },
  { id: 'slate', name: 'Slate Muted', bg: 'var(--color-accent-muted, #566B76)', border: '#455760', text: '#FFFFFF', hoverBg: '#647c88' },
];

export function getTripPaletteColor(trip: Trip, tripIndex?: number): PaletteColor {
  if (tripIndex !== undefined && tripIndex >= 0) {
    return PALADIO_TRIP_PALETTE[tripIndex % PALADIO_TRIP_PALETTE.length];
  }
  let hash = 0;
  const str = String(trip.id || trip.destination || '0');
  for (let i = 0; i < str.length; i++) {
    hash = (hash << 5) - hash + str.charCodeAt(i);
    hash |= 0;
  }
  const idx = Math.abs(hash) % PALADIO_TRIP_PALETTE.length;
  return PALADIO_TRIP_PALETTE[idx];
}

export interface CalendarDay {
  date: Date;
  dateString: string; // YYYY-MM-DD
  dayNumber: number;
  isCurrentMonth: boolean;
  isToday: boolean;
  isPast: boolean;
  isHoliday?: boolean;
  isPublicHoliday?: boolean;
  publicHolidayName?: string;
  trips: Array<{
    trip: Trip;
    status: TripStatus;
    color: PaletteColor;
    isStart: boolean;
    isEnd: boolean;
  }>;
}

export function formatDateToIsoDay(date: Date): string {
  const year = date.getFullYear();
  const month = String(date.getMonth() + 1).padStart(2, '0');
  const day = String(date.getDate()).padStart(2, '0');
  return `${year}-${month}-${day}`;
}

export function parseDayString(dateStr: string): Date {
  const [year, month, day] = dateStr.slice(0, 10).split('-').map(Number);
  return new Date(year, month - 1, day);
}

export interface ItineraryDayDate {
  day?: number;
  date?: string | null;
}

function normalizeCalendarDay(value?: string | null): string | null {
  const raw = typeof value === 'string' ? value.trim() : '';
  if (!/^\d{4}-\d{2}-\d{2}/.test(raw)) return null;
  const date = parseDayString(raw);
  if (Number.isNaN(date.getTime())) return null;
  const normalized = formatDateToIsoDay(date);
  return normalized === raw.slice(0, 10) ? normalized : null;
}

function addCalendarDays(isoDay: string, offset: number): string {
  const date = parseDayString(isoDay);
  date.setDate(date.getDate() + offset);
  return formatDateToIsoDay(date);
}

function getCalendarDayInTimeZone(now: Date, timeZone?: string | null): string {
  const zone = timeZone?.trim();
  if (zone) {
    try {
      const parts = new Intl.DateTimeFormat('en-US', {
        timeZone: zone,
        year: 'numeric',
        month: '2-digit',
        day: '2-digit',
      }).formatToParts(now);
      const part = (type: string) => parts.find((p) => p.type === type)?.value;
      const year = part('year');
      const month = part('month');
      const day = part('day');
      if (year && month && day) return `${year}-${month}-${day}`;
    } catch {
      // Invalid or unsupported destination zone: use the browser's local calendar.
    }
  }
  return formatDateToIsoDay(now);
}

/**
 * Resolves which itinerary day is today in the destination calendar.
 * Today must be inside the trip's inclusive start/end bounds when those
 * endpoints are known. Explicit day dates win; otherwise dates are derived
 * from the trip start date with calendar arithmetic. Returns 'all' when
 * today is not a known itinerary day (before/after the trip or missing dates).
 */
export function resolveInitialTripDay(
  startDate: string | null | undefined,
  endDate: string | null | undefined,
  days: ReadonlyArray<ItineraryDayDate> | null | undefined,
  timeZone?: string | null,
  now: Date = new Date()
): number | 'all' {
  if (!Array.isArray(days) || days.length === 0) return 'all';

  const today = getCalendarDayInTimeZone(now, timeZone);
  const start = normalizeCalendarDay(startDate);
  const end = normalizeCalendarDay(endDate);

  if ((start && today < start) || (end && today > end)) return 'all';

  for (let index = 0; index < days.length; index++) {
    const day = days[index];
    const dayNumber = day.day ?? index + 1;
    const date =
      normalizeCalendarDay(day.date) ??
      (start ? addCalendarDays(start, dayNumber - 1) : null);
    if (date === today) return dayNumber;
  }

  return 'all';
}

export function getTripStatus(trip: Trip, now: Date = new Date()): TripStatus {
  if (isTripCompleted(trip)) {
    return 'COMPLETED';
  }

  const startDate = parseDayString(trip.start_date);
  const startDayTime = new Date(startDate.getFullYear(), startDate.getMonth(), startDate.getDate(), 0, 0, 0).getTime();
  const nowTime = now.getTime();

  // If start is in the future
  if (nowTime < startDayTime) {
    return 'UPCOMING';
  }

  // If it's not completed and start has passed or is today, it's ACTIVE
  return 'ACTIVE';
}

export const MONTH_NAMES = [
  'January', 'February', 'March', 'April', 'May', 'June',
  'July', 'August', 'September', 'October', 'November', 'December',
];

export interface MonthGridData {
  year: number;
  month: number;
  monthName: string;
  days: CalendarDay[];
}

export function generateMonthGrid(
  year: number,
  month: number,
  trips: Trip[] = [],
  holidays?: Set<string>,
  publicHolidays?: Map<string, string>
): CalendarDay[] {
  const todayStr = formatDateToIsoDay(new Date());
  const firstDayOfMonth = new Date(year, month, 1);
  const lastDayOfMonth = new Date(year, month + 1, 0);

  // Map trips to colors deterministically
  const tripColorMap = new Map<string, PaletteColor>();
  trips.forEach((t, i) => {
    const key = t.id || `${t.destination}-${t.start_date}`;
    tripColorMap.set(key, getTripPaletteColor(t, i));
  });

  // Day of week: 0 = Sun, 1 = Mon... We want Monday as index 0
  let startDayOfWeek = firstDayOfMonth.getDay() - 1;
  if (startDayOfWeek === -1) startDayOfWeek = 6; // Sunday is 6th in 0-indexed Mon-start

  const days: CalendarDay[] = [];

  // Previous month padding
  const prevMonthLastDate = new Date(year, month, 0).getDate();
  for (let i = startDayOfWeek - 1; i >= 0; i--) {
    const d = new Date(year, month - 1, prevMonthLastDate - i);
    days.push(createCalendarDay(d, false, todayStr, trips, tripColorMap, holidays, publicHolidays));
  }

  // Current month days
  for (let d = 1; d <= lastDayOfMonth.getDate(); d++) {
    const date = new Date(year, month, d);
    days.push(createCalendarDay(date, true, todayStr, trips, tripColorMap, holidays, publicHolidays));
  }

  // Trailing padding days to fill 5 or 6 full 7-day weeks (multiples of 7)
  const remainingDays = (7 - (days.length % 7)) % 7;
  for (let d = 1; d <= remainingDays; d++) {
    const date = new Date(year, month + 1, d);
    days.push(createCalendarDay(date, false, todayStr, trips, tripColorMap, holidays, publicHolidays));
  }

  return days;
}

export function generateYearGrid(
  year: number,
  trips: Trip[] = [],
  holidays?: Set<string>,
  publicHolidays?: Map<string, string>
): MonthGridData[] {
  return Array.from({ length: 12 }, (_, month) => ({
    year,
    month,
    monthName: MONTH_NAMES[month],
    days: generateMonthGrid(year, month, trips, holidays, publicHolidays),
  }));
}

function createCalendarDay(
  date: Date,
  isCurrentMonth: boolean,
  todayStr: string,
  trips: Trip[],
  tripColorMap: Map<string, PaletteColor>,
  holidays?: Set<string>,
  publicHolidays?: Map<string, string>
): CalendarDay {
  const dateString = formatDateToIsoDay(date);
  const isToday = dateString === todayStr;
  const dayTime = date.getTime();
  const now = new Date();

  const matchingTrips = trips.filter(trip => {
    if (!trip.start_date || !trip.end_date) return false;
    const start = parseDayString(trip.start_date).getTime();
    const end = parseDayString(trip.end_date).getTime();
    return dayTime >= start && dayTime <= end;
  }).map(trip => {
    const startStr = formatDateToIsoDay(parseDayString(trip.start_date));
    const endStr = formatDateToIsoDay(parseDayString(trip.end_date));
    const key = trip.id || `${trip.destination}-${trip.start_date}`;
    const color = tripColorMap.get(key) || getTripPaletteColor(trip);
    return {
      trip,
      status: getTripStatus(trip, now),
      color,
      isStart: dateString === startStr,
      isEnd: dateString === endStr,
    };
  });

  const isPublicHoliday = Boolean(publicHolidays?.has(dateString)) && matchingTrips.length === 0;
  const publicHolidayName = publicHolidays?.get(dateString);
  const isHoliday = Boolean(holidays?.has(dateString)) && matchingTrips.length === 0;
  const isPast = dateString < todayStr;

  return {
    date,
    dateString,
    dayNumber: date.getDate(),
    isCurrentMonth,
    isToday,
    isPast,
    isHoliday,
    isPublicHoliday,
    publicHolidayName,
    trips: matchingTrips,
  };
}

export function calculateTripDurationDays(startDateStr: string, endDateStr: string): number {
  try {
    const start = parseDayString(startDateStr);
    const end = parseDayString(endDateStr);
    const diff = Math.round((end.getTime() - start.getTime()) / (1000 * 60 * 60 * 24));
    return Math.max(1, diff + 1);
  } catch {
    return 1;
  }
}

/**
 * Generates an RFC 5545 compliant iCalendar string for a Paladio trip
 */
export function generateIcsContent(trip: Trip): string {
  const start = parseDayString(trip.start_date);
  const end = parseDayString(trip.end_date);
  // In iCalendar, DTEND for all-day events is exclusive, so add 1 day
  const endExclusive = new Date(end.getFullYear(), end.getMonth(), end.getDate() + 1);

  const formatIcsDate = (d: Date) => {
    const y = d.getFullYear();
    const m = String(d.getMonth() + 1).padStart(2, '0');
    const day = String(d.getDate()).padStart(2, '0');
    return `${y}${m}${day}`;
  };

  const dtStamp = new Date().toISOString().replace(/[-:]/g, '').split('.')[0] + 'Z';
  const uid = `paladio-trip-${trip.id || Date.now()}@paladio.local`;
  const summary = `Mission: ${trip.destination}`;
  const description = `Paladio Autonomous Itinerary for ${trip.destination}. Managed by Paladio Control Center.`;

  return [
    'BEGIN:VCALENDAR',
    'VERSION:2.0',
    'PRODID:-//Paladio//Autonomous Travel Control Center//EN',
    'CALSCALE:GREGORIAN',
    'METHOD:PUBLISH',
    'BEGIN:VEVENT',
    `UID:${uid}`,
    `DTSTAMP:${dtStamp}`,
    `DTSTART;VALUE=DATE:${formatIcsDate(start)}`,
    `DTEND;VALUE=DATE:${formatIcsDate(endExclusive)}`,
    `SUMMARY:${summary}`,
    `DESCRIPTION:${description}`,
    `LOCATION:${trip.destination}`,
    'STATUS:CONFIRMED',
    'END:VEVENT',
    'END:VCALENDAR',
  ].join('\r\n');
}

/**
 * Triggers a direct browser download of the .ics file
 */
export function downloadTripIcs(trip: Trip): void {
  const content = generateIcsContent(trip);
  const blob = new Blob([content], { type: 'text/calendar;charset=utf-8' });
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  const safeDest = trip.destination.toLowerCase().replace(/[^a-z0-9]+/g, '_');
  link.href = url;
  link.setAttribute('download', `paladio_mission_${safeDest}.ics`);
  document.body.appendChild(link);
  link.click();
  document.body.removeChild(link);
  URL.revokeObjectURL(url);
}
