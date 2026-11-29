// The Reports page layout (which columns, in what order, grouped how, with
// which totals) and the engine that turns time entries into report lines.
//
// The page table and every exporter render the same ReportLine[], so what is
// on screen is exactly what downloads. A layout is also what a report
// template stores (report_templates.layout), so normalizeLayout accepts any
// JSON and repairs it rather than trusting it.

import type { TrackerCatalog } from '@/hooks/useTrackerCatalog';
import { durationMs, isoDate } from '@/lib/timeFormat';
import type { TimeEntry } from '@/types/db';

// ----- Columns ---------------------------------------------------------------

export const BASE_COLUMNS = [
  'client', 'project', 'task', 'user', 'date', 'week', 'month', 'start', 'end', 'hours', 'duration', 'notes',
] as const;
export type BaseColumnId = (typeof BASE_COLUMNS)[number];
/** Task L1, L2, …: one level of the task path each (taskL1 is the top-level task). */
export type TaskLevelColumnId = `taskL${number}`;
export type ColumnId = BaseColumnId | TaskLevelColumnId;

export const NUMERIC_COLUMNS: ReadonlySet<ColumnId> = new Set<ColumnId>(['hours', 'duration']);

const TASK_LEVEL = /^taskL([1-9]\d?)$/;

export function taskLevelOf(id: ColumnId): number | null {
  const m = TASK_LEVEL.exec(id);
  return m ? Number(m[1]) : null;
}

function isColumnId(v: unknown): v is ColumnId {
  return typeof v === 'string' && ((BASE_COLUMNS as readonly string[]).includes(v) || TASK_LEVEL.test(v));
}

// ----- Rows ------------------------------------------------------------------

export interface ReportRow {
  client: string;
  project: string;
  /** Full path, "Phase › Task › Sub". */
  task: string;
  /** Path names from the top-level task down; one element for custom text / no task. */
  taskPath: string[];
  /** Matching ids for taskPath (work item ids, or "custom:…" / "none" / "deleted:…"). */
  taskIds: string[];
  user: string;
  date: string;
  /** ISO week, "2026-W44". */
  week: string;
  /** "2026-10". */
  month: string;
  start: string;
  end: string;
  /** For sorting detail rows by time. */
  startAt: string;
  durationMs: number;
  notes: string;
}

export interface RowLabels {
  noTask: string;
  deletedTask: string;
}

export function entryToRow(
  e: TimeEntry,
  catalog: TrackerCatalog,
  personById: Map<string, string>,
  labels: RowLabels,
): ReportRow {
  const project = catalog.projects.find((p) => p.id === e.project_id);
  let taskPath: string[];
  let taskIds: string[];
  if (e.work_item_id) {
    ({ names: taskPath, ids: taskIds } = workItemChain(e.work_item_id, catalog));
    // Deleted (binned) work items are not in the catalog.
    if (!taskPath.length) {
      taskPath = [labels.deletedTask];
      taskIds = [`deleted:${e.work_item_id}`];
    }
  } else if (e.custom_task_text) {
    taskPath = [`“${e.custom_task_text}”`];
    taskIds = [`custom:${e.custom_task_text}`];
  } else {
    taskPath = [labels.noTask];
    taskIds = ['none'];
  }
  const start = new Date(e.start_at);
  const end = e.end_at ? new Date(e.end_at) : start;
  return {
    client: project?.client_name ?? '',
    project: project?.name ?? '',
    task: taskPath.join(' › '),
    taskPath,
    taskIds,
    user: personById.get(e.user_id) ?? '',
    date: isoDate(start),
    week: isoWeek(start),
    month: isoDate(start).slice(0, 7),
    start: start.toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit' }),
    end: end.toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit' }),
    startAt: e.start_at,
    durationMs: durationMs(e.start_at, e.end_at),
    notes: e.notes ?? '',
  };
}

