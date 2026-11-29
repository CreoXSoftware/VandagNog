import { useState } from 'react';
import { toast } from 'sonner';
import { Link } from '@tanstack/react-router';
import { AlertTriangle, Check, X } from 'lucide-react';
import { Dialog, DialogContent } from '@/components/ui/Dialog';
import { Button } from '@/components/ui/Button';
import { Input } from '@/components/ui/Input';
import { cn } from '@/lib/utils';
import { useI18n, useT } from '@/lib/i18n';
import {
  useAssigneeTasksInRange,
  useCancelLeave,
  useDecideLeave,
  useLeaveBalances,
  useLeaveRequest,
} from '@/hooks/useLeave';
import type { LeaveRequest, WhosOut } from '@/types/db';
import { STATUS_CHIP, fmtDays, fmtLeaveRange, leaveStatusKey, leaveTypeKey, localeOf } from './leaveFormat';

interface Props {
  /** The request to show; null closes the dialog. */
  leaveId: string | null;
  /** What org_whos_out gave, for people who cannot read the request itself. */
  fallback?: WhosOut | null;
  onClose: () => void;
  orgId: string;
  myUserId: string;
  isManager: boolean;
  nameOf: (userId: string | null | undefined) => string;
}

// One leave request: details, and the actions I may take on it — approve or
// decline (leave managers, not on their own), cancel (the person or a manager).
export function LeaveDetailDialog(props: Props) {
  const t = useT();
  return (
    <Dialog open={!!props.leaveId} onOpenChange={(v) => !v && props.onClose()}>
      {props.leaveId && (
        <DialogContent title={t('leave.detailTitle')} className="w-[520px]">
          <Detail key={props.leaveId} {...props} leaveId={props.leaveId} />
        </DialogContent>
      )}
    </Dialog>
  );
}

