import { useMemo } from 'react';
import { cn } from '@/lib/utils';
import { useI18n, useT } from '@/lib/i18n';
import { displayName } from '@/lib/userDisplay';
import { addDays, isoDow, toDateString } from '@/components/gantt/ganttUtils';
import type { CalendarEvent, OrgMember, WhosOut } from '@/types/db';
import { KIND_CELL } from '@/components/calendar/calendarKinds';
import { LEAVE_CELL, localeOf } from './leaveFormat';

interface Props {
  /** First day of the month shown. */
  month: Date;
  people: OrgMember[];
  myUserId: string | undefined;
  leave: WhosOut[];
  /** Org holidays/closures, to shade those days for everyone. */
  orgEvents: CalendarEvent[];
  onOpenLeave: (l: WhosOut) => void;
  /** Click on one of my own free days: request leave from that day. */
  onRequest?: (day: string) => void;
}

// People × days of one month: who is out when. Approved leave solid,
// pending (visible only to the person and leave managers) hatched.
export function TeamView({ month, people, myUserId, leave, orgEvents, onOpenLeave, onRequest }: Props) {
  const t = useT();
  const { lang } = useI18n();
  const locale = localeOf(lang);

  const days = useMemo(() => {
    const out: Date[] = [];
    const end = new Date(month.getFullYear(), month.getMonth() + 1, 0);
    for (let d = month; d <= end; d = addDays(d, 1)) out.push(d);
    return out;
  }, [month]);

  const blocked = useMemo(() => {
    const m = new Map<string, CalendarEvent>();
    for (const e of orgEvents) {
      if (e.project_id || (e.kind !== 'holiday' && e.kind !== 'closure')) continue;
      for (const d of days) {
        const ds = toDateString(d);
        if (ds >= e.start_date && ds <= e.end_date && !m.has(ds)) m.set(ds, e);
      }
    }
    return m;
  }, [orgEvents, days]);

  const rows = useMemo(() => {
    const members = people.filter((p) => p.role !== 'guest');
    return members.sort(
      (a, b) =>
        Number(b.user_id === myUserId) - Number(a.user_id === myUserId) ||
        displayName(a).localeCompare(displayName(b)),
    );
  }, [people, myUserId]);

  const byUser = useMemo(() => {
    const m = new Map<string, WhosOut[]>();
    for (const l of leave) {
      const arr = m.get(l.user_id);
      if (arr) arr.push(l);
      else m.set(l.user_id, [l]);
    }
    return m;
  }, [leave]);

  const todayStr = toDateString(new Date());
  const outToday = (d: string) => leave.filter((l) => l.status === 'approved' && l.start_date <= d && l.end_date >= d).length;

  return (
    <div className="border border-neutral-200 dark:border-neutral-800 rounded overflow-auto">
      <table className="border-collapse text-[11px] w-full">
        <thead>
          <tr className="bg-neutral-50 dark:bg-neutral-950">
            <th className="sticky left-0 z-10 bg-neutral-50 dark:bg-neutral-950 text-left font-medium px-2 py-1 min-w-[160px] border-b border-neutral-200 dark:border-neutral-800">
              {t('leave.team.person')}
            </th>
            {days.map((d) => {
              const ds = toDateString(d);
              const we = isoDow(d) >= 6;
              return (
                <th
                  key={ds}
                  title={blocked.get(ds)?.title}
                  className={cn(
                    'font-normal w-7 min-w-7 px-0 py-1 text-center border-b border-l border-neutral-200 dark:border-neutral-800',
                    we && 'text-neutral-400',
                    blocked.has(ds) && KIND_CELL[blocked.get(ds)!.kind],
                  )}
                >
                  <div className="leading-none">{d.toLocaleDateString(locale, { weekday: 'narrow' })}</div>
                  <div
                    className={cn(
                      'leading-none mt-0.5 tabular-nums mx-auto w-5 h-5 flex items-center justify-center rounded-full',
                      ds === todayStr && 'bg-red-500 text-white font-semibold',
                    )}
                  >
                    {d.getDate()}
                  </div>
                </th>
              );
            })}
          </tr>
        </thead>
        <tbody>
          {rows.map((p) => {
            const mine = p.user_id === myUserId;
            const list = byUser.get(p.user_id) ?? [];
            return (
              <tr key={p.user_id} className="hover:bg-neutral-50/60 dark:hover:bg-neutral-800/30">
                <td className="sticky left-0 z-10 bg-white dark:bg-neutral-900 px-2 py-1 truncate max-w-[200px] border-b border-neutral-100 dark:border-neutral-800">
                  {displayName(p)}
                  {mine && <span className="text-neutral-400"> ({t('orgs.you')})</span>}
                </td>
                {days.map((d) => {
                  const ds = toDateString(d);
                  const l = list.find((x) => x.start_date <= ds && x.end_date >= ds);
                  const we = isoDow(d) >= 6;
                  const half =
                    !!l && ((l.half_start && l.start_date === ds) || (l.half_end && l.end_date === ds));
                  return (
                    <td
                      key={ds}
                      onClick={() => {
                        if (l) onOpenLeave(l);
                        else if (mine && onRequest && !we) onRequest(ds);
                      }}
                      title={l ? `${displayName(p)} — ${t(l.status === 'pending' ? 'leave.statuses.pending' : 'leave.onLeave')}${half ? ' (½)' : ''}` : undefined}
                      className={cn(
                        'h-7 p-0 border-b border-l border-neutral-100 dark:border-neutral-800',
                        we && !l && 'bg-neutral-50 dark:bg-neutral-800/30',
                        !l && blocked.has(ds) && KIND_CELL[blocked.get(ds)!.kind],
                        l && 'cursor-pointer',
                        !l && mine && onRequest && !we && 'cursor-pointer hover:bg-teal-50 dark:hover:bg-teal-950/30',
                      )}
                    >
                      {l && (
                        <div
                          className={cn(
                            'h-5 mx-px rounded-sm',
                            LEAVE_CELL[l.status],
                            half && 'w-1/2',
                            half && l.half_start && l.start_date === ds && 'ml-auto',
                          )}
                        />
                      )}
                    </td>
                  );
                })}
              </tr>
            );
          })}
          <tr className="bg-neutral-50 dark:bg-neutral-950 text-neutral-500 dark:text-neutral-400">
            <td className="sticky left-0 z-10 bg-neutral-50 dark:bg-neutral-950 px-2 py-1">{t('leave.team.outCount')}</td>
            {days.map((d) => {
              const ds = toDateString(d);
              const n = outToday(ds);
              return (
                <td key={ds} className="text-center tabular-nums border-l border-neutral-200 dark:border-neutral-800">
                  {n || ''}
                </td>
              );
            })}
          </tr>
        </tbody>
      </table>
    </div>
  );
}
