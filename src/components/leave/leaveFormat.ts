import type { LeaveStatus, LeaveType, WhosOut } from '@/types/db';
import type { TKey } from '@/lib/i18n';
import { parseDate } from '@/components/gantt/ganttUtils';

// Shared look and wording of leave: the Calendar page, the project calendar,
// the org page, Workload and the Gantt all use these.

/** Leave is teal; pending leave is dashed and paler. */
export const LEAVE_CHIP: Record<'approved' | 'pending', string> = {
  approved: 'bg-teal-100 text-teal-900 dark:bg-teal-900/40 dark:text-teal-200',
  pending:
    'bg-teal-50 text-teal-800 border border-dashed border-teal-400 dark:bg-teal-950/30 dark:text-teal-200 dark:border-teal-700',
};

export const LEAVE_DOT = 'bg-teal-500';

/** A day cell in the Team view. */
export const LEAVE_CELL: Record<'approved' | 'pending', string> = {
  approved: 'bg-teal-200 dark:bg-teal-800/70',
  pending: 'bg-teal-100/70 dark:bg-teal-900/40 bg-[repeating-linear-gradient(45deg,transparent,transparent_3px,rgba(20,184,166,0.25)_3px,rgba(20,184,166,0.25)_6px)]',
};

export const STATUS_CHIP: Record<LeaveStatus, string> = {
  pending: 'bg-amber-100 text-amber-900 dark:bg-amber-900/40 dark:text-amber-200',
  approved: 'bg-emerald-100 text-emerald-900 dark:bg-emerald-900/40 dark:text-emerald-200',
  declined: 'bg-red-100 text-red-800 dark:bg-red-900/40 dark:text-red-200',
  cancelled: 'bg-neutral-200 text-neutral-700 dark:bg-neutral-800 dark:text-neutral-300',
};

export const leaveTypeKey = (t: LeaveType): TKey => `leave.types.${t}` as TKey;
export const leaveStatusKey = (s: LeaveStatus): TKey => `leave.statuses.${s}` as TKey;

export function localeOf(lang: string): string {
  return lang === 'af' ? 'af-ZA' : 'en-ZA';
}

/** "3 Mar" or "3 Mar → 7 Mar" (with the year when it is not this year). */
export function fmtLeaveRange(start: string, end: string, locale: string): string {
  const thisYear = new Date().getFullYear();
  const withYear = start.slice(0, 4) !== String(thisYear) || end.slice(0, 4) !== String(thisYear);
  const f = (s: string) =>
    parseDate(s)?.toLocaleDateString(locale, {
      day: 'numeric',
      month: 'short',
      ...(withYear ? { year: 'numeric' } : {}),
    }) ?? s;
  return start === end ? f(start) : `${f(start)} → ${f(end)}`;
}

/** 1, 1.5, 0.5 — no trailing ".0". */
export function fmtDays(n: number | null | undefined): string {
  if (n == null) return '—';
  return Number.isInteger(n) ? String(n) : n.toFixed(1);
}

/** "Jan is on leave during this task (3 Mar → 7 Mar)" — a warning only; leave never moves tasks. */
export function leaveWarningText(
  t: (key: TKey, vars?: Record<string, string | number>) => string,
  locale: string,
  name: string,
  list: WhosOut[],
): string {
  return t('leave.warnTask', {
    name,
    ranges: list.map((l) => fmtLeaveRange(l.start_date, l.end_date, locale)).join(', '),
  });
}
