import { useCallback } from 'react';
import { useT } from '@/lib/i18n';
import { taskLevelOf, type ColumnId } from '@/lib/reportLayout';

// Column headings for the report table and its exports.
export function useColumnLabel(): (id: ColumnId) => string {
  const t = useT();
  return useCallback(
    (id: ColumnId) => {
      const level = taskLevelOf(id);
      if (level != null) return t('tracker.report.col.taskLevel', { n: level });
      return t(`tracker.report.col.${id as Exclude<ColumnId, `taskL${number}`>}` as const);
    },
    [t],
  );
}
