import { addDays, isoDow, parseDate, toDateString } from '@/components/gantt/ganttUtils';
import type { CalendarEvent, LeaveBalance, LeaveRequest, LeaveStatus, LeaveType } from '@/types/db';

// The Leave report (Reports → Leave): requests overlapping a period with the
// days that fall inside it, days per type, and the annual-leave balance of
// every calendar (leave) year the period touches.

export type PeriodMode = 'fy' | 'year' | 'range';

export interface Period {
  from: string;
  to: string;
}

/** The financial year that starts in `startYear`, e.g. 1 Mar 2026 – 28 Feb 2027. */
export function financialYear(startYear: number, startMonth: number): Period {
  const from = new Date(startYear, startMonth - 1, 1);
  const to = addDays(new Date(startYear + 1, startMonth - 1, 1), -1);
  return { from: toDateString(from), to: toDateString(to) };
}

/** The financial year a date falls in, as its start year. */
export function fyStartYearOf(d: Date, startMonth: number): number {
  return d.getMonth() + 1 >= startMonth ? d.getFullYear() : d.getFullYear() - 1;
}

export function yearsIn(p: Period): number[] {
  const a = Number(p.from.slice(0, 4));
  const b = Number(p.to.slice(0, 4));
  const out: number[] = [];
  for (let y = a; y <= b && out.length < 20; y++) out.push(y);
  return out;
}

/** Dates (YYYY-MM-DD) closed for the whole org: holidays and org closures. */
export function orgBlockedDates(events: CalendarEvent[]): Set<string> {
  const out = new Set<string>();
  for (const e of events) {
    if (e.project_id || (e.kind !== 'holiday' && e.kind !== 'closure')) continue;
    const s = parseDate(e.start_date);
    if (!s) continue;
    for (let d = s; toDateString(d) <= e.end_date; d = addDays(d, 1)) out.add(toDateString(d));
  }
  return out;
}

/** Mirrors leave_days() on the server. */
export function countLeaveDays(
  from: string,
  to: string,
  halfStart: boolean,
  halfEnd: boolean,
  workingDays: number[],
  blocked: Set<string>,
): number {
  const s = parseDate(from);
  if (!s || to < from) return 0;
  const wd = new Set(workingDays);
  let n = 0;
  let first = false;
  let last = false;
  for (let d = s; toDateString(d) <= to; d = addDays(d, 1)) {
    const ds = toDateString(d);
    if (wd.has(isoDow(d)) && !blocked.has(ds)) {
      n += 1;
      if (ds === from) first = true;
      if (ds === to) last = true;
    }
  }
  if (halfStart && first) n -= 0.5;
  if (halfEnd && last && !(from === to && halfStart)) n -= 0.5;
  return Math.max(n, 0);
}

/** The days of a request that fall inside the period. */
export function daysInPeriod(r: LeaveRequest, p: Period, workingDays: number[], blocked: Set<string>): number {
  if (r.end_date < p.from || r.start_date > p.to) return 0;
  if (r.start_date >= p.from && r.end_date <= p.to) return r.days;
  const from = r.start_date > p.from ? r.start_date : p.from;
  const to = r.end_date < p.to ? r.end_date : p.to;
  return countLeaveDays(
    from,
    to,
    r.half_start && r.start_date >= p.from,
    r.half_end && r.end_date <= p.to,
    workingDays,
    blocked,
  );
}

export interface ReportRequestRow {
  userId: string;
  type: LeaveType;
  start: string;
  end: string;
  days: number;
  daysInPeriod: number;
  status: LeaveStatus;
  decidedBy: string | null;
  note: string | null;
}

export interface ReportTotalRow {
  userId: string;
  type: LeaveType;
  approved: number;
  pending: number;
}

export interface ReportBalanceRow {
  userId: string;
  year: number;
  allowance: number | null;
  carried: number | null;
  taken: number;
  pending: number;
  available: number | null;
}

export interface LeaveReportData {
  requests: ReportRequestRow[];
  totals: ReportTotalRow[];
  balances: ReportBalanceRow[];
}

export function buildLeaveReport(
  requests: LeaveRequest[],
  balancesByYear: { year: number; rows: LeaveBalance[] }[],
  period: Period,
  workingDays: number[],
  blocked: Set<string>,
  userIds: Set<string> | null,
  nameOf: (id: string) => string,
): LeaveReportData {
  const keep = (id: string) => !userIds || userIds.has(id);
  const rows: ReportRequestRow[] = requests
    .filter((r) => keep(r.user_id) && r.end_date >= period.from && r.start_date <= period.to)
    .map((r) => ({
      userId: r.user_id,
      type: r.leave_type,
      start: r.start_date,
      end: r.end_date,
      days: r.days,
      daysInPeriod: daysInPeriod(r, period, workingDays, blocked),
      status: r.status,
      decidedBy: r.decided_by,
      note: r.note,
    }))
    .sort((a, b) => nameOf(a.userId).localeCompare(nameOf(b.userId)) || a.start.localeCompare(b.start));

  const totals = new Map<string, ReportTotalRow>();
  for (const r of rows) {
    if (r.status !== 'approved' && r.status !== 'pending') continue;
    const k = `${r.userId}:${r.type}`;
    const cur = totals.get(k) ?? { userId: r.userId, type: r.type, approved: 0, pending: 0 };
    if (r.status === 'approved') cur.approved += r.daysInPeriod;
    else cur.pending += r.daysInPeriod;
    totals.set(k, cur);
  }

  const balances: ReportBalanceRow[] = [];
  for (const { year, rows: bs } of balancesByYear) {
    for (const b of bs) {
      if (b.leave_type !== 'annual' || !keep(b.user_id)) continue;
      if (b.allowance == null && b.taken === 0 && b.pending === 0) continue;
      balances.push({
        userId: b.user_id,
        year,
        allowance: b.allowance,
        carried: b.carried_in,
        taken: b.taken,
        pending: b.pending,
        available: b.available,
      });
    }
  }
  balances.sort((a, b) => nameOf(a.userId).localeCompare(nameOf(b.userId)) || a.year - b.year);

  return {
    requests: rows,
    totals: [...totals.values()].sort(
      (a, b) => nameOf(a.userId).localeCompare(nameOf(b.userId)) || a.type.localeCompare(b.type),
    ),
    balances,
  };
}
