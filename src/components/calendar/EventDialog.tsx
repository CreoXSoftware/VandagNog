import { useState } from 'react';
import { toast } from 'sonner';
import { Trash2 } from 'lucide-react';
import { Dialog, DialogContent } from '@/components/ui/Dialog';
import { Button } from '@/components/ui/Button';
import { Input } from '@/components/ui/Input';
import { cn } from '@/lib/utils';
import { useT, type TKey } from '@/lib/i18n';
import type { CalendarEvent, CalendarEventKind } from '@/types/db';
import {
  useCreateCalendarEvents,
  useDeleteCalendarEvent,
  useUpdateCalendarEvent,
} from '@/hooks/useCalendarEvents';
import { isBlocking, KIND_CHIP } from './calendarKinds';

export type EventDialogState =
  | { mode: 'new'; start: string; end: string }
  | { mode: 'edit'; event: CalendarEvent };

interface Props {
  state: EventDialogState | null;
  onClose: () => void;
  orgId: string;
  /** Scope of a new item: a project, or null for the whole org. */
  projectId: string | null;
  canEdit: boolean;
}

// Add, edit or view one calendar item. Org items can be public holidays,
// closures or events; project items closures or events.
export function EventDialog({ state, onClose, orgId, projectId, canEdit }: Props) {
  const t = useT();
  return (
    <Dialog open={!!state} onOpenChange={(v) => !v && onClose()}>
      {state && (
        <DialogContent
          title={t(state.mode === 'new' ? 'calendar.addTitle' : canEdit ? 'calendar.editTitle' : 'calendar.viewTitle')}
        >
          <EventForm
            key={state.mode === 'edit' ? state.event.id : `${state.start}-${state.end}`}
            state={state}
            orgId={orgId}
            projectId={state.mode === 'edit' ? state.event.project_id : projectId}
            canEdit={canEdit}
            onDone={onClose}
          />
        </DialogContent>
      )}
    </Dialog>
  );
}

function EventForm({
  state,
  orgId,
  projectId,
  canEdit,
  onDone,
}: {
  state: EventDialogState;
  orgId: string;
  projectId: string | null;
  canEdit: boolean;
  onDone: () => void;
}) {
  const t = useT();
  const create = useCreateCalendarEvents();
  const update = useUpdateCalendarEvent();
  const del = useDeleteCalendarEvent();
  const existing = state.mode === 'edit' ? state.event : null;

  const kinds: CalendarEventKind[] = projectId ? ['closure', 'event'] : ['holiday', 'closure', 'event'];
  const [kind, setKind] = useState<CalendarEventKind>(existing?.kind ?? 'closure');
  const [title, setTitle] = useState(existing?.title ?? '');
  const [start, setStart] = useState(existing?.start_date ?? (state.mode === 'new' ? state.start : ''));
  const [end, setEnd] = useState(existing?.end_date ?? (state.mode === 'new' ? state.end : ''));
  const [notes, setNotes] = useState(existing?.notes ?? '');
  const busy = create.isPending || update.isPending || del.isPending;
  // A kind this form cannot offer (e.g. "unavailable", phase 2) stays as it is.
  const kindLocked = !!existing && !kinds.includes(existing.kind);

  function submit(e: React.FormEvent) {
    e.preventDefault();
    if (!canEdit) return;
    if (!title.trim()) return toast.error(t('calendar.needTitle'));
    if (!start || !end) return toast.error(t('calendar.needDates'));
    const [s, en] = start <= end ? [start, end] : [end, start];
    const onError = (err: unknown) => toast.error((err as Error).message);
    if (existing) {
      update.mutate(
        {
          id: existing.id,
          patch: { kind, title: title.trim(), start_date: s, end_date: en, notes: notes.trim() || null },
        },
        { onSuccess: onDone, onError },
      );
    } else {
      create.mutate(
        [{
          org_id: orgId,
          project_id: projectId,
          kind,
          title: title.trim(),
          start_date: s,
          end_date: en,
          notes: notes.trim() || null,
        }],
        { onSuccess: onDone, onError },
      );
    }
  }

  function remove() {
    if (!existing) return;
    if (!confirm(t('calendar.removeConfirm', { title: existing.title }))) return;
    del.mutate(existing.id, {
      onSuccess: onDone,
      onError: (err) => toast.error((err as Error).message),
    });
  }

  const label = 'block text-[11px] text-neutral-500 dark:text-neutral-400 mb-1';

  return (
    <form onSubmit={submit} className="space-y-3 text-sm">
      <div>
        <div className="flex flex-wrap gap-1">
          {(kindLocked ? [existing!.kind] : kinds).map((k) => (
            <button
              key={k}
              type="button"
              disabled={!canEdit || kindLocked}
              onClick={() => setKind(k)}
              className={cn(
                'px-2.5 h-7 rounded text-xs border',
                kind === k
                  ? cn(KIND_CHIP[k], 'border-transparent font-medium')
                  : 'border-neutral-300 dark:border-neutral-700 text-neutral-600 dark:text-neutral-300 hover:bg-neutral-100 dark:hover:bg-neutral-800',
              )}
            >
              {t(`calendar.kind.${k}` as TKey)}
            </button>
          ))}
        </div>
        <p className="mt-1.5 text-[11px] text-neutral-500 dark:text-neutral-400">
          {t(`calendar.kindHint.${kind}` as TKey)}
        </p>
      </div>

      <div>
        <label className={label}>{t('calendar.title')}</label>
        <Input
          value={title}
          onChange={(e) => setTitle(e.target.value)}
          placeholder={t('calendar.titlePlaceholder')}
          maxLength={120}
          disabled={!canEdit}
          autoFocus={canEdit}
        />
      </div>

      <div className="flex gap-2">
        <div className="flex-1">
          <label className={label}>{t('calendar.start')}</label>
          <Input type="date" value={start} onChange={(e) => setStart(e.target.value)} disabled={!canEdit} />
        </div>
        <div className="flex-1">
          <label className={label}>{t('calendar.end')}</label>
          <Input type="date" value={end} onChange={(e) => setEnd(e.target.value)} disabled={!canEdit} />
        </div>
      </div>

      <div>
        <label className={label}>
          {t('calendar.notes')} <span className="text-neutral-400">({t('common.optional')})</span>
        </label>
        <textarea
          value={notes}
          onChange={(e) => setNotes(e.target.value)}
          maxLength={2000}
          rows={2}
          disabled={!canEdit}
          className="w-full rounded-md border border-neutral-300 dark:border-neutral-700 bg-white dark:bg-neutral-900 px-2 py-1.5 text-sm focus:outline-none focus:ring-2 focus:ring-neutral-400 dark:focus:ring-neutral-500 disabled:opacity-60"
        />
      </div>

      {canEdit && isBlocking(kind) && (
        <p className="text-[11px] text-neutral-500 dark:text-neutral-400">{t('calendar.shiftNote')}</p>
      )}

      {canEdit && (
        <div className="flex items-center gap-2 pt-1">
          {existing && (
            <Button type="button" variant="ghost" size="sm" onClick={remove} disabled={busy} className="text-red-600 dark:text-red-400">
              <Trash2 size={12} /> {t('common.delete')}
            </Button>
          )}
          <div className="flex-1" />
          <Button type="button" variant="ghost" size="sm" onClick={onDone}>{t('common.cancel')}</Button>
          <Button type="submit" size="sm" disabled={busy}>
            {busy ? t('common.saving') : existing ? t('common.save') : t('common.add')}
          </Button>
        </div>
      )}
    </form>
  );
}