// The work item and its ancestors, top-level first (like workItemPath, plus ids).
function workItemChain(id: string, catalog: TrackerCatalog): { names: string[]; ids: string[] } {
  const byId = new Map(catalog.workItems.map((w) => [w.id, w]));
  const names: string[] = [];
  const ids: string[] = [];
  let cur = byId.get(id);
  while (cur) {
    names.unshift(cur.name);
    ids.unshift(cur.id);
    cur = cur.parent_id ? byId.get(cur.parent_id) : undefined;
  }
  return { names, ids };
}

// ISO 8601 week of the local date: weeks start on Monday, week 1 holds the
// year's first Thursday.
export function isoWeek(d: Date): string {
  const x = new Date(Date.UTC(d.getFullYear(), d.getMonth(), d.getDate()));
  const dow = x.getUTCDay() || 7;
  x.setUTCDate(x.getUTCDate() + 4 - dow);
  const yearStart = Date.UTC(x.getUTCFullYear(), 0, 1);
  const week = Math.ceil(((x.getTime() - yearStart) / 86_400_000 + 1) / 7);
  return `${x.getUTCFullYear()}-W${String(week).padStart(2, '0')}`;
}

/** Deepest task path in the rows: how many Task L columns to offer. */
export function maxTaskDepth(rows: ReportRow[]): number {
  return rows.reduce((m, r) => Math.max(m, r.taskPath.length), 0);
}

function rowText(r: ReportRow, col: ColumnId): string {
  const level = taskLevelOf(col);
  if (level != null) return r.taskPath[level - 1] ?? '';
  switch (col) {
    case 'hours':
    case 'duration':
      return '';
    default:
      return r[col as Exclude<BaseColumnId, 'hours' | 'duration'>];
  }
}

// ----- Layout ----------------------------------------------------------------

export type SortDir = 'asc' | 'desc';

export interface LayoutColumn {
  id: ColumnId;
  visible: boolean;
  /** Grouped columns always come first; their order is the grouping hierarchy. */
  group: boolean;
}

export interface GroupLevel {
  /** A closing "X total" row for each group of this level. */
  subtotal: boolean;
  /** By the group's value (outline order for the task tree), or by its total. */
  sort: 'value' | 'total';
  dir: SortDir;
}

export interface ReportLayout {
  version: 1;
  columns: LayoutColumn[];
  /** Per grouped column. Kept by id so reordering groups keeps their settings. */
  levels: Partial<Record<ColumnId, GroupLevel>>;
  /**
   * null: list every entry. k (1-based): stop at grouping level k, so each of
   * its groups is one summed row and no entries are listed.
   */
  collapseAt: number | null;
  grandTotal: boolean;
  detailSort: { col: ColumnId; dir: SortDir };
}

export const DEFAULT_LEVEL: GroupLevel = { subtotal: true, sort: 'value', dir: 'asc' };

// Like the summary tree the page had before: Client › Project › Task, one
// summed line per task.
export function defaultLayout(): ReportLayout {
  const shown = new Set<ColumnId>(['client', 'project', 'task', 'hours', 'duration']);
  const grouped = new Set<ColumnId>(['client', 'project', 'task']);
  return {
    version: 1,
    columns: BASE_COLUMNS.map((id) => ({ id, visible: shown.has(id), group: grouped.has(id) })),
    levels: {
      client: { ...DEFAULT_LEVEL },
      project: { ...DEFAULT_LEVEL },
      task: { ...DEFAULT_LEVEL },
    },
    collapseAt: 3,
    grandTotal: true,
    detailSort: { col: 'date', dir: 'asc' },
  };
}

/**
 * Any JSON (a stored template, localStorage, an edited layout) → a valid
 * layout offering Task L1…L{taskDepth}. Unknown columns are dropped, missing
 * ones appended hidden, grouped columns moved to the front (they are always
 * shown), numeric columns are never grouped, and settings of levels that are
 * no longer grouped are dropped.
 */
