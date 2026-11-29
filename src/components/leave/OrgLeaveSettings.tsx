import { useMemo, useState } from 'react';
import { toast } from 'sonner';
import { ChevronLeft, ChevronRight } from 'lucide-react';
import { Button } from '@/components/ui/Button';
import { Select } from '@/components/ui/Select';
import { cn } from '@/lib/utils';
import { useI18n, useT } from '@/lib/i18n';
import { displayName } from '@/lib/userDisplay';
import { addDays } from '@/components/gantt/ganttUtils';
import {
  useLeaveAllowances,
  useLeaveBalances,
  useOrgLeaveSettings,
  useSetLeaveAllowance,
  useSetOrgLeaveSettings,
} from '@/hooks/useLeave';
import { LEAVE_TYPES, type LeaveType, type OrgLeaveSettings, type OrgMember, type Organization } from '@/types/db';
import { fmtDays, leaveTypeKey, localeOf } from './leaveFormat';

// Org page, owners/admins: who approves leave, which weekdays count as leave
// days, when the financial year starts, and each person's yearly allowances.

export function OrgLeaveSection({ org, people }: { org: Organization; people: OrgMember[] }) {
  const t = useT();
  return (
    <div className="space-y-4">
      <div>
        <h2 className="text-base font-semibold">{t('leave.settings.heading')}</h2>
        <div className="text-xs text-neutral-500 dark:text-neutral-400">{t('leave.settings.hint')}</div>
      </div>
      <SettingsCard org={org} people={people} />
      <AllowancesCard org={org} people={people} />
    </div>
  );
}

function SettingsCard({ org, people }: { org: Organization; people: OrgMember[] }) {
  const t = useT();
  const { data: settings, isLoading } = useOrgLeaveSettings(org.id);
  if (isLoading) return <Card><div className="text-xs text-neutral-500">{t('common.loading')}</div></Card>;
  if (!settings) return <Card><div className="text-xs text-neutral-500">{t('leave.settings.notReady')}</div></Card>;
  return <SettingsForm key={JSON.stringify(settings)} org={org} people={people} settings={settings} />;
}

