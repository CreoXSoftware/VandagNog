import { useCallback, useMemo, useState } from 'react';
import { useNavigate, useSearch } from '@tanstack/react-router';
import { ChevronLeft, ChevronRight, Plane, Plus } from 'lucide-react';
import { toast } from 'sonner';
import { Button } from '@/components/ui/Button';
import { cn } from '@/lib/utils';
import { useI18n, useT, type TKey } from '@/lib/i18n';
import { useCurrentOrg } from '@/lib/currentOrg';
import { displayName } from '@/lib/userDisplay';
import { useAuth } from '@/hooks/useAuth';
import { orgRoleAtLeast, useOrgMembers } from '@/hooks/useOrgs';
import { useProjects } from '@/hooks/useProjects';
import { useOrgCalendarEvents, useOrgSaHolidays, useSetOrgSaHolidays } from '@/hooks/useCalendarEvents';
import {
  useIsLeaveManager,
  useLeaveRealtime,
  useLeaveRequests,
  useWhosOut,
} from '@/hooks/useLeave';
import { addDays, isoDow, parseDate, startOfDay, toDateString } from '@/components/gantt/ganttUtils';
import { EventDialog, type EventDialogState } from '@/components/calendar/EventDialog';
import { KIND_CELL, KIND_CHIP, KIND_DOT, KIND_ORDER } from '@/components/calendar/calendarKinds';
import { LeaveRequestDialog } from '@/components/leave/LeaveRequestDialog';
import { LeaveDetailDialog } from '@/components/leave/LeaveDetailDialog';
import { TeamView } from '@/components/leave/TeamView';
import { ApprovalsList, MyLeave } from '@/components/leave/LeavePanels';
import { LEAVE_CHIP, LEAVE_DOT } from '@/components/leave/leaveFormat';
import type { CalendarEvent, WhosOut } from '@/types/db';

// The organization's calendar: public holidays, closures and events for the
// whole org, the closures and events of the projects I can see, and who is
// on leave. Owners/admins add and edit org items; project items open their
// project. Members request leave here; leave managers approve it here.

type Layer = 'holiday' | 'closure' | 'event' | 'leave' | 'project';
const LAYERS: Layer[] = ['holiday', 'closure', 'event', 'leave', 'project'];
const LAYERS_KEY = 'vn.calendar.layers';
const VIEW_KEY = 'vn.calendar.view';
const MAX_CHIPS = 3;

type View = 'month' | 'team';

function loadLayers(): Set<Layer> {
  try {
    const raw = localStorage.getItem(LAYERS_KEY);
    if (raw) {
      const arr = JSON.parse(raw) as string[];
      const set = new Set(arr.filter((x): x is Layer => (LAYERS as string[]).includes(x)));
      // Saved before leave existed: show it.
      if (!arr.includes('leave') && !arr.includes('leave:off')) set.add('leave');
      return set;
    }
  } catch {
    /* private window / blocked storage: defaults */
  }
  return new Set(LAYERS);
}

function loadView(): View {
  try {
    return localStorage.getItem(VIEW_KEY) === 'team' ? 'team' : 'month';
  } catch {
    return 'month';
  }
}

function layerOf(e: CalendarEvent): Layer {
  return e.project_id ? 'project' : (e.kind as Layer);
}

type DayItem = { type: 'event'; e: CalendarEvent } | { type: 'leave'; l: WhosOut };

