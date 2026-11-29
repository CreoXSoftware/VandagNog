import { useMemo, useState } from 'react';
import { Link } from '@tanstack/react-router';
import { ChevronLeft, ChevronRight, Plus } from 'lucide-react';
import { toast } from 'sonner';
import { useQueryClient } from '@tanstack/react-query';
import { Button } from '@/components/ui/Button';
import { cn } from '@/lib/utils';
import type { CalendarEvent, Project, WhosOut } from '@/types/db';
import { useMembers } from '@/hooks/useMembers';
import { useWhosOut } from '@/hooks/useLeave';
import { displayName } from '@/lib/userDisplay';
import { LEAVE_CHIP, fmtLeaveRange } from '@/components/leave/leaveFormat';
import { useProjectCalendarEvents, invalidateCalendars } from '@/hooks/useCalendarEvents';
import { useUpdateProject } from '@/hooks/useProjects';
import {
  addDays,
  isoDow,
  parseDate,
  startOfDay,
  toDateString,
} from '@/components/gantt/ganttUtils';
import { useI18n, useT, type TKey } from '@/lib/i18n';
import { EventDialog, type EventDialogState } from './EventDialog';
import { KIND_CELL, KIND_CHIP, KIND_ORDER } from './calendarKinds';

interface Props {
  project: Project;
  /** Project editor: adds and edits the project's own closures and events. */
  canEdit: boolean;
  /** Project owner: may switch org public holidays on or off for the project. */
  isOwner: boolean;
}

// A row on one day, and whether it counts for this project (an org holiday
// does not when the project does not follow org holidays).
interface DayEntry {
  event: CalendarEvent;
  active: boolean;
}

