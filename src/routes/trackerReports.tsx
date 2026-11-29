import { useEffect, useMemo, useState } from 'react';
import { Download, Filter as FilterIcon } from 'lucide-react';
import { Button } from '@/components/ui/Button';
import { Input } from '@/components/ui/Input';
import { Select } from '@/components/ui/Select';
import { useT } from '@/lib/i18n';
import { useReportEntries } from '@/hooks/useTimeEntries';
import { useOrgTrackerCatalog, workItemPath, type TrackerCatalog } from '@/hooks/useTrackerCatalog';
import { useTrackerPeople } from '@/hooks/useTrackerPeople';
import { useReportTemplates } from '@/hooks/useReportTemplates';
import { formatHM, formatHoursDecimal, isoDate } from '@/lib/timeFormat';
import { exportCSV, exportExcel, exportPDF, type ReportExport } from '@/lib/exporters/trackerExports';
import { exportClockifyCSV } from '@/lib/exporters/timeEntriesCsv';
import {
  buildReport,
  defaultLayout,
  entryToRow,
  maxTaskDepth,
  normalizeLayout,
  sameLayout,
  visibleColumns,
  type ReportLayout,
  type ReportRow,
} from '@/lib/reportLayout';
import { ReportCharts } from '@/components/tracker/ReportCharts';
import { ReportColumnsBar } from '@/components/tracker/report/ReportColumnsBar';
import { ReportTable } from '@/components/tracker/report/ReportTable';
import { ReportTemplatePicker } from '@/components/tracker/report/ReportTemplatePicker';
import { useColumnLabel } from '@/components/tracker/report/columnLabel';
import { toast } from 'sonner';
import type { TimeEntry } from '@/types/db';

type TaskMode = 'all' | 'noTask' | 'workItem' | 'custom';

interface Filters {
  since: string; // YYYY-MM-DD inclusive
  until: string; // YYYY-MM-DD exclusive (one day after the last day included)
  user_id: string;
  client_id: string;
  project_id: string;
  work_item_id: string;
  task_mode: TaskMode;
  custom_query: string;
}

function defaultFilters(): Filters {
  const now = new Date();
  const since = new Date(now.getFullYear(), now.getMonth(), 1);
  const until = new Date(now.getFullYear(), now.getMonth() + 1, 1);
  return {
    since: isoDate(since),
    until: isoDate(until),
    user_id: '',
    client_id: '',
    project_id: '',
    work_item_id: '',
    task_mode: 'all',
    custom_query: '',
  };
}

// The filters survive navigating away and back. sessionStorage rather than the
// localStorage the other pages use: the default range is "this month", and a
// remembered range coming back days or weeks later would silently report on a
// stale period.
const FILTERS_KEY = 'vn.trackerReports.filters';
const TASK_MODES: TaskMode[] = ['all', 'noTask', 'workItem', 'custom'];
const ISO_DAY = /^\d{4}-\d{2}-\d{2}$/;

function loadFilters(): Filters {
  const d = defaultFilters();
  try {
    const raw = sessionStorage.getItem(FILTERS_KEY);
    if (!raw) return d;
    const p = JSON.parse(raw) as Record<string, unknown>;
    const str = (v: unknown, fallback: string) => (typeof v === 'string' ? v : fallback);
    const since = str(p.since, d.since);
    const until = str(p.until, d.until);
    return {
      since: ISO_DAY.test(since) ? since : d.since,
      until: ISO_DAY.test(until) ? until : d.until,
      user_id: str(p.user_id, ''),
      client_id: str(p.client_id, ''),
      project_id: str(p.project_id, ''),
      work_item_id: str(p.work_item_id, ''),
      task_mode: TASK_MODES.includes(p.task_mode as TaskMode) ? (p.task_mode as TaskMode) : 'all',
      custom_query: str(p.custom_query, ''),
    };
  } catch {
    return d;
  }
}

// The report layout (and the template it came from) is remembered per browser
// across visits: unlike the filters it does not go stale.
const LAYOUT_KEY = 'vn.trackerReports.layout';

interface StoredLayout {
  layout: unknown;
  templateId: string | null;
}

function loadLayout(): StoredLayout {
  try {
    const raw = localStorage.getItem(LAYOUT_KEY);
    if (!raw) return { layout: defaultLayout(), templateId: null };
    const p = JSON.parse(raw) as Record<string, unknown>;
    return { layout: p.layout, templateId: typeof p.templateId === 'string' ? p.templateId : null };
  } catch {
    return { layout: defaultLayout(), templateId: null };
  }
}

