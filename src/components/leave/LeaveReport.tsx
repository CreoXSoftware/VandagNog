import { useCallback, useMemo, useState } from 'react';
import { Download } from 'lucide-react';
import { Button } from '@/components/ui/Button';
import { Input } from '@/components/ui/Input';
import { Select } from '@/components/ui/Select';
import { cn } from '@/lib/utils';
import { useI18n, useT } from '@/lib/i18n';
import { useCurrentOrg } from '@/lib/currentOrg';
import { displayName } from '@/lib/userDisplay';
import { slugify } from '@/lib/download';
import { useAuth } from '@/hooks/useAuth';
import { orgRoleAtLeast, useOrgMembers } from '@/hooks/useOrgs';
import { useOrgCalendarEvents } from '@/hooks/useCalendarEvents';
import {
  useIsLeaveManager,
  useLeaveBalancesForYears,
  useLeaveRequests,
  useOrgLeaveSettings,
} from '@/hooks/useLeave';
import {
  buildLeaveReport,
  financialYear,
  fyStartYearOf,
  orgBlockedDates,
  yearsIn,
  type Period,
  type PeriodMode,
} from '@/lib/leaveReport';
import { exportLeaveCSV, exportLeaveExcel, exportLeavePDF, type LeaveExport } from '@/lib/exporters/leaveExports';
import { STATUS_CHIP, fmtDays, fmtLeaveRange, leaveStatusKey, leaveTypeKey, localeOf } from './leaveFormat';
import type { LeaveStatus } from '@/types/db';

// Reports → Leave: one person's or everyone's leave over a date range, a
// calendar year or a financial year. Leave managers pick anyone; a member
// gets only their own report (the server returns nothing else to them).

