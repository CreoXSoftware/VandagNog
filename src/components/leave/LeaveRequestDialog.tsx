import { useState } from 'react';
import { toast } from 'sonner';
import { AlertTriangle } from 'lucide-react';
import { Dialog, DialogContent } from '@/components/ui/Dialog';
import { Button } from '@/components/ui/Button';
import { Input } from '@/components/ui/Input';
import { Select } from '@/components/ui/Select';
import { cn } from '@/lib/utils';
import { useT } from '@/lib/i18n';
import { displayName } from '@/lib/userDisplay';
import { useLeaveBalances, useLeaveDaysPreview, useRequestLeave } from '@/hooks/useLeave';
import { LEAVE_TYPES, type LeaveType, type OrgMember } from '@/types/db';
import { toDateString } from '@/components/gantt/ganttUtils';
import { fmtDays, leaveTypeKey } from './leaveFormat';

interface Props {
  open: boolean;
  onClose: () => void;
  orgId: string;
  myUserId: string;
  /** Leave managers may record leave for someone else (approved at once). */
  isManager: boolean;
  /** Org members (not guests), for the person picker. */
  people: OrgMember[];
  initialStart?: string;
  initialEnd?: string;
}

export function LeaveRequestDialog(props: Props) {
  const t = useT();
  return (
    <Dialog open={props.open} onOpenChange={(v) => !v && props.onClose()}>
      {props.open && (
        <DialogContent title={t('leave.requestTitle')} className="w-[480px]">
          <LeaveForm key={`${props.initialStart}-${props.initialEnd}`} {...props} />
        </DialogContent>
      )}
    </Dialog>
  );
}

