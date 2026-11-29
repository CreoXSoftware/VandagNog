import { useMemo, useState } from 'react';
import { toast } from 'sonner';
import { Dialog, DialogContent } from '@/components/ui/Dialog';
import { Button } from '@/components/ui/Button';
import { Select } from '@/components/ui/Select';
import { cn } from '@/lib/utils';
import { useI18n, useT } from '@/lib/i18n';
import { parseDate } from '@/components/gantt/ganttUtils';
import { saPublicHolidays } from '@/lib/saHolidays';
import { useCreateCalendarEvents, useOrgCalendarEvents } from '@/hooks/useCalendarEvents';

interface Props {
  open: boolean;
  onClose: () => void;
  orgId: string;
  initialYear: number;
}

// Generates a year's South African public holidays as org holidays. Dates that
// already have an org holiday are skipped, so running it twice adds nothing.
export function SaHolidaysDialog({ open, onClose, orgId, initialYear }: Props) {
  const t = useT();
  const { lang } = useI18n();
  const locale = lang === 'af' ? 'af-ZA' : 'en-ZA';
  const [year, setYear] = useState(initialYear);
  const create = useCreateCalendarEvents();
  const { data: existing = [], isLoading } = useOrgCalendarEvents(
    open ? orgId : undefined,
    `${year}-01-01`,
    `${year + 1}-01-07`,
  );

  const rows = useMemo(() => {
    const taken = new Set<string>();
    for (const e of existing) {
      if (e.kind !== 'holiday' || e.project_id) continue;
      for (let d = e.start_date; d <= e.end_date; d = nextDay(d)) taken.add(d);
    }
    return saPublicHolidays(year).map((h) => ({ ...h, exists: taken.has(h.date) }));
  }, [existing, year]);
  const toAdd = rows.filter((r) => !r.exists);

  function add() {
    create.mutate(
      toAdd.map((h) => ({
        org_id: orgId,
        project_id: null,
        kind: 'holiday' as const,
        title: h.observed ? `${t(h.nameKey)} ${t('holidays.observed')}` : t(h.nameKey),
        start_date: h.date,
        end_date: h.date,
      })),
      {
        onSuccess: () => {
          toast.success(t('holidays.added', { n: toAdd.length }));
          onClose();
        },
        onError: (e) => toast.error((e as Error).message),
      },
    );
  }

  const thisYear = new Date().getFullYear();

  return (
    <Dialog open={open} onOpenChange={(v) => !v && onClose()}>
      <DialogContent title={t('holidays.dialogTitle')}>
        <div className="space-y-3 text-sm">
          <div className="flex items-center gap-2">
            <label className="text-xs text-neutral-500 dark:text-neutral-400">{t('holidays.year')}</label>
            <Select value={year} onChange={(e) => setYear(Number(e.target.value))} className="h-8">
              {[thisYear - 1, thisYear, thisYear + 1, thisYear + 2].map((y) => (
                <option key={y} value={y}>{y}</option>
              ))}
            </Select>
          </div>

          <ul className="border border-neutral-200 dark:border-neutral-800 rounded divide-y divide-neutral-100 dark:divide-neutral-800">
            {rows.map((h) => (
              <li key={h.date} className={cn('px-3 py-1.5 flex items-center gap-3', h.exists && 'text-neutral-400 dark:text-neutral-500')}>
                <span className="w-28 shrink-0 tabular-nums">
                  {parseDate(h.date)?.toLocaleDateString(locale, { weekday: 'short', day: 'numeric', month: 'short' })}
                </span>
                <span className="flex-1 truncate">
                  {t(h.nameKey)} {h.observed && t('holidays.observed')}
                </span>
                {h.exists && <span className="text-[11px] italic">{t('holidays.exists')}</span>}
              </li>
            ))}
          </ul>

          <p className="text-[11px] text-neutral-500 dark:text-neutral-400">{t('holidays.note')}</p>
          {!isLoading && toAdd.length === 0 && (
            <p className="text-xs text-neutral-600 dark:text-neutral-300">{t('holidays.allThere')}</p>
          )}

          <div className="flex justify-end gap-2">
            <Button variant="ghost" size="sm" onClick={onClose}>{t('common.cancel')}</Button>
            <Button size="sm" onClick={add} disabled={isLoading || create.isPending || toAdd.length === 0}>
              {t('holidays.addN', { n: toAdd.length })}
            </Button>
          </div>
        </div>
      </DialogContent>
    </Dialog>
  );
}

function nextDay(d: string): string {
  const x = new Date(`${d}T00:00:00Z`);
  x.setUTCDate(x.getUTCDate() + 1);
  return x.toISOString().slice(0, 10);
}
