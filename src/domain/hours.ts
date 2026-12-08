/** The hours of one day. Times are HH:MM in Europe/Madrid, or null when the day is closed. */
export interface DayHours {
  weekday: number;
  opensAt: string | null;
  closesAt: string | null;
  isOpen: boolean;
  secondOpensAt: string | null;
  secondClosesAt: string | null;
}

export interface HoursGroup {
  label: string;
  text: string;
  days: number[];
  past_midnight: boolean;
}

const DAY_NAMES = ['Lun', 'Mar', 'Mié', 'Jue', 'Vie', 'Sáb', 'Dom'];

/** True when the day closes at or after midnight. */
export function runsPastMidnight(day: DayHours): boolean {
  const opens = day.secondOpensAt ?? day.opensAt;
  const closes = day.secondClosesAt ?? day.closesAt;
  return day.isOpen && String(closes) <= String(opens);
}

/** ISO weekday of a YYYY-MM-DD date: 1 is Monday, 7 is Sunday. */
export function weekdayOf(date: string): number {
  return new Date(`${date}T00:00:00Z`).getUTCDay() || 7;
}

function textOf(day: DayHours): string {
  if (!day.isOpen) return 'Cerrado';
  const first = `${String(day.opensAt)}–${String(day.closesAt)}`;
  return day.secondOpensAt === null ? first : `${first} · ${day.secondOpensAt}–${String(day.secondClosesAt)}`;
}

function labelOf(days: number[]): string {
  const first = String(DAY_NAMES[Number(days[0]) - 1]);
  const last = String(DAY_NAMES[Number(days[days.length - 1]) - 1]);
  return days.length === 1 ? first : `${first}–${last}`;
}

/** Joins consecutive days that have the same hours. Expects the week ordered by weekday. */
export function groupDays(week: DayHours[]): HoursGroup[] {
  const groups: HoursGroup[] = [];
  for (const day of week) {
    const last = groups[groups.length - 1];
    if (last && last.text === textOf(day) && last.days[last.days.length - 1] === day.weekday - 1) {
      last.days.push(day.weekday);
      last.label = labelOf(last.days);
      continue;
    }
    groups.push({
      label: labelOf([day.weekday]),
      text: textOf(day),
      days: [day.weekday],
      past_midnight: runsPastMidnight(day),
    });
  }
  return groups;
}