export function normalizeLayout(raw: unknown, taskDepth: number): ReportLayout {
  const d = defaultLayout();
  if (!raw || typeof raw !== 'object') return withTaskLevels(d, taskDepth);
  const p = raw as Record<string, unknown>;

  const seen = new Set<ColumnId>();
  const columns: LayoutColumn[] = [];
  if (Array.isArray(p.columns)) {
    for (const c of p.columns) {
      if (!c || typeof c !== 'object') continue;
      const id = (c as Record<string, unknown>).id;
      if (!isColumnId(id) || seen.has(id)) continue;
      seen.add(id);
      const group = (c as Record<string, unknown>).group === true && !NUMERIC_COLUMNS.has(id);
      columns.push({ id, group, visible: group || (c as Record<string, unknown>).visible === true });
    }
  }
  if (!columns.length) return withTaskLevels(d, taskDepth);
  for (const id of BASE_COLUMNS) if (!seen.has(id)) columns.push({ id, visible: false, group: false });

  const levels: Partial<Record<ColumnId, GroupLevel>> = {};
  const rawLevels = p.levels && typeof p.levels === 'object' ? (p.levels as Record<string, unknown>) : {};
  for (const c of columns) {
    if (!c.group) continue;
    const l = rawLevels[c.id] as Record<string, unknown> | undefined;
    levels[c.id] = {
      subtotal: typeof l?.subtotal === 'boolean' ? l.subtotal : DEFAULT_LEVEL.subtotal,
      sort: l?.sort === 'total' ? 'total' : 'value',
      dir: l?.dir === 'desc' ? 'desc' : 'asc',
    };
  }

  const ds = p.detailSort as Record<string, unknown> | undefined;
  const layout: ReportLayout = {
    version: 1,
    columns,
    levels,
    collapseAt: typeof p.collapseAt === 'number' && Number.isInteger(p.collapseAt) && p.collapseAt >= 1
      ? p.collapseAt
      : null,
    grandTotal: typeof p.grandTotal === 'boolean' ? p.grandTotal : true,
    detailSort: {
      col: isColumnId(ds?.col) ? ds.col : d.detailSort.col,
      dir: ds?.dir === 'desc' ? 'desc' : 'asc',
    },
  };
  return withTaskLevels(layout, taskDepth);
}

// Offer Task L1…L{depth} (keeping deeper ones a layout already uses), order
// grouped columns first, and keep collapseAt within the grouping levels.
function withTaskLevels(layout: ReportLayout, taskDepth: number): ReportLayout {
  const have = new Set(layout.columns.map((c) => c.id));
  const columns = layout.columns.filter((c) => {
    const lvl = taskLevelOf(c.id);
    return lvl == null || lvl <= taskDepth || c.visible || c.group;
  });
  const taskIdx = columns.findIndex((c) => c.id === 'task');
  const missing: LayoutColumn[] = [];
  for (let i = 1; i <= taskDepth; i++) {
    const id: ColumnId = `taskL${i}`;
    if (!have.has(id)) missing.push({ id, visible: false, group: false });
  }
  columns.splice(taskIdx < 0 ? columns.length : taskIdx + 1, 0, ...missing);
  const ordered = [...columns.filter((c) => c.group), ...columns.filter((c) => !c.group)];
  const groups = ordered.filter((c) => c.group).length;
  return {
    ...layout,
    columns: ordered,
    collapseAt: layout.collapseAt == null || groups === 0 ? null : Math.min(layout.collapseAt, groups),
  };
}

export function groupColumns(layout: ReportLayout): ColumnId[] {
  return layout.columns.filter((c) => c.group).map((c) => c.id);
}

export function visibleColumns(layout: ReportLayout): ColumnId[] {
  return layout.columns.filter((c) => c.visible).map((c) => c.id);
}

/** Same layout, ignoring key order: for "does this differ from the template?". */
export function sameLayout(a: ReportLayout, b: ReportLayout): boolean {
  return stableJson(a) === stableJson(b);
}

function stableJson(v: unknown): string {
  if (Array.isArray(v)) return `[${v.map(stableJson).join(',')}]`;
  if (v && typeof v === 'object') {
    return `{${Object.keys(v).sort().map((k) => `${JSON.stringify(k)}:${stableJson((v as Record<string, unknown>)[k])}`).join(',')}}`;
  }
  return JSON.stringify(v);
}

