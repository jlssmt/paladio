const explicitOffset = /(?:Z|[+-]\d{2}:?\d{2})$/i;
const dayMs = 24 * 60 * 60 * 1000;

function dateTimeFormatter(timeZone?: string | null) {
  return new Intl.DateTimeFormat('en-GB', {
    timeZone: timeZone?.trim() || 'UTC',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hourCycle: 'h23',
  });
}

function wallTime(formatter: Intl.DateTimeFormat, instant: number) {
  const { year, month, day, hour, minute, second } = Object.fromEntries(
    formatter.formatToParts(instant).map(({ type, value }) => [type, value]),
  );
  return `${year.padStart(4, '0')}-${month}-${day}T${hour}:${minute}:${second}`;
}

export function ticketDateTimeToInput(value?: string | null, zone?: string | null): string {
  if (!value) return '';
  // Offsetless API values already describe a wall time.
  if (explicitOffset.test(value)) {
    try {
      return wallTime(dateTimeFormatter(zone), Date.parse(value)).slice(0, 16);
    } catch {
      // Older records may have a zone that Intl cannot resolve.
    }
  }
  return value.replace(' ', 'T').slice(0, 16);
}

export function ticketDateTimeForSave(
  input: string,
  zone: string,
  original?: string | null,
  originalZone?: string | null,
): string | null | undefined {
  if (zone === (originalZone?.trim() || '') && input === ticketDateTimeToInput(original, originalZone)) {
    // Keep precision and the original occurrence of repeated times. Leave offsetless values untouched.
    return original && explicitOffset.test(original) ? original : undefined;
  }

  const formatter = dateTimeFormatter(zone);
  if (!input) return original ? null : undefined;

  const target = `${input}:00`;
  const asUtc = Date.parse(`${target}Z`);
  // Try the offsets on either side of a transition, then verify the resulting wall time.
  const matches = [asUtc - dayMs, asUtc, asUtc + dayMs]
    .map((sample) => asUtc - (Date.parse(`${wallTime(formatter, sample)}Z`) - sample))
    .filter((instant) => wallTime(formatter, instant) === target);
  if (!matches.length) throw new RangeError('Invalid ticket wall time');
  return new Date(Math.min(...matches)).toISOString();
}
