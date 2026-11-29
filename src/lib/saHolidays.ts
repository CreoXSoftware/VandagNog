import { addDays, isoDow, toDateString } from '@/components/gantt/ganttUtils';
import type { TKey } from '@/lib/i18n';

// South African public holidays (Public Holidays Act 36 of 1994) for a year.
// One-off holidays (election days, proclaimed days) are not included; owners
// add those by hand.

export interface PublicHoliday {
  /** YYYY-MM-DD */
  date: string;
  nameKey: TKey;
  /** The Monday after a holiday that fell on a Sunday. */
  observed: boolean;
}

// Easter Sunday (Gregorian; anonymous algorithm, a.k.a. Meeus/Jones/Butcher).
export function easterSunday(year: number): Date {
  const a = year % 19;
  const b = Math.floor(year / 100);
  const c = year % 100;
  const d = Math.floor(b / 4);
  const e = b % 4;
  const f = Math.floor((b + 8) / 25);
  const g = Math.floor((b - f + 1) / 3);
  const h = (19 * a + b - d - g + 15) % 30;
  const i = Math.floor(c / 4);
  const k = c % 4;
  const l = (32 + 2 * e + 2 * i - h - k) % 7;
  const m = Math.floor((a + 11 * h + 22 * l) / 451);
  const month = Math.floor((h + l - 7 * m + 114) / 31); // 3 = March, 4 = April
  const day = ((h + l - 7 * m + 114) % 31) + 1;
  return new Date(year, month - 1, day);
}

export function saPublicHolidays(year: number): PublicHoliday[] {
  const fixed = (m: number, d: number) => new Date(year, m - 1, d);
  const easter = easterSunday(year);
  const base: { date: Date; nameKey: TKey }[] = [
    { date: fixed(1, 1), nameKey: 'holidays.za.newYear' },
    { date: fixed(3, 21), nameKey: 'holidays.za.humanRights' },
    { date: addDays(easter, -2), nameKey: 'holidays.za.goodFriday' },
    { date: addDays(easter, 1), nameKey: 'holidays.za.familyDay' },
    { date: fixed(4, 27), nameKey: 'holidays.za.freedom' },
    { date: fixed(5, 1), nameKey: 'holidays.za.workers' },
    { date: fixed(6, 16), nameKey: 'holidays.za.youth' },
    { date: fixed(8, 9), nameKey: 'holidays.za.women' },
    { date: fixed(9, 24), nameKey: 'holidays.za.heritage' },
    { date: fixed(12, 16), nameKey: 'holidays.za.reconciliation' },
    { date: fixed(12, 25), nameKey: 'holidays.za.christmas' },
    { date: fixed(12, 26), nameKey: 'holidays.za.goodwill' },
  ];

  const taken = new Set(base.map((h) => toDateString(h.date)));
  const out: PublicHoliday[] = base.map((h) => ({ date: toDateString(h.date), nameKey: h.nameKey, observed: false }));

  // A holiday on a Sunday makes the Monday after it a holiday. If that Monday
  // is already one (Christmas on a Sunday: 26 Dec is Day of Goodwill), the
  // next free day is (27 Dec 2016 was).
  for (const h of base) {
    if (isoDow(h.date) !== 7) continue;
    let d = addDays(h.date, 1);
    while (taken.has(toDateString(d))) d = addDays(d, 1);
    taken.add(toDateString(d));
    out.push({ date: toDateString(d), nameKey: h.nameKey, observed: true });
  }

  return out.sort((a, b) => a.date.localeCompare(b.date));
}