// ----- Lines -----------------------------------------------------------------

export type LineKind = 'header' | 'detail' | 'summary' | 'subtotal' | 'grand';

export interface ReportLine {
  kind: LineKind;
  key: string;
  /** Text cells; hours/duration come from ms. */
  text: Partial<Record<ColumnId, string>>;
  /** Extra indent of a text cell (task tree depth). */
  indent: Partial<Record<ColumnId, number>>;
  /** Summed time, or null where nothing is summed (group headers). */
  ms: number | null;
  /** Entries covered by this line. */
  count: number;
  /** Keys of the header lines this line sits under, outermost first. */
  ancestors: string[];
}

export interface LineLabels {
  /** "{name} total" */
  total: (name: string) => string;
  grandTotal: string;
  /** Under a parent task: time logged on the parent itself. */
  direct: string;
  /** A group whose value is empty. */
  empty: string;
}

export function buildReport(
  rows: ReportRow[],
  layout: ReportLayout,
  catalog: TrackerCatalog,
  labels: LineLabels,
): ReportLine[] {
  const groups = groupColumns(layout);
  const position = new Map(catalog.workItems.map((w) => [w.id, w.position]));
  const out: ReportLine[] = [];
  const sum = (rs: ReportRow[]) => rs.reduce((s, r) => s + r.durationMs, 0);
  const collapseAt = layout.collapseAt;

  const emitDetails = (rs: ReportRow[], ancestors: string[], keyBase: string) => {
    const { col, dir } = layout.detailSort;
    const sorted = [...rs].sort((a, b) => {
      const c = compareRows(a, b, col);
      return (dir === 'desc' ? -c : c) || a.startAt.localeCompare(b.startAt);
    });
    sorted.forEach((r, i) => {
      const text: Partial<Record<ColumnId, string>> = {};
      for (const c of layout.columns) if (!c.group && c.visible) text[c.id] = rowText(r, c.id);
      out.push({ kind: 'detail', key: `${keyBase}#${i}`, text, indent: {}, ms: r.durationMs, count: 1, ancestors });
    });
  };

  // One group of level `li`: a summed line when this is the collapse level,
  // otherwise a header, its contents and an optional subtotal.
  const emitGroup = (
    col: ColumnId,
    li: number,
    label: string,
    indent: number,
    rs: ReportRow[],
    ancestors: string[],
    key: string,
    contents: (ancestors: string[]) => void,
    leaf: boolean,
  ) => {
    const level = layout.levels[col] ?? DEFAULT_LEVEL;
    const ind = indent ? { [col]: indent } : {};
    if (leaf && collapseAt === li + 1) {
      out.push({ kind: 'summary', key, text: { [col]: label }, indent: ind, ms: sum(rs), count: rs.length, ancestors });
      return;
    }
    out.push({ kind: 'header', key, text: { [col]: label }, indent: ind, ms: null, count: rs.length, ancestors });
    contents([...ancestors, key]);
    if (level.subtotal) {
      out.push({
        kind: 'subtotal', key: `${key}=`, text: { [col]: labels.total(label) }, indent: ind,
        ms: sum(rs), count: rs.length, ancestors,
      });
    }
  };

  const emitLevel = (rs: ReportRow[], li: number, ancestors: string[], keyBase: string) => {
    if (li >= groups.length) {
      emitDetails(rs, ancestors, keyBase);
      return;
    }
    const col = groups[li];
    const level = layout.levels[col] ?? DEFAULT_LEVEL;
    if (col === 'task') {
      emitTaskTree(buildTaskTree(rs, position), col, li, 0, ancestors, keyBase, level);
      return;
    }
    const byValue = new Map<string, ReportRow[]>();
    for (const r of rs) {
      const v = rowText(r, col);
      const list = byValue.get(v);
      if (list) list.push(r);
      else byValue.set(v, [r]);
    }
    const entries = [...byValue.entries()].map(([v, list]) => ({ v, list, ms: sum(list) }));
    entries.sort((a, b) => {
      const c = level.sort === 'total' ? a.ms - b.ms : compareValues(a.v, b.v);
      return level.dir === 'desc' ? -c : c;
    });
    for (const g of entries) {
      const key = `${keyBase}/${col}:${g.v}`;
      emitGroup(col, li, g.v || labels.empty, 0, g.list, ancestors, key,
        (anc) => emitLevel(g.list, li + 1, anc, key), true);
    }
  };

  // The task level follows the work-item tree at any depth. A task with
  // sub-tasks is a header over them (plus a "direct" line for time logged on
  // the task itself); a task without is a group like any other level's.
  const emitTaskTree = (
    nodes: TaskNode[],
    col: ColumnId,
    li: number,
    depth: number,
    ancestors: string[],
    keyBase: string,
    level: GroupLevel,
  ) => {
    const sorted = [...nodes].sort((a, b) => {
      const c = level.sort === 'total' ? a.ms - b.ms : a.order - b.order || compareValues(a.label, b.label);
      return level.dir === 'desc' ? -c : c;
    });
    for (const n of sorted) {
      const key = `${keyBase}/task:${n.id}`;
      if (!n.children.length) {
        emitGroup(col, li, n.label, depth, n.direct, ancestors, key,
          (anc) => emitLevel(n.direct, li + 1, anc, key), true);
        continue;
      }
      emitGroup(col, li, n.label, depth, n.all, ancestors, key, (anc) => {
        if (n.direct.length) {
          const dkey = `${key}/direct`;
          emitGroup(col, li, labels.direct, depth + 1, n.direct, anc, dkey,
            (anc2) => emitLevel(n.direct, li + 1, anc2, dkey), true);
        }
        emitTaskTree(n.children, col, li, depth + 1, anc, key, level);
      }, false);
    }
  };

  emitLevel(rows, 0, [], '');
  if (layout.grandTotal && rows.length) {
    const first = layout.columns.find((c) => c.visible && !NUMERIC_COLUMNS.has(c.id))?.id;
    out.push({
      kind: 'grand', key: '=', text: first ? { [first]: labels.grandTotal } : {}, indent: {},
      ms: sum(rows), count: rows.length, ancestors: [],
    });
  }
  return out;
}