export function LeaveReport() {
  const t = useT();
  const { lang } = useI18n();
  const locale = localeOf(lang);
  const { org } = useCurrentOrg();
  const { user } = useAuth();
  const myId = user?.id;
  const isAdmin = orgRoleAtLeast(org.my_role, 'admin');
  const enabled = !org.is_personal && orgRoleAtLeast(org.my_role, 'member');
  const isManager = useIsLeaveManager(enabled ? org.id : undefined, isAdmin, myId);
  const { data: settings } = useOrgLeaveSettings(enabled ? org.id : undefined);
  const fyMonth = settings?.financial_year_start_month ?? 3;
  const workingDays = useMemo(() => settings?.working_days ?? [1, 2, 3, 4, 5], [settings]);
  const { data: people = [] } = useOrgMembers(enabled ? org.id : undefined);
  const members = useMemo(
    () => people.filter((p) => p.role !== 'guest').sort((a, b) => displayName(a).localeCompare(displayName(b))),
    [people],
  );
  const nameById = useMemo(() => new Map(people.map((p) => [p.user_id, displayName(p)])), [people]);
  const nameOf = useCallback((id: string | null | undefined) => (id ? nameById.get(id) ?? '—' : '—'), [nameById]);

  const now = new Date();
  const [mode, setMode] = useState<PeriodMode>('fy');
  const [year, setYear] = useState(now.getFullYear());
  const [fyYear, setFyYear] = useState(() => fyStartYearOf(now, 3));
  const [from, setFrom] = useState(`${now.getFullYear()}-01-01`);
  const [to, setTo] = useState(`${now.getFullYear()}-12-31`);
  const [person, setPerson] = useState<string>('');
  const [includeClosed, setIncludeClosed] = useState(false);

  const who = isManager ? person : myId ?? '';

  const period: Period = useMemo(() => {
    if (mode === 'fy') return financialYear(fyYear, fyMonth);
    if (mode === 'year') return { from: `${year}-01-01`, to: `${year}-12-31` };
    return from <= to ? { from, to } : { from: to, to: from };
  }, [mode, fyYear, fyMonth, year, from, to]);
  const years = useMemo(() => yearsIn(period), [period]);

  const statuses: LeaveStatus[] | undefined = includeClosed ? undefined : ['approved', 'pending'];
  const { data: requests = [], isLoading } = useLeaveRequests(enabled ? org.id : undefined, {
    userId: who || undefined,
    status: statuses,
    from: period.from,
    to: period.to,
  });
  const { data: events = [] } = useOrgCalendarEvents(enabled ? org.id : undefined, period.from, period.to);
  const blocked = useMemo(() => orgBlockedDates(events), [events]);
  const { data: balancesByYear } = useLeaveBalancesForYears(enabled ? org.id : undefined, years, who || null);

  const report = useMemo(
    () =>
      buildLeaveReport(
        requests,
        balancesByYear,
        period,
        workingDays,
        blocked,
        who ? new Set([who]) : null,
        (id) => nameOf(id),
      ),
    [requests, balancesByYear, period, workingDays, blocked, who, nameOf],
  );

  const fyLabel = (y: number) => {
    const p = financialYear(y, fyMonth);
    const f = (s: string) => new Date(s + 'T00:00:00').toLocaleDateString(locale, { month: 'short', year: 'numeric' });
    return `${f(p.from)} – ${f(p.to)}`;
  };
  const periodLabel =
    mode === 'fy' ? t('reports.leave.fyLabel', { range: fyLabel(fyYear) }) : mode === 'year' ? String(year) : `${period.from} → ${period.to}`;

  const exportData: LeaveExport = useMemo(() => {
    const typeName = (k: Parameters<typeof leaveTypeKey>[0]) => t(leaveTypeKey(k));
    return {
      title: t('reports.leave.pdfTitle', { org: org.name }),
      meta: [
        `${t('reports.leave.period')}: ${periodLabel} (${period.from} → ${period.to})`,
        `${t('reports.leave.person')}: ${who ? nameOf(who) : t('reports.leave.everyone')}`,
        includeClosed ? t('reports.leave.includeClosed') : t('reports.leave.closedHidden'),
      ],
      fileBase: `leave-report_${who ? slugify(nameOf(who)) + '_' : ''}${period.from}_${period.to}`,
      sections: [
        {
          title: t('reports.leave.daysPerType'),
          columns: [t('reports.leave.person'), t('leave.type'), t('reports.leave.taken'), t('reports.leave.pending')],
          rows: report.totals.map((r) => [nameOf(r.userId), typeName(r.type), r.approved, r.pending]),
          numeric: [2, 3],
        },
        {
          title: t('reports.leave.requests'),
          columns: [
            t('reports.leave.person'),
            t('leave.type'),
            t('leave.start'),
            t('leave.end'),
            t('reports.leave.daysInPeriod'),
            t('reports.leave.daysTotal'),
            t('reports.leave.status'),
            t('reports.leave.decidedBy'),
            t('leave.note'),
          ],
          rows: report.requests.map((r) => [
            nameOf(r.userId),
            typeName(r.type),
            r.start,
            r.end,
            r.daysInPeriod,
            r.days,
            t(leaveStatusKey(r.status)),
            r.decidedBy ? nameOf(r.decidedBy) : '',
            r.note ?? '',
          ]),
          numeric: [4, 5],
        },
        {
          title: t('reports.leave.balances'),
          columns: [
            t('reports.leave.person'),
            t('reports.leave.leaveYear'),
            t('leave.allowances.allowance'),
            t('leave.allowances.carried'),
            t('reports.leave.taken'),
            t('reports.leave.pending'),
            t('leave.allowances.available'),
          ],
          rows: report.balances.map((b) => [
            nameOf(b.userId),
            b.year,
            b.allowance ?? '',
            b.carried ?? '',
            b.taken,
            b.pending,
            b.available ?? '',
          ]),
          numeric: [1, 2, 3, 4, 5, 6],
        },
      ],
    };
  }, [t, org.name, periodLabel, period, who, nameOf, includeClosed, report]);

  if (!enabled) {
    return (
      <div className="text-sm text-neutral-500 dark:text-neutral-400 py-10 text-center">{t('reports.leave.notAvailable')}</div>
    );
  }

  const fyOptions = Array.from({ length: 8 }, (_, i) => fyStartYearOf(now, fyMonth) + 1 - i);
  const yearOptions = Array.from({ length: 8 }, (_, i) => now.getFullYear() + 1 - i);
  const empty = report.requests.length === 0 && report.balances.length === 0;
  const th = 'text-left font-medium px-2 py-1.5';
  const thr = 'text-right font-medium px-2 py-1.5';
  const td = 'px-2 py-1.5';
  const tdr = 'px-2 py-1.5 text-right tabular-nums';

  return (
    <div className="space-y-4">
      <div className="rounded-lg border border-neutral-200 dark:border-neutral-800 bg-white dark:bg-neutral-900 p-4 space-y-4">
        <div className="grid grid-cols-1 sm:grid-cols-2 md:grid-cols-4 gap-3">
          <Field label={t('reports.leave.period')}>
            <Select value={mode} onChange={(e) => setMode(e.target.value as PeriodMode)}>
              <option value="fy">{t('reports.leave.modeFy')}</option>
              <option value="year">{t('reports.leave.modeYear')}</option>
              <option value="range">{t('reports.leave.modeRange')}</option>
            </Select>
          </Field>
          {mode === 'fy' && (
            <Field label={t('reports.leave.modeFy')}>
              <Select value={fyYear} onChange={(e) => setFyYear(Number(e.target.value))}>
                {fyOptions.map((y) => (
                  <option key={y} value={y}>{fyLabel(y)}</option>
                ))}
              </Select>
            </Field>
          )}
          {mode === 'year' && (
            <Field label={t('reports.leave.modeYear')}>
              <Select value={year} onChange={(e) => setYear(Number(e.target.value))}>
                {yearOptions.map((y) => (
                  <option key={y} value={y}>{y}</option>
                ))}
              </Select>
            </Field>
          )}
          {mode === 'range' && (
            <>
              <Field label={t('tracker.from')}>
                <Input type="date" value={from} onChange={(e) => setFrom(e.target.value)} />
              </Field>
              <Field label={t('tracker.to')}>
                <Input type="date" value={to} onChange={(e) => setTo(e.target.value)} />
              </Field>
            </>
          )}
          <Field label={t('reports.leave.person')}>
            {isManager ? (
              <Select value={person} onChange={(e) => setPerson(e.target.value)}>
                <option value="">{t('reports.leave.everyone')}</option>
                {members.map((p) => (
                  <option key={p.user_id} value={p.user_id}>{displayName(p)}</option>
                ))}
              </Select>
            ) : (
              <Select value={myId} disabled>
                <option value={myId}>{nameOf(myId)}</option>
              </Select>
            )}
          </Field>
        </div>
        <div className="flex flex-wrap items-center gap-3 pt-2 border-t border-neutral-200 dark:border-neutral-800">
          <label className="inline-flex items-center gap-1.5 text-xs text-neutral-700 dark:text-neutral-300">
            <input type="checkbox" checked={includeClosed} onChange={(e) => setIncludeClosed(e.target.checked)} />
            {t('reports.leave.includeClosed')}
          </label>
          <span className="text-xs text-neutral-500 dark:text-neutral-400">
            {period.from} → {period.to}
          </span>
          <div className="flex-1" />
          <Button variant="outline" onClick={() => exportLeaveCSV(exportData)} disabled={empty}>
            <Download size={14} /> CSV
          </Button>
          <Button variant="outline" onClick={() => exportLeaveExcel(exportData)} disabled={empty}>
            <Download size={14} /> Excel
          </Button>
          <Button variant="outline" onClick={() => exportLeavePDF(exportData)} disabled={empty}>
            <Download size={14} /> PDF
          </Button>
        </div>
      </div>

      {isLoading ? (
        <div className="text-sm text-neutral-500 dark:text-neutral-400">{t('common.loading')}</div>
      ) : empty ? (
        <div className="text-center text-sm text-neutral-500 dark:text-neutral-400 py-10">{t('reports.leave.none')}</div>
      ) : (
        <>
          <Card title={t('reports.leave.daysPerType')}>
            <table className="w-full text-xs">
              <thead className="text-neutral-500 dark:text-neutral-400 bg-neutral-50 dark:bg-neutral-950">
                <tr>
                  <th className={th}>{t('reports.leave.person')}</th>
                  <th className={th}>{t('leave.type')}</th>
                  <th className={thr}>{t('reports.leave.taken')}</th>
                  <th className={thr}>{t('reports.leave.pending')}</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-neutral-100 dark:divide-neutral-800">
                {report.totals.map((r) => (
                  <tr key={`${r.userId}:${r.type}`}>
                    <td className={td}>{nameOf(r.userId)}</td>
                    <td className={td}>{t(leaveTypeKey(r.type))}</td>
                    <td className={tdr}>{fmtDays(r.approved)}</td>
                    <td className={tdr}>{r.pending ? fmtDays(r.pending) : ''}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </Card>

          <Card title={t('reports.leave.balances')} hint={t('reports.leave.balancesHint')}>
            <table className="w-full text-xs">
              <thead className="text-neutral-500 dark:text-neutral-400 bg-neutral-50 dark:bg-neutral-950">
                <tr>
                  <th className={th}>{t('reports.leave.person')}</th>
                  <th className={th}>{t('reports.leave.leaveYear')}</th>
                  <th className={thr}>{t('leave.allowances.allowance')}</th>
                  <th className={thr}>{t('leave.allowances.carried')}</th>
                  <th className={thr}>{t('reports.leave.taken')}</th>
                  <th className={thr}>{t('reports.leave.pending')}</th>
                  <th className={thr}>{t('leave.allowances.available')}</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-neutral-100 dark:divide-neutral-800">
                {report.balances.map((b) => (
                  <tr key={`${b.userId}:${b.year}`}>
                    <td className={td}>{nameOf(b.userId)}</td>
                    <td className={td}>{b.year}</td>
                    <td className={tdr}>{fmtDays(b.allowance)}</td>
                    <td className={tdr}>{fmtDays(b.carried)}</td>
                    <td className={tdr}>{fmtDays(b.taken)}</td>
                    <td className={tdr}>{b.pending ? fmtDays(b.pending) : ''}</td>
                    <td className={cn(tdr, 'font-medium', b.available != null && b.available < 0 && 'text-red-600 dark:text-red-400')}>
                      {fmtDays(b.available)}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </Card>

          <Card title={t('reports.leave.requests')}>
            <table className="w-full text-xs">
              <thead className="text-neutral-500 dark:text-neutral-400 bg-neutral-50 dark:bg-neutral-950">
                <tr>
                  <th className={th}>{t('reports.leave.person')}</th>
                  <th className={th}>{t('leave.type')}</th>
                  <th className={th}>{t('leave.dates')}</th>
                  <th className={thr}>{t('reports.leave.daysInPeriod')}</th>
                  <th className={th}>{t('reports.leave.status')}</th>
                  <th className={th}>{t('reports.leave.decidedBy')}</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-neutral-100 dark:divide-neutral-800">
                {report.requests.map((r, i) => (
                  <tr key={i} className={cn((r.status === 'declined' || r.status === 'cancelled') && 'opacity-60')}>
                    <td className={td}>{nameOf(r.userId)}</td>
                    <td className={td}>{t(leaveTypeKey(r.type))}</td>
                    <td className={cn(td, 'tabular-nums')}>{fmtLeaveRange(r.start, r.end, locale)}</td>
                    <td className={tdr}>
                      {fmtDays(r.daysInPeriod)}
                      {r.daysInPeriod !== r.days && <span className="text-neutral-400"> / {fmtDays(r.days)}</span>}
                    </td>
                    <td className={td}>
                      <span className={cn('px-1.5 py-0.5 rounded text-[10px]', STATUS_CHIP[r.status])}>
                        {t(leaveStatusKey(r.status))}
                      </span>
                    </td>
                    <td className={td}>{r.decidedBy ? nameOf(r.decidedBy) : ''}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </Card>
        </>
      )}
    </div>
  );
}

function Field({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div className="flex flex-col gap-1 min-w-0">
      <label className="text-xs font-medium text-neutral-500 dark:text-neutral-400">{label}</label>
      <div className="[&>select]:w-full [&>input]:w-full">{children}</div>
    </div>
  );
}

function Card({ title, hint, children }: { title: string; hint?: string; children: React.ReactNode }) {
  return (
    <section>
      <h2 className="text-sm font-semibold">{title}</h2>
      {hint && <p className="text-[11px] text-neutral-500 dark:text-neutral-400 mb-1">{hint}</p>}
      <div className="mt-1 rounded-lg border border-neutral-200 dark:border-neutral-800 bg-white dark:bg-neutral-900 overflow-x-auto">
        {children}
      </div>
    </section>
  );
}
