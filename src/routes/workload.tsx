import { useEffect, useMemo, useState } from 'react';
import { useT } from '@/lib/i18n';
import { useWorkloadData } from '@/hooks/useWorkloadData';
import { WorkloadFilters } from '@/components/workload/WorkloadFilters';
import { WorkloadView, type WorkloadRow } from '@/components/workload/WorkloadView';
import { toDateString } from '@/components/gantt/ganttUtils';
import { isOverdue } from '@/lib/workload';
import { loadWorkloadPrefs, saveWorkloadPrefs } from '@/lib/workloadPrefs';
import { useAuth } from '@/hooks/useAuth';
import { useCurrentOrg } from '@/lib/currentOrg';
import { orgRoleAtLeast } from '@/hooks/useOrgs';
import { useLeaveByUser } from '@/hooks/useLeave';
import { addDays } from '@/components/gantt/ganttUtils';
import type { WorkItem } from '@/types/db';

export function WorkloadPage() {
  const t = useT();
  const { data, isLoading, error } = useWorkloadData();
  const { user } = useAuth();
  const me = user?.id ?? null;
  const { org } = useCurrentOrg();
  // Leave from two months back to a year ahead, shaded behind each person's bars.
  const [leaveFrom, leaveTo] = useMemo(() => {
    const now = new Date();
    return [toDateString(addDays(now, -60)), toDateString(addDays(now, 365))];
  }, []);
  const { byUser: leaveByUser } = useLeaveByUser(
    org.id,
    leaveFrom,
    leaveTo,
    !org.is_personal && orgRoleAtLeast(org.my_role, 'member'),
  );

  const [prefs0] = useState(loadWorkloadPrefs);
  const [projectIds, setProjectIds] = useState<string[]>(prefs0.projectIds);
  const [personIds, setPersonIds] = useState<string[]>(prefs0.personIds);
  const [showGuests, setShowGuests] = useState(prefs0.showGuests);
  const [search, setSearch] = useState(prefs0.search);
  const [hideEmpty, setHideEmpty] = useState(prefs0.hideEmpty);
  const [overdueOnly, setOverdueOnly] = useState(prefs0.overdueOnly);
  const [onlyMine, setOnlyMine] = useState(prefs0.onlyMine);

  useEffect(() => {
    saveWorkloadPrefs({ projectIds, personIds, showGuests, search, hideEmpty, overdueOnly, onlyMine });
  }, [projectIds, personIds, showGuests, search, hideEmpty, overdueOnly, onlyMine]);

  const hasGuests = useMemo(() => (data?.people ?? []).some((p) => p.is_guest), [data]);

  // People selectable in the filter — without guests while they are hidden.
  const availablePeople = useMemo(() => {
    if (!data) return [];
    return showGuests ? data.people : data.people.filter((p) => !p.is_guest);
  }, [data, showGuests]);

  const rows: WorkloadRow[] = useMemo(() => {
    if (!data) return [];
    const projectSet = new Set(projectIds);
    const personSet = new Set(personIds);
    const q = search.trim().toLowerCase();

    let people = data.people;
    if (onlyMine) {
      people = people.filter((p) => p.user_id === me);
    } else {
      if (!showGuests) people = people.filter((p) => !p.is_guest);
      if (personSet.size > 0) people = people.filter((p) => personSet.has(p.user_id));
    }
    if (q) people = people.filter((p) => p.display_name.toLowerCase().includes(q));

    const byPerson = new Map<string, WorkItem[]>();
    for (const tk of data.tasks) {
      if (projectSet.size > 0 && !projectSet.has(tk.project_id)) continue;
      if (!tk.assignee_id) continue;
      const arr = byPerson.get(tk.assignee_id);
      if (arr) arr.push(tk);
      else byPerson.set(tk.assignee_id, [tk]);
    }

    // People with overdue work first (most overdue at the top); people are already name-sorted.
    // "Only overdue" narrows each person to their overdue tasks and drops anyone left with none.
    const today = toDateString(new Date());
    let result = people.map((person) => {
      const all = byPerson.get(person.user_id) ?? [];
      const late = all.filter((tk) => isOverdue(tk, today));
      return { person, tasks: overdueOnly ? late : all, overdue: late.length };
    });
    if (hideEmpty || overdueOnly) result = result.filter((r) => r.tasks.length > 0);
    result.sort((a, b) => b.overdue - a.overdue);
    return result.map(({ person, tasks }) => ({ person, tasks }));
  }, [data, projectIds, personIds, showGuests, search, hideEmpty, overdueOnly, onlyMine, me]);

  const projectNameById = useMemo(
    () => new Map((data?.projects ?? []).map((p) => [p.id, p.name])),
    [data],
  );

  return (
    <div className="h-full flex flex-col">
      <div className="px-4 pt-4">
        <h1 className="text-lg font-semibold">{t('workload.title')}</h1>
        <div className="text-xs text-neutral-500 dark:text-neutral-400">{t('workload.subtitle')}</div>
      </div>

      <div className="px-4 py-3">
        <WorkloadFilters
          projects={data?.projects ?? []}
          projectIds={projectIds}
          setProjectIds={setProjectIds}
          people={availablePeople}
          personIds={personIds}
          setPersonIds={setPersonIds}
          hasGuests={hasGuests}
          showGuests={showGuests}
          setShowGuests={setShowGuests}
          search={search}
          setSearch={setSearch}
          hideEmpty={hideEmpty}
          setHideEmpty={setHideEmpty}
          overdueOnly={overdueOnly}
          setOverdueOnly={setOverdueOnly}
          onlyMine={onlyMine}
          setOnlyMine={setOnlyMine}
        />
        <StatusLegend />
      </div>

      <div className="flex-1 min-h-0 border-t border-neutral-200 dark:border-neutral-800">
        {isLoading ? (
          <div className="p-6 text-sm text-neutral-500 dark:text-neutral-400">{t('common.loading')}</div>
        ) : error ? (
          <div className="p-6 text-sm text-red-600 dark:text-red-400">{t('workload.loadError')}</div>
        ) : rows.length === 0 ? (
          <div className="p-6 text-sm text-neutral-500 dark:text-neutral-400">{t('workload.noPeople')}</div>
        ) : (
          <WorkloadView
            rows={rows}
            calendar={data!.calendar}
            projectNameById={projectNameById}
            ancestorNamesById={data!.ancestorNamesById}
            leaveByUser={leaveByUser}
          />
        )}
      </div>
    </div>
  );
}

const LEGEND: { key: 'not_started' | 'in_progress' | 'completed' | 'overdue'; dot: string }[] = [
  { key: 'not_started', dot: 'bg-neutral-400 dark:bg-neutral-600' },
  { key: 'in_progress', dot: 'bg-blue-500' },
  { key: 'completed', dot: 'bg-emerald-500' },
  { key: 'overdue', dot: 'bg-red-500' },
];

function StatusLegend() {
  const t = useT();
  return (
    <div className="flex items-center gap-3 mt-2 text-[10px] text-neutral-500 dark:text-neutral-400">
      {LEGEND.map((l) => (
        <span key={l.key} className="inline-flex items-center gap-1">
          <span className={`h-2 w-2 rounded-full ${l.dot}`} />
          {t(`gantt.filter.statusValue.${l.key}` as const)}
        </span>
      ))}
      <span className="inline-flex items-center gap-1">
        <span
          className="h-2 w-3 rounded-sm border border-red-500/70"
          style={{
            backgroundImage:
              'repeating-linear-gradient(135deg, rgb(239 68 68 / 0.6) 0 2px, rgb(239 68 68 / 0.15) 2px 4px)',
          }}
        />
        {t('workload.lateTail')}
      </span>
    </div>
  );
}
