import { useMemo } from 'react';
import { cn } from '@/lib/utils';
import { useI18n, useT } from '@/lib/i18n';
import { useLeaveBalances, useLeaveRequests } from '@/hooks/useLeave';
import type { LeaveRequest } from '@/types/db';
import { STATUS_CHIP, fmtDays, fmtLeaveRange, leaveStatusKey, leaveTypeKey, localeOf } from './leaveFormat';

// The lists under the Calendar: leave waiting for approval (leave managers)
// and my own leave with my balances for the year.

export function ApprovalsList({
  pending,
  myUserId,
  nameOf,
  onOpen,
}: {
  pending: LeaveRequest[];
  myUserId: string | undefined;
  nameOf: (id: string) => string;
  onOpen: (r: LeaveRequest) => void;
}) {
  const t = useT();
  const { lang } = useI18n();
  const locale = localeOf(lang);
  const list = useMemo(
    () => [...pending].sort((a, b) => a.start_date.localeCompare(b.start_date)),
    [pending],
  );

  return (
    <section>
      <h2 className="text-sm font-semibold mb-2">
        {t('leave.approvalsTitle')}
        {list.length > 0 && (
          <span className="ml-2 px-1.5 rounded-full bg-amber-500 text-white text-[10px] align-middle">{list.length}</span>
        )}
      </h2>
      {list.length === 0 ? (
        <Empty>{t('leave.noApprovals')}</Empty>
      ) : (
        <div className="border border-neutral-200 dark:border-neutral-800 rounded divide-y divide-neutral-100 dark:divide-neutral-800">
          {list.map((r) => (
            <button
              key={r.id}
              type="button"
              onClick={() => onOpen(r)}
              className="w-full px-3 py-2 flex items-center gap-3 text-sm text-left hover:bg-neutral-50 dark:hover:bg-neutral-800/50"
            >
              <span className="w-40 shrink-0 truncate font-medium">{nameOf(r.user_id)}</span>
              <span className="w-32 shrink-0 text-xs text-neutral-600 dark:text-neutral-300">{t(leaveTypeKey(r.leave_type))}</span>
              <span className="flex-1 tabular-nums text-neutral-600 dark:text-neutral-300">
                {fmtLeaveRange(r.start_date, r.end_date, locale)}
              </span>
              <span className="shrink-0 tabular-nums text-xs">{t('leave.nDays', { n: fmtDays(r.days) })}</span>
              {r.user_id === myUserId && (
                <span className="shrink-0 text-[10px] text-neutral-500">{t('leave.yours')}</span>
              )}
            </button>
          ))}
        </div>
      )}
    </section>
  );
}

export function MyLeave({
  orgId,
  myUserId,
  year,
  onOpen,
}: {
  orgId: string;
  myUserId: string;
  year: number;
  onOpen: (r: LeaveRequest) => void;
}) {
  const t = useT();
  const { lang } = useI18n();
  const locale = localeOf(lang);
  const { data: requests = [] } = useLeaveRequests(orgId, {
    userId: myUserId,
    from: `${year}-01-01`,
  });
  const { data: balances = [] } = useLeaveBalances(orgId, year, myUserId);
  const mine = balances.filter((b) => b.user_id === myUserId && (b.allowance != null || b.taken > 0 || b.pending > 0));

  return (
    <section className="space-y-3">
      <h2 className="text-sm font-semibold">{t('leave.myLeave', { year })}</h2>

      {mine.length > 0 && (
        <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-5 gap-2">
          {mine.map((b) => {
            const over = b.available != null && b.available < 0;
            return (
              <div key={b.leave_type} className="rounded border border-neutral-200 dark:border-neutral-800 px-3 py-2">
                <div className="text-[11px] text-neutral-500 dark:text-neutral-400 truncate">{t(leaveTypeKey(b.leave_type))}</div>
                <div className={cn('text-lg font-semibold tabular-nums', over && 'text-red-600 dark:text-red-400')}>
                  {b.available != null ? fmtDays(b.available) : fmtDays(b.taken)}
                </div>
                <div className="text-[10px] text-neutral-500 dark:text-neutral-400 leading-tight">
                  {b.available != null
                    ? t('leave.balanceLine', {
                        allowance: fmtDays(b.allowance),
                        carried: fmtDays(b.carried_in ?? 0),
                        taken: fmtDays(b.taken),
                        pending: fmtDays(b.pending),
                      })
                    : t('leave.takenOnly')}
                </div>
              </div>
            );
          })}
        </div>
      )}

      {requests.length === 0 ? (
        <Empty>{t('leave.noLeave')}</Empty>
      ) : (
        <div className="border border-neutral-200 dark:border-neutral-800 rounded divide-y divide-neutral-100 dark:divide-neutral-800">
          {[...requests]
            .sort((a, b) => b.start_date.localeCompare(a.start_date))
            .map((r) => (
              <button
                key={r.id}
                type="button"
                onClick={() => onOpen(r)}
                className={cn(
                  'w-full px-3 py-2 flex items-center gap-3 text-sm text-left hover:bg-neutral-50 dark:hover:bg-neutral-800/50',
                  (r.status === 'declined' || r.status === 'cancelled') && 'opacity-60',
                )}
              >
                <span className={cn('shrink-0 w-20 text-center px-1.5 py-0.5 rounded text-[10px]', STATUS_CHIP[r.status])}>
                  {t(leaveStatusKey(r.status))}
                </span>
                <span className="w-32 shrink-0 text-xs">{t(leaveTypeKey(r.leave_type))}</span>
                <span className="flex-1 tabular-nums text-neutral-600 dark:text-neutral-300">
                  {fmtLeaveRange(r.start_date, r.end_date, locale)}
                </span>
                <span className="shrink-0 tabular-nums text-xs">{t('leave.nDays', { n: fmtDays(r.days) })}</span>
              </button>
            ))}
        </div>
      )}
    </section>
  );
}

function Empty({ children }: { children: React.ReactNode }) {
  return (
    <div className="text-xs text-neutral-500 dark:text-neutral-400 py-4 text-center border border-dashed border-neutral-300 dark:border-neutral-700 rounded">
      {children}
    </div>
  );
}
