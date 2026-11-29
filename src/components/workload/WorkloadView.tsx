import { useEffect, useLayoutEffect, useMemo, useRef, useState, type CSSProperties } from 'react';
import { Link } from '@tanstack/react-router';
import { AlertTriangle, ZoomIn, ZoomOut } from 'lucide-react';
import { Avatar } from '@/components/ui/Avatar';
import { useT } from '@/lib/i18n';
import { cn } from '@/lib/utils';
import {
  addDays,
  buildDayAxis,
  computeRange,
  diffDays,
  isWorkingDay,
  isoDow,
  parseDate,
  startOfDay,
  toDateString,
  type WorkCalendar,
} from '@/components/gantt/ganttUtils';
import { isOverdue, packByProject, type PlacedTask } from '@/lib/workload';
import type { WhosOut, WorkItem } from '@/types/db';
import type { WorkloadPerson } from '@/hooks/useWorkloadData';

export interface WorkloadRow {
  person: WorkloadPerson;
  tasks: WorkItem[];
}

interface Props {
  rows: WorkloadRow[];
  calendar: WorkCalendar;
  projectNameById: Map<string, string>;
  /** Parent names per task, outermost first (see useWorkloadData). */
  ancestorNamesById: Map<string, string[]>;
  /** Leave per person (org_whos_out): shaded behind their bars. Leave never moves tasks. */
  leaveByUser?: Map<string, WhosOut[]>;
}

const PEOPLE_W = 240;
const HEADER_H = 48;
const TOP_TIER_H = 22;
const PERSON_HEADER_H = 30;
const BAR_H = 20;
const LANE_GAP = 4;
const ROW_PAD = 5;

// Continuous axis padding (calendar days) so you can scroll into empty time.
const PAD_LEFT = 30;
const PAD_RIGHT = 120;

const ZOOM_MIN = 2;
const ZOOM_MAX = 100;
const DEFAULT_DAY_WIDTH = 12; // ≈ "week" preset
const OFF_RATIO = 0.3;

// Day/Week/Month act as zoom presets (column width per working day).
const PRESETS = [
  { key: 'day' as const, width: 28 },
  { key: 'week' as const, width: 12 },
  { key: 'month' as const, width: 4 },
];

type HeaderMode = 'day' | 'week' | 'month';
function headerModeFor(dayWidth: number): HeaderMode {
  if (dayWidth >= 18) return 'day';
  if (dayWidth >= 6) return 'week';
  return 'month';
}

// Diagonal stripes for the part of an overdue task that has run past its end date.
const LATE_TAIL_STYLE: CSSProperties = {
  backgroundImage:
    'repeating-linear-gradient(135deg, rgb(239 68 68 / 0.45) 0 4px, rgb(239 68 68 / 0.15) 4px 8px)',
};

function laneRowHeight(laneCount: number): number {
  return Math.max(30, ROW_PAD * 2 + laneCount * BAR_H + (laneCount - 1) * LANE_GAP);
}

// Status colouring matches the Gantt's progress/overdue conventions.
function barColor(item: WorkItem, today: string): string {
  if (isOverdue(item, today)) {
    return 'bg-red-500/85 hover:bg-red-500 text-white';
  }
  if (item.progress >= 100) return 'bg-emerald-500/85 hover:bg-emerald-500 text-white';
  if (item.progress > 0) return 'bg-blue-500/85 hover:bg-blue-500 text-white';
  return 'bg-neutral-400 hover:bg-neutral-500 text-white dark:bg-neutral-600 dark:hover:bg-neutral-500';
}

