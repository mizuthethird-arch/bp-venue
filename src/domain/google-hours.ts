import type { ClosureBody, DayBody } from '../application/hours.service.js';
import { shiftDate } from './business-clock.js';

const DAYS = ['MONDAY', 'TUESDAY', 'WEDNESDAY', 'THURSDAY', 'FRIDAY', 'SATURDAY', 'SUNDAY'];

type Shift = [opens: string, closes: string];

const timeOf = (time: string) => ({ hours: Number(time.slice(0, 2)), minutes: Number(time.slice(3)) });

/** Midnight ends the same day as 24:00. A close before the opening belongs to the next day. */
function closeOf([opens, closes]: Shift) {
  if (closes === '00:00') return { nextDay: false, time: { hours: 24, minutes: 0 } };
  return { nextDay: closes <= opens, time: timeOf(closes) };
}

function dateOf(date: string) {
  const [year, month, day] = date.split('-').map(Number);
  return { year, month, day };
}

function shiftsOf(day: DayBody): Shift[] {
  const shifts: Shift[] = [];
  if (!day.is_open) return shifts;
  if (day.opens_at && day.closes_at) shifts.push([day.opens_at, day.closes_at]);
  if (day.second_opens_at && day.second_closes_at) shifts.push([day.second_opens_at, day.second_closes_at]);
  return shifts;
}

function specialPeriod({ date, opens_at: opens, closes_at: closes }: ClosureBody) {
  if (!opens || !closes) return { startDate: dateOf(date), closed: true };
  const close = closeOf([opens, closes]);
  return {
    startDate: dateOf(date),
    openTime: timeOf(opens),
    endDate: dateOf(close.nextDay ? shiftDate(date, 1) : date),
    closeTime: close.time,
  };
}

/** The regular and special hours as the Business Information API of Google takes them. */
export function googleHours(weekly: DayBody[], closures: ClosureBody[]) {
  return {
    regularHours: {
      periods: weekly.flatMap((day) =>
        shiftsOf(day).map((shift) => {
          const close = closeOf(shift);
          return {
            openDay: DAYS[day.weekday - 1],
            openTime: timeOf(shift[0]),
            closeDay: DAYS[(day.weekday - 1 + (close.nextDay ? 1 : 0)) % 7],
            closeTime: close.time,
          };
        }),
      ),
    },
    specialHours: { specialHourPeriods: closures.map(specialPeriod) },
  };
}

export type GoogleHours = ReturnType<typeof googleHours>;