// The Time tab of the Reports page (routes/reports.tsx).
export function TimeReport() {
  const t = useT();

  const [filters, setFilters] = useState<Filters>(loadFilters);
  const patch = (p: Partial<Filters>) => setFilters((f) => ({ ...f, ...p }));
  useEffect(() => {
    try {
      sessionStorage.setItem(FILTERS_KEY, JSON.stringify(filters));
    } catch {
      // Storage unavailable — the page still works, it just won't remember.
    }
  }, [filters]);

  // Server-side date range. RLS limits to projects I'm a member of.
  const sinceIso = useMemo(() => new Date(filters.since + 'T00:00:00').toISOString(), [filters.since]);
  const untilIso = useMemo(() => new Date(filters.until + 'T00:00:00').toISOString(), [filters.until]);
  const { data: entries = [], isLoading } = useReportEntries({ since: sinceIso, until: untilIso });

  // The current organization's projects: entries elsewhere are left out.
  const { data: catalog } = useOrgTrackerCatalog();
  const { data: people = [] } = useTrackerPeople();

  // Filter the server result client-side
  const filtered = useMemo(() => filterEntries(entries, filters, catalog), [entries, filters, catalog]);

  // Materialise into ReportRow[] for the report table, its exports and the charts
  const rows = useMemo<ReportRow[]>(() => {
    if (!catalog) return [];
    const personById = new Map(people.map((p) => [p.user_id, p.display_name]));
    const labels = { noTask: t('tracker.report.noTask'), deletedTask: t('tracker.report.deletedTask') };
    return filtered.map((e) => entryToRow(e, catalog, personById, labels));
  }, [filtered, catalog, people, t]);

  const totalMs = rows.reduce((s, r) => s + r.durationMs, 0);

  // The layout as stored (any JSON), and as used: repaired, with Task L1…Ln
  // up to the deepest task in the rows.
  const [stored, setStored] = useState<StoredLayout>(loadLayout);
  useEffect(() => {
    try {
      localStorage.setItem(LAYOUT_KEY, JSON.stringify(stored));
    } catch {
      // Storage unavailable — the page still works, it just won't remember.
    }
  }, [stored]);
  const taskDepth = maxTaskDepth(rows);
  const layout = useMemo(() => normalizeLayout(stored.layout, taskDepth), [stored.layout, taskDepth]);
  const setLayout = (next: ReportLayout) =>
    setStored((s) => ({ ...s, layout: normalizeLayout(next, taskDepth) }));

  const { data: templates = [] } = useReportTemplates();
  const activeTemplate = templates.find((x) => x.id === stored.templateId) ?? null;
  const modified = !!activeTemplate && !sameLayout(layout, normalizeLayout(activeTemplate.layout, taskDepth));

  const columnLabel = useColumnLabel();
  const lines = useMemo(
    () => (catalog
      ? buildReport(rows, layout, catalog, {
        total: (name) => t('tracker.report.total', { name }),
        grandTotal: t('tracker.report.grandTotal'),
        direct: t('tracker.report.direct'),
        empty: '—',
      })
      : []),
    [rows, layout, catalog, t],
  );

  const report = useMemo<ReportExport>(() => ({
    title: t('tracker.report.pdfTitle'),
    columns: visibleColumns(layout).map((id) => ({ id, label: columnLabel(id) })),
    lines,
    totalMs,
    range: { since: filters.since, until: filters.until },
    filters: filterChips(filters, catalog, people),
    labels: {
      range: t('tracker.report.range'),
      totalHours: t('tracker.totalHours'),
      totalDuration: t('tracker.totalDuration'),
      filters: t('tracker.filters'),
    },
  }), [t, layout, columnLabel, lines, totalMs, filters, catalog, people]);

  // Raw entries in Clockify's CSV format, re-importable via Tracker → Import.
  function exportEntries() {
    if (!catalog) return;
    const out = exportClockifyCSV(
      filtered,
      {
        projectById: new Map(catalog.projects.map((p) => [p.id, p])),
        workItemNameById: new Map(catalog.workItems.map((w) => [w.id, w.name])),
        personById: new Map(people.map((p) => [p.user_id, p])),
      },
      { since: filters.since, until: filters.until },
    );
    if (out.skippedRunning > 0) toast.info(t('tracker.exportSkippedRunning', { count: out.skippedRunning }));
  }

  // Workitem options scoped to selected project
  const wiOptions = useMemo(() => {
    if (!catalog || !filters.project_id) return [];
    return catalog.workItems
      .filter((w) => w.project_id === filters.project_id)
      .map((w) => ({ id: w.id, path: workItemPath(w.id, catalog.workItems).join(' › ') }))
      .sort((a, b) => a.path.localeCompare(b.path));
  }, [catalog, filters.project_id]);

  return (
    <div>
      <div className="space-y-4">
        <div className="rounded-lg border border-neutral-200 dark:border-neutral-800 bg-white dark:bg-neutral-900 p-4 space-y-4">
          <div className="flex items-center gap-1.5 text-xs uppercase tracking-wide text-neutral-500 dark:text-neutral-400">
            <FilterIcon size={12} /> {t('tracker.filters')}
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 md:grid-cols-4 gap-x-3 gap-y-3">
            <Field label={t('tracker.from')}>
              <Input type="date" value={filters.since} onChange={(e) => patch({ since: e.target.value })} />
            </Field>
            <Field label={t('tracker.to')}>
              <Input type="date" value={filters.until} onChange={(e) => patch({ until: e.target.value })} />
            </Field>
            <Field label={t('tracker.member')}>
              <Select value={filters.user_id} onChange={(e) => patch({ user_id: e.target.value })}>
                <option value="">{t('tracker.anyMember')}</option>
                {people.map((p) => <option key={p.user_id} value={p.user_id}>{p.display_name}</option>)}
              </Select>
            </Field>
            <Field label={t('tracker.client')}>
              <Select value={filters.client_id} onChange={(e) => patch({ client_id: e.target.value, project_id: '', work_item_id: '' })}>
                <option value="">{t('tracker.anyClient')}</option>
                {catalog?.clients.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
              </Select>
            </Field>
            <Field label={t('tracker.project')}>
              <Select value={filters.project_id} onChange={(e) => patch({ project_id: e.target.value, work_item_id: '' })}>
                <option value="">{t('tracker.anyProject')}</option>
                {catalog?.projects
                  .filter((p) => !filters.client_id || p.client_id === filters.client_id)
                  .map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
              </Select>
            </Field>
            <Field label={t('tracker.task')}>
              <Select
                value={filters.work_item_id}
                onChange={(e) => patch({ work_item_id: e.target.value, task_mode: e.target.value ? 'workItem' : filters.task_mode })}
                disabled={!filters.project_id}
              >
                <option value="">{t('tracker.anyTask')}</option>
                {wiOptions.map((w) => <option key={w.id} value={w.id}>{w.path}</option>)}
              </Select>
            </Field>
            <Field label={t('tracker.taskMode')}>
              <Select value={filters.task_mode} onChange={(e) => patch({ task_mode: e.target.value as TaskMode, work_item_id: '' })}>
                <option value="all">{t('tracker.modeAll')}</option>
                <option value="noTask">{t('tracker.modeNoTask')}</option>
                <option value="workItem">{t('tracker.modeWorkItem')}</option>
                <option value="custom">{t('tracker.modeCustom')}</option>
              </Select>
            </Field>
          </div>

          {filters.task_mode === 'custom' && (
            <Field label={t('tracker.customQuery')}>
              <Input
                placeholder={t('tracker.customQueryPlaceholder')}
                value={filters.custom_query}
                onChange={(e) => patch({ custom_query: e.target.value })}
              />
            </Field>
          )}

          <div className="flex items-center justify-between pt-2 border-t border-neutral-200 dark:border-neutral-800">
            <Button variant="ghost" onClick={() => setFilters(defaultFilters())}>{t('tracker.resetFilters')}</Button>
            <div className="flex gap-2">
              <Button variant="outline" onClick={() => exportCSV(report)} disabled={!rows.length}>
                <Download size={14} /> CSV
              </Button>
              <Button
                variant="outline"
                onClick={exportEntries}
                disabled={!rows.length}
                title={t('tracker.exportClockifyHint')}
              >
                <Download size={14} /> {t('tracker.exportClockify')}
              </Button>
              <Button variant="outline" onClick={() => exportExcel(report)} disabled={!rows.length}>
                <Download size={14} /> Excel
              </Button>
              <Button variant="outline" onClick={() => exportPDF(report)} disabled={!rows.length}>
                <Download size={14} /> PDF
              </Button>
            </div>
          </div>
        </div>

        {isLoading ? (
          <div className="text-sm text-neutral-500 dark:text-neutral-400">{t('common.loading')}</div>
        ) : !rows.length ? (
          <div className="text-center text-sm text-neutral-500 dark:text-neutral-400 py-10">
            {t('tracker.noResults')}
          </div>
        ) : (
          <div className="space-y-3">
            <Totals totalMs={totalMs} count={rows.length} />
            <ReportCharts
              rows={rows}
              since={filters.since}
              until={filters.until}
              projectFiltered={!!filters.project_id}
            />
            <div className="flex flex-wrap items-center justify-between gap-2 pt-2">
              <h2 className="text-sm font-semibold">{t('tracker.report.title')}</h2>
              <ReportTemplatePicker
                layout={layout}
                activeId={activeTemplate?.id ?? null}
                modified={modified}
                onLoad={(tpl) => setStored({ layout: tpl.layout, templateId: tpl.id })}
                onSaved={(tpl) => setStored({ layout: tpl.layout, templateId: tpl.id })}
                onReset={() => setStored({ layout: defaultLayout(), templateId: null })}
              />
            </div>
            <ReportColumnsBar layout={layout} onChange={setLayout} />
            <ReportTable lines={lines} layout={layout} onChange={setLayout} />
          </div>
        )}
      </div>
    </div>
  );
}

// ----- Helpers ---------------------------------------------------------------

function filterEntries(
  entries: TimeEntry[],
  f: Filters,
  catalog: TrackerCatalog | undefined,
): TimeEntry[] {
  if (!catalog) return [];
  const projectClient = new Map(catalog.projects.map((p) => [p.id, p.client_id]));
  const q = f.custom_query.trim().toLowerCase();
  return entries.filter((e) => {
    if (!projectClient.has(e.project_id)) return false; // another organization's

    if (f.user_id && e.user_id !== f.user_id) return false;
    if (f.client_id) {
      const cid = projectClient.get(e.project_id);
      if (cid !== f.client_id) return false;
    }
    if (f.project_id && e.project_id !== f.project_id) return false;
    if (f.work_item_id && e.work_item_id !== f.work_item_id) return false;
    switch (f.task_mode) {
      case 'noTask': if (e.work_item_id || e.custom_task_text) return false; break;
      case 'workItem': if (!e.work_item_id) return false; break;
      case 'custom':
        if (!e.custom_task_text) return false;
        if (q && !e.custom_task_text.toLowerCase().includes(q)) return false;
        break;
    }
    return true;
  });
}

function filterChips(
  f: Filters,
  catalog: TrackerCatalog | undefined,
  people: ReturnType<typeof useTrackerPeople>['data'] | undefined,
): string[] {
  const out: string[] = [`${f.since} → ${f.until}`];
  if (f.user_id) out.push(`Member: ${people?.find((p) => p.user_id === f.user_id)?.display_name ?? f.user_id}`);
  if (f.client_id) out.push(`Client: ${catalog?.clients.find((c) => c.id === f.client_id)?.name ?? f.client_id}`);
  if (f.project_id) out.push(`Project: ${catalog?.projects.find((p) => p.id === f.project_id)?.name ?? f.project_id}`);
  if (f.work_item_id) out.push(`Task: ${f.work_item_id}`);
  if (f.task_mode !== 'all') out.push(`Task type: ${f.task_mode}`);
  if (f.custom_query) out.push(`Custom: ${f.custom_query}`);
  return out;
}

// ----- UI ------------------------------------------------------------------

function Field({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div className="flex flex-col gap-1 min-w-0">
      <label className="text-xs font-medium text-neutral-500 dark:text-neutral-400">{label}</label>
      <div className="[&>select]:w-full [&>input]:w-full">{children}</div>
    </div>
  );
}

function Totals({ totalMs, count }: { totalMs: number; count: number }) {
  const t = useT();
  return (
    <div className="rounded-lg border border-neutral-200 dark:border-neutral-800 bg-white dark:bg-neutral-900 p-4 flex items-baseline gap-6">
      <div>
        <div className="text-xs text-neutral-500 dark:text-neutral-400">{t('tracker.totalHours')}</div>
        <div className="font-mono text-2xl tabular-nums">{formatHoursDecimal(totalMs, 2)} h</div>
      </div>
      <div>
        <div className="text-xs text-neutral-500 dark:text-neutral-400">{t('tracker.totalDuration')}</div>
        <div className="font-mono text-2xl tabular-nums">{formatHM(totalMs)}</div>
      </div>
      <div>
        <div className="text-xs text-neutral-500 dark:text-neutral-400">{t('tracker.entries')}</div>
        <div className="font-mono text-2xl tabular-nums">{count}</div>
      </div>
    </div>
  );
}
