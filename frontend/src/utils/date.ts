import { translate, useLocaleStore } from '@/stores/localeStore';

function resolveIntlLocale(localeOverride?: string): string {
  const active = localeOverride || useLocaleStore.getState().currentLocale || 'en';
  return active === 'en' ? 'en-US' : active;
}

/**
 * Formats an ISO timestamp into a human-readable date and time string.
 * Example: "Sep 16, 2026, 17:45"
 */
export function formatFullDateTime(isoString: string, localeOverride?: string): string {
  try {
    const date = new Date(isoString);
    if (isNaN(date.getTime())) return isoString;
    return date.toLocaleString(resolveIntlLocale(localeOverride), {
      month: 'short',
      day: 'numeric',
      year: 'numeric',
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
      hour12: false,
    });
  } catch {
    return isoString;
  }
}

/**
 * Returns a concise relative time string (e.g., "just now", "5m ago", "2h ago", "3d ago").
 */
export function formatRelativeTime(isoString: string, localeOverride?: string): string {
  try {
    const date = new Date(isoString);
    const now = new Date();
    const diffSeconds = Math.floor((now.getTime() - date.getTime()) / 1000);

    if (diffSeconds < 5) return translate('common.time_just_now', undefined, localeOverride);
    if (diffSeconds < 60) {
      return translate('common.time_seconds_ago', { count: diffSeconds }, localeOverride);
    }

    const diffMinutes = Math.floor(diffSeconds / 60);
    if (diffMinutes < 60) {
      return translate('common.time_minutes_ago', { count: diffMinutes }, localeOverride);
    }

    const diffHours = Math.floor(diffMinutes / 60);
    if (diffHours < 24) {
      return translate('common.time_hours_ago', { count: diffHours }, localeOverride);
    }

    const diffDays = Math.floor(diffHours / 24);
    if (diffDays < 30) {
      return translate('common.time_days_ago', { count: diffDays }, localeOverride);
    }

    return date.toLocaleDateString(resolveIntlLocale(localeOverride), { month: 'short', day: 'numeric' });
  } catch {
    return '';
  }
}

/**
 * Safely formats a POI time string, ISO timestamp, or minute number into HH:MM format.
 * Returns '--:--' if invalid or missing.
 */
export function formatPoiTime(val?: string | number | null): string {
  if (val === undefined || val === null || val === '') return '--:--';
  if (typeof val === 'number') {
    const h = Math.floor(val / 60) % 24;
    const m = Math.floor(val % 60);
    return `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}`;
  }
  const str = String(val).trim();
  if (str === '--:--' || str === '') return '--:--';
  if (str.includes('T')) {
    const afterT = str.split('T')[1];
    return afterT.substring(0, 5);
  }
  if (str.includes(' ') && str.includes(':')) {
    const afterSpace = str.split(' ')[1];
    return afterSpace.substring(0, 5);
  }
  if (str.includes(':')) {
    const parts = str.split(':');
    const h = parts[0].padStart(2, '0');
    const m = (parts[1] || '00').substring(0, 2);
    return `${h}:${m}`;
  }
  return str;
}

/**
 * Extracts and formats the scheduled start and end times for a ScheduledPoi.
 */
export function getScheduledPoiTimes(scheduledPoi: {
  scheduled_start?: string;
  scheduled_end?: string;
  arrival_time?: string;
  departure_time?: string;
  arrival_time_mins?: number;
  departure_time_mins?: number;
  poi?: {
    duration_mins?: number;
  };
}): { start: string; end: string } {
  let start = '--:--';
  if (scheduledPoi.scheduled_start) {
    start = formatPoiTime(scheduledPoi.scheduled_start);
  } else if (scheduledPoi.arrival_time) {
    start = formatPoiTime(scheduledPoi.arrival_time);
  } else if (typeof scheduledPoi.arrival_time_mins === 'number') {
    start = formatPoiTime(scheduledPoi.arrival_time_mins);
  }

  let end = '--:--';
  if (scheduledPoi.scheduled_end) {
    end = formatPoiTime(scheduledPoi.scheduled_end);
  } else if (scheduledPoi.departure_time) {
    end = formatPoiTime(scheduledPoi.departure_time);
  } else if (typeof scheduledPoi.departure_time_mins === 'number') {
    end = formatPoiTime(scheduledPoi.departure_time_mins);
  }

  if (end === '--:--' && start !== '--:--' && scheduledPoi.poi?.duration_mins) {
    const parts = start.split(':');
    if (parts.length === 2) {
      const sMins = parseInt(parts[0], 10) * 60 + parseInt(parts[1], 10);
      end = formatPoiTime(sMins + scheduledPoi.poi.duration_mins);
    }
  }

  return { start, end };
}

/**
 * Extracts human-readable opening hours for a POI on a given day.
 */
