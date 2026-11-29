import { useState } from 'react';
import { ArrowDownWideNarrow, ArrowUpNarrowWide, Eye, EyeOff, GripVertical, Layers } from 'lucide-react';
import { Select } from '@/components/ui/Select';
import { useT } from '@/lib/i18n';
import { cn } from '@/lib/utils';
import {
  DEFAULT_LEVEL,
  NUMERIC_COLUMNS,
  groupColumns,
  type ColumnId,
  type GroupLevel,
  type LayoutColumn,
  type ReportLayout,
} from '@/lib/reportLayout';
import { useColumnLabel } from './columnLabel';

// Edits the report layout: drag the column chips to reorder, toggle each
// column's visibility and grouping, and set each grouping level's subtotal and
// sort. The result goes through normalizeLayout in the page.
export function ReportColumnsBar({
  layout,
  onChange,
}: {
  layout: ReportLayout;
  onChange: (next: ReportLayout) => void;
}) {
  const t = useT();
  const label = useColumnLabel();
  const [dragId, setDragId] = useState<ColumnId | null>(null);
  const [overId, setOverId] = useState<ColumnId | null>(null);
  const groups = groupColumns(layout);

  const setColumns = (columns: LayoutColumn[], patch: Partial<ReportLayout> = {}) =>
    onChange({ ...layout, ...patch, columns });

  function move(id: ColumnId, beforeId: ColumnId) {
    if (id === beforeId) return;
    const cols = layout.columns.filter((c) => c.id !== id);
    const moving = layout.columns.find((c) => c.id === id)!;
    const at = cols.findIndex((c) => c.id === beforeId);
    cols.splice(at < 0 ? cols.length : at, 0, moving);
    setColumns(cols);
  }

  function toggleVisible(id: ColumnId) {
    setColumns(layout.columns.map((c) => (c.id === id ? { ...c, visible: !c.visible } : c)));
  }

  // A newly grouped column becomes the innermost level; an ungrouped one the
  // first detail column. When the report was summed at the innermost level it
  // stays summed at the (new) innermost level.
  function toggleGroup(id: ColumnId) {
    const col = layout.columns.find((c) => c.id === id)!;
    const rest = layout.columns.filter((c) => c.id !== id);
    const nGroups = rest.filter((c) => c.group).length;
    const next: LayoutColumn = { ...col, group: !col.group, visible: true };
    rest.splice(nGroups, 0, next);
    const levels = { ...layout.levels };
    let collapseAt = layout.collapseAt;
    if (next.group) {
      levels[id] = levels[id] ?? { ...DEFAULT_LEVEL };
      if (collapseAt != null && collapseAt === groups.length) collapseAt = groups.length + 1;
    } else {
      delete levels[id];
      const removedAt = groups.indexOf(id) + 1;
      if (collapseAt != null && removedAt <= collapseAt) collapseAt = Math.max(1, collapseAt - 1);
      if (groups.length === 1) collapseAt = null;
    }
    setColumns(rest, { levels, collapseAt });
  }

  function setLevel(id: ColumnId, patch: Partial<GroupLevel>) {
    onChange({ ...layout, levels: { ...layout.levels, [id]: { ...(layout.levels[id] ?? DEFAULT_LEVEL), ...patch } } });
  }

  return (
    <div className="rounded-lg border border-neutral-200 dark:border-neutral-800 bg-white dark:bg-neutral-900 p-3 space-y-3">
      <div>
        <div className="text-xs font-medium text-neutral-500 dark:text-neutral-400 mb-1.5">
          {t('tracker.report.columns')}
          <span className="font-normal ml-2">{t('tracker.report.columnsHint')}</span>
        </div>
        <div className="flex flex-wrap gap-1.5">
          {layout.columns.map((c) => {
            const level = groups.indexOf(c.id);
            const numeric = NUMERIC_COLUMNS.has(c.id);
            return (
              <div
                key={c.id}
                draggable
                onDragStart={(e) => {
                  setDragId(c.id);
                  e.dataTransfer.effectAllowed = 'move';
                  e.dataTransfer.setData('text/plain', c.id);
                }}
                onDragOver={(e) => {
                  if (!dragId) return;
                  e.preventDefault();
                  setOverId(c.id);
                }}
                onDragLeave={() => setOverId((o) => (o === c.id ? null : o))}
                onDrop={(e) => {
                  e.preventDefault();
                  if (dragId) move(dragId, c.id);
                  setDragId(null);
                  setOverId(null);
                }}
                onDragEnd={() => {
                  setDragId(null);
                  setOverId(null);
                }}
                className={cn(
                  'inline-flex items-center gap-0.5 h-7 pl-0.5 pr-1 rounded-md border text-xs select-none',
                  c.group
                    ? 'border-sky-300 bg-sky-50 text-sky-900 dark:border-sky-800 dark:bg-sky-950 dark:text-sky-100'
                    : c.visible
                      ? 'border-neutral-300 bg-white text-neutral-800 dark:border-neutral-700 dark:bg-neutral-900 dark:text-neutral-100'
                      : 'border-dashed border-neutral-300 text-neutral-400 dark:border-neutral-700 dark:text-neutral-500',
                  dragId === c.id && 'opacity-40',
                  overId === c.id && dragId !== c.id && 'ring-2 ring-sky-400',
                )}
              >
                <GripVertical size={12} className="cursor-grab text-neutral-400 shrink-0" />
                {level >= 0 && (
                  <span className="text-[10px] font-semibold tabular-nums rounded bg-sky-200/70 dark:bg-sky-800 px-1">
                    {level + 1}
                  </span>
                )}
                <span className="px-1 whitespace-nowrap">{label(c.id)}</span>
                <button
                  type="button"
                  onClick={() => toggleVisible(c.id)}
                  disabled={c.group}
                  title={c.visible ? t('tracker.report.hide') : t('tracker.report.show')}
                  className="p-0.5 rounded hover:bg-neutral-200/70 dark:hover:bg-neutral-700 disabled:opacity-40"
                >
                  {c.visible ? <Eye size={12} /> : <EyeOff size={12} />}
                </button>
                {!numeric && (
                  <button
                    type="button"
                    onClick={() => toggleGroup(c.id)}
                    title={c.group ? t('tracker.report.ungroup') : t('tracker.report.groupBy')}
                    className={cn(
                      'p-0.5 rounded hover:bg-neutral-200/70 dark:hover:bg-neutral-700',
                      !c.group && 'text-neutral-400',
                    )}
                  >
                    <Layers size={12} />
                  </button>
                )}
              </div>
            );
          })}
        </div>
      </div>

      {groups.length > 0 && (
        <div className="space-y-1.5">
          <div className="text-xs font-medium text-neutral-500 dark:text-neutral-400">{t('tracker.report.grouping')}</div>
          {groups.map((id, i) => {
            const lvl = layout.levels[id] ?? DEFAULT_LEVEL;
            const summed = layout.collapseAt === i + 1;
            return (
              <div key={id} className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs" style={{ paddingLeft: i * 12 }}>
                <span className="font-medium min-w-[7rem]">
                  {i + 1}. {label(id)}
                  {id === 'task' && <span className="font-normal text-neutral-500 dark:text-neutral-400"> · {t('tracker.report.taskTree')}</span>}
                </span>
                <label
                  className={cn('inline-flex items-center gap-1', summed && id !== 'task' && 'opacity-40')}
                  title={summed && id !== 'task' ? t('tracker.report.subtotalSummedHint') : undefined}
                >
                  <input
                    type="checkbox"
                    checked={lvl.subtotal}
                    disabled={summed && id !== 'task'}
                    onChange={(e) => setLevel(id, { subtotal: e.target.checked })}
                  />
                  {t('tracker.report.subtotal')}
                </label>
                <Select
                  className="h-7 text-xs"
                  value={lvl.sort}
                  onChange={(e) => setLevel(id, { sort: e.target.value as GroupLevel['sort'] })}
                >
                  <option value="value">{id === 'task' ? t('tracker.report.sortOutline') : t('tracker.report.sortValue')}</option>
                  <option value="total">{t('tracker.report.sortTotal')}</option>
                </Select>
                <button
                  type="button"
                  onClick={() => setLevel(id, { dir: lvl.dir === 'asc' ? 'desc' : 'asc' })}
                  title={lvl.dir === 'asc' ? t('tracker.report.ascending') : t('tracker.report.descending')}
                  className="p-1 rounded hover:bg-neutral-100 dark:hover:bg-neutral-800"
                >
                  {lvl.dir === 'asc' ? <ArrowUpNarrowWide size={14} /> : <ArrowDownWideNarrow size={14} />}
                </button>
              </div>
            );
          })}
        </div>
      )}

      <div className="flex flex-wrap items-center gap-x-4 gap-y-2 pt-2 border-t border-neutral-200 dark:border-neutral-800 text-xs">
        <label className="inline-flex items-center gap-1.5">
          <span className="text-neutral-500 dark:text-neutral-400">{t('tracker.report.detail')}</span>
          <Select
            className="h-7 text-xs"
            value={layout.collapseAt == null ? '' : String(layout.collapseAt)}
            onChange={(e) => onChange({ ...layout, collapseAt: e.target.value ? Number(e.target.value) : null })}
          >
            <option value="">{t('tracker.report.detailEntries')}</option>
            {groups.map((id, i) => (
              <option key={id} value={i + 1}>
                {t('tracker.report.detailDownTo', { name: groups.slice(0, i + 1).map(label).join(' › ') })}
              </option>
            ))}
          </Select>
        </label>
        <label className="inline-flex items-center gap-1">
          <input
            type="checkbox"
            checked={layout.grandTotal}
            onChange={(e) => onChange({ ...layout, grandTotal: e.target.checked })}
          />
          {t('tracker.report.grandTotal')}
        </label>
      </div>
    </div>
  );
}