export function CalendarView({ project, canEdit, isOwner }: Props) {
  const t = useT();
  const { lang } = useI18n();
  const locale = lang === 'af' ? 'af-ZA' : 'en-ZA';
  const qc = useQueryClient();
  const { data: events = [] } = useProjectCalendarEvents(project.id, project.org_id);
  const updateProject = useUpdateProject();
  const follow = project.follow_org_holidays !== false;

  const weeklySet = useMemo(() => new Set(project.working_days), [project.working_days]);
  const today = startOfDay(new Date());
  const [anchor, setAnchor] = useState<Date>(() => new Date(today.getFullYear(), today.getMonth(), 1));
  const [dialog, setDialog] = useState<EventDialogState | null>(null);

  // Leave of this project's members over the three months shown (warnings
  // only: leave never moves tasks). Guests and other orgs' people get none.
  const { data: members = [] } = useMembers(project.id);
  const nameById = useMemo(() => new Map(members.map((m) => [m.user_id, displayName(m)])), [members]);
  const leaveFrom = toDateString(anchor);
  const leaveTo = toDateString(new Date(anchor.getFullYear(), anchor.getMonth() + 3, 0));
  const { data: orgLeave = [] } = useWhosOut(project.org_id, leaveFrom, leaveTo);
  const projectLeave = useMemo(
    () => orgLeave.filter((l) => nameById.has(l.user_id)),
    [orgLeave, nameById],
  );
  const leaveByDay = useMemo(() => {
    const m = new Map<string, WhosOut[]>();
    for (const l of projectLeave) {
      const s = parseDate(l.start_date);
      if (!s) continue;
      for (let d = s; toDateString(d) <= l.end_date; d = addDays(d, 1)) {
        if (!weeklySet.has(isoDow(d))) continue;
        const ds = toDateString(d);
        const arr = m.get(ds);
        if (arr) arr.push(l);
        else m.set(ds, [l]);
      }
    }
    return m;
  }, [projectLeave, weeklySet]);

  const projectRows = events.filter((e) => e.project_id === project.id);
  const orgRows = events.filter((e) => e.project_id === null);

  const byDay = useMemo(() => {
    const m = new Map<string, DayEntry[]>();
    for (const e of events) {
      const active = !(e.kind === 'holiday' && !follow);
      const s = parseDate(e.start_date);
      const end = e.end_date;
      if (!s) continue;
      for (let d = s; toDateString(d) <= end; d = addDays(d, 1)) {
        const ds = toDateString(d);
        const arr = m.get(ds);
        if (arr) arr.push({ event: e, active });
        else m.set(ds, [{ event: e, active }]);
      }
    }
    for (const arr of m.values()) {
      arr.sort((a, b) => Number(b.active) - Number(a.active) || KIND_ORDER.indexOf(a.event.kind) - KIND_ORDER.indexOf(b.event.kind));
    }
    return m;
  }, [events, follow]);

  const [dragRange, setDragRange] = useState<{ start: string; end: string } | null>(null);

  function handleDayPointerDown(d: Date) {
    const ds = toDateString(d);
    const entries = byDay.get(ds) ?? [];
    // The project's own row on this day opens for editing; otherwise an org
    // row opens read-only; an empty day starts a new range.
    const own = entries.find((x) => x.event.project_id === project.id);
    if (own) return setDialog({ mode: 'edit', event: own.event });
    if (!canEdit) {
      if (entries.length > 0) setDialog({ mode: 'edit', event: entries[0].event });
      return;
    }
    // A drag adds a project item even over org rows; a plain click on an org
    // row shows it (handled on pointer up).
    setDragRange({ start: ds, end: ds });
  }

  function handleDayPointerEnter(d: Date) {
    if (!dragRange) return;
    setDragRange((cur) => (cur ? { ...cur, end: toDateString(d) } : cur));
  }

  function handlePointerUp() {
    if (!dragRange) return;
    const { start: a, end: b } = dragRange;
    setDragRange(null);
    const entries = byDay.get(a) ?? [];
    if (a === b && entries.length > 0) {
      return setDialog({ mode: 'edit', event: entries[0].event });
    }
    setDialog({ mode: 'new', start: a < b ? a : b, end: a < b ? b : a });
  }

  function toggleFollow() {
    updateProject.mutate(
      { id: project.id, patch: { follow_org_holidays: !follow } },
      {
        onSuccess: () => invalidateCalendars(qc),
        onError: (e) => toast.error((e as Error).message),
      },
    );
  }

  const months = [0, 1, 2].map((off) => new Date(anchor.getFullYear(), anchor.getMonth() + off, 1));
  // Org rows from the start of this year on; older ones are history.
  const yearStart = `${today.getFullYear()}-01-01`;
  const orgListed = orgRows.filter((e) => e.end_date >= yearStart);

  function fmtRange(e: CalendarEvent): string {
    const f = (s: string) =>
      parseDate(s)?.toLocaleDateString(locale, { day: 'numeric', month: 'short', year: 'numeric' }) ?? s;
    return e.start_date === e.end_date ? f(e.start_date) : `${f(e.start_date)} → ${f(e.end_date)}`;
  }

  return (
    <div className="h-full flex flex-col bg-white dark:bg-neutral-900" onPointerUp={handlePointerUp}>
      <div className="min-h-10 px-3 py-1.5 border-b border-neutral-200 dark:border-neutral-800 flex flex-wrap items-center gap-2 text-xs shrink-0">
        <button
          onClick={() => setAnchor(new Date(anchor.getFullYear(), anchor.getMonth() - 1, 1))}
          className="p-1 rounded hover:bg-neutral-100 dark:hover:bg-neutral-800"
          aria-label={t('calendar.prev')}
        >
          <ChevronLeft size={14} />
        </button>
        <button
          onClick={() => setAnchor(new Date(today.getFullYear(), today.getMonth(), 1))}
          className="px-2 h-6 rounded hover:bg-neutral-100 dark:hover:bg-neutral-800"
        >
          {t('calendar.today')}
        </button>
        <button
          onClick={() => setAnchor(new Date(anchor.getFullYear(), anchor.getMonth() + 1, 1))}
          className="p-1 rounded hover:bg-neutral-100 dark:hover:bg-neutral-800"
          aria-label={t('calendar.next')}
        >
          <ChevronRight size={14} />
        </button>
        <label
          className={cn('ml-3 flex items-center gap-1.5', isOwner ? 'cursor-pointer' : 'opacity-70')}
          title={isOwner ? t('calendar.followOrgHolidaysHint') : `${t('calendar.followOrgHolidaysHint')} ${t('calendar.ownerOnly')}`}
        >
          <input
            type="checkbox"
            checked={follow}
            disabled={!isOwner || updateProject.isPending}
            onChange={toggleFollow}
          />
          {t('calendar.followOrgHolidays')}
        </label>
        <div className="flex-1" />
        <div className="text-neutral-500 dark:text-neutral-400">
          {canEdit ? t('calendar.helpEdit') : t('calendar.helpView')}
        </div>
      </div>

      <div className="flex-1 overflow-auto p-4">
        <div className="grid grid-cols-1 md:grid-cols-3 gap-6">
          {months.map((m) => (
            <MonthGrid
              key={`${m.getFullYear()}-${m.getMonth()}`}
              month={m}
              locale={locale}
              today={today}
              weeklySet={weeklySet}
              byDay={byDay}
              leaveByDay={leaveByDay}
              nameOf={(id) => nameById.get(id) ?? ''}
              leaveLabel={(st) => t(st === 'pending' ? 'leave.statuses.pending' : 'leave.onLeave')}
              dragRange={dragRange}
              canEdit={canEdit}
              onDayDown={handleDayPointerDown}
              onDayEnter={handleDayPointerEnter}
            />
          ))}
        </div>

        <section className="mt-8">
          <div className="flex items-center justify-between mb-2">
            <h3 className="text-sm font-semibold">{t('calendar.thisProject')}</h3>
            {canEdit && (
              <Button
                size="sm"
                variant="outline"
                onClick={() => {
                  const ds = toDateString(today);
                  setDialog({ mode: 'new', start: ds, end: ds });
                }}
              >
                <Plus size={12} /> {t('calendar.add')}
              </Button>
            )}
          </div>
          <EventList
            rows={projectRows}
            empty={t('calendar.none')}
            fmtRange={fmtRange}
            onOpen={(e) => setDialog({ mode: 'edit', event: e })}
          />
        </section>

        {projectLeave.length > 0 && (
          <section className="mt-6">
            <h3 className="text-sm font-semibold mb-2">{t('leave.projectLeave')}</h3>
            <div className="border border-neutral-200 dark:border-neutral-800 rounded divide-y divide-neutral-100 dark:divide-neutral-800">
              {projectLeave.map((l) => (
                <div key={l.id} className="px-3 py-2 flex items-center gap-3 text-sm">
                  <span className={cn('shrink-0 px-1.5 py-0.5 rounded text-[10px]', LEAVE_CHIP[l.status])}>
                    {t(l.status === 'pending' ? 'leave.statuses.pending' : 'leave.onLeave')}
                  </span>
                  <span className="w-60 shrink-0 tabular-nums text-neutral-600 dark:text-neutral-300">
                    {fmtLeaveRange(l.start_date, l.end_date, locale)}
                  </span>
                  <span className="flex-1 truncate">{nameById.get(l.user_id)}</span>
                </div>
              ))}
            </div>
          </section>
        )}

        <section className="mt-6">
          <div className="flex items-center justify-between mb-2">
            <div>
              <h3 className="text-sm font-semibold">{t('calendar.fromOrg')}</h3>
              <p className="text-[11px] text-neutral-500 dark:text-neutral-400">{t('calendar.fromOrgHint')}</p>
            </div>
            <Link to="/calendar" className="text-xs text-blue-600 dark:text-blue-400 hover:underline">
              {t('calendar.openOrgCalendar')}
            </Link>
          </div>
          <EventList
            rows={orgListed}
            empty={t('calendar.noneOrg')}
            fmtRange={fmtRange}
            inactive={(e) => e.kind === 'holiday' && !follow}
            onOpen={(e) => setDialog({ mode: 'edit', event: e })}
          />
        </section>
      </div>

      <EventDialog
        state={dialog}
        onClose={() => setDialog(null)}
        orgId={project.org_id}
        projectId={project.id}
        // Org rows are edited on the Calendar page, by org owners/admins.
        canEdit={canEdit && (dialog?.mode === 'new' || (dialog?.mode === 'edit' && dialog.event.project_id === project.id))}
      />
    </div>
  );
}