function SettingsForm({ org, people, settings }: { org: Organization; people: OrgMember[]; settings: OrgLeaveSettings }) {
  const t = useT();
  const { lang } = useI18n();
  const locale = localeOf(lang);
  const save = useSetOrgLeaveSettings();
  const [approver, setApprover] = useState<string>(settings.leave_approver_id ?? '');
  const [days, setDays] = useState<number[]>(settings.working_days);
  const [fy, setFy] = useState(settings.financial_year_start_month);

  const managers = people
    .filter((p) => p.role === 'owner' || p.role === 'admin')
    .sort((a, b) => displayName(a).localeCompare(displayName(b)));

  const dirty =
    ((settings.leave_approver_id ?? '') !== approver ||
      settings.financial_year_start_month !== fy ||
      [...settings.working_days].sort().join() !== [...days].sort().join());

  const dowNames = useMemo(() => {
    const ref = new Date(2024, 0, 1); // Monday
    return Array.from({ length: 7 }, (_, i) => addDays(ref, i).toLocaleDateString(locale, { weekday: 'short' }));
  }, [locale]);
  const monthNames = useMemo(
    () => Array.from({ length: 12 }, (_, i) => new Date(2024, i, 1).toLocaleDateString(locale, { month: 'long' })),
    [locale],
  );

  function submit() {
    if (days.length === 0) return toast.error(t('leave.settings.needDays'));
    save.mutate(
      { orgId: org.id, approverId: approver || null, workingDays: days, fyStartMonth: fy },
      {
        onSuccess: () => toast.success(t('leave.settings.saved_toast')),
        onError: (e) => toast.error((e as Error).message),
      },
    );
  }

  const label = 'block text-xs font-medium text-neutral-600 dark:text-neutral-300 mb-1';

  return (
    <Card>
      <div className="grid sm:grid-cols-2 gap-4">
        <div>
          <label className={label}>{t('leave.settings.approver')}</label>
          <Select value={approver} onChange={(e) => setApprover(e.target.value)} className="w-full">
            <option value="">{t('leave.settings.approverNone')}</option>
            {managers.map((m) => (
              <option key={m.user_id} value={m.user_id}>{displayName(m)}</option>
            ))}
          </Select>
          <p className="text-[11px] text-neutral-500 dark:text-neutral-400 mt-1">{t('leave.settings.approverHint')}</p>
        </div>
        <div>
          <label className={label}>{t('leave.settings.fyStart')}</label>
          <Select value={fy} onChange={(e) => setFy(Number(e.target.value))} className="w-full">
            {monthNames.map((m, i) => (
              <option key={i + 1} value={i + 1}>{m}</option>
            ))}
          </Select>
          <p className="text-[11px] text-neutral-500 dark:text-neutral-400 mt-1">{t('leave.settings.fyHint')}</p>
        </div>
        <div className="sm:col-span-2">
          <label className={label}>{t('leave.settings.workingDays')}</label>
          <div className="flex flex-wrap gap-1">
            {dowNames.map((n, i) => {
              const d = i + 1;
              const on = days.includes(d);
              return (
                <button
                  key={d}
                  type="button"
                  aria-pressed={on}
                  onClick={() => setDays((cur) => (on ? cur.filter((x) => x !== d) : [...cur, d].sort()))}
                  className={cn(
                    'w-11 h-7 rounded text-xs border',
                    on
                      ? 'bg-neutral-900 text-white border-transparent dark:bg-neutral-100 dark:text-neutral-900'
                      : 'border-neutral-300 dark:border-neutral-700 text-neutral-500',
                  )}
                >
                  {n}
                </button>
              );
            })}
          </div>
          <p className="text-[11px] text-neutral-500 dark:text-neutral-400 mt-1">{t('leave.settings.workingDaysHint')}</p>
        </div>
      </div>
      <div className="flex justify-end mt-3">
        <Button size="sm" onClick={submit} disabled={!dirty || save.isPending}>
          {save.isPending ? t('common.saving') : t('common.save')}
        </Button>
      </div>
    </Card>
  );
}