export function getPoiOpeningHours(
  p?: {
    osm_opening_hours?: string | null;
    open_time_mins_by_day?: number[];
    close_time_mins_by_day?: number[];
    open_time_mins?: number;
    close_time_mins?: number;
  },
  dayNumber?: number,
  localeOverride?: string
): string | null {
  if (!p) return null;
  if (p.osm_opening_hours) return p.osm_opening_hours;

  let openMins: number | undefined;
  let closeMins: number | undefined;

  if (Array.isArray(p.open_time_mins_by_day) && p.open_time_mins_by_day.length > 0) {
    const dayIdx =
      typeof dayNumber === 'number' && dayNumber > 0
        ? (dayNumber - 1) % p.open_time_mins_by_day.length
        : 0;
    openMins = p.open_time_mins_by_day[dayIdx];
    closeMins = Array.isArray(p.close_time_mins_by_day)
      ? p.close_time_mins_by_day[dayIdx]
      : undefined;
  } else {
    openMins = p.open_time_mins;
    closeMins = p.close_time_mins;
  }

  if (openMins === undefined || openMins === null || openMins < 0) return null;
  if (closeMins === undefined || closeMins === null || closeMins < 0) return null;

  if (openMins === 0 && closeMins >= 1440) {
    return translate('common.open_24h', undefined, localeOverride);
  }

  const oH = String(Math.floor(openMins / 60) % 24).padStart(2, '0');
  const oM = String(openMins % 60).padStart(2, '0');
  const rawCloseHours = Math.floor(closeMins / 60);
  const cH = String(rawCloseHours % 24).padStart(2, '0');
  const cM = String(closeMins % 60).padStart(2, '0');
  const nextDay =
    rawCloseHours >= 24 && !(rawCloseHours === 24 && cM === '00')
      ? translate('common.next_day_suffix', undefined, localeOverride)
      : '';

  return translate(
    'common.open_hours_range',
    { open: `${oH}:${oM}`, close: `${cH}:${cM}`, nextDay },
    localeOverride
  );
}

/**
 * Resolves the calendar date (YYYY-MM-DD) for a specific trip day.
 * - If `selectedDay` is a number (e.g. 1, 2, 3), offsets from `tripStartDate`.
 * - If `selectedDay` is 'all' or omitted, returns `tripStartDate` (Day 1).
 * - Gracefully falls back to current date if tripStartDate is missing/invalid.
 */
export function getTripDayDate(startDate?: string | null, selectedDay?: number | 'all' | null): string {
  if (startDate) {
    const d = new Date(startDate);
    if (!isNaN(d.getTime())) {
      const dayOffset = typeof selectedDay === 'number' && selectedDay > 1 ? selectedDay - 1 : 0;
      d.setUTCDate(d.getUTCDate() + dayOffset);
      return d.toISOString().slice(0, 10);
    }
  }
  return new Date().toISOString().slice(0, 10);
}

const CALENDAR_DATE_PREFIX = /^(\d{4})-(\d{2})-(\d{2})(?:$|[T ])/;
const DAY_MS = 86_400_000;
const MAX_DATE_MS = 8.64e15;

function parseCalendarDateUtc(value?: string | null): { iso: string; date: Date } | null {
  const match = typeof value === 'string' ? CALENDAR_DATE_PREFIX.exec(value.trim()) : null;
  if (!match) return null;
  const iso = `${match[1]}-${match[2]}-${match[3]}`;
  const date = new Date(`${iso}T00:00:00.000Z`);
  if (Number.isNaN(date.getTime()) || date.toISOString().slice(0, 10) !== iso) return null;
  return { iso, date };
}

/**
 * Resolves the display date for a trip day. Numbered calendar slots win while
 * the trip start is valid; an explicit day date is only used when it is not.
 */
export function getTripDayCalendarDate(
  startDate?: string | null,
  dayNumber?: number | null,
  dayDate?: string | null
): string | null {
  const start = parseCalendarDateUtc(startDate);
  if (start && typeof dayNumber === 'number' && Number.isSafeInteger(dayNumber) && dayNumber > 0) {
    const targetMs = start.date.getTime() + (dayNumber - 1) * DAY_MS;
    if (Number.isFinite(targetMs) && Math.abs(targetMs) <= MAX_DATE_MS) {
      return new Date(targetMs).toISOString().slice(0, 10);
    }
  }
  return parseCalendarDateUtc(dayDate)?.iso ?? null;
}

export function formatTripCalendarDate(
  isoDate?: string | null,
  localeOverride?: string
): string {
  const parsed = parseCalendarDateUtc(isoDate);
  if (!parsed) return '';
  return parsed.date.toLocaleDateString(resolveIntlLocale(localeOverride), {
    month: 'short',
    day: 'numeric',
    timeZone: 'UTC',
  });
}

/**
 * Formats a transit duration (in minutes) into a localized label.
 * Durations over 59 minutes (>= 60m) are displayed in hours (e.g. "1h", "1h 15m").
 */
export function formatTransitDuration(
  mins?: number | null,
  options?: {
    variant?: 'short' | 'long' | 'upper' | 'upper_singular';
    t?: (key: string, params?: Record<string, string | number>) => string;
    localeOverride?: string;
  }
): string {
  const totalMins = Math.max(0, Math.round(Number(mins) || 0));
  const variant = options?.variant ?? 'short';
  const tr =
    options?.t ??
    ((key: string, params?: Record<string, string | number>) =>
      translate(key, params, options?.localeOverride));

  if (totalMins >= 60) {
    const hours = Math.floor(totalMins / 60);
    const rem = totalMins % 60;
    const formatted =
      rem === 0
        ? tr('wallet.duration_hours', { hours })
        : tr('wallet.duration_hours_minutes', { hours, minutes: rem });
    return variant === 'upper' || variant === 'upper_singular'
      ? formatted.toUpperCase()
      : formatted;
  }

  if (variant === 'upper') {
    return tr('transit.mins_upper', { count: totalMins });
  }
  if (variant === 'upper_singular') {
    return tr('transit.min_upper', { count: totalMins });
  }
  if (variant === 'long') {
    return tr('workspace.duration_minutes', { duration: totalMins });
  }
  return tr('collections.duration_short', { mins: totalMins });
}