function LeaveForm({ onClose, orgId, myUserId, isManager, people, initialStart, initialEnd }: Props) {
  const t = useT();
  const today = toDateString(new Date());
  const [who, setWho] = useState(myUserId);
  const [type, setType] = useState<LeaveType>('annual');
  const [start, setStart] = useState(initialStart ?? today);
  const [end, setEnd] = useState(initialEnd ?? initialStart ?? today);
  const [halfStart, setHalfStart] = useState(false);
  const [halfEnd, setHalfEnd] = useState(false);
  const [note, setNote] = useState('');
  const request = useRequestLeave();

  const forOther = who !== myUserId;
  const single = start === end;
  const validRange = !!start && !!end && start <= end;
  const hs = halfStart;
  const he = single ? false : halfEnd;

  const { data: days, isFetching: counting } = useLeaveDaysPreview(orgId, start, end, hs, he);
  const year = Number((start || today).slice(0, 4));
  const { data: balances = [] } = useLeaveBalances(orgId, year, forOther ? who : myUserId);
  const balance = balances.find((b) => b.user_id === who && b.leave_type === type);
  const after = balance?.available != null && days != null ? balance.available - days : null;
  const over = after != null && after < 0;

  const autoApproved = forOther || type === 'sick';

  function submit(e: React.FormEvent) {
    e.preventDefault();
    if (!validRange) return toast.error(t('leave.badRange'));
    if (days === 0) return toast.error(t('leave.noWorkingDays'));
    request.mutate(
      {
        orgId,
        type,
        start,
        end,
        halfStart: hs,
        halfEnd: he,
        note: note.trim() || null,
        userId: forOther ? who : null,
      },
      {
        onSuccess: () => {
          toast.success(t(autoApproved ? 'leave.recorded_toast' : 'leave.sent_toast'));
          onClose();
        },
        onError: (err) => toast.error((err as Error).message),
      },
    );
  }

  const label = 'block text-[11px] text-neutral-500 dark:text-neutral-400 mb-1';
  const others = people
    .filter((p) => p.role !== 'guest' && p.user_id !== myUserId)
    .sort((a, b) => displayName(a).localeCompare(displayName(b)));

  return (
    <form onSubmit={submit} className="space-y-3 text-sm">
      {isManager && others.length > 0 && (
        <div>
          <label className={label}>{t('leave.person')}</label>
          <Select value={who} onChange={(e) => setWho(e.target.value)} className="w-full">
            <option value={myUserId}>{t('leave.me')}</option>
            {others.map((p) => (
              <option key={p.user_id} value={p.user_id}>{displayName(p)}</option>
            ))}
          </Select>
        </div>
      )}

      <div>
        <label className={label}>{t('leave.type')}</label>
        <div className="flex flex-wrap gap-1">
          {LEAVE_TYPES.map((k) => (
            <button
              key={k}
              type="button"
              onClick={() => setType(k)}
              className={cn(
                'px-2.5 h-7 rounded text-xs border',
                type === k
                  ? 'bg-teal-100 text-teal-900 dark:bg-teal-900/40 dark:text-teal-200 border-transparent font-medium'
                  : 'border-neutral-300 dark:border-neutral-700 text-neutral-600 dark:text-neutral-300 hover:bg-neutral-100 dark:hover:bg-neutral-800',
              )}
            >
              {t(leaveTypeKey(k))}
            </button>
          ))}
        </div>
      </div>

      <div className="flex gap-2">
        <div className="flex-1">
          <label className={label}>{t('leave.start')}</label>
          <Input
            type="date"
            value={start}
            onChange={(e) => {
              setStart(e.target.value);
              if (e.target.value > end) setEnd(e.target.value);
            }}
          />
        </div>
        <div className="flex-1">
          <label className={label}>{t('leave.end')}</label>
          <Input type="date" value={end} min={start} onChange={(e) => setEnd(e.target.value)} />
        </div>
      </div>

      <div className="flex flex-wrap gap-x-4 gap-y-1 text-xs text-neutral-700 dark:text-neutral-300">
        <label className="inline-flex items-center gap-1.5">
          <input type="checkbox" checked={halfStart} onChange={(e) => setHalfStart(e.target.checked)} />
          {single ? t('leave.halfDay') : t('leave.halfStart')}
        </label>
        {!single && (
          <label className="inline-flex items-center gap-1.5">
            <input type="checkbox" checked={halfEnd} onChange={(e) => setHalfEnd(e.target.checked)} />
            {t('leave.halfEnd')}
          </label>
        )}
      </div>

      <div className="rounded border border-neutral-200 dark:border-neutral-800 px-3 py-2 text-xs space-y-1">
        <div className="flex justify-between">
          <span className="text-neutral-500 dark:text-neutral-400">{t('leave.daysCounted')}</span>
          <span className="tabular-nums font-medium">
            {!validRange ? '—' : counting && days == null ? t('leave.counting') : fmtDays(days)}
          </span>
        </div>
        {balance && balance.available != null ? (
          <>
            <div className="flex justify-between">
              <span className="text-neutral-500 dark:text-neutral-400">{t('leave.availableIn', { year })}</span>
              <span className="tabular-nums">{fmtDays(balance.available)}</span>
            </div>
            <div className={cn('flex justify-between', over && 'text-red-600 dark:text-red-400 font-medium')}>
              <span>{t('leave.afterThis')}</span>
              <span className="tabular-nums">{fmtDays(after)}</span>
            </div>
          </>
        ) : (
          <div className="text-neutral-500 dark:text-neutral-400">{t('leave.notTracked')}</div>
        )}
        {validRange && days === 0 && (
          <div className="text-red-600 dark:text-red-400">{t('leave.noWorkingDays')}</div>
        )}
        <div className="text-[11px] text-neutral-400 dark:text-neutral-500">{t('leave.countHint')}</div>
      </div>

      {over && (
        <div className="flex gap-2 items-start rounded bg-red-50 dark:bg-red-950/40 text-red-800 dark:text-red-200 px-3 py-2 text-xs">
          <AlertTriangle size={14} className="shrink-0 mt-0.5" />
          <span>{t('leave.overBalance', { n: fmtDays(balance?.available ?? 0) })}</span>
        </div>
      )}

      <div>
        <label className={label}>
          {t('leave.note')} <span className="text-neutral-400">({t('common.optional')})</span>
        </label>
        <textarea
          value={note}
          onChange={(e) => setNote(e.target.value)}
          maxLength={1000}
          rows={2}
          placeholder={t('leave.notePlaceholder')}
          className="w-full rounded-md border border-neutral-300 dark:border-neutral-700 bg-white dark:bg-neutral-900 px-2 py-1.5 text-sm focus:outline-none focus:ring-2 focus:ring-neutral-400 dark:focus:ring-neutral-500"
        />
      </div>

      <p className="text-[11px] text-neutral-500 dark:text-neutral-400">
        {forOther ? t('leave.recordHint') : type === 'sick' ? t('leave.sickHint') : t('leave.requestHint')}
      </p>

      <div className="flex items-center gap-2 pt-1">
        <div className="flex-1" />
        <Button type="button" variant="ghost" size="sm" onClick={onClose}>{t('common.cancel')}</Button>
        <Button type="submit" size="sm" disabled={request.isPending || !validRange || days === 0}>
          {request.isPending ? t('common.saving') : autoApproved ? t('leave.submitRecord') : t('leave.submit')}
        </Button>
      </div>
    </form>
  );
}
