import { Plane } from 'lucide-react';
import { useI18n, useT } from '@/lib/i18n';
import { useWhosOut } from '@/hooks/useLeave';
import { leaveWarningText, localeOf } from './leaveFormat';

// Under the assignee in the task drawer.
export function AssigneeLeaveWarning({
  orgId,
  userId,
  name,
  start,
  end,
}: {
  orgId: string | undefined;
  userId: string | null;
  name: string;
  start: string | null;
  end: string | null;
}) {
  const t = useT();
  const { lang } = useI18n();
  const enabled = !!userId && !!start && !!end;
  const { data = [] } = useWhosOut(orgId, start ?? '', end ?? '', enabled);
  const mine = data.filter((l) => l.user_id === userId);
  if (!enabled || mine.length === 0) return null;
  return (
    <div className="mt-1.5 flex items-start gap-1.5 rounded bg-teal-50 dark:bg-teal-950/40 text-teal-900 dark:text-teal-200 px-2 py-1 text-[11px]">
      <Plane size={12} className="shrink-0 mt-0.5" />
      <span>{leaveWarningText(t, localeOf(lang), name, mine)}</span>
    </div>
  );
}
