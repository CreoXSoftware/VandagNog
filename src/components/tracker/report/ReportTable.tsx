import { useMemo, useState } from 'react';
import { ArrowDown, ArrowUp, ChevronDown, ChevronRight } from 'lucide-react';
import { useT } from '@/lib/i18n';
import { cn } from '@/lib/utils';
import { formatHM, formatHoursDecimal } from '@/lib/timeFormat';
import {
  DEFAULT_LEVEL,
  NUMERIC_COLUMNS,
  type ColumnId,
  type ReportLayout,
  type ReportLine,
} from '@/lib/reportLayout';
import { useColumnLabel } from './columnLabel';

// The report as it downloads. Folding a group here is for viewing only; the
// exports always contain every line.
export function ReportTable({
  lines,
  layout,
  onChange,
}: {
  lines: ReportLine[];
  layout: ReportLayout;
  onChange: (next: ReportLayout) => void;
}) {
  const t = useT();
  const label = useColumnLabel();
  const [folded, setFolded] = useState<Set<string>>(() => new Set());
  const columns = useMemo(() => layout.columns.filter((c) => c.visible), [layout.columns]);
  const shown = useMemo(() => lines.filter((l) => !l.ancestors.some((a) => folded.has(a))), [lines, folded]);
  const headers = useMemo(() => lines.filter((l) => l.kind === 'header').map((l) => l.key), [lines]);

  const toggle = (key: string) =>
    setFolded((s) => {
      const n = new Set(s);
      if (n.has(key)) n.delete(key);
      else n.add(key);
      return n;
    });

  // A grouped column sorts its groups; any other column sorts the entries.
  function sortBy(id: ColumnId, group: boolean) {
    if (group) {
      const lvl = layout.levels[id] ?? DEFAULT_LEVEL;
      onChange({ ...layout, levels: { ...layout.levels, [id]: { ...lvl, dir: lvl.dir === 'asc' ? 'desc' : 'asc' } } });
    } else {
      const same = layout.detailSort.col === id;
      onChange({ ...layout, detailSort: { col: id, dir: same && layout.detailSort.dir === 'asc' ? 'desc' : 'asc' } });
    }
  }

  function sortIcon(id: ColumnId, group: boolean) {
    const dir = group
      ? (layout.levels[id] ?? DEFAULT_LEVEL).dir
      : layout.detailSort.col === id && layout.collapseAt == null ? layout.detailSort.dir : null;
    if (!dir) return null;
    return dir === 'asc' ? <ArrowUp size={11} /> : <ArrowDown size={11} />;
  }

  return (
    <div className="rounded-lg border border-neutral-200 dark:border-neutral-800 bg-white dark:bg-neutral-900 overflow-x-auto">
      {headers.length > 0 && (
        <div className="flex justify-end gap-2 px-3 pt-2 text-xs">
          <button type="button" className="text-neutral-500 hover:underline" onClick={() => setFolded(new Set(headers))}>
            {t('tracker.report.foldAll')}
          </button>
          <button type="button" className="text-neutral-500 hover:underline" onClick={() => setFolded(new Set())}>
            {t('tracker.report.unfoldAll')}
          </button>
        </div>
      )}
      <table className="w-full text-sm">
        <thead>
          <tr className="border-b border-neutral-200 dark:border-neutral-800 text-xs text-neutral-500 dark:text-neutral-400">
            {columns.map((c) => (
              <th
                key={c.id}
                className={cn('px-3 py-2 font-medium whitespace-nowrap', NUMERIC_COLUMNS.has(c.id) ? 'text-right' : 'text-left')}
              >
                <button
                  type="button"
                  onClick={() => sortBy(c.id, c.group)}
                  className="inline-flex items-center gap-1 hover:text-neutral-900 dark:hover:text-neutral-100"
                >
                  {label(c.id)}
                  {sortIcon(c.id, c.group)}
                </button>
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {shown.map((l) => (
            <tr
              key={l.key}
              className={cn(
                'border-b border-neutral-100 dark:border-neutral-800/60',
                l.kind === 'header' && 'font-medium',
                l.kind === 'detail' && 'text-neutral-600 dark:text-neutral-300',
                l.kind === 'subtotal' && 'font-medium bg-neutral-50 dark:bg-neutral-800/40',
                l.kind === 'grand' && 'font-semibold bg-neutral-100 dark:bg-neutral-800 border-t-2 border-neutral-300 dark:border-neutral-700',
              )}
            >
              {columns.map((c) => (
                <td
                  key={c.id}
                  className={cn(
                    'px-3 py-1.5 align-top',
                    NUMERIC_COLUMNS.has(c.id) ? 'text-right font-mono tabular-nums whitespace-nowrap' : 'min-w-0',
                  )}
                  style={l.indent[c.id] ? { paddingLeft: 12 + (l.indent[c.id] ?? 0) * 16 } : undefined}
                >
                  <Cell line={l} col={c.id} folded={folded.has(l.key)} onToggle={() => toggle(l.key)} />
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

function Cell({
  line,
  col,
  folded,
  onToggle,
}: {
  line: ReportLine;
  col: ColumnId;
  folded: boolean;
  onToggle: () => void;
}) {
  if (col === 'hours') return line.ms == null ? null : <>{formatHoursDecimal(line.ms, 2)}</>;
  if (col === 'duration') return line.ms == null ? null : <>{formatHM(line.ms)}</>;
  const text = line.text[col];
  if (text == null) return null;
  if (line.kind !== 'header') return <>{text}</>;
  return (
    <button type="button" onClick={onToggle} className="inline-flex items-center gap-1 text-left">
      {folded ? <ChevronRight size={12} className="shrink-0" /> : <ChevronDown size={12} className="shrink-0" />}
      <span>{text}</span>
      <span className="text-[11px] font-normal text-neutral-500 dark:text-neutral-400">({line.count})</span>
    </button>
  );
}