export function CalendarPage() {
  const t = useT();
  const { lang } = useI18n();
  const locale = lang === 'af' ? 'af-ZA' : 'en-ZA';
  const nav = useNavigate();
  const search = useSearch({ from: '/_app/calendar' });
  const { org } = useCurrentOrg();
  const { user } = useAuth();
  const myId = user?.id;
  const isAdmin = orgRoleAtLeast(org.my_role, 'admin');
  const leaveOn = !org.is_personal && orgRoleAtLeast(org.my_role, 'member');
  const isManager = useIsLeaveManager(leaveOn ? org.id : undefined, isAdmin, myId);
  const { data: projects = [] } = useProjects();
  const projectName = useMemo(() => new Map(projects.map((p) => [p.id, p.name])), [projects]);
  const { data: people = [] } = useOrgMembers(leaveOn ? org.id : undefined);
  const nameById = useMemo(() => new Map(people.map((p) => [p.user_id, displayName(p)])), [people]);
  const nameOf = useCallback(
    (id: string | null | undefined) => (id ? nameById.get(id) ?? t('notifications.someone') : '—'),
    [nameById, t],
  );
  useLeaveRealtime(leaveOn ? org.id : undefined);

  const today = startOfDay(new Date());
  const todayStr = toDateString(today);
  const [month, setMonth] = useState(() => new Date(today.getFullYear(), today.getMonth(), 1));
  const [layers, setLayers] = useState<Set<Layer>>(loadLayers);
  const [view, setViewState] = useState<View>(loadView);
  const [dialog, setDialog] = useState<EventDialogState | null>(null);
  const [requestAt, setRequestAt] = useState<{ start?: string; end?: string } | null>(null);
  const [openLeave, setOpenLeave] = useState<{ id: string; fallback?: WhosOut } | null>(null);
  const shownLeaveId = openLeave?.id ?? search.leave ?? null;

  // Whole weeks, Monday first, covering the month.
  const gridStart = addDays(month, -(isoDow(month) - 1));
  const monthEnd = new Date(month.getFullYear(), month.getMonth() + 1, 0);
  const gridEnd = addDays(monthEnd, 7 - isoDow(monthEnd));
  const days: Date[] = [];
  for (let d = gridStart; d <= gridEnd; d = addDays(d, 1)) days.push(d);

  const { data: events = [], isLoading } = useOrgCalendarEvents(
    org.id,
    toDateString(gridStart),
    toDateString(gridEnd),
  );
  const { data: leave = [] } = useWhosOut(org.id, toDateString(gridStart), toDateString(gridEnd), leaveOn);
  const { data: pending = [] } = useLeaveRequests(isManager ? org.id : undefined, { status: ['pending'] });
  const toApprove = pending.filter((r) => r.user_id !== myId);
  const { data: saOn = false, isLoading: saLoading } = useOrgSaHolidays(org.id, isAdmin);
  const setSa = useSetOrgSaHolidays();

  function toggleSa() {
    const on = !saOn;
    if (!on && !confirm(t('holidays.confirmOff'))) return;
    setSa.mutate(
      { orgId: org.id, on },
      {
        onSuccess: () => toast.success(t(on ? 'holidays.turnedOn' : 'holidays.turnedOff')),
        onError: (e) => toast.error((e as Error).message),
      },
    );
  }

  const visible = useMemo(() => events.filter((e) => layers.has(layerOf(e))), [events, layers]);
  const visibleLeave = useMemo(() => (layers.has('leave') ? leave : []), [layers, leave]);

  const byDay = useMemo(() => {
    const m = new Map<string, DayItem[]>();
    const push = (ds: string, it: DayItem) => {
      const arr = m.get(ds);
      if (arr) arr.push(it);
      else m.set(ds, [it]);
    };
    for (const e of visible) {
      const s = parseDate(e.start_date);
      if (!s) continue;
      for (let d = s; toDateString(d) <= e.end_date; d = addDays(d, 1)) push(toDateString(d), { type: 'event', e });
    }
    for (const l of visibleLeave) {
      const s = parseDate(l.start_date);
      if (!s) continue;
      for (let d = s; toDateString(d) <= l.end_date; d = addDays(d, 1)) {
        if (isoDow(d) >= 6) continue; // nobody is "on leave" on a weekend
        push(toDateString(d), { type: 'leave', l });
      }
    }
    // Org items, then leave, then project items; strongest kind first.
    const rank = (it: DayItem) => (it.type === 'leave' ? 1 : it.e.project_id ? 2 : 0);
    for (const arr of m.values()) {
      arr.sort(
        (a, b) =>
          rank(a) - rank(b) ||
          (a.type === 'event' && b.type === 'event' ? KIND_ORDER.indexOf(a.e.kind) - KIND_ORDER.indexOf(b.e.kind) : 0),
      );
    }
    return m;
  }, [visible, visibleLeave]);

  const monthStr = toDateString(month);
  const monthEndStr = toDateString(monthEnd);
  const thisMonth = visible.filter((e) => e.start_date <= monthEndStr && e.end_date >= monthStr);

  function toggleLayer(l: Layer) {
    setLayers((cur) => {
      const next = new Set(cur);
      if (next.has(l)) next.delete(l);
      else next.add(l);
      try {
        const arr: string[] = [...next];
        if (!next.has('leave')) arr.push('leave:off');
        localStorage.setItem(LAYERS_KEY, JSON.stringify(arr));
      } catch {
        /* ignore */
      }
      return next;
    });
  }

  function setView(v: View) {
    setViewState(v);
    try {
      localStorage.setItem(VIEW_KEY, v);
    } catch {
      /* ignore */
    }
  }

  function open(e: CalendarEvent) {
    if (e.project_id) {
      nav({ to: '/projects/$projectId', params: { projectId: e.project_id }, search: { view: 'calendar' } });
    } else {
      setDialog({ mode: 'edit', event: e });
    }
  }

  function closeLeave() {
    setOpenLeave(null);
    if (search.leave) nav({ to: '/calendar', search: {}, replace: true });
  }

  function label(e: CalendarEvent): string {
    const p = e.project_id ? projectName.get(e.project_id) : null;
    return p ? `${p}: ${e.title}` : e.title;
  }

  function leaveLabel(l: WhosOut, ds: string): string {
    const half = (l.half_start && l.start_date === ds) || (l.half_end && l.end_date === ds);
    return `${nameOf(l.user_id)}${half ? ' ½' : ''}`;
  }

  function fmtRange(e: CalendarEvent): string {
    const f = (s: string) => parseDate(s)?.toLocaleDateString(locale, { day: 'numeric', month: 'short' }) ?? s;
    return e.start_date === e.end_date ? f(e.start_date) : `${f(e.start_date)} → ${f(e.end_date)}`;
  }

  const dowLabels = useMemo(() => {
    const ref = new Date(2024, 0, 1); // Monday
    return Array.from({ length: 7 }, (_, i) => addDays(ref, i).toLocaleDateString(locale, { weekday: 'short' }));
  }, [locale]);

  function onDayClick(ds: string) {
    if (isAdmin) setDialog({ mode: 'new', start: ds, end: ds });
    else if (leaveOn) setRequestAt({ start: ds, end: ds });
  }

  const layersShown = LAYERS.filter((l) => l !== 'leave' || leaveOn);

  return (
    <div className="h-full overflow-auto bg-white dark:bg-neutral-900">
      <div className="max-w-6xl mx-auto p-4 space-y-4">
        <div className="flex flex-wrap items-end gap-3">
          <div className="flex-1 min-w-0">
            <h1 className="text-lg font-semibold">{t('orgCalendar.title')}</h1>
            <p className="text-xs text-neutral-500 dark:text-neutral-400">
              {t(leaveOn ? 'orgCalendar.subtitleLeave' : 'orgCalendar.subtitle', { org: org.name })}
            </p>
          </div>
          {isAdmin && (
            <>
              <label
                className="h-8 px-2 flex items-center gap-1.5 text-xs rounded border border-neutral-300 dark:border-neutral-700 cursor-pointer"
                title={t('holidays.switchHint')}
              >
                <input
                  type="checkbox"
                  checked={saOn}
                  disabled={saLoading || setSa.isPending}
                  onChange={toggleSa}
                />
                {t('holidays.switch')}
              </label>
              <Button size="sm" variant="outline" onClick={() => setDialog({ mode: 'new', start: todayStr, end: todayStr })}>
                <Plus size={12} /> {t('orgCalendar.add')}
              </Button>
            </>
          )}
          {leaveOn && (
            <Button size="sm" onClick={() => setRequestAt({})}>
              <Plane size={12} /> {t('leave.request')}
            </Button>
          )}
        </div>

        <div className="flex flex-wrap items-center gap-2 text-xs">
          <button
            onClick={() => setMonth(new Date(month.getFullYear(), month.getMonth() - 1, 1))}
            className="p-1 rounded hover:bg-neutral-100 dark:hover:bg-neutral-800"
            aria-label={t('calendar.prev')}
          >
            <ChevronLeft size={16} />
          </button>
          <button
            onClick={() => setMonth(new Date(today.getFullYear(), today.getMonth(), 1))}
            className="px-2 h-7 rounded border border-neutral-300 dark:border-neutral-700 hover:bg-neutral-100 dark:hover:bg-neutral-800"
          >
            {t('calendar.today')}
          </button>
          <button
            onClick={() => setMonth(new Date(month.getFullYear(), month.getMonth() + 1, 1))}
            className="p-1 rounded hover:bg-neutral-100 dark:hover:bg-neutral-800"
            aria-label={t('calendar.next')}
          >
            <ChevronRight size={16} />
          </button>
          <span className="text-sm font-medium ml-1 capitalize">
            {month.toLocaleDateString(locale, { month: 'long', year: 'numeric' })}
          </span>
          {leaveOn && (
            <div className="inline-flex bg-neutral-100 dark:bg-neutral-800 rounded p-0.5 ml-2">
              {(['month', 'team'] as View[]).map((v) => (
                <button
                  key={v}
                  type="button"
                  onClick={() => setView(v)}
                  className={cn(
                    'px-2.5 h-6 rounded',
                    view === v
                      ? 'bg-white dark:bg-neutral-900 shadow-sm text-neutral-900 dark:text-neutral-100'
                      : 'text-neutral-600 dark:text-neutral-300 hover:bg-neutral-200 dark:hover:bg-neutral-700',
                  )}
                >
                  {t(v === 'month' ? 'orgCalendar.viewMonth' : 'orgCalendar.viewTeam')}
                </button>
              ))}
            </div>
          )}
          <div className="flex-1" />
          {view === 'month' &&
            layersShown.map((l) => (
              <button
                key={l}
                type="button"
                onClick={() => toggleLayer(l)}
                aria-pressed={layers.has(l)}
                className={cn(
                  'flex items-center gap-1.5 px-2 h-7 rounded border',
                  layers.has(l)
                    ? 'border-neutral-300 dark:border-neutral-600 text-neutral-800 dark:text-neutral-100'
                    : 'border-transparent text-neutral-400 dark:text-neutral-500 line-through',
                )}
              >
                <span
                  className={cn(
                    'w-2 h-2 rounded-full',
                    l === 'project' ? 'bg-neutral-400' : l === 'leave' ? LEAVE_DOT : KIND_DOT[l],
                  )}
                />
                {t(`orgCalendar.layer.${l}` as TKey)}
              </button>
            ))}
        </div>

        {view === 'team' && leaveOn ? (
          <TeamView
            month={month}
            people={people}
            myUserId={myId}
            leave={leave}
            orgEvents={events}
            onOpenLeave={(l) => setOpenLeave({ id: l.id, fallback: l })}
            onRequest={(ds) => setRequestAt({ start: ds, end: ds })}
          />
        ) : (
          <div className="border border-neutral-200 dark:border-neutral-800 rounded overflow-hidden">
            <div className="grid grid-cols-7 text-[11px] text-neutral-500 dark:text-neutral-400 bg-neutral-50 dark:bg-neutral-950 border-b border-neutral-200 dark:border-neutral-800">
              {dowLabels.map((l, i) => (
                <div key={i} className="px-2 py-1.5">{l}</div>
              ))}
            </div>
            <div className={cn('grid grid-cols-7', isLoading && 'opacity-60')}>
              {days.map((d, i) => {
                const ds = toDateString(d);
                const inMonth = d.getMonth() === month.getMonth();
                const list = byDay.get(ds) ?? [];
                const blocking = list.find(
                  (it): it is Extract<DayItem, { type: 'event' }> =>
                    it.type === 'event' && !it.e.project_id && (it.e.kind === 'holiday' || it.e.kind === 'closure'),
                )?.e;
                const weekend = isoDow(d) >= 6;
                const clickable = isAdmin || leaveOn;
                return (
                  <div
                    key={ds}
                    onClick={() => clickable && onDayClick(ds)}
                    className={cn(
                      'min-h-[96px] p-1 border-b border-r border-neutral-100 dark:border-neutral-800/60 flex flex-col gap-0.5',
                      (i + 1) % 7 === 0 && 'border-r-0',
                      weekend && !blocking && 'bg-neutral-50 dark:bg-neutral-800/30',
                      blocking && KIND_CELL[blocking.kind],
                      !inMonth && 'opacity-50',
                      clickable && 'cursor-pointer',
                    )}
                  >
                    <span
                      className={cn(
                        'text-[11px] tabular-nums w-5 h-5 flex items-center justify-center rounded-full',
                        ds === todayStr && 'bg-red-500 text-white font-semibold',
                      )}
                    >
                      {d.getDate()}
                    </span>
                    {list.slice(0, MAX_CHIPS).map((it) =>
                      it.type === 'event' ? (
                        <button
                          key={it.e.id}
                          type="button"
                          title={
                            it.e.project_id
                              ? t('orgCalendar.openProject', { project: projectName.get(it.e.project_id) ?? '' })
                              : it.e.title
                          }
                          onClick={(ev) => {
                            ev.stopPropagation();
                            open(it.e);
                          }}
                          className={cn(
                            'text-left text-[10px] leading-tight truncate rounded px-1 py-0.5',
                            KIND_CHIP[it.e.kind],
                            it.e.project_id && 'opacity-80 border border-dashed border-current',
                          )}
                        >
                          {label(it.e)}
                        </button>
                      ) : (
                        <button
                          key={`l-${it.l.id}`}
                          type="button"
                          title={`${nameOf(it.l.user_id)} — ${t(it.l.status === 'pending' ? 'leave.statuses.pending' : 'leave.onLeave')}`}
                          onClick={(ev) => {
                            ev.stopPropagation();
                            setOpenLeave({ id: it.l.id, fallback: it.l });
                          }}
                          className={cn('text-left text-[10px] leading-tight truncate rounded px-1 py-0.5', LEAVE_CHIP[it.l.status])}
                        >
                          {leaveLabel(it.l, ds)}
                        </button>
                      ),
                    )}
                    {list.length > MAX_CHIPS && (
                      <span
                        className="text-[10px] text-neutral-500 dark:text-neutral-400 px-1"
                        title={list
                          .slice(MAX_CHIPS)
                          .map((it) => (it.type === 'event' ? label(it.e) : leaveLabel(it.l, ds)))
                          .join('\n')}
                      >
                        {t('orgCalendar.more', { n: list.length - MAX_CHIPS })}
                      </span>
                    )}
                  </div>
                );
              })}
            </div>
          </div>
        )}

        {isManager && (
          <ApprovalsList
            pending={toApprove}
            myUserId={myId}
            nameOf={nameOf}
            onOpen={(r) => setOpenLeave({ id: r.id })}
          />
        )}

        {leaveOn && myId && (
          <MyLeave
            orgId={org.id}
            myUserId={myId}
            year={month.getFullYear()}
            onOpen={(r) => setOpenLeave({ id: r.id })}
          />
        )}

        <section>
          <h2 className="text-sm font-semibold mb-2">{t('orgCalendar.thisMonth')}</h2>
          {thisMonth.length === 0 ? (
            <div className="text-xs text-neutral-500 dark:text-neutral-400 py-6 text-center border border-dashed border-neutral-300 dark:border-neutral-700 rounded">
              {t('orgCalendar.nothing')}
            </div>
          ) : (
            <div className="border border-neutral-200 dark:border-neutral-800 rounded divide-y divide-neutral-100 dark:divide-neutral-800">
              {thisMonth.map((e) => (
                <button
                  key={e.id}
                  type="button"
                  onClick={() => open(e)}
                  className="w-full px-3 py-2 flex items-center gap-3 text-sm text-left hover:bg-neutral-50 dark:hover:bg-neutral-800/50"
                >
                  <span className={cn('shrink-0 px-1.5 py-0.5 rounded text-[10px]', KIND_CHIP[e.kind])}>
                    {t(`calendar.kind.${e.kind}` as TKey)}
                  </span>
                  <span className="w-36 shrink-0 tabular-nums text-neutral-600 dark:text-neutral-300">{fmtRange(e)}</span>
                  <span className="flex-1 truncate">{e.title}</span>
                  <span className="shrink-0 text-[11px] text-neutral-500 dark:text-neutral-400">
                    {e.project_id ? projectName.get(e.project_id) ?? '' : t('calendar.orgWide')}
                  </span>
                </button>
              ))}
            </div>
          )}
        </section>
      </div>

      <EventDialog
        state={dialog}
        onClose={() => setDialog(null)}
        orgId={org.id}
        projectId={null}
        canEdit={isAdmin}
      />
      {leaveOn && myId && (
        <>
          <LeaveRequestDialog
            open={!!requestAt}
            onClose={() => setRequestAt(null)}
            orgId={org.id}
            myUserId={myId}
            isManager={isManager}
            people={people}
            initialStart={requestAt?.start}
            initialEnd={requestAt?.end}
          />
          <LeaveDetailDialog
            leaveId={shownLeaveId}
            fallback={openLeave?.fallback ?? null}
            onClose={closeLeave}
            orgId={org.id}
            myUserId={myId}
            isManager={isManager}
            nameOf={nameOf}
          />
        </>
      )}
    </div>
  );
}
