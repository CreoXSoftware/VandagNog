import { Play, Square } from 'lucide-react';
import { toast } from 'sonner';
import { pushRecent, useActiveTimer, useStartTimer, useStopTimer } from '@/hooks/useTimeEntries';
import { useT } from '@/lib/i18n';
import { cn } from '@/lib/utils';

interface Props {
  workItemId: string;
  projectId: string;
  /** "icon": a bare row icon. "button": a labelled chip (task drawer). */
  variant?: 'icon' | 'button';
  className?: string;
}

// Start timing a task, or stop it when it is the one running. Starting while
// another task runs switches to this one (start_time_entry stops it first).
// The floating timer adopts whatever is running, so it follows along.
export function TaskTimerButton({ workItemId, projectId, variant = 'icon', className }: Props) {
  const t = useT();
  const { data: active } = useActiveTimer();
  const start = useStartTimer();
  const stop = useStopTimer();
  const running = !!active && active.work_item_id === workItemId;
  const busy = start.isPending || stop.isPending;
  const title = running
    ? t('tracker.stopThisTimer')
    : active
      ? t('tracker.switchTimerHere')
      : t('tracker.startTimerHere');

  async function onClick(e: React.MouseEvent) {
    e.stopPropagation();
    if (busy) return;
    try {
      if (running) {
        await stop.mutateAsync();
        toast.success(t('tracker.timerStopped'));
      } else {
        const target = { project_id: projectId, work_item_id: workItemId, custom_task_text: null };
        pushRecent(target);
        await start.mutateAsync(target);
        toast.success(t('tracker.timerStarted'));
      }
    } catch (err) {
      toast.error((err as Error).message);
    }
  }

  if (variant === 'button') {
    return (
      <button
        type="button"
        onClick={onClick}
        disabled={busy}
        title={title}
        className={cn(
          'flex items-center gap-1 px-1.5 h-6 rounded text-[11px] whitespace-nowrap disabled:opacity-50',
          running
            ? 'bg-emerald-100 text-emerald-800 hover:bg-emerald-200 dark:bg-emerald-950 dark:text-emerald-300 dark:hover:bg-emerald-900'
            : 'bg-neutral-100 text-neutral-600 hover:bg-neutral-200 dark:bg-neutral-800 dark:text-neutral-300 dark:hover:bg-neutral-700',
          className,
        )}
      >
        {running ? <Square size={11} className="fill-current" /> : <Play size={11} />}
        {running ? t('tracker.stopTimerShort') : t('tracker.startTimerShort')}
      </button>
    );
  }

  return (
    <button
      type="button"
      onClick={onClick}
      disabled={busy}
      title={title}
      aria-label={title}
      className={cn(
        'p-1 rounded disabled:opacity-50',
        running
          ? 'text-emerald-600 dark:text-emerald-400 hover:bg-emerald-100 dark:hover:bg-emerald-950'
          : 'text-neutral-500 dark:text-neutral-400 hover:bg-neutral-200 dark:hover:bg-neutral-700 hover:text-emerald-600 dark:hover:text-emerald-400',
        className,
      )}
    >
      {running ? <Square size={11} className="fill-current animate-pulse" /> : <Play size={12} />}
    </button>
  );
}