function AllowancesCard({ org, people }: { org: Organization; people: OrgMember[] }) {
  const t = useT();
  const [year, setYear] = useState(() => new Date().getFullYear());
  const { data: allowances = [] } = useLeaveAllowances(org.id, year);
  const { data: balances = [] } = useLeaveBalances(org.id, year);
  const setAllowance = useSetLeaveAllowance();

  const members = useMemo(
    () => people.filter((p) => p.role !== 'guest').sort((a, b) => displayName(a).localeCompare(displayName(b))),
    [people],
  );

  // Per person and type: this year's own value, else the latest earlier one.
  const effective = useMemo(() => {
    const m = new Map<string, { days: number; year: number }>();
    for (const a of allowances) {
      if (a.year > year) continue;
      const k = `${a.user_id}:${a.leave_type}`;
      const cur = m.get(k);
      if (!cur || a.year > cur.year) m.set(k, { days: a.days, year: a.year });
    }
    return m;
  }, [allowances, year]);

  const annual = useMemo(
    () => new Map(balances.filter((b) => b.leave_type === 'annual').map((b) => [b.user_id, b])),
    [balances],
  );

  function commit(userId: string, type: LeaveType, raw: string) {
    const cur = effective.get(`${userId}:${type}`);
    const trimmed = raw.trim().replace(',', '.');
    const days = trimmed === '' ? null : Number(trimmed);
    if (days != null && (!Number.isFinite(days) || days < 0 || days > 366)) {
      toast.error(t('leave.allowances.bad'));
      return;
    }
    // Unchanged: nothing to write (a blank over an inherited value stays inherited).
    if (days == null && (!cur || cur.year !== year)) return;
    if (days != null && cur && cur.days === days && cur.year === year) return;
    setAllowance.mutate(
      { orgId: org.id, userId, year, type, days },
      { onError: (e) => toast.error((e as Error).message) },
    );
  }

  return (
    <Card>
      <div className="flex items-center gap-2 mb-1">
        <h3 className="text-sm font-semibold flex-1">{t('leave.allowances.heading')}</h3>
        <button onClick={() => setYear((y) => y - 1)} className="p-1 rounded hover:bg-neutral-100 dark:hover:bg-neutral-800" aria-label={t('calendar.prev')}>
          <ChevronLeft size={14} />
        </button>
        <span className="text-sm tabular-nums font-medium">{year}</span>
        <button onClick={() => setYear((y) => y + 1)} className="p-1 rounded hover:bg-neutral-100 dark:hover:bg-neutral-800" aria-label={t('calendar.next')}>
          <ChevronRight size={14} />
        </button>
      </div>
      <p className="text-[11px] text-neutral-500 dark:text-neutral-400 mb-3">{t('leave.allowances.hint')}</p>
      <div className="overflow-x-auto">
        <table className="w-full text-xs">
          <thead>
            <tr className="text-neutral-500 dark:text-neutral-400 text-left">
              <th className="font-medium py-1 pr-2">{t('leave.team.person')}</th>
              {LEAVE_TYPES.map((k) => (
                <th key={k} className="font-medium py-1 px-1 w-20">{t(leaveTypeKey(k))}</th>
              ))}
              <th className="font-medium py-1 px-1 w-20 text-right">{t('leave.allowances.carried')}</th>
              <th className="font-medium py-1 pl-1 w-20 text-right">{t('leave.allowances.available')}</th>
            </tr>
          </thead>
          <tbody>
            {members.map((p) => {
              const b = annual.get(p.user_id);
              return (
                <tr key={p.user_id} className="border-t border-neutral-100 dark:border-neutral-800">
                  <td className="py-1 pr-2 truncate max-w-[180px]">{displayName(p)}</td>
                  {LEAVE_TYPES.map((k) => {
                    const cur = effective.get(`${p.user_id}:${k}`);
                    const inherited = !!cur && cur.year !== year;
                    return (
                      <td key={k} className="py-1 px-1">
                        <input
                          key={`${year}:${cur?.year}:${cur?.days}`}
                          defaultValue={cur && !inherited ? String(cur.days) : ''}
                          placeholder={inherited ? `${fmtDays(cur!.days)}` : '—'}
                          title={inherited ? t('leave.allowances.inherited', { year: cur!.year }) : undefined}
                          inputMode="decimal"
                          onBlur={(e) => commit(p.user_id, k, e.target.value)}
                          onKeyDown={(e) => {
                            if (e.key === 'Enter') (e.target as HTMLInputElement).blur();
                          }}
                          className="w-16 h-7 rounded border border-neutral-300 dark:border-neutral-700 bg-white dark:bg-neutral-900 px-1.5 text-right tabular-nums placeholder:text-neutral-400 placeholder:italic"
                        />
                      </td>
                    );
                  })}
                  <td className="py-1 px-1 text-right tabular-nums text-neutral-600 dark:text-neutral-300">
                    {b?.carried_in != null ? fmtDays(b.carried_in) : '—'}
                  </td>
                  <td
                    className={cn(
                      'py-1 pl-1 text-right tabular-nums font-medium',
                      b?.available != null && b.available < 0 && 'text-red-600 dark:text-red-400',
                    )}
                  >
                    {b?.available != null ? fmtDays(b.available) : '—'}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
    </Card>
  );
}

function Card({ children }: { children: React.ReactNode }) {
  return (
    <div className="border border-neutral-200 dark:border-neutral-800 rounded-lg bg-white dark:bg-neutral-900 p-4">
      {children}
    </div>
  );
}