function EventList({
  rows,
  empty,
  fmtRange,
  inactive,
  onOpen,
}: {
  rows: CalendarEvent[];
  empty: string;
  fmtRange: (e: CalendarEvent) => string;
  inactive?: (e: CalendarEvent) => boolean;
  onOpen: (e: CalendarEvent) => void;
}) {
  const t = useT();
  if (rows.length === 0) {
    return (
      <div className="text-xs text-neutral-500 dark:text-neutral-400 py-6 text-center border border-dashed border-neutral-300 dark:border-neutral-700 rounded">
        {empty}
      </div>
    );
  }
  return (
    <div className="border border-neutral-200 dark:border-neutral-800 rounded divide-y divide-neutral-100 dark:divide-neutral-800">
      {rows.map((e) => {
        const off = inactive?.(e) ?? false;
        return (
          <button
            key={e.id}
            type="button"
            onClick={() => onOpen(e)}
            className={cn(
              'w-full px-3 py-2 flex items-center gap-3 text-sm text-left hover:bg-neutral-50 dark:hover:bg-neutral-800/50',
              off && 'opacity-50',
            )}
          >
            <span className={cn('shrink-0 px-1.5 py-0.5 rounded text-[10px]', KIND_CHIP[e.kind])}>
              {t(`calendar.kind.${e.kind}` as TKey)}
            </span>
            <span className="w-60 shrink-0 tabular-nums text-neutral-600 dark:text-neutral-300">{fmtRange(e)}</span>
            <span className={cn('flex-1 truncate', off && 'line-through')}>{e.title}</span>
            {off && <span className="text-[11px] italic text-neutral-500">{t('calendar.notFollowed')}</span>}
          </button>
        );
      })}
    </div>
  );
}