export function WorkloadView({ rows, calendar, projectNameById, ancestorNamesById, leaveByUser }: Props) {
  const t = useT();
  const today = toDateString(new Date());
  // eslint-disable-next-line react-hooks/exhaustive-deps -- recompute only when the day changes
  const todayDate = useMemo(() => startOfDay(new Date()), [today]);

  const scrollRef = useRef<HTMLDivElement>(null);
  const [viewportWidth, setViewportWidth] = useState(0);
  useEffect(() => {
    const el = scrollRef.current;
    if (!el) return;
    setViewportWidth(el.clientWidth);
    const ro = new ResizeObserver(() => setViewportWidth(el.clientWidth));
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  const [dayWidth, setDayWidth] = useState(DEFAULT_DAY_WIDTH);
  const dayWidthRef = useRef(dayWidth);
  useEffect(() => {
    dayWidthRef.current = dayWidth;
  }, [dayWidth]);

  // Continuous date range derived from all visible tasks, padded generously so the
  // timeline scrolls past the data on both sides.
  const allTasks = useMemo(() => rows.flatMap((r) => r.tasks), [rows]);
  const range = useMemo(() => computeRange(allTasks), [allTasks]);
  const viewStart = useMemo(() => addDays(range.start, -PAD_LEFT), [range.start]);
  // Overdue tails run to today, so the axis must always reach it.
  const rangeDays = Math.max(range.days, diffDays(todayDate, range.start) + 1);
  const baseDays = rangeDays + PAD_LEFT + PAD_RIGHT;
  const effectiveDays = Math.max(baseDays, Math.ceil(viewportWidth / Math.max(2, dayWidth)));

  const offWidth = Math.max(2, Math.round(dayWidth * OFF_RATIO));
  const axis = useMemo(
    () => buildDayAxis(viewStart, effectiveDays, dayWidth, offWidth, calendar),
    [viewStart, effectiveDays, dayWidth, offWidth, calendar],
  );
  const axisRef = useRef(axis);
  useEffect(() => {
    axisRef.current = axis;
  }, [axis]);

  const headerMode = headerModeFor(dayWidth);

  // Center on today whenever the date range changes (initial + on filter changes).
  useEffect(() => {
    if (!scrollRef.current) return;
    const todayX = axisRef.current.xOf(diffDays(startOfDay(new Date()), viewStart));
    scrollRef.current.scrollLeft = Math.max(0, todayX - 200);
  }, [viewStart]);

  // Re-pin the day under the cursor (or viewport center) after a zoom changes the axis.
  const pendingZoom = useRef<{ dayIndex: number; frac: number; ax: number } | null>(null);
  useLayoutEffect(() => {
    const p = pendingZoom.current;
    if (!p || !scrollRef.current) return;
    pendingZoom.current = null;
    const newAnchorPx = axis.xOf(p.dayIndex) + p.frac * axis.widthOf(p.dayIndex);
    scrollRef.current.scrollLeft = newAnchorPx - p.ax;
  }, [axis]);

  function applyZoom(nextWidth: number, anchorClientX?: number) {
    const el = scrollRef.current;
    if (!el) return;
    const next = Math.max(ZOOM_MIN, Math.min(ZOOM_MAX, nextWidth));
    const cur = dayWidthRef.current;
    if (next === cur) return;
    const rect = el.getBoundingClientRect();
    const ax = anchorClientX != null ? anchorClientX - rect.left : el.clientWidth / 2;
    const cAxis = axisRef.current;
    const anchorPx = el.scrollLeft + ax;
    const dayIndex = cAxis.indexAtX(anchorPx);
    const frac = (anchorPx - cAxis.xOf(dayIndex)) / cAxis.widthOf(dayIndex);
    pendingZoom.current = { dayIndex, frac, ax };
    setDayWidth(next);
  }
  function zoomBy(factor: number, anchorClientX?: number) {
    applyZoom(dayWidthRef.current * factor, anchorClientX);
  }
  function scrollToToday() {
    const el = scrollRef.current;
    if (!el) return;
    el.scrollLeft = Math.max(0, axisRef.current.xOf(diffDays(startOfDay(new Date()), viewStart)) - 200);
  }

  // Ctrl/⌘+wheel = zoom (anchored at cursor); Shift+wheel = horizontal pan.
  // Plain wheel falls through to native vertical scroll.
  useEffect(() => {
    const el = scrollRef.current;
    if (!el) return;
    function onWheel(e: WheelEvent) {
      if (e.ctrlKey || e.metaKey) {
        e.preventDefault();
        zoomBy(e.deltaY < 0 ? 1.15 : 1 / 1.15, e.clientX);
        return;
      }
      if (e.shiftKey && e.deltaY !== 0 && e.deltaX === 0) {
        e.preventDefault();
        el!.scrollLeft += e.deltaY;
      }
    }
    el.addEventListener('wheel', onWheel, { passive: false });
    return () => el.removeEventListener('wheel', onWheel);
  }, []); // eslint-disable-line react-hooks/exhaustive-deps -- zoomBy reads live refs

  // Group each person's tasks by project, lane-packed independently.
  const groups = useMemo(
    () =>
      rows.map((row) => {
        const projects = packByProject(row.tasks, todayDate, calendar)
          .map((pr) => ({
            ...pr,
            name: projectNameById.get(pr.projectId) ?? '—',
            height: laneRowHeight(pr.laneCount),
          }))
          .sort((a, b) => a.name.localeCompare(b.name));
        return {
          person: row.person,
          projects,
          taskCount: row.tasks.length,
          workDays: projects.reduce((s, p) => s + p.workDays, 0),
          overdueCount: projects.reduce((s, p) => s + p.overdueCount, 0),
          lateDays: projects.reduce((s, p) => s + p.lateDays, 0),
        };
      }),
    [rows, calendar, projectNameById, todayDate],
  );

  // Project sub-rows by `${personId}:${projectId}`, for scrolling one into view.
  const subRowRefs = useRef(new Map<string, HTMLDivElement>());
  const [highlightId, setHighlightId] = useState<string | null>(null);
  useEffect(() => {
    if (!highlightId) return;
    const timer = window.setTimeout(() => setHighlightId(null), 1600);
    return () => window.clearTimeout(timer);
  }, [highlightId]);

  // Bring a person's oldest overdue task into view and pulse it.
  function jumpToOldestOverdue(personId: string) {
    const g = groups.find((x) => x.person.user_id === personId);
    const el = scrollRef.current;
    if (!g || !el) return;
    let oldest: { p: PlacedTask; projectId: string } | null = null;
    for (const pr of g.projects) {
      for (const p of pr.placed) {
        if (p.overdue && (!oldest || p.end < oldest.p.end)) oldest = { p, projectId: pr.projectId };
      }
    }
    if (!oldest) return;
    el.scrollLeft = Math.max(0, axis.xOf(diffDays(oldest.p.start, viewStart)) - 200);
    subRowRefs.current.get(`${personId}:${oldest.projectId}`)?.scrollIntoView({ block: 'nearest' });
    setHighlightId(oldest.p.item.id);
  }

  // Header ticks + month band + non-working shading.
  const { months, ticks, offDays } = useMemo(() => {
    const months: { x: number; label: string }[] = [];
    const ticks: { x: number; width: number; top: string; bottom: string }[] = [];
    const offDays: { x: number; width: number }[] = [];
    for (let i = 0; i < effectiveDays; i++) {
      const d = addDays(viewStart, i);
      const x = axis.xOf(i);
      const working = isWorkingDay(d, calendar);
      if (!working) offDays.push({ x, width: axis.widthOf(i) });
      if (i === 0 || d.getDate() === 1) {
        months.push({ x, label: d.toLocaleDateString(undefined, { month: 'short', year: '2-digit' }) });
      }
      if (headerMode === 'day') {
        ticks.push({
          x,
          width: axis.widthOf(i),
          top: working ? d.toLocaleDateString(undefined, { weekday: 'narrow' }) : '',
          bottom: working ? String(d.getDate()) : '',
        });
      } else if (headerMode === 'week') {
        if (i === 0 || isoDow(d) === 1) {
          ticks.push({
            x,
            width: 0,
            top: '',
            bottom: `${d.getDate()} ${d.toLocaleDateString(undefined, { month: 'short' })}`,
          });
        }
      }
    }
    return { months, ticks, offDays };
  }, [axis, viewStart, effectiveDays, headerMode, calendar]);

  const todayIdx = diffDays(new Date(), viewStart);
  const todayX = todayIdx >= 0 && todayIdx <= effectiveDays ? axis.xOf(todayIdx) : null;
  const contentW = PEOPLE_W + axis.total;

  // A person's leave as shaded spans behind their bars (approved solid, pending hatched).
  function renderLeave(userId: string, height: number) {
    const list = leaveByUser?.get(userId);
    if (!list?.length) return null;
    return list.map((l) => {
      const s = parseDate(l.start_date);
      const e = parseDate(l.end_date);
      if (!s || !e) return null;
      const a = diffDays(s, viewStart);
      const b = diffDays(e, viewStart) + 1;
      if (b < 0 || a > effectiveDays) return null;
      const x = axis.xOf(Math.max(0, a));
      const w = axis.xOf(Math.min(effectiveDays, b)) - x;
      return (
        <div
          key={l.id}
          title={t(l.status === 'pending' ? 'leave.statuses.pending' : 'leave.onLeave')}
          className={cn(
            'absolute top-0 pointer-events-none',
            l.status === 'approved'
              ? 'bg-teal-200/50 dark:bg-teal-800/30'
              : 'bg-[repeating-linear-gradient(45deg,transparent,transparent_4px,rgba(20,184,166,0.2)_4px,rgba(20,184,166,0.2)_8px)]',
          )}
          style={{ left: x, width: Math.max(w, 1), height }}
        />
      );
    });
  }

  function renderBars(placed: PlacedTask[]) {
    return placed.map((p) => {
      const startIdx = diffDays(p.start, viewStart);
      const endIdx = diffDays(p.end, viewStart);
      const visualEndIdx = diffDays(p.visualEnd, viewStart);
      if (visualEndIdx < 0 || startIdx > effectiveDays - 1) return null;
      const top = ROW_PAD + p.lane * (BAR_H + LANE_GAP);
      // Project and parent chain first: a bare task name ("Review", "Phase 2")
      // means little without the summary tasks it sits under.
      const ancestors = ancestorNamesById.get(p.item.id) ?? [];
      const path = [projectNameById.get(p.item.project_id), ...ancestors].filter(Boolean).join(' › ');
      // On the bar: the name, then its immediate parent dimmed (truncates first).
      const parentName = ancestors[ancestors.length - 1];
      const label = (
        <>
          {p.item.name}
          {parentName && <span className="opacity-60"> · {parentName}</span>}
        </>
      );
      const title =
        `${path ? `${path}\n` : ''}${p.item.name}\n${p.item.start_date} → ${p.item.end_date}` +
        (p.overdue ? `\n⚠ ${t('workload.lateTooltip', { days: p.lateDays })}` : '');
      const link = {
        to: '/projects/$projectId',
        params: { projectId: p.item.project_id },
        search: { item: p.item.id, view: 'gantt' as const },
        title,
      };
      const highlight = highlightId === p.item.id ? 'ring-2 ring-red-400 ring-offset-1 animate-pulse' : '';

      const out = [];
      if (endIdx >= 0) {
        const left = Math.max(0, axis.xOf(startIdx));
        const right = Math.min(axis.total, axis.xOf(endIdx + 1));
        out.push(
          <Link
            key={p.item.id}
            {...link}
            className={`absolute rounded px-1.5 flex items-center text-[11px] truncate shadow-sm ${barColor(p.item, today)} ${highlight}`}
            style={{ left, width: Math.max(4, right - left), top, height: BAR_H }}
          >
            <span className="truncate">{label}</span>
          </Link>,
        );
      }
      // Carry-forward tail: the day after the planned end through today. If the planned
      // span is scrolled out of the axis, the tail carries the name instead.
      if (p.overdue && visualEndIdx > endIdx) {
        const left = Math.max(0, axis.xOf(Math.max(0, endIdx + 1)));
        const right = Math.min(axis.total, axis.xOf(visualEndIdx + 1));
        out.push(
          <Link
            key={`${p.item.id}:late`}
            {...link}
            className={cn(
              'absolute rounded-r border border-red-500/70 px-1.5 flex items-center text-[11px] truncate text-red-800 dark:text-red-200 hover:brightness-110',
              endIdx < 0 ? 'rounded-l' : 'border-l-0',
              highlight,
            )}
            style={{ ...LATE_TAIL_STYLE, left, width: Math.max(4, right - left), top, height: BAR_H }}
          >
            {endIdx < 0 && <span className="truncate">{label}</span>}
          </Link>,
        );
      }
      return out;
    });
  }

  return (
    <div className="h-full flex flex-col">
      {/* Timeline toolbar: zoom presets + Today + zoom controls. */}
      <div className="shrink-0 flex items-center gap-2 px-4 py-1.5 border-b border-neutral-200 dark:border-neutral-800">
        <div className="inline-flex bg-neutral-100 dark:bg-neutral-800 rounded p-0.5">
          {PRESETS.map((p) => (
            <button
              key={p.key}
              onClick={() => applyZoom(p.width)}
              className={cn(
                'px-2.5 h-6 text-[11px] rounded',
                headerMode === p.key
                  ? 'bg-white dark:bg-neutral-900 shadow-sm text-neutral-900 dark:text-neutral-100'
                  : 'text-neutral-600 dark:text-neutral-300 hover:bg-neutral-200 dark:hover:bg-neutral-700',
              )}
            >
              {t(`workload.${p.key}`)}
            </button>
          ))}
        </div>
        <button
          onClick={scrollToToday}
          className="h-6 px-2 rounded text-[11px] text-neutral-600 dark:text-neutral-300 hover:bg-neutral-100 dark:hover:bg-neutral-800"
        >
          {t('workload.today')}
        </button>

        <div className="flex-1" />

        <span className="text-[10px] text-neutral-400 dark:text-neutral-500 hidden md:inline">
          {t('workload.zoomHint')}
        </span>
        <div className="flex items-center gap-1">
          <button
            onClick={() => zoomBy(1 / 1.25)}
            disabled={dayWidth <= ZOOM_MIN}
            aria-label={t('workload.zoomOut')}
            title={t('workload.zoomOut')}
            className="p-1 rounded hover:bg-neutral-100 dark:hover:bg-neutral-800 disabled:opacity-40"
          >
            <ZoomOut size={14} />
          </button>
          <button
            onClick={() => applyZoom(DEFAULT_DAY_WIDTH)}
            title={t('workload.resetZoom')}
            className="px-1.5 h-6 rounded hover:bg-neutral-100 dark:hover:bg-neutral-800 text-[10px] tabular-nums text-neutral-500 dark:text-neutral-400"
          >
            {Math.round((dayWidth / DEFAULT_DAY_WIDTH) * 100)}%
          </button>
          <button
            onClick={() => zoomBy(1.25)}
            disabled={dayWidth >= ZOOM_MAX}
            aria-label={t('workload.zoomIn')}
            title={t('workload.zoomIn')}
            className="p-1 rounded hover:bg-neutral-100 dark:hover:bg-neutral-800 disabled:opacity-40"
          >
            <ZoomIn size={14} />
          </button>
        </div>
      </div>

      <div ref={scrollRef} className="flex-1 min-h-0 overflow-auto bg-white dark:bg-neutral-950">
        <div className="relative" style={{ width: contentW, minWidth: '100%' }}>
          {/* Background layer: weekend/holiday shading + today line (behind rows). */}
          <div
            className="absolute pointer-events-none"
            style={{ left: PEOPLE_W, top: HEADER_H, width: axis.total, bottom: 0 }}
          >
            {offDays.map((o, i) => (
              <div
                key={i}
                className="absolute top-0 bottom-0 bg-neutral-100/70 dark:bg-neutral-900/50"
                style={{ left: o.x, width: o.width }}
              />
            ))}
            {todayX !== null && (
              <div className="absolute top-0 bottom-0 w-px bg-red-400/70" style={{ left: todayX }} />
            )}
          </div>

          {/* Header (sticky top). */}
          <div
            className="sticky top-0 z-20 flex bg-white dark:bg-neutral-950 border-b border-neutral-200 dark:border-neutral-800"
            style={{ height: HEADER_H }}
          >
            <div
              className="sticky left-0 z-30 shrink-0 flex items-end px-3 pb-1 bg-white dark:bg-neutral-950 border-r border-neutral-200 dark:border-neutral-800 text-[10px] uppercase tracking-wide text-neutral-500 dark:text-neutral-400"
              style={{ width: PEOPLE_W }}
            >
              {t('workload.person')}
            </div>
            <div className="relative" style={{ width: axis.total }}>
              <div className="relative" style={{ height: TOP_TIER_H }}>
                {months.map((m, i) => (
                  <div
                    key={i}
                    className="absolute top-1 text-[10px] font-medium text-neutral-600 dark:text-neutral-300 whitespace-nowrap"
                    style={{ left: m.x + 2 }}
                  >
                    {m.label}
                  </div>
                ))}
              </div>
              <div className="relative" style={{ height: HEADER_H - TOP_TIER_H }}>
                {ticks.map((tk, i) =>
                  headerMode === 'day' ? (
                    <div
                      key={i}
                      className="absolute top-0 text-center leading-tight"
                      style={{ left: tk.x, width: tk.width }}
                    >
                      <div className="text-[8px] text-neutral-400 dark:text-neutral-500">{tk.top}</div>
                      <div className="text-[10px] tabular-nums text-neutral-600 dark:text-neutral-300">
                        {tk.bottom}
                      </div>
                    </div>
                  ) : (
                    <div
                      key={i}
                      className="absolute top-1 text-[10px] tabular-nums text-neutral-600 dark:text-neutral-300 whitespace-nowrap"
                      style={{ left: tk.x + 2 }}
                    >
                      {tk.bottom}
                    </div>
                  ),
                )}
              </div>
            </div>
          </div>

          {/* Person groups. */}
          {groups.map((g) => (
            <div key={g.person.user_id} className="border-t-2 border-neutral-300 dark:border-neutral-700">
              {/* Person band. It holds no bars, so its details run on into the
                  timeline instead of squeezing into the people column; sticky,
                  and capped at the visible width, so they stay in view while
                  scrolling sideways. */}
              <div className="flex bg-neutral-100 dark:bg-neutral-900" style={{ height: PERSON_HEADER_H }}>
                <div
                  className="sticky left-0 z-10 flex items-center gap-2 px-3 bg-neutral-100 dark:bg-neutral-900 whitespace-nowrap"
                  style={{ minWidth: PEOPLE_W, maxWidth: viewportWidth > 0 ? viewportWidth : undefined }}
                >
                  <Avatar user={g.person} size="xs" />
                  <span className="min-w-0 text-xs font-semibold truncate text-neutral-800 dark:text-neutral-100">
                    {g.person.display_name}
                  </span>
                  {g.person.is_guest && (
                    <span
                      title={t('workload.guestHint')}
                      className="shrink-0 rounded-full bg-violet-100 text-violet-800 dark:bg-violet-950 dark:text-violet-300 px-1.5 h-4 inline-flex items-center text-[10px] font-medium"
                    >
                      {t('workload.guest')}
                    </span>
                  )}
                  {leaveByUser?.get(g.person.user_id)?.some((l) => l.status === 'approved' && l.start_date <= today && l.end_date >= today) && (
                    <span className="shrink-0 rounded-full bg-teal-100 text-teal-800 dark:bg-teal-950 dark:text-teal-300 px-1.5 h-4 inline-flex items-center text-[10px] font-medium">
                      {t('leave.onLeave')}
                    </span>
                  )}
                  {g.overdueCount > 0 && (
                    <button
                      onClick={() => jumpToOldestOverdue(g.person.user_id)}
                      title={t('workload.jumpToOverdue')}
                      className="shrink-0 inline-flex items-center gap-0.5 rounded-full bg-red-100 text-red-700 hover:bg-red-200 dark:bg-red-950 dark:text-red-300 dark:hover:bg-red-900 px-1.5 h-4 text-[10px] font-medium tabular-nums whitespace-nowrap"
                    >
                      <AlertTriangle size={10} />
                      {t('workload.overdueChip', { n: g.overdueCount })}
                    </button>
                  )}
                  <span className="shrink-0 pl-1 text-[10px] text-neutral-500 dark:text-neutral-400 tabular-nums">
                    {t('workload.taskSummary', { tasks: g.taskCount, days: g.workDays })}
                    {g.lateDays > 0 && (
                      <span className="text-red-600 dark:text-red-400">
                        {' · '}
                        {t('workload.lateSuffix', { days: g.lateDays })}
                      </span>
                    )}
                  </span>
                </div>
              </div>

              {/* One sub-row per project */}
              {g.projects.map((pr) => (
                <div
                  key={pr.projectId}
                  ref={(el) => {
                    const key = `${g.person.user_id}:${pr.projectId}`;
                    if (el) subRowRefs.current.set(key, el);
                    else subRowRefs.current.delete(key);
                  }}
                  className="flex border-t border-neutral-100 dark:border-neutral-900/80"
                  style={{ height: pr.height }}
                >
                  <div
                    className="sticky left-0 z-10 shrink-0 flex items-center gap-1.5 pl-8 pr-3 bg-white dark:bg-neutral-950 border-r border-neutral-200 dark:border-neutral-800"
                    style={{ width: PEOPLE_W }}
                  >
                    <span
                      className={cn(
                        'h-1.5 w-1.5 rounded-full shrink-0',
                        pr.overdueCount > 0 ? 'bg-red-500' : 'bg-neutral-400 dark:bg-neutral-600',
                      )}
                    />
                    <span className="text-[11px] truncate text-neutral-700 dark:text-neutral-300" title={pr.name}>
                      {pr.name}
                    </span>
                    <span
                      className={cn(
                        'ml-auto text-[10px] tabular-nums',
                        pr.overdueCount > 0
                          ? 'text-red-600 dark:text-red-400 font-medium'
                          : 'text-neutral-400 dark:text-neutral-500',
                      )}
                      title={pr.overdueCount > 0 ? t('workload.overdueChip', { n: pr.overdueCount }) : undefined}
                    >
                      {pr.placed.length}
                    </span>
                  </div>
                  <div className="relative" style={{ width: axis.total, height: pr.height }}>
                    {renderLeave(g.person.user_id, pr.height)}
                    {renderBars(pr.placed)}
                  </div>
                </div>
              ))}
            </div>
          ))}
        </div>
      </div>
    </div>
  );
}
