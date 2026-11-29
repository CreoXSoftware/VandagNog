import { Link, useSearch } from '@tanstack/react-router';
import { cn } from '@/lib/utils';
import { useT } from '@/lib/i18n';
import { TimeReport } from '@/routes/trackerReports';
import { LeaveReport } from '@/components/leave/LeaveReport';

// Reports, a sidebar item of its own: Time (the tracker reports, templates
// included) and Leave. /tracker/reports redirects to the Time tab.
export function ReportsPage() {
  const t = useT();
  const { tab = 'time' } = useSearch({ from: '/_app/reports' });

  return (
    <div className="h-full overflow-y-auto">
      <div className="max-w-6xl mx-auto p-6 space-y-4">
        <div className="flex items-center justify-between gap-3">
          <div>
            <h1 className="text-lg font-semibold">{t('reports.title')}</h1>
            <div className="text-xs text-neutral-500 dark:text-neutral-400">
              {t(tab === 'leave' ? 'reports.leave.subtitle' : 'tracker.reportsSubtitle')}
            </div>
          </div>
          <div className="inline-flex bg-neutral-100 dark:bg-neutral-800 rounded p-0.5">
            {(['time', 'leave'] as const).map((k) => (
              <Link
                key={k}
                to="/reports"
                search={{ tab: k }}
                className={cn(
                  'px-3 h-7 text-xs rounded inline-flex items-center',
                  tab === k
                    ? 'bg-white dark:bg-neutral-900 shadow-sm text-neutral-900 dark:text-neutral-100'
                    : 'text-neutral-600 dark:text-neutral-300 hover:bg-neutral-200 dark:hover:bg-neutral-700',
                )}
              >
                {t(k === 'time' ? 'reports.tabTime' : 'reports.tabLeave')}
              </Link>
            ))}
          </div>
        </div>
        {tab === 'leave' ? <LeaveReport /> : <TimeReport />}
      </div>
    </div>
  );
}