function Detail({ leaveId, fallback, onClose, orgId, myUserId, isManager, nameOf }: Props & { leaveId: string }) {
  const t = useT();
  const { lang } = useI18n();
  const locale = localeOf(lang);
  const { data: full, isLoading } = useLeaveRequest(leaveId);
  // The fields both shapes share; type and note may be hidden (null).
  const r: (Omit<WhosOut, 'status'> & { status: LeaveRequest['status'] }) | null =
    full ?? (fallback && fallback.id === leaveId ? fallback : null);

  const decide = useDecideLeave();
  const cancel = useCancelLeave();
  const [note, setNote] = useState('');

  const own = r?.user_id === myUserId;
  const canDecide = !!full && isManager && !own && full.status === 'pending';
  const canCancel = !!full && (own || isManager) && (full.status === 'pending' || full.status === 'approved');

  const year = Number((r?.start_date ?? '2000').slice(0, 4));
  const { data: balances = [] } = useLeaveBalances(orgId, year, r?.user_id, canDecide);
  const balance = full ? balances.find((b) => b.user_id === full.user_id && b.leave_type === full.leave_type) : undefined;
  const { data: tasks = [] } = useAssigneeTasksInRange(
    canDecide ? orgId : undefined,
    r?.user_id,
    r?.start_date,
    r?.end_date,
  );

  if (isLoading && !r) return <div className="text-sm text-neutral-500">{t('common.loading')}</div>;
  if (!r) return <div className="text-sm text-neutral-500">{t('leave.notFound')}</div>;

  const busy = decide.isPending || cancel.isPending;
  const onError = (e: unknown) => toast.error((e as Error).message);

  function doDecide(approve: boolean) {
    decide.mutate(
      { id: leaveId, approve, note: note.trim() || null },
      {
        onSuccess: () => {
          toast.success(t(approve ? 'leave.approved_toast' : 'leave.declined_toast'));
          onClose();
        },
        onError,
      },
    );
  }

  function doCancel() {
    if (!confirm(t('leave.cancelConfirm'))) return;
    cancel.mutate(
      { id: leaveId, note: note.trim() || null },
      {
        onSuccess: () => {
          toast.success(t('leave.cancelled_toast'));
          onClose();
        },
        onError,
      },
    );
  }

  const status = r.status;
  const halfBits = [
    r.half_start ? (r.start_date === r.end_date ? t('leave.halfDay') : t('leave.halfStart')) : null,
    r.half_end && r.start_date !== r.end_date ? t('leave.halfEnd') : null,
  ].filter(Boolean);
  const afterThis = balance?.available != null && full?.status === 'pending' ? balance.available : null;

  const row = 'flex gap-3 text-sm';
  const k = 'w-28 shrink-0 text-xs text-neutral-500 dark:text-neutral-400 pt-0.5';

  return (
    <div className="space-y-3">
      <div className="flex items-center gap-2">
        <span className="text-base font-medium flex-1 truncate">{nameOf(r.user_id)}</span>
        <span className={cn('px-1.5 py-0.5 rounded text-[11px]', STATUS_CHIP[status])}>
          {t(leaveStatusKey(status))}
        </span>
      </div>

      <div className="space-y-1.5">
        {r.leave_type && (
          <div className={row}>
            <span className={k}>{t('leave.type')}</span>
            <span>{t(leaveTypeKey(r.leave_type))}</span>
          </div>
        )}
        <div className={row}>
          <span className={k}>{t('leave.dates')}</span>
          <span>
            {fmtLeaveRange(r.start_date, r.end_date, locale)}
            {halfBits.length > 0 && <span className="text-neutral-500"> · {halfBits.join(', ')}</span>}
          </span>
        </div>
        <div className={row}>
          <span className={k}>{t('leave.daysCounted')}</span>
          <span className="tabular-nums">{fmtDays(r.days)}</span>
        </div>
        {r.note && (
          <div className={row}>
            <span className={k}>{t('leave.note')}</span>
            <span className="whitespace-pre-wrap">{r.note}</span>
          </div>
        )}
        {full && full.created_by && full.created_by !== full.user_id && (
          <div className={row}>
            <span className={k}>{t('leave.recordedBy')}</span>
            <span>{nameOf(full.created_by)}</span>
          </div>
        )}
        {full?.decided_by && full.status !== 'pending' && (
          <div className={row}>
            <span className={k}>{t(full.status === 'declined' ? 'leave.declinedBy' : 'leave.approvedBy')}</span>
            <span>
              {nameOf(full.decided_by)}
              {full.decided_at && (
                <span className="text-neutral-500"> · {new Date(full.decided_at).toLocaleDateString(locale)}</span>
              )}
            </span>
          </div>
        )}
        {full?.cancelled_by && (
          <div className={row}>
            <span className={k}>{t('leave.cancelledBy')}</span>
            <span>{nameOf(full.cancelled_by)}</span>
          </div>
        )}
        {full?.decision_note && (
          <div className={row}>
            <span className={k}>{t('leave.decisionNote')}</span>
            <span className="whitespace-pre-wrap">{full.decision_note}</span>
          </div>
        )}
      </div>

      {canDecide && (
        <div className="space-y-2 border-t border-neutral-200 dark:border-neutral-800 pt-3">
          {balance && balance.available != null && (
            <div className={cn('text-xs', afterThis != null && afterThis < 0 ? 'text-red-600 dark:text-red-400 font-medium' : 'text-neutral-600 dark:text-neutral-300')}>
              {t('leave.balanceAfterApproval', { n: fmtDays(afterThis), year })}
            </div>
          )}
          <div>
            <div className="text-xs font-medium mb-1">
              {tasks.length === 0 ? t('leave.conflictsNone') : t('leave.conflicts', { n: tasks.length })}
            </div>
            {tasks.length > 0 && (
              <ul className="max-h-40 overflow-auto rounded border border-amber-200 dark:border-amber-900 bg-amber-50/60 dark:bg-amber-950/30 divide-y divide-amber-100 dark:divide-amber-900/60">
                {tasks.map((x) => (
                  <li key={x.id} className="px-2 py-1 text-xs flex gap-2">
                    <AlertTriangle size={12} className="text-amber-600 shrink-0 mt-0.5" />
                    <Link
                      to="/projects/$projectId"
                      params={{ projectId: x.project_id }}
                      search={{ item: x.id, view: 'gantt' }}
                      className="flex-1 truncate hover:underline"
                      onClick={onClose}
                    >
                      <span className="text-neutral-500">{x.project_name} › </span>
                      {x.name}
                    </Link>
                    <span className="shrink-0 tabular-nums text-neutral-500">
                      {fmtLeaveRange(x.start_date, x.end_date, locale)}
                    </span>
                  </li>
                ))}
              </ul>
            )}
            <p className="text-[11px] text-neutral-500 dark:text-neutral-400 mt-1">{t('leave.conflictsHint')}</p>
          </div>
        </div>
      )}

      {(canDecide || canCancel) && (
        <div className="space-y-2 border-t border-neutral-200 dark:border-neutral-800 pt-3">
          <Input
            value={note}
            onChange={(e) => setNote(e.target.value)}
            maxLength={1000}
            placeholder={canDecide ? t('leave.decisionNotePlaceholder') : t('leave.cancelNotePlaceholder')}
          />
          <div className="flex items-center gap-2">
            {canCancel && (
              <Button variant="ghost" size="sm" onClick={doCancel} disabled={busy} className="text-red-600 dark:text-red-400">
                {t('leave.cancelLeave')}
              </Button>
            )}
            <div className="flex-1" />
            {canDecide && (
              <>
                <Button variant="outline" size="sm" onClick={() => doDecide(false)} disabled={busy}>
                  <X size={12} /> {t('leave.decline')}
                </Button>
                <Button size="sm" onClick={() => doDecide(true)} disabled={busy}>
                  <Check size={12} /> {t('leave.approve')}
                </Button>
              </>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
