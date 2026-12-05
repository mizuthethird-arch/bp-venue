export const VENUE_TIME_ZONE = 'Europe/Madrid';

export interface VenueClock {
  /** The venue's business date, YYYY-MM-DD, in Europe/Madrid. */
  date: string;
  /** ISO weekday: 1 is Monday, 7 is Sunday. */
  weekday: number;
  /** Minutes since local midnight. */
  minutes: number;
}

const WEEKDAYS: Record<string, number> = { Mon: 1, Tue: 2, Wed: 3, Thu: 4, Fri: 5, Sat: 6, Sun: 7 };

const formatter = new Intl.DateTimeFormat('en-GB', {
  timeZone: VENUE_TIME_ZONE,
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
  hour: '2-digit',
  minute: '2-digit',
  second: '2-digit',
  weekday: 'short',
  hourCycle: 'h23',
});

interface LocalParts {
  year: number;
  month: number;
  day: number;
  hour: number;
  minute: number;
  second: number;
  weekday: number;
}

function localParts(at: Date): LocalParts {
  const map = new Map(formatter.formatToParts(at).map((p) => [p.type, p.value]));
  return {
    year: Number(map.get('year')),
    month: Number(map.get('month')),
    day: Number(map.get('day')),
    hour: Number(map.get('hour')),
    minute: Number(map.get('minute')),
    second: Number(map.get('second')),
    weekday: Number(WEEKDAYS[String(map.get('weekday'))]),
  };
}

function pad(value: number): string {
  return String(value).padStart(2, '0');
}

/** The venue's business date and time of day for an instant. */
export function madridClock(at: Date): VenueClock {
  const p = localParts(at);
  return {
    date: `${String(p.year)}-${pad(p.month)}-${pad(p.day)}`,
    weekday: p.weekday,
    minutes: p.hour * 60 + p.minute,
  };
}

/** The business date `days` after (or before) a YYYY-MM-DD date. */
export function shiftDate(date: string, days: number): string {
  const [y = 0, m = 1, d = 1] = date.split('-').map(Number);
  return new Date(Date.UTC(y, m - 1, d + days)).toISOString().slice(0, 10);
}

export function toMinutes(hhmm: string): number {
  const [h = 0, m = 0] = hhmm.split(':').map(Number);
  return h * 60 + m;
}

/**
 * True when the minute of day falls inside the hours. A closing time at or before the
 * opening time means the hours run past midnight, so `00:00` closes at the end of the day.
 */
export function isOpenAt(opens: string, closes: string, minutes: number): boolean {
  const start = toMinutes(opens);
  let end = toMinutes(closes);
  if (end <= start) end += 24 * 60;
  const now = minutes < start ? minutes + 24 * 60 : minutes;
  return now >= start && now < end;
}

function offsetMinutes(at: Date): number {
  const p = localParts(at);
  const asUtc = Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute, p.second);
  return Math.round((asUtc - at.getTime()) / 60000);
}

/** The instant at which the venue's local wall-clock time `date HH:MM` happens. */
export function madridInstant(date: string, hhmm: string): Date {
  const [y = 0, mo = 1, d = 1] = date.split('-').map(Number);
  const [h = 0, m = 0] = hhmm.split(':').map(Number);
  const wall = Date.UTC(y, mo - 1, d, h, m, 0);
  const guess = new Date(wall - offsetMinutes(new Date(wall)) * 60000);
  return new Date(wall - offsetMinutes(guess) * 60000);
}

/** ISO 8601 with the Madrid offset, for example 2026-11-10T00:00:00+01:00. Madrid is always ahead of UTC. */
export function formatMadridIso(at: Date): string {
  const p = localParts(at);
  const offset = offsetMinutes(at);
  const sign = '+';
  const abs = Math.abs(offset);
  return `${String(p.year)}-${pad(p.month)}-${pad(p.day)}T${pad(p.hour)}:${pad(p.minute)}:${pad(p.second)}${sign}${pad(Math.floor(abs / 60))}:${pad(abs % 60)}`;
}

const CLOSE_OF_DAY_MINUTES = 2 * 60;

/** The business date of an instant: until the 02:00 close, the night still belongs to the previous day. */
export function businessDate(at: Date): string {
  const clock = madridClock(at);
  return clock.minutes < CLOSE_OF_DAY_MINUTES ? shiftDate(clock.date, -1) : clock.date;
}