function MonthGrid({
  month,
  locale,
  today,
  weeklySet,
  byDay,
  leaveByDay,
  nameOf,
  leaveLabel,
  dragRange,
  canEdit,
  onDayDown,
  onDayEnter,
}: {
  month: Date;
  locale: string;
  today: Date;
  weeklySet: Set<number>;
  byDay: Map<string, DayEntry[]>;
  leaveByDay: Map<string, WhosOut[]>;
  nameOf: (userId: string) => string;
  leaveLabel: (status: WhosOut['status']) => string;
  dragRange: { start: string; end: string } | null;
  canEdit: boolean;
  onDayDown: (d: Date) => void;
  onDayEnter: (d: Date) => void;
}) {
  const firstDow = isoDow(month); // 1..7 (Mon..Sun)
  const offset = firstDow - 1; // cells before the 1st
  const daysInMonth = new Date(month.getFullYear(), month.getMonth() + 1, 0).getDate();
  const cells: (Date | null)[] = [];
  for (let i = 0; i < offset; i++) cells.push(null);
  for (let i = 1; i <= daysInMonth; i++) cells.push(new Date(month.getFullYear(), month.getMonth(), i));
  while (cells.length % 7 !== 0) cells.push(null);

  const dragLo = dragRange ? (dragRange.start < dragRange.end ? dragRange.start : dragRange.end) : null;
  const dragHi = dragRange ? (dragRange.start < dragRange.end ? dragRange.end : dragRange.start) : null;

  const dowLabels = useMemo(() => {
    const ref = new Date(2024, 0, 1); // Monday
    return Array.from({ length: 7 }, (_, i) => addDays(ref, i).toLocaleDateString(locale, { weekday: 'short' }));
  }, [locale]);

  return (
    <div className="border border-neutral-200 dark:border-neutral-800 rounded">
      <div className="px-3 py-2 border-b border-neutral-200 dark:border-neutral-800 text-sm font-medium bg-neutral-50 dark:bg-neutral-950">
        {month.toLocaleDateString(locale, { month: 'long', year: 'numeric' })}
      </div>
      <div className="grid grid-cols-7 text-[10px] text-neutral-500 dark:text-neutral-400 border-b border-neutral-200 dark:border-neutral-800">
        {dowLabels.map((l, i) => (
          <div key={i} className="px-1 py-1 text-center">{l}</div>
        ))}
      </div>
      <div className="grid grid-cols-7">
        {cells.map((d, i) => {
          if (!d) return <div key={i} className="h-10 border-r border-b border-neutral-100 dark:border-neutral-800/60 last:border-r-0" />;
          const ds = toDateString(d);
          const entries = byDay.get(ds) ?? [];
          const top = entries[0];
          const isWeekend = !weeklySet.has(isoDow(d));
          const isToday = ds === toDateString(today);
          const inDrag = dragLo && dragHi && ds >= dragLo && ds <= dragHi;
          const out = leaveByDay.get(ds) ?? [];
          const tip = [
            ...entries.map((x) => x.event.title),
            ...out.map((l) => `${nameOf(l.user_id)} — ${leaveLabel(l.status)}`),
          ];
          return (
            <div
              key={i}
              title={tip.join('\n') || undefined}
              onPointerDown={() => onDayDown(d)}
              onPointerEnter={() => onDayEnter(d)}
              className={cn(
                'h-10 px-1.5 py-1 border-r border-b border-neutral-100 dark:border-neutral-800/60 text-[11px] select-none flex flex-col',
                (i + 1) % 7 === 0 && 'border-r-0',
                (canEdit || entries.length > 0) && 'cursor-pointer',
                isWeekend && !top?.active && 'bg-neutral-50 dark:bg-neutral-800/40',
                top?.active && KIND_CELL[top.event.kind],
                inDrag && 'ring-1 ring-blue-400 bg-blue-50 dark:bg-blue-950/40',
                isToday && 'outline outline-1 outline-red-400',
              )}
            >
              <span className={cn('tabular-nums', isToday && 'text-red-600 dark:text-red-400 font-semibold')}>{d.getDate()}</span>
              {top && (
                <span
                  className={cn(
                    'text-[9px] leading-tight truncate rounded px-0.5',
                    top.active ? KIND_CHIP[top.event.kind] : 'text-neutral-400 line-through',
                  )}
                >
                  {top.event.title}
                </span>
              )}
              {out.length > 0 && (
                <span className="mt-auto flex gap-px" aria-hidden>
                  {out.slice(0, 4).map((l) => (
                    <span
                      key={l.id}
                      className={cn('h-1 flex-1 rounded-full', l.status === 'approved' ? 'bg-teal-500' : 'bg-teal-300 dark:bg-teal-700')}
                    />
                  ))}
                </span>
              )}
            </div>
          );
        })}
      </div>
    </div>
  );
}