interface TaskNode {
  id: string;
  label: string;
  /** Outline position among its siblings; custom text / no task after work items. */
  order: number;
  /** Entries logged on this task itself. */
  direct: ReportRow[];
  /** Entries on this task and everything under it. */
  all: ReportRow[];
  ms: number;
  children: TaskNode[];
}

function buildTaskTree(rows: ReportRow[], position: Map<string, number>): TaskNode[] {
  const roots: TaskNode[] = [];
  const byId = new Map<string, TaskNode>();
  for (const r of rows) {
    let siblings = roots;
    let parentKey = '';
    r.taskIds.forEach((id, i) => {
      const k = `${parentKey}>${id}`;
      let n = byId.get(k);
      if (!n) {
        n = {
          id, label: r.taskPath[i], order: position.get(id) ?? Number.MAX_SAFE_INTEGER,
          direct: [], all: [], ms: 0, children: [],
        };
        byId.set(k, n);
        siblings.push(n);
      }
      n.all.push(r);
      n.ms += r.durationMs;
      if (i === r.taskIds.length - 1) n.direct.push(r);
      siblings = n.children;
      parentKey = k;
    });
  }
  return roots;
}

const collator = new Intl.Collator(undefined, { numeric: true, sensitivity: 'base' });

// Empty values after the rest (in ascending order).
function compareValues(a: string, b: string): number {
  if (!a !== !b) return a ? -1 : 1;
  return collator.compare(a, b);
}

function compareRows(a: ReportRow, b: ReportRow, col: ColumnId): number {
  switch (col) {
    case 'hours':
    case 'duration':
      return a.durationMs - b.durationMs;
    case 'date':
    case 'week':
    case 'month':
    case 'start':
      return a.startAt.localeCompare(b.startAt);
    default:
      return compareValues(rowText(a, col), rowText(b, col));
  }
}
